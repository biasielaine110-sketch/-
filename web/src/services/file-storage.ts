import localforage from "localforage";
import { nanoid } from "nanoid";

import { forceProxyMediaUrl, proxyMediaUrl } from "@/lib/api-proxy";
import { describeVideoContainer, readVideoContainer, videoMimeForContainer, type VideoContainerInfo } from "@/lib/media-container";
import { fetchMediaBlobByRange } from "@/lib/media-range-fetch";
import { decodeDurableBlob, deleteOpfsBlob, readOpfsBlob, writeOpfsBlob } from "@/services/durable-blob-store";
import { deleteDurableMediaBlob, getDurableMediaBlob, listDurableMediaKeys, putDurableMediaBlob, registerLegacyMediaStore } from "@/services/durable-idb";
import { deleteLocalMediaBlob, isLocalMediaLibraryReady, readLocalMediaBlob, writeLocalMediaBlob } from "@/services/local-media-library";

export type UploadedFile = { url: string; storageKey: string; bytes: number; mimeType: string; width?: number; height?: number; durationMs?: number };

/** 仅作旧数据回读；新写入走独立库 infinite-canvas-media-v2。 */
const store = localforage.createInstance({
    name: "infinite-canvas",
    storeName: "media_files",
    driver: [localforage.INDEXEDDB, localforage.WEBSQL],
});
registerLegacyMediaStore("media", store);
const objectUrls = new Map<string, string>();

function proxyRemoteMediaUrl(url: string) {
    try {
        const parsed = new URL(url);
        return parsed.protocol === "http:" || parsed.protocol === "https:" ? proxyMediaUrl(url) : url;
    } catch {
        return url;
    }
}

/**
 * 已知「媒体 GET 不带 ACAO」的成片桶。对这些 host：
 * - 必须走同源 `/api/proxy`（直连只会刷 CORS 红字、浪费一轮）
 * - 多路并发生成结束时若同时整段搬，CF → 国内 TOS 易 `net::ERR_FAILED`，所以外层还有并发闸
 */
function isCorsBlockedMediaHost(url: string): boolean {
    try {
        const host = new URL(url).hostname.toLowerCase();
        return (
            host.endsWith(".volces.com") ||
            host.endsWith(".myqcloud.com") ||
            host.endsWith(".aliyuncs.com") ||
            host.endsWith(".amazonaws.com") ||
            host.includes("tos-cn-") ||
            host.includes("cos.") ||
            host.includes("oss-")
        );
    } catch {
        return false;
    }
}

/** 同时搬成片的上限：多镜头并行结束时一起压 `/api/proxy` 会被 CF→TOS 掐断。 */
const REMOTE_MEDIA_DOWNLOAD_CONCURRENCY = 2;
let remoteMediaDownloadActive = 0;
const remoteMediaDownloadWaiters: Array<() => void> = [];

async function acquireRemoteMediaDownloadSlot(signal?: AbortSignal) {
    if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
    if (remoteMediaDownloadActive < REMOTE_MEDIA_DOWNLOAD_CONCURRENCY) {
        remoteMediaDownloadActive += 1;
        return;
    }
    await new Promise<void>((resolve, reject) => {
        const grant = () => {
            signal?.removeEventListener("abort", onAbort);
            remoteMediaDownloadActive += 1;
            resolve();
        };
        const onAbort = () => {
            const index = remoteMediaDownloadWaiters.indexOf(grant);
            if (index >= 0) remoteMediaDownloadWaiters.splice(index, 1);
            reject(new DOMException("Aborted", "AbortError"));
        };
        remoteMediaDownloadWaiters.push(grant);
        signal?.addEventListener("abort", onAbort, { once: true });
    });
}

function releaseRemoteMediaDownloadSlot() {
    remoteMediaDownloadActive = Math.max(0, remoteMediaDownloadActive - 1);
    const next = remoteMediaDownloadWaiters.shift();
    if (next) next();
}

/**
 * 远程媒体取字节：与 `image-storage.fetchImageBlob` / `save-blob.resolveBlobSource` 同一套阶梯。
 *
 * 🔴 以前 `uploadMediaFile(url)` 只打一次 `proxyMediaUrl` —— 已知 CORS 开放的 host 会被短路成
 * 原链直连，而媒体 GET 常常并不带 ACAO（通联 / TOS / COS 成片桶尤其如此）。结果是：
 * `<video>` 能播（媒体元素不做 CORS 校验），入库失败留下 `storageKey: ""`，一点下载就报
 * 「链接已失效或被跨域拦截…本地也没有可用的副本」。
 *
 * 顺序：代理 Range 分片 → 同源强制代理整段 →（非 TOS 桶才试）原链；每档加重试。
 * TOS / COS 成片 10–20MB 整段经 CF 常中途 reset（控制台 `net::ERR_FAILED`），分片优先。
 */
