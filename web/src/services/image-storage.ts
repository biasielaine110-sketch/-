import localforage from "localforage";

import { nanoid } from "nanoid";
import i18n from "@/i18n";
import { readImageMeta, sniffBlobImageMimeType } from "@/lib/image-utils";
import { forceProxyMediaUrl, proxyMediaUrl } from "@/lib/api-proxy";
import { decodeDurableBlob, deleteOpfsBlob, readOpfsBlob, writeOpfsBlob } from "@/services/durable-blob-store";
import { deleteDurableMediaBlob, getDurableMediaBlob, listDurableMediaKeys, putDurableMediaBlob, registerLegacyMediaStore } from "@/services/durable-idb";
import { createTrackedObjectURL, isDeadBlobUrl, revokeTrackedObjectURL } from "@/lib/object-url";
import { deleteLocalMediaBlob, getLocalMediaLibraryDirectory, isLocalMediaLibraryReady, readLocalMediaBlob, requestLocalMediaLibraryAccess, writeLocalMediaBlob } from "@/services/local-media-library";

export type UploadedImage = {
    url: string;
    storageKey: string;
    thumbnailUrl?: string;
    thumbnailStorageKey?: string;
    width: number;
    height: number;
    bytes: number;
    mimeType: string;
};

const THUMB_MAX_EDGE = 768;
/** 缩略图编码可以丢，不能挡出图；写盘必须成功，否则刷新就会「本地文件缺失」。 */
const THUMB_TIMEOUT_MS = 8_000;
/** 本地拖入小图直接把 dataURL 写进项目 JSON（和早年做法一样），刷新不依赖 IndexedDB。生图仍走 https。 */
const LOCAL_INLINE_DATA_URL_MAX_BYTES = 2.5 * 1024 * 1024;

/** 仅作旧数据回读；新写入走独立库 infinite-canvas-media-v2。 */
const store = localforage.createInstance({
    name: "infinite-canvas",
    storeName: "image_files",
    driver: [localforage.INDEXEDDB, localforage.WEBSQL],
});
registerLegacyMediaStore("image", store);
const objectUrls = new Map<string, string>();

function promiseWithTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
    return new Promise<T>((resolve, reject) => {
        const timer = window.setTimeout(() => reject(new Error(`[image-storage] ${label} timed out after ${ms}ms`)), ms);
        promise.then(
            (value) => {
                window.clearTimeout(timer);
                resolve(value);
            },
            (error) => {
                window.clearTimeout(timer);
                reject(error);
            },
        );
    });
}

/**
 * 拖入 / input[type=file] 的 File 在 drop 事件结束后可能被 Chrome 抽空字节。
 * 生成图走 fetch 得到的 Blob 没这个问题，所以只有「本地拖入刷新丢失」。
 * 落盘前先 arrayBuffer 拷成独立 Blob，再进 IndexedDB。
 */
async function durableBlobCopy(input: Blob): Promise<Blob> {
    const buffer = await input.arrayBuffer();
    if (!buffer.byteLength) throw new Error(i18n.t("common.imageReadFailed"));
    return new Blob([buffer], { type: input.type || "application/octet-stream" });
}

/**
 * 是不是 HEIC/HEIF。
 *
 * 不能只看 `blob.type` —— 拖进来的 iPhone 照片常常 type 是空串或 `application/octet-stream`。
 * 所以按字节认：ISO-BMFF 的 `ftyp` box，major brand / compatible brands 里出现 `heic|heix|hevc|hevx|mif1|msf1|heim|heis`。
 */
async function isHeicBlob(blob: Blob): Promise<boolean> {
    if (/^image\/hei[cf]$|^image\/heif/i.test(blob.type || "")) return true;
    if (blob.size < 12) return false;
    try {
        const head = new Uint8Array(await blob.slice(0, 64).arrayBuffer());
        // 前 4 字节是 box 长度，紧接着必须是 "ftyp"
        if (String.fromCharCode(head[4], head[5], head[6], head[7]) !== "ftyp") return false;
        const brands = String.fromCharCode(...head.slice(8, 64)).replace(/\0/g, "");
        return /heic|heix|hevc|hevx|mif1|msf1|heim|heis/i.test(brands);
    } catch {
        return false;
    }
}

