/**
 * 聚算 Hub（`*.jusuanhub.com`）媒体协议层 —— 2026-11-12 接入 `qwen-image-2.1` / `minimax-h3`。
 *
 * 这一家不是 OpenAI 形状：两种媒体都是**异步 job**，而且参数名完全自成一派。
 * 契约来源不是 /docs/image、/docs/video 那两张通用页（门户里写着「本站暂未开放该类型的模型」，
 * 只有 endpoint 和「提交 → 查询 → 下载」三段），真正的字段表在门户的公开模型接口：
 *
 *   GET /api/models/{model}   →  { endpoint, contract{...}, requestFields[...] }
 *
 * 实测到的要点（改动前请先复核这个接口，别凭记忆改）：
 *
 *   qwen-image-2.1   POST /v1/images/generations
 *     · 必填 model / prompt（≤10000 字）
 *     · 画幅**只收 14 个白名单值**（7 比例 × 2 清晰度档），传别的直接 400；
 *       标准档 `1024x1024 … 896x1184`、超清档 `1536x2752 … 2752x1536`
 *     · 参考图 `input_image_urls`（0–10 张，公网 URL 或 `data:image`）；没有上传接口、
 *       也不收 `*_asset_id`（给了会 `asset_id_not_supported`）
 *     · steps 固定 8、guidance_scale 固定 1、imageCount 固定 1 —— 一个都别发
 *
 *   minimax-h3       POST /v1/media/generations
 *     · 必填 model / prompt（≤7000）/ **seconds（整数 5–15）** / **generationMode**
 *     · generationMode 四选一，且必须和素材精确匹配：
 *         t2v（无图）/ i2v（首帧 input_image_url）/ first_last_frame_video（+ end_image_url）
 *         / universal_reference_video（referenceInputs[] ≤9 图 + 1 视频 + 3 音频）
 *     · 可选 resolutionTier（544p|768p）、aspectRatio（16:9|1:1|21:9|3:4|4:3|9:16）
 *
 *   两者共用：`GET /v1/jobs/{jobId}` → 终态读 `outputs[].contentUrl`；
 *   🔴 **下载 contentUrl 也要带同一个 Bearer**，所以结果必须由前端取回二进制再转 dataURL，
 *      直接丢给 `<img src>` / `<video src>` 只会拿到 401。
 *
 * 这里只放**纯逻辑**（谓词 / 尺寸表 / 请求体 / 响应解析），不碰 axios —— 探针可以直接喂 JSON。
 * 真正的收发在 image.ts / video.ts 里，用它们各自已有的 aiApiUrl / aiHeaders。
 */

/** `https://yuanhuisuan.space.jusuanhub.com` 之类都算；也接受已带 `/v1` 的写法。 */
export function isJusuanhubMediaBaseUrl(baseUrl: string): boolean {
    const raw = String(baseUrl || "").trim();
    if (!raw) return false;
    try {
        const hasProtocol = /^[a-z][a-z0-9+.-]*:/.test(raw) && /^https?:\/\//i.test(raw);
        const host = new URL(hasProtocol ? raw : `https://${raw}`).hostname;
        return /(^|\.)jusuanhub\.com$/i.test(host);
    } catch {
        return /(^|\.)jusuanhub\.com(\/|:|$)/i.test(raw);
    }
}

/**
 * 计费代理模式的哨兵 Key（`runWithJusuanhubKeyFailover` 的 `billingProxyKeys`）。
 *
 * 🔴 调用方拿到它必须落回**空串**再拼 headers：服务端代理（`emptyAuthHeader`）只替换
 * 空 `Bearer `；假 Key 会让代理误以为「用户自己带了 Key」而不注入，上游直接 401。
 * 哨兵存在的意义只是让重试环以「单 Key 链路」跑起来（singleKey 预算、轮询钉 Key 都不破例）。
 */
export const JUSUANHUB_BILLING_PROXY_SENTINEL = "__billing_proxy__";

// ════════════════════════════════════════════════════════════════════════════════════════
// 多 Key：随机顺序 + 失败换下一个
// ════════════════════════════════════════════════════════════════════════════════════════

/**
 * 把 Key 列表**洗牌**（`random` 只为探针注入，业务侧用默认 `Math.random`）。
 *
 * 为什么随机而不是「从第一个开始轮」：这一家的额度是**按账户**算的（`queued.maxUnits` /
 * `running.maxUnits` 都是账户级），几个 Key 各属一个账户；固定从第一个开始试，等于所有并发
 * 都先砸在同一个账户的队列上，撞 429 的概率最高。
 *
 * 返回的是**完整列表**而不是单个 Key：提交时按这个顺序逐个试，前面被 401/402/429 挡掉就换下一个
 * （见 `runWithJusuanhubKeyFailover`）。洗牌保证每个 Key 都有机会排在第一位。
 *
 * 🔴 选中的 Key 必须钉住整条链路（提交 → 轮询 job → 取字节）：聚算的 job 是**账户级**的，
 * key A 提交的 `jobId` 用 key B 查 `GET /v1/jobs/{id}` 只会 404（看起来像「任务凭空消失」）。
 * 所以别在 `aiHeaders` 一类每请求都跑的地方洗牌。
 */
export function orderJusuanhubApiKeys(keys: readonly string[], random: () => number = Math.random): string[] {
    const clean = Array.from(new Set(keys.map((key) => String(key || "").trim()).filter(Boolean)));
    // Fisher-Yates：保证是均匀的全排列，不是「随机起点后按原序」那种半吊子洗牌。
    for (let i = clean.length - 1; i > 0; i -= 1) {
        const raw = Math.floor(random() * (i + 1));
        const j = Math.min(Math.max(raw, 0), i);
        const swap = clean[i];
        clean[i] = clean[j];
        clean[j] = swap;
    }
    return clean;
}

