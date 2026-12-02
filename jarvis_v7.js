"use strict";

// ========================================
// JARVIS LOCAL AGENT
// Phiên bản: 7.0.0 (One-shot stabilization)
//
// Kiến trúc:
//   Conversation Context   -> lịch sử hội thoại ngắn hạn (historyTurns)
//   Memory Manager         -> đọc/ghi/cập nhật bộ nhớ, luôn qua MEMORY_RULES và xác minh
//   Memory Extraction      -> đề xuất thông tin đáng lưu, chờ người dùng duyệt
//   Memory Classification  -> chọn file đích (model đề xuất, fallback bằng từ khóa)
//   Memory Deduplication   -> so khớp văn bản + cosine embedding
//   Memory Update          -> chỉ thay thế dòng cũ khi người dùng xác nhận
//   Memory Retrieval       -> tìm theo embedding + từ khóa, có ngưỡng
//   Memory Index           -> memory_index.md (chỉ mục đọc được) và .embeddings.json (cache vector)
//   Agent Loop             -> Filesystem MCP, chặn ghi trực tiếp vào thư mục memory
//
// Nguồn dữ liệu thật: các file Markdown trong memory/. Vector chỉ là cache có thể tái tạo.
// ========================================

const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const {execFile} = require('node:child_process');
const {promisify} = require('node:util');
const crypto = require("node:crypto");
const readline = require("node:readline/promises");
const { LineQueue } = require("./core/line_queue");
const { stdin, stdout } = require("node:process");

const { Client } = require("@modelcontextprotocol/sdk/client/index.js");
const { StdioClientTransport } = require("@modelcontextprotocol/sdk/client/stdio.js");

// ========================================
// CONFIGURATION
// ========================================

const CONFIG = require("./config/runtime").createConfig(__dirname);
const speechFeedback = require("./core/speech_feedback").createSpeechFeedback();
const adaptiveSpeech = process.env.JARVIS_ADAPTIVE_SPEECH === "1";

// Nomic embed v1.5 yêu cầu tiền tố khác nhau cho tài liệu và truy vấn.
const WRITE_TOOLS = new Set([
    "write_file",
    "edit_file",
    "append_file",
    "move_file",
    "copy_file",
    "create_directory"
]);

const STOPWORDS = new Set([
    "là", "và", "của", "có", "không", "được", "một", "những", "này", "các",
    "cho", "với", "tôi", "cậu", "chủ", "jarvis", "gì", "nào", "thì", "đã",
    "đang", "về", "ở", "trong", "bao", "nhiêu", "hãy", "bạn", "mình", "chúng",
    "ta", "ai", "đâu", "khi", "sao", "the", "a", "of", "to", "is"
]);

function jarvisReply(message) {
    const value = String(message ?? "");
    if (process.env.JARVIS_PROTOCOL === "1") {
        console.log("@@JARVIS_REPLY@@ " + JSON.stringify({ id: currentReq?.id ?? null, text: value }));
    } else {
        console.log("\nJARVIS:", value, "\n");
    }
}

// ========================================
// UTILITIES
// ========================================

function stripJarvisPrefix(text) {
    return String(text ?? "")
        .replace(/^\s*JARVIS\s*[,，:：]\s*/i, "")
        .trim();
}
function normalizeText(text) {
    return String(text)
        .toLocaleLowerCase("vi")
        .normalize("NFC")
        .replace(/[^\p{L}\p{N}]+/gu, "");
}

function tokenize(text) {
    return String(text)
        .toLocaleLowerCase("vi")
        .normalize("NFC")
        .split(/[^\p{L}\p{N}]+/u)
        .filter(token => token.length >= 2 && !STOPWORDS.has(token));
}

function keywordScore(query, text) {
    const queryTokens = [...new Set(tokenize(query))];
    if (queryTokens.length === 0) return 0;

    const entryTokens = new Set(tokenize(text));
    const hits = queryTokens.filter(token => entryTokens.has(token)).length;

    return hits / queryTokens.length;
}

function cosine(a, b) {
    if (!a || !b || a.length !== b.length) return 0;

    let dot = 0;
    let normA = 0;
    let normB = 0;

    for (let i = 0; i < a.length; i++) {
        dot += a[i] * b[i];
        normA += a[i] * a[i];
        normB += b[i] * b[i];
    }

    if (normA === 0 || normB === 0) return 0;

    return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

function textHash(text) {
    return crypto.createHash("sha1").update(String(text)).digest("hex");
}

function cleanAnswer(content) {
    if (typeof content !== "string") return "";

    return content
        .replace(/<think>[\s\S]*?<\/think>/gi, "")
        .replace(/<think>[\s\S]*$/gi, "")
        .replace(/<\/think>/gi, "")
        .trim();
}


// Voice-only output: chỉ loại metadata nguồn. KHÔNG giới hạn độ dài:
// độ dài do nội dung và yêu cầu của cậu chủ quyết định.
function compactVoiceAnswer(value) {
    return cleanAnswer(value)
        .replace(/\n\s*Nguồn bộ nhớ\s*:[\s\S]*/iu, "")
        .replace(/\[\s*memory\/[^\]\n]+\]/giu, "")
        .replace(/\(\s*memory\/[^)\n]+\)/giu, "")
        .replace(/\(\s*dòng\s*\d+\s*\)/giu, "")
        .replace(/[ \t]+/gu, " ")
        .replace(/\n{3,}/gu, "\n\n")
        .trim();
}

