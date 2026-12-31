/**
 * 账户 / 积分 / 定价 / 渠道密钥的服务端处理。
 *
 * 第一期范围：
 * - 普通用户用邮箱验证码注册并自设密码；管理员由服务端预置，不开放管理员注册
 * - 只有管理员能给账户加减积分、改模型积分价、同步渠道和 Key
 * - 普通用户生图 / 生视频 / 对话按模型单价在服务端扣积分；失败退回；续查不扣
 * - 管理员生成不扣积分
 * - 渠道 Key 只存在服务端，代理代发时注入，不回给普通用户
 *
 * 存储适配器只要实现 read() / write(state)。本地 Vite 用文件，Pages 用 KV。
 */

const STATE_VERSION = 1;
const SESSION_COOKIE = "nww_session";
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
// 未结生成 job 不自动退款：超时/刷新中断时保留预扣，等待任务恢复或人工核查。
const JOB_TTL_MS = 365 * 24 * 60 * 60 * 1000;
const PBKDF2_ITERATIONS = 100000;
const LEDGER_LIMIT = 5000;
const LEDGER_ENTRY_PREFIX = "billing:ledger:v1:";
const LEDGER_ENTRY_TTL_SECONDS = 180 * 24 * 60 * 60;
const USERNAME_RE = /^[a-zA-Z0-9_]{3,32}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const EMAIL_CODE_TTL_MS = 10 * 60 * 1000;
const EMAIL_CODE_COOLDOWN_MS = 60 * 1000;
const EMAIL_CODE_MAX_ATTEMPTS = 5;

/**
 * @typedef {{
 *   read: () => Promise<BillingState>,
 *   write: (state: BillingState) => Promise<void>,
 * }} BillingStore
 *
 * @typedef {{
 *   version: number,
 *   users: BillingUser[],
 *   sessions: BillingSession[],
 *   prices: Record<string, number | { amount: number, unit?: string, byResolution?: Record<string, number>, outputAmount?: number }>,
 *   ledger: BillingLedgerEntry[],
 *   jobs: BillingJob[],
 *   channels: unknown[],
 *   publishedModels: string[],
 *   catalogUpdatedAt: number,
 *   emailCodes: BillingEmailCode[],
 *   redeemCodes: BillingRedeemCode[],
 *   redeemLinks: BillingRedeemLink[],
 * }} BillingState
 *
 * @typedef {{
 *   id: string,
 *   code: string,
 *   amount: number,
 *   batch?: string,
 *   createdAt: number,
 *   usedBy?: string,
 *   usedAt?: number,
 * }} BillingRedeemCode
 *
 * @typedef {{ id: string, label: string, url: string }} BillingRedeemLink
 *
 * @typedef {{
 *   id: string,
 *   username: string,
 *   passwordHash: string,
 *   salt: string,
 *   role: "admin" | "user",
 *   credits: number,
 *   createdAt: number,
 *   disabled: boolean,
 *   email?: string,
 *   emailVerified?: boolean,
 * }} BillingUser

/**
 * @typedef {{
 *   email: string,
 *   codeHash: string,
 *   salt: string,
 *   expiresAt: number,
 *   sentAt: number,
 *   attempts: number,
 * }} BillingEmailCode
 *
 * @typedef {{ token: string, userId: string, expiresAt: number }} BillingSession
 *
 * @typedef {{
 *   id: string,
 *   userId: string,
 *   type: "grant" | "charge" | "refund",
 *   amount: number,
 *   balanceAfter: number,
 *   model?: string,
 *   kind?: string,
 *   jobId?: string,
 *   note?: string,
 *   actorId?: string,
 *   createdAt: number,
 * }} BillingLedgerEntry
 *
 * @typedef {{
 *   id: string,
 *   userId: string,
 *   model: string,
 *   channelId?: string,
 *   kind: string,
 *   amount: number,
 *   holdAmount?: number,
 *   unit?: string,
 *   inputAmount?: number,
 *   outputAmount?: number,
 *   status: "open" | "done" | "refunded",
 *   createdAt: number,
 *   expiresAt: number,
 * }} BillingJob
 */

export function emptyBillingState() {
    return {
        version: STATE_VERSION,
        users: [],
        sessions: [],
        prices: {},
        ledger: [],
        jobs: [],
        channels: [],
        publishedModels: [],
        // 管理员的模型标色（同步给普通用户，2026-12-20 用户第 02 条）。
        // family: `capability::familyKey` -> #rrggbb；route: `capability::channelId::modelName` -> #rrggbb。
        modelColors: { family: {}, route: {} },
        // 管理员的默认模型偏好（同步给普通用户）。null = 还没播种。
        modelPreferences: null,
        catalogUpdatedAt: 0,
        emailCodes: [],
        redeemCodes: [],
        redeemLinks: [],
        pushMessages: [],
    };
}

function jsonResponse(body, status = 200, extraHeaders = {}) {
    return new Response(JSON.stringify(body), {
        status,
        headers: {
            "Content-Type": "application/json; charset=utf-8",
            "Cache-Control": "no-store",
            ...extraHeaders,
        },
    });
}

function errorResponse(message, status) {
    return jsonResponse({ ok: false, error: message }, status);
}

function randomId(bytes = 16) {
    const buf = new Uint8Array(bytes);
    crypto.getRandomValues(buf);
    return [...buf].map((item) => item.toString(16).padStart(2, "0")).join("");
}

function toHex(buffer) {
    return [...new Uint8Array(buffer)].map((item) => item.toString(16).padStart(2, "0")).join("");
}

function timingSafeEqual(left, right) {
    const a = String(left || "");
    const b = String(right || "");
    if (a.length !== b.length) return false;
    let diff = 0;
    for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
    return diff === 0;
}

async function hashPassword(password, salt) {
    const encoder = new TextEncoder();
    const key = await crypto.subtle.importKey("raw", encoder.encode(password), "PBKDF2", false, ["deriveBits"]);
    const bits = await crypto.subtle.deriveBits(
        { name: "PBKDF2", salt: encoder.encode(salt), iterations: PBKDF2_ITERATIONS, hash: "SHA-256" },
        key,
        256,
    );
    return toHex(bits);
}

function readCookie(request, name) {
    const raw = request.headers.get("cookie") || "";
    const parts = raw.split(";");
    for (const part of parts) {
        const index = part.indexOf("=");
        if (index < 0) continue;
        const key = part.slice(0, index).trim();
        if (key === name) return decodeURIComponent(part.slice(index + 1).trim());
    }
    return "";
}

function sessionCookie(token, request, maxAgeSec) {
    const secure = new URL(request.url).protocol === "https:" ? "; Secure" : "";
    return `${SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}${secure}`;
}

