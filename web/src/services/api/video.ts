import axios from "axios";
import { nanoid } from "nanoid";

import i18n from "@/i18n";
import {
    AUTODL_H3_BLANK_AUDIO_URL,
    autodlH3DurationSeconds,
    autodlH3MaxRefImages,
    autodlH3RequiresRefAudio,
    autodlH3SupportsRefAudio,
    isAutodlH3ComfyVideoModel,
    normalizeAutodlH3Duration,
    normalizeAutodlH3Resolution,
    shouldUseAutodlComfyVideoBuiltin,
} from "@/lib/autodl-h3-comfy";
import { dataUrlToFile, compressReferenceDataUrl, getDataUrlByteSize } from "@/lib/image-utils";
import { uploadMediaFile, type UploadedFile } from "@/services/file-storage";
import { imageToDataUrl } from "@/services/image-storage";
import { boolConfig, buildApiUrl, decodeChannelModel, modelOptionName, resolveModelChannel, resolveModelRequestConfig, resolveModelScript, type AiConfig } from "@/stores/use-config-store";
import { resolveApiTransport, proxyApiUrl, proxyMediaUrl, forceProxyMediaUrl, forceProxyApiUrl, isKnownDirectCorsUrl, isLocalNetworkHost, isLocalNetworkUrl, isTunnelCorsUrl, rewriteLocalMediaUrl } from "@/lib/api-proxy";
import { publicBaseForLocalGateway } from "@/lib/local-gateway";
import { canUseLocalNetworkDirectly } from "@/lib/local-network-access";
import { describeQuotaLock, noteModelQuotaFailure, withModelQuotaGuard } from "@/lib/model-quota-lockout";
import { withChargedGeneration } from "@/lib/billing-client";
import { shouldForceBillingProxy } from "@/lib/billing-runtime";
import { videoChargeResolution, videoChargeSeconds } from "@/lib/billing-price";
import { applyAdminVideoParams, submitVideoResolution } from "@/lib/admin-model-params";
import { durationForVideoResolution, parseVideoDurationSpec, videoDurationRangeMessage, videoDurationSpecHasBounds, videoSecondsInSpec } from "@/lib/canvas/video-duration-spec";
import { isTransientRequestError } from "@/lib/transient-request-error";
// 传输层判定与请求体估算抽到 `net-transport`，与生图/音频共用同一口径（唯一咽喉）。
import { PROXY_BODY_SAFE_BYTES, estimateBodyBytes, isProxiedApiUrl, isTransportFailure } from "./net-transport";
import { uploadTemporaryPublicImage, uploadTemporaryPublicImageFromDataUrl } from "@/lib/temp-public-image";
import { uploadSiteTempMedia } from "@/lib/site-temp-media";
import { parseComfyApiWorkflow, runNativeComfyUiJob, shouldUseNativeComfyUi } from "@/lib/comfyui-native";
import {
    isMinimaxH3FisherWorkflowId,
    isWorkFisherLightAiAppId,
    isMinimaxH3HdDynamicWorkflowId,
    isMinimaxH3SingularityWorkflowId,
    isMinimaxH3SingularityLightAiAppId,
    isMinimaxH3WenxiLowWorkflowId,
    isMinimaxH3WenxiWorkflowId,
    isMinimaxH3YzjinyuWorkflowId,
    pickRunningHubWorkflowId,
    runningHubOrigin,
    runRunningHubWorkflow,
} from "@/lib/runninghub-workflow";
import { isMioraQueueBaseUrl, mediaUrlToBlob, runMioraGeneration } from "@/lib/miora-queue";
import { assertBrowserPlayableVideo, isRetryableVideoProblem, readVideoContainer } from "@/lib/media-container";
import { notifyMediaNotPersisted } from "@/lib/canvas/media-persist-notice";
import { cropVideoBottomBand, normalizeSubtitleCropMode } from "@/lib/video-subtitle-crop";
import { runModelPlugin } from "./model-plugin";
import { buildJusuanhubUpscaleRequestBody, buildJusuanhubVideoRequestBody, describeJusuanhubUpstreamError, inspectJusuanhubMp4, isJusuanhubMediaBaseUrl, isJusuanhubUpscaleModel, JUSUANHUB_BILLING_PROXY_SENTINEL, looksLikeTextPayload, orderJusuanhubApiKeys, readJusuanhubJobId, readJusuanhubJobState, resolveJusuanhubRetryDelayMs } from "./jusuanhub-media";
import { appendJusuanhubKeyFailoverSummary, runWithJusuanhubKeyFailover, runWithJusuanhubRetry } from "./jusuanhub-retry";
import {
    applyHuimiaoLiveModel,
    buildHuimiaoVideoRequestBody,
    explainHuimiaoErrorCode,
    huimiaoVideoSpec,
    isHuimiaoModelName,
    isHuimiaovipVideoHost,
    matchHuimiaoLiveModel,
    normalizeHuimiaoIdempotencyKey,
    normalizeHuimiaoQuality,
    parseHuimiaoModelCatalog,
    readHuimiaoErrorCode,
    readHuimiaoTaskError,
    readHuimiaoTaskId,
    readHuimiaoTaskState,
    rememberHuimiaoLiveModels,
    snapHuimiaoDuration,
    snapHuimiaoRatio,
    type HuimiaoLiveModel,
} from "./huimiaovip-media";
import {
    aimaskerAssetCategory,
    aimaskerVideoSpec,
    applyAimaskerLiveModel,
    buildAimaskerVideoRequestBody,
    explainAimaskerFailure,
    isAimaskerVideoHost,
    matchAimaskerLiveModel,
    normalizeAimaskerIdempotencyKey,
    normalizeAimaskerQuality,
    parseAimaskerModelCatalog,
    readAimaskerAssetImportRef,
    readAimaskerAssetImportState,
    readAimaskerErrorCode,
    readAimaskerTaskError,
    readAimaskerTaskId,
    readAimaskerTaskState,
    rememberAimaskerLiveModels,
    snapAimaskerDuration,
    snapAimaskerRatio,
    type AimaskerLiveModel,
    type AimaskerReferenceInput,
    type AimaskerReferenceType,
} from "./aimasker-media";
import {
    buildHfsyUpscaleBody,
    buildHfsyVideoCreateBody,
    explainHfsyError,
    hfsyVideoSpec,
    isHfsyapiHost,
    isHfsyUpscaleModel,
    isHfsyVideoCreateModel,
    readHfsySubmitError,
    readHfsyTaskId,
    readHfsyTaskState,
    snapHfsyDuration,
    snapHfsyRatio,
} from "./hfsyapi-media";
import {
    buildHaojiVideoPayload,
    haojiCatalogDurationValue,
    haojiCatalogVideoSpec,
    haojiDeliveryPending,
    haojiMaxImagesForPrompt,
    haojiPublicVideoUrls,
    haojiVideoErrorMessage,
    haojiVideoStatusKind,
    haojiVideoTaskId,
    isHaojiAuthContentUrl,
    readHaojiVideoRecord,
    shouldUseHaojiVideoAdapter,
} from "./haoji-media";
import type { ReferenceImage } from "@/types/image";
import type { ReferenceAudio, ReferenceVideo } from "@/types/media";

type VideoResponse = {
    id: string;
    status?: string;
    progress?: number;
    error?: { message?: string; code?: string };
    url?: string;
    result_url?: string;
    video_url?: string;
    content?: { video_url?: string; url?: string } | null;
    // work-fisher（api.work-fisher.com）与 OpenAI video 契约：完成态直链在 `metadata.url`，
    // 是个带签名的临时地址（X-Tos-Signature 之类），取到就得立刻下载转存。
    metadata?: { url?: string; video_url?: string } | null;
    download_url?: string;
    delivery?: { available?: boolean; mode?: string } | null;
    // MiniMax-H3 `/v2/query/video_generation/{id}`：直链在 `task.content.url`。
    task?: { content?: { url?: string } | null } | null;
};
type ApiVideoResponse = VideoResponse | { code?: number | string; data?: VideoResponse | null; msg?: string; message?: string; error?: { message?: string } };
type ApiEnvelope<T> = T | { code?: number | string; data?: T | null; msg?: string; message?: string; error?: { message?: string } };
type RequestOptions = {
    signal?: AbortSignal;
    referenceAudios?: ReferenceAudio[];
    referenceVideos?: ReferenceVideo[];
    /** 任务已在上游建单后立刻回调（还没开始轮询）—— 画布可落库 task id，卡死时能「重新取回成片」。 */
    onTaskCreated?: (task: VideoGenerationTask) => void;
    onBillingJobCreated?: (jobId: string) => void;
};
const apiText = (key: string, options?: Record<string, unknown>) => i18n.t(`apiErrors.${key}`, options);

export type VideoGenerationResult = { blob?: Blob; url?: string; mimeType?: string; extraImages?: string[] };
export type VideoCreateRejection = Error & { videoCreateRejected: true };

function isMarkedVideoError(error: unknown, key: "videoCreateRejected") {
    if (!error || typeof error !== "object") return false;
    const record = error as Record<string, unknown>;
    return record[key] === true;
}

function readManualVideoInfo(config: AiConfig) {
    const selected = decodeChannelModel(config.model || config.videoModel);
    const modelName = selected?.model || config.model || config.videoModel || "";
    const channel = selected ? config.channels.find((item) => item.id === selected.channelId) : resolveModelChannel(config, modelName);
    return channel?.models.find((item) => item.name === modelName)?.billingVideoInfo;
}

function readManualVideoDurationSpec(config: AiConfig) {
    const info = readManualVideoInfo(config);
    return parseVideoDurationSpec(durationForVideoResolution(info || {}, config.vquality));
}

function manualVideoResolutions(config: AiConfig) {
    return String(readManualVideoInfo(config)?.resolution || "")
        .split(/[·,，/|]/)
        .map((item) => item.trim())
        .filter(Boolean);
}

function readVideoDurationSpec(config: AiConfig) {
    return readManualVideoDurationSpec(config);
}

/** Use the administrator-published duration unchanged after the shared range check. */
function adminVideoSeconds(config: AiConfig, fallback = 0) {
    const seconds = Math.floor(Number(config.videoSeconds));
    return Number.isFinite(seconds) && seconds > 0 ? seconds : fallback;
}

function adminDurationConfigured(config: AiConfig) {
    return videoDurationSpecHasBounds(readManualVideoDurationSpec(config));
}

function providerVideoSeconds(config: AiConfig, providerValue: string | number) {
    // 管理员时长是唯一约束来源；未配置时也不让渠道静态/实时目录改写用户秒数。
    return adminVideoSeconds(config, Number(providerValue) || 1);
}

export async function videoDurationSubmitError(config: AiConfig) {
    const spec = await readVideoDurationSpec(config);
    if (!videoDurationSpecHasBounds(spec)) return "";
    const raw = String(config.videoSeconds || "").trim();
    if (videoSecondsInSpec(raw, spec)) return "";
    return videoDurationRangeMessage(spec);
}

async function assertVideoDurationInRange(config: AiConfig) {
    const message = await videoDurationSubmitError(config);
    if (message) throw new Error(message);
}

function videoCreateRejected(message: string): VideoCreateRejection {
    return Object.assign(new Error(message), { videoCreateRejected: true as const });
}

function isDefinitiveVideoCreateRejection(error: unknown) {
    if (!axios.isAxiosError(error) || !error.response) return false;
    const status = error.response.status;
    return status >= 400 && status < 500 && status !== 408 && status !== 409 && status !== 425 && status !== 429;
}

export type VideoGenerationTask = {
    id: string;
    provider: "openai" | "plugin" | "jusuanhub" | "apipath" | "scenora" | "autodl" | "huimiao" | "hfsy" | "aimasker";
    model: string;
    /**
     * 聚算 Hub 专用：本次任务随机选中的 Key。
     *
     * 这一家的 job 是**账户级**的（key A 提交的 jobId，用 key B 查就是 404），而轮询会重新
     * `resolveModelRequestConfig`，多 Key 时又会随机到另一个 —— 所以提交时把 Key 记在任务上，
     * 轮询 / 取字节沿用同一个。其它 provider 不设这个字段，行为不变。
     */
    apiKey?: string;
};
export type VideoGenerationTaskState =
    | { status: "pending" }
    | { status: "completed"; result: VideoGenerationResult }
    | { status: "failed"; error: string };

/** Results for scripted (plugin) video models, which run their own create+poll in one shot at task creation. */
const pluginVideoResults = new Map<string, VideoGenerationResult>();

function aiApiUrl(config: AiConfig, path: string) {
    return proxyApiUrl(buildApiUrl(config.baseUrl, path), config.apiTransport);
}

function aiHeaders(config: AiConfig, contentType?: string) {
    const selected = decodeChannelModel(config.model || config.videoModel);
    const channelId = config.channelId || selected?.channelId;
    const channel = channelId ? config.channels.find((item) => item.id === channelId) : undefined;
    return {
        Authorization: `Bearer ${config.apiKey}`,
        ...(channel ? { "X-Nww-Channel": channel.id } : {}),
        ...(config.billingJobId ? { "X-Nww-Job": config.billingJobId } : {}),
        ...(contentType ? { "Content-Type": contentType } : {}),
    };
}

function usesBillingVideoCredentials(config: AiConfig) {
    return !config.apiKey.trim() && shouldForceBillingProxy() && isProxiedApiUrl(aiApiUrl(config, "/videos"));
}

/**
 * 视频任务轮询总等待上限。
 *
 * 历史上从 6 分钟 → 15 分钟仍不够：部分渠道慢模型（长片 / 排队）实测可到约 **1.5 小时**。
 * 按墙钟给 **2 小时**余量；用户点取消（`signal`）随时能停，不受这条影响。
 */
const VIDEO_POLL_MAX_WAIT_MS = 2 * 60 * 60 * 1000;
const VIDEO_POLL_INTERVAL_MS = 2500;

/**
 * 单次「问一下任务状态」的上限。
 *
 * 🔴 为什么必须给（2026-11-28 qf 黑屏的根因之一）：画布没有全局 axios 超时，
 * 而 qf 网关回的是 `http://127.0.0.1:17800/v1/files/...` 这类本机地址 —— 在
 * `https://….pages.dev` 页面上，Chrome 的 Local Network Access 没授权时那条请求是
 * **静默挂起**（既不 resolve 也不 reject）。于是 `await` 永远不返回，画布表现成
 * 「无限读秒」，任务其实早就在后台跑完了。
 * 本机地址给它 20s（正常是毫秒级），公网地址 60s。
 */
const VIDEO_POLL_TIMEOUT_LOCAL_MS = 20_000;
const VIDEO_POLL_TIMEOUT_REMOTE_MS = 60_000;

/**
 * Most CN relay sites (New API / hfsyapi / autodl) allow browser CORS, so when a
 * body would exceed the site-proxy cap, POST the direct URL instead of dying 413.
 */
function aiUrlForBody(config: AiConfig, path: string, body: unknown) {
    // An empty browser key can only work through the billing proxy, even for oversized bodies.
    const bypass = !usesBillingVideoCredentials(config) && resolveApiTransport() === "proxy" && estimateBodyBytes(body) > PROXY_BODY_SAFE_BYTES;
    return { url: bypass ? buildApiUrl(config.baseUrl, path) : aiApiUrl(config, path), bypass };
}

/** Direct oversized uploads blocked by CORS surface as opaque network errors — explain the real cause. */
function mapOversizeUploadError(error: unknown, bypassed: boolean): unknown {
    if (bypassed && axios.isAxiosError(error) && !error.response) return new Error(apiText("payloadTooLarge"));
    return error;
}

/**
 * Run a create POST, and when the transport dies without a response, retry once on the *other*
 * transport (direct ↔ site proxy). Two reasons this is worth doing rather than just surfacing the
 * error:
 *   1. A flaky edge on either hop sometimes succeeds on the other one.
 *   2. When the direct hop is reset but the proxy hop answers (e.g. Cloudflare `1016 Origin DNS
 *      error` HTML for a relay whose origin DNS is broken), the user gets that diagnosable answer
 *      instead of a bare `net::ERR_HTTP2_PROTOCOL_ERROR`.
 * Oversized bodies never go proxy-side (that hop resets request bodies) — they keep the direct try.
 */
async function retryAlternateTransport<T>(config: AiConfig, path: string, primaryUrl: string, body: unknown, run: (url: string) => Promise<T>): Promise<T> {
    try {
        return await run(primaryUrl);
    } catch (error) {
        if (axios.isCancel(error) || !isTransportFailure(error)) throw error;
        const proxied = isProxiedApiUrl(primaryUrl);
        if (proxied && usesBillingVideoCredentials(config)) throw error;
        const alternate = proxied ? buildApiUrl(config.baseUrl, path) : forceProxyApiUrl(primaryUrl);
        if (!alternate || alternate === primaryUrl) throw error;
        if (!proxied && estimateBodyBytes(body) > PROXY_BODY_SAFE_BYTES) throw error;
        console.warn(`[video] ${path} via ${proxied ? "proxy" : "direct"} failed at the transport layer; retrying alternate transport`);
        return run(alternate);
    }
}

// ════════════════════════════════════════════════════════════════════════════════════════
// 聚算 Hub（`*.jusuanhub.com`）视频链路：minimax-h3
// ════════════════════════════════════════════════════════════════════════════════════════

/**
 * 这一家的 minimax-h3 **不是** OpenAI `/v1/videos`，也不是 CometAPI 那套 `input_reference`：
 *
 *   POST /v1/media/generations  { model, prompt, seconds, generationMode, aspectRatio,
 *                                 resolutionTier, input_image_url?, referenceInputs?[] }
 *   GET  /v1/jobs/{jobId}       → { status, outputs:[{ contentUrl }] }
 *   GET  contentUrl（**带同一个 Bearer**）
 *
 * 🔴 两个必填字段最容易漏，漏了就是 400：
 *   · `seconds` 只收 5–15 的**整数**（白名单，不是区间）；
 *   · `generationMode` 必须和素材精确匹配（t2v / i2v / universal_reference_video），
 *     传了图却报 t2v 会被拒，反之亦然。
 *
 * 🔴 分支顺序：`minimax-h3` 会被 `isRelayMiniMaxH3Video` 的 `minimax[-_]?h3` 命中，
 *    所以本分支必须在它**之前**（与 work-fisher 同一个坑）。
 */
const JUSUANHUB_VIDEO_CREATE_TIMEOUT_MS = 120_000;
/** 轮询 `GET /v1/jobs/{id}` 的超时。状态接口是秒回的，不需要下载那么长的预算。 */
const JUSUANHUB_POLL_TIMEOUT_MS = 60_000;
/**
 * 取成片的超时。
 *
 * 🔴 **不能和轮询共用 60s**（2026-11-13 线上踩坑）：`/v1/assets/{id}/content` 不回
 * `Access-Control-Allow-Origin`，只能走同源代理、把 Bearer 交给它转发；一条 5–15MB 的成片
 * 经代理搬回来要几十秒到一两分钟。60 秒一到 axios 先超时，紧接着兜底的直连又被 CORS 拦，
 * 用户最后看到的是一句没信息量的「视频下载未完成（Network Error）」，真因（代理还在搬）
 * 被彻底盖住。给足 150 秒，让代理把片子搬完。
 */
const JUSUANHUB_VIDEO_DOWNLOAD_TIMEOUT_MS = 150_000;

function newJusuanhubVideoIdempotencyKey() {
    try {
        if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
    } catch {
        // 非安全上下文没有 randomUUID，退回时间戳 + 随机串。
    }
    return `jsh-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * 参考图 → 上游要的 URL：公网 https 优先，本地图**必须先换成公网链接**。
 *
 * 🔴 **绝不能发 `data:` URL**（2026-11-12 实测）：这家 nginx 对请求体里的 `data:image` 直接
 * 返回 `403 <h1>403 Forbidden</h1> nginx`，浏览器里看就是「提交就 403」。门户也不提供素材
 * 上传（`POST /v1/assets/input` → `Asset upload is not available on this portal`），
 * 所以本地图只能先传临时图床换 https 地址。公网 URL 是通的（实测 i2v → 202）。
 */
async function collectJusuanhubVideoReferenceUrls(references: ReferenceImage[], limit: number, signal?: AbortSignal): Promise<string[]> {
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
    // 有参考图却一张都没换成公网地址：直接报错，别悄悄退化成 t2v（出来的片会完全不是要的内容）。
    if (references.length > 0 && urls.length === 0 && uploadFailed) throw new Error(apiText("tempImageHostUnavailable"));
    return urls;
}

/** 这次提交可以用的 Key：渠道/模型上配的全部 Key（`config.apiKey` 通常已包含在 `apiKeys` 里，靠 Set 去重）。 */
function jusuanhubKeyCandidates(config: AiConfig): string[] {
    const keys = Array.isArray(config.apiKeys) ? config.apiKeys : [];
    return [...keys, config.apiKey || ""].filter(Boolean);
}

async function createJusuanhubVideoTask(config: AiConfig, model: string, prompt: string, references: ReferenceImage[], options?: RequestOptions): Promise<VideoGenerationTask> {
    const modelName = modelOptionName(model).trim() || "minimax-h3";
    /**
     * 🔴 `seedvr2-7b`（视频超分）不能被当文生视频提交。
     *
     * 它的契约**明确不接受 prompt**（`media_spec_unsupported_prompt`），只要一段源视频 +
     * 目标短边。走到这里说明用户在视频节点上直接点了「生成」而不是走「视频工具 → 超分」，
     * 与其发一个必 400 的请求，不如把该走哪条路说清楚。
     */
    if (isJusuanhubUpscaleModel(modelName)) {
        throw new Error("seedvr2-7b 是视频超分模型：请在视频节点用「视频工具 → 超分」并指定一条 mp4 源视频，不能当文生视频用（它不接受提示词）。");
    }
    const imageUrls = await collectJusuanhubVideoReferenceUrls(references, 9, options?.signal);
    const body = buildJusuanhubVideoRequestBody({
        model: modelName,
        prompt,
        seconds: config.videoSeconds,
        size: config.size,
        vquality: config.vquality,
        imageUrls,
    });
    // 🔴 429（上游账户排队/并发额度打满）是这一家最常见的「假失败」，按 /docs/video 错误表三层应对：
    //   ① 多 Key：随机顺序逐个试，前一个被 401/402/403/429 挡住就换下一个账户
    //      —— 别把 90 秒耗在一个已经排满的队列上，另一个账户可能还有空位；
    //   ② 全部 Key 都排满（或只有一个 Key）：回到第一个 Key 做带退避的长等，
    //      退避 3→6→12→24→30 约 75 秒用完，再不行就把原始 429 抛给用户；
    //   ③ 文档对 429 的规定口径：「按 Retry-After 加随机抖动后，用同一 Idempotency-Key 重试」。
    //      🔴 **不带 overflow**（2026-11-22 两次实证：默认带、兜底带都让未开放闲时额度的账号
    //      一律 422 —— 闲时是账号能力，契约「账号开放闲时额度时生效」）。想要闲时排队，
    //      去门户 /keys 给 Key 勾「立即名额满时自动转闲时」，上游服务端自动转，画布无需改动。
    // Idempotency-Key 在环外生成一次，换 Key / 重试都复用它（文档明确要求同一 Idempotency-Key）。
    const idempotencyKey = newJusuanhubVideoIdempotencyKey();
    const keys = orderJusuanhubApiKeys(jusuanhubKeyCandidates(config));
    // 实际提交成功的那个 Key 要记下来 —— 轮询 `/v1/jobs/{id}` 必须用它（job 是账户级的）。
    let submittedKey = keys[0] || config.apiKey;
    const response = await runWithJusuanhubKeyFailover(
        keys,
        (apiKey) => {
            submittedKey = apiKey;
            // 🔴 billingProxy 哨兵落回空串：真 Bearer 由服务端代理注入（emptyAuthHeader 只认空 Bearer）。
            const headerKey = apiKey === JUSUANHUB_BILLING_PROXY_SENTINEL ? "" : apiKey;
            return axios.post<unknown>(aiApiUrl(config, "/media/generations"), body, {
                headers: { ...aiHeaders({ ...config, apiKey: headerKey }, "application/json"), "Idempotency-Key": idempotencyKey },
                signal: options?.signal,
                timeout: JUSUANHUB_VIDEO_CREATE_TIMEOUT_MS,
            });
        },
        // 多 Key 时每个 Key 只试一次（`perKeyAttempts` 默认 1、`perKeyDeadlineMs` 默认 0），
        // 单 Key 没得换，仍按旧的 6 次 / 90 秒等队列腾位 —— 由 `singleKey` 单独给。
        // 🔴 billingProxyKeys：计费模式普通用户本地 Key 恒空，真 Key 由服务端代理注入（2026-12-21）。
        { signal: options?.signal, jitter: true, billingProxyKeys: shouldForceBillingProxy(), singleKey: { maxAttempts: 6, deadlineMs: 90_000 }, finalRetry: { maxAttempts: 6, deadlineMs: 90_000 } },
    );
    const jobId = readJusuanhubJobId(response.data);
    if (!jobId) throw new Error(apiText("noVideoTaskId"));
    // 把本次用的 Key 记在任务上：轮询 / 取字节必须用同一个账户，否则 404。
    return { id: jobId, provider: "jusuanhub", model, apiKey: submittedKey };
}

/**
 * 轮询查询的「瞬时失败」容忍度。
 *
 * 🔴 一次 `GET /v1/jobs/{id}` 超时（60s）**不代表任务挂了** —— 聚算的状态接口在自己的提交高峰会卡到
 * 一两分钟不回应，而任务还在跑。旧实现让这个 axios 异常直接冒到画布上：用户看到的是
 * `timeout of 60000ms exceeded` 这种原始文本，一条本来能出的片被当成失败。
 * 所以瞬时失败（超时 / 网络瞬断 / 5xx / 429）只记一次「这轮没问到」，下一轮继续；
 * 连续 3 次都问不到才放弃，并给一句能照着做的话（去后台看任务列表，别重复提交）。
 */
const JUSUANHUB_POLL_TRANSIENT_MAX = 3;
const jusuanhubPollFailures = new Map<string, number>();

async function pollJusuanhubVideoTask(config: AiConfig, task: VideoGenerationTask, options?: RequestOptions): Promise<VideoGenerationTaskState> {
    // 同上：轮询撞 429 只说明查得太勤，不代表任务挂了。
    let response: Awaited<ReturnType<typeof axios.get<unknown>>>;
    try {
        response = await runWithJusuanhubRetry(
            () =>
                axios.get<unknown>(aiApiUrl(config, `/jobs/${encodeURIComponent(task.id)}`), {
                    headers: aiHeaders(config),
                    signal: options?.signal,
                    timeout: JUSUANHUB_POLL_TIMEOUT_MS,
                }),
            { signal: options?.signal, maxAttempts: 3 },
        );
    } catch (error) {
        // 取消 / abort 时顺手清计数：同一个 jobId 以后可能被重新轮询（画布恢复轮询），
        // 留着旧计数会让它一上手就判「连续失败」。
        if (axios.isCancel(error) || options?.signal?.aborted) {
            jusuanhubPollFailures.delete(task.id);
            throw error;
        }
        const status = axios.isAxiosError(error) ? Number(error.response?.status) || 0 : 0;
        // 401/402/403/404 = 换谁查都没用：Key 失效 / 账户没钱 / 任务不存在（job 是账户级的，
        // 用错 Key 查就是 404）。这类必须立刻报，别在画布上干等两小时。
        if (status === 401 || status === 402 || status === 403 || status === 404) {
            jusuanhubPollFailures.delete(task.id);
            throw new Error(readAxiosError(error, apiText("videoTaskQueryFailed")));
        }
        const failures = (jusuanhubPollFailures.get(task.id) || 0) + 1;
        jusuanhubPollFailures.set(task.id, failures);
        if (failures < JUSUANHUB_POLL_TRANSIENT_MAX) {
            // 「这轮没问到」：交给外层按 2.5s 间隔继续问，总预算由 VIDEO_POLL_MAX_WAIT_MS 兜住。
            return { status: "pending" };
        }
        jusuanhubPollFailures.delete(task.id);
        throw new Error(apiText("videoPollQueryFailed", { count: failures }));
    }
    jusuanhubPollFailures.delete(task.id);
    const state = readJusuanhubJobState(response.data);
    if (state.status === "pending") return { status: "pending" };
    if (state.status === "failed") return { status: "failed", error: state.error };
    return { status: "completed", result: await fetchJusuanhubVideoResult(config, state.urls[0], options) };
}

/** axios 侧的超时判定（浏览器里 timeout 表现为 `ECONNABORTED` + `timeout of N ms exceeded`）。 */
function isJusuanhubTimeoutError(error: unknown): boolean {
    if (!axios.isAxiosError(error)) return false;
    return error.code === "ECONNABORTED" || error.code === "ETIMEDOUT" || /timeout/i.test(error.message || "");
}

/**
 * 同一时刻最多几个成片在搬。
 *
 * 聚算的 429 是「账户队列满」，而 contentUrl 这条链路在账户吃紧时会被上游直接 reset：
 * 一批节点同时跑完时，N 个下载请求一起压上去，浏览器侧看到的是 `/api/proxy` 的 `net::ERR_FAILED`
 * （代理到上游的连接被掐断），最终只剩 axios 一句 `Network Error`。
 * 所以给自己加一道闸：**最多 2 个传输同时在飞**，其余的排队等槽位（是等，不是失败）。
 */
const JUSUANHUB_VIDEO_DOWNLOAD_CONCURRENCY = 2;
/** 下载重试间隔基数：4s → 8s（`resolveJusuanhubRetryDelayMs` 再叠指数与抖动，上限 30s）。 */
const JUSUANHUB_VIDEO_DOWNLOAD_RETRY_BASE_MS = 4_000;

/**
 * 取片改「按片搬」（2026-11-14）。
 *
 * 🔴 现场：整段 5–15MB 经 Cloudflare 边缘从这家（国内 nginx）搬回来时，**响应头先到（200）、
 * body 传到一半被 reset**。浏览器侧拿到的是 XHR 无状态码的 `ERR_NETWORK`，axios 连 `status`
 * 都没有，于是 3 轮 × 内部 3 次全败、只能报一句「取片连接被上游中断」—— 而 2MB 的图一直取得到。
 * 按 2MB 切片后每条请求几秒就结束，单条被 reset 只损失这一片，而且**片长可以校验**，
 * 短了就当这片失败单独重试，不会把残缺字节拼进成片（那会变成缺 `moov` 的坏 mp4）。
 */
const JUSUANHUB_VIDEO_RANGE_CHUNK_BYTES = 2 * 1024 * 1024;
/** 片数上限（2MB × 40 = 80MB）：超了说明不是我们预期的短视频，别切，退回整段搬。 */
const JUSUANHUB_VIDEO_RANGE_MAX_CHUNKS = 40;
/** 单片字节超时：2MB 给 60 秒足够，别沿用整段的 150 秒。 */
const JUSUANHUB_VIDEO_RANGE_TIMEOUT_MS = 60_000;
/** 单片重试次数（片级，不牵连其它片）。 */
const JUSUANHUB_VIDEO_RANGE_CHUNK_ATTEMPTS = 3;

/** 把总字节切成 `[{start,end}]`（闭区间，对得上 `Range: bytes=start-end`）。纯逻辑，探针直接测。 */
export function planJusuanhubRangeChunks(total: number, chunkBytes = JUSUANHUB_VIDEO_RANGE_CHUNK_BYTES): Array<{ start: number; end: number }> {
    const size = Math.floor(Number(total));
    const step = Math.floor(Number(chunkBytes));
    if (!Number.isFinite(size) || size <= 0) return [];
    if (!Number.isFinite(step) || step <= 0) return [];
    const chunks: Array<{ start: number; end: number }> = [];
    for (let start = 0; start < size; start += step) {
        chunks.push({ start, end: Math.min(size, start + step) - 1 });
    }
    return chunks;
}

/** 解析 `content-range: bytes 0-2097151/15482931` 的总长；没有总长（`*`）返回 0。纯逻辑。 */
export function readJusuanhubContentRangeTotal(header: unknown): number {
    const match = /\/(\d+)\s*$/.exec(String(header ?? "").trim());
    const total = match ? Number(match[1]) : 0;
    return Number.isFinite(total) && total > 0 ? total : 0;
}
let jusuanhubDownloadActive = 0;
const jusuanhubDownloadWaiters: Array<() => void> = [];

/**
 * 鉴权取片（scenora / 灰苗 `/videos/{id}/content`）：Bearer + 同源代理，大文件先分片。
 *
 * 🔴 2026-12-09：整段经 `/api/proxy?target=https://huimiaovip.com/.../content` 常被边缘掐成
 * `net::ERR_FAILED`；浏览器再直连又没 CORS，最终被误报成「请走 /api/temp-media」。
 * 分片搬（2MB）与聚算同口径，单片失败可重试，不把残缺字节拼进 mp4。
 */
async function downloadAuthVideoContent(config: AiConfig, seeds: readonly string[], options?: RequestOptions): Promise<Blob> {
    const targets: string[] = [];
    const push = (value: string) => {
        const url = String(value || "").trim();
        if (!url || targets.includes(url)) return;
        const proxied = forceProxyApiUrl(url) || forceProxyMediaUrl(url);
        if (proxied && !targets.includes(proxied)) targets.push(proxied);
        if (!targets.includes(url)) targets.push(url);
    };
    for (const seed of seeds) push(seed);
    if (!targets.length) throw new Error(apiText("videoResultMissing"));

    let lastError: unknown;
    for (const target of targets) {
        if (isProxiedApiUrl(target)) {
            try {
                const sliced = await downloadJusuanhubVideoByRange(config, target, options);
                if (sliced) {
                    await assertVideoBlob(sliced);
                    return sliced;
                }
            } catch (error) {
                if (axios.isCancel(error) || options?.signal?.aborted) throw error;
                lastError = error;
            }
        }
        try {
            const response = await axios.get<Blob>(target, {
                headers: aiHeaders(config),
                responseType: "blob",
                signal: options?.signal,
                timeout: 150_000,
            });
            await assertVideoBlob(response.data);
            return response.data;
        } catch (error) {
            if (axios.isCancel(error) || options?.signal?.aborted) throw error;
            lastError = error;
        }
    }

    // 短时效签链偶发「带 Bearer 反 401」：绝对 https 再无鉴权试一轮（仅直链，不经代理重复撞墙）。
    for (const seed of seeds) {
        const url = String(seed || "").trim();
        if (!/^https?:\/\//i.test(url)) continue;
        try {
            const response = await axios.get<Blob>(url, {
                responseType: "blob",
                signal: options?.signal,
                timeout: 150_000,
            });
            await assertVideoBlob(response.data);
            return response.data;
        } catch (error) {
            if (axios.isCancel(error) || options?.signal?.aborted) throw error;
            lastError = error;
        }
    }

    throw lastError instanceof Error ? lastError : new Error(readAxiosError(lastError, apiText("videoResultMissing")));
}

async function acquireJusuanhubDownloadSlot(signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
    if (jusuanhubDownloadActive < JUSUANHUB_VIDEO_DOWNLOAD_CONCURRENCY) {
        jusuanhubDownloadActive += 1;
        return;
    }
    await new Promise<void>((resolve, reject) => {
        const grant = () => {
            signal?.removeEventListener("abort", onAbort);
            resolve();
        };
        const onAbort = () => {
            const index = jusuanhubDownloadWaiters.indexOf(grant);
            if (index >= 0) jusuanhubDownloadWaiters.splice(index, 1);
            reject(new DOMException("Aborted", "AbortError"));
        };
        jusuanhubDownloadWaiters.push(grant);
        signal?.addEventListener("abort", onAbort, { once: true });
    });
}

function releaseJusuanhubDownloadSlot(): void {
    // 槽位**直接转交**给下一个等待者（不先递减再让它加回来，避免中间被新来的插队）。
    const next = jusuanhubDownloadWaiters.shift();
    if (next) next();
    else jusuanhubDownloadActive = Math.max(0, jusuanhubDownloadActive - 1);
}

/**
 * 按 2MB 分片把成片搬回来。返回 `null` = 「这家不吃 `Range`」/「片数超限」/「首片长度对不上」，
 * 调用方退回整段下载（整段那条路仍保留：小片能过、上游不支持 Range 时它照样能用）。
 *
 * 只对**代理那一跳**调用 —— contentUrl 不回 ACAO，直连必死在 preflight（见 §5）。
 */
async function downloadJusuanhubVideoByRange(config: AiConfig, target: string, options?: RequestOptions): Promise<Blob | null> {
    const requestRange = async (start: number, end: number) => {
        const response = await axios.get<Blob>(target, {
            headers: { ...aiHeaders(config), Range: `bytes=${start}-${end}` },
            responseType: "blob",
            signal: options?.signal,
            timeout: JUSUANHUB_VIDEO_RANGE_TIMEOUT_MS,
            // 200（忽略 Range 给全量）/ 416（越界）都要**读得到**才能判断，别让 axios 先抛。
            validateStatus: (status: number) => (status >= 200 && status < 300) || status === 416,
        });
        return {
            status: Number(response.status) || 0,
            blob: response.data as Blob,
            headers: response.headers as Record<string, unknown>,
        };
    };

    // 首片既是数据，也是「这上游到底吃不吃 Range」的探测。
    const head = await requestRange(0, JUSUANHUB_VIDEO_RANGE_CHUNK_BYTES - 1);
    // 200 = 上游忽略 Range、直接回了全量：这一份本身就是完整下载，别再整段搬第二遍
    // （校验在调用方，坏了会回退到整段重试）。416 / 其它状态交给整段逻辑去定性。
    if (head.status === 200) return head.blob.size > 0 ? head.blob : null;
    if (head.status !== 206) return null;
    const total = readJusuanhubContentRangeTotal(head.headers["content-range"]);
    if (!total) return null;
    const chunks = planJusuanhubRangeChunks(total);
    if (!chunks.length || chunks.length > JUSUANHUB_VIDEO_RANGE_MAX_CHUNKS) return null;
    // 首片长度对不上 = 这条链路已经开始截断我们了，别再拼一堆不可信的字节。
    if (head.blob.size !== chunks[0].end - chunks[0].start + 1) return null;

    const parts: Blob[] = [head.blob];
    for (const chunk of chunks.slice(1)) {
        const expected = chunk.end - chunk.start + 1;
        let lastError: unknown = null;
        for (let attempt = 0; attempt < JUSUANHUB_VIDEO_RANGE_CHUNK_ATTEMPTS; attempt += 1) {
            if (options?.signal?.aborted) throw new DOMException("Aborted", "AbortError");
            try {
                const part = await requestRange(chunk.start, chunk.end);
                // 🔴 片长必须精确等于预期：短了就是「这一条也被 reset 了」，重试这片，
                // 而不是把缺字节的段拼进去（拼进去的 mp4 会缺 moov、播放器直接打不开）。
                if (part.status !== 206 || part.blob.size !== expected) {
                    throw new Error(`range chunk ${chunk.start}-${chunk.end} got ${part.status}/${part.blob.size}`);
                }
                parts.push(part.blob);
                lastError = null;
                break;
            } catch (error) {
                if (axios.isCancel(error) || options?.signal?.aborted) throw error;
                lastError = error;
                if (attempt < JUSUANHUB_VIDEO_RANGE_CHUNK_ATTEMPTS - 1) {
                    await delay(resolveJusuanhubRetryDelayMs(attempt, undefined, 1_500), options?.signal);
                }
            }
        }
        // 某一片重试到上限仍失败：整片放弃 → 交给外层退回整段下载，别用残缺字节糊一个 mp4。
        if (lastError) throw lastError;
    }
    return new Blob(parts, { type: head.blob.type || "video/mp4" });
}

/**
 * 取回成片。**contentUrl 不是公开直链**：不带 Bearer 就是 401，而且
 * `/v1/assets/{id}/content` 不回 `Access-Control-Allow-Origin`，带 Authorization 的浏览器直连
 * 会先死在 preflight。所以默认走同源代理并把 Bearer 交给它转发（`functions/_lib/proxy.js`
 * 原样转发请求头，图片侧已实测 200 + 4.5MB）。代理不通再试直连。
 *
 * 🔴 这里**绝不退回 `{ url }`**。旧实现两条都失败时把 contentUrl 当直链交给画布，而那个 URL
 * 不带 Bearer 就是 401 —— 画布把它当远程视频取，落库时又被「非媒体也重贴 video/mp4」的规则
 * 存成一条假 mp4，用户最后看到的就是 `DEMUXER_ERROR_COULD_NOT_OPEN`（"视频无法播放"），
 * 但真正的原因（下载 401 / 截断）被彻底藏掉了。现在改成：校验字节 + 重试，仍不行就报明确的错。
 */
async function fetchJusuanhubVideoResult(config: AiConfig, url: string, options?: RequestOptions): Promise<VideoGenerationResult> {
    // 并发闸包住**整个下载（含所有重试轮）**：重试不能绕过闸，否则退避只是在放大压力。
    await acquireJusuanhubDownloadSlot(options?.signal);
    try {
        return await downloadJusuanhubVideoBlob(config, url, options);
    } finally {
        releaseJusuanhubDownloadSlot();
    }
}

async function downloadJusuanhubVideoBlob(config: AiConfig, url: string, options?: RequestOptions): Promise<VideoGenerationResult> {
    const direct = String(url || "").trim();
    const absolute = /^https?:\/\//i.test(direct) ? direct : buildApiUrl(config.baseUrl, direct);
    const proxied = forceProxyMediaUrl(absolute);
    // 代理优先；直连只作兜底（contentUrl 不回 ACAO，直连基本必被 preflight 拦，但它失败得很快，不占时间）。
    const targets = proxied ? [proxied, absolute] : [absolute];
    let lastError: unknown;
    /**
     * 代理那一轮的真实失败，**必须单独留一份**。
     *
     * 🔴 兜底直连失败时抛的是浏览器给的 `Network Error`（CORS 被拦），它会把代理的
     * 401 / 504 / `timeout of N ms exceeded` 全部盖掉，用户只能看到一句
     * 「视频下载未完成（Network Error）」，完全没法定位。所以最终 report 时优先用代理这份。
     */
    let proxyError: unknown = null;
    /** 分片那一轮的失败：它不覆盖 `proxyError`，只在「整段也失败」之后作为补充参考。 */
    let rangeError: unknown = null;
    // 🔴 先按 2MB 分片搬（病灶见 JUSUANHUB_VIDEO_RANGE_CHUNK_BYTES 的注释）：整段搬 5–15MB
    //    才是这条链路一直失败的真因，不是账户限流。返回 null = 上游不吃 Range，落到下面的整段逻辑。
    if (proxied) {
        try {
            const sliced = await downloadJusuanhubVideoByRange(config, proxied, options);
            if (sliced) {
                await assertVideoBlob(sliced);
                const blob = await assertJusuanhubPlayableMp4(sliced);
                return { blob: blob.type === "video/mp4" ? blob : blob.slice(0, blob.size, "video/mp4"), mimeType: "video/mp4" };
            }
        } catch (error) {
            if (axios.isCancel(error) || options?.signal?.aborted) throw error;
            rangeError = error;
        }
    }
    /**
     * 轮次按「失败类型」收口，而不是拍一个固定次数：
     *  · 链路抖动（ECONNRESET / 502 / 上游刚写完还没落盘）→ 秒级失败，重试很便宜，给 3 轮；
     *  · 超时（150s 都搬不完）→ 再等一轮只是让用户多干等 2.5 分钟，本轮到点就收口。
     */
    const MAX_ROUNDS = 3;
    let roundsRun = 0;
    for (let round = 0; round < MAX_ROUNDS; round += 1) {
        roundsRun = round + 1;
        let timedOut = false;
        // 直连只在第一轮试一次：`/v1/assets/{id}/content` 不回 ACAO，后面每轮直连都必然死在 preflight，
        // 只会刷一屏 CORS 红字、把「代理那一轮的真实失败」搅浑。
        const roundTargets = round === 0 ? targets : [proxied || absolute];
        for (const target of roundTargets) {
            try {
                const response = await runWithJusuanhubRetry(
                    () =>
                        axios.get<Blob>(target, {
                            headers: aiHeaders(config),
                            responseType: "blob",
                            signal: options?.signal,
                            timeout: JUSUANHUB_VIDEO_DOWNLOAD_TIMEOUT_MS,
                        }),
                    { signal: options?.signal, maxAttempts: 3 },
                );
                await assertVideoBlob(response.data);
                const blob = await assertJusuanhubPlayableMp4(response.data);
                // 统一重贴成 video/mp4：`<video>` 只认媒体类型，octet-stream 会被拒。
                return { blob: blob.type === "video/mp4" ? blob : blob.slice(0, blob.size, "video/mp4"), mimeType: "video/mp4" };
            } catch (error) {
                if (axios.isCancel(error) || options?.signal?.aborted) throw error;
                lastError = error;
                if (proxied && target === proxied) proxyError = error;
                if (isJusuanhubTimeoutError(error)) timedOut = true;
                // 换下一条再试（代理不通 → 直连；直连被 CORS 拦 → 下一轮再来）。
            }
        }
        if (options?.signal?.aborted) throw new DOMException("Aborted", "AbortError");
        // 超时不重来：代理已经搬了 150 秒还没搬完，再排一轮只会让用户白等。
        if (timedOut) break;
        if (round < MAX_ROUNDS - 1) {
            // 🔴 4s→8s 的退避而不是 1.2s：`ERR_FAILED` 这种「连接被上游掐断」多半是账户正被限流，
            // 1 秒级的重试撞的还是同一个满载状态，白费一轮。
            await delay(resolveJusuanhubRetryDelayMs(round, undefined, JUSUANHUB_VIDEO_DOWNLOAD_RETRY_BASE_MS), options?.signal);
        }
    }
    // 「字节层面就能定性」的错（空 / 截断 / 不是 MP4）优先原样抛：它比代理的 504 更接近真相，
    // 也别再包一层「下载未完成」，否则用户看到的是「下载未完成（返回的不是可播放的 MP4）」这种绕口话。
    const isDefinitive = (error: unknown): error is Error =>
        error instanceof Error && Boolean((error as Error & { jusuanhubDefinitive?: boolean }).jusuanhubDefinitive);
    const reported = [lastError, proxyError, rangeError].find(isDefinitive) ?? proxyError ?? lastError ?? rangeError;
    if (isDefinitive(reported)) throw reported;
    // 超时单独给一句能照着做的话：再报 `timeout of 150000ms exceeded` 只会让用户以为模型坏了。
    if (isJusuanhubTimeoutError(reported)) {
        throw new Error(apiText("videoDownloadTimeout"));
    }
    /**
     * 429 与「连接被掐断」必须分开说：
     *  · 429 = 账户队列满，用户唯一能做的就是等 / 少开几条 —— 报 `Network Error` 会让人以为网络坏了；
     *  · 没有 response 的失败 = 代理到上游的流被 reset（`net::ERR_FAILED`），同样多是限流/过载。
     * 两种情况都保留「已重试 N 轮」的事实，用户才知道系统不是一下就放弃了。
     */
    const reportedStatus = axios.isAxiosError(reported) ? Number(reported.response?.status) || 0 : 0;
    if (reportedStatus === 429) throw new Error(apiText("videoDownloadRateLimited"));
    if (!reportedStatus) {
        // 无状态码 = 浏览器只给了一个 XHR 层失败（`ERR_NETWORK` / `ERR_HTTP2_PROTOCOL_ERROR`），
        // UI 上没法再细分。控制台留一份现场：分片走没走、失败 code、总轮数 —— 下次报障能直接定性。
        console.warn("[jusuanhub] 取片失败（无状态码）", {
            url: absolute,
            code: (reported as { code?: string } | null | undefined)?.code || "",
            rounds: roundsRun,
            rangeTried: Boolean(proxied),
            rangeError: rangeError instanceof Error ? rangeError.message : String(rangeError || ""),
        });
        throw new Error(apiText("videoDownloadInterrupted", { rounds: roundsRun }));
    }
    const reason = reported instanceof Error && reported.message ? reported.message : "下载失败";
    throw new Error(apiText("videoDownloadIncomplete", { reason }));
}

/**
 * 校验「拿到的字节是能播的 MP4」。这一步是把 Chrome 那句
 * `DEMUXER_ERROR_COULD_NOT_OPEN` 拆成可定位的原因：
 *  · 文本响应（401 的 JSON / 代理错误页）→ 直接把响应内容带出来；
 *  · 缺 `moov`（下载被截断）→ 说明还没写完/传输中断，让上层重试；
 *  · 不是 MP4 容器 → 报「返回的不是 MP4」。
 */
async function assertJusuanhubPlayableMp4(input: Blob): Promise<Blob> {
    const headBytes = await input.slice(0, Math.min(input.size, 1 << 20)).arrayBuffer();
    const tailBytes = await input.slice(Math.max(0, input.size - (1 << 20))).arrayBuffer();
    const head = new Uint8Array(headBytes);
    const tail = new Uint8Array(tailBytes);
    if (looksLikeTextPayload({ head, contentType: input.type })) {
        const text = new TextDecoder().decode(head).replace(/\s+/g, " ").trim().slice(0, 160);
        throw definitiveDownloadError(text || apiText("videoDownloadFailed"));
    }
    const verdict = inspectJusuanhubMp4({ size: input.size, head, tail });
    if (verdict.ok) return input;
    throw definitiveDownloadError(
        verdict.reason === "empty"
            ? apiText("videoDownloadEmpty")
            : verdict.reason === "missing_moov"
              ? apiText("videoDownloadTruncated", { bytes: input.size })
              : apiText("videoDownloadNotMp4", { bytes: input.size }),
    );
}

/** 打上标记：这个错误已经说清「字节哪里不对」，调用方不必再套一层笼统文案。 */
function definitiveDownloadError(message: string): Error {
    const error = new Error(message) as Error & { jusuanhubDefinitive?: boolean };
    error.jusuanhubDefinitive = true;
    return error;
}

export async function requestVideoGeneration(config: AiConfig, prompt: string, references: ReferenceImage[] = [], options?: RequestOptions): Promise<VideoGenerationResult> {
    const billedConfig = applyAdminVideoParams(config);
    const selectedModel = (billedConfig.model || billedConfig.videoModel).trim();
    await assertVideoDurationInRange(billedConfig);
    let billingJobId = "";
    return withChargedGeneration(
        // 计费要带渠道（同名模型不同渠道单价不同），所以传完整的 `渠道ID::模型名`。
        selectedModel,
        "video",
        1,
        async () => {
            const requestConfig = billingJobId ? { ...billedConfig, billingJobId } : billedConfig;
            let creating = true;
            try {
                const task = await createVideoGenerationTask(requestConfig, prompt, references, options);
                creating = false;
                options?.onTaskCreated?.(task);
                return resumeVideoGeneration(requestConfig, task, options);
            } catch (error) {
                if (creating && isDefinitiveVideoCreateRejection(error)) {
                    const rejection = videoCreateRejected(error instanceof Error ? error.message : String(error));
                    throw rejection;
                }
                throw error;
            }
        },
        {
            resolution: videoChargeResolution(billedConfig.vquality),
            seconds: videoChargeSeconds(billedConfig.videoSeconds),
            onCharged: (jobId) => {
                billingJobId = jobId;
                options?.onBillingJobCreated?.(jobId);
            },
            // 只有创建阶段尚未受理的确定性 4xx 才退款。
            // failed / cancelled 已由上游受理，不走这里。
            refundOnError: (error) => isMarkedVideoError(error, "videoCreateRejected"),
        },
    );
}

/**
 * 用已有上游 task id 继续轮询 / 取成片，**不再重新提交**（不扣第二次费用）。
 * 前台卡在「生成中」但后台其实已出片时，走这里。
 */
export async function resumeVideoGeneration(config: AiConfig, task: VideoGenerationTask, options?: RequestOptions): Promise<VideoGenerationResult> {
    const startedAt = Date.now();
    while (Date.now() - startedAt < VIDEO_POLL_MAX_WAIT_MS) {
        if (options?.signal?.aborted) throw new DOMException("Aborted", "AbortError");
        const state = await pollVideoGenerationTask(config, task, options);
        if (state.status === "completed") return state.result;
        // 上游 failed / cancelled 不打退款标记：任务已被受理，不能按「没生成」退预扣。
        if (state.status === "failed") throw new Error(state.error);
        await delay(VIDEO_POLL_INTERVAL_MS, options?.signal);
    }
    throw new Error(apiText("videoTimeout", { provider: "" }));
}

export async function createVideoGenerationTask(config: AiConfig, prompt: string, references: ReferenceImage[] = [], options?: RequestOptions): Promise<VideoGenerationTask> {
    const selectedModel = (config.model || config.videoModel).trim();
    // 今日额度已用完的模型：**根本不发请求**（qf 这类按日发额度的渠道，派过去只会秒失败）。
    return withModelQuotaGuard(config, selectedModel, () => createVideoGenerationTaskInner(config, prompt, references, options));
}

async function createVideoGenerationTaskInner(config: AiConfig, prompt: string, references: ReferenceImage[] = [], options?: RequestOptions): Promise<VideoGenerationTask> {
    config = applyAdminVideoParams(config);
    await assertVideoDurationInRange(config);
    const selectedModel = (config.model || config.videoModel).trim();
    const requestConfig = resolveModelRequestConfig(config, selectedModel);
    const script = resolveModelScript(config, selectedModel);
    // Pre-compress oversized local references before dispatch so no path sends a body
    // that trips the Vercel ~4.5MB serverless cap (HTTP 413 "请求实体过大").
    const safeReferences = await compressVideoReferences(references);
    // WorkBuddy local file-queue VideoGen — no API key; runs on this machine only.
    if (isMioraQueueBaseUrl(requestConfig.baseUrl)) {
        return createMioraVideoTask(requestConfig, selectedModel, prompt, safeReferences, options);
    }
    // work-fisher 必须在所有「按模型名猜形状」的启发式之前：它挂的 `rh-*-h3-*` 工作流模型
    // 会被 `isRelayMiniMaxH3Video` 抢走，套上 CometAPI 形状后上游收不到 prompt。
    if (isWorkFisherVideoHost(requestConfig.baseUrl)) {
        assertVideoConfig(requestConfig, requestConfig.model);
        return createWorkFisherVideoTask(requestConfig, selectedModel, prompt, safeReferences, options);
    }
    // 聚算 Hub（`*.jusuanhub.com`）必须同样放在所有「按模型名猜形状」的启发式之前：
    // 它的 `minimax-h3` 会被 `isRelayMiniMaxH3Video` 命中，套上 CometAPI 形状后打到 /videos 只会 404。
    if (isJusuanhubMediaBaseUrl(requestConfig.baseUrl)) {
        assertVideoConfig(requestConfig, requestConfig.model);
        return createJusuanhubVideoTask(requestConfig, selectedModel, prompt, safeReferences, options);
    }
    // 灰苗 Huimiao（`www.huimiaovip.com`）：原生 `/v1/videos/generations` 契约 ——
    // 严格 JSON（多一个字段就 400）、必须带 `Idempotency-Key`、成片 `/videos/{id}/content` 要 Bearer。
    // 站上 28 个模型全是视频，所以按 **host 全量分流**（模型级脚本仍让位给脚本）；
    // 分辨率 / 秒数 / 画幅 / 参考上限在提交前用 `GET /v1/models` 实时校正。
    // 🔴 必须排在通用 OpenAI `/videos` 之前：它没有 CORS 头，落到通用 multipart 形状只会全灭。
    if (isHuimiaovipVideoHost(requestConfig.baseUrl || "") && !script) {
        assertVideoConfig(requestConfig, requestConfig.model);
        return createHuimiaovipVideoTask(requestConfig, selectedModel, prompt, safeReferences, options);
    }
    // AI Masker（`vip.aimasker.com`）：目录 `GET /v1/models?intake=open` →
    // `POST /v1/videos`（`metadata.references` 优先公网 **url**；上游拒收 url 时再退回 assetId 导入）。
    // 站上只有视频模型，按 **host 全量分流**；模型级脚本仍让位给脚本。
    // 🔴 两个必须记住的点：
    //   1. CORS 实测：`OPTIONS /v1/videos` 直接回 **401 且没有任何 `Access-Control-*`** ——
    //      浏览器直连连预检都过不去，提交 / 轮询 / 素材一律 `forceProxyApiUrl`。
    //   2. 素材兜底路径是 `/api/v1/assets`（带 `/api` 前缀），**不能**用 `buildApiUrl`（它会补 `/v1`，
    //      拼出来是 `/v1/api/v1/assets` 直接 404），见 `aimaskerSiteUrl()`。
    if (isAimaskerVideoHost(requestConfig.baseUrl || "") && !script) {
        assertVideoConfig(requestConfig, requestConfig.model);
        return createAimaskerVideoTask(requestConfig, selectedModel, prompt, safeReferences, options);
    }
    // hfsyapi（`www.hfsyapi.cn`）：自建 `/v1/video/create` + `/v1/video/query/{id}`。
    // 🔴 2026-12-07 实测：`POST /v1/videos` 对 `sd-*` 一律 **501 API not implemented**
    // （老代码就是死在这里），只有 `/v1/video/create` 认。`video-upscale` 也走同一端点，
    // 但它不吃 prompt，所以留给 `requestVideoUpscale` 单独处理，这里排除。
    if (isHfsyapiHost(requestConfig.baseUrl || "") && isHfsyVideoCreateModel(selectedModel) && !isHfsyUpscaleModel(selectedModel) && !script) {
        assertVideoConfig(requestConfig, requestConfig.model);
        return createHfsyVideoTask(requestConfig, selectedModel, prompt, safeReferences, options);
    }
    // 超分模型不是「文生视频」模型：选它点生成只会掉进通用端点，回一堆看不懂的参数错。
    // 两条超分路由各自只认 `requestVideoUpscale`（要一条源视频），这里先把话说清楚。
    if (!script && isHfsyVideoUpscaleModel(selectedModel) && isHfsyapiHost(requestConfig.baseUrl || "")) {
        throw new Error("video-upscale 是视频超分模型：请在视频节点用「超分」功能并指定一条源视频（4–60 秒 / 24–60 FPS），不能当文生视频用。");
    }
    if (!script && isVolcEnhanceUpscaleModel(selectedModel) && isAicostJsonVideoHost(requestConfig.baseUrl || "")) {
        throw new Error(`${modelOptionName(selectedModel)} 是视频超分模型：请在视频节点用「超分」功能并指定一条源视频，不能当文生视频用。`);
    }
    // coze.mqnuo.com（New API「金蚂蚁」）：严格按 /api-docs.html 的 openai-video 契约提交
    // POST /v1/videos JSON（参考素材 images/audios/videos data URI 字符串数组，不是 multipart input_reference）。
    // 轮询复用 pollOpenAIVideoTask（GET /videos/{id} + /content 带 Bearer，与文档一致）。
    if (isCozeMqnuoVideoHost(requestConfig.baseUrl || "") && !script) {
        assertVideoConfig(requestConfig, requestConfig.model);
        return createCozeMqnuoVideoTask(requestConfig, selectedModel, prompt, safeReferences, options);
    }
    // 通联平台（*.apipath.top）的 MiniMax-H3 系列：平台异步视频任务契约（POST /v1/video/generations
    // 提交回 { task_no }，轮询 GET /v1/tasks/{task_no}）。`MiniMax-H3-…` 名字会被
    // isRelayMiniMaxH3Video 命中套上 CometAPI 形状（WxH size / metadata.content），字段全不对，
    // 所以必须像聚算 / work-fisher 一样按 host 先分流。
    if (isApipathH3Video(requestConfig, selectedModel)) {
        assertVideoConfig(requestConfig, requestConfig.model);
        return createApipathH3VideoTask(requestConfig, selectedModel, prompt, safeReferences, options);
    }
    // 通联目录模型（Seedance / Vidu / Magi 等）：同一套 /video/generations + /tasks 契约，
    // 但时长 / 画幅 / 分辨率 / 参考素材上限按模型白名单，不能落到 OpenAI /videos。
    if (isApipathVideoHost(requestConfig.baseUrl || "") && isApipathCatalogVideoModel(selectedModel)) {
        assertVideoConfig(requestConfig, requestConfig.model);
        return createApipathCatalogVideoTask(requestConfig, selectedModel, prompt, safeReferences, options);
    }
    // 映流 scenora.ink：必须先 quote 再 generations，轮询 /videos/{id}，成片走鉴权 /content。
    // 落到 OpenAI /videos 会 404；缺报价字段会 400。
    // 🔴 2026-12-06：原来是 `host && 静态白名单`，而目录是 `GET /v1/models` 实时给的
    // （seedance-2.0-720p / seedance-2.5-* / wan3-* / magi-* 几十款），静态表只登记了两三个 ——
    // 白名单外的模型全落到通用 OpenAI 形状去 POST `/v1/videos`，上游就回那句
    // 「Use POST /v1/videos/generations with the standard API request format」。
    // 现在按 host 全量分流（映流没有图/音/文接口，站上模型只有视频）；分辨率 / 秒数 / 画幅
    // 在提交前用 `/v1/models` 校正。只有「模型级脚本」存在时才让位给脚本（那是显式覆盖）。
    if (isScenoraVideoHost(requestConfig.baseUrl || "") && !script) {
        assertVideoConfig(requestConfig, requestConfig.model);
        return createScenoraVideoTask(requestConfig, selectedModel, prompt, safeReferences, options);
    }
    // Metaso MiniMax-H3 must use OpenAI /videos before any AutoDL ComfyUI heuristic.
    if (isMetasoH3Video(requestConfig, selectedModel)) {
        assertVideoConfig(requestConfig, requestConfig.model);
        return createOpenAIVideoTask(requestConfig, selectedModel, prompt, safeReferences, options);
    }
    // Seedance.nz `zhenzhen-video-muse`: fixed 10s/720p/audio, refs as JSON `images[]` (no multipart),
    // so it must not fall through to the generic OpenAI shape (which posts `input_reference` files).
    if (isZhenzhenMuseVideoModel(selectedModel)) {
        return createMuseVideoTask(requestConfig, selectedModel, prompt, safeReferences, options);
    }
    // Seedance.nz 上的 MiniMax H3 ComfyUI 系：`metadata` 契约（/v1/video/generations）。
    // 必须排在通用 OpenAI 路径之前 —— `isRelayMiniMaxH3Video` 会命中 `minimax-h3`，
    // 套上 CometAPI 形状后 ratio / resolution 全不对（400 Aspect ratio must be 16:9 or 9:16…）。
    if (isSeedanceVideoHost(requestConfig.baseUrl) && isWorkFisherH3ComfyuiModel(selectedModel)) {
        assertVideoConfig(requestConfig, requestConfig.model);
        return createSeedanceH3ComfyuiVideoTask(requestConfig, selectedModel, prompt, safeReferences, options);
    }
    // 星桥目录模型（KL-magi / seedance2.0-fast-oy / seedance2.0-fast-bw / seedance2.5-ip 等）：JSON `/v1/videos` +
    // `images`/`videos`/`audios` 字符串数组，时长/画幅/分辨率按型号白名单；落到 OpenAI multipart
    // 会被 Go 端 bool 反序列化炸掉，且 Seedance 2.5 会被通用路径误夹到 4–15 秒。
    if (isXingqiaoVideoHost(requestConfig.baseUrl || "") && isXingqiaoCatalogVideoModel(selectedModel)) {
        assertVideoConfig(requestConfig, requestConfig.model);
        return createJsonReferenceVideoTask(requestConfig, selectedModel, prompt, safeReferences, options);
    }
    // 满血 manxueapi.com 目录（`1ren-dance-2.5-2` 等）：JSON `/v1/videos`，字段是
    // `duration`/`ratio`/`mode`（不是 seconds/aspect_ratio）；参考素材只要 HTTPS 直链。
    // 落到通用 multipart / aicost 形状会 400（缺 mode、字段名不对）。
    if (isManxueVideoHost(requestConfig.baseUrl || "") && isManxueCatalogVideoModel(selectedModel)) {
        assertVideoConfig(requestConfig, requestConfig.model);
        return createManxueCatalogVideoTask(requestConfig, selectedModel, prompt, safeReferences, options);
    }
    // Haoji（haoji.io）：JSON `/v1/videos` 拒收未声明字段；参考素材必须是
    // `reference_images: [{ image_url }]`。落到通用 OpenAI 形状会带 watermark / images，直接 400。
    // `seedance-2.5` 在其它渠道另有规格，所以只认 Haoji 主机；`happywan*` / `pixverse-v7` 名字不撞车。
    if (shouldUseHaojiVideoAdapter(requestConfig.baseUrl || "", selectedModel) && !script) {
        assertVideoConfig(requestConfig, requestConfig.model);
        return createHaojiVideoTask(requestConfig, selectedModel, prompt, safeReferences, options);
    }
    // 星桥（xingqiaoai.top）的 `minimaxh3`：`/v1/videos` 契约 —— 参考图走 JSON `images`（**字符串数组**，
    // URL 或 Data URL）或 multipart 重复 `input_reference` 文件；查询响应里**没有直链**，完成后
    // 必须下载 `/v1/videos/{id}/content`。落到下面的 relay-H3 形状参考图会被整包丢掉（`input_reference`
    // 是个对象，文档明说不收），轮询也会因「completed 但响应里没有 URL」报错（2026-11-21 用户实测）。
    if (isXingqiaoH3Video(requestConfig, selectedModel)) {
        assertVideoConfig(requestConfig, requestConfig.model);
        return createXingqiaoH3VideoTask(requestConfig, selectedModel, prompt, safeReferences, options);
    }
    // APIMart `muse-video-ext`：另一套契约（/videos/generations + /tasks/{id} + image_urls），
    // 落到下面的 OpenAI 形状会 404/400，所以必须在通用路径之前单独分流。
    if (isApimartMuseVideoModel(selectedModel)) {
        return createApimartMuseVideoTask(requestConfig, selectedModel, prompt, safeReferences, options);
    }
    // Built-in AutoDL ComfyUI path owns resolution/ref_audio mapping. Never let a stale
    // channel script omit ref_audio_0 and surface "模型调用脚本执行失败".
    if (shouldUseAutodlComfyVideoBuiltin(selectedModel, requestConfig.baseUrl, script)) {
        return createAutodlComfyVideoTask(requestConfig, selectedModel, prompt, safeReferences, options);
    }
    if (runningHubOrigin(requestConfig.baseUrl)) {
        const channel = resolveModelChannel(config, selectedModel);
        const workflowId = pickRunningHubWorkflowId({
            baseUrl: requestConfig.baseUrl || channel.baseUrl,
            model: requestConfig.model || modelOptionName(selectedModel),
            script,
            channelName: channel.name,
            siblingModels: channel.models,
        });
        if (!workflowId) throw new Error(apiText("runningHubWorkflowFetchFailed", { model: requestConfig.model || modelOptionName(selectedModel) || "空" }));
        return createRunningHubVideoTask(requestConfig, workflowId, script, prompt, safeReferences, options);
    }
    // Native ComfyUI cloud/server: model script = Export Workflow (API) JSON.
    if (shouldUseNativeComfyUi(requestConfig.baseUrl, selectedModel, script) || parseComfyApiWorkflow(script)) {
        return createNativeComfyUiVideoTask(requestConfig, selectedModel, script, prompt, safeReferences, options);
    }
    if (script) return createPluginVideoTask(requestConfig, selectedModel, script, prompt, safeReferences, options);
    // Gemini / Veo 原生格式：predictLongRunning + 轮询 operation（不依赖用户手写模型脚本）。
    if (requestConfig.apiFormat === "gemini") {
        return createGeminiVeoVideoTask(requestConfig, selectedModel, prompt, safeReferences, options);
    }
    assertVideoConfig(requestConfig, requestConfig.model);
    return createOpenAIVideoTask(requestConfig, selectedModel, prompt, safeReferences, options);
}

export async function pollVideoGenerationTask(config: AiConfig, task: VideoGenerationTask, options?: RequestOptions): Promise<VideoGenerationTaskState> {
    const state = await pollVideoGenerationTaskInner(config, task, options);
    if (state.status !== "failed") return state;
    /**
     * 🔴 注意这里**只记账、不拦**：任务已经提交出去了，正在跑的轮询不能被停用闸门打断，
     * 否则一条快要好的成片会被自己判死。停用只作用于「下一次提交」。
     */
    const lock = task.model ? noteModelQuotaFailure(config, task.model, state.error) : null;
    if (!lock) return state;
    return { status: "failed", error: `${state.error}\n\n${describeQuotaLock(lock)}` };
}

async function pollVideoGenerationTaskInner(config: AiConfig, task: VideoGenerationTask, options?: RequestOptions): Promise<VideoGenerationTaskState> {
    if (task.provider === "plugin") {
        const result = pluginVideoResults.get(task.id);
        return result ? { status: "completed", result } : { status: "failed", error: apiText("pluginVideoExpired") };
    }
    const resolved = resolveModelRequestConfig(config, task.model);
    // 聚算任务把 Key 钉在任务上（多 Key 随机只发生在提交那一次）：这里沿用它，别重新随机。
    const requestConfig = task.apiKey && task.apiKey !== resolved.apiKey ? { ...resolved, apiKey: task.apiKey } : resolved;
    // AutoDL Comfy：提交后只回 task_id，查 `/comfyui/comfyui_workflow/result/{id}`；不走 OpenAI /videos。
    if (task.provider === "autodl") return pollAutodlComfyVideoTask(requestConfig, task, options);
    assertVideoConfig(requestConfig, requestConfig.model);
    // 聚算 Hub：查询端点是 `/v1/jobs/{id}`，不是 `/videos/{id}`（后者只会 404）。
    if (task.provider === "jusuanhub") return pollJusuanhubVideoTask(requestConfig, task, options);
    // 通联平台 apipath：查平台通用口 `/v1/tasks/{task_no}`（完成态是 succeeded，不是 completed）。
    if (task.provider === "apipath") return pollApipathVideoTask(requestConfig, task, options);
    // 映流 scenora：查 `/videos/{id}`（completed），再鉴权下载 `/videos/{id}/content`。
    if (task.provider === "scenora") return pollScenoraVideoTask(requestConfig, task, options);
    // 灰苗 huimiao：查 `/videos/generations/{id}`，完成态读 `download_url`，取片同样要 Bearer。
    if (task.provider === "huimiao") return pollHuimiaovipVideoTask(requestConfig, task, options);
    // AiMasker：查 `/videos/{id}`（queued / in_progress / completed / failed），
    // 完成态读 `video_url`（第三方直链，**不能带本站 Authorization**）。
    if (task.provider === "aimasker") return pollAimaskerVideoTask(requestConfig, task, options);
    // hfsy：查 `/video/query/{id}`（`fail_reason` 在 data 同级），完成态读 `data.video_url`
    // （`data.detail.url` 是同一份副本，**没有 `result_url`** —— 2026-12-07 实测）。
    if (task.provider === "hfsy") return pollHfsyVideoTask(requestConfig, task, options);
    // muse 走自己的查询端点（`/video/generations/{id}`，结果在 `data.result_url`）。
    if (isZhenzhenMuseVideoModel(task.model)) return pollMuseVideoTask(requestConfig, task, options);
    // Seedance H3 ComfyUI 系与 muse 同一套查询端点 / 结果字段（`data.status` → `data.result_url`）。
    if (isSeedanceVideoHost(requestConfig.baseUrl) && isWorkFisherH3ComfyuiModel(task.model)) return pollMuseVideoTask(requestConfig, task, options);
    // APIMart muse 查的是 `/tasks/{id}`（`data.result.videos[0].url[0]`）。
    if (isApimartMuseVideoModel(task.model)) return pollApimartMuseVideoTask(requestConfig, task, options);
    // 星桥（H3 + 目录模型）：查询响应通常没有直链，completed 后必须下载 `/videos/{id}/content`
    // （含 CORS 代理兜底）；别落到通用 poll 只试一次直连 content。
    if (isXingqiaoVideoHost(requestConfig.baseUrl || "") && (isXingqiaoH3Video(requestConfig, task.model) || isXingqiaoCatalogVideoModel(task.model))) {
        return pollXingqiaoH3VideoTask(requestConfig, task, options);
    }
    // Haoji：完成态可能先给直链；`delivery.available === false` 时继续查。没有直链再拉 `/content?proxy=1`。
    if (shouldUseHaojiVideoAdapter(requestConfig.baseUrl || "", task.model)) {
        return pollHaojiVideoTask(requestConfig, task, options);
    }
    return pollOpenAIVideoTask(requestConfig, task, options);
}

/**
 * Pre-compress oversized local reference images before any video path sends them.
 * Remote public URLs are left untouched (they don't occupy request-body bytes). Local
 * data URLs / blob images larger than ~700KB are re-encoded to a bounded JPEG so the
 * final request body stays well under the Vercel ~4.5MB serverless cap (413).
 */
async function compressVideoReferences(references: ReferenceImage[]): Promise<ReferenceImage[]> {
    if (!references.length) return references;
    const count = references.length;
    const maxBytes = Math.min(650_000, Math.floor(2_200_000 / count));
    const out: ReferenceImage[] = [];
    for (const image of references) {
        try {
            // Keep existing remote URLs as-is — they are referenced by URL, not inlined.
            const existingRemote = [image.url, image.dataUrl].map((v) => String(v || "").trim()).find((v) => isPublicHttpUrl(v) && !/^blob:/i.test(v));
            if (existingRemote) {
                out.push(image);
                continue;
            }
            const dataUrl = await imageToDataUrl(image);
            if (!dataUrl?.startsWith("data:image/")) {
                out.push(image);
                continue;
            }
            if (getDataUrlByteSize(dataUrl) <= 700_000) {
                out.push(image);
                continue;
            }
            const compressed = await compressReferenceDataUrl(dataUrl, count, { maxEdge: 1280, maxBytes });
            out.push({ ...image, dataUrl: compressed });
        } catch {
            out.push(image);
        }
    }
    return out;
}

async function createMioraVideoTask(
    config: AiConfig,
    model: string,
    prompt: string,
    references: ReferenceImage[],
    options?: RequestOptions,
): Promise<VideoGenerationTask> {
    if (!config.baseUrl.trim()) throw new Error(apiText("baseUrlRequired"));
    const { files } = await runMioraGeneration({
        type: "video",
        prompt,
        references,
        size: config.size,
        vquality: config.vquality,
        signal: options?.signal,
    });
    const videoUrl =
        files.find((url) => /\.(mp4|webm|mov)(\?|$)/i.test(url)) ||
        files.find((url) => url.includes("/api/miora/media")) ||
        files[0];
    if (!videoUrl) throw new Error("WorkBuddy 未返回可用视频");
    const blob = await mediaUrlToBlob(videoUrl, options?.signal);
    const id = nanoid();
    pluginVideoResults.set(id, { blob, mimeType: blob.type || "video/mp4" });
    return { id, provider: "plugin", model };
}


async function createGeminiVeoVideoTask(
    config: AiConfig,
    model: string,
    prompt: string,
    references: ReferenceImage[],
    options?: RequestOptions,
): Promise<VideoGenerationTask> {
    if (!config.baseUrl.trim()) throw new Error(apiText("baseUrlRequired"));
    if (!config.apiKey.trim()) throw new Error(apiText("apiKeyRequired"));
    if (!model.trim()) throw new Error(apiText("videoModelRequired"));

    const baseUrl = config.baseUrl.trim().replace(/\/+$/, "");
    const headers = {
        "Content-Type": "application/json",
        "x-goog-api-key": config.apiKey,
        Authorization: `Bearer ${config.apiKey}`,
    };
    const instance: Record<string, unknown> = { prompt };
    const first = references[0];
    if (first) {
        try {
            const dataUrl = await imageToDataUrl(first);
            const match = String(dataUrl || "").match(/^data:([^;]+);base64,(.+)$/);
            if (match) {
                instance.image = { bytesBase64Encoded: match[2], mimeType: match[1] };
            }
        } catch (error) {
            console.warn("[gemini-veo] reference image skipped", error);
        }
    }
    const ratio = normalizeVideoRatio(config.size);
    const submitUrl = proxyApiUrl(`${baseUrl}/v1beta/models/${encodeURIComponent(model)}:predictLongRunning`);
    const submit = await axios.post<{ name?: string }>(
        submitUrl,
        { instances: [instance], parameters: { aspectRatio: ratio || "16:9" } },
        { headers, signal: options?.signal, timeout: 120_000 },
    );
    const operationName = String(submit.data?.name || "").trim();
    if (!operationName) throw new Error(i18n.t("modelPlugin.templates.geminiNoVideoUri"));

    const started = Date.now();
    while (Date.now() - started < VIDEO_POLL_MAX_WAIT_MS) {
        if (options?.signal?.aborted) throw new DOMException("Aborted", "AbortError");
        await delay(5000, options?.signal);
        const opPath = operationName.startsWith("operations/") || operationName.includes("/") ? operationName : `operations/${operationName}`;
        const pollUrl = proxyApiUrl(`${baseUrl}/v1beta/${opPath}`);
        const poll = await axios.get<{
            done?: boolean;
            error?: { message?: string };
            response?: { generateVideoResponse?: { generatedSamples?: Array<{ video?: { uri?: string } }> } };
        }>(pollUrl, { headers, signal: options?.signal, timeout: 60_000 });
        if (poll.data?.error?.message) throw new Error(poll.data.error.message);
        if (!poll.data?.done) continue;
        const uri = poll.data?.response?.generateVideoResponse?.generatedSamples?.[0]?.video?.uri;
        if (!uri) throw new Error(i18n.t("modelPlugin.templates.geminiNoVideoUri"));
        const keyed = uri.includes("key=") ? uri : `${uri}${uri.includes("?") ? "&" : "?"}key=${encodeURIComponent(config.apiKey)}`;
        const blob = await mediaUrlToBlob(keyed, options?.signal);
        const id = nanoid();
        pluginVideoResults.set(id, { blob, mimeType: blob.type || "video/mp4", url: keyed });
        return { id, provider: "plugin", model };
    }
    throw new Error(i18n.t("modelPlugin.templates.geminiNoVideoUri"));
}

async function createPluginVideoTask(config: AiConfig, model: string, script: string, prompt: string, references: ReferenceImage[], options?: RequestOptions): Promise<VideoGenerationTask> {
    if (!config.baseUrl.trim()) throw new Error(apiText("baseUrlRequired"));
    if (!config.apiKey.trim()) throw new Error(apiText("apiKeyRequired"));
    const refs = await Promise.all(
        references.slice(0, 9).map(async (image, _index, list) => {
            const resolved = await resolveAutodlComfyReferenceUrl(image, Math.min(9, list.length || 1), options?.signal);
            return resolved;
        }),
    );
    const ratio = normalizeVideoRatio(config.size);
    const pixelSize = normalizeVideoSize(config.size);
    const h3Comfy = isAutodlH3ComfyVideoModel(model, config.baseUrl);
    const normalizedSeconds = h3Comfy
        ? normalizeAutodlH3Duration(config.videoSeconds, model)
        : isSeedanceVideoModel(model)
          ? normalizeSeedanceSeconds(config.videoSeconds)
          : normalizeVideoSeconds(config.videoSeconds, config);
    const seconds = String(providerVideoSeconds(config, normalizedSeconds));
    const manualResolutions = manualVideoResolutions(config);
    const configuredResolution = manualResolutions.length
        ? (manualResolutions.find((item) => videoChargeResolution(item) === videoChargeResolution(config.vquality)) || manualResolutions[0])
        : config.vquality;
    const resolution = submitVideoResolution(config, h3Comfy ? normalizeAutodlH3Resolution(configuredResolution, model, config.size) : normalizeVideoResolution(configuredResolution));
    // Seedance / Doubao scripts often bind `size` into the API `ratio` field by mistake.
    // For those models, pass the ratio enum in both `ratio` and `size`.
    const seedance = isSeedanceVideoModel(model);
    const result = videoPluginResult(
        await runModelPlugin({
            capability: "video",
            script,
            config,
            prompt,
            images: refs,
            params: {
                seconds,
                duration: Number(seconds) || seconds,
                size: seedance ? ratio : pixelSize,
                pixelSize,
                resolution,
                ratio,
                aspect_ratio: ratio,
                generateAudio: boolConfig(config.videoGenerateAudio, true),
                watermark: boolConfig(config.videoWatermark, false),
                audios: await resolveAutodlComfyAudioUrls(options?.referenceAudios || [], options?.signal),
            },
            signal: options?.signal,
        }),
    );
    const id = nanoid();
    pluginVideoResults.set(id, result);
    return { id, provider: "plugin", model };
}

/**
 * RunningHub official workflow API. Model name = workflowId.
 * SelfLift / Singularity and similar shared graphs: paste Export Workflow (API) JSON into the model
 * script when the shared workflow denies API access.
 */
async function createRunningHubVideoTask(
    config: AiConfig,
    model: string,
    script: string,
    prompt: string,
    references: ReferenceImage[],
    options?: RequestOptions,
): Promise<VideoGenerationTask> {
    if (!config.baseUrl.trim()) throw new Error(apiText("baseUrlRequired"));
    const refs = await Promise.all(
        references.slice(0, 8).map(async (image) => {
            try {
                const dataUrl = await imageToDataUrl(image);
                return dataUrl?.startsWith("data:") || /^https?:\/\//i.test(dataUrl || "") ? dataUrl : "";
            } catch {
                return "";
            }
        }),
    );
    const audioSources = await resolveNativeComfyAudioSources(options?.referenceAudios || [], options?.signal);
    // 文武双全 (YZ金鱼) is the only RunningHub family whose graph exposes `ref_videos.ref_video_0`.
    // Scoped to it so every other model keeps its image+audio-only payload (and never pays for an
    // upload it cannot place). A clip the user wired but we cannot read must fail loudly instead of
    // rendering something unrelated.
    const requestedVideos = options?.referenceVideos || [];
    const videoSources = isMinimaxH3YzjinyuWorkflowId(model) ? await resolveRunningHubVideoSources(requestedVideos, options?.signal) : [];
    if (requestedVideos.length && isMinimaxH3YzjinyuWorkflowId(model) && !videoSources.length) throw new Error(apiText("referenceVideoReadFailed"));
    const result = await runRunningHubWorkflow({
        baseUrl: config.baseUrl,
        apiKey: config.apiKey,
        apiKeys: config.apiKeys,
        model,
        script,
        prompt,
        size: config.size,
        seconds: config.videoSeconds,
        // Singularity / HD Dynamic / Fisher / 文武双全 / 八月文戏: canvas vquality → ResolutionSelector megapixels mapping.
        ...(isMinimaxH3SingularityWorkflowId(model) ||
        isMinimaxH3SingularityLightAiAppId(model) ||
        isMinimaxH3HdDynamicWorkflowId(model) ||
        isMinimaxH3FisherWorkflowId(model) ||
        isWorkFisherLightAiAppId(model) ||
        isMinimaxH3YzjinyuWorkflowId(model) ||
        isMinimaxH3WenxiWorkflowId(model)
            ? { resolution: submitVideoResolution(config, config.vquality) }
            : {}),
        ...(isMinimaxH3FisherWorkflowId(model) ? { fisherMode: config.videoFisherMode } : {}),
        // 韩语人声 / 硬字幕 / 多余台词的共同源头就是 279 号 `MysticXXX_MMH3-V1` LoRA，
        // 默认 0 = 关（纯官方 H3，中文、不烧字、不自己加台词）。要韩剧质感再从面板拖回去。
        // 轻量 AI App `211550…` 同样暴露 279.strength_model，一并传档位。
        // 用 workflowId（本函数的 model 参数）判断；配置里的展示名可能不含数字 id。
        ...(isMinimaxH3FisherWorkflowId(model) ||
        isWorkFisherLightAiAppId(model) ||
        isMinimaxH3SingularityLightAiAppId(model) ||
        isMinimaxH3WenxiLowWorkflowId(model)
            ? { fisherLoraStrength: config.videoFisherLoraStrength ?? "0" }
            : {}),
        // 「提交视觉风格字段」（默认 off）：off 时 `视觉风格：…` 整行不进提示词 —— H3 会把那段中文
        // 当旁白念出来（2026-10-25 第八次报障）。on 时只丢字段名、值照发，给用户做 A/B。
        ...(isMinimaxH3FisherWorkflowId(model) ? { fisherStyleFields: config.videoFisherStyleFields || "off" } : {}),
        // RunningHub Standard / Plus / Ultra → instanceType default|plus|ultra（轻量 App / Fisher / Singularity 轻量）。
        ...(isMinimaxH3FisherWorkflowId(model) || isWorkFisherLightAiAppId(model) || isMinimaxH3SingularityLightAiAppId(model)
            ? { instanceType: config.videoRhInstanceType || "default" }
            : {}),
        media: "video",
        referenceDataUrls: refs.filter(Boolean),
        // Timbre / voice reference: uploaded and written into `ref_audios.ref_audio_*` by the
        // RunningHub adapter. Without this the audio node on the canvas did nothing at all.
        referenceAudioDataUrls: audioSources,
        // Same story for a clip wired into the video node: written into `ref_videos.ref_video_0`.
        ...(videoSources.length ? { referenceVideoDataUrls: videoSources } : {}),
        signal: options?.signal,
    });
    const videoUrl = result.videos[0];
    if (!videoUrl) throw new Error(apiText("runningHubNoVideo"));
    const id = nanoid();
    /**
     * 去字幕：H3 会把硬字幕烧进画面（图里没有字幕节点、节点也没有字幕开关，连静音镜都照样出字），
     * 唯一可靠的办法是生成后重画一遍。
     *
     * 2026-10-26 用户要求：开关从 Fisher 专属组提到**通用视频设置**，默认**关**。所以这里的门
     * 不再是「模型是 Fisher」，而是「用户在这个节点/全局上开了一档」—— 谁开谁生效，默认一个字节不动。
     * 三档见 `SubtitleCropMode`（fill 切完放大回原尺寸 / crop 只切 / blur 模糊盖住）。
     * 裁切是「尽力而为」：拿不到字节 / 浏览器不支持录制 / 超时一律保持原片 —— 带字幕的片子也比没有片子强。
     */
    const cropMode = normalizeSubtitleCropMode(config.videoCropSubtitles);
    const cropped = cropMode
            ? await cropVideoBottomBand(
                  { url: videoUrl },
                  // 实时播放一遍才能保住音轨，所以超时按片长放宽，再留 30 秒余量。
                  { timeoutMs: (Math.max(1, Number(config.videoSeconds) || 10) + 30) * 1000, mode: cropMode },
              ).then((output) => {
                  console.info(
                      `[runninghub] ${model}: subtitle crop (${cropMode}) ${output ? `${output.width}x${output.height} ${output.mimeType}` : "skipped (kept original)"}`,
                  );
                  return output;
              })
            : null;
    // Storyboard-style workflows emit extra images next to the video (e.g. per-scene frames).
    // Carry them through so the canvas can place every output instead of dropping all but one.
    pluginVideoResults.set(
        id,
        cropped
            ? { blob: cropped.blob, mimeType: cropped.mimeType, ...(result.images.length ? { extraImages: result.images } : {}) }
            : { url: videoUrl, mimeType: "video/mp4", ...(result.images.length ? { extraImages: result.images } : {}) },
    );
    return { id, provider: "plugin", model };
}

/**
 * Native ComfyUI (/prompt) on a rented or proxied server.
 * Put Export Workflow (API) JSON into the model's script field.
 */
async function createNativeComfyUiVideoTask(
    config: AiConfig,
    model: string,
    script: string,
    prompt: string,
    references: ReferenceImage[],
    options?: RequestOptions,
): Promise<VideoGenerationTask> {
    if (!config.baseUrl.trim()) throw new Error(apiText("baseUrlRequired"));
    const workflow = parseComfyApiWorkflow(script);
    if (!workflow) throw new Error(apiText("comfyWorkflowRequired"));
    const refs = await Promise.all(
        references.slice(0, 8).map(async (image) => {
            try {
                const dataUrl = await imageToDataUrl(image);
                return dataUrl?.startsWith("data:") || /^https?:\/\//i.test(dataUrl || "") ? dataUrl : "";
            } catch {
                return "";
            }
        }),
    );
    const audioSources = await resolveNativeComfyAudioSources(options?.referenceAudios || [], options?.signal);
    try {
        const result = await runNativeComfyUiJob({
            baseUrl: config.baseUrl,
            apiKey: config.apiKey,
            workflow,
            workflowId: model,
            prompt,
            referenceDataUrls: refs.filter(Boolean),
            referenceAudioSources: audioSources,
            size: config.size,
            seconds: config.videoSeconds,
            vquality: config.vquality,
            steps: config.videoSteps,
            refImageSize: config.videoRefImageSize,
            samplerName: config.videoSamplerName,
            scheduler: config.videoScheduler,
            seedMode: config.videoSeedMode,
            seed: config.videoSeed,
            audioMode: config.videoAudioMode,
            signal: options?.signal,
        });
        const video = result.videos[0];
        if (!video?.blob) {
            if (result.images[0]?.dataUrl) {
                // Some workflows return image strips; surface a clear error for video capability.
                throw new Error(apiText("comfyNoVideo"));
            }
            throw new Error(apiText("comfyNoVideo"));
        }
        const id = nanoid();
        pluginVideoResults.set(id, { blob: video.blob, mimeType: video.mimeType });
        return { id, provider: "plugin", model };
    } catch (error) {
        if (error instanceof Error && (error.message.includes("comfy") || error.message.includes("ComfyUI"))) throw error;
        // Surface seetacloud / proxy 502 with the native job's own wording when present; otherwise
        // keep the short gateway label so users are not left with a bare Axios status string.
        if (axios.isAxiosError(error) && (error.response?.status === 401 || error.response?.status === 403)) {
            throw new Error(
                error.message?.includes("认证")
                    ? error.message
                    : `ComfyUI 认证失败（HTTP ${error.response.status}）。请确认渠道 API Key 后重试。`,
            );
        }
        if (axios.isAxiosError(error) && (error.response?.status === 502 || error.response?.status === 503 || error.response?.status === 504)) {
            throw new Error(
                error.message?.includes("网关") || error.message?.includes("H3-video") || error.message?.includes("DualClock")
                    ? error.message
                    : `${apiText("badGateway")}（ComfyUI / seetacloud）。请等待 30–60 秒后重试；若刚跑过重任务，勿连续提交。H3-video 双采建议 1080p（长时长更易占满显存），并确认已粘贴 U24 Export JSON。`,
            );
        }
        throw new Error(error instanceof Error ? error.message : apiText("requestFailed"));
    }
}

/** Resolve canvas audio (blob:/storageKey/http) into uploadable sources for native ComfyUI. */
async function resolveNativeComfyAudioSources(audios: ReferenceAudio[], signal?: AbortSignal): Promise<string[]> {
    const { getMediaBlob } = await import("@/services/file-storage");
    const out: string[] = [];
    for (const audio of audios.slice(0, 3)) {
        const url = String(audio.url || "").trim();
        const storageKey = String(audio.storageKey || "").trim();
        if (/^https?:\/\//i.test(url) && !/^blob:/i.test(url)) {
            out.push(url);
            continue;
        }
        if (url.startsWith("data:")) {
            out.push(url);
            continue;
        }
        if (storageKey.includes(":")) {
            try {
                const blob = await getMediaBlob(storageKey);
                if (blob) {
                    out.push(await blobToDataUrl(blob.type.startsWith("audio/") ? blob : new Blob([blob], { type: audio.type || "audio/mpeg" })));
                    continue;
                }
            } catch {
                // fall through
            }
        }
        if (/^blob:/i.test(url)) {
            try {
                const response = await fetch(url, { signal });
                const blob = await response.blob();
                out.push(await blobToDataUrl(blob.type.startsWith("audio/") ? blob : new Blob([blob], { type: audio.type || "audio/mpeg" })));
                continue;
            } catch {
                // fall through
            }
        }
        if (url && !url.includes(":")) {
            // Unknown local path — skip rather than send a bad value.
            continue;
        }
    }
    return out;
}

/**
 * Resolve a canvas clip into an **uploadable data URL**. RunningHub's VHS loader takes a filename
 * inside the worker's input dir, so a remote URL cannot be handed through untouched the way an
 * image URL can — the bytes have to go up (same reason audio is resolved to a data URL).
 * Canvas clips live in IndexedDB under a `media:` storage key; anything else falls back to the
 * three-step fetch ladder the result download uses (COS/TOS buckets omit ACAO).
 */
async function resolveRunningHubVideoSources(videos: ReferenceVideo[], signal?: AbortSignal): Promise<string[]> {
    const video = videos[0];
    if (!video) return [];
    const type = video.type || "video/mp4";
    const url = String(video.url || "").trim();
    const storageKey = String(video.storageKey || "").trim();
    const asDataUrl = async (blob: Blob) => blobToDataUrl(blob.type.startsWith("video/") ? blob : new Blob([blob], { type }));
    if (storageKey.includes(":")) {
        try {
            const { getMediaBlob } = await import("@/services/file-storage");
            const blob = await getMediaBlob(storageKey);
            if (blob?.size) return [await asDataUrl(blob)];
        } catch {
            // fall through to the URL ladder
        }
    }
    if (/^data:video\//i.test(url)) return [url];
    if (/^blob:/i.test(url) || url.startsWith("/")) {
        try {
            const blob = await (await fetch(url, { signal })).blob();
            if (blob.size) return [await asDataUrl(blob)];
        } catch (error) {
            if (signal?.aborted) throw error;
        }
        return [];
    }
    if (!/^https?:\/\//i.test(url)) return [];
    for (const target of [...new Set([url, proxyMediaUrl(url), forceProxyMediaUrl(url)].filter(Boolean))]) {
        try {
            const response = await axios.get<Blob>(target, { responseType: "blob", signal });
            if (response.data?.size) return [await asDataUrl(response.data)];
        } catch (error) {
            if (axios.isCancel(error) || signal?.aborted) throw error;
        }
    }
    return [];
}

/**
 * AutoDL ComfyUI video (docs: https://autodl.art/docs/comfyui_api/)
 * POST /comfyui/comfyui_workflow/{workflow_id} → poll /result/{task_id}
 * Auth: ComfyUI-group token as raw Authorization value (no Bearer).
 */
async function createAutodlComfyVideoTask(config: AiConfig, model: string, prompt: string, references: ReferenceImage[], options?: RequestOptions): Promise<VideoGenerationTask> {
    if (!config.baseUrl.trim()) throw new Error(apiText("baseUrlRequired"));
    if (!config.apiKey.trim()) throw new Error(apiText("apiKeyRequired"));
    if (/openspeech\.bytedance\.com/i.test(config.baseUrl)) {
        throw new Error(apiText("autodlComfyWrongBaseUrl"));
    }
    if (!/autodl\.art/i.test(config.baseUrl)) {
        throw new Error(apiText("autodlComfyWrongBaseUrl"));
    }
    const workflowId = modelOptionName(model).trim();
    if (!workflowId) throw new Error(apiText("autodlWorkflowRequired"));
    const token = String(config.apiKey || "").replace(/^Bearer\s+/i, "").trim();
    const headers = { Authorization: token, "Content-Type": "application/json" };
    const duration = autodlH3DurationSeconds(config.videoSeconds, workflowId);
    // 画质数字档（720）要连同节点 `size`（16:9）一起归一，否则会默认竖屏、上游报参数错误。
    const resolution = submitVideoResolution(config, normalizeAutodlH3Resolution(config.vquality, workflowId, config.size));
    const maxImages = autodlH3MaxRefImages(workflowId);
    const audioUrls = await resolveAutodlComfyAudioUrls(options?.referenceAudios || [], options?.signal);
    const supportsAudio = autodlH3SupportsRefAudio(workflowId);
    const requiresAudio = autodlH3RequiresRefAudio(workflowId);

    const buildAutodlBody = async (forceRehost: boolean) => {
        // AutoDL 多数 H3 工作流强制 ref_image_0 为可拉取的 https；本地 data:/blob: 会被上游当成「缺参」。
        // 旧公网链常已 404（尤其 ref_image_5 一类靠后槽），forceRehost 时强制重新托管。
        const refs = (
            await Promise.all(
                references
                    .slice(0, maxImages)
                    .map((image) => resolveAutodlComfyReferenceUrl(image, Math.min(maxImages, references.length || 1), options?.signal, forceRehost)),
            )
        )
            .map((item) => String(item || "").trim())
            .filter((url) => /^https?:\/\//i.test(url));
        if (!refs.length) {
            throw new Error(apiText(references.length ? "metasoH3PublicImageRequired" : "autodlRefImageRequired"));
        }
        // AutoDL body: duration must be an integer (seconds), see https://autodl.art/docs/comfyui_api/
        // ⚠️ 只提交工作流 input_rules 里声明过的键。多传 `image` / `image_url` 等别名会被上游直接打回
        // 「存在未定义的参数」（2026-12-05：minimax_h3_zm_nono 等严校验工作流）。
        const body: Record<string, unknown> = { prompt, duration, resolution };
        refs.forEach((url, index) => {
            body[`ref_image_${index}`] = url;
        });
        // Audio-capable workflows send connected ref_audio_0…; required ones always fill slot 0.
        // Do NOT send ref_audio to lightx2v-style workflows — they have no such input.
        // adl_int8 accepts audio optionally — never force blank.wav when none is connected.
        if (supportsAudio || audioUrls.length) {
            const slots = [audioUrls[0], audioUrls[1], audioUrls[2]];
            if (requiresAudio && !slots[0]) slots[0] = AUTODL_H3_BLANK_AUDIO_URL;
            slots.forEach((url, index) => {
                const value = String(url || "").trim();
                if (!value) return;
                body[`ref_audio_${index}`] = value;
            });
        }
        return body;
    };

    const submitAutodlBody = async (body: Record<string, unknown>) => {
        const { url: submitUrl, bypass: submitBypass } = aiUrlForBody(config, `/comfyui/comfyui_workflow/${encodeURIComponent(workflowId)}`, body);
        try {
            const submit = (
                await axios.post<ApiEnvelope<{ task_id?: string; status?: string; message?: string }>>(submitUrl, body, {
                    headers,
                    signal: options?.signal,
                })
            ).data;
            const submitCode = submit && typeof submit === "object" && "code" in submit ? String((submit as { code?: unknown }).code || "") : "";
            if (submitCode && !/^success$/i.test(submitCode)) {
                throw new Error(readApiErrorMessage(submit) || apiText("videoTaskCreateFailed"));
            }
            const taskId =
                (submit && typeof submit === "object" && "data" in submit ? (submit as { data?: { task_id?: string } }).data?.task_id : undefined) ||
                (submit && typeof submit === "object" && "task_id" in submit ? (submit as { task_id?: string }).task_id : undefined);
            if (!taskId) throw new Error(readApiErrorMessage(submit) || apiText("autodlNoTaskId"));
            // 提交成功立刻回 task：外层 requestVideoGeneration 会 onTaskCreated + 轮询；
            // 前台卡死时也能用同一 task_id「重新取回成片」，不必再扣一次。
            return { id: String(taskId), provider: "autodl" as const, model: workflowId };
        } catch (error) {
            if (error instanceof DOMException && error.name === "AbortError") throw error;
            if (axios.isAxiosError(error) && (error.response?.status === 401 || error.response?.status === 403)) {
                throw new Error(apiText("autodlComfyAuthFailed"));
            }
            throw new Error(readAxiosError(mapOversizeUploadError(error, submitBypass), apiText("videoTaskCreateFailed")));
        }
    };

    const firstBody = await buildAutodlBody(false);
    try {
        return await submitAutodlBody(firstBody);
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error || "");
        // 上游「参数 ref_image_N URL地址不合法/不存在: status=404」→ 整批强制重新托管再试一次。
        if (!/ref_image_\d+/i.test(message) || !/404|不合法|不存在|invalid|not\s*found/i.test(message)) throw error;
        console.warn("[autodl] ref_image URL 404，强制重新托管参考图后重试", message);
        const retryBody = await buildAutodlBody(true);
        return await submitAutodlBody(retryBody);
    }
}

async function pollAutodlComfyVideoTask(config: AiConfig, task: VideoGenerationTask, options?: RequestOptions): Promise<VideoGenerationTaskState> {
    if (!config.baseUrl.trim()) throw new Error(apiText("baseUrlRequired"));
    if (!config.apiKey.trim()) throw new Error(apiText("apiKeyRequired"));
    const token = String(config.apiKey || "").replace(/^Bearer\s+/i, "").trim();
    try {
        const state = (
            await axios.get<ApiEnvelope<{ status?: string; results?: unknown[]; message?: string }>>(
                aiApiUrl(config, `/comfyui/comfyui_workflow/result/${encodeURIComponent(task.id)}`),
                { headers: { Authorization: token }, signal: options?.signal },
            )
        ).data;
        const data =
            state && typeof state === "object" && "data" in state && (state as { data?: unknown }).data
                ? ((state as { data: Record<string, unknown> }).data)
                : (state as Record<string, unknown>);
        const status = String(data?.status || "");
        if (/^failed|failure$/i.test(status)) {
            return { status: "failed", error: readApiErrorMessage(state) || readApiErrorMessage(data) || apiText("autodlTaskFailed") };
        }
        if (/^success|completed$/i.test(status)) {
            const list = (Array.isArray(data.results) ? data.results : [])
                .map((item) => {
                    if (typeof item === "string") return item;
                    if (!item || typeof item !== "object") return "";
                    const record = item as Record<string, unknown>;
                    return [record.url, record.video_url, record.image_url, record.file_url, record.audio_url].find((value) => typeof value === "string" && value) as string | undefined;
                })
                .filter(Boolean) as string[];
            if (!list.length) return { status: "failed", error: apiText("autodlNoResults") };
            return { status: "completed", result: { url: list[0], mimeType: "video/mp4" } };
        }
        return { status: "pending" };
    } catch (error) {
        if (error instanceof DOMException && error.name === "AbortError") throw error;
        if (axios.isAxiosError(error) && (error.response?.status === 401 || error.response?.status === 403)) {
            return { status: "failed", error: apiText("autodlComfyAuthFailed") };
        }
        // 查询偶发抖动：当 pending 继续轮，别把整单打死。
        return { status: "pending" };
    }
}

function videoPluginResult(result: unknown): VideoGenerationResult {
    if (result instanceof Blob) return { blob: result };
    if (typeof result === "string") return { url: result, mimeType: "video/mp4" };
    if (result && typeof result === "object") {
        const record = result as Record<string, unknown>;
        if (record.blob instanceof Blob) return { blob: record.blob };
        const url = [record.url, record.video_url, record.result_url].find((value) => typeof value === "string" && value) as string | undefined;
        if (url) return { url, mimeType: "video/mp4" };
    }
    throw new Error(apiText("scriptNoVideo"));
}

export async function storeGeneratedVideo(result: VideoGenerationResult): Promise<UploadedFile> {
    if (result.blob) {
        // ComfyUI /view and some proxies reply with application/octet-stream for real
        // media; retype with slice (no full copy) so IndexedDB / <video> see video/mp4.
        const desired =
            result.mimeType && result.mimeType.startsWith("video/")
                ? result.mimeType
                : result.blob.type.startsWith("video/")
                  ? result.blob.type
                  : "video/mp4";
        const blob = result.blob.type === desired ? result.blob : result.blob.slice(0, result.blob.size, desired);
        /**
         * 入库前先认容器（用户 2026-11-25 报「生成完点播放 → DEMUXER_ERROR_COULD_NOT_OPEN」）。
         *
         * 以前这里对字节零校验，一律重贴 `video/mp4` 后落库：上游回了半截 MP4（缺 moov）、
         * GIF 预览、MPEG-TS 流，画布都显示「已生成」，用户点播放才炸，而且提示只会说
         * 「请重新生成」—— 其实任务已经成功、钱已经花了，重新生成是纯损失。
         * 现在：不可播当场抛错说清原因；成片 URL 还在的话先按 URL 重取一次（多半只是下载被截断）。
         */
        try {
            await assertBrowserPlayableVideo(blob, "成片");
        } catch (error) {
            /**
             * 只有**传输层**问题值得按 URL 重取：截断 / 缺 moov / HTML 错误页 / JSON 报错体 / 0 字节。
             *
             * 🔴 编码问题（H.265、ProRes、AC-3 音轨、High 10 profile）重取一百次都是同一份字节，
             * 徒劳重取只会把「生成已经成功」拖成「又等一轮」，还把真正的结论藏起来。这类问题
             * 直接把容器诊断抛给用户，让他改生成参数（见 media-container 的 describeVideoContainer）。
             */
            const info = await readVideoContainer(blob);
            if (isRetryableVideoProblem(info) && result.url && /^https?:\/\//i.test(result.url)) {
                return storeGeneratedVideo({ url: result.url, mimeType: result.mimeType });
            }
            throw error instanceof Error ? error : new Error(String(error));
        }
        return uploadMediaFile(blob, "video");
    }
    if (result.url) {
        try {
            return await uploadMediaFile(result.url, "video");
        } catch (error) {
            /**
             * 🔴 本机网关（quota-flow `:17800` / ComfyUI / 本机 relay）返回的成片**只在这台机器上、
             * 只在该进程活着时有效**。取不到字节时**仍然保留这条地址**——一次 fetch 打嗝不该把已经
             * 花钱生成的成片整个丢掉——但要留一条最精确的日志，并在播放/下载失败时把
             * 「地址在本机、网关没起来」说给用户（用户 2026-11-25 第 04 条）。
             */
            if (isLocalNetworkUrl(result.url)) {
                const reason = error instanceof Error ? error.message : String(error);
                const host = (result.url.match(/^https?:\/\/([^/?#]+)/i) || [])[1] || "127.0.0.1";
                console.warn(`[video] 成片只存在本机网关（${host}），未能落库：${reason}`);
                // 没有本地副本 = 网关一停/一刷新就黑屏，且「找回」永远 0 个。必须让用户当场下载。
                notifyMediaNotPersisted({ reason: "local-gateway", url: result.url, cause: reason });
                return { url: result.url, storageKey: "", bytes: 0, mimeType: result.mimeType || "video/mp4" };
            }
            /**
             * 公网直链入库失败：节点仍可先挂上 URL 让 `<video>` 播放，但**没有 IndexedDB 副本**。
             * 下载会再撞一次 CORS / 代理（用户反复报的「链接已失效或被跨域拦截…本地也没有可用的副本」）。
             * 这里至少把失败原因打出来，方便对照通联/TOS/COS 桶；真正的取字节阶梯已在
             * `uploadMediaFile` → `fetchRemoteMediaBlob` 里对齐生图。
             */
            if (/^https?:\/\//i.test(result.url)) {
                const reason = error instanceof Error ? error.message : String(error);
                console.warn(`[video] 成片未能落入本地库（下载可能失败），仅保留远程 URL：${reason}`, result.url);
                notifyMediaNotPersisted({ reason: "remote-url", url: result.url, cause: reason });
                return { url: result.url, storageKey: "", bytes: 0, mimeType: result.mimeType || "video/mp4" };
            }
            throw error instanceof Error ? error : new Error(String(error));
        }
    }
    throw new Error(apiText("noPlayableVideo"));
}

/** Upload a local media blob to the provider and get a temporary public URL (Seedance /v1/files/upload). */
export async function uploadProviderMediaFile(config: AiConfig, blob: Blob, filename = "video.mp4", options?: RequestOptions): Promise<string> {
    const requestConfig = resolveModelRequestConfig(config, config.model || config.videoModel);
    if (!requestConfig.baseUrl.trim()) throw new Error(apiText("baseUrlRequired"));
    if (!requestConfig.apiKey.trim() && !usesBillingVideoCredentials(requestConfig)) throw new Error(apiText("apiKeyRequired"));

    let payload = blob;
    // Shrink oversized image references so the upload fits the site-proxy body budget.
    if (payload.type.startsWith("image/") && payload.size > 2_800_000) {
        try {
            const compressed = await compressReferenceDataUrl(await blobToDataUrl(payload));
            if (compressed.startsWith("data:")) payload = await (await fetch(compressed)).blob();
        } catch {
            // Keep the original blob; the sized-URL fallback below still applies.
        }
    }

    const form = new FormData();
    form.append("file", payload, filename);
    const { url: uploadUrl, bypass } = aiUrlForBody(requestConfig, "/files/upload", form);
    try {
        const response = await axios.post<{ url?: string; data?: { url?: string } | null; code?: number | string; msg?: string; message?: string }>(
            uploadUrl,
            form,
            { headers: { Authorization: `Bearer ${requestConfig.apiKey}` }, signal: options?.signal },
        );
        const hosted = response.data?.url || (response.data?.data && typeof response.data.data === "object" ? response.data.data.url : "") || "";
        if (!hosted || !/^https?:\/\//i.test(hosted)) {
            throw new Error(readApiErrorMessage(response.data) || apiText("providerImageUploadFailed"));
        }
        return hosted;
    } catch (error) {
        throw new Error(readAxiosError(mapOversizeUploadError(error, bypass), apiText("providerImageUploadFailed")));
    }
}

export type VideoUpscaleOptions = {
    videoUrl: string;
    resolution?: string;
    signal?: AbortSignal;
    /** 已经读到的源片字节（画布节点本地副本）。有它就不必再按 URL 反取一次。 */
    blob?: Blob;
};

/**
 * 这条超分请求是不是走**聚算 Hub 的 SeedVR**（契约与所有 `/v1/videos` 超分都不同）。
 *
 * 画布侧拿它决定「源片要不要先在 provider 上托管一次」：聚算门户不提供素材上传，
 * 白撞一次 `/v1/files/upload` 只会拖慢甚至挂住，源片统一交给 `requestVideoUpscale`
 * 内部挂本站 `/api/temp-media`。
 */
export function isJusuanhubUpscaleTarget(config: AiConfig, model: string): boolean {
    const resolved = resolveModelRequestConfig(config, model);
    return isJusuanhubMediaBaseUrl(resolved.baseUrl || "") && isJusuanhubUpscaleModel(model);
}

/**
 * 火山 MediaKit「画质增强 / 视频超分」档位模型。
 *
 * aicost.me 模型广场里那两个中文名（「火山-超分-720p」「火山-超分-1080p」）就是这类模型在渠道侧的
 * 别名，底层是 new-api 的 `volc-enhance-video-*`（极速 / 标准 / 专业版）。
 * 它们和 Seedance 那套**不是同一个契约**：
 *   `POST /v1/videos` + `{ model, video_url, resolution }`，
 *   **不收** `prompt`、**不收** `metadata.content[]`、**也不支持** `callback_url`；
 *   查询 `GET /v1/videos/{task_id}`，成片直链在 `metadata.url`（`videoResultUrl` 已经认这个字段）。
 * 参考：https://future-api.doc.vodeshop.com/doc-9018092（同族 new-api 的火山画质增强文档）
 */
export function isVolcEnhanceUpscaleModel(model: string) {
    return /volc[-_]?enhance|enhance[-_]?video|超分|视频超分|视频增强|画质增强/i.test(modelOptionName(model));
}

/**
 * hfsyapi / 88API 的 `video-upscale`（https://www.hfsyapi.cn/pricing/model?name=video-upscale）。
 * 契约与火山超分同形：`POST /v1/videos` + `{ model, video_url, resolution }`，可选 `seconds` 预扣；
 * 源链路径必须以 `.mp4` 等视频后缀结尾，否则 400。
 */
export function isHfsyVideoUpscaleModel(model: string) {
    return /^video[-_]?upscale$/i.test(modelOptionName(model).trim());
}

/** 走顶层 `video_url`（不要塞方舟 `metadata.content[]`）的超分模型族。 */
export function usesJsonVideoUrlUpscaleBody(model: string, baseUrl = "") {
    const name = modelOptionName(model);
    return isHfsyVideoUpscaleModel(name) || isVolcEnhanceUpscaleModel(name) || isAicostJsonVideoHost(baseUrl);
}

const UPSCALE_SOURCE_VIDEO_EXT = /\.(mp4|flv|mov|3gp|avi|mpg|mpeg|asf|wmv|mkv|ts|webm|mxf)(?:$|\?)/i;

function hasUpscaleSourceVideoExtension(url: string) {
    try {
        const path = new URL(url).pathname;
        return UPSCALE_SOURCE_VIDEO_EXT.test(path);
    } catch {
        return UPSCALE_SOURCE_VIDEO_EXT.test(String(url || "").split("?")[0] || "");
    }
}

/**
 * 超分源视频公网地址：路径必须带视频后缀（hfsyapi `video-upscale` 硬校验）。
 * 无后缀 / 本地 blob → 先上传成 `source.mp4`（渠道 `/files/upload`，失败再临时图床）。
 */
export async function resolveUpscaleSourceVideoUrl(
    config: AiConfig,
    videoUrl: string,
    options?: RequestOptions & { blob?: Blob; hosting?: "provider" | "site" },
): Promise<string> {
    const source = String(videoUrl || "").trim();
    if (isPublicHttpUrl(source) && hasUpscaleSourceVideoExtension(source)) return source;

    let blob = options?.blob || null;
    if (!blob && source) {
        if (source.startsWith("blob:") || source.startsWith("data:")) {
            blob = await (await fetch(source, { signal: options?.signal })).blob();
        } else if (isPublicHttpUrl(source)) {
            try {
                const response = await axios.get<Blob>(proxyMediaUrl(source), { responseType: "blob", signal: options?.signal });
                blob = response.data;
            } catch (error) {
                if (options?.signal?.aborted) throw error;
                blob = null;
            }
        }
    }
    if (!blob?.size) throw new Error(apiText("videoTaskCreateFailed"));
    const typed = blob.type.startsWith("video/") ? blob : new Blob([blob], { type: "video/mp4" });
    /**
     * 聚算 Hub 这类**门户不提供素材上传**（`POST /v1/assets/input` → `Asset upload is not available`）
     * 的渠道：别去 `provider` 上白撞一次 404，直接把字节挂到本站 `/api/temp-media`。
     * 它只吃公网 HTTPS（`input_video_url`，平台临时下载、不落素材库）。
     */
    if (options?.hosting === "site") {
        return uploadTemporaryPublicImage(typed, "source.mp4", options?.signal);
    }
    try {
        return await uploadProviderMediaFile(config, typed, "source.mp4", options);
    } catch (error) {
        if (options?.signal?.aborted) throw error;
        return uploadTemporaryPublicImage(typed, "source.mp4", options?.signal);
    }
}

/**
 * 纯函数：超分请求体。**请求形状跟着模型族走，不跟渠道走**——
 * `video-upscale` / 火山档位 / aicost 都收顶层 `video_url`；
 * 老代码的 `metadata.content[]` 是方舟形状，在 hfsyapi 上会参数错误。
 *
 * 分辨率优先取模型名自带的后缀（`-720p` / `-1080p`）：这类档位模型固定输出，
 * UI 上选了别的档位也不该发出去（发错档等于直接参数错误）。
 * `video-upscale` 本身无后缀，用面板选的 `resolution`（720p/1080p/2k/4k）。
 */
export function buildVideoUpscaleRequestBody(input: {
    model: string;
    videoUrl: string;
    resolution?: string;
    baseUrl?: string;
    seconds?: number;
}): Record<string, unknown> {
    const modelName = modelOptionName(input.model) || "video-upscale";
    const resolution = resolutionFromModelName(modelName) || normalizeUpscaleResolution(input.resolution || "1080p");
    if (usesJsonVideoUrlUpscaleBody(modelName, input.baseUrl || "")) {
        const body: Record<string, unknown> = { model: modelName, video_url: input.videoUrl, resolution };
        // hfsyapi / 88API：可选 seconds 只影响预扣，让预估更接近实际成片时长。
        if (isHfsyVideoUpscaleModel(modelName) && Number.isFinite(input.seconds) && (input.seconds || 0) > 0) {
            body.seconds = Math.max(1, Math.round(input.seconds || 0));
        }
        return body;
    }
    return {
        model: modelName,
        prompt: "upscale",
        metadata: {
            resolution,
            content: [{ type: "video_url", video_url: { url: input.videoUrl } }],
        },
    };
}

/** 视频超分：video-upscale / Seedance / 火山 MediaKit，统一 `POST /v1/videos` + 轮询。 */
export async function requestVideoUpscale(config: AiConfig, options: VideoUpscaleOptions): Promise<VideoGenerationResult> {
    const selectedModel = (config.model || config.videoModel).trim();
    // 计费要带渠道（同名模型不同渠道单价不同），所以传完整的 `渠道ID::模型名`。
    let billingJobId = "";
    return withChargedGeneration(selectedModel, "video", 1, () => requestVideoUpscaleInner(
        billingJobId ? { ...config, billingJobId } : config,
        options,
    ), {
        resolution: videoChargeResolution(options.resolution || config.vquality),
        onCharged: (jobId) => { billingJobId = jobId; },
        seconds: videoChargeSeconds(config.videoSeconds),
    });
}

async function requestVideoUpscaleInner(config: AiConfig, options: VideoUpscaleOptions): Promise<VideoGenerationResult> {
    const requestConfig = resolveModelRequestConfig(config, config.model || config.videoModel);
    const modelName = modelOptionName(requestConfig.model || "video-upscale") || "video-upscale";
    assertVideoConfig(requestConfig, modelName);
    /**
     * 🔴 聚算 Hub `seedvr2-7b`（视频超分）走**完全另一套契约**，必须在所有「按模型名猜形状」的分支之前：
     *
     *   POST /v1/media/generations { model, generationMode:"video_upscaling", resolutionTier, input_video_url }
     *   GET  /v1/jobs/{jobId}      → outputs[].contentUrl（带同一个 Bearer 下载）
     *
     * 三条硬约束（`GET /api/models/seedvr2-7b` 的 contract 原文）：
     *   ① **不接受 prompt**（`media_spec_unsupported_prompt`）/ seconds / aspectRatio / 参考图 / 首尾帧；
     *   ② `resolutionTier` 只收 `480p / 720p / 1080p / 1440p`（不是 2k/4k，`normalizeUpscaleResolution` 的
     *      `2k` 在这里直接 400 —— 所以档位换算必须交给 `resolveJusuanhubUpscaleResolution`）；
     *   ③ 源视频只能给 `input_video_url`（公网 HTTPS）或 `input_video_asset_id`，同时给回
     *      `ambiguous_input_source`。本门户不开放素材上传，所以走 URL，且由本站托管。
     *
     * 放在 URL 守卫**之前**：画布传进来的可能是 `blob:`（节点本地副本 + `blob` 字节），
     * 守卫只认 http(s) 会把它挡在门外。
     */
    if (isJusuanhubMediaBaseUrl(requestConfig.baseUrl || "") && isJusuanhubUpscaleModel(modelName)) {
        // 源视频：有后缀的公网直链直接用；否则读字节挂本站 `/api/temp-media`（`hosting: "site"`）。
        const upscaleVideoUrl = await resolveUpscaleSourceVideoUrl(requestConfig, options.videoUrl, {
            signal: options.signal,
            blob: options.blob,
            hosting: "site",
        });
        const body = buildJusuanhubUpscaleRequestBody({
            model: modelName,
            videoUrl: upscaleVideoUrl,
            resolution: options.resolution,
        });
        const idempotencyKey = newJusuanhubVideoIdempotencyKey();
        const keys = orderJusuanhubApiKeys(jusuanhubKeyCandidates(requestConfig));
        // 429 是这一家的常态（账户队列满）：多 Key 逐个换，换不动再按退避长等（同文生视频口径）。
        let submittedKey = keys[0] || requestConfig.apiKey;
        let upscaleJobId = "";
        try {
            const response = await runWithJusuanhubKeyFailover(
                keys,
                (apiKey) => {
                    submittedKey = apiKey;
                    // 🔴 billingProxy 哨兵落回空串（同文生视频，见 createJusuanhubVideoTask）。
                    const headerKey = apiKey === JUSUANHUB_BILLING_PROXY_SENTINEL ? "" : apiKey;
                    return axios.post<unknown>(aiApiUrl({ ...requestConfig, apiKey: headerKey }, "/media/generations"), body, {
                        headers: { ...aiHeaders({ ...requestConfig, apiKey: headerKey }, "application/json"), "Idempotency-Key": idempotencyKey },
                        signal: options.signal,
                        timeout: JUSUANHUB_VIDEO_CREATE_TIMEOUT_MS,
                    });
                },
                // 🔴 billingProxyKeys 同文生视频：普通用户 Key 服务端注入，本地空列表照常发请求。
                { signal: options.signal, jitter: true, billingProxyKeys: shouldForceBillingProxy(), singleKey: { maxAttempts: 6, deadlineMs: 90_000 }, finalRetry: { maxAttempts: 6, deadlineMs: 90_000 } },
            );
            upscaleJobId = readJusuanhubJobId(response.data);
            if (!upscaleJobId) throw new Error(apiText("noVideoTaskId"));
        } catch (error) {
            if (axios.isCancel(error) || options.signal?.aborted) throw error;
            throw new Error(readAxiosError(error, apiText("videoTaskCreateFailed")));
        }
        // job 是**账户级**的：轮询 / 取字节必须用提交成功的那把 Key，换一把就是 404。
        const pollConfig = submittedKey && submittedKey !== requestConfig.apiKey ? { ...requestConfig, apiKey: submittedKey } : requestConfig;
        {
            const upscaleStartedAt = Date.now();
            while (Date.now() - upscaleStartedAt < VIDEO_POLL_MAX_WAIT_MS) {
                if (options.signal?.aborted) throw new DOMException("Aborted", "AbortError");
                const state = await pollJusuanhubVideoTask(pollConfig, { id: upscaleJobId, provider: "jusuanhub", model: modelName, apiKey: submittedKey }, { signal: options.signal });
                if (state.status === "completed") return state.result;
                if (state.status === "failed") throw new Error(state.error);
                await delay(3000, options.signal);
            }
        }
        throw new Error(apiText("videoTimeout", { provider: "" }));
    }
    // video-upscale 要求路径带 .mp4 等后缀；过期 TOS / 无扩展名直链一律重传成 source.mp4。
    const videoUrl = await resolveUpscaleSourceVideoUrl(requestConfig, options.videoUrl, { signal: options.signal });

    // 🔴 hfsyapi 的 `video-upscale` **不在 `/v1/videos` 上**（实测 501 API not implemented），
    // 只认自建 `/v1/video/create` + `/v1/video/query/{id}`；且它不吃 prompt / seconds，
    // 多发一个字段就回「视频超分不支持参数 xxx」。源视频还要过 4–60s / 24–60fps 的素材预检。
    if (isHfsyapiHost(requestConfig.baseUrl || "") && isHfsyUpscaleModel(modelName)) {
        const body = buildHfsyUpscaleBody({ model: modelName, videoUrl, resolution: String(options.resolution || "1080p") });
        let hfsyTaskId = "";
        try {
            const response = await axios.post<unknown>(forceProxyApiUrl(buildApiUrl(requestConfig.baseUrl, "/video/create")), body, {
                headers: aiHeaders(requestConfig, "application/json"),
                signal: options.signal,
                timeout: 120_000,
            });
            const submitError = readHfsySubmitError(response.data);
            if (submitError) throw new Error(explainHfsyError(submitError));
            hfsyTaskId = readHfsyTaskId(response.data);
            if (!hfsyTaskId) throw new Error(apiText("noVideoTaskId"));
        } catch (error) {
            if (axios.isCancel(error) || options.signal?.aborted) throw error;
            if (error instanceof Error && !axios.isAxiosError(error) && error.message) throw error;
            throw new Error(explainHfsyError(readAxiosError(error, apiText("videoTaskCreateFailed"))));
        }
        {
            const upscaleStartedAt = Date.now();
            while (Date.now() - upscaleStartedAt < VIDEO_POLL_MAX_WAIT_MS) {
                if (options.signal?.aborted) throw new DOMException("Aborted", "AbortError");
                const state = await pollHfsyVideoTask(requestConfig, { id: hfsyTaskId, provider: "hfsy", model: modelName }, { signal: options.signal });
                if (state.status === "completed") return state.result;
                if (state.status === "failed") throw new Error(state.error);
                await delay(3000, options.signal);
            }
        }
        throw new Error(apiText("videoTimeout", { provider: "" }));
    }

    const payload = buildVideoUpscaleRequestBody({
        model: modelName,
        videoUrl,
        resolution: options.resolution,
        baseUrl: requestConfig.baseUrl,
    });
    let taskId = "";
    try {
        const postUrl = aiApiUrl(requestConfig, "/videos");
        const created = unwrapVideoTaskResponse(
            (await retryAlternateTransport(requestConfig, "/videos", postUrl, payload, (url) => axios.post<ApiVideoResponse>(url, payload, { headers: aiHeaders(requestConfig, "application/json"), signal: options.signal }))).data,
        );
        taskId = created.id || "";
        if (!taskId) throw new Error(apiText("noVideoTaskId"));
    } catch (error) {
        throw new Error(readAxiosError(error, apiText("videoTaskCreateFailed")));
    }

    {
        const upscaleStartedAt = Date.now();
        while (Date.now() - upscaleStartedAt < VIDEO_POLL_MAX_WAIT_MS) {
            if (options.signal?.aborted) throw new DOMException("Aborted", "AbortError");
            const state = await pollOpenAIVideoTask(requestConfig, { id: taskId, provider: "openai", model: modelName }, { signal: options.signal });
            if (state.status === "completed") return state.result;
            if (state.status === "failed") throw new Error(state.error);
            await delay(3000, options.signal);
        }
    }
    throw new Error(apiText("videoTimeout", { provider: "" }));
}

function normalizeUpscaleResolution(value: string) {
    const raw = value.trim().toLowerCase();
    if (raw === "720" || raw === "720p") return "720p";
    if (raw === "1080" || raw === "1080p") return "1080p";
    if (raw === "2k" || raw === "1440" || raw === "1440p") return "2k";
    if (raw === "4k" || raw === "2160" || raw === "2160p") return "4k";
    return "1080p";
}

function unwrapVideoTaskResponse(payload: ApiVideoResponse): VideoResponse {
    if (!payload) throw new Error(apiText("noVideoTask"));
    if (typeof payload === "object" && "code" in payload && payload.code !== undefined) {
        const ok = payload.code === 0 || payload.code === "0" || payload.code === 200 || payload.code === "200";
        if (!ok) throw new Error(readApiErrorMessage(payload) || apiText("requestFailed"));
        const data = payload.data;
        if (!data) throw new Error(apiText("noVideoTask"));
        if (typeof data.id === "string" && data.id) return data;
        // Some relays return { task_id } instead of { id }.
        const record = data as VideoResponse & { task_id?: string };
        return { ...record, id: record.id || record.task_id || "" };
    }
    const record = payload as VideoResponse & { task_id?: string; success?: unknown; data?: VideoResponse & { task_id?: string } };
    // aicost / new-api 常把结果包成 `{ success, message, data }`：失败必须把服务商原话带出来，
    // 否则用户只看到「没拿到任务 ID」，完全定位不了（超分这类新模型最容易踩）。
    if (record.success === false) {
        throw new Error(readApiErrorMessage(payload) || apiText("requestFailed"));
    }
    const inner = record.success === true && record.data && typeof record.data === "object" ? record.data : record;
    return { ...inner, id: inner.id || inner.task_id || "" };
}

/**
 * Seedance.nz `zhenzhen-video-muse` —— 固定 10 秒 / 720p / 有声的异步视频任务。
 * 契约（https://api.seedance.nz/docs/#muse-video）：
 *   提交 `POST /v1/video/generations`，轮询 `GET /v1/video/generations/{id}`；
 *   `duration` 只收 10、`resolution` 只收 720p、`n` 只收 1、`audio` 只收 true —— **别的值直接被拒**，
 *   所以画布上的时长 / 清晰度旋钮对这个模型不生效（设置面板里有说明）；
 *   参考图走 JSON `images: string[]`（公开 URL 或 data URI），0–9 张，
 *   **不吃 multipart `input_reference`**（通用 OpenAI 路径那条会 400）；
 *   结果在 `data.result_url`，完整列表在 `data.data.content.video_urls[]`，兼容查询时也有 `metadata.url`。
 */
export function isZhenzhenMuseVideoModel(model: string) {
    return /zhenzhen-video-muse/i.test(modelOptionName(model));
}

/** muse 只接受这一个时长 / 分辨率组合（传别的值直接报错）。 */
const MUSE_VIDEO_SECONDS = 10;
const MUSE_VIDEO_RESOLUTION = "720p";
/** `size` 白名单：21:9 不在里面，要退到最接近的 16:9。 */
const MUSE_VIDEO_RATIOS = ["1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3"] as const;

function readObject(value: unknown): Record<string, unknown> | null {
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function museVideoSize(config: AiConfig) {
    const raw = String(config.size || "").trim();
    // 空 / auto：交给 API 自己决定（文生视频 16:9，带参考图则跟随参考构图）。
    if (!raw || raw === "auto" || raw === "adaptive") return "";
    if ((MUSE_VIDEO_RATIOS as readonly string[]).includes(raw)) return raw;
    const ratio = normalizeVideoRatio(raw);
    if (ratio === "21:9") return "16:9";
    return (MUSE_VIDEO_RATIOS as readonly string[]).includes(ratio) ? ratio : "16:9";
}

async function resolveMuseReferenceImages(references: ReferenceImage[]) {
    const list = references.slice(0, 9);
    if (!list.length) return [] as string[];
    const urls = await Promise.all(list.map((image) => resolveAutodlComfyReferenceUrl(image, list.length)));
    return urls.map((url) => String(url || "").trim()).filter(Boolean);
}

async function createMuseVideoTask(config: AiConfig, model: string, prompt: string, references: ReferenceImage[], options?: RequestOptions): Promise<VideoGenerationTask> {
    const modelName = modelOptionName(model);
    assertVideoConfig(config, modelName);
    if (!prompt.trim()) throw new Error(apiText("videoTaskCreateFailed"));
    const images = await resolveMuseReferenceImages(references);
    const size = museVideoSize(config);
    const payload: Record<string, unknown> = {
        model: modelName,
        prompt,
        duration: MUSE_VIDEO_SECONDS,
        resolution: MUSE_VIDEO_RESOLUTION,
        n: 1,
        audio: true,
        ...(size ? { size } : {}),
        ...(images.length ? { images } : {}),
    };
    try {
        return { id: await postMuseVideoTask(config, "/video/generations", payload, options), provider: "openai", model };
    } catch (error) {
        // 只有「muse 专用端点不存在」（404/405）才退回 OpenAI 兼容的 /videos：有些中转站只挂了通用
        // 视频端点。参数错 / 鉴权错一律原样抛出，绝不因为一个 400 就重复下单（那是白花钱）。
        if (!isMissingVideoEndpoint(error)) throw new Error(readAxiosError(error, apiText("videoTaskCreateFailed")));
        const fallback: Record<string, unknown> = {
            model: modelName,
            prompt,
            seconds: String(MUSE_VIDEO_SECONDS),
            duration: String(MUSE_VIDEO_SECONDS),
            resolution: MUSE_VIDEO_RESOLUTION,
            ...(size ? { ratio: size, size } : {}),
            ...(images.length ? { images } : {}),
        };
        try {
            return { id: await postMuseVideoTask(config, "/videos", fallback, options), provider: "openai", model };
        } catch (retryError) {
            throw new Error(readAxiosError(retryError, apiText("videoTaskCreateFailed")));
        }
    }
}

async function postMuseVideoTask(config: AiConfig, path: string, payload: Record<string, unknown>, options?: RequestOptions) {
    const { url: postUrl, bypass } = aiUrlForBody(config, path, payload);
    try {
        const created = unwrapVideoTaskResponse(
            (await retryAlternateTransport(config, path, postUrl, payload, (url) => axios.post<ApiVideoResponse>(url, payload, { headers: aiHeaders(config, "application/json"), signal: options?.signal }))).data,
        );
        if (!created.id) throw new Error(apiText("noVideoTaskId"));
        return created.id;
    } catch (error) {
        throw mapOversizeUploadError(error, bypass);
    }
}

/** 404/405 = 这条路径没挂上（不是参数被拒）；用来决定「能不能换一条路重试」。 */
function isMissingVideoEndpoint(error: unknown) {
    if (!axios.isAxiosError(error) || !error.response) return false;
    if (error.response.status === 404 || error.response.status === 405) return true;
    return /not\s*found|no\s*route|unsupported\s*path/i.test(readAxiosError(error, ""));
}

function museResultUrl(payload: unknown) {
    const root = readObject(payload);
    if (!root) return "";
    const inner = readObject(root.data) || root;
    const content = readObject(inner.content);
    const nested = readObject(inner.data);
    const nestedContent = readObject(nested?.content);
    const metadata = readObject(inner.metadata);
    const candidates: unknown[] = [
        inner.result_url,
        inner.video_url,
        inner.url,
        content?.video_url,
        content?.url,
        inner.video_urls,
        nested?.result_url,
        nested?.video_url,
        nestedContent?.video_url,
        nestedContent?.video_urls,
        metadata?.url,
        metadata?.video_url,
        metadata?.video_urls,
    ];
    for (const value of candidates) {
        if (typeof value === "string" && value.trim() && /^https?:\/\//i.test(value.trim())) return value.trim();
        if (Array.isArray(value)) {
            const first = value.find((item): item is string => typeof item === "string" && /^https?:\/\//i.test(item.trim()));
            if (first) return first.trim();
        }
    }
    return "";
}

async function pollMuseVideoTask(config: AiConfig, task: VideoGenerationTask, options?: RequestOptions): Promise<VideoGenerationTaskState> {
    try {
        const payload = (await axios.get<ApiVideoResponse>(aiApiUrl(config, `/video/generations/${task.id}`), { headers: aiHeaders(config), signal: options?.signal })).data;
        const root = readObject(payload) || {};
        const inner = readObject(root.data) || root;
        const url = museResultUrl(payload);
        if (url) return { status: "completed", result: await videoResultFromUrl(url, options, config) };
        const status = String(inner.status || root.status || "").toLowerCase();
        if (/fail|cancel|error/.test(status)) {
            const message = [readObject(inner.error)?.message, inner.error, inner.msg, inner.message, inner.fail_reason, root.msg, root.message].find(
                (value): value is string => typeof value === "string" && Boolean(value.trim()),
            );
            return { status: "failed", error: readApiErrorMessage(message) || apiText("videoGenerationFailed") };
        }
        // `completed` 但这一轮还没带出 url（结算后才写 metadata）：继续轮，别提前判死。
        return { status: "pending" };
    } catch (error) {
        if (axios.isCancel(error) || options?.signal?.aborted) throw error;
        const pending = pendingIfTransientVideoQuery(error);
        if (pending) return pending;
        if (!isMissingVideoEndpoint(error)) throw new Error(readAxiosError(error, apiText("videoTaskQueryFailed")));
    }
    // 这个中转站没有 muse 专用查询端点 → 用 OpenAI 兼容的 /videos/{id} 读（同站文档明确支持）。
    return pollOpenAIVideoTask(config, task, options);
}

/**
 * APIMart `muse-video-ext`（https://docs.apimart.ai/cn/api-reference/videos/muse-video-ext/generation）。
 *
 * 它和 Seedance 的 `zhenzhen-video-muse` 是**两套不同契约**，共用一条路就是它跑不通的原因：
 *   · 提交 `POST /v1/videos/generations`，轮询 `GET /v1/tasks/{task_id}`（不是 `/video/generations`）；
 *   · 参考图字段是 `image_urls`（不是 `images`），比例字段是 `aspect_ratio`（不是 `size`，也不吃 WxH）；
 *   · 提交响应 `{code:200, data:[{status:"submitted", task_id:"task_..."}]}` → 任务 ID 在 `data[0].task_id`；
 *   · 查询响应的 `data` 是**对象**，`data.status` + `data.result.videos[0].url[0]`（url 是数组）；
 *   · 规格写死 10s / 720p / 有声 / n=1；`audio:false`、`size:"1024x1024"`、`quality`、`seed` 一律别传。
 */
export function isApimartMuseVideoModel(model: string) {
    return /muse-video-ext/i.test(modelOptionName(model));
}

/**
 * 幂等键：一次「独立生成」一个新键；同一次提交的传输层重试沿用同一个键，
 * 这样超时重发不会变成两笔扣费（文档 409 idempotency_in_progress 就是给这条用的）。
 */
function apimartMuseHeaders(config: AiConfig) {
    const cryptoApi = typeof globalThis !== "undefined" ? (globalThis.crypto as Crypto | undefined) : undefined;
    const key = cryptoApi?.randomUUID ? cryptoApi.randomUUID() : `muse-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    return { ...aiHeaders(config, "application/json"), Accept: "application/json", "Idempotency-Key": key };
}

/** `data[0].task_id` 为主；`X-APIMart-Response-Version: 2026-07-27` 那种版本则落在 `data.id`。导出供探针复用。 */
export function apimartMuseTaskId(payload: unknown) {
    const root = readObject(payload);
    if (!root) return "";
    const first = readObject(Array.isArray(root.data) ? root.data[0] : null);
    const data = readObject(root.data);
    const candidates = [first?.task_id, first?.id, data?.task_id, data?.id, root.task_id, root.id];
    for (const value of candidates) {
        if (typeof value === "string" && value.trim()) return value.trim();
    }
    return "";
}

/** `data.result.videos[0].url[0]`；顺带兼容 `video_url` / `result_url` 这类同义写法。导出供探针复用。 */
export function apimartMuseResultUrl(payload: unknown) {
    const root = readObject(payload);
    if (!root) return "";
    const data = readObject(root.data) || root;
    const result = readObject(data.result) || readObject(root.result);
    const videos = Array.isArray(result?.videos) ? result.videos : [];
    const first = readObject(videos[0]);
    const candidates: unknown[] = [first?.url, first?.video_url, result?.video_url, result?.url, data.video_url, data.url, data.result_url];
    for (const value of candidates) {
        if (typeof value === "string" && /^https?:\/\//i.test(value.trim())) return value.trim();
        if (Array.isArray(value)) {
            const hit = value.find((item): item is string => typeof item === "string" && /^https?:\/\//i.test(item.trim()));
            if (hit) return hit.trim();
        }
    }
    return "";
}

/**
 * 提交体。**只放文档认的字段**：`size`、`images`、`audio`、`quality`、`seed`、`negative_prompt`
 * 都不是这个模型的参数（有的直接 400，有的静默忽略），发出去只是给中转站多一个判断点。
 * 导出供探针断言字段面。
 */
export function buildApimartMuseVideoPayload(config: AiConfig, model: string, prompt: string, images: string[] = []) {
    // 空 / auto 一律**省略**这个字段：文档明确不能传 "auto"（省略 = 文生 16:9、参考图生跟随构图）。
    const ratio = museVideoSize(config);
    return {
        model: modelOptionName(model),
        prompt,
        duration: MUSE_VIDEO_SECONDS,
        resolution: MUSE_VIDEO_RESOLUTION,
        n: 1,
        ...(ratio ? { aspect_ratio: ratio } : {}),
        ...(images.length ? { image_urls: images.slice(0, 9) } : {}),
    } as Record<string, unknown>;
}

async function createApimartMuseVideoTask(config: AiConfig, model: string, prompt: string, references: ReferenceImage[], options?: RequestOptions): Promise<VideoGenerationTask> {
    const modelName = modelOptionName(model);
    assertVideoConfig(config, modelName);
    if (!prompt.trim()) throw new Error(apiText("videoTaskCreateFailed"));
    const images = await resolveMuseReferenceImages(references);
    const payload = buildApimartMuseVideoPayload(config, modelName, prompt, images);
    const path = "/videos/generations";
    const { url: postUrl, bypass } = aiUrlForBody(config, path, payload);
    const headers = apimartMuseHeaders(config);
    try {
        const response = await retryAlternateTransport(config, path, postUrl, payload, (url) => axios.post<unknown>(url, payload, { headers, signal: options?.signal }));
        const id = apimartMuseTaskId(response.data);
        if (!id) throw new Error(apiText("noVideoTaskId"));
        return { id, provider: "openai", model };
    } catch (error) {
        throw new Error(readAxiosError(mapOversizeUploadError(error, bypass), apiText("videoTaskCreateFailed")));
    }
}

async function pollApimartMuseVideoTask(config: AiConfig, task: VideoGenerationTask, options?: RequestOptions): Promise<VideoGenerationTaskState> {
    let payload: unknown;
    try {
        const response = await axios.get<unknown>(aiApiUrl(config, `/tasks/${encodeURIComponent(task.id)}`), { headers: aiHeaders(config), signal: options?.signal });
        payload = response.data;
    } catch (error) {
        if (axios.isCancel(error) || options?.signal?.aborted) throw error;
        throw new Error(readAxiosError(error, apiText("videoTaskQueryFailed")));
    }
    const root = readObject(payload) || {};
    const data = readObject(root.data) || root;
    const status = String(data.status || root.status || "").toLowerCase();
    // 失败也可能是 HTTP 200 —— 只认 `data.status`，别拿 HTTP 码或 progress=100 当成功。
    if (/fail|error|cancel|reject|denied/.test(status)) {
        const errorNode = readObject(data.error);
        const message = [errorNode?.message, data.error, data.message, data.msg, root.message, root.msg].find((value): value is string => typeof value === "string" && Boolean(value.trim()));
        return { status: "failed", error: readApiErrorMessage(message) || apiText("videoGenerationFailed") };
    }
    const url = apimartMuseResultUrl(payload);
    if (url) return { status: "completed", result: await videoResultFromUrl(url, options, config) };
    // `completed` 但这一轮还没写结果 URL、以及 `unknown` 这种暂不明确的状态，都继续轮 —— 别提前判死。
    return { status: "pending" };
}

/**
 * work-fisher（https://api.work-fisher.com，文档 `#models-workfisher-ext`）—— 单独分流。
 *
 *   提交  POST /v1/videos        { model, prompt, seconds, metadata:{ resolution, ratio, generate_audio } }
 *   查询  GET  /v1/videos/{id}   status: queued | in_progress | completed | failed
 *   直链  completed 时在 **`metadata.url`**（带签名的临时地址，取到就得立刻下载转存）
 *   参考图 `images: string[]`（1 张 = 首帧，2 张 = 首帧 + 尾帧）；超过 2 张走 `metadata.content`
 *
 * 🔴 为什么必须单独分流：模型名 `rh-ai-aifisher-h3-m10-s10` 里的 `-h3-` 会命中
 *    `isRelayMiniMaxH3Video`，被当成 MiniMax-H3 中转 → 发 `size:1344x768` /
 *    `resolution:768P` / `input_reference:{image_url}` 这一套 CometAPI 形状，而 work-fisher
 *    只认 `metadata`。请求被降级解析后上游会按工作流自带的示例提示词出片 ——
 *    表现就是「生成的画面跟我的提示词完全没关系」。
 */
async function createWorkFisherVideoTask(config: AiConfig, model: string, prompt: string, references: ReferenceImage[], options?: RequestOptions): Promise<VideoGenerationTask> {
    const modelName = modelOptionName(model).trim();
    if (!modelName) throw new Error(apiText("videoModelRequired"));
    const promptText = String(prompt || "").trim();
    // 🔴 空提示词不要下发：RunningHub 系工作流（`rh-*`）在收不到提示词时会**用工作流自带的
    //    示例提示词出片**，看着像「正常生成」，实际内容和用户写的毫无关系。宁可在这里拦下来。
    //    （挂了参考图的图生视频允许不写提示词 —— 但那也要让人看得见「没发提示词」这件事。）
    if (!promptText && !references.length) throw new Error(apiText("videoPromptRequired"));
    if (!promptText) console.warn(`[work-fisher] ${modelName} 这次没有提示词，上游会用工作流自带的示例提示词出片`);

    // H3 ComfyUI 系（`minimax-h3-comfyui-max`）只认 16:9 / 9:16 与七档分辨率，
    // 其余 fisher 模型仍用通用映射 —— 两者口径不同，统一在下面两个入口收口。
    const h3Comfyui = isWorkFisherH3ComfyuiModel(modelName);
    const ratio = h3Comfyui ? normalizeWorkFisherH3ComfyuiRatio(config.size) : normalizeVideoRatio(config.size);
    const resolution = submitVideoResolution(config, normalizeWorkFisherResolution(config.vquality, modelName));
    const seconds = String(providerVideoSeconds(config, workFisherSeconds(config.videoSeconds)));
    const generateAudio = boolConfig(config.videoGenerateAudio, true);

    // 参考图：文档只收公开 URL（不收 data URI），本地图先传到上游 /v1/files/upload 换成 URL。
    // 单张失败不该毁掉整单 —— 能发几张发几张。
    const imageUrls: string[] = [];
    for (const image of references.slice(0, 9)) {
        const existing = [image.url, image.dataUrl].map((value) => String(value || "").trim()).find((value) => isPublicHttpUrl(value) && !value.startsWith("data:"));
        if (existing) {
            imageUrls.push(existing);
            continue;
        }
        try {
            const dataUrl = await imageToDataUrl(image);
            if (!dataUrl?.startsWith("data:image/")) continue;
            const blob = await (await fetch(dataUrl)).blob();
            const uploaded = await uploadProviderMediaFile(config, blob, publicImageFilename(blob), options);
            if (isPublicHttpUrl(uploaded) && !uploaded.startsWith("data:")) imageUrls.push(uploaded);
        } catch {
            // 忽略单张失败
        }
    }

    const metadata: Record<string, unknown> = { resolution, ratio, generate_audio: generateAudio };
    // 文档：`images` 只用于图生视频，1 张首帧 / 2 张首尾帧；更多参考素材走 `metadata.content`
    //（一旦给了 content，顶层 images 会被整体覆盖）。
    if (imageUrls.length > 2) {
        metadata.content = imageUrls.map((url) => ({ type: "image_url", image_url: { url } }));
    }
    const images = imageUrls.length <= 2 && imageUrls.length ? imageUrls : undefined;

    const base: Record<string, unknown> = { model: modelName, prompt: promptText, ...(images ? { images } : {}) };
    const attempts: Record<string, unknown>[] = [
        // 文档形状：`seconds` 在顶层。
        { ...base, seconds, metadata },
        // 官方 curl 形状：`seconds` 塞进 metadata（老版 /v1/video/generations 的写法）。
        // 只在第一发 400 时才会走到，避免个别适配器只读这一处。
        { ...base, metadata: { ...metadata, seconds } },
        // 最小合法体：某些严格适配器（不适合 ratio / generate_audio 的模型）会对多余键报 400，
        // 退到只剩文档里最核心的三个字段。
        { ...base, seconds, metadata: { resolution } },
    ];

    let lastError: unknown;
    for (const payload of attempts) {
        // 排查「出片内容跟提示词无关」时最需要的就是「我们到底发了什么」——payload 里没有密钥，
        // 只有 model / prompt / metadata，所以线上也打（提示词截断到 300 字）。
        console.info("[work-fisher] create video body", {
            model: payload.model,
            seconds: payload.seconds ?? (payload.metadata as Record<string, unknown> | undefined)?.seconds,
            images: Array.isArray(payload.images) ? payload.images.length : 0,
            promptPreview: String(payload.prompt || "").slice(0, 300),
            promptLength: String(payload.prompt || "").length,
            metadata: payload.metadata,
        });
        try {
            const postUrl = aiApiUrl(config, "/videos");
            const rawCreated = (await retryAlternateTransport(config, "/videos", postUrl, payload, (url) => axios.post<ApiVideoResponse>(url, payload, { headers: aiHeaders(config, "application/json"), signal: options?.signal }))).data;
            const created = unwrapVideoResponse(rawCreated);
            if (!created.id) throw new Error(apiText("noVideoTaskId"));
            // 上游若回显 prompt，就核对一下：不一致 = 网关把提示词改写了/丢了，
            // 那就是「出片跟提示词无关」的直接证据（比事后猜字段快得多）。
            const echoed = (rawCreated as unknown as { prompt?: unknown; input?: { prompt?: unknown } }) || {};
            const upstreamPrompt = typeof echoed.prompt === "string" ? echoed.prompt : typeof echoed.input?.prompt === "string" ? echoed.input.prompt : "";
            if (upstreamPrompt && promptText && !upstreamPrompt.includes(promptText.slice(0, 12))) {
                console.warn("[work-fisher] 上游回显的提示词与我们提交的不一致（提示词可能在网关被改写）", {
                    sent: promptText.slice(0, 300),
                    got: upstreamPrompt.slice(0, 300),
                });
            }
            return { id: created.id, provider: "openai", model };
        } catch (error) {
            lastError = error;
            if (axios.isCancel(error) || (error instanceof DOMException && error.name === "AbortError")) throw error;
            if (!axios.isAxiosError(error) || error.response?.status !== 400) break;
        }
    }
    throw new Error(readAxiosError(lastError, apiText("videoTaskCreateFailed")));
}

/**
 * work-fisher 上的 MiniMax H3 **ComfyUI 系**（`minimax-h3-comfyui-max` 等）。
 *
 * 🔴 这一族的口径和其余 fisher 模型完全不同：上游在**价格预览**阶段就校验参数，
 *    比例只收 `16:9` / `9:16`，清晰度只收 `480p / 608p / 768p / 896p / 1088p / 1280p / 1440p`。
 *    面板默认档 `720p`、以及 1:1 / 3:4 / 4:3 / 21:9 都会被直接打回 400：
 *    `Aspect ratio must be 16:9 or 9:16 and resolution one of 480p, 608p, …`
 *    （2026-11-16 实测于 `minimax-h3-comfyui-max`。）
 */
export function isWorkFisherH3ComfyuiModel(model?: string | null) {
    const raw = String(model || "").trim().toLowerCase();
    if (!raw) return false;
    // `minimax-h3-comfyui-max` / `minimax_h3_comfyui` / 裸 `h3-comfyui-*` 都算这一族。
    return /minimax[_-]?h3[_-]?comfyui|(?:^|[^a-z0-9])h3[_-]?comfyui/.test(raw);
}

/** H3 ComfyUI 系唯一合法的七档清晰度（顺序 = 面板排列顺序）。 */
export const WORK_FISHER_H3_COMFYUI_RESOLUTIONS = ["480p", "608p", "768p", "896p", "1088p", "1280p", "1440p"] as const;

const WORK_FISHER_H3_COMFYUI_TIERS = [480, 608, 768, 896, 1088, 1280, 1440];

/** 比例档位：只留 16:9 / 9:16，按横竖取向收敛（1:1 归横屏，3:4 归竖屏）。 */
export function normalizeWorkFisherH3ComfyuiRatio(value: string) {
    const ratio = normalizeVideoRatio(value);
    const [width, height] = ratio.split(":").map((part) => Number(part));
    if (!(width > 0) || !(height > 0)) return "16:9";
    return width / height < 0.9 ? "9:16" : "16:9";
}

/** 七档内的最近邻：720→768、1080→1088、2k/4k→1440（超出上限一律夹到顶档）。 */
export function normalizeWorkFisherH3ComfyuiResolution(value: string) {
    const raw = (value || "").trim().toLowerCase().replace(/\s+/g, "");
    if (!raw) return "768p";
    const aliases: Record<string, number> = {
        low: 480,
        sd: 480,
        medium: 768,
        standard: 768,
        auto: 768,
        high: 1088,
        hd: 1088,
        fhd: 1088,
        "2k": 1440,
        "4k": 1440,
        native1080p: 1088,
        native4k: 1440,
        "896": 896,
        "900": 896,
        "1080": 1088,
        "2.5k": 1280,
        "1536": 1440,
    };
    if (aliases[raw] !== undefined) return `${aliases[raw]}p`;
    const numeric = Number(raw.replace(/p$/, ""));
    if (!Number.isFinite(numeric) || numeric <= 0) return "768p";
    let best = WORK_FISHER_H3_COMFYUI_TIERS[0];
    for (const tier of WORK_FISHER_H3_COMFYUI_TIERS) {
        if (Math.abs(tier - numeric) < Math.abs(best - numeric)) best = tier;
    }
    return `${best}p`;
}

/**
 * work-fisher 清晰度档位：480p / 720p / 1080p / 2k / 4k（另有 native1080p / native4k）。
 * 传了 `model` 且属于 H3 ComfyUI 系时改走它的七档白名单 —— **提交与面板都走这一个入口**，
 * 别在别处另写一套 720/1080 的映射。
 */
export function normalizeWorkFisherResolution(value: string, model?: string | null) {
    if (isWorkFisherH3ComfyuiModel(model)) return normalizeWorkFisherH3ComfyuiResolution(value);
    const raw = (value || "").trim().toLowerCase().replace(/\s+/g, "");
    if (!raw) return "720p";
    if (raw === "native1080p" || raw === "native4k" || raw === "2k" || raw === "4k") return raw;
    const aliases: Record<string, string> = {
        low: "480p",
        sd: "480p",
        "480": "480p",
        medium: "720p",
        standard: "720p",
        auto: "720p",
        "720": "720p",
        high: "1080p",
        hd: "1080p",
        "1080": "1080p",
    };
    if (aliases[raw]) return aliases[raw];
    const numeric = Number(raw.replace(/p$/, ""));
    if (!Number.isFinite(numeric)) return "720p";
    if (numeric <= 480) return "480p";
    if (numeric <= 720) return "720p";
    if (numeric <= 1080) return "1080p";
    if (numeric <= 1440) return "2k";
    return "4k";
}

/** work-fisher 时长：整数秒，Seedance 2.0 收 4–15、2.5 收 4–30，这里给 [1,30] 让上游自己校验。 */
function workFisherSeconds(value: string) {
    const seconds = Math.floor(Number(value) || 5);
    return String(Math.max(1, Math.min(30, seconds)));
}

/**
 * Seedance.nz（https://api.seedance.nz 及子域）。同一张站上挂着好几套契约（Seedance 原生 / muse /
 * H3 ComfyUI 系），所以这个门**只判渠道**，具体分流仍由调用方按模型族再收窄。导出给探针与面板用。
 */
export function isSeedanceVideoHost(baseUrl: string) {
    const hostname = videoHostname(baseUrl);
    return hostname === "seedance.nz" || hostname.endsWith(".seedance.nz");
}

/**
 * 🔴 Seedance.nz 上的 MiniMax H3 **ComfyUI 系**（`minimax-h3-comfyui-max` 等）。
 *
 * 为什么必须单独分流：模型名里的 `minimax-h3` 会被 `isRelayMiniMaxH3Video` 命中，套上
 * CometAPI 形状（`size:1344x768` / `resolution:768P` / `aspect_ratio:21:9`）打到 /videos ——
 * 而这一族在 seedance 上只认「`metadata.ratio` = 16:9 | 9:16 + `metadata.resolution` 七档小写」，
 * 其余值直接 400：`Aspect ratio must be 16:9 or 9:16 and resolution one of 480p, 608p, 768p,
 * 896p, 1088p, 1280p, 1440p`（用户 2026-11-21 实测）。
 *
 * 契约（https://api.seedance.nz/docs/#minimax-qwen-media，`minimax-h3-comfyui-max` 一节）：
 *   提交 `POST /v1/video/generations` → `{ model, prompt, seconds, images?, metadata:{ resolution, ratio } }`
 *   查询 `GET /v1/video/generations/{id}`，`data.status = SUCCESS` 后从 `data.result_url` 下载；
 *   `seconds` 整数字符串 3–15（默认 "5"）；`images` ≤9 张 PNG/JPEG/WebP（每张 ≤20MiB，合计 ≤80MiB）；
 *   提示词用 `<Picture n>` 引用第 n 张参考图，**不要写 `<Audio n>`**（声音/台词用文字描述）。
 * 比例 / 清晰度归一直接复用 work-fisher H3 ComfyUI 那套（同一族、同一份白名单）。
 */
export type SeedanceH3ComfyuiVideoRequestBody = {
    model: string;
    prompt: string;
    seconds: string;
    metadata: { resolution: string; ratio: string };
    images?: string[];
};

/** 纯函数：seedance H3 ComfyUI 系提交体（导出供探针断言字段面）。 */
export function buildSeedanceH3ComfyuiPayload(
    config: Pick<AiConfig, "size" | "vquality" | "videoSeconds" | "model" | "videoModel" | "channels">,
    model: string,
    prompt: string,
    images: string[] = [],
): SeedanceH3ComfyuiVideoRequestBody {
    const body: SeedanceH3ComfyuiVideoRequestBody = {
        model: modelOptionName(model).trim(),
        prompt: String(prompt || "").trim(),
        // 文档 3–15 秒整数字符串；空 / 脏值回落默认 "5"。
        seconds: String(Math.min(15, Math.max(3, Math.floor(Number(config.videoSeconds) || 5)))),
        metadata: {
            resolution: submitVideoResolution(config, normalizeWorkFisherH3ComfyuiResolution(config.vquality)),
            ratio: normalizeWorkFisherH3ComfyuiRatio(config.size),
        },
    };
    const list = images.filter((url) => typeof url === "string" && Boolean(url.trim())).slice(0, 9);
    if (list.length) body.images = list;
    return body;
}

/**
 * 参考图：公开 URL 原样用；本地图先传 `/v1/files/upload` 换临时公网 URL
 * （文档要求「参考地址须能公网直接访问」）；上传不可用才退 data URI（同站 muse 契约接受）。
 * 单张失败不毁整单 —— 能发几张发几张。
 */
async function resolveSeedanceH3ComfyuiImages(config: AiConfig, references: ReferenceImage[], options?: RequestOptions): Promise<string[]> {
    const urls: string[] = [];
    for (const image of references.slice(0, 9)) {
        const existing = [image.url, image.dataUrl].map((value) => String(value || "").trim()).find((value) => isPublicHttpUrl(value) && !value.startsWith("data:"));
        if (existing) {
            urls.push(existing);
            continue;
        }
        try {
            const dataUrl = await imageToDataUrl(image);
            if (!dataUrl?.startsWith("data:image/")) continue;
            const blob = await (await fetch(dataUrl)).blob();
            try {
                const uploaded = await uploadProviderMediaFile(config, blob, publicImageFilename(blob), options);
                if (isPublicHttpUrl(uploaded) && !uploaded.startsWith("data:")) {
                    urls.push(uploaded);
                    continue;
                }
            } catch {
                // 渠道没开 /v1/files/upload → 退 data URI，让上游按内容识别。
            }
            urls.push(dataUrl);
        } catch {
            // 忽略单张失败
        }
    }
    return urls;
}

async function createSeedanceH3ComfyuiVideoTask(config: AiConfig, model: string, prompt: string, references: ReferenceImage[], options?: RequestOptions): Promise<VideoGenerationTask> {
    const promptText = String(prompt || "").trim();
    // 🔴 空提示词不下发：ComfyUI 系工作流收不到提示词会用图内示例提示词出片（见 work-fisher 分流同款拦法）。
    if (!promptText && !references.length) throw new Error(apiText("videoPromptRequired"));
    if (!promptText) console.warn(`[seedance-h3-comfyui] ${modelOptionName(model)} 这次没有提示词，上游可能按工作流自带的示例提示词出片`);
    const images = await resolveSeedanceH3ComfyuiImages(config, references, options);
    const payload = buildSeedanceH3ComfyuiPayload(config, model, promptText, images);
    payload.seconds = String(providerVideoSeconds(config, payload.seconds));
    // 排查参数类 400 时最需要的就是「我们到底发了什么」——payload 里没有密钥，线上也打（提示词截断到 300 字）。
    console.info("[seedance-h3-comfyui] create video body", {
        model: payload.model,
        seconds: payload.seconds,
        metadata: payload.metadata,
        images: payload.images?.length ?? 0,
        promptPreview: payload.prompt.slice(0, 300),
        promptLength: payload.prompt.length,
    });
    try {
        return { id: await postMuseVideoTask(config, "/video/generations", payload as unknown as Record<string, unknown>, options), provider: "openai", model };
    } catch (error) {
        // 只有「端点不存在」（404/405）才换 `/videos` 重试一次（文档说两版端点请求体格式相同）；
        // 参数错 / 鉴权错原样抛出，绝不因为 400 重复下单（那是白花钱）。
        if (!isMissingVideoEndpoint(error)) throw new Error(readAxiosError(error, apiText("videoTaskCreateFailed")));
        try {
            return { id: await postMuseVideoTask(config, "/videos", payload as unknown as Record<string, unknown>, options), provider: "openai", model };
        } catch (retryError) {
            throw new Error(readAxiosError(retryError, apiText("videoTaskCreateFailed")));
        }
    }
}

async function createOpenAIVideoTask(config: AiConfig, model: string, prompt: string, references: ReferenceImage[], options?: RequestOptions): Promise<VideoGenerationTask> {
    if (isMetasoH3Video(config, model)) {
        return createMetasoH3VideoTask(config, model, prompt, references, options);
    }
    if (isRelayMiniMaxH3Video(config, model)) {
        return createRelayMiniMaxH3VideoTask(config, model, prompt, references, options);
    }
    // aicost.me 的 Seedance 中转只认 JSON（参考图走 `images: string[]`）。走通用 multipart
    // 分支会被 Go 服务端把表单值当字符串再反序列化进 bool 字段 → HTTP 400。
    if (isAicostJsonVideoHost(config.baseUrl)) {
        return createJsonReferenceVideoTask(config, model, prompt, references, options);
    }
    // 星桥目录模型：同上 JSON 契约（多模态 images/videos/audios），勿走 multipart。
    if (isXingqiaoVideoHost(config.baseUrl) && isXingqiaoCatalogVideoModel(model)) {
        return createJsonReferenceVideoTask(config, model, prompt, references, options);
    }
    // 满血目录：字段是 duration/ratio/mode，勿走 multipart 或 aicost seconds 形状。
    if (isManxueVideoHost(config.baseUrl || "") && isManxueCatalogVideoModel(model)) {
        return createManxueCatalogVideoTask(config, model, prompt, references, options);
    }
    if (shouldUseHaojiVideoAdapter(config.baseUrl || "", model)) {
        return createHaojiVideoTask(config, model, prompt, references, options);
    }

    const ratio = normalizeVideoRatio(config.size);
    const seedance = isSeedanceVideoModel(model);
    const providerSeconds = seedance ? normalizeSeedanceSeconds(config.videoSeconds) : normalizeVideoSeconds(config.videoSeconds, config);
    const seconds = String(providerVideoSeconds(config, providerSeconds));
    // New API Go：`Alias.duration` 是 int（manjuapi 等）；`seconds` 仍可是字符串枚举。
    // 以前 `duration: seconds`（字符串）会炸：cannot unmarshal string into Go struct field .Alias.duration of type int。
    const durationNum = Math.max(1, Math.floor(Number(seconds) || 5));
    const resolution = submitVideoResolution(config, normalizeVideoResolution(config.vquality));
    const modelName = modelOptionName(model);
    const generateAudio = boolConfig(config.videoGenerateAudio, true);
    const watermark = boolConfig(config.videoWatermark, false);

    // Most CN video relays (Seedance / Doubao / New API) expect JSON for text-to-video.
    // Multipart FormData with pixel `size` is a common source of HTTP 400.
    if (!references.length) {
        const payload: Record<string, unknown> = {
            model: modelName,
            prompt,
            // OpenAI / New API Go bindings expect seconds as a string enum (e.g. "5").
            seconds,
            duration: durationNum,
            ratio,
            aspect_ratio: ratio,
            size: seedance ? ratio : normalizeVideoSize(config.size) || ratio,
            resolution,
            resolution_name: resolution,
            generate_audio: generateAudio,
            watermark,
        };
        try {
            const postUrl = aiApiUrl(config, "/videos");
            const created = unwrapVideoResponse(
                (await retryAlternateTransport(config, "/videos", postUrl, payload, (url) => axios.post<ApiVideoResponse>(url, payload, { headers: aiHeaders(config, "application/json"), signal: options?.signal }))).data,
            );
            if (!created.id) throw new Error(apiText("noVideoTaskId"));
            return { id: created.id, provider: "openai", model };
        } catch (error) {
            throw new Error(readAxiosError(error, apiText("videoTaskCreateFailed")));
        }
    }

    const body = new FormData();
    body.append("model", modelName);
    body.append("prompt", prompt);
    body.append("seconds", seconds);
    // FormData 只能是字符串；Go 若把表单再 JSON 反序列化进 int，会走下面的类型错误兜底。
    body.append("duration", String(durationNum));
    body.append("ratio", ratio);
    body.append("aspect_ratio", ratio);
    body.append("resolution", resolution);
    body.append("resolution_name", resolution);
    body.append("generate_audio", String(generateAudio));
    body.append("watermark", String(watermark));
    body.append("preset", "normal");
    if (seedance) body.append("size", ratio);
    else {
        const size = normalizeVideoSize(config.size);
        if (size) body.append("size", size);
    }
    const files = await Promise.all(
        references.slice(0, 7).map(async (image) => {
            const rawDataUrl = await imageToDataUrl(image);
            // Keep the multipart body under the site-proxy cap for large photos.
            const dataUrl = rawDataUrl.startsWith("data:image/") ? await compressReferenceDataUrl(rawDataUrl, Math.max(1, references.length)) : rawDataUrl;
            return dataUrlToFile({ ...image, dataUrl });
        }),
    );
    // OpenAI / New API expect repeated `input_reference`, not `input_reference[]`.
    files.forEach((file) => body.append("input_reference", file));
    const { url: postUrl, bypass } = aiUrlForBody(config, "/videos", body);
    try {
        const created = unwrapVideoResponse(
            (await retryAlternateTransport(config, "/videos", postUrl, body, (url) => axios.post<ApiVideoResponse>(url, body, { headers: aiHeaders(config), signal: options?.signal }))).data,
        );
        if (!created.id) throw new Error(apiText("noVideoTaskId"));
        return { id: created.id, provider: "openai", model };
    } catch (error) {
        const mapped = mapOversizeUploadError(error, bypass);
        // 部分 New API 系（Go）中转把 multipart 字段一律当字符串再反序列化进结构体：
        // `…generate_audio of type bool` / `…duration of type int`
        // → 挂了参考图必 400（文生视频走 JSON 反而正常）。这类渠道只能换 JSON + `images[]` 再试。
        if (isGoFormTypeUnmarshalError(mapped)) {
            try {
                return await createJsonReferenceVideoTask(config, model, prompt, references, options);
            } catch (fallbackError) {
                throw new Error(readAxiosError(fallbackError, apiText("videoTaskCreateFailed")));
            }
        }
        throw new Error(readAxiosError(mapped, apiText("videoTaskCreateFailed")));
    }
}

/**
 * JSON + `images` / `videos` / `audios` 提交：aicost.me 的 Seedance 契约（https://www.aicost.me/api-docs），
 * 同时作为 New API 系中转「multipart 字段被字符串化」的兜底形状。
 *
 *   POST /v1/videos   application/json
 *   { model, prompt, seconds, aspect_ratio, resolution, images?, videos?, audios? }
 *   查询 GET /v1/videos/{id}（结果在 `result_url`），下载 GET /v1/videos/{id}/content
 *
 * Seedance2.5（`seedance2.5-af-720p` / `seedance2.5-mm-720p` 等）额外支持最多 30 图 / 10 视频 / 10 音频，
 * 时长按型号白名单（AF 4–30、MM 5–30）；旧 Seedance 2.0 仍按 4–15 + 仅图片。
 *
 * 🔴 关键：**一个字符串化的 bool 都不能发**。Go 端 `generate_audio bool` / `watermark bool`
 *    收到 `"true"` 会直接 unmarshal 失败；`seconds` 也发数字而不是 `"5"`。文档里没有的
 *    `preset` / `size` / `duration` / `resolution_name` 也一律不发，少一个字段少一种 400。
 */
export type JsonVideoRequestBody = {
    model: string;
    prompt: string;
    seconds: number;
    /** New API `Alias.duration` 要 int；与 seconds 同值发给认 duration 的中转。 */
    duration?: number;
    aspect_ratio: string;
    resolution: string;
    images?: string[];
    videos?: string[];
    audios?: string[];
};

/**
 * aicost.me JSON 视频型号能力（模型广场 / api-docs §5 + boyesir 列表 + 用户实测）：
 * - `seedance2.5-af-720p`：4–30s · 固定 720p · 30 图 / 10 视频 / 10 音频
 * - `seedance2.5-mm-720p`：5–30s · 固定 720p · 30 图 / 10 视频 / 10 音频
 * - `seedance2.5-aa-720p`：5–30s · 固定 720p · 30 图 / 10 视频 / 10 音频（2026-12-07 用户报障补登）
 * - `VT-Happywan-Prime-480p` / `-480p-2`：4–45s · 固定 480p（含 21:9）
 * - `VT-Happywan-Prime-720p-2` / `-aa-720p` / `-lec-720p`：4–45s · 固定 720p（含 21:9）
 * - `VT-Happywan-Prime-aa-1080p`：4–45s · 固定 1080p（含 21:9）
 */
export type AicostSeedance25Spec = {
    durationMin: number;
    durationMax: number;
    durationFallback: number;
    ratios: string[];
    resolutions: string[];
    maxImages: number;
    maxVideos: number;
    maxAudios: number;
    /**
     * 图 + 视频 + 音频**合计**上限（缺省 = 不限制）。
     *
     * 🔴 有些型号分项各给 9，但总量只收 9（星桥 `seedance2.5-480p-on`：
     *    「最多 9 张参考图与 9 段参考音频，图片与音频合计最多 9 个文件」）。
     *    只按分项截断就会凑出 9 图 + 3 音 = 12 个 → 上游 400，钱和时间都白花。
     */
    maxTotalRefs?: number;
};

const AICOST_SEEDANCE25_RATIOS = ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9", "auto"] as const;

const AICOST_SPEC_SEEDANCE25_AF_720P: AicostSeedance25Spec = {
    durationMin: 4,
    durationMax: 30,
    durationFallback: 5,
    ratios: [...AICOST_SEEDANCE25_RATIOS],
    resolutions: ["720p"],
    maxImages: 30,
    maxVideos: 10,
    maxAudios: 10,
};

const AICOST_SPEC_SEEDANCE25_MM_720P: AicostSeedance25Spec = {
    durationMin: 5,
    durationMax: 30,
    durationFallback: 5,
    ratios: [...AICOST_SEEDANCE25_RATIOS],
    resolutions: ["720p"],
    maxImages: 30,
    maxVideos: 10,
    maxAudios: 10,
};

/**
 * `aa` 档，2026-12-07 用户报障「aicost 的 seedance2.5-aa-720p 生视频报错」。
 *
 * 🔴 它此前只能落到 `AICOST_SPEC_SEEDANCE25_DEFAULT`（下限 4 秒）：模型实际是 5 秒起，
 *    面板默认/脚本排期给出 4 秒时上游直接 400 参数错误。显式登记成 5–30 就消失。
 *    分辨率仍以模型名后缀为准（720p），不接受 UI 的 1080p —— 文档 §2 写明
 *    「resolution 必须在该模型支持范围内，传其它值返回参数错误」。
 */
const AICOST_SPEC_SEEDANCE25_AA_720P: AicostSeedance25Spec = {
    durationMin: 5,
    durationMax: 30,
    durationFallback: 5,
    ratios: [...AICOST_SEEDANCE25_RATIOS],
    resolutions: ["720p"],
    maxImages: 30,
    maxVideos: 10,
    maxAudios: 10,
};

/**
 * `qq` 档（2026-12-07 用户要求适配 `seedance2.5-qq-720p`）。
 *
 * 文档（api-docs §3）只给到「720p 专属模型：分辨率固定 720p、时长按模型配置」这一层，
 * 逐个卖家后缀（af / mm / aa / qq…）的参数要按模型广场；同族三个档实测都是 5–30s 起 720p
 * 固定、30 图 / 10 视频 / 10 音频，这里沿用同口径显式登记 —— 好处是**有独立条目**：
 * 哪天广场给出 qq 的专属区间（比如 4s 起、或只收 4 种画幅），只改这一处即可，
 * 不会再像 `aa` 那样被兜底值（下限 4 秒）坑成 400。
 */
const AICOST_SPEC_SEEDANCE25_QQ_720P: AicostSeedance25Spec = {
    durationMin: 5,
    durationMax: 30,
    durationFallback: 5,
    ratios: [...AICOST_SEEDANCE25_RATIOS],
    resolutions: ["720p"],
    maxImages: 30,
    maxVideos: 10,
    maxAudios: 10,
};

/**
 * HappyWan Prime 族（aicost.me）：时长一律 **4–45 秒**；画幅六档含 21:9（另保留 `auto`）。
 * 分辨率按型号后缀固定，勿混档。
 * 参考上限按同站多模态契约给宽（上游会明确拒不支持的字段/数量）。
 */
const AICOST_SPEC_HAPPYWAN_PRIME_480P: AicostSeedance25Spec = {
    durationMin: 4,
    durationMax: 45,
    durationFallback: 5,
    ratios: [...AICOST_SEEDANCE25_RATIOS],
    resolutions: ["480p"],
    maxImages: 30,
    maxVideos: 10,
    maxAudios: 10,
};

const AICOST_SPEC_HAPPYWAN_PRIME_720P: AicostSeedance25Spec = {
    durationMin: 4,
    durationMax: 45,
    durationFallback: 5,
    ratios: [...AICOST_SEEDANCE25_RATIOS],
    resolutions: ["720p"],
    maxImages: 30,
    maxVideos: 10,
    maxAudios: 10,
};

const AICOST_SPEC_HAPPYWAN_PRIME_1080P: AicostSeedance25Spec = {
    durationMin: 4,
    durationMax: 45,
    durationFallback: 5,
    ratios: [...AICOST_SEEDANCE25_RATIOS],
    resolutions: ["1080p"],
    maxImages: 30,
    maxVideos: 10,
    maxAudios: 10,
};

const AICOST_SEEDANCE25_SPECS: Record<string, AicostSeedance25Spec> = {
    "seedance2.5-af-720p": AICOST_SPEC_SEEDANCE25_AF_720P,
    "seedance2.5-mm-720p": AICOST_SPEC_SEEDANCE25_MM_720P,
    "seedance2.5-aa-720p": AICOST_SPEC_SEEDANCE25_AA_720P,
    "seedance2.5-qq-720p": AICOST_SPEC_SEEDANCE25_QQ_720P,
    "VT-Happywan-Prime-480p": AICOST_SPEC_HAPPYWAN_PRIME_480P,
    "vt-happywan-prime-480p": AICOST_SPEC_HAPPYWAN_PRIME_480P,
    "VT-Happywan-Prime-480p-2": AICOST_SPEC_HAPPYWAN_PRIME_480P,
    "vt-happywan-prime-480p-2": AICOST_SPEC_HAPPYWAN_PRIME_480P,
    "VT-Happywan-Prime-720p-2": AICOST_SPEC_HAPPYWAN_PRIME_720P,
    "vt-happywan-prime-720p-2": AICOST_SPEC_HAPPYWAN_PRIME_720P,
    "VT-Happywan-Prime-aa-720p": AICOST_SPEC_HAPPYWAN_PRIME_720P,
    "vt-happywan-prime-aa-720p": AICOST_SPEC_HAPPYWAN_PRIME_720P,
    "VT-Happywan-Prime-lec-720p": AICOST_SPEC_HAPPYWAN_PRIME_720P,
    "vt-happywan-prime-lec-720p": AICOST_SPEC_HAPPYWAN_PRIME_720P,
    "VT-Happywan-Prime-aa-1080p": AICOST_SPEC_HAPPYWAN_PRIME_1080P,
    "vt-happywan-prime-aa-1080p": AICOST_SPEC_HAPPYWAN_PRIME_1080P,
};

/**
 * 其它 `seedance2.5-*` 的兜底：docs §5 写 1–30（按型号）、30/10/10；分辨率跟模型名后缀。
 *
 * 🔴 下限取 5 而不是 4：`5` 对「4–30」的型号完全合法，而 `4` 对「5–30」的型号会直接 400。
 *    型号未登记时选能够同时通过两类下限的那个值，才不会再冒出「未知 2.5 型号一点就报参数错」。
 */
const AICOST_SPEC_SEEDANCE25_DEFAULT: AicostSeedance25Spec = {
    durationMin: 5,
    durationMax: 30,
    durationFallback: 5,
    ratios: [...AICOST_SEEDANCE25_RATIOS],
    resolutions: ["720p"],
    maxImages: 30,
    maxVideos: 10,
    maxAudios: 10,
};

/**
 * 取 aicost Seedance2.5 白名单；非 2.5 返回 null。
 *
 * 🔴 型号名判定必须**宽松**：以前是 `/^seedance2\.5/`，只认「seedance2.5」这种连写。
 *    模型广场里实际会出现 `seedance 2.5-qq-720p`（空格）、`seedance2_5-…`、`seedance-2.5-…`
 *    这些写法，一律判不出 2.5 → 落到非目录支路（4–15 秒 + OpenAI 式请求体）→ 上游直接 400。
 *    现在按「seedance + 分隔符 + 2.5」认，分隔符允许空格 / 短横 / 下划线 / 点。
 */
const AICOST_SEEDANCE25_NAME = /^seedance[\s._-]*2[._]5/i;

export function aicostSeedance25VideoSpec(model: string): AicostSeedance25Spec | null {
    const name = modelOptionName(model).trim();
    if (AICOST_SEEDANCE25_SPECS[name]) return AICOST_SEEDANCE25_SPECS[name];
    const lower = name.toLowerCase();
    for (const [key, spec] of Object.entries(AICOST_SEEDANCE25_SPECS)) {
        if (key.toLowerCase() === lower) return spec;
    }
    // HappyWan Prime 族：4–45s，分辨率跟型号后缀；别落到 Seedance2.5 的 5–30 / 720p。
    if (/happywan[-_]?prime/i.test(name)) {
        const resolution = resolutionFromModelName(name) || "720p";
        if (resolution === "480p") return AICOST_SPEC_HAPPYWAN_PRIME_480P;
        if (resolution === "1080p") return AICOST_SPEC_HAPPYWAN_PRIME_1080P;
        return AICOST_SPEC_HAPPYWAN_PRIME_720P;
    }
    if (!AICOST_SEEDANCE25_NAME.test(name)) return null;
    // 同族卖家后缀（af / mm / aa / qq / …）未登记时：分辨率跟模型名后缀，其余用保守兜底。
    const resolution = resolutionFromModelName(name) || "720p";
    return { ...AICOST_SPEC_SEEDANCE25_DEFAULT, resolutions: [resolution] };
}

export function isAicostSeedance25VideoModel(model: string) {
    return Boolean(aicostSeedance25VideoSpec(model));
}

export function aicostSeedance25DurationValue(model: string, seconds: string) {
    const spec = aicostSeedance25VideoSpec(model);
    if (!spec) return Math.max(4, Math.min(15, Math.floor(Number(seconds) || 5)));
    return clampCatalogDuration(spec, seconds);
}

export function aicostSeedance25RatioValue(model: string, size: string) {
    const spec = aicostSeedance25VideoSpec(model);
    if (!spec) return normalizeVideoRatio(size);
    return pickCatalogRatio(spec, size);
}

export function aicostSeedance25ResolutionValue(model: string, quality: string) {
    const spec = aicostSeedance25VideoSpec(model);
    if (!spec) return resolutionFromModelName(model) || normalizeVideoResolution(quality);
    return pickCatalogResolution(spec, model, quality);
}

export function aicostSeedance25SecondOptions(model: string) {
    const spec = aicostSeedance25VideoSpec(model);
    if (!spec) return [4, 5, 6, 8, 10, 12, 15];
    // 含 45：HappyWan Prime 等 4–45s 型号要能点到顶档；max≤30 的型号会被 filter 掉。
    const presets = [4, 5, 6, 8, 10, 12, 15, 20, 24, 30, 35, 40, 45];
    return presets.filter((value) => value >= spec.durationMin && value <= spec.durationMax);
}

export function aicostSeedance25SecondsMax(model: string) {
    return aicostSeedance25VideoSpec(model)?.durationMax || 15;
}

/**
 * 模型名自带分辨率后缀时以它为准：aicost 的模型广场就按这个规则命名
 * （`seedance2.0-xxx-720p`、`seedance2.0-xxx-1080p`、用户的 `2.5-480p-…`），
 * 官方文档也写明「720p 专属模型只收 720p，传别的值返回参数错误」。
 */
function resolutionFromModelName(model: string) {
    const matched = modelOptionName(model).match(/(?:^|[^0-9])(480|720|1080)\s*p(?:[^a-z0-9]|$)/i);
    return matched ? `${matched[1]}p` : "";
}

/**
 * JSON 多模态视频白名单：aicost Seedance2.5 与星桥目录模型共用同一请求体形状
 * （`seconds` 数字 + `aspect_ratio` + `resolution` + images/videos/audios）。
 *
 * 🔴 **星桥静态表优先**：`aicostSeedance25VideoSpec()` 对未登记的 `seedance2.5-*` 有**名字正则兜底**
 * （返回「4–15 / 720p」的保守默认）。星桥 `seedance2.5-480p-on` 正好命中那条正则，
 * 若先查 aicost，就会把已登记的真实规格（4–12 / 480p / 图音合计 9）覆盖成默认值 ——
 * 面板显示对、提交体却按旧口径截断。谁有精确条目谁先答。
 */
function multimodalJsonVideoSpec(model: string): AicostSeedance25Spec | null {
    return xingqiaoCatalogVideoSpec(model) || aicostSeedance25VideoSpec(model);
}

/**
 * 纯函数：aicost.me / 星桥 / New API 系「JSON 视频」请求体。
 * 只发文档里有的字段，且 `seconds` 是**数字**——Go 端 `json.Unmarshal` 不会帮我们做
 * `"6"` → `6` 的转换，类型不对就是 400。
 */

export function buildJsonVideoRequestBody(
    config: Pick<AiConfig, "size" | "vquality" | "videoSeconds" | "model" | "videoModel" | "channels">,
    model: string,
    prompt: string,
    images: string[] = [],
    videos: string[] = [],
    audios: string[] = [],
): JsonVideoRequestBody {
    const name = modelOptionName(model);
    const catalog = multimodalJsonVideoSpec(name);
    const maxImages = catalog?.maxImages ?? 7;
    const maxVideos = catalog?.maxVideos ?? 0;
    const maxAudios = catalog?.maxAudios ?? 0;
    const secondsNum = catalog
        ? clampCatalogDuration(catalog, config.videoSeconds || "")
        : Math.max(4, Math.min(15, Math.floor(Number(config.videoSeconds) || 5)));
    const body: JsonVideoRequestBody = {
        model: name,
        prompt,
        seconds: secondsNum,
        // New API Alias.duration 是 int；与 seconds 同值，避免只发 seconds 的渠道仍读 duration。
        duration: secondsNum,
        aspect_ratio: catalog ? pickCatalogRatio(catalog, config.size || "") : normalizeVideoRatio(config.size),
        resolution: submitVideoResolution(
            config,
            catalog ? pickCatalogResolution(catalog, name, config.vquality || "") : resolutionFromModelName(name) || normalizeVideoResolution(config.vquality),
        ),
    };
    if (images.length) body.images = images.slice(0, maxImages);
    if (videos.length && maxVideos > 0) body.videos = videos.slice(0, maxVideos);
    if (audios.length && maxAudios > 0) body.audios = audios.slice(0, maxAudios);
    /**
     * 「分项都够、合计超了」的兜底截断（`maxTotalRefs`，见类型注释）。
     *
     * 优先级：**音频 → 图 → 视频**。音频是用户专门锁进提示词的那条（音色/台词），
     * 被静默丢掉就是「成片没人声」，比少两张参考图严重得多；视频多数型号本来就 0。
     * 只在确实超限时才动手，未声明 `maxTotalRefs` 的型号完全不受影响。
     */
    const totalLimit = catalog?.maxTotalRefs || 0;
    if (totalLimit > 0) {
        let budget = totalLimit;
        const take = (list: string[] | undefined) => {
            if (!list?.length) return undefined;
            const kept = list.slice(0, Math.max(0, budget));
            budget -= kept.length;
            return kept.length ? kept : undefined;
        };
        const keptAudios = take(body.audios);
        const keptImages = take(body.images);
        const keptVideos = take(body.videos);
        if (keptAudios !== body.audios) {
            if (keptAudios) body.audios = keptAudios;
            else delete body.audios;
        }
        if (keptImages !== body.images) {
            if (keptImages) body.images = keptImages;
            else delete body.images;
        }
        if (keptVideos !== body.videos) {
            if (keptVideos) body.videos = keptVideos;
            else delete body.videos;
        }
    }
    return body;
}

function clampCatalogDuration(spec: AicostSeedance25Spec, seconds: string) {
    const raw = Math.floor(Number(seconds) || spec.durationFallback);
    return Math.max(spec.durationMin, Math.min(spec.durationMax, raw));
}

function pickCatalogRatio(spec: AicostSeedance25Spec, size: string) {
    if (!spec.ratios?.length) return normalizeVideoRatio(size);
    const raw = (size || "").trim();
    /**
     * 自动画幅的**字面值各站不同**：aicost / 通联收 `auto`，星桥 `seedance2.5-480p-on` 收 `adaptive`。
     * 以前只认 `auto`，遇到只有 `adaptive` 的白名单就会把「自动」悄悄收敛成 16:9（看着像没生效）。
     * 这里按白名单里实际存在的那个自动值回填，不硬编码某一个写法。
     */
    const autoKey = spec.ratios.find((item) => item === "auto" || item === "adaptive");
    if ((!raw || raw === "auto" || raw === "adaptive") && autoKey) return autoKey;
    if (spec.ratios.includes(raw)) return raw;
    const ratio = normalizeVideoRatio(raw);
    if (spec.ratios.includes(ratio)) return ratio;
    return spec.ratios.find((item) => item !== "auto" && item !== "adaptive") || spec.ratios[0];
}

function pickCatalogResolution(spec: AicostSeedance25Spec, model: string, quality: string) {
    if (!spec.resolutions?.length) return resolutionFromModelName(model) || normalizeVideoResolution(quality);
    if (spec.resolutions.length === 1) return spec.resolutions[0];
    const fromName = resolutionFromModelName(model);
    if (fromName && spec.resolutions.includes(fromName)) return fromName;
    const normalized = normalizeVideoResolution(quality);
    if (spec.resolutions.includes(normalized)) return normalized;
    return spec.resolutions[0];
}

async function createJsonReferenceVideoTask(
    config: AiConfig,
    model: string,
    prompt: string,
    references: ReferenceImage[],
    options?: RequestOptions,
): Promise<VideoGenerationTask> {
    if (!prompt.trim()) throw new Error(apiText("videoTaskCreateFailed"));
    const modelName = modelOptionName(model);
    const catalog = multimodalJsonVideoSpec(modelName);
    const maxImages = catalog?.maxImages ?? 7;
    const images = await buildJsonReferenceImages(references, maxImages);
    const videos =
        catalog && catalog.maxVideos > 0
            ? await resolveAicostJsonReferenceMediaUrls(config, options?.referenceVideos || [], "video", catalog.maxVideos, options)
            : [];
    const audios =
        catalog && catalog.maxAudios > 0
            ? await resolveAicostJsonReferenceMediaUrls(config, options?.referenceAudios || [], "audio", catalog.maxAudios, options)
            : [];
    const payload = buildJsonVideoRequestBody(config, modelName, prompt, images, videos, audios);
    const seconds = providerVideoSeconds(config, payload.seconds);
    payload.seconds = Number(seconds);
    if (payload.duration !== undefined) payload.duration = Number(seconds);
    // 参考图是 data URL 时 body 会很大：交给 aiUrlForBody 决定是否绕开站点代理。
    const { url: postUrl, bypass } = aiUrlForBody(config, "/videos", payload);
    try {
        const created = unwrapVideoResponse(
            (await retryAlternateTransport(config, "/videos", postUrl, payload, (url) => axios.post<ApiVideoResponse>(url, payload, { headers: aiHeaders(config, "application/json"), signal: options?.signal }))).data,
        );
        if (!created.id) throw new Error(apiText("noVideoTaskId"));
        return { id: created.id, provider: "openai", model };
    } catch (error) {
        throw new Error(readAxiosError(mapOversizeUploadError(error, bypass), apiText("videoTaskCreateFailed")));
    }
}

/** coze.mqnuo.com 720P 档画幅 → 像素尺寸（/api-docs.html §5.4，aspect_ratio 与 size 必须一致）。 */
const COZE_MQNUO_720P_SIZE: Record<string, string> = {
    "16:9": "1280x720",
    "9:16": "720x1280",
    "1:1": "720x720",
    "4:3": "1024x768",
    "3:4": "768x1024",
    "21:9": "1680x720",
};

/**
 * 纯函数：coze.mqnuo.com `/v1/videos` 请求体（/api-docs.html §5.1）。
 * 只发文档声明的字段，参考素材走 `images`/`audios`/`videos` 字符串数组
 * （不是 multipart `input_reference`，也不夹 `duration`/`ratio`/`generate_audio`/`watermark`）。
 * 导出给探针直接打。
 */
export function buildCozeMqnuoVideoRequestBody(
    config: Pick<AiConfig, "size" | "vquality" | "videoSeconds" | "model" | "videoModel" | "channels">,
    model: string,
    prompt: string,
    images: string[] = [],
    videos: string[] = [],
    audios: string[] = [],
): Record<string, unknown> {
    const name = modelOptionName(model);
    const spec = cozeMqnuoVideoSpec(name);
    const durationMin = spec?.durationMin ?? 5;
    const durationMax = spec?.durationMax ?? 45;
    const rawSeconds = Math.floor(Number(config.videoSeconds) || spec?.durationFallback || 5);
    const seconds = String(Math.max(durationMin, Math.min(durationMax, rawSeconds)));
    const ratio = normalizeVideoRatio(config.size);
    const size = COZE_MQNUO_720P_SIZE[ratio] || "1280x720";
    const body: Record<string, unknown> = {
        model: name,
        prompt,
        seconds,
        aspect_ratio: ratio,
        size,
        resolution: submitVideoResolution(config, "720P"),
    };
    if (images.length) body.images = images.slice(0, spec?.maxImages ?? 10);
    if (videos.length) body.videos = videos.slice(0, spec?.maxVideos ?? 5);
    if (audios.length) body.audios = audios.slice(0, spec?.maxAudios ?? 5);
    return body;
}

async function createCozeMqnuoVideoTask(
    config: AiConfig,
    model: string,
    prompt: string,
    references: ReferenceImage[],
    options?: RequestOptions,
): Promise<VideoGenerationTask> {
    if (!prompt.trim()) throw new Error(apiText("videoTaskCreateFailed"));
    const modelName = modelOptionName(model);
    const spec = cozeMqnuoVideoSpec(modelName);
    const images = await buildJsonReferenceImages(references, spec?.maxImages ?? 10);
    const videos =
        spec && spec.maxVideos > 0
            ? await resolveAicostJsonReferenceMediaUrls(config, options?.referenceVideos || [], "video", spec.maxVideos, options)
            : [];
    const audios =
        spec && spec.maxAudios > 0
            ? await resolveAicostJsonReferenceMediaUrls(config, options?.referenceAudios || [], "audio", spec.maxAudios, options)
            : [];
    const payload = buildCozeMqnuoVideoRequestBody(config, model, prompt, images, videos, audios);
    // 管理员手填时长是唯一约束来源；未配置时沿用模型规格 clamp 后的秒数。
    payload.seconds = String(providerVideoSeconds(config, String(payload.seconds)));
    const { url: postUrl, bypass } = aiUrlForBody(config, "/videos", payload);
    try {
        const created = unwrapVideoResponse(
            (await retryAlternateTransport(config, "/videos", postUrl, payload, (url) => axios.post<ApiVideoResponse>(url, payload, { headers: aiHeaders(config, "application/json"), signal: options?.signal }))).data,
        );
        const id = created.id || (created as ApiVideoResponse & { task_id?: string }).task_id;
        if (!id) throw new Error(apiText("noVideoTaskId"));
        return { id, provider: "openai", model };
    } catch (error) {
        throw new Error(readAxiosError(mapOversizeUploadError(error, bypass), apiText("videoTaskCreateFailed")));
    }
}

/**
 * 参考图 → `images[]`：公网 URL 原样用，本地图转 data URL（aicost 明确接受
 * `data:image/...;base64,...`）并按张数压体积，别把 body 顶到对方 413 线上。
 */
async function buildJsonReferenceImages(references: ReferenceImage[], maxCount = 7): Promise<string[]> {
    if (!references.length || maxCount <= 0) return [];
    const selected = references.slice(0, maxCount);
    const count = Math.max(1, selected.length);
    const maxBytes = Math.min(650_000, Math.floor(2_200_000 / count));
    const images: string[] = [];
    for (const image of selected) {
        const remote = [image.url, image.dataUrl]
            .map((value) => String(value || "").trim())
            .find((value) => isPublicHttpUrl(value) && !value.startsWith("data:") && !/^blob:/i.test(value));
        if (remote) {
            images.push(remote);
            continue;
        }
        try {
            const dataUrl = await imageToDataUrl(image);
            if (!dataUrl?.startsWith("data:image/")) continue;
            images.push(await compressReferenceDataUrl(dataUrl, count, { maxEdge: 1280, maxBytes }));
        } catch {
            // 单张读不出来就跳过，别让整单失败（与 H3 路径一致）。
        }
    }
    return images;
}

/**
 * aicost Seedance2.5 参考视频 / 音频 → 公网 URL。
 * JSON 契约收 HTTPS / Data URI，但音视频体积大，优先公网直链，本地素材走 `/files/upload`。
 */
async function resolveAicostJsonReferenceMediaUrls(
    config: AiConfig,
    items: Array<{ url?: string; storageKey?: string; name?: string; type?: string }>,
    kind: "video" | "audio",
    maxCount: number,
    options?: RequestOptions,
): Promise<string[]> {
    if (maxCount <= 0 || !items.length) return [];
    const urls: string[] = [];
    for (const item of items.slice(0, maxCount)) {
        const source = String(item.url || "").trim();
        const storageKey = String(item.storageKey || "").trim();
        if (source && isPublicHttpUrl(source) && !/^blob:/i.test(source) && !source.startsWith("data:")) {
            urls.push(source);
            continue;
        }
        try {
            let blob: Blob | null = null;
            if (storageKey.includes(":")) {
                try {
                    const { getMediaBlob } = await import("@/services/file-storage");
                    blob = (await getMediaBlob(storageKey)) || null;
                } catch {
                    blob = null;
                }
            }
            if (!blob && source) {
                if (/^data:/i.test(source)) {
                    blob = await (await fetch(source)).blob();
                } else if (/^blob:/i.test(source) || source.startsWith("/")) {
                    blob = await (await fetch(source, { signal: options?.signal })).blob();
                } else if (isPublicHttpUrl(source)) {
                    const response = await axios.get<Blob>(proxyMediaUrl(source), { responseType: "blob", signal: options?.signal });
                    blob = response.data;
                }
            }
            if (!blob?.size) continue;
            const mime = blob.type || item.type || (kind === "video" ? "video/mp4" : "audio/mpeg");
            const typed = blob.type === mime ? blob : new Blob([blob], { type: mime });
            const filename = item.name || (kind === "video" ? "reference.mp4" : "reference.mp3");
            const uploaded = await uploadProviderMediaFile(config, typed, filename, options);
            if (uploaded) urls.push(uploaded);
        } catch (error) {
            if (options?.signal?.aborted) throw error;
            console.warn(`[aicost] 参考${kind === "video" ? "视频" : "音频"}换公网 URL 失败，已跳过该条`, error);
        }
    }
    return urls;
}

/** 识别「multipart 表单值被字符串化后再反序列化进 bool 字段」这一类 Go 中转错误。 */
function isGoFormTypeUnmarshalError(error: unknown) {
    if (!axios.isAxiosError(error)) return false;
    const data = error.response?.data;
    const text = typeof data === "string" ? data : data ? JSON.stringify(data) : String(error.message || "");
    // bool（generate_audio）/ int（duration）都会被 multipart 字符串化后炸。
    return /cannot unmarshal .* into Go struct field .* of type (bool|int|float64|float32)/i.test(text);
}

/** @deprecated 用 isGoFormTypeUnmarshalError；保留别名以免漏改调用点。 */
function isGoFormBoolUnmarshalError(error: unknown) {
    return isGoFormTypeUnmarshalError(error);
}

/**
 * Metaso MiniMax-H3 via OpenAI-compatible /v1/videos.
 * Spec shape: https://metaso.cn/minimax-h3/new-api-guide
 * Note: that guide's `sora-2` is a New API *channel mapping alias*.
 * Calling https://metaso.cn/api/openai directly requires the real model id (e.g. MiniMax-H3).
 */
async function createMetasoH3VideoTask(config: AiConfig, model: string, prompt: string, references: ReferenceImage[], options?: RequestOptions): Promise<VideoGenerationTask> {
    if (!references.length) throw new Error(apiText("metasoH3ImageRequired"));
    const modelName = resolveMetasoDirectModelName(model);
    const seconds = providerVideoSeconds(config, normalizeMetasoH3Seconds(config.videoSeconds));
    const size = normalizeMetasoH3Size(config.size, config.vquality);
    const trimmedPrompt = prompt.trim();
    if (!trimmedPrompt) throw new Error(apiText("videoTaskCreateFailed"));

    const { publicUrl, dataUrl, file } = await resolveMetasoH3ImageSources(references[0], size, options);
    const attempts: Array<() => Promise<VideoGenerationTask>> = [];

    // 1) JSON + public HTTPS (docs shape).
    if (publicUrl) {
        attempts.push(() => postMetasoH3VideoJson(config, model, modelName, trimmedPrompt, seconds, size, publicUrl, options));
    }
    // 2) Multipart file (OpenAI-native local reference; Metaso has no /files/upload).
    if (file) {
        attempts.push(async () => {
            const body = new FormData();
            body.append("model", modelName);
            body.append("prompt", trimmedPrompt);
            body.append("seconds", String(seconds));
            body.append("size", size);
            body.append("input_reference", file);
            const { url: postUrl, bypass } = aiUrlForBody(config, "/videos", body);
            const created = unwrapVideoResponse(
                (await axios.post<ApiVideoResponse>(postUrl, body, { headers: aiHeaders(config), signal: options?.signal }).catch((error: unknown) => {
                    throw mapOversizeUploadError(error, bypass);
                })).data,
            );
            if (!created.id) throw new Error(apiText("noVideoTaskId"));
            return { id: created.id, provider: "openai", model };
        });
    }
    // 3) JSON + data URL (OpenAI image_url allows base64).
    if (dataUrl) {
        attempts.push(() => postMetasoH3VideoJson(config, model, modelName, trimmedPrompt, seconds, size, dataUrl, options));
    }
    if (!attempts.length) throw new Error(apiText("metasoH3PublicImageRequired"));

    let lastError: unknown;
    for (const attempt of attempts) {
        try {
            return await attempt();
        } catch (error) {
            lastError = error;
            if (axios.isCancel(error) || (error instanceof DOMException && error.name === "AbortError")) throw error;
            if (!axios.isAxiosError(error) || error.response?.status !== 400) break;
        }
    }
    throw new Error(readAxiosError(lastError, apiText("videoTaskCreateFailed")));
}

async function postMetasoH3VideoJson(
    config: AiConfig,
    model: string,
    modelName: string,
    prompt: string,
    seconds: number,
    size: string,
    imageUrl: string,
    options?: RequestOptions,
): Promise<VideoGenerationTask> {
    const payload = {
        model: modelName,
        prompt,
        seconds,
        size,
        input_reference: { image_url: imageUrl },
    };
    // Inline base64 can exceed the site-proxy body cap — bypass to direct POST when it does.
    const { url: postUrl, bypass } = aiUrlForBody(config, "/videos", payload);
    const created = unwrapVideoResponse(
        (await axios.post<ApiVideoResponse>(postUrl, payload, { headers: aiHeaders(config, "application/json"), signal: options?.signal }).catch((error: unknown) => {
            throw mapOversizeUploadError(error, bypass);
        })).data,
    );
    if (!created.id) throw new Error(apiText("noVideoTaskId"));
    return { id: created.id, provider: "openai", model };
}

/**
 * Prefer a public HTTPS URL (docs examples). Keep a sized file/data URL as fallbacks
 * when temp hosts fail or Metaso cannot fetch the hosted file.
 */
async function resolveMetasoH3ImageSources(image: ReferenceImage, size: string, options?: RequestOptions) {
    const existing = [image.url, image.dataUrl].map((value) => String(value || "").trim()).find((value) => isPublicHttpUrl(value) && !value.startsWith("data:") && !/^blob:/i.test(value));
    const rawDataUrl = await imageToDataUrl(image);
    if (!rawDataUrl?.startsWith("data:image/")) {
        if (existing) return { publicUrl: existing, dataUrl: "", file: null as File | null };
        throw new Error(apiText("metasoH3ImageUnreadable"));
    }

    const sizedDataUrl = await resizeImageDataUrlToExactSize(rawDataUrl, size);
    const blob = await (await fetch(sizedDataUrl)).blob();
    const file = new File([blob], publicImageFilename(blob), { type: blob.type || "image/jpeg" });
    let publicUrl = "";
    try {
        const hosted = await uploadTemporaryPublicImage(blob, publicImageFilename(blob), options?.signal);
        if (isPublicHttpUrl(hosted) && !hosted.startsWith("data:")) publicUrl = hosted;
    } catch {
        // Temp hosts may be blocked; multipart / data URL still work.
    }

    const dataUrl = sizedDataUrl.startsWith("data:image/") && sizedDataUrl.length < 3_500_000 ? sizedDataUrl : "";
    if (!publicUrl && !dataUrl && !file.size) {
        if (existing) return { publicUrl: existing, dataUrl: "", file: null };
        throw new Error(apiText("metasoH3PublicImageRequired"));
    }
    return { publicUrl, dataUrl, file };
}

/** Direct Metaso OpenAI root expects MiniMax-H3; `sora-2` is only a New API mapping alias. */
function resolveMetasoDirectModelName(model: string) {
    const name = modelOptionName(model).trim();
    if (!name || /^sora-2$/i.test(name)) return "MiniMax-H3";
    return name;
}

/** Cover-crop / scale so pixel WxH equals Metaso `size`. */
async function resizeImageDataUrlToExactSize(dataUrl: string, size: string) {
    const match = /^(\d+)\s*[xX×]\s*(\d+)$/.exec(size.trim());
    if (!match) return dataUrl;
    const width = Number(match[1]);
    const height = Number(match[2]);
    if (!width || !height) return dataUrl;

    const image = await new Promise<HTMLImageElement>((resolve, reject) => {
        const element = new Image();
        element.onload = () => resolve(element);
        element.onerror = () => reject(new Error(apiText("metasoH3ImageUnreadable")));
        element.src = dataUrl;
    });

    if (image.naturalWidth === width && image.naturalHeight === height) {
        // Re-encode as JPEG for a stable content-type when hosting.
        if (/^data:image\/jpeg/i.test(dataUrl)) return dataUrl;
    }

    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) return dataUrl;

    const scale = Math.max(width / image.naturalWidth, height / image.naturalHeight);
    const drawWidth = image.naturalWidth * scale;
    const drawHeight = image.naturalHeight * scale;
    const dx = (width - drawWidth) / 2;
    const dy = (height - drawHeight) / 2;
    context.fillStyle = "#000";
    context.fillRect(0, 0, width, height);
    context.drawImage(image, dx, dy, drawWidth, drawHeight);

    return canvas.toDataURL("image/jpeg", 0.92);
}

/**
 * Non-Metaso MiniMax-H3 relays (manxue / New API / similar): JSON /v1/videos.
 * manxueapi returns `new_api_error` — it expects OpenAI-compatible JSON, not multipart.
 */
async function createRelayMiniMaxH3VideoTask(config: AiConfig, model: string, prompt: string, references: ReferenceImage[], options?: RequestOptions): Promise<VideoGenerationTask> {
    const modelName = modelOptionName(model).trim() || "minimax-h3";
    const secondsNum = adminDurationConfigured(config)
        ? adminVideoSeconds(config, 5)
        : Math.min(15, Math.max(4, Math.floor(Number(config.videoSeconds) || 5)));
    const seconds = String(secondsNum);
    const ratio = normalizeVideoRatio(config.size);
    const size = normalizeRelayH3Size(config.size, config.vquality);
    const metasoSize = normalizeMetasoH3Size(config.size, config.vquality);
    const resolution = submitVideoResolution(config, /high|2k|1080|1440|2560/i.test(config.vquality || "") ? "2K" : "768P");
    // 「请求尺寸」和「参考图裁切尺寸」必须是同一个值：不一致时上游只会认其中一个，
    // 另一个被静默忽略 —— 表现就是「明明选了 1:1 / 21:9，出来的却是 16:9」。
    // 官方 H3 只有 16:9 / 9:16（及近似竖版）这几档，其余比例用 CometAPI 的 WxH 表。
    const targetSize = ["16:9", "9:16", "3:4", "2:3"].includes(ratio) ? metasoSize : size;

    // ⚠️ H3 的构图比例实际来自首帧 / 参考图本身：中转站对 `size` / `aspect_ratio` 基本是
    //    「收下但不报错」，出片仍按参考图比例来。所以必须先把参考图 **cover 裁到目标比例**
    //    再上传（与 Metaso 路径共用 `resizeImageDataUrlToExactSize`）—— 否则用户选 16:9、
    //    参考图是竖图，成品依旧是 9:16。裁切只改画幅，不改构图中心。
    const imageUrls: string[] = [];
    for (const image of references.slice(0, 9)) {
        let dataUrl = "";
        try {
            dataUrl = await imageToDataUrl(image);
        } catch {
            dataUrl = "";
        }
        if (dataUrl?.startsWith("data:image/")) {
            try {
                const sized = await resizeImageDataUrlToExactSize(dataUrl, targetSize);
                const blob = await (await fetch(sized)).blob();
                const uploaded = await uploadProviderMediaFile(config, blob, publicImageFilename(blob), options);
                if (isPublicHttpUrl(uploaded) && !uploaded.startsWith("data:")) {
                    imageUrls.push(uploaded);
                    continue;
                }
            } catch {
                // 裁切 / 上传失败 → 退回原图直连：比例可能不保，但别让整单失败。
            }
        }
        const publicUrl = [image.url, image.dataUrl].map((value) => String(value || "").trim()).find((value) => isPublicHttpUrl(value) && !value.startsWith("data:"));
        if (publicUrl) imageUrls.push(publicUrl);
    }

    const attempts: Record<string, unknown>[] = [
        // New API / Sora-compatible JSON (primary for manxueapi.com).
        // 🔴 比例字段必须**一次给全**：不同中转分别读 `size` / `aspect_ratio` / `ratio`，
        //    不认的会被忽略；但绝不能像以前那样「第一发只给 size，返回 200 就再也不发
        //    aspect_ratio」—— 那正是「选了 16:9 出来还是 9:16」的第二个原因。
        {
            model: modelName,
            prompt,
            seconds,
            duration: secondsNum,
            size: targetSize,
            aspect_ratio: ratio,
            ratio,
            resolution,
            ...(imageUrls[0] ? { input_reference: { image_url: imageUrls[0] } } : {}),
        },
        // Same shape with CometAPI WxH sizes some H3 adapters expect.
        {
            model: modelName,
            prompt,
            seconds,
            duration: secondsNum,
            size,
            aspect_ratio: ratio,
            ratio,
            resolution,
            ...(imageUrls[0] ? { input_reference: { image_url: imageUrls[0] } } : {}),
        },
        // MiniMax-native field names used by some New API model adapters.
        {
            model: modelName,
            prompt,
            duration: secondsNum,
            seconds,
            size: targetSize,
            resolution,
            aspect_ratio: ratio,
            ratio,
            ...(imageUrls[0] ? { first_frame_image: imageUrls[0] } : {}),
        },
    ];

    let lastError: unknown;
    for (const payload of attempts) {
        const { url: postUrl, bypass } = aiUrlForBody(config, "/videos", payload);
        try {
            const created = unwrapVideoResponse(
                (await retryAlternateTransport(config, "/videos", postUrl, payload, (url) => axios.post<ApiVideoResponse>(url, payload, { headers: aiHeaders(config, "application/json"), signal: options?.signal }))).data,
            );
            if (!created.id) throw new Error(apiText("noVideoTaskId"));
            return { id: created.id, provider: "openai", model };
        } catch (error) {
            lastError = mapOversizeUploadError(error, bypass);
            if (axios.isCancel(error) || (error instanceof DOMException && error.name === "AbortError")) throw error;
            // Only retry alternate shapes on 400 validation errors.
            if (!axios.isAxiosError(error) || error.response?.status !== 400) break;
        }
    }

    // Last resort: multipart (CometAPI-style) when the relay rejects JSON shapes.
    if (imageUrls.length || references.length) {
        const body = new FormData();
        body.append("model", modelName);
        body.append("prompt", prompt);
        body.append("seconds", seconds);
        body.append("size", targetSize);
        body.append("aspect_ratio", ratio);
        body.append("ratio", ratio);
        for (const imageUrl of imageUrls.slice(0, 9)) body.append("images", imageUrl);
        if (!imageUrls.length) {
            for (const image of references.slice(0, 9)) {
                const rawDataUrl = await imageToDataUrl(image);
                if (!rawDataUrl?.startsWith("data:image/")) continue;
                // 与上面一致：先 cover 裁到目标画幅，再压体积（不然还是按参考图比例出片）。
                const sizedDataUrl = await resizeImageDataUrlToExactSize(rawDataUrl, targetSize).catch(() => rawDataUrl);
                // Compressed so the multipart body fits the site-proxy cap.
                const dataUrl = await compressReferenceDataUrl(sizedDataUrl, Math.max(1, references.length));
                body.append("input_reference", await dataUrlToFile({ ...image, dataUrl }));
            }
        }
        const { url: postUrl, bypass } = aiUrlForBody(config, "/videos", body);
        try {
            const created = unwrapVideoResponse(
                (await retryAlternateTransport(config, "/videos", postUrl, body, (url) => axios.post<ApiVideoResponse>(url, body, { headers: aiHeaders(config), signal: options?.signal }))).data,
            );
            if (!created.id) throw new Error(apiText("noVideoTaskId"));
            return { id: created.id, provider: "openai", model };
        } catch (error) {
            lastError = mapOversizeUploadError(error, bypass);
        }
    }

    throw new Error(readAxiosError(lastError, apiText("videoTaskCreateFailed")));
}

/**
 * 星桥（https://xingqiaoai.top 及子域）：自定义 New API 分叉，视频模型 `minimaxh3` 的契约
 * （https://xingqiaoai.top/docs「视频生成与查询」章节，2026-11-21 抓取）：
 *   创建  POST /v1/videos —— JSON `{ model, prompt, seconds("4|6|8|15|20|30"), size(WxH,32 倍数),
 *          aspect_ratio("16:9"|"9:16"), images?([URL | Data URL] 字符串数组) }`，或 multipart
 *          重复 `input_reference` 文件（4/6/8 秒 ≤8 张，15/20/30 秒 ≤9 张）。
 *   查询  GET /v1/videos/{id} —— 只有 `{id, object:"video", status(queued|in_progress|completed|failed),
 *          progress, completed_at, created_at, model}`，**没有任何直链字段**。
 *   下载  GET /v1/videos/{id}/content —— Bearer 同令牌，响应即视频文件。
 * 文档明确警告：JSON 参考图必须是字符串数组，「不要传 [{"url":"..."}] 对象数组」—— 这正是
 * 通用 relay-H3 形状（`input_reference:{image_url}` 对象）把参考图整包丢掉的现场。
 */
export function isXingqiaoVideoHost(baseUrl: string) {
    const hostname = videoHostname(baseUrl);
    return hostname === "xingqiaoai.top" || hostname.endsWith(".xingqiaoai.top");
}

/**
 * 星桥模型广场目录视频（openai-video /v1/videos，2026-12-04 定价页）：
 * - `KL-magi-2-1080p-2`：4–30s · 1080p · 六种画幅 · Magi 系参考上限 10/5/5
 * - `seedance2.0-fast-oy-720p`：4–15s · 720p · 六种画幅 · 9 图 / 3 视频 / 3 音频
 * - `seedance2.5-ip-720p`：4–30s · 720p · 六种画幅 · 30 图 / 10 视频 / 10 音频
 * - `seedance2.5-480p-on`：4–12s · 480p · adaptive + 六种 · 9 图 / 9 音频（合计 ≤9，无视频参考）
 * - `seedance2.0-fast-xj`：4–15s（默认 4）· 720p · auto + 六种 · 9 图（无视频/音频参考）
 * - `happywan-720p-rq`：3–15s · 固定 720p · 六种画幅（含 21:9）
 * - `seedance2.0-fast-bw`：3–15s · 固定 720p · 六种画幅（含 21:9）
 * 提交 JSON；查询无直链时走 `/videos/{id}/content`（与 minimaxh3 相同）。
 */
const XINGQIAO_CATALOG_RATIOS = ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"] as const;

const XINGQIAO_CATALOG_VIDEO_SPECS: Record<string, AicostSeedance25Spec> = {
    // 星桥 /api/pricing：Flash 按次；4–30 秒、10 图 / 5 视频 / 5 音频。画幅沿用星桥目录默认档位。
    "seedance2.6-wf-720p": {
        durationMin: 4,
        durationMax: 30,
        durationFallback: 5,
        ratios: [...XINGQIAO_CATALOG_RATIOS],
        resolutions: ["720p"],
        maxImages: 10,
        maxVideos: 5,
        maxAudios: 5,
    },
    "KL-magi-2-1080p-2": {
        durationMin: 4,
        durationMax: 30,
        durationFallback: 5,
        ratios: [...XINGQIAO_CATALOG_RATIOS],
        resolutions: ["1080p"],
        maxImages: 10,
        maxVideos: 5,
        maxAudios: 5,
    },
    "seedance2.0-fast-oy-720p": {
        durationMin: 4,
        durationMax: 15,
        durationFallback: 5,
        ratios: [...XINGQIAO_CATALOG_RATIOS],
        resolutions: ["720p"],
        maxImages: 9,
        maxVideos: 3,
        maxAudios: 3,
    },
    "seedance2.5-ip-720p": {
        durationMin: 4,
        durationMax: 30,
        durationFallback: 5,
        ratios: [...XINGQIAO_CATALOG_RATIOS],
        resolutions: ["720p"],
        maxImages: 30,
        maxVideos: 10,
        maxAudios: 10,
    },
    /**
     * `seedance2.5-480p-on`（2026-12-08 用户报「修复适配」，来源：`GET /api/pricing`
     * 的 `description` 原文，非猜测）：
     *   · 480P 音视频通道（默认带同步原生音效），**按条计费不乘时长**（`model_price: 0.9`）；
     *   · **4–12 整数秒**（默认 5 秒）—— 不是同族的 4–30，写错会被上游参数校验挡住；
     *   · 七档画幅：**adaptive** / 16:9 / 9:16 / 1:1 / 4:3 / 3:4 / 21:9（自动值这里叫 adaptive）；
     *   · 文生 / 首帧图生 / 首尾帧 / 多素材参考；最多 9 图 + 9 音频，**图音合计 ≤9**，**不支持参考视频**；
     *   · prompt 必填，≤25000 字符（≤30000 UTF-8 字节）。
     */
    "seedance2.5-480p-on": {
        durationMin: 4,
        durationMax: 12,
        durationFallback: 5,
        ratios: ["adaptive", ...XINGQIAO_CATALOG_RATIOS],
        resolutions: ["480p"],
        maxImages: 9,
        maxVideos: 0,
        maxAudios: 9,
        maxTotalRefs: 9,
    },
    /**
     * `seedance2.0-fast-xj`（2026-12-08 用户要求适配；来源：`GET /api/pricing` 的
     * `description` 原文 + `billing_usage_schema` 枚举，非猜测）：
     *   · 720P，**按条计费不乘时长**（`model_price: 0.6`，`billing_expr: tier("base", 0.6)`）；
     *   · **4–15 整数秒**，**默认 4 秒**（注意与 `seedance2.5-480p-on` 的默认 5 秒不同）；
     *   · 七档画幅：自动值这一款叫 **`auto`**（不是 `adaptive`）+ 六种固定比例；
     *   · 三种模式：文生 / 图生 / 多图参考；**最多 9 张参考图**（PNG/JPG/WebP/GIF，单张 ≤20MB）；
     *   · **不支持首尾帧、参考视频、参考音频**（所以 maxVideos / maxAudios 都是 0）；
     *   · prompt 必填，≤112000 字符。
     */
    "seedance2.0-fast-xj": {
        durationMin: 4,
        durationMax: 15,
        durationFallback: 4,
        ratios: ["auto", ...XINGQIAO_CATALOG_RATIOS],
        resolutions: ["720p"],
        maxImages: 9,
        maxVideos: 0,
        maxAudios: 0,
    },
    /**
     * `happywan-720p-rq`（2026-12-14 用户：修复适配 xingqiaoai.top）。
     *
     * 分辨率 **固定 720p**；时长 **3–15 秒**；
     * 画幅 **16:9 / 9:16 / 4:3 / 3:4 / 1:1 / 21:9**。
     * 🔴 未登记时会落到通用 Seedance 推导（4 秒起、可能丢 21:9），3 秒胶囊也出不来。
     */
    "happywan-720p-rq": {
        durationMin: 3,
        durationMax: 15,
        durationFallback: 5,
        ratios: [...XINGQIAO_CATALOG_RATIOS],
        resolutions: ["720p"],
        maxImages: 10,
        maxVideos: 5,
        maxAudios: 5,
    },
    /**
     * `seedance2.0-fast-bw`（2026-12-14 用户：修复适配 xingqiaoai.top）。
     *
     * 分辨率 **固定 720p**；时长 **3–15 秒**；
     * 画幅 **16:9 / 9:16 / 4:3 / 3:4 / 1:1 / 21:9**。
     * 未登记会落到通用路径（4 秒起、丢 21:9 / 3 秒胶囊），且可能走错 multipart。
     * 参考素材上限按同族 `seedance2.0-fast-oy-720p`（9/3/3）。
     */
    "seedance2.0-fast-bw": {
        durationMin: 3,
        durationMax: 15,
        durationFallback: 5,
        ratios: [...XINGQIAO_CATALOG_RATIOS],
        resolutions: ["720p"],
        maxImages: 9,
        maxVideos: 3,
        maxAudios: 3,
    },
};

/** 取星桥目录视频白名单；未知模型返回 null。 */
export function xingqiaoCatalogVideoSpec(model: string): AicostSeedance25Spec | null {
    const name = modelOptionName(model).trim();
    return XINGQIAO_CATALOG_VIDEO_SPECS[name] || null;
}

export function isXingqiaoCatalogVideoModel(model: string) {
    return Boolean(xingqiaoCatalogVideoSpec(model));
}

export function xingqiaoCatalogDurationValue(model: string, seconds: string) {
    const spec = xingqiaoCatalogVideoSpec(model);
    if (!spec) return Math.max(4, Math.min(15, Math.floor(Number(seconds) || 5)));
    return clampCatalogDuration(spec, seconds);
}

export function xingqiaoCatalogRatioValue(model: string, size: string) {
    const spec = xingqiaoCatalogVideoSpec(model);
    if (!spec) return normalizeVideoRatio(size);
    return pickCatalogRatio(spec, size);
}

export function xingqiaoCatalogResolutionValue(model: string, quality: string) {
    const spec = xingqiaoCatalogVideoSpec(model);
    if (!spec) return resolutionFromModelName(model) || normalizeVideoResolution(quality);
    return pickCatalogResolution(spec, model, quality);
}

export function xingqiaoCatalogSecondOptions(model: string) {
    const spec = xingqiaoCatalogVideoSpec(model);
    if (!spec) return [4, 5, 6, 8, 10, 12, 15];
    // 含 3：happywan-720p-rq 等 3 秒起的型号需要亮出胶囊。
    const presets = [3, 4, 5, 6, 8, 10, 12, 15, 20, 24, 30];
    return presets.filter((value) => value >= spec.durationMin && value <= spec.durationMax);
}

export function xingqiaoCatalogSecondsMax(model: string) {
    return xingqiaoCatalogVideoSpec(model)?.durationMax || 15;
}

/**
 * 满血 API（https://manxueapi.com/docs#video-create）。
 *
 * 契约与 aicost/星桥 JSON 接近，但字段名不同：
 *   - `duration`（整数秒）而不是 `seconds`
 *   - `ratio` 而不是 `aspect_ratio`
 *   - 必填 `mode`: `text-to-video` | `reference`
 * 参考素材只要可直下的 HTTPS；查询完成后读 `metadata.url`。
 */
export function isManxueVideoHost(baseUrl: string) {
    const hostname = videoHostname(baseUrl);
    return hostname === "manxueapi.com" || hostname.endsWith(".manxueapi.com");
}

/**
 * 满血目录视频白名单（2026-12-04 docs 实抓 `1ren-dance-2.5-2`）：
 * 5–30s · 480p/720p/1080p/4K · 16:9/9:16 · 30 图 / 0 视频 / 10 音频（音频须搭配图片）。
 */
const MANXUE_CATALOG_VIDEO_SPECS: Record<string, AicostSeedance25Spec> = {
    "1ren-dance-2.5-2": {
        durationMin: 5,
        durationMax: 30,
        durationFallback: 30,
        ratios: ["16:9", "9:16"],
        resolutions: ["480p", "720p", "1080p", "4K"],
        maxImages: 30,
        maxVideos: 0,
        maxAudios: 10,
    },
};

export function manxueCatalogVideoSpec(model: string): AicostSeedance25Spec | null {
    const name = modelOptionName(model).trim();
    return MANXUE_CATALOG_VIDEO_SPECS[name] || null;
}

export function isManxueCatalogVideoModel(model: string) {
    return Boolean(manxueCatalogVideoSpec(model));
}

export function manxueCatalogDurationValue(model: string, seconds: string) {
    const spec = manxueCatalogVideoSpec(model);
    if (!spec) return Math.max(5, Math.min(30, Math.floor(Number(seconds) || 30)));
    return clampCatalogDuration(spec, seconds);
}

export function manxueCatalogRatioValue(model: string, size: string) {
    const spec = manxueCatalogVideoSpec(model);
    if (!spec) return normalizeVideoRatio(size);
    return pickCatalogRatio(spec, size);
}

/** 满血分辨率枚举含 1080p/4K；不能走 Seedance 用的 normalizeVideoResolution（会把 >720 夹成 720p）。 */
export function manxueCatalogResolutionValue(model: string, quality: string) {
    const spec = manxueCatalogVideoSpec(model);
    if (!spec?.resolutions?.length) return "480p";
    if (spec.resolutions.length === 1) return spec.resolutions[0];
    const raw = String(quality || "").trim();
    if (/^4k$/i.test(raw) || /^2160p?$/i.test(raw)) {
        const hit = spec.resolutions.find((item) => /^4k$/i.test(item));
        if (hit) return hit;
    }
    const matched = raw.match(/^(480|720|1080)p?$/i);
    if (matched) {
        const candidate = `${matched[1]}p`;
        if (spec.resolutions.includes(candidate)) return candidate;
    }
    if (spec.resolutions.includes(raw)) return raw;
    return spec.resolutions[0];
}

export function manxueCatalogSecondOptions(model: string) {
    const spec = manxueCatalogVideoSpec(model);
    if (!spec) return [5, 6, 8, 10, 12, 15, 20, 24, 30];
    const presets = [5, 6, 8, 10, 12, 15, 20, 24, 30];
    return presets.filter((value) => value >= spec.durationMin && value <= spec.durationMax);
}

export function manxueCatalogSecondsMax(model: string) {
    return manxueCatalogVideoSpec(model)?.durationMax || 30;
}

/** 提交体：只发文档字段；`mode` 有图走 reference，无图走 text-to-video。导出供探针断言。 */
export function buildManxueCatalogVideoPayload(
    config: Pick<AiConfig, "size" | "vquality" | "videoSeconds" | "model" | "videoModel" | "channels">,
    model: string,
    prompt: string,
    images: string[] = [],
    audios: string[] = [],
) {
    const name = modelOptionName(model).trim();
    const spec = manxueCatalogVideoSpec(name);
    const maxImages = spec?.maxImages ?? 30;
    const maxAudios = spec?.maxAudios ?? 0;
    const imageList = images.map((value) => String(value || "").trim()).filter(Boolean).slice(0, maxImages);
    const audioList =
        imageList.length && maxAudios > 0
            ? audios.map((value) => String(value || "").trim()).filter(Boolean).slice(0, maxAudios)
            : [];
    const body: Record<string, unknown> = {
        model: name,
        prompt,
        mode: imageList.length ? "reference" : "text-to-video",
        duration: manxueCatalogDurationValue(name, config.videoSeconds || ""),
        ratio: manxueCatalogRatioValue(name, config.size || ""),
        resolution: submitVideoResolution(config as AiConfig, manxueCatalogResolutionValue(name, config.vquality || "")),
    };
    if (imageList.length) body.images = imageList;
    if (audioList.length) body.audios = audioList;
    return body;
}

/**
 * 满血只要 HTTPS 直链（文档：不要本地路径 / data URL）。
 * 公网原链优先；本地图先试渠道 `/files/upload`，失败再落本站 `/api/temp-media`（KV）。
 */
async function resolveManxueHttpsReferenceImages(config: AiConfig, references: ReferenceImage[], maxCount: number, options?: RequestOptions) {
    if (!references.length || maxCount <= 0) return [] as string[];
    const urls: string[] = [];
    for (const image of references.slice(0, maxCount)) {
        const remote = [image.url, image.dataUrl]
            .map((value) => String(value || "").trim())
            .find((value) => isPublicHttpUrl(value) && !value.startsWith("data:") && !/^blob:/i.test(value) && !isExpiringSignedMediaUrl(value));
        if (remote) {
            urls.push(remote);
            continue;
        }
        try {
            let dataUrl = await imageToDataUrl({
                ...image,
                nodeId: image.id,
                urls: image.fallbackUrls,
                storageKeys: image.storageKeys,
            });
            if (!dataUrl?.startsWith("data:image/")) continue;
            try {
                dataUrl = await compressReferenceDataUrl(dataUrl, Math.max(1, references.length), { maxEdge: 1280, maxBytes: 650_000 });
            } catch {
                // keep original
            }
            const blob = await (await fetch(dataUrl)).blob();
            if (!blob.size) continue;
            const filename = publicImageFilename(blob);
            try {
                const uploaded = await uploadProviderMediaFile(config, blob, filename, options);
                if (isPublicHttpUrl(uploaded) && !uploaded.startsWith("data:")) {
                    urls.push(uploaded);
                    continue;
                }
            } catch {
                // 渠道无 /files/upload → 本站临时托管
            }
            const hosted = await uploadSiteTempMedia(blob, filename, options?.signal);
            const url = String(hosted.url || "").trim();
            if (isPublicHttpUrl(url)) urls.push(url);
        } catch (error) {
            if (options?.signal?.aborted) throw error;
            console.warn("[manxue] 参考图换 HTTPS 失败，已跳过该条", error);
        }
    }
    return urls;
}

async function createManxueCatalogVideoTask(
    config: AiConfig,
    model: string,
    prompt: string,
    references: ReferenceImage[],
    options?: RequestOptions,
): Promise<VideoGenerationTask> {
    const promptText = String(prompt || "").trim();
    if (!promptText) throw new Error(apiText("videoTaskCreateFailed"));
    const modelName = modelOptionName(model).trim();
    const spec = manxueCatalogVideoSpec(modelName);
    if (!spec) throw new Error(apiText("videoTaskCreateFailed"));
    const images = await resolveManxueHttpsReferenceImages(config, references, spec.maxImages, options);
    const audios =
        images.length && spec.maxAudios > 0
            ? await resolveAicostJsonReferenceMediaUrls(config, options?.referenceAudios || [], "audio", spec.maxAudios, options)
            : [];
    // 音频也尽量换成 HTTPS；渠道 upload 失败时用本站临时链。
    const httpsAudios: string[] = [];
    for (const audio of audios) {
        if (isPublicHttpUrl(audio) && !audio.startsWith("data:") && !/^blob:/i.test(audio)) {
            httpsAudios.push(audio);
            continue;
        }
        try {
            const blob = await (await fetch(audio)).blob();
            if (!blob.size) continue;
            try {
                const uploaded = await uploadProviderMediaFile(config, blob, "reference.mp3", options);
                if (isPublicHttpUrl(uploaded) && !uploaded.startsWith("data:")) {
                    httpsAudios.push(uploaded);
                    continue;
                }
            } catch {
                // fall through
            }
            const hosted = await uploadSiteTempMedia(blob, "reference.mp3", options?.signal);
            const url = String(hosted.url || "").trim();
            if (isPublicHttpUrl(url)) httpsAudios.push(url);
        } catch (error) {
            if (options?.signal?.aborted) throw error;
            console.warn("[manxue] 参考音频换 HTTPS 失败，已跳过该条", error);
        }
    }
    const payload = buildManxueCatalogVideoPayload(config, modelName, promptText, images, httpsAudios);
    payload.duration = Number(providerVideoSeconds(config, Number(payload.duration) || 1));
    console.info("[manxue] create video body", {
        model: payload.model,
        mode: payload.mode,
        duration: payload.duration,
        ratio: payload.ratio,
        resolution: payload.resolution,
        images: Array.isArray(payload.images) ? payload.images.length : 0,
        audios: Array.isArray(payload.audios) ? payload.audios.length : 0,
        promptPreview: promptText.slice(0, 200),
    });
    const { url: postUrl, bypass } = aiUrlForBody(config, "/videos", payload);
    try {
        const created = unwrapVideoResponse(
            (
                await retryAlternateTransport(config, "/videos", postUrl, payload, (url) =>
                    axios.post<ApiVideoResponse>(url, payload, { headers: aiHeaders(config, "application/json"), signal: options?.signal }),
                )
            ).data,
        );
        if (!created.id) throw new Error(apiText("noVideoTaskId"));
        return { id: created.id, provider: "openai", model };
    } catch (error) {
        throw new Error(readAxiosError(mapOversizeUploadError(error, bypass), apiText("videoTaskCreateFailed")));
    }
}

/**
 * Haoji 文档 §4.3 / §6 的公网参考素材判定：http/https 公网文件地址，不用登录即可直接下载，
 * 允许带签名参数（文档示例即 `https://media.example.com/video.mp4?signature=EXAMPLE`）；
 * 不能带账号密码或 #片段，不能是本机/内网或隧道域名（公网 DNS NXDOMAIN，机房拉不到）。
 * 🔴 这里**不**用 `isExpiringSignedMediaUrl` 排除签名链——那是通联机房延迟拉取的保守口径；
 * Haoji 在任务开始处理前实时校验链接，带签名的有效公网链按文档应直接提交。
 */
export function isHaojiPublicMediaUrl(value: string) {
    const raw = String(value || "").trim();
    if (!/^https?:\/\//i.test(raw) || raw.startsWith("data:") || /^blob:/i.test(raw)) return false;
    try {
        const parsed = new URL(raw);
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
        if (parsed.username || parsed.password || parsed.hash) return false;
        if (isLocalNetworkHost(parsed.hostname)) return false;
        if (isTunnelCorsUrl(raw)) return false;
        return true;
    } catch {
        return false;
    }
}

/**
 * Haoji 参考素材：公网直链优先（含签名链）；本地素材读字节后走本站临时托管，
 * 只认全球一致的 redis/kv（Cache API 同 colo 可读、Haoji 机房跨机房会 404），
 * 否则退 data URL（文档允许内嵌 Base64，PNG/JPEG/GIF 单张 ≤32MB、整包 ≤64 MiB）。
 * 🔴 Haoji 无 `/v1/files/upload` 上传口，绝不白撞。
 */
export async function resolveHaojiReferenceUrls(
    _config: AiConfig,
    items: Array<{ url?: string; dataUrl?: string; storageKey?: string; name?: string; type?: string; id?: string; fallbackUrls?: string[]; storageKeys?: string[] }>,
    kind: "image" | "video" | "audio",
    maxCount: number,
    options?: RequestOptions,
): Promise<string[]> {
    if (maxCount <= 0 || !items.length) return [];
    const urls: string[] = [];
    for (const item of items.slice(0, maxCount)) {
        const remote = [item.url, item.dataUrl]
            .map((value) => String(value || "").trim())
            .find(isHaojiPublicMediaUrl);
        if (remote) {
            urls.push(remote);
            continue;
        }
        try {
            let blob: Blob | null = null;
            const storageKey = String(item.storageKey || "").trim();
            if (storageKey.includes(":")) {
                try {
                    const { getMediaBlob } = await import("@/services/file-storage");
                    blob = (await getMediaBlob(storageKey)) || null;
                } catch {
                    blob = null;
                }
            }
            if (!blob && kind === "image") {
                const dataUrl = await imageToDataUrl({
                    ...(item as ReferenceImage),
                    nodeId: item.id,
                    urls: item.fallbackUrls,
                    storageKeys: item.storageKeys,
                });
                if (dataUrl?.startsWith("data:image/")) blob = await (await fetch(dataUrl)).blob();
            }
            const source = String(item.url || item.dataUrl || "").trim();
            if (!blob && source) {
                if (/^data:/i.test(source) || /^blob:/i.test(source) || source.startsWith("/")) {
                    blob = await (await fetch(source, { signal: options?.signal })).blob();
                } else if (isPublicHttpUrl(source)) {
                    const response = await axios.get<Blob>(proxyMediaUrl(source), { responseType: "blob", signal: options?.signal });
                    blob = response.data;
                }
            }
            if (!blob?.size) continue;
            const mime = blob.type || item.type || (kind === "image" ? "image/jpeg" : kind === "video" ? "video/mp4" : "audio/mpeg");
            const typed = blob.type === mime ? blob : new Blob([blob], { type: mime });
            const filename = item.name || (kind === "image" ? publicImageFilename(typed) : kind === "video" ? "reference.mp4" : "reference.mp3");
            try {
                const hosted = await uploadSiteTempMedia(typed, filename, options?.signal);
                if ((hosted.storage === "redis" || hosted.storage === "kv") && isPublicHttpUrl(hosted.url)) {
                    urls.push(String(hosted.url).trim());
                    continue;
                }
            } catch {
                // 临时托管失败或仅落到 cache 时再退 data URL
            }
            const dataUrl = await new Promise<string>((resolve, reject) => {
                const reader = new FileReader();
                reader.onload = () => resolve(String(reader.result || ""));
                reader.onerror = () => reject(reader.error || new Error("read failed"));
                reader.readAsDataURL(typed);
            });
            if (dataUrl.startsWith("data:")) urls.push(dataUrl);
        } catch (error) {
            if (options?.signal?.aborted) throw error;
            console.warn(`[haoji] 参考${kind === "image" ? "图" : kind === "video" ? "视频" : "音频"}处理失败，已跳过该条`, error);
        }
    }
    return urls;
}

async function createHaojiVideoTask(
    config: AiConfig,
    model: string,
    prompt: string,
    references: ReferenceImage[],
    options?: RequestOptions,
): Promise<VideoGenerationTask> {
    const promptText = String(prompt || "").trim();
    if (!promptText) throw new Error(apiText("videoTaskCreateFailed"));
    const spec = haojiCatalogVideoSpec(model);
    if (!spec) throw new Error(apiText("videoTaskCreateFailed"));
    if (promptText.length > spec.maxPromptChars) {
        throw new Error(apiText("haojiPromptTooLong", { model: spec.submitModel, max: spec.maxPromptChars }));
    }
    const maxImages = haojiMaxImagesForPrompt(spec, promptText);
    const images = await resolveHaojiReferenceUrls(config, references, "image", maxImages, options);
    const videos = await resolveHaojiReferenceUrls(config, options?.referenceVideos || [], "video", spec.maxVideos, options);
    const audios = await resolveHaojiReferenceUrls(config, options?.referenceAudios || [], "audio", spec.maxAudios, options);
    if (references.length && !images.length) throw new Error(apiText("haojiReferenceUnresolved"));
    if ((options?.referenceVideos || []).length && !videos.length) throw new Error(apiText("haojiReferenceUnresolved"));
    if ((options?.referenceAudios || []).length && !audios.length) throw new Error(apiText("haojiReferenceUnresolved"));
    if (!spec.allowAudioOnly && audios.length && !images.length && !videos.length) {
        throw new Error(apiText("haojiAudioOnlyUnsupported", { model: spec.submitModel }));
    }
    const payload = buildHaojiVideoPayload(
        {
            size: config.size,
            vquality: config.vquality,
            videoSeconds: String(haojiCatalogDurationValue(spec.submitModel, String(providerVideoSeconds(config, haojiCatalogDurationValue(spec.submitModel, config.videoSeconds || ""))))),
        },
        spec.submitModel,
        promptText,
        images,
        videos,
        audios,
        `haoji.${nanoid(16)}`,
    );
    payload.resolution = submitVideoResolution(config, payload.resolution);
    console.info("[haoji] create video body", {
        model: payload.model,
        seconds: payload.seconds,
        resolution: payload.resolution,
        aspect_ratio: payload.aspect_ratio,
        images: payload.reference_images?.length || 0,
        videos: payload.reference_videos?.length || 0,
        audios: payload.reference_audios?.length || 0,
        promptPreview: promptText.slice(0, 200),
    });
    const { url: postUrl, bypass } = aiUrlForBody(config, "/videos", payload);
    try {
        const createdPayload = (
            await retryAlternateTransport(config, "/videos", postUrl, payload, (url) =>
                axios.post<ApiVideoResponse>(url, payload, {
                    headers: { ...aiHeaders(config, "application/json"), "Idempotency-Key": payload.metadata?.client_request_id || "" },
                    signal: options?.signal,
                }),
            )
        ).data;
        let createdId = "";
        try {
            createdId = String(unwrapVideoResponse(createdPayload).id || "").trim();
        } catch (error) {
            createdId = haojiVideoTaskId(createdPayload);
            if (!createdId) throw error;
        }
        const taskId = createdId || haojiVideoTaskId(createdPayload);
        if (!taskId) throw new Error(apiText("noVideoTaskId"));
        return { id: taskId, provider: "openai", model };
    } catch (error) {
        throw new Error(readAxiosError(mapOversizeUploadError(error, bypass), apiText("videoTaskCreateFailed")));
    }
}

async function haojiBlobLooksLikeVideo(blob: Blob) {
    await assertVideoBlob(blob);
    if (!blob?.size) return false;
    const head = new Uint8Array(await blob.slice(0, 24).arrayBuffer());
    const text = new TextDecoder().decode(head).trimStart();
    return !(text.startsWith("{") || text.startsWith("[") || text.startsWith("<"));
}

/**
 * 完成态取片：文档要求先走鉴权 `/content?proxy=1` 拿到字节。
 * 查询里的签名直链只作兜底；`/content` 本身不能当公开地址写进节点。
 * 下载失败时返回 null，让轮询继续，避免后台已出片却被前台判死。
 */
async function downloadHaojiCompletedVideo(config: AiConfig, task: VideoGenerationTask, rawResponse: unknown, options?: RequestOptions): Promise<VideoGenerationResult | null> {
    // 文档 §6 / 画布对接 §3：完成态查询直接返回签名直链 video_url / download_url / url，
    // 免鉴权、可直接下载；优先用它取字节，绕开 /content?proxy=1 的代理多跳与 Range 分片。
    const publicUrls = haojiPublicVideoUrls(rawResponse);
    let publicFallback = "";
    for (const url of publicUrls) {
        try {
            const result = await videoResultFromUrl(url, options, config);
            if (result.blob && (await haojiBlobLooksLikeVideo(result.blob))) return result;
            if (result.url && !isHaojiAuthContentUrl(result.url)) publicFallback = result.url;
        } catch (error) {
            if (axios.isCancel(error) || options?.signal?.aborted) throw error;
            console.warn("[haoji] 签名直链取片失败", { url, error: readAxiosError(error, "") });
        }
    }
    // 查询里没有签名直链、或签名直链没拿到字节：退回文档 §7 的鉴权下载口 /content?proxy=1。
    const contentSeeds = [
        buildApiUrl(config.baseUrl, `/videos/${task.id}/content?proxy=1`),
        buildApiUrl(config.baseUrl, `/videos/${task.id}/content`),
    ];
    try {
        const blob = await downloadAuthVideoContent(config, contentSeeds, options);
        if (await haojiBlobLooksLikeVideo(blob)) return { blob, mimeType: blob.type.startsWith("video/") ? blob.type : "video/mp4" };
        console.warn("[haoji] /content 返回的内容不是视频字节（可能是 JSON 错误或跳转页）", contentSeeds);
    } catch (error) {
        if (axios.isCancel(error) || options?.signal?.aborted) throw error;
        console.warn("[haoji] 鉴权取片未成功", { seeds: contentSeeds, error: readAxiosError(error, "") });
    }
    if (publicFallback) return { url: publicFallback, mimeType: "video/mp4" };
    console.warn("[haoji] 任务已完成但所有取片地址都未拿到视频字节", { contentSeeds, publicUrls, raw: describeVideoPayload(rawResponse) });
    return null;
}

async function pollHaojiVideoTask(config: AiConfig, task: VideoGenerationTask, options?: RequestOptions): Promise<VideoGenerationTaskState> {
    let rawResponse: ApiVideoResponse;
    try {
        const pollUrl = aiApiUrl(config, `/videos/${task.id}`);
        rawResponse = (
            await axios.get<ApiVideoResponse>(pollUrl, {
                headers: aiHeaders(config),
                signal: options?.signal,
                timeout: isLocalNetworkUrl(pollUrl) ? VIDEO_POLL_TIMEOUT_LOCAL_MS : VIDEO_POLL_TIMEOUT_REMOTE_MS,
            })
        ).data;
    } catch (error) {
        if (axios.isCancel(error) || options?.signal?.aborted) throw error;
        const pending = pendingIfTransientVideoQuery(error);
        if (pending) return pending;
        throw new Error(readAxiosError(error, apiText("videoTaskQueryFailed")));
    }
    if (rawResponse && typeof rawResponse === "object" && "code" in rawResponse && (rawResponse as { code?: unknown }).code !== undefined) {
        unwrapVideoResponse(rawResponse);
    }
    const video = readHaojiVideoRecord(rawResponse);
    const statusKind = haojiVideoStatusKind(video.status);
    if (statusKind === "failed") {
        return { status: "failed", error: haojiVideoErrorMessage(rawResponse) || apiText("videoGenerationFailed") };
    }
    const publicUrls = haojiPublicVideoUrls(rawResponse);
    if (statusKind !== "completed" && !(video.status == null && publicUrls.length)) return { status: "pending" };
    if (haojiDeliveryPending(rawResponse)) return { status: "pending" };
    const result = await downloadHaojiCompletedVideo(config, task, rawResponse, options);
    if (result) return { status: "completed", result };
    console.warn("[haoji] 任务已完成但成片暂未取到，继续查询原任务", describeVideoPayload(rawResponse));
    return { status: "pending" };
}

/** 星桥渠道下的 MiniMax H3 系模型（`minimaxh3`、`minimax-h3…`）。 */
function isXingqiaoH3Video(config: AiConfig, model: string) {
    if (!isXingqiaoVideoHost(config.baseUrl)) return false;
    return /minimax[-_ ]?h3|minimaxh3/i.test(modelOptionName(model).toLowerCase());
}

/** 星桥 minimaxh3 的时长白名单：4、6、8、15、20、30 秒。 */
const XINGQIAO_H3_SECONDS = [4, 6, 8, 15, 20, 30] as const;

/**
 * 画幅表：宽高均为 32 的倍数、最长边 ≤1440（文档首尾帧章节给的安全口径，普通模式同样合法）。
 * 星桥按上游「最高 768p」适配，所以不给 2K 档；`resolution` 字段省略（文档最小请求就没有它）。
 */
const XINGQIAO_H3_SIZE_TABLE: Record<string, string> = {
    "21:9": "1344x576",
    "16:9": "1344x768",
    "4:3": "1152x864",
    "1:1": "1152x1152",
    "3:4": "864x1152",
    "9:16": "768x1344",
};

export function normalizeXingqiaoH3Seconds(value: string) {
    const seconds = Math.floor(Number(value) || 6);
    return String(XINGQIAO_H3_SECONDS.reduce((best, current) => (Math.abs(current - seconds) < Math.abs(best - seconds) ? current : best)));
}

export function normalizeXingqiaoH3Size(size: string) {
    return XINGQIAO_H3_SIZE_TABLE[normalizeVideoRatio(size)] || XINGQIAO_H3_SIZE_TABLE["16:9"];
}

/** 星桥参考图：公网 URL 原样；本地图先试 `/v1/files/upload`，失败退 Data URL（文档允许）。 */
async function resolveXingqiaoH3Images(config: AiConfig, references: ReferenceImage[], options?: RequestOptions) {
    const images: string[] = [];
    for (const image of references) {
        const publicUrl = [image.url, image.dataUrl]
            .map((value) => String(value || "").trim())
            .find((value) => isPublicHttpUrl(value) && !value.startsWith("data:") && !/^blob:/i.test(value));
        if (publicUrl) {
            images.push(publicUrl);
            continue;
        }
        let dataUrl = "";
        try {
            dataUrl = await imageToDataUrl(image);
        } catch {
            dataUrl = "";
        }
        if (!dataUrl?.startsWith("data:image/")) continue;
        try {
            const blob = await (await fetch(dataUrl)).blob();
            const uploaded = await uploadProviderMediaFile(config, blob, publicImageFilename(blob), options);
            if (isPublicHttpUrl(uploaded) && !uploaded.startsWith("data:")) {
                images.push(uploaded);
                continue;
            }
        } catch {
            // 上传端点不存在 / 不可达 → 退 Data URL，别让整单失败。
        }
        images.push(dataUrl);
    }
    return images;
}

async function createXingqiaoH3VideoTask(config: AiConfig, model: string, prompt: string, references: ReferenceImage[], options?: RequestOptions): Promise<VideoGenerationTask> {
    const modelName = modelOptionName(model).trim() || "minimaxh3";
    const seconds = String(providerVideoSeconds(config, normalizeXingqiaoH3Seconds(config.videoSeconds)));
    // 4/6/8 秒最多 8 张参考图，15/20/30 秒最多 9 张（文档「排查参考图不生效」章节）。
    const maxRefs = Number(seconds) <= 8 ? 8 : 9;
    const size = normalizeXingqiaoH3Size(config.size);
    const images = await resolveXingqiaoH3Images(config, references.slice(0, maxRefs), options);
    const payload: Record<string, unknown> = {
        model: modelName,
        prompt,
        seconds,
        size,
        aspect_ratio: normalizeVideoRatio(config.size),
        // 🔴 字符串数组（URL 或完整 Data URL），绝不是 `[{"url":...}]` 对象数组 —— 文档原文警告。
        ...(images.length ? { images } : {}),
    };
    console.info("[xingqiao-h3] create video body", {
        model: payload.model,
        seconds: payload.seconds,
        size: payload.size,
        aspect_ratio: payload.aspect_ratio,
        images: images.length,
        imageKinds: images.map((item) => (item.startsWith("data:") ? "dataUrl" : "url")),
        promptPreview: prompt.slice(0, 300),
    });
    const { url: postUrl, bypass } = aiUrlForBody(config, "/videos", payload);
    try {
        const created = unwrapVideoResponse(
            (await retryAlternateTransport(config, "/videos", postUrl, payload, (target) => axios.post<ApiVideoResponse>(target, payload, { headers: aiHeaders(config, "application/json"), signal: options?.signal }))).data,
        );
        if (!created.id) throw new Error(apiText("noVideoTaskId"));
        return { id: created.id, provider: "openai", model };
    } catch (error) {
        if (axios.isCancel(error) || (error instanceof DOMException && error.name === "AbortError")) throw error;
        // 参数错 / 鉴权错原样抛出 —— 绝不换形状重提（重复扣费）。
        throw new Error(readAxiosError(mapOversizeUploadError(error, bypass), apiText("videoTaskCreateFailed")));
    }
}

async function pollXingqiaoH3VideoTask(config: AiConfig, task: VideoGenerationTask, options?: RequestOptions): Promise<VideoGenerationTaskState> {
    let rawResponse: ApiVideoResponse;
    try {
        rawResponse = (await axios.get<ApiVideoResponse>(aiApiUrl(config, `/videos/${task.id}`), { headers: aiHeaders(config), signal: options?.signal })).data;
    } catch (error) {
        if (axios.isCancel(error) || options?.signal?.aborted) throw error;
        throw new Error(readAxiosError(error, apiText("videoTaskQueryFailed")));
    }
    const video = unwrapVideoResponse(rawResponse);
    const status = String(video.status || "").toLowerCase();
    if (status === "failed" || status === "cancelled") return { status: "failed", error: readApiErrorMessage(video.error?.message) || apiText("videoGenerationFailed") };
    if (status !== "completed") return { status: "pending" };
    // 个别上游会把直链塞回响应体 —— 有就直接用（沿用通用下载梯队，含 CORS 代理兜底）。
    const directUrl = videoResultUrl(video);
    if (directUrl) return { status: "completed", result: await videoResultFromUrl(directUrl, options, config) };
    // 星桥契约：结果只在 `/videos/{id}/content`，一次直连一次站内代理（该端点可能不带 CORS 头，
    // 直连被浏览器拦时就走同源代理 —— 代理会透传 Authorization，见 functions/_lib/proxy.js）。
    const contentPath = buildApiUrl(config.baseUrl, `/videos/${task.id}/content`);
    const targets = [...new Set([aiApiUrl(config, `/videos/${task.id}/content`), forceProxyApiUrl(contentPath)].filter(Boolean))];
    let lastError: unknown;
    for (const target of targets) {
        try {
            const response = await axios.get<Blob>(target, { headers: aiHeaders(config), responseType: "blob", signal: options?.signal });
            await assertVideoBlob(response.data);
            return { status: "completed", result: { blob: response.data } };
        } catch (error) {
            if (axios.isCancel(error) || options?.signal?.aborted) throw error;
            lastError = error;
        }
    }
    const detail = describeVideoPayload(rawResponse);
    console.warn("[xingqiao-h3] 任务已完成但 /content 下载失败，原始响应如下", lastError, rawResponse);
    throw new Error(`${apiText("videoResultMissing")}\n响应字段：${detail.keys.join(", ") || "（空）"}\n原始：${detail.raw}`);
}

function videoHostname(value: string) {
    const raw = String(value || "").trim();
    if (!raw) return "";
    try {
        return new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`).hostname.toLowerCase();
    } catch {
        return "";
    }
}

/**
 * aicost.me（含子域）：Seedance 中转只收 `application/json`，参考图走 `images: string[]`。
 * 走通用 multipart 会被 Go 端反序列化进 `generate_audio bool` 失败 → 400。
 * 导出给探针用。
 */
export function isAicostJsonVideoHost(baseUrl: string) {
    const hostname = videoHostname(baseUrl);
    return hostname === "aicost.me" || hostname.endsWith(".aicost.me");
}

/**
 * coze.mqnuo.com（New API 站「金蚂蚁」，2026-12-30）：视频走官方 `/api-docs.html` 的
 * `openai-video` 契约 —— `POST /v1/videos` JSON（`{model, prompt, seconds, aspect_ratio,
 * size, resolution, images?, audios?, videos?}`），参考素材用 **data URI / 公网 URL 字符串数组**，
 * 字段名 `images`/`audios`/`videos`（**不是**通用 multipart 的 `input_reference`）；
 * 轮询 `GET /v1/videos/{id}`，完成态读 `url`/`video_url`/`download_url`，
 * 无直链时 `GET /v1/videos/{id}/content` 带 Bearer 下载。
 *
 * 🔴 之前落到通用 `createOpenAIVideoTask`：有参考图时发 multipart + `input_reference` 字段，
 * 还夹带 `duration`/`ratio`/`resolution_name`/`generate_audio`/`watermark` 等未声明字段；
 * 站点侧报 `unsupported model for this channel: <empty>`（被 htmlError 正则误判成 HTML 页面）。
 * 导出给探针用。
 */
export function isCozeMqnuoVideoHost(baseUrl: string) {
    const hostname = videoHostname(baseUrl);
    return hostname === "coze.mqnuo.com" || hostname.endsWith(".coze.mqnuo.com");
}

/** coze.mqnuo.com 视频规格（`/api/pricing` description + `/api-docs.html` §5.4/§5.6）。 */
export type CozeMqnuoVideoSpec = {
    durationMin: number;
    durationMax: number;
    durationFallback: number;
    resolutions: string[];
    ratios: string[];
    maxImages: number;
    maxVideos: number;
    maxAudios: number;
};

const COZE_MQNUO_720P_SPEC: CozeMqnuoVideoSpec = {
    durationMin: 5,
    durationMax: 45,
    durationFallback: 5,
    resolutions: ["720p"],
    ratios: ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"],
    maxImages: 50,
    maxVideos: 10,
    maxAudios: 10,
};

/** 精确表优先；未登记的同站型号返回 null（不臆测规格，payload 用保守默认）。 */
export function cozeMqnuoVideoSpec(model: string): CozeMqnuoVideoSpec | null {
    const name = modelOptionName(model).toLowerCase();
    if (name === "happywan-prime-720-3.0" || name === "happywan-prime-chao720-2.5") return COZE_MQNUO_720P_SPEC;
    return null;
}

/**
 * work-fisher（api.work-fisher.com 及其子域）：视频走 `/v1/videos` + `metadata` 契约，
 * 结果在 `metadata.url`。**必须在所有模型名启发式之前分流** —— 它挂的模型名里带 `h3`
 * （`rh-ai-aifisher-h3-m10-s10`），否则会被 `isRelayMiniMaxH3Video` 抢走。导出给探针用。
 */
export function isWorkFisherVideoHost(baseUrl: string) {
    const hostname = videoHostname(baseUrl);
    return hostname === "work-fisher.com" || hostname.endsWith(".work-fisher.com");
}

// ── 映流 scenora.ink（https://scenora.ink/developers，2026-12-04）────────────────
//
// 契约与 OpenAI /videos 完全不同：
//   ① POST /v1/videos/quote（model/duration/resolution/ratio）→ price_units + pricing_revision
//   ② POST /v1/videos/generations + Idempotency-Key / client_reference + expected_* 报价字段
//   ③ GET  /v1/videos/{id} 轮询（queued/submitting/running → completed/failed）
//   ④ GET  /v1/videos/{id}/content 携带同一账户 Key 下载 MP4（无匿名直链）
// Base URL 填 https://scenora.ink（不要带 /v1；buildApiUrl 会补）。
// 实时目录以 GET /v1/models 为准；当前开放：wan3-a-720p、magi-2.0-1080p。

export type ScenoraCatalogVideoSpec = {
    durationMin: number;
    durationMax: number;
    durationFallback: number;
    ratios: string[];
    resolution: string;
    maxImages: number;
    maxVideos: number;
    maxAudios: number;
    /** 提交 / 报价用的后台 model 编码（必须与 `GET /v1/models` 的 id 精确一致）。 */
    submitModel: string;
    /** 实时目录给出的候选分辨率；静态表 / 名字推导没有时为 `[resolution]`。 */
    resolutions?: string[];
    /** 实时目录给出的可选秒数（已按选定分辨率取好）；空 = 用 durationMin..durationMax 连续区间。 */
    durations?: number[];
};

/**
 * 映流 Seedance 2.0 竖屏档的秒数档：**4–15 逐秒可选**。
 *
 * 🔴 目录 `GET /v1/models` 对这款只给 `duration_by_resolution["720p"] = { min:4, max:15, default:15 }`，
 *    没有枚举数组。面板的秒数胶囊原来用通用预设 `[2,4,5,6,8,10,12,15]` 过滤，
 *    结果 7 / 9 / 11 / 13 / 14 秒**根本点不到**（只能在下拉外的手填框里撞运气），
 *    而文档写的是「Seedance 2.0 为 4–15 秒整数」——所以这里显式铺满整段。
 *    静态表带上 `durations` 后，面板档位、秒数上限、提交前的吸附三处同源。
 */
const SCENORA_SEEDANCE20_DURATIONS = [4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15];
/** HappyWan 720p：3–15 逐秒（面板胶囊与提交吸附同源）。 */
const SCENORA_HAPPYWAN_720P_DURATIONS = [3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15];
/** Seedance 2.5 Max：4–30 逐秒。 */
const SCENORA_SEEDANCE25_MAX_DURATIONS = (() => {
    const out: number[] = [];
    for (let value = 4; value <= 30; value += 1) out.push(value);
    return out;
})();
/** MAGI-2.5（magi-2.5-1080p）：4–30 逐秒，与 Seedance 2.5 Max 同区间。 */
const SCENORA_MAGI25_DURATIONS = SCENORA_SEEDANCE25_MAX_DURATIONS;

const SCENORA_CATALOG_VIDEO_SPECS: Record<string, ScenoraCatalogVideoSpec> = {
    /**
     * `seedance-2.0-720p`（2.0 Fast 720p，2026-12-08 用户要求适配）。
     *
     * 口径取自公开实时目录 `GET https://scenora.ink/v1/models` 的原文（非猜测）：
     *   · 时长 `4–15` 整数秒，**默认 15**（目录 `duration_by_resolution["720p"].default = 15`）
     *   · 画幅**只有 `9:16`** —— 文档明确「仅支持 9:16 竖屏 720×1280，不支持横屏及其他比例」
     *   · 参考素材 `9 图 + 3 视频 + 3 音频`（视频/音频各单段 ≤15s、累计 ≤15s）
     *   · 一口价 10 积分/条（`price_units: 1000`）
     *
     * 🔴 必须显式登记，不能靠名字推导：
     *    `scenoraSpecFromModelName` 虽然也给了 `9:16` 和 `4–15`（那是唯一碰巧对的），
     *    但参考上限会走通用兜底 `10 图 / 5 视频 / 5 音频` —— 多给的 2 视频 2 音频提交时会被上游拒；
     *    默认秒数也会被写成 5（目录是 15）。
     */
    "seedance-2.0-720p": {
        durationMin: 4,
        durationMax: 15,
        durationFallback: 15,
        durations: SCENORA_SEEDANCE20_DURATIONS,
        ratios: ["9:16"],
        resolution: "720p",
        maxImages: 9,
        maxVideos: 3,
        maxAudios: 3,
        submitModel: "seedance-2.0-720p",
    },
    /**
     * `seedance-2.0-fast-720p`：目录里 `alias_of: "seedance-2.0-720p"` 的兼容别名，
     * 能力完全一致，提交时统一收敛到规范 id（别名长期可用性不如规范 id）。
     */
    "seedance-2.0-fast-720p": {
        durationMin: 4,
        durationMax: 15,
        durationFallback: 15,
        durations: SCENORA_SEEDANCE20_DURATIONS,
        ratios: ["9:16"],
        resolution: "720p",
        maxImages: 9,
        maxVideos: 3,
        maxAudios: 3,
        submitModel: "seedance-2.0-720p",
    },
    /**
     * seedance-2.5 的 720p 分档 SKU（2026-12-07 用户要求适配 `seedance-2.5-720p`）。
     *
     * 口径取 developers 页 `seedance-2.5` 那一行 + 它的兼容分档 SKU：
     *   · 时长 `720p 4–30 秒`，且 `4–30s 任意整数秒`
     *   · 画幅 `16:9 / 9:16 / 4:3 / 3:4 / 1:1 / 21:9 / adaptive`（7 种）
     *   · 参考素材 `最多 10 张图 + 1 段视频 + 1 段音频（合计 ≤ 10 个；参考音视频不缩短生成时长）`
     *
     * 🔴 必须显式登记，不能靠名字推导：`scenoraSpecFromModelName` 给的是 `4–15`（那是
     *    `duration_by_resolution` 举例里的 720p 值）且画幅少了 `adaptive` —— 一半时长选不到，
     *    adaptive 画幅还会被悄悄换成 16:9。线上真实上限仍以 `GET /v1/models` 的
     *    `duration_by_resolution` 为准（提交前 `resolveScenoraSubmitSpec` 会再校正一次）。
     */
    "seedance-2.5-720p": {
        durationMin: 4,
        durationMax: 30,
        durationFallback: 5,
        ratios: ["16:9", "9:16", "4:3", "3:4", "1:1", "21:9", "adaptive"],
        resolution: "720p",
        maxImages: 10,
        maxVideos: 1,
        maxAudios: 1,
        submitModel: "seedance-2.5-720p",
    },
    // 只填基座名时用目录里的规范 ID（分档 SKU 是它的兼容别名）。
    "seedance-2.5": {
        durationMin: 4,
        durationMax: 30,
        durationFallback: 5,
        ratios: ["16:9", "9:16", "4:3", "3:4", "1:1", "21:9", "adaptive"],
        resolution: "720p",
        maxImages: 10,
        maxVideos: 1,
        maxAudios: 1,
        submitModel: "seedance-2.5",
    },
    /**
     * wan3-prime（`wan-3.0-video-prime` 的高清分档 SKU，2026-12-07 用户要求适配）。
     *
     * developers 页原文：`720p 2–30 秒`、`2–30s 任意整数秒`（传参考视频时 2–15 秒整数）、
     * 画幅 `16:9 / 9:16 / 4:3 / 3:4 / 1:1 / adaptive`、
     * 参考素材 `最多 10 张图 + 1 段视频（1–15s）+ 1 段音频（1–15s）（合计 ≤ 10 个）`。
     *
     * 🔴 名字推导只认得 `wan3-b`（`/wan3[-_ ]?b/`），`wan3-prime` 命中不了 → 会落到通用 6 画幅
     *    （多给一个实际不支持的 `21:9`）＋兜底秒数；而 `wan3-pro` 更是完全没覆盖。
     *    这里把 prime 显式登记，名字推导那条 `wan3-b` 判定也放宽到「wan3 后不是 pro / prime」交给静态表。
     */
    "wan3-prime-720p": {
        durationMin: 2,
        durationMax: 30,
        durationFallback: 15,
        ratios: ["16:9", "9:16", "4:3", "3:4", "1:1", "adaptive"],
        resolution: "720p",
        maxImages: 10,
        maxVideos: 1,
        maxAudios: 1,
        submitModel: "wan3-prime-720p",
    },
    "wan3-prime": {
        durationMin: 2,
        durationMax: 30,
        durationFallback: 15,
        ratios: ["16:9", "9:16", "4:3", "3:4", "1:1", "adaptive"],
        resolution: "720p",
        maxImages: 10,
        maxVideos: 1,
        maxAudios: 1,
        submitModel: "wan3-prime-720p",
    },
    // wan3-B（720p 高清 · 2–30 秒一口价 · 10图/5视/5音）—— 2026-12-07 按 `GET /v1/models` 实测口径登记：
    //   ratios 只有 4 种标准画幅，目录原文「不支持 1:1、21:9 与 adaptive」。
    //   🔴 旧代码没登记它 → 面板 `scenoraCatalogVideoSpec()` 返回 null → 画幅整组被隐藏（用户报「画幅 16:9/9:16/4:3/3:4 添加」）。
    "wan3-b-720p": {
        durationMin: 2,
        durationMax: 30,
        durationFallback: 15,
        ratios: ["16:9", "9:16", "4:3", "3:4"],
        resolution: "720p",
        maxImages: 10,
        maxVideos: 5,
        maxAudios: 5,
        submitModel: "wan3-b-720p",
    },
    // 只填基座名时落到 720p 分档 SKU。
    "wan3-b": {
        durationMin: 2,
        durationMax: 30,
        durationFallback: 15,
        ratios: ["16:9", "9:16", "4:3", "3:4"],
        resolution: "720p",
        maxImages: 10,
        maxVideos: 5,
        maxAudios: 5,
        submitModel: "wan3-b-720p",
    },
    "wan3-a-720p": {
        durationMin: 2,
        durationMax: 30,
        durationFallback: 30,
        ratios: ["16:9", "9:16", "4:3", "3:4", "1:1", "adaptive"],
        resolution: "720p",
        maxImages: 10,
        maxVideos: 5,
        maxAudios: 5,
        submitModel: "wan3-a-720p",
    },
    "magi-2.0-1080p": {
        durationMin: 4,
        durationMax: 30,
        durationFallback: 12,
        ratios: ["16:9", "9:16", "4:3", "3:4", "1:1", "21:9"],
        resolution: "1080p",
        maxImages: 10,
        maxVideos: 5,
        maxAudios: 5,
        submitModel: "magi-2.0-1080p",
    },
    /**
     * `magi-2.5-1080p`（2026-12-30 用户要求接入；口径取自 `https://scenora.ink/public/api-catalog`
     * 的 `magi-2.5-1080p` 条目与 `openapi.json` 原文，非猜测）：
     *   · 原生 **1080p** 高码率超清，一口价 15 积分/条，图/视频/音频参考全免费
     *   · 时长 **4–30 秒任意整数秒**，目录 `duration_by_resolution["1080p"].default = 15`
     *   · 画幅 **7 种**：`16:9 / 9:16 / 4:3 / 3:4 / 1:1 / 21:9 / adaptive`（比 magi-2.0 多 `adaptive`）
     *   · 参考素材 **50 图 + 10 视频 + 10 音频（单次总参考 ≤ 70）**，提示词上限 20,000 字符
     *   · 支持文生、首帧、2 图首尾帧过渡及满参全模态主体参考
     *
     * 🔴 必须显式登记，不能靠名字推导：`scenoraSpecFromModelName` 的 `isMagi` 分支给的是
     *    6 画幅（无 adaptive）、10 图 5 视 5 音、默认 12 秒 —— 画幅/参考上限/默认秒数全错。
     */
    "magi-2.5-1080p": {
        durationMin: 4,
        durationMax: 30,
        durationFallback: 15,
        durations: SCENORA_MAGI25_DURATIONS,
        ratios: ["16:9", "9:16", "4:3", "3:4", "1:1", "21:9", "adaptive"],
        resolution: "1080p",
        resolutions: ["1080p"],
        maxImages: 50,
        maxVideos: 10,
        maxAudios: 10,
        submitModel: "magi-2.5-1080p",
    },
    // 兼容只填基座名的情况：落到对应分档 SKU。
    "wan3-a": {
        durationMin: 2,
        durationMax: 30,
        durationFallback: 30,
        ratios: ["16:9", "9:16", "4:3", "3:4", "1:1", "adaptive"],
        resolution: "720p",
        maxImages: 10,
        maxVideos: 5,
        maxAudios: 5,
        submitModel: "wan3-a-720p",
    },
    "magi-2.0": {
        durationMin: 4,
        durationMax: 30,
        durationFallback: 12,
        ratios: ["16:9", "9:16", "4:3", "3:4", "1:1", "21:9"],
        resolution: "1080p",
        maxImages: 10,
        maxVideos: 5,
        maxAudios: 5,
        submitModel: "magi-2.0-1080p",
    },
    // 只填基座名 `magi-2.5` 时落到原生 1080p 分档 SKU。
    "magi-2.5": {
        durationMin: 4,
        durationMax: 30,
        durationFallback: 15,
        durations: SCENORA_MAGI25_DURATIONS,
        ratios: ["16:9", "9:16", "4:3", "3:4", "1:1", "21:9", "adaptive"],
        resolution: "1080p",
        resolutions: ["1080p"],
        maxImages: 50,
        maxVideos: 10,
        maxAudios: 10,
        submitModel: "magi-2.5-1080p",
    },
    /**
     * `happywan-720p`（2026-12-11 用户：修复适配 scenora.ink）。
     *
     * 分辨率 **720p**；时长 **3–15 秒**；画幅 **21:9 / 16:9 / 4:3 / 1:1 / 3:4 / 9:16**。
     * 🔴 名字推导原先会落到通用 2–30s，3 秒胶囊也出不来 —— 必须显式登记。
     */
    "happywan-720p": {
        durationMin: 3,
        durationMax: 15,
        durationFallback: 5,
        durations: SCENORA_HAPPYWAN_720P_DURATIONS,
        ratios: ["21:9", "16:9", "4:3", "1:1", "3:4", "9:16"],
        resolution: "720p",
        resolutions: ["720p"],
        maxImages: 10,
        maxVideos: 5,
        maxAudios: 5,
        submitModel: "happywan-720p",
    },
    /**
     * `seedance-2.5-max-720p`（2026-12-11 用户：修复适配 scenora.ink）。
     *
     * 分辨率 **720p / 1080p**（默认 720p）；时长 **4–30 秒**；
     * 画幅 **21:9 / 16:9 / 4:3 / 1:1 / 3:4 / 9:16**。
     * 🔴 普通 `seedance-2.5-720p` 名字推导把 720p 封顶在 15s；`max` 档是 4–30，必须单独登记。
     */
    "seedance-2.5-max-720p": {
        durationMin: 4,
        durationMax: 30,
        durationFallback: 5,
        durations: SCENORA_SEEDANCE25_MAX_DURATIONS,
        ratios: ["21:9", "16:9", "4:3", "1:1", "3:4", "9:16"],
        resolution: "720p",
        resolutions: ["720p", "1080p"],
        maxImages: 10,
        maxVideos: 1,
        maxAudios: 1,
        submitModel: "seedance-2.5-max-720p",
    },
    /** 只填基座名时落到 max 720p 分档。 */
    "seedance-2.5-max": {
        durationMin: 4,
        durationMax: 30,
        durationFallback: 5,
        durations: SCENORA_SEEDANCE25_MAX_DURATIONS,
        ratios: ["21:9", "16:9", "4:3", "1:1", "3:4", "9:16"],
        resolution: "720p",
        resolutions: ["720p", "1080p"],
        maxImages: 10,
        maxVideos: 1,
        maxAudios: 1,
        submitModel: "seedance-2.5-max-720p",
    },
};

/** 映流 scenora.ink（含子域）。 */
export function isScenoraVideoHost(baseUrl: string) {
    const hostname = videoHostname(baseUrl);
    return hostname === "scenora.ink" || hostname.endsWith(".scenora.ink");
}

/** 常用画幅集合（平台文档 R6 口径）。 */
const SCENORA_WIDE_RATIOS = ["16:9", "9:16", "4:3", "3:4", "1:1", "21:9"];
const SCENORA_ADAPTIVE_RATIOS = ["16:9", "9:16", "4:3", "3:4", "1:1", "adaptive"];
/** 参考素材上限兜底（文档没给实时值时的默认）。 */
const SCENORA_REF_LIMITS = { maxImages: 10, maxVideos: 5, maxAudios: 5 };

function scenoraResolutionFromName(name: string) {
    if (/(^|[^0-9])2k($|[^0-9])/.test(name)) return "2k";
    const matched = name.match(/(1080p|720p|480p)/);
    return matched ? matched[1] : "720p";
}

/**
 * 按模型名推导规格。目录是 `GET /v1/models` 实时给的，静态表只登记了少数几个，
 * 因此任何未登记的 Scenora 模型都得能跑 —— 推导值只用于「面板给什么档位 / 网络断了怎么兜底」，
 * 真正提交前会再用实时目录校正（见 `resolveScenoraSubmitSpec`）。
 */
function scenoraSpecFromModelName(raw: string, name: string): ScenoraCatalogVideoSpec {
    const resolution = scenoraResolutionFromName(name);
    const isSeedance25 = /seedance[-_ ]?2\.5/.test(name);
    const isSeedance25Max = isSeedance25 && /\bmax\b/.test(name);
    const isSeedance20 = !isSeedance25 && /seedance[-_ ]?2\.0/.test(name);
    const isHappyWan = /happywan/.test(name);
    const isMagi = /magi/.test(name);
    const isMagi25 = /magi[-_ ]?2\.5/.test(name);
    // wan3-B 全系：目录原文「16:9 / 9:16 / 4:3 / 3:4 共 4 种标准画幅（不支持 1:1、21:9 与 adaptive）」。
    const isWan3B = /wan3[-_ ]?b/.test(name);
    /**
     * wan3-prime / wan3-pro（2026-12-07）：`16:9 / 9:16 / 4:3 / 3:4 / 1:1 / adaptive`，2–30 秒任意整数。
     * 🔴 以前没这条判定 → 落到通用 6 画幅（多给一个实际不支持的 `21:9`），选到就 400。
     */
    const isWan3PrimePro = /wan3[-_. ]*(prime|pro)/.test(name);
    // Seedance 2.0 分档 SKU 只有 9:16（文档 R9:16）；2.5-a 系列是可 adaptive 的 R5a；其余按 R6。
    const ratios = isWan3B
        ? ["16:9", "9:16", "4:3", "3:4"]
        : isSeedance20
          ? ["9:16"]
          : isMagi25
            ? ["16:9", "9:16", "4:3", "3:4", "1:1", "21:9", "adaptive"]
            : isWan3PrimePro
              ? SCENORA_ADAPTIVE_RATIOS
              : isSeedance25 && /(^|[-_ ])a($|[-_ ])/.test(name)
                ? SCENORA_ADAPTIVE_RATIOS
                : SCENORA_WIDE_RATIOS;
    let durationMin = 2;
    let durationMax = 30;
    let durationFallback = 5;
    let durations: number[] | undefined;
    let resolutions = [resolution];
    if (isHappyWan) {
        // HappyWan 720p（用户 2026-12-11）：3–15s，六档画幅。
        durationMin = 3;
        durationMax = 15;
        durationFallback = 5;
        durations = SCENORA_HAPPYWAN_720P_DURATIONS;
        resolutions = ["720p"];
    } else if (isSeedance20) {
        durationMin = 4;
        durationMax = 15;
    } else if (isSeedance25Max) {
        // Max 档：4–30s，可选 720p / 1080p（不要落到普通 2.5-720p 的 15s 封顶）。
        durationMin = 4;
        durationMax = 30;
        durations = SCENORA_SEEDANCE25_MAX_DURATIONS;
        resolutions = ["720p", "1080p"];
    } else if (isSeedance25) {
        durationMin = 4;
        durationMax = resolution === "1080p" ? 6 : resolution === "720p" ? 15 : 30;
    } else if (isMagi25) {
        // MAGI-2.5（magi-2.5-1080p）：原生 1080p · 4–30s · 默认 15s · 50图10视10音。
        durationMin = 4;
        durationMax = 30;
        durationFallback = 15;
        durations = SCENORA_MAGI25_DURATIONS;
        resolutions = ["1080p"];
    } else if (isMagi) {
        durationMin = 4;
        durationFallback = 12;
    } else if (isWan3B || isWan3PrimePro) {
        // 2–30 秒任意整数秒，目录 default = 15。
        durationFallback = 15;
    }
    return {
        durationMin,
        durationMax,
        durationFallback: Math.max(durationMin, Math.min(durationMax, durationFallback)),
        ...(durations ? { durations } : {}),
        ratios,
        resolution: resolutions.includes(resolution) ? resolution : resolutions[0],
        ...(isMagi25 ? { maxImages: 50, maxVideos: 10, maxAudios: 10 } : SCENORA_REF_LIMITS),
        submitModel: raw,
        resolutions,
    };
}

/**
 * 灰苗 id（`hm-…`）挂在**其它聚合渠道**（如 scenora.ink）下时的规格桥接。
 *
 * 🔴 2026-12-07 用户报「scenora.ink 渠道下的 `hm-wan3.0-deal-480-n` 只能选 15 秒，应该是 5–20 秒」：
 *    这类模型是灰苗的货，被聚合站转卖，规格归灰苗目录（480p / 5–20s），
 *    但 `scenoraSpecFromModelName` 只按名字猜（通用 2–30 / 6 画幅），面板给不到灰苗的档位。
 *    这里直接把灰苗规格映射过来；Scenora 目录里查不到时这就是唯一正确来源。
 */
function scenoraSpecFromHuimiao(raw: string): ScenoraCatalogVideoSpec | null {
    if (!isHuimiaoModelName(raw)) return null;
    const spec = huimiaoVideoSpec(raw);
    return {
        durationMin: spec.durationMin,
        durationMax: spec.durationMax,
        durationFallback: spec.durationFallback,
        ratios: spec.ratios.length ? spec.ratios : SCENORA_WIDE_RATIOS,
        resolution: spec.resolution,
        resolutions: spec.resolutions.length ? spec.resolutions : [spec.resolution],
        maxImages: spec.maxImages,
        maxVideos: spec.maxVideos,
        maxAudios: spec.maxAudios,
        submitModel: spec.submitModel || raw,
    };
}

/** 取模型规格：灰苗 id 桥接 → 静态表 → 名字推导（永不返回 null）。导出给面板 / 探针用。 */
export function scenoraVideoSpec(model: string): ScenoraCatalogVideoSpec {
    const raw = modelOptionName(model).trim();
    const name = raw.toLowerCase();
    const known = SCENORA_CATALOG_VIDEO_SPECS[name];
    if (known) return { ...known, resolutions: known.resolutions?.length ? known.resolutions : [known.resolution] };
    const bridged = scenoraSpecFromHuimiao(raw);
    if (bridged) return bridged;
    return scenoraSpecFromModelName(raw, name);
}

/** 静态表是否登记过该模型（兼容旧调用点；路由已改为按 host 分流）。 */
export function scenoraCatalogVideoSpec(model: string): ScenoraCatalogVideoSpec | null {
    const name = modelOptionName(model).trim().toLowerCase();
    return SCENORA_CATALOG_VIDEO_SPECS[name] || null;
}

export function isScenoraCatalogVideoModel(model: string) {
    // 🔴 2026-12-06 修法：目录是 `GET /v1/models` 实时给的（seedance / magi / wan3 几十款），
    // 静态白名单只登记了两三个。旧写法把 `seedance-2.0-720p` 判成「非目录模型」，
    // 于是落到通用 OpenAI 形状去 POST `/v1/videos`，上游回
    // 「Use POST /v1/videos/generations with the standard API request format」。
    // 现在只要模型名非空就认，具体能力在提交前用实时目录校正。
    return Boolean(modelOptionName(model).trim());
}

/** 连续秒数区间保留手写值；只有固定离散档位才吸附到最近合法秒数。 */
function scenoraSnapDuration(spec: ScenoraCatalogVideoSpec, seconds: string | number) {
    const raw = Number(seconds);
    const value = Number.isFinite(raw) && raw > 0 ? Math.round(raw) : Math.round(spec.durationFallback);
    const options = spec.durations?.length ? spec.durations : [];
    if (isDiscreteDurationList(options)) {
        let best = options[0];
        for (const option of options) {
            const distance = Math.abs(option - value);
            if (distance < Math.abs(best - value) || (distance === Math.abs(best - value) && option < best)) best = option;
        }
        return best;
    }
    return Math.max(spec.durationMin, Math.min(spec.durationMax, value));
}

function isDiscreteDurationList(values: readonly number[] | null | undefined): boolean {
    if (!values?.length) return false;
    const unique = [...new Set(values)].sort((a, b) => a - b);
    if (unique.length <= 1) return true;
    if (unique.length > 4) return false;
    return unique.some((value, index) => index > 0 && value - unique[index - 1] > 5);
}

function scenoraSnapRatio(spec: ScenoraCatalogVideoSpec, size: string) {
    const ratios = spec.ratios?.length ? spec.ratios : SCENORA_WIDE_RATIOS;
    const raw = (size || "").trim();
    if ((!raw || raw === "auto" || raw === "adaptive") && ratios.includes("adaptive")) return "adaptive";
    if (ratios.includes(raw)) return raw;
    const ratio = normalizeVideoRatio(raw);
    if (ratios.includes(ratio)) return ratio;
    return ratios.find((item) => item !== "adaptive") || ratios[0];
}

/** 选定分辨率：用户偏好（画质档）命中就用它，否则用规格里的默认档。 */
function scenoraPickResolution(spec: ScenoraCatalogVideoSpec, preferred: string) {
    const list = spec.resolutions?.length ? spec.resolutions : [spec.resolution];
    const want = String(preferred || "").trim().toLowerCase();
    if (want && list.some((item) => item.toLowerCase() === want)) return list.find((item) => item.toLowerCase() === want) as string;
    if (list.includes(spec.resolution)) return spec.resolution;
    return list[0];
}

export function scenoraCatalogDurationValue(model: string, seconds: string) {
    return scenoraSnapDuration(scenoraVideoSpec(model), seconds);
}

export function scenoraCatalogRatioValue(model: string, size: string) {
    return scenoraSnapRatio(scenoraVideoSpec(model), size);
}

/** 选定分辨率：多档型号（如 seedance-2.5-max）按用户画质偏好吸附，否则回默认档。 */
export function scenoraCatalogResolutionValue(model: string, preferred = "") {
    return scenoraPickResolution(scenoraVideoSpec(model), preferred);
}

export function scenoraCatalogSecondOptions(model: string) {
    const spec = scenoraVideoSpec(model);
    if (spec.durations?.length) return [...new Set(spec.durations)].sort((a, b) => a - b);
    const presets = [2, 4, 5, 6, 8, 10, 12, 15, 16, 20, 24, 30];
    return presets.filter((value) => value >= spec.durationMin && value <= spec.durationMax);
}

export function scenoraCatalogSecondsMax(model: string) {
    const spec = scenoraVideoSpec(model);
    if (spec.durations?.length) return Math.max(...spec.durations);
    return spec.durationMax || 30;
}

// ── 实时目录（GET /v1/models）────────────────────────────────────────────────
// 真实返回（2026-12-06 实测 `https://scenora.ink/v1/models`）：
//   { object:"list", split_by_resolution:true, data:[ {
//       id:"wan3-b-720p", base_model:"wan3-b", resolution:"720p", price_units:2000,
//       capabilities:{ duration:{min,max,default}, duration_by_resolution:{ "720p":{min,max,default} },
//                     resolutions:["720p"], ratios:[...], max_images, max_videos, max_audios,
//                     reference_limits:{ image:{max_count}, video:{max_count}, audio:{max_count} } },
//       pricing_by_resolution:{ "720p":{base_units} }, availability:{ enabled } } ] }
// 目录是**公开的**（不带 Key 也能读），所以拿它校正规格不额外消耗额度。
export type ScenoraLiveSpec = {
    id: string;
    /** 目录里的基座名（`wan3-b-720p` → `wan3-b`），给「只填基座名」的配置匹配用。 */
    baseModel: string;
    resolutions: string[];
    durationsByResolution: Record<string, number[]>;
    /** 目录声明的默认秒数（`duration_by_resolution[res].default`）。 */
    defaultsByResolution: Record<string, number>;
    ratios: string[];
    maxImages: number;
    maxVideos: number;
    maxAudios: number;
    /** 目录 `availability.enabled === false` 表示当前不开放提交。 */
    enabled: boolean;
};

const SCENORA_LIVE_CATALOG_TTL_MS = 5 * 60 * 1000;
const scenoraLiveCatalogCache = new Map<string, { at: number; specs: Map<string, ScenoraLiveSpec> }>();
/** 分档后缀：只把「基座名 + 分档」拼成目录 id，避免把 `wan3` 瞎配到 `wan3-b-720p`。 */
const SCENORA_RESOLUTION_SUFFIXES = ["480p", "720p", "1080p", "2k"];

function scenoraReadNumberList(value: unknown): number[] {
    if (Array.isArray(value)) {
        return value.map((item) => Math.round(Number(item))).filter((item) => Number.isFinite(item) && item > 0);
    }
    const root = readObject(value);
    if (!root) return [];
    if (Array.isArray(root.values)) return scenoraReadNumberList(root.values);
    const min = Math.round(Number(root.min ?? root.minimum));
    const max = Math.round(Number(root.max ?? root.maximum));
    if (!Number.isFinite(min) || !Number.isFinite(max) || max < min || max - min > 120) return [];
    const step = Math.max(1, Math.round(Number(root.step ?? root.interval) || 1));
    const list: number[] = [];
    for (let value = min; value <= max; value += step) list.push(value);
    return list;
}

function scenoraReadLimit(root: Record<string, unknown>, ...keys: string[]) {
    for (const key of keys) {
        const value = Math.round(Number(root[key]));
        if (Number.isFinite(value) && value > 0) return value;
    }
    return 0;
}

/** 解析 `GET /v1/models` 的目录体（容错：数组 / `data` / `models` 都认）。导出给探针用。 */
export function scenoraParseLiveCatalog(payload: unknown): Map<string, ScenoraLiveSpec> {
    const root = readObject(payload);
    const rows = (Array.isArray(payload) ? payload : root?.data || root?.models || root?.data_list) as unknown;
    const specs = new Map<string, ScenoraLiveSpec>();
    if (!Array.isArray(rows)) return specs;
    for (const row of rows) {
        const item = readObject(row);
        if (!item) continue;
        const id = String(item.id || item.model || item.name || "").trim();
        if (!id) continue;
        const capabilities = readObject(item.capabilities) || {};
        const durationTable = readObject(capabilities.duration_by_resolution ?? capabilities.durationByResolution) || {};
        const durationsByResolution: Record<string, number[]> = {};
        const defaultsByResolution: Record<string, number> = {};
        for (const [resolution, value] of Object.entries(durationTable)) {
            const key = resolution.toLowerCase();
            const list = scenoraReadNumberList(value);
            if (list.length) durationsByResolution[key] = list;
            const statedDefault = Math.round(Number(readObject(value)?.default));
            if (Number.isFinite(statedDefault) && statedDefault > 0) defaultsByResolution[key] = statedDefault;
        }
        const flatDuration = readObject(capabilities.duration);
        const flatDurations = scenoraReadNumberList(capabilities.duration);
        const flatDefault = Math.round(Number(flatDuration?.default));
        const pricingTable = readObject(item.pricing_by_resolution ?? item.pricingByResolution) || {};
        const declaredResolutions = Array.isArray(capabilities.resolutions) ? capabilities.resolutions.map((value) => String(value || "").toLowerCase()).filter(Boolean) : [];
        const resolutions = [
            ...new Set([
                ...Object.keys(durationsByResolution),
                ...Object.keys(pricingTable).map((key) => key.toLowerCase()),
                ...declaredResolutions,
            ]),
        ];
        if (!resolutions.length) resolutions.push(scenoraResolutionFromName(id.toLowerCase()));
        // `capabilities.duration` 是「各分辨率共用」的兜底表：补到没单独声明档位的分辨率上。
        if (flatDurations.length) {
            for (const resolution of resolutions) {
                if (!durationsByResolution[resolution]) durationsByResolution[resolution] = flatDurations;
                if (!defaultsByResolution[resolution] && Number.isFinite(flatDefault) && flatDefault > 0) defaultsByResolution[resolution] = flatDefault;
            }
        }
        const ratios = Array.isArray(capabilities.ratios) ? capabilities.ratios.map((value) => String(value || "").trim()).filter(Boolean) : [];
        const limits = readObject(capabilities.reference_limits ?? capabilities.referenceLimits) || {};
        const imageLimits = readObject(limits.image) || {};
        const videoLimits = readObject(limits.video) || {};
        const audioLimits = readObject(limits.audio) || {};
        const availability = readObject(item.availability ?? item.generation) || {};
        specs.set(id.toLowerCase(), {
            id,
            baseModel: String(item.base_model || item.baseModel || "").trim(),
            resolutions,
            durationsByResolution,
            defaultsByResolution,
            ratios,
            maxImages:
                scenoraReadLimit(capabilities, "max_images", "maxImages") ||
                scenoraReadLimit(imageLimits, "max_count", "maxCount") ||
                scenoraReadLimit(limits, "images", "max_images", "maxImages"),
            maxVideos:
                scenoraReadLimit(capabilities, "max_videos", "maxVideos") ||
                scenoraReadLimit(videoLimits, "max_count", "maxCount") ||
                scenoraReadLimit(limits, "videos", "max_videos", "maxVideos"),
            maxAudios:
                scenoraReadLimit(capabilities, "max_audios", "maxAudios") ||
                scenoraReadLimit(audioLimits, "max_count", "maxCount") ||
                scenoraReadLimit(limits, "audios", "max_audios", "maxAudios"),
            enabled: availability.enabled !== false,
        });
    }
    return specs;
}

/**
 * 在目录里找配置的模型：
 *   ① id 精确匹配（大小写无关）；
 *   ② 只填基座名 → 同名 `base_model`，同一基座多档时优先用户画质档；
 *   ③ 只填基座名 → `基座名-720p` / `-1080p` / `-480p` / `-2k` 这种目录分档 id。
 * 都没有就返回 null（调用方退回名字推导规格，报价那一步会让上游给出明确错误）。
 */
export function scenoraMatchLiveSpec(specs: Map<string, ScenoraLiveSpec>, model: string, preferredResolution = ""): ScenoraLiveSpec | null {
    const name = modelOptionName(model).trim().toLowerCase();
    if (!name) return null;
    const exact = specs.get(name);
    if (exact) return exact;
    const want = preferredResolution.trim().toLowerCase();
    const pick = (list: ScenoraLiveSpec[]) =>
        (want ? list.find((item) => item.resolutions.some((resolution) => resolution === want) || item.id.toLowerCase().endsWith(`-${want}`)) : undefined) || list[0] || null;
    const byBase = [...specs.values()].filter((item) => item.baseModel.toLowerCase() === name);
    if (byBase.length) return pick(byBase);
    const bySuffix = SCENORA_RESOLUTION_SUFFIXES.map((suffix) => specs.get(`${name}-${suffix}`)).filter((item): item is ScenoraLiveSpec => Boolean(item));
    return bySuffix.length ? pick(bySuffix) : null;
}

/**
 * 拉一次实时目录（带 5 分钟缓存）。
 * 返回 `{ spec, ids }`：`spec` 是匹配到的模型能力（没匹配到为 null），`ids` 是当前开放的全部模型 id ——
 * 前者用于校正规格，后者在「模型已下线」时报错里直接告诉用户能选什么。
 */
async function fetchScenoraLiveSpec(
    config: AiConfig,
    model: string,
    options?: RequestOptions,
): Promise<{ spec: ScenoraLiveSpec | null; ids: string[] }> {
    const name = modelOptionName(model).trim().toLowerCase();
    if (!name) return { spec: null, ids: [] };
    const cacheKey = `${videoHostname(config.baseUrl)}|${String(config.apiKey || "").slice(-8)}`;
    const idsOf = (specs: Map<string, ScenoraLiveSpec>) => [...specs.values()].map((item) => item.id);
    const cached = scenoraLiveCatalogCache.get(cacheKey);
    if (cached && Date.now() - cached.at < SCENORA_LIVE_CATALOG_TTL_MS) {
        return { spec: scenoraMatchLiveSpec(cached.specs, name, config.vquality || ""), ids: idsOf(cached.specs) };
    }
    try {
        const response = await axios.get<unknown>(aiApiUrl(config, "/models"), {
            headers: aiHeaders(config),
            signal: options?.signal,
            timeout: 8_000,
        });
        const specs = scenoraParseLiveCatalog(response.data);
        if (!specs.size) return { spec: null, ids: [] };
        scenoraLiveCatalogCache.set(cacheKey, { at: Date.now(), specs });
        return { spec: scenoraMatchLiveSpec(specs, name, config.vquality || ""), ids: idsOf(specs) };
    } catch (error) {
        if (axios.isCancel(error) || options?.signal?.aborted) throw error;
        console.warn("[scenora] 实时模型目录读取失败，退回名字推导规格", error);
        return { spec: null, ids: [] };
    }
}

/** 把实时能力合并进基础规格（实时值优先，缺失字段保留推导值）。导出给探针用。 */
export function applyScenoraLiveSpec(base: ScenoraCatalogVideoSpec, live: ScenoraLiveSpec, preferredResolution: string): ScenoraCatalogVideoSpec {
    const resolutions = live.resolutions.length ? live.resolutions : base.resolutions || [base.resolution];
    const merged: ScenoraCatalogVideoSpec = {
        ...base,
        submitModel: live.id || base.submitModel,
        resolutions,
        resolution: scenoraPickResolution({ ...base, resolutions }, preferredResolution),
        ratios: live.ratios.length ? live.ratios : base.ratios,
        maxImages: live.maxImages || base.maxImages,
        maxVideos: live.maxVideos || base.maxVideos,
        maxAudios: live.maxAudios || base.maxAudios,
    };
    const key = merged.resolution.toLowerCase();
    const durations = live.durationsByResolution[key] || [];
    if (durations.length) {
        merged.durations = [...new Set(durations)].sort((a, b) => a - b);
        merged.durationMin = merged.durations[0];
        merged.durationMax = merged.durations[merged.durations.length - 1];
    }
    const statedDefault = live.defaultsByResolution[key];
    if (Number.isFinite(statedDefault) && statedDefault > 0) {
        merged.durationFallback = Math.max(merged.durationMin, Math.min(merged.durationMax, statedDefault));
    }
    return merged;
}

function newScenoraOrderId() {
    try {
        if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return `scenora-${crypto.randomUUID()}`;
    } catch {
        // ignore
    }
    return `scenora-${nanoid(16)}`;
}

async function blobToPureBase64(blob: Blob): Promise<string> {
    const buffer = await blob.arrayBuffer();
    const bytes = new Uint8Array(buffer);
    const chunk = 0x8000;
    let binary = "";
    for (let index = 0; index < bytes.length; index += chunk) {
        binary += String.fromCharCode(...bytes.subarray(index, index + chunk));
    }
    return btoa(binary);
}

/** 本地参考 → 映流素材库；公网 HTTPS 直链留给 reference_images。 */
async function uploadScenoraAsset(config: AiConfig, blob: Blob, filename: string, options?: RequestOptions): Promise<string> {
    const base64 = await blobToPureBase64(blob);
    const payload = { name: filename.slice(0, 150) || "reference.bin", base64 };
    const response = await axios.post<{ asset?: { id?: string } }>(aiApiUrl(config, "/assets"), payload, {
        headers: aiHeaders(config, "application/json"),
        signal: options?.signal,
    });
    const id = String(response.data?.asset?.id || "").trim();
    if (!id) throw new Error(apiText("providerImageUploadFailed"));
    return id;
}

async function resolveScenoraImageRefs(
    config: AiConfig,
    references: ReferenceImage[],
    maxImages: number,
    options?: RequestOptions,
): Promise<{ urls: string[]; assetIds: string[] }> {
    const urls: string[] = [];
    const assetIds: string[] = [];
    for (const image of references.slice(0, Math.max(0, maxImages))) {
        const publicUrl = [image.url, image.dataUrl]
            .map((value) => String(value || "").trim())
            .find((value) => isPublicHttpUrl(value) && /^https:/i.test(value) && !value.startsWith("data:") && !/^blob:/i.test(value));
        if (publicUrl) {
            urls.push(publicUrl);
            continue;
        }
        try {
            let blob: Blob | null = null;
            const dataUrl = await imageToDataUrl(image);
            if (dataUrl?.startsWith("data:")) blob = await (await fetch(dataUrl)).blob();
            if (!blob?.size) continue;
            assetIds.push(await uploadScenoraAsset(config, blob, publicImageFilename(blob), options));
        } catch (error) {
            if (options?.signal?.aborted) throw error;
            console.warn("[scenora] 参考图上传素材库失败，已跳过该条", error);
        }
    }
    return { urls, assetIds };
}

async function resolveScenoraMediaAssetIds(
    config: AiConfig,
    items: Array<{ url?: string; storageKey?: string; name?: string; type?: string }>,
    kind: "video" | "audio",
    maxCount: number,
    options?: RequestOptions,
): Promise<{ urls: string[]; assetIds: string[] }> {
    const urls: string[] = [];
    const assetIds: string[] = [];
    for (const item of items.slice(0, Math.max(0, maxCount))) {
        const source = String(item.url || "").trim();
        if (source && isPublicHttpUrl(source) && /^https:/i.test(source) && !/^blob:/i.test(source) && !source.startsWith("data:")) {
            urls.push(source);
            continue;
        }
        try {
            let blob: Blob | null = null;
            const storageKey = String(item.storageKey || "").trim();
            if (storageKey.includes(":")) {
                try {
                    const { getMediaBlob } = await import("@/services/file-storage");
                    blob = (await getMediaBlob(storageKey)) || null;
                } catch {
                    blob = null;
                }
            }
            if (!blob && source) {
                if (/^data:/i.test(source)) blob = await (await fetch(source)).blob();
                else if (/^blob:/i.test(source) || source.startsWith("/")) blob = await (await fetch(source, { signal: options?.signal })).blob();
            }
            if (!blob?.size) continue;
            const mime = blob.type || item.type || (kind === "video" ? "video/mp4" : "audio/mpeg");
            const typed = blob.type === mime ? blob : new Blob([blob], { type: mime });
            const filename = item.name || (kind === "video" ? "reference.mp4" : "reference.mp3");
            assetIds.push(await uploadScenoraAsset(config, typed, filename, options));
        } catch (error) {
            if (options?.signal?.aborted) throw error;
            console.warn(`[scenora] 参考${kind === "video" ? "视频" : "音频"}上传失败，已跳过`, error);
        }
    }
    return { urls, assetIds };
}

function scenoraTaskId(payload: unknown) {
    const root = readObject(payload) || {};
    return String(root.id || root.task_id || "").trim();
}

/** 409「价格或规则已更新」：本次未被受理，允许重新报价后换新单号重提一次。 */
function scenoraIsPriceChanged(error: unknown) {
    const response = readObject((error as { response?: unknown } | null)?.response);
    if (!response) return false;
    if (Number(response.status) !== 409) return false;
    let text = "";
    try {
        text = JSON.stringify(response.data ?? "");
    } catch {
        text = "";
    }
    return /价格|定价|规则|pricing|price/i.test(text);
}

async function createScenoraVideoTask(
    config: AiConfig,
    model: string,
    prompt: string,
    references: ReferenceImage[],
    options?: RequestOptions,
): Promise<VideoGenerationTask> {
    const modelName = modelOptionName(model).trim();
    assertVideoConfig(config, modelName);
    if (!prompt.trim()) throw new Error(apiText("videoTaskCreateFailed"));

    // 目录是 `GET /v1/models` 实时给的（seedance / magi / wan3 几十款）：先取一次校正
    // 分辨率 / 秒数档 / 画幅 / 参考上限；取不到就用名字推导的兜底规格。
    const baseSpec = scenoraVideoSpec(modelName);
    const lookup = await fetchScenoraLiveSpec(config, modelName, options).catch(() => ({ spec: null as ScenoraLiveSpec | null, ids: [] as string[] }));
    const spec = lookup.spec ? applyScenoraLiveSpec(baseSpec, lookup.spec, config.vquality || "") : baseSpec;

    const submitModel = spec.submitModel;
    const adminResolutions = manualVideoResolutions(config);
    const resolution = adminResolutions.length
        ? (adminResolutions.find((item) => videoChargeResolution(item) === videoChargeResolution(config.vquality)) || adminResolutions[0])
        : spec.resolution;
    const adminDuration = adminDurationConfigured(config);
    const duration = adminDuration ? adminVideoSeconds(config, spec.durationFallback) : scenoraSnapDuration(spec, config.videoSeconds || "");
    const ratio = scenoraSnapRatio(spec, config.size || "");
    const imageRefs = await resolveScenoraImageRefs(config, references, spec.maxImages, options);
    const videoRefs =
        spec.maxVideos > 0
            ? await resolveScenoraMediaAssetIds(config, options?.referenceVideos || [], "video", spec.maxVideos, options)
            : { urls: [] as string[], assetIds: [] as string[] };
    const audioRefs =
        spec.maxAudios > 0
            ? await resolveScenoraMediaAssetIds(config, options?.referenceAudios || [], "audio", spec.maxAudios, options)
            : { urls: [] as string[], assetIds: [] as string[] };
    const assetIds = [...imageRefs.assetIds, ...videoRefs.assetIds, ...audioRefs.assetIds];

    const requestQuote = async () => {
        try {
            const response = await axios.post<{ price_units?: number; pricing_revision?: string }>(
                aiApiUrl(config, "/videos/quote"),
                { model: submitModel, duration, resolution, ratio },
                { headers: aiHeaders(config, "application/json"), signal: options?.signal },
            );
            return response.data;
        } catch (error) {
            const message = readAxiosError(error, apiText("videoTaskCreateFailed"));
            // 模型不在实时目录（被下线 / 改了 id）时，直接把当前开放 id 写进报错，省得用户对着
            // 「模型不存在」瞎试。
            const hint =
                lookup.spec || !lookup.ids.length
                    ? ""
                    : `\n（当前开放的模型：${lookup.ids.slice(0, 6).join(" / ")}${lookup.ids.length > 6 ? " 等" : ""}；请把渠道里的模型 id 改成其中之一）`;
            throw new Error(`${message}${hint}`);
        }
    };

    let lastError: unknown;
    for (let attempt = 0; attempt < 2; attempt += 1) {
        const quote = await requestQuote();
        const priceUnits = Number(quote?.price_units);
        const pricingRevision = String(quote?.pricing_revision || "").trim();
        if (!Number.isFinite(priceUnits) || !pricingRevision) throw new Error(apiText("videoTaskCreateFailed"));

        // Idempotency-Key 与 client_reference 必须一致（文档硬要求），且 ≤100 字符。
        const orderId = newScenoraOrderId().slice(0, 100);
        const createBody: Record<string, unknown> = {
            model: submitModel,
            prompt: prompt.trim().slice(0, 10000),
            duration,
            resolution,
            ratio,
            expected_price_units: priceUnits,
            expected_pricing_revision: pricingRevision,
            client_reference: orderId,
        };
        if (imageRefs.urls.length) createBody.reference_images = imageRefs.urls;
        if (videoRefs.urls.length) createBody.reference_videos = videoRefs.urls;
        if (audioRefs.urls.length) createBody.reference_audios = audioRefs.urls;
        if (assetIds.length) createBody.reference_asset_ids = assetIds;

        try {
            const postUrl = aiApiUrl(config, "/videos/generations");
            /**
             * 🔴 浏览器直连时 `Idempotency-Key` 是**非简单请求头**，会触发 preflight；
             * 映流预检只放行 `Authorization, Content-Type, Accept`（2026-12-06 实测），
             * 带上它整条请求会被浏览器按 CORS 拦掉 —— 一个字节都发不出去。
             * 文档允许「Idempotency-Key 与 client_reference 至少提供一个」，所以直连时只发 body 里的
             * `client_reference`（同值，幂等语义不丢）；走本站 `/api/proxy` 时头能穿过去（代理全量转发
             * 请求头），这时才额外带上头。
             */
            const postHeaders: Record<string, string> = aiHeaders(config, "application/json");
            if (isProxiedApiUrl(postUrl)) postHeaders["Idempotency-Key"] = orderId;
            const response = await axios.post<unknown>(postUrl, createBody, {
                headers: postHeaders,
                signal: options?.signal,
                // 首次受理是 202，原单重试是 200。
                validateStatus: (status) => (status >= 200 && status < 300) || status === 202,
            });
            const id = scenoraTaskId(response.data);
            if (!id) throw new Error(apiText("noVideoTaskId"));
            return { id, provider: "scenora", model };
        } catch (error) {
            lastError = error;
            if (attempt === 0 && !options?.signal?.aborted && scenoraIsPriceChanged(error)) {
                console.warn("[scenora] 价格或规则已更新，重新报价后换新单号重提一次");
                continue;
            }
            throw new Error(readAxiosError(error, apiText("videoTaskCreateFailed")));
        }
    }
    throw new Error(readAxiosError(lastError, apiText("videoTaskCreateFailed")));
}

async function pollScenoraVideoTask(config: AiConfig, task: VideoGenerationTask, options?: RequestOptions): Promise<VideoGenerationTaskState> {
    let rawResponse: unknown;
    try {
        rawResponse = (await axios.get<unknown>(aiApiUrl(config, `/videos/${task.id}`), { headers: aiHeaders(config), signal: options?.signal })).data;
    } catch (error) {
        if (axios.isCancel(error) || options?.signal?.aborted) throw error;
        const pending = pendingIfTransientVideoQuery(error);
        if (pending) return pending;
        throw new Error(readAxiosError(error, apiText("videoTaskQueryFailed")));
    }
    const root = readObject(rawResponse) || {};
    const status = String(root.status || "").toLowerCase();
    if (status === "failed" || status === "canceled" || status === "cancelled") {
        const detail = String(root.error || "").trim() || apiText("videoGenerationFailed");
        return { status: "failed", error: detail };
    }
    if (status === "needs_review") {
        return { status: "failed", error: apiText("scenoraNeedsReview") };
    }
    if (status !== "completed") return { status: "pending" };

    /**
     * 🔴 2026-12-09：`hm-wan*` 挂在 scenora 上时，完成态常给绝对 `download_url`
     * （`https://huimiaovip.com/v1/videos/{id}/content`）。
     *
     * 取片顺序必须是：
     *   ① **本站** `/videos/{id}/content`（与轮询同主机，代理可达）
     *   ② 响应里的 download_url（灰苗绝对地址）
     *
     * 反过来会先撞 Cloudflare→huimiaovip 大文件 `net::ERR_FAILED`，再被误诊成「跨域 /
     * 请走 /api/temp-media」。大文件统一走分片代理（与聚算同口径）。
     */
    const declared = [root.download_url, root.video_url, root.url, root.content_url]
        .map((item) => String(item || "").trim())
        .filter(Boolean);
    const resolvedDeclared: string[] = [];
    for (const item of declared) {
        if (/^https?:\/\//i.test(item)) resolvedDeclared.push(item);
        else if (item.startsWith("/")) resolvedDeclared.push(buildApiUrl(config.baseUrl, item));
        else resolvedDeclared.push(buildApiUrl(config.baseUrl, `/${item.replace(/^\/+/, "")}`));
    }
    const channelContent = [
        buildApiUrl(config.baseUrl, `/videos/${encodeURIComponent(task.id)}/content?download=1`),
        buildApiUrl(config.baseUrl, `/videos/${encodeURIComponent(task.id)}/content`),
    ];
    try {
        const blob = await downloadAuthVideoContent(config, [...channelContent, ...resolvedDeclared], options);
        return { status: "completed", result: { blob } };
    } catch (error) {
        if (axios.isCancel(error) || options?.signal?.aborted) throw error;
        const detail = describeVideoPayload(rawResponse);
        console.warn("[scenora] 任务已完成但成片下载失败", error, rawResponse);
        throw new Error(`${apiText("videoResultMissing")}\n响应字段：${detail.keys.join(", ") || "（空）"}\n原始：${detail.raw}`);
    }
}

// ── 灰苗 Huimiao（www.huimiaovip.com）：原生 /v1/videos/generations（2026-12-07）──────────
//
// 契约见 `huimiaovip-media.ts` 顶部的长注释。这里只放收发。
//
// 🔴 三个必须记住的实测结论：
//   1. **没有 CORS 头**（OPTIONS 回 204 但无 `Access-Control-*`），所以提交 / 轮询 / 取片
//      全部强制走本站 `/api/proxy`（`forceProxyApiUrl`），不看用户的传输设置 —— 直连就是零字节。
//   2. `Idempotency-Key` 必填（长度 8–80，字符集 `[A-Za-z0-9._:-]`）。浏览器直连时它是非简单头，
//      会触发预检；走代理时头能穿过去，所以统一在代理路径上带。
//   3. 成片 `/v1/videos/{id}/content` **必须带同一个 Bearer**（无鉴权 401 invalid_api_key），
//      而且 `www.huimiaovip.com` 与裸域 `huimiaovip.com` 都能下载。
//
// 参考素材只走「公网 HTTPS URL」这一条路（`image_urls` / `audio_urls` / `video_urls`）：
// 它的 presign → PUT → complete 是转到第三方对象存储的直传，浏览器侧没有 CORS 保障，
// 而本地图先落本站 `/api/temp-media`（公网可读）是已经验证过的老路。

/** 灰苗取实时规格：`GET /v1/models`（公开目录，不消耗额度）。取不到就回退静态表。 */
async function fetchHuimiaoLiveModel(config: AiConfig, model: string, options?: RequestOptions): Promise<HuimiaoLiveModel | null> {
    const url = forceProxyApiUrl(buildApiUrl(config.baseUrl, "/models"));
    const response = await axios.get<unknown>(url, {
        headers: aiHeaders(config),
        signal: options?.signal,
        timeout: 20_000,
    });
    const catalog = parseHuimiaoModelCatalog(response.data);
    // 🔴 顺手回填到模块缓存：面板下一次同步取 `huimiaoVideoSpec()` 就能拿到真实档位。
    rememberHuimiaoLiveModels(catalog);
    return matchHuimiaoLiveModel(catalog, model);
}

/**
 * 给面板用的一次性预取（失败静默）：拉 `GET /v1/models` 填进 `huimiaovip-media` 的缓存。
 *
 * 🔴 面板拿档位是同步的，而新上架模型（`hm-video-wan3.0-deal-mm` 这类）静态表里没有权威规格，
 *    只能靠这一次预取补上；拉不到就继续用静态兜底，绝不阻塞界面。
 */
export async function prefetchHuimiaoLiveModels(config: AiConfig, options?: RequestOptions): Promise<number> {
    try {
        const url = forceProxyApiUrl(buildApiUrl(config.baseUrl, "/models"));
        const response = await axios.get<unknown>(url, {
            headers: aiHeaders(config),
            signal: options?.signal,
            timeout: 20_000,
        });
        const catalog = parseHuimiaoModelCatalog(response.data);
        rememberHuimiaoLiveModels(catalog);
        return catalog.length;
    } catch (error) {
        if (axios.isCancel(error) || options?.signal?.aborted) return 0;
        console.warn("[huimiao] 预取模型目录失败，继续用静态规格", error);
        return 0;
    }
}

/** 本地参考图 → 公网 HTTPS（画布托管的 `/api/temp-media`），供 `image_urls` 使用。 */
async function resolveHuimiaoHttpsImages(
    config: AiConfig,
    references: ReferenceImage[],
    maxCount: number,
    options?: RequestOptions,
): Promise<string[]> {
    if (!references.length || maxCount <= 0) return [];
    const urls: string[] = [];
    for (const image of references.slice(0, maxCount)) {
        const remote = [image.url, image.dataUrl, ...(image.fallbackUrls || [])]
            .map((value) => String(value || "").trim())
            .find((value) => isPublicHttpUrl(value) && /^https:/i.test(value) && !value.startsWith("data:") && !/^blob:/i.test(value) && !isExpiringSignedMediaUrl(value));
        if (remote) {
            urls.push(remote);
            continue;
        }
        try {
            let dataUrl = await imageToDataUrl({
                ...image,
                nodeId: image.id,
                urls: image.fallbackUrls,
                storageKeys: image.storageKeys,
            });
            if (!dataUrl?.startsWith("data:image/")) continue;
            // 平台图片上限默认 8MiB，但模型层面更小；统一压到 650KB 以内最稳。
            try {
                dataUrl = await compressReferenceDataUrl(dataUrl, Math.max(1, references.length), { maxEdge: 1280, maxBytes: 650_000 });
            } catch {
                // 压不动就用原图
            }
            const blob = await (await fetch(dataUrl)).blob();
            if (!blob.size) continue;
            const hosted = await uploadSiteTempMedia(blob, publicImageFilename(blob), options?.signal);
            const url = String(hosted.url || "").trim();
            if (isPublicHttpUrl(url)) urls.push(url);
        } catch (error) {
            if (options?.signal?.aborted) throw error;
            console.warn("[huimiao] 参考图换公网 HTTPS 失败，已跳过该条", error);
        }
    }
    return [...new Set(urls)];
}

/**
 * 参考音频 / 视频 → 公网 HTTPS。
 *
 * 灰苗对 `audio_urls` / `video_urls` **不读字节复核**（读字节只在单数字段 `audio_url` 上做），
 * 所以本站托管的 HTTPS 直链可以直接用；`asset_keys` 那条路（presign 直传）浏览器侧没有 CORS 保障，不走。
 */
async function resolveHuimiaoHttpsMedia(
    items: Array<{ url?: string; storageKey?: string; name?: string; type?: string }>,
    kind: "audio" | "video",
    maxCount: number,
    options?: RequestOptions,
): Promise<string[]> {
    if (!items.length || maxCount <= 0) return [];
    const urls: string[] = [];
    for (const item of items.slice(0, maxCount)) {
        const source = String(item.url || "").trim();
        if (source && isPublicHttpUrl(source) && /^https:/i.test(source) && !/^blob:/i.test(source) && !source.startsWith("data:") && !isExpiringSignedMediaUrl(source)) {
            urls.push(source);
            continue;
        }
        try {
            let blob: Blob | null = null;
            const storageKey = String(item.storageKey || "").trim();
            if (storageKey.includes(":")) {
                try {
                    const { getMediaBlob } = await import("@/services/file-storage");
                    blob = (await getMediaBlob(storageKey)) || null;
                } catch {
                    blob = null;
                }
            }
            if (!blob && source) {
                if (/^data:/i.test(source) || /^blob:/i.test(source) || source.startsWith("/")) {
                    blob = await (await fetch(source, { signal: options?.signal })).blob();
                } else if (isPublicHttpUrl(source)) {
                    const response = await axios.get<Blob>(proxyMediaUrl(source), { responseType: "blob", signal: options?.signal, timeout: 120_000 });
                    blob = response.data;
                }
            }
            if (!blob?.size) continue;
            const mime = blob.type || item.type || (kind === "video" ? "video/mp4" : "audio/mpeg");
            const typed = blob.type === mime ? blob : new Blob([blob], { type: mime });
            const filename = String(item.name || "").trim() || (kind === "video" ? "reference.mp4" : "reference.mp3");
            const hosted = await uploadSiteTempMedia(typed, filename, options?.signal);
            const url = String(hosted.url || "").trim();
            if (isPublicHttpUrl(url)) urls.push(url);
        } catch (error) {
            if (options?.signal?.aborted) throw error;
            console.warn(`[huimiao] 参考${kind === "video" ? "视频" : "音频"}换公网 HTTPS 失败，已跳过该条`, error);
        }
    }
    return [...new Set(urls)];
}

/** 上游错误 → 中文处置建议（只翻灰苗自己的业务码）。 */
function describeHuimiaoFailure(error: unknown, fallback: string) {
    const response = readObject((error as { response?: unknown } | null)?.response);
    const code = readHuimiaoErrorCode(response?.data);
    const message = readAxiosError(error, fallback);
    const hint = explainHuimiaoErrorCode(code);
    if (!hint) return message;
    return message.includes(hint) ? message : `${message}\n\n${hint}`;
}

async function createHuimiaovipVideoTask(
    config: AiConfig,
    model: string,
    prompt: string,
    references: ReferenceImage[],
    options?: RequestOptions,
): Promise<VideoGenerationTask> {
    const modelName = modelOptionName(model).trim();
    assertVideoConfig(config, modelName);
    const promptText = String(prompt || "").trim();
    if (!promptText) throw new Error(apiText("videoTaskCreateFailed"));

    // 目录是 `GET /v1/models` 实时给的：先校正分辨率 / 秒数档 / 画幅 / 三类参考上限。
    const baseSpec = huimiaoVideoSpec(modelName);
    const live = await fetchHuimiaoLiveModel(config, modelName, options).catch(() => null as HuimiaoLiveModel | null);
    const spec = applyHuimiaoLiveModel(baseSpec, live);
    const selected = decodeChannelModel(config.model || config.videoModel);
    const channel = selected ? config.channels.find((item) => item.id === selected.channelId) : resolveModelChannel(config, modelName);
    const channelModel = channel?.models.find((item) => item.name === modelName);
    const billingVideoInfo = channelModel?.billingVideoInfo || {};
    const adminResolutions = String(billingVideoInfo.resolution || "").split(/[·,，/|]/).map((item) => item.trim()).filter(Boolean);

    const requestedDuration = adminDurationConfigured(config) ? adminVideoSeconds(config, spec.durationFallback) : snapHuimiaoDuration(spec, config.videoSeconds || spec.durationFallback);
    const duration = Math.floor(Number(requestedDuration) || 0);
    const ratio = snapHuimiaoRatio(spec, config.size || "");
    // 管理员发布规格优先；无管理员规格时仍按灰苗静态 / 实时目录校正。
    const wantedResolution = normalizeHuimiaoQuality(config.vquality || "");
    const allowedResolutions = adminResolutions.length ? adminResolutions.map(normalizeHuimiaoQuality) : spec.resolutions;
    const resolutionValue = allowedResolutions.some((item) => item.toLowerCase() === wantedResolution) ? wantedResolution : (allowedResolutions[0] || spec.resolution);

    const imageUrls = await resolveHuimiaoHttpsImages(config, references, spec.maxImages, options);
    const audioUrls = await resolveHuimiaoHttpsMedia(options?.referenceAudios || [], "audio", spec.maxAudios, options);
    const videoUrls = await resolveHuimiaoHttpsMedia(options?.referenceVideos || [], "video", spec.maxVideos, options);

    const body = buildHuimiaoVideoRequestBody({
        model: spec.submitModel,
        prompt: promptText,
        ratio,
        duration,
        resolution: resolutionValue,
        imageUrls,
        audioUrls,
        videoUrls,
    });
    console.info("[huimiao] create video body", {
        model: body.model,
        ratio: body.ratio,
        duration: body.duration,
        resolution: body.resolution,
        images: imageUrls.length,
        audios: audioUrls.length,
        videos: videoUrls.length,
        promptPreview: promptText.slice(0, 200),
    });

    const idempotencyKey = normalizeHuimiaoIdempotencyKey(`hmvideo.${nanoid(16)}.${Date.now().toString(36)}`);
    try {
        const response = await axios.post<unknown>(forceProxyApiUrl(buildApiUrl(config.baseUrl, "/videos/generations")), body, {
            headers: { ...aiHeaders(config, "application/json"), "Idempotency-Key": idempotencyKey },
            signal: options?.signal,
            timeout: 120_000,
            // 首次受理 202；同键同参重试 200。
            validateStatus: (status) => (status >= 200 && status < 300) || status === 202,
        });
        const id = readHuimiaoTaskId(response.data);
        if (!id) throw new Error(apiText("noVideoTaskId"));
        return { id, provider: "huimiao", model };
    } catch (error) {
        throw new Error(describeHuimiaoFailure(error, apiText("videoTaskCreateFailed")));
    }
}

async function pollHuimiaovipVideoTask(config: AiConfig, task: VideoGenerationTask, options?: RequestOptions): Promise<VideoGenerationTaskState> {
    const queryUrl = forceProxyApiUrl(buildApiUrl(config.baseUrl, `/videos/generations/${encodeURIComponent(task.id)}`));
    let rawResponse: unknown;
    try {
        rawResponse = (
            await axios.get<unknown>(queryUrl, {
                headers: aiHeaders(config),
                signal: options?.signal,
                timeout: VIDEO_POLL_TIMEOUT_REMOTE_MS,
            })
        ).data;
    } catch (error) {
        if (axios.isCancel(error) || options?.signal?.aborted) throw error;
        const pending = pendingIfTransientVideoQuery(error);
        if (pending) return pending;
        throw new Error(readAxiosError(error, apiText("videoTaskQueryFailed")));
    }

    const state = readHuimiaoTaskState(rawResponse);
    if (state.status === "failed") return { status: "failed", error: state.error || readHuimiaoTaskError(rawResponse) || apiText("videoGenerationFailed") };
    if (state.status !== "completed") return { status: "pending" };

    // download_url 是绝对地址；整段经边缘代理常 ERR_FAILED —— 走分片鉴权取片。
    // 同 host 的 `/videos/{id}/content` 与 generations 查询同站，优先于跨域绝对链。
    const seeds = [
        buildApiUrl(config.baseUrl, `/videos/${encodeURIComponent(task.id)}/content`),
        buildApiUrl(config.baseUrl, `/videos/${encodeURIComponent(task.id)}/content?download=1`),
        state.downloadUrl,
        buildApiUrl(config.baseUrl, `/videos/generations/${encodeURIComponent(task.id)}/content`),
    ].filter(Boolean);
    try {
        const blob = await downloadAuthVideoContent(config, seeds, options);
        return { status: "completed", result: { blob } };
    } catch (error) {
        if (axios.isCancel(error) || options?.signal?.aborted) throw error;
        const detail = describeVideoPayload(rawResponse);
        console.warn("[huimiao] 任务已完成但成片下载失败", error, rawResponse);
        throw new Error(`${apiText("videoResultMissing")}\n响应字段：${detail.keys.join(", ") || "（空）"}\n原始：${detail.raw}`);
    }
}

// ── AiMasker（vip.aimasker.com）：/v1/models?intake=open + POST /v1/videos（url 优先）──
//
// 契约见 `aimasker-media.ts` 顶部 + 官方 guide。这里只放收发。四条必须记住的：
//   1. **没有 CORS 头**（`OPTIONS /v1/videos` 回 401 且无 `Access-Control-*`），提交 / 轮询 / 素材
//      全部 `forceProxyApiUrl`，不看用户的传输设置 —— 直连就是零字节。
//   2. 素材兜底路径带 `/api` 前缀（`/api/v1/assets`），`buildApiUrl` 会给 base 补 `/v1`，拼出来是
//      `/v1/api/v1/assets` 直接 404 → 用 `aimaskerSiteUrl()` 只取 origin。
//   3. `metadata.references` **优先公网 url**（官方「素材 URL 提交」：受理后后台准备素材，
//      前端立刻拿任务 id）。本地图先落到本站 `/api/temp-media` 再当 url 引用。
//      仅当上游 400 明确拒收 url 时，才退回 `/api/v1/assets` → assetId。
//   4. `video_url` 是第三方 CDN 直链，🔴 **不能带本站 Authorization**（带过去就是 403/401）。

/** `/api/v1/...` 这类路径不能走 `buildApiUrl`（它会补 `/v1`），这里只取 origin 再拼。 */
function aimaskerSiteUrl(config: AiConfig, path: string): string {
    const raw = String(config.baseUrl || "").trim();
    let origin = raw.replace(/\/+$/, "");
    try {
        const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`);
        origin = `${url.protocol}//${url.host}`;
    } catch {
        origin = origin.replace(/\/api\/v\d+[a-z0-9._-]*$/i, "").replace(/\/v\d+[a-z0-9._-]*$/i, "");
    }
    return forceProxyApiUrl(`${origin}${path.startsWith("/") ? path : `/${path}`}`);
}

/** 素材导入的状态地址：首导回的是相对 `status_url`，也可能是绝对地址。 */
function aimaskerImportStatusUrl(config: AiConfig, ref: { importId: string; statusUrl: string }): string {
    const raw = String(ref.statusUrl || "").trim();
    if (/^https?:\/\//i.test(raw)) return forceProxyApiUrl(raw);
    if (raw) return aimaskerSiteUrl(config, raw.startsWith("/") ? raw : `/${raw}`);
    return aimaskerSiteUrl(config, `/api/v1/asset-imports/${encodeURIComponent(ref.importId)}`);
}

/** AiMasker 取实时规格：`GET /v1/models?intake=open`（要用户 Key，不消耗额度）。取不到回退静态表。 */
async function fetchAimaskerLiveModel(config: AiConfig, model: string, options?: RequestOptions): Promise<AimaskerLiveModel | null> {
    const url = forceProxyApiUrl(buildApiUrl(config.baseUrl, "/models?intake=open"));
    const response = await axios.get<unknown>(url, {
        headers: aiHeaders(config),
        signal: options?.signal,
        timeout: 20_000,
    });
    const catalog = parseAimaskerModelCatalog(response.data);
    // 顺手回填模块缓存：面板下一次同步取 `aimaskerVideoSpec()` 就能拿到真实档位。
    rememberAimaskerLiveModels(catalog);
    return matchAimaskerLiveModel(catalog, model);
}

/**
 * 给面板用的一次性预取（失败静默）：拉 `GET /v1/models?intake=open` 填进 `aimasker-media` 的缓存。
 * 面板拿档位是同步的，这一步决定它看到的是目录真值还是静态兜底值，绝不阻塞界面。
 */
export async function prefetchAimaskerLiveModels(config: AiConfig, options?: RequestOptions): Promise<number> {
    try {
        const url = forceProxyApiUrl(buildApiUrl(config.baseUrl, "/models?intake=open"));
        const response = await axios.get<unknown>(url, {
            headers: aiHeaders(config),
            signal: options?.signal,
            timeout: 20_000,
        });
        const catalog = parseAimaskerModelCatalog(response.data);
        rememberAimaskerLiveModels(catalog);
        return catalog.length;
    } catch (error) {
        if (axios.isCancel(error) || options?.signal?.aborted) return 0;
        console.warn("[aimasker] 预取模型目录失败，继续用静态规格", error);
        return 0;
    }
}

/** 素材导入轮询：文档建议 10–15s 一次，这里取 5s（上限 5 分钟）兼顾体感与限流。 */
const AIMASKER_ASSET_IMPORT_POLL_MS = 5_000;
const AIMASKER_ASSET_IMPORT_MAX_ATTEMPTS = 60;

/**
 * 把一条**公网 HTTPS 直链**导入 AiMasker 素材库，返回素材 UUID。
 *
 * 依次：`POST /api/v1/assets`（JSON `{url,name,category}`）→ 首次 202 回 `import_id` +
 * `status_url` → 轮询到 `state==="ready"` 且拿到 `id`。同 URL 命中缓存时上游会直接给 id
 * （`reused:true`），这时一次都不用轮询。
 */
async function importAimaskerAsset(
    config: AiConfig,
    input: { url: string; name: string; type: AimaskerReferenceType },
    options?: RequestOptions,
): Promise<string> {
    const response = await axios.post<unknown>(
        aimaskerSiteUrl(config, "/api/v1/assets"),
        { url: input.url, name: input.name, category: aimaskerAssetCategory(input.type) },
        {
            headers: aiHeaders(config, "application/json"),
            signal: options?.signal,
            timeout: 60_000,
            validateStatus: (status) => status >= 200 && status < 300,
        },
    );
    const direct = readAimaskerAssetImportState(response.data);
    if (direct.state === "ready") return direct.assetId;
    if (direct.state === "failed") throw new Error(direct.error);
    const ref = readAimaskerAssetImportRef(response.data);
    if (!ref.importId && !ref.statusUrl) throw new Error(`素材导入没有拿到 import_id：${describeVideoPayload(response.data).raw}`);
    const statusUrl = aimaskerImportStatusUrl(config, ref);
    console.info("[aimasker] 素材导入已受理", { name: input.name, type: input.type, importId: ref.importId });
    for (let attempt = 0; attempt < AIMASKER_ASSET_IMPORT_MAX_ATTEMPTS; attempt += 1) {
        if (options?.signal?.aborted) throw new DOMException("Aborted", "AbortError");
        await delay(AIMASKER_ASSET_IMPORT_POLL_MS, options?.signal);
        const polled = (
            await axios.get<unknown>(statusUrl, {
                headers: aiHeaders(config),
                signal: options?.signal,
                timeout: VIDEO_POLL_TIMEOUT_REMOTE_MS,
            })
        ).data;
        const state = readAimaskerAssetImportState(polled);
        if (state.state === "ready") return state.assetId;
        if (state.state === "failed") throw new Error(state.error);
        if (state.retryAfterSeconds > 0) {
            const extra = state.retryAfterSeconds * 1000 - AIMASKER_ASSET_IMPORT_POLL_MS;
            if (extra > 0) await delay(extra, options?.signal);
        }
    }
    throw new Error(`参考素材「${input.name}」导入超时（5 分钟还没 ready）：换一张图或稍后重试。`);
}

/**
 * 参考素材 → AiMasker `metadata.references`（顺序 = 提示词里的 `@图片1` / `@视频1` / `@音频1`）。
 *
 * 默认只解析成**公网 HTTPS url**（官方 guide：提交后后台准备素材，立刻拿任务 id）。
 * 传 `asAssetId: true` 时才走 `/api/v1/assets` 导入轮询（上游拒收 url 时的兜底）。
 *
 * 🔴 一条失败就整体抛错，**不许静默跳过**：少一条素材会让后面所有编号整体前移，
 *    用户看到的成片就会「明明写了 @图片2 却用了第一张」。
 */
async function resolveAimaskerReferences(
    config: AiConfig,
    references: ReferenceImage[],
    options: RequestOptions | undefined,
    spec: ReturnType<typeof aimaskerVideoSpec>,
    asAssetId = false,
): Promise<AimaskerReferenceInput[]> {
    const out: AimaskerReferenceInput[] = [];
    const wantedImages = Math.min(references.length, Math.max(0, spec.maxImages));
    const imageUrls = wantedImages > 0 ? await resolveHuimiaoHttpsImages(config, references, spec.maxImages, options) : [];
    if (wantedImages > 0 && imageUrls.length < wantedImages) {
        throw new Error(
            `参考图没能全部转成公网直链（成功 ${imageUrls.length} / 需要 ${wantedImages}）：` +
                `AiMasker 按 @图片N 顺序引用，少一张就会整体错位。请重试或换掉那张图。`,
        );
    }
    for (const [index, url] of imageUrls.entries()) {
        out.push(
            asAssetId
                ? { type: "image", assetId: await importAimaskerAsset(config, { url, name: `canvas-image-${index + 1}`, type: "image" }, options) }
                : { type: "image", url },
        );
    }
    const wantedVideos = Math.min(options?.referenceVideos?.length || 0, Math.max(0, spec.maxVideos));
    const videoUrls = wantedVideos > 0 ? await resolveHuimiaoHttpsMedia(options?.referenceVideos || [], "video", spec.maxVideos, options) : [];
    if (wantedVideos > 0 && videoUrls.length < wantedVideos) {
        throw new Error(`参考视频没能全部转成公网直链（成功 ${videoUrls.length} / 需要 ${wantedVideos}）：少一条会让 @视频N 整体错位，请重试。`);
    }
    for (const [index, url] of videoUrls.entries()) {
        out.push(
            asAssetId
                ? { type: "video", assetId: await importAimaskerAsset(config, { url, name: `canvas-video-${index + 1}`, type: "video" }, options) }
                : { type: "video", url },
        );
    }
    const wantedAudios = Math.min(options?.referenceAudios?.length || 0, Math.max(0, spec.maxAudios));
    const audioUrls = wantedAudios > 0 ? await resolveHuimiaoHttpsMedia(options?.referenceAudios || [], "audio", spec.maxAudios, options) : [];
    if (wantedAudios > 0 && audioUrls.length < wantedAudios) {
        throw new Error(`参考音频没能全部转成公网直链（成功 ${audioUrls.length} / 需要 ${wantedAudios}）：少一条会让 @音频N 整体错位，请重试。`);
    }
    for (const [index, url] of audioUrls.entries()) {
        out.push(
            asAssetId
                ? { type: "audio", assetId: await importAimaskerAsset(config, { url, name: `canvas-audio-${index + 1}`, type: "audio" }, options) }
                : { type: "audio", url },
        );
    }
    return out;
}

/** 上游是否在拒收 `references[].url`（该退回 assetId 导入）。 */
function aimaskerRejectedUrlReferences(error: unknown): boolean {
    const status = Number((error as { response?: { status?: number } } | null)?.response?.status || 0);
    if (status !== 400 && status !== 415 && status !== 422) return false;
    const raw = JSON.stringify((error as { response?: { data?: unknown } } | null)?.response?.data || "").toLowerCase();
    const message = String((error as { message?: string } | null)?.message || "").toLowerCase();
    const text = `${raw}\n${message}`;
    return /assetid|asset_id|第三方.?url|不接受.*url|url.*不|reference.*url|url.*reference|must.*asset|require.*asset/.test(text);
}

/** 上游错误 → 中文处置建议（按 HTTP 状态 + 业务码，只翻文档点明的那几种）。 */
function describeAimaskerFailure(error: unknown, fallback: string) {
    const status = Number((error as { response?: { status?: number } } | null)?.response?.status || 0);
    const response = readObject((error as { response?: unknown } | null)?.response);
    const code = readAimaskerErrorCode(response?.data);
    const message = readAxiosError(error, fallback);
    const hint = explainAimaskerFailure(status, code);
    if (!hint) return message;
    return message.includes(hint) ? message : `${message}\n\n${hint}`;
}

async function createAimaskerVideoTask(
    config: AiConfig,
    model: string,
    prompt: string,
    references: ReferenceImage[],
    options?: RequestOptions,
): Promise<VideoGenerationTask> {
    const modelName = modelOptionName(model).trim();
    assertVideoConfig(config, modelName);
    const promptText = String(prompt || "").trim();
    if (!promptText) throw new Error(apiText("videoTaskCreateFailed"));

    // 目录 `GET /v1/models?intake=open` 是权威规格：先校正分辨率 / 秒数档 / 画幅 / 参考上限。
    const baseSpec = aimaskerVideoSpec(modelName);
    const live = await fetchAimaskerLiveModel(config, modelName, options).catch(() => null as AimaskerLiveModel | null);
    const spec = applyAimaskerLiveModel(baseSpec, live);
    const selected = decodeChannelModel(config.model || config.videoModel);
    const channel = selected ? config.channels.find((item) => item.id === selected.channelId) : resolveModelChannel(config, modelName);
    const channelModel = channel?.models.find((item) => item.name === modelName);
    const billingVideoInfo = channelModel?.billingVideoInfo || {};
    const adminResolutions = String(billingVideoInfo.resolution || "").split(/[·,，/|]/).map((item) => item.trim()).filter(Boolean);
    const seconds = adminDurationConfigured(config) ? adminVideoSeconds(config, spec.durationFallback) : snapAimaskerDuration(spec, config.videoSeconds || spec.durationFallback);
    const ratio = snapAimaskerRatio(spec, config.size || "");
    // 管理员发布规格优先；无管理员规格时仍按 AiMasker 静态 / 实时目录校正。
    const wantedResolution = normalizeAimaskerQuality(config.vquality || "");
    const allowedResolutions = adminResolutions.length ? adminResolutions.map(normalizeAimaskerQuality) : spec.resolutions;
    const resolutionValue = allowedResolutions.some((item) => item.toLowerCase() === wantedResolution) ? wantedResolution : (allowedResolutions[0] || spec.resolution);

    // 官方 guide：references 优先 url，受理后后台准备素材 —— 避免先卡在导入轮询「像没反应」。
    let referenceList = await resolveAimaskerReferences(config, references, options, spec, false);

    const postBody = (refs: AimaskerReferenceInput[]) =>
        buildAimaskerVideoRequestBody({
            model: spec.submitModel,
            prompt: promptText,
            ratio,
            resolution: resolutionValue,
            seconds,
            references: refs,
        });

    const postOnce = async (refs: AimaskerReferenceInput[], idempotencyKey: string) => {
        const body = postBody(refs);
        console.info("[aimasker] create video body", {
            model: body.model,
            ratio,
            seconds,
            resolution: resolutionValue,
            references: refs.map((item) => (item.assetId ? `assetId:${item.type}` : `url:${item.type}`)),
            promptPreview: promptText.slice(0, 200),
        });
        const response = await axios.post<unknown>(forceProxyApiUrl(buildApiUrl(config.baseUrl, "/videos")), body, {
            headers: { ...aiHeaders(config, "application/json"), "Idempotency-Key": idempotencyKey },
            signal: options?.signal,
            timeout: 120_000,
            // 首次受理 201；同键同参重试 200。
            validateStatus: (status) => status >= 200 && status < 300,
        });
        const id = readAimaskerTaskId(response.data);
        if (!id) throw new Error(apiText("noVideoTaskId"));
        return { id, provider: "aimasker" as const, model };
    };

    const primaryKey = normalizeAimaskerIdempotencyKey(`aimvideo.${nanoid(16)}.${Date.now().toString(36)}`);
    try {
        return await postOnce(referenceList, primaryKey);
    } catch (error) {
        if (options?.signal?.aborted) throw error;
        // 上游拒收 url 引用：改走 assetId 导入再提交一次（新幂等键，避免同键不同体冲突）。
        const hasUrlRefs = referenceList.some((item) => String(item.url || "").trim());
        if (hasUrlRefs && aimaskerRejectedUrlReferences(error)) {
            console.warn("[aimasker] 上游拒收 url 引用，改走 assetId 导入后重试", error);
            referenceList = await resolveAimaskerReferences(config, references, options, spec, true);
            const fallbackKey = normalizeAimaskerIdempotencyKey(`aimvideo.asset.${nanoid(16)}.${Date.now().toString(36)}`);
            try {
                return await postOnce(referenceList, fallbackKey);
            } catch (retryError) {
                throw new Error(describeAimaskerFailure(retryError, apiText("videoTaskCreateFailed")));
            }
        }
        throw new Error(describeAimaskerFailure(error, apiText("videoTaskCreateFailed")));
    }
}

async function pollAimaskerVideoTask(config: AiConfig, task: VideoGenerationTask, options?: RequestOptions): Promise<VideoGenerationTaskState> {
    const queryUrl = forceProxyApiUrl(buildApiUrl(config.baseUrl, `/videos/${encodeURIComponent(task.id)}`));
    let rawResponse: unknown;
    try {
        rawResponse = (
            await axios.get<unknown>(queryUrl, {
                headers: aiHeaders(config),
                signal: options?.signal,
                timeout: VIDEO_POLL_TIMEOUT_REMOTE_MS,
            })
        ).data;
    } catch (error) {
        if (axios.isCancel(error) || options?.signal?.aborted) throw error;
        const pending = pendingIfTransientVideoQuery(error);
        if (pending) return pending;
        throw new Error(readAxiosError(error, apiText("videoTaskQueryFailed")));
    }

    const state = readAimaskerTaskState(rawResponse);
    if (state.status === "failed") return { status: "failed", error: state.error || readAimaskerTaskError(rawResponse) || apiText("videoGenerationFailed") };
    if (state.status !== "completed") return { status: "pending" };

    /**
     * 取片两条路，**都不带本站 Authorization**：
     *   1. `video_url` —— 第三方 CDN 直链（带 Bearer 过去会被拒），走 `proxyMediaUrl` 兜 CORS；
     *   2. `/v1/videos/{id}/content` —— 本站地址，返回 302 到 CDN；由 `/api/proxy` 跟跳
     *      （跨域重定向时 fetch 会自己把 Authorization 去掉）。
     */
    const rawTargets: Array<{ url: string; auth: boolean }> = [];
    if (state.downloadUrl) rawTargets.push({ url: proxyMediaUrl(state.downloadUrl), auth: false });
    rawTargets.push({
        url: forceProxyApiUrl(buildApiUrl(config.baseUrl, `/videos/${encodeURIComponent(task.id)}/content`)),
        auth: true,
    });
    const seen = new Set<string>();
    let lastError: unknown;
    for (const target of rawTargets) {
        if (!target.url || seen.has(target.url)) continue;
        seen.add(target.url);
        try {
            const response = await axios.get<Blob>(target.url, {
                headers: target.auth ? aiHeaders(config) : undefined,
                responseType: "blob",
                signal: options?.signal,
                timeout: 150_000,
            });
            await assertVideoBlob(response.data);
            return { status: "completed", result: { blob: response.data } };
        } catch (error) {
            if (axios.isCancel(error) || options?.signal?.aborted) throw error;
            lastError = error;
        }
    }
    const detail = describeVideoPayload(rawResponse);
    console.warn("[aimasker] 任务已完成但成片下载失败", lastError, rawResponse);
    throw new Error(`${apiText("videoResultMissing")}\n响应字段：${detail.keys.join(", ") || "（空）"}\n原始：${detail.raw}`);
}

// ── hfsyapi（www.hfsyapi.cn）：自建 `/v1/video/create` + `/v1/video/query/{id}`（2026-12-07）──
//
// 契约见 `hfsyapi-media.ts` 顶部。这里只放收发。
// 🔴 提交失败也是 **HTTP 200 + `{message, success:false}`** —— 必须查 `success`，
//    否则失败会被当成「拿到任务但没有 id」，用户永远看不到上游那句中文原因。
// 🔴 查询的 `fail_reason` 在 **顶层**（`data` 同级），超分素材预检失败就靠它说话。

async function createHfsyVideoTask(
    config: AiConfig,
    model: string,
    prompt: string,
    references: ReferenceImage[],
    options?: RequestOptions,
): Promise<VideoGenerationTask> {
    const modelName = modelOptionName(model).trim();
    assertVideoConfig(config, modelName);
    const promptText = String(prompt || "").trim();
    if (!promptText) throw new Error(apiText("videoTaskCreateFailed"));

    const spec = hfsyVideoSpec(modelName);
    const adminDuration = adminDurationConfigured(config);
    const duration = adminDuration ? adminVideoSeconds(config, spec.durationMin) : snapHfsyDuration(spec, config.videoSeconds);
    const ratio = snapHfsyRatio(spec, config.size || "");
    const imageUrls = await resolveHuimiaoHttpsImages(config, references, spec.maxImages, options);
    const audioUrls = await resolveHuimiaoHttpsMedia(options?.referenceAudios || [], "audio", spec.maxAudios, options);
    const videoUrls = await resolveHuimiaoHttpsMedia(options?.referenceVideos || [], "video", spec.maxVideos, options);

    const body = buildHfsyVideoCreateBody({
        model: modelName,
        prompt: promptText,
        ratio,
        duration,
        imageUrls,
        audioUrls,
        videoUrls,
    });
    // 文档要求 prompt 里用 `@image1` / `@video1` / `@audio1` 引用上传的素材；没写就等于没用上参考图。
    const referencesPromptButNoTag =
        (imageUrls.length > 0 || videoUrls.length > 0 || audioUrls.length > 0) && !/@(image|video|audio)\s*\d+/i.test(promptText);
    console.info("[hfsy] create video body", {
        model: body.model,
        orientation: body.orientation,
        ratio: body.ratio,
        duration: body.duration,
        images: imageUrls.length,
        videos: videoUrls.length,
        audios: audioUrls.length,
        promptPreview: promptText.slice(0, 200),
        referencesPromptButNoTag,
    });

    try {
        const response = await axios.post<unknown>(forceProxyApiUrl(buildApiUrl(config.baseUrl, "/video/create")), body, {
            headers: aiHeaders(config, "application/json"),
            signal: options?.signal,
            timeout: 120_000,
        });
        const submitError = readHfsySubmitError(response.data);
        if (submitError) throw new Error(explainHfsyError(submitError));
        const id = readHfsyTaskId(response.data);
        if (!id) throw new Error(apiText("noVideoTaskId"));
        return { id, provider: "hfsy", model };
    } catch (error) {
        if (axios.isCancel(error) || options?.signal?.aborted) throw error;
        if (error instanceof Error && error.message && !axios.isAxiosError(error)) throw error;
        throw new Error(explainHfsyError(readAxiosError(error, apiText("videoTaskCreateFailed"))));
    }
}

async function pollHfsyVideoTask(config: AiConfig, task: VideoGenerationTask, options?: RequestOptions): Promise<VideoGenerationTaskState> {
    const queryUrl = forceProxyApiUrl(buildApiUrl(config.baseUrl, `/video/query/${encodeURIComponent(task.id)}`));
    let rawResponse: unknown;
    try {
        rawResponse = (
            await axios.get<unknown>(queryUrl, {
                headers: aiHeaders(config),
                signal: options?.signal,
                timeout: VIDEO_POLL_TIMEOUT_REMOTE_MS,
            })
        ).data;
    } catch (error) {
        if (axios.isCancel(error) || options?.signal?.aborted) throw error;
        const pending = pendingIfTransientVideoQuery(error);
        if (pending) return pending;
        throw new Error(readAxiosError(error, apiText("videoTaskQueryFailed")));
    }

    const state = readHfsyTaskState(rawResponse);
    if (state.status === "failed") return { status: "failed", error: explainHfsyError(state.error || apiText("videoGenerationFailed")) };
    if (state.status !== "completed" || !state.url) return { status: "pending" };
    return { status: "completed", result: await videoResultFromUrl(state.url, options, config) };
}

// ── 通联平台（*.apipath.top）MiniMax-H3 系列：平台异步视频任务契约（2026-11-23）────────
//
// /app/api-docs + /docs/tonglian-api-video.md：这一族全是 async-video-task ——
//   提交 POST /v1/video/generations（JSON：model / prompt / ratio / duration / resolution /
//   reference_images 公网 URL 数组）→ 立刻返回 { task_no, status:"processing", progress }；
//   轮询 GET /v1/tasks/{task_no}（平台通用口，终态 succeeded / failed / cancelled，error 带
//   {code,message}）；Sora 兼容口（/v1/videos/{task_no}）的完成态是 completed —— 两套终态值
//   不同，别混用判断。成片直链在返回体 url / output 字段（文档 result_field = "output / url"）。
// 每个模型的能力矩阵（/api/models 的 runtime_rule + input_schema）差异极大，按模型名收口：
//   · MiniMax-H3-2K-武庚纪：时长 5–28 整数；ratio 9:16 / 16:9 / 1:1；resolution 固定 "2k"（大小写敏感）；
//     支持首尾帧 + 参考图 ≤9；
//   · MiniMax-H3-15S：时长只在 [4,6,8,12,15]；ratio 只有 16:9（1344×768）；
//   · MiniMax-H3-30S：时长固定 30；ratio 只有 16:9（1184×672）。
// generation_mode 一律不发（服务端按 mode_param 自己定默认）；15S / 30S 的 schema 没有
// resolution 字段，也不发。🔴 本族只认 apipath host + 上述三个模型名 —— 同站的
// Minimax-H3-720P-将军 / 官K质量 / 特惠 等其它 H3 变体保持原状，别家渠道更不受影响。

/** 通联平台（apipath.top 及其子域）。host 精确判，防 `apipath.top.evil.com` 误认。导出给面板 / 探针用。 */
export function isApipathVideoHost(baseUrl: string) {
    const hostname = videoHostname(baseUrl);
    return hostname === "apipath.top" || hostname.endsWith(".apipath.top");
}

/** 本次适配的三个 MiniMax-H3 视频模型（同站其它 H3 变体不在此列）。导出给面板 / 探针用。 */
export function isApipathH3VideoModel(model: string) {
    const name = modelOptionName(model).toLowerCase();
    return name.includes("武庚纪") || /h3[-_ ]?15s$/i.test(name) || /h3[-_ ]?30s$/i.test(name);
}

function isApipathH3Video(config: AiConfig, model: string) {
    return isApipathVideoHost(config.baseUrl || "") && isApipathH3VideoModel(model);
}

/** 每个模型的时长白名单：`options` 是固定档位（就近吸附），`min/max` 是连续区间（夹住）。 */
function apipathH3DurationSpec(model: string) {
    const name = modelOptionName(model).toLowerCase();
    if (name.includes("武庚纪")) return { options: null as number[] | null, min: 5, max: 28, fallback: 5 };
    if (/h3[-_ ]?15s$/i.test(name)) return { options: [4, 6, 8, 12, 15] as number[] | null, min: null, max: null, fallback: 4 };
    return { options: [30] as number[] | null, min: null, max: null, fallback: 30 };
}

/** 每个模型的画幅白名单（写死，别听画布旋钮乱发）。 */
function apipathH3RatioSpec(model: string) {
    const name = modelOptionName(model).toLowerCase();
    if (name.includes("武庚纪")) return ["16:9", "9:16", "1:1"];
    return ["16:9"];
}

/** 画布 size（WxH / 比例 / auto）→ 模型白名单里的最近档（对数距离，并列取靠前的）。 */
const APIPATH_RATIO_ASPECT: Record<string, number> = { "21:9": 21 / 9, "16:9": 16 / 9, "4:3": 4 / 3, "1:1": 1, "3:4": 3 / 4, "9:16": 9 / 16, "3:2": 3 / 2, "2:3": 2 / 3 };
export function apipathH3RatioValue(model: string, size: string) {
    const spec = apipathH3RatioSpec(model);
    const ratio = normalizeVideoRatio(size);
    if (spec.includes(ratio)) return ratio;
    const aspect = APIPATH_RATIO_ASPECT[ratio];
    if (!aspect) return spec[0];
    return spec.reduce((best, item) =>
        Math.abs(Math.log(APIPATH_RATIO_ASPECT[item] / aspect)) < Math.abs(Math.log(APIPATH_RATIO_ASPECT[best] / aspect)) ? item : best,
    );
}

/** 画布秒数 → 模型白名单：固定档位就近吸附，连续区间夹住。空 / 非法值落模型默认档。 */
export function apipathH3DurationValue(model: string, seconds: string) {
    const spec = apipathH3DurationSpec(model);
    const raw = Math.floor(Number(seconds) || spec.fallback);
    if (spec.options) return spec.options.reduce((best, item) => (Math.abs(item - raw) < Math.abs(best - raw) ? item : best));
    return Math.max(spec.min ?? 4, Math.min(spec.max ?? 15, raw));
}

/** 该模型的分辨率档（武庚纪固定 "2k"；15S / 30S 不收 resolution，面板用 "720" 占位显示）。 */
export function apipathH3Resolution(model: string) {
    return modelOptionName(model).toLowerCase().includes("武庚纪") ? "2k" : "720";
}

/** 面板时长档位：武庚纪全区间 5–28 → 给 6/10/12/15/20/28 六档；固定档位模型照抄白名单。 */
export function apipathH3SecondOptions(model: string) {
    const spec = apipathH3DurationSpec(model);
    if (spec.options) return spec.options;
    return [6, 10, 12, 15, 20, 28].filter((value) => value >= (spec.min ?? 4) && value <= (spec.max ?? 15));
}

/** 面板自定义秒数上限（与 `videoSecondsMaxFor` 配对）。 */
export function apipathH3SecondsMax(model: string) {
    const spec = apipathH3DurationSpec(model);
    return spec.max ?? spec.options?.[spec.options.length - 1] ?? 15;
}

/** 提交体。只发该模型白名单里的字段 —— 不发 generation_mode / count / 素材时长。导出供探针断言。 */
export function buildApipathH3VideoPayload(config: AiConfig, model: string, prompt: string, images: string[] = []) {
    const name = modelOptionName(model);
    const duration = adminDurationConfigured(config)
        ? adminVideoSeconds(config, apipathH3DurationValue(name, config.videoSeconds || ""))
        : apipathH3DurationValue(name, config.videoSeconds || "");
    const ratio = apipathH3RatioValue(name, config.size || "");
    const resolution = apipathH3Resolution(name);
    return {
        model: name,
        prompt,
        duration,
        ratio,
        ...(resolution === "2k" ? { resolution } : {}),
        ...(images.length ? { reference_images: images.slice(0, 9) } : {}),
    } as Record<string, unknown>;
}

/** 提交响应取 task_no：裸 `{task_no}` 与 `{code,data:{task_no}}` 信封都接住。导出供探针复用。 */
export function apipathVideoTaskId(payload: unknown) {
    const root = readObject(payload);
    if (!root) return "";
    const data = readObject(root.data) || root;
    const candidates = [data.task_no, root.task_no, data.task_id, root.task_id, data.id, root.id];
    for (const value of candidates) {
        if (typeof value === "string" && value.trim()) return value.trim();
    }
    return "";
}

function apipathUrlFrom(value: unknown): string {
    if (typeof value === "string" && /^https?:\/\//i.test(value.trim())) return value.trim();
    const obj = readObject(value);
    if (obj) {
        for (const key of ["url", "video_url", "output"]) {
            const hit = apipathUrlFrom(obj[key]);
            if (hit) return hit;
        }
    }
    if (Array.isArray(value)) {
        for (const item of value) {
            const hit = apipathUrlFrom(item);
            if (hit) return hit;
        }
    }
    return "";
}

/** 成片直链：文档 result_field = "output / url"，实际形状可能是 url / output 字符串 /
 *  output 对象 {url} / 数组，或挂在 result 下。逐形状兜底。导出供探针复用。 */
export function apipathVideoResultUrl(payload: unknown) {
    const root = readObject(payload);
    if (!root) return "";
    const data = readObject(root.data) || root;
    const holders = [root, data, readObject(data.result), readObject(root.result)];
    for (const holder of holders) {
        if (!holder) continue;
        // "videos" 是 APIMart 系 result.videos[{url}] 的习惯形状，顺带兜住。
        for (const key of ["url", "video_url", "result_url", "output", "videos"]) {
            const hit = apipathUrlFrom(holder[key]);
            if (hit) return hit;
        }
    }
    return "";
}

/**
 * 带签名/过期参数的对象存储链（火山 TOS、S3 预签名等）——浏览器代理偶尔还能拉，
 * 通联任务机房稍后去拉时常已 403，绝不能当「可达」原样提交。
 */
function isExpiringSignedMediaUrl(url: string) {
    try {
        const parsed = new URL(url);
        const query = parsed.search.toLowerCase();
        if (/x-amz-|x-tos-|signature=|expires=|x-expires|q-sign-|auth_key=|ossaccesskeyid|token=/.test(query)) return true;
        // 火山 TOS 域名基本都是短时签链。
        if (/\.volces\.com$/i.test(parsed.hostname) || /\.volcengine\.com$/i.test(parsed.hostname) || /(^|\.)tos[-.]/i.test(parsed.hostname)) return true;
        return false;
    } catch {
        return true;
    }
}

/**
 * 通联平台硬性校验（2026-12-04 报错原文）：
 * 「参考素材须为可直接下载的公网HTTPS文件链接，不能包含账号密码或片段」
 * → 必须 https、无 userinfo、无 #fragment；data: / blob: 一律不合格。
 */
function isApipathPublicHttpsFileUrl(url: string) {
    const raw = String(url || "").trim();
    if (!/^https:\/\//i.test(raw) || raw.startsWith("data:") || /^blob:/i.test(raw)) return false;
    try {
        const parsed = new URL(raw);
        if (parsed.protocol !== "https:") return false;
        if (parsed.username || parsed.password) return false;
        if (parsed.hash) return false;
        if (!parsed.hostname) return false;
        return true;
    } catch {
        return false;
    }
}

/**
 * 通联任务机房较稳的公网素材域名（且必须先过 isApipathPublicHttpsFileUrl）。
 * 过期签链（含火山 TOS）一律不算可达。
 */
function isApipathWorkerReachableMediaUrl(url: string) {
    if (!isApipathPublicHttpsFileUrl(url)) return false;
    if (isExpiringSignedMediaUrl(url)) return false;
    try {
        const host = new URL(url).hostname.toLowerCase();
        return (
            host === "apipath.top" ||
            host.endsWith(".apipath.top") ||
            host.endsWith(".myqcloud.com") ||
            host.endsWith(".qcloud.com") ||
            host.endsWith(".aliyuncs.com") ||
            host.endsWith(".aliyun.com") ||
            host.endsWith(".iili.io") ||
            host.endsWith(".ibb.co") ||
            host.endsWith(".pages.dev") ||
            host.endsWith(".r2.dev") ||
            host.endsWith(".cloudflarestorage.com") ||
            host.endsWith(".githubusercontent.com") ||
            host.endsWith(".jsdelivr.net")
        );
    } catch {
        return false;
    }
}

/** 上传后立刻 GET 校验本站临时链是否真能下到字节（通联机房也是这么拉的）。 */
async function assertApipathHttpsMediaReachable(url: string, signal?: AbortSignal) {
    const response = await axios.get<Blob>(url, { responseType: "blob", signal, timeout: 60_000, validateStatus: () => true });
    if (response.status >= 200 && response.status < 300 && response.data?.size > 0) return;
    throw new Error(apiText("apipathReferenceUnreachable"));
}

/**
 * 通联平台参考图。
 *
 * 实测无 `/files/upload`；平台只收「可直下的公网 HTTPS」，**拒绝 data URL**
 * （会报「须为可直接下载的公网HTTPS文件链接，不能包含账号密码或片段」）。
 * 策略：本地/签链 → 本站 `/api/temp-media` 换 https://…pages.dev/… → 提交前 GET 自检。
 */
async function resolveApipathReferenceImages(config: AiConfig, references: ReferenceImage[], options?: RequestOptions, maxImages = 9) {
    const list = references.slice(0, Math.max(0, maxImages));
    if (!list.length) return [] as string[];
    const urls: string[] = [];
    for (const image of list) {
        const remote = [image.url, image.dataUrl]
            .map((value) => String(value || "").trim())
            .find((value) => isPublicHttpUrl(value) && !value.startsWith("data:") && !/^blob:/i.test(value));
        if (remote && isApipathWorkerReachableMediaUrl(remote)) {
            urls.push(remote);
            continue;
        }
        try {
            let dataUrl = await imageToDataUrl({
                ...image,
                nodeId: image.id,
                urls: image.fallbackUrls,
                storageKeys: image.storageKeys,
            });
            if (!dataUrl?.startsWith("data:image/")) {
                throw new Error(apiText("referenceImageReadFailed"));
            }
            try {
                dataUrl = await compressReferenceDataUrl(dataUrl, list.length, { maxEdge: 1280, maxBytes: 650_000 });
            } catch {
                // keep original
            }
            const blob = await (await fetch(dataUrl)).blob();
            if (!blob.size) throw new Error(apiText("referenceImageReadFailed"));
            const filename = publicImageFilename(blob);

            // 通联不要 data URL：必须换干净的 https 直链。
            // 只用 redis/kv（全球一致）；Cache API 同 colo 可读、通联机房常 404 →「参考素材已失效」。
            const uploaded = await uploadSiteTempMedia(blob, filename, options?.signal);
            if (uploaded.storage !== "redis" && uploaded.storage !== "kv") {
                throw new Error(apiText("apipathReferenceUnreachable"));
            }
            const hosted = String(uploaded.url || "").trim();
            if (!isApipathPublicHttpsFileUrl(hosted)) {
                throw new Error(apiText("apipathReferenceUnreachable"));
            }
            await assertApipathHttpsMediaReachable(hosted, options?.signal);
            urls.push(hosted);
            console.info("[apipath] 参考图已换公网 HTTPS 直链", {
                storage: uploaded.storage,
                host: new URL(hosted).hostname,
            });
        } catch (error) {
            if (options?.signal?.aborted) throw error;
            throw new Error(readAxiosError(error, apiText("apipathReferenceUnreachable")));
        }
    }
    return urls.map((url) => String(url || "").trim()).filter(Boolean);
}

async function createApipathH3VideoTask(config: AiConfig, model: string, prompt: string, references: ReferenceImage[], options?: RequestOptions): Promise<VideoGenerationTask> {
    const modelName = modelOptionName(model);
    assertVideoConfig(config, modelName);
    if (!prompt.trim()) throw new Error(apiText("videoTaskCreateFailed"));
    // 平台只要「可直下的公网 HTTPS」——data URL / 带账号密码 / 带 #片段 都会被拒。
    const images = await resolveApipathReferenceImages(config, references, options);
    const payload = buildApipathH3VideoPayload(config, modelName, prompt, images);
    const path = "/video/generations";
    const { url: postUrl, bypass } = aiUrlForBody(config, path, payload);
    try {
        const response = await retryAlternateTransport(config, path, postUrl, payload, (url) => axios.post<unknown>(url, payload, { headers: aiHeaders(config, "application/json"), signal: options?.signal }));
        const id = apipathVideoTaskId(response.data);
        if (!id) throw new Error(apiText("noVideoTaskId"));
        return { id, provider: "apipath", model };
    } catch (error) {
        throw new Error(readAxiosError(mapOversizeUploadError(error, bypass), apiText("videoTaskCreateFailed")));
    }
}

async function pollApipathVideoTask(config: AiConfig, task: VideoGenerationTask, options?: RequestOptions): Promise<VideoGenerationTaskState> {
    try {
        const payload = (await axios.get<unknown>(aiApiUrl(config, `/tasks/${task.id}`), { headers: aiHeaders(config), signal: options?.signal })).data;
        const root = readObject(payload) || {};
        const inner = readObject(root.data) || root;
        const url = apipathVideoResultUrl(payload);
        if (url) return { status: "completed", result: await videoResultFromUrl(url, options, config) };
        const status = String(inner.status || root.status || "").toLowerCase();
        if (/succeeded|success/.test(status)) {
            // succeeded 但响应里没解析出直链：照 pollOpenAIVideoTask 的口径给能定位的报错，
            // 完整响应留在控制台 —— 绝不静默失败，也不假装完成。
            const detail = describeVideoPayload(payload);
            console.warn("[apipath] 任务已完成但没有解析出视频直链，原始响应如下（把这行内容贴给开发者即可定位）", payload);
            throw new Error(`${apiText("videoResultMissing")}\n响应字段：${detail.keys.join(", ") || "（空）"}\n原始：${detail.raw}`);
        }
        if (/fail|cancel|error/.test(status)) {
            const errObj = readObject(inner.error) || readObject(root.error);
            const message = [errObj?.message, inner.error_message, inner.error, inner.msg, inner.message, root.msg, root.message].find(
                (value): value is string => typeof value === "string" && Boolean(value.trim()),
            );
            return { status: "failed", error: readApiErrorMessage(message) || apiText("videoGenerationFailed") };
        }
        return { status: "pending" };
    } catch (error) {
        if (axios.isCancel(error) || options?.signal?.aborted) throw error;
        const pending = pendingIfTransientVideoQuery(error);
        if (pending) return pending;
        throw new Error(readAxiosError(error, apiText("videoTaskQueryFailed")));
    }
}

// ── 通联平台目录视频模型（Seedance / Vidu / Magi / Muse，2026-12-04）────────
//
// 与 H3 同一异步契约（POST /v1/video/generations → GET /v1/tasks/{task_no}），
// 但每个模型的时长 / 画幅 / 分辨率 / 参考素材上限不同，按精确模型名收口。
// 文档：通联_全部模型_API对接文档.md（语言文档不含视频模型）。

export type ApipathCatalogVideoSpec = {
    /** 固定档位；空则用 min/max 连续整数。 */
    durationOptions: number[] | null;
    durationMin: number;
    durationMax: number;
    durationFallback: number;
    /**
     * 时长**按分辨率分级**白名单（门户 `runtime_rule.video.duration_options_by_resolution`）。
     * `wan-3.0-月牙`：480p 收 4–20s，720p 只收 4–10s，超了直接被拒且不扣费。
     * 命中分辨率时优先于 `durationMin/durationMax`，面板胶囊与自定义上限都跟着它走。
     */
    durationByResolution?: Record<string, number[]>;
    /** null = 不发 ratio（如 Magi-2-蓝精灵 / Muse 参数表未收 ratio）。 */
    ratios: string[] | null;
    /**
     * 「自适应画幅」只在列出的分辨率下可用（`Seedance 2.5-全分辨率`：`auto` 仅限 720p，
     * 480p/1080p/4k 提交 auto 会被参数校验拒掉）。缺省 = 全分辨率都给。
     */
    autoRatioResolutions?: string[];
    /** null = 不发 resolution；单元素 = 写死；多元素 = 白名单。 */
    resolutions: string[] | null;
    maxImages: number;
    minImages: number;
    maxVideos: number;
    maxAudios: number;
    /**
     * 提交体里的后台 model 编码。缺省 = 目录键本身。
     * 例如显示名 `Muse-Video-720-60S` 对应后台编码 `Muse-Video-720-10S`，
     * 显示名 `Seedance2.5-flash-雪花` 对应后台编码 `Seedance-2.5-满参720-雪花`。
     */
    submitModel?: string;
};

/** Seedance 2.5-全分辨率（§138）：4–30s · 480/720/1080/4k · auto 画幅仅限 720p · 多模态参考。 */
const APIPATH_SPEC_SEEDANCE25_FULL: ApipathCatalogVideoSpec = {
    durationOptions: null,
    durationMin: 4,
    durationMax: 30,
    durationFallback: 5,
    ratios: ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9", "auto"],
    // 🔴 门户原文：`auto 自适应仅限 720p；固定画幅支持所有分辨率。`
    autoRatioResolutions: ["720p"],
    resolutions: ["480p", "720p", "1080p", "4k"],
    maxImages: 30,
    minImages: 0,
    maxVideos: 10,
    maxAudios: 10,
};

/**
 * wan-3-山海经（门户 id 905）：2–30s 整数 · 480/720/1080p · 六档画幅（收 `adaptive` 不收 `auto`）
 * · 最多 10 图 / 5 音频，**无参考视频**。
 */
const APIPATH_SPEC_WAN3_SHANHAIJING: ApipathCatalogVideoSpec = {
    durationOptions: null,
    durationMin: 2,
    durationMax: 30,
    durationFallback: 5,
    ratios: ["16:9", "9:16", "1:1", "4:3", "3:4", "adaptive"],
    resolutions: ["480p", "720p", "1080p"],
    maxImages: 10,
    minImages: 0,
    maxVideos: 0,
    maxAudios: 5,
};

/**
 * Seedance2.5-flash-雪花（门户 id 881）：显示名与后台编码不同 ——
 * 显示名 `Seedance2.5-flash-雪花`，提交必须发 `Seedance-2.5-满参720-雪花`。
 * 固定 720p · 5–30s 整数（门户 default 30，这里按画布默认 5 兜底）· 七档画幅 · 图 10 / 视频 5 / 音频 5，合计 ≤20。
 */
const APIPATH_SPEC_SEEDANCE25_SNOW: ApipathCatalogVideoSpec = {
    durationOptions: null,
    durationMin: 5,
    durationMax: 30,
    durationFallback: 5,
    ratios: ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9", "auto"],
    resolutions: ["720p"],
    maxImages: 10,
    minImages: 0,
    maxVideos: 5,
    maxAudios: 5,
    submitModel: "Seedance-2.5-满参720-雪花",
};

/**
 * wan-3.0-月牙（门户 id 905 同族）：480p/720p 两档，**时长按画质分级** ——
 * 480p 收 4–20s（17 档）、720p 只收 4–10s（7 档）；720p 提交超过 10s 直接被拒且本次不扣费。
 * 五档画幅 · 最多 10 图 / 5 音频，**无参考视频**。
 */
const APIPATH_SPEC_WAN3_YUEYA: ApipathCatalogVideoSpec = {
    durationOptions: null,
    durationMin: 4,
    durationMax: 20,
    durationFallback: 5,
    durationByResolution: {
        "480p": [4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20],
        "720p": [4, 5, 6, 7, 8, 9, 10],
    },
    ratios: ["16:9", "9:16", "1:1", "4:3", "3:4"],
    resolutions: ["480p", "720p"],
    maxImages: 10,
    minImages: 0,
    maxVideos: 0,
    maxAudios: 5,
};

/**
 * Seedance2.0-fast-火影：全部模型文档（2026-12-02）尚未单列此编码，
 * 按同族较新的 Seedance2.0-fast（孤勇者 / 聚能环）口径收口：4–15s · 720p · 含 auto 画幅 · 最多 9 图。
 */
const APIPATH_SPEC_SEEDANCE20_FAST_NARUTO: ApipathCatalogVideoSpec = {
    durationOptions: null,
    durationMin: 4,
    durationMax: 15,
    durationFallback: 5,
    ratios: ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9", "auto"],
    resolutions: ["720p"],
    maxImages: 9,
    minImages: 0,
    maxVideos: 0,
    maxAudios: 0,
};

/** Magi-2-九尾狐（§33）：4–30s · 固定 1080p · 六种画幅 · 图/视频/音频参考。 */
const APIPATH_SPEC_MAGI2_KYUBI: ApipathCatalogVideoSpec = {
    durationOptions: null,
    durationMin: 4,
    durationMax: 30,
    durationFallback: 4,
    ratios: ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"],
    resolutions: ["1080p"],
    maxImages: 10,
    minImages: 0,
    maxVideos: 5,
    maxAudios: 5,
};

/**
 * Muse-Video-720-60S（§16）：显示名 60S，后台编码 Muse-Video-720-10S。
 * 时长 8 档到 60s；参数表不收 ratio；720p；最多 8 图 / 1 视频 / 1 音频。
 */
const APIPATH_SPEC_MUSE_720_60S: ApipathCatalogVideoSpec = {
    durationOptions: [5, 10, 15, 20, 30, 40, 50, 60],
    durationMin: 5,
    durationMax: 60,
    durationFallback: 5,
    ratios: null,
    resolutions: ["720p"],
    maxImages: 8,
    minImages: 0,
    maxVideos: 1,
    maxAudios: 1,
    submitModel: "Muse-Video-720-10S",
};

const APIPATH_CATALOG_VIDEO_SPECS: Record<string, ApipathCatalogVideoSpec> = {
    // ── online.apipath.top 门户当前上架（2026-12-07 按 /api/models 对过规格）──────
    "Seedance 2.5-全分辨率": APIPATH_SPEC_SEEDANCE25_FULL,
    "wan-3-山海经": APIPATH_SPEC_WAN3_SHANHAIJING,
    "Seedance2.5-flash-雪花": APIPATH_SPEC_SEEDANCE25_SNOW,
    // 后台编码本身也要登记：/v1/models 同步下来可能是后台编码而不是显示名。
    "Seedance-2.5-满参720-雪花": { ...APIPATH_SPEC_SEEDANCE25_SNOW, submitModel: "Seedance-2.5-满参720-雪花" },
    "wan-3.0-月牙": APIPATH_SPEC_WAN3_YUEYA,

    // ── 当前启用（通联_全部模型_API对接文档.md）────────────────────────────
    "Seedance2.0-fast-火影": APIPATH_SPEC_SEEDANCE20_FAST_NARUTO,
    "Magi-2-九尾狐": APIPATH_SPEC_MAGI2_KYUBI,
    "Muse-Video-720-60S": APIPATH_SPEC_MUSE_720_60S,
    // 后台编码与显示名不一致：同步下来可能是 10S 这一档，按同一套规格走。
    "Muse-Video-720-10S": { ...APIPATH_SPEC_MUSE_720_60S, submitModel: "Muse-Video-720-10S" },

    // ── 旧编码保留（画布上还可能挂着；能力与「Seedance 2.5-全分辨率」对齐）──
    "Seedance2.5-满血满参-无极": APIPATH_SPEC_SEEDANCE25_FULL,
    "Vidu-Q4-卡基米": {
        durationOptions: null,
        durationMin: 2,
        durationMax: 16,
        durationFallback: 5,
        ratios: ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"],
        resolutions: ["720p", "1080p"],
        maxImages: 10,
        minImages: 1,
        maxVideos: 0,
        maxAudios: 3,
    },
    "Magi-2-蓝精灵": {
        durationOptions: null,
        durationMin: 4,
        durationMax: 12,
        durationFallback: 5,
        ratios: null,
        resolutions: ["1080p"],
        maxImages: 10,
        minImages: 0,
        maxVideos: 5,
        maxAudios: 5,
    },
    "Seedance2.0-fast-冲锋号": {
        durationOptions: [5, 15],
        durationMin: 5,
        durationMax: 15,
        durationFallback: 5,
        ratios: ["16:9", "9:16", "1:1", "adaptive"],
        resolutions: null,
        maxImages: 10,
        minImages: 0,
        maxVideos: 0,
        maxAudios: 0,
    },
};

/** 通联目录视频模型（精确匹配后台模型编码）。导出给面板 / 探针用。 */
export function isApipathCatalogVideoModel(model: string) {
    return Boolean(apipathCatalogVideoSpec(model));
}

/** 取该模型白名单；未知模型返回 null。 */
export function apipathCatalogVideoSpec(model: string): ApipathCatalogVideoSpec | null {
    const name = modelOptionName(model).trim();
    return APIPATH_CATALOG_VIDEO_SPECS[name] || null;
}

/** 该分辨率下允许的时长白名单（月牙这类「按时长分级」的模型专用）；没分级返回 null。 */
function apipathCatalogDurationOptionsFor(spec: ApipathCatalogVideoSpec, resolution: string): number[] | null {
    if (!spec.durationByResolution) return null;
    const key = String(resolution || "").trim().toLowerCase();
    const direct = spec.durationByResolution[key];
    if (direct?.length) return direct;
    // 没给分辨率的扫描（如老配置 vquality 为空）：取最宽松的一档，避免误把 20s 砍成 10s。
    const lists = Object.values(spec.durationByResolution).filter((list) => list?.length);
    if (!lists.length) return null;
    return lists.reduce((best, list) => (list.length > best.length ? list : best));
}

/** 分级模型的全档并集（面板要把「480p 才有的 20s」也摆出来，不然用户以为模型不支持）。 */
function apipathCatalogAllDurations(spec: ApipathCatalogVideoSpec): number[] | null {
    if (!spec.durationByResolution) return null;
    const all = new Set<number>();
    for (const list of Object.values(spec.durationByResolution)) {
        for (const value of list || []) all.add(value);
    }
    return all.size ? [...all].sort((a, b) => a - b) : null;
}

/**
 * 分级时长模型（`wan-3.0-月牙`：480p 4–20 / 720p 4–10）**选到这么长时该用哪档分辨率**。
 *
 * 🔴 2026-12-07 用户：「月牙时长为 5–20 秒，怎么现在只能选 10 秒」。
 *    720p 确实只收到 10s（超了上游直接拒且不扣费），但 480p 能到 20s。
 *    与其把时长砍死，不如**跟着时长换画质档**：选 20s 就落到能收 20s 的 480p，
 *    用户要的「20 秒」能拿到，提交也不会 400。返回空串 = 不用改 / 没有分级表。
 */
export function apipathCatalogResolutionForSeconds(model: string, seconds: string | number, currentResolution = ""): string {
    const spec = apipathCatalogVideoSpec(model);
    if (!spec?.durationByResolution) return "";
    const value = Math.round(Number(seconds) || 0);
    if (value <= 0) return "";
    const current = String(currentResolution || "").trim().toLowerCase();
    const currentList = current ? spec.durationByResolution[current] : undefined;
    if (currentList?.includes(value)) return current;
    // 优先按模型声明的分辨率顺序找（宽档在前），同分再挑最接近当前档的。
    const candidates = Object.keys(spec.durationByResolution).filter((key) => spec.durationByResolution?.[key]?.includes(value));
    if (!candidates.length) return current;
    if (current && candidates.includes(current)) return current;
    return candidates.sort((a, b) => (spec.durationByResolution?.[b]?.length || 0) - (spec.durationByResolution?.[a]?.length || 0))[0];
}

/** 画布秒数 → 模型白名单。 */
export function apipathCatalogDurationValue(model: string, seconds: string, resolution = "") {
    const spec = apipathCatalogVideoSpec(model);
    if (!spec) return Math.floor(Number(seconds) || 5);
    const raw = Math.floor(Number(seconds) || spec.durationFallback);
    // 🔴 分级时长优先：月牙 720p 只能到 10s，超了这一档提交会被直接拒且不扣费。
    const graded = apipathCatalogDurationOptionsFor(spec, resolution);
    if (isDiscreteDurationList(graded || [])) {
        return graded!.reduce((best, item) => (Math.abs(item - raw) < Math.abs(best - raw) ? item : best));
    }
    if (graded?.length) {
        return Math.max(Math.min(...graded), Math.min(Math.max(...graded), raw));
    }
    if (isDiscreteDurationList(spec.durationOptions || [])) {
        return spec.durationOptions!.reduce((best, item) => (Math.abs(item - raw) < Math.abs(best - raw) ? item : best));
    }
    return Math.max(spec.durationMin, Math.min(spec.durationMax, raw));
}

/** 画布 size → 模型 ratio；蓝精灵 / Muse 返回空串（提交时不发）。 */
export function apipathCatalogRatioValue(model: string, size: string, resolution = "") {
    const spec = apipathCatalogVideoSpec(model);
    if (!spec?.ratios?.length) return "";
    const raw = (size || "").trim();
    const softAuto = !raw || raw === "auto" || raw === "adaptive";
    // 全分辨率等收 `auto`；冲锋号 / 山海经等收 `adaptive` —— 两边都要认，提交值跟白名单走。
    const autoValue = softAuto ? (spec.ratios.includes("auto") ? "auto" : spec.ratios.includes("adaptive") ? "adaptive" : "") : "";
    if (autoValue) {
        // 🔴 `auto` 只在这些分辨率下可用（全分辨率仅限 720p）；别的档位必须回退固定画幅，
        // 否则 480p + auto 会被参数校验拒掉，用户还白等一轮。
        const allowed = spec.autoRatioResolutions;
        const hit = !allowed?.length || (resolution && allowed.includes(String(resolution).trim().toLowerCase()));
        if (hit) return autoValue;
        return spec.ratios.find((item) => !["auto", "adaptive"].includes(item)) || spec.ratios[0];
    }
    if (spec.ratios.includes(raw)) return raw;
    const ratio = normalizeVideoRatio(raw);
    if (spec.ratios.includes(ratio)) return ratio;
    const aspect = APIPATH_RATIO_ASPECT[ratio];
    const skip = new Set(["adaptive", "auto"]);
    if (!aspect) return spec.ratios.find((item) => !skip.has(item)) || spec.ratios[0];
    const candidates = spec.ratios.filter((item) => !skip.has(item) && APIPATH_RATIO_ASPECT[item]);
    if (!candidates.length) return spec.ratios[0];
    return candidates.reduce((best, item) =>
        Math.abs(Math.log(APIPATH_RATIO_ASPECT[item] / aspect)) < Math.abs(Math.log(APIPATH_RATIO_ASPECT[best] / aspect)) ? item : best,
    );
}

/** 画布清晰度 → 模型 resolution；不发分辨率的模型返回空串。 */
export function apipathCatalogResolutionValue(model: string, quality: string) {
    const spec = apipathCatalogVideoSpec(model);
    if (!spec?.resolutions?.length) return "";
    if (spec.resolutions.length === 1) return spec.resolutions[0];
    const raw = String(quality || "").trim().toLowerCase();
    if (!raw) {
        // 全分辨率文档正文默认 720P（参数表 default 写的是 480p）；空配置优先 720p。
        if (spec.resolutions.includes("720p")) return "720p";
        return spec.resolutions[0];
    }
    const normalized = raw === "4k" ? "4k" : raw.endsWith("p") ? raw : /^\d+$/.test(raw) ? `${raw}p` : raw;
    if (spec.resolutions.includes(normalized)) return normalized;
    if (/4k|2160|uhd/i.test(raw) && spec.resolutions.includes("4k")) return "4k";
    if (/1080|2k|high/i.test(raw) && spec.resolutions.includes("1080p")) return "1080p";
    if (/720|medium|standard/i.test(raw) && spec.resolutions.includes("720p")) return "720p";
    if (/480|low|sd/i.test(raw) && spec.resolutions.includes("480p")) return "480p";
    return spec.resolutions.includes("720p") ? "720p" : spec.resolutions[0];
}

/** 面板时长档位：固定档照抄；分级档给全档并集（选长秒数时画质档会自动跟过去）；连续区间给常用子集。 */
export function apipathCatalogSecondOptions(model: string, resolution = "") {
    const spec = apipathCatalogVideoSpec(model);
    if (!spec) return [5, 10, 15];
    if (spec.durationOptions) return [...spec.durationOptions];
    const all = apipathCatalogAllDurations(spec);
    if (all?.length) {
        // 🔴 用**并集**而不是当前分辨率那一档：月牙 720p 只到 10s，用分级档会让用户以为模型不支持 20s。
        const presets = [2, 4, 5, 6, 8, 10, 12, 15, 16, 20, 24, 30];
        const picked = presets.filter((value) => all.includes(value));
        return picked.length >= 4 ? picked : all;
    }
    const graded = apipathCatalogDurationOptionsFor(spec, resolution);
    if (graded?.length) {
        const presets = [2, 4, 5, 6, 8, 10, 12, 15, 16, 20, 24, 30];
        const picked = presets.filter((value) => graded.includes(value));
        return picked.length >= 4 ? picked : graded;
    }
    const presets = [2, 4, 5, 6, 8, 10, 12, 15, 16, 20, 24, 30];
    return presets.filter((value) => value >= spec.durationMin && value <= spec.durationMax);
}

export function apipathCatalogSecondsMax(model: string, resolution = "") {
    const spec = apipathCatalogVideoSpec(model);
    if (!spec) return 15;
    const all = apipathCatalogAllDurations(spec);
    if (all?.length) return all[all.length - 1];
    const graded = apipathCatalogDurationOptionsFor(spec, resolution);
    if (graded?.length) return graded[graded.length - 1];
    return spec.durationMax;
}

/** 提交体：只发该模型白名单字段。导出供探针断言。 */
export function buildApipathCatalogVideoPayload(
    config: AiConfig,
    model: string,
    prompt: string,
    images: string[] = [],
    videos: string[] = [],
    audios: string[] = [],
) {
    const name = modelOptionName(model).trim();
    const spec = apipathCatalogVideoSpec(name);
    if (!spec) throw new Error(apiText("videoTaskCreateFailed"));
    // 🔴 顺序不能换：resolution 先定，duration / ratio 都要按它收敛
    // （月牙 720p 只到 10s；全分辨率 auto 只在 720p 可用）。
    // 🔴 2026-12-07 起「时长优先」：分级模型选的秒数当前档收不了、但另一档收得了 → 跟着时长换分辨率，
    //    免得用户选 20s 却被静默收成 10s（面板上也是同一套联动）。
    const adminResolutions = manualVideoResolutions(config);
    let resolution = adminResolutions.length
        ? (adminResolutions.find((item) => videoChargeResolution(item) === videoChargeResolution(config.vquality)) || adminResolutions[0])
        : apipathCatalogResolutionValue(name, config.vquality || "");
    const adminDuration = adminDurationConfigured(config);
    const wantedSeconds = adminVideoSeconds(config, 0);
    if (!adminDuration && wantedSeconds > 0) {
        const followed = apipathCatalogResolutionForSeconds(name, wantedSeconds, resolution);
        if (followed && followed !== resolution) resolution = followed;
    }
    const duration = adminDuration ? wantedSeconds : apipathCatalogDurationValue(name, config.videoSeconds || "", resolution);
    const ratio = apipathCatalogRatioValue(name, config.size || "", resolution);
    const payload: Record<string, unknown> = {
        // Muse 等：显示名与后台编码不同，提交必须用 submitModel。
        model: (spec.submitModel || name).trim(),
        prompt,
        duration,
        count: 1,
    };
    if (ratio) payload.ratio = ratio;
    if (resolution) payload.resolution = resolution;
    if (images.length) payload.reference_images = images.slice(0, spec.maxImages);
    if (videos.length && spec.maxVideos > 0) payload.reference_videos = videos.slice(0, spec.maxVideos);
    if (audios.length && spec.maxAudios > 0) payload.reference_audios = audios.slice(0, spec.maxAudios);
    return payload;
}

async function resolveApipathReferenceMediaUrls(
    config: AiConfig,
    items: Array<{ url?: string; storageKey?: string; name?: string; type?: string }>,
    kind: "video" | "audio",
    maxCount: number,
    options?: RequestOptions,
): Promise<string[]> {
    if (maxCount <= 0 || !items.length) return [];
    const urls: string[] = [];
    for (const item of items.slice(0, maxCount)) {
        const source = String(item.url || "").trim();
        const storageKey = String(item.storageKey || "").trim();
        // 机房可达 CDN 原样用；其余一律重托管（通联没有 /files/upload）。
        if (source && isPublicHttpUrl(source) && !/^blob:/i.test(source) && !source.startsWith("data:") && isApipathWorkerReachableMediaUrl(source)) {
            urls.push(source);
            continue;
        }
        try {
            let blob: Blob | null = null;
            if (storageKey.includes(":")) {
                try {
                    const { getMediaBlob } = await import("@/services/file-storage");
                    blob = (await getMediaBlob(storageKey)) || null;
                } catch {
                    blob = null;
                }
            }
            if (!blob && source) {
                if (/^data:/i.test(source)) {
                    blob = await (await fetch(source)).blob();
                } else if (/^blob:/i.test(source) || source.startsWith("/")) {
                    blob = await (await fetch(source, { signal: options?.signal })).blob();
                } else if (isPublicHttpUrl(source)) {
                    const response = await axios.get<Blob>(proxyMediaUrl(source), { responseType: "blob", signal: options?.signal });
                    blob = response.data;
                }
            }
            if (!blob?.size) continue;
            const mime = blob.type || item.type || (kind === "video" ? "video/mp4" : "audio/mpeg");
            const typed = blob.type === mime ? blob : new Blob([blob], { type: mime });
            const filename = item.name || (kind === "video" ? "reference.mp4" : "reference.mp3");
            try {
                const hosted = await uploadSiteTempMedia(typed, filename, options?.signal);
                if (hosted.storage !== "redis" && hosted.storage !== "kv") {
                    throw new Error(apiText("apipathReferenceUnreachable"));
                }
                const uploaded = String(hosted.url || "").trim();
                if (!isApipathPublicHttpsFileUrl(uploaded)) {
                    throw new Error(apiText("apipathReferenceUnreachable"));
                }
                await assertApipathHttpsMediaReachable(uploaded, options?.signal);
                urls.push(uploaded);
                continue;
            } catch (error) {
                if (options?.signal?.aborted) throw error;
                console.warn(`[apipath] 参考${kind === "video" ? "视频" : "音频"}换公网 HTTPS 失败，已跳过该条`, error);
            }
        } catch (error) {
            if (options?.signal?.aborted) throw error;
            console.warn(`[apipath] 参考${kind === "video" ? "视频" : "音频"}换公网 URL 失败，已跳过该条`, error);
        }
    }
    return urls;
}

async function createApipathCatalogVideoTask(
    config: AiConfig,
    model: string,
    prompt: string,
    references: ReferenceImage[],
    options?: RequestOptions,
): Promise<VideoGenerationTask> {
    const modelName = modelOptionName(model).trim();
    const spec = apipathCatalogVideoSpec(modelName);
    assertVideoConfig(config, modelName);
    if (!spec) throw new Error(apiText("videoTaskCreateFailed"));
    if (!prompt.trim()) throw new Error(apiText("videoTaskCreateFailed"));
    const images = await resolveApipathReferenceImages(config, references, options, spec.maxImages);
    if (images.length < spec.minImages) {
        throw new Error(apiText("apipathCatalogImageRequired", { model: modelName, count: spec.minImages }));
    }
    const videos =
        spec.maxVideos > 0
            ? await resolveApipathReferenceMediaUrls(config, options?.referenceVideos || [], "video", spec.maxVideos, options)
            : [];
    const audios =
        spec.maxAudios > 0
            ? await resolveApipathReferenceMediaUrls(config, options?.referenceAudios || [], "audio", spec.maxAudios, options)
            : [];
    const payload = buildApipathCatalogVideoPayload(config, modelName, prompt, images, videos, audios);
    const path = "/video/generations";
    const { url: postUrl, bypass } = aiUrlForBody(config, path, payload);
    try {
        const response = await retryAlternateTransport(config, path, postUrl, payload, (url) =>
            axios.post<unknown>(url, payload, { headers: aiHeaders(config, "application/json"), signal: options?.signal }),
        );
        const id = apipathVideoTaskId(response.data);
        if (!id) throw new Error(apiText("noVideoTaskId"));
        return { id, provider: "apipath", model };
    } catch (error) {
        throw new Error(readAxiosError(mapOversizeUploadError(error, bypass), apiText("videoTaskCreateFailed")));
    }
}

function isMetasoH3Video(config: AiConfig, _model: string) {
    // Only Metaso's OpenAI root uses the sora-2 JSON shape. Other H3 relays differ.
    return /metaso\.cn/i.test(config.baseUrl.trim());
}

/**
 * Non-Metaso / non-AutoDL MiniMax-H3 OpenAI relays (e.g. wb2api…/v1 + cn:miora-minimax-h3).
 * Exported so the video settings panel can offer 720 / 1080 / 2K for these models.
 */
export function isRelayMiniMaxH3Video(config: AiConfig, model: string) {
    if (/autodl\.art|metaso\.cn/i.test(config.baseUrl.trim())) return false;
    // work-fisher 挂了 RunningHub 系的 `rh-*-h3-*` 工作流模型，名字里带 `-h3-` 但不是
    // MiniMax-H3 中转：它的契约是 `/v1/videos` + `metadata`（见 createWorkFisherVideoTask）。
    if (isWorkFisherVideoHost(config.baseUrl)) return false;
    // seedance.nz 上的 H3 ComfyUI 系同理：走自己的 `metadata` 契约（createSeedanceH3ComfyuiVideoTask），
    // 不许被这套 CometAPI 形状抢走 —— 否则 400 Aspect ratio must be 16:9 or 9:16…
    if (isSeedanceVideoHost(config.baseUrl) && isWorkFisherH3ComfyuiModel(model)) return false;
    // AiMasker（vip.aimasker.com）的 `aim-video-minimax-h3-id` 名字命中 minimax-h3，
    // 但走本站 `/v1/videos` + `metadata.references[assetId]`，不能套 CometAPI WxH。
    if (isAimaskerVideoHost(config.baseUrl || "")) return false;
    const name = modelOptionName(model).toLowerCase();
    return /minimax[-_]?h3|(?:^|[-_])h3(?:$|[-_])|1ren[-_]?minimax|miora[-_]?minimax/i.test(name);
}

/** Metaso examples use 4 / 8 / 12 seconds. */
function normalizeMetasoH3Seconds(value: string) {
    const seconds = Math.floor(Number(value) || 4);
    const allowed = [4, 8, 12];
    return allowed.reduce((best, current) => (Math.abs(current - seconds) < Math.abs(best - seconds) ? current : best));
}

/** Metaso documented sizes: 1280x720, 720x1280, 1792x1024, 1024x1792. */
export function normalizeMetasoH3Size(size: string, quality: string) {
    const ratio = normalizeVideoRatio(size);
    const high = /high|2k|1080|1792|1024x1792|1792x1024/i.test(quality || "") || /1792|1024x1792|1792x1024/i.test(size || "");
    if (ratio === "9:16" || ratio === "3:4" || ratio === "2:3") return high ? "1024x1792" : "720x1280";
    return high ? "1792x1024" : "1280x720";
}

/** CometAPI canonical H3 WxH table (768P / 2K). */
export function normalizeRelayH3Size(size: string, quality: string) {
    const ratio = normalizeVideoRatio(size);
    const high = /high|2k|1080|1440|2560|2912/i.test(quality || "") || /2560|1440|2912|1920/i.test(size || "");
    const table: Record<string, { sd: string; hd: string }> = {
        "21:9": { sd: "1536x672", hd: "2912x1280" },
        "16:9": { sd: "1344x768", hd: "2560x1440" },
        "4:3": { sd: "1024x768", hd: "1920x1440" },
        "1:1": { sd: "768x768", hd: "1440x1440" },
        "3:4": { sd: "768x1024", hd: "1440x1920" },
        "9:16": { sd: "768x1344", hd: "1440x2560" },
    };
    const entry = table[ratio] || table["16:9"];
    return high ? entry.hd : entry.sd;
}

function isPublicHttpUrl(value: string) {
    return /^https?:\/\//i.test((value || "").trim());
}

function publicImageFilename(blob: Blob) {
    if (blob.type.includes("png")) return "reference.png";
    if (blob.type.includes("webp")) return "reference.webp";
    return "reference.jpg";
}

/** AutoDL 机房会自己拉参考图；提交前用 GET 确认链还能下到字节，避免 ref_image_N 报 404。 */
async function assertAutodlPublicImageReachable(url: string, signal?: AbortSignal) {
    const response = await axios.get<Blob>(url, { responseType: "blob", signal, timeout: 60_000, validateStatus: () => true });
    if (response.status >= 200 && response.status < 300 && response.data?.size > 0) return;
    throw new Error(`autodl ref image unreachable: status=${response.status}`);
}

/**
 * AutoDL ComfyUI 参考图：必须是服务端可拉的 **https 直链**。
 * 官方 input_rules 写的是 URL；提交 data:image 时常被校验成「缺少必填参数:ref_image_0」。
 * 本地 / IndexedDB 图 → 压缩 → 本站 `/api/temp-media`（优先）→ 临时图床兜底。
 *
 * ⚠️ 画布上残留的旧 https（签链 / 过期临时床 / 已删 temp-media）绝不能原样塞进 ref_image_N，
 * 否则上游报「参数 ref_image_5 URL地址不合法/不存在: status=404」。
 */
async function resolveAutodlComfyReferenceUrl(image: ReferenceImage, referenceCount = 1, signal?: AbortSignal, forceRehost = false) {
    if (!forceRehost) {
        const existing = [image.url, image.dataUrl]
            .map((value) => String(value || "").trim())
            .find((value) => isPublicHttpUrl(value) && !value.startsWith("data:") && !/^blob:/i.test(value) && !isExpiringSignedMediaUrl(value));
        if (existing) {
            try {
                await assertAutodlPublicImageReachable(existing, signal);
                return existing;
            } catch {
                // 404 / 空体 → 走下面重新托管
            }
        }
    }

    const dataUrl = await imageToDataUrl({
        ...image,
        nodeId: image.id,
        urls: image.fallbackUrls,
        storageKeys: image.storageKeys,
    });
    if (!dataUrl) throw new Error(apiText("metasoH3ImageUnreadable"));
    if (isPublicHttpUrl(dataUrl) && !dataUrl.startsWith("data:") && !isExpiringSignedMediaUrl(dataUrl)) {
        try {
            await assertAutodlPublicImageReachable(dataUrl.trim(), signal);
            return dataUrl.trim();
        } catch {
            // continue rehost
        }
    }

    let compressed = dataUrl;
    try {
        compressed = await compressReferenceDataUrl(dataUrl, referenceCount, {
            maxEdge: 1280,
            maxBytes: Math.min(650_000, Math.floor(2_200_000 / Math.max(1, referenceCount))),
        });
    } catch {
        // keep original data URL
    }
    const blob = await (await fetch(compressed)).blob();
    if (!blob.size) throw new Error(apiText("metasoH3ImageUnreadable"));
    const filename = publicImageFilename(blob);
    try {
        const hosted = await uploadSiteTempMedia(blob, filename, signal);
        const siteUrl = String(hosted.url || "").trim();
        if (/^https?:\/\//i.test(siteUrl) && hosted.storage !== "cache") {
            await assertAutodlPublicImageReachable(siteUrl, signal);
            return siteUrl;
        }
    } catch (error) {
        if (signal?.aborted || (error instanceof DOMException && error.name === "AbortError")) throw error;
    }
    try {
        const uploaded = await uploadTemporaryPublicImage(blob, filename, signal);
        await assertAutodlPublicImageReachable(uploaded, signal);
        return uploaded;
    } catch (error) {
        if (signal?.aborted || (error instanceof DOMException && error.name === "AbortError")) throw error;
        throw new Error(apiText("metasoH3PublicImageRequired"));
    }
}

async function resolveAutodlComfyAudioUrls(audios: ReferenceAudio[], signal?: AbortSignal): Promise<string[]> {
    const list = audios.slice(0, 3);
    const resolved = await Promise.all(list.map((audio) => resolveAutodlComfyAudioUrl(audio, signal)));
    return resolved.filter(Boolean);
}

async function resolveAutodlComfyAudioUrl(audio: ReferenceAudio, signal?: AbortSignal): Promise<string> {
    const candidates = [audio.url, audio.storageKey].map((value) => String(value || "").trim()).filter(Boolean);
    for (const source of candidates) {
        if (isPublicHttpUrl(source) && !/^blob:/i.test(source)) return source;
        if (source.startsWith("data:")) return source;
    }
    const source = candidates[0];
    if (!source) return "";
    try {
        const response = await axios.get<Blob>(proxyApiUrl(source), { responseType: "blob", signal });
        const blob = response.data.type.startsWith("audio/") ? response.data : new Blob([response.data], { type: audio.type || "audio/mpeg" });
        return await blobToDataUrl(blob);
    } catch {
        return "";
    }
}

function blobToDataUrl(blob: Blob): Promise<string> {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ""));
        reader.onerror = () => reject(reader.error || new Error("Failed to read audio"));
        reader.readAsDataURL(blob);
    });
}

/**
 * 这次「问任务状态」失败，是「还能再试」还是「已经没救」。
 *
 * 🔴 背景（2026-11-28 用户报障「后台生成了视频，前台报错，视频窗口黑的」）：
 * 原来 `pollOpenAIVideoTask` 把**任何**异常都 `throw` 出去，一次网络抖动就终止整条生成。
 * qf 渠道（本机 quota-flow 网关，走 Tailscale Funnel 公网入口）的 15s 成片要盯轮询
 * 6–10 分钟，`funnel-guard.log` 里反复记着「能通但极慢 / TCP 没建立」——断一两拍是常态。
 * 后果是整个前台流程结束、节点没有内容（黑框），而后台 WebView 照样跑完并把文件落盘，
 * 前端**从头到尾没拿到那条 URL**（所以网关 `/v1/files` 日志里 0 命中）。
 *
 * 判据（与 `isTransientRequestError` 同源）：
 *   · 401 / 403 / 404 / 400 → 立刻暴露；
 *   · **429 限流** → 回 `pending` 继续等（任务多半已在跑，只是查询被 Key 挡了）；
 *   · 5xx / 超时 / 连接被重置 / 无响应 → 「这轮没问到」，回 `pending`；
 *   · 取消（用户主动 abort）→ 原样抛，不算抖动。
 *
 * 导出给探针（`video-poll-resilience-probe`）钉这套判据。
 */
export function isTransientVideoQueryError(error: unknown): boolean {
    // 判据本体已收口到 `@/lib/transient-request-error`：模型脚本执行层的 `poll()` 用的是
    // 同一套（`model-plugin.ts`），免得两处各写一遍再慢慢漂移。这里保留原名给探针和调用点。
    return isTransientRequestError(error);
}

/** 轮询 catch：限流 / 抖动 → `pending`；取消 → 原样抛；其它 → `null`（调用方再包装错误）。 */
function pendingIfTransientVideoQuery(error: unknown): VideoGenerationTaskState | null {
    if (axios.isCancel(error)) return null;
    if (error instanceof DOMException && error.name === "AbortError") return null;
    if (!isTransientVideoQueryError(error)) return null;
    console.warn("[video] 这一轮没问到任务状态，继续轮询：", readAxiosError(error, apiText("videoTaskQueryFailed")));
    return { status: "pending" };
}

async function pollOpenAIVideoTask(config: AiConfig, task: VideoGenerationTask, options?: RequestOptions): Promise<VideoGenerationTaskState> {
    try {
        const pollUrl = aiApiUrl(config, `/videos/${task.id}`);
        const rawResponse = (
            await axios.get<ApiVideoResponse>(pollUrl, {
                headers: aiHeaders(config),
                signal: options?.signal,
                timeout: isLocalNetworkUrl(pollUrl) ? VIDEO_POLL_TIMEOUT_LOCAL_MS : VIDEO_POLL_TIMEOUT_REMOTE_MS,
            })
        ).data;
        const video = unwrapVideoResponse(rawResponse);
        const url = videoResultUrl(video);
        if (url) return { status: "completed", result: await videoResultFromUrl(url, options, config) };
        if (video.status === "completed") {
            // `/videos/{id}/content` 是 **OpenAI 原生 video 契约**才有的一次性下载端点。
            // work-fisher / New API 系中转没有它，直链只在响应体里（上面 `videoResultUrl` 深度扫描过）。
            // 这里再失败就说明「任务完成但响应里没有可用直链」，必须给能定位的文案 ——
            // 把顶层字段和截断的原始 JSON 一起带出去，用户截图/贴回来就能知道该认哪个字段。
            try {
                const content = await axios.get<Blob>(aiApiUrl(config, `/videos/${task.id}/content`), {
                    headers: aiHeaders(config),
                    responseType: "blob",
                    signal: options?.signal,
                    timeout: VIDEO_POLL_TIMEOUT_REMOTE_MS,
                });
                await assertVideoBlob(content.data);
                return { status: "completed", result: { blob: content.data } };
            } catch (contentError) {
                if (axios.isCancel(contentError) || options?.signal?.aborted) throw contentError;
                const detail = describeVideoPayload(rawResponse);
                // 也不只是「报错」：完整响应留在控制台，方便下次直接照着补字段。
                console.warn("[video] 任务已完成但没有解析出视频直链，原始响应如下（把这行内容贴给开发者即可定位）", rawResponse);
                throw new Error(`${apiText("videoResultMissing")}\n响应字段：${detail.keys.join(", ") || "（空）"}\n原始：${detail.raw}`);
            }
        }
        if (video.status === "failed" || video.status === "cancelled") return { status: "failed", error: readApiErrorMessage(video.error?.message) || apiText("videoGenerationFailed") };
        return { status: "pending" };
    } catch (error) {
        if (axios.isCancel(error) || options?.signal?.aborted) throw error;
        /**
         * 🔴 抖动 / 429 限流不算失败：回 `pending`，让外层按 2.5s 继续问（总预算仍由
         * `VIDEO_POLL_MAX_WAIT_MS` 兜住）。这里若直接抛，后台已经跑完 / 仍在跑的成片就永远
         * 到不了前台 —— 用户看到「API调用频率超过当前密钥限制 + 黑框」。
         */
        const pending = pendingIfTransientVideoQuery(error);
        if (pending) return pending;
        throw new Error(readAxiosError(error, apiText("videoTaskQueryFailed")));
    }
}

/**
 * 取视频字节的候选 URL 顺序。
 * 若 proxyMediaUrl(seed) 判定该直链必须走同源代理（如 haoji.io/dl/*.mp4、无 ACAO 的 COS/TOS），
 * 就把代理排到裸直连之前：先试裸直连会稳定撞 CORS 红字再重试，既慢又吓人；代理跳带 ACAO
 * 且实测能拿到完整字节，应作为第一候选，裸直连只留作代理失败后的兜底。
 */
export function buildVideoFetchTargets(seeds: readonly string[]): string[] {
    return [...new Set(seeds.flatMap((seed) => {
        const proxied = proxyMediaUrl(seed);
        const alternates = [forceProxyMediaUrl(seed), forceProxyApiUrl(seed)].filter(Boolean);
        return proxied !== seed ? [proxied, ...alternates, seed] : [seed, ...alternates];
    }))];
}

async function videoResultFromUrl(url: string, options?: RequestOptions, config?: AiConfig): Promise<VideoGenerationResult> {
    const direct = String(url || "").trim();
    /**
     * 🔴 上游回报的是「它自己眼里的本机地址」时（quota-flow `127.0.0.1:17800/v1/files/x.mp4`），
     * 先在**解析阶段**换成渠道公开地址：`https://<channel-base>/v1/files/x.mp4`。
     *
     * 为什么必须在这里改而不是到播放时再兜：节点 `metadata.content` 一旦存成 `127.0.0.1`，
     * 这条成片就永远只对「网关那台机器的这个进程」有效 —— 刷新、换设备、网关重启之后全是
     * `ERR_CONNECTION_REFUSED`，而字节其实一直躺在能公网取到的位置（用户 2026-11-25 第 05 条）。
     */
    const portable = config ? rewriteLocalMediaUrl(direct, config.baseUrl) : direct;
    if (!/^https?:\/\//i.test(direct)) return { url: direct, mimeType: "video/mp4" };
    /**
     * 🔴 本机地址必须再补一跳**内置网关映射**（2026-11-28 第四次报障的延长线）。
     *
     * 上一段的 `rewriteLocalMediaUrl(direct, config.baseUrl)` 对 qf 是**空转**：那个渠道的
     * `baseUrl` 本身就是 `http://127.0.0.1:17800`，函数遇到「base 也是本机」直接放弃，
     * 于是 `portable === direct`（还是 loopback）。后果是这里只试得到 loopback 一条：
     * 浏览器没授权 LNA 就打不通 → 拿不到字节 → 节点 `content` 存成 loopback 且**没有 storageKey**
     * → 以后每次下载都得重新走网络（这就是「下载慢」一直复发的隐性原因）。
     *
     * 补上 `publicBaseForLocalGateway()`（唯一映射来源，`127.0.0.1:17800` → Funnel），
     * 就能经公网入口把字节取回来存进 IndexedDB，之后下载/预览都是本地副本、零网络。
     */
    const gatewayBase = isLocalNetworkUrl(direct) ? publicBaseForLocalGateway(direct) : "";
    const gatewayPublic = gatewayBase ? rewriteLocalMediaUrl(direct, gatewayBase) : "";
    // Result buckets often omit Access-Control-Allow-Origin (Tencent COS / ByteDance TOS), so the
    // direct XHR is blocked by CORS even though the file itself is fine. A remote-URL fallback
    // keeps playback working, but then nothing lands in IndexedDB: no thumbnail, no export, and
    // the node breaks once the signed URL expires. Retry through the same-origin media proxy
    // (which sets ACAO) so we still get a real blob — same ladder as image-storage/save-blob.
    /**
     * 取字节的候选顺序（本机地址专属的两条硬约束）：
     *   ① **确认能直连才打 loopback** —— 没授权时那条请求在 Chrome 里是静默挂起，
     *      会把整条生成结果卡在这里，比慢更糟；`canUseLocalNetworkDirectly()` 已经
     *      把「权限 API + 真实探测」两层证据算过了。
     *   ② loopback 与公开入口都要有**短超时** —— 生成链路不能因为一条取不到的死地址
     *      就一直等（同一个 origin 已经有 183 MB/s vs 264 KB/s 的量级差，选错一条就是几十秒）。
     */
    const remoteSeeds = [...new Set([portable, gatewayPublic].filter((item) => item && !isLocalNetworkUrl(item)))];
    const seeds: string[] = [];
    if (!isLocalNetworkUrl(direct) || canUseLocalNetworkDirectly(direct)) seeds.push(direct);
    for (const item of remoteSeeds) if (!seeds.includes(item)) seeds.push(item);
    // 什么候选都没剩（本机地址又没授权、也映射不出公开入口）→ 只能原样试一次。
    if (!seeds.length) seeds.push(direct);
    const targets = buildVideoFetchTargets(seeds);
    // 🔴 `/videos/{id}/content`（灰苗 / scenora / 星桥 / coze.mqnuo.com New API 等）是**鉴权取片口**：
    // 必须带「创建任务那把 Key」才能拿到 MP4，否则只回约 124 字节 JSON（New API 文档 §5.3/§7）→
    // 落库成「裸 URL + 空 storageKey」→ 播放 <video> 直连 401 → code 4。
    // 计费模式（普通用户）config.apiKey 为空、由服务端按 X-Nww-Job 复用任务钉住的那把 Key，
    // 所以这里**不能只认 config.apiKey**，有 billingJobId 也必须带 aiHeaders(config) 走代理取片。
    const isAuthContentPath = /\/videos\/[^/?#]+\/content(?:\?|#|$)/i.test(direct);
    const authContent =
        Boolean(config) &&
        isAuthContentPath &&
        (Boolean(config?.apiKey?.trim()) || Boolean(config?.billingJobId?.trim()));
    for (const target of targets) {
        try {
            const localTarget = isLocalNetworkUrl(target);
            // 代理跳带 X-Nww-Job / X-Nww-Channel（apiKey 为空时服务端据此复用任务钉住的 Key）；
            // 裸直连只带真实 Bearer，绝不塞自定义头凭空触发 CORS 预检。
            const headers =
                authContent && config
                    ? isProxiedApiUrl(target)
                        ? aiHeaders(config)
                        : config.apiKey.trim()
                          ? { Authorization: `Bearer ${config.apiKey}` }
                          : undefined
                    : undefined;
            const response = await axios.get<Blob>(target, {
                ...(headers ? { headers } : {}),
                responseType: "blob",
                signal: options?.signal,
                // 本机直连要么 10 ms 回来，要么永远不会回来；给 15 s 上限把决定权交给下一条。
                timeout: localTarget ? 15_000 : 120_000,
            });
            await assertVideoBlob(response.data);
            return { blob: response.data };
        } catch (error) {
            if (axios.isCancel(error) || options?.signal?.aborted) throw error;
        }
    }
    // 取不到字节时**保留可移植的那条**（公开地址），绝不再把 `127.0.0.1` 写进节点。
    // 顺序：渠道公开地址 → 内置网关公网入口 → 本来就非本机的原地址 → 原样
    // （只有「这个端口根本没有公网入口」时才会落到 loopback）。
    const stored =
        remoteSeeds[0] ||
        (portable && !isLocalNetworkUrl(portable) ? portable : "") ||
        (!isLocalNetworkUrl(direct) ? direct : "") ||
        direct;
    return { url: stored, mimeType: "video/mp4" };
}

function assertVideoConfig(config: AiConfig, model: string) {
    if (!model) throw new Error(apiText("videoModelRequired"));
    if (!config.baseUrl.trim()) throw new Error(apiText("baseUrlRequired"));
    if (!config.apiKey.trim() && !usesBillingVideoCredentials(config)) throw new Error(apiText("apiKeyRequired"));
    if (config.apiFormat === "gemini") throw new Error(apiText("geminiVideoUnsupported"));
}

function normalizeVideoSeconds(value: string, config?: AiConfig) {
    // 提交前已经 assert；这里只把合法秒数收成整数字符串，不再把越界值静默夹进区间。
    const seconds = Math.floor(Number(value));
    if (config) {
        const spec = readManualVideoDurationSpec(config);
        if (videoDurationSpecHasBounds(spec) && !videoSecondsInSpec(seconds, spec)) {
            throw new Error(videoDurationRangeMessage(spec));
        }
    }
    if (Number.isFinite(seconds) && seconds > 0) return String(seconds);
    return "6";
}

/** Seedance Mini T2V accepts duration 4–15 only. */
function normalizeSeedanceSeconds(value: string) {
    const seconds = Math.floor(Number(value) || 5);
    return String(Math.max(4, Math.min(15, seconds)));
}

function isSeedanceVideoModel(model: string) {
    const value = modelOptionName(model).toLowerCase();
    return /seedance|doubao-seedance/.test(value);
}

function normalizeVideoSize(value: string) {
    if (value === "auto" || value === "adaptive") return null;
    const size = value || "1280x720";
    if (/^\d+x\d+$/i.test(size)) return size;
    if (/^\d+(?:\.\d+)?\s*[:/]\s*\d+(?:\.\d+)?$/.test(size)) {
        const ratio = normalizeVideoRatio(size);
        return ["9:16", "3:4"].includes(ratio) ? "720x1280" : ratio === "1:1" ? "1024x1024" : "1280x720";
    }
    return ["9:16", "2:3", "3:4"].includes(size) ? "720x1280" : "1280x720";
}

function normalizeVideoResolution(value: string) {
    if (value === "low" || value === "480") return "480p";
    if (value === "auto" || value === "high" || value === "medium" || value === "720") return "720p";
    // Mini does not support 1080p / 4k — clamp upward qualities down to 720p for Seedance callers.
    const resolution = value.replace(/p$/i, "") || "720";
    const numeric = Number(resolution);
    if (Number.isFinite(numeric) && numeric > 720) return "720p";
    return `${resolution}p`;
}

/**
 * Map UI size (WxH / ratio / auto) to Seedance-compatible ratio enums.
 * Prefer fixed ratios: some T2V relays reject `adaptive` even though docs list it.
 */
export function normalizeVideoRatio(value: string) {
    const raw = (value || "").trim();
    if (!raw || raw === "auto" || raw === "adaptive") return "16:9";
    const allowed = new Set(["21:9", "16:9", "4:3", "1:1", "3:4", "9:16"]);
    if (allowed.has(raw)) return raw;
    if (raw === "adaptive") return "16:9";

    const ratioMatch = raw.match(/^(\d+(?:\.\d+)?)\s*[:/]\s*(\d+(?:\.\d+)?)$/);
    if (ratioMatch) {
        const width = Number(ratioMatch[1]);
        const height = Number(ratioMatch[2]);
        if (width > 0 && height > 0) return nearestVideoRatio(width / height);
    }

    const sizeMatch = raw.match(/^(\d+)\s*[xX×]\s*(\d+)$/);
    if (sizeMatch) {
        const width = Number(sizeMatch[1]);
        const height = Number(sizeMatch[2]);
        if (width > 0 && height > 0) return nearestVideoRatio(width / height);
    }

    return "16:9";
}

const VIDEO_RATIO_PRESETS = [
    { label: "21:9", value: 21 / 9 },
    { label: "16:9", value: 16 / 9 },
    { label: "4:3", value: 4 / 3 },
    { label: "1:1", value: 1 },
    { label: "3:4", value: 3 / 4 },
    { label: "9:16", value: 9 / 16 },
] as const;

function nearestVideoRatio(ratio: number) {
    let best: (typeof VIDEO_RATIO_PRESETS)[number] = VIDEO_RATIO_PRESETS[1];
    let bestDistance = Number.POSITIVE_INFINITY;
    for (const preset of VIDEO_RATIO_PRESETS) {
        const distance = Math.abs(Math.log(ratio) - Math.log(preset.value));
        if (distance < bestDistance) {
            bestDistance = distance;
            best = preset;
        }
    }
    return best.label;
}

function unwrapVideoResponse(payload: ApiVideoResponse) {
    return unwrapEnvelope(payload, apiText("noVideoTask"));
}

function unwrapEnvelope<T>(payload: ApiEnvelope<T>, emptyMessage: string): T {
    if (!payload) throw new Error(emptyMessage);
    if (typeof payload === "object" && "code" in payload && payload.code !== undefined) {
        const ok = payload.code === 0 || payload.code === "0" || payload.code === 200 || payload.code === "200" || payload.code === "success" || payload.code === "ok";
        if (!ok) throw new Error(readApiErrorMessage(payload) || apiText("requestFailed"));
        if (!payload.data) throw new Error(emptyMessage);
        return payload.data;
    }
    return payload as T;
}

/**
 * 从查询响应里挑出视频直链。**顺序有讲究**，也**不能只看顶层那几个字段**。
 *
 * 🔴 踩过两次：
 *   1. work-fisher 完成后直链在 `metadata.url`，早期不认 → `pollOpenAIVideoTask` 以为
 *      「completed 但没 URL」，转去 GET `/videos/{id}/content`（OpenAI 原生 video 才有的端点，
 *      work-fisher 没有）→ 面板报 500，而**后台视频其实早就好了**。
 *   2. 只补 `metadata.url` 仍然不够：`rh-ai-aifisher-*` 这类工作流模型回来的是
 *      `output/outputs[0]/files[0].url`、甚至是字符串里套 JSON。逐字段猜永远猜不完。
 *
 * 所以：先走「已知字段」的快速路径（顺序固定、语义明确），再退到**深度扫描**——
 * 把整个响应（含数组、含字符串里的 JSON）走一遍，按「像不像成片直链」打分取最高：
 *   100 = 带 .mp4/.mov/.webm/.m3u8 后缀
 *    70 = 路径里有 /video /output /result /download 这类段
 *    60 = 已知媒体 CDN（腾讯 COS / 阿里 OSS / 火山 TOS / CloudFront / work-fisher 自己）
 *    10 = 其它 http(s) 链接（最后兜底，宁可给个可疑链接也别报错）
 * 缩略图/封面/参考图（jpg/png…、thumb/cover/image/input 这些键）一律不算。
 */
const MEDIA_KEY_SKIP = /(thumb|cover|poster|preview|placeholder|avatar|icon|logo|image|img|photo|frame|audio|music|voice|prompt|negative|input|source|ref)/i;
/** 名字就像「成片地址」的键，同分时优先（`output` 压过 `trace` 这种审计字段）。 */
const MEDIA_KEY_BONUS = /^(video|video_url|videourl|url|output|outputs|file|files|result|results|download|download_url|downloadurl|play_url|source_url)$/i;
const MEDIA_INPUT_SUBTREE = /^(inputs?|images?|references?|reference_images?|input_reference|ref_images?|prompt|negative_prompt|audios?|audios?)$/i;
const MEDIA_IMAGE_EXT = /\.(jpe?g|png|webp|gif|bmp|avif|heic|svg)(\?|#|$)/i;

type VideoUrlCandidate = { url: string; key: string; score: number };

function scoreVideoUrl(raw: unknown, key: string): number {
    if (typeof raw !== "string") return 0;
    const url = raw.trim();
    if (!/^https?:\/\//i.test(url)) return 0;
    if (MEDIA_IMAGE_EXT.test(url)) return 0;
    if (key && MEDIA_KEY_SKIP.test(key) && !/video/i.test(key)) return 0;
    const bonus = key && MEDIA_KEY_BONUS.test(key) ? 5 : 0;
    if (/\.(mp4|m4v|mov|webm|mkv|m3u8)(\?|#|$)/i.test(url)) return 100 + bonus;
    let parsed: URL | null = null;
    try {
        parsed = new URL(url);
    } catch {
        parsed = null;
    }
    const path = parsed?.pathname || "";
    if (/(^|\/)(video|videos|output|outputs|result|results|download|media|play)(\/|$)/i.test(path)) return 70 + bonus;
    if (parsed && /(myqcloud\.com|aliyuncs\.com|\.tos-|tos-|volces\.com|cloudfront\.net|work-fisher\.com|runninghub\.)/i.test(parsed.hostname)) return 60 + bonus;
    return 10 + bonus;
}

function collectVideoUrlCandidates(value: unknown, key: string, depth: number, out: VideoUrlCandidate[]) {
    if (value == null || depth > 7 || out.length > 400) return;
    if (typeof value === "string") {
        const text = value.trim();
        // 有些中转把结果再包一层 JSON 字符串。
        if ((text.startsWith("{") || text.startsWith("[")) && text.length < 40000) {
            try {
                collectVideoUrlCandidates(JSON.parse(text), key, depth + 1, out);
                return;
            } catch {
                // 不是 JSON，按普通字符串处理
            }
        }
        const score = scoreVideoUrl(text, key);
        if (score) out.push({ url: text, key, score });
        return;
    }
    if (Array.isArray(value)) {
        for (const item of value) collectVideoUrlCandidates(item, key, depth + 1, out);
        return;
    }
    if (typeof value !== "object") return;
    for (const [childKey, childValue] of Object.entries(value as Record<string, unknown>)) {
        // 参考素材（输入图/参考视频）不是成片，整棵子树跳过。
        if (MEDIA_INPUT_SUBTREE.test(childKey) && typeof childValue !== "string") continue;
        collectVideoUrlCandidates(childValue, childKey, depth + 1, out);
    }
}

export function videoResultUrl(payload: VideoResponse) {
    const candidates = [
        payload.video_url,
        payload.result_url,
        payload.url,
        // aicost / new-api 超分（火山画质增强）完成态给的是这两个字段。
        (payload as VideoResponse & { content_url?: string }).content_url,
        (payload as VideoResponse & { download_url?: string }).download_url,
        payload.content?.video_url,
        payload.content?.url,
        payload.metadata?.url,
        payload.metadata?.video_url,
        payload.task?.content?.url,
    ];
    const direct = candidates.find((url) => typeof url === "string" && url.trim() && (isPublicMediaUrl(url) || /\.(mp4|mov|webm)(\?|#|$)/i.test(url)));
    if (direct) return direct;
    const deep: VideoUrlCandidate[] = [];
    collectVideoUrlCandidates(payload, "", 0, deep);
    if (!deep.length) return undefined;
    deep.sort((a, b) => b.score - a.score);
    return deep[0].url;
}

/** 「完成但没直链」时用来定位问题：顶层字段 + 截断的原始 JSON。 */
function describeVideoPayload(payload: unknown) {
    const source = payload && typeof payload === "object" ? (payload as Record<string, unknown>) : null;
    const keys = source ? Object.keys(source).slice(0, 30) : [];
    let raw = "";
    try {
        raw = JSON.stringify(payload) || "";
    } catch {
        raw = String(payload ?? "");
    }
    return { keys, raw: raw.length > 900 ? `${raw.slice(0, 900)}…` : raw };
}

function readApiErrorMessage(value: unknown): string {
    if (!value) return "";
    if (typeof value === "string") {
        try {
            const parsed = JSON.parse(value);
            const inner = readApiErrorMessage(parsed) || value;
            if (inner === value && typeof parsed === "object" && Object.keys(parsed).length === 0) return "";
            return inner;
        } catch {
            // 🔴 只把「真正的 HTML 文档/标签」当 HTML 错误页；`<empty>` / `<nil>` / `<none>` 这类
            // 服务端占位符是纯文本错误原文（如 new-api 的 `unsupported model for this channel: <empty>`），
            // 旧正则 `/<[a-z][\s\S]*>/i` 会把它们误判成 HTML，把真实报错盖成「HTML 错误页面」。
            if (/<!doctype\s+html|<\/?(?:html|head|body|title|div|span|p|br|h[1-6]|table|tr|td|ul|li|pre|code|meta|link|style|script|form|input|button|section|main|header|footer|nav|article|aside|img|a|strong|em|b|i|hr)\b/i.test(value)) return apiText("htmlError", { preview: `${value.slice(0, 80)}...` });
            return value;
        }
    }
    if (typeof value !== "object") return "";
    const payload = value as { msg?: unknown; message?: unknown; error?: unknown; detail?: unknown };
    // error may be a string or an object containing a message.
    const errorMsg =
        typeof payload.error === "string"
            ? payload.error
            : (payload.error as { message?: unknown })?.message;
    return (
        readApiErrorMessage(payload.msg) ||
        readApiErrorMessage(payload.message) ||
        readApiErrorMessage(errorMsg) ||
        readApiErrorMessage(payload.detail) ||
        ""
    );
}

function readAxiosError(error: unknown, fallback: string) {
    if (axios.isCancel(error)) return apiText("requestCanceled");
    if (axios.isAxiosError<{ error?: { message?: string }; msg?: string; message?: string; code?: number | string }>(error)) {
        if (!error.response) {
            const url = typeof error.config?.url === "string" ? error.config.url : "";
            const hint = url ? `\n${url}` : "";
            // axios 客户端超时（如 timeout of 120000ms exceeded）——别把原文甩给用户。
            if (error.code === "ECONNABORTED" || error.code === "ETIMEDOUT" || /timeout of \d+ms exceeded/i.test(String(error.message || ""))) {
                if (/runninghub\.ai/i.test(url)) return `${apiText("runningHubAiUnreachable")}${hint}`;
                if (/runninghub\.cn/i.test(url) && /\/upload/i.test(url)) return `${apiText("runningHubUploadTimeout")}${hint}`;
                if (/runninghub\.cn/i.test(url)) return `${apiText("runningHubSubmitTimeout")}${hint}`;
                return `${apiText("videoTaskTimedOut")}${hint}`;
            }
            // Pages proxy 502 / net::ERR_FAILED without ACAO used to surface as a fake CORS failure.
            // 灰苗成片经 `/api/proxy?target=…huimiaovip…/content` 被边缘掐断时也走这里，别再提示
            // 「请走 /api/temp-media」（那是参考图托管口，跟取成片无关）。
            if (isProxiedApiUrl(url) || /huimiaovip\.com/i.test(url)) {
                if (/runninghub\.ai/i.test(url)) return `${apiText("runningHubAiUnreachable")}${hint}`;
                return `${apiText("proxyUnreachable")}${hint}`;
            }
            if (isKnownDirectCorsUrl(url) && isTransportFailure(error)) {
                if (/runninghub\.ai/i.test(url)) return `${apiText("runningHubAiUnreachable")}${hint}`;
                // Only a ts.net tunnel deserves the Tailscale/Funnel checklist — an ordinary relay
                // (aicost.me, autodl.art …) failing this way is the provider's edge, not a tunnel.
                return `${apiText(isTunnelCorsUrl(url) ? "directHostUnreachable" : "directHostUnreachableApi")}${hint}`;
            }
            // A reset/protocol failure is not "blocked by CORS" — the request went out and the
            // connection died mid-flight (HTTP/2 RST_STREAM, TLS teardown, proxy kill).
            if (/ERR_(HTTP2|HTTP3|QUIC|CONNECTION_RESET|CONNECTION_CLOSED|EMPTY_RESPONSE|INCOMPLETE_CHUNKED)/i.test(String(error.code || ""))) {
                if (/runninghub\.ai/i.test(url)) return `${apiText("runningHubAiUnreachable")}${hint}`;
                return `${apiText("endpointReset")}${hint}`;
            }
            return error.code === "ERR_NETWORK" ? `${apiText("corsRequired")}${hint}` : `${apiText("networkFailed")}${hint}`;
        }
        const responseData = error.response?.data;
        const status = error.response?.status;
        // Cloudflare edge page instead of an API answer → the provider's own origin is broken.
        const edge = clarifyVideoEdgeError(status, responseData);
        if (edge) return edge;
        // 402 = 渠道没钱 / 没开通这个模型（聚算 Hub 的 minimax-h3 就常返 402）。必须**在读正文之前**拦下：
        // 中转站常把它包成 `{error:{message:"Payment required"}}` 甚至一段 nginx HTML，照抄正文只会让人
        // 去改 Base URL / Key，永远改不好。与 `image.ts:readStatusError` 同口径。
        // 多 Key 全挂时把「N 把 Key 全部被拒（402×11、401×1）」接在后面 —— 让用户直接看到每把 key 的下场，
        // 而不是怀疑画布没换 Key（2026-11-22 用户报障「挂了 10 多把 Key 还总报错」）。
        if (status === 402) return appendJusuanhubKeyFailoverSummary(error, apiText("paymentRequired"));
        // 🔴 422/401/403 的**真实原因只写在 body 里**（2026-11-22 排障）：聚算门户靠 body 的
        // `error.code` + `details.constraint` 翻人类文案 —— moderation_blocked（内容审核未通过）、
        // unsupported_combination（取值/组合不在开放范围）、media_overflow_invalid（overflow 参数有误）、
        // invalid_source_url（素材链接取不到）等。此前只看状态码换 Key，原因全丢：
        // 用户只看到「一片 422」，完全不知道该改提示词、改素材还是关 overflow。
        const requestUrl = typeof error.config?.url === "string" ? error.config.url : "";
        if (jusuanhubMediaRequestUrl(requestUrl)) {
            const upstream = describeJusuanhubUpstreamError(error);
            if (upstream) return `${appendJusuanhubKeyFailoverSummary(error, statusMessage(status, fallback))}；${upstream}`;
        }
        // 504 要分清是谁超时：body 以 `proxy error:` 开头 = 站点代理自己（290s）等到超时，改直连 / 本机跑有用；
        // 其余 = 上游网关自己 504（他们 nginx 等不到后端模型服务），改直连也一样，只能等或换渠道。
        if (status === 504 && !isProxyErrorBody(responseData)) return apiText("upstreamGatewayTimeout");
        return readApiErrorMessage(responseData) || statusMessage(status, fallback);
    }
    if (error instanceof DOMException && error.name === "AbortError") return apiText("requestCanceled");
    return error instanceof Error ? readApiErrorMessage(error.message) || readNetworkMessage(error.message) || error.message : fallback;
}

/**
 * Relays answer with a Cloudflare error page (HTML) when their *own* origin is broken: 530 with
 * "1016 Origin DNS error" means Cloudflare cannot resolve the API host at all, 52x means the origin
 * is down/overloaded. Say that plainly — it is a provider outage, not a canvas setting.
 */
/**
 * 我们自己的 `/api/proxy` 超时时返回的正文形如
 * `proxy error: upstream timed out after 290s。站点代理没能连上接口服务器…`。
 * 用它把「代理自己超时」和「上游网关自己吐 504」分开 —— 这两件事的下一步动作完全相反：
 * 前者改直连 / 本机跑有用，后者改了也没用（是服务商自己的 nginx 等不到模型服务）。
 */
function isProxyErrorBody(data: unknown) {
    const text = typeof data === "string" ? data : "";
    return /^proxy error:/i.test(text.trim());
}

/** 这条请求是不是打向聚算 Hub（`*.jusuanhub.com`）—— 422 原因透传只对它开启。 */
function jusuanhubMediaRequestUrl(url: string): boolean {
    return /jusuanhub\.com/i.test(url);
}

function clarifyVideoEdgeError(status: number | undefined, data: unknown) {
    const text = typeof data === "string" ? data : "";
    if (!text || !/cloudflare/i.test(text)) return "";
    const errorCode = text.match(/errorCode["'\s:=]+(\d{3,4})/i)?.[1] || "";
    if (errorCode === "1016" || /Origin DNS error/i.test(text)) return apiText("originDnsError");
    const code = Number(errorCode) || Number(status) || 0;
    if (code >= 520 && code <= 530) return apiText("originOverloaded", { status: String(code) });
    return apiText("originOverloaded", { status: "5xx" });
}

function readNetworkMessage(message: string) {
    if (/upstream timed out|aborted due to timeout|TimeoutError|proxy error:.*timed out/i.test(message)) {
        return apiText("proxyTimedOut");
    }
    return /failed to fetch|network error|load failed|net::err_/i.test(message) ? apiText("networkFailed") : null;
}

function statusMessage(status: number | undefined, fallback: string) {
    if (status === 400) return `${fallback}（400）`;
    if (status === 401 || status === 403) return apiText("authenticationFailed");
    if (status === 402) return apiText("paymentRequired");
    if (status === 413) return apiText("payloadTooLarge");
    if (status === 429) return apiText("rateLimited");
    if (status === 503) return apiText("videoServiceBusy");
    if (status === 502) return apiText("badGateway");
    if (status === 504) return apiText("proxyTimedOut");
    return status ? `${fallback}（${status}）` : fallback;
}

async function assertVideoBlob(blob: Blob) {
    if (!blob.type.includes("json")) return;
    let payload: { code?: number; msg?: string; error?: { message?: string } };
    try {
        payload = JSON.parse(await blob.text()) as { code?: number; msg?: string; error?: { message?: string } };
    } catch {
        return;
    }
    if (typeof payload.code === "number" && payload.code !== 0) throw new Error(readApiErrorMessage(payload) || apiText("videoDownloadFailed"));
    if (payload.error?.message) throw new Error(readApiErrorMessage(payload.error.message) || payload.error.message);
}

function isPublicMediaUrl(value: string) {
    return /^https?:\/\//i.test(value || "");
}

function delay(ms: number, signal?: AbortSignal) {
    return new Promise<void>((resolve, reject) => {
        if (signal?.aborted) {
            reject(new DOMException("Aborted", "AbortError"));
            return;
        }
        const timer = setTimeout(resolve, ms);
        signal?.addEventListener(
            "abort",
            () => {
                clearTimeout(timer);
                reject(new DOMException("Aborted", "AbortError"));
            },
            { once: true },
        );
    });
}