function parseJsonObject(text) {
    const clean = cleanAnswer(text)
        .replace(/```json|```/gi, "")
        .trim();

    const start = clean.indexOf("{");
    if (start < 0) return null;

    // Tìm dấu đóng ngoặc tương ứng, bỏ qua ngoặc nằm trong chuỗi JSON.
    let depth = 0;
    let inString = false;
    let escaped = false;

    for (let i = start; i < clean.length; i++) {
        const char = clean[i];

        if (inString) {
            if (escaped) {
                escaped = false;
            } else if (char === "\\") {
                escaped = true;
            } else if (char === '"') {
                inString = false;
            }
            continue;
        }

        if (char === '"') {
            inString = true;
        } else if (char === "{") {
            depth++;
        } else if (char === "}") {
            depth--;

            if (depth === 0) {
                const candidate = clean.slice(start, i + 1);

                try {
                    return JSON.parse(candidate);
                } catch {
                    return null;
                }
            }
        }
    }

    return null;
}

// ========================================
// MCP CLIENT
// ========================================

const mcpClient = new Client({
    name: "jarvis-local-agent",
    version: "2.0.0"
});

const {createMcpPool,readConfig:readMcpConfig,sdkConnector}=require("./core/mcp_pool");
const extraMcp=createMcpPool({connect:sdkConnector(Client,StdioClientTransport),log:console.log});
let mcpTools = [];
let apiTools = [];

async function connectMCP() {
    console.log("Đang kết nối Filesystem MCP...");

    const transport = new StdioClientTransport({
        command: "cmd",
        args: [
            "/c",
            "npx",
            "-y",
            "@modelcontextprotocol/server-filesystem",
            CONFIG.projectDir
        ]
    });

    await mcpClient.connect(transport);

    const result = await mcpClient.listTools();
    mcpTools = result.tools;

    apiTools = mcpTools.map(tool => ({
        type: "function",
        function: {
            name: tool.name,
            description: tool.description || "Filesystem MCP tool",
            parameters: tool.inputSchema || {
                type: "object",
                properties: {}
            }
        }
    }));

    const required = ["read_text_file", "edit_file"];
    const missing = required.filter(name => !mcpTools.some(tool => tool.name === name));

    if (missing.length > 0) {
        console.log(`[Cảnh báo] Server MCP thiếu công cụ cần cho bộ nhớ: ${missing.join(", ")}`);
    }

    console.log("Filesystem MCP kết nối thành công!");
    console.log(`Đã nạp ${apiTools.length} công cụ.\n`);
}

function formatToolResult(result) {
    if (result.structuredContent) {
        return JSON.stringify(result.structuredContent);
    }

    if (result.content) {
        return result.content.map(item => {
            if (item.type === "text") return item.text;
            if (item.type === "image") return "[Image content returned]";
            return `[${item.type || "Unknown"} content returned]`;
        }).join("\n");
    }

    return JSON.stringify(result);
}

function extractText(result) {
    if (result.structuredContent) {
        const data = result.structuredContent;

        if (typeof data.content === "string") return data.content;
        if (typeof data.text === "string") return data.text;
    }

    const raw = result.content
        ?.filter(item => item.type === "text")
        .map(item => item.text)
        .join("\n") || "";

    try {
        const parsed = JSON.parse(raw);

        if (typeof parsed.content === "string") return parsed.content;
        if (typeof parsed.text === "string") return parsed.text;
    } catch {}

    return raw;
}

// Gọi MCP trực tiếp. Chỉ dùng nội bộ bởi Memory Manager (không bị chặn ghi memory).
async function callMcp(name, args) {
    const result = await mcpClient.callTool({
        name,
        arguments: args
    });

    if (result.isError) {
        throw new Error(
            result.content?.map(item => item.text || "").join("\n") ||
            "MCP tool execution failed"
        );
    }

    return result;
}

// Gọi cho model: chặn công cụ ghi chạm vào thư mục memory.
function touchesMemoryDir(value) {
    if (typeof value !== "string") return false;
    return /(^|[\\/])memory([\\/]|$)/i.test(value.replace(/^\.?[\\/]*/, ""));
}

async function executeTool(name, args = {}) {
    if (!mcpTools.some(tool => tool.name === name)) {
        throw new Error(`Công cụ không tồn tại: ${name}`);
    }

    if (WRITE_TOOLS.has(name) && [args.path, args.source, args.destination].some(touchesMemoryDir)) {
        throw new Error("Không ghi trực tiếp vào thư mục memory bằng công cụ file. Hãy dùng quy trình ghi nhớ.");
    }

    return callMcp(name, args);
}

