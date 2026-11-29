"use strict";
function createConfig(projectDir, env = process.env) {
return {
    chatUrl: env.JARVIS_LM_CHAT_URL || "http://127.0.0.1:1234/v1/chat/completions",
    embeddingsUrl: env.JARVIS_LM_EMBED_URL || "http://127.0.0.1:1234/v1/embeddings",
    model: env.JARVIS_LLM_MODEL || "qwen3-4b",
    embeddingModel: env.JARVIS_EMBED_MODEL || "text-embedding-nomic-embed-text-v1.5",
    projectDir: env.JARVIS_PROJECT_DIR || projectDir,
    maxIterations: 8,
    maxTokens: 512,
    extractMaxTokens: 400,
    historyTurns: 6,
    archiveHistory: env.JARVIS_ARCHIVE_HISTORY === '1',
    historyTokenBudget: 1800,
    embeddingBatchSize: 16,
    retrieveTopK: 5,
    retrieveSemanticMin: 0.55,   // cosine tối thiểu để coi là liên quan (cần tinh chỉnh khi test)
    retrieveKeywordMin: 0.6,     // strong lexical overlap
    retrievePhraseMin: 0.30,     // weaker overlap requires a shared adjacent phrase; provisional
    duplicateMin: 0.92,          // cosine >= ngưỡng này: coi là trùng
    updateMin: 0.80,             // cosine trong [updateMin, duplicateMin): có thể là bản cập nhật
    extractMinChars: 25,
    autoExtract: true,
    debugMemory: false,       // chỉ log số đếm và mã lý do, không log nội dung
    pendingTurns: 3,         // đề xuất chờ duyệt tồn tại tối đa số lượt này
    semanticDedupMin: 0.72,
    semanticMaxComparisons: 3
};
}
module.exports = {createConfig};