function clearSessionCookie(request) {
    const secure = new URL(request.url).protocol === "https:" ? "; Secure" : "";
    return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure}`;
}

function roundCredits(value) {
    const amount = Number(value);
    if (!Number.isFinite(amount)) return 0;
    return Math.round(amount * 1e8) / 1e8;
}

function roundPriceAmount(value) {
    const amount = Number(value);
    if (!Number.isFinite(amount)) return 0;
    return Math.round(amount * 10000) / 10000;
}

function isTokenPriceUnit(unit) {
    return unit === "per_1m_tokens" || unit === "per_1k_tokens";
}

function toMillionTokenAmount(amount, unit) {
    return unit === "per_1k_tokens" ? roundPriceAmount(amount * 1000) : roundPriceAmount(amount);
}

function publicUser(user) {
    return {
        id: user.id,
        username: user.username,
        email: String(user.email || ""),
        role: user.role,
        credits: roundCredits(user.credits),
        disabled: Boolean(user.disabled),
        createdAt: user.createdAt,
    };
}

function normalizeState(raw) {
    const base = emptyBillingState();
    if (!raw || typeof raw !== "object") return base;
    return {
        version: STATE_VERSION,
        users: Array.isArray(raw.users) ? raw.users.map((user) => ({ ...user, credits: roundCredits(user?.credits) })) : [],
        sessions: Array.isArray(raw.sessions) ? raw.sessions : [],
        prices: normalizePriceMap(raw.prices),
        ledger: Array.isArray(raw.ledger) ? raw.ledger : [],
        jobs: Array.isArray(raw.jobs) ? raw.jobs : [],
        channels: Array.isArray(raw.channels) ? raw.channels : [],
        publishedModels: Array.isArray(raw.publishedModels) ? raw.publishedModels.map((item) => String(item || "").trim()).filter(Boolean) : [],
        modelColors: normalizeModelColors(raw.modelColors),
        modelPreferences: normalizeModelPreferences(raw.modelPreferences),
        catalogUpdatedAt: Number(raw.catalogUpdatedAt) || 0,
        emailCodes: Array.isArray(raw.emailCodes) ? raw.emailCodes : [],
        redeemCodes: Array.isArray(raw.redeemCodes) ? raw.redeemCodes.map(normalizeRedeemCode).filter(Boolean) : [],
        redeemLinks: Array.isArray(raw.redeemLinks) ? raw.redeemLinks.map(normalizeRedeemLink).filter(Boolean) : [],
        pushMessages: Array.isArray(raw.pushMessages) ? raw.pushMessages.map(normalizePushMessage).filter(Boolean) : [],
    };
}

/**
 * 模型标色表清洗（管理员标色同步给普通用户，2026-12-20 用户第 02 条）。
 * 只保留「键非空 + 值是 #rrggbb」，颜色统一小写——与前端 `normalizeFamilyColors` 同口径，
 * 否则手改 API 会把任意字符串塞进 style（注入风险 + 低对比看不见）。
 */
/**
 * 管理员默认模型偏好。`null` 表示还没播种，普通账户先沿用当前值；
 * 一旦管理员保存过，四个键都下发（空串 = 管理员没指定）。
 */
function normalizeModelPreferences(raw) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const value = (input) => (typeof input === "string" ? input.trim().slice(0, 240) : "");
    return {
        imageModel: value(raw.imageModel),
        videoModel: value(raw.videoModel),
        textModel: value(raw.textModel),
        audioModel: value(raw.audioModel),
    };
}

function normalizeModelColors(raw) {
    const clean = (input) => {
        const result = {};
        if (!input || typeof input !== "object") return result;
        for (const [key, value] of Object.entries(input)) {
            const trimmedKey = String(key || "").trim();
            const color = String(value || "").trim().toLowerCase();
            if (!trimmedKey || !/^#[0-9a-f]{6}$/.test(color)) continue;
            result[trimmedKey] = color;
        }
        return result;
    };
    const source = raw && typeof raw === "object" ? raw : {};
    return { family: clean(source.family), route: clean(source.route) };
}

/** 卡密统一格式：去空白、转大写、去掉分隔符，避免用户输错大小写或空格。 */
function normalizeRedeemCodeText(value) {
    return String(value || "").trim().toUpperCase().replace(/\s+/g, "").replace(/[-_]/g, "");
}

function normalizeRedeemCode(raw) {
    if (!raw || typeof raw !== "object") return null;
    const code = normalizeRedeemCodeText(raw.code);
    const amount = roundCredits(raw.amount);
    if (!code || !(amount > 0)) return null;
    return {
        id: String(raw.id || ""),
        code,
        amount,
        batch: String(raw.batch || "").trim(),
        createdAt: Number(raw.createdAt) || 0,
        usedBy: String(raw.usedBy || ""),
        usedAt: Number(raw.usedAt) || 0,
    };
}

function normalizeRedeemLink(raw) {
    if (!raw || typeof raw !== "object") return null;
    const url = String(raw.url || "").trim();
    if (!url) return null;
    return { id: String(raw.id || ""), label: String(raw.label || "").trim(), url };
}

function normalizePushMessage(raw) {
    if (!raw || typeof raw !== "object") return null;
    const kind = raw.kind === "refresh" ? "refresh" : raw.kind === "notice" ? "notice" : "";
    const targetUserId = String(raw.targetUserId || "").trim();
    const id = String(raw.id || "").trim();
    const createdAt = Number(raw.createdAt) || 0;
    const expiresAt = Number(raw.expiresAt) || 0;
    if (!id || !targetUserId || !kind || !createdAt || !expiresAt) return null;
    return {
        id,
        targetUserId,
        kind,
        title: String(raw.title || "").trim().slice(0, 120),
        content: String(raw.content || "").trim().slice(0, 4000),
        createdAt,
        expiresAt,
        acknowledgedAt: Number(raw.acknowledgedAt) || 0,
        acknowledgedBy: String(raw.acknowledgedBy || "").trim(),
        actorId: String(raw.actorId || "").trim(),
    };
}

/** 生成一批随机卡密：`NWW-XXXX-XXXX-XXXX`，去掉了易混字符 0/O/1/I。 */
function generateRedeemCodes(count, amount, prefix = "NWW") {
    const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    const total = Math.max(1, Math.min(2000, Math.floor(count) || 0));
    const safePrefix = String(prefix || "NWW").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 6) || "NWW";
    const out = [];
    for (let i = 0; i < total; i += 1) {
        let body = "";
        for (let j = 0; j < 12; j += 1) {
            const buf = new Uint32Array(1);
            crypto.getRandomValues(buf);
            body += alphabet[buf[0] % alphabet.length];
        }
        const code = `${safePrefix}-${body.slice(0, 4)}-${body.slice(4, 8)}-${body.slice(8, 12)}`;
        out.push({
            id: randomId(8),
            code: normalizeRedeemCodeText(code),
            amount: roundCredits(amount),
            batch: "",
            createdAt: 0,
            usedBy: "",
            usedAt: 0,
        });
    }
    return out;
}

/** 卡密对外展示：隐藏掉已使用的卡密原文（管理员列表里仍保留可导出原文）。 */
function publicRedeemCode(item) {
    return {
        id: item.id,
        code: item.code,
        amount: roundCredits(item.amount),
        batch: item.batch || "",
        createdAt: item.createdAt,
        usedBy: item.usedBy || "",
        usedAt: item.usedAt || 0,
    };
}

function publishedModelId(channelId, modelName) {
    return `${String(channelId || "").trim()}::${String(modelName || "").trim()}`;
}

/** 极简 32 位 FNV-1a 哈希（不依赖 node:crypto，本地 Vite 与 Pages 两个运行时都能跑）。 */
function hashCatalogText(text) {
    let hash = 0x811c9dc5;
    for (let i = 0; i < text.length; i++) {
        hash ^= text.charCodeAt(i);
        hash = Math.imul(hash, 0x01000193);
    }
    return (hash >>> 0).toString(16).padStart(8, "0");
}

/**
 * 目录内容指纹（普通账户轮询比对用）。
 *
 * 🔴 为什么不能只看 catalogUpdatedAt：只要有任何一次保存走了没推进时间戳的路径
 * （历史上 PUT /admin/prices 就漏过），版本号不动，普通账户就永远发现不了变化，
 * 表现就是「管理员明明改了、普通账户还是旧的」。
 * 指纹把真正影响目录的三样东西（发布列表 / 价格表 / 渠道表）的内容算进来，
 * 内容一变指纹必变，与哪条写入路径无关。金额只保留数字部分，避免格式差异误报。
 */
function catalogFingerprint(state) {
    const published = (Array.isArray(state.publishedModels) ? state.publishedModels : []).map((item) => String(item || "").trim()).filter(Boolean).sort();
    const prices = Object.keys(state.prices || {})
        .sort()
        .map((key) => {
            const entry = state.prices[key];
            if (entry != null && typeof entry === "object") {
                const amount = roundPriceAmount(entry.amount);
                const unit = String(entry.unit || "per_call");
                const output = roundPriceAmount(entry.outputAmount) || 0;
                const byResolution = Object.keys(entry.byResolution || {})
                    .sort()
                    .map((res) => `${res}:${roundPriceAmount(entry.byResolution[res])}`)
                    .join(",");
                return `${key}=${amount}|${unit}|${output}|${byResolution}`;
            }
            return `${key}=${roundPriceAmount(entry)}`;
        })
        .join(";");
    const channels = (Array.isArray(state.channels) ? state.channels : []).map((channel) => {
        if (!channel || typeof channel !== "object") return "";
        const models = (Array.isArray(channel.models) ? channel.models : []).map((model) => {
            if (!model || typeof model !== "object") return "";
            const price = model.price && typeof model.price === "object" ? roundPriceAmount(model.price.amount) : roundPriceAmount(model.price);
            // Only administrator-published billingVideoInfo controls user-facing duration limits.
            // Include it in the fingerprint so catalog polling notices every authoritative change.
            const billingVideoInfo = model.billingVideoInfo && typeof model.billingVideoInfo === "object" ? model.billingVideoInfo : {};
            const durationByResolution = Object.keys(billingVideoInfo.durationByResolution || {})
                .sort()
                .map((resolution) => `${resolution}:${String(billingVideoInfo.durationByResolution[resolution] || "").trim()}`)
                .join(",");
            const videoSpec = `${String(billingVideoInfo.resolution || "").trim()}|${String(billingVideoInfo.duration || "").trim()}|${durationByResolution}`;
            const imageSpec = String(model.billingImageInfo && typeof model.billingImageInfo === "object" ? model.billingImageInfo.resolution || "" : "").trim();
            return `${model.name}/${model.capability || ""}/${model.enabled === false ? 0 : 1}/${price}/${model.canvasName || ""}/${model.family || ""}/${videoSpec}/${imageSpec}`;
        });
        return `${channel.id}/${channel.enabled === false ? 0 : 1}/${models.join(",")}`;
    });
    // 标色也算目录内容：管理员改色后普通账户要能自动刷出来（2026-12-20 用户第 02 条）。
    const modelColors = normalizeModelColors(state.modelColors);
    const colorsKey = (table) => Object.keys(table).sort().map((key) => `${key}=${table[key]}`).join(",");
    const prefs = normalizeModelPreferences(state.modelPreferences);
    const prefsKey = prefs ? [prefs.imageModel, prefs.videoModel, prefs.textModel, prefs.audioModel].join("|") : "";
    return hashCatalogText(JSON.stringify({ published, prices, channels, colors: [colorsKey(modelColors.family), colorsKey(modelColors.route)].join("|"), prefs: prefsKey }));
}

/** 目录版本令牌：时间戳 + 内容指纹。前端只做字符串比对，任何变化（含未推进时间戳的写入）都能发现。 */
function catalogToken(state) {
    return `${Number(state.catalogUpdatedAt) || 0}:${catalogFingerprint(state)}`;
}

/**
 * 价格表 key 的解析：`渠道ID::模型名` → 拆成两段；裸模型名 → channelId 为空。
 *
 * 🔴 为什么价格表要带渠道（2026-12-20 用户第 01 条）：
 * 同一模型名可以挂在多条渠道上（不同线路、不同成本），价格必须能分开设。
 * 旧数据是「裸模型名」做 key，这里保留它作为**回退**，老画布/老价格不会因为升级而失效。
 */
function parsePriceKey(key) {
    const raw = String(key || "").trim();
    if (!raw) return { channelId: "", modelName: "" };
    const index = raw.indexOf("::");
    if (index < 0) return { channelId: "", modelName: raw };
    return { channelId: raw.slice(0, index).trim(), modelName: raw.slice(index + 2).trim() };
}

/** key 是否已经是渠道级（`渠道ID::模型名`）格式。 */
function isChannelPriceKey(key) {
    return String(key || "").includes("::");
}

/**
 * 找某个渠道某个模型的价格条目。
 *
 * 优先级：`渠道ID::模型名`（渠道级，最精确）→ 裸模型名（旧数据回退）。
 * 找不到就返回 undefined，**不猜**别的渠道的价格 —— 那正是「同名互相覆盖」的病根。
 */
function findPriceEntry(prices, channelId, modelName) {
    const map = prices && typeof prices === "object" ? prices : {};
    const name = String(modelName || "").trim();
    if (!name) return undefined;
    const scopedKey = publishedModelId(channelId, name);
    if (map[scopedKey] !== undefined) return map[scopedKey];
    if (map[name] !== undefined) return map[name];
    // 渠道 id 变了（渠道改名/换 id）但模型名还在：允许再按模型名回退一次，
    // 保证改名不会让价格直接消失（回退只在没有渠道级价格时生效）。
    return undefined;
}

function publishedModelSet(state) {
    return new Set(state.publishedModels || []);
}

function isPublishedModel(state, modelName, channelId) {
    const name = String(modelName || "").trim();
    if (!name) return false;
    const published = publishedModelSet(state);
    if (!published.size) return false;
    const channel = String(channelId || "").trim();
    if (channel) {
        // 渠道级判定：只看这一条线路自己的同步状态（同名模型在不同渠道是两条独立线路）。
        for (const item of state.channels) {
            if (String(item?.id || "").trim() !== channel) continue;
            if (!Array.isArray(item.models)) continue;
            for (const model of item.models) {
                if (String(model?.name || "").trim() !== name) continue;
                if (published.has(publishedModelId(item.id, model.name))) return true;
            }
        }
        return published.has(publishedModelId(channel, name));
    }
    for (const channel of state.channels) {
        if (!channel || !Array.isArray(channel.models)) continue;
        for (const model of channel.models) {
            if (String(model?.name || "").trim() !== name) continue;
            if (published.has(publishedModelId(channel.id, model.name))) return true;
        }
    }
    return published.has(name);
}

function filterPublishedChannels(channels, publishedModels) {
    const published = new Set(publishedModels || []);
    return (Array.isArray(channels) ? channels : [])
        .map((channel) => {
            if (!channel || typeof channel !== "object") return null;
            const models = Array.isArray(channel.models)
                ? channel.models.filter((model) => published.has(publishedModelId(channel.id, model?.name)))
                : [];
            if (!models.length) return null;
            return { ...channel, models };
        })
        .filter(Boolean);
}

function prunePublishedModels(state) {
    const valid = new Set();
    for (const channel of state.channels) {
        if (!channel || !Array.isArray(channel.models)) continue;
        for (const model of channel.models) {
            valid.add(publishedModelId(channel.id, model?.name));
        }
    }
    state.publishedModels = (state.publishedModels || []).filter((item) => valid.has(item));
}

function pruneState(state, now) {
    state.sessions = state.sessions.filter((item) => item && item.expiresAt > now);
    for (const job of state.jobs) {
        // Open jobs never auto-refund. Client timeout/refresh can interrupt polling while the upstream task continues.
    }
    state.jobs = state.jobs.filter((job) => job.status === "open" || now - job.createdAt < 7 * 24 * 60 * 60 * 1000);
    if (state.ledger.length > LEDGER_LIMIT) state.ledger = state.ledger.slice(-LEDGER_LIMIT);
    state.emailCodes = (state.emailCodes || []).filter((item) => item && item.expiresAt > now);
    state.pushMessages = (state.pushMessages || []).filter((item) => item && item.expiresAt > now);
}

async function setUserPassword(user, password) {
    const salt = randomId(16);
    user.salt = salt;
    user.passwordHash = await hashPassword(password, salt);
}

function findUser(state, userId) {
    return state.users.find((item) => item.id === userId) || null;
}

function findUserByName(state, username) {
    const key = String(username || "").trim().toLowerCase();
    return state.users.find((item) => item.username.toLowerCase() === key) || null;
}

function normalizeEmail(value) {
    return String(value || "").trim().toLowerCase();
}

function findUserByEmail(state, email) {
    const key = normalizeEmail(email);
    if (!key) return null;
    return state.users.find((item) => normalizeEmail(item.email) === key) || null;
}

function findUserByLogin(state, login) {
    return findUserByName(state, login) || findUserByEmail(state, login);
}

function randomEmailCode() {
    const buf = new Uint32Array(1);
    crypto.getRandomValues(buf);
    return String(buf[0] % 1000000).padStart(6, "0");
}

async function rememberSession(store, token, user, expiresAt) {
    if (!token || !user || typeof store.writeSession !== "function") return;
    await store.writeSession(token, { user: publicUser(user), expiresAt });
}

async function activeSessionToken(store, userId) {
    if (!userId || typeof store.readActiveSession !== "function") return "";
    const active = await store.readActiveSession(userId);
    return typeof active === "string" ? active : "";
}

async function forgetSession(store, token) {
    if (!token || typeof store.deleteSession !== "function") return;
    await store.deleteSession(token);
}

/**
 * 一个账户只保留当前这次登录。先删掉账本和轻量会话里的旧 token，
 * 再写入新 token；旧浏览器或旧机器的下一次请求就会变成未登录。
 */
async function replaceUserSession(store, state, user, token, expiresAt) {
    const retired = state.sessions.filter((item) => item.userId === user.id).map((item) => item.token);
    state.sessions = state.sessions.filter((item) => item.userId !== user.id);
    state.sessions.push({ token, userId: user.id, expiresAt });
    await store.write(state);
    await Promise.all(retired.filter((item) => item !== token).map((item) => forgetSession(store, item)));
    await rememberSession(store, token, user, expiresAt);
}

async function sessionUser(state, request, store, now = Date.now()) {
    const token = readCookie(request, SESSION_COOKIE);
    if (!token) return null;
    const session = state.sessions.find((item) => item.token === token && item.expiresAt > now);
    if (!session) return null;
    // 账本是整份快照，KV 可能短暂读回旧会话。当前 token 存在独立小记录里，
    // 必须以它为准，账号在别处登录后这里立即失效。
    const active = await activeSessionToken(store, session.userId);
    if (active && active !== token) return null;
    const user = findUser(state, session.userId);
    if (!user || user.disabled) return null;
    return user;
}

function appendLedger(state, entry) {
    state.ledger.push(entry);
    if (state.ledger.length > LEDGER_LIMIT) state.ledger = state.ledger.slice(-LEDGER_LIMIT);
}

function ledgerEntryKey(entry) {
    const userId = String(entry?.userId || "").trim();
    const createdAt = String(Math.max(0, Number(entry?.createdAt) || 0)).padStart(16, "0");
    const id = String(entry?.id || "").trim();
    return `${LEDGER_ENTRY_PREFIX}${userId}:${createdAt}:${id}`;
}

function rememberLedger(entries, entry) {
    if (!entry?.id) return;
    const index = entries.findIndex((item) => item.id === entry.id);
    if (index >= 0) entries[index] = entry;
    else entries.push(entry);
}

async function listKvKeys(kv, prefix) {
    if (!kv || typeof kv.list !== "function") return [];
    const names = [];
    let cursor;
    do {
        const page = await kv.list({ prefix, cursor, limit: 1000 });
        for (const item of page?.keys || []) {
            if (item?.name) names.push(item.name);
        }
        cursor = page?.list_complete ? undefined : page?.cursor;
    } while (cursor);
    return names;
}

async function readIndependentLedger(store, userId = "") {
    const kv = store?.kv;
    if (!kv) return [];
    const prefix = `${LEDGER_ENTRY_PREFIX}${userId ? `${String(userId).trim()}:` : ""}`;
    const names = await listKvKeys(kv, prefix);
    const entries = await Promise.all(names.map(async (name) => {
        const entry = await readKvJson(kv, name);
        return entry && typeof entry === "object" && entry.id ? entry : null;
    }));
    return entries.filter(Boolean);
}

async function visibleLedger(store, state, userId = "", limit = 200) {
    const merged = [];
    for (const entry of state.ledger || []) {
        if (!userId || entry?.userId === userId) rememberLedger(merged, entry);
    }
    for (const entry of await readIndependentLedger(store, userId)) {
        if (!userId || entry?.userId === userId) rememberLedger(merged, entry);
    }
    merged.sort((left, right) => (Number(left.createdAt) || 0) - (Number(right.createdAt) || 0));
    return merged.slice(-limit).reverse();
}

function accountSnapshot(state) {
    return {
        users: state.users.map((user) => ({ id: user.id, credits: roundCredits(user.credits) })),
        ledger: state.ledger.map((entry) => ({ ...entry })),
    };
}

/**
 * 只提交本次余额和流水。目录、会话、价格仍走整份保存；
 * 扣分、结账、退款不再把读到的旧账本整份写回去。
 */
async function commitAccountChanges(store, before, state) {
    if (typeof store.commitAccount !== "function") {
        await store.write(state);
        return state;
    }
    const saved = await store.commitAccount(before, state);
    if (saved && Array.isArray(saved.users)) {
        const credits = new Map(saved.users.map((user) => [user.id, roundCredits(user.credits)]));
        for (const user of state.users) {
            if (credits.has(user.id)) user.credits = credits.get(user.id);
        }
    }
    return state;
}

async function persistBillingJob(store, job) {
    if (!job?.id) return;
    if (typeof store.writeJob === "function") await store.writeJob(job);
}

async function loadBillingJob(store, state, jobId, userId) {
    const id = String(jobId || "").trim();
    if (!id) return null;
    let job = null;
    if (typeof store.readJob === "function") job = await store.readJob(id);
    if (!job) job = (state.jobs || []).find((item) => item.id === id) || null;
    if (!job) return null;
    if (userId && job.userId !== userId) return null;
    return job;
}

function refundJobInPlace(state, job, note) {
    if (!job || job.status !== "open") return;
    const user = findUser(state, job.userId);
    job.status = "refunded";
    if (!user) return;
    user.credits = roundCredits(user.credits + job.amount);
    appendLedger(state, {
        id: randomId(8),
        userId: user.id,
        type: "refund",
        amount: job.amount,
        balanceAfter: user.credits,
        model: job.model,
        kind: job.kind,
        jobId: job.id,
        note: note || "refund",
        createdAt: Date.now(),
    });
}

function normalizeResolutionKey(value) {
    const raw = String(value || "")
        .trim()
        .toLowerCase()
        .replace(/\s+/g, "");
    if (!raw) return "";
    if (raw === "1k" || raw === "2k" || raw === "3k" || raw === "4k") return raw;
    const pixel = raw.match(/^(\d{3,5})x(\d{3,5})$/);
    if (pixel) {
        const longest = Math.max(Number(pixel[1]), Number(pixel[2]));
        if (longest >= 3000) return "4k";
        if (longest >= 1800) return "2k";
        return "1k";
    }
    const numbered = raw.match(/^(\d{3,4})p?$/);
    if (numbered) return `${numbered[1]}p`;
    return raw;
}

function normalizePriceEntry(value) {
    if (value && typeof value === "object") {
        const rawUnit = value.unit;
        const unit = rawUnit === "per_second" ? "per_second" : isTokenPriceUnit(rawUnit) ? "per_1m_tokens" : "per_call";
        const amount = isTokenPriceUnit(rawUnit) ? toMillionTokenAmount(value.amount, rawUnit) : roundPriceAmount(value.amount);
        const outputAmount = isTokenPriceUnit(rawUnit) ? toMillionTokenAmount(value.outputAmount, rawUnit) : roundPriceAmount(value.outputAmount);
        const byResolution = {};
        if (value.byResolution && typeof value.byResolution === "object") {
            for (const [key, item] of Object.entries(value.byResolution)) {
                const resolution = normalizeResolutionKey(key);
                const price = roundPriceAmount(item);
                if (resolution && price > 0) byResolution[resolution] = price;
            }
        }
        const extras = Object.values(byResolution);
        if (amount <= 0 && outputAmount <= 0 && !extras.length) return null;
        if (unit === "per_call" && !extras.length) return amount;
        return {
            amount: amount > 0 ? amount : outputAmount > 0 ? outputAmount : Math.min(...extras),
            unit,
            ...(unit === "per_1m_tokens" && outputAmount > 0 ? { outputAmount } : {}),
            ...(extras.length ? { byResolution } : {}),
        };
    }
    const amount = roundPriceAmount(value);
    return amount > 0 ? amount : null;
}

function normalizePriceMap(source) {
    if (!source || typeof source !== "object") return {};
    const next = {};
    for (const [name, value] of Object.entries(source)) {
        const key = String(name || "").trim();
        const entry = normalizePriceEntry(value);
        if (key && entry != null) next[key] = entry;
    }
    return next;
}

function priceAmount(entry, resolution) {
    if (entry == null) return 0;
    if (typeof entry === "number") return entry > 0 ? entry : 0;
    const key = normalizeResolutionKey(resolution);
    const specific = key && entry.byResolution ? roundPriceAmount(entry.byResolution[key]) : 0;
    if (specific > 0) return specific;
    const fallback = roundPriceAmount(entry.amount);
    if (fallback > 0) return fallback;
    const extras = Object.values(entry.byResolution || {}).map((item) => roundPriceAmount(item)).filter((item) => item > 0);
    return extras.length ? Math.min(...extras) : 0;
}

function priceUnit(entry) {
    if (entry && typeof entry === "object" && entry.unit === "per_second") return "per_second";
    if (entry && typeof entry === "object" && isTokenPriceUnit(entry.unit)) return "per_1m_tokens";
    return "per_call";
}

function tokenPrices(entry) {
    const inputAmount = priceAmount(entry);
    const outputAmount = entry && typeof entry === "object" ? roundPriceAmount(entry.outputAmount) : 0;
    return {
        inputAmount,
        outputAmount: outputAmount > 0 ? outputAmount : inputAmount,
    };
}

function tokenChargeAmount(inputAmount, outputAmount, inputTokens, outputTokens) {
    const input = roundPriceAmount(inputAmount) * (Math.max(0, Number(inputTokens) || 0) / 1_000_000);
    const output = roundPriceAmount(outputAmount) * (Math.max(0, Number(outputTokens) || 0) / 1_000_000);
    return roundCredits(input + output);
}

function catalogCreditPrice(entry) {
    if (entry == null) return null;
    const unit = priceUnit(entry);
    const byResolution = entry && typeof entry === "object" && entry.byResolution ? entry.byResolution : {};
    const outputAmount = unit === "per_1m_tokens" && entry && typeof entry === "object" ? roundPriceAmount(entry.outputAmount) : 0;
    const amounts = [typeof entry === "number" ? entry : roundPriceAmount(entry.amount), outputAmount, ...Object.values(byResolution).map((item) => roundPriceAmount(item))].filter((item) => item > 0);
    if (!amounts.length) return null;
    const min = Math.min(...amounts);
    const max = Math.max(...amounts);
    return {
        amount: min,
        unit,
        currency: "积分",
        ...(max > min ? { amountMax: max } : {}),
        ...(unit === "per_1m_tokens" && outputAmount > 0 ? { outputAmount } : {}),
        ...(Object.keys(byResolution).length ? { byResolution } : {}),
    };
}

function creditsPrice(state, model, resolution, channelId) {
    const key = String(model || "").trim();
    if (!key) return 0;
    const entry = findPriceEntry(state.prices, channelId, key);
    return priceAmount(entry, resolution);
}

function stripChannelSecrets(channel) {
    if (!channel || typeof channel !== "object") return channel;
    const models = Array.isArray(channel.models)
        ? channel.models.map((model) => {
              if (!model || typeof model !== "object") return model;
              const next = { ...model };
              delete next.apiKey;
              delete next.apiKeys;
              return next;
          })
        : [];
    return {
        ...channel,
        apiKey: "",
        apiKeys: [],
        models,
    };
}

function applyCreditPrices(channels, prices) {
    return (Array.isArray(channels) ? channels : []).map((channel) => {
        if (!channel || typeof channel !== "object") return channel;
        const models = Array.isArray(channel.models)
            ? channel.models.map((model) => {
                  if (!model || typeof model !== "object") return model;
                  // 按渠道取价：同名模型在不同渠道是不同的 SKU，价格必须分开（用户 2026-12-20 第 01 条）。
                  const price = catalogCreditPrice(findPriceEntry(prices, channel.id, model.name));
                  const next = { ...model };
                  if (price) next.price = price;
                  else delete next.price;
                  return next;
              })
            : [];
        return { ...channel, models };
    });
}

function channelHost(url) {
    try {
        return new URL(String(url || "").trim()).host.toLowerCase();
    } catch {
        return "";
    }
}

const keyRoundRobin = new Map();

/**
 * Key 429 冷却表：某把 Key 被上游回 429 后，记下它的冷却截止时间，
 * 并发请求会跳过冷却中的 Key，避免所有人撞同一把（多人共用对话模型的 429 根因）。
 * KV 主存 + isolate 内存兜底（dev / 无 KV 时仍生效）。
 */
const KEY_COOLDOWN_MS = 8_000;
const KEY_COOLDOWN_MAX_MS = 60_000;
const KEY_COOLDOWN_TTL_SECONDS = 120;
const KEY_COOLDOWN_KV_PREFIX = "billing:key-cool:v1:";
const keyCooldownMemory = new Map();

function keyCooldownKvKey(scope) {
    return `${KEY_COOLDOWN_KV_PREFIX}${scope}`;
}

async function readKeyCooldowns(store, scope) {
    const kv = store?.kv;
    if (kv && typeof kv.get === "function") {
        try {
            const raw = await kv.get(keyCooldownKvKey(scope), { type: "json", cacheTtl: 30 });
            if (raw && typeof raw === "object" && !Array.isArray(raw)) return raw;
        } catch {
            // fall through to memory
        }
    }
    return keyCooldownMemory.get(scope) || {};
}

async function writeKeyCooldowns(store, scope, map) {
    const now = Date.now();
    const pruned = {};
    for (const [k, v] of Object.entries(map)) {
        if (Number(v) > now) pruned[k] = Number(v);
    }
    keyCooldownMemory.set(scope, pruned);
    const kv = store?.kv;
    if (kv && typeof kv.put === "function") {
        try {
            await kv.put(keyCooldownKvKey(scope), JSON.stringify(pruned), { expirationTtl: KEY_COOLDOWN_TTL_SECONDS });
        } catch {
            // memory fallback still holds
        }
    }
}

/** 上游 429 时把某把 Key 冷却 N 秒（至少 KEY_COOLDOWN_MS，尊重 Retry-After，有上限）。 */
export async function markChannelKeyRateLimited(store, scope, keyIndex, retryAfterMs = 0) {
    const wait = Math.min(KEY_COOLDOWN_MAX_MS, Math.max(KEY_COOLDOWN_MS, Number(retryAfterMs) || 0));
    const until = Date.now() + wait;
    const map = await readKeyCooldowns(store, scope);
    const key = String(keyIndex);
    map[key] = Math.max(Number(map[key] || 0), until);
    await writeKeyCooldowns(store, scope, map);
}

export function channelKeyScope(channelId, targetUrl, model) {
    return `${channelId || channelHost(targetUrl)}:${model || "-"}`;
}

/**
 * 选 Key：跳过冷却中、以及本次 failover 已试过的 Key，再在可用 Key 里轮询。
 * 计数器仍用 KV（单 isolate 由 enqueueBilling 串行化；跨 isolate 靠冷却表兜底防撞）。
 * 所有 Key 都冷却时退回未排除的 Key，让上层按退避等待，而不是无 Key 可用。
 */
async function nextRoundRobinIndex(store, scope, size, options = {}) {
    if (size <= 1) return 0;
    const excluded = new Set(options.excludedKeys || []);
    const cooldowns = await readKeyCooldowns(store, scope);
    const now = Date.now();
    const available = [];
    const fallback = [];
    for (let i = 0; i < size; i += 1) {
        if (excluded.has(i)) continue;
        fallback.push(i);
        if (Number(cooldowns[String(i)] || 0) <= now) available.push(i);
    }
    const pool = available.length ? available : fallback;
    if (!pool.length) return 0;
    if (pool.length === 1) return pool[0];
    const kv = store?.kv;
    const counterKey = `billing:key-rr:v1:${scope}`;
    let current;
    if (kv && typeof kv.get === "function" && typeof kv.put === "function") {
        current = Math.max(0, Number(await kv.get(counterKey)) || 0);
        await kv.put(counterKey, String(current + 1));
    } else {
        current = keyRoundRobin.get(scope) || 0;
        keyRoundRobin.set(scope, current + 1);
    }
    return pool[current % pool.length];
}

function collectChannelLevelKeys(channel) {
    const keys = [];
    const push = (value) => {
        const key = String(value || "").trim();
        if (key && !keys.includes(key)) keys.push(key);
    };
    if (!channel || typeof channel !== "object") return keys;
    push(channel.apiKey);
    if (Array.isArray(channel.apiKeys)) channel.apiKeys.forEach(push);
    return keys;
}

function collectChannelKeys(channel) {
    const keys = collectChannelLevelKeys(channel);
    const push = (value) => {
        const key = String(value || "").trim();
        if (key && !keys.includes(key)) keys.push(key);
    };
    if (!channel || typeof channel !== "object") return keys;
    if (Array.isArray(channel.models)) {
        for (const model of channel.models) {
            if (!model || typeof model !== "object") continue;
            push(model.apiKey);
            if (Array.isArray(model.apiKeys)) model.apiKeys.forEach(push);
        }
    }
    return keys;
}

/**
 * 这次请求能用的 Key：模型自己的 Key 优先；没有才用渠道统一 Key。
 * 不能把同渠道其它模型的独立 Key 混进来——那些 Key 往往只开通了视频/文本分组，
 * 拿去跑 gpt-image-2 就会被上游回 model_not_found。
 */
function collectKeysForRequest(channel, modelName) {
    const modelKeys = collectModelKeys(channel, modelName);
    if (modelKeys.length) return modelKeys;
    const channelKeys = collectChannelLevelKeys(channel);
    if (channelKeys.length) return channelKeys;
    return collectChannelKeys(channel);
}

function collectModelKeys(channel, modelName) {
    const name = String(modelName || "").trim().toLowerCase();
    if (!name || !channel || !Array.isArray(channel.models)) return [];
    const model = channel.models.find((item) => String(item?.name || "").trim().toLowerCase() === name);
    if (!model) return [];
    const keys = [];
    const push = (value) => {
        const key = String(value || "").trim();
        if (key && !keys.includes(key)) keys.push(key);
    };
    push(model.apiKey);
    if (Array.isArray(model.apiKeys)) model.apiKeys.forEach(push);
    return keys;
}

function channelMatchesHost(channel, host) {
    if (!channel || !host) return false;
    const hosts = [channelHost(channel.baseUrl)];
    if (Array.isArray(channel.models)) {
        for (const model of channel.models) hosts.push(channelHost(model?.baseUrl));
    }
    return hosts.includes(host);
}

export function listChannelApiKeys(channels, targetUrl, options = {}) {
    const host = channelHost(targetUrl);
    const requestedChannelId = String(options.channelId || "").trim();
    const requestedModel = String(options.model || "").trim();
    if (requestedChannelId && Array.isArray(channels)) {
        const exact = channels.find((item) => String(item?.id || "").trim() === requestedChannelId);
        if (exact && channelMatchesHost(exact, host)) return collectKeysForRequest(exact, requestedModel);
    }
    if (!host || !Array.isArray(channels)) return [];
    // 同一 Funnel 下 /、/qf、/muse 属于不同服务，不能按列表顺序混用密钥。
    if (host === "wb2api.tailb5bc86.ts.net") {
        const target = new URL(targetUrl);
        const isMuse = (url) => {
            try {
                const base = new URL(url);
                return base.origin === "https://wb2api.tailb5bc86.ts.net" && /^\/muse(?:\/|$)/.test(base.pathname);
            } catch { return false; }
        };
        if (/^\/muse(?:\/|$)/.test(target.pathname)) {
            if (!isMuse(target)) return [];
            const channel = channels.find((item) => isMuse(item?.baseUrl));
            return collectKeysForRequest(channel, requestedModel);
        }
        channels = channels.filter((item) => !isMuse(item?.baseUrl));
    }
    for (const channel of channels) {
        const hosts = [channelHost(channel?.baseUrl)];
        if (Array.isArray(channel?.models)) {
            for (const model of channel.models) hosts.push(channelHost(model?.baseUrl));
        }
        if (!hosts.includes(host)) continue;
        const keys = collectKeysForRequest(channel, requestedModel);
        if (keys.length) return keys;
    }
    // 仅允许官方 HTTPS 音频接口回查同站控制台渠道，精确匹配的 API 渠道优先。
    if (/^api\.toapis\.(com|cn)$/.test(host)) {
        const target = new URL(targetUrl);
        if (target.protocol === "https:" && /^\/v1\/audios\/generations(?:\/[^/]+)?$/.test(target.pathname)) {
            const site = host.slice(4);
            const siteKeys = listChannelApiKeys(channels, `https://${site}`);
            return siteKeys.length ? siteKeys : listChannelApiKeys(channels, `https://www.${site}`);
        }
    }
    return [];
}