async function readMemoryFile(filePath) {
    if (process.env.JARVIS_SKIP_MCP === "1") {
        // Chỉ dành cho test khi không có MCP: đọc trực tiếp, chỉ đọc, không ghi.
        return fs.promises.readFile(path.join(CONFIG.projectDir, filePath), "utf8");
    }
    const result = await callMcp("read_text_file", { path: filePath });
    return extractText(result);
}

// ========================================
// LOCAL TOOLS
// ========================================

const localTools = [
    {
        type: "function",
        function: {
            name: "get_time",
            description: "Lấy thời gian hiện tại của máy tính.",
            parameters: {
                type: "object",
                properties: {},
                required: []
            }
        }
    }
];

function executeLocalTool(name) {
    if (name === "get_time") {
        return {
            time: new Date().toLocaleString("vi-VN"),
            timezone: Intl.DateTimeFormat().resolvedOptions().timeZone
        };
    }

    throw new Error(`Không tìm thấy local tool: ${name}`);
}

// ========================================
// LM STUDIO API
// ========================================

const baseModelAdapter = require("./adapters/local_model").createLocalModelAdapter(CONFIG);
const modelScheduler = require("./core/model_scheduler").createModelScheduler(baseModelAdapter);
const {chat, chatStream, chatCompletionStream, embedTexts} = modelScheduler;
const {ModelOutputError, createThinkFilter} = baseModelAdapter;
const visionRuntime=require('./core/vision_runtime').createVisionRuntime({
    config:CONFIG,
    modelKey:CONFIG.visionModel,
    contextLength:CONFIG.visionContextTokens,
    schedule:(callback,options)=>modelScheduler.schedule(callback,options),
    transcribeAudio:async({path:audioPath,signal})=>{
        const python=process.env.JARVIS_STT_PYTHON||path.join(__dirname,'.venv','Scripts','python.exe');
        const run=promisify(execFile);
        const {stdout}=await run(python,[path.join(__dirname,'voice','transcribe_media.py'),audioPath],{
            windowsHide:true,timeout:180000,maxBuffer:2*1024*1024,signal,
            env:{...process.env,JARVIS_VOICE_OFFLINE:'1',HF_HUB_OFFLINE:'1',TRANSFORMERS_OFFLINE:'1',JARVIS_STT_DEVICE:'cpu',JARVIS_STT_COMPUTE_TYPE:'int8'}
        });
        return JSON.parse(stdout.trim());
    }
});

// ========================================
// VECTOR CACHE (có thể xóa và tái tạo bất cứ lúc nào)
// ========================================

const memory = require("./core/memory_service").createMemoryService({CONFIG, fs, path, chat, chatStream, embedTexts, ModelOutputError, readMemoryFile, callMcp, hasMcpTool: name => mcpTools.some(tool => tool.name === name), stripJarvisPrefix, normalizeText, keywordScore, cosine, textHash, cleanAnswer, parseJsonObject, compactVoiceAnswer, isMcpToolQuestion});
const { parseEntries, parseApproval, isMemoryQuestion, memoryQuestionKind, isBroadMemoryQuery, isMemoryListQuestion, listTopic, isSameAgentRuntimeFact, shouldExtract, extractMemoryContent, classifyMemory, findSensitive, normalizeCategory, validateCandidates, readModelJson, resolvePendingDecision, rankEntries, buildRetrievalQuery, memoryTopic, isMemorySourceQuestion, validateRetrievalEvidence, insufficientMemoryAnswer, isProjectPriority, detectPriorityConflict, decideMemoryIntegrity, isMemoryDecisionStatement, isPotentialMemoryDecision, validateSemanticIntent, resolvePriorityFallback, validateRelation, memoryFactSlot, independentMemorySlots, memoryMaintenance, triage, answerFromMemory, loadVectorCache, searchMemory, handleExplicitWrite, requiresFileTools, requiresTimeTool, commit, proposeSemanticPriority, proposeFromConversation } = memory;

function isMcpToolQuestion(input) {
    const text = stripJarvisPrefix(input).trim();
    return /^\/tools$/i.test(text) ||
        /(?:công cụ|tools?).*(?:mcp|filesystem)|(?:mcp|filesystem).*(?:công cụ|tools?)/iu.test(text);
}

const {readHistory,saveHistory,record} = require("./core/conversation").createConversation(CONFIG);
function commandReply(input) {
    const cmd = input.trim().toLowerCase();
    if (cmd === "/tools") return listMcpTools();
    if (cmd === "/help") return "Lệnh: /help, /tools, /status, /history clear, /memory audit, /memory backup, exit";
    if (cmd === "/status") return `JARVIS v7.0 | MCP: ${mcpTools.length} công cụ | MCP extra: ${extraMcp.capabilities().length} | Unified Tool Agent | Memory: ${CONFIG.autoExtract ? "on" : "off"} | History: ${readHistory().length / 2} lượt`;
    if (cmd.startsWith("/")) return `Lệnh không hợp lệ: ${input}. Gõ /help để xem lệnh.`;
    return null;
}
function listMcpTools() {
    const extra=extraMcp.capabilities();
    if (!mcpTools.length && !extra.length) return "Chưa có công cụ MCP nào được kết nối.";
    return `Đã kết nối ${mcpTools.length} công cụ MCP:\n` +
        mcpTools.map((item, index) => `${index + 1}. ${item.name}`).join("\n") + (extra.length ? "\nMCP extra (approved):\n" + extra.map(t=>t.name).join("\n") : "");
}

