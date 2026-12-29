import i18n from "@/i18n";
import { forceProxyMediaUrl } from "@/lib/api-proxy";
import type { ReferenceImage } from "@/types/image";

export function formatBytes(bytes: number) {
    if (!Number.isFinite(bytes) || bytes <= 0) {
        return "";
    }
    const units = ["B", "KB", "MB", "GB"];
    let value = bytes;
    let unitIndex = 0;
    while (value >= 1024 && unitIndex < units.length - 1) {
        value /= 1024;
        unitIndex += 1;
    }
    return `${value >= 10 || unitIndex === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[unitIndex]}`;
}

export function formatDuration(ms: number) {
    const value = Math.max(0, Math.floor(ms / 1000));
    const minutes = Math.floor(value / 60);
    const seconds = value % 60;
    return minutes ? i18n.t("common.durationMinutes", { minutes, seconds: String(seconds).padStart(2, "0") }) : i18n.t("common.durationSeconds", { seconds });
}

export function getDataUrlByteSize(dataUrl: string) {
    const base64 = dataUrl.split(",", 2)[1];
    if (!base64) {
        return 0;
    }
    const padding = base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0;
    return Math.max(0, Math.floor((base64.length * 3) / 4) - padding);
}

/**
 * OpenAI / DeepSeek 等对 `image_url.url` 只认两种形态：
 * `http(s)://...` 或带 `base64,` 的 `data:image/...`。
 * `blob:` / 空串 / 缺 base64 的 data URI 都会 400：Unsupported image_url format。
 */
export function isApiSafeChatImageUrl(url: string | null | undefined) {
    const value = String(url || "").trim();
    if (!value) return false;
    if (/^https?:\/\//i.test(value)) return true;
    return /^data:image\/[a-z0-9.+-]+;base64,/i.test(value) && value.includes(",");
}

export function readFileAsDataUrl(file: File) {
    return new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ""));
        reader.onerror = () => reject(new Error(i18n.t("common.imageReadFailed")));
        reader.readAsDataURL(file);
    });
}

export function readImageMeta(dataUrl: string) {
    return new Promise<{ width: number; height: number; mimeType: string }>((resolve) => {
        const image = new Image();
        const done = () => resolve({ width: image.naturalWidth || 1024, height: image.naturalHeight || 1024, mimeType: dataUrl.match(/^data:([^;]+)/)?.[1] || "image/png" });
        image.onload = done;
        image.onerror = done;
        setTimeout(done, 3000);
        image.src = dataUrl;
    });
}

/**
 * 按文件头魔数识别浏览器常见图片格式。
 * 🔴 粘贴截图 / PNG 剪贴板常给空 MIME、`application/octet-stream`，甚至把 JPEG 误标成 `image/png`；
 *    `blob.type` 和 `data:` 头都不可信，只有按字节认才能给上游一个它能解码的 Content-Type。
 */
export function sniffImageMimeType(bytes: Uint8Array): string {
    if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) {
        return "image/png";
    }
    if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
    if (bytes.length >= 12 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) {
        return "image/webp";
    }
    if (bytes.length >= 6 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38 && (bytes[4] === 0x37 || bytes[4] === 0x39) && bytes[5] === 0x61) {
        return "image/gif";
    }
    if (bytes.length >= 2 && bytes[0] === 0x42 && bytes[1] === 0x4d) return "image/bmp";
    // ISO-BMFF（AVIF / HEIC），第 5~8 字节为 "ftyp"
    if (bytes.length >= 12 && bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70) {
        const brand = String.fromCharCode(...bytes.slice(8, 12));
        if (/^avif|avis/i.test(brand)) return "image/avif";
        if (/^hei[cmx]|hevc|hevx|mif1|msf1/i.test(brand)) return "image/heic";
    }
    return "";
}

export async function sniffBlobImageMimeType(blob: Blob): Promise<string> {
    if (!blob || blob.size < 2) return "";
    try {
        return sniffImageMimeType(new Uint8Array(await blob.slice(0, 64).arrayBuffer()));
    } catch {
        return "";
    }
}

const IMAGE_MIME_EXTENSION: Record<string, string> = {
    "image/png": "png",
    "image/jpeg": "jpg",
    "image/webp": "webp",
    "image/gif": "gif",
    "image/bmp": "bmp",
    "image/avif": "avif",
    "image/heic": "heic",
    "image/svg+xml": "svg",
};

