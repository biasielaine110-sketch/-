/**
 * 对话扣费时收集上游 token 用量。
 * 上游没回 usage 时，结算回落到按字数估算。
 */

export type ChatTokenUsage = {
    inputTokens: number;
    outputTokens: number;
    estimated: boolean;
};

type ChatUsageCollector = {
    inputTokens: number;
    outputTokens: number;
    fromUpstream: boolean;
};

let collector: ChatUsageCollector | null = null;

export function beginChatUsage() {
    collector = { inputTokens: 0, outputTokens: 0, fromUpstream: false };
}

export function endChatUsage() {
    collector = null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function positiveInt(value: unknown) {
    const amount = Math.round(Number(value));
    return Number.isFinite(amount) && amount > 0 ? amount : 0;
}

export function estimateTextTokens(text: unknown) {
    const value = String(text ?? "");
    if (!value) return 0;
    let tokens = 0;
    for (const char of value) {
        tokens += /[\u3400-\u9fff]/.test(char) ? 1 : 0.3;
    }
    return Math.max(1, Math.ceil(tokens));
}

function messageContentText(content: unknown): string {
    if (typeof content === "string") return content;
    if (!Array.isArray(content)) return content == null ? "" : JSON.stringify(content);
    return content
        .map((item) => {
            if (typeof item === "string") return item;
            const record = asRecord(item);
            if (!record) return "";
            if (typeof record.text === "string") return record.text;
            if (record.type === "image_url" || record.type === "image" || record.image_url) return " ".repeat(2400);
            return "";
        })
        .join("\n");
}

export function estimateMessagesTokens(messages: unknown) {
    if (!Array.isArray(messages)) return estimateTextTokens(messages);
    let total = 0;
    for (const message of messages) {
        const record = asRecord(message);
        if (!record) {
            total += estimateTextTokens(message);
            continue;
        }
        total += estimateTextTokens(record.content ?? record.text ?? "");
        if (record.role) total += 4;
    }
    return Math.max(1, total);
}

export function extractChatUsage(payload: unknown): { inputTokens: number; outputTokens: number } | null {
    const root = asRecord(payload);
    if (!root) return null;
    const usage = asRecord(root.usage) || asRecord(root.usageMetadata) || asRecord(asRecord(root.response)?.usage) || asRecord(asRecord(root.response)?.usageMetadata);
    if (!usage) return null;
    const inputTokens =
        positiveInt(usage.prompt_tokens) ||
        positiveInt(usage.input_tokens) ||
        positiveInt(usage.promptTokenCount) ||
        positiveInt(usage.inputTokens);
    const outputTokens =
        positiveInt(usage.completion_tokens) ||
        positiveInt(usage.output_tokens) ||
        positiveInt(usage.candidatesTokenCount) ||
        positiveInt(usage.outputTokens);
    if (!inputTokens && !outputTokens) return null;
    return { inputTokens, outputTokens };
}

export function noteChatUsageFromPayload(payload: unknown) {
    const usage = extractChatUsage(payload);
    if (!usage) return;
    addChatUsage(usage.inputTokens, usage.outputTokens, true);
}

export function addChatUsage(inputTokens: number, outputTokens: number, fromUpstream: boolean) {
    if (!collector) return;
    if (fromUpstream) {
        collector.inputTokens += Math.max(0, Math.round(inputTokens) || 0);
        collector.outputTokens += Math.max(0, Math.round(outputTokens) || 0);
        collector.fromUpstream = true;
        return;
    }
    if (collector.fromUpstream) return;
    collector.inputTokens += Math.max(0, Math.round(inputTokens) || 0);
    collector.outputTokens += Math.max(0, Math.round(outputTokens) || 0);
}

export function noteEstimatedChatTurn(messages: unknown, outputText?: unknown) {
    addChatUsage(estimateMessagesTokens(messages), estimateTextTokens(outputText), false);
}

export function readChatUsage(fallback?: { messages?: unknown; outputText?: unknown }): ChatTokenUsage {
    if (collector?.fromUpstream && (collector.inputTokens || collector.outputTokens)) {
        return {
            inputTokens: Math.max(1, collector.inputTokens),
            outputTokens: Math.max(0, collector.outputTokens),
            estimated: false,
        };
    }
    const inputTokens = collector?.inputTokens || estimateMessagesTokens(fallback?.messages);
    const outputTokens = collector?.outputTokens || estimateTextTokens(fallback?.outputText);
    return {
        inputTokens: Math.max(1, inputTokens),
        outputTokens: Math.max(0, outputTokens),
        estimated: true,
    };
}

export const CHAT_HOLD_OUTPUT_TOKENS = 4096;
