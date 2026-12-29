/**
 * Haoji（`haoji.io`）视频协议层。
 *
 * 文档：https://haoji.io/docs/api/（示例里的 `https://api.example.com` 是占位，真实接入域名是 haoji.io）。
 *
 *   提交  POST /v1/videos   JSON，未声明字段一律拒绝（images / watermark / seed 等）
 *   查询  GET  /v1/videos/{id}
 *   下载  GET  /v1/videos/{id}/content   默认 307；`?proxy=1` 直出视频
 *
 * 参考素材必须走 `reference_images: [{ image_url }]` 这种对象数组，不能走通用
 * `images[]` / multipart `input_reference`。首尾帧与参考素材不能混用；画布连线素材按参考模式提交。
 *
 * 这里只放纯逻辑（主机 / 规格 / 请求体），不碰 axios，方便探针直接断言。
 */

export type HaojiCatalogVideoSpec = {
    submitModel: string;
    durationMin: number;
    durationMax: number;
    durationFallback: number;
    ratios: string[];
    resolutions: string[];
    maxImages: number;
    maxVideos: number;
    maxAudios: number;
    maxTotalRefs: number;
    maxPromptChars: number;
    /** 提示词超过该长度后，参考图上限收到 `maxImagesWhenLongPrompt`。0 = 不启用。 */
    longPromptChars: number;
    maxImagesWhenLongPrompt: number;
    allowAudioOnly: boolean;
};

const HAOJI_RATIOS = ["16:9", "9:16", "4:3", "3:4", "1:1", "21:9"];
const HAOJI_RESOLUTIONS = ["480p", "720p", "1080p"];

const HAOJI_SPEC_HAPPYWAN: HaojiCatalogVideoSpec = {
    submitModel: "happywan",
    durationMin: 4,
    durationMax: 45,
    durationFallback: 5,
    ratios: [...HAOJI_RATIOS],
    resolutions: [...HAOJI_RESOLUTIONS],
    maxImages: 50,
    maxVideos: 10,
    maxAudios: 10,
    maxTotalRefs: 70,
    maxPromptChars: 15000,
    longPromptChars: 5000,
    maxImagesWhenLongPrompt: 45,
    allowAudioOnly: false,
};

const HAOJI_SPEC_HAPPYWAN_SECONDS: HaojiCatalogVideoSpec = {
    ...HAOJI_SPEC_HAPPYWAN,
    submitModel: "happywan-seconds",
};

const HAOJI_SPEC_SEEDANCE_25: HaojiCatalogVideoSpec = {
    submitModel: "seedance-2.5",
    durationMin: 4,
    durationMax: 30,
    durationFallback: 5,
    ratios: [...HAOJI_RATIOS],
    resolutions: [...HAOJI_RESOLUTIONS],
    maxImages: 30,
    maxVideos: 10,
    maxAudios: 10,
    maxTotalRefs: 50,
    maxPromptChars: 10000,
    longPromptChars: 0,
    maxImagesWhenLongPrompt: 30,
    allowAudioOnly: true,
};

/** 用户本次只要求 480P / 720P / 1080P；文档里的 2K 不进面板。 */
const HAOJI_SPEC_PIXVERSE_V7: HaojiCatalogVideoSpec = {
    submitModel: "pixverse-v7",
    durationMin: 4,
    durationMax: 60,
    durationFallback: 5,
    ratios: [...HAOJI_RATIOS],
    resolutions: [...HAOJI_RESOLUTIONS],
    maxImages: 30,
    maxVideos: 5,
    maxAudios: 5,
    maxTotalRefs: 40,
    maxPromptChars: 10000,
    longPromptChars: 0,
    maxImagesWhenLongPrompt: 30,
    allowAudioOnly: true,
};