export async function uploadImage(input: string | Blob): Promise<UploadedImage> {
    const remoteFallback = typeof input === "string" && /^https?:\/\//i.test(input.trim()) ? input.trim() : "";
    const rawBlob = typeof input === "string" ? await fetchImageBlob(input) : await durableBlobCopy(input);
    // 🔴 粘贴截图 / PNG 剪贴板常给空 MIME 或 application/octet-stream，甚至把 JPEG 误标成 image/png。
    //    按字节魔数校正 blob.type，让 blobToDataUrl 的 data:image/* 头、落库 type 和节点 mimeType
    //    全链路一致，否则这张图锁成参考图发给上游时会因 Content-Type / 扩展名不对被判「识别不到」。
    const sniffedMime = await sniffBlobImageMimeType(rawBlob);
    const blob = sniffedMime && sniffedMime !== rawBlob.type ? new Blob([rawBlob], { type: sniffedMime }) : rawBlob;
    // HEIC/HEIF：iPhone 默认格式，Chrome 解不了（截图里那种「读不出来」多半是它）。
    // 别让它在 8 秒超时后只丢一句笼统的「图片读取失败」——这格式在浏览器里就是解不开，直接说清怎么绕。
    if (await isHeicBlob(blob)) {
        throw new Error("HEIC/HEIF 图片浏览器解不了 —— 用系统「预览/照片」另存为 PNG 或 JPG 再拖进来");
    }
    const storageKey = `image:${nanoid()}`;
    const url = createTrackedObjectURL(blob);
    try {
        const meta = await readStrictImageMeta(url, { mime: blob.type, bytes: blob.size });
        objectUrls.set(storageKey, url);
        // IndexedDB 必须写成功（刷新靠它）；本地文件夹镜像走后台，避免大图卡在
        // File System Access 上把「生成中」挂几分钟（对齐 file-storage 大视频策略）。
        await persistImageBlob(storageKey, blob, { deferLocalMirror: blob.size > 1_000_000 });

        let thumb: { url: string; storageKey: string } | null = null;
        try {
            thumb = await promiseWithTimeout(
                createAndStoreThumbnail(url, storageKey, meta.width, meta.height),
                THUMB_TIMEOUT_MS,
                "thumbnail",
            );
        } catch (error) {
            console.warn("[image-storage] thumbnail skipped so the canvas can show the image", error);
            void createAndStoreThumbnail(url, storageKey, meta.width, meta.height).catch(() => null);
        }

        // 远程生图：记 https。本地拖入：小图内联 dataURL（刷新跟着项目 JSON 走，和以前一样稳）。
        let displayUrl = remoteFallback || url;
        if (!remoteFallback && blob.size > 0 && blob.size <= LOCAL_INLINE_DATA_URL_MAX_BYTES) {
            try {
                displayUrl = await blobToDataUrl(blob);
            } catch {
                displayUrl = url;
            }
        }
        return {
            url: displayUrl,
            storageKey,
            thumbnailUrl: thumb?.url,
            thumbnailStorageKey: thumb?.storageKey,
            width: meta.width,
            height: meta.height,
            bytes: blob.size,
            mimeType: blob.type || meta.mimeType,
        };
    } catch (error) {
        revokeTrackedObjectURL(url);
        objectUrls.delete(storageKey);
        throw error;
    }
}