/**
 * 这个状态码该不该换一个 Key 再试。
 *
 * 只有「跟这个账户/这把 Key 有关」的失败才值得换：
 *  · 401 / 403 —— Key 无效、被禁、或该账户没有这个模型的权限；
 *  · 402       —— 余额/额度不足；
 *  · 422       —— 请求被账户级校验挡下（用户 2026-11-21 要求：撞 422 也自动换下一个 Key）。
 *                典型是额度/配额类校验失败或该账户的内容审校拒绝 —— 同一个请求换把 Key 再发
 *                是用户明确要的行为；400（纯参数错，换谁都会挂）仍不换。
 *  · 429       —— **这个账户的队列排满**（`queued.maxUnits:80 / unitsPerJob:8` 最多排 10 条）。
 *                这是换 Key 最值钱的场景：另一个账户可能还有空位。
 *
 * 502 / 503 / 504 是上游自己炸，400 是参数错 —— 换 Key 也一样，白白多烧一次请求。
 */
export function isJusuanhubKeyFailoverStatus(status: number): boolean {
    return status === 401 || status === 402 || status === 403 || status === 422 || status === 429;
}

/**
 * 把换 Key 环记录的逐把失败状态码压成一行摘要：`[402,402,401] → "402×2、401×1"`。
 *
 * 为什么要这个（用户 2026-11-22 报障：挂了 10 多把 Key 还总报错）：默认文案只能说「每一把都被拒过」，
 * 用户没法分辨是「全都没积分（402）」还是「有几把失效（401）」。摘要直接给出每类状态码的把数，
 * 402×N 一眼看出是账户余额问题。注意：「余额 < 10 积分调用会 402」是**聚算门户服务端**的预扣规则
 * （钱包页警告），画布没有任何本地积分闸门；该门槛按预扣金额判定，生图预扣低、低于门槛也能过，
 * 视频（预扣高）才容易撞上。402 一律以上游返回为准，别在画布侧猜。
 * 纯逻辑，探针直接测；顺序按首次出现排，重复归并计数。
 */
export function summarizeJusuanhubKeyFailoverStatuses(statuses: readonly number[]): string {
    const tally: Array<{ code: number; count: number }> = [];
    for (const raw of statuses) {
        const code = Math.floor(Number(raw) || 0);
        if (!code) continue;
        const found = tally.find((entry) => entry.code === code);
        if (found) found.count += 1;
        else tally.push({ code, count: 1 });
    }
    return tally.map((entry) => `${entry.code}×${entry.count}`).join("、");
}

/**
 * 从上游 4xx/5xx 响应体里抠出「为什么被拒」的一行话。
 *
 * 🔴 422 的真实原因只存在于 body 里（2026-11-22 排障）：聚算门户对 422 的分类文案有一整套
 *   `code` 体系 —— `moderation_blocked`（内容审核未通过）/ `unsupported_combination`
 *   （取值或组合不在开放范围）/ `invalid_source_url`（素材链接取不到）/ `media_overflow_invalid`
 *   （overflow 参数有误）等，而画布之前只看状态码就换 Key，把原因全丢了：用户只看到
 *   「一片 422」，完全不知道该改提示词还是改素材还是等。
 *
 * 识别的 body 形状（宽松匹配）：`{error:{code,message,details}}`、`{code,message,details}`、
 * `{detail:{...}}`；`details.constraint` / `details[].constraint` 是门户用来翻人类文案的字段。
 * 纯逻辑（输入是 axios 形状的普通对象），探针直接喂假对象测。
 */
export type JusuanhubUpstreamErrorLike = {
    response?: { status?: number; data?: unknown };
};

export function describeJusuanhubUpstreamError(error: unknown): string {
    const data = (error as JusuanhubUpstreamErrorLike | undefined)?.response?.data;
    if (!data || typeof data !== "object") return typeof data === "string" && data.trim() ? describeJusuanhubUpstreamText(data) : "";
    const payload = data as {
        code?: unknown; message?: unknown; msg?: unknown; detail?: unknown; details?: unknown;
        error?: { code?: unknown; message?: unknown; details?: unknown } | string;
    };
    const inner = typeof payload.error === "object" && payload.error ? payload.error : payload;
    const code = typeof inner.code === "string" || typeof inner.code === "number" ? String(inner.code) : "";
    const message = typeof inner.message === "string" ? inner.message : typeof payload.detail === "string" ? payload.detail : "";
    const details = inner.details ?? (typeof payload.error === "object" ? payload.error?.details : undefined);
    const constraints = readJusuanhubConstraintLabels(details);
    const parts = [code, message.trim()].filter(Boolean);
    if (!parts.length && !constraints.length) {
        return typeof payload.error === "string" && payload.error.trim() ? `上游原因：${payload.error.trim()}` : "";
    }
    let text = "上游原因";
    if (parts.length) text += `：${parts.join("：")}`;
    if (constraints) text += parts.length ? `（${constraints}）` : `：${constraints}`;
    const hint = explainJusuanhubErrorCode(code, details);
    if (hint) text += `；${hint}`;
    return text;
}

/**
 * 门户 `error.code` → 一句「接下来该改什么」。
 *
 * 🔴 为什么非加不可（2026-12-07 用户报障「minimax-h3 生视频报错」）：门户这两类失败的真实原因只写在
 * `error.code` 里，原样抛给用户就是一串英文 —— 而它们的处置方式**完全相反**：
 *
 *  · `portal_user_media_quota_exceeded`（HTTP 429）**不是 Key 的问题、也不是没钱**，是**账号并发上限**：
 *    实测免费档 `details.limit = 1`，只要还有 1 条视频没出片，第 2 条一律被拒。所以「铺 N 镜视频」
 *    从第 2 条起必然报错；换 Key 也没用（12 把 Key 同属一个账号时会一起被拒）。
 *    正确做法：一条一条来（等上一条出片）、给 Key 开「立即名额满时自动转闲时」、或升会员。
 *  · `source_fetch_failed`（HTTP 502）是**参考素材地址他们拉不到**：境外图床（wikimedia 之类）实测必挂，
 *    而我们自己的 `/api/temp-media`（Cloudflare 全球边缘）实测可拉。所以别去改 Key / 改模型。
 *
 * 认不出的 code 一律返回空串，保持「只复述上游原话」的旧行为。
 */