// ========================================
// JARVIS v6 - LM STUDIO SDK AGENT + MCP GATEWAY
// ========================================
function safeProjectPath(value, forWrite = false) {
    if (typeof value !== "string" || !value.trim()) throw new Error("Thiếu đường dẫn.");
    const root = path.resolve(CONFIG.projectDir);
    const resolved = path.resolve(root, value);
    const rel = path.relative(root, resolved);
    if (rel === ".." || rel.startsWith(".." + path.sep) || path.isAbsolute(rel)) {
        throw new Error("Đường dẫn nằm ngoài thư mục dự án.");
    }
    // Chặn symlink dẫn ra ngoài thư mục dự án; với file mới, kiểm tra thư mục cha gần nhất tồn tại.
    let ancestor = resolved;
    while (!fs.existsSync(ancestor)) {
        const parent = path.dirname(ancestor);
        if (parent === ancestor) throw new Error("Không xác minh được đường dẫn.");
        ancestor = parent;
    }
    const realRoot = fs.realpathSync(root);
    const realAncestor = fs.realpathSync(ancestor);
    const realRel = path.relative(realRoot, realAncestor);
    if (realRel === ".." || realRel.startsWith(".." + path.sep) || path.isAbsolute(realRel)) {
        throw new Error("Đường dẫn liên kết ra ngoài thư mục dự án.");
    }
    if (forWrite) {
        if (fs.existsSync(resolved) && fs.lstatSync(resolved).isSymbolicLink()) throw new Error("Không ghi qua symlink.");
        const memoryRoot = path.join(root, "memory");
        const memRel = path.relative(memoryRoot, resolved);
        if (memRel === "" || (!memRel.startsWith(".." + path.sep) && memRel !== ".." && !path.isAbsolute(memRel))) {
            throw new Error("Agent không được ghi trực tiếp vào memory/. Hãy dùng Memory Manager.");
        }
        const realMemory = fs.existsSync(memoryRoot) ? fs.realpathSync(memoryRoot) : memoryRoot;
        const realMemRel = path.relative(realMemory, realAncestor);
        if (realMemRel === "" || (!realMemRel.startsWith(".." + path.sep) && realMemRel !== ".." && !path.isAbsolute(realMemRel))) {
            throw new Error("Không được ghi vào memory/ qua đường dẫn liên kết.");
        }
    }
    return resolved;
}

// ========================================
// AGENT LOOP
// ========================================

