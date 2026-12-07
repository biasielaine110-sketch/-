/**
 * hfsyapi（`www.hfsyapi.cn`，New API 分支）的视频契约 —— 纯逻辑，不碰 axios，方便探针直接喂 JSON。
 *
 * 🔴 2026-12-07 真 Key 实测（这是本轮修的根因）：
 *   `POST /v1/videos` 对 `sd-*` / `video-upscale` 一律回
 *   `501 {"error":{"message":"API not implemented","code":"api_not_implemented"}}`
 *   —— 通用 OpenAI 形状在 hfsy **根本没有实现**，老代码就是这么坏的。
 *
 *   hfsy 真正的主视频端点是自建的一套：
 *     提交 `POST /v1/video/create`
 *     查询 `GET  /v1/video/query/{id}`
 *   实测 `/v1/video/create` 对 `sd-*`（含 `sd-2.5-flash-720-fixed`）、`wan-3.0-*`、
 *   `video-upscale` 都认（缺参时回「prompt为必填参数」而不是 404）。
 *
 * 提交成功（HTTP 200）：
 *   `{"id":"5435a8df...","status":"IN_PROGRESS","status_update_time":1796619693}`
 *
 * 🔴 提交**失败也是 HTTP 200**，body 是 `{"message":"…","success":false}` ——
 *   不看 `success` 字段就会把失败当成「拿到任务但没 id」，用户只看到一句没头没脑的失败。
 *
 * 查询成功：
 *   `{"data":{"id":"…","detail":{…},"status":"in_progress","progress":50,"status_update_time":…},"success":true}`
 * 查询失败（素材预检不过 / 上游失败）：
 *   `{"data":{"id":"…","detail":{…},"status":"failed"},"success":true,
 *     "fail_reason":"素材预检未通过：视频1时长为 3.00 秒，须在 4-60 秒之间；…"}`
 *   —— `fail_reason` 在 **`data` 的同级**（顶层），不在 `data` 里面。
 * 完成态成片在 **`data.video_url`**（与 `status`/`progress` 同级），另有一份副本在
 * `data.detail.url`。实测 `sd-2.5-flash-720-fixed` 与 `video-upscale` 两个任务都如此；
 * 没有 `result_url` 字段 —— 老代码按 `result_url` 取值会拿到空串。
 *
 * 文档：https://www.hfsyapi.cn/docs/api?model=sd-2.5-flash-720-fixed 、
 *      https://www.hfsyapi.cn/docs/api?model=video-upscale
 */