export function explainJusuanhubErrorCode(code: string, details?: unknown): string {
    const key = String(code || "").trim().toLowerCase();
    if (!key) return "";
    const record = asRecord(details) || {};
    if (key === "portal_user_media_quota_exceeded") {
        const limitRaw = Number(record.limit);
        const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? String(Math.floor(limitRaw)) : "1";
        const tier = typeof record.tierName === "string" && record.tierName.trim() ? `，当前档位「${record.tierName.trim()}」` : "";
        return `这是账号的并发名额上限${tier}：同时只能有 ${limit} 条未完成的媒体任务，已有任务仍在运行，所以这一条没进队（跟 Key、余额、提示词都无关）。请等上一条完成后再提交；要连发就去门户 /keys 给 Key 勾「立即名额满时自动转闲时」，或升级会员。`;
    }
    if (key === "source_fetch_failed") {
        return "上游下载不到参考素材：这张图/视频的公网地址在他们的网络里取不到。请换成公网可访问的直链（本站临时托管 /api/temp-media 通常能拉，境外图床常不行），或断开参考图重试。";
    }
    if (key === "invalid_source_url") {
        return "参考素材链接无效或已过期（本地 blob/data 地址、临时链接过期都会这样）。请重新上传参考图后再提交。";
    }
    return "";
}

/** 从上游错误里读 `error.code`（读不到给空串）；给文案层判断「这是不是账号级业务拒绝」用。 */
export function readJusuanhubErrorCode(error: unknown): string {
    const payload = asRecord((error as JusuanhubUpstreamErrorLike | undefined)?.response?.data);
    if (!payload) return "";
    const inner = asRecord(payload.error) || payload;
    const code = inner.code ?? payload.code;
    return typeof code === "string" || typeof code === "number" ? String(code) : "";
}

/** 把 `details` 里的 constraint 标签读成 `constraint: xxx` 片段（门户凭它翻人类文案）。 */
function readJusuanhubConstraintLabels(details: unknown): string {
    if (!details || typeof details !== "object") return "";
    const source = details as { constraint?: unknown; param?: unknown; constraints?: unknown; stage?: unknown };
    const single = typeof source.constraint === "string" && source.constraint.trim()
        ? `constraint: ${source.constraint.trim()}${typeof source.param === "string" && source.param.trim() ? `（${source.param.trim()}）` : ""}`
        : "";
    if (single) return single;
    if (Array.isArray(source.constraints)) {
        const labels = source.constraints
            .map((item) => (typeof item === "string" ? item : typeof (item as { constraint?: unknown })?.constraint === "string" ? String((item as { constraint?: unknown }).constraint) : ""))
            .filter(Boolean)
            .slice(0, 4);
        if (labels.length) return `constraint: ${labels.join("、")}`;
    }
    return "";
}

/** body 是纯文本时的兜底：截断一段，别把 HTML 也当原因展示。 */
function describeJusuanhubUpstreamText(text: string): string {
    const trimmed = text.trim();
    if (!trimmed || /<[a-z][\s\S]*>/i.test(trimmed)) return "";
    return `上游原因：${trimmed.slice(0, 160)}${trimmed.length > 160 ? "…" : ""}`;
}

// ════════════════════════════════════════════════════════════════════════════════════════
// 图片：qwen-image-2.1
// ════════════════════════════════════════════════════════════════════════════════════════

/**
 * 7 种比例 × 2 档清晰度。**这是白名单，不是可推算的公式**：上游对不认识的尺寸直接 400，
 * 所以只能查表 + 找最近比例，绝不能把任意 `WxH` 直接塞过去。
 *
 * 比例标签按「横 → 方 → 竖」排，`1:1` 放第一位是给「猜不出来时」当兜底的。
 */
export const JUSUANHUB_IMAGE_SIZE_TABLE = {
    standard: {
        "1:1": "1024x1024",
        "16:9": "1376x768",
        "4:3": "1184x896",
        "3:2": "1248x832",
        "9:16": "768x1376",
        "3:4": "896x1184",
        "2:3": "832x1248",
    },
    ultra: {
        "1:1": "2048x2048",
        "16:9": "2752x1536",
        "4:3": "2400x1792",
        "3:2": "2528x1696",
        "9:16": "1536x2752",
        "3:4": "1792x2400",
        "2:3": "1696x2528",
    },
} as const;

export type JusuanhubImageTier = keyof typeof JUSUANHUB_IMAGE_SIZE_TABLE;

/** 所有合法画幅（14 个），给探针 / 兜底校验用。 */
export function listJusuanhubImageSizes(): string[] {
    return [
        ...Object.values(JUSUANHUB_IMAGE_SIZE_TABLE.standard),
        ...Object.values(JUSUANHUB_IMAGE_SIZE_TABLE.ultra),
    ];
}

const JUSUANHUB_RATIO_PRESETS: Array<{ label: keyof (typeof JUSUANHUB_IMAGE_SIZE_TABLE)["standard"]; value: number }> = [
    { label: "1:1", value: 1 },
    { label: "16:9", value: 16 / 9 },
    { label: "4:3", value: 4 / 3 },
    { label: "3:2", value: 3 / 2 },
    { label: "9:16", value: 9 / 16 },
    { label: "3:4", value: 3 / 4 },
    { label: "2:3", value: 2 / 3 },
];