const {createTaskWorkflow,createVerified,isTaskCommand,preflightOutputs,readBoundedText}=require('./core/task_workflow');
const taskWorkflow=createTaskWorkflow();
const confirmedActions=require('./core/confirmed_action').createConfirmedAction();
const isConfirmedActionCommand=value=>/^\s*(?:(?:confirm action|xác nhận thao tác|cancel action|hủy thao tác)\s+[a-f0-9]{16})\s*$/iu.test(String(value));
async function handleConfirmedAction(command,voice,signal){
    taskWorkflow.clear();
    return confirmedActions.handle(command,{voice,signal,checkAbort:throwIfAborted});
}
async function handleTaskCommand(command,voice,signal){
    confirmedActions.clear();
    const allowed=JSON.parse(fs.readFileSync(path.join(__dirname,'config/mcp_permissions.json'),'utf8')).allowed;
    if (!Array.isArray(allowed)||!allowed.includes('read_text_file')||!allowed.includes('write_file')) return 'Quyền đọc/ghi tác vụ chưa được bật.';
    return taskWorkflow.handle(command,{voice,signal,chat,checkAbort:throwIfAborted,
        preflight:plan=>preflightOutputs(CONFIG.projectDir,plan),
        read:file=>readBoundedText(safeProjectPath(file)),
        create:(name,text)=>createVerified(CONFIG.projectDir,name,text)});
}
async function runAgent(userInput, history, voiceMode = false, onChunk = null, signal = undefined, allowClarification = true, background = false, onEvidence = null) {
    userInput = require("./core/tool_agent").currentCommand(userInput, voiceMode);
    throwIfAborted(signal);
    if(background){
        const agent=require('./core/tool_agent');
        if(voiceMode||!agent.requestedWeb(userInput))throw Error('Background tasks are restricted to explicitly requested read-only web work.');
        const ctx={chat,chatStream,chatCompletionStream,onChunk:null,onEvidence,checkAbort:throwIfAborted,projectDir:CONFIG.projectDir,signal,voice:false,maxTokens:CONFIG.maxTokens,maxAgentSteps:CONFIG.maxAgentSteps,maxWebAgentSteps:CONFIG.maxWebAgentSteps,historyTokenBudget:CONFIG.historyTokenBudget,modelCapabilities:CONFIG.modelCapabilities,wantsFiles:false,wantsTime:false,memoryQuestion:()=>false,background:true};
        return agent.runToolAgent(userInput,[],ctx);
    }
    if (isConfirmedActionCommand(userInput)) return handleConfirmedAction(userInput,voiceMode,signal);
    confirmedActions.clear();
    if (isTaskCommand(userInput)) return handleTaskCommand(userInput,voiceMode,signal);
    taskWorkflow.clear();
    if (/^(?:stop|dừng|dừng lại|ngừng|im đi)[.!?]*$/iu.test(userInput)) return "Đã dừng.";

    const direct = commandReply(userInput);
    if (direct !== null) return direct;
    if (isMcpToolQuestion(userInput)) return listMcpTools();

    // 1. Yêu cầu ghi nhớ rõ ràng
    const explicitContent = extractMemoryContent(userInput);

    if (explicitContent) {
        console.log("\n[Memory Manager] Yêu cầu ghi nhớ rõ ràng.");
        return handleExplicitWrite(explicitContent);
    }

    // 3. Shared tool-aware Agent for both Chat and Voice. Memory remains a dedicated service.
    const wantsFiles = requiresFileTools(userInput);
    const ctx = {
        chat, chatStream, chatCompletionStream, onChunk, checkAbort: throwIfAborted, projectDir: CONFIG.projectDir,
        signal, voice: voiceMode, maxTokens: CONFIG.maxTokens, maxAgentSteps:CONFIG.maxAgentSteps,maxWebAgentSteps:CONFIG.maxWebAgentSteps, historyTokenBudget: CONFIG.historyTokenBudget, modelCapabilities:CONFIG.modelCapabilities,
        prepareAction: payload=>confirmedActions.prepare(payload),
        observeDesktop: process.platform==='win32'&&process.env.JARVIS_COMPUTER_AWARENESS==='1'
            ? (scope,options={})=>require('./plugins/computer_awareness').observe(scope,{...options,signal}) : undefined,
        wantsFiles, wantsTime: requiresTimeTool(userInput), memoryQuestion: isMemoryQuestion,
        retrievalQuery: buildRetrievalQuery,
        semanticMemoryRoute: process.env.JARVIS_SEMANTIC_MEMORY === '1' ? memory.semanticMemoryRoute : undefined,
        routeRecovery: process.env.JARVIS_ROUTE_RECOVERY === '1' ? {overlap:memory.memoryOverlap,get:memory.getRouteCorrection,save:memory.saveRouteCorrection} : undefined,
        validateMemoryEvidence: validateRetrievalEvidence,
        insufficientMemoryAnswer,
        getTime: () => executeLocalTool("get_time"),
        peekMemory: query => memory.peekMemory(query),
        recallMemory: async ({query}) => {
            throwIfAborted(signal);
            const hits = await searchMemory(query);
            throwIfAborted(signal);
            return require('./core/context_budget').boundedEvidence(hits).map(h=>({text:h.text, file:h.file, line:h.line, source_type:h.source_type}));
        }
    };
    if(adaptiveSpeech && voiceMode && allowClarification) {
        ctx.clarifySpeech=args=>speechFeedback.offer(userInput,args);
        ctx.speechSuggestions=async heard=>(await memory.speechMemory.suggest(heard)).map(x=>x.text);
    }
    // Retain existing filesystem permission gate and no-overwrite rules.
    const handlers = {};
    if (wantsFiles) handlers.read_text_file = async ({path: file}) =>
        extractText(await callMcp("read_text_file", {path: safeProjectPath(file)}));
    if (wantsFiles) handlers.list_directory = async ({path: dir}) =>
        formatToolResult(await callMcp("list_directory", {path: safeProjectPath(dir)}));
    if (wantsFiles) handlers.write_file = async ({path: file, content}) => {
        if (!/(?:ghi|tạo|lưu|sửa|chỉnh)/iu.test(userInput)) throw new Error("Người dùng chưa yêu cầu ghi file rõ ràng.");
        const target = safeProjectPath(file, true);
        if (fs.existsSync(target)) throw new Error("File đã tồn tại; không tự ghi đè.");
        throwIfAborted(signal);
        await callMcp("write_file", {path: target, content});
        const saved = await fs.promises.readFile(target, "utf8");
        if (saved !== content) throw new Error("Không xác minh được nội dung file vừa ghi.");
        return "Đã tạo và xác minh file trong thư mục dự án.";
    };
    const allowed = JSON.parse(fs.readFileSync(path.join(__dirname, "config/mcp_permissions.json"), "utf8")).allowed;
    ctx.extraMcpCapabilities = extraMcp.capabilities();
    ctx.mcpCapabilities = require("./core/mcp_gateway").discoverMcpTools(mcpTools, handlers, allowed);
    return require("./core/tool_agent").runToolAgent(userInput, history, ctx);

}

// ========================================
// MAIN
// ========================================

