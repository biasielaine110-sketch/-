import axios from "axios";

import i18n from "@/i18n";
import { proxyMediaUrl } from "@/lib/api-proxy";
import { uploadSiteTempMedia } from "@/lib/site-temp-media";

function isPublicHttpUrl(value: string) {
    return /^https?:\/\//i.test((value || "").trim());
}

function publicImageFilename(blob: Blob) {
    if (blob.type.includes("png")) return "reference.png";
    if (blob.type.includes("webp")) return "reference.webp";
    return "reference.jpg";
}

function readPlainPublicUrl(response: { data: unknown }, fallbackMessage: string) {
    const text = String(response.data || "").trim();
    const url = text.split(/\s+/)[0] || "";
    if (!isPublicHttpUrl(url)) throw new Error(text.slice(0, 180) || fallbackMessage);
    return url;
}

async function uploadTmpFilesImage(blob: Blob, filename: string, signal?: AbortSignal) {
    const form = new FormData();
    form.append("file", blob, filename);
    const response = await axios.post<{ data?: { url?: string }; url?: string; status?: string }>(proxyMediaUrl("https://tmpfiles.org/api/v1/upload"), form, { signal });
    const raw = String(response.data?.data?.url || response.data?.url || "").trim();
    if (!raw) throw new Error("temporary image host rejected the upload");
    // tmpfiles share links need /dl/ for a direct file URL that Metaso can fetch.
    const match = raw.match(/tmpfiles\.org\/(?:dl\/)?(\d+)\/(.+)$/i);
    if (match) return `https://tmpfiles.org/dl/${match[1]}/${match[2]}`;
    // Newer tmpfiles short links: https://tmpfiles.org/<id>/name — convert to /dl/ when numeric id is present.
    const short = raw.match(/tmpfiles\.org\/([A-Za-z0-9]+)\/(.+)$/i);
    if (short && /^\d+$/.test(short[1])) return `https://tmpfiles.org/dl/${short[1]}/${short[2]}`;
    return raw.replace(/^http:\/\//i, "https://");
}

/**
 * freeimage.host → 直链多在 `iili.io` CDN。
 * 通联 / 星桥一类「任务机房去拉参考图」的渠道，经常拉不到 uguu/catbox/x0，
 * 但 iili.io 这类 CDN 更稳；公开 demo key 来自官方文档示例。
 */
async function uploadFreeimageHostImage(blob: Blob, filename: string, signal?: AbortSignal) {
    const form = new FormData();
    form.append("key", "6d207e02198a847aa98d0a2a901485a5");
    form.append("action", "upload");
    form.append("format", "json");
    form.append("source", blob, filename);
    const response = await axios.post<{
        status_code?: number;
        success?: { message?: string };
        image?: { url?: string; display_url?: string; url_viewer?: string };
        error?: { message?: string };
    }>(proxyMediaUrl("https://freeimage.host/api/v1/upload"), form, { signal });
    const url = String(response.data?.image?.url || response.data?.image?.display_url || "").trim();
    if (!isPublicHttpUrl(url)) {
        throw new Error(String(response.data?.error?.message || response.data?.success?.message || "temporary image host rejected the upload"));
    }
    return url.replace(/^http:\/\//i, "https://");
}

async function uploadUguuImage(blob: Blob, filename: string, signal?: AbortSignal) {
    const form = new FormData();
    form.append("files[]", blob, filename);
    const response = await axios.post<{ success?: boolean; files?: Array<{ url?: string }> }>(proxyMediaUrl("https://uguu.se/upload"), form, { signal });
    const url = String(response.data?.files?.[0]?.url || "").trim();
    if (!isPublicHttpUrl(url)) throw new Error("temporary image host rejected the upload");
    return url;
}

async function uploadX0AtImage(blob: Blob, filename: string, signal?: AbortSignal) {
    const form = new FormData();
    form.append("file", blob, filename);
    return readPlainPublicUrl(await axios.post<string>(proxyMediaUrl("https://x0.at/"), form, { signal, responseType: "text" }), "temporary image host rejected the upload");
}

async function uploadLitterboxImage(blob: Blob, filename: string, signal?: AbortSignal) {
    const form = new FormData();
    form.append("reqtype", "fileupload");
    form.append("time", "24h");
    form.append("fileToUpload", blob, filename);
    return readPlainPublicUrl(
        await axios.post<string>(proxyMediaUrl("https://litterbox.catbox.moe/resources/internals/api.php"), form, { signal, responseType: "text" }),
        "temporary image host rejected the upload",
    );
}

async function uploadCatboxImage(blob: Blob, filename: string, signal?: AbortSignal) {
    const form = new FormData();
    form.append("reqtype", "fileupload");
    form.append("fileToUpload", blob, filename);
    return readPlainPublicUrl(
        await axios.post<string>(proxyMediaUrl("https://catbox.moe/user/api.php"), form, { signal, responseType: "text" }),
        "temporary image host rejected the upload",
    );
}

async function uploadNullPointerImage(blob: Blob, filename: string, signal?: AbortSignal) {
    const form = new FormData();
    form.append("file", blob, filename);
    return readPlainPublicUrl(await axios.post<string>(proxyMediaUrl("https://0x0.st"), form, { signal, responseType: "text" }), "temporary image host rejected the upload");
}

/**
 * 🔴 本站托管 `/api/temp-media` 必须是**第一候选**，外部免费图床只能是兜底。
 *
 * 2026-12-06 实测（线上 `infinite-atelier.pages.dev`）：`POST /api/temp-media`
 * 回 `200 {storage:"kv"}`，回读字节完全一致；而五个免费图床**全挂**：
 * `x0.at` 522、`litterbox.catbox.moe` 412、`catbox.moe` 412、
 * `freeimage.host` 400、`uguu.se` 530 —— 它们都在封 Cloudflare 边缘 IP，
 * 经 `/api/proxy`（跑在边缘）打过去必然吃 4xx/5xx，一个都成不了。
 *
 * 旧顺序把 uguu/x0 放最前（`legacyFirst`），于是「本站好好的、五个图床全试一遍再失败」，
 * 用户侧就是「参考图传不上去 / 每个图床都在报错」。现在改成站点优先。
 *
 * `storage === "cache"` 视为失败：Cache API 只在本边缘可读，跨机房/上游拉取会 404，
 * 与 `rehostVideoToSiteTemp` 口径一致（那里也是 `storage === "cache"` 直接当失败）。
 */
async function uploadSiteHostedImage(blob: Blob, filename: string, signal?: AbortSignal) {
    const hosted = await uploadSiteTempMedia(blob, filename, signal);
    const url = String(hosted.url || "").trim();
    if (!isPublicHttpUrl(url) || hosted.storage === "cache") {
        throw new Error("site temp media is not globally readable");
    }
    return url;
}

export type TemporaryPublicImageOptions = {
    signal?: AbortSignal;
    /**
     * `cdn-first`：优先 freeimage/iili 等 CDN（给通联 GPU 拉参考图用）。
     * `default`：保留旧顺序，兼容其它渠道既有探测结果。
     *
     * 2026-12-06 起两种顺序都以本站 `/api/temp-media` 打头（见 `uploadSiteHostedImage`），
     * 这里的区别只决定「本站失手之后先试谁」。
     */
    prefer?: "default" | "cdn-first";
};

/** Upload a local image blob to a short-lived public host (needed when providers reject data URLs). */
export async function uploadTemporaryPublicImage(blob: Blob, filename = "reference.png", signalOrOptions?: AbortSignal | TemporaryPublicImageOptions) {
    const options: TemporaryPublicImageOptions =
        signalOrOptions && typeof signalOrOptions === "object" && !("aborted" in signalOrOptions)
            ? signalOrOptions
            : { signal: signalOrOptions as AbortSignal | undefined };
    const signal = options.signal;
    const name = filename || publicImageFilename(blob);
    // 两种顺序都以**本站托管**打头（2026-12-06 实测唯一还活着的候选，见 uploadSiteHostedImage）；
    // 差别只在「本站失手后先试谁」：cdn-first 面向通联机房拉图，默认顺序沿袭旧口径。
    const cdnFirst = [
        () => uploadSiteHostedImage(blob, name, signal),
        () => uploadFreeimageHostImage(blob, name, signal),
        () => uploadLitterboxImage(blob, name, signal),
        () => uploadCatboxImage(blob, name, signal),
        () => uploadTmpFilesImage(blob, name, signal),
        () => uploadNullPointerImage(blob, name, signal),
        () => uploadUguuImage(blob, name, signal),
        () => uploadX0AtImage(blob, name, signal),
    ];
    const legacyFirst = [
        () => uploadSiteHostedImage(blob, name, signal),
        () => uploadUguuImage(blob, name, signal),
        () => uploadX0AtImage(blob, name, signal),
        () => uploadLitterboxImage(blob, name, signal),
        () => uploadCatboxImage(blob, name, signal),
        () => uploadFreeimageHostImage(blob, name, signal),
        () => uploadTmpFilesImage(blob, name, signal),
        () => uploadNullPointerImage(blob, name, signal),
    ];
    const attempts = options.prefer === "cdn-first" ? cdnFirst : legacyFirst;
    let lastError: unknown;
    for (const attempt of attempts) {
        if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
        try {
            const url = (await attempt()).trim();
            if (isPublicHttpUrl(url) && !url.startsWith("data:")) return url;
        } catch (error) {
            lastError = error;
            if (axios.isCancel(error) || (error instanceof DOMException && error.name === "AbortError")) throw error;
        }
    }
    // All short-lived public hosts failed (these free hosts rate-limit / block automated uploads).
    // Surface a clear, actionable message instead of letting the caller surface a wall of 4xx/5xx noise.
    const err = new Error(i18n.t("apiErrors.tempImageHostUnavailable"));
    err.cause = lastError;
    throw err;
}

export async function uploadTemporaryPublicImageFromDataUrl(dataUrl: string, signalOrOptions?: AbortSignal | TemporaryPublicImageOptions) {
    if (!dataUrl?.startsWith("data:image/")) throw new Error("temporary image host upload failed");
    const blob = await (await fetch(dataUrl)).blob();
    return uploadTemporaryPublicImage(blob, publicImageFilename(blob), signalOrOptions);
}
