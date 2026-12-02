"use strict";
const crypto = require('node:crypto');
function normalizeMessages(messages) {
    const system = messages.filter(m => m.role === "system");
    const rest = messages.filter(m => m.role !== "system");

    return system.length
        ? [{ role: "system", content: system.map(m => m.content).join("\n\n") }, ...rest]
        : rest;
}

function containsImage(messages) {
    return messages.some(message => Array.isArray(message?.content) && message.content.some(part =>
        part?.type === 'image_url' || part?.type === 'input_image' || part?.type === 'image'
    ));
}

function cleanAnswer(content) {
    if (typeof content !== "string") return "";

    return content
        .replace(/<think>[\s\S]*?<\/think>/gi, "")
        .replace(/<think>[\s\S]*$/gi, "")
        .replace(/<\/think>/gi, "")
        .replace(/<(?:tool_call|function_call)\b[^>]*>[\s\S]*?(?:<\/(?:tool_call|function_call)\s*>|$)/gi, "")
        .replace(/<\/(?:tool_call|function_call)\s*>/gi, "")
        .trim();
}

function textContent(content) {
    if (typeof content === 'string') return content;
    if (!Array.isArray(content)) return '';
    return content.map(part => typeof part === 'string' ? part : part?.type === 'text' && typeof part.text === 'string' ? part.text : '').join('');
}

function normalizeToolCalls(message) {
    const calls = Array.isArray(message.tool_calls) && message.tool_calls.length
        ? message.tool_calls
        : message.function_call ? [{id:message.function_call.id,type:'function',function:message.function_call}] : [];
    return calls.map(call => {
        const fn = call?.function || call;
        const name = fn?.name;
        const args = fn?.arguments;
        if (typeof name !== 'string' || !name || !(typeof args === 'string' || (args && typeof args === 'object' && !Array.isArray(args))))
            throw new Error('Local model returned an invalid function call; no tool was executed.');
        return {
            id:typeof call.id === 'string' && call.id ? call.id : `call_${crypto.randomUUID()}`,
            type:'function',
            function:{name,arguments:typeof args === 'string' ? args : JSON.stringify(args)}
        };
    });
}

function normalizeResponse(data, config) {
    const choice = data?.choices?.[0];
    const message = choice?.message || data?.message;
    if (!message || typeof message !== 'object') throw new Error('Local model returned no compatible assistant message.');
    const usage = data.usage ? {
        promptTokens:Number(data.usage.prompt_tokens) || 0,
        completionTokens:Number(data.usage.completion_tokens) || 0,
        reasoningTokens:Number(data.usage.completion_tokens_details?.reasoning_tokens) || 0
    } : null;
    const reasoning = message.reasoning_content ?? message.reasoning ?? message.analysis;
    return {
        role:'assistant',
        content:cleanAnswer(textContent(message.content) || textContent(message.refusal)),
        tool_calls:normalizeToolCalls(message),
        finishReason:choice?.finish_reason ?? choice?.stop_reason ?? data?.finish_reason ?? data?.stop_reason ?? null,
        usage,
        modelId:typeof data.model === 'string' ? data.model : config.model,
        hasReasoning:typeof reasoning === 'string' ? reasoning.trim().length > 0 : Array.isArray(reasoning) ? reasoning.length > 0 : false
    };
}

class ModelCapabilityError extends Error {
    constructor(message) { super(message); this.name='ModelCapabilityError'; this.code='MODEL_CAPABILITY_UNAVAILABLE'; }
}