export function matchChannelApiKey(channels, targetUrl, options = {}) {
    return listChannelApiKeys(channels, targetUrl, options)[0] || "";
}

export function isBilledUpstreamPath(pathname) {
    const path = String(pathname || "").toLowerCase();
    if (path.includes("/audio") || path.includes("/speech") || path.includes("/tts") || path.includes("/suno")) return false;
    if (path.includes("/chat/") || /\/responses\b/.test(path)) return true;
    if (/\/(images?|videos?|edits|generations|upscale)\b/.test(path)) return true;
    if (path.includes("/task/") || path.includes("/openapi/") || path.includes("/comfy")) return true;
    if (path.includes("/mj") || path.includes("midjourney") || path.includes("/media/generations")) return true;
    return false;
}

export function isPollUpstreamPath(pathname) {
    const path = String(pathname || "").toLowerCase();
    if (/\/(query|status|outputs|result|results)\b/.test(path)) return true;
    if (/\/(jobs?|tasks?)\/[^/]+/.test(path)) return true;
    if (/\/videos\/[^/]+$/.test(path)) return true;
    if (path.includes("/v2/query") || path.includes("/task/openapi/status") || path.includes("/task/openapi/outputs")) return true;
    return false;
}

function emptyAuthHeader(value) {
    const text = String(value || "").trim();
    if (!text) return true;
    if (/^Bearer\s*$/i.test(text)) return true;
    if (/^Bearer\s+(undefined|null)$/i.test(text)) return true;
    return false;
}

