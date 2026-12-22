/**
 * AI Masker（`vip.aimasker.com`）视频 / 音频协议层 —— 2026-12-08 接入；音频 2026-12-13
 * 静态兜底已登记：
 *   wan-3.0-nn / wan3.0-cc / happywan-th-480-nn / happywan-hh /
 *   sd2.5-flash-t-hh / sd2.5-flash-nn / sd2.0-fast-t-hh /
 *   magi2-nx20 / magi2-ww-15s / kling4.0-nn / minimax-h3-id /
 *   gemini-omni-1.2-flash / vidu-q4-mw
 *   音频：aim-seed-audio-1.5 → POST /v1/audios + GET /v1/audios/{id}（见 audio.ts）
 *
 * 契约来源：① 站内文档 `/downloads/aimasker-api-guide.md`（公开可下）；② SPA 主包里内嵌的
 * 新版文档《模型 API 接入（apicompat165）》；③ 匿名探测返回的错误形状 + CORS 实测。
 * 几条必须记住的：
 *
 *   目录  GET /v1/models?intake=open        ← **必须带用户自己的 Bearer**（匿名 401）
 *         data[].id 是本站模型代码；规格全在 `capabilities`：
 *           durations[] / resolutions[] / ratios[] / maxImages / maxVideos / maxAudio /
 *           minImages / maxReferences / maxPromptChars / generationModes
 *         **这是唯一权威的规格来源**，静态表只兜底（面板打开时会预取一次缓存）。
 *
 *   素材  references 每项 **url / file / assetId 三选一**（官方 guide 2026-04 口径）：
 *         · 推荐：`POST /v1/videos` 的 `metadata.references[].url` 直接交公网 HTTPS，
 *           受理后后台自己准备素材，前端立刻拿到任务 id —— 不必先卡在导入轮询上。
 *         · 兜底：`POST /api/v1/assets`（路径带 `/api`，不是 `/v1`）URL 导入 → 轮询
 *           `/api/v1/asset-imports/{import_id}` 到 `ready` 拿 UUID，再按 `assetId` 提交。
 *           仅当上游明确拒收 url 引用时才走这条。
 *
 *   提交  POST /v1/videos
 *         · Header `Idempotency-Key`（每个逻辑任务唯一；同键同参重试不二次扣费）
 *         · body：`{model, prompt, seconds, metadata:{resolution, ratio, references[]}}`
 *         · `references` 每项 `{type, role, url|assetId}`（同项只填一种来源）
 *         · `generation_mode` 可省略（由素材推导），`audio` 省略即上游默认 —— 两者都不发
 *
 *   查询  GET /v1/videos/{id}               → status: queued / in_progress / completed / failed
 *         completed 读 `video_url`（双链模型另有 official_url / r2_url）；failed 读 error.message
 *
 *   音频  POST /v1/audios + GET /v1/audios/{id}（官方 guide 推荐；旧 /api/v1/tasks 仍可用）
 *         · body：`{model:aim-seed-audio-1.5, prompt, title?, references?}`（省略 mode=audio_generation）
 *         · references：`{type:"audio", url, label}`；Header `Idempotency-Key`
 *         · completed 读 `audio_url` / `outputs[].content_url`，或 GET /v1/audios/{id}/content
 *
 *   取片  `video_url` 是第三方直链，🔴 **不能带本站 Authorization**，也不要走 `buildApiUrl`
 *         （见 `video.ts` 的 `pollAimaskerVideoTask`）。
 *
 * 🔴 CORS 实测（2026-12-08）：`OPTIONS /v1/videos` 直接回 **401 且没有任何 `Access-Control-*`
 *    响应头** —— 浏览器直连连预检都过不去。所有请求（目录 / 素材 / 提交 / 轮询）必须走本站
 *    `/api/proxy`；`video_url` 是第三方 CDN，走 `proxyMediaUrl`（只在需要时才套）。
 *
 * 这里只放**纯逻辑**（谓词 / 规格表 / 请求体 / 响应解析），不碰 axios —— 探针可以直接喂 JSON。
 */

/** `aim-video-*` 这类模型 id 是不是 AiMasker 的货（被聚合站转卖时 host 不是 aimasker，规格仍认 id）。 */
export function isAimaskerModelName(model: string): boolean {
    const id = aimaskerModelId(model).toLowerCase();
    return /^aim[-_]/i.test(id);
}

/** `https://vip.aimasker.com`、`aimasker.com`、带 `/v1` 的写法都算。 */
export function isAimaskerVideoHost(baseUrl: string): boolean {
    const raw = String(baseUrl || "").trim();
    if (!raw) return false;
    try {
        const host = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`).hostname.toLowerCase();
        return host === "aimasker.com" || host.endsWith(".aimasker.com");
    } catch {
        return /(^|\/\/|\.)aimasker\.com(\/|:|$)/i.test(raw);
    }
}

/**
 * 把渠道里填的名字归一：`ch_xxx::aim-video-…` 先剥渠道前缀，`@造型` 之类变体后缀也剥掉。
 * 面板传进来的值在画布上是 `ch_xxx::aim-video-wan-3.0-nn`，不剥前缀静态表就查不到。
 */
export function aimaskerModelId(model: string): string {
    const raw = String(model || "").trim();
    const decoded = raw.includes("::") ? raw.slice(raw.lastIndexOf("::") + 2) : raw;
    const bare = decoded.includes("@") ? decoded.slice(0, decoded.indexOf("@")) : decoded;
    return bare.trim();
}

/**
 * 只取站点 origin 再拼路径。`/api/v1/...` 不能走 `buildApiUrl`（它会补 `/v1`，拼成 `/v1/api/v1/...` 404）。
 * 返回绝对 URL，**不含**代理包装 —— 调用方按需套 `forceProxyApiUrl`。
 */
export function aimaskerAbsoluteUrl(baseUrl: string, path: string): string {
    const raw = String(baseUrl || "").trim();
    let origin = raw.replace(/\/+$/, "");
    try {
        const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`);
        origin = `${url.protocol}//${url.host}`;
    } catch {
        origin = origin.replace(/\/api\/v\d+[a-z0-9._-]*$/i, "").replace(/\/v\d+[a-z0-9._-]*$/i, "");
    }
    const suffix = path.startsWith("/") ? path : `/${path}`;
    return `${origin}${suffix}`;
}

// ════════════════════════════════════════════════════════════════════════════════════════
// 模型规格
// ════════════════════════════════════════════════════════════════════════════════════════

