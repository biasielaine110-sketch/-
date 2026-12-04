import axios from "axios";

export type SiteTempMediaResult = {
    url: string;
    /** redis/kv = 全球可读；cache = 同边缘可读，跨机房可能 404，通联应备 data URL */
    storage: "redis" | "kv" | "cache" | "unknown";
};

/**
 * 把本地素材托管到本站 `/api/temp-media`，拿到公网 HTTPS 直链。
 * 给通联一类「只要公网 URL、自己却没有 /files/upload」的渠道用。
 */
export async function uploadSiteTempMedia(blob: Blob, filename = "reference.bin", signal?: AbortSignal): Promise<SiteTempMediaResult> {
    if (!blob?.size) throw new Error("empty temp media");
    const form = new FormData();
    form.append("file", blob, filename || "reference.bin");
    const response = await axios.post<{ url?: string; storage?: string; error?: string; message?: string }>(
        "/api/temp-media",
        form,
        { signal, timeout: 120_000 },
    );
    const url = String(response.data?.url || "").trim();
    if (!/^https?:\/\//i.test(url)) {
        throw new Error(response.data?.message || response.data?.error || "site temp media upload failed");
    }
    const storageRaw = String(response.data?.storage || "unknown").toLowerCase();
    const storage: SiteTempMediaResult["storage"] =
        storageRaw === "redis" || storageRaw === "kv" || storageRaw === "cache" ? storageRaw : "unknown";
    return { url, storage };
}

export function isSiteTempMediaConfiguredError(error: unknown) {
    const status = axios.isAxiosError(error) ? error.response?.status : 0;
    const body = axios.isAxiosError(error) ? error.response?.data : null;
    const text = typeof body === "string" ? body : body ? JSON.stringify(body) : error instanceof Error ? error.message : String(error || "");
    return status === 503 || /temp_media_store_unavailable|KV\/Upstash is not configured/i.test(text);
}