function injectJsonApiKey(bodyBytes, apiKey) {
    if (!apiKey || !bodyBytes || !bodyBytes.byteLength) return bodyBytes;
    try {
        const text = new TextDecoder().decode(bodyBytes);
        const parsed = JSON.parse(text);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return bodyBytes;
        let changed = false;
        if ("apiKey" in parsed && !String(parsed.apiKey || "").trim()) {
            parsed.apiKey = apiKey;
            changed = true;
        }
        if ("api_key" in parsed && !String(parsed.api_key || "").trim()) {
            parsed.api_key = apiKey;
            changed = true;
        }
        if (!changed) return bodyBytes;
        return new TextEncoder().encode(JSON.stringify(parsed));
    } catch {
        return bodyBytes;
    }
}

/**
 * 代理代发前：校验登录，生图/生视频 POST 必须持有未结算扣费任务，并注入管理员 Key。
 *
 * @param {Request} request
 * @param {URL} targetUrl
 * @param {Headers} headers
 * @param {ArrayBuffer | Uint8Array | undefined} body
 * @param {BillingStore} store
 * @param {{ excludedKeys?: readonly string[] }} [options]
 */
export async function authorizeProxyRequest(request, targetUrl, headers, body, store, options = {}) {
    return enqueueBilling(() => authorizeProxyRequestInner(request, targetUrl, headers, body, store, options));
}

async function authorizeProxyRequestInner(request, targetUrl, headers, body, store, options = {}) {
    const state = normalizeState(await store.read());
    const now = Date.now();
    // 代理只校验会话与任务，不能把旧目录写回 KV；实际退款由计费接口持久化。
    pruneState(state, now);

    const user = await sessionUser(state, request, store);
    if (!user) return { ok: false, status: 401, message: "请先登录" };

    const method = (request.method || "GET").toUpperCase();
    let requestedModel = "";
    let parsedBody = null;
    if (body && String(headers.get("content-type") || "").toLowerCase().includes("application/json")) {
        try {
            const bytes = body instanceof Uint8Array ? body : new Uint8Array(body);
            parsedBody = JSON.parse(new TextDecoder().decode(bytes));
            requestedModel = String(parsedBody?.model || parsedBody?.model_name || "").trim();
        } catch {
            // 非 JSON 或流式请求继续使用 URL/host 回退匹配。
        }
    }
    // 模型选择器的健康探测会用空 prompt/input 触发上游参数校验；它不是用户生成，不能要求积分 job，
    // 也不能消耗积分。健康探测可能在另一个生成 job 运行时并发发生，所以这里必须在 job 校验前排除。
    const healthProbe = Boolean(parsedBody && (parsedBody.prompt === "" || parsedBody.input === ""));
    const billed = !healthProbe && ["POST", "PUT", "PATCH"].includes(method) && isBilledUpstreamPath(targetUrl.pathname) && !isPollUpstreamPath(targetUrl.pathname);
    // 代理转发前会从出站头里去掉 x-nww-job，校验必须读原始请求，否则普通账户的生图/对话/视频都会被判成没做积分校验。
    // `<video src>` 只能发不带自定义头的普通 GET，鉴权取片口把 job id 放在 URL 的 `nww_job` 查询参数
    // （见 api-proxy.ts buildAuthVideoContentPlaybackSrc），这里一并认，代理才能复用任务钉住的那把 Key。
    let nwwJobFromQuery = "";
    try {
        nwwJobFromQuery = new URL(request.url).searchParams.get("nww_job") || "";
    } catch {
        // 非标准 request.url 时忽略，回退到请求头。
    }
    const requestedJobId = String(request.headers.get("x-nww-job") || headers.get("x-nww-job") || nwwJobFromQuery || "").trim();
    const requestedChannelId = String(request.headers.get("x-nww-channel") || headers.get("x-nww-channel") || "").trim();
    let loadedJob = requestedJobId ? await loadBillingJob(store, state, requestedJobId, user.id) : null;
    // 管理员不走积分预扣，但仍用任务号记住这次生成分到的 Key，避免轮询换到另一把。
    if (user.role === "admin" && billed && requestedJobId && !loadedJob && /^[a-zA-Z0-9_-]{8,80}$/.test(requestedJobId)) {
        const foreign = await loadBillingJob(store, state, requestedJobId, "");
        if (foreign && foreign.userId !== user.id) {
            return { ok: false, status: 402, message: "积分任务无效或已过期，请重新发起生成" };
        }
        if (!foreign) {
            loadedJob = {
                id: requestedJobId,
                userId: user.id,
                model: requestedModel,
                channelId: requestedChannelId,
                kind: "image",
                amount: 0,
                status: "open",
                createdAt: now,
                expiresAt: now + JOB_TTL_MS,
                affinity: true,
            };
            await persistBillingJob(store, loadedJob);
        }
    }
    const requestedJob = loadedJob && loadedJob.status === "open" && loadedJob.expiresAt > now ? loadedJob : null;
    if (requestedJobId && !requestedJob && billed) {
        return { ok: false, status: 402, message: "积分任务无效或已过期，请重新发起生成" };
    }
    if (billed && user.role !== "admin") {
        if (!requestedJob) {
            return { ok: false, status: 402, message: "请先通过积分校验再生成" };
        }
    }

    if (billed && user.role !== "admin" && requestedJob && requestedModel && requestedJob.model !== requestedModel) {
        return { ok: false, status: 402, message: "积分任务与请求模型不匹配，请重新发起生成" };
    }
    if (billed && user.role !== "admin" && requestedJob?.channelId && requestedJob.channelId !== requestedChannelId) {
        return { ok: false, status: 402, message: "积分任务与请求渠道不匹配，请重新发起生成" };
    }

    const channelKeys = listChannelApiKeys(state.channels, targetUrl.toString(), {
        channelId: requestedChannelId,
        model: requestedModel,
    });
    // 同一任务全程固定一把 Key。新任务在同渠道可用 Key 里轮询分配，这样 4 秒错开的并发出图能摊到不同账号。
    // 429 failover 时 `excludedKeys` 会带上已撞限流的 Key，让选 Key 绕开它们。
    const excludedKeys = Array.isArray(options.excludedKeys) ? options.excludedKeys : [];
    const channelScope = requestedChannelId || channelHost(targetUrl.toString());
    const scope = channelKeyScope(requestedChannelId, targetUrl.toString(), requestedModel);
    let apiKey = String(requestedJob?.apiKey || "").trim();
    if (apiKey && excludedKeys.includes(apiKey)) apiKey = "";
    if (!apiKey) {
        if (billed && channelKeys.length > 1) {
            const excludedIndexes = channelKeys
                .map((key, index) => (excludedKeys.includes(key) ? index : -1))
                .filter((index) => index >= 0);
            apiKey = channelKeys[await nextRoundRobinIndex(store, scope, channelKeys.length, { excludedKeys: excludedIndexes })] || "";
        } else {
            apiKey = channelKeys.find((key) => !excludedKeys.includes(key)) || channelKeys[0] || "";
        }
        if (apiKey && requestedJob) {
            requestedJob.apiKey = apiKey;
            await persistBillingJob(store, requestedJob);
        }
    }
    if (apiKey) {
        if (emptyAuthHeader(headers.get("authorization"))) headers.set("authorization", `Bearer ${apiKey}`);
        if (!String(headers.get("x-api-key") || "").trim()) headers.set("x-api-key", apiKey);
        if (!String(headers.get("x-goog-api-key") || "").trim()) headers.set("x-goog-api-key", apiKey);
    }
    headers.delete("x-nww-job");
    headers.delete("x-nww-channel");
    headers.delete("cookie");

    let nextBody = body;
    const contentType = String(headers.get("content-type") || "");
    if (apiKey && nextBody && contentType.includes("application/json")) {
        const bytes = nextBody instanceof Uint8Array ? nextBody : new Uint8Array(nextBody);
        const injected = injectJsonApiKey(bytes, apiKey);
        nextBody = injected;
        headers.set("content-length", String(injected.byteLength));
    }

    return { ok: true, headers, body: nextBody, user, apiKey, channelKeys, scope, channelScope };
}

async function ensureAdmin(state, env) {
    if (state.users.some((user) => user.role === "admin")) return false;
    const username = String(env?.ADMIN_USERNAME || "admin").trim() || "admin";
    const password = String(env?.ADMIN_PASSWORD || "admin123456");
    const salt = randomId(16);
    state.users.push({
        id: randomId(8),
        username,
        passwordHash: await hashPassword(password, salt),
        salt,
        role: "admin",
        credits: 0,
        createdAt: Date.now(),
        disabled: false,
    });
    return true;
}

async function readJson(request) {
    try {
        return await request.json();
    } catch {
        return {};
    }
}

function billingPath(request) {
    const url = new URL(request.url);
    return url.pathname.replace(/\/+$/, "") || "/";
}

let billingQueue = Promise.resolve();

/**
 * @template T
 * @param {() => Promise<T> | T} task
 * @returns {Promise<T>}
 */
function enqueueBilling(task) {
    const run = billingQueue.then(task, task);
    billingQueue = run.then(
        () => undefined,
        () => undefined,
    );
    return /** @type {Promise<T>} */ (run);
}

