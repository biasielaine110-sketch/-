import axios from "axios";

import i18n from "@/i18n";
import { buildApiUrl, decodeChannelModel, isCursorAgentModel, modelOptionName, resolveModelChannel, resolveModelRequestConfig, resolveModelScript, type AiConfig, type ModelChannel, type ReasoningEffort } from "@/stores/use-config-store";
import { requestCursorAgentChat } from "@/services/api/cursor-agent";
import { stripAgentProgressEnglish, wrapOnDeltaStripAgentProgress } from "@/lib/strip-agent-progress-english";
import { proxyApiUrl, proxyMediaUrl, forceProxyMediaUrl, isKnownDirectCorsUrl, isTunnelCorsUrl } from "@/lib/api-proxy";
import { axiosLoopbackTransport } from "@/lib/local-network-access";
import { isTransientRequestError } from "@/lib/transient-request-error";
import { isProxiedApiUrl, isTimeoutFailure, isTransportFailure, withProxyFallback } from "./net-transport";
import { isComfyH3SingleReferenceImageWorkflow, parseComfyApiWorkflow, runNativeComfyUiJob, shouldUseNativeComfyUi, type ComfyWorkflow } from "@/lib/comfyui-native";
import { isKrea2MjStyleWorkflowId, isMinimaxH3FourViewWorkflowId, isMinimaxH3RefTopWorkflowId, isMinimaxH3SelfLiftWorkflowId, isMinimaxH3StoryWorkflowId, isMinimaxH3VibeShortWorkflowId, isMinimaxH3YzjinyuWorkflowId, pickRunningHubWorkflowId, pollRunningHubQuery, readRunningHubTask, runningHubOrigin, runRunningHubWorkflow } from "@/lib/runninghub-workflow";
import { normalizePluginImages, runModelPlugin } from "./model-plugin";
import { nanoid } from "nanoid";
import { compressBodyImagesForProxy, compressReferenceDataUrl, dataUrlToFile, isApiSafeChatImageUrl } from "@/lib/image-utils";
import { buildImageReferencePromptText } from "@/lib/image-reference-prompt";
import { isMioraQueueBaseUrl, mediaUrlToDataUrl, runMioraGeneration } from "@/lib/miora-queue";
import { withModelQuotaGuard } from "@/lib/model-quota-lockout";
import { withChargedChat, withChargedGeneration } from "@/lib/billing-client";
import { imageChargeResolution } from "@/lib/billing-price";
import { applyAdminImageParams } from "@/lib/admin-model-params";
import { noteChatUsageFromPayload, noteEstimatedChatTurn } from "@/lib/billing-usage";
import { isMioraImageFamilyModel, isUnsupportedImageSizeError, resolveMioraImageSize } from "@/constant/image-size-presets";
import { uploadTemporaryPublicImage, uploadTemporaryPublicImageFromDataUrl } from "@/lib/temp-public-image";
import { isSiteTempMediaConfiguredError, uploadSiteTempMedia } from "@/lib/site-temp-media";
import { fetchRemoteImageBlob, imageToDataUrl } from "@/services/image-storage";
import {
    buildJusuanhubImageRequestBody,
    describeJusuanhubUpstreamError,
    isJusuanhubMediaBaseUrl,
    JUSUANHUB_BILLING_PROXY_SENTINEL,
    orderJusuanhubApiKeys,
    readJusuanhubJobId,
    readJusuanhubJobState,
    readJusuanhubOutputUrls,
} from "./jusuanhub-media";
import { appendJusuanhubKeyFailoverSummary, runWithJusuanhubKeyFailover, runWithJusuanhubRetry } from "./jusuanhub-retry";
import { shouldForceBillingProxy } from "@/lib/billing-runtime";
import type { ReferenceImage } from "@/types/image";

const apiText = (key: string, options?: Record<string, unknown>) => i18n.t(`apiErrors.${key}`, options);

export type AiTextContentPart =
    | { type: "text"; text: string }
    | { type: "image_url"; image_url: { url: string } }
    | { type: "video_url"; video_url: { url: string } };

export type AiTextMessage = {
    role: "system" | "user" | "assistant";
    content: string | AiTextContentPart[];
};

/** Chat inline video ceiling（直连上游时）。过大改公网 URL，避免把整段 base64 塞爆请求体。 */
const MAX_INLINE_CHAT_VIDEO_BYTES = 20 * 1024 * 1024;
/**
 * 走 `/api/proxy` 时请求体常有 ~4.5MB 硬顶；base64 膨胀后约 2MB 原片较稳。
 * 超过此值优先换可拉取的 https，而不是抽帧（反推需要完整时间轴 / 音频）。
 */
const MAX_PROXY_SAFE_INLINE_VIDEO_BYTES = 2 * 1024 * 1024;

/**
 * 对话侧是否按「原样 video_url」传完整视频（反推看片需要整段，不能只靠抽帧）。
 * Gemini 原生格式一律支持；OpenAI 兼容格式按模型名认常见视频理解型号（默认反推模型也是 gemini）。
 */
export function modelSupportsNativeChatVideo(config: Pick<AiConfig, "model" | "textModel" | "apiFormat" | "baseUrl"> | null | undefined) {
    if (!config) return false;
    if (config.apiFormat === "gemini") return true;
    const model = String(config.model || config.textModel || "").toLowerCase();
    if (!model) return false;
    return /gemini|qwen[^\n]*vl|qwen2\.5-vl|qwen3-vl|doubao[^\n]*(vision|seed|1[.\-]?6)|seed-1[.\-]?6|video-preview|omni|glm-4[.\-]?v|internvl|minicpm-v|step-1v|yi-vision|claude-3-opus|claude-3-5-sonnet|claude-4|claude-sonnet-4|claude-opus-4|gpt-4o|gpt-4\.1|gpt-5|o4-mini|multimodal/.test(
        model,
    );
}

/**
 * 把本地 / 可拉取的视频转成 data:video URL，供 Gemini inlineData / OpenAI video_url 使用。
 * 过大或读失败时返回空串 —— 调用方应改走公网 URL 或抽帧兜底。
 * 远程 https 会依次试原链 / 强制代理 / 普通代理，避免 TOS CORS 或边缘代理偶发失败。
 */