async function fetchRemoteMediaBlob(url: string, signal?: AbortSignal): Promise<Blob> {
    const input = String(url || "").trim();
    if (!input) throw new Error("Empty media url");
    if (input.startsWith("blob:") || input.startsWith("data:")) {
        const response = await fetch(input, { signal });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const blob = await response.blob();
        if (!blob.size) throw new Error("Empty media file");
        return blob;
    }

    await acquireRemoteMediaDownloadSlot(signal);
    try {
        try {
            const ranged = await fetchMediaBlobByRange(input, { signal });
            if (ranged?.size) return ranged;
        } catch (error) {
            if (signal?.aborted || (error instanceof DOMException && error.name === "AbortError")) throw error;
            // 分片失败再退整段；别在这里抛，保留下面的多跳梯子。
            console.warn("[media] range download failed, falling back to full GET", error);
        }

        const forced = forceProxyMediaUrl(input);
        const primary = proxyRemoteMediaUrl(input);
        const corsBlocked = isCorsBlockedMediaHost(input);
        // TOS/COS：绝不先（或最后）打原链 —— 只会刷 CORS，且签名链被浏览器拦后看起来像「成片没回来」。
        const targets = corsBlocked
            ? [...new Set([forced, primary].filter(Boolean))]
            : [...new Set([forced, primary, input].filter(Boolean))];
        let lastError: unknown;
        for (const target of targets) {
            for (let attempt = 0; attempt < 3; attempt += 1) {
                if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
                try {
                    const response = await fetch(target, {
                        signal:
                            signal ||
                            (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
                                ? AbortSignal.timeout(180_000)
                                : undefined),
                    });
                    if (!response.ok) throw new Error(`HTTP ${response.status}`);
                    const blob = await response.blob();
                    if (!blob.size) throw new Error("Empty media file");
                    return blob;
                } catch (error) {
                    if (signal?.aborted || (error instanceof DOMException && error.name === "AbortError")) throw error;
                    lastError = error;
                    if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, 800 * (attempt + 1)));
                }
            }
        }
        throw lastError instanceof Error ? lastError : new Error(String(lastError || "Media download failed"));
    } finally {
        releaseRemoteMediaDownloadSlot();
    }
}

/** 对外：AutoDL H3 / 通联成片在任务成功后立刻搬字节，避免只留下无 CORS 的 TOS 直链。 */
export async function downloadRemoteMediaBlob(url: string, signal?: AbortSignal): Promise<Blob> {
    return fetchRemoteMediaBlob(url, signal);
}

/**
 * 拦下「拿文本冒充媒体」的响应。
 *
 * 这是「视频存进库了但播不了」的最后一环：上游 `contentUrl` 不带 Bearer 就是 401，代理挂掉时
 * 也可能回一段 HTML 错误页；以前这些字节会被下面「非视频也重贴 video/mp4」的规则收下，
 * 于是库里多出一条 type=video/mp4、内容却是 JSON 的假视频，Chrome 只会说
 * `DEMUXER_ERROR_COULD_NOT_OPEN: FFmpegDemuxer: open context failed`，真因被彻底埋掉。
 *
 * 只嗅前 64 字节里第一个非空白字节（`{` / `[` / `<`），二进制媒体头不可能长这样，误伤率 0。
 */
async function assertNotTextPayload(blob: Blob) {
    const head = new Uint8Array(await blob.slice(0, 64).arrayBuffer());
    for (const byte of head) {
        if (byte === 0xef || byte === 0xbb || byte === 0xbf || byte === 0x20 || byte === 0x0a || byte === 0x0d || byte === 0x09) continue;
        if (byte !== 0x7b && byte !== 0x5b && byte !== 0x3c) return;
        // 把上游原文带出来：401 的 JSON / 代理错误页本身就是最好的错误说明。
        const text = new TextDecoder().decode(head).replace(/\s+/g, " ").trim().slice(0, 160);
        throw new Error(text || "Media download returned text instead of a media file");
    }
}