/**
 * @param {Request} request
 * @param {BillingStore} store
 * @param {Record<string, string | undefined>} [env]
 */
async function readSessionForLightRequest(request, store) {
    const token = readCookie(request, SESSION_COOKIE);
    if (!token || typeof store.readSession !== "function") return null;
    return store.readSession(token);
}

async function handleGenerationEventsRequest(request, store, extras) {
    const url = new URL(request.url);
    const targetId = String(url.searchParams.get("userId") || "").trim();
    const session = await readSessionForLightRequest(request, store);
    if (!session?.user) return errorResponse("请先登录", 401);
    if (session.user.role !== "admin") return errorResponse("只有管理员可以查看生成统计", 403);
    if (!targetId) return errorResponse("普通用户不存在", 404);
    const items = extras.generationEvents ? await extras.generationEvents.list(targetId) : [];
    return jsonResponse({
        ok: true,
        user: { id: targetId, username: items[0]?.username || targetId, role: "user", credits: 0, disabled: false, createdAt: 0 },
        items,
    });
}

export async function handleBillingRequest(request, store, env = {}, extras = {}) {
    // 目录版本探测只读且很轻量，不应被积分扣费、代理鉴权或管理员写入排队阻塞。
    // 完整目录读取与所有写请求仍走队列，保持状态写入的原子顺序。
    if (request.method === "GET" && billingPath(request) === "/api/billing/catalog-version") {
        return handleBillingRequestInner(request, store, env, { skipMaintenance: true }, extras);
    }
    // 生成记录不能碰整本账本。账本里带着渠道和全部流水，读一次就会把这个弹窗卡住。
    if (request.method === "GET" && billingPath(request) === "/api/billing/admin/generation-events") {
        return handleGenerationEventsRequest(request, store, extras);
    }
    return enqueueBilling(() => handleBillingRequestInner(request, store, env, {}, extras));
}

/**
 * @param {Request} request
 * @param {BillingStore} store
 * @param {Record<string, string | undefined>} [env]
 */