export type AimaskerVideoSpec = {
    /** 真正提交给上游的 model id（`aim-video-…`）。 */
    submitModel: string;
    resolution: string;
    resolutions: string[];
    durationMin: number;
    durationMax: number;
    /** 目录给了逐秒档位就用它（提交吸附的唯一依据）；否则按 min..max 夹住。 */
    durations?: number[];
    /** 面板上摆哪几颗秒数胶囊（只是展示用，不影响吸附；缺省按 `durations` 全铺）。 */
    durationPills?: number[];
    durationFallback: number;
    ratios: string[];
    maxImages: number;
    maxAudios: number;
    maxVideos: number;
    maxPromptChars: number;
};

/**
 * 静态兜底画幅。用户没给这三款的画幅白名单，站内文档示例只出现 16:9；
 * 这里按国内视频模型最常见的一组给宽，**真值一律由 `GET /v1/models?intake=open` 覆盖**
 * （该接口只要是有效 Key 就能读，比灰苗的匿名 401 靠谱得多）。
 */
const AIMASKER_RATIOS = ["16:9", "9:16", "1:1", "4:3", "3:4"];
/** 含 21:9 的六档（sd2.5-flash-nn 等）。 */
const AIMASKER_RATIOS_WITH_CINEMATIC = ["16:9", "4:3", "1:1", "3:4", "9:16", "21:9"];
/** happywan-th-480-nn：无 1:1，有 21:9。 */
const AIMASKER_RATIOS_HAPPYWAN_TH = ["16:9", "9:16", "4:3", "3:4", "21:9"];
/** Gemini Omni Flash：仅竖/横两档。 */
const AIMASKER_RATIOS_OMNI = ["9:16", "16:9"];
/** Vidu Q4：无 1:1。 */
const AIMASKER_RATIOS_VIDU = ["16:9", "9:16", "4:3", "3:4"];

/** `[min..max]` 的逐秒区间（这三款的 duration 都是整数秒）。 */
function durationRange(min: number, max: number): number[] {
    const out: number[] = [];
    for (let value = min; value <= max; value += 1) out.push(value);
    return out;
}

function kling45Spec(submitModel: string, ratios: string[]): AimaskerVideoSpec {
    return {
        submitModel,
        resolution: "720p",
        resolutions: ["720p"],
        durationMin: 4,
        durationMax: 45,
        durations: durationRange(4, 45),
        durationPills: [4, 5, 6, 8, 10, 12, 15, 20, 25, 30, 35, 40, 45],
        durationFallback: 5,
        ratios,
        maxImages: 2,
        maxVideos: 0,
        maxAudios: 0,
        maxPromptChars: 20000,
    };
}

/**
 * 静态兜底表 —— 用户点名口径（实时目录优先覆盖）：
 *
 *   aim-video-wan-3.0-nn              480p              / 4–20s
 *   aim-video-wan3.0-cc               480p/720p/1080p   / 5–30s
 *   aim-video-happywan-th-480-nn      480p              / 4–15s（无 1:1，含 21:9）
 *   aim-video--happywan-hh            480p              / 4–45s（官方双连字符 id）
 *   aim-video-sd2.5-flash-t-hh        480p/720p         / 4–30s
 *   aim-video-sd2.5-flash-nn          720p              / 5–30s（六档含 21:9）
 *   aim-video-sd2.0-fast-t-hh         480p/720p         / 4–15s
 *   aim-video-magi2-nx20              1080p             / 4–12s
 *   aim-video-magi2-ww-15s            1080p             / 5–15s
 *   aim-video-kling4.0-nn             720p              / 4–30s
 *   aim-video-minimax-h3-id           768p/1440p        / 5–15s
 *   aim-gemini-omni-1.2-flash         720p/1080p        / 3–15s（仅 9:16·16:9；参考仅图片）
 *   aim-video-vidu-q4-mw              480p/720p/1080p   / 2–16s（16:9·9:16·4:3·3:4）
 *
 * 🔴 参考素材上限（maxImages / maxAudios / maxVideos）用户没给，按「给宽」兜底：
 *    站点目录拿不到时宁可放宽，提交真超限上游会明确报错，不会静默丢素材。
 *    真值由 `applyAimaskerLiveModel` 用实时目录覆盖。
 */
