"use strict";
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const {Transform}=require('node:stream');
const {pipeline}=require('node:stream/promises');
const Bridge = require("../core/bridge");
const {createPersistentTaskManager}=require('../core/persistent_task_manager');
const {requestedWeb,prohibitedIntent}=require('../core/tool_agent');
const port = Number(process.env.JARVIS_PORT || 3876);
const host = "127.0.0.1"; // Không bao giờ bind 0.0.0.0 mặc định
const mediaRoot=path.resolve(process.env.JARVIS_MEDIA_TEMP_ROOT||path.join(os.tmpdir(),'ben-media-uploads'));
fs.mkdirSync(mediaRoot,{recursive:true});
const bridge = new Bridge();
bridge.start();
const taskManager=createPersistentTaskManager({bridge,stateDir:process.env.JARVIS_TASK_STATE_DIR||path.join(process.env.LOCALAPPDATA||os.homedir(),'BEN','action_tasks'),authorize:text=>requestedWeb(text)&&!prohibitedIntent(text)});
void taskManager.initialize().catch(error=>console.error('[TASK MANAGER] Persistence unavailable:',error.message));
const voiceTurns=[];
let voiceSeq=0;
const notices=[];
let noticeSeq=0;
bridge.on('notice',notice=>{
  notices.push({id:++noticeSeq,requestId:notice.id,text:notice.text});
  if(notices.length>20)notices.shift();
});
function publishVoice(message,answer){
  voiceTurns.push({id:++voiceSeq,message,answer});
  if(voiceTurns.length>20)voiceTurns.shift();
}

function json(res, status, obj) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  res.end(JSON.stringify(obj));
}

function readBody(req, res, onBody) {
  let body = "";
  req.on("data", (c) => {
    body += c;
    if (body.length > 20000) req.destroy();
  });
  req.on("end", () => onBody(body));
}

function parseMessage(body) {
  let parsed;
  try {
    parsed = JSON.parse(body);
  } catch {
    return { error: "Yêu cầu không phải JSON hợp lệ" };
  }
  const message = parsed?.message;
  if (typeof message !== "string" || !message.trim() || message.length > 4000) {
    return { error: "Câu hỏi không hợp lệ" };
  }
  return { message: message.trim() };
}

function sameOriginJson(req,res){
  if(req.headers['content-type']?.split(';')[0].trim().toLowerCase()!=='application/json'){
    json(res,415,{error:'Content-Type application/json is required.'});return false;
  }
  const origin=req.headers.origin;
  if(origin!==`http://${host}:${port}`){json(res,403,{error:'Task controls require the local BEN web origin.'});return false;}
  return true;
}

// /api/voice-stream: NDJSON gồm start -> chunk* -> done|error.
// Nếu client ngắt kết nối giữa chừng, yêu cầu trong core bị hủy để không tốn LM Studio.
function handleVoiceStream(req, res) {
  readBody(req, res, (body) => {
    const parsed = parseMessage(body);
    if (parsed.error) return json(res, 400, { error: parsed.error });
    res.writeHead(200, {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    });
    const send = (obj) => {
      if (!res.writableEnded && !res.destroyed) res.write(JSON.stringify(obj) + "\n");
    };
    let job;
    try {
      job = bridge.submit({
        text: parsed.message,
        voice: true,
        priority: "interactive",
        interrupt: true,
        onChunk: (text) => send({ type: "chunk", text }),
      });
    } catch (e) {
      send({ type: "error", message: e.message });
      return res.end();
    }
    let finished = false;
    res.on("close", () => {
      if (!finished) bridge.cancel(job.id);
    });
    send({ type: "start", id: job.id });
    job.promise
      .then((answer) => {
        finished = true;
        publishVoice(parsed.message,answer);
        send({ type: "done", answer });
        res.end();
      })
      .catch((err) => {
        finished = true;
        if (err.code !== "CANCELLED") send({ type: "error", message: err.message });
        res.end();
      });
  });
}