/** 拖入的 File 在事件结束后可能被清空；落盘前拷成独立 Blob（与 image-storage 同口径）。 */
async function durableBlobCopy(input: Blob): Promise<Blob> {
    const buffer = await input.arrayBuffer();
    if (!buffer.byteLength) throw new Error("Empty media file");
    return new Blob([buffer], { type: input.type || "application/octet-stream" });
}

export async function uploadMediaFile(input: string | Blob, prefix = "file"): Promise<UploadedFile> {
    const raw = typeof input === "string" ? await fetchRemoteMediaBlob(input) : await durableBlobCopy(input);
    if (prefix === "video" || prefix === "audio") await assertNotTextPayload(raw);
    /**
     * 视频：**按字节认容器**，不信 content-type、也不信文件名。
     *
     * 这是「画布看着好了、点播放才炸」的最后一道闸。上游把 GIF 预览叫 `.mp4`、把 MPEG-TS 流
     * 回成 `application/octet-stream`、把半截文件回成 200 —— 以前一律被下面「没有视频类型就贴
     * video/mp4」的规则收下，Chrome 打开就只给一句 `DEMUXER_ERROR_COULD_NOT_OPEN`。
     * 现在：容器不是浏览器能开的 → 当场抛错说明白；是 WebM 就按 WebM 存，别再冒充 MP4。
     */
    let videoContainer: VideoContainerInfo | null = null;
    if (prefix === "video") {
        videoContainer = await readVideoContainer(raw);
        const problem = describeVideoContainer(videoContainer);
        if (problem) throw new Error(`视频保存失败：${problem}`);
    }
    // ComfyUI /view often lands as application/octet-stream; without a video/* type, Chrome
    // may refuse to decode the blob URL even when the bytes are a valid mp4.
    const containerType = videoContainer ? videoMimeForContainer(videoContainer) : "";
    const desiredType =
        containerType ||
        (raw.type.startsWith("video/") || raw.type.startsWith("audio/") || raw.type.startsWith("image/")
            ? raw.type
            : prefix === "video"
              ? "video/mp4"
              : prefix === "audio"
                ? "audio/mpeg"
                : raw.type || "application/octet-stream");
    const blob = raw.type === desiredType ? raw : raw.slice(0, raw.size, desiredType);
    const storageKey = `${prefix}:${nanoid()}`;
    // Publish the object URL immediately so callers can paint the canvas while IndexedDB / disk
    // writes and metadata probing overlap — large ComfyUI DualClock mp4s used to wait on these
    // serially and felt like "pod finished, canvas blank for minutes".
    const url = URL.createObjectURL(blob);
    objectUrls.set(storageKey, url);
    const isVideo = blob.type.startsWith("video/") || prefix === "video";
    const isAudio = blob.type.startsWith("audio/") || prefix === "audio";
    const [meta] = await Promise.all([
        isVideo ? readVideoMeta(url) : isAudio ? readAudioMeta(url) : Promise.resolve({}),
        persistMediaBlob(storageKey, blob, { deferLocalMirror: isVideo && blob.size > 1_500_000 }),
    ]);
    return { url, storageKey, bytes: blob.size, mimeType: blob.type || desiredType, ...meta };
}

export async function resolveMediaUrl(storageKey?: string, fallback = "") {
    if (!storageKey) return usableMediaFallback(fallback);
    const cached = objectUrls.get(storageKey);
    if (cached) return cached;
    const blob = await getMediaBlob(storageKey);
    if (!blob || blob.size <= 0) return usableMediaFallback(fallback);
    const url = URL.createObjectURL(blob);
    objectUrls.set(storageKey, url);
    return url;
}

/**
 * 对话 / 抽帧用的可播放地址：本地库优先，远程走同源代理以免 TOS/COS CORS 把 canvas 抽帧拦死。
 * 过期签名链在无本地副本时仍会失败 —— 调用方应把「抽不到帧」当成不可读，而不是再塞给模型一个死链。
 */
export async function resolvePlayableVideoUrl(input: { url?: string; storageKey?: string }): Promise<string> {
    const key = String(input.storageKey || "").trim();
    if (key) {
        const local = await resolveMediaUrl(key, "").catch(() => "");
        if (local) return local;
    }
    const url = String(input.url || "").trim();
    if (!url) return "";
    if (url.startsWith("blob:") || url.startsWith("data:")) return url;
    return forceProxyMediaUrl(url) || proxyMediaUrl(url) || url;
}

