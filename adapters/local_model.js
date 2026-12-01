"use strict";
function normalizeMessages(messages) {
    const system = messages.filter(m => m.role === "system");
    const rest = messages.filter(m => m.role !== "system");

    return system.length
        ? [{ role: "system", content: system.map(m => m.content).join("\n\n") }, ...rest]
        : rest;
}

function cleanAnswer(content) {
    if (typeof content !== "string") return "";

    return content
        .replace(/<think>[\s\S]*?<\/think>/gi, "")
        .replace(/<think>[\s\S]*$/gi, "")
        .replace(/<\/think>/gi, "")
        .trim();
}



function createLocalModelAdapter(CONFIG, env = process.env) {
    const mode = env.JARVIS_LLM_THINKING_OPTION || (/qwen3/i.test(CONFIG.model) ? "qwen" : "none");
    if (!["qwen", "none"].includes(mode)) throw new Error("Invalid JARVIS_LLM_THINKING_OPTION");
    const thinkingOptions = mode === "qwen" ? {chat_template_kwargs:{enable_thinking:false}} : {};
async function chat(messages, { tools = [], forceTool = false, temperature = 0.2, maxTokens = CONFIG.maxTokens, signal = undefined } = {}) {
    const body = {
        model: CONFIG.model,
        messages: normalizeMessages(messages),
        temperature,
        max_tokens: maxTokens,
        ...thinkingOptions
    };

    if (tools.length > 0) {
        body.tools = tools;
        body.tool_choice = forceTool ? "required" : "auto";
    }

    const response = await fetch(CONFIG.chatUrl, {
        method: "POST",
        headers: {
            "Content-Type": "application/json"
        },
        body: JSON.stringify(body),
        signal
    });

    if (!response.ok) {
        throw new Error(`Local model API lỗi: ${response.status} ${await response.text()}`);
    }

    const data = await response.json();
    const message = data.choices?.[0]?.message;

    if (!message) {
        throw new Error("Model không trả về message hợp lệ.");
    }

    Object.defineProperty(message, "finishReason", {
        value: data.choices?.[0]?.finish_reason ?? null,
        enumerable: false
    });

    return message;
}


// Lỗi có kiểu khi model không sinh được nội dung. Không bao giờ thay bằng câu trả lời giả.
class ModelOutputError extends Error {
    constructor(message) {
        super(message);
        this.name = "ModelOutputError";
        this.code = "EMPTY_MODEL_OUTPUT";
    }
}

// Trả về độ dài đuôi của `text` có thể là đầu của `tag` (để giữ lại khi thẻ bị tách giữa hai gói).
function partialTagSuffix(text, tag) {
    for (let n = Math.min(tag.length - 1, text.length); n > 0; n--) {
        if (text.endsWith(tag.slice(0, n))) return text.slice(text.length - n);
    }
    return "";
}

// Lọc <think>...</think> trực tiếp trên luồng token, kể cả khi thẻ bị tách qua nhiều gói.
function createThinkFilter() {
    const OPEN = "<think>";
    const CLOSE = "</think>";
    let inThink = false;
    let pending = "";
    return {
        push(token) {
            let text = pending + token;
            pending = "";
            let out = "";
            while (text.length) {
                if (inThink) {
                    const end = text.indexOf(CLOSE);
                    if (end === -1) {
                        pending = partialTagSuffix(text, CLOSE);
                        return out;
                    }
                    text = text.slice(end + CLOSE.length);
                    inThink = false;
                } else {
                    const start = text.indexOf(OPEN);
                    if (start === -1) {
                        const keep = partialTagSuffix(text, OPEN);
                        out += text.slice(0, text.length - keep.length);
                        pending = keep;
                        return out;
                    }
                    out += text.slice(0, start);
                    text = text.slice(start + OPEN.length);
                    inThink = true;
                }
            }
            return out;
        },
        flush() {
            const rest = inThink ? "" : pending;
            pending = "";
            inThink = false;
            return rest;
        },
    };
}

// Stream token từ LM Studio. onChunk nhận từng đoạn văn bản hiển thị (đã lọc <think>).
// signal (AbortSignal) hủy request HTTP tới LM Studio ngay lập tức.
async function chatStream(messages, { maxTokens = 512, onChunk = null, signal = undefined } = {}) {
    const response = await fetch(CONFIG.chatUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
            model: CONFIG.model,
            messages: normalizeMessages(messages),
            temperature: 0.2,
            max_tokens: maxTokens,
            stream: true,
            ...thinkingOptions,
        }),
        signal,
    });
    if (!response.ok) throw new Error(`Local model streaming lỗi ${response.status}: ${await response.text()}`);
    if (!response.body) throw new Error("LM Studio không trả về stream");

    const decoder = new TextDecoder("utf-8");
    const filter = createThinkFilter();
    let buffer = "";
    let visible = "";
    const emit = (text) => {
        if (!text) return;
        visible += text;
        onChunk?.(text);
    };
    const takeLine = (line) => {
        if (!line.startsWith("data:")) return;
        const value = line.slice(5).trim();
        if (!value || value === "[DONE]") return;
        let payload;
        try {
            payload = JSON.parse(value);
        } catch {
            return;
        }
        const token = payload.choices?.[0]?.delta?.content;
        if (typeof token === "string" && token) emit(filter.push(token));
    };

    for await (const bytes of response.body) {
        buffer += decoder.decode(bytes, { stream: true });
        let newline;
        while ((newline = buffer.indexOf("\n")) >= 0) {
            takeLine(buffer.slice(0, newline).trimEnd());
            buffer = buffer.slice(newline + 1);
        }
    }
    buffer += decoder.decode();
    if (buffer.trim()) takeLine(buffer.trim());
    emit(filter.flush());

    let result = cleanAnswer(visible);
    if (!result) {
        // Một số build Qwen đưa toàn bộ token vào reasoning_content và không gửi delta.content.
        // Đây là nhánh thử lại CÓ GHI LOG; nếu vẫn rỗng thì báo lỗi thật.
        console.error("[FALLBACK] LM Studio stream không có delta.content; thử lại chế độ không stream.");
        const fallback = await chat(messages, { maxTokens: Math.max(256, maxTokens), signal });
        result = cleanAnswer(fallback.content || "");
        if (!result) {
            throw new ModelOutputError("LM Studio không trả về nội dung ở cả chế độ stream và không stream. Kiểm tra model và cấu hình thinking.");
        }
        onChunk?.(result);
    }
    return result;
}