const AIMASKER_CATALOG_VIDEO_SPECS: Record<string, AimaskerVideoSpec> = {
    "aim-video-wan-3.0-nn": {
        submitModel: "aim-video-wan-3.0-nn",
        resolution: "480p",
        resolutions: ["480p"],
        durationMin: 4,
        durationMax: 20,
        durations: durationRange(4, 20),
        durationPills: [4, 5, 6, 8, 10, 12, 15, 20],
        durationFallback: 5,
        ratios: AIMASKER_RATIOS,
        maxImages: 9,
        maxAudios: 3,
        maxVideos: 3,
        maxPromptChars: 20000,
    },
    "aim-video-wan3.0-cc": {
        submitModel: "aim-video-wan3.0-cc",
        resolution: "720p",
        resolutions: ["480p", "720p", "1080p"],
        durationMin: 5,
        durationMax: 30,
        durations: durationRange(5, 30),
        durationPills: [5, 6, 8, 10, 12, 15, 20, 25, 30],
        durationFallback: 5,
        ratios: AIMASKER_RATIOS,
        maxImages: 9,
        maxAudios: 3,
        maxVideos: 3,
        maxPromptChars: 20000,
    },
    "aim-video-happywan-th-480-nn": {
        submitModel: "aim-video-happywan-th-480-nn",
        resolution: "480p",
        resolutions: ["480p"],
        durationMin: 4,
        durationMax: 15,
        durations: durationRange(4, 15),
        durationPills: [4, 5, 6, 8, 10, 12, 15],
        durationFallback: 5,
        ratios: AIMASKER_RATIOS_HAPPYWAN_TH,
        maxImages: 9,
        maxAudios: 3,
        maxVideos: 3,
        maxPromptChars: 20000,
    },
    // 官方 id 为双连字符 `aim-video--happywan-hh`（4–45s / 480p）。
    "aim-video--happywan-hh": {
        submitModel: "aim-video--happywan-hh",
        resolution: "480p",
        resolutions: ["480p"],
        durationMin: 4,
        durationMax: 45,
        durations: durationRange(4, 45),
        durationPills: [4, 5, 6, 8, 10, 12, 15, 20, 25, 30, 35, 40, 45],
        durationFallback: 5,
        ratios: AIMASKER_RATIOS,
        maxImages: 9,
        maxAudios: 3,
        maxVideos: 3,
        maxPromptChars: 20000,
    },
    "aim-video-happywan-hh": {
        submitModel: "aim-video--happywan-hh",
        resolution: "480p",
        resolutions: ["480p"],
        durationMin: 4,
        durationMax: 45,
        durations: durationRange(4, 45),
        durationPills: [4, 5, 6, 8, 10, 12, 15, 20, 25, 30, 35, 40, 45],
        durationFallback: 5,
        ratios: AIMASKER_RATIOS,
        maxImages: 9,
        maxAudios: 3,
        maxVideos: 3,
        maxPromptChars: 20000,
    },
    "aim-video-sd2.5-flash-t-hh": {
        submitModel: "aim-video-sd2.5-flash-t-hh",
        resolution: "720p",
        resolutions: ["480p", "720p"],
        durationMin: 4,
        durationMax: 30,
        durations: durationRange(4, 30),
        durationPills: [4, 5, 6, 8, 10, 12, 15, 20, 25, 30],
        durationFallback: 5,
        ratios: AIMASKER_RATIOS,
        maxImages: 9,
        maxAudios: 3,
        maxVideos: 3,
        maxPromptChars: 20000,
    },
    "aim-video-sd2.5-flash-nn": {
        submitModel: "aim-video-sd2.5-flash-nn",
        resolution: "720p",
        resolutions: ["720p"],
        durationMin: 5,
        durationMax: 30,
        durations: durationRange(5, 30),
        durationPills: [5, 6, 8, 10, 12, 15, 20, 25, 30],
        durationFallback: 5,
        ratios: AIMASKER_RATIOS_WITH_CINEMATIC,
        maxImages: 9,
        maxAudios: 3,
        maxVideos: 3,
        maxPromptChars: 20000,
    },
    "aim-video-sd2.0-fast-t-hh": {
        submitModel: "aim-video-sd2.0-fast-t-hh",
        resolution: "720p",
        resolutions: ["480p", "720p"],
        durationMin: 4,
        durationMax: 15,
        durations: durationRange(4, 15),
        durationPills: [4, 5, 6, 8, 10, 12, 15],
        durationFallback: 5,
        ratios: AIMASKER_RATIOS,
        maxImages: 9,
        maxAudios: 3,
        maxVideos: 3,
        maxPromptChars: 20000,
    },
    "aim-video-magi2-nx20": {
        submitModel: "aim-video-magi2-nx20",
        resolution: "1080p",
        resolutions: ["1080p"],
        durationMin: 4,
        durationMax: 12,
        durations: durationRange(4, 12),
        durationPills: [4, 5, 6, 8, 10, 12],
        durationFallback: 5,
        ratios: AIMASKER_RATIOS,
        maxImages: 9,
        maxAudios: 3,
        maxVideos: 3,
        maxPromptChars: 20000,
    },
    "aim-video-magi2-ww-15s": {
        submitModel: "aim-video-magi2-ww-15s",
        resolution: "1080p",
        resolutions: ["1080p"],
        durationMin: 5,
        durationMax: 15,
        durations: durationRange(5, 15),
        durationPills: [5, 6, 8, 10, 12, 15],
        durationFallback: 5,
        ratios: AIMASKER_RATIOS,
        maxImages: 9,
        maxAudios: 3,
        maxVideos: 3,
        maxPromptChars: 20000,
    },
    "aim-video-kling4.5-nx45": kling45Spec("aim-video-kling4.5-nx45", AIMASKER_RATIOS_WITH_CINEMATIC),
    "aim-video-kling4.5-wws": kling45Spec("aim-video-kling4.5-wws", ["16:9", "9:16", "4:3", "3:4", "21:9"]),
    "aim-video-kling4.0-nn": {
        submitModel: "aim-video-kling4.0-nn",
        resolution: "720p",
        resolutions: ["720p"],
        durationMin: 4,
        durationMax: 30,
        durations: durationRange(4, 30),
        durationPills: [4, 5, 6, 8, 10, 12, 15, 20, 25, 30],
        durationFallback: 5,
        ratios: AIMASKER_RATIOS,
        maxImages: 9,
        maxAudios: 3,
        maxVideos: 3,
        maxPromptChars: 20000,
    },
    "aim-video-minimax-h3-id": {
        submitModel: "aim-video-minimax-h3-id",
        resolution: "768p",
        resolutions: ["768p", "1440p"],
        durationMin: 5,
        durationMax: 15,
        durations: durationRange(5, 15),
        durationPills: [5, 6, 8, 10, 12, 15],
        durationFallback: 5,
        ratios: AIMASKER_RATIOS,
        maxImages: 9,
        maxAudios: 3,
        maxVideos: 3,
        maxPromptChars: 20000,
    },
    // 官方示例模型；参考素材仅图片（guide：Omni Flash）。
    "aim-gemini-omni-1.2-flash": {
        submitModel: "aim-gemini-omni-1.2-flash",
        resolution: "720p",
        resolutions: ["720p", "1080p"],
        durationMin: 3,
        durationMax: 15,
        durations: durationRange(3, 15),
        durationPills: [3, 4, 5, 6, 8, 10, 12, 15],
        durationFallback: 4,
        ratios: AIMASKER_RATIOS_OMNI,
        maxImages: 9,
        maxAudios: 0,
        maxVideos: 0,
        maxPromptChars: 20000,
    },
    "aim-video-vidu-q4-mw": {
        submitModel: "aim-video-vidu-q4-mw",
        resolution: "720p",
        resolutions: ["1080p", "720p", "480p"],
        durationMin: 2,
        durationMax: 16,
        durations: durationRange(2, 16),
        durationPills: [2, 3, 4, 5, 6, 8, 10, 12, 15, 16],
        durationFallback: 5,
        ratios: AIMASKER_RATIOS_VIDU,
        maxImages: 9,
        maxAudios: 3,
        maxVideos: 3,
        maxPromptChars: 20000,
    },
};

/** 名字里带的清晰度档（480p / 720p / 768p / 1080p / 1440p / 2k）。 */
function resolutionFromName(name: string): string {
    const text = name.toLowerCase();
    if (/\b2k\b|[-_ ]2k[-_ ]|2k$/.test(text)) return "2k";
    if (/1440/.test(text)) return "1440p";
    if (/1080/.test(text)) return "1080p";
    if (/768/.test(text)) return "768p";
    if (/720/.test(text)) return "720p";
    if (/480/.test(text)) return "480p";
    return "720p";
}

