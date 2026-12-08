import {
    ALL_FORMATS,
    BlobSource,
    BufferTarget,
    Conversion,
    Input,
    Mp4OutputFormat,
    Output,
    type ConversionOptions,
} from "mediabunny";

import { isLocalNetworkUrl, proxyMediaUrl } from "@/lib/api-proxy";
import { downgradePublicGatewayUrl, isLocalGatewayPublicUrl } from "@/lib/local-gateway";
import { awaitLoopbackReachability, canUseLocalNetworkDirectly } from "@/lib/local-network-access";
import { portableMediaUrls, preferPublicMediaUrl } from "@/lib/media-portable";
import { getMediaBlob } from "@/services/file-storage";
import { isHfsyUpscaleModel, isHfsyapiHost } from "@/services/api/hfsyapi-media";
import { isJusuanhubMediaBaseUrl, isJusuanhubUpscaleModel, JUSUANHUB_UPSCALE_RESOLUTIONS } from "@/services/api/jusuanhub-media";

export const VIDEO_UPSCALE_RESOLUTIONS = [
    { value: "720p", label: "720p" },
    { value: "1080p", label: "1080p" },
    { value: "2k", label: "2K" },
    { value: "4k", label: "4K" },
] as const;

/**
 * 超分档位：通用四档 + 聚算 Hub SeedVR 的两档（`480p` / `1440p`）。
 *
 * 🔴 聚算的 `resolutionTier` 是**独立枚举**（480p/720p/1080p/1440p），既没有 `2k` 也没有 `4k`，
 *    直接拿通用档发过去就是 400；反过来通用渠道也不认 `480p` / `1440p`。
 *    所以类型放宽成并集，面板用 `upscaleResolutionOptionsFor()` 按渠道裁剪，两边永不见面。
 */
export type VideoUpscaleResolution = (typeof VIDEO_UPSCALE_RESOLUTIONS)[number]["value"] | "480p" | "1440p";

/**
 * 某个超分模型**实际**能选的档位。
 *
 * 🔴 hfsyapi 的 `video-upscale` 只认 720p / 1080p / 4k（2026-12-07 真 Key：传 `2k` 直接回
 *   「视频超分分辨率仅支持 720p、1080p、4k」，`success:false`）——所以面板不能再给它 2K 档，
 *   否则用户点下去必然失败，还以为是源视频的问题。
 *
 * 🔴 聚算 Hub `seedvr2-7b` 只认 480p / 720p / 1080p / 1440p（`GET /api/models/seedvr2-7b` 的
 *   `resolutionTier` enum）——**不能给它 2K / 4K**，4K 想都不要想（上游最高 1440p）。
 *
 * 其它渠道（火山 MediaKit / zhenzhen-upscaler 等）保留 2K，等真机实测有反例再收。
 */
export function upscaleResolutionOptionsFor(model: string, baseUrl = ""): Array<{ value: VideoUpscaleResolution; label: string }> {
    if (isJusuanhubMediaBaseUrl(baseUrl) && isJusuanhubUpscaleModel(model)) {
        return JUSUANHUB_UPSCALE_RESOLUTIONS.map((item) => ({ value: item.value as VideoUpscaleResolution, label: item.label }));
    }
    const list = isHfsyUpscaleModel(model) && isHfsyapiHost(baseUrl) ? VIDEO_UPSCALE_RESOLUTIONS.filter((item) => item.value !== "2k") : VIDEO_UPSCALE_RESOLUTIONS;
    return list.map((item) => ({ value: item.value as VideoUpscaleResolution, label: item.label }));
}

/**
 * 缩放档位：**按原尺寸的百分比**降（不提供放大，放大走「超分」页签）。
 * 20% 是最小档 —— 720P 缩到 20% 就是 256×144，再小就没法看了。
 * 60% 是 G 快捷键用的那一档（用户 2026-11-11 第 02 条），顺手也放进面板可选。
 */
export const VIDEO_SCALE_PERCENTAGES = [80, 70, 60, 50, 30, 20] as const;

export type VideoScalePercentage = (typeof VIDEO_SCALE_PERCENTAGES)[number];

/**
 * 画布里按 **G** 直接对视频执行的缩放比例（用户 2026-11-11 第 02 条：
 * 「对画布中的视频按 g，可直接执行将其视频大小缩放之百分之 60 的命令」）。
 *
 * 图片按 G 仍是原来的「99% 像素降采样覆盖」，两条路互不影响。
 */
export const VIDEO_SCALE_SHORTCUT_PERCENT = 60;

/**
 * 「这个视频模型能不能拿来超分」——只用来**预选**下拉框，不限制可选范围。
 *
 * 认：hfsyapi / 88API 的 `video-upscale`、Seedance `zhenzhen-upscaler`、
 * new-api 火山 MediaKit `volc-enhance-video-*`、聚算 Hub `seedvr2-7b`，
 * 以及渠道中文别名（「火山-超分-720p」）。
 */