export function dataUrlToFile(image: ReferenceImage) {
    const [header, content] = image.dataUrl.split(",", 2);
    const headerMime = header.match(/data:(.*?);base64/)?.[1] || "";
    let bytes: Uint8Array<ArrayBuffer>;
    try {
        const binary = atob(content || "");
        bytes = new Uint8Array(binary.length);
        for (let index = 0; index < binary.length; index += 1) {
            bytes[index] = binary.charCodeAt(index);
        }
    } catch {
        bytes = new Uint8Array(0);
    }
    // 真实字节魔数 > data: 头 > image.type：粘贴截图的 type 可能是空 / octet-stream / 误标的 png
    const sniffed = sniffImageMimeType(bytes);
    const mimeType =
        sniffed || (/^image\//i.test(headerMime) ? headerMime : "") || (/^image\//i.test(image.type || "") ? image.type : "image/png");
    // 🔴 上游中转常按文件名扩展名判断图片格式；节点标题可能是 clipboard-xxx.image / .bin / 中文无后缀，
    //    一律改成与真实 MIME 一致的规范 ASCII 文件名，避免「识别不到参考图」。
    const ext = IMAGE_MIME_EXTENSION[mimeType.toLowerCase()] || "png";
    return new File([bytes], `reference.${ext}`, { type: mimeType });
}

function loadImageElement(dataUrl: string) {
    return new Promise<HTMLImageElement>((resolve, reject) => {
        const image = new Image();
        image.onload = () => resolve(image);
        image.onerror = () => reject(new Error(i18n.t("common.imageReadFailed")));
        image.src = dataUrl;
    });
}

function canvasHasAlpha(ctx: CanvasRenderingContext2D, width: number, height: number) {
    const sample = Math.min(width * height, 4096);
    const step = Math.max(1, Math.floor((width * height) / sample));
    const { data } = ctx.getImageData(0, 0, width, height);
    for (let index = 3; index < data.length; index += 4 * step) {
        if (data[index] < 250) return true;
    }
    return false;
}

export type CompressDataUrlOptions = {
    /** Longest edge in pixels (default 1536). */
    maxEdge?: number;
    /** Soft byte budget for the encoded image (default ~0.75MB). */
    maxBytes?: number;
    /** Keep PNG when the source has transparency (masks). */
    preserveAlpha?: boolean;
};

/**
 * Downscale / re-encode a data URL so multipart or base64 API payloads stay under
 * common proxy limits (e.g. Vercel Hobby ~4.5MB request body).
 */
export async function compressDataUrlForApi(dataUrl: string, options?: CompressDataUrlOptions) {
    if (!dataUrl?.startsWith("data:")) return dataUrl;

    const maxEdge = options?.maxEdge ?? 1536;
    const maxBytes = options?.maxBytes ?? 900_000;
    const preserveAlpha = options?.preserveAlpha ?? false;
    const originalBytes = getDataUrlByteSize(dataUrl);

    let image: HTMLImageElement;
    try {
        image = await loadImageElement(dataUrl);
    } catch {
        return dataUrl;
    }

    const naturalW = image.naturalWidth || 1024;
    const naturalH = image.naturalHeight || 1024;
    if (naturalW <= maxEdge && naturalH <= maxEdge && originalBytes > 0 && originalBytes <= maxBytes) {
        return dataUrl;
    }

    let width = naturalW;
    let height = naturalH;
    const scale = Math.min(1, maxEdge / Math.max(width, height));
    width = Math.max(1, Math.round(width * scale));
    height = Math.max(1, Math.round(height * scale));

    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return dataUrl;
    ctx.drawImage(image, 0, 0, width, height);

    const keepPng = preserveAlpha && canvasHasAlpha(ctx, width, height);
    let quality = 0.82;
    let out = keepPng ? canvas.toDataURL("image/png") : canvas.toDataURL("image/jpeg", quality);

    let guard = 0;
    while (getDataUrlByteSize(out) > maxBytes && guard < 10) {
        guard += 1;
        if (keepPng) {
            width = Math.max(1, Math.round(width * 0.78));
            height = Math.max(1, Math.round(height * 0.78));
            canvas.width = width;
            canvas.height = height;
            ctx.drawImage(image, 0, 0, width, height);
            out = canvas.toDataURL("image/png");
        } else {
            quality = Math.max(0.4, quality - 0.08);
            if (quality <= 0.52 || getDataUrlByteSize(out) > maxBytes * 1.4) {
                width = Math.max(1, Math.round(width * 0.82));
                height = Math.max(1, Math.round(height * 0.82));
                canvas.width = width;
                canvas.height = height;
                ctx.drawImage(image, 0, 0, width, height);
            }
            out = canvas.toDataURL("image/jpeg", quality);
        }
    }

    if (originalBytes > 0 && getDataUrlByteSize(out) >= originalBytes && width >= naturalW && height >= naturalH) {
        return dataUrl;
    }
    return out;
}

/** Compress reference images so N files fit under a shared request-body budget. */
export async function compressReferenceDataUrl(dataUrl: string, referenceCount = 1, options?: CompressDataUrlOptions) {
    const count = Math.max(1, referenceCount);
    // Leave headroom for JSON wrappers / multiple refs under Vercel ~4.5MB proxy body limit.
    const maxBytes = options?.maxBytes ?? Math.min(750_000, Math.floor(2_400_000 / count));
    return compressDataUrlForApi(dataUrl, { maxEdge: 1536, ...options, maxBytes });
}

const BODY_IMAGE_TRIGGER_BYTES = 3_000_000;
const BODY_IMAGE_PER_IMAGE_CAP = 650_000;
const BODY_IMAGE_PER_IMAGE_TOTAL = 2_200_000;
const BODY_IMAGE_COLLECT_THRESHOLD = 200_000;
const BODY_IMAGE_COLLECT_THRESHOLD_SMALL = 64_000;

type InlineImageFix = { mimeType: string; base64: string };

/**
 * Walk a JSON-able request body and shrink oversized inline base64 images so the
 * serialized payload stays under proxy body limits (Vercel serverless ~4.5MB).
 * Understands both OpenAI-style `data:image/...` URLs and Gemini `inlineData` /
 * `inline_data` raw-base64 parts. Returns the body untouched when it is small
 * enough or carries no compressible images.
 */
export async function compressBodyImagesForProxy<T>(body: T, options?: { totalBudgetBytes?: number; perImageMaxBytes?: number }): Promise<T> {
    if (!body || typeof body !== "object") return body;

    const totalBudget = options?.totalBudgetBytes ?? BODY_IMAGE_TRIGGER_BYTES;
    // Candidates are collected separately from successful fixes.
    // Never seed the fix map with "" — Map.get("") is truthy for `??` and would wipe
    // image_url.url to empty, which DeepSeek/OpenAI reject as "Unsupported image_url format".
    const dataUrlCandidates = new Set<string>();
    const inlineCandidates = new Map<string, string>();

    const visit = (value: unknown, threshold: number) => {
        if (typeof value === "string") {
            if (value.startsWith("data:image/") && getDataUrlByteSize(value) > threshold) dataUrlCandidates.add(value);
            return;
        }
        if (Array.isArray(value)) {
            for (const item of value) visit(item, threshold);
            return;
        }
        if (value && typeof value === "object") {
            const record = value as Record<string, unknown>;
            const inline = (record.inlineData || record.inline_data) as Record<string, unknown> | undefined;
            if (inline && typeof inline.data === "string" && inline.data.length * 0.75 > threshold) {
                const mimeType =
                    typeof inline.mimeType === "string" ? inline.mimeType : typeof inline.mime_type === "string" ? inline.mime_type : "image/png";
                inlineCandidates.set(inline.data, mimeType);
            }
            for (const item of Object.values(record)) visit(item, threshold);
        }
    };

    let serializedSize = -1;
    try {
        serializedSize = JSON.stringify(body ?? "").length;
    } catch {
        return body; // non-serializable body — do not risk mangling it
    }

    visit(body, BODY_IMAGE_COLLECT_THRESHOLD);
    if (serializedSize > totalBudget && !dataUrlCandidates.size && !inlineCandidates.size) {
        visit(body, BODY_IMAGE_COLLECT_THRESHOLD_SMALL);
    }
    if (!dataUrlCandidates.size && !inlineCandidates.size) return body;
    if (serializedSize <= totalBudget) return body;

    const imageCount = dataUrlCandidates.size + inlineCandidates.size;
    const perImageMax = options?.perImageMaxBytes ?? Math.min(BODY_IMAGE_PER_IMAGE_CAP, Math.floor(BODY_IMAGE_PER_IMAGE_TOTAL / Math.max(1, imageCount)));

    const dataUrlFixes = new Map<string, string>();
    for (const dataUrl of dataUrlCandidates) {
        try {
            const compressed = await compressDataUrlForApi(dataUrl, { maxEdge: 1536, maxBytes: perImageMax });
            if (compressed.startsWith("data:image/") && compressed.includes("base64,") && getDataUrlByteSize(compressed) < getDataUrlByteSize(dataUrl)) {
                dataUrlFixes.set(dataUrl, compressed);
            }
        } catch {
            // keep original on compression failure — never replace with empty
        }
    }

    const inlineFixes = new Map<string, InlineImageFix>();
    for (const [rawBase64, mimeType] of inlineCandidates) {
        try {
            const compressed = await compressDataUrlForApi(`data:${mimeType};base64,${rawBase64}`, { maxEdge: 1536, maxBytes: perImageMax });
            const match = compressed.match(/^data:([^;,]+);base64,([\s\S]+)$/);
            if (match && match[2].length < rawBase64.length) inlineFixes.set(rawBase64, { mimeType: match[1], base64: match[2] });
        } catch {
            // keep original on compression failure
        }
    }

    if (!dataUrlFixes.size && !inlineFixes.size) return body;

    const replace = (value: unknown): unknown => {
        if (typeof value === "string") {
            const fixed = dataUrlFixes.get(value);
            return fixed && fixed.startsWith("data:image/") ? fixed : value;
        }
        if (Array.isArray(value)) return value.map(replace);
        if (value && typeof value === "object") {
            const record = value as Record<string, unknown>;
            const inlineKey = "inlineData" in record ? "inlineData" : "inline_data" in record ? "inline_data" : "";
            const inline = inlineKey ? (record[inlineKey] as Record<string, unknown> | undefined) : undefined;
            const rawBase64 = inline && typeof inline.data === "string" ? inline.data : "";
            const fix = rawBase64 ? inlineFixes.get(rawBase64) : undefined;
            if (inline && fix) {
                const nextInline: Record<string, unknown> = { ...inline, data: fix.base64 };
                if ("mime_type" in nextInline && !("mimeType" in nextInline)) nextInline.mime_type = fix.mimeType;
                else nextInline.mimeType = fix.mimeType;
                return { ...record, [inlineKey]: nextInline };
            }
            return Object.fromEntries(Object.entries(record).map(([entryKey, entryValue]) => [entryKey, replace(entryValue)]));
        }
        return value;
    };
    return replace(body) as T;
}

function drawVideoFrameDataUrl(video: HTMLVideoElement, quality = 0.85) {
    const width = video.videoWidth || 640;
    const height = video.videoHeight || 360;
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) return null;
    context.drawImage(video, 0, 0, width, height);
    return canvas.toDataURL("image/jpeg", quality);
}