/**
 * Drop the cached object URL for a key and rebuild it from the stored blob — the video
 * counterpart of image-storage.refreshImageUrl. The old URL is deliberately NOT revoked:
 * it can still be the live src of another mounted <video>, and revoking it would blank
 * those elements too. Revoking an already-dead URL is a no-op, so skipping is always safe.
 * Returns "" when the blob itself is gone.
 */
export async function refreshMediaUrl(storageKey?: string, fallback = "") {
    if (!storageKey) return usableMediaFallback(fallback);
    const cached = objectUrls.get(storageKey);
    if (cached) objectUrls.delete(storageKey);
    return resolveMediaUrl(storageKey, fallback);
}

/** Blob object URLs die on refresh; never treat them as a usable fallback. */
function usableMediaFallback(fallback = "") {
    const value = String(fallback || "").trim();
    if (!value || value.startsWith("blob:")) return "";
    return value;
}

/**
 * 🔴 从**本地媒体库**读回来的 blob 必须补回 MIME。
 *
 * 本地库的文件名是 `video__<id>` / `image__<id>`（见 local-media-library 的 resolveLibraryPath），
 * **没有扩展名**；`FileSystemFileHandle.getFile()` 返回的 `File.type` 因此是空串。拿空 MIME 去
 * `URL.createObjectURL()` 建 blob URL，Chrome 会把它当成 `application/octet-stream`，
 * `<video>` 连解复用都不试就直接 `MEDIA_ELEMENT_ERROR: Format error`（黑屏）——
 * 字节明明是好片子（用户 2026-11-25 第 03 条：qf 渠道 Seedance 2.0 Fast 成片黑屏）。
 *
 * 判据顺序：已有 media/* 类型就信任 → 否则按 storageKey 前缀 + 头 4 字节魔数（WebM/EBML vs 其它）。
 * 图片不改（`<img>` 自己嗅内容，硬贴一个错的 image/* 反而会增加风险）。
 */
async function withMediaType(blob: Blob, storageKey: string): Promise<Blob> {
    const type = (blob.type || "").toLowerCase();
    if (type.startsWith("video/") || type.startsWith("audio/") || type.startsWith("image/")) return blob;
    const prefix = storageKey.split(":")[0];
    try {
        if (prefix === "video") {
            const head = new Uint8Array(await blob.slice(0, 12).arrayBuffer());
            const webm = head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3;
            return blob.slice(0, blob.size, webm ? "video/webm" : "video/mp4");
        }
        if (prefix === "audio") return blob.slice(0, blob.size, "audio/mpeg");
    } catch {
        // 补类型失败就别动它，宁可让上层按原样处理。
    }
    return blob;
}

export async function getMediaBlob(storageKey: string) {
    const stored = await getDurableMediaBlob(storageKey);
    if (stored && stored.size > 0) return withMediaType(stored, storageKey);
    const opfs = await readOpfsBlob(storageKey);
    if (opfs && opfs.size > 0) {
        void putDurableMediaBlob(storageKey, opfs).catch(() => undefined);
        return withMediaType(opfs, storageKey);
    }
    const local = await readLocalMediaBlob(storageKey);
    if (local && local.size > 0) return withMediaType(local, storageKey);
    const cached = objectUrls.get(storageKey);
    if (!cached) return null;
    try {
        const blob = await (await fetch(cached)).blob();
        return blob.size > 0 ? withMediaType(blob, storageKey) : null;
    } catch {
        return null;
    }
}

export async function setMediaBlob(storageKey: string, blob: Blob) {
    await persistMediaBlob(storageKey, blob);
    const url = URL.createObjectURL(blob);
    objectUrls.set(storageKey, url);
    return url;
}

export async function deleteStoredMedia(keys: Iterable<string>) {
    await Promise.all(
        Array.from(new Set(keys)).map(async (key) => {
            const url = objectUrls.get(key);
            if (url) URL.revokeObjectURL(url);
            objectUrls.delete(key);
            await deleteDurableMediaBlob(key);
            await store.removeItem(key);
            await deleteOpfsBlob(key);
            await deleteLocalMediaBlob(key);
        }),
    );
}

/**
 * 清理「没有任何项目 / 素材引用」的视频 / 音频字节。
 *
 * 与 `cleanupUnusedImages` 同一道闸门（原因见那里）：store 还没 hydrate 完就清理，
 * `usedKeys` 会是空的 —— 几十个视频一次性删光就是真金白银的损失，宁可漏删也绝不误删。
 */