/** 把 `9:16` / `1024x1536` / `auto` / 空 都收成一个比例标签；认不出给 `1:1`。 */
export function resolveJusuanhubImageRatio(size: string): keyof (typeof JUSUANHUB_IMAGE_SIZE_TABLE)["standard"] {
    const raw = String(size || "").trim();
    if (!raw || /^(auto|adaptive|adaptive)$/i.test(raw)) return "1:1";
    const ratioMatch = raw.match(/^(\d+(?:\.\d+)?)\s*[:/]\s*(\d+(?:\.\d+)?)$/);
    const sizeMatch = raw.match(/^(\d+)\s*[xX×]\s*(\d+)$/);
    const pair = ratioMatch
        ? [Number(ratioMatch[1]), Number(ratioMatch[2])]
        : sizeMatch
          ? [Number(sizeMatch[1]), Number(sizeMatch[2])]
          : null;
    if (!pair || !(pair[0] > 0) || !(pair[1] > 0)) return "1:1";
    const ratio = pair[0] / pair[1];
    let best = JUSUANHUB_RATIO_PRESETS[0];
    let bestDistance = Number.POSITIVE_INFINITY;
    for (const preset of JUSUANHUB_RATIO_PRESETS) {
        const distance = Math.abs(Math.log(ratio) - Math.log(preset.value));
        if (distance < bestDistance) {
            bestDistance = distance;
            best = preset;
        }
    }
    return best.label;
}

/**
 * 质量档 → 清晰度档。`QUALITY_BASE`（image.ts）里 1024 是 `低/标准`，2048 起才是 `中/高/HD/2K`，
 * 所以 ≥2048 一律进超清档（超清档短边 1536 起，正好对上 2K 的观感）。
 */
export function resolveJusuanhubImageTier(quality?: string): JusuanhubImageTier {
    const value = String(quality || "").trim().toLowerCase();
    if (!value) return "standard";
    if (/^(medium|hd|high|xhigh|max|2k|4k|1536|2048|2880|3328|3840)$/.test(value)) return "ultra";
    return "standard";
}

/** 最终发给上游的 `size`（只可能是那 14 个值之一）。 */
export function resolveJusuanhubImageSize(size: string, quality?: string): string {
    const tier = resolveJusuanhubImageTier(quality);
    const ratio = resolveJusuanhubImageRatio(size);
    return JUSUANHUB_IMAGE_SIZE_TABLE[tier][ratio];
}

export type JusuanhubImageRequestBody = {
    model: string;
    prompt: string;
    size: string;
    input_image_urls?: string[];
};

/**
 * 上游只收**公网 http(s) 地址**。`data:` / `blob:` 一律剔掉：这家 nginx 对请求体里的
 * `data:image` 直接 403（实测，1×1 的也一样），字面上「支持」但根本过不去。
 */
