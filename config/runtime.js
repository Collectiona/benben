"use strict";
function createConfig(projectDir, env = process.env) {
const positiveInt = (value,fallback) => Number.isSafeInteger(Number(value)) && Number(value) > 0 ? Number(value) : fallback;
const contextWindowTokens = positiveInt(env.JARVIS_LLM_CONTEXT_TOKENS,8192);
const requestedMaxTokens = positiveInt(env.JARVIS_LLM_MAX_TOKENS,512);
const maxTokens = Math.min(requestedMaxTokens,Math.max(64,contextWindowTokens-256));
const requestedHistoryBudget = positiveInt(env.JARVIS_HISTORY_TOKEN_BUDGET,1800);
const historyTokenBudget = Math.min(requestedHistoryBudget,Math.max(128,contextWindowTokens-maxTokens-1024));
let chatTemplateKwargs = {};
const templateRaw = env.JARVIS_LLM_CHAT_TEMPLATE_KWARGS;
if (templateRaw) {
    try {
        const parsed = JSON.parse(templateRaw);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error();
        chatTemplateKwargs = parsed;
    } catch { throw new Error('JARVIS_LLM_CHAT_TEMPLATE_KWARGS must be a JSON object'); }
}
const requestedAgentSteps = Number(env.JARVIS_AGENT_MAX_STEPS);
const maxAgentSteps = Number.isInteger(requestedAgentSteps) ? Math.min(8,Math.max(1,requestedAgentSteps)) : 3;
const requestedWebSteps = Number(env.JARVIS_WEB_AGENT_MAX_STEPS);
const maxWebAgentSteps = Number.isInteger(requestedWebSteps) ? Math.min(8,Math.max(1,requestedWebSteps)) : 8;
return {
    chatUrl: env.JARVIS_LM_CHAT_URL || "http://127.0.0.1:1234/v1/chat/completions",
    embeddingsUrl: env.JARVIS_LM_EMBED_URL || "http://127.0.0.1:1234/v1/embeddings",
    model: env.JARVIS_LLM_MODEL || "qwen3-4b",
    visionModel: env.JARVIS_VISION_MODEL || "",
    visionContextTokens: positiveInt(env.JARVIS_VISION_CONTEXT_TOKENS,4096),
    embeddingModel: env.JARVIS_EMBED_MODEL || "text-embedding-nomic-embed-text-v1.5",
    chatTemplateKwargs,
    modelCapabilities: Object.freeze({
        protocol: env.JARVIS_LLM_PROTOCOL || 'openai-chat-completions',
        toolCalling: env.JARVIS_LLM_TOOL_CALLING !== '0',
        streaming: env.JARVIS_LLM_STREAMING !== '0',
        vision: env.JARVIS_LLM_VISION === '1',
        contextWindowTokens
    }),
    projectDir: env.JARVIS_PROJECT_DIR || projectDir,
    maxAgentSteps,
    maxWebAgentSteps,
    maxTokens,
    extractMaxTokens: 400,
    historyTurns: 6,
    archiveHistory: env.JARVIS_ARCHIVE_HISTORY === '1',
    historyTokenBudget,
    embeddingBatchSize: 16,
    retrieveTopK: 5,
    retrieveSemanticMin: 0.55,   // cosine tối thiểu để coi là liên quan (cần tinh chỉnh khi test)
    retrieveKeywordMin: 0.6,     // strong lexical overlap
    retrievePhraseMin: 0.30,     // weaker overlap requires a shared adjacent phrase; provisional
    duplicateMin: 0.92,          // cosine >= ngưỡng này: coi là trùng
    updateMin: 0.80,             // cosine trong [updateMin, duplicateMin): có thể là bản cập nhật
    extractMinChars: 25,
    autoExtract: env.JARVIS_AUTO_EXTRACT !== '0',
    debugMemory: false,       // chỉ log số đếm và mã lý do, không log nội dung
    pendingTurns: 3,         // đề xuất chờ duyệt tồn tại tối đa số lượt này
    semanticDedupMin: 0.72,
    semanticMaxComparisons: 3
};
}
module.exports = {createConfig};