async function main() {
    const protocol = process.env.JARVIS_PROTOCOL === "1";
    const lines = new LineQueue(stdin, { onControl: handleControlLine });

    console.log("================================");
    console.log("       JARVIS LOCAL AGENT");
    console.log("[TOOL AGENT] unified-v1");
    console.log("[TOOL AGENT] Adaptive Speech:",adaptiveSpeech?"ON":"OFF");
    console.log("[TOOL AGENT] Computer Awareness:",process.platform==="win32"&&process.env.JARVIS_COMPUTER_AWARENESS==="1"?"ON":"OFF");
    console.log("================================");

    try {
        if (process.env.JARVIS_SKIP_MCP === "1") console.log("[MCP] Bỏ qua kết nối MCP (JARVIS_SKIP_MCP=1).");
        else {
            await connectMCP();
            try { await extraMcp.start(readMcpConfig(__dirname)); }
            catch { console.log("[MCP POOL] Invalid configuration; extra servers disabled"); }
        }
        await loadVectorCache();

        console.log("JARVIS đã sẵn sàng.");
        if (protocol) console.log("@@JARVIS_READY@@");
        console.log("Gõ exit để thoát.\n");

        const history = readHistory();
        console.log(`[History] Đã tải ${history.length / 2} lượt gần nhất.`);

        while (true) {
            if (!protocol) process.stdout.write("Cậu chủ: ");
            const raw = await lines.next();
            if (raw === null) break;
            const req = parseRequestLine(raw);
            if (req === null) continue;
            if (!req.voice && req.text.toLowerCase() === "exit") break;
            await handleRequest(req, history);
        }
    } catch (error) {
        console.error("\n[MCP CONNECTION ERROR]", error);
    } finally {
        lines.close();
        try {
            await extraMcp.close();
            await mcpClient.close();
        } catch {}
    }
}

// ========================================
// REQUEST PROTOCOL (giao thức với core/bridge.js)
// ========================================

const cancelledIds = new Set();
let currentReq = null; // {id, controller, voice} khi đang xử lý một yêu cầu

function handleControlLine(line) {
    const m = /^@@CANCEL@@\s*(.*)$/.exec(line);
    if (!m) return false;
    let id = null;
    try {
        id = JSON.parse(m[1]).id;
    } catch {}
    if (currentReq && id === currentReq.id) {
        currentReq.controller.abort();
    } else if (id) {
        // Yêu cầu chưa tới lượt: ghi nhớ để bỏ qua khi đến lượt.
        if (cancelledIds.size > 200) cancelledIds.clear();
        cancelledIds.add(id);
    }
    return true;
}

function parseRequestLine(raw) {
    const line = String(raw).trim();
    if(line.startsWith("@@MEDIA@@ ")){
        try{
            const o=JSON.parse(line.slice(10));
            const question=typeof o.question==='string'?o.question.trim():'';
            const mediaPath=typeof o.path==='string'?o.path:'';
            const mimeType=typeof o.mimeType==='string'?o.mimeType.toLowerCase():'';
            if(!question||question.length>4000||!mediaPath||mediaPath.length>2048||!mimeType)
                return {id:o.id?String(o.id):null,text:'',error:'Yêu cầu media không hợp lệ'};
            return {id:o.id?String(o.id):null,text:question,mediaPath,mimeType,voice:false,stream:o.stream===true};
        }catch{return {id:null,text:'',error:'Yêu cầu media không đúng định dạng JSON'};}
    }
    if (line.startsWith("@@REQ@@ ")) {
        try {
            const o = JSON.parse(line.slice(8));
            return { id: o.id ? String(o.id) : null, text: String(o.text || "").trim(), voice: !!o.voice, stream: !!o.stream || !!o.voice, background:o.background===true };
        } catch {
            return { id: null, text: "", voice: false, error: "Yêu cầu không đúng định dạng JSON" };
        }
    }
    if (!line) return null;
    if (line.startsWith("@VOICE_SHORT@ ")) {
        return { id: null, text: line.slice("@VOICE_SHORT@ ".length).trim(), voice: true };
    }
    return { id: null, text: line, voice: false };
}

function emitDone(req, payload) {
    if (process.env.JARVIS_PROTOCOL === "1") {
        console.log("@@JARVIS_DONE@@ " + JSON.stringify({ id: req.id, ...payload }));
    }
}

function emitNotice(req,text) {
    if (!text) return;
    if (process.env.JARVIS_PROTOCOL === "1") console.log("@@JARVIS_NOTICE@@ " + JSON.stringify({id:req.id,text:String(text).slice(0,12000)}));
    else console.log("\nJARVIS:\n"+text+"\n");
}

function throwIfAborted(signal) {
    if (signal && signal.aborted) {
        const error = new Error("Yêu cầu đã bị hủy");
        error.name = "AbortError";
        throw error;
    }
}