export async function resolveInlineChatVideoDataUrl(url: string, signal?: AbortSignal, options?: { maxBytes?: number }): Promise<string> {
    const value = String(url || "").trim();
    const maxBytes = options?.maxBytes ?? MAX_INLINE_CHAT_VIDEO_BYTES;
    if (!value) return "";
    if (value.startsWith("data:video")) {
        return dataUrlByteSize(value) <= maxBytes ? value : "";
    }
    if (!(value.startsWith("blob:") || /^https?:\/\//i.test(value) || value.startsWith("data:application/octet-stream"))) {
        return "";
    }
    const candidates =
        value.startsWith("blob:") || value.startsWith("data:")
            ? [value]
            : [...new Set([value, forceProxyMediaUrl(value), proxyMediaUrl(value)].filter(Boolean))];
    let lastError: unknown;
    for (const candidate of candidates) {
        try {
            const response = await fetch(candidate, { signal });
            if (!response.ok) {
                lastError = new Error(`HTTP ${response.status}`);
                continue;
            }
            const blob = await response.blob();
            if (!blob.size || blob.size > maxBytes) return "";
            const mime = blob.type && blob.type.startsWith("video/") ? blob.type : guessVideoMimeType(value);
            const buffer = await blob.arrayBuffer();
            if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
            const bytes = new Uint8Array(buffer);
            let binary = "";
            const chunk = 0x8000;
            for (let i = 0; i < bytes.length; i += chunk) {
                binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
            }
            return `data:${mime};base64,${btoa(binary)}`;
        } catch (error) {
            lastError = error;
            if (signal?.aborted || (error instanceof DOMException && error.name === "AbortError")) throw error;
        }
    }
    if (lastError && signal?.aborted) throw lastError;
    return "";
}

/**
 * 对话附件：优先**完整视频**（反推看片不能只靠几张静帧）。
 * 1) ≤2MB → data:video 内联（过代理也稳）
 * 2) 稳定公网 https / 本站临时托管（全球可读 KV；不要 cache-only）
 * 3) ≤20MB → 再试大体积内联（Gemini 可吃 inlineData；toapis 视频比图片更常放行）
 * 4) 都失败 → 空串，由调用方改**密采样抽帧**（绝不塞 tmpfiles，那会让模型回「无法访问外链」）
 */
export async function resolveChatVideoAttachmentUrl(url: string, signal?: AbortSignal): Promise<string> {
    const value = String(url || "").trim();
    if (!value) return "";

    const proxySafeInline = await resolveInlineChatVideoDataUrl(value, signal, { maxBytes: MAX_PROXY_SAFE_INLINE_VIDEO_BYTES });
    if (proxySafeInline) return proxySafeInline;

    // 已是稳定公网直链：原样交给模型。脆弱临时图床则尽量换成本站托管。
    if (/^https?:\/\//i.test(value) && !/\/api\/proxy\?/i.test(value)) {
        if (!isFragilePublicMediaHost(value)) return value;
        try {
            const rehosted = await rehostVideoToSiteTemp(value, signal);
            if (rehosted) return rehosted;
        } catch (error) {
            if (signal?.aborted || (error instanceof DOMException && error.name === "AbortError")) throw error;
        }
    } else {
        // blob / data / 同源代理：只走本站临时托管，不要落到 tmpfiles。
        try {
            const publicUrl = await resolvePublicChatVideoUrl(value, signal, { allowFragileHosts: false });
            if (publicUrl) return publicUrl;
        } catch (error) {
            if (signal?.aborted || (error instanceof DOMException && error.name === "AbortError")) throw error;
        }
    }

    // 本站托管失败后，再试大体积内联 —— 以前这里被「脆弱外链直接 return ""」跳过，
    // 大视频就只会抽 3 帧，模型像只看单帧。
    const largeInline = await resolveInlineChatVideoDataUrl(value, signal, { maxBytes: MAX_INLINE_CHAT_VIDEO_BYTES });
    if (largeInline) return largeInline;

    return "";
}

/** tmpfiles / uguu 一类：国内中转（toapis）机房经常拉不到，模型会回「无法访问外部链接」。 */
function isFragilePublicMediaHost(url: string) {
    return /tmpfiles\.org|uguu\.se|\bx0\.at\b|catbox\.moe|litterbox\.catbox|0x0\.st|freeimage\.host|\biili\.io\b/i.test(String(url || ""));
}

async function rehostVideoToSiteTemp(url: string, signal?: AbortSignal): Promise<string> {
    const value = String(url || "").trim();
    if (!value) return "";
    const candidates = value.startsWith("blob:") || value.startsWith("data:")
        ? [value]
        : [...new Set([value, forceProxyMediaUrl(value), proxyMediaUrl(value)].filter(Boolean))];
    let blob: Blob | null = null;
    for (const candidate of candidates) {
        try {
            const response = await fetch(candidate, { signal });
            if (!response.ok) continue;
            const next = await response.blob();
            if (next.size) {
                blob = next;
                break;
            }
        } catch (error) {
            if (signal?.aborted || (error instanceof DOMException && error.name === "AbortError")) throw error;
        }
    }
    if (!blob?.size) return "";
    // 本站临时托管上限与 temp-media MAX_BYTES 对齐；更大的交给内联 / 抽帧。
    if (blob.size > 20 * 1024 * 1024) return "";
    const filename = guessVideoFilename(blob.type || "", value);
    try {
        const hosted = await uploadSiteTempMedia(blob, filename, signal);
        const siteUrl = String(hosted.url || "").trim();
        // cache-only 跨机房常 404，toapis 拉不到 → 当成失败，继续试内联。
        if (!siteUrl || hosted.storage === "cache") return "";
        return siteUrl;
    } catch (error) {
        if (signal?.aborted || (error instanceof DOMException && error.name === "AbortError")) throw error;
        if (isSiteTempMediaConfiguredError(error)) return "";
        throw error;
    }
}

function dataUrlByteSize(dataUrl: string) {
    const base64 = dataUrl.split(",", 2)[1];
    if (!base64) return 0;
    const padding = base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0;
    return Math.max(0, Math.floor((base64.length * 3) / 4) - padding);
}

/**
 * 把本地 blob:/data:video 视频变成模型可拉的公开 https URL。
 * **优先本站 `/api/temp-media`**（toapis 能拉到自家域名，却经常拉不到 tmpfiles）。
 * `allowFragileHosts: false`（对话默认）时本站失败直接空串，交给大体积内联 / 抽帧。
 */
export async function resolvePublicChatVideoUrl(
    url: string,
    signal?: AbortSignal,
    options?: { allowFragileHosts?: boolean },
): Promise<string> {
    const value = String(url || "").trim();
    const allowFragile = options?.allowFragileHosts !== false;
    if (!value) return "";
    if (/^https?:\/\//i.test(value)) {
        if (!isFragilePublicMediaHost(value)) return value;
        const rehosted = await rehostVideoToSiteTemp(value, signal);
        if (rehosted) return rehosted;
        return allowFragile ? value : "";
    }
    if (!(value.startsWith("blob:") || value.startsWith("data:video") || value.startsWith("data:application/octet-stream"))) {
        return /^https?:\/\//i.test(value) ? value : "";
    }
    const response = await fetch(value, { signal });
    const blob = await response.blob();
    if (blob.size > 20 * 1024 * 1024) {
        // 超过本站上限：对话路径不走脆弱图床，直接空给上层试内联。
        if (!allowFragile) return "";
    } else {
        try {
            const hosted = await uploadSiteTempMedia(blob, guessVideoFilename(blob.type || "", value), signal);
            const siteUrl = String(hosted.url || "").trim();
            if (/^https?:\/\//i.test(siteUrl) && hosted.storage !== "cache") return siteUrl;
        } catch (error) {
            if (signal?.aborted || (error instanceof DOMException && error.name === "AbortError")) throw error;
        }
    }
    if (!allowFragile) return "";
    return uploadTemporaryPublicImage(blob, guessVideoFilename(blob.type || "", value), signal);
}

function guessVideoFilename(mimeType: string, url: string) {
    const path = url.split("?")[0].toLowerCase();
    if (mimeType.includes("webm") || path.endsWith(".webm")) return "reference.webm";
    if (mimeType.includes("quicktime") || path.endsWith(".mov")) return "reference.mov";
    return "reference.mp4";
}

function guessVideoMimeType(url: string) {
    const path = url.split("?")[0].toLowerCase();
    if (path.endsWith(".webm")) return "video/webm";
    if (path.endsWith(".mov")) return "video/quicktime";
    if (path.endsWith(".mkv")) return "video/x-matroska";
    if (url.startsWith("data:")) {
        const match = url.match(/^data:([^;,]+)/i);
        if (match?.[1]) return match[1];
    }
    return "video/mp4";
}

function messagesContainNativeVideo(messages: ResponseInputMessage[]) {
    return messages.some((message) => {
        if ("type" in message || message.role === "tool") return false;
        return Array.isArray(message.content) && message.content.some((part) => typeof part === "object" && part && "type" in part && part.type === "video_url");
    });
}

type ResponseToolCall = {
    id: string;
    type: "function";
    function: { name: string; arguments: string };
    thoughtSignature?: string;
};

type ResponseInputMessage =
    | AiTextMessage
    | {
          type: "function_call";
          call_id: string;
          name: string;
          arguments: string;
          thoughtSignature?: string;
          /** 思考模型多轮工具调用必须原样回传（DeepSeek / 硅基等）。挂在本轮第一条 function_call 上。 */
          reasoningContent?: string;
          reasoningField?: "reasoning_content" | "reasoning_text";
          /** 本轮助手可见正文，与 tool_calls 一并回传。 */
          assistantContent?: string | null;
      }
    | { role: "tool"; tool_call_id: string; content: string };

type ResponseFunctionTool = {
    type: "function";
    function: {
        name: string;
        description?: string;
        parameters: Record<string, unknown>;
        strict?: boolean;
    };
};

type ToolResponseResult = {
    content: string;
    toolCalls: ResponseToolCall[];
    /** Chat Completions 思考链：带 tools 的后续请求必须回传。 */
    reasoningContent?: string;
    /** 上游实际用的字段名；回传时优先写回同名，避免中转只认 reasoning_text。 */
    reasoningField?: "reasoning_content" | "reasoning_text";
};

type ToolChoice = "auto" | "required" | { type: "function"; name: string };
type ResponseMessageContent = AiTextMessage["content"] | string;
type ResponseInputContent = { type: "input_text"; text: string } | { type: "input_image"; image_url: string };
type ResponseInputItem =
    | { role: "system" | "user" | "assistant"; content: string | ResponseInputContent[] }
    | { type: "function_call"; call_id: string; name: string; arguments: string }
    | { type: "function_call_output"; call_id: string; output: string };
type ResponseApiToolDefinition = {
    type: "function";
    name: string;
    description?: string;
    parameters: Record<string, unknown>;
    strict?: boolean;
};
type ResponseApiOutputItem =
    | { type?: "message"; content?: Array<{ type?: string; text?: string }> }
    | { type?: "function_call"; id?: string; call_id?: string; name?: string; arguments?: string };
type ResponseApiPayload = {
    id?: string;
    output?: ResponseApiOutputItem[];
    output_text?: string;
    error?: { message?: string };
    code?: number;
    msg?: string;
    usage?: Record<string, unknown>;
};
type ResponseStreamState = { buffer: string; text: string; payload?: ResponseApiPayload; error?: string };

type ImageApiResponse = {
    id?: string;
    object?: string;
    status?: string;
    progress?: number;
    url?: string;
    result?: { type?: string; url?: string; data?: Array<Record<string, unknown>>; images?: Array<Record<string, unknown>> };
    data?: Array<Record<string, unknown>> | Record<string, unknown> | string;
    images?: Array<Record<string, unknown> | string>;
    results?: Array<Record<string, unknown> | string>;
    output?: unknown;
    files?: unknown;
    error?: { message?: string; code?: string | number };
    code?: number;
    msg?: string;
};

const IMAGE_TASK_POLL_INTERVAL_MS = 3000;
/**
 * 异步任务的整体等待上限。轮询是幂等 GET、不产生费用，所以可以比同步提交那 300s 更宽 ——
 * `gpt-image-2` 这类慢模型排到 6–8 分钟是常态，掐在 5 分钟会让「图已经出了」变成「任务超时」。
 */
const IMAGE_TASK_POLL_TIMEOUT_MS = 600_000;
type GeminiPart = {
    text?: string;
    inlineData?: { mimeType?: string; data?: string };
    inline_data?: { mime_type?: string; mimeType?: string; data?: string };
    fileData?: { mimeType?: string; fileUri?: string };
    functionCall?: { id?: string; name?: string; args?: Record<string, unknown> };
    functionResponse?: { id?: string; name?: string; response?: Record<string, unknown> };
    thoughtSignature?: string;
    thought_signature?: string;
};
type GeminiContent = { role?: "user" | "model"; parts: GeminiPart[] };
type GeminiPayload = {
    candidates?: Array<{ content?: { parts?: GeminiPart[] }; finishReason?: string }>;
    models?: Array<{ name?: string }>;
    error?: { message?: string };
    promptFeedback?: { blockReason?: string };
    usageMetadata?: Record<string, unknown>;
};
type GeminiStreamState = { buffer: string; text: string; toolCalls: ResponseToolCall[]; error?: string; payload?: GeminiPayload };
type RequestOptions = {
    signal?: AbortSignal;
    /** 异步任务已建单（开始轮询前）—— 画布可落库 task id，刷新后「重新取回成片」。 */
    onTaskCreated?: (task: { id: string }) => void;
};
export type ChatToolDefinition = ResponseFunctionTool;
export type ChatRequestOptions = RequestOptions & {
    tools?: ChatToolDefinition[];
    toolChoice?: ToolChoice;
    executeTool?: (name: string, args: Record<string, unknown>) => Promise<string>;
    onToolStart?: (name: string, callId: string) => void;
    onToolEnd?: (name: string, callId: string, output: string) => void;
    maxToolRounds?: number;
    /** Cursor Agent 续聊 id（画布 Chat 节点 metadata.cursorAgentId）。 */
    cursorAgentId?: string;
    onCursorAgentId?: (agentId: string) => void;
};

const QUALITY_BASE: Record<string, number> = {
    low: 1024,
    medium: 2048,
    high: 2880,
    xhigh: 3328,
    max: 3840,
    standard: 1024,
    hd: 2048,
};
const QUALITY_ALIASES: Record<string, string> = {
    "1k": "low",
    "2k": "medium",
    "4k": "high",
};
const DEFAULT_IMAGE_SHORT_SIDE = 1024;
const IMAGE_SIZE_STEP = 16;
const IMAGE_MIN_PIXELS = 655360;
const IMAGE_MAX_PIXELS = 8294400;
const IMAGE_MAX_EDGE = 3840;
const IMAGE_MAX_RATIO = 3;
const IMAGE_OUTPUT_FORMAT = "png";
const IMAGE_RESPONSE_FORMAT = "b64_json";

const GEMINI_SUPPORTED_RATIOS = ["1:1", "1:4", "1:8", "2:3", "3:2", "3:4", "4:1", "4:3", "4:5", "5:4", "8:1", "9:16", "9:21", "16:9", "21:9"];
const GEMINI_IMAGE_SIZE_BY_QUALITY: Record<string, string> = { low: "1K", medium: "2K", high: "4K", standard: "1K", hd: "2K" };
const APIMART_GPT_IMAGE_1_RATIOS = ["1:1", "3:2", "2:3"];
const APIMART_GPT_IMAGE_2_RATIOS = ["1:1", "3:2", "2:3", "4:3", "3:4", "5:4", "4:5", "16:9", "9:16", "2:1", "1:2", "3:1", "1:3", "21:9", "9:21"];
const APIMART_QWEN_RATIOS = ["1:1", "4:3", "3:4", "16:9", "9:16", "3:2", "2:3"];
const APIMART_SEEDREAM_RATIOS = ["1:1", "4:3", "3:4", "16:9", "9:16", "3:2", "2:3", "2:1", "1:2", "21:9"];
const APIMART_GEMINI_RATIOS = ["1:1", "3:2", "2:3", "4:3", "3:4", "16:9", "9:16", "5:4", "4:5", "21:9", "1:4", "4:1", "1:8", "8:1"];
const APIMART_DEFAULT_RATIOS = ["1:1", "4:3", "3:4", "16:9", "9:16", "3:2", "2:3", "21:9", "9:21"];

function isApimartBaseUrl(baseUrl: string) {
    return /apimart\.ai/i.test(baseUrl.trim());
}

/**
 * 通联平台（`online.apipath.top` 等 `*.apipath.top`）：图片分类全是**异步任务** ——
 * `POST /v1/images/generations`（OpenAI 兼容字段）提交后立刻返回
 * `{ task_no, status:"processing", progress }`，轮询走平台通用口 `GET /v1/tasks/{task_no}`，
 * 终态 `succeeded` / `failed`（文档 /app/api-docs「异步任务标准链路」）。
 * 站点前面的 CDN 对同步响应有 **120 秒读取超时**，gpt-image-2-4k 这类 4K 慢模型同步必超时
 * （图其实已经生成、费用照扣，前台却拿到 CDN 超时错误页），必须走异步链。
 */
function isApipathApiBaseUrl(baseUrl: string) {
    const value = baseUrl.trim();
    if (!value) return false;
    try {
        const host = new URL(value).host.toLowerCase();
        return host === "online.apipath.top" || host.endsWith(".apipath.top");
    } catch {
        return /(^|\.)(?:apipath\.top)$/i.test(value.replace(/^https?:\/\//i, "").replace(/\/.*$/, ""));
    }
}

/**
 * Seedance.nz sells text-to-image and image-edit as separate model ids (zhenzhen-image-g2-t2i vs
 * -i2i, wan-2.7-global-t2i vs -i2i; zhenzhen-image-gk-v15 is t2i-only with a separate -edit model).
 * A t2i model silently ignores the `images` param — the user pays for a generation that never
 * looks at their reference. Detect these so requestEdit can fail fast with the i2i sibling name.
 */
function isTextToImageOnlySeedanceModel(model: string) {
    const value = model.trim();
    if (/(?:^|[-_])t2i(?:$|[-_])/i.test(value)) return true;
    return /^zhenzhen-image-gk-v15$/i.test(value);
}

function suggestImageToImageModelName(model: string) {
    const value = model.trim();
    if (/(?:^|[-_])t2i(?:$|[-_])/i.test(value)) return value.replace(/-t2i/i, "-i2i");
    if (/^zhenzhen-image-gk-v15$/i.test(value)) return `${value}-edit`;
    return value;
}

function isSeedanceNzBaseUrl(baseUrl: string) {
    return /seedance\.nz/i.test(baseUrl.trim());
}

function isApiSuccessCode(code: number) {
    // OpenAI-compatible CN relays commonly use 0; APIMart / Seedance use HTTP-style 200.
    return code === 0 || code === 200;
}

function normalizeQuality(quality: string) {
    const value = quality.trim().toLowerCase();
    const normalized = QUALITY_ALIASES[value] || value;
    return QUALITY_BASE[normalized] ? normalized : undefined;
}

/** Only "transparent" is forwarded; any other value (incl. empty) means keep the default opaque background. */
function normalizeBackground(background: string | undefined) {
    return background?.trim().toLowerCase() === "transparent" ? "transparent" : undefined;
}

/**
 * 中转站普遍在模型 id 前面加自家前缀：`ahj-gpt-image-2.6-sunburst`、`cn:gpt-image-2`、
 * `rh-gpt-image-1.5`。挑掉这层前缀再判家族 —— 否则同一个上游模型改个名字，下面这一整串
 * 判定会**同时**失效（都退化成「通用中转模型」）：
 *   - `output_format`（gpt-image 家族不该收 `response_format`，会被 400 或忽略）；
 *   - `resolveGptImageRequestSize`（1.x 固定尺寸 / 2.x 预设档位）；
 *   - `requestEdit` 的参考图走位；
 *   - 🔴 `isImageChannelUnavailable` 那条 **503 → chat 回退** —— `manjuapi.yunmanybcz.chat`
 *     的图模型就是只挂 chat 端点的，名字一变就再也回退不过去，画布只会看到「服务繁忙」。
 * 只剥一层、且必须紧跟 `gpt-image-`，`flux-`/`seedream-` 之类不受影响。
 */
function bareGptImageModel(model: string) {
    return String(model || "")
        .trim()
        .toLowerCase()
        .replace(/^[a-z][a-z0-9]{0,7}[-:](?=gpt-image-)/, "");
}

function isGptImageModel(model: string) {
    return bareGptImageModel(model).startsWith("gpt-image-");
}

function isImagenModel(model: string) {
    return /imagen/i.test(model.trim());
}

/**
 * Some relays expose Gemini / Imagen image models on OpenAI `/v1/images/generations`
 * (e.g. ToAPIs). Others (New API) only accept Imagen there and serve Gemini via generateContent.
 */
function isGeminiNativeImageModel(model: string) {
    const value = model.trim().toLowerCase();
    if (!value.includes("gemini")) return false;
    return /flash-image|image-preview|image-generation|nano-banana/.test(value);
}

function prefersOpenAiImagesEndpoint(model: string) {
    if (isImagenModel(model)) return true;
    return isGeminiNativeImageModel(model);
}

/** Gemini flash-image relays expect reference images as public URLs on /images/generations. */
function usesImageUrlReferences(model: string) {
    return isGeminiNativeImageModel(model);
}

function isPublicHttpUrl(value: string) {
    return /^https?:\/\//i.test(value.trim());
}

function resolveImageRequestConfig(config: AiConfig) {
    const requestConfig = resolveModelRequestConfig(config, config.model || config.imageModel);
    // Imagen is always called through the OpenAI-compatible images endpoint on CN relays.
    if (isImagenModel(requestConfig.model)) {
        return { ...requestConfig, apiFormat: "openai" as const };
    }
    // Do not force Gemini flash-image onto OpenAI format: Gemini-format channels must use
    // generateContent. OpenAI-format channels still try /images/generations first.
    return requestConfig;
}

function isImagenOnlyEndpointError(message: string) {
    return /only imagen models are supported|仅支持\s*Imagen|only supports Imagen/i.test(message);
}

function normalizeImageApiErrorMessage(message: string, model?: string) {
    if (isImagenOnlyEndpointError(message)) {
        return apiText("imagenOnlyModel", { model: model || "?" });
    }
    // The provider fetched one of our reference image URLs and got an HTML error page / non-image
    // bytes back — the reference link is dead or hotlink-protected from the provider's network.
    if (/remote\s+image\s+returned\s+(an?\s+)?unexpected\s+content\s+type|unexpected\s+content\s+type:\s*text\/html/i.test(message)) {
        return apiText("referenceUrlUnreachable");
    }
    if (/generateContent/i.test(message) && /\/v1\/images\/generations/i.test(message)) {
        return apiText("geminiImageUseOpenAi", { model: model || "?" });
    }
    if (/aspect_ratio\s+\S+\s+is not supported/i.test(message)) {
        return apiText("unsupportedAspectRatio", { model: model || "?" });
    }
    // miora 系模型（hy-image-3.5* / miora-image*）只认固定尺寸表，原始报错是一大段 JSON + code:14402。
    if (isUnsupportedImageSizeError(message)) {
        return apiText("unsupportedImageSize", { model: model || "?" });
    }
    if (/get_channel_failed|Please wait and try again later/i.test(message)) {
        return apiText("providerChannelFailed");
    }
    if (/model_not_found|model[^\n]{0,40}(not\s*found|does\s*not\s*exist)/i.test(message)) {
        return apiText("modelNotFoundOnProvider", { model: model || "?" });
    }
    // APIMart / new-api 站点的计费前置校验：模型在价格表里查不到，请求根本没发出去，
    // 一张图都没生成、不产生费用。把原始返回码说清楚，别让人以为是画布参数写错了。
    if (isModelPriceNotConfigured(message)) {
        return apiText("modelPriceNotConfigured", { model: model || "?" });
    }
    return message;
}

/** gpt-image-1 / 1.5 / mini only accept a fixed size enum. */
function isGptImageFixedSizeModel(model: string) {
    const value = bareGptImageModel(model);
    if (!value.startsWith("gpt-image-")) return false;
    if (value.startsWith("gpt-image-2")) return false;
    return true;
}

function isDalleModel(model: string) {
    const value = model.trim().toLowerCase();
    return value.startsWith("dall-e") || value.startsWith("dalle");
}

function isVolcengineArkBaseUrl(baseUrl: string) {
    const value = baseUrl.trim();
    return /ark\.cn-beijing\.volces\.com/i.test(value) || /volces\.com\/api\/(plan|coding)\/v\d+/i.test(value);
}

function isSeedreamModel(model: string) {
    return /seedream/i.test(model.trim());
}

export function isMidjourneyModel(model: string) {
    return /midjourney|\bmj[-_]?/i.test(model.trim());
}

export type GeneratedImageResult = {
    id: string;
    dataUrl: string;
    fallbackUrls?: string[];
    midjourneyTaskId?: string;
    midjourneyIndex?: number;
    /** Videos a multi-output workflow produced alongside images (e.g. RunningHub storyboard). Attached to the first result only. */
    extraVideos?: string[];
    /**
     * The workflow finished but produced no image at all — only clips. Two RunningHub graphs come
     * back this way: the H3 four-view card (its previews are ComfyUI temp files, which never reach
     * RunningHub's outputs endpoint) and the H3 氛围感短视频 graph (a clip is its only output by
     * design). The consumer spawns video nodes for these instead of filling an image slot;
     * `dataUrl` is empty.
     */
    videoUrls?: string[];
};

/** Agent Plan / Ark Seedream: OpenAI-shaped /images/generations with Volcengine-specific size rules. */
function usesVolcengineImageApi(config: AiConfig) {
    if (isSeedreamModel(config.model)) return true;
    if (!isVolcengineArkBaseUrl(config.baseUrl)) return false;
    return !isGptImageModel(config.model) && !isDalleModel(config.model) && !isGeminiNativeImageModel(config.model) && !prefersOpenAiImagesEndpoint(config.model);
}

const VOLC_SEEDREAM_PIXEL_SIZES = [
    { ratio: 1, size: "2048x2048" },
    { ratio: 16 / 9, size: "2560x1440" },
    { ratio: 9 / 16, size: "1440x2560" },
    { ratio: 4 / 3, size: "2304x1728" },
    { ratio: 3 / 4, size: "1728x2304" },
    { ratio: 3 / 2, size: "2496x1664" },
    { ratio: 2 / 3, size: "1664x2496" },
    { ratio: 21 / 9, size: "3136x1344" },
];

function resolveVolcengineImageSize(quality: string | undefined, size: string) {
    const value = size.trim();
    const tier = quality === "high" ? "3K" : "2K";
    if (!value || value.toLowerCase() === "auto") return tier;
    if (/^[1234]k$/i.test(value)) return value.toUpperCase();
    const dimensions = parseImageDimensions(value);
    if (dimensions && dimensions.width * dimensions.height >= 3_686_400) {
        return `${dimensions.width}x${dimensions.height}`;
    }
    const target = readSizeAspectRatio(value);
    let best = VOLC_SEEDREAM_PIXEL_SIZES[0];
    let bestDelta = Number.POSITIVE_INFINITY;
    for (const item of VOLC_SEEDREAM_PIXEL_SIZES) {
        const delta = Math.abs(item.ratio - target);
        if (delta < bestDelta) {
            best = item;
            bestDelta = delta;
        }
    }
    return best.size;
}

/**
 * hfsyapi seedream `size` accepts only the ~1K pixel sizes from its docs `sizeTable`.
 * "1K" in the parameter description is the resolution tier, NOT a literal value —
 * sending "1K" makes the provider fall back to its 1:1 default and ignores the user's ratio.
 */
const HFSY_SEEDREAM_SIZES = [
    { ratio: 16 / 9, size: "1280x720" },
    { ratio: 4 / 3, size: "1024x768" },
    { ratio: 4 / 5, size: "1024x832" },
    { ratio: 9 / 16, size: "720x1280" },
    { ratio: 1, size: "1024x1024" },
    { ratio: 2, size: "1024x512" },
    { ratio: 1.85, size: "1024x554" },
    { ratio: 2.4, size: "1024x427" },
    { ratio: 21 / 9, size: "1344x576" },
];

function resolveHfsySeedreamSize(size: string) {
    const value = (size || "").trim();
    if (!value || value.toLowerCase() === "auto") return "1024x1024";
    const target = readSizeAspectRatio(value);
    let best = HFSY_SEEDREAM_SIZES[0];
    let bestDelta = Number.POSITIVE_INFINITY;
    for (const item of HFSY_SEEDREAM_SIZES) {
        const delta = Math.abs(item.ratio - target);
        if (delta < bestDelta) {
            best = item;
            bestDelta = delta;
        }
    }
    return best.size;
}

function resolveVolcengineImageParams(config: AiConfig, count: number) {
    const n = Math.max(1, Math.min(count, 15));
    // hfsyapi seedream takes a ~1K pixel size (not Volcengine's 2K/3K tiers) and knows nothing
    // about Volcengine's sequential_image_generation params.
    if (usesHfsySeedreamImageApi(config)) {
        return {
            size: resolveHfsySeedreamSize(config.size),
            response_format: IMAGE_RESPONSE_FORMAT,
            ...(n > 1 ? { n: Math.min(n, 10) } : {}),
        } as Record<string, unknown>;
    }
    const size = resolveVolcengineImageSize(normalizeQuality(config.quality), config.size);
    return {
        size,
        response_format: IMAGE_RESPONSE_FORMAT,
        watermark: false,
        ...(n > 1
            ? {
                  sequential_image_generation: "auto",
                  sequential_image_generation_options: { max_images: n },
              }
            : {}),
    } as Record<string, unknown>;
}

/**
 * wb2api `cn:miora-image` / `cn:miora-image-edit`. Upstream finishes with a COS signedUrl; when the
 * canvas asks for `response_format=b64_json`, workbuddy2api re-downloads that URL server-side and
 * often returns 502 `image_fetch_failed` after the job already succeeded — canvas looks empty.
 * Prefer `url` so the browser fetches the signed COS link directly.
 */
function isMioraRemoteImageModel(model?: string) {
    const bare = String(model || "")
        .trim()
        .toLowerCase()
        .replace(/^(cn|rh|u):/, "");
    return bare === "miora-image" || bare.startsWith("miora-image-") || bare === "miora-image-edit";
}

function resolveOpenAiImageParams(config: AiConfig, count: number) {
    // APIMart expects size as aspect ratio + optional resolution tier (not arbitrary WxH / response_format).
    if (isApimartBaseUrl(config.baseUrl)) {
        return resolveApimartImageParams(config, count);
    }
    // Gemini/Imagen relays often convert WxH into a reduced aspect_ratio and reject
    // non-whitelisted ratios like 85:48 (from 2720x1536). Send a supported ratio instead.
    if (prefersOpenAiImagesEndpoint(config.model)) {
        return resolveGeminiRelayImageParams(config, count);
    }
    if (usesVolcengineImageApi(config)) {
        return resolveVolcengineImageParams(config, count);
    }

    const quality = normalizeQuality(config.quality);
    const requestSize = isGptImageModel(config.model) ? resolveGptImageRequestSize(config.model, quality, config.size) : resolveRequestSize(quality, config.size, config.model);
    const background = normalizeBackground(config.background);
    // miora 上游一次只出一张；n>1 会被网关 400。
    const params: Record<string, string | number | boolean | Record<string, unknown>> = {
        n: isMioraRemoteImageModel(config.model) ? 1 : isGptImageModel(config.model) ? Math.min(count, 10) : count,
        ...(quality ? { quality } : {}),
        ...(requestSize ? { size: requestSize } : {}),
        ...(background ? { background } : {}),
    };

    if (isGptImageModel(config.model)) {
        // GPT Image models return base64 by default and reject response_format.
        params.output_format = IMAGE_OUTPUT_FORMAT;
    } else if (isMioraRemoteImageModel(config.model)) {
        params.response_format = "url";
    } else if (isDalleModel(config.model)) {
        params.response_format = IMAGE_RESPONSE_FORMAT;
    } else {
        // Keep the existing broad relay compatibility for non-OpenAI image models.
        params.response_format = IMAGE_RESPONSE_FORMAT;
        params.output_format = IMAGE_OUTPUT_FORMAT;
    }

    return params;
}

/** APIMart: https://docs.apimart.ai — size is ratio (16:9), resolution tier varies by model. */
function resolveApimartImageParams(config: AiConfig, count: number) {
    const model = config.model.trim();
    const size = resolveApimartSize(model, config.size);
    const params: Record<string, string | number | boolean> = {
        ...(size ? { size } : {}),
    };

    // Seedream on APIMart is single-image only; n>1 / group params → 400.
    if (isSeedreamModel(model)) {
        const resolution = resolveApimartResolution(model, config.quality);
        if (resolution) params.resolution = resolution;
        return params;
    }

    // GPT-Image-2.5 (flare/sunburst): n 1-4, quality low/medium/high, 1k/2k/4k tiers.
    if (isApimartGptImage25Model(model)) {
        params.n = Math.max(1, Math.min(count, 4));
        const quality = normalizeQuality(config.quality);
        if (quality) params.quality = quality;
        const resolution = resolveApimartResolution(model, config.quality);
        if (resolution) params.resolution = resolution;
        return params;
    }

    params.n = Math.max(1, Math.min(count, resolveApimartMaxImages(model)));

    if (isGptImageFixedSizeModel(model) || /^gpt-image-1(?!.*2)/i.test(model)) {
        const quality = normalizeQuality(config.quality);
        params.quality = quality || "auto";
        const background = normalizeBackground(config.background);
        if (background) params.background = background;
        params.output_format = IMAGE_OUTPUT_FORMAT;
        return params;
    }

    const resolution = resolveApimartResolution(model, config.quality);
    if (resolution) params.resolution = resolution;
    return params;
}

function resolveApimartMaxImages(model: string) {
    if (isSeedreamModel(model)) return 1;
    if (/gpt-image-2/i.test(model)) return 4;
    if (isGptImageModel(model)) return 4;
    if (/qwen/i.test(model)) return 6;
    if (isGeminiNativeImageModel(model) || isImagenModel(model)) return 4;
    return 4;
}

function resolveApimartResolution(model: string, quality: string) {
    const normalized = normalizeQuality(quality);
    // Seedream on APIMart supports 2K / 3K / 4K only (1K is rejected); older seedream-4 is 1K/1.5K/2K.
    if (isSeedreamModel(model)) {
        if (/seedream-?4/i.test(model)) {
            if (normalized === "low" || normalized === "standard") return "1K";
            if (normalized === "medium" || normalized === "hd") return "1.5K";
            return "2K";
        }
        if (normalized === "low" || normalized === "standard") return "2K";
        if (normalized === "high" || normalized === "hd") return "4K";
        return "3K";
    }
    // Qwen / Gemini family: uppercase K.
    if (/qwen/i.test(model) || isGeminiNativeImageModel(model) || isImagenModel(model)) {
        if (normalized === "low" || normalized === "standard") return "1K";
        if (normalized === "high") return /qwen/i.test(model) ? "2K" : "4K";
        return "2K";
    }
    // GPT-Image-2 family: lowercase k.
    if (normalized === "low" || normalized === "standard") return "1k";
    if (normalized === "high") return "4k";
    return "2k";
}

function resolveApimartSize(model: string, size: string) {
    const value = size.trim();
    if (!value || value.toLowerCase() === "auto") return "auto";
    // Seedream also accepts tier tokens in `size`; keep them as-is.
    if (isSeedreamModel(model) && /^(1k|1\.5k|2k|auto)$/i.test(value)) {
        if (/^auto$/i.test(value)) return "auto";
        return value.toUpperCase();
    }
    const allowed = /^gpt-image-1(?!.*2)/i.test(model) || isGptImageFixedSizeModel(model)
        ? APIMART_GPT_IMAGE_1_RATIOS
        : /gpt-image-2/i.test(model)
          ? APIMART_GPT_IMAGE_2_RATIOS
          : /qwen/i.test(model)
            ? APIMART_QWEN_RATIOS
            : isSeedreamModel(model)
              ? APIMART_SEEDREAM_RATIOS
              : isGeminiNativeImageModel(model) || isImagenModel(model)
                ? APIMART_GEMINI_RATIOS
                : APIMART_DEFAULT_RATIOS;
    const dimensions = parseImageDimensions(value);
    const ratioText = dimensions
        ? `${dimensions.width}:${dimensions.height}`
        : value.includes("x") || value.includes("X") || value.includes("×")
          ? value.replace(/[xX×]/g, ":")
          : value;
    return closestAspectRatioLabel(ratioText, allowed);
}

function closestAspectRatioLabel(value: string, allowed: string[]) {
    try {
        const ratio = parseRatioValue(value.includes("x") || value.includes("X") ? value.replace(/[xX×]/g, ":") : value);
        const target = ratio.width / ratio.height;
        return allowed.reduce((best, item) => {
            const current = parseRatioValue(item);
            const bestRatio = parseRatioValue(best);
            return Math.abs(current.width / current.height - target) < Math.abs(bestRatio.width / bestRatio.height - target) ? item : best;
        });
    } catch {
        return allowed[0] || "1:1";
    }
}

/** OpenAI-compatible /images/* params for Gemini flash-image / Imagen relays. */
function resolveGeminiRelayImageParams(config: AiConfig, count: number) {
    const quality = normalizeQuality(config.quality);
    const aspectRatio = resolveGeminiAspectRatioForSize(config.size);
    const background = normalizeBackground(config.background);
    const resolution = resolveGeminiRelayResolution(config.quality);
    return {
        n: Math.max(1, Math.min(count, 10)),
        ...(quality ? { quality } : {}),
        ...(aspectRatio ? { size: aspectRatio, aspect_ratio: aspectRatio } : {}),
        ...(background ? { background } : {}),
        ...(resolution ? { metadata: { resolution } } : {}),
        response_format: IMAGE_RESPONSE_FORMAT,
        output_format: IMAGE_OUTPUT_FORMAT,
    };
}

function resolveGeminiRelayResolution(quality: string) {
    const normalized = normalizeQuality(quality);
    if (!normalized) return undefined;
    return GEMINI_IMAGE_SIZE_BY_QUALITY[normalized] || undefined;
}

function resolveGeminiAspectRatioForSize(size: string) {
    const value = size.trim();
    if (!value || value.toLowerCase() === "auto") return undefined;
    const dimensions = parseImageDimensions(value);
    const ratioText = dimensions ? `${dimensions.width}:${dimensions.height}` : value;
    return closestGeminiAspectRatio(ratioText);
}

async function uploadProviderReferenceImage(config: AiConfig, image: ReferenceImage, options?: RequestOptions) {
    const dataUrl = await prepareReferenceDataUrl(image, 1);
    const file = dataUrlToFile({ ...image, dataUrl });
    const formData = new FormData();
    formData.set("file", file);
    formData.set("purpose", "generation");
    try {
        // 参考图上传也吃同一跳兜底：它是生图的第一步，这一跳被掐断时用户看到的同样是
        // 「生成失败」，而真正断在上传。
        const response = await withProxyFallback(
            aiApiUrl(config, "/uploads/images"),
            (target) =>
                axios.post<{ success?: boolean; message?: string; data?: { url?: string }; url?: string }>(target, formData, {
                    headers: aiHeaders(config),
                    signal: options?.signal,
                }),
            formData,
        );
        const payload = response.data;
        const url = payload?.data?.url || payload?.url;
        if (typeof url === "string" && isPublicHttpUrl(url)) return url;
        if (payload && payload.success === false) throw new Error(payload.message || apiText("providerImageUploadFailed"));
        throw new Error(apiText("providerImageUploadFailed"));
    } catch (error) {
        if (error instanceof Error && !axios.isAxiosError(error)) throw error;
        if (axios.isAxiosError(error) && (error.response?.status === 404 || error.response?.status === 405)) {
            throw new Error(apiText("providerImageUploadUnsupported"));
        }
        const message = normalizeImageApiErrorMessage(readAxiosError(error, apiText("providerImageUploadFailed")), config.model);
        if (/404|not\s*found|invalid url|uploads\/images/i.test(message)) {
            throw new Error(apiText("providerImageUploadUnsupported"));
        }
        throw new Error(message);
    }
}

function isProviderUploadUnsupported(error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    return /providerImageUploadUnsupported|uploads\/images|参考图上传.*不支持|does not support image upload/i.test(message);
}

function isHfsyApiBaseUrl(baseUrl: string) {
    return /hfsyapi\.cn/i.test(baseUrl.trim());
}

/** manju.my 模型广场：gpt-image-2.6 只接受这 7 个像素尺寸。 */
const MANJU_IMAGE_SIZES = [
    { size: "1024x1024", width: 1024, height: 1024 },
    { size: "1536x864", width: 1536, height: 864 },
    { size: "864x1536", width: 864, height: 1536 },
    { size: "1536x1152", width: 1536, height: 1152 },
    { size: "1152x1536", width: 1152, height: 1536 },
    { size: "1536x1024", width: 1536, height: 1024 },
    { size: "1024x1536", width: 1024, height: 1536 },
] as const;

function isManjuMyBaseUrl(baseUrl: string) {
    try {
        const host = new URL(baseUrl.trim()).hostname.toLowerCase();
        return host === "manju.my" || host.endsWith(".manju.my");
    } catch {
        return /(?:^|\/\/|\.)manju\.my(?:[:/]|$)/i.test(baseUrl.trim());
    }
}

function resolveManjuImageSize(size: string) {
    const value = String(size || "").trim();
    const exact = MANJU_IMAGE_SIZES.find((item) => item.size === value.toLowerCase().replace("×", "x"));
    if (exact) return exact.size;
    const dimensions = parseImageDimensions(value);
    const ratioText = dimensions ? `${dimensions.width}:${dimensions.height}` : value.includes(":") ? value : "1:1";
    let target = 1;
    try {
        const ratio = parseRatioValue(ratioText);
        if (ratio.width > 0 && ratio.height > 0) target = ratio.width / ratio.height;
    } catch {
        target = 1;
    }
    return MANJU_IMAGE_SIZES.reduce((best, item) => (Math.abs(item.width / item.height - target) < Math.abs(best.width / best.height - target) ? item : best)).size;
}

async function uploadManjuReferenceImage(config: AiConfig, image: ReferenceImage, options?: RequestOptions) {
    const dataUrl = await prepareReferenceDataUrl(image, 1);
    const file = dataUrlToFile({ ...image, dataUrl });
    const formData = new FormData();
    formData.set("file", file);
    const response = await withProxyFallback(
        aiApiUrl(config, "/uploads?kind=image"),
        (target) =>
            axios.post<{ success?: boolean; message?: string; data?: { url?: string }; url?: string }>(target, formData, {
                headers: aiHeaders(config),
                signal: options?.signal,
            }),
        formData,
    );
    const payload = response.data;
    const url = payload?.data?.url || payload?.url;
    if (typeof url === "string" && isPublicHttpUrl(url)) return url;
    throw new Error(payload?.message || apiText("providerImageUploadFailed"));
}

async function resolveManjuReferenceImages(config: AiConfig, references: ReferenceImage[], options?: RequestOptions) {
    const refs = references.slice(0, 15);
    const urls: string[] = [];
    for (const image of refs) {
        try {
            urls.push(await uploadManjuReferenceImage(config, image, options));
            continue;
        } catch (error) {
            if (options?.signal?.aborted || axios.isCancel(error)) throw error;
        }
        try {
            const url = await resolveFetchableReferenceUrl(config, image, refs.length, { ...options, allowProviderUpload: false });
            if (/^https?:\/\//i.test(url)) {
                urls.push(url);
                continue;
            }
        } catch (error) {
            if (options?.signal?.aborted || axios.isCancel(error)) throw error;
        }
        // 文档写明参考图也兼容 data URL；上传和公网地址都失败时再内联，避免参考图被丢掉。
        urls.push(await prepareReferenceDataUrl(image, refs.length));
    }
    if (!urls.length) throw new Error(apiText("referenceImageReadFailed"));
    return urls;
}

/**
 * manju.my 同步出图（文档 https://manju.my/docs/ ，模型广场 gpt-image-2.6）：
 * POST /v1/images/generations，JSON。size 只能是广场列出的像素尺寸，n 为 1～4。
 * 参考图放 reference_images，最多 15 张。不要走 multipart /images/edits，文档写明生成接口不收表单。
 */
async function requestManjuImage(config: AiConfig, prompt: string, references: ReferenceImage[], count: number, options?: RequestOptions) {
    const body: Record<string, unknown> = {
        model: config.model,
        prompt: withSystemPrompt(config, prompt),
        n: Math.max(1, Math.min(count, 4)),
        size: resolveManjuImageSize(config.size),
    };
    if (references.length) body.reference_images = await resolveManjuReferenceImages(config, references, options);
    const response = await postImageJson<ImageApiResponse>(config, "/images/generations", body, options);
    return resolveImageApiResponse(config, response.data, options);
}

function isToapisBaseUrl(baseUrl: string) {
    // Domestic CN users use toapis.cn; the docs' international examples use toapis.com.
    return /toapis\.(com|cn)/i.test(baseUrl.trim());
}

/**
 * Google Gemini 4 文本族（toapis 目录：`gemini-4-neon` / `argon` / `carbon` / `hydrogen`）。
 * 文档：https://docs.toapis.com/docs/en/api-reference/models#text-models-111t
 * 型号页：https://toapis.com/model-guide/gemini-4-neon
 *
 * 与 3.x flash 的关键差异（官方 + ToAPIs）：
 *  - Chat Completions 的 `max_tokens` **必填**（缺了常 400）；
 *  - 思考档位是 `LOW|MEDIUM|HIGH|XHIGH`，不认 `MINIMAL` / `thinking_budget`；
 *  - 采样参数 temperature / top_p / top_k 会被忽略（别当错误）。
 */
function isGemini4TextModel(model: string) {
    const name = modelOptionName(model).trim().toLowerCase();
    return /gemini[\s._-]*4[\s._-]*(neon|argon|carbon|hydrogen)(?:$|[^a-z0-9])/i.test(name) || /^gemini-4-(neon|argon|carbon|hydrogen)(?:$|[-_.])/i.test(name);
}

/** Neon 官方同步默认输出上限；长分镜 / 续写也够用。 */
const GEMINI4_DEFAULT_MAX_TOKENS = 65536;

function resolveGemini4ThinkingLevel(effort?: ReasoningEffort | string | null): "LOW" | "MEDIUM" | "HIGH" | "XHIGH" {
    const value = String(effort || "").trim().toLowerCase();
    if (value === "low") return "LOW";
    if (value === "medium") return "MEDIUM";
    if (value === "xhigh") return "XHIGH";
    // auto / high / 未知 → HIGH（官方默认档；禁止 MINIMAL，上游会 400）
    return "HIGH";
}

/** OpenAI 兼容 `/chat/completions` 体：Gemini 4 必带 max_tokens，并透传 reasoning_effort。 */
function buildOpenAiChatCompletionPayload(config: AiConfig, messages: unknown, extra?: Record<string, unknown>): Record<string, unknown> {
    const model = config.model || "";
    const gemini4 = isGemini4TextModel(model);
    const effort = config.reasoningEffort;
    return {
        model,
        messages,
        ...(gemini4 ? { max_tokens: GEMINI4_DEFAULT_MAX_TOKENS } : {}),
        ...(effort && effort !== "auto" ? { reasoning_effort: effort } : {}),
        ...(extra || {}),
    };
}

/** apipath 的 /v1/uploads/images 长期 404，别每次参考图都先撞一枪。 */
function isApipathBaseUrl(baseUrl: string) {
    return /apipath\.top/i.test(baseUrl.trim());
}

function isReferenceBase64Unsupported(message: string) {
    return /参考图不支持\s*base64|does\s*not\s*support\s*base64|base64[^\n]{0,40}not\s*supported|invalid_request[^\n]{0,40}base64|base64[^\n]{0,40}(not\s*allowed|is\s*not\s*allowed|不允许|不支持)/i.test(message);
}

/**
 * Upstream states it only accepts public image URLs for references — base64 and/or multipart
 * uploads are rejected. Used to trigger the temporary-public-host retry on any relay.
 */
function isReferenceUrlRequired(message: string) {
    return (
        isReferenceBase64Unsupported(message) ||
        /only\s+supports?\s+image\s+urls|only\s+support\s+image\s+urls|image\s+urls?\s+are\s+(only\s+)?supported|multipart\s+(file\s+)?uploads?\s+(are\s+)?not\s+supported|does\s+not\s+(accept|support)\s+(base64|multipart)/i.test(message)
    );
}

/**
 * A reference URL the provider cannot fetch (dead host, HTML error page) surfaces upstream as
 * "remote image returned unexpected content type: text/html" — e.g. previously generated images
 * hosted on a flaky provider CDN. Verify the URL still serves image bytes before passing it;
 * when it does not, re-host fresh local bytes (IndexedDB survives restarts) on a temporary
 * public host instead.
 */
/** 把参考图解析成「可被上游 GET 到」的 URL：公网直链原样用；本地图走
 *  provider 上传 → 临时公共图床 → data URL 的兜底链（视频侧 apipath 也复用这条链）。 */
export async function resolveFetchableReferenceUrl(config: AiConfig, image: ReferenceImage, referenceCount: number, options?: RequestOptions & { allowProviderUpload?: boolean }) {
    const remoteUrl = [image.url, image.dataUrl].find((value) => value && isPublicHttpUrl(value) && !value.startsWith("data:"))?.trim();
    if (remoteUrl && (await fetchRemoteImageBlob(remoteUrl))) return remoteUrl;
    if (!remoteUrl && options?.allowProviderUpload && !isHfsyApiBaseUrl(config.baseUrl) && !isApipathBaseUrl(config.baseUrl)) {
        // hfsyapi / apipath 没有可用的 /v1/uploads/images（实测 404）— 直接走临时公共图床。
        try {
            return await uploadProviderReferenceImage(config, image, options);
        } catch (error) {
            if (options.signal?.aborted || axios.isCancel(error)) throw error;
            if (!isProviderUploadUnsupported(error)) throw error;
        }
    }
    try {
        const dataUrl = await prepareReferenceDataUrl(image, referenceCount);
        return await uploadTemporaryPublicImageFromDataUrl(dataUrl, options?.signal);
    } catch (error) {
        if (options?.signal?.aborted) throw error;
        // Last resort: the provider's network may still reach the original URL even when ours cannot.
        if (remoteUrl) return remoteUrl;
        throw error;
    }
}

async function resolveReferenceImageUrls(config: AiConfig, references: ReferenceImage[], options?: RequestOptions) {
    const urls: string[] = [];
    const referenceCount = Math.max(1, references.length);
    for (const image of references.slice(0, 14)) {
        urls.push(await resolveFetchableReferenceUrl(config, image, referenceCount, { ...options, allowProviderUpload: true }));
    }
    if (!urls.length) throw new Error(apiText("referenceImageReadFailed"));
    return urls;
}

/** hfsyapi is a New API fork: seedream there takes `reference_images` (public URLs), not the Volcengine `image` field. */
function usesHfsySeedreamImageApi(config: AiConfig) {
    return isSeedreamModel(config.model) && isHfsyApiBaseUrl(config.baseUrl);
}

/**
 * hfsyapi seedream (docs: https://www.hfsyapi.cn/docs):
 *   POST /v1/images/generations
 *   { model, prompt, reference_images: [url], n, size: "<WxH>", response_format }
 * `size` must be one of the docs' ~1K `sizeTable` pixel sizes (the "1K" in the parameter
 * description is a resolution tier, not a literal value). Reference images MUST be public URLs —
 * sending base64 in `image` gets the reference silently dropped (random output).
 */
async function requestHfsySeedreamImage(config: AiConfig, prompt: string, references: ReferenceImage[], count: number, options?: RequestOptions) {
    const n = Math.max(1, Math.min(count, 10));
    const body: Record<string, unknown> = {
        model: config.model,
        prompt: withSystemPrompt(config, prompt),
        size: resolveHfsySeedreamSize(config.size),
        response_format: IMAGE_RESPONSE_FORMAT,
    };
    if (n > 1) body.n = n;
    if (references.length) {
        // The docs cap reference images at 10 per request.
        const refs = references.slice(0, 10);
        const dataUrls = await Promise.all(refs.map((image) => prepareReferenceDataUrl(image, refs.length)));
        // Public URLs are what the docs ask for; if no host is reachable, fall back to the data URLs
        // themselves rather than dropping the reference and silently generating a random image.
        try {
            body.reference_images = await resolveReferenceImageUrls(config, refs, options);
        } catch (error) {
            if (options?.signal?.aborted) throw error;
            body.reference_images = dataUrls;
        }
    }
    const response = await postImageJson<ImageApiResponse>(config, "/images/generations", body, options);
    return resolveImageApiResponse(config, response.data, options);
}

/** APIMart GPT-Image-2.5 (flare/sunburst, incl. relay suffixes like -official). */
function isApimartGptImage25Model(model: string) {
    return /^gpt-image-2\.5-(flare|sunburst)/i.test(model.trim());
}

/**
 * APIMart GPT-Image-2（`gpt-image-2` / 别名 `gpt-image-2-ext`）：文档
 * docs.apimart.ai/cn/api-reference/images/gpt-image-2/generation —— 文生图/图生图都是同一个
 * 异步 JSON 任务 `POST /images/generations`，参考图走 `image_urls`（最多 15 张，URL 与
 * base64 可混填），`size` 是比例、`resolution` 是小写 `1k/2k/4k`。
 * 2.5（flare/sunburst）走自己的分支，别被这里吞掉。
 */
function isApimartGptImage2Model(model: string) {
    return /^gpt-image-2(?:$|-)/i.test(model.trim());
}

/**
 * APIMart Nano-Banana-2-Lite (incl. relay suffixes like -ext). Maps to Gemini 3.1 Flash Lite Image,
 * served via POST /v1/images/generations (async task) — NOT /chat/completions. Fixed at 1K.
 */
function isApimartNanoBananaLiteModel(model: string) {
    return /nano-banana-2-lite/i.test(model.trim());
}

/**
 * APIMart Nano-Banana-2 (non-lite, incl. -ext). Maps to gemini-3.1-flash-image-preview, served via
 * the same async /images/generations task with image_urls (string array) + size aspect-ratio +
 * top-level resolution (0.5K/1K/2K/4K). The model name has no "gemini" token, so the generic
 * isGeminiNativeImageModel() predicate never matches it — handle the whole nano-banana family here.
 */
function isApimartNanoBananaModel(model: string) {
    return /nano-banana/i.test(model.trim());
}

/**
 * APIMart GPT-Image-2.5 per docs.apimart.ai: editing is NOT multipart /images/edits (400) —
 * it is the async JSON task on /images/generations with `image_urls` (public HTTP(S) URLs
 * only, up to 16). Local refs upload via /v1/uploads/images (temporary public host as
 * fallback). Submission returns data[0].task_id; the shared poller reads
 * data.result.images[].url[] on /tasks/{id}.
 */
async function requestApimartGptImage(config: AiConfig, prompt: string, references: ReferenceImage[], count: number, options?: RequestOptions) {
    const n = Math.max(1, Math.min(4, count));
    const body: Record<string, unknown> = {
        model: config.model,
        prompt: withSystemPrompt(config, prompt),
        ...resolveApimartImageParams(config, n),
    };
    if (references.length) {
        const urls: string[] = [];
        // APIMart 图生图最多 15 张参考图，超过直接回 `image_urls exceeds max 15`。
        for (const image of references.slice(0, 15)) {
            urls.push(await resolveFetchableReferenceUrl(config, image, Math.max(1, references.length), { ...options, allowProviderUpload: true }));
        }
        if (!urls.length) throw new Error(apiText("referenceImageReadFailed"));
        body.image_urls = urls;
        // GPT-Image-2 文档写得很明确：「不传 size 时输出分辨率 = 输入图分辨率；传 size 则强制按指定
        // 尺寸出图」——画布选了画幅就必须传 size，否则出图跟着参考图比例走。其它族（2.5 / seedream）
        // 保持原来的「不传 size，由服务端按参考图决定」。
        if (!isApimartGptImage2Model(config.model)) delete body.size;
    }
    const response = await postApimartImageJson<ImageApiResponse>(config, "/images/generations", body, options);
    return resolveImageApiResponse(config, response.data, options);
}

/**
 * 通联平台（`*.apipath.top`）gpt-image 家族：`POST /v1/images/generations` 提交
 * （OpenAI 兼容 model / prompt / n / size + 平台标准 `aspect_ratio` / `quality`），
 * 返回 `{ task_no, status }` 后由 `resolveImageApiResponse` 的异步链接管
 * （轮询 `/v1/tasks/{task_no}`，见 `resolveImagePollPaths` 的 apipath 分支）。
 * 参考图按平台标准字段 `reference_images`（公网 URL 字符串数组，模型目录上限 4 张）：
 * 公网 URL 优先 → provider 上传 → 临时公共图床，全失败兜底 data URL（服务端吃不下会明确报错，
 * 绝不静默丢参考图随机出图）。
 */
async function requestApipathGptImage(config: AiConfig, prompt: string, references: ReferenceImage[], count: number, options?: RequestOptions) {
    const n = Math.max(1, Math.min(count, 4));
    const quality = normalizeQuality(config.quality);
    const body: Record<string, unknown> = {
        model: config.model,
        prompt: withSystemPrompt(config, prompt),
        n,
        size: resolveGptImageRequestSize(config.model, quality, config.size),
        aspect_ratio: resolveApimartSize("gpt-image-2", config.size),
    };
    if (quality) body.quality = quality;
    if (references.length) {
        const refs = references.slice(0, 4);
        const dataUrls = await Promise.all(refs.map((image) => prepareReferenceDataUrl(image, refs.length)));
        try {
            const urls: string[] = [];
            for (const image of refs) {
                urls.push(await resolveFetchableReferenceUrl(config, image, refs.length, { ...options, allowProviderUpload: true }));
            }
            if (!urls.length) throw new Error(apiText("referenceImageReadFailed"));
            body.reference_images = urls;
        } catch (error) {
            if (options?.signal?.aborted || axios.isCancel(error)) throw error;
            body.reference_images = dataUrls;
        }
    }
    const response = await postImageJson<ImageApiResponse>(config, "/images/generations", body, options);
    return resolveImageApiResponse(config, response.data, options);
}

/** ToAPIs GPT-Image-2.5 (flare/sunburst, incl. -official suffixes). */
function isToapisGptImage25Model(model: string) {
    return /^gpt-image-2\.5-(flare|sunburst)/i.test(model.trim());
}

/**
 * ToAPIs GPT-Image-2.5 per docs.toapis.com: unified async image task on POST /v1/images/generations.
 * Reference images go in `image_urls` as an array of objects `[{ url }]` (public URLs only — base64
 * is rejected with "base64 image is not allowed"). Local refs upload via /v1/uploads/images.
 * size is an aspect-ratio token ("1:1", "16:9", …); resolution lives in metadata.resolution
 * ("0.5K"/"1K"/"2K"/"4K"); quality supports low/medium/high/xhigh/max. Submission returns
 * { id: task_id, status: "queued" }; the shared poller reads /v1/images/generations/{id}.
 */
async function requestToapisGptImage25(config: AiConfig, prompt: string, references: ReferenceImage[], count: number, options?: RequestOptions) {
    const n = Math.max(1, Math.min(4, count));
    const body: Record<string, unknown> = {
        model: config.model,
        prompt: withSystemPrompt(config, prompt),
        n,
        size: resolveToapisGptImage25Size(config.size),
    };
    const quality = normalizeQuality(config.quality);
    if (quality) body.quality = quality;
    const resolution = resolveToapisGptImage25Resolution(config.quality);
    if (resolution) body.metadata = { resolution };
    if (references.length) {
        // image_urls is an array of { url } objects — base64 is rejected outright.
        const urls: Array<{ url: string }> = [];
        for (const image of references.slice(0, 16)) {
            urls.push({ url: await resolveFetchableReferenceUrl(config, image, Math.max(1, references.length), { ...options, allowProviderUpload: true }) });
        }
        if (!urls.length) throw new Error(apiText("referenceImageReadFailed"));
        body.image_urls = urls;
    }
    const response = await postImageJson<ImageApiResponse>(config, "/images/generations", body, options);
    return resolveImageApiResponse(config, response.data, options);
}

function resolveToapisGptImage25Size(size: string) {
    return resolveApimartSize("gpt-image-2", size);
}

function resolveToapisGptImage25Resolution(quality: string) {
    const normalized = normalizeQuality(quality);
    if (!normalized) return undefined;
    if (normalized === "low" || normalized === "standard") return "1K";
    if (normalized === "high") return "4K";
    return "2K";
}

/** ToAPIs gpt-image-2 ratio whitelist (docs.toapis.com gpt-image-2/generation). Note: no 3:1 / 1:3. */
const TOAPIS_GPT_IMAGE_RATIOS = ["1:1", "3:2", "2:3", "4:3", "3:4", "5:4", "4:5", "16:9", "9:16", "2:1", "1:2", "21:9", "9:21"];

/** ToAPIs bare `gpt-image-2` (the docs page without -official / 2.5 suffixes). */
function isToapisGptImage2Model(model: string) {
    return /^gpt-image-2$/i.test(model.trim());
}

function resolveToapisGptImage2Size(size: string) {
    const value = size.trim();
    if (!value || value.toLowerCase() === "auto") return "auto";
    const dimensions = parseImageDimensions(value);
    const ratioText = dimensions ? `${dimensions.width}:${dimensions.height}` : value;
    return closestAspectRatioLabel(ratioText, TOAPIS_GPT_IMAGE_RATIOS);
}

/** ToAPIs gpt-image-2: top-level `resolution` tier, lowercase 1k / 2k / 4k. */
function resolveToapisGptImage2Resolution(quality: string) {
    const normalized = normalizeQuality(quality);
    if (!normalized) return undefined;
    if (normalized === "low" || normalized === "standard") return "1k";
    if (normalized === "high") return "4k";
    return "2k";
}

/**
 * ToAPIs gpt-image-2 per docs.toapis.com/docs/en/api-reference/images/gpt-image-2/generation:
 * async task on POST /v1/images/generations — submission returns
 * { id, object:"generation.task", status:"queued" } and the shared poller reads
 * /v1/images/generations/{id}. `size` is a ratio token (pixel WxH → 400
 * 「参数 size 的值不受支持」), `resolution` is a top-level 1k/2k/4k tier, and base64
 * references are rejected — refs must be public URLs (local files upload via /v1/uploads/images).
 */
async function requestToapisGptImage2(config: AiConfig, prompt: string, references: ReferenceImage[], count: number, options?: RequestOptions) {
    const n = Math.max(1, Math.min(10, count));
    const body: Record<string, unknown> = {
        model: config.model,
        prompt: withSystemPrompt(config, prompt),
        n,
        size: resolveToapisGptImage2Size(config.size),
        response_format: "url",
    };
    const resolution = resolveToapisGptImage2Resolution(config.quality);
    if (resolution) body.resolution = resolution;
    // Docs: only "transparent" is accepted — omit the field entirely for normal generation.
    const background = normalizeBackground(config.background);
    if (background) body.background = background;
    if (references.length) {
        // image_urls is a plain string array here (max 14) — base64 is rejected outright.
        const urls: string[] = [];
        for (const image of references.slice(0, 14)) {
            urls.push(await resolveFetchableReferenceUrl(config, image, Math.max(1, references.length), { ...options, allowProviderUpload: true }));
        }
        if (!urls.length) throw new Error(apiText("referenceImageReadFailed"));
        body.image_urls = urls;
    }
    const response = await postImageJson<ImageApiResponse>(config, "/images/generations", body, options);
    return resolveImageApiResponse(config, response.data, options);
}

async function requestGeminiRelayImageToImage(config: AiConfig, prompt: string, references: ReferenceImage[], count: number, options?: RequestOptions) {
    const imageUrls = await resolveReferenceImageUrls(config, references, options);
    const imageParams = resolveGeminiRelayImageParams(config, count);
    const { metadata, ...restParams } = imageParams as Record<string, unknown> & { metadata?: { resolution?: string } };
    try {
        const response = await postImageJson<ImageApiResponse>(
            config,
            "/images/generations",
            {
                model: config.model,
                prompt: withSystemPrompt(config, prompt),
                image_urls: imageUrls,
                ...restParams,
                ...(metadata ? { metadata } : {}),
            },
            options,
        );
        return await resolveImageApiResponse(config, response.data, options);
    } catch (error) {
        const message = readAxiosError(error, apiText("requestFailed"));
        // Keep the raw Imagen-only signal so callers can fall back to generateContent.
        if (isImagenOnlyEndpointError(message)) throw new Error(message);
        throw new Error(normalizeImageApiErrorMessage(message, config.model));
    }
}

function appendOpenAiImageParams(formData: FormData, params: Record<string, unknown>) {
    for (const [key, value] of Object.entries(params)) {
        if (value == null || typeof value === "object") continue;
        formData.set(key, String(value));
    }
}

async function requestVolcengineImageGeneration(config: AiConfig, prompt: string, references: ReferenceImage[], count: number, options?: RequestOptions) {
    const refs = await Promise.all(references.map((image) => prepareReferenceDataUrl(image, Math.max(1, references.length || 1))));
    const body: Record<string, unknown> = {
        model: config.model,
        prompt: withSystemPrompt(config, prompt),
        ...resolveVolcengineImageParams(config, count),
    };
    if (refs.length === 1) body.image = refs[0];
    else if (refs.length > 1) body.image = refs;
    const response = await postImageJson<ImageApiResponse>(config, "/images/generations", body, options);
    return resolveImageApiResponse(config, response.data, options);
}

/** Many OpenAI-compatible relays (New API style) expose img2img on /images/generations + `image`, not multipart /images/edits. */
async function requestOpenAiCompatImageToImageViaGenerations(config: AiConfig, prompt: string, references: ReferenceImage[], count: number, options?: RequestOptions) {
    const refs = await Promise.all(references.map((image) => prepareReferenceDataUrl(image, Math.max(1, references.length || 1))));
    if (!refs.length) throw new Error(apiText("referenceImageReadFailed"));
    const body: Record<string, unknown> = {
        model: config.model,
        prompt: withSystemPrompt(config, prompt),
        ...resolveOpenAiImageParams(config, count),
    };
    body.image = refs.length === 1 ? refs[0] : refs;
    try {
        const response = await postImageJson<ImageApiResponse>(config, "/images/generations", body, options);
        return resolveImageApiResponse(config, response.data, options);
    } catch (error) {
        const message = readAxiosError(error, apiText("requestFailed"));
        // Upstream explicitly demands public image URLs (rejects base64 data URLs and/or multipart).
        // Upload references to a short-lived public host and retry with image_urls — regardless of
        // which relay this is, the message itself is the trigger.
        if (!isReferenceUrlRequired(message)) throw error;
        const imageUrls = await Promise.all(refs.map((dataUrl) => uploadTemporaryPublicImageFromDataUrl(dataUrl, options?.signal)));
        const retryBody: Record<string, unknown> = {
            model: config.model,
            prompt: withSystemPrompt(config, prompt),
            ...resolveOpenAiImageParams(config, count),
            image_urls: imageUrls,
            image: imageUrls.length === 1 ? imageUrls[0] : imageUrls,
        };
        const response = await postImageJson<ImageApiResponse>(config, "/images/generations", retryBody, options);
        return resolveImageApiResponse(config, response.data, options);
    }
}

function isImageEditsEndpointMissing(error: unknown, message: string) {
    if (axios.isAxiosError(error)) {
        const status = error.response?.status;
        if (status === 404 || status === 405) return true;
        // Some relays answer 400 when the endpoint exists but cannot serve this model/request.
        if (status === 400 && isImageEditsModelRestricted(message)) return true;
    }
    return isImageEditsModelRestricted(message) || /404|not\s*found|接口地址不存在|unknown\s*url|invalid\s*url|method\s*not\s*allowed|405|does\s*not\s*exist/i.test(message);
}

/**
 * Relays that reject multipart /images/edits for non-Grok models or demand public image URLs
 * ("only supports Grok image models", "async image tasks only support image URLs; multipart file
 * uploads are not supported"). The endpoint exists, but this request can never succeed on it —
 * fall through to the URL/base64 generations paths instead of surfacing the raw error.
 */
function isImageEditsModelRestricted(message: string) {
    return /only\s+supports?\s+grok|multipart\s+(file\s+)?uploads?\s+(are\s+)?not\s+supported|async\s+image\s+tasks\s+only\s+support|only\s+supports?\s+image\s+urls/i.test(message);
}

/**
 * New API 系中转把「所有渠道都试过仍失败」统一收敛成 **503**，body 可能是
 * `{"error":{"message":"当前分组 default 下对于模型 xxx 无可用渠道…"}}`，也可能是一段
 * HTML/空 body（于是前端只剩 `readStatusError(503)` 的「服务繁忙」）。
 *
 * 图片模型撞上它有两种成因，都值得再试一跳：
 *   1. 该中转只在 `/chat/completions` 暴露这个图模型（New API 选渠道只按 model+group，
 *      不看端点，所以真正的失败发生在它转发给上游之后）；
 *   2. 上游渠道瞬时过载 / 额度耗尽 —— 这一跳多半也救不回来，但成本只有一次请求。
 * 无 key 时上游先回 401，所以这个 503 一定出现在鉴权之后，不是 CDN 层拦截。
 */
function isImageChannelUnavailable(error: unknown, message: string) {
    if (axios.isAxiosError(error) && error.response?.status === 503) return true;
    return /no\s+available\s+channel|无可用渠道|没有可用渠道|当前分组|no\s+available\s+provider|渠道.*(不可用|已禁用|耗尽)/i.test(
        message,
    );
}

function pushChatImageCandidate(urls: string[], value: unknown) {
    if (typeof value !== "string") return;
    const text = value.trim();
    if (!text) return;
    if (text.startsWith("data:image/")) {
        urls.push(text.replace(/\s/g, ""));
        return;
    }
    for (const match of text.matchAll(/data:image\/[a-z0-9.+-]+;base64,[a-z0-9+/=\s]+/gi)) {
        urls.push(match[0].replace(/\s/g, ""));
    }
    for (const match of text.matchAll(/!\[[^\]]*]\((https?:\/\/[^)\s]+)\)/gi)) {
        urls.push(match[1]);
    }
    if (/^https?:\/\/\S+$/i.test(text)) urls.push(text);
}

function collectChatImageSources(payload: unknown) {
    const urls: string[] = [];
    const choices = (payload as { choices?: Array<{ message?: { content?: unknown } }> })?.choices || [];
    for (const choice of choices) {
        const content = choice.message?.content;
        if (typeof content === "string") {
            pushChatImageCandidate(urls, content);
            continue;
        }
        if (!Array.isArray(content)) continue;
        for (const part of content) {
            if (!part || typeof part !== "object") continue;
            const record = part as { text?: string; url?: string; image?: string; image_url?: { url?: string } };
            pushChatImageCandidate(urls, record.image_url?.url);
            pushChatImageCandidate(urls, record.url);
            pushChatImageCandidate(urls, record.image);
            pushChatImageCandidate(urls, record.text);
        }
    }
    return [...new Set(urls)];
}

/** Some relays (including New API forks) expose gpt-image only on /chat/completions and 404 the Images API. */
async function requestChatCompletionsImages(config: AiConfig, prompt: string, references: ReferenceImage[], options?: RequestOptions) {
    const text = withSystemPrompt(config, prompt);
    const content: Array<{ type: "text"; text: string } | { type: "image_url"; image_url: { url: string } }> = [{ type: "text", text }];
    const refs = await Promise.all(references.map((image) => prepareReferenceDataUrl(image, Math.max(1, references.length || 1))));
    for (const url of refs) content.push({ type: "image_url", image_url: { url } });
    const response = await postImageJson<unknown>(
        config,
        "/chat/completions",
        {
            model: config.model,
            messages: [{ role: "user", content: references.length ? content : text }],
            stream: false,
        },
        options,
    );
    const sources = collectChatImageSources(response.data);
    const images: GeneratedImageResult[] = [];
    for (const source of sources) {
        const dataUrl = source.startsWith("data:image/") ? source : await imageToDataUrl({ url: source });
        if (dataUrl.startsWith("data:image/")) images.push({ id: nanoid(), dataUrl });
    }
    if (!images.length) throw new Error(apiText("requestFailed"));
    return images;
}

/**
 * APIMart Nano-Banana family (gemini-3.1-flash-image-preview / flash-lite-image and -ext aliases):
 * async task on POST /v1/images/generations (NOT /chat/completions, NOT /images/edits). References
 * go in `image_urls` as a string array (full URL or a complete `data:image/...;base64,` Data URI).
 * Lite is fixed at 1K; non-lite supports 0.5K/1K/2K/4K. Submission returns { code:200,
 * data:[{ status:"submitted", task_id }] }; the shared poller reads /tasks/{id}.
 */
async function requestApimartNanoBanana(config: AiConfig, prompt: string, references: ReferenceImage[], options?: RequestOptions) {
    const lite = isApimartNanoBananaLiteModel(config.model);
    const body: Record<string, unknown> = {
        model: config.model,
        prompt: withSystemPrompt(config, prompt),
        size: resolveApimartSize(config.model, config.size),
        resolution: lite ? "1K" : resolveApimartResolution(config.model, config.quality),
        n: 1,
    };
    if (!lite && !body.resolution) body.resolution = "1K";
    if (references.length) {
        // image_urls is a plain string array; base64 Data URIs are accepted (max 14).
        const urls: string[] = [];
        for (const image of references.slice(0, 14)) {
            const dataUrl = await prepareReferenceDataUrl(image, Math.max(1, references.length));
            urls.push(dataUrl);
        }
        if (!urls.length) throw new Error(apiText("referenceImageReadFailed"));
        body.image_urls = urls;
        // Image-to-image: let the service derive dimensions from the references.
        delete body.size;
    }
    const response = await postImageJson<ImageApiResponse>(config, "/images/generations", body, options);
    return resolveImageApiResponse(config, response.data, options);
}

/** Map "quality + ratio" to an explicit pixel dimension like "3840x2160". */
function resolveSize(quality: string | undefined, ratio: string): string {
    const parsedRatio = parseImageRatio(ratio);
    const basePixels = quality ? QUALITY_BASE[quality] : undefined;
    const isLandscape = parsedRatio.width >= parsedRatio.height;
    const longRatio = isLandscape ? parsedRatio.width / parsedRatio.height : parsedRatio.height / parsedRatio.width;
    let longSide: number;
    let shortSide: number;

    if (basePixels) {
        const targetPixels = basePixels * basePixels;
        const longSideRaw = Math.sqrt(targetPixels * longRatio);
        longSide = Math.floor(longSideRaw / IMAGE_SIZE_STEP) * IMAGE_SIZE_STEP;
        shortSide = Math.round(longSide / longRatio / IMAGE_SIZE_STEP) * IMAGE_SIZE_STEP;
    } else {
        shortSide = DEFAULT_IMAGE_SHORT_SIDE;
        longSide = Math.round((shortSide * longRatio) / IMAGE_SIZE_STEP) * IMAGE_SIZE_STEP;
    }

    const width = isLandscape ? longSide : shortSide;
    const height = isLandscape ? shortSide : longSide;
    validateImageSize(width, height);
    return `${width}x${height}`;
}

function parseRatioValue(value: string) {
    const parts = value.split(":");
    if (parts.length !== 2) throw new Error(apiText("invalidImageSizeFormat"));
    const w = Number(parts[0]);
    const h = Number(parts[1]);
    if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) throw new Error(apiText("positiveImageRatio"));
    return { width: w, height: h };
}

function parseImageRatio(value: string) {
    const ratio = parseRatioValue(value);
    if (Math.max(ratio.width, ratio.height) / Math.min(ratio.width, ratio.height) > IMAGE_MAX_RATIO) throw new Error(apiText("imageRatioLimit"));
    return ratio;
}

function parseImageDimensions(value: string) {
    const match = value.match(/^(\d+)x(\d+)$/i);
    if (!match) return null;
    return { width: Number(match[1]), height: Number(match[2]) };
}

function validateImageSize(width: number, height: number) {
    if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) throw new Error(apiText("positiveImageDimensions"));
    if (width % IMAGE_SIZE_STEP !== 0 || height % IMAGE_SIZE_STEP !== 0) throw new Error(apiText("imageDimensionStep"));
    if (Math.max(width, height) > IMAGE_MAX_EDGE) throw new Error(apiText("imageEdgeLimit"));
    if (Math.max(width, height) / Math.min(width, height) > IMAGE_MAX_RATIO) throw new Error(apiText("imageRatioLimit"));
    const pixels = width * height;
    if (pixels < IMAGE_MIN_PIXELS || pixels > IMAGE_MAX_PIXELS) throw new Error(apiText("imagePixelLimit"));
}

