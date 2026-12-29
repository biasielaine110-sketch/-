/**
 * 灰苗 Huimiao（`www.huimiaovip.com`）视频协议层 —— 2026-12-07 接入
 * `hm-wan3.0-deal-480-n` / `hm-video-wan3-pro-deal-d`（以及同站其余 26 个视频模型）。
 *
 * 契约来源：站内文档 `https://www.huimiaovip.com/docs/api` 与公开 OpenAPI
 * （`/openapi.json`，158KB）＋ 真 Key 实测，几条必须记住的：
 *
 *   提交  POST /v1/videos/generations   → 202 `{ id:"task_1408012053", status:"queued", usage:{credits} }`
 *         · `Idempotency-Key` 头（或 body `idempotency_key`）**必须给**，长度 8–80，
 *           字符集 `[A-Za-z0-9._:-]`；同键不同参数 → 409 `idempotency_key_reused`，不扣费
 *         · JSON 严格解析：**未声明字段直接 400**（`unsupported_field`），别顺手塞 `seconds` 之类
 *         · body 上限 1 MiB，禁 Base64 / Data URL
 *         · 字段：model / prompt / ratio / duration / resolution /
 *           image_urls[] / audio_urls[] / video_urls[]（公网 HTTPS）
 *
 *   查询  GET /v1/videos/generations/{task_id}
 *         · 状态只有 queued / in_progress / completed / failed / unknown
 *         · 完成态带 `download_url`
 *
 *   取片  GET /v1/videos/{task_id}/content        ← 🔴 **必须带同一个 Bearer**
 *         实测：auth=true 200 video/mp4（2.4MB，ftyp），auth=false 401 invalid_api_key。
 *         所以成片必须由前端取回二进制，`<video src>` 直接丢过去只会 401。
 *
 *   目录  GET /v1/models → 28 个模型，每个自带 resolution / min_duration / max_duration /
 *         max_images / max_audios / max_videos / max_prompt_chars / supported_ratios /
 *         capability_config.outputs[].ratios。**这是唯一权威的规格来源**（静态表只兜底）。
 *
 * 🔴 CORS 实测（2026-12-07）：`OPTIONS /v1/videos/generations` 回 204 但**没有任何
 *    `Access-Control-*` 响应头**，光靠 CORS 回 401 也一样。浏览器直连一个字节都发不出去 ——
 *    所有请求（提交 / 轮询 / 取片）必须走本站 `/api/proxy`。
 *
 * 这里只放**纯逻辑**（谓词 / 规格表 / 请求体 / 响应解析），不碰 axios —— 探针可以直接喂 JSON。
 */

/**
 * 模型 id 是不是灰苗的（`hm-…` 开头，或命中中文展示名别名）。
 *
 * 🔴 2026-12-07 用户报「scenora.ink 渠道下的 `hm-wan3.0-deal-480-n` 只能选 15 秒」：
 *    这类 id 是灰苗的货，被聚合站转卖时**渠道 host 不是 huimiaovip**，于是面板落到了
 *    Scenora 的名字推导（2–30 通用档、480p 默认），跟灰苗目录（5–20s）对不上。
 *    规格判定只看 id，不看 host —— 判定谓词就放在这里，`video.ts` 复用它。
 */
export function isHuimiaoModelName(model: string): boolean {
    const id = huimiaoModelId(model);
    return /^hm[-_]/i.test(id) || Object.keys(HUIMIAO_NAME_ALIASES).includes(id.toLowerCase());
}

