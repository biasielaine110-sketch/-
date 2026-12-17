/**
 * 浏览器端 Cursor Agent 客户端：
 * - SSE 流式文本
 * - tool_call → 执行画布技能 → POST /api/cursor-agent/tool-result
 */

import type { AiTextMessage, ChatToolDefinition } from "@/services/api/image";
import { stripAgentProgressEnglish } from "@/lib/strip-agent-progress-english";
import type { AiConfig } from "@/stores/use-config-store";

export type CursorAgentChatOptions = {
    signal?: AbortSignal;
    cursorAgentId?: string;
    onCursorAgentId?: (agentId: string) => void;
    tools?: ChatToolDefinition[];
    executeTool?: (name: string, args: Record<string, unknown>) => Promise<string>;
    onToolStart?: (name: string, callId: string) => void;
    onToolEnd?: (name: string, callId: string, output: string) => void;
};

type SsePayload = {
    type?: string;
    text?: string;
    message?: string;
    agentId?: string;
    runId?: string;
    status?: string;
    retryable?: boolean;
    sessionId?: string;
    callId?: string;
    name?: string;
    args?: Record<string, unknown>;
};

function messageText(content: AiTextMessage["content"]): string {
    if (typeof content === "string") return content.trim();
    if (!Array.isArray(content)) return "";
    return content
        .map((part) => {
            if (part.type === "text") return String(part.text || "");
            if (part.type === "image_url") return "[图片]";
            if (part.type === "video_url") return "[视频]";
            return "";
        })
        .join("")
        .trim();
}

function buildCursorPrompt(messages: AiTextMessage[]): string {
    const cleaned = messages
        .map((item) => ({
            role: item.role,
            content: messageText(item.content),
        }))
        .filter((item) => item.content);
    if (!cleaned.length) return "";

    const lastUser = [...cleaned].reverse().find((item) => item.role === "user");
    if (cleaned.length === 1 && cleaned[0].role === "user") return cleaned[0].content;
    if (lastUser && cleaned.filter((item) => item.role === "user").length === 1 && cleaned.length <= 2) {
        return lastUser.content;
    }

    return cleaned
        .map((item) => {
            if (item.role === "system") return `【系统】\n${item.content}`;
            if (item.role === "assistant") return `【助手】\n${item.content}`;
            return `【用户】\n${item.content}`;
        })
        .join("\n\n");
}

function serializeTools(tools: ChatToolDefinition[] | undefined) {
    if (!tools?.length) return [];
    return tools
        .map((tool) => ({
            name: String(tool.function?.name || "").trim(),
            description: String(tool.function?.description || tool.function?.name || "").trim(),
            parameters: (tool.function?.parameters || { type: "object", properties: {} }) as Record<string, unknown>,
        }))
        .filter((tool) => tool.name);
}

async function readErrorMessage(response: Response): Promise<string> {
    const contentType = response.headers.get("content-type") || "";
    let detail = "";
    try {
        if (contentType.includes("application/json")) {
            const json = (await response.json()) as { error?: string; message?: string };
            detail = String(json.error || json.message || "").trim();
        } else {
            detail = (await response.text()).trim();
        }
    } catch {
        detail = "";
    }
    // 405/404 且没有桥接文案：多半开的是旧进程 / 静态托管，中间件没挂上。
    if ((response.status === 404 || response.status === 405) && !/cursor|api key|prompt/i.test(detail)) {
        return `Cursor 桥未接通（HTTP ${response.status}）。请在 web 目录重新执行 npm run dev，并用该命令打印的地址打开页面（不要用旧端口或静态部署页）。`;
    }
    return detail || `HTTP ${response.status}`;
}

async function postToolResult(sessionId: string, callId: string, payload: { result?: string; error?: string }, signal?: AbortSignal) {
    const response = await fetch("/api/cursor-agent/tool-result", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId, callId, ...payload }),
        signal,
    });
    if (!response.ok) {
        throw new Error(await readErrorMessage(response));
    }
}

/**
 * 调用本机 Cursor Agent 桥；支持画布技能工具回传。
 */
