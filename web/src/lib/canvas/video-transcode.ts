/**
 * 浏览器解不开的视频（HEVC / ProRes / MPEG-4 Part2…）→ 交给**本机 ffmpeg 服务**转成 H.264。
 *
 * 🔴 为什么不能在前端转：Chrome 报「没装 HEVC 扩展时无法解码」不是缺参数，而是浏览器里
 *    根本没有 HEVC 解码器 —— `<video>` / WebCodecs / mediabunny 三条路全靠同一份系统解码能力，
 *    所以前端连「把帧解出来」这一步都做不到，更谈不上重编码。唯一出路是把字节交给服务端。
 *
 * 🔴 所以这个能力**天然只在本机有效**：别人访问线上 pages.dev，他电脑上没有这个服务，
 *    `probeTranscodeService()` 会失败，UI 必须如实说「要在这台电脑上跑转码服务」，
 *    绝不能假装在转 / 转完给个空 blob。
 */

/** 默认地址：与本机 `tools/video-transcode/server.mjs` 对齐。 */
export const DEFAULT_TRANSCODE_BASE = "http://127.0.0.1:17400";

/** 用户可覆盖地址（设置里存的），与桥的 token 同一套习惯。 */
const TRANSCODE_BASE_KEY = "atelier.transcode.base";
const TRANSCODE_TOKEN_KEY = "atelier.transcode.token";

export function readTranscodeBase(): string {
    try {
        return String(window.localStorage.getItem(TRANSCODE_BASE_KEY) || "").trim() || DEFAULT_TRANSCODE_BASE;
    } catch {
        return DEFAULT_TRANSCODE_BASE;
    }
}

export function writeTranscodeBase(base: string) {
    try {
        const value = String(base || "").trim();
        if (value) window.localStorage.setItem(TRANSCODE_BASE_KEY, value);
        else window.localStorage.removeItem(TRANSCODE_BASE_KEY);
    } catch {
        // 隐私模式下存不了，用默认值也能工作。
    }
}

function readTranscodeToken(): string {
    try {
        return String(window.localStorage.getItem(TRANSCODE_TOKEN_KEY) || "").trim();
    } catch {
        return "";
    }
}

/** 拼地址：带 token 时统一走查询串，省得每个调用点各写一遍。 */
function withToken(url: string) {
    const token = readTranscodeToken();
    if (!token) return url;
    const separator = url.includes("?") ? "&" : "?";
    return `${url}${separator}token=${encodeURIComponent(token)}`;
}

export type TranscodeServiceStatus = {
    /** 服务在不在。 */
    online: boolean;
    /** 服务在，且它能找到可用的 ffmpeg。 */
    ffmpegOk: boolean;
    /** 给用户看的一句话（offline / 缺 ffmpeg 时说明怎么修）。 */
    detail: string;
    base: string;
};

/**
 * 探测本机转码服务。
 *
 * 超时必须短（1.5s）：`127.0.0.1` 上没服务时 Chrome 会快速拒绝，但某些代理环境会**挂着不回**，
 * 那时候用户点按钮会卡住十几秒，体验比「明确告诉你没开」差得多。
 */
export async function probeTranscodeService(timeoutMs = 1500): Promise<TranscodeServiceStatus> {
    const base = readTranscodeBase().replace(/\/+$/, "");
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), timeoutMs);
    try {
        const response = await fetch(withToken(`${base}/health`), { signal: controller.signal, cache: "no-store" });
        if (!response.ok) {
            return { online: true, ffmpegOk: false, detail: `转码服务返回 HTTP ${response.status}`, base };
        }
        const body = (await response.json().catch(() => ({}))) as { ffmpegOk?: boolean; ffmpeg?: string };
        const ffmpegOk = Boolean(body.ffmpegOk);
        return {
            online: true,
            ffmpegOk,
            detail: ffmpegOk
                ? "本机转码服务就绪"
                : `转码服务在，但调不起 ffmpeg（${body.ffmpeg || "未找到"}）—— 检查本机是否装了 ffmpeg`,
            base,
        };
    } catch (error) {
        const aborted = error instanceof DOMException && error.name === "AbortError";
        return {
            online: false,
            ffmpegOk: false,
            detail: aborted
                ? `连不上本机转码服务（${base} 超时）`
                : `连不上本机转码服务（${base}）—— 双击 tools\\video-transcode\\start-transcode.bat 启动`,
            base,
        };
    } finally {
        window.clearTimeout(timer);
    }
}

/** 转码进度：0–1；服务端不回报细化进度，只能给「上传中 / 转码中 / 下载中」三段。 */
export type TranscodeStage = "uploading" | "transcoding" | "downloading";

export type TranscodeResult = { blob: Blob; durationMs: number };

/**
 * 把一段浏览器解不开的视频交给本机服务转成 H.264 MP4。
 *
 * 失败一律 throw 带人话的错误 —— UI 直接把 `error.message` 抛给用户，
 * 别再套一层「转码失败」把真因盖掉（这是本仓库反复踩的坑）。
 */
export async function transcodeVideoToH264(
    blob: Blob,
    options: { fileName?: string; onStage?: (stage: TranscodeStage) => void; signal?: AbortSignal } = {},
): Promise<TranscodeResult> {
    const status = await probeTranscodeService();
    if (!status.online) throw new Error(status.detail);
    if (!status.ffmpegOk) throw new Error(status.detail);

    const name = String(options.fileName || "video").trim() || "video";
    const url = withToken(`${status.base}/transcode?name=${encodeURIComponent(name)}`);
    options.onStage?.("uploading");
    const started = Date.now();
    const response = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/octet-stream" },
        body: blob,
        signal: options.signal,
    });
    // 服务端出问题时回的是 JSON + 4xx/5xx，这里要把它的 error 字段捞出来，别显示裸状态码。
    if (!response.ok) {
        const body = (await response.json().catch(() => null)) as { error?: string } | null;
        throw new Error(body?.error || `转码服务返回 HTTP ${response.status}`);
    }
    options.onStage?.("downloading");
    const out = await response.blob();
    if (!out.size) throw new Error("转码服务回了 0 字节（ffmpeg 可能中途失败，看服务窗口的日志）");
    const headerMs = Number(response.headers.get("X-Transcode-Duration") || 0);
    return { blob: new Blob([out], { type: "video/mp4" }), durationMs: headerMs || Date.now() - started };
}