async function handleBillingRequestInner(request, store, env = {}, options = {}, extras = {}) {
    if (request.method === "OPTIONS") {
        return new Response(null, { status: 204, headers: { "Access-Control-Allow-Headers": "content-type", "Access-Control-Allow-Methods": "GET,POST,PUT,OPTIONS" } });
    }

    const state = normalizeState(await store.read());
    const now = Date.now();
    const refundDue = state.jobs.some((job) => job.status === "open" && job.expiresAt <= now);
    pruneState(state, now);
    const bootstrapped = await ensureAdmin(state, env);
    if (bootstrapped) {
        console.warn("[billing] bootstrap admin created; change ADMIN_PASSWORD after first login");
    }

    const path = billingPath(request);
    const method = (request.method || "GET").toUpperCase();
    // GET 不回写整份快照。只有首次初始化或确实发生超时退款才需要持久化。
    const persistMaintenance = async () => {
        if (bootstrapped || refundDue) await store.write(state);
    };

    const user = await sessionUser(state, request, store);

    try {
        if (path === "/api/billing/health" && method === "GET") {
            await persistMaintenance();
            return jsonResponse({ ok: true });
        }

        if (path === "/api/billing/register/code" && method === "POST") {
            const body = await readJson(request);
            const email = normalizeEmail(body.email);
            if (!EMAIL_RE.test(email)) return errorResponse("请填写有效邮箱", 400);
            if (findUserByEmail(state, email)) return errorResponse("该邮箱已注册", 409);
            const current = (state.emailCodes || []).find((item) => item.email === email);
            if (current && now - current.sentAt < EMAIL_CODE_COOLDOWN_MS) {
                await store.write(state);
                return errorResponse("验证码已发送，请稍后再试", 429);
            }
            const { sendRegisterCodeEmail } = await import("./billing-mail.js");
            const code = randomEmailCode();
            try {
                await sendRegisterCodeEmail(env, { to: email, code });
            } catch (error) {
                await store.write(state);
                return errorResponse(error instanceof Error ? error.message : "验证码发送失败", 503);
            }
            const salt = randomId(8);
            state.emailCodes = (state.emailCodes || []).filter((item) => item.email !== email);
            state.emailCodes.push({
                email,
                salt,
                codeHash: await hashPassword(code, salt),
                expiresAt: now + EMAIL_CODE_TTL_MS,
                sentAt: now,
                attempts: 0,
            });
            await store.write(state);
            return jsonResponse({ ok: true, cooldownSec: Math.round(EMAIL_CODE_COOLDOWN_MS / 1000) });
        }

        if (path === "/api/billing/register" && method === "POST") {
            const body = await readJson(request);
            const username = String(body.username || "").trim();
            const password = String(body.password || "");
            const email = normalizeEmail(body.email);
            const code = String(body.code || "").trim();
            if (!USERNAME_RE.test(username)) return errorResponse("用户名需为 3–32 位字母、数字或下划线", 400);
            if (!EMAIL_RE.test(email)) return errorResponse("请填写有效邮箱", 400);
            if (!/^\d{6}$/.test(code)) return errorResponse("请填写 6 位邮箱验证码", 400);
            if (password.length < 6) return errorResponse("密码至少 6 位", 400);
            if (findUserByName(state, username)) return errorResponse("用户名已被占用", 409);
            if (findUserByEmail(state, email)) return errorResponse("该邮箱已注册", 409);
            const pending = (state.emailCodes || []).find((item) => item.email === email);
            if (!pending || pending.expiresAt <= now) {
                await store.write(state);
                return errorResponse("验证码无效或已过期，请重新获取", 400);
            }
            const hashedCode = await hashPassword(code, pending.salt);
            if (!timingSafeEqual(hashedCode, pending.codeHash)) {
                pending.attempts = Number(pending.attempts || 0) + 1;
                if (pending.attempts >= EMAIL_CODE_MAX_ATTEMPTS) {
                    state.emailCodes = state.emailCodes.filter((item) => item.email !== email);
                }
                await store.write(state);
                return errorResponse("验证码不对", 400);
            }
            const salt = randomId(16);
            const user = {
                id: randomId(8),
                username,
                email,
                emailVerified: true,
                passwordHash: await hashPassword(password, salt),
                salt,
                role: "user",
                credits: 0,
                createdAt: now,
                disabled: false,
            };
            state.users.push(user);
            state.emailCodes = (state.emailCodes || []).filter((item) => item.email !== email);
            const token = randomId(24);
            const expiresAt = now + SESSION_TTL_MS;
            await replaceUserSession(store, state, user, token, expiresAt);
            return jsonResponse({ ok: true, user: publicUser(user) }, 200, { "Set-Cookie": sessionCookie(token, request, Math.floor(SESSION_TTL_MS / 1000)) });
        }

        if (path === "/api/billing/login" && method === "POST") {
            const body = await readJson(request);
            const username = String(body.username || body.login || "").trim();
            const password = String(body.password || "");
            const user = findUserByLogin(state, username);
            if (!user || user.disabled) return errorResponse("用户名或密码不对", 401);
            const hashed = await hashPassword(password, user.salt);
            if (!timingSafeEqual(hashed, user.passwordHash)) return errorResponse("用户名或密码不对", 401);
            const token = randomId(24);
            const expiresAt = now + SESSION_TTL_MS;
            await replaceUserSession(store, state, user, token, expiresAt);
            return jsonResponse({ ok: true, user: publicUser(user) }, 200, { "Set-Cookie": sessionCookie(token, request, Math.floor(SESSION_TTL_MS / 1000)) });
        }

        if (path === "/api/billing/logout" && method === "POST") {
            const token = readCookie(request, SESSION_COOKIE);
            state.sessions = state.sessions.filter((item) => item.token !== token);
            await store.write(state);
            await forgetSession(store, token);
            return jsonResponse({ ok: true }, 200, { "Set-Cookie": clearSessionCookie(request) });
        }

        const user = await sessionUser(state, request, store);

        if (path === "/api/billing/me" && method === "GET") {
            await persistMaintenance();
            if (!user) return errorResponse("未登录", 401);
            await rememberSession(store, readCookie(request, SESSION_COOKIE), user, now + SESSION_TTL_MS);
            return jsonResponse({ ok: true, user: publicUser(user) });
        }

        if (!user) {
            await persistMaintenance();
            return errorResponse("请先登录", 401);
        }

        if (path === "/api/billing/ledger" && method === "GET") {
            if (user.role !== "admin") return errorResponse("只有管理员可以查看积分流水", 403);
            await persistMaintenance();
            const items = state.ledger.slice(-100).reverse();
            return jsonResponse({ ok: true, items });
        }

        if (path === "/api/billing/generation-event" && method === "POST") {
            if (user.role !== "user") return jsonResponse({ ok: true, ignored: true });
            const body = await readJson(request);
            const rawKind = String(body.kind || "").trim();
            const kind = ["image", "video", "audio", "text"].includes(rawKind) ? rawKind : "";
            const model = String(body.model || "").trim();
            if (!kind || !model) return errorResponse("生成统计缺少类型或模型", 400);
            if (!extras.generationEvents) return errorResponse("生成统计暂不可用", 503);
            await extras.generationEvents.append({
                id: randomId(8),
                userId: user.id,
                username: user.username,
                kind,
                model,
                channelId: String(body.channelId || "").trim(),
                units: body.units,
                createdAt: now,
            });
            return jsonResponse({ ok: true });
        }

        if (path === "/api/billing/admin/generation-events" && method === "GET") {
            if (user.role !== "admin") return errorResponse("只有管理员可以查看生成统计", 403);
            const targetId = String(new URL(request.url).searchParams.get("userId") || "").trim();
            const target = findUser(state, targetId);
            if (!target || target.role === "admin") return errorResponse("普通用户不存在", 404);
            const items = extras.generationEvents ? await extras.generationEvents.list(target.id) : [];
            return jsonResponse({ ok: true, user: publicUser(target), items });
        }

        if (path === "/api/billing/admin/ledger" && method === "GET") {
            if (user.role !== "admin") return errorResponse("只有管理员可以查看其他账户流水", 403);
            await persistMaintenance();
            const targetId = String(new URL(request.url).searchParams.get("userId") || "").trim();
            const target = findUser(state, targetId);
            if (!target || target.role === "admin") return errorResponse("普通用户不存在", 404);
            const items = await visibleLedger(store, state, target.id, 200);
            return jsonResponse({ ok: true, user: publicUser(target), items });
        }

        if (path === "/api/billing/push/pending" && method === "GET") {
            if (user.role !== "user") return errorResponse("只有普通用户可以接收推送", 403);
            const items = (state.pushMessages || [])
                .filter((item) => item.targetUserId === user.id && !item.acknowledgedAt && item.expiresAt > now)
                .sort((left, right) => left.createdAt - right.createdAt)
                .map(({ id, kind, title, content, createdAt, expiresAt }) => ({ id, kind, title, content, createdAt, expiresAt }));
            await persistMaintenance();
            return jsonResponse({ ok: true, items });
        }

        if (path === "/api/billing/push/ack" && method === "POST") {
            if (user.role !== "user") return errorResponse("只有普通用户可以确认推送", 403);
            const body = await readJson(request);
            const id = String(body.id || "").trim();
            const item = (state.pushMessages || []).find((message) => message.id === id && message.targetUserId === user.id);
            if (!item || item.expiresAt <= now) {
                await store.write(state);
                return jsonResponse({ ok: true, acknowledged: false });
            }
            if (!item.acknowledgedAt) {
                item.acknowledgedAt = now;
                item.acknowledgedBy = user.id;
            }
            await store.write(state);
            return jsonResponse({ ok: true, acknowledged: true });
        }

        // 自助充值入口信息：商品链接（管理员可配）+ 当前可兑换的卡密面额档位。
        if (path === "/api/billing/redeem/info" && method === "GET") {
            await persistMaintenance();
            const amounts = [...new Set(state.redeemCodes.filter((item) => item && item.amount > 0).map((item) => item.amount))].sort((a, b) => b - a);
            return jsonResponse({
                ok: true,
                links: state.redeemLinks.map(({ id, label, url }) => ({ id, label, url })),
                amounts,
            });
        }

        // 卡密兑换：一码一用，服务端原子校验后给当前用户加积分并记账。
        if (path === "/api/billing/redeem" && method === "POST") {
            const body = await readJson(request);
            const raw = normalizeRedeemCodeText(body.code);
            if (!raw) {
                await store.write(state);
                return errorResponse("请输入卡密", 400);
            }
            const redeem = state.redeemCodes.find((item) => item.code === raw);
            if (!redeem) {
                await store.write(state);
                return errorResponse("卡密不存在，请核对后重试", 404);
            }
            if (redeem.usedBy) {
                await store.write(state);
                return errorResponse("该卡密已被使用", 409);
            }
            redeem.usedBy = user.id;
            redeem.usedAt = now;
            user.credits = roundCredits(user.credits + redeem.amount);
            appendLedger(state, {
                id: randomId(8),
                userId: user.id,
                type: "grant",
                amount: redeem.amount,
                balanceAfter: user.credits,
                note: `卡密充值 ${redeem.amount} 积分${redeem.batch ? ` · ${redeem.batch}` : ""}`,
                actorId: user.id,
                createdAt: now,
            });
            await store.write(state);
            return jsonResponse({ ok: true, credits: user.credits, amount: redeem.amount, user: publicUser(user) });
        }

        if (path === "/api/billing/catalog" && method === "GET") {
            await persistMaintenance();
            const source = user.role === "admin" ? state.channels : filterPublishedChannels(state.channels, state.publishedModels);
            const channels = user.role === "admin" ? source : applyCreditPrices(source.map(stripChannelSecrets), state.prices);
            // 标色只发给普通用户（管理员本地的标色就是自己的，不需要回灌）。
            const modelColors = user.role === "admin" ? { family: {}, route: {} } : normalizeModelColors(state.modelColors);
            return jsonResponse({
                ok: true,
                channels,
                prices: state.prices,
                modelColors,
                modelPreferences: normalizeModelPreferences(state.modelPreferences),
                publishedModels: state.publishedModels,
                catalogUpdatedAt: state.catalogUpdatedAt,
                catalogToken: catalogToken(state),
                hasServerKeys: state.channels.some((channel) => collectChannelKeys(channel).length > 0),
            });
        }

        // 轻量目录版本探测：普通账户轮询这个接口比对 catalogToken，变化了才重拉完整 catalog。
        // 令牌 = catalogUpdatedAt + 目录内容指纹：任何一次保存（哪怕漏推进时间戳）内容变了都能被发现。
        if (path === "/api/billing/catalog-version" && method === "GET") {
            if (!options.skipMaintenance) await persistMaintenance();
            return jsonResponse({ ok: true, catalogUpdatedAt: state.catalogUpdatedAt, catalogToken: catalogToken(state) });
        }

        if (path === "/api/billing/charge" && method === "POST") {
            await rememberSession(store, readCookie(request, SESSION_COOKIE), user, now + SESSION_TTL_MS);
            if (user.role === "admin") {
                await store.write(state);
                return jsonResponse({ ok: true, jobId: "", amount: 0, credits: roundCredits(user.credits) });
            }
            const body = await readJson(request);
            const expectedBuildId = String(env.CF_PAGES_COMMIT_SHA || env.GITHUB_SHA || env.BUILD_ID || env.SITE_BUILD_ID || "").trim();
            const submittedBuildId = String(body.siteBuildId || "").trim();
            if (!expectedBuildId || submittedBuildId !== expectedBuildId) {
                await store.write(state);
                return errorResponse("网站版本已过期，请刷新到最新版本后再生成", 409);
            }
            const model = String(body.model || "").trim();
            // 渠道 id：同名模型在不同渠道是两条独立线路，计费必须按线路精确命中（用户 2026-12-20 第 01 条）。
            const channelId = String(body.channelId || "").trim();
            const rawKind = String(body.kind || "").trim();
            const kind = rawKind === "video" ? "video" : rawKind === "text" ? "text" : rawKind === "audio" ? "audio" : "image";
            const units = Math.max(1, Math.min(15, Math.round(Number(body.units) || 1)));
            if (!isPublishedModel(state, model, channelId)) {
                await store.write(state);
                return errorResponse("该模型尚未同步到服务端，暂不可用", 400);
            }
            const priceEntry = findPriceEntry(state.prices, channelId, model);
            const price = priceAmount(priceEntry, body.resolution);
            if (!price) {
                await store.write(state);
                return errorResponse("管理员尚未给该模型设置积分价格", 400);
            }
            const seconds = Math.max(1, Math.min(180, Math.round(Number(body.seconds) || 1)));
            const unit = priceUnit(priceEntry);
            let amount = 0;
            let holdAmount = 0;
            let inputAmount = 0;
            let outputAmount = 0;
            let note = "";
            if (kind === "text" && unit === "per_1m_tokens") {
                const tokens = tokenPrices(priceEntry);
                inputAmount = tokens.inputAmount;
                outputAmount = tokens.outputAmount;
                const inputTokens = Math.max(1, Math.min(2_000_000, Math.round(Number(body.inputTokens) || 1)));
                const maxOutputTokens = Math.max(1, Math.min(128_000, Math.round(Number(body.maxOutputTokens) || 4096)));
                amount = tokenChargeAmount(inputAmount, outputAmount, inputTokens, maxOutputTokens);
                if (amount <= 0) amount = roundCredits(Math.max(inputAmount, outputAmount) / 1_000_000);
                holdAmount = amount;
                note = `预扣 ${inputTokens}+${maxOutputTokens} tokens`;
            } else {
                const multiplier = kind === "video" && unit === "per_second" ? seconds : units;
                amount = roundCredits(price * multiplier);
            }
            if (roundCredits(user.credits) < amount) {
                await store.write(state);
                return errorResponse("积分不足", 402);
            }
            const balanceBefore = roundCredits(user.credits);
            user.credits = roundCredits(user.credits - amount);
            const job = {
                id: randomId(8),
                userId: user.id,
                model,
                channelId,
                kind,
                amount,
                holdAmount: holdAmount || amount,
                unit,
                inputAmount,
                outputAmount,
                status: "open",
                createdAt: now,
                expiresAt: now + JOB_TTL_MS,
            };
            // 任务先单独落库。后面的余额提交即使撞上并发，也不会把这条任务写没。
            await persistBillingJob(store, job);
            const before = accountSnapshot(state);
            const payer = before.users.find((item) => item.id === user.id);
            if (payer) payer.credits = balanceBefore;
            appendLedger(state, {
                id: randomId(8),
                userId: user.id,
                type: "charge",
                amount: -amount,
                balanceAfter: user.credits,
                model,
                kind,
                jobId: job.id,
                note: [`生成${kind}`, note].filter(Boolean).join(" · "),
                createdAt: now,
            });
            try {
                await commitAccountChanges(store, before, state);
            } catch (error) {
                job.status = "void";
                await persistBillingJob(store, job);
                throw error;
            }
            return jsonResponse({ ok: true, jobId: job.id, amount, credits: user.credits });
        }

        if (path === "/api/billing/settle" && method === "POST") {
            const body = await readJson(request);
            const job = await loadBillingJob(store, state, body.jobId, user.id);
            if (!job || job.status !== "open") {
                return jsonResponse({ ok: true, credits: user.credits, amount: job?.amount || 0 });
            }
            const before = accountSnapshot(state);
            if (job.kind === "text" && (job.unit === "per_1m_tokens" || job.unit === "per_1k_tokens")) {
                const inputTokens = Math.max(0, Math.min(2_000_000, Math.round(Number(body.inputTokens) || 0)));
                const outputTokens = Math.max(0, Math.min(2_000_000, Math.round(Number(body.outputTokens) || 0)));
                const inputAmount = job.unit === "per_1k_tokens" ? roundPriceAmount(job.inputAmount * 1000) : job.inputAmount;
                const outputAmount = job.unit === "per_1k_tokens" ? roundPriceAmount(job.outputAmount * 1000) : job.outputAmount;
                const actual = tokenChargeAmount(inputAmount, outputAmount, Math.max(1, inputTokens), outputTokens);
                const hold = roundCredits(job.holdAmount || job.amount);
                const delta = roundCredits(hold - actual);
                if (delta > 0) {
                    user.credits = roundCredits(user.credits + delta);
                    appendLedger(state, {
                        id: randomId(8),
                        userId: user.id,
                        type: "refund",
                        amount: delta,
                        balanceAfter: user.credits,
                        model: job.model,
                        kind: job.kind,
                        jobId: job.id,
                        note: `${inputTokens} in / ${outputTokens} out${body.estimated ? " · 估算" : ""}`,
                        createdAt: now,
                    });
                } else if (delta < 0) {
                    const extra = roundCredits(-delta);
                    const payable = Math.min(extra, roundCredits(user.credits));
                    if (payable > 0) {
                        user.credits = roundCredits(user.credits - payable);
                        appendLedger(state, {
                            id: randomId(8),
                            userId: user.id,
                            type: "charge",
                            amount: -payable,
                            balanceAfter: user.credits,
                            model: job.model,
                            kind: job.kind,
                            jobId: job.id,
                            note: `补扣 ${inputTokens} in / ${outputTokens} out${body.estimated ? " · 估算" : ""}`,
                            createdAt: now,
                        });
                    }
                    job.amount = roundCredits(hold + payable);
                }
                if (delta >= 0) job.amount = actual;
                job.inputTokens = inputTokens;
                job.outputTokens = outputTokens;
            }
            job.status = "done";
            await persistBillingJob(store, job);
            await commitAccountChanges(store, before, state);
            return jsonResponse({ ok: true, credits: user.credits, amount: job.amount });
        }

        if (path === "/api/billing/recover" && method === "POST") {
            if (user.role === "admin") {
                await store.write(state);
                return jsonResponse({ ok: true, jobId: "", amount: 0, credits: roundCredits(user.credits), reused: true });
            }
            const body = await readJson(request);
            const recoveryKey = String(body.recoveryKey || "").trim();
            const model = String(body.model || "").trim();
            const channelId = String(body.channelId || "").trim();
            if (!recoveryKey || !model) return errorResponse("历史视频任务缺少恢复标识", 400);
            const existing = [...state.jobs].reverse().find((item) => item.userId === user.id && item.recoveryKey === recoveryKey && item.status !== "refunded");
            if (existing) {
                return jsonResponse({ ok: true, jobId: existing.id, amount: existing.amount, credits: roundCredits(user.credits), reused: true });
            }
            if (!isPublishedModel(state, model, channelId)) {
                await store.write(state);
                return errorResponse("该模型尚未同步到服务端，暂不可用", 400);
            }
            const priceEntry = findPriceEntry(state.prices, channelId, model);
            const price = priceAmount(priceEntry, body.resolution);
            if (!price) {
                await store.write(state);
                return errorResponse("管理员尚未给该模型设置积分价格", 400);
            }
            const seconds = Math.max(1, Math.min(180, Math.round(Number(body.seconds) || 1)));
            const units = Math.max(1, Math.min(15, Math.round(Number(body.units) || 1)));
            const unit = priceUnit(priceEntry);
            const amount = roundCredits(price * (unit === "per_second" ? seconds : units));
            if (roundCredits(user.credits) < amount) {
                await store.write(state);
                return errorResponse("积分不足，无法补扣历史视频任务", 402);
            }
            const balanceBefore = roundCredits(user.credits);
            user.credits = roundCredits(user.credits - amount);
            const job = {
                id: randomId(8),
                userId: user.id,
                model,
                channelId,
                kind: "video",
                amount,
                holdAmount: amount,
                unit,
                status: "done",
                recoveryKey,
                recoveredAt: now,
                createdAt: now,
                expiresAt: now + JOB_TTL_MS,
            };
            await persistBillingJob(store, job);
            const before = accountSnapshot(state);
            const payer = before.users.find((item) => item.id === user.id);
            if (payer) payer.credits = balanceBefore;
            appendLedger(state, {
                id: randomId(8),
                userId: user.id,
                type: "charge",
                amount: -amount,
                balanceAfter: user.credits,
                model,
                kind: "video",
                jobId: job.id,
                note: `历史视频补扣 · ${recoveryKey}`,
                createdAt: now,
            });
            try {
                await commitAccountChanges(store, before, state);
            } catch (error) {
                job.status = "void";
                await persistBillingJob(store, job);
                throw error;
            }
            return jsonResponse({ ok: true, jobId: job.id, amount, credits: user.credits, reused: false });
        }

        if (path === "/api/billing/finish" && method === "POST") {
            const body = await readJson(request);
            const job = await loadBillingJob(store, state, body.jobId, user.id);
            if (job && job.status === "open") {
                job.status = "done";
                await persistBillingJob(store, job);
            }
            return jsonResponse({ ok: true, credits: user.credits });
        }

        if (path === "/api/billing/refund" && method === "POST") {
            const body = await readJson(request);
            const job = await loadBillingJob(store, state, body.jobId, user.id);
            const before = accountSnapshot(state);
            refundJobInPlace(state, job, String(body.reason || "failed"));
            if (job) await persistBillingJob(store, job);
            await commitAccountChanges(store, before, state);
            return jsonResponse({ ok: true, credits: user.credits });
        }

        if (user.role !== "admin") {
            await store.write(state);
            return errorResponse("只有管理员可以执行此操作", 403);
        }

        if (path === "/api/billing/admin/users" && method === "GET") {
            await persistMaintenance();
            return jsonResponse({ ok: true, users: state.users.map(publicUser) });
        }

        // 管理员直接开普通子账号：线上注册要邮箱验证码，管理员后台需要能免验证码建号。
        if (path === "/api/billing/admin/create-user" && method === "POST") {
            const body = await readJson(request);
            const username = String(body.username || "").trim();
            const password = String(body.password || "");
            const email = normalizeEmail(body.email);
            if (!USERNAME_RE.test(username)) return errorResponse("用户名需为 3–32 位字母、数字或下划线", 400);
            if (password.length < 6) return errorResponse("密码至少 6 位", 400);
            if (email && !EMAIL_RE.test(email)) return errorResponse("请填写有效邮箱", 400);
            if (findUserByName(state, username)) return errorResponse("用户名已被占用", 409);
            if (email && findUserByEmail(state, email)) return errorResponse("该邮箱已注册", 409);
            const salt = randomId(16);
            const created = {
                id: randomId(8),
                username,
                email,
                emailVerified: false,
                passwordHash: await hashPassword(password, salt),
                salt,
                role: "user",
                credits: 0,
                createdAt: now,
                disabled: false,
            };
            state.users.push(created);
            await store.write(state);
            return jsonResponse({ ok: true, user: publicUser(created) });
        }

        if (path === "/api/billing/admin/push" && method === "POST") {
            const body = await readJson(request);
            const targetUserId = String(body.userId || "").trim();
            const kind = body.kind === "refresh" ? "refresh" : body.kind === "notice" ? "notice" : "";
            const title = String(body.title || "").trim().slice(0, 120);
            const content = String(body.content || "").trim().slice(0, 4000);
            const isBroadcast = targetUserId === "__all__";
            const selectedTarget = isBroadcast ? null : findUser(state, targetUserId);
            if (!isBroadcast && (!selectedTarget || selectedTarget.role !== "user")) return errorResponse("普通用户不存在", 404);
            if (!isBroadcast && selectedTarget.disabled) return errorResponse("该普通用户已停用，无法接收推送", 409);
            const targets = isBroadcast
                ? state.users.filter((item) => item.role === "user" && !item.disabled)
                : [selectedTarget];
            if (!targets.length) return errorResponse("没有可接收推送的普通用户", 404);
            if (!kind) return errorResponse("推送类型无效", 400);
            if (kind === "notice" && !content) return errorResponse("请输入推送说明", 400);
            const shared = {
                kind,
                title: title || (kind === "refresh" ? "管理员要求刷新网站" : "管理员通知"),
                content: content || "请确认后刷新网站。",
                createdAt: now,
                expiresAt: now + 24 * 60 * 60 * 1000,
                acknowledgedAt: 0,
                acknowledgedBy: "",
                actorId: user.id,
            };
            const items = targets.map((target) => ({ id: randomId(8), targetUserId: target.id, ...shared }));
            state.pushMessages = [...(state.pushMessages || []), ...items].slice(-200);
            await store.write(state);
            return jsonResponse({
                ok: true,
                sentCount: items.length,
                target: isBroadcast ? "__all__" : targets[0].id,
                message: { id: items[0].id, targetUserId: isBroadcast ? "__all__" : items[0].targetUserId, kind: shared.kind, title: shared.title, content: shared.content, createdAt: shared.createdAt, expiresAt: shared.expiresAt },
            });
        }

        if (path === "/api/billing/admin/grant/code" && method === "POST") {
            const token = readCookie(request, SESSION_COOKIE);
            const email = "15175757742@163.com";
            const current = (state.emailCodes || []).find((item) => item.purpose === "admin-grant" && item.userId === user.id && item.sessionToken === token);
            if (current && now - current.sentAt < EMAIL_CODE_COOLDOWN_MS) {
                await store.write(state);
                return errorResponse("验证码已发送，请稍后再试", 429);
            }
            const { sendRegisterCodeEmail } = await import("./billing-mail.js");
            const code = randomEmailCode();
            try {
                await sendRegisterCodeEmail(env, { to: email, code, purpose: "admin-grant" });
            } catch (error) {
                await store.write(state);
                return errorResponse(error instanceof Error ? error.message : "验证码发送失败", 503);
            }
            const salt = randomId(8);
            state.emailCodes = (state.emailCodes || []).filter((item) => !(item.purpose === "admin-grant" && item.userId === user.id));
            state.emailCodes.push({
                purpose: "admin-grant",
                userId: user.id,
                sessionToken: token,
                email,
                salt,
                codeHash: await hashPassword(code, salt),
                expiresAt: now + EMAIL_CODE_TTL_MS,
                sentAt: now,
                attempts: 0,
            });
            await store.write(state);
            return jsonResponse({ ok: true, cooldownSec: Math.round(EMAIL_CODE_COOLDOWN_MS / 1000) });
        }

        if (path === "/api/billing/admin/grant" && method === "POST") {
            const body = await readJson(request);
            const token = readCookie(request, SESSION_COOKIE);
            const code = String(body.code || "").trim();
            const pending = (state.emailCodes || []).find((item) => item.purpose === "admin-grant" && item.userId === user.id && item.sessionToken === token);
            if (!pending || pending.expiresAt <= now || pending.attempts >= EMAIL_CODE_MAX_ATTEMPTS) {
                state.emailCodes = (state.emailCodes || []).filter((item) => item !== pending);
                await store.write(state);
                return errorResponse("验证码无效或已过期，请重新获取", 400);
            }
            const hashedCode = await hashPassword(code, pending.salt);
            if (!/^\d{6}$/.test(code) || !timingSafeEqual(hashedCode, pending.codeHash)) {
                pending.attempts = Number(pending.attempts || 0) + 1;
                if (pending.attempts >= EMAIL_CODE_MAX_ATTEMPTS) state.emailCodes = state.emailCodes.filter((item) => item !== pending);
                await store.write(state);
                return errorResponse("验证码不对", 400);
            }
            state.emailCodes = state.emailCodes.filter((item) => item !== pending);
            const target = findUser(state, String(body.userId || "")) || findUserByName(state, String(body.username || ""));
            const rawAmount = Number(body.amount);
            const amount = roundCredits(rawAmount);
            if (!target) return errorResponse("用户不存在", 404);
            if (target.role === "admin") return errorResponse("只能给子账号调整积分", 400);
            if (!Number.isFinite(rawAmount) || !amount) return errorResponse("积分变动必须是非零数字", 400);
            const balanceBefore = roundCredits(target.credits);
            const balanceAfter = roundCredits(balanceBefore + amount);
            if (balanceAfter < 0) return errorResponse("扣减后积分不能为负", 400);
            target.credits = balanceAfter;
            appendLedger(state, {
                id: randomId(8),
                userId: target.id,
                type: "grant",
                amount,
                balanceAfter,
                note: String(body.note || "").trim() || (amount > 0 ? "admin-grant" : "admin-deduct"),
                actorId: user.id,
                createdAt: now,
            });
            await store.write(state);
            return jsonResponse({ ok: true, amount, balanceBefore, balanceAfter, user: publicUser(target) });
        }

        if (path === "/api/billing/admin/disable" && method === "POST") {
            const body = await readJson(request);
            const target = findUser(state, String(body.userId || ""));
            if (!target) return errorResponse("用户不存在", 404);
            if (target.role === "admin") return errorResponse("不能停用管理员", 400);
            target.disabled = Boolean(body.disabled);
            if (target.disabled) state.sessions = state.sessions.filter((item) => item.userId !== target.id);
            await store.write(state);
            return jsonResponse({ ok: true, user: publicUser(target) });
        }

        if (path === "/api/billing/admin/delete" && method === "POST") {
            const body = await readJson(request);
            const target = findUser(state, String(body.userId || ""));
            if (!target) return errorResponse("用户不存在", 404);
            if (target.role === "admin") return errorResponse("不能删除管理员", 400);
            state.users = state.users.filter((item) => item.id !== target.id);
            state.sessions = state.sessions.filter((item) => item.userId !== target.id);
            state.jobs = state.jobs.filter((item) => item.userId !== target.id);
            state.ledger = state.ledger.filter((item) => item.userId !== target.id);
            await store.write(state);
            return jsonResponse({ ok: true });
        }

        if (path === "/api/billing/admin/password" && method === "POST") {
            const body = await readJson(request);
            const target = findUser(state, String(body.userId || "")) || user;
            const password = String(body.password || "");
            if (!target) return errorResponse("用户不存在", 404);
            if (password.length < 6) return errorResponse("密码至少 6 位", 400);
            if (target.id === user.id) {
                const currentPassword = String(body.currentPassword || "");
                const hashed = await hashPassword(currentPassword, user.salt);
                if (!timingSafeEqual(hashed, user.passwordHash)) return errorResponse("当前密码不对", 400);
            } else if (target.role === "admin") {
                return errorResponse("不能直接改其他管理员密码", 400);
            }
            await setUserPassword(target, password);
            const token = readCookie(request, SESSION_COOKIE);
            state.sessions = state.sessions.filter((item) => item.userId !== target.id || (target.id === user.id && item.token === token));
            await store.write(state);
            return jsonResponse({ ok: true, user: publicUser(target) });
        }

        // ---- 后台：卡密与商品链接 ----

        if (path === "/api/billing/admin/redeem" && method === "GET") {
            await persistMaintenance();
            return jsonResponse({
                ok: true,
                codes: state.redeemCodes.map(publicRedeemCode),
                links: state.redeemLinks.map(({ id, label, url }) => ({ id, label, url })),
            });
        }

        // 生成一批随机卡密；或导入外部已有的卡密（商品平台发卡时给的码）。
        if (path === "/api/billing/admin/redeem" && method === "POST") {
            const body = await readJson(request);
            const amount = roundCredits(body.amount);
            if (!(amount > 0)) {
                await store.write(state);
                return errorResponse("积分面额必须大于 0", 400);
            }
            const batch = String(body.batch || "").trim();
            const createdAt = now;
            let added = [];
            if (Array.isArray(body.codes) && body.codes.length) {
                // 导入模式：逐行外部卡密，统一格式，跳过已存在/重复的。
                const seen = new Set(state.redeemCodes.map((item) => item.code));
                for (const rawCode of body.codes) {
                    const code = normalizeRedeemCodeText(rawCode);
                    if (!code || seen.has(code)) continue;
                    seen.add(code);
                    added.push({ id: randomId(8), code, amount, batch, createdAt, usedBy: "", usedAt: 0 });
                }
            } else {
                const existing = new Set(state.redeemCodes.map((item) => item.code));
                const generated = generateRedeemCodes(Number(body.count) || 10, amount, body.prefix);
                added = generated.filter((item) => !existing.has(item.code)).map((item) => ({ ...item, batch, createdAt }));
            }
            if (!added.length) {
                await store.write(state);
                return errorResponse("没有新增任何卡密（可能全部重复）", 400);
            }
            state.redeemCodes = [...state.redeemCodes, ...added];
            await store.write(state);
            return jsonResponse({ ok: true, added: added.map(publicRedeemCode), total: state.redeemCodes.length });
        }

        // 作废一批卡密（按 id 删）。只删未使用的；已使用的保留记录用于追溯。
        if (path === "/api/billing/admin/redeem/delete" && method === "POST") {
            const body = await readJson(request);
            const ids = new Set(Array.isArray(body.ids) ? body.ids.map((item) => String(item || "")) : []);
            const removable = state.redeemCodes.filter((item) => ids.has(item.id) && !item.usedBy).length;
            state.redeemCodes = state.redeemCodes.filter((item) => !(ids.has(item.id) && !item.usedBy));
            await store.write(state);
            return jsonResponse({ ok: true, removed: removable, total: state.redeemCodes.length });
        }

        if (path === "/api/billing/admin/redeem/links" && method === "PUT") {
            const body = await readJson(request);
            const links = (Array.isArray(body.links) ? body.links : [])
                .map((item) => normalizeRedeemLink(item))
                .filter(Boolean)
                .map((item) => ({ ...item, id: item.id || randomId(8) }))
                .slice(0, 12);
            state.redeemLinks = links;
            await store.write(state);
            return jsonResponse({ ok: true, links });
        }

        if (path === "/api/billing/admin/prices" && method === "GET") {
            await persistMaintenance();
            return jsonResponse({ ok: true, prices: state.prices });
        }

        if (path === "/api/billing/admin/prices" && method === "PUT") {
            const body = await readJson(request);
            state.prices = normalizePriceMap(body.prices);
            // 🔴 改价格必须推进目录版本：以前这里漏了，走这条路径保存后普通账户的轮询永远发现不了变化。
            state.catalogUpdatedAt = now;
            await store.write(state);
            return jsonResponse({ ok: true, prices: state.prices, catalogUpdatedAt: state.catalogUpdatedAt });
        }

        if (path === "/api/billing/admin/channels" && method === "GET") {
            await persistMaintenance();
            return jsonResponse({ ok: true, channels: state.channels, prices: state.prices, publishedModels: state.publishedModels, modelColors: state.modelColors, modelPreferences: normalizeModelPreferences(state.modelPreferences) });
        }

        if (path === "/api/billing/admin/published" && method === "PUT") {
            const body = await readJson(request);
            if (!Array.isArray(body.publishedModels)) return errorResponse("同步模型列表无效", 400);
            // 先在副本上校验完整请求，避免导入失败时覆盖当前有效的渠道和发布状态。
            const nextChannels = body.channels === undefined ? state.channels : body.channels;
            if (!Array.isArray(nextChannels)) return errorResponse("渠道数据无效", 400);
            const nextPublishedModels = body.publishedModels.map((item) => String(item || "").trim()).filter(Boolean);
            const candidate = { ...state, channels: nextChannels, publishedModels: nextPublishedModels };
            prunePublishedModels(candidate);
            if (body.channels !== undefined && nextPublishedModels.length !== candidate.publishedModels.length) {
                return errorResponse("发布列表中存在未找到的模型，请刷新管理页后重新选择。", 409);
            }
            state.channels = nextChannels;
            state.publishedModels = candidate.publishedModels;
            if (body.prices && typeof body.prices === "object") {
                const next = { ...state.prices };
                for (const [model, value] of Object.entries(body.prices)) {
                    const name = String(model || "").trim();
                    if (!name) continue;
                    const entry = normalizePriceEntry(value);
                    if (entry != null) next[name] = entry;
                    else delete next[name];
                }
                state.prices = next;
            }
            state.catalogUpdatedAt = now;
            await store.write(state);
            return jsonResponse({ ok: true, channels: state.channels, publishedModels: state.publishedModels, prices: state.prices, catalogUpdatedAt: state.catalogUpdatedAt });
        }

        if (path === "/api/billing/admin/channels" && method === "PUT") {
            const body = await readJson(request);
            if (!Array.isArray(body.channels)) return errorResponse("渠道数据无效", 400);
            state.channels = body.channels;
            prunePublishedModels(state);
            state.catalogUpdatedAt = now;
            // 渠道保存顺带同步标色（管理页「保存」是全量上传的主路径）。
            if (body.modelColors && typeof body.modelColors === "object") {
                state.modelColors = normalizeModelColors(body.modelColors);
            }
            if (body.prices && typeof body.prices === "object") {
                for (const [model, value] of Object.entries(body.prices)) {
                    const name = String(model || "").trim();
                    const entry = normalizePriceEntry(value);
                    if (!name || entry == null) continue;
                    state.prices[name] = entry;
                }
            } else {
                for (const channel of state.channels) {
                    if (!channel || !Array.isArray(channel.models)) continue;
                    for (const model of channel.models) {
                        const name = String(model?.name || "").trim();
                        const amount = roundPriceAmount(model?.price?.amount);
                        // 兜底价也按渠道级写（`渠道ID::模型名`），否则同名模型会互相覆盖（用户 2026-12-20 第 01 条）。
                        const scopedKey = publishedModelId(channel.id, name);
                        if (name && amount > 0 && !state.prices[scopedKey] && !state.prices[name]) state.prices[scopedKey] = amount;
                    }
                }
            }
            await store.write(state);
            return jsonResponse({ ok: true, catalogUpdatedAt: state.catalogUpdatedAt, prices: state.prices });
        }

        // 独立的标色保存：点一下色板就上传，不必全量发渠道（2026-12-20 用户第 02 条）。
        if (path === "/api/billing/admin/model-colors" && method === "PUT") {
            const body = await readJson(request);
            // 单项更新避免两个色板或两个管理员的全量快照互相覆盖；兼容旧版前端。
            if (body.change) {
                const { scope, key, color } = body.change;
                if ((scope !== "family" && scope !== "route") || typeof key !== "string" || !key.trim() || !key.includes("::") ||
                    typeof color !== "string" || (color !== "" && !/^#[0-9a-f]{6}$/i.test(color))) {
                    return errorResponse("模型颜色数据无效", 400);
                }
                if (color) state.modelColors[scope][key.trim()] = color.toLowerCase();
                else delete state.modelColors[scope][key.trim()];
            } else if (body.modelColors && typeof body.modelColors === "object") {
                state.modelColors = normalizeModelColors(body.modelColors);
            } else {
                return errorResponse("模型颜色数据无效", 400);
            }
            state.catalogUpdatedAt = Math.max(now, state.catalogUpdatedAt + 1);
            await store.write(state);
            return jsonResponse({ ok: true, modelColors: state.modelColors, catalogUpdatedAt: state.catalogUpdatedAt });
        }

        // 管理员默认模型偏好：改完即上传，普通账户随目录同步（与标色同一口径）。
        if (path === "/api/billing/admin/model-preferences" && method === "PUT") {
            const body = await readJson(request);
            const next = normalizeModelPreferences(body.modelPreferences);
            if (!next) return errorResponse("模型偏好数据无效", 400);
            state.modelPreferences = next;
            state.catalogUpdatedAt = Math.max(now, state.catalogUpdatedAt + 1);
            await store.write(state);
            return jsonResponse({ ok: true, modelPreferences: state.modelPreferences, catalogUpdatedAt: state.catalogUpdatedAt });
        }

        await persistMaintenance();
        return errorResponse("接口不存在", 404);
    } catch (error) {
        // 不重写失败请求的半成品或旧快照。
        return errorResponse(error instanceof Error ? error.message : String(error), 500);
    }
}

export function createMemoryBillingStore(initial) {
    let state = normalizeState(initial || emptyBillingState());
    const jobs = new Map();
    return {
        async read() {
            return normalizeState({ ...state, jobs: [...jobs.values()] });
        },
        async readSession(token) {
            const session = state.sessions.find((item) => item.token === token && item.expiresAt > Date.now());
            const user = session ? state.users.find((item) => item.id === session.userId && !item.disabled) : null;
            return user ? { user: publicUser(user), expiresAt: session.expiresAt } : null;
        },
        async deleteSession() {},
        async write(next) {
            const normalized = normalizeState(next);
            state = { ...normalized, jobs: [] };
            jobs.clear();
            for (const job of normalized.jobs) jobs.set(job.id, job);
        },
        async readJob(jobId) {
            return jobs.get(String(jobId || "")) || null;
        },
        async writeJob(job) {
            if (!job?.id) return;
            jobs.set(job.id, job);
        },
        async commitAccount(previous, next) {
            const current = normalizeState(state);
            const before = new Map((previous?.users || []).map((user) => [user.id, roundCredits(user.credits)]));
            for (const incoming of next?.users || []) {
                const delta = roundCredits(roundCredits(incoming.credits) - (before.get(incoming.id) || 0));
                if (!delta) continue;
                const user = current.users.find((item) => item.id === incoming.id);
                if (!user) continue;
                const credits = roundCredits(roundCredits(user.credits) + delta);
                if (credits < 0) throw new Error("积分不足");
                user.credits = credits;
            }
            const seen = new Set(current.ledger.map((item) => item.id));
            const freshEntries = [];
            for (const entry of next?.ledger || []) {
                if (!entry?.id || seen.has(entry.id)) continue;
                current.ledger.push(entry);
                seen.add(entry.id);
                freshEntries.push(entry);
            }
            await Promise.all(freshEntries.map((entry) => putKvValue(kv, ledgerEntryKey(entry), entry)));
            if (current.ledger.length > LEDGER_LIMIT) current.ledger = current.ledger.slice(-LEDGER_LIMIT);
            state = { ...current, jobs: [] };
            return normalizeState({ ...state, jobs: [...jobs.values()] });
        },
    };
}

const GENERATION_EVENT_LIMIT = 1000;

function normalizeGenerationEvent(raw) {
    if (!raw || typeof raw !== "object") return null;
    const id = String(raw.id || "").trim();
    const userId = String(raw.userId || "").trim();
    const createdAt = Number(raw.createdAt) || 0;
    if (!id || !userId || !createdAt) return null;
    const kind = ["image", "video", "audio", "text"].includes(raw.kind) ? raw.kind : "image";
    return {
        id,
        userId,
        username: String(raw.username || "").trim(),
        kind,
        model: String(raw.model || "").trim(),
        channelId: String(raw.channelId || "").trim(),
        units: Math.max(1, Math.min(15, Math.round(Number(raw.units) || 1))),
        createdAt,
    };
}

/**
 * 普通会员的生成点击统计单独存放。
 * 不写进积分账本：账本是整份快照，并发保存会互相覆盖，统计不能跟着丢。
 */
export function createGenerationEventStore(kv) {
    const memory = [];
    let chain = Promise.resolve();
    const enqueue = (task) => {
        const run = chain.then(task, task);
        chain = run.then(() => undefined, () => undefined);
        return run;
    };
    const readEvents = async () => {
        if (!kv) return memory.map((item) => normalizeGenerationEvent(item)).filter(Boolean);
        const raw = await readKvJson(kv, "billing:generation-events:v1");
        return (Array.isArray(raw) ? raw : []).map(normalizeGenerationEvent).filter(Boolean);
    };
    const writeEvents = async (events) => {
        const trimmed = events.slice(-GENERATION_EVENT_LIMIT);
        if (!kv) {
            memory.splice(0, memory.length, ...trimmed);
            return;
        }
        await kv.put("billing:generation-events:v1", JSON.stringify(trimmed));
    };
    return {
        async append(event) {
            const next = normalizeGenerationEvent(event);
            if (!next) return;
            // 同一进程内先排队。KV 仍是整份快照，两个页面同时写入时按事件 id 合并，
            // 不能让后写入的旧快照把刚记下的另一次生成盖掉。
            await enqueue(async () => {
                const events = await readEvents();
                if (events.some((item) => item.id === next.id)) return;
                events.push(next);
                await writeEvents(events);
                if (!kv) return;
                const saved = await readEvents();
                if (saved.some((item) => item.id === next.id)) return;
                const merged = [...saved];
                for (const item of events) {
                    if (!merged.some((existing) => existing.id === item.id)) merged.push(item);
                }
                merged.sort((a, b) => a.createdAt - b.createdAt);
                await writeEvents(merged);
            });
        },
        async list(userId) {
            const target = String(userId || "").trim();
            const events = await readEvents();
            return events.filter((item) => item.userId === target).slice(-200).reverse();
        },
    };
}

const BILLING_JOB_PREFIX = "billing:job:v1:";

function billingJobKey(jobId) {
    return `${BILLING_JOB_PREFIX}${String(jobId || "").trim()}`;
}

const KV_FRESH_READ = { cacheTtl: 30 };

function readKvJson(kv, key) {
    return kv.get(key, { type: "json", ...KV_FRESH_READ });
}

async function putKvValue(kv, key, value) {
    const serialized = typeof value === "string" ? value : JSON.stringify(value);
    // Cloudflare KV 同一个 key 大约一秒只能写一次。限流就退避重试，不把一次有效扣费判失败。
    const retryDelays = [1200, 2400, 4800];
    for (let attempt = 0; ; attempt += 1) {
        try {
            await kv.put(key, serialized);
            return;
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            const rateLimited = /(?:\b429\b|too many requests)/i.test(message);
            if (!rateLimited || attempt >= retryDelays.length) throw error;
            await new Promise((resolve) => setTimeout(resolve, retryDelays[attempt]));
        }
    }
}

export function createKvBillingStore(kv, key = "billing:v1") {
    const jobCache = new Map();
    const rememberJob = (job) => {
        if (job?.id) jobCache.set(job.id, job);
    };
    return {
        kv,
        async readActiveSession(userId) {
            if (!userId || !kv) return "";
            const active = await kv.get(`billing:active-session:v1:${userId}`, "json");
            return typeof active === "string" ? active : "";
        },
        async readSession(token) {
            if (!token || !kv) return null;
            const saved = await kv.get(`billing:session:v1:${token}`, "json");
            if (!saved?.user || Number(saved.expiresAt) <= Date.now()) return null;
            const active = await kv.get(`billing:active-session:v1:${saved.user.id}`, "json");
            if (typeof active === "string" && active !== token) return null;
            return { user: saved.user, expiresAt: Number(saved.expiresAt) };
        },
        async writeSession(token, session) {
            if (!token || !kv) return;
            const ttl = Math.max(60, Math.round((Number(session?.expiresAt) - Date.now()) / 1000));
            await kv.put(`billing:session:v1:${token}`, JSON.stringify(session), { expirationTtl: ttl });
            if (session?.user?.id) await kv.put(`billing:active-session:v1:${session.user.id}`, JSON.stringify(token), { expirationTtl: ttl });
        },
        async deleteSession(token) {
            if (!token || !kv || typeof kv.delete !== "function") return;
            await kv.delete(`billing:session:v1:${token}`);
        },
        async read() {
            if (!kv) return emptyBillingState();
            const raw = await readKvJson(kv, key);
            const state = normalizeState(raw);
            // 账本快照里的旧任务只作迁移来源。代理校验以单独保存的任务为准。
            for (const job of state.jobs) rememberJob(job);
            return state;
        },
        async write(state) {
            if (!kv) throw new Error("billing KV is not bound");
            const normalized = normalizeState(state);
            const jobs = normalized.jobs || [];
            await Promise.all(jobs.filter((job) => job?.id).map(async (job) => {
                rememberJob(job);
                await putKvValue(kv, billingJobKey(job.id), job);
            }));
            // 账户快照不再携带任务。任务已经按 id 单独存放，不能再被下一次整份保存冲掉。
            await putKvValue(kv, key, { ...normalized, jobs: [] });
        },
        async readJob(jobId) {
            const id = String(jobId || "").trim();
            if (!id) return null;
            if (!kv) return jobCache.get(id) || null;
            const saved = await kv.get(billingJobKey(id), "json");
            if (saved && typeof saved === "object") {
                rememberJob(saved);
                return saved;
            }
            return jobCache.get(id) || null;
        },
        async writeJob(job) {
            if (!job?.id) return;
            rememberJob(job);
            if (!kv) return;
            await putKvValue(kv, billingJobKey(job.id), job);
        },
        async commitAccount(previous, next) {
            if (!kv) return normalizeState(next);
            const before = new Map((previous?.users || []).map((user) => [user.id, roundCredits(user.credits)]));
            const deltas = (next?.users || [])
                .map((user) => ({ id: user.id, delta: roundCredits(roundCredits(user.credits) - (before.get(user.id) || 0)) }))
                .filter((item) => item.delta !== 0);
            const newEntries = (next?.ledger || []).filter((entry) => {
                const prior = roundCredits((previous?.users || []).find((user) => user.id === entry.userId)?.credits);
                const delta = deltas.find((item) => item.id === entry.userId);
                return delta && !((previous?.ledger || []).some((item) => item.id === entry.id)) && prior !== undefined;
            });
            let appliedCredits = new Map();
            for (let attempt = 0; attempt < 6; attempt += 1) {
                const current = normalizeState(await readKvJson(kv, key));
                const expected = new Map();
                for (const change of deltas) {
                    const live = current.users.find((item) => item.id === change.id);
                    if (!live) continue;
                    const nextCredits = roundCredits(roundCredits(live.credits) + change.delta);
                    if (nextCredits < 0) throw new Error("积分不足");
                    live.credits = nextCredits;
                    expected.set(change.id, nextCredits);
                }
                const seen = new Set(current.ledger.map((item) => item.id));
                const freshEntries = [];
                for (const entry of newEntries) {
                    if (!entry?.id || seen.has(entry.id)) continue;
                    const balance = expected.get(entry.userId);
                    const savedEntry = balance == null ? entry : { ...entry, balanceAfter: balance };
                    current.ledger.push(savedEntry);
                    seen.add(entry.id);
                    freshEntries.push(savedEntry);
                }
                if (current.ledger.length > LEDGER_LIMIT) current.ledger = current.ledger.slice(-LEDGER_LIMIT);
                // 每条流水独占一个键。整包快照被并发覆盖时，查看流水仍能按前缀找回。
                await Promise.all(freshEntries.map((entry) => kv.put(ledgerEntryKey(entry), JSON.stringify(entry), { expirationTtl: LEDGER_ENTRY_TTL_SECONDS })));
                await putKvValue(kv, key, { ...current, jobs: [] });
                const saved = normalizeState(await readKvJson(kv, key));
                const applied = [...expected.entries()].every(([id, credits]) => {
                    const live = saved.users.find((item) => item.id === id);
                    return live && roundCredits(live.credits) === credits;
                });
                if (applied) {
                    appliedCredits = expected;
                    const merged = { ...saved, jobs: [...jobCache.values()] };
                    return merged;
                }
            }
            if (appliedCredits.size) return normalizeState(await readKvJson(kv, key));
            throw new Error("积分账户正在同时变更，请重试");
        },
    };
}