/** `muse2`（muse 分组按秒特惠）：仅 720P、6 种固定画幅、最多 16 图 / 3 视频、不支持独立参考音频。 */
const HAOJI_SPEC_MUSE2: HaojiCatalogVideoSpec = {
    submitModel: "muse2",
    durationMin: 4,
    durationMax: 30,
    durationFallback: 10,
    ratios: [...HAOJI_RATIOS],
    resolutions: ["720p"],
    maxImages: 16,
    maxVideos: 3,
    maxAudios: 0,
    maxTotalRefs: 19,
    maxPromptChars: 8000,
    longPromptChars: 0,
    maxImagesWhenLongPrompt: 16,
    allowAudioOnly: false,
};

const HAOJI_CATALOG_VIDEO_SPECS: Record<string, HaojiCatalogVideoSpec> = {
    happywan: HAOJI_SPEC_HAPPYWAN,
    "happywan-seconds": HAOJI_SPEC_HAPPYWAN_SECONDS,
    "seedance-2.5": HAOJI_SPEC_SEEDANCE_25,
    "pixverse-v7": HAOJI_SPEC_PIXVERSE_V7,
    muse2: HAOJI_SPEC_MUSE2,
};

function haojiHostname(baseUrl: string) {
    const raw = String(baseUrl || "").trim();
    if (!raw) return "";
    try {
        return new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`).hostname.toLowerCase();
    } catch {
        return "";
    }
}

/** `https://haoji.io`、`https://haoji.io/v1`、`www.haoji.io` 都算。 */
export function isHaojiVideoHost(baseUrl: string) {
    const hostname = haojiHostname(baseUrl);
    return hostname === "haoji.io" || hostname.endsWith(".haoji.io");
}

export function haojiModelId(model: string) {
    const raw = String(model || "").trim();
    const sep = raw.lastIndexOf("::");
    return (sep >= 0 ? raw.slice(sep + 2) : raw).trim();
}

/** 只在 Haoji 出现、不会和其他渠道撞名的型号。 */
export function isHaojiUniqueModelName(model: string) {
    const name = haojiModelId(model).toLowerCase();
    return name === "happywan" || name === "happywan-seconds" || name === "pixverse-v7" || name === "muse2";
}

export function haojiCatalogVideoSpec(model: string): HaojiCatalogVideoSpec | null {
    const name = haojiModelId(model);
    return HAOJI_CATALOG_VIDEO_SPECS[name] || HAOJI_CATALOG_VIDEO_SPECS[name.toLowerCase()] || null;
}

export function isHaojiCatalogVideoModel(model: string) {
    return Boolean(haojiCatalogVideoSpec(model));
}

/**
 * Haoji 主机上的目录模型走专用契约。
 * `happywan` / `happywan-seconds` / `pixverse-v7` / `muse2` 名字不会撞车，换自定义接入域名时也按 Haoji 发。
 * `seedance-2.5` 在映流等渠道已有另一套规格，必须带 Haoji 主机才走这里。
 */
export function shouldUseHaojiVideoAdapter(baseUrl: string, model: string) {
    if (!isHaojiCatalogVideoModel(model)) return false;
    if (isHaojiVideoHost(baseUrl)) return true;
    return isHaojiUniqueModelName(model);
}

export function haojiCatalogDurationValue(model: string, seconds: string) {
    const spec = haojiCatalogVideoSpec(model);
    if (!spec) return Math.max(4, Math.min(15, Math.floor(Number(seconds) || 5)));
    const raw = Math.floor(Number(seconds) || spec.durationFallback);
    return Math.max(spec.durationMin, Math.min(spec.durationMax, raw));
}

function haojiRatioFromSize(size: string) {
    const raw = String(size || "").trim();
    if (/^\d+(?:\.\d+)?\s*[:/]\s*\d+(?:\.\d+)?$/.test(raw)) return raw.replace(/\s+/g, "").replace("/", ":");
    const pixels = raw.match(/^(\d+)\s*[x×]\s*(\d+)$/i);
    if (pixels) {
        const width = Number(pixels[1]);
        const height = Number(pixels[2]);
        if (width > 0 && height > 0) {
            const ratio = width / height;
            const known: Array<[string, number]> = [
                ["16:9", 16 / 9],
                ["9:16", 9 / 16],
                ["4:3", 4 / 3],
                ["3:4", 3 / 4],
                ["1:1", 1],
                ["21:9", 21 / 9],
            ];
            return known.reduce((best, item) => (Math.abs(item[1] - ratio) < Math.abs(best[1] - ratio) ? item : best))[0];
        }
    }
    return "16:9";
}

export function haojiCatalogRatioValue(model: string, size: string) {
    const spec = haojiCatalogVideoSpec(model);
    const ratio = haojiRatioFromSize(size);
    if (!spec?.ratios.length) return ratio;
    if (spec.ratios.includes(ratio)) return ratio;
    return spec.ratios[0];
}

function normalizeHaojiResolution(quality: string) {
    const raw = String(quality || "")
        .trim()
        .toLowerCase()
        .replace(/\s+/g, "");
    if (raw === "480" || raw === "480p" || raw === "low") return "480p";
    if (raw === "1080" || raw === "1080p" || raw === "high") return "1080p";
    if (raw === "720" || raw === "720p" || raw === "medium" || raw === "auto") return "720p";
    const numbered = raw.match(/^(480|720|1080)p?$/);
    return numbered ? `${numbered[1]}p` : "";
}

export function haojiCatalogResolutionValue(model: string, quality: string) {
    const spec = haojiCatalogVideoSpec(model);
    if (!spec?.resolutions.length) return "720p";
    const wanted = normalizeHaojiResolution(quality);
    if (wanted && spec.resolutions.includes(wanted)) return wanted;
    if (spec.resolutions.includes("720p")) return "720p";
    return spec.resolutions[0];
}

export function haojiCatalogSecondOptions(model: string) {
    const spec = haojiCatalogVideoSpec(model);
    const presets = [4, 5, 6, 8, 10, 12, 15, 20, 24, 30, 35, 40, 45, 50, 55, 60];
    if (!spec) return presets.filter((value) => value <= 30);
    return presets.filter((value) => value >= spec.durationMin && value <= spec.durationMax);
}

export function haojiCatalogSecondsMax(model: string) {
    return haojiCatalogVideoSpec(model)?.durationMax || 30;
}

export function haojiMaxImagesForPrompt(spec: HaojiCatalogVideoSpec, prompt: string) {
    if (spec.longPromptChars > 0 && String(prompt || "").length > spec.longPromptChars) {
        return Math.min(spec.maxImages, spec.maxImagesWhenLongPrompt);
    }
    return spec.maxImages;
}

function cleanUrlList(values: string[]) {
    return values.map((value) => String(value || "").trim()).filter(Boolean);
}

export type HaojiVideoPayload = {
    model: string;
    prompt: string;
    seconds: number;
    resolution: string;
    aspect_ratio: string;
    reference_images?: Array<{ image_url: string }>;
    reference_videos?: Array<{ video_url: string }>;
    reference_audios?: Array<{ audio_url: string }>;
    metadata?: { client_request_id: string };
};

/**
 * 只发文档字段。清晰度 + 画幅成对提交，避免通用路径把 `size` 写成 `16:9` 或夹带 `watermark`。
 * `enable_audio` 省略（默认有声；文档不收 false）。
 */
export function buildHaojiVideoPayload(
    config: { size?: string; vquality?: string; videoSeconds?: string },
    model: string,
    prompt: string,
    images: string[] = [],
    videos: string[] = [],
    audios: string[] = [],
    clientRequestId = "",
): HaojiVideoPayload {
    const spec = haojiCatalogVideoSpec(model);
    if (!spec) {
        throw new Error(`Haoji 未登记模型：${haojiModelId(model) || "空"}`);
    }
    const promptText = String(prompt || "").trim();
    const maxImages = haojiMaxImagesForPrompt(spec, promptText);
    let imageList = cleanUrlList(images).slice(0, maxImages);
    let videoList = cleanUrlList(videos).slice(0, spec.maxVideos);
    let audioList = cleanUrlList(audios).slice(0, spec.maxAudios);
    if (!spec.allowAudioOnly && audioList.length && !imageList.length && !videoList.length) {
        audioList = [];
    }
    let budget = spec.maxTotalRefs;
    const take = (list: string[]) => {
        const kept = list.slice(0, Math.max(0, budget));
        budget -= kept.length;
        return kept;
    };
    // 合计超限时先保图，再保视频，最后才收音频。
    imageList = take(imageList);
    videoList = take(videoList);
    audioList = take(audioList);

    const payload: HaojiVideoPayload = {
        model: spec.submitModel,
        prompt: promptText,
        seconds: haojiCatalogDurationValue(spec.submitModel, config.videoSeconds || ""),
        resolution: haojiCatalogResolutionValue(spec.submitModel, config.vquality || ""),
        aspect_ratio: haojiCatalogRatioValue(spec.submitModel, config.size || ""),
    };
    if (imageList.length) payload.reference_images = imageList.map((image_url) => ({ image_url }));
    if (videoList.length) payload.reference_videos = videoList.map((video_url) => ({ video_url }));
    if (audioList.length) payload.reference_audios = audioList.map((audio_url) => ({ audio_url }));
    const requestId = String(clientRequestId || "")
        .trim()
        .replace(/[/\r\n]/g, "")
        .slice(0, 200);
    if (requestId) payload.metadata = { client_request_id: requestId };
    return payload;
}

const HAOJI_COMPLETED_STATUS = new Set(["completed", "complete", "succeeded", "succeed", "success", "successful", "done", "finished"]);
const HAOJI_FAILED_STATUS = new Set(["failed", "fail", "failure", "error", "cancelled", "canceled", "cancel"]);

function haojiRecord(value: unknown): Record<string, unknown> | null {
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function haojiLooksLikeTask(value: Record<string, unknown>) {
    return Boolean(value.id || value.task_id || value.taskId || value.status);
}

/**
 * Haoji 查询 / 提交可能是任务本体，也可能包在 New API 的 `{ code, data }` 里。
 * 只认带任务号或状态的那一层，避免把外壳当成「还在排队」。
 */
export function readHaojiVideoRecord(payload: unknown): Record<string, unknown> {
    const root = haojiRecord(payload);
    if (!root) return {};
    const data = haojiRecord(root.data);
    if (data && haojiLooksLikeTask(data)) return data;
    const nested = data ? haojiRecord(data.data) : null;
    if (nested && haojiLooksLikeTask(nested)) return nested;
    return root;
}

export function haojiVideoTaskId(payload: unknown) {
    const record = readHaojiVideoRecord(payload);
    return String(record.id || record.task_id || record.taskId || "").trim();
}

export function haojiVideoStatusKind(status: unknown): "pending" | "completed" | "failed" {
    const value = String(status || "")
        .trim()
        .toLowerCase();
    if (HAOJI_FAILED_STATUS.has(value)) return "failed";
    if (HAOJI_COMPLETED_STATUS.has(value)) return "completed";
    return "pending";
}

/** `/v1/videos/{id}/content` 必须带 Bearer，不能当公开成片地址写进节点。 */
export function isHaojiAuthContentUrl(url: string) {
    return /\/videos\/[^/?#]+\/content(?:\?|#|$)/i.test(String(url || "").trim());
}

export function haojiPublicVideoUrls(payload: unknown) {
    const record = readHaojiVideoRecord(payload);
    const content = haojiRecord(record.content);
    const candidates = [record.video_url, record.download_url, record.url, record.result_url, content?.video_url, content?.url];
    const urls: string[] = [];
    for (const item of candidates) {
        const url = String(item || "").trim();
        if (!/^https?:\/\//i.test(url) || isHaojiAuthContentUrl(url) || urls.includes(url)) continue;
        urls.push(url);
    }
    return urls;
}

export function haojiDeliveryPending(payload: unknown) {
    const delivery = haojiRecord(readHaojiVideoRecord(payload).delivery);
    return delivery?.available === false;
}

export function haojiVideoErrorMessage(payload: unknown) {
    const error = readHaojiVideoRecord(payload).error;
    if (typeof error === "string") return error.trim();
    const record = haojiRecord(error);
    return String(record?.message || "").trim();
}