export function isVideoUpscalerModel(model: string) {
    return /video[-_]?upscale|upscaler|zhenzhen-upscaler|volc[-_]?enhance|enhance[-_]?video|超分|视频增强|画质增强|(^|[^a-z])seedvr/i.test(
        model.trim(),
    );
}

/**
 * 模型名自带分辨率后缀就说明它是**固定档位**模型（`-720p` / `-1080p`），
 * 面板上的档位选择对它无效，UI 用来锁死并提示，别让用户以为选了 1080p 就出 1080p。
 */
export function upscaleResolutionFromModelName(model: string): VideoUpscaleResolution | "" {
    const matched = model.trim().match(/(?:^|[^0-9])(720|1080)\s*p(?:[^a-z0-9]|$)/i);
    if (matched) return `${matched[1]}p` as VideoUpscaleResolution;
    const k = model.trim().match(/(?:^|[^0-9])(2k|4k)(?:[^a-z0-9]|$)/i);
    if (k) return k[1].toLowerCase() as VideoUpscaleResolution;
    return "";
}

/** 生成面板 / 视频工具共用：模型名锁档优先，其次读 vquality / 清晰度文案，默认 1080p。 */
export function resolveUpscaleResolutionForRequest(model: string, vquality?: string): VideoUpscaleResolution {
    const locked = upscaleResolutionFromModelName(model);
    if (locked) return locked;
    const raw = String(vquality || "").trim().toLowerCase();
    if (/1440/.test(raw)) return "1440p";
    if (/\b4k\b|2160/.test(raw)) return "4k";
    if (/\b2k\b|qhd/.test(raw)) return "2k";
    if (/1080|fhd|high/.test(raw)) return "1080p";
    if (/720|hd/.test(raw)) return "720p";
    if (/480|sd/.test(raw)) return "480p";
    return "1080p";
}

const isLocalUrl = (url: string) => url.startsWith("blob:") || url.startsWith("data:");

/**
 * 取视频字节。顺序刻意排成「先本地、后网络」：
 *
 * 1. `blob:` / `data:` 直接读；
 * 2. **节点自己的 IndexedDB 副本**（`storageKey`）—— 这条最重要：远程直链（COS 签名地址）
 *    会过期、也可能不带 CORS 头，`<video>` 能播而 `fetch` 拿不到字节，于是裁段/取帧/缩放
 *    全都在「读视频」这一步就报错；
 * 3. 站点代理 `proxyMediaUrl(url)`；
 * 4. 原地址。
 *
 * 以前只有第 4 步（且直接 `fetch(proxyMediaUrl(url))`），所以视频能播放但工具一律失败。
 */
