"use strict";
const { spawn } = require("node:child_process");
const path = require("node:path");
const crypto = require("node:crypto");
const { EventEmitter } = require("node:events");
const { StringDecoder } = require("node:string_decoder");

const DEFAULT_CORE = path.join(__dirname, "..", "jarvis_v7.js");
const DEFAULT_IDLE_MS = Number(process.env.JARVIS_IDLE_TIMEOUT_MS || 120000);
const MAX_QUEUE = 10;
const REQUEST_PRIORITY = Object.freeze({ background: 0, normal: 1, interactive: 2 });

class CancelledError extends Error {
  constructor(message = "Đã hủy yêu cầu") {
    super(message);
    this.name = "CancelledError";
    this.code = "CANCELLED";
  }
}

// Cầu nối Node <-> core. Mỗi yêu cầu có id riêng; core trả CHUNK/REPLY/DONE kèm id.
// Core xử lý tuần tự; yêu cầu đã hủy được tách khỏi luồng để yêu cầu sau không bị kẹt.
class Bridge extends EventEmitter {
  constructor(options = {}) {
    super();
    this.script = options.script || process.env.JARVIS_CORE_SCRIPT || DEFAULT_CORE;
    this.cwd = options.cwd || path.dirname(this.script);
    this.idleMs = options.idleMs || DEFAULT_IDLE_MS;
    this.child = null;
    this.ready = false;
    this.lastError = "";
    this.buffer = "";
    this.decoder = new StringDecoder("utf8");
    this.jobs = new Map();   // id -> job đang chờ (đã gửi hoặc đang xếp hàng)
    this.queue = [];         // job chưa gửi
    this.inFlight = null;    // job đã gửi và chưa kết thúc
  }

  get busy() {
    return !!this.inFlight;
  }