export function hfsyHostname(baseUrl: string): string {
    const raw = String(baseUrl || "").trim();
    if (!raw) return "";
    try {
        return new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`).hostname.toLowerCase();
    } catch {
        return "";
    }
}

/** hfsyapi（含子域）。导出给探针用。 */
export function isHfsyapiHost(baseUrl: string): boolean {
    const hostname = hfsyHostname(baseUrl);
    return hostname === "hfsyapi.cn" || hostname.endsWith(".hfsyapi.cn");
}

/** 走 `/v1/video/create` 的模型：`sd-*` 全族 + `video-upscale`。 */
export function isHfsyVideoCreateModel(model: string): boolean {
    const name = String(model || "").trim();
    if (!name) return false;
    return /^sd-/i.test(name) || /^video[-_]?upscale$/i.test(name);
}

/** `video-upscale`（超分，不吃 prompt）。 */
export function isHfsyUpscaleModel(model: string): boolean {
    return /^video[-_]?upscale$/i.test(String(model || "").trim());
}

export type HfsyVideoSpec = {
    /** 固定输出分辨率（模型名带档位时），空串表示由面板 `resolution` 决定。 */
    resolution: string;
    /** 面板可选分辨率档位。 */
    resolutions: string[];
    durationMin: number;
    durationMax: number;
    /** 面板展示用的秒数胶囊；提交时按 `durationMin..durationMax` 逐秒吸附。 */
    durationPills: number[];
    ratios: string[];
    maxImages: number;
    maxVideos: number;
    maxAudios: number;
    maxPromptChars: number;
    /** 超分：源视频时长 / 帧率门槛（hfsy 会做素材预检，不达标直接 failed）。 */
    sourceDurationMin?: number;
    sourceDurationMax?: number;
    sourceFpsMin?: number;
    sourceFpsMax?: number;
};

const HFSY_SD_RATIOS = ["16:9", "9:16", "4:3", "3:4", "1:1"] as const;

/** 从模型名取固定分辨率档（`sd-2.5-flash-720-fixed` → `720p`，`sd-2.5-pro-1080` → `1080p`）。 */
export function hfsyResolutionFromModelName(model: string): string {
    const name = String(model || "");
    // 🔴 实测 hfsy 的 sd 族既写 `-720p`，也写 `-720-fixed`（`p` 可省）——只认 `720p` 会漏掉半个族。
    const p = name.match(/(?:^|[^0-9])(480|720|1080)\s*p?(?:[^a-z0-9]|$)/i);
    if (p) return `${p[1]}p`;
    const k = name.match(/(?:^|[^0-9])(2k|4k)(?:[^a-z0-9]|$)/i);
    if (k) return k[1].toLowerCase();
    return "";
}

/** 文档给的白名单；名字里带档位的一律锁死。 */
export function hfsyVideoSpec(model: string): HfsyVideoSpec {
    const name = String(model || "").trim();
    const fixed = hfsyResolutionFromModelName(name);

    if (isHfsyUpscaleModel(name)) {
        return {
            resolution: "",
            // 🔴 2026-12-07 真 Key 实测：**只有 720p / 1080p / 4k**。
            // 传 `2k` 直接回 `{"message":"视频超分分辨率仅支持 720p、1080p、4k","success":false}`
            // —— 面板原来照着「通用超分」给了 2K 档，选了注定失败。
            resolutions: ["720p", "1080p", "4k"],
            durationMin: 4,
            durationMax: 60,
            durationPills: [5, 10, 15, 30, 60],
            ratios: [],
            maxImages: 0,
            maxVideos: 0,
            maxAudios: 0,
            maxPromptChars: 0,
            // 实测：视频1 须在 4-60 秒、24-60 FPS，否则 status=failed。
            sourceDurationMin: 4,
            sourceDurationMax: 60,
            sourceFpsMin: 24,
            sourceFpsMax: 60,
        };
    }

    // sd-* / wan-3.0-* 共用同一套：prompt ≤10000、duration 4-30 整数、多模态上限 10/5/5。
    return {
        resolution: fixed,
        resolutions: fixed ? [fixed] : ["480p", "720p", "1080p"],
        durationMin: 4,
        durationMax: 30,
        durationPills: [4, 5, 6, 8, 10, 12, 15, 20, 30],
        ratios: [...HFSY_SD_RATIOS],
        maxImages: 10,
        maxVideos: 5,
        maxAudios: 5,
        maxPromptChars: 10000,
    };
}

/** 画幅吸附：hfsy 只收文档那 5 个比值，别的值一律映射到最近的合法值。 */
export function snapHfsyRatio(spec: HfsyVideoSpec, size: string): string {
    const raw = String(size || "").trim();
    if (!spec.ratios.length) return "";
    if (spec.ratios.includes(raw)) return raw;
    const table: Record<string, string> = {
        "21:9": "16:9",
        "9:21": "9:16",
        "2:1": "16:9",
        "1:2": "9:16",
        "3:2": "16:9",
        "2:3": "9:16",
        "5:4": "4:3",
        "4:5": "3:4",
        "1:1": "1:1",
    };
    if (table[raw] && spec.ratios.includes(table[raw])) return table[raw];
    // 别的写法（`1280x720` / `720p` / `landscape`）按数字比推。
    const dim = raw.match(/^(\d+)\s*[x×]\s*(\d+)$/i);
    if (dim) {
        const w = Number(dim[1]);
        const h = Number(dim[2]);
        if (w > 0 && h > 0) {
            const ratio = w / h;
            if (ratio > 1.5) return "16:9";
            if (ratio < 0.67) return "9:16";
            if (ratio > 1.15) return "4:3";
            if (ratio < 0.87) return "3:4";
            return "1:1";
        }
    }
    if (/portrait|竖/i.test(raw)) return "9:16";
    if (/landscape|横/i.test(raw)) return "16:9";
    return spec.ratios[0];
}

/** 画幅 → `orientation`（必填字段）。 */
export function hfsyOrientation(ratio: string): "landscape" | "portrait" {
    const r = String(ratio || "");
    if (!r) return "landscape";
    const dim = r.match(/^(\d+)\s*[x×]\s*(\d+)$/i);
    if (dim) return Number(dim[1]) >= Number(dim[2]) ? "landscape" : "portrait";
    const pair = r.match(/^(\d+(?:\.\d+)?)\s*:\s*(\d+(?:\.\d+)?)$/);
    if (pair) return Number(pair[1]) >= Number(pair[2]) ? "landscape" : "portrait";
    return /portrait|竖/i.test(r) ? "portrait" : "landscape";
}

/** 时长吸附：4–30 整数、逐秒都收（文档是整数区间，不是稀疏档位）。 */
export function snapHfsyDuration(spec: HfsyVideoSpec, seconds: string | number): number {
    const n = Math.round(Number(String(seconds ?? "").replace(/[^\d.]/g, "")));
    if (!Number.isFinite(n) || n <= 0) return spec.durationMin;
    return Math.min(spec.durationMax, Math.max(spec.durationMin, n));
}

export function normalizeHfsyResolution(value: string): string {
    const raw = String(value || "").trim().toLowerCase();
    if (/^(480|720|1080)$/.test(raw)) return `${raw}p`;
    if (/^(480p|720p|1080p|2k|4k|1440p|2160p)$/.test(raw)) {
        if (raw === "1440p") return "2k";
        if (raw === "2160p") return "4k";
        return raw;
    }
    return "";
}

export type HfsyVideoCreateInput = {
    model: string;
    prompt: string;
    ratio: string;
    duration: number;
    imageUrls?: string[];
    audioUrls?: string[];
    videoUrls?: string[];
    startImageUrl?: string;
    endImageUrl?: string;
};

/**
 * 构造 `POST /v1/video/create` 的请求体。
 *
 * 🔴 只发文档声明过的字段：`uploaded media must be referenced with @`
 *   （prompt 里要写 `@image1` / `@video1` / `@audio1`，否则参考素材不生效）。
 * 🔴 首尾帧模式下文档明确「不要用 images/videos/audios/ratio」，比例由首帧决定，
 *   所以有 `startImageUrl` 时只发首尾帧 + orientation。
 */
export function buildHfsyVideoCreateBody(input: HfsyVideoCreateInput): Record<string, unknown> {
    const spec = hfsyVideoSpec(input.model);
    const ratio = snapHfsyRatio(spec, input.ratio);
    const body: Record<string, unknown> = {
        model: String(input.model || "").trim(),
        prompt: String(input.prompt || "").trim().slice(0, spec.maxPromptChars),
        orientation: hfsyOrientation(ratio || input.ratio),
        duration: snapHfsyDuration(spec, input.duration),
    };

    const start = String(input.startImageUrl || "").trim();
    const end = String(input.endImageUrl || "").trim();
    if (start) {
        body.start_image_url = start;
        if (end) body.end_image_url = end;
        return body;
    }

    if (ratio) body.ratio = ratio;
    const images = (input.imageUrls || []).filter(Boolean).slice(0, spec.maxImages);
    if (images.length) body.images = images;
    const videos = (input.videoUrls || []).filter(Boolean).slice(0, spec.maxVideos);
    if (videos.length) body.videos = videos;
    const audios = (input.audioUrls || []).filter(Boolean).slice(0, spec.maxAudios);
    if (audios.length) body.audios = audios;
    return body;
}

/** 超分请求体：`{model, video_url, resolution}`，**绝不能带 prompt**（实测直接回「视频超分不支持参数 prompt」）。 */
export function buildHfsyUpscaleBody(input: { model: string; videoUrl: string; resolution: string }): Record<string, unknown> {
    const spec = hfsyVideoSpec(input.model);
    const wanted = normalizeHfsyResolution(input.resolution);
    // 上游不支持的档位就近收敛：2K 往下降 1080p（别静默跳到更贵的 4K），其余走最高档。
    const fallback = wanted === "2k" ? "1080p" : spec.resolutions[spec.resolutions.length - 1] || "1080p";
    const resolution = spec.resolutions.includes(wanted) ? wanted : fallback;
    return { model: String(input.model || "video-upscale").trim(), video_url: String(input.videoUrl || "").trim(), resolution };
}

function pickString(source: Record<string, unknown> | null | undefined, keys: string[]): string {
    if (!source) return "";
    for (const key of keys) {
        const value = source[key];
        if (typeof value === "string" && value.trim()) return value.trim();
    }
    return "";
}

/** 提交响应里的错误（`success:false` + `message`，HTTP 仍是 200）。 */
export function readHfsySubmitError(payload: unknown): string {
    if (!payload || typeof payload !== "object") return "";
    const record = payload as Record<string, unknown>;
    if (record.success === true) return "";
    const message = pickString(record, ["message", "error", "msg"]);
    if (record.success === false) return message || "提交失败";
    // 少数错误直接回 `{code, message}`（没有 success 字段）。
    const code = record.code;
    if (code !== undefined && code !== 0 && code !== "0" && code !== 200 && code !== "200") {
        return message || String(code);
    }
    return "";
}

/** 提交成功后拿 id（`{id}` / `data.id` / `task_id`）。 */
export function readHfsyTaskId(payload: unknown): string {
    if (!payload || typeof payload !== "object") return "";
    const record = payload as Record<string, unknown>;
    const direct = pickString(record, ["id", "task_id"]);
    if (direct) return direct;
    const data = record.data;
    if (data && typeof data === "object") return pickString(data as Record<string, unknown>, ["id", "task_id"]);
    return "";
}

export type HfsyTaskState = {
    status: "pending" | "completed" | "failed";
    progress?: number;
    url?: string;
    error?: string;
};

/**
 * 解析 `GET /v1/video/query/{id}`。
 * 🔴 `fail_reason` 在**顶层**（`data` 的同级），不在 `data` 里。
 */
export function readHfsyTaskState(payload: unknown): HfsyTaskState {
    if (!payload || typeof payload !== "object") return { status: "pending" };
    const root = payload as Record<string, unknown>;
    const data = (root.data && typeof root.data === "object" ? root.data : root) as Record<string, unknown>;
    const raw = String(data.status || root.status || "").toLowerCase();
    const progressRaw = Number(String(data.progress ?? root.progress ?? "").replace("%", ""));
    const progress = Number.isFinite(progressRaw) ? progressRaw : undefined;

    const failReason = pickString(root, ["fail_reason", "failReason"]) || pickString(data, ["fail_reason", "failReason"]);
    // 🔴 实测完成态：`data.video_url`（与 status/progress 同级）；`data.detail.url` 是同一份副本。
    //    老代码只认 `result_url` → 永远拿到空串，用户看到「任务已完成但没拿到成片地址」。
    const detail = data.detail && typeof data.detail === "object" ? (data.detail as Record<string, unknown>) : null;
    const url =
        pickString(data, ["video_url", "result_url", "url", "download_url", "content_url"]) ||
        pickString(detail, ["video_url", "result_url", "url", "download_url", "content_url"]) ||
        pickString(root, ["video_url", "result_url", "url", "download_url", "content_url"]);

    if (raw === "failed" || raw === "failure" || raw === "error") {
        return { status: "failed", progress, error: failReason || pickString(data, ["message", "error"]) || "视频生成失败" };
    }
    if (raw === "completed" || raw === "success" || raw === "succeeded") {
        if (url) return { status: "completed", progress: 100, url };
        // 完成但没有直链：交给上层再试 `/v1/video/query/{id}` 的 content 或报缺链。
        return { status: "failed", progress: 100, error: failReason || "任务已完成但没拿到成片地址" };
    }
    return { status: "pending", progress };
}

/** 翻译 hfsy 的常见报错（中文直出，不做二次包装）。 */
export function explainHfsyError(message: string): string {
    const text = String(message || "").trim();
    if (!text) return "";
    if (/API not implemented/i.test(text)) {
        return `${text}\n（hfsy 的通用 /v1/videos 没实现，视频要走 /v1/video/create；这条模型可能不在该端点支持范围内）`;
    }
    if (/素材预检未通过/.test(text)) {
        return `${text}\n（超分源视频必须 4–60 秒、24–60 FPS，且公网可读）`;
    }
    if (/无法下载输入视频/.test(text)) {
        return `${text}\n（上游拉不到这条源视频：换成能公网直读的地址，或让画布重新上传一份）`;
    }
    if (/不支持参数 prompt/.test(text)) {
        return `${text}\n（video-upscale 不吃 prompt，面板上不要填提示词）`;
    }
    if (/未配置模型.*上游模型映射/.test(text)) {
        return `${text}\n（这个模型在 hfsy 侧还没配上游通道，换同族的另一个档位试）`;
    }
    return text;
}