function aimaskerFamilyFallback(name: string): Partial<AimaskerVideoSpec> | null {
    // Seedance 2.5 Flash NN：720p、5–30s、六档含 21:9（比 t-hh 更窄）。
    if (/sd2\.5[-_]?flash[-_]?nn|seedance[-_]?2\.5[-_]?flash[-_]?nn/i.test(name)) {
        return {
            resolution: "720p",
            resolutions: ["720p"],
            durationMin: 5,
            durationMax: 30,
            durations: durationRange(5, 30),
            durationPills: [5, 6, 8, 10, 12, 15, 20, 25, 30],
            durationFallback: 5,
            ratios: AIMASKER_RATIOS_WITH_CINEMATIC,
        };
    }
    // Seedance 2.5 Flash 系（t-hh 等）：480p/720p、4–30s。
    if (/sd2\.5[-_]?flash|seedance[-_]?2\.5[-_]?flash|sd[-_]?2\.5[-_]?flash/i.test(name)) {
        return {
            resolution: "720p",
            resolutions: ["480p", "720p"],
            durationMin: 4,
            durationMax: 30,
            durations: durationRange(4, 30),
            durationPills: [4, 5, 6, 8, 10, 12, 15, 20, 25, 30],
            durationFallback: 5,
        };
    }
    // Seedance 2.0 Fast 系：480p/720p、4–15s。
    if (/sd2\.0[-_]?fast|seedance[-_]?2\.0[-_]?fast|sd[-_]?2\.0[-_]?fast/i.test(name)) {
        return {
            resolution: "720p",
            resolutions: ["480p", "720p"],
            durationMin: 4,
            durationMax: 15,
            durations: durationRange(4, 15),
            durationPills: [4, 5, 6, 8, 10, 12, 15],
            durationFallback: 5,
        };
    }
    // Magi 2 ww-15s：1080p、5–15s。
    if (/magi[-_]?2[-_]?ww[-_]?15|magi[-_]?2.*15s/i.test(name)) {
        return {
            resolution: "1080p",
            resolutions: ["1080p"],
            durationMin: 5,
            durationMax: 15,
            durations: durationRange(5, 15),
            durationPills: [5, 6, 8, 10, 12, 15],
            durationFallback: 5,
            ratios: AIMASKER_RATIOS,
        };
    }
    // Magi 2：1080p、4–12s。
    if (/magi[-_]?2/i.test(name)) {
        return {
            resolution: "1080p",
            resolutions: ["1080p"],
            durationMin: 4,
            durationMax: 12,
            durations: durationRange(4, 12),
            durationPills: [4, 5, 6, 8, 10, 12],
            durationFallback: 5,
        };
    }
    // HappyWan TH 480：480p、4–15s、无 1:1。
    if (/happywan[-_]?th[-_]?480|happywan[-_]?th/i.test(name)) {
        return {
            resolution: "480p",
            resolutions: ["480p"],
            durationMin: 4,
            durationMax: 15,
            durations: durationRange(4, 15),
            durationPills: [4, 5, 6, 8, 10, 12, 15],
            durationFallback: 5,
            ratios: AIMASKER_RATIOS_HAPPYWAN_TH,
        };
    }
    // Kling 4.0：720p、4–30s。
    if (/kling[-_]?4/i.test(name)) {
        return {
            resolution: "720p",
            resolutions: ["720p"],
            durationMin: 4,
            durationMax: 30,
            durations: durationRange(4, 30),
            durationPills: [4, 5, 6, 8, 10, 12, 15, 20, 25, 30],
            durationFallback: 5,
        };
    }
    // MiniMax H3（Aimasker id 系）：768p/1440p、5–15s。
    if (/minimax[-_]?h3/i.test(name)) {
        return {
            resolution: "768p",
            resolutions: ["768p", "1440p"],
            durationMin: 5,
            durationMax: 15,
            durations: durationRange(5, 15),
            durationPills: [5, 6, 8, 10, 12, 15],
            durationFallback: 5,
        };
    }
    // HappyWan HH：480p、4–45s（官方 id `aim-video--happywan-hh`）。
    if (/happywan[-_]?hh/i.test(name)) {
        return {
            resolution: "480p",
            resolutions: ["480p"],
            durationMin: 4,
            durationMax: 45,
            durations: durationRange(4, 45),
            durationPills: [4, 5, 6, 8, 10, 12, 15, 20, 25, 30, 35, 40, 45],
            durationFallback: 5,
        };
    }
    // Gemini Omni Flash：720p/1080p、3–15s、仅 9:16·16:9；参考仅图片。
    if (/gemini[-_]?omni|omni[-_]?1\.?2[-_]?flash/i.test(name)) {
        return {
            resolution: "720p",
            resolutions: ["720p", "1080p"],
            durationMin: 3,
            durationMax: 15,
            durations: durationRange(3, 15),
            durationPills: [3, 4, 5, 6, 8, 10, 12, 15],
            durationFallback: 4,
            ratios: AIMASKER_RATIOS_OMNI,
            maxImages: 9,
            maxAudios: 0,
            maxVideos: 0,
        };
    }
    // Vidu Q4：480p/720p/1080p、2–16s、无 1:1。
    if (/vidu[-_]?q4/i.test(name)) {
        return {
            resolution: "720p",
            resolutions: ["1080p", "720p", "480p"],
            durationMin: 2,
            durationMax: 16,
            durations: durationRange(2, 16),
            durationPills: [2, 3, 4, 5, 6, 8, 10, 12, 15, 16],
            durationFallback: 5,
            ratios: AIMASKER_RATIOS_VIDU,
        };
    }
    return null;
}

/** 名字推导（目录拿不到时的兜底；永不返回 null）。 */
function aimaskerSpecFromModelName(model: string): AimaskerVideoSpec {
    const id = aimaskerModelId(model);
    const name = id.toLowerCase();
    const family = aimaskerFamilyFallback(name);
    if (family) {
        return {
            submitModel: id,
            resolution: family.resolution || "720p",
            resolutions: family.resolutions?.length ? family.resolutions : [family.resolution || "720p"],
            durationMin: family.durationMin ?? 4,
            durationMax: family.durationMax ?? 15,
            durations: family.durations?.length ? family.durations : durationRange(family.durationMin ?? 4, family.durationMax ?? 15),
            durationPills: family.durationPills,
            durationFallback: family.durationFallback ?? 5,
            ratios: family.ratios?.length ? family.ratios : AIMASKER_RATIOS,
            maxImages: family.maxImages ?? 9,
            maxAudios: family.maxAudios ?? 3,
            maxVideos: family.maxVideos ?? 3,
            maxPromptChars: family.maxPromptChars ?? 20000,
        };
    }
    const resolution = resolutionFromName(name);
    // 「-20s」「4-30」这两种写法能读到上界；读不到就按 4–15 保守处理。
    const maxMatch = name.match(/[-_](\d{1,2})[-_ ]?s\b/) || name.match(/[-_](\d{1,2})[-_](\d{1,2})[-_]/);
    const durationMax = maxMatch ? Math.max(2, Math.min(60, Number(maxMatch[maxMatch.length - 1]) || 0)) : 15;
    const minMatch = name.match(/[-_](\d{1,2})[-_](\d{1,2})[-_]/);
    const durationMin = minMatch ? Math.max(1, Math.min(durationMax, Number(minMatch[1]) || 4)) : Math.min(4, durationMax);
    return {
        submitModel: id,
        resolution,
        resolutions: [resolution],
        durationMin,
        durationMax,
        durations: durationRange(durationMin, durationMax),
        durationFallback: Math.max(durationMin, Math.min(durationMax, 5)),
        ratios: AIMASKER_RATIOS,
        maxImages: 9,
        maxAudios: 3,
        maxVideos: 3,
        maxPromptChars: 20000,
    };
}