async function embedTexts(texts, prefix) {
    const vectors = [];

    for (let i = 0; i < texts.length; i += CONFIG.embeddingBatchSize) {
        const batch = texts
            .slice(i, i + CONFIG.embeddingBatchSize)
            .map(text => prefix + text);

        const response = await fetch(CONFIG.embeddingsUrl, {
            method: "POST",
            headers: {
                "Content-Type": "application/json"
            },
            body: JSON.stringify({
                model: CONFIG.embeddingModel,
                input: batch
            })
        });

        if (!response.ok) {
            throw new Error(`Embedding API lỗi: ${response.status} ${await response.text()}`);
        }

        const data = await response.json();
        const items = (data.data || []).slice().sort((a, b) => a.index - b.index);

        if (items.length !== batch.length) {
            throw new Error("Embedding API trả về số lượng vector không khớp.");
        }

        const valid = items.every((item,index) => item.index === index && Array.isArray(item.embedding) && item.embedding.length > 0 && item.embedding.every(Number.isFinite));
        const dimension = vectors[0]?.length || items[0]?.embedding?.length;
        if (!valid || items.some(item => item.embedding.length !== dimension)) throw new Error("Embedding API trả về vector hoặc index không hợp lệ.");
        vectors.push(...items.map(item => item.embedding));
    }

    return vectors;
}


return {chat, chatStream, embedTexts, ModelOutputError, createThinkFilter};
}
module.exports = {createLocalModelAdapter};