export async function loadVideoBlob(url: string, storageKey?: string): Promise<Blob> {
    if (!url && !storageKey) throw new Error("视频地址是空的（节点没有内容）");
    if (url && isLocalUrl(url)) {
        try {
            const response = await fetch(url);
            if (response.ok) {
                const blob = await response.blob();
                if (blob.size) return blob;
            }
        } catch {
            // blob URL 可能已被回收 —— 继续往下走 storageKey
        }
    }
    if (storageKey) {
        const local = await getMediaBlob(storageKey).catch(() => null);
        if (local && local.size) return local;
    }
    if (!url) throw new Error("视频地址是空的（节点没有内容）");
    /**
     * 存量节点里的本机网关成片（`127.0.0.1:17800/v1/files/x.mp4`）：直连打不通时按渠道公开地址
     * 再试一轮 —— 同一份字节经 Funnel 取得到，合并 / 超分 / 转录这些「读字节」的入口才不会因为
     * 地址不可移植而把老成片判死。候选见 `lib/media-portable.ts`。
     *
     * 🔴 两条硬约束（2026-11-30 用户报「合并视频节点无法播放读取 qf 成片」）：
     *   ① **loopback 未授权时不要先打它** —— Chrome 的 LNA 会让这条请求静默失败或挂住，
     *      合并导出要遍历十几段，每段挂几秒就是「卡死」。首选地址统一交给
     *      `preferPublicMediaUrl()`（授权正常回 loopback、未授权回公开入口），别在这里再定一套。
     *   ② **每一跳都要有超时** —— 原实现裸 `fetch(target)` 没有 signal，遇到黑洞地址
     *      整个导出流程就永远停在这一段。
     */
    const portable = portableMediaUrls(url).filter((item) => !isLocalNetworkUrl(item) || canUseLocalNetworkDirectly(item));
    const targets = Array.from(new Set([proxyMediaUrl(url), preferPublicMediaUrl(url), ...portable, url].filter(Boolean)));
    /**
     * 🔴 节点里存的是「本网关的公网入口」时，先花一秒问清楚 loopback 通不通（2026-11-30 第七次报障）。
     *
     * `preferPublicMediaUrl()` 是同步的：页面刚加载时可达性结论还是 `unknown`，它会原样返回公网地址。
     * 而 Funnel 要走 DERP 中继 —— 本机连不上任何 DERP 时，那条路的症状是「TCP 通、TLS 通、一个字节不回」，
     * 于是每段片子白等 120 s，合并节点表现就是「读不到 qf 成片」（同一份字节直连只要几十毫秒）。
     * 探到能直连就把它排到最前；探不到（LNA 没授权）就老实走公网，但下面会给公网入口加熔断。
     */
    if (isLocalGatewayPublicUrl(url)) {
        const local = downgradePublicGatewayUrl(url);
        if (local && local !== url) {
            const reach = await awaitLoopbackReachability(local, 1200);
            if (reach === "reachable") targets.unshift(local);
        }
    }
    let lastError = "";
    /** 本网关公网入口已确认「连得上但不回包」时，本轮剩下的片段别再各等 120 s（十几段就是一小时）。 */
    let localGatewayRelayDead = false;
    for (const target of targets) {
        if (localGatewayRelayDead && isLocalGatewayPublicUrl(target)) {
            lastError = "公网入口无响应（后续片段已跳过重试）";
            continue;
        }
        const controller = new AbortController();
        // 本机直连要么 10 ms 回来，要么永远不回来；公开入口要过 DERP 中继，放宽到 120 s。
        const budget = isLocalNetworkUrl(target) ? 15_000 : 120_000;
        const timer = setTimeout(() => controller.abort(), budget);
        try {
            const response = await fetch(target, { signal: controller.signal });
            if (!response.ok) {
                lastError = `HTTP ${response.status}`;
                continue;
            }
            const blob = await response.blob();
            if (blob.size) return blob;
            lastError = "返回 0 字节";
        } catch (error) {
            const aborted = error instanceof Error && error.name === "AbortError";
            lastError = aborted
                ? `超时（${Math.round(budget / 1000)}s）`
                : error instanceof Error
                  ? error.message
                  : String(error);
            if (aborted && isLocalGatewayPublicUrl(target)) localGatewayRelayDead = true;
        } finally {
            clearTimeout(timer);
        }
    }
    throw new Error(`读不到视频数据（${lastError || "所有地址都没取到字节"}）`);
}

/** 把 mediabunny 丢弃轨道的 reason 翻成一句能看懂的话（放进错误提示）。 */
function describeDiscarded(conversion: Conversion) {
    const items = (conversion.discardedTracks || []).map((item) => {
        const track = item?.track as { type?: string; codec?: string } | undefined;
        const kind = track?.type === "video" ? "视频轨" : track?.type === "audio" ? "音频轨" : "轨道";
        const codec = track?.codec ? ` ${String(track.codec)}` : "";
        const reason = String(item?.reason || "未知原因");
        return `${kind}${codec}（${reason}）`;
    });
    return items.length ? items.join("；") : "没有可用轨道";
}

function mp4Output() {
    return new Output({ format: new Mp4OutputFormat(), target: new BufferTarget() });
}

function toMp4Blob(output: Output<Mp4OutputFormat, BufferTarget>) {
    const buffer = output.target.buffer;
    if (!buffer || buffer.byteLength === 0) throw new Error("处理结果是空文件");
    return new Blob([buffer], { type: "video/mp4" });
}

/**
 * 裁段。
 *
 * 两级策略：先让 mediabunny **直接拷贝**（快、不掉画质）；`isValid === false` 或执行抛错
 * 才退到**强制转码**（慢，但剪点精确、能救 HEVC 之类没法直接拷进 mp4 的源）。
 * 以前只有第一级，所以遇到 `no_encodable_target_codec` / 非 mp4 源就整单失败，只会甩一句
 * “Unable to trim this video in the current browser”。
 */
export async function trimVideoBlob(blob: Blob, startSec: number, endSec: number, onProgress?: (progress: number) => void): Promise<Blob> {
    const start = Math.max(0, Number(startSec) || 0);
    const end = Math.max(start + 0.05, Number(endSec) || start + 0.05);
    const attempts: Array<{ label: string; options: Omit<ConversionOptions, "input" | "output"> }> = [
        { label: "直接拷贝", options: { trim: { start, end } } },
        {
            label: "强制转码",
            options: { trim: { start, end }, video: { forceTranscode: true }, audio: { forceTranscode: true } },
        },
    ];
    const failures: string[] = [];
    for (const attempt of attempts) {
        const input = new Input({ source: new BlobSource(blob), formats: ALL_FORMATS });
        const output = mp4Output();
        let conversion: Conversion;
        try {
            conversion = await Conversion.init({ input, output, ...attempt.options });
        } catch (error) {
            failures.push(`${attempt.label}：${error instanceof Error ? error.message : String(error)}`);
            continue;
        }
        if (!conversion.isValid) {
            failures.push(`${attempt.label}：${describeDiscarded(conversion)}`);
            continue;
        }
        if (onProgress) conversion.onProgress = (progress) => onProgress(progress);
        try {
            await conversion.execute();
            return toMp4Blob(output);
        } catch (error) {
            failures.push(`${attempt.label}：${error instanceof Error ? error.message : String(error)}`);
        }
    }
    throw new Error(`这个视频剪不了 —— ${failures.join("；")}`);
}