function publicHttpUrls(values: string[] | undefined, limit: number): string[] {
    return (values || [])
        .map((value) => String(value || "").trim())
        .filter((value) => /^https?:\/\//i.test(value))
        .slice(0, limit);
}

/**
 * 文生图 / 图生图共用一个请求体：有参考图就带 `input_image_urls`（数组），没有就是纯文生图。
 *
 * 不发 `imageCount` / `steps` / `guidance_scale`：上游把这三个写死成 1 / 8 / 1，
 * 发别的值（哪怕一样）只是在给 400 多开一个口子。
 */
export function buildJusuanhubImageRequestBody(input: {
    model: string;
    prompt: string;
    size?: string;
    quality?: string;
    imageUrls?: string[];
}): JusuanhubImageRequestBody {
    const urls = publicHttpUrls(input.imageUrls, 10);
    return {
        model: String(input.model || "").trim(),
        prompt: String(input.prompt || ""),
        size: resolveJusuanhubImageSize(input.size || "", input.quality),
        ...(urls.length ? { input_image_urls: urls } : {}),
    };
}

// ════════════════════════════════════════════════════════════════════════════════════════
// 视频：minimax-h3
// ════════════════════════════════════════════════════════════════════════════════════════

/** 上游只收 5–15 秒的**整数**（枚举，不是区间），越界会被 400。 */
export const JUSUANHUB_VIDEO_MIN_SECONDS = 5;
export const JUSUANHUB_VIDEO_MAX_SECONDS = 15;

export function resolveJusuanhubVideoSeconds(value: string | number | undefined): number {
    const numeric = Math.round(Number(value));
    if (!Number.isFinite(numeric)) return JUSUANHUB_VIDEO_MIN_SECONDS;
    return Math.min(JUSUANHUB_VIDEO_MAX_SECONDS, Math.max(JUSUANHUB_VIDEO_MIN_SECONDS, numeric));
}

const JUSUANHUB_VIDEO_ASPECTS = ["21:9", "16:9", "4:3", "1:1", "3:4", "9:16"] as const;
export type JusuanhubVideoAspect = (typeof JUSUANHUB_VIDEO_ASPECTS)[number];

/** 与 `normalizeVideoRatio` 同一套比例（含 21:9），但这里是本模块自足的，避免与 video.ts 循环引用。 */
export function resolveJusuanhubVideoAspect(size: string): JusuanhubVideoAspect {
    const raw = String(size || "").trim();
    if (!raw || /^auto$/i.test(raw) || /^adaptive$/i.test(raw)) return "16:9";
    if ((JUSUANHUB_VIDEO_ASPECTS as readonly string[]).includes(raw)) return raw as JusuanhubVideoAspect;
    const ratioMatch = raw.match(/^(\d+(?:\.\d+)?)\s*[:/]\s*(\d+(?:\.\d+)?)$/);
    const sizeMatch = raw.match(/^(\d+)\s*[xX×]\s*(\d+)$/);
    const pair = ratioMatch
        ? [Number(ratioMatch[1]), Number(ratioMatch[2])]
        : sizeMatch
          ? [Number(sizeMatch[1]), Number(sizeMatch[2])]
          : null;
    if (!pair || !(pair[0] > 0) || !(pair[1] > 0)) return "16:9";
    const ratio = pair[0] / pair[1];
    let best: JusuanhubVideoAspect = "16:9";
    let bestDistance = Number.POSITIVE_INFINITY;
    for (const aspect of JUSUANHUB_VIDEO_ASPECTS) {
        const [w, h] = aspect.split(":").map(Number);
        const distance = Math.abs(Math.log(ratio) - Math.log(w / h));
        if (distance < bestDistance) {
            bestDistance = distance;
            best = aspect;
        }
    }
    return best;
}

/**
 * 清晰度只有 544p / 768p 两档：`vquality` 里 ≤600 的（480/544/576）进 544p，
 * 其余（720/768/900/1080/2K…）一律 768p —— 上游没有更高档，传 1080p 只会 400。
 */
/**
 * 画布上的 `vquality` → 上游的 `resolutionTier`。上游只有 **544p / 768p** 两档。
 *
 * 🔴 **默认档是 544p**（2026-11-12 用户要求）：这一家的 544p 出片快一倍（65s vs 123s），
 * 适合先看构图再重跑，所以「用户还没选过」就应该落在 544p。
 *
 * 难点在于画布没有「未选择」这个状态 —— 全局 `vquality` 的默认值是 `"720"`（给 relay H3 那类
 * 720/1080/2K 的模型用的），而聚算没有 720 这一档。所以 `""` 和 `"720"` 都当作**未选择 → 544p**：
 * 用户一旦在面板上点了 544p / 768p，值就变成 `"544"` / `"768"`，从此按他自己的选择走。
 * `1080` / `2k` / `768` 这些是**显式选过高清**的历史值 → 768p。
 */
export function resolveJusuanhubVideoResolutionTier(vquality: string): "544p" | "768p" {
    const raw = String(vquality || "").trim().toLowerCase();
    if (!raw || raw === "720" || raw === "720p") return "544p";
    const numeric = Number(raw.replace(/p$/, ""));
    if (Number.isFinite(numeric) && numeric > 0 && numeric <= 600) return "544p";
    return "768p";
}

/**
 * 面板只该给这两档（列表顺序 = 面板顺序）。`value` 就是 `resolutionTier` 去掉 p。
 *
 * 544p 不是「缩水选项」而是正经一档：16:9 出 960×544、21:9 出 1280×544、9:16 出 544×960，
 * 出片快、适合先看构图再重跑。以前面板借用了 relay H3 的 `720/1080/2K`，三个值全被后端
 * 收成 768p —— 用户点 1080p 拿到的仍是 768p，等于在骗人。
 */
export const JUSUANHUB_VIDEO_RESOLUTION_OPTIONS = [
    { value: "544", label: "544p" },
    { value: "768", label: "768p" },
] as const;

/**
 * 画布上存的 `vquality` 是历史遗留的（可能有 480 / 720 / 1080 / 2k），
 * 一律收敛成这两档之一，否则面板会出现「一个都不选中」。未选择 → `544`（见上一个函数的说明）。
 */
export function normalizeJusuanhubVideoQuality(vquality: string): "544" | "768" {
    return resolveJusuanhubVideoResolutionTier(vquality) === "544p" ? "544" : "768";
}

export type JusuanhubVideoMode = "t2v" | "i2v" | "first_last_frame_video" | "universal_reference_video";

/**
 * 参考图数量 → generationMode。**上游要求「模式与素材精确匹配」，猜错会 400**：
 *   0 张 → t2v
 *   1 张 → i2v（首帧）—— 画布里「连一条图片到视频节点」就是这个意思
 *   ≥2 张 → universal_reference_video（全能参考，≤9 张）
 *
 * 为什么不给 2 张走 `first_last_frame_video`：本项目里连到视频节点的多张图是**角色/场景/道具参考**
 * （一键铺链路就是这么连的），把它们当成「首帧+尾帧」会直接改变出片内容。
 * 真要首尾帧，得先在节点上给出「谁是尾帧」的入口，否则这里没有可靠依据。
 */
export function resolveJusuanhubVideoMode(referenceCount: number): JusuanhubVideoMode {
    const count = Math.max(0, Math.floor(Number(referenceCount) || 0));
    if (count === 0) return "t2v";
    if (count === 1) return "i2v";
    return "universal_reference_video";
}

export type JusuanhubVideoRequestBody = {
    model: string;
    prompt: string;
    seconds: number;
    generationMode: JusuanhubVideoMode;
    aspectRatio: JusuanhubVideoAspect;
    resolutionTier: "544p" | "768p";
    input_image_url?: string;
    referenceInputs?: Array<{ role: "reference_image"; url: string }>;
};

export function buildJusuanhubVideoRequestBody(input: {
    model: string;
    prompt: string;
    seconds?: string | number;
    size?: string;
    vquality?: string;
    imageUrls?: string[];
}): JusuanhubVideoRequestBody {
    const urls = publicHttpUrls(input.imageUrls, 9);
    const generationMode = resolveJusuanhubVideoMode(urls.length);
    return {
        model: String(input.model || "").trim(),
        prompt: String(input.prompt || ""),
        seconds: resolveJusuanhubVideoSeconds(input.seconds),
        generationMode,
        aspectRatio: resolveJusuanhubVideoAspect(input.size || ""),
        resolutionTier: resolveJusuanhubVideoResolutionTier(input.vquality || ""),
        ...(generationMode === "i2v" && urls[0] ? { input_image_url: urls[0] } : {}),
        ...(generationMode === "universal_reference_video"
            ? { referenceInputs: urls.map((url) => ({ role: "reference_image" as const, url })) }
            : {}),
    };
}

// ════════════════════════════════════════════════════════════════════════════════════════
// 视频超分：seedvr2-7b（2026-12-07 接入）
// ════════════════════════════════════════════════════════════════════════════════════════

/**
 * 这一家的 `seedvr2-7b`（门户显示名「视频超分」）**不是**文生视频，而是「把已有视频放大」。
 *
 * 契约来源：`GET /api/models/seedvr2-7b` 的 `contract`（公开可读，无需 Key）。
 *   POST /v1/media/generations
 *   {
 *     model: "seedvr2-7b",
 *     generationMode: "video_upscaling",          // 固定值，只有一个枚举
 *     resolutionTier: "480p|720p|1080p|1440p",    // 必填；「目标短边」，保持源宽高比
 *     input_video_url: "https://…/x.mp4",         // 必填（或 input_video_asset_id）
 *   }
 *
 * 🔴 三条最容易踩的：
 *   ① **不接受 `prompt`**（`media_spec_unsupported_prompt`：连 negative prompt / 图片 / 音频 /
 *      首尾帧一起拒）。所以绝不能走 `buildJusuanhubVideoRequestBody`（它必发 prompt + seconds +
 *      aspectRatio + generationMode），必 400。
 *   ② **不接受 `seconds` / `aspectRatio`**：时长跟着源视频走（按 `effective_video_duration`
 *      计费），画幅保持源比例。多发就是「未知字段」或参数冲突。
 *   ③ 视频来源二选一：`input_video_asset_id`（要先调 `/v1/assets/input`）**或**
 *      `input_video_url`（公网 HTTPS，平台临时下载，不落素材库）。同时给 → `ambiguous_input_source`。
 *      画布用后者 —— 不需要碰那个上传接口（它在本门户历史上还不可用过）。
 *
 * `batch_size: 0` / `color_correction: "adain"` 是 required:false 且 **enum 只有一个值**的默认项，
 * 这里**不发**（少一个字段少一种 400）；服务端会自己补默认。
 */

/** 目标短边档位（契约 enum，顺序 = 面板顺序）。注意不是 2k/4k —— 1440p 是最高档。 */
export const JUSUANHUB_UPSCALE_RESOLUTIONS = [
    { value: "480p", label: "480p" },
    { value: "720p", label: "720p" },
    { value: "1080p", label: "1080p" },
    { value: "1440p", label: "1440p" },
] as const;

export type JusuanhubUpscaleResolution = (typeof JUSUANHUB_UPSCALE_RESOLUTIONS)[number]["value"];

/** 去掉 `channelId::modelName` 前缀取裸模型名（本模块自足，不引 video.ts 的 modelOptionName）。 */
function bareJusuanhubModelName(model: string): string {
    const raw = String(model || "").trim();
    const at = raw.lastIndexOf("::");
    return (at >= 0 ? raw.slice(at + 2) : raw).trim();
}

/** 这一家的视频超分模型（`seedvr2-7b`，以及将来同族的 `seedvr*`）。 */
export function isJusuanhubUpscaleModel(model: string): boolean {
    return /^seedvr/i.test(bareJusuanhubModelName(model));
}

/**
 * 画布 `resolution` → 上游 `resolutionTier`。只认这四档，**不能复用 `normalizeUpscaleResolution`**：
 * 那个会把 1440 归一成 `2k`、把 4k 原样留着，两者都不是本门户的合法值（直接 400）。
 * 4K/2160p 超出能力上限，收敛到 1440p（门户最高档）。
 */
export function resolveJusuanhubUpscaleResolution(value: string | undefined): JusuanhubUpscaleResolution {
    const raw = String(value || "").trim().toLowerCase().replace(/\s+/g, "");
    if (!raw) return "720p";
    if (raw === "480" || raw === "480p") return "480p";
    if (raw === "1080" || raw === "1080p") return "1080p";
    if (raw === "1440" || raw === "1440p" || raw === "2k") return "1440p";
    if (raw === "2160" || raw === "2160p" || raw === "4k") return "1440p";
    if (raw === "720" || raw === "720p") return "720p";
    return "720p";
}

export type JusuanhubUpscaleRequestBody = {
    model: string;
    generationMode: "video_upscaling";
    resolutionTier: JusuanhubUpscaleResolution;
    input_video_url: string;
};

export function buildJusuanhubUpscaleRequestBody(input: {
    model: string;
    videoUrl: string;
    resolution?: string;
}): JusuanhubUpscaleRequestBody {
    return {
        model: bareJusuanhubModelName(input.model) || "seedvr2-7b",
        generationMode: "video_upscaling",
        resolutionTier: resolveJusuanhubUpscaleResolution(input.resolution),
        input_video_url: String(input.videoUrl || "").trim(),
    };
}

// ════════════════════════════════════════════════════════════════════════════════════════
// 共用：job 提交响应 / 查询响应
// ════════════════════════════════════════════════════════════════════════════════════════

/**
 * 提交响应是 `{ jobId, status:"queued", retryAfterSeconds }`；兼容驼峰/下划线/包一层 `data`。
 * 注意它**不是** `{ id }`，所以通用 `unwrapVideoResponse` / `isAsyncImageTask` 都认不出来。
 */
export function readJusuanhubJobId(payload: unknown): string {
    const record = asRecord(payload) || {};
    const data = asRecord(record.data) || {};
    for (const candidate of [record.jobId, record.job_id, data.jobId, data.job_id, record.id, data.id]) {
        if (typeof candidate === "string" && candidate.trim()) return candidate.trim();
    }
    return "";
}

/** 提交时若上游直接给了结果（个别 publication 会同步返回），也能吃到。 */
export function readJusuanhubOutputUrls(payload: unknown): string[] {
    const record = asRecord(payload) || {};
    const outputs = Array.isArray(record.outputs) ? record.outputs : Array.isArray((asRecord(record.data) || {}).outputs) ? (asRecord(record.data) || {}).outputs : [];
    const urls: string[] = [];
    for (const item of outputs as unknown[]) {
        const output = asRecord(item);
        if (!output) {
            if (typeof item === "string" && item.trim()) urls.push(item.trim());
            continue;
        }
        for (const key of ["contentUrl", "content_url", "url", "downloadUrl", "download_url"]) {
            const value = output[key];
            if (typeof value === "string" && value.trim()) {
                urls.push(value.trim());
                break;
            }
        }
    }
    return urls;
}

export type JusuanhubJobState =
    | { status: "pending"; retryAfterSeconds?: number; queuePhase?: string; idleWaitDeadline?: string }
    | { status: "succeeded"; urls: string[] }
    | { status: "failed"; error: string };

const JUSUANHUB_PENDING_STATUS = new Set(["queued", "pending", "running", "processing", "scheduled", "in_progress", "waiting", "submitted"]);
const JUSUANHUB_SUCCESS_STATUS = new Set(["succeeded", "success", "completed", "complete", "done", "finished", "ok"]);
const JUSUANHUB_FAILURE_STATUS = new Set(["failed", "failure", "canceled", "cancelled", "expired", "error", "rejected"]);

/**
 * 查询响应：`{ id, status, outputs:[{ contentUrl }], error?, retryAfterSeconds? }`。
 * 状态词按「先认成功、再认失败、其余当排队」处理 —— 认不出来时宁可继续等，
 * 也不要因为多了个没见过的词就报「生成失败」。
 */
export function readJusuanhubJobState(payload: unknown): JusuanhubJobState {
    const record = asRecord(payload) || {};
    const data = asRecord(record.data) || record;
    const status = String(data.status || record.status || "").trim().toLowerCase();
    const urls = readJusuanhubOutputUrls(data);
    const retryRaw = Number(data.retryAfterSeconds ?? record.retryAfterSeconds);
    const retryAfterSeconds = Number.isFinite(retryRaw) && retryRaw > 0 ? Math.min(30, retryRaw) : undefined;

    if (JUSUANHUB_SUCCESS_STATUS.has(status)) {
        return urls.length ? { status: "succeeded", urls } : { status: "failed", error: "任务成功但响应里没有 outputs[].contentUrl" };
    }
    if (JUSUANHUB_FAILURE_STATUS.has(status)) {
        const error = asRecord(data.error) || asRecord(record.error) || {};
        const message =
            firstString([error.message, error.code, data.failureReason, data.failure_reason, data.message, record.message]) ||
            "任务失败（上游未给原因）";
        return { status: "failed", error: message };
    }
    if (JUSUANHUB_PENDING_STATUS.has(status) || !status) {
        // 闲时队列（`overflow: "idle"`，`/docs/idle`）：`queuePhase: waiting_idle` = 在闲时层等平台空闲
        // （`idleWaitDeadline` 是最晚等待时刻，到点未开始上游自动取消并全额退回预扣）；
        // `waiting_slot` = 已在排队层等执行资源；`preparing_prompt` = 正在自动优化提示词。
        // 这些全是「还在跑」而不是失败 —— 必须继续轮询，别当成没见过的状态误判。
        const queuePhase = typeof data.queuePhase === "string" && data.queuePhase.trim() ? data.queuePhase.trim() : undefined;
        const idleWaitDeadline =
            typeof data.idleWaitDeadline === "string" && data.idleWaitDeadline.trim() ? data.idleWaitDeadline.trim() : undefined;
        return { status: "pending", retryAfterSeconds, ...(queuePhase ? { queuePhase } : {}), ...(idleWaitDeadline ? { idleWaitDeadline } : {}) };
    }
    // 没见过的状态词：当排队继续等，别误判成失败。
    return { status: "pending", retryAfterSeconds };
}

// ════════════════════════════════════════════════════════════════════════════════════════
// 共用：成片完整性速查（MP4 头尾）
// ════════════════════════════════════════════════════════════════════════════════════════

export type JusuanhubMp4Verdict = { ok: true } | { ok: false; reason: "empty" | "not_mp4" | "missing_moov" };

/**
 * 判断「拿到的字节到底是不是一条能播的 MP4」。
 *
 * 为什么必须查：Chrome 对「不是容器 / 容器残缺」一律只报
 * `PipelineStatus::DEMUXER_ERROR_COULD_NOT_OPEN: FFmpegDemuxer: open context failed`，
 * 排查时看不出到底是 401 的 JSON、代理的错误页，还是下载被截断。
 *
 * 判定依据是 MP4 的 box 结构，不是文件大小：
 *  · 第 4–8 字节必须是 `ftyp`（Lavf/x264 输出必有）；
 *  · 必须有 `moov`（描述轨道/时长的索引）。Lavf 默认先写 `mdat` 再写 `moov`，
 *    所以**被截断的下载恰恰缺 moov** —— 这一条正好对上那个 demuxer 报错。
 *  · `moov` 可能在头部（faststart，实测这家就是偏移 36）也可能在尾部，
 *    所以头尾各取一段来扫，别只查前 N 字节。
 */
export function inspectJusuanhubMp4(input: { size: number; head: Uint8Array; tail: Uint8Array }): JusuanhubMp4Verdict {
    if (!input.size || input.head.length < 12) return { ok: false, reason: "empty" };
    if (asciiAt(input.head, 4, "ftyp")) {
        if (containsAscii(input.head, "moov") || containsAscii(input.tail, "moov")) return { ok: true };
        return { ok: false, reason: "missing_moov" };
    }
    // 有的封装把 ftyp 放得很靠后（少见）；头里没有就再看尾。
    if (containsAscii(input.tail, "ftyp") && containsAscii(input.tail, "moov")) return { ok: true };
    return { ok: false, reason: "not_mp4" };
}

function asciiAt(bytes: Uint8Array, offset: number, text: string): boolean {
    if (bytes.length < offset + text.length) return false;
    for (let i = 0; i < text.length; i += 1) {
        if (bytes[offset + i] !== text.charCodeAt(i)) return false;
    }
    return true;
}

function containsAscii(bytes: Uint8Array, text: string): boolean {
    if (bytes.length < text.length) return false;
    const first = text.charCodeAt(0);
    const last = bytes.length - text.length;
    for (let i = 0; i <= last; i += 1) {
        if (bytes[i] !== first) continue;
        if (asciiAt(bytes, i, text)) return true;
    }
    return false;
}

/**
 * 文本响应（401 的 JSON、代理的错误页）不可能是视频。
 * 用于把「存了个假的 video/mp4」当场拦下，而不是等用户点播放才炸。
 */
export function looksLikeTextPayload(input: { head: Uint8Array; contentType?: string }): boolean {
    const type = String(input.contentType || "").toLowerCase();
    if (type.includes("json") || type.startsWith("text/") || type.includes("html") || type.includes("xml")) return true;
    let i = 0;
    // 跳过 BOM 与空白，看第一个非空白字节是不是 `{` / `[` / `<`。
    while (i < input.head.length && i < 64) {
        const byte = input.head[i];
        if (byte === 0xef || byte === 0xbb || byte === 0xbf || byte === 0x20 || byte === 0x0a || byte === 0x0d || byte === 0x09 || byte === 0x00) {
            i += 1;
            continue;
        }
        return byte === 0x7b || byte === 0x5b || byte === 0x3c;
    }
    return false;
}

// ════════════════════════════════════════════════════════════════════════════════════════
// 共用：429 限流重试（纯逻辑；真正的收发在 jusuanhub-retry.ts）
// ════════════════════════════════════════════════════════════════════════════════════════

/**
 * 这一家的 429 含义很具体：**账户级排队/并发额度瞬时打满**，不是参数错、也不是 Key 错。
 * 门户的 `GET /v1/admission` 里能看到 `queued.maxUnits: 80` / `running.maxUnits: 24`，
 * 视频连着提几条很容易撞上；响应还会带 `Retry-After`（实测 `3`）。
 *
 * 所以「立刻失败」是最差的选择：等几秒重发**同一个 body**就能进队。代价是白等一个 job。
 */
export const JUSUANHUB_RETRY_MAX_ATTEMPTS = 4;
export const JUSUANHUB_RETRY_BASE_DELAY_MS = 3_000;
export const JUSUANHUB_RETRY_MAX_DELAY_MS = 30_000;

/**
 * 只重试「等一会儿就好」的状态码。
 * 502/504 也带 5xx，但那是上游真的炸了或网关超时，重试只会让用户多等一倍还没结果。
 */
export function isJusuanhubRetryableStatus(status: number): boolean {
    return status === 429;
}

/**
 * 解析 `Retry-After`：既接受 `3`（秒）也接受 HTTP-date；
 * 顺带认 `x-ratelimit-reset` 那类（常见是 epoch 秒）。认不出来就返回 undefined，交给调用方退避。
 */
export function readJusuanhubRetryAfterMs(headers: unknown, now = Date.now()): number | undefined {
    const record = asRecord(headers);
    if (!record) return undefined;
    let raw: unknown;
    for (const [key, value] of Object.entries(record)) {
        const name = key.toLowerCase();
        if (name === "retry-after" || name === "x-ratelimit-reset-after" || name === "x-ratelimit-reset") {
            raw = value;
            break;
        }
    }
    if (raw === undefined || raw === null) return undefined;
    const text = (Array.isArray(raw) ? String(raw[0] ?? "") : String(raw)).trim();
    if (!text) return undefined;
    let ms: number;
    if (/^\d+(\.\d+)?$/.test(text)) {
        const numeric = Number(text);
        // 秒数 vs epoch 秒：`retry-after: 3` 是秒，`1750000000` 是时间点。
        ms = numeric > 1e9 ? numeric * 1000 - now : numeric * 1000;
    } else {
        const at = Date.parse(text);
        if (!Number.isFinite(at)) return undefined;
        ms = at - now;
    }
    if (!Number.isFinite(ms)) return undefined;
    return Math.min(JUSUANHUB_RETRY_MAX_DELAY_MS, Math.max(0, ms));
}

/**
 * 第 `attempt` 次重试（0 起）前等多久。
 *
 * 取「服务端 hint」与「指数退避」的**较大值**：实测 `Retry-After: 3` 在连发几条时不够抢回额度，
 * 光信它就会进入「3 秒撞一次」的循环。抖动是**确定性**的（`attempt*173 % 400`）而不是随机数：
 * 一是让同批并发 job 错开同一毫秒重新撞墙，二是探针能断言出确切值。
 *
 * `baseMs` 只为探针留口子（传 1 就能在毫秒级验完重试环），生产一律用默认值。
 */
export function resolveJusuanhubRetryDelayMs(attempt: number, serverHintMs?: number, baseMs = JUSUANHUB_RETRY_BASE_DELAY_MS): number {
    const step = Math.max(0, Math.floor(Number(attempt) || 0));
    const hint = Number.isFinite(serverHintMs) && Number(serverHintMs) > 0 ? Number(serverHintMs) : 0;
    const base = Number.isFinite(baseMs) && Number(baseMs) > 0 ? Number(baseMs) : JUSUANHUB_RETRY_BASE_DELAY_MS;
    const backoff = base * Math.pow(2, step);
    const jitter = (step * 173) % 400;
    return Math.min(JUSUANHUB_RETRY_MAX_DELAY_MS, Math.max(hint, backoff) + jitter);
}

function asRecord(value: unknown): Record<string, unknown> | null {
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function firstString(values: unknown[]): string {
    for (const value of values) {
        if (typeof value === "string" && value.trim()) return value.trim();
    }
    return "";
}