async function handleRequest(req, history) {
    if (req.error) {
        emitDone(req, { status: "error", error: req.error });
        return;
    }
    if (!req.text) {
        emitDone(req, { status: "error", error: "Câu hỏi rỗng" });
        return;
    }
    if(req.background&&(!req.id||req.voice||req.stream||!require('./core/tool_agent').requestedWeb(req.text))){
        emitDone(req,{status:'error',error:'Background mode accepts only explicit, non-streaming read-only web requests.'});
        return;
    }
    if (req.id && cancelledIds.delete(req.id)) {
        emitDone(req, { status: "cancelled" });
        return;
    }
    const controller = new AbortController();
    currentReq = { id: req.id, controller, voice: req.voice };
    try {
        await processInput(req, controller.signal, history);
        emitDone(req, { status: "ok" });
    } catch (error) {
        if (controller.signal.aborted || error.name === "AbortError") {
            console.log("[JARVIS] Yêu cầu đã được hủy.");
            emitDone(req, { status: "cancelled" });
        } else {
            // Lỗi thật: ghi rõ trong log và báo về phía client, không thay bằng câu trả lời giả.
            console.error("\n[JARVIS ERROR]", error.message, "\n");
            emitDone(req, { status: "error", error: error.message });
            if (process.env.JARVIS_PROTOCOL !== "1") console.log("\nLỗi xử lý:", error.message, "\n");
        }
    } finally {
        currentReq = null;
    }
}

async function processInput(req, signal, history) {
    let input = req.text;
    if(req.mediaPath){
        if(process.env.JARVIS_PROTOCOL!=='1'||req.voice||req.background)throw new Error('Media analysis is available only through the local streaming API.');
        const allowedTypes=new Set(['image/jpeg','image/png','image/webp','video/mp4','video/webm','video/quicktime','video/x-matroska']);
        if(!allowedTypes.has(req.mimeType))throw new Error('Unsupported media type.');
        const root=path.resolve(process.env.JARVIS_MEDIA_TEMP_ROOT||path.join(os.tmpdir(),'ben-media-uploads'));
        const target=path.resolve(req.mediaPath),relative=path.relative(root,target);
        if(relative==='..'||relative.startsWith('..'+path.sep)||path.isAbsolute(relative))throw new Error('Media path is outside the temporary upload area.');
        const stat=fs.lstatSync(target);
        const maxBytes=req.mimeType.startsWith('image/')?20*1024*1024:32*1024*1024;
        if(!stat.isFile()||stat.isSymbolicLink()||stat.size<1||stat.size>maxBytes)throw new Error('Media file is outside the configured size limit.');
        const realRoot=fs.realpathSync(root),realTarget=fs.realpathSync(target),realRelative=path.relative(realRoot,realTarget);
        if(realRelative==='..'||realRelative.startsWith('..'+path.sep)||path.isAbsolute(realRelative))throw new Error('Media file resolves outside the temporary upload area.');
        const onChunk=req.stream?(text)=>{if(!signal.aborted)console.log('@@JARVIS_CHUNK@@ '+JSON.stringify({id:req.id,text:String(text)}));}:undefined;
        const result=await visionRuntime.analyze({buffer:await fs.promises.readFile(target),mimeType:req.mimeType,question:input,signal,onChunk,onTiming:metrics=>console.log('[MEDIA TIMING] '+JSON.stringify(metrics))});
        throwIfAborted(signal);
        jarvisReply(result.text);
        return;
    }
    if(req.background){
        const answer=await runAgent(input,[],false,null,signal,false,true,item=>{
            if(process.env.JARVIS_PROTOCOL==='1')console.log('@@JARVIS_EVIDENCE@@ '+JSON.stringify({id:req.id,item}));
        });
        throwIfAborted(signal);
        if(!String(answer||'').trim())throw new ModelOutputError('Background task produced no answer.');
        jarvisReply(answer);
        return;
    }
    const voiceMode = req.voice;
    const feedback=adaptiveSpeech?speechFeedback.take(input,voiceMode):null;
    if(feedback?.reply){jarvisReply(feedback.reply);return;}
    if(feedback?.command) input=feedback.command;
    const protocol = process.env.JARVIS_PROTOCOL === "1";
    const taskCommand=require('./core/tool_agent').currentCommand(input);
    if(isConfirmedActionCommand(taskCommand)){
        jarvisReply(await handleConfirmedAction(taskCommand,voiceMode,signal));
        return;
    }
    confirmedActions.clear();
    if(isTaskCommand(taskCommand)){
        jarvisReply(await handleTaskCommand(taskCommand,voiceMode,signal));
        return;
    }
    taskWorkflow.clear();

    if (input.toLowerCase() === "/history clear") {
        history.length = 0;
        saveHistory(history);
        jarvisReply("Đã xóa lịch sử hội thoại ngắn hạn. Không thay đổi memory/.");
        return;
    }
    if (input === "/memory audit" || input === "/memory backup") {
        jarvisReply(await memoryMaintenance(input.endsWith("audit") ? "audit" : "backup"));
        return;
    }

    const decision = resolvePendingDecision(memory.getPending(), input);
    if (decision.action === "approve") {
        const reply = await commit(decision.items, "user_confirmed");
        memory.clearPending();
        jarvisReply(reply);
        return;
    }
    if (decision.action === "reject") {
        memory.clearPending();
        jarvisReply("Đã bỏ qua, tôi không lưu gì thêm.");
        return;
    }
    if (decision.action === "invalid_selection") {
        jarvisReply("Không có mục nào khớp với số đã chọn. Đề xuất vẫn được giữ.");
        return;
    }
    if (decision.action === "keep") {
        // v5: mọi câu mới đều hủy phê duyệt cũ, tránh "lưu" nhầm đề xuất.
        memory.clearPending();
    }

    // Memory Intent Router: quyết định mới được xử lý trước Agent Loop.
    if (CONFIG.autoExtract && isPotentialMemoryDecision(input)) {
        console.log("\n[Semantic Memory Router] Đang phân tích quyết định...");
        let routed;
        try {
            routed = await proposeSemanticPriority(input);
        } catch (error) {
            console.log("[Semantic Memory Router] Không phân tích được: " + error.message);
            routed = { handled: true, reply: "Tôi chưa xác minh được quyết định này. Cậu chủ vui lòng diễn đạt rõ ưu tiên mới; chưa có gì được lưu." };
        }
        if (routed.handled) {
            jarvisReply(routed.reply);
            return;
        }
    }

    // Voice qua giao thức: mọi token từ LM Studio được đẩy ra ngay (CHUNK) để client TTS bắt đầu sớm.
    let streamChunkCount = 0;
    const onChunk = (req.stream || voiceMode) && protocol
        ? (token) => {
            if (!signal.aborted) { streamChunkCount++; console.log("@@JARVIS_CHUNK@@ " + JSON.stringify({ id: req.id, text: token })); }
        }
        : null;

    if(process.env.JARVIS_DEBUG==='1') console.log('[TURN BEGIN]',JSON.stringify({id:req.id,voice:voiceMode}));
    const rawAnswer = await runAgent(input, history, voiceMode, onChunk, signal,!feedback?.record);
    if(onChunk&&streamChunkCount===0&&rawAnswer)onChunk(rawAnswer);
    if(process.env.JARVIS_DEBUG==='1') console.log('[TURN END]',JSON.stringify({id:req.id}));
    throwIfAborted(signal);
    const answer = voiceMode && streamChunkCount === 0 ? compactVoiceAnswer(rawAnswer) : rawAnswer;
    if (!answer || !String(answer).trim()) {
        throw new ModelOutputError("Model không trả về nội dung cho yêu cầu này.");
    }
    if(feedback?.record){
        try{await memory.speechMemory.confirm(feedback.record);}
        catch(error){console.error('[SPEECH MEMORY] Save failed:',error.message);}
    }
    jarvisReply(answer);

    record(history, input, answer);

    if (CONFIG.autoExtract && !voiceMode && !input.startsWith("/") && !requiresFileTools(input) && !isMcpToolQuestion(input) && !require("./core/tool_agent").apparentAction(require("./core/tool_agent").currentCommand(input)) && shouldExtract(input)) {
        const extractionInput=input, noticeRequest={id:req.id};
        void modelScheduler.withPriority('background',async()=>{
            const proposal=await proposeFromConversation(extractionInput);
            if(proposal)emitNotice(noticeRequest,proposal);
        }).catch(error=>console.warn('[MEMORY EXTRACTION] deferred work failed',error.name||'error'));
    }
}