/** `https://www.huimiaovip.com`、`huimiaovip.com`、带 `/v1` 的写法都算。 */
export function isHuimiaovipVideoHost(baseUrl: string): boolean {
    const raw = String(baseUrl || "").trim();
    if (!raw) return false;
    try {
        const host = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`).hostname.toLowerCase();
        return host === "huimiaovip.com" || host.endsWith(".huimiaovip.com");
    } catch {
        return /(^|\/\/|\.)huimiaovip\.com(\/|:|$)/i.test(raw);
    }
}

// ════════════════════════════════════════════════════════════════════════════════════════
// 模型规格
// ════════════════════════════════════════════════════════════════════════════════════════

export type HuimiaoVideoSpec = {
    /** 真正提交给上游的 model id（`hm-…`）。渠道里可以填中文展示名，这里会换成 id。 */
    submitModel: string;
    resolution: string;
    resolutions: string[];
    durationMin: number;
    durationMax: number;
    /** 目录给了逐秒档位就用它（提交吸附的唯一依据）；否则按 min..max 夹住。 */
    durations?: number[];
    /** 面板上摆哪几颗秒数胶囊（只是展示用，不影响吸附；缺省按常用档过滤）。 */
    durationPills?: number[];
    durationFallback: number;
    ratios: string[];
    maxImages: number;
    maxAudios: number;
    maxVideos: number;
    maxPromptChars: number;
};

/** 灰苗所有模型共用的五个画幅（28 个模型的 supported_ratios 并集就是这五个）。 */
const HUIMIAO_RATIOS = ["16:9", "9:16", "4:3", "3:4", "1:1"];

/** `[min..max]` 的逐秒区间（灰苗 duration 是 `mode:"range" + step:1`，逐秒都收）。 */
function durationRange(min: number, max: number): number[] {
    const out: number[] = [];
    for (let value = min; value <= max; value += 1) out.push(value);
    return out;
}

/** 2.6 Flash 的分辨率按具体线路登记；参考素材上限沿用 2.5 Flash，实时目录优先。 */
function seedance26FlashSpec(submitModel: string, resolutions: string[]): HuimiaoVideoSpec {
    return {
        submitModel,
        resolution: "720p",
        resolutions,
        durationMin: 4,
        durationMax: 30,
        durations: durationRange(4, 30),
        durationPills: [4, 5, 6, 8, 10, 12, 15, 20, 25, 30],
        durationFallback: 5,
        ratios: ["21:9", "16:9", "4:3", "1:1", "3:4", "9:16"],
        maxImages: 10,
        maxAudios: 5,
        maxVideos: 5,
        maxPromptChars: 20000,
    };
}

/**
 * 静态兜底表 —— 登记**已知规格**的型号（2026-12-07 实测目录两款 + 后续用户点名的三款）
 * 以及它们的中文展示名。
 * 其它模型一律先查 `GET /v1/models`；查不到再按名字推导（见 `huimiaoSpecFromModelName`）。
 */
const HUIMIAO_CATALOG_VIDEO_SPECS: Record<string, HuimiaoVideoSpec> = {
    "hm-video-sd-2.6-flash-gf": seedance26FlashSpec("hm-video-sd-2.6-flash-gf", ["720p"]),
    "hm-video-sd-2.6-flash-deal-gz": seedance26FlashSpec("hm-video-sd-2.6-flash-deal-gz", ["720p", "1080p"]),
    // 特价N：480p / 5–20s / 10 图 5 音频 **0 视频** / 提示词 5000 字 / 15 积分一条
    "hm-wan3.0-deal-480-n": {
        submitModel: "hm-wan3.0-deal-480-n",
        resolution: "480p",
        resolutions: ["480p"],
        durationMin: 5,
        durationMax: 20,
        durations: durationRange(5, 20),
        durationPills: [5, 6, 8, 10, 12, 15, 20],
        durationFallback: 5,
        ratios: HUIMIAO_RATIOS,
        maxImages: 10,
        maxAudios: 5,
        maxVideos: 0,
        maxPromptChars: 5000,
    },
    // 特价D：720p / 2–30s / 10 图 5 音频 5 视频 / 提示词 20000 字 / 35 积分一条
    "hm-video-wan3-pro-deal-d": {
        submitModel: "hm-video-wan3-pro-deal-d",
        resolution: "720p",
        resolutions: ["720p"],
        durationMin: 2,
        durationMax: 30,
        durations: durationRange(2, 30),
        durationPills: [2, 3, 4, 5, 6, 8, 10, 12, 15, 20, 25, 30],
        durationFallback: 5,
        ratios: HUIMIAO_RATIOS,
        maxImages: 10,
        maxAudios: 5,
        maxVideos: 5,
        maxPromptChars: 20000,
    },
    /**
     * `hm-video-wan3.0-deal-mm`（2026-12-07 用户报「修复适配」）。
     *
     * 目录接口 `GET /v1/models` 要带用户自己的 Key，静态表拿不到它的权威条目，
     * 所以这里先按同族「按条计费的 wan3.0 720p 特价」口径兜底：720p / 4–20s / 10 图 5 音 5 视。
     * 🔴 **提交前 `fetchHuimiaoLiveModel()` 会用实时目录覆盖它**（`applyHuimiaoLiveModel`），
     *    真实档位不会被这张表写死；面板也会在打开时预取一次目录并回填（见 `huimiaoVideoSpec` 的缓存分支）。
     */
    "hm-video-wan3.0-deal-mm": {
        submitModel: "hm-video-wan3.0-deal-mm",
        resolution: "720p",
        resolutions: ["720p"],
        durationMin: 4,
        durationMax: 20,
        durations: durationRange(4, 20),
        durationPills: [5, 6, 8, 10, 12, 15, 20],
        durationFallback: 5,
        ratios: HUIMIAO_RATIOS,
        maxImages: 10,
        maxAudios: 5,
        maxVideos: 5,
        maxPromptChars: 20000,
    },
    // Kling 4.5 Preview J：3–45 秒、480p/1080p；实时目录可覆盖细节。
    "hm-video-kling-4.5-preview-j": {
        submitModel: "hm-video-kling-4.5-preview-j",
        resolution: "480p",
        resolutions: ["480p", "1080p"],
        durationMin: 3,
        durationMax: 45,
        durations: durationRange(3, 45),
        durationPills: [3, 5, 6, 8, 10, 12, 15, 20, 25, 30, 35, 40, 45],
        durationFallback: 5,
        ratios: ["16:9", "9:16", "4:3", "3:4", "1:1", "21:9"],
        maxImages: 10,
        maxAudios: 0,
        maxVideos: 5,
        maxPromptChars: 15000,
    },
    /**
     * `hm-video-vidu-q4-mm`（2026-12-08 用户报「修复适配」，当日二次修正规格）。
     *
     * 🔴 灰苗文档是 SPA、`/v1/models` 匿名 401，公开面（`/api/pricing*`、`/api/models*`、
     *    `/openapi.json`）实测全 404 / 只回 731 B 的 SPA 壳 —— 静态表拿不到权威条目。
     *    2026-12-08 用户给出实测口径：**2–16 秒 / 720p + 1080p**（此前按 `-mm` 同族兜底的
     *    「720p / 4–20s」是错的，用户报过「时长和分辨率都不对」）。
     *    参考上限沿用同族（10 图 / 5 音 / 5 视）—— 目录拿不到时宁可给宽，提交时上游会明确报错。
     * 🔴 提交前 `fetchHuimiaoLiveModel()` 会用用户 Key 的实时目录覆盖（`applyHuimiaoLiveModel`），
     *    面板打开时也会预取回填缓存 —— 日后上游改档位仍以实时目录为准。
     */
    "hm-video-vidu-q4-mm": {
        submitModel: "hm-video-vidu-q4-mm",
        resolution: "720p",
        resolutions: ["720p", "1080p"],
        durationMin: 2,
        durationMax: 16,
        durations: durationRange(2, 16),
        durationPills: [2, 3, 4, 5, 6, 8, 10, 12, 15, 16],
        durationFallback: 5,
        ratios: HUIMIAO_RATIOS,
        maxImages: 10,
        maxAudios: 5,
        maxVideos: 5,
        maxPromptChars: 20000,
    },
    /**
     * `hm-video-happywan-prime-deal-d`（2026-12-08 用户报「修复适配」，当日二次修正规格）。
     *
     * 同上：静态兜底原取 `-deal-d` 族口径（2–30s / 720p）。2026-12-08 用户给出实测口径：
     * **2–45 秒 / 480p + 720p + 1080p**（`prime` = 全参档，吃参考视频）。
     * 真档位同样由实时目录覆盖。
     */
    "hm-video-happywan-prime-deal-d": {
        submitModel: "hm-video-happywan-prime-deal-d",
        resolution: "720p",
        resolutions: ["480p", "720p", "1080p"],
        durationMin: 2,
        durationMax: 45,
        durations: durationRange(2, 45),
        durationPills: [2, 3, 4, 5, 6, 8, 10, 12, 15, 20, 25, 30, 35, 40, 45],
        durationFallback: 5,
        ratios: HUIMIAO_RATIOS,
        maxImages: 10,
        maxAudios: 5,
        maxVideos: 5,
        maxPromptChars: 20000,
    },
    /**
     * `hm-video-happywan-deal-xx` 族（2026-12-16 用户：修复适配；含 deal-n / deal-m 等）。
     *
     * 分辨率 **480p**；时长 **4–45 秒**；
     * 画幅 **21:9 / 16:9 / 4:3 / 1:1 / 3:4 / 9:16**。
     * 真档位仍可由 `GET /v1/models` 实时覆盖。
     */
    "hm-video-happywan-deal-n": {
        submitModel: "hm-video-happywan-deal-n",
        resolution: "480p",
        resolutions: ["480p"],
        durationMin: 4,
        durationMax: 45,
        durations: durationRange(4, 45),
        durationPills: [4, 5, 6, 8, 10, 12, 15, 20, 25, 30, 35, 40, 45],
        durationFallback: 45,
        ratios: ["21:9", "16:9", "4:3", "1:1", "3:4", "9:16"],
        maxImages: 10,
        maxAudios: 5,
        maxVideos: 0,
        maxPromptChars: 20000,
    },
    /**
     * `hm-video-happywan-720-deal-xx` 族（2026-12-16 用户：修复适配）。
     *
     * 分辨率 **720p**；时长 **4–39 秒**；
     * 画幅 **21:9 / 16:9 / 4:3 / 1:1 / 3:4 / 9:16**。
     * 真档位仍可由 `GET /v1/models` 实时覆盖。
     */
    "hm-video-happywan-720-deal": {
        submitModel: "hm-video-happywan-720-deal",
        resolution: "720p",
        resolutions: ["720p"],
        durationMin: 4,
        durationMax: 39,
        durations: durationRange(4, 39),
        durationPills: [4, 5, 6, 8, 10, 12, 15, 20, 25, 30, 35, 39],
        durationFallback: 39,
        ratios: ["21:9", "16:9", "4:3", "1:1", "3:4", "9:16"],
        maxImages: 10,
        maxAudios: 5,
        maxVideos: 0,
        maxPromptChars: 20000,
    },
    /**
     * `hm-video-happywan-gz`（2026-12-16 用户：默认落点对齐）。
     *
     * 分辨率 **480p / 720p**（默认 720p）；时长 **4–45 秒**（默认 45s）；
     * 画幅 **21:9 / 16:9 / 4:3 / 1:1 / 3:4 / 9:16**（默认 9:16）。
     * 真档位仍可由 `GET /v1/models` 实时覆盖。
     */
    "hm-video-happywan-gz": {
        submitModel: "hm-video-happywan-gz",
        resolution: "720p",
        resolutions: ["480p", "720p"],
        durationMin: 4,
        durationMax: 45,
        durations: durationRange(4, 45),
        durationPills: [4, 5, 6, 8, 10, 12, 15, 20, 25, 30, 35, 40, 45],
        durationFallback: 45,
        ratios: ["21:9", "16:9", "4:3", "1:1", "3:4", "9:16"],
        maxImages: 10,
        maxAudios: 5,
        maxVideos: 5,
        maxPromptChars: 20000,
    },
    /**
     * `hm-video-happywan-deal-m`（同 `happywan-deal-xx` 族，2026-12-16 对齐 480p / 4–45s）。
     *
     * 分辨率 **480p**；时长 **4–45 秒**；
     * 画幅 **21:9 / 16:9 / 4:3 / 1:1 / 3:4 / 9:16**。
     * 真档位仍可由 `GET /v1/models` 实时覆盖。
     */
    "hm-video-happywan-deal-m": {
        submitModel: "hm-video-happywan-deal-m",
        resolution: "480p",
        resolutions: ["480p"],
        durationMin: 4,
        durationMax: 45,
        durations: durationRange(4, 45),
        durationPills: [4, 5, 6, 8, 10, 12, 15, 20, 25, 30, 35, 40, 45],
        durationFallback: 45,
        ratios: ["21:9", "16:9", "4:3", "1:1", "3:4", "9:16"],
        maxImages: 10,
        maxAudios: 5,
        maxVideos: 5,
        maxPromptChars: 20000,
    },
    /**
     * `hm-video-sd-2.5-flash-deal-gz`（2026-12-11 用户：修复适配）。
     *
     * 分辨率 **720p**；时长 **4–30 秒**；
     * 画幅 **21:9 / 16:9 / 4:3 / 1:1 / 3:4 / 9:16**。
     * 真档位仍可由 `GET /v1/models` 实时覆盖。
     */
    "hm-video-sd-2.5-flash-deal-gz": {
        submitModel: "hm-video-sd-2.5-flash-deal-gz",
        resolution: "720p",
        resolutions: ["720p"],
        durationMin: 4,
        durationMax: 30,
        durations: durationRange(4, 30),
        durationPills: [4, 5, 6, 8, 10, 12, 15, 20, 25, 30],
        durationFallback: 5,
        ratios: ["21:9", "16:9", "4:3", "1:1", "3:4", "9:16"],
        maxImages: 10,
        maxAudios: 5,
        maxVideos: 5,
        maxPromptChars: 20000,
    },
    /**
     * `hm-sd-2.5-flash-deal-m`（2026-12-14 用户：修复适配）。
     *
     * 分辨率 **720p**；时长 **4–30 秒**；
     * 画幅 **21:9 / 16:9 / 4:3 / 1:1 / 3:4 / 9:16**。
     */
    "hm-sd-2.5-flash-deal-m": {
        submitModel: "hm-sd-2.5-flash-deal-m",
        resolution: "720p",
        resolutions: ["720p"],
        durationMin: 4,
        durationMax: 30,
        durations: durationRange(4, 30),
        durationPills: [4, 5, 6, 8, 10, 12, 15, 20, 25, 30],
        durationFallback: 5,
        ratios: ["21:9", "16:9", "4:3", "1:1", "3:4", "9:16"],
        maxImages: 10,
        maxAudios: 5,
        maxVideos: 5,
        maxPromptChars: 20000,
    },
    "hm-video-sd-2.5-flash-deal-m": {
        submitModel: "hm-sd-2.5-flash-deal-m",
        resolution: "720p",
        resolutions: ["720p"],
        durationMin: 4,
        durationMax: 30,
        durations: durationRange(4, 30),
        durationPills: [4, 5, 6, 8, 10, 12, 15, 20, 25, 30],
        durationFallback: 5,
        ratios: ["21:9", "16:9", "4:3", "1:1", "3:4", "9:16"],
        maxImages: 10,
        maxAudios: 5,
        maxVideos: 5,
        maxPromptChars: 20000,
    },
    /**
     * `hm-video-wan3.0-gf`（2026-12-14 用户：修复适配）。
     *
     * 分辨率 **480p / 720p / 1080p**（默认 720p）；时长 **2–30 秒**；
     * 画幅 **16:9 / 9:16 / 1:1 / 4:3 / 3:4**（无 21:9）。
     */
    "hm-video-wan3.0-gf": {
        submitModel: "hm-video-wan3.0-gf",
        resolution: "720p",
        resolutions: ["480p", "720p", "1080p"],
        durationMin: 2,
        durationMax: 30,
        durations: durationRange(2, 30),
        durationPills: [2, 3, 4, 5, 6, 8, 10, 12, 15, 20, 25, 30],
        durationFallback: 5,
        ratios: HUIMIAO_RATIOS,
        maxImages: 10,
        maxAudios: 5,
        maxVideos: 5,
        maxPromptChars: 20000,
    },
    /**
     * `hm-sd-2.5-full-30-10-10-deal-z`（2026-12-14 用户：修复适配）。
     *
     * 分辨率 **720p**；时长 **4–30 秒**；
     * 画幅 **21:9 / 16:9 / 4:3 / 1:1 / 3:4 / 9:16**。
     * 名字里的 `30-10-10` 是参考上限（图/视/音），不是时长区间 —— 必须显式登记，
     * 否则通用名字推导会把 `30-10` 当成 durationMin/Max。
     */
    "hm-sd-2.5-full-30-10-10-deal-z": {
        submitModel: "hm-sd-2.5-full-30-10-10-deal-z",
        resolution: "720p",
        resolutions: ["720p"],
        durationMin: 4,
        durationMax: 30,
        durations: durationRange(4, 30),
        durationPills: [4, 5, 6, 8, 10, 12, 15, 20, 25, 30],
        durationFallback: 5,
        ratios: ["21:9", "16:9", "4:3", "1:1", "3:4", "9:16"],
        maxImages: 30,
        maxAudios: 10,
        maxVideos: 10,
        maxPromptChars: 20000,
    },
    /**
     * `hm-sd-2.5-30-0-10-deal-x`（2026-12-14 用户：修复适配）。
     *
     * 分辨率 **720p / 480p / 1080p**（默认 720p）；时长 **4–30 秒**；
     * 画幅 **21:9 / 16:9 / 4:3 / 1:1 / 3:4 / 9:16**。
     * 名字里的 `30-0-10` 是参考上限（图/视/音），不是时长区间 —— 必须显式登记。
     */
    "hm-sd-2.5-30-0-10-deal-x": {
        submitModel: "hm-sd-2.5-30-0-10-deal-x",
        resolution: "720p",
        resolutions: ["720p", "480p", "1080p"],
        durationMin: 4,
        durationMax: 30,
        durations: durationRange(4, 30),
        durationPills: [4, 5, 6, 8, 10, 12, 15, 20, 25, 30],
        durationFallback: 5,
        ratios: ["21:9", "16:9", "4:3", "1:1", "3:4", "9:16"],
        maxImages: 30,
        maxAudios: 10,
        maxVideos: 0,
        maxPromptChars: 20000,
    },
    /**
     * `hm-sd-2.0-fast-gz-a`（2026-12-11 用户：修复适配）。
     *
     * 分辨率 **480p**；时长 **4–15 秒**；
     * 画幅 **21:9 / 16:9 / 4:3 / 1:1 / 3:4 / 9:16**。
     */
    "hm-sd-2.0-fast-gz-a": {
        submitModel: "hm-sd-2.0-fast-gz-a",
        resolution: "480p",
        resolutions: ["480p"],
        durationMin: 4,
        durationMax: 15,
        durations: durationRange(4, 15),
        durationPills: [4, 5, 6, 8, 10, 12, 15],
        durationFallback: 5,
        ratios: ["21:9", "16:9", "4:3", "1:1", "3:4", "9:16"],
        maxImages: 10,
        maxAudios: 5,
        maxVideos: 0,
        maxPromptChars: 20000,
    },
    /**
     * `hm-video-sd-2.0-fast-deal-gz`（2026-12-11 用户：修复适配）。
     *
     * 分辨率 **720p**；时长 **4–15 秒**；
     * 画幅 **21:9 / 16:9 / 4:3 / 1:1 / 3:4 / 9:16**。
     */
    "hm-video-sd-2.0-fast-deal-gz": {
        submitModel: "hm-video-sd-2.0-fast-deal-gz",
        resolution: "720p",
        resolutions: ["720p"],
        durationMin: 4,
        durationMax: 15,
        durations: durationRange(4, 15),
        durationPills: [4, 5, 6, 8, 10, 12, 15],
        durationFallback: 5,
        ratios: ["21:9", "16:9", "4:3", "1:1", "3:4", "9:16"],
        maxImages: 10,
        maxAudios: 5,
        maxVideos: 5,
        maxPromptChars: 20000,
    },
    /**
     * `hm-video-sd-2.0-fast-deal-m`（2026-12-11 用户：修复适配）。
     *
     * 分辨率 **720p**；时长 **4–15 秒**；
     * 画幅 **16:9 / 4:3 / 1:1 / 3:4 / 9:16**（无 21:9）。
     */
    "hm-video-sd-2.0-fast-deal-m": {
        submitModel: "hm-video-sd-2.0-fast-deal-m",
        resolution: "720p",
        resolutions: ["720p"],
        durationMin: 4,
        durationMax: 15,
        durations: durationRange(4, 15),
        durationPills: [4, 5, 6, 8, 10, 12, 15],
        durationFallback: 5,
        ratios: ["16:9", "4:3", "1:1", "3:4", "9:16"],
        maxImages: 10,
        maxAudios: 5,
        maxVideos: 5,
        maxPromptChars: 20000,
    },
    /**
     * `hm-video-magi-2.5-deal-n`（2026-12-30 用户接入）。
     *
     * 分辨率 **1080p**；时长 **4–30 秒**；
     * 画幅 **21:9 / 16:9 / 4:3 / 1:1 / 3:4 / 9:16**。
     * 参考上限按同族 `-deal-n`（无视频参考）兜底，真档位可由 `GET /v1/models` 实时覆盖。
     */
    "hm-video-magi-2.5-deal-n": {
        submitModel: "hm-video-magi-2.5-deal-n",
        resolution: "1080p",
        resolutions: ["1080p"],
        durationMin: 4,
        durationMax: 30,
        durations: durationRange(4, 30),
        durationPills: [4, 5, 6, 8, 10, 12, 15, 20, 25, 30],
        durationFallback: 5,
        ratios: ["21:9", "16:9", "4:3", "1:1", "3:4", "9:16"],
        maxImages: 10,
        maxAudios: 5,
        maxVideos: 0,
        maxPromptChars: 20000,
    },
};

/** 中文展示名 → id（用户在渠道里往往直接选「特价N-wan3.0-480p-支持真人-最多20s」）。 */
const HUIMIAO_NAME_ALIASES: Record<string, string> = {
    "特价n-wan3.0-480p-支持真人-最多20s": "hm-wan3.0-deal-480-n",
    "特价d-wan3.0-pro-全参-720p-支持人脸-按条": "hm-video-wan3-pro-deal-d",
};

/**
 * 把渠道里填的名字归一：`channelId::模型名` 先剥渠道前缀 → 中文展示名 → 官方 id，
 * 已带 `@造型` 之类变体后缀的先剥掉。
 *
 * 🔴 面板传进来的值在画布上是 `ch_xxx::hm-video-wan3.0-deal-mm`，不剥前缀会
 *    两张静态表都查不到、落进名字推导，用户看到的就是一套模糊规格（时长/分辨率全不对）。
 */
export function huimiaoModelId(model: string): string {
    const raw = String(model || "").trim();
    const decoded = raw.includes("::") ? raw.slice(raw.lastIndexOf("::") + 2) : raw;
    const bare = decoded.includes("@") ? decoded.slice(0, decoded.indexOf("@")) : decoded;
    const key = bare.toLowerCase();
    return HUIMIAO_NAME_ALIASES[key] || bare;
}

/** 名字里带的清晰度档（480p / 720p / 1080p / 768p / 2k）。 */
function resolutionFromName(name: string): string {
    const text = name.toLowerCase();
    if (/\b2k\b|[-_ ]2k[-_ ]|2k$/.test(text)) return "2k";
    if (/1080/.test(text)) return "1080p";
    if (/768/.test(text)) return "768p";
    if (/720/.test(text)) return "720p";
    if (/480/.test(text)) return "480p";
    return "720p";
}

/** 名字推导（目录拿不到时的兜底；永不返回 null）。 */
function huimiaoSpecFromModelName(model: string): HuimiaoVideoSpec {
    const id = huimiaoModelId(model);
    const name = id.toLowerCase();
    // Magi 2.5 deal-n（`hm-video-magi-2.5-deal-n`）：1080p · 4–30s · 六档画幅（含 21:9）。
    // 须先于通用名字推导：通用推导会把 `2.5` 误读成时长、默认 720p、且无 21:9。
    if (/magi[-_]?2\.5[-_]?deal[-_]?n\b/i.test(name)) {
        return {
            submitModel: id,
            resolution: "1080p",
            resolutions: ["1080p"],
            durationMin: 4,
            durationMax: 30,
            durations: durationRange(4, 30),
            durationPills: [4, 5, 6, 8, 10, 12, 15, 20, 25, 30],
            durationFallback: 5,
            ratios: ["21:9", "16:9", "4:3", "1:1", "3:4", "9:16"],
            maxImages: 10,
            maxAudios: 5,
            maxVideos: 0,
            maxPromptChars: 20000,
        };
    }
    // HappyWan 720-deal-xx：720p · 4–39s · 六档画幅（含 21:9）。须先于无 720 的 deal-xx。
    if (/happywan[-_]?720[-_]?deal\b/i.test(name)) {
        return {
            submitModel: id,
            resolution: "720p",
            resolutions: ["720p"],
            durationMin: 4,
            durationMax: 39,
            durations: durationRange(4, 39),
            durationPills: [4, 5, 6, 8, 10, 12, 15, 20, 25, 30, 35, 39],
            durationFallback: 39,
            ratios: ["21:9", "16:9", "4:3", "1:1", "3:4", "9:16"],
            maxImages: 10,
            maxAudios: 5,
            maxVideos: 0,
            maxPromptChars: 20000,
        };
    }
    // HappyWan deal-xx（deal-n / deal-m 等，不含 prime / 720）：480p · 4–45s · 六档画幅（含 21:9）。
    // `happywan-deal` 不吃 `happywan-prime-deal-*`（中间夹了 prime）。
    if (/happywan[-_]?deal\b/i.test(name)) {
        return {
            submitModel: id,
            resolution: "480p",
            resolutions: ["480p"],
            durationMin: 4,
            durationMax: 45,
            durations: durationRange(4, 45),
            durationPills: [4, 5, 6, 8, 10, 12, 15, 20, 25, 30, 35, 40, 45],
            durationFallback: 45,
            ratios: ["21:9", "16:9", "4:3", "1:1", "3:4", "9:16"],
            maxImages: 10,
            maxAudios: 5,
            maxVideos: 0,
            maxPromptChars: 20000,
        };
    }
    // HappyWan GZ：480/720p · 4–45s · 六档画幅（含 21:9）；默认 720p · 45s · 9:16。
    if (/happywan[-_]?gz\b/i.test(name)) {
        return {
            submitModel: id,
            resolution: "720p",
            resolutions: ["480p", "720p"],
            durationMin: 4,
            durationMax: 45,
            durations: durationRange(4, 45),
            durationPills: [4, 5, 6, 8, 10, 12, 15, 20, 25, 30, 35, 40, 45],
            durationFallback: 45,
            ratios: ["21:9", "16:9", "4:3", "1:1", "3:4", "9:16"],
            maxImages: 10,
            maxAudios: 5,
            maxVideos: 5,
            maxPromptChars: 20000,
        };
    }
    // Seedance 2.5 Full deal-z（`hm-sd-2.5-full-30-10-10-deal-z`）：720p · 4–30s · 六档含 21:9。
    // 须先于通用名字推导：`30-10-10` 会被 `[-_](\d+)[-_](\d+)` 误读成时长。
    if (/sd[-_]?2\.5[-_]?full(?:[-_]30[-_]10[-_]10)?(?:[-_]?deal[-_]?z)?\b/i.test(name) || /full[-_]?30[-_]?10[-_]?10[-_]?deal[-_]?z\b/i.test(name)) {
        return {
            submitModel: id,
            resolution: "720p",
            resolutions: ["720p"],
            durationMin: 4,
            durationMax: 30,
            durations: durationRange(4, 30),
            durationPills: [4, 5, 6, 8, 10, 12, 15, 20, 25, 30],
            durationFallback: 5,
            ratios: ["21:9", "16:9", "4:3", "1:1", "3:4", "9:16"],
            maxImages: 30,
            maxAudios: 10,
            maxVideos: 10,
            maxPromptChars: 20000,
        };
    }
    // Seedance 2.5 deal-x（`hm-sd-2.5-30-0-10-deal-x`）：720/480/1080p · 4–30s · 六档含 21:9；无视频参考。
    if (/sd[-_]?2\.5[-_]30[-_]0[-_]10[-_]?deal[-_]?x\b/i.test(name) || /sd[-_]?2\.5[-_]?deal[-_]?x\b/i.test(name)) {
        return {
            submitModel: id,
            resolution: "720p",
            resolutions: ["720p", "480p", "1080p"],
            durationMin: 4,
            durationMax: 30,
            durations: durationRange(4, 30),
            durationPills: [4, 5, 6, 8, 10, 12, 15, 20, 25, 30],
            durationFallback: 5,
            ratios: ["21:9", "16:9", "4:3", "1:1", "3:4", "9:16"],
            maxImages: 30,
            maxAudios: 10,
            maxVideos: 0,
            maxPromptChars: 20000,
        };
    }
    // Seedance 2.5 Flash deal-m（`hm-sd-2.5-flash-deal-m`）：720p · 4–30s · 六档含 21:9。须先于 2.0 deal-m。
    if (/sd[-_]?2\.5[-_]?flash[-_]?deal[-_]?m\b/i.test(name)) {
        return {
            submitModel: id,
            resolution: "720p",
            resolutions: ["720p"],
            durationMin: 4,
            durationMax: 30,
            durations: durationRange(4, 30),
            durationPills: [4, 5, 6, 8, 10, 12, 15, 20, 25, 30],
            durationFallback: 5,
            ratios: ["21:9", "16:9", "4:3", "1:1", "3:4", "9:16"],
            maxImages: 10,
            maxAudios: 5,
            maxVideos: 5,
            maxPromptChars: 20000,
        };
    }
    // Seedance 2.5 Flash deal-gz：720p · 4–30s · 六档画幅（含 21:9）。
    if (/sd[-_]?2\.5[-_]?flash[-_]?deal[-_]?gz\b/i.test(name)) {
        return {
            submitModel: id,
            resolution: "720p",
            resolutions: ["720p"],
            durationMin: 4,
            durationMax: 30,
            durations: durationRange(4, 30),
            durationPills: [4, 5, 6, 8, 10, 12, 15, 20, 25, 30],
            durationFallback: 5,
            ratios: ["21:9", "16:9", "4:3", "1:1", "3:4", "9:16"],
            maxImages: 10,
            maxAudios: 5,
            maxVideos: 5,
            maxPromptChars: 20000,
        };
    }
    // Wan 3.0 gf（`hm-video-wan3.0-gf`）：480/720/1080p · 2–30s · 五档画幅（无 21:9）。
    if (/wan[-_]?3\.?0[-_]?gf\b/i.test(name)) {
        return {
            submitModel: id,
            resolution: "720p",
            resolutions: ["480p", "720p", "1080p"],
            durationMin: 2,
            durationMax: 30,
            durations: durationRange(2, 30),
            durationPills: [2, 3, 4, 5, 6, 8, 10, 12, 15, 20, 25, 30],
            durationFallback: 5,
            ratios: HUIMIAO_RATIOS,
            maxImages: 10,
            maxAudios: 5,
            maxVideos: 5,
            maxPromptChars: 20000,
        };
    }
    // Seedance 2.0 Fast deal-gz：720p · 4–15s · 六档画幅（含 21:9）。须先于 deal-m / gz-a。
    if (/sd[-_]?2\.0[-_]?fast[-_]?deal[-_]?gz\b/i.test(name)) {
        return {
            submitModel: id,
            resolution: "720p",
            resolutions: ["720p"],
            durationMin: 4,
            durationMax: 15,
            durations: durationRange(4, 15),
            durationPills: [4, 5, 6, 8, 10, 12, 15],
            durationFallback: 5,
            ratios: ["21:9", "16:9", "4:3", "1:1", "3:4", "9:16"],
            maxImages: 10,
            maxAudios: 5,
            maxVideos: 5,
            maxPromptChars: 20000,
        };
    }
    // Seedance 2.0 Fast deal-m：720p · 4–15s · 五档画幅（无 21:9）。`deal-m` 不吃 `deal-mm`。
    if (/sd[-_]?2\.0[-_]?fast[-_]?deal[-_]?m\b/i.test(name)) {
        return {
            submitModel: id,
            resolution: "720p",
            resolutions: ["720p"],
            durationMin: 4,
            durationMax: 15,
            durations: durationRange(4, 15),
            durationPills: [4, 5, 6, 8, 10, 12, 15],
            durationFallback: 5,
            ratios: ["16:9", "4:3", "1:1", "3:4", "9:16"],
            maxImages: 10,
            maxAudios: 5,
            maxVideos: 5,
            maxPromptChars: 20000,
        };
    }
    // Seedance 2.0 Fast gz-a（`hm-sd-2.0-fast-gz-a`）：480p · 4–15s · 六档画幅。
    if (/sd[-_]?2\.0[-_]?fast[-_]?gz[-_]?a\b/i.test(name)) {
        return {
            submitModel: id,
            resolution: "480p",
            resolutions: ["480p"],
            durationMin: 4,
            durationMax: 15,
            durations: durationRange(4, 15),
            durationPills: [4, 5, 6, 8, 10, 12, 15],
            durationFallback: 5,
            ratios: ["21:9", "16:9", "4:3", "1:1", "3:4", "9:16"],
            maxImages: 10,
            maxAudios: 5,
            maxVideos: 0,
            maxPromptChars: 20000,
        };
    }
    const resolution = resolutionFromName(name);
    // 「最多20s」「4-30」「15s」这三种写法都能读到上界。
    const maxMatch = name.match(/(?:最多|max)[-_ ]*(\d{1,2})\s*s?/) || name.match(/[-_](\d{1,2})[-_ ]?s\b/);
    const durationMax = maxMatch ? Math.max(2, Math.min(60, Number(maxMatch[1]) || 0)) : 15;
    const minMatch = name.match(/[-_](\d{1,2})[-_](\d{1,2})[-_]/);
    const durationMin = minMatch ? Math.max(1, Math.min(durationMax, Number(minMatch[1]) || 4)) : Math.min(4, durationMax);
    // 名字里带「全参 / pro / full」的才吃视频参考，其余按「无视频参考」保守处理。
    const maxVideos = /全参|pro|full|prime/.test(name) ? 5 : 0;
    return {
        submitModel: id,
        resolution,
        resolutions: [resolution],
        durationMin,
        durationMax,
        durationFallback: Math.max(durationMin, Math.min(durationMax, 5)),
        ratios: HUIMIAO_RATIOS,
        maxImages: 9,
        maxAudios: 3,
        maxVideos,
        maxPromptChars: 20000,
    };
}

/**
 * 实时目录缓存（按模型 id 存）。
 *
 * 为什么需要它：面板拿档位是**同步**的，而权威规格只有 `GET /v1/models` 给。
 * 打开视频设置面板时先按 Key 预取一次目录（`prefetchHuimiaoLiveModels`），把结果塞这里，
 * 之后 `huimiaoVideoSpec()` 就能给出真实档位 —— 不然新上架的模型（如 `hm-video-wan3.0-deal-mm`）
 * 只能吃名字推导的模糊规格，用户会看到「时长不对 / 分辨率不对」。
 */
const huimiaoLiveSpecCache = new Map<string, HuimiaoLiveModel>();

export function rememberHuimiaoLiveModels(list: HuimiaoLiveModel[]): void {
    for (const item of list) {
        const id = String(item.id || "").trim().toLowerCase();
        if (id) huimiaoLiveSpecCache.set(id, item);
    }
}

export function huimiaoCachedLiveModel(model: string): HuimiaoLiveModel | null {
    if (!huimiaoLiveSpecCache.size) return null;
    return matchHuimiaoLiveModel([...huimiaoLiveSpecCache.values()], model);
}

export function clearHuimiaoLiveModels(): void {
    huimiaoLiveSpecCache.clear();
}

/** 取模型规格：实时目录（若已预取）→ 静态表 → 名字推导（永不返回 null）。导出给面板 / 探针用。 */
export function huimiaoVideoSpec(model: string): HuimiaoVideoSpec {
    const id = huimiaoModelId(model);
    const known = HUIMIAO_CATALOG_VIDEO_SPECS[id.toLowerCase()];
    const base = known ? { ...known, resolutions: known.resolutions.length ? known.resolutions : [known.resolution] } : huimiaoSpecFromModelName(id);
    const live = huimiaoCachedLiveModel(id);
    return live ? applyHuimiaoLiveModel(base, live) : base;
}

// ════════════════════════════════════════════════════════════════════════════════════════
// 实时目录（GET /v1/models）
// ════════════════════════════════════════════════════════════════════════════════════════

export type HuimiaoLiveModel = {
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
 * 解析 `GET /v1/models`。真实返回里时长档位在 `pricing.rules[0].durations`，
 * 画幅在 `capability_config.outputs[].ratios`（`supported_ratios` 是兼容并集，顺序不同但内容一致）。
 */
export function parseHuimiaoModelCatalog(payload: unknown): HuimiaoLiveModel[] {
    const root = readRecord(payload);
    const list = Array.isArray(root?.data) ? (root?.data as unknown[]) : Array.isArray(payload) ? (payload as unknown[]) : [];
    const out: HuimiaoLiveModel[] = [];
    for (const item of list) {
        const model = readRecord(item);
        if (!model) continue;
        const id = String(model.id || "").trim();
        if (!id) continue;
        const capability = readRecord(model.capability_config);
        const outputs = Array.isArray(capability?.outputs) ? (capability?.outputs as unknown[]) : [];
        const outputRatios: string[] = [];
        for (const output of outputs) {
            for (const ratio of readStringList(readRecord(output)?.ratios)) if (!outputRatios.includes(ratio)) outputRatios.push(ratio);
        }
        const pricing = readRecord(model.pricing);
        const rules = Array.isArray(pricing?.rules) ? (pricing?.rules as unknown[]) : [];
        const durations: number[] = [];
        for (const rule of rules) {
            for (const value of Array.isArray(readRecord(rule)?.durations) ? (readRecord(rule)?.durations as unknown[]) : []) {
                const seconds = Math.round(readNumber(value));
                if (seconds > 0 && !durations.includes(seconds)) durations.push(seconds);
            }
        }
        durations.sort((a, b) => a - b);
        const resolution = String(model.resolution || "").trim() || resolutionFromName(id);
        out.push({
            id,
            name: String(model.name || "").trim(),
            resolution,
            resolutions: readStringList(model.supported_resolutions).length ? readStringList(model.supported_resolutions) : [resolution],
            durationMin: Math.max(1, Math.round(readNumber(model.min_duration, 4))),
            durationMax: Math.max(1, Math.round(readNumber(model.max_duration, 15))),
            durations,
            ratios: outputRatios.length ? outputRatios : readStringList(model.supported_ratios).length ? readStringList(model.supported_ratios) : HUIMIAO_RATIOS,
            maxImages: Math.max(0, Math.round(readNumber(model.max_images, 0))),
            maxAudios: Math.max(0, Math.round(readNumber(model.max_audios, 0))),
            maxVideos: Math.max(0, Math.round(readNumber(model.max_videos, 0))),
            maxPromptChars: Math.max(1, Math.round(readNumber(model.max_prompt_chars, 5000))),
        });
    }
    return out;
}

/**
 * 把渠道里配的名字对到目录条目：**id 精确 → 展示名精确（忽略大小写）→ 唯一包含匹配**。
 * 找不到返回 null（调用方回退静态表，别硬猜成第一个模型 —— 那会静默换模型扣错钱）。
 */
export function matchHuimiaoLiveModel(list: HuimiaoLiveModel[], model: string): HuimiaoLiveModel | null {
    const id = huimiaoModelId(model).toLowerCase();
    if (!id) return null;
    const byId = list.find((item) => item.id.toLowerCase() === id);
    if (byId) return byId;
    const byName = list.find((item) => item.name.toLowerCase() === id);
    if (byName) return byName;
    const contains = list.filter((item) => item.id.toLowerCase().includes(id) || item.name.toLowerCase().includes(id) || id.includes(item.id.toLowerCase()));
    return contains.length === 1 ? contains[0] : null;
}

/** 静态规格 + 实时目录 → 最终规格（实时值优先，但绝不让上限变成 0 而卡死）。 */
export function applyHuimiaoLiveModel(base: HuimiaoVideoSpec, live: HuimiaoLiveModel | null): HuimiaoVideoSpec {
    if (!live) return base;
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
        maxImages: live.maxImages,
        maxAudios: live.maxAudios,
        maxVideos: live.maxVideos,
        maxPromptChars: live.maxPromptChars,
    };
}

// ════════════════════════════════════════════════════════════════════════════════════════
// 档位吸附（面板 / 提交共用同一口径）
// ════════════════════════════════════════════════════════════════════════════════════════

const HUIMIAO_RATIO_ASPECT: Record<string, number> = {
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
export function huimiaoRatioValue(model: string, size: string): string {
    return snapHuimiaoRatio(huimiaoVideoSpec(model), size);
}

/** 上面那套吸附的「按规格」版本：提交时用实时目录校正过的 spec，面板用静态 spec。 */
export function snapHuimiaoRatio(spec: HuimiaoVideoSpec, size: string): string {
    const ratios = spec.ratios.length ? spec.ratios : HUIMIAO_RATIOS;
    const raw = String(size || "").trim();
    if (ratios.includes(raw)) return raw;
    let ratio = raw;
    const match = raw.match(/^(\d{2,5})\s*[x×]\s*(\d{2,5})$/i);
    if (match) {
        const width = Number(match[1]);
        const height = Number(match[2]);
        if (width > 0 && height > 0) {
            const aspect = width / height;
            ratio = Object.keys(HUIMIAO_RATIO_ASPECT).reduce((best, item) =>
                Math.abs(Math.log(HUIMIAO_RATIO_ASPECT[item] / aspect)) < Math.abs(Math.log(HUIMIAO_RATIO_ASPECT[best] / aspect)) ? item : best,
            );
        }
    }
    if (ratios.includes(ratio)) return ratio;
    const aspect = HUIMIAO_RATIO_ASPECT[ratio];
    if (!aspect) return ratios[0];
    return ratios.reduce((best, item) =>
        Math.abs(Math.log(HUIMIAO_RATIO_ASPECT[item] / aspect)) < Math.abs(Math.log(HUIMIAO_RATIO_ASPECT[best] / aspect)) ? item : best,
    );
}

/** 画布秒数 → 目录档位：有逐秒档位表就就近吸附，否则夹在 min..max。 */
export function huimiaoDurationValue(model: string, seconds: string | number): number {
    return snapHuimiaoDuration(huimiaoVideoSpec(model), seconds);
}

export function snapHuimiaoDuration(spec: HuimiaoVideoSpec, seconds: string | number): number {
    const raw = Math.round(Number(seconds) || 0);
    const value = raw > 0 ? raw : Math.round(spec.durationFallback);
    // 连续区间（4–30、3–45 这种）保留手写秒数，只夹上下限。
    // durations 若只是少数固定档（只有 15、只有 30/45），才吸附到最近合法值。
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
    // 单档（只有 15 / 30 / 45）必须吸附。
    if (unique.length <= 1) return true;
    // 实时目录常只返回常用按钮（30、35、40、45），但模型实际接受整个区间。
    // 只有跳档很大的少数固定值才视为离散档，避免 33 被弹回 35。
    if (unique.length > 4) return false;
    return unique.some((value, index) => index > 0 && value - unique[index - 1] > 5);
}

/** 画布的画质档（`480` / `720` / `1080` / `2k`）→ 目录写法（`480p` / `720p` / `1080p` / `2k`）。 */
export function normalizeHuimiaoQuality(value: string): string {
    const raw = String(value || "").trim().toLowerCase();
    if (!raw) return "";
    if (/^\d{3,4}$/.test(raw)) return `${raw}p`;
    return raw;
}

/** 分辨率：用户画质档命中目录才用它，否则用目录默认档。 */
export function huimiaoResolutionValue(model: string, preferred?: string): string {
    const spec = huimiaoVideoSpec(model);
    const list = spec.resolutions.length ? spec.resolutions : [spec.resolution];
    const want = normalizeHuimiaoQuality(preferred || "");
    if (want) {
        const hit = list.find((item) => item.toLowerCase() === want);
        if (hit) return hit;
    }
    return list.includes(spec.resolution) ? spec.resolution : list[0];
}

/** 面板秒数胶囊（只用于展示：吸附永远以 `durations` 为准）。 */
export function huimiaoSecondOptions(model: string): number[] {
    const spec = huimiaoVideoSpec(model);
    if (spec.durationPills?.length) return [...new Set(spec.durationPills)].filter((value) => value >= spec.durationMin && value <= spec.durationMax).sort((a, b) => a - b);
    if (spec.durations?.length) return [...new Set(spec.durations)].sort((a, b) => a - b);
    const presets = [2, 3, 4, 5, 6, 8, 10, 12, 15, 20, 25, 30];
    return presets.filter((value) => value >= spec.durationMin && value <= spec.durationMax);
}

export function huimiaoSecondsMax(model: string): number {
    const spec = huimiaoVideoSpec(model);
    return spec.durations?.length ? Math.max(...spec.durations) : spec.durationMax || 30;
}

/**
 * 选中某灰苗型号时要落到节点上的默认画幅 / 时长 / 清晰度。
 * 与 AutoDL 的 `resolveAutodlH3VideoSettingDefaults` 同口径：只在「换模型」时写入，
 * 同一次 patch 里用户显式带的值优先。
 */
export function resolveHuimiaoVideoSettingDefaults(model = ""): { size?: string; videoSeconds?: string; vquality?: string } {
    const id = huimiaoModelId(model).toLowerCase();
    // Magi 2.5 deal-n（2026-12-30）：唯一 1080p · 4–30s · 六档画幅，默认 5 秒 · 9:16。
    if (/magi[-_]?2\.5[-_]?deal[-_]?n\b/i.test(id)) {
        return { size: "9:16", videoSeconds: "5", vquality: "1080p" };
    }
    // HappyWan 720-deal-xx（2026-12-16）：默认 720p · 39 秒 · 9:16。
    if (/happywan[-_]?720[-_]?deal\b/i.test(id)) {
        return { size: "9:16", videoSeconds: "39", vquality: "720p" };
    }
    // HappyWan GZ（2026-12-16）：可选 480p/720p，默认 720p · 45 秒 · 9:16。
    if (/happywan[-_]?gz\b/i.test(id)) {
        return { size: "9:16", videoSeconds: "45", vquality: "720p" };
    }
    // HappyWan deal-xx（2026-12-16）：默认 480p · 45 秒 · 9:16。
    if (/happywan[-_]?deal\b/i.test(id)) {
        return { size: "9:16", videoSeconds: "45", vquality: "480p" };
    }
    return {};
}

// ════════════════════════════════════════════════════════════════════════════════════════
// 请求体 / 响应解析
// ════════════════════════════════════════════════════════════════════════════════════════

export type HuimiaoVideoRequestBodyInput = {
    model: string;
    prompt: string;
    ratio: string;
    duration: number;
    resolution: string;
    imageUrls?: string[];
    audioUrls?: string[];
    videoUrls?: string[];
    /** 省略 = 平台默认（支持人脸处理的模型自动开启）。 */
    autoFaceProcessing?: boolean;
};

/**
 * 组装严格请求体：**只放文档声明过的字段**（多一个都会被 `unsupported_field` 拒）。
 * 空数组一律不发（平台按「字段存在」计数，空数组虽合法但没必要）。
 */
export function buildHuimiaoVideoRequestBody(input: HuimiaoVideoRequestBodyInput): Record<string, unknown> {
    const spec = huimiaoVideoSpec(input.model);
    const payload: Record<string, unknown> = {
        model: spec.submitModel,
        prompt: String(input.prompt || "").trim().slice(0, spec.maxPromptChars),
        ratio: input.ratio,
        duration: Math.max(1, Math.round(input.duration)),
        resolution: input.resolution,
    };
    const imageUrls = (input.imageUrls || []).slice(0, spec.maxImages).filter(Boolean);
    const audioUrls = spec.maxAudios > 0 ? (input.audioUrls || []).slice(0, spec.maxAudios).filter(Boolean) : [];
    const videoUrls = spec.maxVideos > 0 ? (input.videoUrls || []).slice(0, spec.maxVideos).filter(Boolean) : [];
    if (imageUrls.length) payload.image_urls = imageUrls;
    if (audioUrls.length) payload.audio_urls = audioUrls;
    if (videoUrls.length) payload.video_urls = videoUrls;
    if (typeof input.autoFaceProcessing === "boolean") payload.auto_face_processing = input.autoFaceProcessing;
    return payload;
}

/**
 * 幂等键：字符集必须是 `[A-Za-z0-9._:-]`、长度 8–80。
 *
 * 同一个业务任务的重试要复用同一个键（上游「同键同参」直接返原任务、不二次扣费），
 * 所以由调用方传进来；这里只负责清洗 / 补长，绝不掺随机。
 */
export function normalizeHuimiaoIdempotencyKey(seed: string): string {
    const cleaned = String(seed || "").replace(/[^A-Za-z0-9._:-]/g, "").slice(0, 80);
    return cleaned.length >= 8 ? cleaned : `hmvideo.${cleaned}${"0".repeat(Math.max(0, 8 - cleaned.length))}`.slice(0, 80);
}

/** 提交响应 → 任务 id（`id` 优先，退化到 `task_id` / `public_id`）。 */
export function readHuimiaoTaskId(payload: unknown): string {
    const root = readRecord(payload);
    const direct = readRecord(root?.data) || root;
    for (const key of ["id", "task_id", "taskId", "public_id"]) {
        const value = String(direct?.[key] ?? "").trim();
        if (value) return value;
    }
    return "";
}

/** failed 时的原因：`error` 可能是 `{code,message}` 也可能是字符串，还有 `failure_reason`。 */
export function readHuimiaoTaskError(payload: unknown): string {
    const root = readRecord(payload);
    const error = root?.error;
    const record = readRecord(error);
    const message = String(record?.message || (typeof error === "string" ? error : "") || "").trim();
    const code = String(record?.code || root?.error_code || "").trim();
    if (message && code && !message.includes(code)) return `${message}（${code}）`;
    if (message) return message;
    const reason = String(root?.failure_reason || root?.message || "").trim();
    return reason || code;
}

export type HuimiaoTaskState = { status: "pending" } | { status: "failed"; error: string } | { status: "completed"; downloadUrl: string };

/**
 * 查询响应 → 状态。
 * `completed` 一定要带 `download_url`；没有直链时由调用方拼 `/videos/{id}/content`（同样要 Bearer）。
 */
export function readHuimiaoTaskState(payload: unknown): HuimiaoTaskState {
    const root = readRecord(payload);
    const direct = readRecord(root?.data) || root;
    const status = String(direct?.status || "").trim().toLowerCase();
    if (status === "failed" || status === "canceled" || status === "cancelled" || status === "error") {
        return { status: "failed", error: readHuimiaoTaskError(direct) };
    }
    if (status !== "completed" && status !== "succeeded") return { status: "pending" };
    const metadata = readRecord(direct?.metadata);
    const downloadUrl = String(direct?.download_url || direct?.url || direct?.video_url || metadata?.download_url || metadata?.url || metadata?.video_url || "").trim();
    return { status: "completed", downloadUrl };
}

/** 上游错误码 → 一句能照做的话（只翻灰苗自己会吐的那几个业务码）。 */
export function explainHuimiaoErrorCode(code: string): string {
    const key = String(code || "").trim().toLowerCase();
    if (!key) return "";
    if (key === "prompt_content_rejected") return "提示词被内容拦截挡下（`prompt_content_rejected`）：请求没建任务、也没冻结积分，改一下措辞再提交即可。";
    if (key === "idempotency_key_reused") return "这个幂等键配了不同的参数（`idempotency_key_reused`）：上游拒绝复用同一个键提交不同内容，也没扣费 —— 重新生成一次会换新键。";
    if (key === "insufficient_credits" || key === "insufficient_balance") return "账户积分不足（`insufficient_credits`）：任务没有创建，去门户充值后再提交。";
    if (key === "source_fetch_failed") return "上游拉不到参考素材地址（`source_fetch_failed`）：参考图/音频必须是公网可访问的 HTTPS 直链，本机地址和外网图床经常拉不到。";
    if (key === "unsupported_field") return "请求里带了平台不认的字段（`unsupported_field`）：灰苗是严格 JSON 解析，多一点字段都会拒。";
    if (key === "rate_limited" || key === "too_many_requests") return "触发了账号的限流（`rate_limited`）：同一账户的活动任务数有上限，等上一条出片再提交。";
    return "";
}

/** 从任意错误响应体里抠 `error.code`。 */
export function readHuimiaoErrorCode(payload: unknown): string {
    const root = readRecord(payload);
    const error = readRecord(root?.error);
    return String(error?.code || root?.error_code || root?.code || "").trim();
}