export async function requestCursorAgentChat(
    config: AiConfig,
    messages: AiTextMessage[],
    onDelta: (text: string) => void,
    options?: CursorAgentChatOptions,
): Promise<string> {
    const apiKey = String(config.cursorApiKey || "").trim();
    if (!apiKey) {
        throw new Error("缺少 Cursor API Key。请在画布偏好设置里填写。");
    }

    const prompt = buildCursorPrompt(messages);
    if (!prompt) throw new Error("没有可发送的对话内容");

    const model = String(config.cursorAgentModel || "composer-2.5").trim() || "composer-2.5";
    const resumeId = String(options?.cursorAgentId || "").trim();
    const bridgeTools = serializeTools(options?.tools);

    const response = await fetch("/api/cursor-agent/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
            apiKey,
            prompt: resumeId
                ? messageText([...messages].reverse().find((item) => item.role === "user")?.content || "") || prompt
                : prompt,
            model,
            tools: bridgeTools,
            ...(resumeId ? { agentId: resumeId } : {}),
        }),
        signal: options?.signal,
    });

    if (!response.ok) {
        throw new Error(await readErrorMessage(response));
    }
    if (!response.body) {
        throw new Error("Cursor Agent 桥未返回流式响应（请确认用 npm run dev 启动本机服务）");
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let assembled = "";
    let sawDone = false;
    let lastError = "";
    let sessionId = "";

    const runTool = async (payload: SsePayload) => {
        const callId = String(payload.callId || "").trim();
        const name = String(payload.name || "").trim();
        if (!sessionId || !callId || !name) return;
        options?.onToolStart?.(name, callId);
        try {
            if (!options?.executeTool) {
                await postToolResult(sessionId, callId, { error: `未配置画布技能执行器：${name}` }, options?.signal);
                options?.onToolEnd?.(name, callId, `未配置画布技能执行器：${name}`);
                return;
            }
            const output = await options.executeTool(name, (payload.args || {}) as Record<string, unknown>);
            const text = String(output ?? "");
            await postToolResult(sessionId, callId, { result: text }, options?.signal);
            options?.onToolEnd?.(name, callId, text);
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            try {
                await postToolResult(sessionId, callId, { error: message }, options?.signal);
            } catch {
                // ignore secondary failure
            }
            options?.onToolEnd?.(name, callId, message);
        }
    };

    /** 桥侧增量已是去进度后的正文；再剥一次。剥空时保留已有正文，绝不回退成英文 raw。 */
    const publish = (raw: string, { allowEmpty = false }: { allowEmpty?: boolean } = {}) => {
        const clean = stripAgentProgressEnglish(raw);
        if (!clean && !allowEmpty) {
            if (assembled) onDelta(assembled);
            return;
        }
        assembled = clean;
        onDelta(assembled);
    };

    const handlePayload = (payload: SsePayload) => {
        if (payload.type === "session" && payload.sessionId) {
            sessionId = String(payload.sessionId);
            return;
        }
        if (payload.type === "delta" && typeof payload.text === "string" && payload.text) {
            // 桥已发「清洁增量」；拼到已展示正文上。若误收到英文进度块，strip 后为空则忽略。
            const merged = stripAgentProgressEnglish(assembled + payload.text);
            if (merged) {
                assembled = merged;
                onDelta(assembled);
            } else if (!assembled) {
                // 尚无正文：可能整段还是进度摘要，先不展示。
            }
            return;
        }
        if (payload.type === "tool_call") {
            void runTool(payload);
            return;
        }
        if (payload.type === "done") {
            sawDone = true;
            if (typeof payload.text === "string" && payload.text.trim()) {
                publish(payload.text, { allowEmpty: true });
            } else if (assembled) {
                publish(assembled, { allowEmpty: true });
            }
            const nextId = String(payload.agentId || "").trim();
            if (nextId) options?.onCursorAgentId?.(nextId);
            return;
        }
        if (payload.type === "error") {
            lastError = String(payload.message || "Cursor Agent 失败");
            const nextId = String(payload.agentId || "").trim();
            if (nextId) options?.onCursorAgentId?.(nextId);
        }
    };

    while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const parts = buffer.split("\n\n");
        buffer = parts.pop() || "";
        for (const part of parts) {
            const line = part
                .split("\n")
                .map((item) => item.trim())
                .find((item) => item.startsWith("data:"));
            if (!line) continue;
            const raw = line.slice(5).trim();
            if (!raw || raw === "[DONE]") continue;
            try {
                handlePayload(JSON.parse(raw) as SsePayload);
            } catch {
                // ignore malformed chunk
            }
        }
    }

    if (buffer.trim()) {
        const line = buffer
            .split("\n")
            .map((item) => item.trim())
            .find((item) => item.startsWith("data:"));
        if (line) {
            const raw = line.slice(5).trim();
            if (raw && raw !== "[DONE]") {
                try {
                    handlePayload(JSON.parse(raw) as SsePayload);
                } catch {
                    // ignore
                }
            }
        }
    }

    const finalText = stripAgentProgressEnglish(assembled) || assembled.trim();
    if (lastError && !finalText) throw new Error(lastError);
    if (!finalText && !sawDone) {
        throw new Error(lastError || "Cursor Agent 没有返回内容");
    }
    if (!finalText) {
        const empty = "（无内容）";
        onDelta(empty);
        return empty;
    }
    if (finalText !== assembled) onDelta(finalText);
    return finalText;
}