module.exports = {
    normalizeText,
    tokenize,
    keywordScore,
    cosine,
    parseEntries,
    parseJsonObject,
    parseApproval,
    isMemoryQuestion,
    memoryQuestionKind,
    isBroadMemoryQuery,
    isMemoryListQuestion,
    listTopic,
    isSameAgentRuntimeFact,
    shouldExtract,
    extractMemoryContent,
    classifyMemory,
    findSensitive,
    touchesMemoryDir,
    normalizeCategory,
    validateCandidates,
    readModelJson,
    resolvePendingDecision,
    rankEntries,
    buildRetrievalQuery,
    memoryTopic,
    isMemorySourceQuestion,
    validateRetrievalEvidence,
    insufficientMemoryAnswer,
    isProjectPriority,
    detectPriorityConflict,
    decideMemoryIntegrity,
    isMemoryDecisionStatement,
    isPotentialMemoryDecision,
    validateSemanticIntent,
    resolvePriorityFallback,
    validateRelation,
    memoryFactSlot,
    independentMemorySlots,
    memoryMaintenance,
    triage,
    chat,
    runAgent,
    chatStream,
    chatCompletionStream,
    compactVoiceAnswer,
    createThinkFilter,
    ModelOutputError,
    answerFromMemory,
    diagnosticMemory: {peek:query=>memory.peekMemory(query),search:query=>memory.searchMemory(query),loadCache:()=>memory.loadVectorCache(),semanticRoute:memory.semanticMemoryRoute,semanticEvidence:memory.semanticEvidenceCheck,overlap:memory.memoryOverlap,getCorrection:memory.getRouteCorrection,saveCorrection:memory.saveRouteCorrection}
};

if (require.main === module) {
    main();
}