/**
 * 「质量 + 比例」→ 明确像素尺寸。
 *
 * ⚠️ miora 系模型（`hy-image-3.5*` / `miora-image*`）上游**只认固定尺寸表**，任意像素值会整单 400
 * `unsupported_image_size`（再被网关包成 502）。所以这类模型算完尺寸后必须再过一遍
 * `resolveMioraImageSize` 吸附到白名单档位 —— 见 `constant/image-size-presets.ts`。
 */
function resolveRequestSize(quality: string | undefined, size: string, model?: string) {
    const value = size.trim();
    if (!value || value.toLowerCase() === "auto") return undefined;
    const dimensions = parseImageDimensions(value);
    let resolved: string;
    if (dimensions) {
        validateImageSize(dimensions.width, dimensions.height);
        resolved = `${dimensions.width}x${dimensions.height}`;
    } else if (value.includes(":")) {
        resolved = resolveSize(quality, value);
    } else {
        throw new Error(apiText("invalidImageSizeFormat"));
    }
    if (model && isMioraImageFamilyModel(model)) {
        // 白名单吸附：1:1 / 4:3 / 3:2 / 16:9 / 9:16 / 21:9 各一档，画幅保持不变、只是落到可用的档位。
        return resolveMioraImageSize(resolved) || undefined;
    }
    return resolved;
}

/**
 * Map UI size/ratio into channel-friendly sizes for GPT Image models.
 * Relays (NewAPI etc.) often reject uncommon WxH like 2720x1536 even when OpenAI accepts them.
 */
function resolveGptImageRequestSize(model: string, quality: string | undefined, size: string) {
    const value = size.trim();
    if (!value || value.toLowerCase() === "auto") return "auto";

    if (isGptImageFixedSizeModel(model)) {
        return snapToFixedGptImageSize(value);
    }

    const dimensions = parseImageDimensions(value);
    if (dimensions) {
        validateImageSize(dimensions.width, dimensions.height);
        return `${dimensions.width}x${dimensions.height}`;
    }
    if (value.includes(":")) return resolveGptImage2PresetSize(quality, value);
    throw new Error(apiText("invalidImageSizeFormat"));
}

const GPT_IMAGE_FIXED_SIZES = [
    { width: 1024, height: 1024, size: "1024x1024" },
    { width: 1536, height: 1024, size: "1536x1024" },
    { width: 1024, height: 1536, size: "1024x1536" },
];

/** Popular gpt-image-2 sizes that most distributors whitelist. */
const GPT_IMAGE_2_PRESETS: Array<{ ratio: number; low: string; medium: string; high: string }> = [
    { ratio: 1, low: "1024x1024", medium: "2048x2048", high: "2048x2048" },
    { ratio: 3 / 2, low: "1536x1024", medium: "2304x1536", high: "2880x1920" },
    { ratio: 2 / 3, low: "1024x1536", medium: "1536x2304", high: "1920x2880" },
    { ratio: 4 / 3, low: "1360x1024", medium: "2048x1536", high: "2720x2040" },
    { ratio: 3 / 4, low: "1024x1360", medium: "1536x2048", high: "2040x2720" },
    { ratio: 16 / 9, low: "1536x864", medium: "2048x1152", high: "3840x2160" },
    { ratio: 9 / 16, low: "864x1536", medium: "1152x2048", high: "2160x3840" },
];

function snapToFixedGptImageSize(size: string) {
    const targetRatio = readSizeAspectRatio(size);
    let bestSize = GPT_IMAGE_FIXED_SIZES[0].size;
    let bestDelta = Number.POSITIVE_INFINITY;
    for (const item of GPT_IMAGE_FIXED_SIZES) {
        const delta = Math.abs(item.width / item.height - targetRatio);
        if (delta < bestDelta) {
            bestSize = item.size;
            bestDelta = delta;
        }
    }
    return bestSize;
}

function resolveGptImage2PresetSize(quality: string | undefined, ratio: string) {
    const parsed = parseImageRatio(ratio);
    const target = parsed.width / parsed.height;
    let bestPreset = GPT_IMAGE_2_PRESETS[0];
    let bestDelta = Number.POSITIVE_INFINITY;
    for (const preset of GPT_IMAGE_2_PRESETS) {
        const delta = Math.abs(preset.ratio - target);
        if (delta < bestDelta) {
            bestPreset = preset;
            bestDelta = delta;
        }
    }
    const tier = resolveGptImage2QualityTier(quality);
    return bestPreset[tier];
}

function resolveGptImage2QualityTier(quality: string | undefined): "low" | "medium" | "high" {
    if (quality === "low" || quality === "standard") return "low";
    if (quality === "high") return "high";
    return "medium";
}

function readSizeAspectRatio(size: string) {
    const value = size.trim();
    const dimensions = parseImageDimensions(value);
    if (dimensions) return dimensions.width / Math.max(1, dimensions.height);
    if (value.includes(":")) {
        const ratio = parseImageRatio(value);
        return ratio.width / ratio.height;
    }
    return 1;
}

function resolveGeminiImageConfig(config: AiConfig) {
    const value = (config.size || "").trim();
    const dimensions = parseImageDimensions(value);
    const ratioText = dimensions ? `${dimensions.width}:${dimensions.height}` : value;
    const aspectRatio = value && value.toLowerCase() !== "auto" ? closestGeminiAspectRatio(ratioText) : undefined;
    const imageSize = supportsGeminiImageSize(config.model) ? resolveGeminiImageSize(config.quality, dimensions) : undefined;
    const imageConfig = {
        ...(aspectRatio ? { aspectRatio } : {}),
        ...(imageSize ? { imageSize } : {}),
    };
    // Official Gemini image API expects generationConfig.imageConfig.{aspectRatio,imageSize}.
    // Older mistaken shape responseFormat.image was ignored → always defaulted to 1:1.
    return Object.keys(imageConfig).length ? { imageConfig } : {};
}

function closestGeminiAspectRatio(value: string) {
    const normalized = value.includes("x") || value.includes("X") ? value.replace(/[xX×]/g, ":") : value;
    const ratio = parseRatioValue(normalized);
    const target = ratio.width / ratio.height;
    return GEMINI_SUPPORTED_RATIOS.reduce((best, item) => {
        const current = parseRatioValue(item);
        const bestRatio = parseRatioValue(best);
        return Math.abs(current.width / current.height - target) < Math.abs(bestRatio.width / bestRatio.height - target) ? item : best;
    });
}

function resolveGeminiImageSize(quality: string, dimensions: { width: number; height: number } | null) {
    const normalizedQuality = normalizeQuality(quality);
    if (normalizedQuality) return GEMINI_IMAGE_SIZE_BY_QUALITY[normalizedQuality];
    if (!dimensions) return undefined;
    const edge = Math.max(dimensions.width, dimensions.height);
    if (edge <= 768) return "512";
    if (edge <= 1536) return "1K";
    if (edge <= 3072) return "2K";
    return "4K";
}

function supportsGeminiImageSize(model: string) {
    const value = model.toLowerCase();
    return value.includes("gemini-3") || value.includes("3.1") || value.includes("3-pro");
}

const IMAGE_TASK_SUCCESS = new Set(["completed", "succeeded", "success", "done", "finished", "complete", "ok"]);
const IMAGE_TASK_FAILURE = new Set(["failed", "cancelled", "canceled", "expired", "failure"]);

function isImageTaskSuccessStatus(status?: string | null) {
    return IMAGE_TASK_SUCCESS.has(String(status || "").trim().toLowerCase());
}

function isImageTaskFailureStatus(status?: string | null) {
    return IMAGE_TASK_FAILURE.has(String(status || "").trim().toLowerCase());
}

