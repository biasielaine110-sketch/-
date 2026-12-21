import axios from "axios";
import { forceProxyApiUrl } from "@/lib/api-proxy";

// Only public result files. Never replay a workflow submission or forward its API key.
export function isRhAudioResult(url: string) {
    try {
        const u = new URL(url);
        return u.protocol === "https:" && !u.username && !u.password && u.host === "rh-images.xiaoyaoyou.com" &&
            /\/output\/.+\.(mp3|wav|ogg|flac|m4a|aac|opus)$/i.test(u.pathname);
    } catch { return false; }
}

export async function downloadRhAudioResult(url: string, signal?: AbortSignal, timeout = 45000) {
    if (!isRhAudioResult(url)) throw new Error("Invalid audio result URL");
    const ext = new URL(url).pathname.split(".").pop()!.toLowerCase();
    const mime = ext === "mp3" ? "audio/mpeg" : ext === "m4a" ? "audio/mp4" : `audio/${ext}`;
    for (const target of new Set([url, forceProxyApiUrl(url)])) {
        if (!target) continue;
        signal?.throwIfAborted();
        try {
            const response = await axios.get<Blob>(target, { responseType: "blob", signal, timeout, withCredentials: false, headers: { Authorization: null } });
            const blob = response.data;
            const prefix = (await blob.slice(0, 64).text()).trimStart();
            if (!blob.size || /json|html/i.test(blob.type) || /^[<{\[]/.test(prefix)) continue;
            if (!blob.type.startsWith("audio/")) response.data = new Blob([blob], { type: mime });
            return response;
        } catch (error) {
            if (signal?.aborted || axios.isCancel(error) || (error instanceof Error && error.name === "AbortError")) throw error;
        }
    }
    throw new Error(`已取得音频结果地址，但下载失败。请先打开原链接保存音频，避免重复生成：${url}`);
}