/** Decode a data: URL into a Blob locally — `fetch` cannot handle data URLs. */
function dataUrlToBlob(url: string): Blob | null {
    if (!/^data:image\//i.test(url)) return null;
    try {
        const [head, payload] = url.split(",");
        if (!payload) return null;
        const mime = head.match(/^data:([^;,]+)/i)?.[1] || "image/png";
        if (/;base64$/i.test(head)) {
            const binary = atob(payload);
            const bytes = new Uint8Array(binary.length);
            for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
            return new Blob([bytes], { type: mime });
        }
        return new Blob([decodeURIComponent(payload)], { type: mime });
    } catch {
        return null;
    }
}

/** Some flaky hosts answer 200 with an HTML error/challenge page instead of image bytes. */
function isImageLikeContentType(contentType: string | null | undefined) {
    if (!contentType) return true;
    const value = contentType.toLowerCase().trim();
    return value.startsWith("image/") || value === "application/octet-stream" || value === "binary/octet-stream";
}

async function fetchImageBlob(url: string) {
    // Data URLs must be decoded locally — routing them through `fetch` always fails.
    const fromDataUrl = dataUrlToBlob(url);
    if (fromDataUrl?.size) return fromDataUrl;
    const primary = proxyRemoteMediaUrl(url);
    // Known-CORS API hosts (e.g. *.ts.net) skip the proxy for POSTs, but media GETs may still
    // omit ACAO. Mirror save-blob: retry once via forceProxyMediaUrl before giving up.
    const forced = forceProxyMediaUrl(url);
    const targets = [...new Set([primary, url, forced].filter(Boolean))];
    // Retries absorb transient proxy/CDN hiccups (e.g. intermittent 502s from flaky image hosts).
    // Per-attempt timeout keeps dead hosts that hang (no RST, no response) from stalling for minutes.
    for (const target of targets) {
        for (let attempt = 0; attempt < 2; attempt += 1) {
            try {
                const response = await fetch(target, { signal: AbortSignal.timeout(45_000) });
                if (response.ok) {
                    const blob = await response.blob();
                    const contentType = blob.type || response.headers.get("content-type");
                    // An HTML "image" is an error page — reject it instead of storing junk.
                    if (blob.size && isImageLikeContentType(contentType)) return blob;
                }
            } catch {
                // Fall through to the next attempt / alternate transport.
            }
            if (attempt < 1) await new Promise((resolve) => setTimeout(resolve, 400 * (attempt + 1)));
        }
    }
    throw new Error(i18n.t("common.imageReadFailed"));
}

/**
 * Best-effort download of a remote image through the media proxy.
 * Returns null when the URL is dead, times out, or serves non-image content —
 * used to verify a reference URL is still fetchable before handing it to a provider.
 */
export async function fetchRemoteImageBlob(url: string): Promise<Blob | null> {
    const target = String(url || "").trim();
    if (!/^https?:\/\//i.test(target)) return null;
    try {
        return await fetchImageBlob(target);
    } catch {
        return null;
    }
}

/**
 * 严格读图尺寸：解不开就是解不开（不猜尺寸）。
 *
 * 🔴 报错必须带「是什么格式、多大」：用户报「剪贴板图片读不出来」时，
 *    一句「图片读取失败」既不能区分 HEIC（浏览器根本不支持）和截断文件（重新复制即可），
 *    也没法判断是不是文件太大。HEIC 在 `uploadImage` 里已被单独拦掉，这里补上兜底描述。
 */
function readStrictImageMeta(url: string, hint?: { mime?: string; bytes?: number }) {
    const describe = () => {
        const mime = (hint?.mime || url.match(/^data:([^;]+)/)?.[1] || "").toLowerCase();
        const size = hint?.bytes;
        const sizeText = size ? `${(size / 1024 / 1024).toFixed(2)}MB` : "";
        // 浏览器解不了的常见格式：TIFF / BMP 变种 / CMYK JPEG / 部分 AVIF
        const known = /tiff?|x-canon-cr2|photoshop/.test(mime)
            ? "（TIFF / PSD 这类浏览器解不开，先另存为 PNG 或 JPG）"
            : mime === "image/avif"
              ? "（部分 AVIF 编码 Chrome 解不了，另存为 JPG 再试）"
              : "";
        return `${i18n.t("common.imageReadFailed")}${mime ? `：格式 ${mime}` : ""}${sizeText ? `，${sizeText}` : ""}${known}`;
    };
    return new Promise<{ width: number; height: number; mimeType: string }>((resolve, reject) => {
        const image = new Image();
        const timer = window.setTimeout(() => reject(new Error(`${describe()}（读取超时 8 秒）`)), 8000);
        image.onload = () => {
            window.clearTimeout(timer);
            const width = image.naturalWidth || image.width;
            const height = image.naturalHeight || image.height;
            if (!width || !height) {
                reject(new Error(describe()));
                return;
            }
            resolve({ width, height, mimeType: url.match(/^data:([^;]+)/)?.[1] || "image/png" });
        };
        image.onerror = () => {
            window.clearTimeout(timer);
            reject(new Error(describe()));
        };
        image.src = url;
    });
}

async function createAndStoreThumbnail(sourceUrl: string, fullStorageKey: string, width: number, height: number) {
    if (!width || !height) return null;
    // Always persist a canvas-sized thumb when the source is larger than the display cap.
    if (Math.max(width, height) <= THUMB_MAX_EDGE) return null;
    try {
        const image = new Image();
        image.decoding = "async";
        image.src = sourceUrl;
        // decode() 无内置超时；大图偶发卡死会把整次 uploadImage 挂住。
        await promiseWithTimeout(image.decode(), 6_000, "decode");
        const scale = THUMB_MAX_EDGE / Math.max(width, height);
        const targetW = Math.max(1, Math.round(width * scale));
        const targetH = Math.max(1, Math.round(height * scale));
        const canvas = document.createElement("canvas");
        canvas.width = targetW;
        canvas.height = targetH;
        const ctx = canvas.getContext("2d");
        if (!ctx) return null;
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = "medium";
        ctx.drawImage(image, 0, 0, targetW, targetH);
        const thumbBlob = await promiseWithTimeout(
            new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.82)),
            6_000,
            "toBlob",
        );
        if (!thumbBlob) return null;
        const storageKey = `${fullStorageKey}:thumb`;
        await persistImageBlob(storageKey, thumbBlob);
        const url = createTrackedObjectURL(thumbBlob);
        objectUrls.set(storageKey, url);
        return { url, storageKey };
    } catch {
        return null;
    }
}