/** h264/yuv420 要求偶数边长，宁可少 1px 也别让编码器直接拒。 */
function toEven(value: number) {
    const safe = Math.max(2, Math.round(value));
    return safe % 2 === 0 ? safe : safe - 1;
}

export type VideoScaleResult = { blob: Blob; width: number; height: number; percent: number };

/**
 * 按原尺寸百分比缩放（**只缩不放**，放大请用「超分」）。
 *
 * 走 `process` + `processedWidth/Height`：每帧缩放到目标尺寸后重编码（H.264）。
 * 注意 `ConversionVideoOptions` 本身不带 width/height，缩放只能靠 process 手动做——
 * 不设 `processedWidth/Height` 的话编码器会按原尺寸配置，出来还是原分辨率。
 */
export async function scaleVideoBlob(blob: Blob, percent: number, onProgress?: (progress: number) => void): Promise<VideoScaleResult> {
    const ratio = Math.min(100, Math.max(5, Number(percent) || 50)) / 100;
    const input = new Input({ source: new BlobSource(blob), formats: ALL_FORMATS });
    const track = await input.getPrimaryVideoTrack();
    if (!track) throw new Error("这个文件里没有视频轨道");
    // 用异步版 `getDisplayWidth()`：同步 getter 已废弃，且在 metadata 未落地时会直接抛。
    const sourceWidth = Math.max(2, Number(await track.getDisplayWidth()) || 0);
    const sourceHeight = Math.max(2, Number(await track.getDisplayHeight()) || 0);
    const width = toEven(sourceWidth * ratio);
    const height = toEven(sourceHeight * ratio);
    const output = mp4Output();
    const conversion = await Conversion.init({
        input,
        output,
        video: {
            forceTranscode: true,
            process: (sample) => sample.transform({ width, height, fit: "fill" }),
            processedWidth: width,
            processedHeight: height,
        },
    });
    if (!conversion.isValid) {
        throw new Error(`这个视频缩放不了 —— ${describeDiscarded(conversion)}`);
    }
    if (onProgress) conversion.onProgress = (progress) => onProgress(progress);
    await conversion.execute();
    return { blob: toMp4Blob(output), width, height, percent: Math.round(ratio * 100) };
}

/** Capture a still frame at an absolute timestamp (seconds). */
export function extractVideoFrameDataUrl(url: string, timeSec: number): Promise<string | null> {
    if (!url) return Promise.resolve(null);
    return new Promise((resolve) => {
        const video = document.createElement("video");
        let settled = false;
        const finish = (value: string | null) => {
            if (settled) return;
            settled = true;
            video.removeAttribute("src");
            video.load();
            resolve(value);
        };
        const timer = window.setTimeout(() => finish(null), 12_000);
        video.crossOrigin = "anonymous";
        video.muted = true;
        video.playsInline = true;
        video.preload = "auto";
        video.onerror = () => {
            window.clearTimeout(timer);
            finish(null);
        };
        video.onloadedmetadata = () => {
            try {
                const duration = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 1;
                const target = Math.min(Math.max(0, timeSec), Math.max(0, duration - 0.05));
                video.currentTime = target;
            } catch {
                window.clearTimeout(timer);
                finish(null);
            }
        };
        video.onseeked = () => {
            try {
                const width = video.videoWidth || 640;
                const height = video.videoHeight || 360;
                const canvas = document.createElement("canvas");
                canvas.width = width;
                canvas.height = height;
                const context = canvas.getContext("2d");
                if (!context) {
                    window.clearTimeout(timer);
                    finish(null);
                    return;
                }
                context.drawImage(video, 0, 0, width, height);
                window.clearTimeout(timer);
                finish(canvas.toDataURL("image/jpeg", 0.92));
            } catch {
                window.clearTimeout(timer);
                finish(null);
            }
        };
        video.src = isLocalUrl(url) ? url : proxyMediaUrl(url);
    });
}

export function formatVideoClock(seconds: number) {
    const safe = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
    const whole = Math.floor(safe);
    const mins = Math.floor(whole / 60);
    const secs = whole % 60;
    const ms = Math.round((safe - whole) * 10);
    return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}.${ms}`;
}