/**
 * 实时目录缓存（按模型 id 存）。
 *
 * 面板拿档位是**同步**的，权威规格只有 `GET /v1/models?intake=open` 给。打开视频设置面板时
 * 先按 Key 预取一次（`prefetchAimaskerLiveModels`），把结果塞这里，之后 `aimaskerVideoSpec()`
 * 就能给出真实档位。
 */
const aimaskerLiveSpecCache = new Map<string, AimaskerLiveModel>();

export function rememberAimaskerLiveModels(list: AimaskerLiveModel[]): void {
    for (const item of list) {
        const id = String(item.id || "").trim().toLowerCase();
        if (id) aimaskerLiveSpecCache.set(id, item);
    }
}

export function aimaskerCachedLiveModel(model: string): AimaskerLiveModel | null {
    if (!aimaskerLiveSpecCache.size) return null;
    return matchAimaskerLiveModel([...aimaskerLiveSpecCache.values()], model);
}

export function clearAimaskerLiveModels(): void {
    aimaskerLiveSpecCache.clear();
}

/** 取模型规格：实时目录（若已预取）→ 静态表 → 名字推导（永不返回 null）。导出给面板 / 探针用。 */
export function aimaskerVideoSpec(model: string): AimaskerVideoSpec {
    const id = aimaskerModelId(model);
    const known = AIMASKER_CATALOG_VIDEO_SPECS[id.toLowerCase()];
    const base = known
        ? { ...known, resolutions: known.resolutions.length ? known.resolutions : [known.resolution] }
        : aimaskerSpecFromModelName(id);
    const live = aimaskerCachedLiveModel(id);
    return live ? applyAimaskerLiveModel(base, live) : base;
}

// ════════════════════════════════════════════════════════════════════════════════════════
// 实时目录（GET /v1/models?intake=open）
// ════════════════════════════════════════════════════════════════════════════════════════

export type AimaskerLiveModel = {
    id: string;
    name: string;
    resolution: string;
    resolutions: string[];
    durationMin: number;
    durationMax: number;
    durations: number[];
    ratios: string[];
    maxImages: number;
    maxAudios: number;
    maxVideos: number;
    maxPromptChars: number;
};