function handleChatStream(req,res) {
  readBody(req,res,(body)=>{
    const parsed=parseMessage(body);
    if(parsed.error)return json(res,400,{error:parsed.error});
    res.writeHead(200,{"Content-Type":"application/x-ndjson; charset=utf-8","Cache-Control":"no-store","X-Content-Type-Options":"nosniff"});
    const send=obj=>{if(!res.writableEnded&&!res.destroyed)res.write(JSON.stringify(obj)+"\n");};
    let job;
    try {job=bridge.submit({text:parsed.message,stream:true,priority:"interactive",interrupt:true,onChunk:text=>send({type:"chunk",text})});}
    catch(error){send({type:"error",message:error.message});return res.end();}
    let finished=false;
    res.on("close",()=>{if(!finished)bridge.cancel(job.id);});
    send({type:"start",id:job.id});
    job.promise.then(answer=>{finished=true;send({type:"done",answer});res.end();})
      .catch(error=>{finished=true;if(error.code!=="CANCELLED")send({type:"error",message:error.message});res.end();});
  });
}

async function handleMediaStream(req,res,url){
  const mimeType=String(req.headers['content-type']||'').split(';')[0].trim().toLowerCase();
  const image=mimeType.startsWith('image/');
  const allowed=new Set(['image/jpeg','image/png','image/webp','video/mp4','video/webm','video/quicktime','video/x-matroska']);
  if(!allowed.has(mimeType)){req.resume();return json(res,415,{error:'Định dạng media chưa được hỗ trợ.'});}
  if(req.headers.origin!==`http://${host}:${port}`){req.resume();return json(res,403,{error:'Media analysis requires the local BEN web origin.'});}
  const question=(url.searchParams.get('question')||'').trim();
  if(!question||question.length>4000){req.resume();return json(res,400,{error:'Câu hỏi media không hợp lệ.'});}
  const limit=image?20*1024*1024:32*1024*1024;
  const contentLength=Number(req.headers['content-length']);
  if(Number.isFinite(contentLength)&&contentLength>limit){req.resume();return json(res,413,{error:'Tệp vượt giới hạn dung lượng.'});}
  let directory;
  try{
    directory=await fs.promises.mkdtemp(path.join(mediaRoot,'upload-'));
    const mediaPath=path.join(directory,'input.media');let bytes=0;
    const guard=new Transform({transform(chunk,_encoding,callback){bytes+=chunk.length;callback(bytes>limit?Object.assign(new RangeError('Media upload exceeds its size limit.'),{code:'MEDIA_TOO_LARGE'}):null,chunk);}});
    await pipeline(req,guard,fs.createWriteStream(mediaPath,{flags:'wx',mode:0o600}));
    if(bytes<1)throw Object.assign(new Error('Empty media upload.'),{code:'EMPTY_MEDIA'});
    res.writeHead(200,{'Content-Type':'application/x-ndjson; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
    const send=obj=>{if(!res.writableEnded&&!res.destroyed)res.write(JSON.stringify(obj)+'\n');};
    let job,finished=false;
    try{job=bridge.submitMedia({path:mediaPath,mimeType,question,onChunk:text=>send({type:'chunk',text}),priority:'normal'});}
    catch(error){send({type:'error',message:error.message});return res.end();}
    res.on('close',()=>{if(!finished)bridge.cancel(job.id);});
    send({type:'start',id:job.id});
    try{const answer=await job.promise;finished=true;send({type:'done',answer});res.end();}
    catch(error){finished=true;if(error.code!=='CANCELLED')send({type:'error',message:error.message});res.end();}
  }catch(error){
    if(!res.headersSent)json(res,error.code==='MEDIA_TOO_LARGE'?413:error.code==='EMPTY_MEDIA'?400:500,{error:error.code==='MEDIA_TOO_LARGE'?'Tệp vượt giới hạn dung lượng.':error.code==='EMPTY_MEDIA'?'Tệp tải lên rỗng.':'Không thể nhận tệp media an toàn.'});
    else if(!res.writableEnded){res.write(JSON.stringify({type:'error',message:'Không thể xử lý media.'})+'\n');res.end();}
  }finally{if(directory)await fs.promises.rm(directory,{recursive:true,force:true}).catch(()=>{});}
}

function handler(req, res) {
  const url = new URL(req.url, "http://localhost");
  if(req.method==="GET" && url.pathname==="/api/voice-turns") return json(res,200,{turns:voiceTurns});
  if(req.method==="GET" && url.pathname==="/api/tasks") return taskManager.list().then(tasks=>json(res,200,{tasks})).catch(error=>json(res,503,{error:error.message}));
  if(req.method==="POST" && url.pathname==="/api/tasks"){
    if(!sameOriginJson(req,res))return;
    return readBody(req,res,async body=>{
      let parsed;try{parsed=JSON.parse(body);}catch{return json(res,400,{error:'Invalid JSON.'});}
      try{const task=await taskManager.submit(parsed?.message);json(res,202,{task});}
      catch(error){json(res,400,{error:error.message});}
    });
  }
  const taskAction=/^\/api\/tasks\/([a-f0-9-]{36})\/(cancel|remove)$/i.exec(url.pathname);
  if(req.method==="POST"&&taskAction&&taskAction[2]==='cancel'){
    if(!sameOriginJson(req,res))return;
    return taskManager.cancel(taskAction[1]).then(cancelled=>json(res,cancelled?200:409,{cancelled})).catch(error=>json(res,503,{error:error.message}));
  }
  if(req.method==="POST"&&taskAction&&taskAction[2]==='remove'){
    if(!sameOriginJson(req,res))return;
    return taskManager.remove(taskAction[1]).then(removed=>json(res,removed?200:409,{removed})).catch(error=>json(res,503,{error:error.message}));
  }
  if(req.method==="GET" && url.pathname==="/api/notices") {
    const after=Math.max(0,Number(url.searchParams.get('after'))||0);
    return json(res,200,{notices:notices.filter(notice=>notice.id>after)});
  }
  if (req.method === "GET" && url.pathname === "/api/status") {
    return json(res, 200, {
      adaptiveSpeech: process.env.JARVIS_ADAPTIVE_SPEECH === '1',
      ready: bridge.ready,
      connected: !!bridge.child,
      busy: bridge.busy,
      error: bridge.lastError,
    });
  }
  if (req.method === "POST" && url.pathname === "/api/voice-stream") return handleVoiceStream(req, res);
  if (req.method === "POST" && url.pathname === "/api/chat-stream") return handleChatStream(req,res);
  if (req.method === "POST" && url.pathname === "/api/media-stream") return handleMediaStream(req,res,url);
  if (req.method === "POST" && url.pathname === "/api/chat") {
    return readBody(req, res, async (body) => {
      const parsed = parseMessage(body);
      if (parsed.error) return json(res, 400, { error: parsed.error });
      try {
        const answer = await bridge.ask(parsed.message);
        json(res, 200, { answer });
      } catch (e) {
        json(res, 503, { error: e.message });
      }
    });
  }
  if (req.method === "GET" && (url.pathname === "/" || url.pathname === "/index.html")) {
    const html = fs.readFileSync(path.join(__dirname, "index.html"));
    res.writeHead(200, {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'",
    });
    return res.end(html);
  }
  if (req.method === "GET" && url.pathname === "/main.js") {
    res.writeHead(200, { "Content-Type": "text/javascript; charset=utf-8", "Cache-Control": "no-store" });
    return res.end(fs.readFileSync(path.join(__dirname, "main.js")));
  }
  if(req.method==="GET"&&url.pathname==="/tasks.html"){
    res.writeHead(200,{"Content-Type":"text/html; charset=utf-8","Cache-Control":"no-store","X-Content-Type-Options":"nosniff","Content-Security-Policy":"default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'"});
    return res.end(fs.readFileSync(path.join(__dirname,"tasks.html")));
  }
  if(req.method==="GET"&&url.pathname==="/tasks.js"){
    res.writeHead(200,{"Content-Type":"text/javascript; charset=utf-8","Cache-Control":"no-store","X-Content-Type-Options":"nosniff"});
    return res.end(fs.readFileSync(path.join(__dirname,"tasks.js")));
  }
  json(res, 404, { error: "Not found" });
}

const server = http.createServer(handler);
server.listen(port, host, () => {
  const url = "http://" + host + ":" + port;
  console.log("JARVIS Chat: " + url);
  if (process.platform === "win32" && !process.env.JARVIS_NO_BROWSER) {
    require("node:child_process").spawn("cmd", ["/c", "start", "", url], { windowsHide: true, detached: true, stdio: "ignore" }).unref();
  }
});
function shutdown() {
  server.close();
  bridge.stop();
  process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
module.exports = { server };