  start() {
    if (this.child) return;
    this.lastError = "";
    const cp = spawn(process.execPath, [this.script], {
      cwd: this.cwd,
      env: { ...process.env, JARVIS_PROTOCOL: "1", JARVIS_STREAM_VOICE: "1" },
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    this.child = cp;
    cp.stdout.on("data", (chunk) => this.read(this.decoder.write(chunk)));
    cp.stderr.on("data", (chunk) => this.captureStderr(chunk));
    cp.on("error", (e) => this.died(e));
    cp.on("exit", (code) => this.died(new Error(`JARVIS core đã dừng (mã ${code}). ${this.lastError}`.trim())));
  }

  captureStderr(chunk) {
    const text=chunk.toString("utf8");
    // MCP stdio servers commonly write informational startup diagnostics to
    // stderr. Process errors are handled by the child error/exit events.
    if (/\[COMPUTER ERROR\]/.test(text)) console.error(text.trim());
  }

  died(err) {
    this.child = null;
    this.ready = false;
    this.lastError = err instanceof Error ? err.message : String(err || "JARVIS core stopped.");
    const all = [...this.jobs.values()];
    this.jobs.clear();
    this.queue = [];
    this.inFlight = null;
    for (const job of all) {
      clearTimeout(job.timer);
      job.reject(err);
    }
    this.emit("state");
  }

  read(text) {
    this.buffer += text;
    let pos;
    while ((pos = this.buffer.indexOf("\n")) !== -1) {
      const line = this.buffer.slice(0, pos).replace(/\r$/, "");
      this.buffer = this.buffer.slice(pos + 1);
      this.handleLine(line.trim());
    }
    if (this.buffer.length > 500000) this.buffer = this.buffer.slice(-2000);
  }

  handleLine(line) {
    if (!line) return;
    if (line === "@@JARVIS_READY@@") {
      this.ready = true;
      this.emit("state");
      this.pump();
      return;
    }
    if (line.startsWith("[MCP CONNECTION ERROR]")) {
      this.lastError = line;
      return;
    }
    const m = /^@@JARVIS_(CHUNK|REPLY|DONE|NOTICE|EVIDENCE)@@ ?(.*)$/.exec(line);
    if (!m) {
      if (/^\[(?:COMPUTER EXECUTE|COMPUTER INTENT|WINDOW FOCUS|TOOL AGENT|TOOL SELECT|TOOL EXECUTE|TOOL RESULT|WORKFLOW READ|TASK STEP|MCP POOL|OBSERVATION|OBSERVATION ERROR|OBSERVATION INTENT|STYLE CHECK|MEDIA TIMING|VISION MODEL DIAGNOSTIC|AGENT CONTINUE|ACTION CONFIRM|WEB VERIFY|WEB CITATION CHECK)\]/.test(line)) {
        console.log(line);
      }
      return;
    }
    let payload;
    try {
      payload = JSON.parse(m[2]);
    } catch {
      this.lastError = "Lỗi giao thức từ core: " + line.slice(0, 200);
      return;
    }
    if (m[1] === "NOTICE") {
      if (payload.id && typeof payload.text === "string" && payload.text.length <= 12000) this.emit("notice", {id:String(payload.id),text:payload.text});
      return;
    }
    const job = this.jobs.get(payload.id);
    if (!job) return; // yêu cầu đã hủy hoặc không rõ: bỏ qua
    if (m[1] === "EVIDENCE") {
      const item=payload.item;
      if(job.background&&item&&item.category==='web'&&item.readOnly===true&&typeof item.tool==='string'&&item.result!==undefined&&job.evidence.length<5){
        let size=0;try{size=JSON.stringify(item).length;}catch{}
        if(size>0&&size<=12000)job.evidence.push(item);
      }
      return;
    }
    if (job.sent) this.armTimer(job);
    if (m[1] === "CHUNK") {
      job.chunks.push(String(payload.text ?? ""));
      job.onChunk?.(String(payload.text ?? ""));
    } else if (m[1] === "REPLY") {
      job.replies.push(String(payload.text ?? ""));
    } else {
      this.finish(job, payload);
    }
  }

  finish(job, payload) {
    this.jobs.delete(job.id);
    clearTimeout(job.timer);
    if (this.inFlight === job) this.inFlight = null;
    const status = payload.status || "ok";
    try {
      if (status === "cancelled") {
        job.reject(new CancelledError());
      } else if (status === "error") {
        job.reject(new Error(payload.error || "Lỗi không xác định từ JARVIS core"));
      } else {
        const answer = job.replies.join("\n\n") || job.chunks.join("");
        if (!answer.trim()) {
          job.reject(new Error("JARVIS core kết thúc nhưng không có nội dung trả lời."));
        } else {
          job.resolve(answer);
        }
      }
    } finally {
      this.pump();
    }
  }

  submit({ text, voice = false, stream = false, onChunk = null, priority = "normal", interrupt = false, background = false, media = null, timeoutMs = this.idleMs }) {
    let resolve;
    let reject;
    const promise = new Promise((res, rej) => {
      resolve = res;
      reject = rej;
    });
    const job = {
      id: crypto.randomUUID(),
      text: String(text ?? "").replace(/[\r\n]+/g, " ").trim(),
      voice: !!voice,
      stream: !!stream || !!voice,
      background: !!background,
      media: media && typeof media.path==='string' && typeof media.mimeType==='string' ? {path:media.path,mimeType:media.mimeType} : null,
      timeoutMs:Number.isSafeInteger(timeoutMs)?Math.min(600000,Math.max(1000,timeoutMs)):this.idleMs,
      priority: Object.hasOwn(REQUEST_PRIORITY, priority) ? REQUEST_PRIORITY[priority] : REQUEST_PRIORITY.normal,
      onChunk,
      replies: [],
      chunks: [],
      evidence: [],
      sent: false,
      timer: null,
      resolve,
      reject,
      promise,
    };
    if (!this.child) {
      job.reject(new Error("JARVIS core chưa chạy"));
      return job;
    }
    if (this.queue.length >= MAX_QUEUE) {
      job.reject(new Error("Hàng đợi đang đầy, thử lại sau ít giây"));
      return job;
    }
    this.jobs.set(job.id, job);
    this.queue.push(job);
    this.queue.sort((a, b) => b.priority - a.priority);
    // Interactive chat can replace a long-running turn. The core receives
    // CANCEL before the replacement request and checks its AbortSignal at
    // model/tool boundaries; approved writes still retain their own gates.
    if (interrupt) {
      const displaced = this.queue.filter((queued) => queued !== job && queued.priority <= job.priority);
      if (displaced.length) {
        const displacedSet = new Set(displaced);
        this.queue = this.queue.filter((queued) => !displacedSet.has(queued));
        for (const queued of displaced) {
          this.jobs.delete(queued.id);
          clearTimeout(queued.timer);
          queued.reject(new CancelledError("Replaced by a newer interactive request"));
        }
      }
    }
    const activeId = interrupt && this.inFlight && this.inFlight.priority <= job.priority ? this.inFlight.id : null;
    if (activeId) this.cancel(activeId);
    this.pump();
    return job;
  }

  // Tương thích với giao diện chat: trả về Promise<string>.
  ask(text, onChunk = null) {
    return this.submit({ text, voice: false, onChunk }).promise;
  }

  askStream(text, onChunk) {
    return this.submit({ text, voice: true, onChunk }).promise;
  }

  submitMedia({path,mimeType,question,onChunk=null,priority='normal',interrupt=false}) {
    if(typeof path!=='string'||!path||typeof mimeType!=='string'||!mimeType||typeof question!=='string'||!question.trim())
      throw new TypeError('Invalid media request.');
    return this.submit({text:question,stream:true,onChunk,priority,interrupt,media:{path,mimeType},timeoutMs:300000});
  }

  pump() {
    if (!this.ready || !this.child || this.inFlight) return;
    const job = this.queue.shift();
    if (!job) return;
    if (!this.jobs.has(job.id)) return this.pump(); // đã hủy khi còn xếp hàng
    job.sent = true;
    this.inFlight = job;
    this.armTimer(job);
    try {
      const payload=job.media
        ? {id:job.id,question:job.text,path:job.media.path,mimeType:job.media.mimeType,stream:job.stream}
        : { id: job.id, text: job.text, voice: job.voice, stream: job.stream, ...(job.background?{background:true}:{}) };
      this.child.stdin.write((job.media?"@@MEDIA@@ ":"@@REQ@@ ") + JSON.stringify(payload) + "\n");
    } catch (e) {
      this.jobs.delete(job.id);
      clearTimeout(job.timer);
      this.inFlight = null;
      job.reject(e);
      this.pump();
    }
  }

  armTimer(job) {
    clearTimeout(job.timer);
    job.timer = setTimeout(() => {
      this.jobs.delete(job.id);
      if (this.inFlight === job) this.inFlight = null;
      this.sendCancel(job.id);
      job.reject(new Error(`Quá ${Math.round(job.timeoutMs / 1000)} giây không có phản hồi từ JARVIS core. Kiểm tra LM Studio.`));
      this.pump();
    }, job.timeoutMs);
  }

  sendCancel(id) {
    try {
      this.child?.stdin.write("@@CANCEL@@ " + JSON.stringify({ id }) + "\n");
    } catch {}
  }

  // Hủy một yêu cầu. Trả true nếu yêu cầu còn tồn tại và đã bị hủy.
  cancel(id) {
    const job = this.jobs.get(id);
    if (!job) return false;
    this.jobs.delete(id);
    clearTimeout(job.timer);
    if (!job.sent) {
      this.queue = this.queue.filter((j) => j !== job);
      job.reject(new CancelledError());
      return true;
    }
    this.sendCancel(id);
    if (this.inFlight === job) this.inFlight = null;
    job.reject(new CancelledError());
    this.pump();
    return true;
  }

  stop() {
    if (this.child) {
      this.child.kill();
      this.child = null;
    }
  }
}

module.exports = Bridge;
module.exports.CancelledError = CancelledError;