const CLEANUP_MAX_DELETE_RATIO = 0.9;
const CLEANUP_MIN_SUSPICIOUS_COUNT = 8;

export async function cleanupUnusedMedia(usedData: unknown) {
    const usedKeys = collectMediaStorageKeys(usedData);
    const allKeys = new Set<string>();
    try {
        for (const key of await listDurableMediaKeys()) {
            const storageKey = String(key);
            if (!storageKey.startsWith("image:")) allKeys.add(storageKey);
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
        console.warn(`[storage] 拒绝清理媒体：本次要删 ${unused.length}/${allKeys.size} 个（疑似项目还没载入完成），已跳过以免误删`);
        return;
    }
    await deleteStoredMedia(unused);
}

export function collectMediaStorageKeys(value: unknown, keys = new Set<string>()) {
    if (!value || typeof value !== "object") return keys;
    if ("storageKey" in value && typeof value.storageKey === "string" && value.storageKey.includes(":")) keys.add(value.storageKey);
    Object.values(value).forEach((item) => (Array.isArray(item) ? item.forEach((child) => collectMediaStorageKeys(child, keys)) : collectMediaStorageKeys(item, keys)));
    return keys;
}

export async function listIndexedDbMediaEntries() {
    const entries: Array<{ storageKey: string; blob: Blob }> = [];
    const seen = new Set<string>();
    try {
        for (const key of await listDurableMediaKeys()) {
            const storageKey = String(key);
            if (storageKey.startsWith("image:")) continue;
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

export async function removeIndexedDbMedia(keys: Iterable<string>) {
    await Promise.all(
        Array.from(new Set(keys)).map(async (key) => {
            const url = objectUrls.get(key);
            if (url) URL.revokeObjectURL(url);
            objectUrls.delete(key);
            await deleteDurableMediaBlob(key);
            await store.removeItem(key);
        }),
    );
}

/**
 * Mirror the blob into the bound local folder *and* IndexedDB (see image-storage.persistImageBlob).
 * Dropping the IndexedDB copy while the folder permission can lapse is what made media disappear.
 *
 * `deferLocalMirror`: for large videos, IndexedDB is the durability that blocks canvas return;
 * the local-folder mirror is best-effort and runs in the background so a 50MB+ write does not
 * sit on the critical path after ComfyUI has already finished.
 */
/**
 * 与 image-storage 同口径：IndexedDB 必须写成功并校验；本地文件夹后台镜像。
 * 绝不在这里 requestPermission——出图/落盘时手势已过，会把「生成中」拖死。
 */
async function persistMediaBlob(storageKey: string, blob: Blob, _options?: { deferLocalMirror?: boolean }) {
    await putDurableMediaBlob(storageKey, blob);
    try {
        await store.setItem(storageKey, blob);
    } catch (error) {
        console.warn("[file-storage] legacy media_files mirror failed", error);
    }
    const opfsOk = await writeOpfsBlob(storageKey, blob);
    if (!opfsOk) console.warn("[file-storage] OPFS mirror failed; durable IDB kept", storageKey);
    void (async () => {
        try {
            if (await isLocalMediaLibraryReady()) await writeLocalMediaBlob(storageKey, blob);
        } catch {
            // Best-effort mirror only.
        }
    })();
}

function readVideoMeta(url: string) {
    return new Promise<{ width: number; height: number; durationMs?: number }>((resolve) => {
        const video = document.createElement("video");
        video.preload = "metadata";
        let settled = false;
        const done = () => {
            if (settled) return;
            settled = true;
            resolve({
                width: video.videoWidth || 1280,
                height: video.videoHeight || 720,
                durationMs: Number.isFinite(video.duration) ? Math.round(video.duration * 1000) : undefined,
            });
            video.removeAttribute("src");
            video.load();
        };
        // Large mp4s through a cold blob URL can stall metadata; do not block canvas return.
        const timer = window.setTimeout(done, 900);
        video.onloadedmetadata = () => {
            window.clearTimeout(timer);
            done();
        };
        video.onerror = () => {
            window.clearTimeout(timer);
            done();
        };
        video.src = url;
    });
}

function readAudioMeta(url: string) {
    return new Promise<{ durationMs?: number }>((resolve) => {
        const audio = document.createElement("audio");
        const done = () => resolve({ durationMs: Number.isFinite(audio.duration) ? Math.round(audio.duration * 1000) : undefined });
        audio.onloadedmetadata = done;
        audio.onerror = done;
        audio.src = url;
    });
}