/** Create or reuse a persisted thumbnail for an existing full-size image. */
export async function ensureImageThumbnail(options: {
    storageKey?: string;
    contentUrl?: string;
    thumbnailStorageKey?: string;
    width?: number;
    height?: number;
}): Promise<{ thumbnailUrl: string; thumbnailStorageKey: string } | null> {
    if (options.thumbnailStorageKey) {
        const existing = await resolveImageUrl(options.thumbnailStorageKey, "");
        if (existing) return { thumbnailUrl: existing, thumbnailStorageKey: options.thumbnailStorageKey };
    }
    if (!options.storageKey) return null;

    const expectedKey = `${options.storageKey}:thumb`;
    const stored = await getImageBlob(expectedKey);
    if (stored) {
        const url = await resolveImageUrl(expectedKey, "");
        if (url) return { thumbnailUrl: url, thumbnailStorageKey: expectedKey };
    }

    const sourceUrl = options.contentUrl || (await resolveImageUrl(options.storageKey, ""));
    if (!sourceUrl) return null;

    let width = options.width || 0;
    let height = options.height || 0;
    if (!width || !height) {
        try {
            const meta = await readImageMeta(sourceUrl);
            width = meta.width;
            height = meta.height;
        } catch {
            return null;
        }
    }

    const thumb = await createAndStoreThumbnail(sourceUrl, options.storageKey, width, height);
    if (!thumb) return null;
    return { thumbnailUrl: thumb.url, thumbnailStorageKey: thumb.storageKey };
}

export async function resolveImageUrl(storageKey?: string, fallback = "") {
    if (!storageKey) return usableImageFallback(fallback);
    const cached = objectUrls.get(storageKey);
    if (cached) return cached;
    const blob = await getImageBlob(storageKey);
    if (!blob || blob.size <= 0) return usableImageFallback(fallback);
    const url = createTrackedObjectURL(blob);
    objectUrls.set(storageKey, url);
    return url;
}

/**
 * Drop the cached object URL for a key and rebuild it from the stored blob.
 * `objectUrls` can hold a URL that was revoked elsewhere (or died with a previous decode),
 * and `resolveImageUrl` would keep handing that dead URL back — this forces a fresh one.
 * The old URL is deliberately NOT revoked: it can still be the live src of another mounted
 * <img> (nodes sharing the same image), and revoking it would blank those nodes too.
 * Revoking an already-dead URL is a no-op, so skipping it is always safe.
 * Returns "" when the blob itself is gone.
 */
export async function refreshImageUrl(storageKey?: string, fallback = "") {
    if (!storageKey) return usableImageFallback(fallback);
    const cached = objectUrls.get(storageKey);
    if (cached) objectUrls.delete(storageKey);
    // 保留 https 回落：本地字节没了时仍能显示生成结果，而不是硬回空串。
    return resolveImageUrl(storageKey, fallback);
}

export async function getImageBlob(storageKey: string) {
    // 新库 → 旧 image_files → OPFS → 本地文件夹 → 同会话 object URL。
    const stored = await getDurableMediaBlob(storageKey);
    if (stored && stored.size > 0) return stored;
    const opfs = await readOpfsBlob(storageKey);
    if (opfs && opfs.size > 0) {
        void putDurableMediaBlob(storageKey, opfs).catch(() => undefined);
        return opfs;
    }
    const local = await readLocalMediaBlob(storageKey);
    if (local && local.size > 0) return local;
    const cached = objectUrls.get(storageKey);
    if (!cached) return null;
    try {
        const blob = await (await fetch(cached)).blob();
        return blob.size > 0 ? blob : null;
    } catch {
        return null;
    }
}

