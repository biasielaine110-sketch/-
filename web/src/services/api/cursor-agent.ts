/**
 * 浏览器端 Cursor Agent 客户端：请求本机 Vite `/api/cursor-agent/chat`，映射 SSE → onDelta。
 */

import type { AiTextMessage } from "@/services/api/image";
import type { AiConfig } from "@/stores/use-config-store";

export type CursorAgentChatOptions = {
    signal?: AbortSignal;
    /** 续聊用的 Cursor agent id（节点 metadata.cursorAgentId）。 */
    cursorAgentId?: string;
    /** 本轮结束后回写 agentId，供下一轮 resume。 */
    onCursorAgentId?: (agentId: string) => void;
};

type SsePayload = {
    type?: string;
    text?: string;
    message?: string;
    agentId?: string;
    runId?: string;
    status?: string;
    retryable?: boolean;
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
    // 续聊时服务端 resume 已有上下文，只发最新用户句。
    if (cleaned.length === 1 && cleaned[0].role === "user") return cleaned[0].content;
    if (lastUser && cleaned.filter((item) => item.role === "user").length === 1 && cleaned.length <= 2) {
        return lastUser.content;
    }

    // 首轮把近期历史压成一段，避免丢失画布侧拼好的 system / 技能说明。
    return cleaned
        .map((item) => {
            if (item.role === "system") return `【系统】\n${item.content}`;
            if (item.role === "assistant") return `【助手】\n${item.content}`;
            return `【用户】\n${item.content}`;
        })
        .join("\n\n");
}

async function readErrorMessage(response: Response): Promise<string> {
    const contentType = response.headers.get("content-type") || "";
    try {
        if (contentType.includes("application/json")) {
            const json = (await response.json()) as { error?: string; message?: string };
            return String(json.error || json.message || `HTTP ${response.status}`);
        }
        const text = (await response.text()).trim();
        return text || `HTTP ${response.status}`;
    } catch {
        return `HTTP ${response.status}`;
    }
}

/**
 * 调用本机 Cursor Agent 桥，流式回写文本；返回完整 assistant 文本。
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

    const response = await fetch("/api/cursor-agent/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
            apiKey,
            prompt: resumeId
                ? // 续聊：只发最新用户句
                  messageText([...messages].reverse().find((item) => item.role === "user")?.content || "") || prompt
                : prompt,
            model,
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

    const handlePayload = (payload: SsePayload) => {
        if (payload.type === "delta" && typeof payload.text === "string" && payload.text) {
            assembled += payload.text;
            onDelta(assembled);
            return;
        }
        if (payload.type === "done") {
            sawDone = true;
            if (typeof payload.text === "string" && payload.text.trim()) {
                assembled = payload.text;
                onDelta(assembled);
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

    if (lastError && !assembled.trim()) throw new Error(lastError);
    if (!assembled.trim() && !sawDone) {
        throw new Error(lastError || "Cursor Agent 没有返回内容");
    }
    if (!assembled.trim()) {
        const empty = "（无内容）";
        onDelta(empty);
        return empty;
    }
    return assembled;
}