function readRecord(value: unknown): Record<string, unknown> | null {
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function readNumber(value: unknown, fallback = 0): number {
    const num = Number(value);
    return Number.isFinite(num) ? num : fallback;
}

function readStringList(value: unknown): string[] {
    return Array.isArray(value) ? value.map((item) => String(item ?? "").trim()).filter(Boolean) : [];
}

/**
 * 解析 `GET /v1/models?intake=open`。
 *
 * 站内文档把规格放在 `capabilities` 里（`durations` / `resolutions` / `ratios` /
 * `maxImages` / `maxVideos` / `maxAudio` / `maxPromptChars`）；同时也兼容把同名键写在
 * 顶层的旧式返回。`maxAudio` 是文档写法（单数），`maxAudios` 也一并认。
 */
export function parseAimaskerModelCatalog(payload: unknown): AimaskerLiveModel[] {
    const root = readRecord(payload);
    const list = Array.isArray(root?.data) ? (root?.data as unknown[]) : Array.isArray(payload) ? (payload as unknown[]) : [];
    const out: AimaskerLiveModel[] = [];
    for (const item of list) {
        const model = readRecord(item);
        if (!model) continue;
        const id = String(model.id || "").trim();
        if (!id) continue;
        const capability = readRecord(model.capabilities) || readRecord(model.capability_config) || model;
        const durations = readStringList(capability.durations).length
            ? readStringList(capability.durations).map((value) => Math.round(readNumber(value))).filter((value) => value > 0)
            : (Array.isArray(capability.durations) ? (capability.durations as unknown[]) : [])
                  .map((value) => Math.round(readNumber(value)))
                  .filter((value) => value > 0);
        const uniqueDurations = [...new Set(durations)].sort((a, b) => a - b);
        const resolutions = readStringList(capability.resolutions);
        const ratios = readStringList(capability.ratios);
        const resolution = String(capability.resolution || "").trim() || resolutions[0] || resolutionFromName(id);
        out.push({
            id,
            name: String(model.name || "").trim(),
            resolution,
            resolutions: resolutions.length ? resolutions : [resolution],
            durationMin: uniqueDurations.length ? Math.min(...uniqueDurations) : Math.max(1, Math.round(readNumber(capability.duration_min, readNumber(capability.min_duration, 4)))),
            durationMax: uniqueDurations.length ? Math.max(...uniqueDurations) : Math.max(1, Math.round(readNumber(capability.duration_max, readNumber(capability.max_duration, 15)))),
            durations: uniqueDurations,
            ratios: ratios.length ? ratios : AIMASKER_RATIOS,
            maxImages: Math.max(0, Math.round(readNumber(capability.maxImages, readNumber(capability.max_images, 0)))),
            maxAudios: Math.max(0, Math.round(readNumber(capability.maxAudio, readNumber(capability.maxAudios, readNumber(capability.max_audios, 0))))),
            maxVideos: Math.max(0, Math.round(readNumber(capability.maxVideos, readNumber(capability.max_videos, 0)))),
            maxPromptChars: Math.max(1, Math.round(readNumber(capability.maxPromptChars, readNumber(capability.max_prompt_chars, 20000)))),
        });
    }
    return out;
}

/**
 * 把渠道里配的名字对到目录条目：**id 精确 → 展示名精确（忽略大小写）→ 唯一包含匹配**。
 * 找不到返回 null（调用方回退静态表，别硬猜成第一个模型 —— 那会静默换模型扣错钱）。
 */
export function matchAimaskerLiveModel(list: AimaskerLiveModel[], model: string): AimaskerLiveModel | null {
    const id = aimaskerModelId(model).toLowerCase();
    if (!id) return null;
    const byId = list.find((item) => item.id.toLowerCase() === id);
    if (byId) return byId;
    const byName = list.find((item) => item.name.toLowerCase() === id);
    if (byName) return byName;
    const contains = list.filter((item) => item.id.toLowerCase().includes(id) || item.name.toLowerCase().includes(id) || id.includes(item.id.toLowerCase()));
    return contains.length === 1 ? contains[0] : null;
}

/** 静态规格 + 实时目录 → 最终规格（实时值优先，但绝不让上限变成 0 而卡死）。 */
export function applyAimaskerLiveModel(base: AimaskerVideoSpec, live: AimaskerLiveModel | null): AimaskerVideoSpec {
    if (!live) return base;
    // 两条 Kling 4.5 线路的画幅、时长和参考限制固定，防止旧目录套用 4.0 档位。
    if (base.submitModel === "aim-video-kling4.5-nx45" || base.submitModel === "aim-video-kling4.5-wws") {
        return {
            ...base,
            resolution: live.resolution || base.resolution,
            resolutions: live.resolutions.length ? live.resolutions : [live.resolution || base.resolution],
            maxPromptChars: live.maxPromptChars || base.maxPromptChars,
        };
    }
    const durationMin = live.durationMin > 0 ? live.durationMin : base.durationMin;
    const durationMax = live.durationMax >= durationMin ? live.durationMax : base.durationMax;
    return {
        ...base,
        submitModel: live.id,
        resolution: live.resolution || base.resolution,
        resolutions: live.resolutions.length ? live.resolutions : [live.resolution || base.resolution],
        durationMin,
        durationMax,
        durations: live.durations.length ? live.durations : base.durations,
        durationFallback: Math.max(durationMin, Math.min(durationMax, base.durationFallback || 5)),
        ratios: live.ratios.length ? live.ratios : base.ratios,
        maxImages: live.maxImages || base.maxImages,
        maxAudios: live.maxAudios,
        maxVideos: live.maxVideos,
        maxPromptChars: live.maxPromptChars || base.maxPromptChars,
    };
}

// ════════════════════════════════════════════════════════════════════════════════════════
// 档位吸附（面板 / 提交共用同一口径）
// ════════════════════════════════════════════════════════════════════════════════════════

const AIMASKER_RATIO_ASPECT: Record<string, number> = {
    "21:9": 21 / 9,
    "16:9": 16 / 9,
    "4:3": 4 / 3,
    "1:1": 1,
    "3:4": 3 / 4,
    "9:16": 9 / 16,
    "3:2": 3 / 2,
    "2:3": 2 / 3,
};

/** 画布 size（`WxH` / 比例 / auto）→ 目录白名单里的最近档（并列取靠前的）。 */
export function aimaskerRatioValue(model: string, size: string): string {
    return snapAimaskerRatio(aimaskerVideoSpec(model), size);
}

/** 上面那套吸附的「按规格」版本：提交时用实时目录校正过的 spec，面板用静态 spec。 */
export function snapAimaskerRatio(spec: AimaskerVideoSpec, size: string): string {
    const ratios = spec.ratios.length ? spec.ratios : AIMASKER_RATIOS;
    const raw = String(size || "").trim();
    if (ratios.includes(raw)) return raw;
    let ratio = raw;
    const match = raw.match(/^(\d{2,5})\s*[x×]\s*(\d{2,5})$/i);
    if (match) {
        const width = Number(match[1]);
        const height = Number(match[2]);
        if (width > 0 && height > 0) {
            const aspect = width / height;
            ratio = Object.keys(AIMASKER_RATIO_ASPECT).reduce((best, item) =>
                Math.abs(Math.log(AIMASKER_RATIO_ASPECT[item] / aspect)) < Math.abs(Math.log(AIMASKER_RATIO_ASPECT[best] / aspect)) ? item : best,
            );
        }
    }
    if (ratios.includes(ratio)) return ratio;
    const aspect = AIMASKER_RATIO_ASPECT[ratio];
    if (!aspect) return ratios[0];
    return ratios.reduce((best, item) =>
        Math.abs(Math.log(AIMASKER_RATIO_ASPECT[item] / aspect)) < Math.abs(Math.log(AIMASKER_RATIO_ASPECT[best] / aspect)) ? item : best,
    );
}

/** 画布秒数 → 目录档位：有逐秒档位表就就近吸附，否则夹在 min..max。 */
export function aimaskerDurationValue(model: string, seconds: string | number): number {
    return snapAimaskerDuration(aimaskerVideoSpec(model), seconds);
}

export function snapAimaskerDuration(spec: AimaskerVideoSpec, seconds: string | number): number {
    const raw = Math.round(Number(seconds) || 0);
    const value = raw > 0 ? raw : Math.round(spec.durationFallback);
    // 连续区间保留手写秒数；只有 13 / 15 / 30 / 45 这类离散档位才吸附。
    if (isDiscreteDurationList(spec.durations)) {
        return spec.durations.reduce((best, item) => {
            const distance = Math.abs(item - value);
            const bestDistance = Math.abs(best - value);
            return distance < bestDistance || (distance === bestDistance && item < best) ? item : best;
        });
    }
    return Math.max(spec.durationMin, Math.min(spec.durationMax, value));
}

function isDiscreteDurationList(values: number[] | undefined): values is number[] {
    if (!values?.length) return false;
    const unique = [...new Set(values)].sort((a, b) => a - b);
    if (unique.length <= 1) return true;
    for (let index = 1; index < unique.length; index += 1) {
        if (unique[index] - unique[index - 1] !== 1) return true;
    }
    return false;
}

/** 画布的画质档（`480` / `720` / `1080` / `2k`）→ 目录写法（`480p` / `720p` / `1080p` / `2k`）。 */
export function normalizeAimaskerQuality(value: string): string {
    const raw = String(value || "").trim().toLowerCase();
    if (!raw) return "";
    if (/^\d{3,4}$/.test(raw)) return `${raw}p`;
    return raw;
}

/** 分辨率：用户画质档命中目录才用它，否则用目录默认档。 */
export function aimaskerResolutionValue(model: string, preferred?: string): string {
    const spec = aimaskerVideoSpec(model);
    const list = spec.resolutions.length ? spec.resolutions : [spec.resolution];
    const want = normalizeAimaskerQuality(preferred || "");
    if (want) {
        const hit = list.find((item) => item.toLowerCase() === want);
        if (hit) return hit;
    }
    return list.includes(spec.resolution) ? spec.resolution : list[0];
}

/** 面板秒数胶囊（只用于展示：吸附永远以 `durations` 为准）。 */
export function aimaskerSecondOptions(model: string): number[] {
    const spec = aimaskerVideoSpec(model);
    if (spec.durationPills?.length) {
        return [...new Set(spec.durationPills)].filter((value) => value >= spec.durationMin && value <= spec.durationMax).sort((a, b) => a - b);
    }
    if (spec.durations?.length) return [...new Set(spec.durations)].sort((a, b) => a - b);
    const presets = [2, 3, 4, 5, 6, 8, 10, 12, 15, 20, 25, 30, 35, 40, 45];
    return presets.filter((value) => value >= spec.durationMin && value <= spec.durationMax);
}

export function aimaskerSecondsMax(model: string): number {
    const spec = aimaskerVideoSpec(model);
    return spec.durations?.length ? Math.max(...spec.durations) : spec.durationMax || 30;
}

// ════════════════════════════════════════════════════════════════════════════════════════
// 请求体 / 响应解析
// ════════════════════════════════════════════════════════════════════════════════════════

export type AimaskerReferenceType = "image" | "video" | "audio";

export type AimaskerReferenceInput = {
    type: AimaskerReferenceType;
    /**
     * 公网 HTTPS 直链（官方 guide「素材 URL 提交」）。与 `assetId` 三选一，同项只填一种。
     * 优先走 url：提交立刻受理，后台准备素材，避免前端先卡 5 分钟导入轮询。
     */
    url?: string;
    /** 已导入本站素材库的 UUID（`POST /api/v1/assets` 之后轮询到的 `id`）。 */
    assetId?: string;
    /** 缺省 `reference`；模型允许时可用 `first_frame` / `last_frame`。 */
    role?: string;
};

export type AimaskerVideoRequestBodyInput = {
    model: string;
    prompt: string;
    ratio: string;
    resolution: string;
    seconds: number;
    references?: AimaskerReferenceInput[];
};

/**
 * 组装提交体：只放文档声明过的字段。
 *
 * `generation_mode` 与 `audio` 都**不发**（文档：一个可由素材推导，一个省略即上游默认），
 * 多发反而可能撞上 `400`。纯文字生成时省略 `references` 整个键。
 * 每条 reference 只带一种来源：优先 `url`，否则 `assetId`（官方：url / file / assetId 三选一）。
 */
export function buildAimaskerVideoRequestBody(input: AimaskerVideoRequestBodyInput): Record<string, unknown> {
    const spec = aimaskerVideoSpec(input.model);
    const references = (input.references || [])
        .map((item) => {
            const url = String(item.url || "").trim();
            const assetId = String(item.assetId || "").trim();
            const role = String(item.role || "reference").trim() || "reference";
            if (url) return { type: item.type, role, url };
            if (assetId) return { type: item.type, role, assetId };
            return null;
        })
        .filter((item): item is { type: AimaskerReferenceType; role: string; url: string } | { type: AimaskerReferenceType; role: string; assetId: string } => Boolean(item));
    const metadata: Record<string, unknown> = {
        resolution: input.resolution,
        ratio: input.ratio,
    };
    if (references.length) metadata.references = references;
    return {
        model: spec.submitModel,
        prompt: String(input.prompt || "").trim().slice(0, spec.maxPromptChars),
        seconds: Math.max(1, Math.round(input.seconds)),
        metadata,
    };
}

/**
 * 幂等键：站点只要求「每个逻辑任务唯一且持久化」，没限定字符集（不像灰苗 8–80 + 白名单）。
 * 这里仍按 URL 安全字符清洗，长度对齐 8–80，避免个别网关严格校验。
 */
export function normalizeAimaskerIdempotencyKey(seed: string): string {
    const cleaned = String(seed || "").replace(/[^A-Za-z0-9._:-]/g, "").slice(0, 80);
    return cleaned.length >= 8 ? cleaned : `aimvideo.${cleaned}${"0".repeat(Math.max(0, 8 - cleaned.length))}`.slice(0, 80);
}

/** 提交响应 → 任务 id（`id` 优先，退化到 `task_id` / `video_id`）。 */
export function readAimaskerTaskId(payload: unknown): string {
    const root = readRecord(payload);
    const direct = readRecord(root?.data) || root;
    for (const key of ["id", "task_id", "taskId", "video_id"]) {
        const value = String(direct?.[key] ?? "").trim();
        if (value) return value;
    }
    return "";
}

/** failed 时的原因：`error` 可能是 `{code,message}` 也可能是字符串。 */
export function readAimaskerTaskError(payload: unknown): string {
    const root = readRecord(payload);
    const direct = readRecord(root?.data) || root;
    const error = direct?.error;
    const record = readRecord(error);
    const message = String(record?.message || (typeof error === "string" ? error : "") || "").trim();
    const code = String(record?.code || direct?.error_code || "").trim();
    if (message && code && !message.includes(code)) return `${message}（${code}）`;
    if (message) return message;
    return String(direct?.message || direct?.failure_reason || "").trim() || code;
}

export type AimaskerTaskState = { status: "pending" } | { status: "failed"; error: string } | { status: "completed"; downloadUrl: string };

/**
 * 查询响应 → 状态。
 * `completed` 优先取 `video_url`（第三方式），双链模型还有 `official_url` / `r2_url` 兜底。
 */
export function readAimaskerTaskState(payload: unknown): AimaskerTaskState {
    const root = readRecord(payload);
    const direct = readRecord(root?.data) || root;
    const status = String(direct?.status || "").trim().toLowerCase();
    if (status === "failed" || status === "canceled" || status === "cancelled" || status === "error") {
        return { status: "failed", error: readAimaskerTaskError(direct) };
    }
    if (status !== "completed" && status !== "succeeded") return { status: "pending" };
    const downloadUrl = String(direct?.video_url || direct?.official_url || direct?.r2_url || direct?.url || "").trim();
    return { status: "completed", downloadUrl };
}

/**
 * Seed Audio 1.5（`POST /v1/audios`）完成后的下载地址。
 * 优先 `audio_url` / `audioUrl`（CDN 直链）；再按 `outputs` 里 type=audio 的 `content_url`。
 */
export function readAimaskerAudioResultUrl(payload: unknown): string {
    const root = readRecord(payload);
    const direct = readRecord(root?.data) || root;
    if (!direct) return "";
    for (const key of ["audio_url", "audioUrl", "result_url", "output_url", "url", "file_url"] as const) {
        const value = String(direct[key] || "").trim();
        if (/^https?:\/\//i.test(value) || value.startsWith("/")) return value;
    }
    const outputs = Array.isArray(direct.outputs) ? direct.outputs : [];
    const pick = (preferAudio: boolean) => {
        for (const item of outputs) {
            const record = readRecord(item);
            if (!record) continue;
            const type = String(record.type || "").trim().toLowerCase();
            if (preferAudio && type && type !== "audio") continue;
            for (const key of ["content_url", "contentUrl", "url", "audio_url", "audioUrl", "file_url", "download_url"] as const) {
                const url = String(record[key] || "").trim();
                if (/^https?:\/\//i.test(url) || url.startsWith("/")) return url;
            }
        }
        return "";
    };
    return pick(true) || pick(false);
}

/** `/v1/audios/{id}`（及旧 `/api/v1/tasks/{id}`）查询：`state`/`status` 都会动；生成中常见 `queued` / `in_progress`。 */
export function readAimaskerLegacyTaskPhase(payload: unknown): "pending" | "failed" | "completed" {
    const root = readRecord(payload);
    const direct = readRecord(root?.data) || root;
    const state = String(direct?.state || "").trim().toLowerCase();
    const status = String(direct?.status || "").trim().toLowerCase().replace(/_/g, "");
    if (["failed", "failure", "error", "cancelled", "canceled"].includes(state) || ["failed", "failure", "error", "cancelled", "canceled"].includes(status)) {
        return "failed";
    }
    if (["completed", "succeeded", "success", "complete"].includes(state) || ["completed", "succeeded", "success", "complete"].includes(status)) {
        return "completed";
    }
    // queued / production / in_progress / pending …
    return "pending";
}

// ── 素材导入（POST /api/v1/assets + GET /api/v1/asset-imports/{id}）─────────────────────

export type AimaskerAssetImportState =
    | { state: "ready"; assetId: string }
    | { state: "failed"; error: string }
    | { state: "pending"; retryAfterSeconds: number };

/**
 * 解析素材导入的状态。
 *
 * 文档口径：`pending` / `downloading` 下载中、`syncing` 已有本站 id 正在同步、`ready` 才可用、
 * `failed` / `expired` 不可继续引用。**等待中的 `error: null` 不代表 ready** —— 所以判定只认
 * `state`（外加「直接回了 id 且没有 state」的复用快路径）。
 */
export function readAimaskerAssetImportState(payload: unknown): AimaskerAssetImportState {
    const root = readRecord(payload);
    const direct = readRecord(root?.data) || root;
    const state = String(direct?.state || direct?.status || "").trim().toLowerCase();
    const assetId = String(direct?.id || direct?.assetId || direct?.asset_id || "").trim();
    const retryAfter = Math.max(0, Math.round(readNumber(direct?.retry_after_seconds, 0)));
    if (state === "failed" || state === "expired" || state === "error") {
        const error = readAimaskerTaskError(direct);
        return { state: "failed", error: error || `素材导入失败（${state || "failed"}）` };
    }
    if (state === "ready" && assetId) return { state: "ready", assetId };
    // 复用命中的快路径：直接给了本站 id，没有 state 字段。
    if (!state && assetId) return { state: "ready", assetId };
    return { state: "pending", retryAfterSeconds: retryAfter };
}

/** 从导入响应里抠 `import_id` / `status_url`（首次导入 202 才有）。 */
export function readAimaskerAssetImportRef(payload: unknown): { importId: string; statusUrl: string; assetId: string } {
    const root = readRecord(payload);
    const direct = readRecord(root?.data) || root;
    return {
        importId: String(direct?.import_id || direct?.importId || "").trim(),
        statusUrl: String(direct?.status_url || direct?.statusUrl || "").trim(),
        assetId: String(direct?.id || direct?.assetId || "").trim(),
    };
}

/** 素材导入时给上游用的分类（文档：图片任意，音频用 `voice` / `other`，视频用非 `voice`）。 */
export function aimaskerAssetCategory(type: AimaskerReferenceType): string {
    if (type === "audio") return "other";
    return "other";
}

// ── 错误码 ──────────────────────────────────────────────────────────────────────────────

/** 从任意错误响应体里抠 `error.code`。 */
export function readAimaskerErrorCode(payload: unknown): string {
    const root = readRecord(payload);
    const error = readRecord(root?.error);
    return String(error?.code || root?.error_code || root?.code || "").trim();
}

/** 上游错误 → 一句能照做的话（按 HTTP 状态 + 业务码，只翻文档点明的那几种）。 */
export function explainAimaskerFailure(status: number, code: string): string {
    const key = String(code || "").trim().toLowerCase();
    if (key === "invalid_api_key") return "API Key 无效或已过期（`invalid_api_key`）：到 AiMasker 工作台「API 服务」重新生成一个，填进渠道的 Key。";
    if (key === "legacy_wan_retired") return "这是旧版 WAN 下单入口（`legacy_wan_retired`）：旧接口已下线，请确认渠道点的是新模型 id（`aim-video-…`）。";
    if (key === "asset_not_ready") return "参考素材还没就绪（`asset_not_ready`）：素材导入要等 `ready` 才能引用，稍等重试即可。";
    if (key === "asset_not_found" || key === "asset_expired") return "参考素材不存在或已过期（素材自首次上传起只有 3 天有效期）：重新提交一次会重新导入。";
    if (key === "cancel_not_supported") return "这个任务已受理、不可取消（`cancel_not_supported`）：只能等它跑完。";
    if (key === "model_disabled" || key === "model_not_found") return "模型不可用或已停用（模型可能已下架）：换一个模型再试。";
    if (key === "insufficient_credits" || key === "insufficient_balance") return "账户积分不足：任务没有创建，去门户充值后再提交。";
    if (key === "rate_limited" || key === "too_many_requests" || status === 429) return "触发限流（每 Key 提交 60 次/分钟、查询 1000 次/分钟）：按 Retry-After 等一会儿再试。";
    if (status === 401 || status === 403) return "鉴权失败（HTTP 401/403）：核对 Bearer Key、有效期和账号权限。";
    if (status === 402) return "余额不足（HTTP 402）：核对账户积分余额与模型报价。";
    if (status === 413) return "请求体过大（HTTP 413）：减少参考素材总大小（单次合计上限 100 MB）。";
    if (status === 409) return "参数或幂等键冲突（HTTP 409）：同键同参重试可以复用原任务；改了提示词 / 素材就要换新键。";
    if (status === 400 || status === 415) return "参数不被接受（HTTP 400/415）：核对时长是否在该模型 `durations` 里、分辨率 / 画幅是否在目录白名单内。";
    return "";
}