function createLocalModelAdapter(CONFIG) {
    const capabilities = CONFIG.modelCapabilities || {protocol:'openai-chat-completions',toolCalling:true,streaming:true,contextWindowTokens:8192};
    if (capabilities.protocol !== 'openai-chat-completions') throw new ModelCapabilityError(`Protocol ${capabilities.protocol} requires a compatible adapter.`);
    const templateKwargs = CONFIG.chatTemplateKwargs || {};
    const requestTemplateOptions = Object.keys(templateKwargs).length ? {chat_template_kwargs:templateKwargs} : {};
    const boundedTokens = (requested, allowContextBudget = false) => {
        const configuredLimit=CONFIG.maxTokens || capabilities.contextWindowTokens || 512;
        const contextLimit=Math.max(1,(Number(capabilities.contextWindowTokens)||configuredLimit)-256);
        const limit=allowContextBudget?contextLimit:configuredLimit;
        return Math.min(Math.max(1,Number(requested)||configuredLimit),limit);
    };
    function assertInputCapabilities(messages) {
        if(containsImage(messages)&&capabilities.vision!==true)
            throw new ModelCapabilityError('Image input is disabled for the configured model profile. No multimodal request was sent.');
    }
async function chat(messages, { tools = [], forceTool = false, temperature = 0.2, maxTokens = CONFIG.maxTokens, allowContextBudget = false, signal = undefined } = {}) {
    assertInputCapabilities(messages);
    if (tools.length && !capabilities.toolCalling) throw new ModelCapabilityError('Tool calling is disabled for the configured model profile. No tool request was sent.');
    const body = {
        model: CONFIG.model,
        messages: normalizeMessages(messages),
        temperature,
        max_tokens: boundedTokens(maxTokens,allowContextBudget),
        ...requestTemplateOptions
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

    return normalizeResponse(await response.json(),CONFIG);
}


// Lỗi có kiểu khi model không sinh được nội dung. Không bao giờ thay bằng câu trả lời giả.
class ModelOutputError extends Error {
    constructor(message, diagnostics = {}) {
        super(message);
        this.name = "ModelOutputError";
        this.code = "EMPTY_MODEL_OUTPUT";
        this.diagnostics = Object.freeze({...diagnostics});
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

// Suppress unstructured tool-call payloads before they reach Chat or Voice.
// Structured calls remain in message.tool_calls and are handled by Agent Core.
function createPrivateTagFilter() {
    const tags=['tool_call','function_call'];
    let active='',pending='';
    return {
        push(token){
            let text=pending+token;pending='';let out='';
            while(text.length){
                if(active){
                    const close=`</${active}>`;const end=text.toLowerCase().indexOf(close);
                    if(end<0){pending=partialTagSuffix(text,close);return out;}
                    text=text.slice(end+close.length);active='';continue;
                }
                const matches=tags.map(tag=>({tag,index:text.toLowerCase().indexOf(`<${tag}>`)})).filter(x=>x.index>=0).sort((a,b)=>a.index-b.index);
                if(!matches.length){
                    const suffix=tags.map(tag=>partialTagSuffix(text,`<${tag}>`)).sort((a,b)=>b.length-a.length)[0]||'';
                    out+=text.slice(0,text.length-suffix.length);pending=suffix;return out;
                }
                const next=matches[0];out+=text.slice(0,next.index);text=text.slice(next.index+next.tag.length+2);active=next.tag;
            }
            return out;
        },
        flush(){const rest=active?'':pending;active='';pending='';return rest;}
    };
}

// Stream token từ LM Studio. onChunk nhận từng đoạn văn bản hiển thị (đã lọc <think>).
// signal (AbortSignal) hủy request HTTP tới LM Studio ngay lập tức.
async function chatCompletionStream(messages, { tools = [], forceTool = false, temperature = 0.2, maxTokens = CONFIG.maxTokens, allowContextBudget = false, onChunk = null, onDiagnostic = null, signal = undefined } = {}) {
    assertInputCapabilities(messages);
    if (tools.length && !capabilities.toolCalling) throw new ModelCapabilityError('Tool calling is disabled for the configured model profile. No tool request was sent.');
    const requestedTokens=boundedTokens(maxTokens,allowContextBudget);
    if (!capabilities.streaming) {
        const message=await chat(messages,{tools,forceTool,temperature,maxTokens:requestedTokens,allowContextBudget,signal});
        if (message.content) onChunk?.(message.content);
        onDiagnostic?.({modelId:message.modelId,requestedTokens,finishReason:message.finishReason,usage:message.usage,reasoningChars:0,eventCount:0,contentChars:message.content.length,fallback:true,streaming:false});
        return message;
    }
    const response = await fetch(CONFIG.chatUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
            model: CONFIG.model,
            messages: normalizeMessages(messages),
            temperature,
            max_tokens: requestedTokens,
            stream: true,
            ...(tools.length?{tools,tool_choice:forceTool?'required':'auto'}:{}),
            ...requestTemplateOptions,
        }),
        signal,
    });
    if (!response.ok) throw new Error(`Local model streaming lỗi ${response.status}: ${await response.text()}`);
    if (!response.body) {
        const message=normalizeResponse(await response.json(),CONFIG);
        if(message.content)onChunk?.(message.content);
        onDiagnostic?.({modelId:message.modelId,requestedTokens,finishReason:message.finishReason,usage:message.usage,reasoningChars:0,eventCount:0,contentChars:message.content.length,fallback:true,streaming:false,toolCalls:message.tool_calls.length});
        return message;
    }

    const decoder = new TextDecoder("utf-8");
    const filter = createThinkFilter();
    const privateFilter=createPrivateTagFilter();
    let buffer = "";
    let visible = "";
    let finishReason = null;
    let usage = null;
    let reasoningChars = 0;
    let eventCount = 0;
    const streamedCalls=new Map();
    let legacyCall=null;
    const emit = (text) => {
        if (!text) return;
        const safe=privateFilter.push(text);
        if(!safe)return;
        visible += safe;
        onChunk?.(safe);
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
        eventCount++;
        const choice = payload.choices?.[0];
        const delta = choice?.delta;
        for (const key of ['reasoning_content','reasoning','analysis']) if (typeof delta?.[key] === 'string') reasoningChars += delta[key].length;
        if(Array.isArray(delta?.tool_calls))for(const part of delta.tool_calls){
            const index=Number.isInteger(part?.index)?part.index:streamedCalls.size;
            const current=streamedCalls.get(index)||{id:'',type:'function',function:{name:'',arguments:''}};
            if(typeof part?.id==='string')current.id=part.id;
            if(typeof part?.function?.name==='string')current.function.name+=part.function.name;
            if(typeof part?.function?.arguments==='string')current.function.arguments+=part.function.arguments;
            streamedCalls.set(index,current);
        }
        if(delta?.function_call){
            legacyCall||={id:'',type:'function',function:{name:'',arguments:''}};
            if(typeof delta.function_call.name==='string')legacyCall.function.name+=delta.function_call.name;
            if(typeof delta.function_call.arguments==='string')legacyCall.function.arguments+=delta.function_call.arguments;
        }
        finishReason = choice?.finish_reason ?? choice?.stop_reason ?? payload.stop_reason ?? finishReason;
        if (payload.usage) usage = {
            promptTokens:Number(payload.usage.prompt_tokens)||0,
            completionTokens:Number(payload.usage.completion_tokens)||0,
            reasoningTokens:Number(payload.usage.completion_tokens_details?.reasoning_tokens)||0
        };
        const token = textContent(delta?.content);
        if (token) emit(filter.push(token));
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
    emit(privateFilter.flush());

    const calls=[...streamedCalls.values()];if(legacyCall)calls.push(legacyCall);
    const result = cleanAnswer(visible);
    if (!result&&!calls.length) {
        onDiagnostic?.({modelId:CONFIG.model,requestedTokens,finishReason,usage,reasoningChars,eventCount,contentChars:0,fallback:false,streaming:true});
        // Some runtimes emit reasoning but no visible content before the token limit.
        // Retry once with the configured output budget; never promote reasoning to answer text.
        const fallbackTokens = boundedTokens(Math.max(CONFIG.maxTokens || requestedTokens, requestedTokens),allowContextBudget);
        console.warn("[MODEL STREAM] no visible content; retrying locally with configured token budget");
        const fallback = await chat(messages, { tools,forceTool,temperature,maxTokens: fallbackTokens,allowContextBudget,signal });
        const fallbackContent = cleanAnswer(fallback.content || "");
        if (!fallbackContent&&!fallback.tool_calls.length) {
            throw new ModelOutputError("LM Studio không trả về nội dung hiển thị sau khi thử lại với ngân sách cấu hình.", {
                modelId:fallback.modelId || CONFIG.model, requestedTokens, retryTokens:fallbackTokens,
                finishReason:fallback.finishReason || finishReason, usage:fallback.usage || usage,
                reasoningChars, eventCount
            });
        }
        onDiagnostic?.({modelId:fallback.modelId || CONFIG.model,requestedTokens,retryTokens:fallbackTokens,finishReason:fallback.finishReason || finishReason,usage:fallback.usage || usage,reasoningChars,eventCount,contentChars:fallbackContent.length,fallback:true,streaming:true});
        if(fallbackContent)onChunk?.(fallbackContent);
        return {...fallback,content:fallbackContent};
    }
    const tool_calls=tools.length?normalizeToolCalls({tool_calls:calls}):[];
    onDiagnostic?.({modelId:CONFIG.model,requestedTokens,finishReason,usage,reasoningChars,eventCount,contentChars:result.length,fallback:false,streaming:true,toolCalls:tool_calls.length});
    return {role:'assistant',content:result,tool_calls,finishReason,usage,modelId:CONFIG.model,hasReasoning:reasoningChars>0};
}

async function chatStream(messages,options={}){
    const message=await chatCompletionStream(messages,options);
    if(message.tool_calls?.length)throw new ModelOutputError('Streaming response returned a tool call where text-only output was requested.',{modelId:message.modelId,finishReason:message.finishReason});
    if(!message.content)throw new ModelOutputError('Configured streaming model returned no visible answer.',{modelId:message.modelId,finishReason:message.finishReason});
    return message.content;
}

async function embedTexts(texts, prefix, {signal=undefined} = {}) {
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
            }),
            signal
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


return {chat, chatStream, chatCompletionStream, embedTexts, ModelOutputError, ModelCapabilityError, createThinkFilter, createPrivateTagFilter};
}
module.exports = {createLocalModelAdapter, normalizeResponse, normalizeToolCalls, textContent, ModelCapabilityError};