function seekVideoRatio(video: HTMLVideoElement, seekRatio: number) {
    const duration = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 1;
    video.currentTime = Math.min(Math.max(0.05, duration * seekRatio), Math.max(0.05, duration - 0.05));
}

/** Grab a still frame from a video URL for multimodal chat / vision models. */
export function captureVideoFrameDataUrl(url: string, seekRatio = 0.1): Promise<string | null> {
    return captureVideoFramesDataUrls(url, [seekRatio]).then((frames) => frames[0] || null);
}

function captureVideoFramesFromSrc(url: string, seekRatios: number[]): Promise<string[]> {
    return new Promise((resolve) => {
        const video = document.createElement("video");
        let settled = false;
        const frames: string[] = [];
        let index = 0;
        const finish = (value: string[]) => {
            if (settled) return;
            settled = true;
            video.removeAttribute("src");
            video.load();
            resolve(value);
        };
        const timer = window.setTimeout(() => finish(frames), 12000);
        // blob:/data: 同源可直接画布取样；远程（含同源 /api/proxy）才需要 CORS。
        if (/^https?:\/\//i.test(url)) video.crossOrigin = "anonymous";
        video.muted = true;
        video.playsInline = true;
        video.preload = "auto";
        const seekNext = () => {
            if (index >= seekRatios.length) {
                window.clearTimeout(timer);
                finish(frames);
                return;
            }
            try {
                seekVideoRatio(video, seekRatios[index++]);
            } catch {
                window.clearTimeout(timer);
                finish(frames);
            }
        };
        video.onerror = () => {
            window.clearTimeout(timer);
            finish(frames);
        };
        video.onloadeddata = () => seekNext();
        video.onseeked = () => {
            try {
                const frame = drawVideoFrameDataUrl(video);
                if (frame) frames.push(frame);
            } catch {
                // keep going — later ratios may still succeed
            }
            seekNext();
        };
        video.src = url;
    });
}

/**
 * 对话看片兜底：原片传不上去时沿时间轴密采样（约 10 帧），避免只有头/中/尾三帧像「单帧识别」。
 * 生图参考等仍用默认稀疏抽帧即可。
 */
export const CHAT_VIDEO_UNDERSTANDING_FRAME_RATIOS = [0.06, 0.16, 0.26, 0.36, 0.46, 0.56, 0.66, 0.76, 0.86, 0.94];

/**
 * Sample several frames from one video element (start / mid / end by default).
 * Used by chat so vision models can still “see” linked clips when native video_url is unavailable.
 * Remote https that fails CORS / expired signature is retried once via the same-origin media proxy.
 */
export async function captureVideoFramesDataUrls(url: string, seekRatios: number[] = [0.12, 0.5, 0.82]): Promise<string[]> {
    if (!url || !seekRatios.length) return [];
    const frames = await captureVideoFramesFromSrc(url, seekRatios);
    if (frames.length || !/^https?:\/\//i.test(url)) return frames;
    const proxied = forceProxyMediaUrl(url);
    if (!proxied || proxied === url) return frames;
    return captureVideoFramesFromSrc(proxied, seekRatios);
}