function coerceRawBase64DataUrl(value: string) {
    const raw = String(value || "").trim();
    if (!raw) return "";
    if (/^data:image\//i.test(raw) || /^https?:\/\//i.test(raw) || raw.startsWith("/")) return raw;
    // Bare base64 without data: prefix (common on some relays).
    if (/^[A-Za-z0-9+/=\s]{80,}$/.test(raw) && !/\s{2,}/.test(raw.trim())) {
        return `data:image/png;base64,${raw.replace(/\s+/g, "")}`;
    }
    return raw;
}

function resolveImageDataUrl(item: Record<string, unknown> | string) {
    if (typeof item === "string") return coerceRawBase64DataUrl(item) || null;
    if (typeof item.b64_json === "string" && item.b64_json) {
        return coerceRawBase64DataUrl(item.b64_json.startsWith("data:") ? item.b64_json : `data:image/png;base64,${item.b64_json}`);
    }
    for (const key of ["b64", "base64", "image_base64"] as const) {
        const value = item[key];
        if (typeof value === "string" && value) {
            const coerced = coerceRawBase64DataUrl(value.startsWith("data:") ? value : `data:image/png;base64,${value}`);
            if (coerced) return coerced;
        }
    }
    if (typeof item.url === "string" && item.url) return coerceRawBase64DataUrl(item.url);
    if (Array.isArray(item.url)) {
        const first = item.url.find((value): value is string => typeof value === "string" && Boolean(value));
        if (first) return coerceRawBase64DataUrl(first);
    }
    if (typeof item.dataUrl === "string" && item.dataUrl) return coerceRawBase64DataUrl(item.dataUrl);
    if (typeof item.fileUrl === "string" && item.fileUrl) return coerceRawBase64DataUrl(item.fileUrl);
    if (typeof item.file_url === "string" && item.file_url) return coerceRawBase64DataUrl(item.file_url);
    if (typeof item.image === "string" && item.image) return coerceRawBase64DataUrl(item.image);
    if (typeof item.image_url === "string" && item.image_url) return coerceRawBase64DataUrl(item.image_url);
    if (item.image_url && typeof item.image_url === "object") {
        const nested = (item.image_url as { url?: unknown }).url;
        if (typeof nested === "string" && nested) return coerceRawBase64DataUrl(nested);
    }
    if (typeof item.imageUrl === "string" && item.imageUrl) return coerceRawBase64DataUrl(item.imageUrl);
    return null;
}

function asImageRecordList(value: unknown): Array<Record<string, unknown> | string> | null {
    if (!Array.isArray(value) || !value.length) return null;
    if (value.every((item) => typeof item === "string" || (item && typeof item === "object"))) {
        return value as Array<Record<string, unknown> | string>;
    }
    return null;
}

function collectImageList(payload: ImageApiResponse) {
    const nestedResult = payload.result;
    const dataObject = payload.data && !Array.isArray(payload.data) ? (payload.data as Record<string, unknown>) : null;
    const dataResult =
        dataObject && typeof dataObject.result === "object" && dataObject.result
            ? (dataObject.result as { images?: unknown; data?: unknown; url?: string; output?: unknown; files?: unknown })
            : null;
    const lists = [
        asImageRecordList(payload.data),
        asImageRecordList(payload.images),
        asImageRecordList(payload.results),
        asImageRecordList(nestedResult?.data),
        asImageRecordList(nestedResult?.images),
        asImageRecordList(dataResult?.images),
        asImageRecordList(dataResult?.data),
        asImageRecordList(dataObject?.images),
        asImageRecordList(dataObject?.output),
        asImageRecordList(dataObject?.files),
        asImageRecordList((payload as { output?: unknown }).output),
        asImageRecordList((payload as { files?: unknown }).files),
    ].filter((list): list is Array<Record<string, unknown> | string> => Array.isArray(list));
    const fromLists = lists.flatMap((list) => list.map(resolveImageDataUrl).filter((value): value is string => Boolean(value)));
    const resultUrl = typeof (payload as { result_url?: unknown }).result_url === "string" ? (payload as { result_url: string }).result_url : undefined;
    const dataResultUrl = typeof dataObject?.result_url === "string" ? dataObject.result_url : undefined;
    const dataUrl = typeof dataObject?.url === "string" ? dataObject.url : undefined;
    const dataOutput = typeof dataObject?.output === "string" ? dataObject.output : undefined;
    const topOutput = typeof (payload as { output?: unknown }).output === "string" ? ((payload as { output: string }).output) : undefined;
    const singles = [
        payload.url,
        nestedResult?.url,
        typeof dataResult?.url === "string" ? dataResult.url : undefined,
        resultUrl,
        dataResultUrl,
        dataUrl,
        dataOutput,
        topOutput,
        typeof dataObject?.result === "string" ? dataObject.result : undefined,
    ].filter((value): value is string => typeof value === "string" && Boolean(value));
    const all = [...singles, ...fromLists].map((value) => coerceRawBase64DataUrl(value)).filter(Boolean);
    // 归一化后的载荷可能把同一份结果同时挂在 payload.result 与 data.result（{code,data:{result:{images}}} 信封），
    // 两条列表各收一次 → 同一张图出两份。按 URL 去重，保序。
    return all.filter((value, index) => all.indexOf(value) === index);
}

/** Make relative result paths (`/files/x.png`) absolute against the channel Base URL origin. */
function absoluteizeImageUrl(url: string, baseUrl?: string) {
    const value = String(url || "").trim();
    if (!value || value.startsWith("data:") || value.startsWith("blob:") || /^https?:\/\//i.test(value)) return value;
    const base = String(baseUrl || "").trim();
    if (!base) return value;
    try {
        const root = new URL(base);
        if (value.startsWith("/")) return new URL(value, root.origin).toString();
        return new URL(value, root.href.endsWith("/") ? root.href : `${root.href}/`).toString();
    } catch {
        return value;
    }
}

/** Normalize APIMart / Seedance / relay envelopes into a flat OpenAI-like task or image payload. */
function normalizeImageApiPayload(payload: ImageApiResponse): ImageApiResponse {
    const record = payload as ImageApiResponse & {
        task_id?: string;
        task_no?: string;
        image_urls?: unknown;
        grid_image_url?: unknown;
        result_url?: unknown;
        progress?: unknown;
    };

    // Create: { code:200, data:[{ status:"submitted", task_id:"..." }] }
    if (Array.isArray(payload.data) && payload.data.length === 1) {
        const item = payload.data[0] as Record<string, unknown>;
        const taskId = typeof item.task_id === "string" ? item.task_id : typeof item.id === "string" ? item.id : "";
        const looksLikeTask = Boolean(taskId) && (typeof item.status === "string" || item.object === "generation.task");
        const looksLikeImage = typeof item.b64_json === "string" || typeof item.url === "string" || Array.isArray(item.url);
        if (looksLikeTask && !looksLikeImage) {
            return {
                ...payload,
                id: taskId,
                status: typeof item.status === "string" ? item.status : "submitted",
                object: "generation.task",
                progress: typeof item.progress === "number" ? item.progress : payload.progress,
            };
        }
    }

    // Sync/string envelope: { code:0, data:"https://..." } or bare base64
    if (typeof payload.data === "string" && payload.data.trim()) {
        const url = coerceRawBase64DataUrl(payload.data);
        return { ...payload, url, images: [{ url }] };
    }

    // Poll: { code:200, data:{ id, status, result / image_urls / result_url / url } }
    if (payload.data && typeof payload.data === "object" && !Array.isArray(payload.data)) {
        const data = payload.data as Record<string, unknown>;
        const nestedResult =
            data.result && typeof data.result === "object"
                ? (data.result as ImageApiResponse["result"])
                : payload.result;
        const imageUrls =
            collectStringUrls(data.image_urls) ||
            collectStringUrls((nestedResult as { image_urls?: unknown } | undefined)?.image_urls) ||
            collectStringUrls(data.output) ||
            collectStringUrls(data.files);
        const gridUrl =
            typeof data.grid_image_url === "string"
                ? data.grid_image_url
                : typeof (nestedResult as { grid_image_url?: unknown } | undefined)?.grid_image_url === "string"
                  ? (nestedResult as { grid_image_url: string }).grid_image_url
                  : typeof data.result_url === "string"
                    ? data.result_url
                    : typeof data.url === "string"
                      ? data.url
                      : typeof data.output === "string"
                        ? data.output
                        : typeof data.result === "string"
                          ? data.result
                          : undefined;
        const normalizedImages = imageUrls.length
            ? imageUrls.map((url) => ({ url }))
            : asImageRecordList(data.images)?.map((item) => (typeof item === "string" ? { url: item } : item)) ||
              asImageRecordList(data.output)?.map((item) => (typeof item === "string" ? { url: item } : item)) ||
              asImageRecordList(data.files)?.map((item) => (typeof item === "string" ? { url: item } : item)) ||
              payload.images;
        return {
            ...payload,
            id: typeof data.id === "string"
                ? data.id
                : typeof data.task_id === "string"
                  ? data.task_id
                  : typeof (data as { task_no?: unknown }).task_no === "string"
                    ? (data as { task_no: string }).task_no
                    : payload.id,
            status: typeof data.status === "string" ? data.status : payload.status,
            progress: typeof data.progress === "number" ? data.progress : payload.progress,
            result: nestedResult,
            url: gridUrl || payload.url,
            images: normalizedImages,
        };
    }

    // Seedance image submit: { id, task_id, status:"queued" }
    // 通联平台（*.apipath.top）用 `task_no`：{ task_no, status:"processing", progress }（提交与轮询同形）。
    if (!payload.id) {
        const nestedTaskId = typeof record.task_id === "string" ? record.task_id : typeof record.task_no === "string" ? record.task_no : "";
        if (nestedTaskId) payload = { ...payload, id: nestedTaskId };
    }

    // Midjourney / Seedance SUCCESS at top level: image_urls / grid_image_url / result_url
    const topUrls = collectStringUrls(record.image_urls);
    const topGrid =
        typeof record.grid_image_url === "string"
            ? record.grid_image_url
            : typeof record.result_url === "string"
              ? record.result_url
              : undefined;
    if (topUrls.length || topGrid) {
        return {
            ...payload,
            url: topGrid || payload.url,
            images: topUrls.length ? topUrls.map((url) => ({ url })) : payload.images,
        };
    }

    return payload;
}

function collectStringUrls(value: unknown) {
    if (!Array.isArray(value)) return [] as string[];
    return value.filter((item): item is string => typeof item === "string" && Boolean(item));
}

function isAsyncImageTask(payload: ImageApiResponse) {
    if (typeof payload.id !== "string" || !payload.id.trim()) return false;
    if (typeof payload.status !== "string" || !payload.status.trim()) return false;
    // Sync OpenAI-style payloads already contain image data; do not treat them as tasks.
    if (collectImageList(payload).length > 0) return false;
    const status = payload.status.trim().toLowerCase();
    return [
        "queued",
        "submitted",
        "pending",
        "in_progress",
        "processing",
        "running",
        "completed",
        "succeeded",
        "success",
        "done",
        "finished",
        "complete",
        "ok",
        "failed",
        "failure",
        "cancelled",
        "canceled",
    ].includes(status)
        || payload.object === "generation.task"
        || typeof payload.progress === "number"
        || typeof (payload as { progress?: unknown }).progress === "string";
}

function resolveImagePollPaths(config: AiConfig, taskId: string) {
    const id = encodeURIComponent(taskId);
    // Seedance / APIMart Midjourney: https://api.seedance.nz/docs/#mj-overview
    if (isMidjourneyModel(config.model)) {
        return [`/midjourney/tasks/${id}`, `/midjourney/${id}`, `/tasks/${id}`];
    }
    // Seedance image API uses singular /image/generations (not /images/...).
    if (isSeedanceNzBaseUrl(config.baseUrl)) {
        return [`/image/generations/${id}`, `/tasks/${id}`];
    }
    if (isApimartBaseUrl(config.baseUrl)) {
        return [`/tasks/${id}`, `/images/generations/${id}`];
    }
    // 通联平台（*.apipath.top）：平台通用任务查询口 GET /v1/tasks/{task_no}
    // （文档 /app/api-docs：图片/视频/音频共用，终态 succeeded / failed）。
    if (isApipathApiBaseUrl(config.baseUrl)) {
        return [`/tasks/${id}`];
    }
    // wb2api / OpenAI relays: edits tasks may only exist under /images/edits/{id}.
    // `/images/tasks/{id}` 是 `image.codesonline.dev` 这条网关暴露的任务查询口
    // （无 key 时它回 401 missing_api_key、而 `/images/generations/{id}` 直接 404），
    // 放进来后上游只要返回了 task_id，这里就能接住，不必再让同步 POST 吊满 5 分钟。
    return [`/images/generations/${id}`, `/images/edits/${id}`, `/images/tasks/${id}`, `/tasks/${id}`];
}

function sleep(ms: number, signal?: AbortSignal) {
    return new Promise<void>((resolve, reject) => {
        if (signal?.aborted) {
            reject(new DOMException("Aborted", "AbortError"));
            return;
        }
        const timer = globalThis.setTimeout(() => {
            signal?.removeEventListener("abort", onAbort);
            resolve();
        }, ms);
        const onAbort = () => {
            globalThis.clearTimeout(timer);
            reject(new DOMException("Aborted", "AbortError"));
        };
        signal?.addEventListener("abort", onAbort, { once: true });
    });
}

/** 轮询单条 GET 的上限：没有它时上游把连接吊住，整个轮询能无限期挂死（见 `pollAsyncImageTaskPayload`）。 */
const IMAGE_TASK_POLL_REQUEST_TIMEOUT_MS = 20_000;

async function pollAsyncImageTaskPayload(config: AiConfig, taskId: string, options?: RequestOptions) {
    const deadline = performance.now() + IMAGE_TASK_POLL_TIMEOUT_MS;
    const paths = resolveImagePollPaths(config, taskId);
    let pathIndex = 0;
    let pollPath = paths[0];
    let transient = 0;
    while (performance.now() < deadline) {
        if (options?.signal?.aborted) throw new DOMException("Aborted", "AbortError");
        try {
            const response = await axios.get<ImageApiResponse>(aiApiUrl(config, pollPath), {
                headers: aiHeaders(config),
                signal: options?.signal,
                timeout: IMAGE_TASK_POLL_REQUEST_TIMEOUT_MS,
            });
            const payload = normalizeImageApiPayload(response.data);
            if (typeof payload.code === "number" && !isApiSuccessCode(payload.code)) {
                throw new Error(payload.msg || readApiErrorMessage(payload) || apiText("requestFailed"));
            }
            const status = String(payload.status || "").trim().toLowerCase();
            // Some relays mark success as done/finished and already embed the image URL.
            if (isImageTaskSuccessStatus(status) || collectImageList(payload).length > 0) {
                return payload;
            }
            if (isImageTaskFailureStatus(status)) {
                throw new Error(readApiErrorMessage(payload.error) || readApiErrorMessage(payload) || apiText("imageTaskFailed"));
            }
            transient = 0;
        } catch (error) {
            if (axios.isCancel(error) || options?.signal?.aborted) throw error;
            if (axios.isAxiosError(error) && error.response?.status === 404 && pathIndex < paths.length - 1) {
                pathIndex += 1;
                pollPath = paths[pathIndex];
                continue;
            }
            // 🔴 任务已经在跑（上游按提交计费），轮询这一跳抖一下 / 撞 429 不能把等待掐掉：
            // 一次 ECONNRESET / 20s 超时 / 密钥限流以前会直接抛错，画布上就是「后台出图了、前台报失败」，
            // 用户重试 = 再花一笔。429 一律继续等（直到总 deadline）；其它抖动连续 3 次才认输。
            if (axios.isAxiosError(error) && error.response?.status === 429) {
                console.warn("[image] 轮询被限流，继续等…");
                await sleep(IMAGE_TASK_POLL_INTERVAL_MS, options?.signal);
                continue;
            }
            if (isTransportFailure(error) || isTransientRequestError(error)) {
                transient += 1;
                if (transient < 3) {
                    await sleep(IMAGE_TASK_POLL_INTERVAL_MS, options?.signal);
                    continue;
                }
            }
            throw error;
        }
        await sleep(IMAGE_TASK_POLL_INTERVAL_MS, options?.signal);
    }
    throw new Error(apiText("imageTaskPollTimeout"));
}

async function pollAsyncImageTask(config: AiConfig, taskId: string, options?: RequestOptions) {
    return parseImagePayload(await pollAsyncImageTaskPayload(config, taskId, options), { baseUrl: config.baseUrl });
}

/**
 * 用已有上游图片 task id 继续轮询 / 取成片，**不再重新提交**（不扣第二次费用）。
 * 刷新后点「重新取回成片」走这里。
 */
export async function resumeImageGeneration(config: AiConfig, taskId: string, options?: { signal?: AbortSignal }): Promise<GeneratedImageResult[]> {
    const id = String(taskId || "").trim();
    if (!id) throw new Error(apiText("imageTaskFailed"));
    return pollAsyncImageTask(config, id, options);
}

async function resolveRunningHubImageTask(config: AiConfig, payload: ImageApiResponse, options?: RequestOptions) {
    const hub = readRunningHubTask(payload);
    if (!hub) return null;
    if (hub.errorMessage || /fail|cancel|error/i.test(hub.status)) {
        throw new Error(hub.errorMessage || apiText("runningHubTaskFailed"));
    }
    const done = /^(success|succeeded|completed)$/i.test(hub.status);
    const images = done ? hub.images : [];
    if (done) {
        if (!images.length) throw new Error(apiText("runningHubNoImage"));
        return {
            id: hub.taskId,
            status: hub.status,
            url: images[0],
            images: images.map((url) => ({ url })),
            results: images.map((url) => ({ url })),
        } satisfies ImageApiResponse;
    }
    if (hub.taskId) options?.onTaskCreated?.({ id: hub.taskId });
    const origin = runningHubOrigin(config.baseUrl) || "https://www.runninghub.cn";
    const finalTask = await pollRunningHubQuery({ origin, apiKey: config.apiKey, taskId: hub.taskId, signal: options?.signal });
    if (!finalTask.images.length) throw new Error(apiText("runningHubNoImage"));
    return {
        id: finalTask.taskId,
        status: finalTask.status,
        url: finalTask.images[0],
        images: finalTask.images.map((url) => ({ url })),
        results: finalTask.images.map((url) => ({ url })),
    } satisfies ImageApiResponse;
}

async function resolveImageTaskPayload(config: AiConfig, payload: ImageApiResponse, options?: RequestOptions) {
    const runningHub = await resolveRunningHubImageTask(config, payload, options);
    if (runningHub) return runningHub;
    const normalized = normalizeImageApiPayload(payload);
    if (isAsyncImageTask(normalized)) {
        const status = String(normalized.status || "").trim().toLowerCase();
        if (isImageTaskFailureStatus(status)) {
            throw new Error(readApiErrorMessage(normalized.error) || readApiErrorMessage(normalized) || apiText("imageTaskFailed"));
        }
        if (isImageTaskSuccessStatus(status) || collectImageList(normalized).length > 0) {
            return normalized;
        }
        if (!normalized.id) throw new Error(apiText("imageTaskFailed"));
        options?.onTaskCreated?.({ id: normalized.id });
        return pollAsyncImageTaskPayload(config, normalized.id, options);
    }
    return normalized;
}

async function resolveImageApiResponse(config: AiConfig, payload: ImageApiResponse, options?: RequestOptions) {
    return parseImagePayload(await resolveImageTaskPayload(config, payload, options), { baseUrl: config.baseUrl });
}

function parseImagePayload(payload: ImageApiResponse, options?: { allowEmpty?: boolean; baseUrl?: string }) {
    if (typeof payload.code === "number" && !isApiSuccessCode(payload.code)) {
        throw new Error(payload.msg || apiText("requestFailed"));
    }
    const images = collectImageList(payload).map((dataUrl) => ({
        id: nanoid(),
        dataUrl: absoluteizeImageUrl(dataUrl, options?.baseUrl),
    }));

    if (images.length === 0) {
        if (options?.allowEmpty) return images;
        // Check whether the response contains data in an unrecognized format.
        const rawKeys = Object.keys(payload).filter((k) => k !== "code" && k !== "msg" && k !== "error");
        throw new Error(rawKeys.length > 0
            ? apiText("unknownImageResponse", { fields: rawKeys.join(", ") })
            : apiText("noImageReturned"));
    }

    return images;
}

function readApiErrorMessage(value: unknown): string {
    if (!value) return "";
    if (typeof value === "string") {
        // The value may be serialized JSON, such as error.message, or a plain-text error.
        try {
            const parsed = JSON.parse(value);
            const inner = readApiErrorMessage(parsed) || value;
            // Treat an empty parsed object such as "{}" as having no useful message.
            if (inner === value && typeof parsed === "object" && Object.keys(parsed).length === 0) return "";
            return inner;
        } catch {
            // Detect real HTML error pages only; `<empty>` / `<nil>` placeholders are plain text errors.
            if (/<!doctype\s+html|<\/?(?:html|head|body|title|div|span|p|br|h[1-6]|table|tr|td|ul|li|pre|code|meta|link|style|script|form|input|button|section|main|header|footer|nav|article|aside|img|a|strong|em|b|i|hr)\b/i.test(value)) return apiText("htmlError", { preview: `${value.slice(0, 80)}...` });
            return clarifyEdgeError(value);
        }
    }
    if (typeof value !== "object") return "";
    const payload = value as { msg?: unknown; message?: unknown; error?: unknown; detail?: unknown; code?: unknown };
    // error may be a string or an object containing a message.
    const nestedError = payload.error;
    const nestedObj = nestedError && typeof nestedError === "object" ? (nestedError as { message?: unknown; code?: unknown }) : null;
    const errorMsg = typeof nestedError === "string" ? nestedError : nestedObj?.message;
    const codeHint =
        typeof payload.code === "string"
            ? payload.code
            : typeof nestedObj?.code === "string"
              ? nestedObj.code
              : "";
    const text =
        readApiErrorMessage(payload.msg) ||
        readApiErrorMessage(payload.message) ||
        readApiErrorMessage(errorMsg) ||
        readApiErrorMessage(payload.detail) ||
        "";
    if (codeHint && text && !text.includes(codeHint)) return `${text} (${codeHint})`;
    return text || codeHint;
}

function readAxiosError(error: unknown, fallback: string) {
    if (axios.isCancel(error)) return apiText("requestCanceled");
    if (axios.isAxiosError(error)) {
        if (!error.response) {
            // No readable response: true CORS, DNS, or — historically — a Pages proxy 502 that omitted
            // Access-Control-Allow-Origin (browser then masks it as a cross-origin failure). Prefer
            // proxy-oriented copy when the URL is our /api/proxy hop so users do not chase CORS first.
            const url = typeof error.config?.url === "string" ? error.config.url : "";
            const hint = url ? `\n${url}` : "";
            if (isProxiedApiUrl(url)) {
                return `${apiText("proxyUnreachable")}${hint}`;
            }
            // Verified CORS-open host (e.g. ts.net funnel, aicost.me) that produced no response at
            // all: the endpoint is down, not blocked — say so instead of sending users to CORS
            // settings. 判定用 `isTransportFailure`（含着 ERR_NETWORK / ECONNABORTED /
            // ERR_HTTP2_PROTOCOL_ERROR …）：以前只认 `ERR_NETWORK`，于是一次「直连被掐断」的超时
            // 会落到下面那句泛化的 networkFailed，还劝人去改成「浏览器直连」—— 可它本来就是直连。
            if (isKnownDirectCorsUrl(url) && isTransportFailure(error)) {
                // ts.net gets the Funnel checklist; an ordinary relay gets the generic relay advice.
                return `${apiText(isTunnelCorsUrl(url) ? "directHostUnreachable" : "directHostUnreachableApi")}${hint}`;
            }
            // A reset/protocol failure is not "blocked by CORS" — the request went out and the
            // connection died mid-flight (HTTP/2 RST_STREAM, TLS teardown, proxy kill).
            if (/ERR_(HTTP2|HTTP3|QUIC|CONNECTION_RESET|CONNECTION_CLOSED|EMPTY_RESPONSE|INCOMPLETE_CHUNKED)/i.test(String(error.code || ""))) {
                return `${apiText("endpointReset")}${hint}`;
            }
            return error.code === "ERR_NETWORK" ? `${apiText("corsRequired")}${hint}` : `${apiText("networkFailed")}${hint}`;
        }
        const responseData = error.response?.data;
        // Pages proxy catch body: "proxy error: upstream timed out after …" (status 504).
        if (typeof responseData === "string" && /upstream timed out|proxy error:.*timed out/i.test(responseData)) {
            return apiText("proxyTimedOut");
        }
        // Prefer the API error from the response body.
        const apiMsg = clarifyAuthError(clarifyEdgeError(readApiErrorMessage(responseData)));
        const requestUrl = readRequestTargetUrl(typeof error.config?.url === "string" ? error.config.url : "");
        if (apiMsg) return requestUrl && error.response?.status === 404 ? `${apiMsg}\n${requestUrl}` : apiMsg;
        // Infer the error from the HTTP status when the response body has no usable message.
        const statusMsg = readStatusError(error.response?.status, fallback, requestUrl);
        if (statusMsg) {
            const raw = typeof responseData === "string" ? responseData.slice(0, 300) : "";
            const detail = raw && !/^\s*</.test(raw) ? `\n${raw}` : "";
            return requestUrl ? `${statusMsg}\n${requestUrl}${detail}` : `${statusMsg}${detail}`;
        }
        // Fall back to Axios's own error message.
        return error.message || fallback;
    }
    if (error instanceof DOMException && error.name === "AbortError") return apiText("requestCanceled");
    return error instanceof Error ? readApiErrorMessage(error.message) || readNetworkMessage(error.message) || error.message : fallback;
}

// Maps raw browser network error texts (fetch adapters, native fetch, service workers) that axios
// cannot classify to the same clear message as ERR_NETWORK/ERR_FAILED.
function readNetworkMessage(message: string) {
    if (/upstream timed out|aborted due to timeout|TimeoutError|proxy error:.*timed out/i.test(message)) {
        return apiText("proxyTimedOut");
    }
    return /failed to fetch|network error|load failed|net::err_/i.test(message) ? apiText("networkFailed") : null;
}

// Relays pass Cloudflare edge-error prose (520 "invalid or incomplete response", 521 "web server
// is down", 522/524 timeouts) through their JSON error.message — replace it with a clear localized
// cause so users don't mistake a provider-side outage for an app bug.
function clarifyEdgeError(message: string) {
    if (!/cloudflare/i.test(message)) return message;
    const code = message.match(/\b52([0-4])\b/)?.[0] ?? (/origin web server returned an invalid|web server is down/i.test(message) ? "520" : "5xx");
    return apiText("originOverloaded", { status: code });
}

function readStatusError(status: number | undefined, fallback: string, requestUrl = "") {
    if (status === 401 || status === 403) return apiText("authenticationFailed");
    // 402 = 渠道没钱 / 没开通这个模型。以前落到 `httpFailed`（「请检查 Base URL 和 API Key」），
    // 用户照着改地址和 Key 永远改不好 —— 这类错误必须点名「去充值 / 换渠道」。
    if (status === 402) return apiText("paymentRequired");
    if (status === 413) return apiText("payloadTooLarge");
    if (status === 429) return apiText("rateLimited");
    if (status === 404) return /\/models(\/|\?|$)/i.test(requestUrl) ? apiText("notFoundModels") : apiText("notFound");
    // 500 同样不是「地址填错了」：请求已经到服务商，是对方服务端炸了（或该站没实现这条路由）。
    if (status === 500) return apiText("upstreamServerError");
    if (status === 502) return apiText("badGateway");
    if (status === 503) return apiText("serviceBusy");
    if (status === 504) return apiText("proxyTimedOut");
    // Cloudflare edge errors: the request reached the provider but their origin failed.
    if (status && status >= 520 && status <= 524) return apiText("originOverloaded", { status });
    return status ? apiText("httpFailed", { status }) : fallback;
}

async function prepareReferenceDataUrl(image: ReferenceImage, referenceCount = 1, options?: { preserveAlpha?: boolean }) {
    const dataUrl = await imageToDataUrl(image);
    if (!dataUrl) throw new Error(apiText("referenceImageReadFailed"));
    return compressReferenceDataUrl(dataUrl, referenceCount, { preserveAlpha: options?.preserveAlpha });
}

/**
 * Prefer a verified public HTTP URL; re-host local data: URLs on a temporary public host when
 * the provider only fetches public links. Falls back to the original behaviors (raw remote URL
 * or inline base64) when no host is reachable, so nothing regresses when hosts are down.
 */
async function resolveInlineOrRemoteReferenceUrl(image: ReferenceImage, referenceCount = 1, options?: { signal?: AbortSignal }) {
    const remoteUrl = [image.url, image.dataUrl].find((value) => value && isPublicHttpUrl(value) && !value.startsWith("data:"))?.trim();
    if (remoteUrl && (await fetchRemoteImageBlob(remoteUrl))) return remoteUrl;
    const dataUrl = await prepareReferenceDataUrl(image, referenceCount);
    try {
        return await uploadTemporaryPublicImageFromDataUrl(dataUrl, options?.signal);
    } catch (error) {
        if (options?.signal?.aborted) throw error;
        if (remoteUrl) return remoteUrl;
        return dataUrl;
    }
}

function withSystemPrompt(config: AiConfig, prompt: string) {
    const systemPrompt = config.systemPrompt.trim();
    return systemPrompt ? `${systemPrompt}\n\n${prompt}` : prompt;
}

function runningHubWorkflowId(config: AiConfig, encodedModel: string, request: { baseUrl: string; model: string }, script: string) {
    const channel = resolveModelChannel(config, encodedModel);
    return pickRunningHubWorkflowId({
        baseUrl: request.baseUrl || channel.baseUrl,
        model: request.model,
        script,
        channelName: channel.name,
        siblingModels: channel.models,
    });
}

async function requestRunningHubImages(config: AiConfig, prompt: string, referenceDataUrls: string[], script: string, options?: RequestOptions) {
    if (!config.baseUrl.trim()) throw new Error(apiText("baseUrlRequired"));
    // The storyboard graph renders a video next to its frames, so it honors the duration setting.
    // The 氛围感短视频 graph renders a clip ONLY, so it honors the same two knobs on the image path
    // (its output is handed back as a video, and the canvas spawns a video node for it). The SelfLift
    // 双采(简易版) graph is the same shape: a clip-only finish whose duration/scale come from the
    // canvas, so it takes the same gate.
    const durationAware =
        isMinimaxH3StoryWorkflowId(config.model || config.imageModel) ||
        isMinimaxH3VibeShortWorkflowId(config.model || config.imageModel) ||
        isMinimaxH3SelfLiftWorkflowId(config.model || config.imageModel) ||
        isMinimaxH3RefTopWorkflowId(config.model || config.imageModel) ||
        // 文武双全: clip-only finish on the image path too, so it takes the same seconds/scale gate.
        isMinimaxH3YzjinyuWorkflowId(config.model || config.imageModel);
    // The 四视图 asset-card graph must NOT receive seconds/resolution on this path. It is a
    // fixed 2-second four-shot design (its own prompt says so) whose sheet is cut from the clip
    // and then run through SeedVR2 upscaling — pushing the duration to the canvas default (6s)
    // renders 158 frames instead of 56 and blows the budget for a still image, while also
    // contradicting the baked prompt. Its duration stays adjustable on the video path only.
    const result = await runRunningHubWorkflow({
        baseUrl: config.baseUrl,
        apiKey: config.apiKey,
        apiKeys: config.apiKeys,
        model: config.model || config.imageModel,
        script,
        prompt,
        size: config.size,
        // Video-producing workflows render a clip too; honor the duration setting for them. Scoped
        // to these workflow ids so other image workflows never receive a seconds they don't expect.
        seconds: durationAware ? config.videoSeconds : undefined,
        // Same gate for the video resolution (ResolutionSelector megapixels).
        resolution: durationAware ? config.videoResolution : undefined,
        // MJ 风格 V2.0 LoRA 味型 — that id pair only, so no other graph ever sees the field.
        mjFlavor: isKrea2MjStyleWorkflowId(config.model || config.imageModel) ? config.mjFlavor : undefined,
        referenceDataUrls,
        signal: options?.signal,
    });
    if (result.images.length) {
        // Storyboard-style workflows emit a video next to the frames. Carry it through on the
        // first result so the canvas can place every output instead of dropping it.
        return result.images.map((dataUrl, index) => ({
            id: nanoid(),
            dataUrl,
            ...(index === 0 && result.videos.length ? { extraVideos: result.videos } : {}),
        }));
    }
    // The four-view card graph saves its PreviewImage frames as ComfyUI temp files, which
    // RunningHub's outputs endpoint never lists — a finished task can therefore carry nothing but
    // the VHS_VideoCombine mp4. Hand that clip back instead of failing: the canvas spawns a video
    // node for it. The 氛围感短视频 graph is the same shape by design (its only output is the clip),
    // and so is the SelfLift 双采(简易版) graph (SaveVideo is its only sink), so both take the same
    // branch. Scoped to these workflow ids so every other image model keeps throwing.
    if (
        result.videos.length &&
        (isMinimaxH3FourViewWorkflowId(config.model || config.imageModel) ||
            isMinimaxH3VibeShortWorkflowId(config.model || config.imageModel) ||
            isMinimaxH3SelfLiftWorkflowId(config.model || config.imageModel) ||
            isMinimaxH3RefTopWorkflowId(config.model || config.imageModel) ||
            isMinimaxH3YzjinyuWorkflowId(config.model || config.imageModel))
    ) {
        return [{ id: nanoid(), dataUrl: "", videoUrls: result.videos }];
    }
    throw new Error(apiText("runningHubNoImage"));
}

async function requestNativeComfyUiImages(config: AiConfig, prompt: string, referenceDataUrls: string[], options?: RequestOptions) {
    const script = resolveModelScript(config, config.model || config.imageModel);
    const workflow = parseComfyApiWorkflow(script);
    if (!workflow) throw new Error(apiText("comfyWorkflowRequired"));
    if (!config.baseUrl.trim()) throw new Error(apiText("baseUrlRequired"));
    // The U33 single-reference H3 image family bakes a *square* canvas onto its node, so its output
    // ignores the user's canvas size/ratio and always comes back square. Forward the canvas size for
    // that family only — every other native image workflow keeps receiving no size, because the
    // shared geometry writer would otherwise turn the 16:9 @1280 fallback into a real write.
    const honorCanvasSize = isComfyH3SingleReferenceImageWorkflow(workflow);
    const result = await runNativeComfyUiJob({
        baseUrl: config.baseUrl,
        apiKey: config.apiKey,
        workflow,
        workflowId: config.model || config.imageModel,
        prompt,
        referenceDataUrls,
        size: honorCanvasSize ? config.size : undefined,
        signal: options?.signal,
    });
    if (result.images.length) return result.images;
    throw new Error(apiText("comfyNoImage"));
}

/**
 * Split text-model messages into the scalar prompt + ordered reference images a native ComfyUI
 * *text* workflow needs.
 *
 * The canvas Text node sends `[{ role: "user", content: string | (text|image_url parts)[] }]`,
 * and the H3 optimize button sends `[system, user]`. The native LLM node wants one plain
 * instruction, so the last user turn's text wins and every `image_url` part (in order) becomes a
 * reference upload.
 */
function extractComfyTextInputs(messages: AiTextMessage[]) {
    let prompt = "";
    const referenceDataUrls: string[] = [];
    for (const message of messages) {
        if (message.role !== "user") continue;
        if (typeof message.content === "string") {
            prompt = message.content;
            continue;
        }
        const parts = Array.isArray(message.content) ? message.content : [];
        const text = parts
            .filter((part): part is { type: "text"; text: string } => part.type === "text" && typeof part.text === "string")
            .map((part) => part.text)
            .join("\n");
        if (text) prompt = text;
        for (const part of parts) {
            if (part.type === "image_url") {
                const url = part.image_url?.url;
                if (typeof url === "string" && url) referenceDataUrls.push(url);
            }
            // Comfy 文本工作流没有原生视频槽：把 video_url 并进提示词，避免静默丢参考。
            if (part.type === "video_url" && part.video_url?.url) {
                prompt = `${prompt}\n[video] ${part.video_url.url}`.trim();
            }
        }
    }
    return { prompt, referenceDataUrls };
}

/** Run a native ComfyUI *text* workflow (e.g. U00 H3 prompt writer) and return its text output. */
async function requestNativeComfyUiText(
    config: AiConfig,
    workflow: ComfyWorkflow,
    messages: AiTextMessage[],
    onDelta: (text: string) => void,
    options?: RequestOptions,
): Promise<string> {
    if (!config.baseUrl.trim()) throw new Error(apiText("baseUrlRequired"));
    const { prompt, referenceDataUrls } = extractComfyTextInputs(messages);
    const result = await runNativeComfyUiJob({
        baseUrl: config.baseUrl,
        apiKey: config.apiKey,
        workflow,
        workflowId: config.model || config.textModel,
        prompt,
        referenceDataUrls,
        signal: options?.signal,
    });
    const text = (result.texts || []).join("\n").trim();
    if (!text) throw new Error(apiText("noContent"));
    onDelta(text);
    return text;
}

/** hfsyapi mj_imagine: POST {origin}/mj/submit/imagine, then GET /mj/task/{id}/fetch. Not /v1/midjourney/generations. */
function hfsyApiOrigin(baseUrl: string) {
    try {
        return new URL(baseUrl.trim()).origin;
    } catch {
        return baseUrl.trim().replace(/\/+$/, "").replace(/\/v1(?:beta)?$/i, "");
    }
}

function isHfsyMjImagineModel(config: Pick<AiConfig, "baseUrl" | "model">) {
    return isHfsyApiBaseUrl(config.baseUrl) && /^mj_imagine$/i.test(config.model.trim());
}

function hfsyMjUrl(config: AiConfig, path: string) {
    return proxyApiUrl(`${hfsyApiOrigin(config.baseUrl)}${path}`);
}

function appendMjFlag(prompt: string, flag: string, value?: string) {
    const escaped = flag.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    if (new RegExp(`${escaped}(?:\\s+\\S+)?`, "i").test(prompt)) return prompt;
    return `${prompt} ${value ? `${flag} ${value}` : flag}`.trim();
}

function hfsyMjPrompt(config: AiConfig, prompt: string) {
    let text = withSystemPrompt(config, prompt).trim();
    const rawSize = config.size.trim();
    if (rawSize && rawSize.toLowerCase() !== "auto") {
        const dimensions = parseImageDimensions(rawSize);
        const ratio = closestAspectRatioLabel(dimensions ? `${dimensions.width}:${dimensions.height}` : rawSize.replace(/[xX×]/g, ":"), APIMART_DEFAULT_RATIOS);
        text = appendMjFlag(text, "--ar", ratio);
    }
    const version = resolveMidjourneyVersionBody(config.mjVersion);
    text = version.niji ? appendMjFlag(text, "--niji", version.version) : appendMjFlag(text, "--v", version.version);
    if (!/--(?:turbo|relax|fast)\b/i.test(text)) {
        const speed = resolveMidjourneySpeed(config.quality);
        text = `${text} ${speed === "turbo" ? "--turbo" : speed === "relax" ? "--relax" : "--fast"}`.trim();
    }
    return text;
}

type HfsyMjSubmit = { code?: number; result?: string | number; taskId?: string; id?: string; description?: string; message?: string };

function readHfsyMjTaskId(payload: HfsyMjSubmit | null | undefined) {
    const id = payload?.result ?? payload?.taskId ?? payload?.id;
    return id == null ? "" : String(id).trim();
}

function unwrapHfsyMjTask(payload: unknown) {
    if (!payload || typeof payload !== "object") return {} as Record<string, unknown>;
    const record = payload as Record<string, unknown>;
    const data = record.data;
    if (data && typeof data === "object" && !Array.isArray(data)) {
        const nested = data as Record<string, unknown>;
        if ("status" in nested || "imageUrl" in nested || "imageUrls" in nested || "image_url" in nested || "failReason" in nested) {
            return { ...record, ...nested };
        }
    }
    return record;
}

function readHfsyMjUrls(task: Record<string, unknown>) {
    const urls: string[] = [];
    const push = (value: unknown) => {
        if (typeof value === "string" && /^https?:\/\//i.test(value.trim())) urls.push(value.trim());
    };
    const lists: unknown[] = [task.imageUrls, task.image_urls];
    const data = task.data;
    if (data && typeof data === "object" && !Array.isArray(data)) {
        const nested = data as Record<string, unknown>;
        lists.push(nested.imageUrls, nested.image_urls);
        push(nested.image_url);
        push(nested.imageUrl);
        push(nested.result_url);
        push(nested.url);
    }
    for (const list of lists) {
        if (!Array.isArray(list)) continue;
        for (const item of list) {
            if (typeof item === "string") push(item);
            else if (item && typeof item === "object") push((item as { url?: unknown }).url);
        }
    }
    push(task.imageUrl);
    push(task.result_url);
    push(task.image_url);
    push(task.url);
    return [...new Set(urls)];
}

async function postHfsyMj<T>(config: AiConfig, path: string, data: unknown, options?: RequestOptions) {
    return axios.post<T>(hfsyMjUrl(config, path), data, {
        headers: aiHeaders(config, "application/json"),
        signal: options?.signal,
        timeout: IMAGE_REQUEST_TIMEOUT_MS,
    });
}

async function pollHfsyMjTask(config: AiConfig, taskId: string, options?: RequestOptions) {
    const deadline = performance.now() + IMAGE_TASK_POLL_TIMEOUT_MS;
    const url = hfsyMjUrl(config, `/mj/task/${encodeURIComponent(taskId)}/fetch`);
    while (performance.now() < deadline) {
        if (options?.signal?.aborted) throw new DOMException("Aborted", "AbortError");
        const response = await axios.get<unknown>(url, { headers: aiHeaders(config), signal: options?.signal, timeout: IMAGE_REQUEST_TIMEOUT_MS });
        const task = unwrapHfsyMjTask(response.data);
        const status = String(task.status || task.state || "").trim().toLowerCase();
        if (["failure", "failed", "error", "cancel", "cancelled", "canceled"].includes(status)) {
            const reason = task.failReason || task.description || task.error;
            throw new Error(typeof reason === "string" && reason.trim() ? reason : apiText("imageTaskFailed"));
        }
        const urls = readHfsyMjUrls(task);
        const progress = String(task.progress || "");
        if (urls.length && (status === "success" || status === "completed" || progress === "100%")) {
            const grid = typeof task.imageUrl === "string" ? task.imageUrl : typeof task.result_url === "string" ? task.result_url : "";
            return { urls, grid };
        }
        await sleep(IMAGE_TASK_POLL_INTERVAL_MS, options?.signal);
    }
    throw new Error(apiText("imageTaskPollTimeout"));
}

function hfsyMjImages(taskId: string, done: { urls: string[]; grid: string }, count: number): GeneratedImageResult[] {
    const candidates = [...new Set([done.grid, ...done.urls].filter((url): url is string => /^https?:\/\//i.test(String(url || ""))))];
    const grid = candidates[0] || "";
    if (grid) {
        return [{ id: nanoid(), dataUrl: grid, fallbackUrls: candidates.slice(1), midjourneyTaskId: taskId }];
    }
    const limit = Math.max(1, Math.min(4, count));
    return done.urls.slice(0, limit).map((dataUrl, index) => ({
        id: nanoid(),
        dataUrl,
        fallbackUrls: done.urls.filter((url) => url !== dataUrl),
        midjourneyTaskId: taskId,
        midjourneyIndex: index + 1,
    }));
}

async function requestHfsyMjImagine(config: AiConfig, prompt: string, references: ReferenceImage[], options?: RequestOptions) {
    const body: Record<string, unknown> = {
        botType: "MID_JOURNEY",
        prompt: hfsyMjPrompt(config, prompt),
    };
    if (references.length) {
        const images: string[] = [];
        for (const image of references.slice(0, 7)) {
            images.push(await prepareReferenceDataUrl(image, references.length));
        }
        body.base64Array = images;
    }
    const response = await postHfsyMj<HfsyMjSubmit>(config, "/mj/submit/imagine", body, options);
    const taskId = readHfsyMjTaskId(response.data);
    if (!taskId) throw new Error(response.data?.description || response.data?.message || apiText("imageTaskFailed"));
    const done = await pollHfsyMjTask(config, taskId, options);
    if (!done.urls.length && !done.grid) throw new Error(apiText("imageTaskFailed"));
    const count = Math.max(1, Math.min(4, Math.floor(Math.abs(Number(config.count)) || 1)));
    return hfsyMjImages(taskId, done, count);
}

function hfsyUpscaleCustomId(task: Record<string, unknown>, index: number) {
    const buttons = Array.isArray(task.buttons) ? task.buttons : [];
    for (const button of buttons) {
        if (!button || typeof button !== "object") continue;
        const item = button as { customId?: unknown; label?: unknown };
        const customId = typeof item.customId === "string" ? item.customId : "";
        const label = String(item.label || "").trim().toUpperCase();
        if (label === `U${index}` || customId.includes(`upsample::${index}::`)) return customId;
    }
    return "";
}

async function requestHfsyMjUpscale(config: AiConfig, parentTaskId: string, index: number, options?: RequestOptions) {
    const fetched = await axios.get<unknown>(hfsyMjUrl(config, `/mj/task/${encodeURIComponent(parentTaskId)}/fetch`), {
        headers: aiHeaders(config),
        signal: options?.signal,
        timeout: IMAGE_REQUEST_TIMEOUT_MS,
    });
    const customId = hfsyUpscaleCustomId(unwrapHfsyMjTask(fetched.data), index);
    if (!customId) throw new Error(apiText("imageTaskFailed"));
    const response = await postHfsyMj<HfsyMjSubmit>(config, "/mj/submit/action", { taskId: parentTaskId, customId }, options);
    const taskId = readHfsyMjTaskId(response.data);
    if (!taskId) throw new Error(response.data?.description || response.data?.message || apiText("imageTaskFailed"));
    const done = await pollHfsyMjTask(config, taskId, options);
    const url = done.urls[0] || done.grid;
    if (!url) throw new Error(apiText("imageTaskFailed"));
    return [{ id: nanoid(), dataUrl: url }];
}

/** Midjourney (Seedance / APIMart): Imagine only — Upscale is manual. See seedance.nz/docs/#mj-overview */
async function requestMidjourneyGeneration(config: AiConfig, prompt: string, references: ReferenceImage[], options?: RequestOptions) {
    if (isHfsyMjImagineModel(config)) return requestHfsyMjImagine(config, prompt, references, options);
    const size = closestAspectRatioLabel(
        (() => {
            const value = config.size.trim();
            if (!value || value.toLowerCase() === "auto") return "1:1";
            const dimensions = parseImageDimensions(value);
            return dimensions ? `${dimensions.width}:${dimensions.height}` : value.replace(/[xX×]/g, ":");
        })(),
        APIMART_DEFAULT_RATIOS,
    );
    const speed = resolveMidjourneySpeed(config.quality);
    const body: Record<string, unknown> = {
        // Path decides billing SKU (midjourney-imagine); body.model is optional / ignored for routing.
        prompt: withSystemPrompt(config, prompt),
        size,
        speed,
        ...resolveMidjourneyVersionBody(config.mjVersion),
    };
    if (references.length) {
        const urls: string[] = [];
        for (const image of references.slice(0, 5)) {
            urls.push(await resolveInlineOrRemoteReferenceUrl(image, references.length, { signal: options?.signal }));
        }
        body.image_urls = urls;
    }

    const mjConfig = { ...config, model: config.model || "midjourney" };
    const imagineResponse = await postImageJson<ImageApiResponse>(mjConfig, "/midjourney/generations", body, options);
    const imagineTask = await resolveImageTaskPayload(mjConfig, imagineResponse.data, options);
    const parentTaskId = imagineTask.id;
    if (!parentTaskId) throw new Error(apiText("imageTaskFailed"));

    // Do not auto-Upscale. Return Imagine previews (tiles or grid) and keep task id for manual U1–U4.
    const count = Math.max(1, Math.min(4, Math.floor(Math.abs(Number(config.count)) || 1)));
    return parseMidjourneyImagineImages(imagineTask, parentTaskId, count);
}

function readMidjourneyGridUrl(payload: ImageApiResponse) {
    const record = payload as ImageApiResponse & { grid_image_url?: unknown; result_url?: unknown; data?: unknown };
    const data = record.data && !Array.isArray(record.data) ? (record.data as Record<string, unknown>) : null;
    const nestedResult = data && typeof data.result === "object" && data.result ? (data.result as Record<string, unknown>) : null;
    const candidates = [
        typeof record.grid_image_url === "string" ? record.grid_image_url : "",
        typeof record.result_url === "string" ? record.result_url : "",
        typeof data?.grid_image_url === "string" ? data.grid_image_url : "",
        typeof data?.result_url === "string" ? data.result_url : "",
        typeof nestedResult?.grid_image_url === "string" ? nestedResult.grid_image_url : "",
        typeof payload.url === "string" ? payload.url : "",
    ];
    return candidates.find((url) => Boolean(url)) || "";
}

function readMidjourneyTileUrls(payload: ImageApiResponse) {
    const record = payload as ImageApiResponse & { image_urls?: unknown; data?: unknown };
    const data = record.data && !Array.isArray(record.data) ? (record.data as Record<string, unknown>) : null;
    const nestedResult = data && typeof data.result === "object" && data.result ? (data.result as Record<string, unknown>) : null;
    const fromArrays = [
        collectStringUrls(record.image_urls),
        collectStringUrls(data?.image_urls),
        collectStringUrls(nestedResult?.image_urls),
    ].find((urls) => urls.length > 0);
    if (fromArrays?.length) return fromArrays;
    if (Array.isArray(payload.images) && payload.images.length) {
        return payload.images.map(resolveImageDataUrl).filter((value): value is string => Boolean(value));
    }
    return [] as string[];
}

function parseMidjourneyImagineImages(payload: ImageApiResponse, parentTaskId: string, count: number): GeneratedImageResult[] {
    const tiles = readMidjourneyTileUrls(payload);
    const grid = readMidjourneyGridUrl(payload);
    const limit = Math.max(1, Math.min(4, count));

    // Prefer the classic 2×2 grid so the canvas shows one Imagine result; Upscale (U1–U4) is manual.
    if (grid) {
        return [{ id: nanoid(), dataUrl: grid, midjourneyTaskId: parentTaskId }];
    }

    // Fallback when the relay only returns separate tiles (no grid_image_url).
    if (tiles.length >= 1) {
        return tiles.slice(0, limit).map((dataUrl, index) => ({
            id: nanoid(),
            dataUrl,
            midjourneyTaskId: parentTaskId,
            midjourneyIndex: index + 1,
        }));
    }

    return parseImagePayload(payload).map((image) => ({ ...image, midjourneyTaskId: parentTaskId }));
}

/** Manual Midjourney Upscale (U1–U4). Billing uses the upscale path SKU. */
export async function requestMidjourneyUpscale(config: AiConfig, parentTaskId: string, index: number, options?: RequestOptions) {
    // 计费要带渠道（同名模型不同渠道单价不同），所以传完整的 `渠道ID::模型名` 而不是裸模型名。
    const model = config.model || config.imageModel;
    return withChargedGeneration(model, "image", 1, (jobId) => requestMidjourneyUpscaleInner(jobId ? { ...config, billingJobId: jobId } : config, parentTaskId, index, options), { resolution: imageChargeResolution(config) });
}

async function requestMidjourneyUpscaleInner(config: AiConfig, parentTaskId: string, index: number, options?: RequestOptions) {
    const requestConfig = resolveImageRequestConfig(config);
    const safeIndex = Math.max(1, Math.min(4, Math.floor(index) || 1));
    if (isHfsyMjImagineModel(requestConfig) || (isHfsyApiBaseUrl(requestConfig.baseUrl) && isMidjourneyModel(requestConfig.model))) {
        try {
            return await requestHfsyMjUpscale(requestConfig, parentTaskId, safeIndex, options);
        } catch (error) {
            throw new Error(normalizeImageApiErrorMessage(readAxiosError(error, apiText("requestFailed")), requestConfig.model));
        }
    }
    const mjConfig = { ...requestConfig, model: requestConfig.model || "midjourney" };
    try {
        const response = await postImageJson<ImageApiResponse>(
            mjConfig,
            "/midjourney/generations/upscale",
            { task_id: parentTaskId, index: safeIndex },
            options,
        );
        const task = await resolveImageTaskPayload(mjConfig, response.data, options);
        const images = parseImagePayload(task, { allowEmpty: true });
        // Upscale SUCCESS usually has a single URL in image_urls; prefer non-grid singles.
        if (images.length <= 1) return images;
        // If a relay still returns multiple, keep the first (selected tile).
        return images.slice(0, 1);
    } catch (error) {
        throw new Error(normalizeImageApiErrorMessage(readAxiosError(error, apiText("requestFailed")), mjConfig.model));
    }
}

/** Seedance normalizes main versions to v8.2/v8.1/v7/v6.1/v5.2/v5.1; Niji is niji + version 7/6. */
function resolveMidjourneyVersionBody(value: string) {
    const normalized = String(value || "8.1").trim().toLowerCase().replace(/^v/, "");
    if (normalized === "niji7" || normalized === "niji-7") return { version: "7", niji: true };
    if (normalized === "niji6" || normalized === "niji-6") return { version: "6", niji: true };
    const allowed = ["8.2", "8.1", "7", "6.1", "5.2", "5.1"];
    return { version: allowed.includes(normalized) ? normalized : "8.1" };
}

function resolveMidjourneySpeed(quality: string) {
    const normalized = normalizeQuality(quality);
    if (normalized === "high") return "turbo";
    if (normalized === "low" || normalized === "standard") return "relax";
    return "fast";
}

/**
 * Seedance.nz `zhenzhen-image-muse` —— 文生图 / 最多 9 张参考图的合成，**每次只出一张**。
 * 契约（https://api.seedance.nz/docs/#muse-image）：
 *   提交 `POST /v1/image/generations`，查询 `GET /v1/image/generations/{id}`；
 *   `n` 只收 1；`size` 收 `auto|1:1|16:9|9:16|4:3|3:4|3:2|2:3`；`aspect_ratio` 同名同值且优先于 size；
 *   ⚠️ **不支持分辨率档位（1k/2k/4k）、像素尺寸、蒙版、输出格式** —— 所以 `metadata` 一个字段都别发，
 *   `zhenzhen-image-*` 其它模型那条「metadata.resolution + output_format:png」对它会 400；
 *   `images[]` 走 JSON（公开 URL / data URI / base64，按传入顺序，0–9 张，base64 前合计 ≤11MiB）；
 *   输出尺寸与格式由模型自己决定（实测 WebP / PNG 都有），直链约 24 小时有效。
 */
export function isZhenzhenMuseImageModel(model: string) {
    return /zhenzhen-image-muse/i.test(model.trim());
}

/** muse 只认这 7 档比例 + auto；像素尺寸不算数，只能吸附到最接近的一档。 */
const MUSE_IMAGE_RATIOS = ["1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3"] as const;

function museImageSize(size: string) {
    const value = size.trim().toLowerCase();
    if (!value || value === "auto") return "auto";
    if ((MUSE_IMAGE_RATIOS as readonly string[]).includes(value)) return value;
    const dimensions = parseImageDimensions(value);
    const aspect = dimensions ? dimensions.width / dimensions.height : ratioToNumber(value);
    if (!Number.isFinite(aspect) || aspect <= 0) return "auto";
    // 按比例的对数差挑最近的一档：21:9 → 16:9、4:5 → 3:4、3:1 → 16:9 都自然落位。
    let best: string = MUSE_IMAGE_RATIOS[0];
    let bestDiff = Number.POSITIVE_INFINITY;
    for (const candidate of MUSE_IMAGE_RATIOS) {
        const [width, height] = candidate.split(":").map(Number);
        const diff = Math.abs(Math.log(width / height / aspect));
        if (diff < bestDiff) {
            bestDiff = diff;
            best = candidate;
        }
    }
    return best;
}

function ratioToNumber(value: string) {
    if (!value.includes(":")) return Number.NaN;
    const [width, height] = value.split(":").map(Number);
    return width && height ? width / height : Number.NaN;
}

async function requestSeedanceNzMuseImage(config: AiConfig, prompt: string, references: ReferenceImage[], options?: RequestOptions) {
    const images: string[] = [];
    for (const image of references.slice(0, 9)) {
        images.push(await resolveInlineOrRemoteReferenceUrl(image, references.length, { signal: options?.signal }));
    }
    const body: Record<string, unknown> = {
        model: config.model,
        prompt: withSystemPrompt(config, prompt),
        size: museImageSize(config.size),
        n: 1,
        ...(images.length ? { images } : {}),
    };
    const response = await postImageJson<ImageApiResponse>(config, "/image/generations", body, options);
    return resolveImageApiResponse(config, response.data, options);
}

/** Seedance.nz non-MJ images: POST /v1/image/generations (singular) + metadata.resolution */
async function requestSeedanceNzImage(config: AiConfig, prompt: string, references: ReferenceImage[], options?: RequestOptions) {
    // muse 不认 metadata（resolution / output_format 都算不支持的字段），走自己的最小 body。
    if (isZhenzhenMuseImageModel(config.model)) return requestSeedanceNzMuseImage(config, prompt, references, options);
    const resolution = resolveSeedanceNzResolution(config.model, config.quality);
    const body: Record<string, unknown> = {
        model: config.model,
        prompt: withSystemPrompt(config, prompt),
        metadata: {
            ...(resolution ? { resolution } : {}),
            output_format: "png",
        },
    };
    if (references.length) {
        const urls: string[] = [];
        for (const image of references.slice(0, 10)) {
            urls.push(await resolveInlineOrRemoteReferenceUrl(image, references.length, { signal: options?.signal }));
        }
        body.images = urls;
    }
    try {
        const response = await postImageJson<ImageApiResponse>(config, "/image/generations", body, options);
        return resolveImageApiResponse(config, response.data, options);
    } catch (error) {
        // The API validates `metadata.resolution` case-sensitively and lists the accepted values in
        // the error ("resolution must be one of: 1K (invalid_parameter)"). Retry once with a value
        // taken verbatim from that list before giving up — the accepted casing may change again.
        if (options?.signal?.aborted) throw error;
        const message = readAxiosError(error, apiText("requestFailed"));
        const allowed = readSeedanceResolutionErrorValues(message);
        const intended = String((body.metadata as Record<string, unknown> | undefined)?.resolution ?? "");
        const retryValue = pickSeedanceResolutionRetryValue(intended, allowed || []);
        if (!retryValue || retryValue === intended) throw error;
        const retryBody: Record<string, unknown> = { ...body, metadata: { ...(body.metadata as Record<string, unknown>), resolution: retryValue } };
        const retryResponse = await postImageJson<ImageApiResponse>(config, "/image/generations", retryBody, options);
        return resolveImageApiResponse(config, retryResponse.data, options);
    }
}

/** Parse the allowed resolution list out of "resolution must be one of: 1K (invalid_parameter)". */
function readSeedanceResolutionErrorValues(message: string) {
    const match = message.match(/resolution\s+must\s+be\s+(?:one\s+of|among)\s*:?\s*([^(]+)/i);
    if (!match) return null;
    const values = match[1]
        .split(/[,/|]+/)
        .map((value) => value.trim().replace(/^["']|["']$/g, ""))
        .filter((value) => /^[124]k$/i.test(value));
    return values.length ? values : null;
}

function pickSeedanceResolutionRetryValue(intended: string, allowed: string[]) {
    if (!allowed.length) return "";
    const target = intended.trim().toLowerCase();
    return allowed.find((value) => value.toLowerCase() === target) || allowed[0];
}

function resolveSeedanceNzResolution(model: string, quality: string) {
    const normalized = normalizeQuality(quality);
    // The API's validation is case-sensitive: "1k" is rejected, "1K" is accepted.
    if (/zhenzhen-image-g2/i.test(model)) return "1K";
    if (normalized === "low" || normalized === "standard") return "1K";
    if (normalized === "high" && /zhenzhen-image-g-v2-lowprice/i.test(model)) return "4K";
    return "2K";
}

function aiApiUrl(config: AiConfig, path: string) {
    return proxyApiUrl(buildApiUrl(config.baseUrl, path), config.apiTransport);
}

/** Seedream / image APIs often take 1–3 minutes; keep client wait aligned with the site proxy (Hobby ≤300s). */
const IMAGE_REQUEST_TIMEOUT_MS = 300_000;
/**
 * 直连那一跳没有站点代理那堵墙，给慢模型更大预算。
 *
 * `gpt-image-2`（尤其 `-ext` / high 档）在中转上常见 5–8 分钟才出图。300s 一到客户端先放弃，
 * 用户看到的就是「渠道后台早出图了、画布十分钟还没有」—— 图其实丢在**客户端超时**这一环，
 * 不是上游失败。用户随时可以暂停，所以宁可等长一点。
 */
const IMAGE_DIRECT_REQUEST_TIMEOUT_MS = 600_000;
/** 慢模型走站点代理时，向代理申请的等待预算（代理侧 clamp 上限同为 540s，见 `functions/_lib/proxy.js`）。 */
const IMAGE_SLOW_PROXY_TIMEOUT_MS = 540_000;
/** 客户端必须比代理的 540s 更宽，否则又是「客户端先 abort、代理的 504 文案没人看」。 */
const IMAGE_SLOW_REQUEST_TIMEOUT_MS = 560_000;

/** 会排到 5 分钟以上的慢模型家族 —— 目前就是 gpt-image（含 `-ext` / 中转前缀变体）。 */
function isSlowImageSubmitModel(model: string) {
    return isGptImageModel(model);
}

/**
 * 慢模型 + 代理跳：把「等多久」随请求带给站点代理。
 * 代理默认 290s，慢模型会正好在代理侧被掐成 504；申请 540s 后图就有机会真的回来。
 */
function imageSubmitTarget(url: string, slow: boolean) {
    if (!slow || !isProxiedApiUrl(url)) return url;
    return `${url}${url.includes("?") ? "&" : "?"}timeout=${IMAGE_SLOW_PROXY_TIMEOUT_MS}`;
}

function imageSubmitTimeoutMs(url: string, slow: boolean) {
    if (isProxiedApiUrl(url)) return slow ? IMAGE_SLOW_REQUEST_TIMEOUT_MS : IMAGE_REQUEST_TIMEOUT_MS;
    return IMAGE_DIRECT_REQUEST_TIMEOUT_MS;
}

/**
 * 生图超时 → 换成一句「上游可能还在算，别重复提交」的人话。
 *
 * 为什么不能让它落回 `readAxiosError` 的通用文案：`ECONNABORTED` 既不是 `ERR_NETWORK`
 * 也没进 HTTP/2 那条正则，最终只会得到泛化的 `networkFailed`（「网络异常，请重试」）——
 * 而这句「请重试」正是最贵的一句：后端大概率已经扣过费了。
 */
function asImageSubmitTimeout(error: unknown, timeoutMs: number) {
    if (!isTimeoutFailure(error)) return error;
    const timeout = new Error(apiText("imageSubmitTimedOut", { seconds: Math.round(timeoutMs / 1000) })) as Error & {
        code?: string;
        cause?: unknown;
    };
    timeout.code = "IMAGE_SUBMIT_TIMEOUT";
    timeout.cause = error;
    return timeout;
}

/**
 * 生图 POST。走 `withProxyFallback`：`aicost.me` 这类被刻意放进 `DIRECT_CORS_HOSTS` 的站点是
 * 浏览器直连，而直连那一跳跑在用户本机网络上（代理/加速器/边缘都可能把它掐断）。断到「一个
 * 字节都没回来」时自动换站点代理再试一次，而不是直接把传输层错误吐给用户。
 *
 * 🔴 超时**不**换跳（`withProxyFallback` 的默认口径）：超时代表上游接单了，重提就是重复计费。
 */
async function postImageJson<T>(config: AiConfig, path: string, data: unknown, options?: RequestOptions) {
    const slow = isSlowImageSubmitModel(config.model);
    const url = imageSubmitTarget(aiApiUrl(config, path), slow);
    const timeoutMs = imageSubmitTimeoutMs(url, slow);
    try {
        return await withProxyFallback(
            url,
            (target) =>
                axios.post<T>(target, data, {
                    headers: aiHeaders(config, "application/json"),
                    signal: options?.signal,
                    timeout: timeoutMs,
                    ...axiosLoopbackTransport(target),
                }),
            data,
        );
    } catch (error) {
        throw asImageSubmitTimeout(error, timeoutMs);
    }
}

/** 同 `postImageJson`：multipart 生图/改图也吃这一跳兜底（body 过大时不换跳，见 `withProxyFallback`）。 */
async function postImageForm<T>(config: AiConfig, path: string, data: FormData, options?: RequestOptions) {
    const slow = isSlowImageSubmitModel(config.model);
    const url = imageSubmitTarget(aiApiUrl(config, path), slow);
    const timeoutMs = imageSubmitTimeoutMs(url, slow);
    try {
        return await withProxyFallback(
            url,
            (target) =>
                axios.post<T>(target, data, {
                    headers: aiHeaders(config),
                    signal: options?.signal,
                    timeout: timeoutMs,
                    ...axiosLoopbackTransport(target),
                }),
            data,
        );
    } catch (error) {
        throw asImageSubmitTimeout(error, timeoutMs);
    }
}

/**
 * APIMart 是 new-api 系网关：价格表按**请求里的模型字符串**精确查，别名不会自动归一。
 * 文档（docs.apimart.ai/cn/api-reference/images/gpt-image-2/generation）写 `gpt-image-2` 与
 * `gpt-image-2-ext` 等价、可互换，但站点往往只给其中一个配了价格，另一个直接回：
 * `model `gpt-image-2` ratio or price is not configured … (model_price_error)`。
 *
 * 这条错误发生在**提交**阶段（billing 前置校验），一张图都没生成、不产生任何费用，
 * 所以换一次等价别名重提是零成本兜底；换了还不行才把错误交给用户看。
 */
function isModelPriceNotConfigured(message: string) {
    return /model_price_error|ratio\s+or\s+price\s+is\s+not\s+configured/i.test(String(message || ""));
}

/** 读上游原始报错文本（不走 `readAxiosError` 的降级文案，避免把关键词吞掉）。 */
function readRawUpstreamMessage(error: unknown) {
    if (!axios.isAxiosError(error)) return "";
    const data = error.response?.data as unknown;
    const fromBody = typeof data === "string" ? data : readApiErrorMessage(data);
    return fromBody || error.message || "";
}

/** `gpt-image-2` ⇄ `gpt-image-2-ext`；其它模型没有等价别名，返回空串。 */
function apimartModelAlias(model: string): string {
    const value = String(model || "").trim();
    if (!/^gpt-image-2(?:$|-)/i.test(value)) return "";
    return /-ext$/i.test(value) ? value.replace(/-ext$/i, "") : `${value}-ext`;
}

/** APIMart 生图 JSON 提交：撞上「模型没配价格」时自动换等价别名重提一次。 */
async function postApimartImageJson<T>(config: AiConfig, path: string, body: Record<string, unknown>, options?: RequestOptions) {
    try {
        return await postImageJson<T>(config, path, body, options);
    } catch (error) {
        if (!isModelPriceNotConfigured(readRawUpstreamMessage(error))) throw error;
        const alias = apimartModelAlias(String(body.model || config.model || ""));
        if (!alias) throw error;
        console.warn(
            `[image] APIMart 计费表没有 ${String(body.model)}，改用等价别名 ${alias} 重提（提交阶段被拒，未产生费用）`,
        );
        return await postImageJson<T>(config, path, { ...body, model: alias }, options);
    }
}

function aiHeaders(config: AiConfig, contentType?: string) {
    const selected = decodeChannelModel(config.model || config.textModel);
    const channelId = config.channelId || selected?.channelId;
    const channel = channelId ? config.channels.find((item) => item.id === channelId) : undefined;
    return {
        Authorization: `Bearer ${config.apiKey}`,
        ...(channel ? { "X-Nww-Channel": channel.id } : {}),
        ...(config.billingJobId ? { "X-Nww-Job": config.billingJobId } : {}),
        ...(contentType ? { "Content-Type": contentType } : {}),
    };
}

function geminiBaseUrl(config: Pick<AiConfig, "baseUrl">) {
    const normalizedBaseUrl = config.baseUrl.trim().replace(/\/+$/, "");
    const lowerBaseUrl = normalizedBaseUrl.toLowerCase();
    return lowerBaseUrl.endsWith("/v1") || lowerBaseUrl.endsWith("/v1beta") ? normalizedBaseUrl : `${normalizedBaseUrl}/v1beta`;
}

function geminiModelName(model: string) {
    return model.trim().replace(/^models\//, "");
}

function geminiApiUrl(config: Pick<AiConfig, "baseUrl" | "model">, action?: "generateContent" | "streamGenerateContent") {
    const baseUrl = geminiBaseUrl(config);
    const url = !action ? `${baseUrl}/models` : `${baseUrl}/models/${encodeURIComponent(geminiModelName(config.model))}:${action}`;
    return proxyApiUrl(url);
}

function geminiHeaders(config: Pick<AiConfig, "apiKey">) {
    return {
        // Google native uses x-goog-api-key; New API / most CN relays expect Bearer.
        "x-goog-api-key": config.apiKey,
        Authorization: `Bearer ${config.apiKey}`,
        "Content-Type": "application/json",
    };
}

function withSystemMessage<T extends ResponseInputMessage>(config: AiConfig, messages: T[]): ResponseInputMessage[] {
    const systemPrompt = config.systemPrompt.trim();
    return systemPrompt ? [{ role: "system" as const, content: systemPrompt }, ...messages] : messages;
}

function toResponseInput(messages: ResponseInputMessage[]): ResponseInputItem[] {
    return messages.flatMap((message): ResponseInputItem[] => {
        if ("type" in message) return [message];
        if (message.role === "tool") return [{ type: "function_call_output", call_id: message.tool_call_id, output: message.content }];
        return [{ role: message.role, content: toResponseContent(message.content || "") }];
    });
}

function isApiSafeChatVideoUrl(url: string | null | undefined) {
    const value = String(url || "").trim();
    if (!value) return false;
    if (/^https?:\/\//i.test(value)) return true;
    return /^data:video\/[a-z0-9.+-]+;base64,/i.test(value);
}

/** Drop blob:/empty/non-base64 image_url parts before they hit OpenAI-compatible relays. */
function sanitizeChatContentParts(content: AiTextContentPart[]): AiTextContentPart[] {
    return content.filter((part) => {
        if (part.type === "text") return true;
        if (part.type === "image_url") return isApiSafeChatImageUrl(part.image_url?.url);
        if (part.type === "video_url") return isApiSafeChatVideoUrl(part.video_url?.url);
        return true;
    });
}

function sanitizeChatMessagesForApi(messages: ResponseInputMessage[]): ResponseInputMessage[] {
    return messages.map((message) => {
        if ("type" in message || message.role === "tool") return message;
        if (!Array.isArray(message.content)) return message;
        const next = sanitizeChatContentParts(message.content);
        if (next.length === message.content.length) return message;
        if (!next.length) return { ...message, content: "" };
        // Keep at least one text part so providers don't reject empty multimodal content.
        if (!next.some((part) => part.type === "text")) {
            return { ...message, content: [{ type: "text" as const, text: "" }, ...next] };
        }
        return { ...message, content: next };
    });
}

function toResponseContent(content: ResponseMessageContent): string | ResponseInputContent[] {
    if (!Array.isArray(content)) return String(content || "");
    // Responses API 没有稳定的 video 部件：视频改写成文字 URL，真正的 video_url 走 Chat Completions / Gemini。
    return sanitizeChatContentParts(content).flatMap((item): ResponseInputContent[] => {
        if (item.type === "text") return [{ type: "input_text" as const, text: item.text }];
        if (item.type === "video_url") return [{ type: "input_text" as const, text: `[video] ${item.video_url.url}` }];
        return [{ type: "input_image" as const, image_url: item.image_url.url }];
    });
}

function toResponseTool(tool: ResponseFunctionTool): ResponseApiToolDefinition {
    return {
        type: "function",
        name: tool.function.name,
        description: tool.function.description,
        parameters: tool.function.parameters,
        strict: tool.function.strict,
    };
}

function parseToolResponse(payload: ResponseApiPayload): ToolResponseResult {
    const output = payload.output || [];
    const content =
        payload.output_text ||
        output
            .flatMap((item) => (item.type === "message" ? item.content || [] : []))
            .map((item) => item.text || "")
            .join("");
    const toolCalls = output
        .filter((item): item is Extract<ResponseApiOutputItem, { type?: "function_call" }> => item.type === "function_call")
        .map((item) => ({
            id: item.call_id || item.id || "",
            type: "function" as const,
            function: { name: item.name || "", arguments: item.arguments || "{}" },
        }))
        .filter((item) => item.id && item.function.name);
    return { content, toolCalls };
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function responseErrorMessage(value: unknown) {
    if (!isRecord(value)) return "";
    const error = isRecord(value.error) ? value.error : undefined;
    const response = isRecord(value.response) ? value.response : undefined;
    const responseError = response && isRecord(response.error) ? response.error : undefined;
    return stringValue(value.msg) || stringValue(error?.message) || stringValue(responseError?.message);
}

function stringValue(value: unknown) {
    return typeof value === "string" ? value : "";
}

function validateResponsePayload(payload: ResponseApiPayload) {
    if (typeof payload.code === "number" && payload.code !== 0) throw new Error(payload.msg || apiText("requestFailed"));
    if (payload.error?.message) throw new Error(payload.error.message);
}

function validateGeminiPayload(payload: GeminiPayload) {
    if (payload.error?.message) throw new Error(payload.error.message);
    if (payload.promptFeedback?.blockReason) throw new Error(apiText("geminiRejected", { reason: payload.promptFeedback.blockReason }));
}

async function readFetchError(response: Response, fallback: string) {
    const requestUrl = readRequestTargetUrl(response.url);
    const text = await response.text();
    let message = "";
    if (!text) message = readStatusError(response.status, fallback, requestUrl);
    else {
        try {
            message = responseErrorMessage(JSON.parse(text)) || readStatusError(response.status, fallback, requestUrl);
        } catch {
            // Cloudflare edge-error pages carry a recognizable sentence — surface the localized cause.
            if (/cloudflare/i.test(text)) {
                const edge = clarifyEdgeError(text);
                if (edge !== text) return clarifyAuthError(edge);
            }
            // Reverse proxies and CDN edges often return an HTML error page instead of JSON.
            if (/<[a-z][\s\S]*>/i.test(text)) message = apiText("htmlError", { preview: `${text.slice(0, 80)}...` });
            else {
                /**
                 * 纯文本正文（网关默认页、`upstream exploded` 这类短语）**看不出状态码**，而 402（没钱）
                 * 和 500（对方服务端炸了）该给的处理办法完全不同 —— 所以这两种状态把状态码说明放前面，
                 * 把上游原文当补充证据留在后面，别让用户对着一句英文短语猜。
                 */
                const preview = clarifyEdgeError(text.slice(0, 300)).trim();
                const statusMessage = readStatusError(response.status, fallback, requestUrl);
                const statusFirst = response.status === 402 || response.status >= 500;
                message = statusFirst && preview ? `${statusMessage}\n${preview}` : preview || statusMessage;
            }
        }
    }
    if (response.status === 404 && requestUrl && !message.includes(requestUrl)) return `${message}\n${requestUrl}`;
    return clarifyAuthError(message);
}

/**
 * 把 HTTP 状态码挂在 Error 上。
 *
 * 为什么不用正则读文案：`readFetchError` 在**纯文本**报错正文时会优先用正文当消息
 * （`upstream exploded` / 网关默认页），状态码就丢了 —— 而「500 要不要再试一跳 chat」这个判断
 * 只看状态码才可靠。这里只加一个不可枚举的附加字段，`message` 一个字都不动。
 */
function withHttpStatus(error: Error, status: number, headers?: Headers) {
    Object.defineProperty(error, "httpStatus", { value: status, enumerable: false, configurable: true });
    if (headers) {
        const raw = headers.get("retry-after");
        let retryAfterMs = 0;
        if (raw) {
            const seconds = Number(raw);
            if (/^\d+(\.\d+)?$/.test(raw.trim()) && Number.isFinite(seconds)) retryAfterMs = Math.min(30_000, Math.max(0, seconds * 1000));
            else {
                const date = Date.parse(raw);
                if (!Number.isNaN(date)) retryAfterMs = Math.min(30_000, Math.max(0, date - Date.now()));
            }
        }
        Object.defineProperty(error, "retryAfterMs", { value: retryAfterMs, enumerable: false, configurable: true });
    }
    return error;
}

function readHttpStatus(error: unknown) {
    const value = (error as { httpStatus?: unknown } | null | undefined)?.httpStatus;
    return typeof value === "number" ? value : undefined;
}

function readErrorRetryAfterMs(error: unknown) {
    const value = (error as { retryAfterMs?: unknown } | null | undefined)?.retryAfterMs;
    return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

/**
 * 对话链路 429 退避重试（jusuanhub-retry.ts 式，作用域 `requestChatTurn` 单一咽喉）。
 *
 * 多人共用同一个对话模型时，上游限流会回 429；计费代理模式下前端没有 Key，真正的
 * 「换 Key」由服务端 `/api/proxy` 的 429 failover 环完成（冷却撞限流的 Key + 换下一把）。
 * 前端这一层负责：
 *  ① 直连模式（用户自带 Key）下按 Retry-After 退避重试；
 *  ② 代理 failover 也没救回来时，稍等再重发一次 —— 重发会重新走代理选 Key，
 *     此刻之前撞 429 的 Key 已在冷却表，于是自然换到另一把，而不是把 429 甩给用户。
 * 只对 429 重；401/403/400 重试再多次也不会变，abort 立刻停。429 发生在读流之前，
 * `onDelta` 还没输出过任何字，重试不会造成正文重复。
 */
const CHAT_429_MAX_ATTEMPTS = 4;
const CHAT_429_DEADLINE_MS = 24_000;
const CHAT_429_BASE_DELAY_MS = 600;

function isChat429Error(error: unknown) {
    if (readHttpStatus(error) === 429) return true;
    const message = error instanceof Error ? error.message : String(error || "");
    return /\b429\b|too many requests|rate[\s_-]?limit|请求被限流|触发限流/i.test(message);
}

function sleepChat429(ms: number, signal?: AbortSignal) {
    return new Promise<void>((resolve, reject) => {
        if (signal?.aborted) {
            reject(new DOMException("Aborted", "AbortError"));
            return;
        }
        const timer = setTimeout(() => {
            signal?.removeEventListener("abort", onAbort);
            resolve();
        }, Math.max(0, ms));
        function onAbort() {
            clearTimeout(timer);
            reject(new DOMException("Aborted", "AbortError"));
        }
        signal?.addEventListener("abort", onAbort, { once: true });
    });
}

async function runWithChat429Retry<T>(run: () => Promise<T>, options?: { signal?: AbortSignal }): Promise<T> {
    const startedAt = Date.now();
    let lastError: unknown;
    for (let attempt = 1; attempt <= CHAT_429_MAX_ATTEMPTS; attempt += 1) {
        if (options?.signal?.aborted) throw new DOMException("Aborted", "AbortError");
        try {
            return await run();
        } catch (error) {
            lastError = error;
            if (options?.signal?.aborted || isAbortError(error)) throw error;
            if (!isChat429Error(error) || attempt >= CHAT_429_MAX_ATTEMPTS) break;
            const backoff = Math.min(8_000, CHAT_429_BASE_DELAY_MS * 2 ** (attempt - 1));
            const jitter = (attempt * 173) % 400;
            const waitMs = Math.max(backoff, readErrorRetryAfterMs(error)) + jitter;
            // 总预算不够这次等待就别干等：白等 30s 再抛同一个 429 比立刻报错更糟。
            if (Date.now() + waitMs - startedAt > CHAT_429_DEADLINE_MS) break;
            await sleepChat429(waitMs, options?.signal);
        }
    }
    throw lastError;
}

function clarifyAuthError(message: string) {
    if (!message) return message;
    if (/api key or ak\/sk|missing or invalid|invalidauthorization|unauthorized|鉴权失败/i.test(message)) {
        return `${apiText("authenticationFailed")}\n${message}`;
    }
    return message;
}

function readRequestTargetUrl(url: string) {
    if (!url) return "";
    try {
        const parsed = new URL(url, typeof window !== "undefined" ? window.location.origin : "http://localhost");
        return parsed.searchParams.get("target") || url;
    } catch {
        return url;
    }
}

function consumeResponseStreamBlock(block: string, state: ResponseStreamState, onDelta?: (text: string) => void) {
    const data = block
        .split(/\r?\n/)
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).replace(/^ /, ""))
        .join("\n")
        .trim();
    if (!data || data === "[DONE]") return;
    const event = JSON.parse(data) as Record<string, unknown>;
    const type = stringValue(event.type);
    const errorMessage = responseErrorMessage(event);
    if (errorMessage) state.error = errorMessage;
    if (type === "response.output_text.delta" && typeof event.delta === "string") {
        state.text += event.delta;
        onDelta?.(state.text);
    }
    if (type === "response.output_text.done" && !state.text && typeof event.text === "string") {
        state.text = event.text;
        onDelta?.(state.text);
    }
    if (type === "response.completed" && isRecord(event.response)) {
        state.payload = event.response as ResponseApiPayload;
    } else if (Array.isArray(event.output)) {
        state.payload = event as ResponseApiPayload;
    }
}

function consumeResponseStreamText(state: ResponseStreamState, text: string, onDelta?: (text: string) => void, flush = false) {
    state.buffer += text;
    for (;;) {
        const match = state.buffer.match(/\r?\n\r?\n/);
        if (!match) break;
        const index = match.index ?? 0;
        consumeResponseStreamBlock(state.buffer.slice(0, index), state, onDelta);
        state.buffer = state.buffer.slice(index + match[0].length);
    }
    if (flush && state.buffer.trim()) {
        consumeResponseStreamBlock(state.buffer, state, onDelta);
        state.buffer = "";
    }
}

async function requestStreamingResponse(config: AiConfig, body: Record<string, unknown>, onDelta?: (text: string) => void, options?: RequestOptions): Promise<ToolResponseResult> {
    const response = await fetch(aiApiUrl(config, "/responses"), {
        method: "POST",
        headers: { ...aiHeaders(config, "application/json"), Accept: "text/event-stream" },
        body: JSON.stringify(await compressBodyImagesForProxy({ ...body, stream: true })),
        signal: options?.signal,
    });
    if (!response.ok) throw withHttpStatus(new Error(await readFetchError(response, apiText("requestFailed"))), response.status, response.headers);
    if (!response.body) {
        const payload = (await response.json()) as ResponseApiPayload;
        validateResponsePayload(payload);
        noteChatUsageFromPayload(payload);
        const result = parseToolResponse(payload);
        noteEstimatedChatTurn(body.input, result.content);
        return result;
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    const state: ResponseStreamState = { buffer: "", text: "" };
    for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        consumeResponseStreamText(state, decoder.decode(value, { stream: true }), onDelta);
        if (state.error) throw new Error(state.error);
    }
    consumeResponseStreamText(state, decoder.decode(), onDelta, true);
    if (state.error) throw new Error(state.error);
    if (!state.payload) {
        noteEstimatedChatTurn(body.input, state.text);
        return { content: state.text, toolCalls: [] };
    }
    validateResponsePayload(state.payload);
    noteChatUsageFromPayload(state.payload);
    const result = parseToolResponse(state.payload);
    noteEstimatedChatTurn(body.input, state.text || result.content);
    return { ...result, content: state.text || result.content };
}

async function toGeminiBody(config: AiConfig, messages: ResponseInputMessage[], extra?: Record<string, unknown>) {
    const systemText = [
        config.systemPrompt.trim(),
        ...messages.flatMap((message) => (!("type" in message) && message.role === "system" ? [geminiTextContent(message.content)] : [])),
    ]
        .filter(Boolean)
        .join("\n\n");
    const contents = await toGeminiContents(messages.filter((message) => ("type" in message ? true : message.role !== "system")), config.baseUrl);
    return {
        contents,
        ...(systemText ? { systemInstruction: { parts: [{ text: systemText }] } } : {}),
        ...extra,
    };
}

async function toGeminiContents(messages: ResponseInputMessage[], baseUrl?: string): Promise<GeminiContent[]> {
    const callNameById = new Map<string, string>();
    const usePublicUrls = baseUrl ? prefersGeminiPublicImageUrls(baseUrl) : false;
    const contents: GeminiContent[] = [];
    for (const message of messages) {
        if ("type" in message) {
            callNameById.set(message.call_id, message.name);
            contents.push({ role: "model", parts: [{ functionCall: { id: message.call_id, name: message.name, args: jsonObject(message.arguments) }, ...(message.thoughtSignature ? { thoughtSignature: message.thoughtSignature } : {}) }] });
            continue;
        }
        if (message.role === "tool") {
            const name = callNameById.get(message.tool_call_id) || "tool_result";
            contents.push({ role: "user", parts: [{ functionResponse: { id: message.tool_call_id, name, response: { result: jsonValue(message.content) } } }] });
            continue;
        }
        contents.push({ role: message.role === "assistant" ? "model" : "user", parts: await toGeminiParts(message.content, usePublicUrls) });
    }
    return contents;
}

async function toGeminiParts(content: ResponseMessageContent, usePublicUrls: boolean): Promise<GeminiPart[]> {
    if (!Array.isArray(content)) return [{ text: String(content || "") }];
    const parts: GeminiPart[] = [];
    for (const item of content) {
        if (item.type === "text") {
            parts.push({ text: item.text });
            continue;
        }
        if (item.type === "video_url") {
            parts.push(await toGeminiVideoPart(item.video_url.url, usePublicUrls));
            continue;
        }
        parts.push(await toGeminiImagePart(item.image_url.url, usePublicUrls));
    }
    return parts;
}

async function toGeminiImagePart(url: string, usePublicUrls = false): Promise<GeminiPart> {
    const match = url.match(/^data:([^;,]+);base64,(.+)$/);
    if (match) {
        // Some CN relays (hfsyapi, toapis) reject base64 inline images outright — re-host the
        // local bytes on a temporary public host so the model can fetch them as a fileUri.
        if (usePublicUrls) {
            const publicUrl = await uploadTemporaryPublicImageFromDataUrl(url);
            if (publicUrl) return { fileData: { fileUri: publicUrl, mimeType: match[1] } };
        }
        return { inlineData: { mimeType: match[1], data: match[2] } };
    }
    return { fileData: { fileUri: url, mimeType: guessImageMimeType(url) } };
}

async function toGeminiVideoPart(url: string, usePublicUrls = false): Promise<GeminiPart> {
    const match = url.match(/^data:([^;,]+);base64,(.+)$/);
    if (match) {
        if (usePublicUrls) {
            // toapis / hfsy：优先本站临时链；临时图床（tmpfiles）它们经常拉不到。
            // 本站也失败时改回 inlineData —— 视频比图片更常被接受，总好过塞一条死链。
            try {
                const publicUrl = await resolvePublicChatVideoUrl(url);
                if (publicUrl && !isFragilePublicMediaHost(publicUrl)) {
                    return { fileData: { fileUri: publicUrl, mimeType: match[1] || guessVideoMimeType(url) } };
                }
            } catch {
                // fall through to inline
            }
        }
        return { inlineData: { mimeType: match[1] || "video/mp4", data: match[2] } };
    }
    if (url.startsWith("blob:")) {
        // Prefer inline bytes for official Gemini; temp-host fileUri often unreachable from the model side.
        if (!usePublicUrls) {
            const inlineUrl = await resolveInlineChatVideoDataUrl(url);
            const inlineMatch = inlineUrl.match(/^data:([^;,]+);base64,(.+)$/);
            if (inlineMatch) return { inlineData: { mimeType: inlineMatch[1] || "video/mp4", data: inlineMatch[2] } };
        }
        try {
            const publicUrl = await resolvePublicChatVideoUrl(url);
            if (publicUrl && !isFragilePublicMediaHost(publicUrl)) {
                return { fileData: { fileUri: publicUrl, mimeType: guessVideoMimeType(publicUrl) } };
            }
        } catch {
            // try inline below
        }
        const inlineUrl = await resolveInlineChatVideoDataUrl(url);
        const inlineMatch = inlineUrl.match(/^data:([^;,]+);base64,(.+)$/);
        if (inlineMatch) return { inlineData: { mimeType: inlineMatch[1] || "video/mp4", data: inlineMatch[2] } };
        throw new Error(apiText("requestFailed"));
    }
    // 已是 https：脆弱主机（tmpfiles 等）先换本站；换不成再 inline；再不行才原样（非脆弱主机）。
    if (usePublicUrls && isFragilePublicMediaHost(url)) {
        try {
            const rehosted = await rehostVideoToSiteTemp(url);
            if (rehosted) return { fileData: { fileUri: rehosted, mimeType: guessVideoMimeType(rehosted) } };
        } catch {
            // fall through
        }
        const inlineUrl = await resolveInlineChatVideoDataUrl(url);
        const inlineMatch = inlineUrl.match(/^data:([^;,]+);base64,(.+)$/);
        if (inlineMatch) return { inlineData: { mimeType: inlineMatch[1] || "video/mp4", data: inlineMatch[2] } };
    }
    return { fileData: { fileUri: url, mimeType: guessVideoMimeType(url) } };
}

function guessImageMimeType(url: string) {
    const path = url.split("?")[0].toLowerCase();
    if (path.endsWith(".jpg") || path.endsWith(".jpeg")) return "image/jpeg";
    if (path.endsWith(".webp")) return "image/webp";
    if (path.endsWith(".gif")) return "image/gif";
    return "image/png";
}

/** Official Google accepts inline base64; hfsyapi / toapis Gemini only accept public fileUri URLs (reject base64 inline images). */
function prefersGeminiPublicImageUrls(baseUrl: string) {
    return isHfsyApiBaseUrl(baseUrl) || isToapisBaseUrl(baseUrl);
}

function geminiTextContent(content: ResponseMessageContent) {
    if (!Array.isArray(content)) return String(content || "");
    return content
        .map((item) => {
            if (item.type === "text") return item.text;
            if (item.type === "video_url") return item.video_url.url;
            return item.image_url.url;
        })
        .join("\n");
}

function jsonObject(value: string): Record<string, unknown> {
    const parsed = jsonValue(value);
    return isRecord(parsed) ? parsed : {};
}

function jsonValue(value: string): unknown {
    try {
        return JSON.parse(value);
    } catch {
        return value;
    }
}

function toGeminiToolOptions(tools: ResponseFunctionTool[], toolChoice: ToolChoice) {
    if (!tools.length) return {};
    const functionDeclarations = tools.map((tool) => ({
        name: tool.function.name,
        description: tool.function.description,
        parameters: tool.function.parameters,
    }));
    const functionCallingConfig =
        typeof toolChoice === "object"
            ? { mode: "ANY", allowedFunctionNames: [toolChoice.name] }
            : { mode: toolChoice === "required" ? "ANY" : "AUTO" };
    return {
        tools: [{ functionDeclarations }],
        toolConfig: { functionCallingConfig },
    };
}

async function requestGeminiStreamingResponse(config: AiConfig, rawBody: Record<string, unknown>, onDelta?: (text: string) => void, options?: RequestOptions): Promise<ToolResponseResult> {
    // Inline reference images can push the serialized body past the ~4.5MB proxy limit.
    const body = await compressBodyImagesForProxy(rawBody);
    let response: Response;
    try {
        response = await fetch(`${geminiApiUrl(config, "streamGenerateContent")}?alt=sse`, {
            method: "POST",
            headers: geminiHeaders(config),
            body: JSON.stringify(body),
            signal: options?.signal,
        });
    } catch (error) {
        // A closed proxy connection has no Response to inspect. Retry once without SSE;
        // the non-streaming endpoint is more tolerant of CDN/proxy connection limits.
        if (isAbortError(error)) throw error;
        return requestGeminiNonStreamingResponse(config, body, options);
    }

    if (!response.ok) {
        const message = await readFetchError(response, apiText("requestFailed"));
        if (shouldFallbackGeminiStream(response, message)) return requestGeminiNonStreamingResponse(config, body, options);
        throw withHttpStatus(new Error(message), response.status, response.headers);
    }
    if (!response.body) {
        const payload = (await response.json()) as GeminiPayload;
        noteChatUsageFromPayload(payload);
        const result = parseGeminiToolResponse(payload);
        noteEstimatedChatTurn(body.contents, result.content);
        return result;
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    const state: GeminiStreamState = { buffer: "", text: "", toolCalls: [] };
    try {
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            consumeGeminiStreamText(state, decoder.decode(value, { stream: true }), onDelta);
            if (state.error) throw new Error(state.error);
        }
        consumeGeminiStreamText(state, decoder.decode(), onDelta, true);
        if (state.error) throw new Error(state.error);
        noteChatUsageFromPayload(state.payload);
        noteEstimatedChatTurn(body.contents, state.text);
        return { content: state.text, toolCalls: state.toolCalls };
    } catch (error) {
        // If the edge closes an otherwise valid SSE response before any payload arrives,
        // retry through the simpler JSON endpoint. Do not replay after partial output.
        if (!state.text && !state.toolCalls.length && shouldFallbackGeminiStreamError(error)) {
            return requestGeminiNonStreamingResponse(config, body, options);
        }
        throw error;
    }
}

async function requestGeminiNonStreamingResponse(config: AiConfig, rawBody: Record<string, unknown>, options?: RequestOptions): Promise<ToolResponseResult> {
    const body = await compressBodyImagesForProxy(rawBody);
    const response = await fetch(geminiApiUrl(config, "generateContent"), {
        method: "POST",
        headers: geminiHeaders(config),
        body: JSON.stringify(body),
        signal: options?.signal,
    });
    if (!response.ok) throw withHttpStatus(new Error(await readFetchError(response, apiText("requestFailed"))), response.status, response.headers);
    const payload = (await response.json()) as GeminiPayload;
    noteChatUsageFromPayload(payload);
    const result = parseGeminiToolResponse(payload);
    noteEstimatedChatTurn(body.contents, result.content);
    return result;
}

function shouldFallbackGeminiStream(response: Response, message: string) {
    const contentType = response.headers.get("content-type") || "";
    return response.status === 522 || response.status === 525 || /html/i.test(contentType) || /connection (closed|reset)|socket|network|proxy error|timed out/i.test(message);
}

function shouldFallbackGeminiStreamError(error: unknown) {
    if (isAbortError(error)) return false;
    const message = error instanceof Error ? error.message : String(error || "");
    return !message || /connection (closed|reset)|socket|network|proxy error|timed out|terminated|failed to fetch/i.test(message);
}

function isAbortError(error: unknown) {
    return error instanceof DOMException ? error.name === "AbortError" : error instanceof Error && error.name === "AbortError";
}

function consumeGeminiStreamText(state: GeminiStreamState, text: string, onDelta?: (text: string) => void, flush = false) {
    state.buffer += text;
    for (;;) {
        const match = state.buffer.match(/\r?\n\r?\n/);
        if (!match) break;
        const index = match.index ?? 0;
        consumeGeminiStreamBlock(state.buffer.slice(0, index), state, onDelta);
        state.buffer = state.buffer.slice(index + match[0].length);
    }
    if (flush && state.buffer.trim()) {
        consumeGeminiStreamBlock(state.buffer, state, onDelta);
        state.buffer = "";
    }
}

function consumeGeminiStreamBlock(block: string, state: GeminiStreamState, onDelta?: (text: string) => void) {
    const data = block
        .split(/\r?\n/)
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).replace(/^ /, ""))
        .join("\n")
        .trim();
    if (!data || data === "[DONE]") return;
    const payload = JSON.parse(data) as GeminiPayload;
    const result = parseGeminiToolResponse(payload);
    if (result.content) {
        state.text += result.content;
        onDelta?.(state.text);
    }
    state.toolCalls.push(...result.toolCalls);
    if (payload.usageMetadata) state.payload = payload;
}

function parseGeminiToolResponse(payload: GeminiPayload): ToolResponseResult {
    validateGeminiPayload(payload);
    const parts = payload.candidates?.flatMap((candidate) => candidate.content?.parts || []) || [];
    const content = parts.map((part) => part.text || "").join("");
    const toolCalls = parts
        .map((part) => part.functionCall)
        .filter((call): call is NonNullable<GeminiPart["functionCall"]> => Boolean(call?.name))
        .map((call) => {
            const part = parts.find((item) => item.functionCall === call);
            const thoughtSignature = part?.thoughtSignature || part?.thought_signature;
            return {
                id: call.id || nanoid(),
                type: "function" as const,
                function: { name: call.name || "", arguments: JSON.stringify(call.args || {}) },
                ...(thoughtSignature ? { thoughtSignature } : {}),
            };
        });
    return { content, toolCalls };
}

async function requestGeminiImages(config: AiConfig, prompt: string, references: ReferenceImage[], count: number, options?: RequestOptions) {
    const requests = Array.from({ length: count }, () => requestGeminiImagesOnce(config, prompt, references, options));
    return (await Promise.all(requests)).flat();
}

async function requestGeminiImagesOnce(config: AiConfig, prompt: string, references: ReferenceImage[], options?: RequestOptions) {
    const buildParts = async (usePublicUrls: boolean) => {
        const parts: GeminiPart[] = [{ text: prompt }];
        if (!references.length) return parts;
        if (usePublicUrls) {
            const urls = await resolveReferenceImageUrls(config, references, options);
            for (const url of urls) parts.push(await toGeminiImagePart(url, true));
            return parts;
        }
        const count = Math.max(1, references.length);
        for (const image of references) {
            parts.push(await toGeminiImagePart(await prepareReferenceDataUrl(image, count)));
        }
        return parts;
    };

    const preferPublic = Boolean(references.length) && prefersGeminiPublicImageUrls(config.baseUrl);
    try {
        return await postGeminiImageParts(config, prompt, await buildParts(preferPublic), options);
    } catch (error) {
        const message = readAxiosError(error, apiText("requestFailed"));
        // Retry public fileUri when a base64-averse relay (hfsyapi, toapis) rejects inline base64.
        if (!references.length || !prefersGeminiPublicImageUrls(config.baseUrl) || !isReferenceBase64Unsupported(message) || preferPublic) {
            throw error instanceof Error ? error : new Error(message);
        }
        return await postGeminiImageParts(config, prompt, await buildParts(true), options);
    }
}

async function postGeminiImageParts(config: AiConfig, prompt: string, parts: GeminiPart[], options?: RequestOptions) {
    const response = await axios.post<GeminiPayload>(
        geminiApiUrl(config, "generateContent"),
        {
            ...(await toGeminiBody(config, [{ role: "user", content: prompt }], { generationConfig: { responseModalities: ["TEXT", "IMAGE"], ...resolveGeminiImageConfig(config) } })),
            contents: [{ role: "user", parts }],
        },
        { headers: geminiHeaders(config), signal: options?.signal },
    );
    return parseGeminiImagePayload(response.data, config);
}

async function parseGeminiImagePayload(payload: GeminiPayload, config: AiConfig) {
    validateGeminiPayload(payload);
    const parts = payload.candidates?.flatMap((candidate) => candidate.content?.parts || []) || [];
    const dataUrls: string[] = [];
    for (const part of parts) {
        // Thinking / intermediate images must not be treated as the final result.
        if ((part as { thought?: boolean }).thought) continue;
        const inlineData = part.inlineData || (part.inline_data ? { mimeType: part.inline_data.mimeType || part.inline_data.mime_type, data: part.inline_data.data } : undefined);
        if (inlineData?.data) {
            dataUrls.push(`data:${inlineData.mimeType || "image/png"};base64,${inlineData.data}`);
            continue;
        }
        const rawFile = part.fileData || (part as { file_data?: { mime_type?: string; mimeType?: string; file_uri?: string; fileUri?: string } }).file_data;
        const fileUri = rawFile ? (("fileUri" in rawFile ? rawFile.fileUri : undefined) || ("file_uri" in rawFile ? (rawFile as { file_uri?: string }).file_uri : undefined)) : undefined;
        const mimeType = rawFile ? (("mimeType" in rawFile ? rawFile.mimeType : undefined) || ("mime_type" in rawFile ? (rawFile as { mime_type?: string }).mime_type : undefined)) : undefined;
        if (!fileUri) continue;
        const resolved = await resolveGeminiImageFileUri(config, String(fileUri), mimeType ? String(mimeType) : undefined);
        if (resolved) dataUrls.push(resolved);
    }
    // Higher resolutions may return a 1K preview first, then the final image — prefer the last.
    const selected = dataUrls.length ? [dataUrls[dataUrls.length - 1]] : [];
    const images = selected.map((dataUrl) => ({ id: nanoid(), dataUrl }));
    if (!images.length) throw new Error(apiText("geminiNoImage"));
    return images;
}

/** Google / relays often return a private https fileUri that needs the API key to download. */
async function resolveGeminiImageFileUri(config: AiConfig, fileUri: string, mimeType?: string) {
    const uri = String(fileUri || "").trim();
    if (!uri) return "";
    if (/^data:image\//i.test(uri)) return uri;
    if (/^gs:\/\//i.test(uri)) {
        throw new Error(`${apiText("geminiNoImage")} (gs:// output is not downloadable in-browser)`);
    }
    if (!/^https?:\/\//i.test(uri)) return uri;
    try {
        const response = await axios.get<ArrayBuffer>(proxyApiUrl(uri), {
            headers: geminiHeaders(config),
            responseType: "arraybuffer",
            timeout: 120_000,
        });
        const bytes = new Uint8Array(response.data);
        if (!bytes.length) return "";
        let binary = "";
        const chunk = 0x8000;
        for (let i = 0; i < bytes.length; i += chunk) {
            binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
        }
        const mime = mimeType || String(response.headers?.["content-type"] || "").split(";")[0].trim() || "image/png";
        return `data:${mime};base64,${btoa(binary)}`;
    } catch (error) {
        console.warn("[gemini] fileUri download failed, keeping keyed URL", uri, error);
        return uri.includes("key=") ? uri : `${uri}${uri.includes("?") ? "&" : "?"}key=${encodeURIComponent(config.apiKey || "")}`;
    }
}


/** WorkBuddy local file-queue ImageGen — no API key; requires Vite + WorkBuddy worker on this machine. */
async function requestMioraImages(
    config: AiConfig,
    prompt: string,
    references: ReferenceImage[],
    options?: RequestOptions,
): Promise<GeneratedImageResult[]> {
    const { files } = await runMioraGeneration({
        type: "image",
        prompt,
        references,
        size: config.size,
        vquality: config.vquality || config.quality,
        signal: options?.signal,
    });
    const images: GeneratedImageResult[] = [];
    for (const url of files) {
        if (!/\.(png|jpe?g|webp|gif)(\?|$)/i.test(url) && !url.includes("/api/miora/media")) continue;
        const dataUrl = await mediaUrlToDataUrl(url, options?.signal);
        if (dataUrl.startsWith("data:image/")) images.push({ id: nanoid(), dataUrl });
    }
    if (!images.length) {
        // Fallback: treat first file as image even without extension hint.
        const dataUrl = await mediaUrlToDataUrl(files[0], options?.signal);
        if (dataUrl.startsWith("data:image/")) images.push({ id: nanoid(), dataUrl });
    }
    if (!images.length) throw new Error("WorkBuddy 未返回可用图片");
    return images;
}

// ════════════════════════════════════════════════════════════════════════════════════════
// 聚算 Hub（`*.jusuanhub.com`）图片链路：qwen-image-2.1
// ════════════════════════════════════════════════════════════════════════════════════════

/**
 * 这一家**不是 OpenAI 形状**，三个地方和通用路径对不上，硬走 `/images/generations` + 通用解析必挂：
 *
 *  ① 提交返回 `{ jobId, status:"queued" }` —— 不是 `{ data:[{url}] }`，也不是 `id`，
 *     所以 `collectImageList` 找不到图、`isAsyncImageTask` 认不出任务 → 报「没有返回图片」。
 *  ② 查询是 `GET /v1/jobs/{jobId}` —— 通用轮询只试 `/images/generations/{id}`、`/images/edits/{id}`、
 *     `/tasks/{id}`，三个都 404。
 *  ③ 结果在 `outputs[].contentUrl`，而且**下载也要带 Bearer**：直接丢给 `<img>` 是 401，
 *     必须自己取回二进制再转 dataURL（`fetchJusuanhubImageDataUrl`）。
 *
 * 参数口径（画幅白名单、参考图字段名）见 `jusuanhub-media.ts` 的注释，别在这里重复判断。
 */
const JUSUANHUB_IMAGE_POLL_TIMEOUT_MS = 6 * 60 * 1000;
const JUSUANHUB_POLL_DEFAULT_MS = 2_500;

function delayJusuanhub(ms: number, signal?: AbortSignal) {
    return new Promise<void>((resolve, reject) => {
        if (signal?.aborted) {
            reject(new DOMException("Aborted", "AbortError"));
            return;
        }
        const timer = setTimeout(() => {
            signal?.removeEventListener("abort", onAbort);
            resolve();
        }, Math.max(0, ms));
        function onAbort() {
            clearTimeout(timer);
            reject(new DOMException("Aborted", "AbortError"));
        }
        signal?.addEventListener("abort", onAbort, { once: true });
    });
}

function blobToDataUrlViaReader(blob: Blob): Promise<string> {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ""));
        reader.onerror = () => reject(reader.error || new Error("read blob failed"));
        reader.readAsDataURL(blob);
    });
}

function newJusuanhubIdempotencyKey() {
    try {
        if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
    } catch {
        // 非安全上下文没有 randomUUID，退回时间戳 + 随机串。
    }
    return `jsh-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * 参考图 → 上游要的 URL：公网 https 地址优先，本地图**必须先换成公网链接**。
 *
 * 🔴 **绝不能发 `data:` URL**（2026-11-12 实测）：这家 nginx 对请求体里的 `data:image` 直接
 * 返回 `403 <h1>403 Forbidden</h1> nginx`（1×1 的 data URL 也一样），看着像权限错误其实是被拦。
 * 字段说明里写着「支持 data:image URL」，但实测不通 —— 以实测为准。
 * 门户也没有素材上传接口（`POST /v1/assets/input` → `Asset upload is not available on this portal`），
 * 所以本地图只能走临时图床换 https 地址。
 */
async function collectJusuanhubReferenceUrls(references: ReferenceImage[], limit: number, signal?: AbortSignal): Promise<string[]> {
    const urls: string[] = [];
    let uploadFailed = false;
    for (const image of references.slice(0, limit)) {
        const remote = [image.url, image.dataUrl]
            .map((value) => String(value || "").trim())
            .find((value) => isPublicHttpUrl(value) && !/^blob:/i.test(value));
        if (remote) {
            urls.push(remote);
            continue;
        }
        try {
            const dataUrl = await imageToDataUrl(image);
            if (!dataUrl?.startsWith("data:image/")) continue;
            const compressed = await compressReferenceDataUrl(dataUrl, Math.max(1, references.length));
            urls.push(await uploadTemporaryPublicImageFromDataUrl(compressed, signal));
        } catch {
            uploadFailed = true;
        }
    }
    // 有参考图却一张都没换成公网地址：宁可直接报错，也别悄悄生成一张忽略参考的图。
    if (references.length > 0 && urls.length === 0 && uploadFailed) throw new Error(apiText("tempImageHostUnavailable"));
    return urls;
}

/** 提交一个 job；个别 publication 会同步返回 outputs，这里一并吃掉。 */
async function submitJusuanhubImageJob(config: AiConfig, body: unknown, options?: RequestOptions) {
    // 🔴 Idempotency-Key 只生成一次，放在重试环/换 Key 环外面：重发必须是「同一次提交」。
    // 每个账户的幂等空间独立，换 Key 复用同一个 key 不会串单，反而能挡住重复建单。
    const idempotencyKey = newJusuanhubIdempotencyKey();
    const keys = orderJusuanhubApiKeys([...(Array.isArray(config.apiKeys) ? config.apiKeys : []), config.apiKey || ""].filter(Boolean));
    // 多 Key：随机顺序逐个试，401/402/403/429 就换下一个账户（429 是账户队列满，换 Key 最值钱）。
    let usedKey = keys[0] || config.apiKey;
    const response = await runWithJusuanhubKeyFailover(
        keys,
        (apiKey) => {
            usedKey = apiKey;
            // 🔴 billingProxy 哨兵必须落回空串：真 Bearer 由服务端代理注入（emptyAuthHeader 只认空 Bearer），
            //    假 Key 会让服务端以为「用户自己带了 Key」而不替换，上游直接 401。
            const headerKey = apiKey === JUSUANHUB_BILLING_PROXY_SENTINEL ? "" : apiKey;
            return axios.post<unknown>(aiApiUrl(config, "/images/generations"), body, {
                headers: { ...aiHeaders({ ...config, apiKey: headerKey }, "application/json"), "Idempotency-Key": idempotencyKey },
                signal: options?.signal,
                timeout: IMAGE_REQUEST_TIMEOUT_MS,
            });
        },
        // 图片 job 排队很快；多 Key 时每个只试一次、不等待，全排满再回到第一个等 30 秒。
        // 单 Key 没得换，仍按旧的 4 次 / 30 秒预算（`singleKey`）。jitter 按 /docs/video 错误表口径。
        // 🔴 billingProxyKeys：计费模式普通用户本地 Key 恒空，真 Key 由服务端代理注入
        //    （2026-12-21 报障「Jusuanhub hub: no API key configured」—— 请求根本没发出去）。
        { signal: options?.signal, jitter: true, billingProxyKeys: shouldForceBillingProxy(), singleKey: { maxAttempts: 4, deadlineMs: 30_000 }, finalRetry: { maxAttempts: 4, deadlineMs: 30_000 } },
    );
    const urls = readJusuanhubOutputUrls(response.data);
    const jobId = readJusuanhubJobId(response.data);
    if (!jobId && !urls.length) {
        // 把顶层字段带出去：这一家偶尔会换壳（`{ task:{...} }`），有字段名就能一次定位。
        const topLevelFields = response.data && typeof response.data === "object" ? Object.keys(response.data as Record<string, unknown>) : [];
        throw new Error(apiText("unknownImageResponse", { fields: topLevelFields.join(", ") || "（空）" }));
    }
    // 带上用了哪把 Key：轮询 / 取字节必须用同一个账户，否则 404。
    return { jobId, urls, apiKey: usedKey };
}

async function waitJusuanhubJob(config: AiConfig, jobId: string, options?: RequestOptions): Promise<string[]> {
    const deadline = Date.now() + JUSUANHUB_IMAGE_POLL_TIMEOUT_MS;
    while (Date.now() < deadline) {
        if (options?.signal?.aborted) throw new DOMException("Aborted", "AbortError");
        // 轮询也会被限流（连续查同一个 job 触发账户级速率限制）。这里必须重试：
        // 429 不代表 job 失败，直接抛等于把一张已经画好的图扔掉。
        const response = await runWithJusuanhubRetry(
            () =>
                axios.get<unknown>(aiApiUrl(config, `/jobs/${encodeURIComponent(jobId)}`), {
                    headers: aiHeaders(config),
                    signal: options?.signal,
                    timeout: IMAGE_REQUEST_TIMEOUT_MS,
                }),
            { signal: options?.signal, maxAttempts: 3 },
        );
        const state = readJusuanhubJobState(response.data);
        if (state.status === "succeeded") return state.urls;
        if (state.status === "failed") throw new Error(state.error);
        await delayJusuanhub(state.retryAfterSeconds ? state.retryAfterSeconds * 1000 : JUSUANHUB_POLL_DEFAULT_MS, options?.signal);
    }
    throw new Error(apiText("imageTimeout"));
}

/**
 * 取回 `outputs[].contentUrl` 的字节。**必须带 Bearer**，这是这一家最容易漏的一条：
 * 拿到的 URL 不是公开直链，`<img src>` / `fetch(url)` 都会 401。
 *
 * 🔴 而且**不能先试直连**：`/v1/assets/{id}/content` 不回 `Access-Control-Allow-Origin`，
 * 带 `Authorization` 的请求会先发 preflight 然后被浏览器的 CORS 拦住（
 * `No 'Access-Control-Allow-Origin' header`）；不带 `Authorization` 又是 401。
 * 所以默认就走同源代理，并把 Bearer 交给代理转发
 * （`functions/_lib/proxy.js` 除黑名单外原样转发请求头，已实测 200 + 4.5MB PNG）。
 */
async function fetchJusuanhubImageDataUrl(config: AiConfig, url: string, options?: RequestOptions): Promise<string> {
    const absolute = /^https?:\/\//i.test(url) ? url : buildApiUrl(config.baseUrl, url);
    const proxied = forceProxyMediaUrl(absolute);
    const targets = proxied ? [proxied, absolute] : [absolute];
    for (const target of targets) {
        try {
            // 取字节同样可能撞 429（同一账户额度），别把它当成「这条目标不通」直接跳下一条。
            const response = await runWithJusuanhubRetry(
                () =>
                    axios.get<Blob>(target, {
                        headers: aiHeaders(config),
                        responseType: "blob",
                        signal: options?.signal,
                        timeout: IMAGE_REQUEST_TIMEOUT_MS,
                    }),
                { signal: options?.signal, maxAttempts: 3 },
            );
            return await blobToDataUrlViaReader(response.data);
        } catch (error) {
            if (axios.isCancel(error) || options?.signal?.aborted) throw error;
            // 换下一条再试（代理不通 → 直连；直连被 CORS 拦 → 报错）。
        }
    }
    throw new Error(apiText("imageDownloadFailed"));
}

/**
 * 整条链路：提交（可并发 n 个独立 job）→ 轮询 → 带 Bearer 取字节 → dataURL。
 *
 * 为什么 n 个独立 job 而不是上游的 `n` 字段：`n>1` 时它返回的是 `batch.jobs[]`，
 * 一条新形状就多一处解析；这里 n 最多 4，并发发 4 个单图 job，形状永远只有一个。
 */
const jusuanhubImageQueues = new Map<string, Promise<void>>();

function jusuanhubImageQueueKey(config: AiConfig): string {
    const baseUrl = String(config.baseUrl || "").trim().replace(/\/+$/, "").toLowerCase();
    const keys = Array.from(new Set((config.apiKeys?.length ? config.apiKeys : [config.apiKey]).map((key) => String(key || "").trim()).filter(Boolean))).sort();
    const accountScope = shouldForceBillingProxy() ? `billing-proxy:${config.channelId || "default"}` : keys.join("|");
    return `${baseUrl}::${accountScope}`;
}

async function requestJusuanhubImages(
    config: AiConfig,
    prompt: string,
    references: ReferenceImage[],
    count: number,
    options?: RequestOptions,
): Promise<GeneratedImageResult[]> {
    const queueKey = jusuanhubImageQueueKey(config);
    const previous = jusuanhubImageQueues.get(queueKey) || Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
        release = resolve;
    });
    jusuanhubImageQueues.set(queueKey, current);
    await previous;
    try {
        if (options?.signal?.aborted) throw new DOMException("Aborted", "AbortError");
        const model = (config.model || config.imageModel).trim();
        const imageUrls = await collectJusuanhubReferenceUrls(references, 10, options?.signal);
        const body = buildJusuanhubImageRequestBody({
            model,
            prompt: withSystemPrompt(config, prompt),
            size: config.size,
            quality: config.quality,
            imageUrls,
        });
        const total = Math.max(1, Math.min(4, Math.floor(Number(count) || 1)));
        const results: GeneratedImageResult[] = [];
        // 聚算额度按账号统计未完成 job。串行完成上一张后再提交下一张，避免 limit=1 账号被并发建单打满。
        for (let index = 0; index < total; index += 1) {
            if (options?.signal?.aborted) throw new DOMException("Aborted", "AbortError");
            const item = await submitJusuanhubImageJob(config, body, options);
            if (item.jobId) options?.onTaskCreated?.({ id: item.jobId });
            // 🔴 每个 job 可能落在不同账户上（多 Key 随机）：轮询 / 取字节必须用它自己那把 Key。
            const jobConfig = item.apiKey && item.apiKey !== config.apiKey ? { ...config, apiKey: item.apiKey } : config;
            const outputUrls = item.urls.length ? item.urls : await waitJusuanhubJob(jobConfig, item.jobId, options);
            for (const url of outputUrls) {
                results.push({ id: nanoid(), dataUrl: await fetchJusuanhubImageDataUrl(jobConfig, url, options) });
            }
        }
        return results;
    } finally {
        release();
        if (jusuanhubImageQueues.get(queueKey) === current) jusuanhubImageQueues.delete(queueKey);
    }
}

export async function requestGeneration(config: AiConfig, prompt: string, options?: RequestOptions): Promise<GeneratedImageResult[]> {
    // 今日额度已用完的模型：提交前就拦住（省一次白跑，也不必让上游再拒一遍）。
    // 计费要带渠道（同名模型不同渠道单价不同），所以传完整的 `渠道ID::模型名`。
    const billedConfig = applyAdminImageParams(config);
    const model = billedConfig.model || billedConfig.imageModel;
    const units = Math.max(1, Math.min(15, Math.floor(Math.abs(Number(billedConfig.count)) || 1)));
    return withChargedGeneration(model, "image", units, (jobId) => {
        const requestConfig = jobId ? { ...billedConfig, billingJobId: jobId } : billedConfig;
        return withModelQuotaGuard(requestConfig, requestConfig.model || requestConfig.imageModel, () => requestGenerationInner(requestConfig, prompt, options));
    }, { resolution: imageChargeResolution(billedConfig) });
}

async function requestGenerationInner(config: AiConfig, prompt: string, options?: RequestOptions): Promise<GeneratedImageResult[]> {
    const requestConfig = resolveImageRequestConfig(config);
    const n = Math.max(1, Math.min(15, Math.floor(Math.abs(Number(config.count)) || 1)));
    const script = resolveModelScript(config, config.model || config.imageModel);
    if (isMioraQueueBaseUrl(requestConfig.baseUrl)) {
        try {
            return await requestMioraImages(requestConfig, withSystemPrompt(requestConfig, prompt), [], options);
        } catch (error) {
            throw new Error(normalizeImageApiErrorMessage(readAxiosError(error, apiText("requestFailed")), requestConfig.model));
        }
    }
    if (runningHubOrigin(requestConfig.baseUrl)) {
        const workflowId = runningHubWorkflowId(config, config.model || config.imageModel, requestConfig, script);
        if (!workflowId) throw new Error(apiText("runningHubWorkflowFetchFailed", { model: requestConfig.model || "空" }));
        try {
            return await requestRunningHubImages({ ...requestConfig, model: workflowId }, withSystemPrompt(requestConfig, prompt), [], script, options);
        } catch (error) {
            throw new Error(normalizeImageApiErrorMessage(readAxiosError(error, apiText("requestFailed")), requestConfig.model));
        }
    }
    if (shouldUseNativeComfyUi(requestConfig.baseUrl, requestConfig.model, script) || parseComfyApiWorkflow(script)) {
        try {
            return await requestNativeComfyUiImages(requestConfig, withSystemPrompt(requestConfig, prompt), [], options);
        } catch (error) {
            throw new Error(normalizeImageApiErrorMessage(readAxiosError(error, apiText("requestFailed")), requestConfig.model));
        }
    }
    // 聚算 Hub（`*.jusuanhub.com`）：提交 → /v1/jobs/{id} → 带 Bearer 取 outputs[].contentUrl。
    // 通用 JSON 路径会把 `{ jobId }` 当成空结果，所以必须在它前面分流。
    // 用户显式给模型挂了脚本时让给脚本（脚本优先级更高，跟其它 provider 一致）。
    if (!script && isJusuanhubMediaBaseUrl(requestConfig.baseUrl)) {
        try {
            // 多 Key：提交时随机顺序逐个试，失败换下一个（见 submitJusuanhubImageJob）。
            return await requestJusuanhubImages(requestConfig, prompt, [], n, options);
        } catch (error) {
            const upstreamHint = describeJusuanhubUpstreamError(error);
            if (upstreamHint) {
                const message = appendJusuanhubKeyFailoverSummary(error, upstreamHint);
                throw new Error(normalizeImageApiErrorMessage(message, requestConfig.model));
            }
            throw new Error(normalizeImageApiErrorMessage(readAxiosError(error, apiText("requestFailed")), requestConfig.model));
        }
    }
    if (script) {
        const quality = normalizeQuality(config.quality);
        const requestSize = isGptImageModel(requestConfig.model) ? resolveGptImageRequestSize(requestConfig.model, quality, config.size) : resolveRequestSize(quality, config.size, requestConfig.model);
        const background = normalizeBackground(config.background);
        try {
            const result = await runModelPlugin({
                capability: "image",
                script,
                config: requestConfig,
                prompt: withSystemPrompt(requestConfig, prompt),
                images: [],
                params: { size: requestSize, quality, count: n, ...(background ? { background } : {}) },
                signal: options?.signal,
            });
            return normalizePluginImages(result).map((dataUrl) => ({ id: nanoid(), dataUrl }));
        } catch (error) {
            throw new Error(normalizeImageApiErrorMessage(readAxiosError(error, apiText("requestFailed")), requestConfig.model));
        }
    }
    if (requestConfig.apiFormat === "gemini") {
        try {
            return await requestGeminiImages(requestConfig, prompt, [], n, options);
        } catch (error) {
            throw new Error(normalizeImageApiErrorMessage(readAxiosError(error, apiText("requestFailed")), requestConfig.model));
        }
    }
    // APIMart Nano-Banana family (nano-banana-2 / -2-ext / -2-lite / -2-lite-ext): async task on
    // /images/generations. Their names carry no "gemini" token, so the generic Gemini predicate
    // never matches them — route the whole family here.
    if (isApimartBaseUrl(requestConfig.baseUrl) && isApimartNanoBananaModel(requestConfig.model)) {
        try {
            return await requestApimartNanoBanana(requestConfig, prompt, [], options);
        } catch (error) {
            throw new Error(normalizeImageApiErrorMessage(readAxiosError(error, apiText("requestFailed")), requestConfig.model));
        }
    }
    // ToAPIs GPT-Image-2.5 text-to-image uses the same async /images/generations task with
    // aspect-ratio size + metadata.resolution (base64 / pixel-size params are rejected).
    if (isToapisBaseUrl(requestConfig.baseUrl) && isToapisGptImage25Model(requestConfig.model)) {
        try {
            return await requestToapisGptImage25(requestConfig, prompt, [], n, options);
        } catch (error) {
            throw new Error(normalizeImageApiErrorMessage(readAxiosError(error, apiText("requestFailed")), requestConfig.model));
        }
    }
    // ToAPIs bare gpt-image-2: async task with ratio `size` + top-level `resolution` (1k/2k/4k).
    // The generic path would send pixel WxH → 400 「参数 size 的值不受支持」.
    if (isToapisBaseUrl(requestConfig.baseUrl) && isToapisGptImage2Model(requestConfig.model)) {
        try {
            return await requestToapisGptImage2(requestConfig, prompt, [], n, options);
        } catch (error) {
            throw new Error(normalizeImageApiErrorMessage(readAxiosError(error, apiText("requestFailed")), requestConfig.model));
        }
    }
    // 通联平台（*.apipath.top）：图片分类全是异步任务，站点 CDN 对同步响应有 120 秒读取超时 ——
    // gpt-image 家族走通用同步路径必挂（图已生成、费用照扣，前台拿到 CDN 超时错误页）。
    // 提交拿 task_no 后由异步链接管（/v1/tasks/{task_no} 轮询）。
    if (isApipathApiBaseUrl(requestConfig.baseUrl) && isGptImageModel(requestConfig.model)) {
        try {
            return await requestApipathGptImage(requestConfig, prompt, [], n, options);
        } catch (error) {
            throw new Error(normalizeImageApiErrorMessage(readAxiosError(error, apiText("requestFailed")), requestConfig.model));
        }
    }
    // Midjourney relays (Seedance / APIMart): POST /v1/midjourney/generations
    if (isMidjourneyModel(requestConfig.model)) {
        try {
            return await requestMidjourneyGeneration(requestConfig, prompt, [], options);
        } catch (error) {
            throw new Error(normalizeImageApiErrorMessage(readAxiosError(error, apiText("requestFailed")), requestConfig.model));
        }
    }
    // Seedance.nz image API is /v1/image/generations (singular), not OpenAI /images/generations.
    if (isSeedanceNzBaseUrl(requestConfig.baseUrl)) {
        try {
            return await requestSeedanceNzImage(requestConfig, prompt, [], options);
        } catch (error) {
            throw new Error(normalizeImageApiErrorMessage(readAxiosError(error, apiText("requestFailed")), requestConfig.model));
        }
    }
    // manju.my：同步 /v1/images/generations。通用 gpt-image 路径会带 output_format，并把参考图送到 /images/edits。
    if (isManjuMyBaseUrl(requestConfig.baseUrl)) {
        try {
            return await requestManjuImage(requestConfig, prompt, [], n, options);
        } catch (error) {
            throw new Error(normalizeImageApiErrorMessage(readAxiosError(error, apiText("requestFailed")), requestConfig.model));
        }
    }
    const imageParams = resolveOpenAiImageParams(requestConfig, n);
    try {
        const body = {
            model: requestConfig.model,
            prompt: withSystemPrompt(requestConfig, prompt),
            ...imageParams,
        };
        // APIMart 走 `postApimartImageJson`：撞上「模型没配价格」时自动换等价别名重提一次
        // （gpt-image-2 ⇄ gpt-image-2-ext，提交阶段被拒、不产生费用）。
        const response = isApimartBaseUrl(requestConfig.baseUrl)
            ? await postApimartImageJson<ImageApiResponse>(requestConfig, "/images/generations", body, options)
            : await postImageJson<ImageApiResponse>(requestConfig, "/images/generations", body, options);
        const images = await resolveImageApiResponse(requestConfig, response.data, options);
        return images;
    } catch (error) {
        const message = readAxiosError(error, apiText("requestFailed"));
        // 中转 503（渠道全部失败 / 该站只在 chat 端点暴露这个图模型）：改走 /chat/completions 再试一跳。
        // gpt-image 家族在 chat 端点大多能出图（返回 markdown 或 data:image），比让用户死盯「服务繁忙」有用。
        if (isGptImageModel(requestConfig.model) && isImageChannelUnavailable(error, message)) {
            try {
                return await requestChatCompletionsImages(requestConfig, prompt, [], options);
            } catch (fallbackError) {
                const fallbackMessage = readAxiosError(fallbackError, message);
                throw new Error(
                    normalizeImageApiErrorMessage(fallbackMessage === apiText("requestFailed") ? message : fallbackMessage, requestConfig.model),
                );
            }
        }
        // New API OpenAI image route often only accepts Imagen — retry Gemini models via generateContent.
        if (isGeminiNativeImageModel(requestConfig.model) && isImagenOnlyEndpointError(message)) {
            try {
                return await requestGeminiImages({ ...requestConfig, apiFormat: "gemini" }, prompt, [], n, options);
            } catch (fallbackError) {
                throw new Error(normalizeImageApiErrorMessage(readAxiosError(fallbackError, message), requestConfig.model));
            }
        }
        if (isImageEditsEndpointMissing(error, message)) {
            try {
                return await requestChatCompletionsImages(requestConfig, prompt, [], options);
            } catch (fallbackError) {
                const chatMessage = readAxiosError(fallbackError, message);
                throw new Error(normalizeImageApiErrorMessage(chatMessage === apiText("requestFailed") ? message : chatMessage, requestConfig.model));
            }
        }
        throw new Error(normalizeImageApiErrorMessage(message, requestConfig.model));
    }
}

export async function requestEdit(config: AiConfig, prompt: string, references: ReferenceImage[], mask?: ReferenceImage, options?: RequestOptions): Promise<GeneratedImageResult[]> {
    // 计费要带渠道（同名模型不同渠道单价不同），所以传完整的 `渠道ID::模型名`。
    const billedConfig = applyAdminImageParams(config);
    const model = billedConfig.model || billedConfig.imageModel;
    const units = Math.max(1, Math.min(15, Math.floor(Math.abs(Number(billedConfig.count)) || 1)));
    return withChargedGeneration(model, "image", units, (jobId) => {
        const requestConfig = jobId ? { ...billedConfig, billingJobId: jobId } : billedConfig;
        return withModelQuotaGuard(requestConfig, requestConfig.model || requestConfig.imageModel, () => requestEditInner(requestConfig, prompt, references, mask, options));
    }, { resolution: imageChargeResolution(billedConfig) });
}

async function requestEditInner(config: AiConfig, prompt: string, references: ReferenceImage[], mask?: ReferenceImage, options?: RequestOptions): Promise<GeneratedImageResult[]> {
    const requestConfig = resolveImageRequestConfig(config);
    const n = Math.max(1, Math.min(15, Math.floor(Math.abs(Number(config.count)) || 1)));
    const requestPrompt = buildImageReferencePromptText(prompt, references);
    const script = resolveModelScript(config, config.model || config.imageModel);
    if (isMioraQueueBaseUrl(requestConfig.baseUrl)) {
        try {
            return await requestMioraImages(requestConfig, withSystemPrompt(requestConfig, requestPrompt), references, options);
        } catch (error) {
            throw new Error(normalizeImageApiErrorMessage(readAxiosError(error, apiText("requestFailed")), requestConfig.model));
        }
    }
    if (runningHubOrigin(requestConfig.baseUrl)) {
        const workflowId = runningHubWorkflowId(config, config.model || config.imageModel, requestConfig, script);
        if (!workflowId) throw new Error(apiText("runningHubWorkflowFetchFailed", { model: requestConfig.model || "空" }));
        const refs = await Promise.all(references.map((image) => prepareReferenceDataUrl(image, Math.max(1, references.length))));
        try {
            return await requestRunningHubImages({ ...requestConfig, model: workflowId }, withSystemPrompt(requestConfig, requestPrompt), refs, script, options);
        } catch (error) {
            throw new Error(normalizeImageApiErrorMessage(readAxiosError(error, apiText("requestFailed")), requestConfig.model));
        }
    }
    if (shouldUseNativeComfyUi(requestConfig.baseUrl, requestConfig.model, script) || parseComfyApiWorkflow(script)) {
        const refs = await Promise.all(references.map((image) => prepareReferenceDataUrl(image, Math.max(1, references.length))));
        try {
            return await requestNativeComfyUiImages(requestConfig, withSystemPrompt(requestConfig, requestPrompt), refs, options);
        } catch (error) {
            throw new Error(normalizeImageApiErrorMessage(readAxiosError(error, apiText("requestFailed")), requestConfig.model));
        }
    }
    // 聚算 Hub（qwen-image-2.1）图生图：参考图走 `input_image_urls`，同一条异步 job 链路。
    // 上游没有 mask 概念，带 mask 时直接说清楚，别静默忽略用户的蒙版。
    if (!script && isJusuanhubMediaBaseUrl(requestConfig.baseUrl)) {
        if (mask) throw new Error(apiText("geminiMaskUnsupported"));
        try {
            // 同上：提交时按随机顺序换 Key，轮询/取字节跟随实际提交的那个账户。
            return await requestJusuanhubImages(requestConfig, requestPrompt, references, n, options);
        } catch (error) {
            const upstreamHint = describeJusuanhubUpstreamError(error);
            if (upstreamHint) {
                const message = appendJusuanhubKeyFailoverSummary(error, upstreamHint);
                throw new Error(normalizeImageApiErrorMessage(message, requestConfig.model));
            }
            throw new Error(normalizeImageApiErrorMessage(readAxiosError(error, apiText("requestFailed")), requestConfig.model));
        }
    }
    if (script) {
        const quality = normalizeQuality(config.quality);
        const requestSize = isGptImageModel(requestConfig.model) ? resolveGptImageRequestSize(requestConfig.model, quality, config.size) : resolveRequestSize(quality, config.size, requestConfig.model);
        const background = normalizeBackground(config.background);
        const refs = await Promise.all(references.map((image) => prepareReferenceDataUrl(image, Math.max(1, references.length))));
        try {
            const result = await runModelPlugin({
                capability: "image",
                script,
                config: requestConfig,
                prompt: withSystemPrompt(requestConfig, requestPrompt),
                images: refs,
                params: { size: requestSize, quality, count: n, ...(background ? { background } : {}) },
                signal: options?.signal,
            });
            return normalizePluginImages(result).map((dataUrl) => ({ id: nanoid(), dataUrl }));
        } catch (error) {
            throw new Error(normalizeImageApiErrorMessage(readAxiosError(error, apiText("requestFailed")), requestConfig.model));
        }
    }
    if (requestConfig.apiFormat === "gemini") {
        if (mask) throw new Error(apiText("geminiMaskUnsupported"));
        try {
            return await requestGeminiImages(requestConfig, requestPrompt, references, n, options);
        } catch (error) {
            throw new Error(normalizeImageApiErrorMessage(readAxiosError(error, apiText("requestFailed")), requestConfig.model));
        }
    }

    // APIMart Nano-Banana family (nano-banana-2 / -2-ext / -2-lite / -2-lite-ext): async task on
    // /images/generations with image_urls (string array). Never touch /images/edits or /chat/completions.
    if (isApimartBaseUrl(requestConfig.baseUrl) && isApimartNanoBananaModel(requestConfig.model) && !mask) {
        try {
            return await requestApimartNanoBanana(requestConfig, requestPrompt, references, options);
        } catch (error) {
            throw new Error(normalizeImageApiErrorMessage(readAxiosError(error, apiText("requestFailed")), requestConfig.model));
        }
    }

    // APIMart Seedream uses the same async /images/generations task (size aspect-ratio + top-level
    // resolution 2K/3K/4K + image_urls string array). The generic Volcengine branch below would send
    // Volcengine's WxH pixel `size` + base64 `image`, which APIMart rejects.
    if (isApimartBaseUrl(requestConfig.baseUrl) && isSeedreamModel(requestConfig.model) && !mask) {
        try {
            return await requestApimartGptImage(requestConfig, requestPrompt, references, n, options);
        } catch (error) {
            throw new Error(normalizeImageApiErrorMessage(readAxiosError(error, apiText("requestFailed")), requestConfig.model));
        }
    }

    if (isMidjourneyModel(requestConfig.model)) {
        if (mask) throw new Error(apiText("geminiMaskUnsupported"));
        try {
            return await requestMidjourneyGeneration(requestConfig, requestPrompt, references, options);
        } catch (error) {
            throw new Error(normalizeImageApiErrorMessage(readAxiosError(error, apiText("requestFailed")), requestConfig.model));
        }
    }

    if (isSeedanceNzBaseUrl(requestConfig.baseUrl)) {
        if (mask) throw new Error(apiText("geminiMaskUnsupported"));
        // A -t2i model ignores reference images by design — fail fast with the i2i sibling name
        // instead of silently returning a generation that never looked at the user's image.
        if (references.length && isTextToImageOnlySeedanceModel(requestConfig.model)) {
            throw new Error(
                apiText("t2iModelIgnoresReferences", { model: requestConfig.model, suggestion: suggestImageToImageModelName(requestConfig.model) }),
            );
        }
        try {
            return await requestSeedanceNzImage(requestConfig, requestPrompt, references, options);
        } catch (error) {
            throw new Error(normalizeImageApiErrorMessage(readAxiosError(error, apiText("requestFailed")), requestConfig.model));
        }
    }

    // ToAPIs / similar relays: Gemini flash-image refs must be public URLs on /images/generations.
    // New API (hfsyapi etc.) often lacks /v1/uploads/images — fall back to multipart /images/edits,
    // then to native Gemini generateContent when the OpenAI image route only accepts Imagen.
    // APIMart GPT-Image-2.5 (flare/sunburst) rejects multipart /images/edits with 400 — refs go
    // as public `image_urls` on the async JSON /images/generations task instead.
    if (isApimartBaseUrl(requestConfig.baseUrl) && isApimartGptImage25Model(requestConfig.model) && !mask) {
        try {
            return await requestApimartGptImage(requestConfig, requestPrompt, references, n, options);
        } catch (error) {
            throw new Error(normalizeImageApiErrorMessage(readAxiosError(error, apiText("requestFailed")), requestConfig.model));
        }
    }
    // APIMart GPT-Image-2（`gpt-image-2` / 别名 `gpt-image-2-ext`）：图生图同样是异步 JSON 任务 +
    // `image_urls`（最多 15 张），不走 multipart /images/edits —— 那条路 APIMart 会忽略 `image`
    // 字段（用户花了钱却拿到一张没参考过原图的图）或直接 400。
    if (isApimartBaseUrl(requestConfig.baseUrl) && isApimartGptImage2Model(requestConfig.model) && !mask) {
        try {
            return await requestApimartGptImage(requestConfig, requestPrompt, references, n, options);
        } catch (error) {
            throw new Error(normalizeImageApiErrorMessage(readAxiosError(error, apiText("requestFailed")), requestConfig.model));
        }
    }
    // ToAPIs GPT-Image-2.5: same async /images/generations task, but `image_urls` is an array of
    // { url } objects (not plain strings) and resolution lives in metadata — base64 is rejected.
    if (isToapisBaseUrl(requestConfig.baseUrl) && isToapisGptImage25Model(requestConfig.model) && !mask) {
        try {
            return await requestToapisGptImage25(requestConfig, requestPrompt, references, n, options);
        } catch (error) {
            throw new Error(normalizeImageApiErrorMessage(readAxiosError(error, apiText("requestFailed")), requestConfig.model));
        }
    }
    // ToAPIs bare gpt-image-2 edit: async JSON task + plain-string `image_urls` (max 14).
    // Multipart /images/edits is not offered for this model, and inline base64 is rejected.
    if (isToapisBaseUrl(requestConfig.baseUrl) && isToapisGptImage2Model(requestConfig.model) && !mask) {
        try {
            return await requestToapisGptImage2(requestConfig, requestPrompt, references, n, options);
        } catch (error) {
            throw new Error(normalizeImageApiErrorMessage(readAxiosError(error, apiText("requestFailed")), requestConfig.model));
        }
    }
    // manju.my 图生图仍走同步 JSON /images/generations + reference_images。
    if (isManjuMyBaseUrl(requestConfig.baseUrl)) {
        if (mask) throw new Error(apiText("geminiMaskUnsupported"));
        try {
            return await requestManjuImage(requestConfig, requestPrompt, references, n, options);
        } catch (error) {
            throw new Error(normalizeImageApiErrorMessage(readAxiosError(error, apiText("requestFailed")), requestConfig.model));
        }
    }
    // 通联平台（*.apipath.top）：图生图同样走异步 JSON 任务 + 平台标准 `reference_images`
    // （公网 URL 字符串数组），没有 multipart /images/edits 分类。
    if (isApipathApiBaseUrl(requestConfig.baseUrl) && isGptImageModel(requestConfig.model)) {
        if (mask) throw new Error(apiText("geminiMaskUnsupported"));
        try {
            return await requestApipathGptImage(requestConfig, requestPrompt, references, n, options);
        } catch (error) {
            throw new Error(normalizeImageApiErrorMessage(readAxiosError(error, apiText("requestFailed")), requestConfig.model));
        }
    }
    if (usesImageUrlReferences(requestConfig.model) && references.length && !mask) {
        try {
            return await requestGeminiRelayImageToImage(requestConfig, requestPrompt, references, n, options);
        } catch (error) {
            const message = error instanceof Error ? error.message : apiText("requestFailed");
            if (isImagenOnlyEndpointError(message)) {
                try {
                    return await requestGeminiImages({ ...requestConfig, apiFormat: "gemini" }, requestPrompt, references, n, options);
                } catch (fallbackError) {
                    throw new Error(normalizeImageApiErrorMessage(readAxiosError(fallbackError, message), requestConfig.model));
                }
            }
            if (!isProviderUploadUnsupported(error)) {
                throw new Error(normalizeImageApiErrorMessage(message, requestConfig.model));
            }
        }
    }

    // hfsyapi seedream: img2img params are `reference_images` (public URLs) + size:"1K".
    // The generic Volcengine branch below would send base64 in `image`, which hfsyapi drops,
    // producing a random image that ignores the linked reference.
    if (usesHfsySeedreamImageApi(requestConfig) && !mask) {
        try {
            return await requestHfsySeedreamImage(requestConfig, requestPrompt, references, n, options);
        } catch (error) {
            throw new Error(normalizeImageApiErrorMessage(readAxiosError(error, apiText("requestFailed")), requestConfig.model));
        }
    }

    // Volcengine Ark / Seedream image-to-image uses JSON /images/generations + `image`, not multipart /images/edits.
    if (usesVolcengineImageApi(requestConfig) && !mask) {
        try {
            return await requestVolcengineImageGeneration(requestConfig, requestPrompt, references, n, options);
        } catch (error) {
            throw new Error(normalizeImageApiErrorMessage(readAxiosError(error, apiText("requestFailed")), requestConfig.model));
        }
    }

    const imageParams = resolveOpenAiImageParams(requestConfig, n);
    const formData = new FormData();
    formData.set("model", requestConfig.model);
    formData.set("prompt", withSystemPrompt(requestConfig, requestPrompt));
    for (const [key, value] of Object.entries(imageParams)) {
        if (value == null || typeof value === "object") continue;
        formData.set(key, String(value));
    }
    const refCount = Math.max(1, references.length + (mask ? 1 : 0));
    const files = await Promise.all(
        references.map(async (image) => dataUrlToFile({ ...image, dataUrl: await prepareReferenceDataUrl(image, refCount) })),
    );
    // APIMart (docs.apimart.ai) answers 400 on repeated bare "image" keys for multi-image
    // edits and expects OpenAI's `image[]` convention instead. Other relays keep the original
    // repeated "image" keys — do not change their behavior.
    const imageField = isApimartBaseUrl(requestConfig.baseUrl) && files.length > 1 ? "image[]" : "image";
    files.forEach((file) => formData.append(imageField, file));
    if (mask) {
        const maskDataUrl = await prepareReferenceDataUrl(mask, refCount, { preserveAlpha: true });
        formData.set("mask", dataUrlToFile({ ...mask, dataUrl: maskDataUrl }));
    }

    try {
        const response = await postImageForm<ImageApiResponse>(requestConfig, "/images/edits", formData, options);
        const images = await resolveImageApiResponse(requestConfig, response.data, options);
        return images;
    } catch (error) {
        const message = readAxiosError(error, apiText("requestFailed"));
        // 同上：/images/edits 撞 503 时改走 /chat/completions（参考图走 image_url）。带 mask 的请求
        // chat 端点没有对应字段，直接跳过这跳、保留原始错误。
        if (!mask && isGptImageModel(requestConfig.model) && isImageChannelUnavailable(error, message)) {
            try {
                return await requestChatCompletionsImages(requestConfig, requestPrompt, references, options);
            } catch (fallbackError) {
                const fallbackMessage = readAxiosError(fallbackError, message);
                throw new Error(
                    normalizeImageApiErrorMessage(fallbackMessage === apiText("requestFailed") ? message : fallbackMessage, requestConfig.model),
                );
            }
        }
        // 上游只接受固定尺寸（如 miora 的 hy-image-3.5-edit）：去掉 size 再试一次，让它按参考图自己定尺寸。
        // 这一步是白名单的兜底 —— 尺寸表万一又变，用户也不至于只看到一坨 502 JSON。
        if (!mask && isUnsupportedImageSizeError(message)) {
            const retryForm = new FormData();
            formData.forEach((value, key) => {
                if (key !== "size") retryForm.append(key, value);
            });
            try {
                const retryResponse = await postImageForm<ImageApiResponse>(requestConfig, "/images/edits", retryForm, options);
                return await resolveImageApiResponse(requestConfig, retryResponse.data, options);
            } catch (retryError) {
                throw new Error(normalizeImageApiErrorMessage(readAxiosError(retryError, message), requestConfig.model));
            }
        }
        if (isGeminiNativeImageModel(requestConfig.model) && isImagenOnlyEndpointError(message) && !mask) {
            try {
                return await requestGeminiImages({ ...requestConfig, apiFormat: "gemini" }, requestPrompt, references, n, options);
            } catch (fallbackError) {
                throw new Error(normalizeImageApiErrorMessage(readAxiosError(fallbackError, message), requestConfig.model));
            }
        }
        // Relays without /images/edits (e.g. some New API hosts): retry img2img via /images/generations + image[],
        // then /chat/completions when the Images API itself is not registered.
        if (!mask && references.length && isImageEditsEndpointMissing(error, message)) {
            // APIMart silently ignores the `image` field on /images/generations — the user pays
            // for a reference-free generation. Its gpt-image models accept refs on the chat
            // endpoint (image_url), so fall back there directly.
            if (isApimartBaseUrl(requestConfig.baseUrl)) {
                try {
                    return await requestChatCompletionsImages(requestConfig, requestPrompt, references, options);
                } catch (chatError) {
                    const chatMessage = readAxiosError(chatError, message);
                    throw new Error(normalizeImageApiErrorMessage(chatMessage === apiText("requestFailed") ? message : chatMessage, requestConfig.model));
                }
            }
            try {
                return await requestOpenAiCompatImageToImageViaGenerations(requestConfig, requestPrompt, references, n, options);
            } catch (fallbackError) {
                const fallbackMessage = readAxiosError(fallbackError, message);
                if (isImageEditsEndpointMissing(fallbackError, fallbackMessage)) {
                    try {
                        return await requestChatCompletionsImages(requestConfig, requestPrompt, references, options);
                    } catch (chatError) {
                        const chatMessage = readAxiosError(chatError, fallbackMessage);
                        throw new Error(normalizeImageApiErrorMessage(chatMessage === apiText("requestFailed") ? fallbackMessage : chatMessage, requestConfig.model));
                    }
                }
                throw new Error(normalizeImageApiErrorMessage(fallbackMessage, requestConfig.model));
            }
        }
        throw new Error(normalizeImageApiErrorMessage(message, requestConfig.model));
    }
}

/**
 * 这一轮是不是**正文为空**（上游 200 但 `content` 一个字符都没有）。
 *
 * `requestImageQuestion` 会把空正文兜成 `apiErrors.noContent`（「没有返回内容」）再返回，
 * 调用方拿到的是**一句正常的提示文案**而不是异常 —— 于是分镜表解析器会把它当成模型原文，
 * 报成「无法解析为分镜表结构」。用它把「模型没说话」和「模型说了但格式不对」分开：
 * 前者该重试 / 换模型，后者才该看格式（2026-11-12 第七套报障就是这个混淆）。
 */
export function isEmptyChatAnswer(text: string) {
    const value = String(text ?? "").trim();
    return !value || value === apiText("noContent");
}

export async function requestImageQuestion(config: AiConfig, messages: AiTextMessage[], onDelta: (text: string) => void, options?: ChatRequestOptions) {
    // 计费要带渠道（同名模型不同渠道单价不同），所以传完整的 `渠道ID::模型名`。
    const model = config.model || config.textModel;
    return withChargedChat(model, messages, () => requestImageQuestionInner(config, messages, onDelta, options));
}

async function requestImageQuestionInner(config: AiConfig, messages: AiTextMessage[], onDelta: (text: string) => void, options?: ChatRequestOptions) {
    // 所有文本通道统一剥英文步骤摘要（Gemini 中转 / Cursor Agent 都会在正文前塞 **Title** + 英文段）。
    const publishDelta = wrapOnDeltaStripAgentProgress(onDelta);
    const finalizeAnswer = (raw: string) => {
        const stripped = stripAgentProgressEnglish(raw).trim();
        if (stripped) {
            publishDelta(stripped);
            return stripped;
        }
        const rawTrim = String(raw || "").trim();
        // 剥空后：只有「不像进度摘要」的原文才回退，避免又把英文 **Title** 灌回气泡。
        if (rawTrim && !/^\s*\*\*[^*\n]+\*\*/.test(rawTrim)) {
            publishDelta(rawTrim);
            return rawTrim;
        }
        const empty = apiText("noContent");
        publishDelta(empty);
        return empty;
    };

    // Cursor Agent：走本机 Node 桥；画布技能经 SSE tool_call ↔ tool-result 回传浏览器执行。
    if (isCursorAgentModel(config.model || config.textModel)) {
        const answer = await requestCursorAgentChat(config, messages, publishDelta, {
            signal: options?.signal,
            cursorAgentId: options?.cursorAgentId,
            onCursorAgentId: options?.onCursorAgentId,
            tools: options?.tools,
            executeTool: options?.executeTool,
            onToolStart: options?.onToolStart,
            onToolEnd: options?.onToolEnd,
        });
        return finalizeAnswer(answer);
    }
    if (options?.tools?.length && options.executeTool) {
        const answer = await requestChatWithTools(config, messages, publishDelta, options);
        return finalizeAnswer(answer);
    }
    const requestConfig = resolveModelRequestConfig(config, config.model || config.textModel);
    const script = resolveModelScript(config, config.model || config.textModel);
    // A text model whose "script" is a ComfyUI API workflow JSON (e.g. U00 H3 prompt writer) is a
    // native ComfyUI *text* workflow, not a JS plugin body — the plugin template would choke on the
    // JSON. Route it to the native runner first. Only a graph that actually parses as a ComfyUI
    // workflow on a native ComfyUI channel takes this branch, so every other text model (plugin
    // scripts, OpenAI/Gemini chat) keeps its existing behaviour.
    const comfyWorkflow = script ? parseComfyApiWorkflow(script) : null;
    if (comfyWorkflow && shouldUseNativeComfyUi(requestConfig.baseUrl, requestConfig.model, script)) {
        try {
            const answer = await requestNativeComfyUiText(requestConfig, comfyWorkflow, messages, publishDelta, options);
            return finalizeAnswer(answer);
        } catch (error) {
            throw new Error(readAxiosError(error, apiText("requestFailed")));
        }
    }
    if (script) {
        try {
            const answer = await runModelPlugin<string>({
                capability: "text",
                script,
                config: requestConfig,
                messages: withSystemMessage(requestConfig, messages),
                signal: options?.signal,
                onDelta: publishDelta,
            });
            return finalizeAnswer(String(answer ?? ""));
        } catch (error) {
            throw new Error(readAxiosError(error, apiText("requestFailed")));
        }
    }
    try {
        const result = await requestChatTurn(requestConfig, withSystemMessage(requestConfig, messages), publishDelta, options);
        return finalizeAnswer(result.content || "");
    } catch (error) {
        throw new Error(readAxiosError(error, apiText("requestFailed")));
    }
}

/** Multi-round chat with function tools (skills). */
export async function requestChatWithTools(
    config: AiConfig,
    messages: AiTextMessage[],
    onDelta: (text: string) => void,
    options: ChatRequestOptions,
): Promise<string> {
    if (isCursorAgentModel(config.model || config.textModel)) {
        return requestCursorAgentChat(config, messages, onDelta, {
            signal: options.signal,
            cursorAgentId: options.cursorAgentId,
            onCursorAgentId: options.onCursorAgentId,
            tools: options.tools,
            executeTool: options.executeTool,
            onToolStart: options.onToolStart,
            onToolEnd: options.onToolEnd,
        });
    }
    const requestConfig = resolveModelRequestConfig(config, config.model || config.textModel);
    const tools = options.tools || [];
    const executeTool = options.executeTool;
    if (!tools.length || !executeTool) {
        return requestImageQuestion(config, messages, onDelta, {
            signal: options.signal,
            cursorAgentId: options.cursorAgentId,
            onCursorAgentId: options.onCursorAgentId,
        });
    }

    const script = resolveModelScript(config, config.model || config.textModel);
    if (script) {
        // Custom model scripts do not participate in the native tool loop.
        return requestImageQuestion(config, messages, onDelta, { signal: options.signal });
    }

    let turnMessages: ResponseInputMessage[] = withSystemMessage(requestConfig, messages);
    // 原来封顶 8 轮；agent 模式要「一次把整套技能跑完」，所以放宽到 24（单个 agent 自己再封 16）。
    const maxRounds = Math.max(1, Math.min(24, options.maxToolRounds ?? 6));
    let lastText = "";
    /** 本次请求里真正执行过的工具名（用于「活干完了但一句都不说」时兜底汇报）。 */
    const executedTools: string[] = [];

    /**
     * 模型（尤其走中转时）经常用工具把活干完、末轮却回一个空 content。
     * 此时直接抛「没有返回内容」等于把已经发生的画布改动藏起来，所以两级兜底：
     * ① 不带工具再要一句汇报（很多模型这一步就有话说了）；② 还是空，就按执行过的工具自己写一句。
     */
    const reportAfterTools = async () => {
        if (executedTools.length) {
            try {
                const nudge = await requestChatTurn(requestConfig, [...turnMessages, { role: "user", content: apiText("toolReportNudge") }], onDelta, {
                    signal: options.signal,
                });
                const nudgeText = (nudge.content || "").trim();
                if (nudgeText) return nudgeText;
            } catch {
                // 补一句汇报失败，不该把已经成功的工具执行整体变成报错
            }
            const summary = apiText("toolRunSummary", {
                count: executedTools.length,
                names: Array.from(new Set(executedTools)).join(", "),
            });
            onDelta(summary);
            return summary;
        }
        const answer = apiText("noContent");
        onDelta(answer);
        return answer;
    };

    for (let round = 0; round < maxRounds; round += 1) {
        let result: ToolResponseResult;
        try {
            result = await requestChatTurn(requestConfig, turnMessages, onDelta, {
                signal: options.signal,
                tools,
                toolChoice: options.toolChoice || "auto",
            });
        } catch (error) {
            /**
             * 工具已执行成功（例如已建节点并生图），但下一轮因思考模型未正确回传 reasoning 被 400。
             * 此时不应把整次对话打成失败——改为汇报已执行的工具结果。
             */
            if (executedTools.length && isReasoningPassbackError(error)) {
                console.warn("[chat] reasoning passback rejected after tools; returning tool summary", error);
                return await reportAfterTools();
            }
            throw error;
        }
        lastText = result.content || lastText;
        if (!result.toolCalls.length) {
            if (lastText.trim()) return lastText;
            return await reportAfterTools();
        }

        /**
         * 思考模型（DeepSeek thinking / 部分中转）要求：请求里带 tools 时，
         * 上一轮 assistant 的 reasoning 必须原样回传，否则 400。
         * 同轮多个 tool_calls 必须合成**一条** assistant（先挂齐 function_call，再挂 tool 结果），
         * 不能 call/tool 交错，否则第二条 assistant 会丢 reasoning。
         */
        const reasoningForRound = result.reasoningContent ?? "";
        const assistantContentForRound = result.content || null;
        const reasoningField = result.reasoningField;
        turnMessages = [
            ...turnMessages,
            ...result.toolCalls.map((call, callIndex) => ({
                type: "function_call" as const,
                call_id: call.id,
                name: call.function.name,
                arguments: call.function.arguments || "{}",
                ...(call.thoughtSignature ? { thoughtSignature: call.thoughtSignature } : {}),
                ...(callIndex === 0
                    ? {
                          reasoningContent: reasoningForRound,
                          reasoningField,
                          assistantContent: assistantContentForRound,
                      }
                    : {}),
            })),
        ];
        /**
         * 同轮多个 tool_calls **并行**执行：否则 create_image_node 会一张等生成完再跑下一张。
         * 创建节点本身是同步的，会在各自第一个 await（生图）之前顺序跑完，不会丢节点。
         */
        const toolOutputs = await Promise.all(
            result.toolCalls.map(async (call) => {
                options.onToolStart?.(call.function.name, call.id);
                let output = "";
                try {
                    const args = jsonObject(call.function.arguments || "{}");
                    output = await executeTool(call.function.name, args);
                } catch (error) {
                    output = JSON.stringify({ error: error instanceof Error ? error.message : String(error) });
                }
                options.onToolEnd?.(call.function.name, call.id, output);
                return { call, output };
            }),
        );
        for (const { call, output } of toolOutputs) {
            executedTools.push(call.function.name);
            turnMessages = [...turnMessages, { role: "tool", tool_call_id: call.id, content: output }];
        }
        // Clear streamed assistant text before the follow-up turn so tool-round prose does not stick.
        onDelta(lastText ? `${lastText}\n\n` : "");
    }

    if (lastText.trim()) return lastText;
    return await reportAfterTools();
}

function isReasoningPassbackError(error: unknown) {
    const message = error instanceof Error ? error.message : String(error || "");
    return /reasoning[_ ]?(text|content)|thinking mode must be passed back|content\[\]\.thinking/i.test(message);
}

/**
 * Most OpenAI-compatible servers (llama.cpp, Ollama, most CN relays) speak Chat Completions but not
 * the newer Responses API. The first turn discovers that with a 404 and falls back, which is fine —
 * but re-probing on every turn burns a round trip and prints a scary red 404 in the console, so a
 * base URL that answers "no such route" is remembered for the rest of the session.
 */
const chatOnlyBaseUrls = new Set<string>();

/**
 * 已经试过「500 → chat」救护跳、并且**也失败**的 baseUrl：本会话不再重复试。
 *
 * 为什么需要这一层：500 通常是瞬时的，不该像 404 那样把整站钉到 chat（见上一条注释）；
 * 但「这家只实现了 `/chat/completions`，对 `/responses` 直接 500」的站也真实存在（实测 `www.aicost.me`）。
 * 折中：**每家一次机会**。试成功就照常返回；试失败就记住，后续请求不再为此多打一跳、
 * 也不再多刷一条红色 500。
 */
const chatRescueExhausted = new Set<string>();

function chatCapabilityKey(config: AiConfig) {
    return (config.baseUrl || "").trim().replace(/\/+$/, "").toLowerCase();
}

/** A missing route, not a transient failure — a 500 or a timeout must not pin the fallback. */
function isResponsesRouteMissing(error: unknown) {
    const message = error instanceof Error ? error.message : String(error || "");
    return /(^|\D)404(\D|$)|not\s*found|接口地址不存在|unknown\s*url|invalid\s*url/i.test(message);
}

async function requestChatTurn(
    config: AiConfig,
    messages: ResponseInputMessage[],
    onDelta: (text: string) => void,
    options?: ChatRequestOptions,
): Promise<ToolResponseResult> {
    return runWithChat429Retry(() => requestChatTurnInner(config, messages, onDelta, options), { signal: options?.signal });
}

async function requestChatTurnInner(
    config: AiConfig,
    messages: ResponseInputMessage[],
    onDelta: (text: string) => void,
    options?: ChatRequestOptions,
): Promise<ToolResponseResult> {
    const safeMessages = sanitizeChatMessagesForApi(messages);
    const tools = options?.tools || [];
    const toolChoice = options?.toolChoice || "auto";
    const toolPayload =
        tools.length > 0
            ? {
                  tools: tools.map(toResponseTool),
                  tool_choice: toolChoice,
              }
            : {};

    if (config.apiFormat === "gemini") {
        const gemini4 = isGemini4TextModel(config.model || "");
        return requestGeminiStreamingResponse(
            config,
            await toGeminiBody(config, safeMessages, {
                ...toGeminiToolOptions(tools, toolChoice),
                // Gemini 4：thinkingLevel + maxOutputTokens；禁止 thinking_budget / MINIMAL（官方会 400）。
                ...(gemini4
                    ? {
                          generationConfig: {
                              maxOutputTokens: GEMINI4_DEFAULT_MAX_TOKENS,
                              thinkingConfig: { thinkingLevel: resolveGemini4ThinkingLevel(config.reasoningEffort) },
                          },
                      }
                    : {}),
            }),
            onDelta,
            options,
        );
    }

    const capabilityKey = chatCapabilityKey(config);
    const chatOnly = chatOnlyBaseUrls.has(capabilityKey);
    /**
     * 带 tools 时强制 Chat Completions：
     * Responses 路径不保留 reasoning_content/reasoning_text，思考模型多轮工具会 400
     *（「reasoning_text must be passed back」）。画布技能生图正好踩中这条。
     *
     * toapis 的 Gemini 4（neon 等）文档契约是 `/v1/chat/completions` + 必填 `max_tokens`，
     * 别先撞 `/responses` 再救护 —— 直接走 chat。
     */
    const preferChatCompletions =
        chatOnly ||
        tools.length > 0 ||
        isVolcengineArkBaseUrl(config.baseUrl) ||
        messagesContainNativeVideo(safeMessages) ||
        (isToapisBaseUrl(config.baseUrl || "") && isGemini4TextModel(config.model || ""));
    if (preferChatCompletions) {
        try {
            return await requestChatCompletionsTurn(config, safeMessages, onDelta, options);
        } catch (chatError) {
            // Nothing to gain from probing the Responses API when we already know it is absent.
            if (tools.length || chatOnly) {
                throw chatError;
            }
            try {
                return await requestStreamingResponse(
                    config,
                    {
                        model: config.model,
                        input: toResponseInput(safeMessages),
                        ...(config.reasoningEffort === "auto" ? {} : { reasoning: { effort: config.reasoningEffort } }),
                        ...toolPayload,
                    },
                    onDelta,
                    options,
                );
            } catch {
                throw chatError;
            }
        }
    }

    try {
        return await requestStreamingResponse(
            config,
            {
                model: config.model,
                input: toResponseInput(safeMessages),
                ...(config.reasoningEffort === "auto" ? {} : { reasoning: { effort: config.reasoningEffort } }),
                ...toolPayload,
            },
            onDelta,
            options,
        );
    } catch (responsesError) {
        if (!shouldFallbackToChatCompletions(responsesError)) throw responsesError;
        const routeMissing = isResponsesRouteMissing(responsesError);
        if (routeMissing) chatOnlyBaseUrls.add(capabilityKey);
        else {
            /**
             * 非 404（= 500 这一类「也许只是没实现 /responses」的现场）：只救护一次。
             * 已经试过且失败过，就直接把首发错误抛出去，不再白白多打一跳。
             */
            if (chatRescueExhausted.has(capabilityKey)) throw responsesError;
        }
        try {
            return await requestChatCompletionsTurn(config, safeMessages, onDelta, options);
        } catch (chatError) {
            if (routeMissing) throw chatError;
            // 救护跳也失败：记住这家别再试，并保留**首发错误**（它描述的是真正的现场：
            // 对方服务端 500 / 该站没有这条路由），别让第二条路的错误把原因盖掉。
            chatRescueExhausted.add(capabilityKey);
            throw responsesError;
        }
    }
}

async function requestChatCompletionsTurn(
    config: AiConfig,
    messages: ResponseInputMessage[],
    onDelta: (text: string) => void,
    options?: ChatRequestOptions,
): Promise<ToolResponseResult> {
    const tools = options?.tools || [];
    const toolChoice = options?.toolChoice || "auto";
    const chatTools = tools.map((tool) => ({
        type: "function" as const,
        function: {
            name: tool.function.name,
            description: tool.function.description,
            parameters: tool.function.parameters,
        },
    }));

    // Tool rounds are more reliable non-streaming on many CN relays.
    if (tools.length) {
        const response = await fetch(aiApiUrl(config, "/chat/completions"), {
            method: "POST",
            headers: aiHeaders(config, "application/json"),
            // Same protection as the streaming path: agent runs with @image references carry several
            // multi-MB data URLs. Uncompressed, relays answer with an empty `choices: []` (which we then
            // surface as "没有返回内容") or reject the body outright.
            body: JSON.stringify(
                await compressBodyImagesForProxy(
                    buildOpenAiChatCompletionPayload(config, toChatCompletionMessages(messages, { forTools: true }), {
                        tools: chatTools,
                        tool_choice: toolChoice,
                        stream: false,
                    }),
                ),
            ),
            signal: options?.signal,
        });
        if (!response.ok) throw withHttpStatus(new Error(await readFetchError(response, apiText("requestFailed"))), response.status, response.headers);
        const payload = (await response.json()) as Record<string, unknown>;
        noteChatUsageFromPayload(payload);
        const message = readChatCompletionMessage(payload);
        const content = readContentText(message?.content);
        if (content) onDelta(content);
        noteEstimatedChatTurn(messages, content);
        const toolCalls = readChatCompletionToolCalls(message);
        const reasoning = readChatCompletionReasoning(message);
        // A 200 with neither text nor tool calls is an upstream hiccup, not "the model said nothing".
        // Log the raw payload so the next report of "没有返回内容" is diagnosable instead of a guess.
        if (!content && !toolCalls.length) {
            console.warn("[chat] empty completion from upstream", { model: config.model, payload });
        }
        if (toolCalls.length && !reasoning?.text) {
            console.warn("[chat] tool call missing reasoning field; will echo empty string", {
                model: config.model,
                messageKeys: message ? Object.keys(message) : [],
            });
        }
        return {
            content,
            toolCalls,
            ...(reasoning
                ? { reasoningContent: reasoning.text, reasoningField: reasoning.field }
                : toolCalls.length
                  ? { reasoningContent: "", reasoningField: "reasoning_text" as const }
                  : {}),
        };
    }

    return requestStreamingChatCompletions(config, messages, onDelta, options);
}

function readChatCompletionMessage(payload: Record<string, unknown>) {
    const choices = Array.isArray(payload.choices) ? payload.choices : [];
    const first = choices[0] && typeof choices[0] === "object" ? (choices[0] as Record<string, unknown>) : null;
    return first && typeof first.message === "object" && first.message ? (first.message as Record<string, unknown>) : null;
}

function readChatCompletionToolCalls(message: Record<string, unknown> | null): ResponseToolCall[] {
    if (!message || !Array.isArray(message.tool_calls)) return [];
    return message.tool_calls
        .map((item) => {
            if (!item || typeof item !== "object") return null;
            const record = item as Record<string, unknown>;
            const fn = record.function && typeof record.function === "object" ? (record.function as Record<string, unknown>) : null;
            const id = typeof record.id === "string" ? record.id : "";
            const name = typeof fn?.name === "string" ? fn.name : "";
            const args = typeof fn?.arguments === "string" ? fn.arguments : "{}";
            if (!id || !name) return null;
            return { id, type: "function" as const, function: { name, arguments: args } };
        })
        .filter((item): item is ResponseToolCall => Boolean(item));
}

function shouldFallbackToChatCompletions(error: unknown) {
    const message = error instanceof Error ? error.message : String(error || "");
    if (/404|not\s*found|接口地址不存在|unsupported|not\s*support|unknown\s*url|invalid\s*url|responses?/i.test(message)) return true;
    /**
     * 500 也要试一跳 chat：很多中转**只实现了 `/chat/completions`**，对 `/responses` 不用 404 而是直接 500
     * （实测 `www.aicost.me`）。以前只认 404 类文案，遇到这种站整条任务直接判死。
     * 与 404 的区别：这里**不记忆** baseUrl（见 `chatRescueExhausted` 的注释）—— 500 可能只是某个模型的瞬时故障，
     * 不该把一个还能用 Responses 的站永久钉到 chat 上；每站只给一次机会，失败就不再试。
     * 状态码优先读 `httpStatus`（纯文本报错正文会把状态码从文案里抹掉）。
     */
    return readHttpStatus(error) === 500 || /HTTP\s*500\b/i.test(message);
}

async function requestStreamingChatCompletions(config: AiConfig, messages: ResponseInputMessage[], onDelta?: (text: string) => void, options?: RequestOptions): Promise<ToolResponseResult> {
    const response = await fetch(aiApiUrl(config, "/chat/completions"), {
        method: "POST",
        headers: { ...aiHeaders(config, "application/json"), Accept: "text/event-stream" },
        body: JSON.stringify(
            await compressBodyImagesForProxy(buildOpenAiChatCompletionPayload(config, toChatCompletionMessages(messages), { stream: true })),
        ),
        signal: options?.signal,
    });
    if (!response.ok) throw withHttpStatus(new Error(await readFetchError(response, apiText("requestFailed"))), response.status, response.headers);
    if (!response.body) {
        const payload = (await response.json()) as Record<string, unknown>;
        noteChatUsageFromPayload(payload);
        const content = readChatCompletionContent(payload);
        if (content) onDelta?.(content);
        noteEstimatedChatTurn(messages, content);
        return { content, toolCalls: [] };
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let text = "";
    for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        for (;;) {
            const match = buffer.match(/\r?\n/);
            if (!match) break;
            const index = match.index ?? 0;
            const line = buffer.slice(0, index).trim();
            buffer = buffer.slice(index + match[0].length);
            if (!line.startsWith("data:")) continue;
            const data = line.slice(5).trim();
            if (!data || data === "[DONE]") continue;
            try {
                const payload = JSON.parse(data) as Record<string, unknown>;
                noteChatUsageFromPayload(payload);
                const delta = readChatCompletionDelta(payload);
                if (!delta) continue;
                text += delta;
                onDelta?.(text);
            } catch {
                // ignore malformed SSE chunks
            }
        }
    }
    noteEstimatedChatTurn(messages, text);
    return { content: text, toolCalls: [] };
}

function toChatCompletionMessages(messages: ResponseInputMessage[], options?: { forTools?: boolean }) {
    const forTools = Boolean(options?.forTools);
    const result: Array<{
        role: string;
        content: ResponseMessageContent | null;
        tool_call_id?: string;
        tool_calls?: unknown[];
        reasoning_content?: string;
        reasoning_text?: string;
    }> = [];
    let pendingCalls: Array<Extract<ResponseInputMessage, { type: "function_call" }>> = [];

    const flushCalls = () => {
        if (!pendingCalls.length) return;
        const head = pendingCalls[0];
        /**
         * DeepSeek / 部分中转 thinking + tools：assistant 必须带回思考字段（可为空串）。
         * 错误文案里的 `reasoning_text` 说明这家中转认这个名字；同时带上 reasoning_content 兼容 DeepSeek 官方。
         */
        const reasoning = head.reasoningContent ?? "";
        const assistant: (typeof result)[number] = {
            role: "assistant",
            // 部分中转对 null content + tool_calls 不友好，空串更稳。
            content: head.assistantContent != null && head.assistantContent !== "" ? head.assistantContent : "",
            tool_calls: pendingCalls.map((call) => ({
                id: call.call_id,
                type: "function",
                function: { name: call.name, arguments: call.arguments },
            })),
            reasoning_content: reasoning,
            reasoning_text: reasoning,
        };
        result.push(assistant);
        pendingCalls = [];
    };

    for (const message of messages) {
        if ("type" in message) {
            pendingCalls.push(message);
            continue;
        }
        flushCalls();
        if (message.role === "tool") {
            result.push({ role: "tool", tool_call_id: message.tool_call_id, content: message.content });
            continue;
        }
        const row: (typeof result)[number] = { role: message.role, content: message.content || "" };
        /**
         * 带 tools 的请求里，历史 assistant 轮也要带上思考字段（无则空串），
         * 否则部分中转会在第二轮起直接 400。
         */
        if (forTools && message.role === "assistant") {
            row.reasoning_content = "";
            row.reasoning_text = "";
        }
        result.push(row);
    }
    flushCalls();
    return result;
}

/** 读取思考链：兼容 reasoning_content / reasoning_text / 嵌套对象 / content 里的 thinking 块。 */
function readChatCompletionReasoning(
    message: Record<string, unknown> | null,
): { text: string; field: "reasoning_content" | "reasoning_text" } | undefined {
    if (!message) return undefined;

    const asField = (key: "reasoning_content" | "reasoning_text", value: unknown) => {
        if (typeof value === "string") return { text: value, field: key };
        return undefined;
    };

    const fromContent = asField("reasoning_content", message.reasoning_content);
    if (fromContent) return fromContent;
    const fromText = asField("reasoning_text", message.reasoning_text);
    if (fromText) return fromText;

    const nested = message.reasoning;
    if (typeof nested === "string") return { text: nested, field: "reasoning_content" };
    if (nested && typeof nested === "object") {
        const record = nested as Record<string, unknown>;
        for (const key of ["content", "text", "reasoning_content", "reasoning_text"] as const) {
            if (typeof record[key] === "string") return { text: record[key] as string, field: "reasoning_content" };
        }
    }

    // 部分中转把思考塞进 content 数组：[{type:"thinking",thinking:"..."}] / [{type:"reasoning",text:"..."}]
    if (Array.isArray(message.content)) {
        const parts: string[] = [];
        for (const part of message.content) {
            if (!part || typeof part !== "object") continue;
            const record = part as Record<string, unknown>;
            const type = String(record.type || "");
            if (type === "thinking" || type === "reasoning" || type === "reasoning_text") {
                const text =
                    (typeof record.thinking === "string" && record.thinking) ||
                    (typeof record.text === "string" && record.text) ||
                    (typeof record.reasoning_content === "string" && record.reasoning_content) ||
                    (typeof record.reasoning_text === "string" && record.reasoning_text) ||
                    "";
                if (text) parts.push(text);
            }
        }
        if (parts.length) return { text: parts.join("\n"), field: "reasoning_text" };
    }

    for (const key of ["thinking", "thought", "reasoning_details"] as const) {
        const value = message[key];
        if (typeof value === "string") return { text: value, field: "reasoning_text" };
    }

    return undefined;
}

function readChatCompletionContent(payload: Record<string, unknown>) {
    const message = readChatCompletionMessage(payload);
    return readContentText(message?.content);
}

function readChatCompletionDelta(payload: Record<string, unknown>) {
    const choices = Array.isArray(payload.choices) ? payload.choices : [];
    const first = choices[0] && typeof choices[0] === "object" ? (choices[0] as Record<string, unknown>) : null;
    const delta = first && typeof first.delta === "object" && first.delta ? (first.delta as Record<string, unknown>) : null;
    return readContentText(delta?.content);
}

/**
 * Chat Completions `content` is not always a string: OpenAI-compatible relays (and every
 * multimodal proxy that echoes parts) may answer `[{type:"text",text:"…"}]`. Reading only
 * `typeof content === "string"` throws that answer away and the UI reports "没有返回内容".
 */
function readContentText(value: unknown): string {
    if (typeof value === "string") return value;
    if (!Array.isArray(value)) return "";
    return value
        .map((part) => {
            if (typeof part === "string") return part;
            if (!part || typeof part !== "object") return "";
            const record = part as Record<string, unknown>;
            const type = String(record.type || "").toLowerCase();
            // 思考块只进 reasoning，不进可见回复（否则中转把 thinking 和 text 混在 content[] 时会泄露英文推理）。
            if (type === "thinking" || type === "reasoning" || type === "reasoning_text" || type === "reasoning_content") {
                return "";
            }
            if (typeof record.text === "string") return record.text;
            if (typeof record.content === "string") return record.content;
            return "";
        })
        .join("");
}

export async function fetchImageModels(config: Pick<AiConfig, "baseUrl" | "apiKey" | "apiFormat">) {
    try {
        if (isVolcenginePlanBaseUrl(config.baseUrl)) {
            return [...VOLCENGINE_PLAN_MODELS];
        }
        if (config.apiFormat === "gemini") {
            const response = await axios.get<GeminiPayload>(geminiApiUrl({ ...defaultGeminiConfig, ...config }), { headers: geminiHeaders({ ...defaultGeminiConfig, ...config }) });
            validateGeminiPayload(response.data);
            return (response.data.models || [])
                .map((model) => model.name?.replace(/^models\//, ""))
                .filter((id): id is string => Boolean(id))
                .sort((a, b) => a.localeCompare(b));
        }
        const response = await axios.get<{ data?: Array<{ id?: string }>; error?: { message?: string } }>(proxyApiUrl(buildApiUrl(config.baseUrl, "/models")), {
            headers: {
                Authorization: `Bearer ${config.apiKey}`,
            },
        });
        return (response.data.data || [])
            .map((model) => model.id)
            .filter((id): id is string => Boolean(id))
            .sort((a, b) => a.localeCompare(b));
    } catch (error) {
        throw new Error(readAxiosError(error, apiText("modelReadFailed")));
    }
}

function isVolcenginePlanBaseUrl(baseUrl: string) {
    return /volces\.com\/api\/(plan|coding)\/v\d+/i.test(baseUrl.trim());
}

const VOLCENGINE_PLAN_MODELS = [
    "doubao-seed-2.1-turbo",
    "doubao-seed-2.0-pro",
    "doubao-seed-2.0-lite",
    "doubao-seed-2.0-code",
    "ark-code-latest",
    "doubao-seedream-5.0-lite",
    "doubao-seedream-5.0-pro",
    "deepseek-v4-flash",
    "deepseek-v4-pro",
    "kimi-k2.6",
    "glm-5.2",
    "minimax-m2.7",
];

export async function fetchChannelModels(channel: ModelChannel) {
    return fetchImageModels({ baseUrl: channel.baseUrl, apiKey: channel.apiKey, apiFormat: channel.apiFormat });
}

const defaultGeminiConfig: Pick<AiConfig, "baseUrl" | "apiKey" | "apiFormat" | "model" | "systemPrompt"> = {
    baseUrl: "https://generativelanguage.googleapis.com",
    apiKey: "",
    apiFormat: "gemini",
    model: "",
    systemPrompt: "",
};