export async function setImageBlob(storageKey: string, blob: Blob) {
    await persistImageBlob(storageKey, blob);
    const url = createTrackedObjectURL(blob);
    objectUrls.set(storageKey, url);
    return url;
}

export async function imageToDataUrl(image: { url?: string; dataUrl?: string; storageKey?: string; thumbnailStorageKey?: string; storageKeys?: Array<string | undefined>; urls?: Array<string | undefined>; fallbackUrls?: Array<string | undefined>; nodeId?: string }) {
    // Generate is a click, so we can ask for the local folder if IndexedDB was migrated out.
    await ensureLocalLibraryAccess();
    const storageKeys = uniqueStrings([image.storageKey, image.thumbnailStorageKey, ...(image.storageKeys || [])]);
    const urls = uniqueStrings([image.dataUrl, image.url, ...(image.urls || []), ...(image.fallbackUrls || [])]).filter((value) => !storageKeys.includes(value));

    const readCandidate = async (candidate: string) => {
        if (!candidate) return "";
        if (/^(image|media):/i.test(candidate)) return "";
        if (candidate.startsWith("data:image/") && !candidate.startsWith("data:image/svg")) return candidate;
        if (candidate.startsWith("data:")) return "";
        if (!/^(blob:|https?:)/i.test(candidate)) return "";
        // <img> can paint these even when fetch fails or the blob MIME is not image/*.
        // That is the same path the maximize preview uses.
        try {
            return await paintImageDataUrl(candidate);
        } catch {
            if (/^https?:\/\//i.test(candidate)) return candidate;
            return "";
        }
    };

    // Prefer durable store, but keep same-session blob:/http previews as fallback when store misses.
    for (const storageKey of storageKeys) {
        try {
            const fromStore = await resolveImageUrl(storageKey, "");
            const stored = await readCandidate(fromStore);
            if (stored.startsWith("data:image/")) return stored;
        } catch {
            // try next key / fall through
        }
    }

    for (const candidate of urls) {
        const resolved = await readCandidate(candidate);
        if (!resolved.startsWith("data:image/") && !/^https?:\/\//i.test(resolved)) continue;
        const healKey = storageKeys[0];
        if (healKey && resolved.startsWith("data:image/") && /^blob:/i.test(candidate)) {
            try {
                const blob = await (await fetch(resolved)).blob();
                if (blob.size > 0) await setImageBlob(healKey, blob);
            } catch {
                // ignore heal failures
            }
        }
        return resolved;
    }

    if (image.nodeId) return readDisplayedImageDataUrl(image.nodeId);
    return "";
}

/** Last resort: the canvas <img> may still hold a live blob the metadata no longer points at. */
export async function readDisplayedImageDataUrl(nodeId: string) {
    if (typeof document === "undefined" || !nodeId) return "";
    const root = document.querySelector(`[data-node-id="${CSS.escape(nodeId)}"]`);
    if (!root) return "";
    const sources = Array.from(root.querySelectorAll("img"))
        .map((img) => img.currentSrc || img.src)
        .filter(Boolean);
    for (const src of sources) {
        if (src.startsWith("data:image/") && !src.startsWith("data:image/svg")) return src;
        if (!/^blob:/i.test(src) && !/^https?:\/\//i.test(src)) continue;
        try {
            return await paintImageDataUrl(src);
        } catch {
            if (/^https?:\/\//i.test(src)) return src;
        }
    }
    return "";
}

/** Decode whatever the browser can already paint, including blobs whose MIME type is not image/*. */
function paintImageDataUrl(src: string) {
    return promiseWithTimeout(
        new Promise<string>((resolve, reject) => {
            const image = new Image();
            image.onload = () => {
                try {
                    const width = image.naturalWidth || image.width;
                    const height = image.naturalHeight || image.height;
                    if (!width || !height) {
                        reject(new Error("empty"));
                        return;
                    }
                    // 超大图 toDataURL("image/png") 可能卡主线程数分钟；优先 jpeg 并限制边长。
                    const maxEdge = 2048;
                    const scale = Math.min(1, maxEdge / Math.max(width, height));
                    const targetW = Math.max(1, Math.round(width * scale));
                    const targetH = Math.max(1, Math.round(height * scale));
                    const canvas = document.createElement("canvas");
                    canvas.width = targetW;
                    canvas.height = targetH;
                    const ctx = canvas.getContext("2d");
                    if (!ctx) {
                        reject(new Error("canvas"));
                        return;
                    }
                    ctx.drawImage(image, 0, 0, targetW, targetH);
                    resolve(canvas.toDataURL("image/jpeg", 0.92));
                } catch (error) {
                    reject(error);
                }
            };
            image.onerror = () => reject(new Error("decode"));
            image.src = src;
        }),
        12_000,
        "paintImageDataUrl",
    );
}

async function ensureLocalLibraryAccess() {
    if (await isLocalMediaLibraryReady()) return;
    if (!(await getLocalMediaLibraryDirectory())) return;
    await requestLocalMediaLibraryAccess();
}

/**
 * 在用户点击「生成」的手势里预热本地库权限。
 * 之后 persist 后台镜像才能写进文件夹；绝不能放到出图 await 链上。
 */
export async function warmLocalMediaLibraryAccess() {
    await ensureLocalLibraryAccess();
}

function uniqueStrings(values: Array<string | undefined>) {
    const seen = new Set<string>();
    const result: string[] = [];
    for (const value of values) {
        const text = String(value || "").trim();
        if (!text || seen.has(text)) continue;
        seen.add(text);
        result.push(text);
    }
    return result;
}

export async function deleteStoredImages(keys: Iterable<string>) {
    await Promise.all(
        Array.from(new Set(keys)).map(async (key) => {
            const url = objectUrls.get(key);
            if (url) revokeTrackedObjectURL(url);
            objectUrls.delete(key);
            await deleteDurableMediaBlob(key);
            await store.removeItem(key);
            await deleteOpfsBlob(key);
            await deleteLocalMediaBlob(key);
        }),
    );
}

/**
 * 清理「没有任何项目 / 素材引用」的图片字节。
 *
 * 🔴 这里是全站**唯一会删用户图片字节**的地方，所以必须有一道数量闸门：
 * 调用方传进来的 `usedData` 是「当前 store 里的 projects + assets」，而 store 是异步 hydrate 的 ——
 * 只要清理在 hydrate 完成之前跑（或者拿到的 projects 是空数组），`usedKeys` 就是空的，
 * 库里几百张图会被判成「没人用」**一次性全删**。删掉就真没了，再打开只能重新生成（花钱）。
 * 所以：一次要删掉绝大多数、且数量不小的时候，一律拒绝并留日志 —— 宁可漏删，也绝不误删。
 */
const CLEANUP_MAX_DELETE_RATIO = 0.9;
const CLEANUP_MIN_SUSPICIOUS_COUNT = 8;

export async function cleanupUnusedImages(usedData: unknown) {
    const usedKeys = collectImageStorageKeys(usedData);
    const allKeys = new Set<string>();
    try {
        for (const key of await listDurableMediaKeys()) {
            const storageKey = String(key);
            if (storageKey.startsWith("image:")) allKeys.add(storageKey);
        }
    } catch {
        // ignore
    }
    await store.iterate((_value, key) => {
        allKeys.add(key);
    });
    if (allKeys.size === 0) return;
    const unused = [...allKeys].filter((key) => !usedKeys.has(key));
    if (unused.length === 0) return;
    if (unused.length >= CLEANUP_MIN_SUSPICIOUS_COUNT && unused.length / allKeys.size > CLEANUP_MAX_DELETE_RATIO) {
        console.warn(`[storage] 拒绝清理图片：本次要删 ${unused.length}/${allKeys.size} 张（疑似项目还没载入完成），已跳过以免误删`);
        return;
    }
    await deleteStoredImages(unused);
}

export function collectImageStorageKeys(value: unknown, keys = new Set<string>()) {
    if (!value || typeof value !== "object") return keys;
    const record = value as Record<string, unknown>;
    for (const field of ["storageKey", "thumbnailStorageKey"] as const) {
        const key = record[field];
        if (typeof key === "string" && key.startsWith("image:")) keys.add(key);
    }
    Object.values(record).forEach((item) => (Array.isArray(item) ? item.forEach((child) => collectImageStorageKeys(child, keys)) : collectImageStorageKeys(item, keys)));
    return keys;
}

export async function listIndexedDbImageEntries() {
    const entries: Array<{ storageKey: string; blob: Blob }> = [];
    const seen = new Set<string>();
    try {
        for (const key of await listDurableMediaKeys()) {
            const storageKey = String(key);
            if (!storageKey.startsWith("image:")) continue;
            const blob = await getDurableMediaBlob(storageKey);
            if (!blob) continue;
            seen.add(storageKey);
            entries.push({ storageKey, blob });
        }
    } catch {
        // ignore
    }
    await store.iterate((value, key) => {
        if (seen.has(key)) return;
        const blob = decodeDurableBlob(value);
        if (blob) entries.push({ storageKey: key, blob });
    });
    return entries;
}

export async function removeIndexedDbImages(keys: Iterable<string>) {
    await Promise.all(
        Array.from(new Set(keys)).map(async (key) => {
            const url = objectUrls.get(key);
            if (url) revokeTrackedObjectURL(url);
            objectUrls.delete(key);
            await deleteDurableMediaBlob(key);
            await store.removeItem(key);
        }),
    );
}

/**
 * Persist a blob to IndexedDB *and*（后台）镜像到本地文件夹。
 *
 * 🔴 IndexedDB **必须写成功**：刷新后画布只认 storageKey → IndexedDB / 本地库。
 * 以前为了不卡「生成中」给 setItem 加了超时并直接 skip，结果 storageKey 在、字节没有，
 * 刷新就「本地文件缺失」（2026-12-01）。出图 UI 已先乐观上屏，这里可以老实 await 写盘。
 * 本地文件夹仍只后台镜像，绝不 requestPermission。
 */
async function persistImageBlob(storageKey: string, blob: Blob, _options?: { deferLocalMirror?: boolean }) {
    /**
     * 与 `file-storage.persistMediaBlob` 同一口径（见那里的长注释）：主库、OPFS、本地文件夹各自兜底，
     * 主库抛 QuotaExceededError 时不能把 OPFS / 文件夹这两条镜像路一起掐死。三处全灭才抛错。
     */
    let durableOk = false;
    let durableError: unknown = null;
    try {
        // 新库必写；旧 image_files 再写一份纯 Blob（恢复「以前那套」双保险）。
        await putDurableMediaBlob(storageKey, blob);
        durableOk = true;
    } catch (error) {
        durableError = error;
        console.warn("[image-storage] 主库（IndexedDB）写入失败，改走 OPFS / 本地文件夹兜底", error, storageKey);
    }
    try {
        await store.setItem(storageKey, blob);
    } catch (error) {
        console.warn("[image-storage] legacy image_files mirror failed", error);
    }
    const opfsOk = await writeOpfsBlob(storageKey, blob);
    if (!opfsOk) console.warn("[image-storage] OPFS mirror failed", storageKey, durableOk ? "durable IDB kept" : "durable IDB also failed");
    if (durableOk || opfsOk) {
        void (async () => {
            try {
                if (await isLocalMediaLibraryReady()) await writeLocalMediaBlob(storageKey, blob);
            } catch {
                // 后台镜像失败不影响刷新。
            }
        })();
        return;
    }
    try {
        if (await isLocalMediaLibraryReady()) {
            await writeLocalMediaBlob(storageKey, blob);
            console.warn("[image-storage] 主库与 OPFS 都写失败，已改存本地媒体文件夹", storageKey);
            return;
        }
    } catch (error) {
        console.warn("[image-storage] 本地媒体文件夹兜底也失败", error, storageKey);
    }
    throw durableError instanceof Error ? durableError : new Error("图片写入本地库失败（IndexedDB / OPFS / 本地文件夹均不可用）");
}

/** 上一会话残留 / 已 revoke 的 blob 不能当回落；本页登记过的活 blob 可以。 */
function usableImageFallback(fallback = "") {
    const value = String(fallback || "").trim();
    if (!value || isDeadBlobUrl(value)) return "";
    return value;
}

function blobToDataUrl(blob: Blob) {
    return new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ""));
        reader.onerror = () => reject(new Error(i18n.t("common.imageReadFailed")));
        reader.readAsDataURL(blob);
    });
}

function proxyRemoteMediaUrl(url: string) {
    try {
        const parsed = new URL(url);
        return parsed.protocol === "http:" || parsed.protocol === "https:" ? proxyMediaUrl(url) : url;
    } catch {
        return url;
    }
}
