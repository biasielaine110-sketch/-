/**
 * MochiAni ⇄ 开源画布 本机桥
 *
 * 作用：把「画布里输入的一句指令」变成 MochiAni 里的一次视频生成，
 *      再把生成好的视频地址回传给画布落成视频节点。
 *
 * 为什么必须在本机跑：
 *   MochiAni MCP 是 stdio 进程，只能由本机 Node 拉起；画布是浏览器页面，够不着它。
 *
 * 两条生成链（按已连接页面的 siteKind 自动分流）：
 *   mochiani-canvas（无限画布）
 *     canvas_read → canvas_create_nodes
 *     → locate_node + model_controls(等面板挂上拿 configToken)
 *     → configure_model(模型/渠道/参数，每步重读 token)
 *     → upload_and_connect(参考图本机落盘后导入并连线)
 *     → set_prompt → generation_context(拿 contextToken / estimatedPoints)
 *     → generate_node → generation_operation → get_node
 *   carton-editor（漫剧编辑器）
 *     get_work_summary → create_shot → preflight_generation
 *     → generate_video → get_shot_media_versions
 *
 * 面板侧接口：
 *   GET  /api/models   真实模型目录（46 个模型 + 各自渠道/参数/媒体上限）
 *   POST /api/plan     {prompt, pageId, modelKey, channelId, params, images/videos/audios:[{dataUrl}|{url}]}
 *
 * 依赖：本机已安装 mochiani-mcp（npm -g），浏览器已登录 mochiani.com 且页面连上 MCP。
 * 启动：node tools/mochiani-bridge/server.mjs（或 start.bat）
 */

import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { AsyncLocalStorage } from "node:async_hooks";
import { pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";

const PORT = Number(process.env.MOCHIANI_BRIDGE_PORT || 17399);
const HOST = process.env.MOCHIANI_BRIDGE_HOST || "127.0.0.1";
/**
 * 远程访问令牌。默认空 = 只监听 127.0.0.1、不做鉴权（本机用最省事）。
 *
 * 要把画布装成「别的电脑也能用」的网站形态，就得把桥暴露到公网（Tailscale Funnel /
 * 反代 / 花生壳…）。那时**必须**设一个令牌，否则任何拿到地址的人都能花你的 MochiAni 灵点：
 *   画布节点里填 `https://你的域名/?token=xxxx`，浏览器会带上 `x-mochiani-token` 头。
 */
const TOKEN = String(process.env.MOCHIANI_BRIDGE_TOKEN || "").trim();

const MCP_ROOT =
    process.env.MOCHIANI_MCP_ROOT || path.join(process.env.APPDATA || "", "npm", "node_modules", "mochiani-mcp");
const MCP_DATA_FILE =
    process.env.MOCHIANI_MCP_DATA_FILE || path.join(process.env.LOCALAPPDATA || "", "MochiAni", "MCP", "config.json");
const MCP_URL = process.env.MOCHIANI_MCP_URL || "http://127.0.0.1:17321";
const NODE_EXE = process.env.MOCHIANI_NODE_EXE || process.execPath;

const POLL_MS = Number(process.env.MOCHIANI_POLL_MS || 15000);
/** 桥版本号：`/health` 与 `/api/bootstrap` 都读它，别再各写一遍字面量。 */
const BRIDGE_VERSION = "1.6.15";
const JOB_TIMEOUT_MS = Number(process.env.MOCHIANI_JOB_TIMEOUT_MS || 60 * 60 * 1000);
const PLAN_TTL_MS = 30 * 60 * 1000;

// ---------------------------------------------------------------- MCP client

const sdkDir = path.join(MCP_ROOT, "node_modules", "@modelcontextprotocol", "sdk", "dist", "esm", "client");
const { Client } = await import(pathToFileURL(path.join(sdkDir, "index.js")).href);
const { StdioClientTransport } = await import(pathToFileURL(path.join(sdkDir, "stdio.js")).href);

let client = null;
let connecting = null;
const mcpState = { connected: false, lastError: "", lastCheckAt: 0, toolCalls: 0 };

function resetClient(reason) {
    mcpState.connected = false;
    mcpState.lastError = reason || "";
    client = null;
}

async function ensureClient() {
    if (client) return client;
    if (connecting) return connecting;
    connecting = (async () => {
        const transport = new StdioClientTransport({
            command: NODE_EXE,
            args: [path.join(MCP_ROOT, "dist", "stdio-proxy", "index.js")],
            env: {
                ...process.env,
                MOCHIANI_MCP_URL: MCP_URL,
                MOCHIANI_MCP_PORT: new URL(MCP_URL).port || "17321",
                MOCHIANI_MCP_DATA_FILE: MCP_DATA_FILE,
                MOCHIANI_MCP_USE_STORED_TOKEN: "1",
            },
            stderr: "pipe",
        });
        const next = new Client({ name: "atelier-mochiani-bridge", version: "1.2.0" });
        next.onclose = () => resetClient("MCP 连接已断开");
        await next.connect(transport);
        client = next;
        mcpState.connected = true;
        mcpState.lastError = "";
        return next;
    })();
    try {
        return await connecting;
    } catch (error) {
        resetClient(error?.message || String(error));
        throw error;
    } finally {
        connecting = null;
    }
}

function contentText(res) {
    return (res?.content || [])
        .filter((item) => item && item.type === "text")
        .map((item) => item.text)
        .join("\n")
        .trim();
}

function tryJson(text) {
    if (!text) return null;
    try {
        return JSON.parse(text);
    } catch {
        return null;
    }
}

class BridgeError extends Error {
    constructor(message, code, payload) {
        super(message);
        this.name = "BridgeError";
        this.code = code || "BRIDGE_ERROR";
        this.payload = payload ?? null;
    }
}

function isTransportError(error) {
    const text = String(error?.message || error || "");
    return /transport|not connected|EPIPE|ECONNRESET|closed|Connection closed|write after end/i.test(text);
}

async function invoke(instance, name, args) {
    const res = await instance.callTool({ name, arguments: args || {} });
    mcpState.toolCalls += 1;
    mcpState.lastCheckAt = Date.now();
    const text = contentText(res);
    const parsed = tryJson(text);
    if (res?.isError) {
        throw new BridgeError(parsed?.message || text || `${name} 调用失败`, parsed?.code || "MCP_TOOL_ERROR", parsed ?? { raw: text });
    }
    return parsed ?? { raw: text };
}

/**
 * 一次 plan/confirm 的耗时统计作用域。
 *
 * 用 AsyncLocalStorage 而不是模块级变量：同一个桥经常被两个画布页面同时打，
 * 全局计数器会把两次的耗时混在一起，看日志就分不清「谁慢」。
 */
const jobScope = new AsyncLocalStorage();

async function callToolRaw(name, args, options = {}) {
    const instance = await ensureClient();
    try {
        return await invoke(instance, name, args);
    } catch (error) {
        if (error instanceof BridgeError) throw error;
        if (options.retry !== false && isTransportError(error)) {
            resetClient(error?.message || String(error));
            const retried = await ensureClient();
            return await invoke(retried, name, args);
        }
        throw error;
    }
}

/** `callTool` 外面套一层计时：哪个工具吃掉了时间，日志里直接看得到。 */
async function callTool(name, args, options = {}) {
    const startedAt = Date.now();
    try {
        return await callToolRaw(name, args, options);
    } finally {
        const job = jobScope.getStore();
        if (job) {
            const timing = (job.timing ||= {});
            const bucket = timing[name] || { ms: 0, n: 0 };
            bucket.ms += Date.now() - startedAt;
            bucket.n += 1;
            timing[name] = bucket;
        }
    }
}

/**
 * 拿**未经解析的原始 content 块**（text + image + …）。
 *
 * 为什么要单独开这个：`invoke()` 只把 text 块拼成字符串、再试 JSON，**image 块直接丢**。
 * 而 MochiAni 的 `get_asset_images` / `get_storyboard_images` 正是「直接返回给视觉模型看」的
 * —— 图就以 `{type:"image", mimeType, data(base64)}` 块回来。要走 `/api/asset-image` 把图落到
 * 我们画布，必须保留这些块。
 */
async function callToolContent(name, args, options = {}) {
    const instance = await ensureClient();
    const res = await instance.callTool({ name, arguments: args || {} });
    mcpState.toolCalls += 1;
    mcpState.lastCheckAt = Date.now();
    if (res?.isError) {
        const text = contentText(res);
        const parsed = tryJson(text);
        throw new BridgeError(parsed?.message || text || `${name} 调用失败`, parsed?.code || "MCP_TOOL_ERROR", parsed ?? { raw: text });
    }
    return res;
}

// ------------------------------------------------------------- value probing

function walk(root, visit, limit = 20000) {
    const stack = [[root, ""]];
    let seen = 0;
    while (stack.length && seen < limit) {
        const [value, key] = stack.pop();
        seen += 1;
        visit(value, key);
        if (value && typeof value === "object") {
            for (const [childKey, child] of Object.entries(value)) stack.push([child, childKey]);
        }
    }
}

function firstString(root, patterns) {
    let found = "";
    walk(root, (value, key) => {
        if (found) return;
        if (typeof value !== "string" && typeof value !== "number") return;
        const text = String(value).trim();
        if (!text) return;
        if (patterns.some((re) => re.test(key))) found = text;
    });
    return found;
}

function collectStrings(root, test) {
    const out = [];
    walk(root, (value) => {
        if (typeof value !== "string") return;
        if (test(value)) out.push(value);
    });
    return [...new Set(out)];
}

function findVideoUrl(root) {
    const candidates = [];
    walk(root, (value, key) => {
        if (typeof value !== "string") return;
        if (!/^https?:\/\//i.test(value)) return;
        const looksFile = /\.(mp4|mov|webm|m3u8)(\?|#|$)/i.test(value);
        const keySaysVideo = /video|mp4|play_?url|main_?url|media_?url|remote/i.test(key);
        if (looksFile) candidates.unshift(value);
        else if (keySaysVideo) candidates.push(value);
    });
    return candidates[0] || "";
}

const RE_PROJECT_ID = [/^project_?id$/i, /^projectid$/i];
const RE_PROJECT_NAME = [/^project_?name$/i, /^project_?title$/i];
const RE_WORK_ID = [/^work_?id$/i, /^workid$/i];
const RE_WORK_NAME = [/^work_?name$/i, /^work_?title$/i];

/**
 * 作品身份（carton 专用）。
 *
 * ⚠️ `mochiani_get_work_summary` 现在回的是**嵌套**结构：
 * `{ product, pageId, project: { id, title }, work: { id, title, revision }, ... }`。
 * 键名是光秃秃的 `id` / `title`，不带 `project` / `work` 前缀 —— 所以原来那套
 * 「按键名正则全树找 projectId / workId」**永远命中不了**，于是 workId 空 →
 * 前端报「页面连上了，但读不到作品 ID」→ `/api/params` 409、`/api/plan` 502 全军覆没。
 * 这里先按嵌套结构直取，取不到再退回键名正则（兼容老的扁平返回）。
 */
function readWorkIdentity(summary) {
    const pick = (value) => (typeof value === "string" || typeof value === "number" ? String(value).trim() : "");
    const projectId = pick(summary?.project?.id) || firstString(summary, RE_PROJECT_ID);
    const workId = pick(summary?.work?.id) || firstString(summary, RE_WORK_ID);
    return {
        projectId,
        workId,
        projectName: pick(summary?.project?.title) || firstString(summary, RE_PROJECT_NAME) || projectId,
        workName: pick(summary?.work?.title) || firstString(summary, RE_WORK_NAME) || workId,
    };
}

// ------------------------------------------------------------- page discovery

/**
 * 已连接页面。MochiAni 有三种 siteKind：
 *   mochiani-client（首页，不能生成）
 *   mochiani-canvas（无限画布，走 canvas_* 工具）
 *   carton-editor（漫剧编辑器，走 shot/video 工具）
 *
 * ⚠️ `operations.canGenerate` 只在 carton-editor 上有意义，画布页面恒为 false，
 * 所以不能拿它当唯一判据（曾经因此把「无限画布」误判成不可生成）。
 */
async function listPages() {
    const data = await callTool("mochiani_list_open_pages", {});
    return Array.isArray(data?.pages) ? data.pages : [];
}

function pageKind(page) {
    const kind = String(page?.siteKind || "");
    if (kind === "mochiani-canvas") return "canvas";
    if (kind === "carton-editor") return "carton";
    if (kind === "mochiani-client") return "client";
    return "unknown";
}

function describePage(page) {
    return {
        pageId: page?.pageId || "",
        origin: page?.origin || "",
        siteKind: page?.siteKind || "",
        siteName: page?.siteName || "",
        active: Boolean(page?.active),
        kind: pageKind(page),
        canGenerate: pageKind(page) !== "client" && pageKind(page) !== "unknown",
        workId: firstString(page?.work, RE_WORK_ID),
    };
}

async function readTargetContext(preferredPageId) {
    const pages = await listPages();
    const usable = pages.filter((page) => ["canvas", "carton"].includes(pageKind(page)));
    const pool = usable.length ? usable : pages;
    let page = null;
    if (preferredPageId) page = pool.find((item) => item.pageId === preferredPageId) || null;
    if (!page) page = pool.find((item) => item.active) || pool[0] || null;

    if (!page) {
        throw new BridgeError("MochiAni 一个页面都没连上。请先在浏览器打开 mochiani.com 并保持 MCP 连接。", "NO_MOCHIANI_PAGE", {
            pages: [],
        });
    }
    const kind = pageKind(page);
    if (kind === "client" || kind === "unknown") {
        throw new BridgeError(
            `只看到「${page.siteName || page.siteKind}」，它不能生成。请在 MochiAni 里打开一个作品（无限画布 / 漫剧编辑器）再来。`,
            "MOCHIANI_NO_WORK_PAGE",
            { pages: pages.map(describePage) },
        );
    }
    return { page, pages: pages.map(describePage), kind, pageId: page.pageId, origin: page.origin };
}

// ------------------------------------------------------------ canvas session

async function canvasRead(pageId, origin) {
    return callTool("mochiani_canvas_read", { pageId, origin });
}

/**
 * 画布节点的矩形。
 *
 * ⚠️ `x/y` 是**左上角**，不是中心 —— 用 `x + width / 2` 当右边界会算少半个宽度，
 * 宽节点（>720px）直接叠到右边那个身上。实测 MochiAni 原生 grid 排出来是
 * `-1723` 与 `-1295`（宽 380 / 542）：左边缘语义下正好留 48px 缝，中心语义会重叠 33px。
 */
const NODE_FALLBACK_W = 520;
const NODE_FALLBACK_H = 300;

/**
 * 把任意种子串算成**确定性 UUID**（v5 形状）。
 *
 * ⚠️ MochiAni 所有写工具的 `idempotencyKey` schema 都是 `"format": "uuid"`，
 * 传业务串（`atelier-plan-xxx`）会被 MCP 直接挡掉：
 * `MCP error -32602: Input validation error: Invalid arguments for tool …: Invalid uuid at idempotencyKey`。
 * 但我们又需要「同一件事重试/重算都落到同一个 key」—— 所以不能直接 `randomUUID()`，
 * 得从 `jobId + 用途` 这种种子**算**出来。用 sha256 取 32 个十六进制，再按 RFC 4122 摆成
 * `8-4-4-4-12`，第 13 位写版本号 5、第 17 位写 variant 位。
 */
function stableUuid(seed) {
    const hex = createHash("sha256").update(String(seed)).digest("hex");
    const variant = ((Number.parseInt(hex[16], 16) & 0x3) | 0x8).toString(16);
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

function nodeRect(node) {
    const x = Number(node?.x || 0);
    const y = Number(node?.y || 0);
    const w = Number(node?.width) || NODE_FALLBACK_W;
    const h = Number(node?.height) || NODE_FALLBACK_H;
    return { id: String(node?.id || ""), kind: String(node?.kind || ""), x, y, w, h, right: x + w, bottom: y + h };
}

/** 两个矩形是不是挨着了（gap 是要求的最小间距）。 */
function rectsOverlap(a, b, gap = 24) {
    return a.x < b.right + gap && b.x < a.right + gap && a.y < b.bottom + gap && b.y < a.bottom + gap;
}

/** 新节点的落点：放在现有节点右侧，避免叠在一起。 */
function nextNodePosition(read) {
    const nodes = (Array.isArray(read?.nodes) ? read.nodes : []).map(nodeRect);
    if (!nodes.length) return { x: 0, y: 0 };
    const right = Math.max(...nodes.map((node) => node.right));
    const avgY = Math.round(nodes.reduce((sum, node) => sum + node.y, 0) / nodes.length);
    return { x: Math.round(right + 360), y: avgY };
}

function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * 限并发地跑一批异步任务，**结果按原顺序返回**。
 *
 * 发送链里最贵的两块都是纯 IO 且彼此独立：把参考图/视频/音频从公网地址下载落盘、
 * 逐条新建素材、逐条写配音。以前全是 `for + await` 串行，N 张图就是 N 份等待时间。
 * 这里统一用 4~6 的并发（MochiAni 侧是浏览器页面，并发太高反而会被它排队挡回来）。
 *
 * `worker` 抛错不影响其它项：错误按位塞进结果数组，由调用方决定记 warning 还是放弃。
 */
async function mapLimit(items, limit, worker) {
    const list = Array.isArray(items) ? items : [];
    const out = new Array(list.length);
    let cursor = 0;
    const width = Math.max(1, Math.min(Number(limit) || 1, list.length || 1));
    const runners = Array.from({ length: width }, async () => {
        while (cursor < list.length) {
            const index = cursor;
            cursor += 1;
            try {
                out[index] = { ok: true, value: await worker(list[index], index) };
            } catch (error) {
                out[index] = { ok: false, error };
            }
        }
    });
    await Promise.all(runners);
    return out;
}

// ----------------------------------------------------- 画布写操作：等空闲 + 重试

/**
 * 等 MochiAni 页面「闲下来」再动手。
 *
 * 页面把每次画布改动都排进自己的队列：先本地生效、再异步落库，落库本身还会再抬一次
 * revision。所以连着发第二个写操作时，页面经常还在处理前一个，这时它**直接拒绝**，
 * 而且吐回来的是没填模板的 `画布操作未执行：{reason}`（页面侧 bug，看不出真实原因）。
 *
 * 实测（2026-11-10，Wan3.0 全能参考）：新建视频节点后连传 3 张参考图，
 * 前两张必成、第三张必挂；每张之前先等 revision 稳定，三张全过。
 *
 * 判据用「连续两次读到同一个 revision」，比 sleep 固定时长可靠：一张 7MB 图和一张
 * 50KB 图的落库耗时差一个数量级，写死等待要么白等要么还是抢跑。
 *
 * ⚠️ 间隔与命中数直接决定「发送到画布」的总耗时（一次发送有十几处写）：
 *    原来是 700ms × 2 = 每次写至少白等 1.4s，十几处就是十几秒（用户反馈「有点慢」）。
 *    现在 250ms × 1：仍然要读到**两次**相同的 revision（第一次只记 last，第二次才命中），
 *    所以「写完之后页面异步落库再抬一次 revision」那段照样会被等到，只是不用多等 700ms。
 *    别再调回 700 —— 那不是安全边际，是纯浪费。
 */
const CANVAS_IDLE_POLL_MS = 250;
const CANVAS_IDLE_STABLE_HITS = 1;

async function waitCanvasIdle(pageId, origin, { stableFor = CANVAS_IDLE_STABLE_HITS, timeoutMs = 20000 } = {}) {
    const deadline = Date.now() + timeoutMs;
    let last = "";
    let hits = 0;
    while (Date.now() < deadline) {
        let revision = "";
        try {
            revision = String((await canvasRead(pageId, origin))?.revision || "");
        } catch {
            revision = "";
        }
        if (revision && revision === last) {
            hits += 1;
            if (hits >= stableFor) return revision;
        } else {
            hits = 0;
            last = revision;
        }
        await sleep(CANVAS_IDLE_POLL_MS);
    }
    return last;
}

/** 页面自己弹回来、等一会儿重发就能过的那些错误。 */
function isCanvasBusyError(error) {
    const text = String(error?.message || error || "");
    if (String(error?.code || "") === "CANVAS_REVISION_CONFLICT") return true;
    return /CANVAS_REVISION_CONFLICT|画布操作未执行/.test(text);
}

/**
 * 幂等冲突：**同一个 `idempotencyKey` 换了参数再发**，页面认定「这条记录和这次的不一致」直接拒。
 *
 * 🔴 这是重试逻辑自己挖的坑（2026-11-11 实测）：第一次被「画布操作未执行」挡掉后，重试会
 * 重新读 revision（`expectedRevision` 必然变了），而 key 没变 —— 页面一比对参数不同，回
 * `CANVAS_IDEMPOTENCY_CONFLICT`，于是这一次写**永远失败**。
 * 现象就是「连了 2 张图只过去 1 张」，而且和图片是否相同无关（用户以为是图片重复导致的）。
 * 处理：这份错误码本身说明上一次没落地，换一个新 key 重发是安全的。
 */
function isIdempotencyConflict(error) {
    const text = `${error?.code || ""} ${error?.message || error || ""}`;
    return /CANVAS_IDEMPOTENCY_CONFLICT|IDEMPOTENCY_CONFLICT/i.test(text);
}

/** 把页面那种没填占位符的报错翻译成人话。 */
function describeCanvasError(error) {
    const text = String(error?.message || error || "").trim();
    if (!text) return "未知错误";
    if (/画布操作未执行/.test(text)) {
        return "页面拒绝了这次操作（MochiAni 只回了「画布操作未执行」，没给原因，多半是它自己的队列还没处理完）";
    }
    return text;
}

/**
 * 画布写操作的唯一入口：先等页面空闲 → 现读 revision → 发；被挡就退避重试。
 *
 * ⚠️ 正常重试沿用**同一个** idempotencyKey：万一上一次其实已经落地，页面会按 key 去重，
 *    不会在画布上多出一份。
 * ⚠️ 但 key 不变 + `expectedRevision` 变了 = 页面判「参数不一致」→ `CANVAS_IDEMPOTENCY_CONFLICT`
 *    （见 `isIdempotencyConflict()`）。所以一撞到这个码就换个新 key 重发；这个码本身已经说明
 *    上一次没落地，换 key 不会重复建节点。
 * ⚠️ expectedRevision 一律用**现读的**，不信调用方传进来的旧值。
 */
async function canvasWrite(pageId, origin, toolName, args, { attempts = 4, job = null, label = "" } = {}) {
    let idempotencyKey = args?.idempotencyKey || randomUUID();
    const { idempotencyKey: _ignored, ...base } = args || {};
    let lastError = null;
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
        // 重试时多要一个节拍的空闲：被挡多半是页面还在异步落库，抢同样的时机只会再被挡一次
        const revision = await waitCanvasIdle(pageId, origin, attempt > 1 ? { stableFor: 2 } : {});
        try {
            return await callTool(toolName, { pageId, origin, ...base, idempotencyKey, expectedRevision: revision });
        } catch (error) {
            lastError = error;
            if (isIdempotencyConflict(error) && attempt < attempts) {
                if (job) pushLog(job, `${label || toolName}：幂等冲突（上一次没落地），换 key 重发`);
                idempotencyKey = randomUUID();
                continue;
            }
            if (!isCanvasBusyError(error) || attempt >= attempts) break;
            if (job) pushLog(job, `${label || toolName}：页面还在忙，第 ${attempt} 次被挡，等一会儿重发`);
            await sleep(600 * attempt);
        }
    }
    throw lastError;
}

/** 画布里第一个视频节点（模型目录要靠它读，model_options 必须给 nodeId）。 */
function pickVideoNode(read) {
    const nodes = Array.isArray(read?.nodes) ? read.nodes : [];
    return nodes.find((node) => String(node?.kind || "") === "video") || null;
}

/**
 * 从 create_nodes / upload_and_connect 的回执里挑新节点 id。
 * 不同工具用不同键名（affectedIds / createdNodeIds / nodeIds），别只认一个。
 */
function pickNodeId(payload) {
    for (const key of ["affectedIds", "createdNodeIds", "nodeIds", "createdNodeId", "nodeId"]) {
        const value = payload?.[key];
        if (Array.isArray(value) && value.length && typeof value[0] === "string" && value[0]) return value[0];
        if (typeof value === "string" && value) return value;
    }
    const guessed = collectStrings(
        payload,
        (value) => /^(video|image|media|audio|text|music)-[A-Za-z0-9_-]{3,}$/.test(value),
    );
    return guessed[0] || "";
}

/**
 * 等视频节点的生成面板真挂上，拿到 configToken。
 *
 * locate_node 只是把视图挪过去；面板挂没挂上只能看 model_controls.panelMounted。
 * panelMounted=false 时 configure_model 无从下手（它要 expectedConfig），所以这里必须轮询。
 */
async function waitPanelControls(pageId, origin, nodeId, timeoutMs = 25000, options = {}) {
    const deadline = Date.now() + timeoutMs;
    let located = options.locate === false;
    let last = null;
    while (Date.now() < deadline) {
        if (!located) {
            located = true;
            // 定位会偶发超时（页面被浏览器节流），但它通常是「慢」而不是「失败」，忽略即可。
            await callTool("mochiani_canvas_locate_node", { pageId, origin, nodeId }).catch(() => null);
        }
        last = await callTool("mochiani_canvas_model_controls", { pageId, origin, nodeId }).catch((error) => ({
            error: error?.message || String(error),
        }));
        if (last?.panelMounted && last?.configToken) return last;
        // 轮询间隔别太大：面板通常 200~600ms 就挂好了，900ms 的间隔等于白等半秒多。
        await sleep(350);
    }
    throw new BridgeError(
        "MochiAni 那个视频节点的生成面板没打开，读不到配置令牌。去 MochiAni 画布点一下该视频节点，再重试。",
        "PANEL_NOT_MOUNTED",
        last,
    );
}

/**
 * 按用户选的「模型 / 渠道 / 参数」改节点配置。
 *
 * 顺序不能乱：
 *   1. 先换模型 —— 换模型会把渠道重置成该模型的默认渠道；
 *   2. 再换渠道；
 *   3. 最后逐个改参数（模型不同，参数键也不同）。
 * 每步都会让 configToken 失效，所以每步之后都要重读 model_controls 拿新 token。
 */
async function applyModelConfig(job, pageId, origin, nodeId, controls) {
    let current = controls;
    let token = String(controls?.configToken || "");
    if (!token) throw new BridgeError("没读到配置令牌，无法切换模型", "NO_CONFIG_TOKEN", controls);

    // ⚠️ step 必须定义在「切模式」之前：v1 把它写在后面，切模式那句会踩 TDZ
    //    （Cannot access 'step' before initialization），只要用户选了生成模式就整单失败。
    const step = async (payload, label) => {
        await canvasWrite(
            pageId,
            origin,
            "mochiani_canvas_configure_model",
            {
                nodeId,
                expectedConfig: token,
                ...payload,
            },
            { job, label },
        );
        // 改完一步只是让面板重算配置，不需要再 locate 一次（那是纯浪费的一次往返）
        current = await waitPanelControls(pageId, origin, nodeId, 15000, { locate: false });
        token = String(current.configToken || "");
        pushLog(job, label);
    };

    // 0) 先切「生成模式」（视频分类）—— 换模式会把模型/参数整套换掉，
    //    所以必须在换模型之前做，否则刚切好的模型会被模式切换重置。
    const wantedCategory = job.videoCategory;
    const categories = Array.isArray(current.videoCategories) ? current.videoCategories : [];
    if (wantedCategory != null) {
        const hit = categories.find((item) => Number(item.key) === Number(wantedCategory));
        const activeKey = current.activeVideoCategory == null ? null : Number(current.activeVideoCategory);
        if (categories.length && !hit) {
            job.warnings.push(`MochiAni 当前没有「${VIDEO_CATEGORY_LABEL[wantedCategory] || wantedCategory}」这个生成模式，沿用节点现在的模式`);
        } else if (hit && hit.compatible === false) {
            job.warnings.push(`「${hit.label}」在这个节点上不可用（${hit.reason || "当前渠道不支持"}），没有切换`);
        } else if (activeKey !== Number(wantedCategory)) {
            // 面板没回读分类时（页面在后台）categories 是空的，这时也照切 ——
            // 失败只记 warning，别把整单带崩；真正生效与否看页面。
            try {
                await step({ action: "video_category", value: String(wantedCategory) }, `生成模式切到 ${hit?.label || VIDEO_CATEGORY_LABEL[wantedCategory] || wantedCategory}`);
            } catch (error) {
                job.warnings.push(`生成模式没切成功（${error?.message || error}），沿用页面当前模式`);
            }
        }
    }

    if (job.modelKey && job.modelKey !== String(current.modelKey || "")) {
        await step({ action: "model", value: job.modelKey }, `模型切到 ${job.modelKey}`);
    }
    if (job.channelId && job.channelId !== String(current.channelId || "")) {
        await step({ action: "channel", value: job.channelId }, `渠道切到 ${job.channelId}`);
    }
    for (const [key, value] of Object.entries(job.params || {})) {
        if (value == null || value === "") continue;
        if (String(current.configParams?.[key] ?? "") === String(value)) continue;
        await step({ action: "parameter", parameter: key, value: String(value) }, `参数 ${key}=${value}`);
    }
    return current;
}

const MEDIA_EXT = {
    "image/png": ".png",
    "image/jpeg": ".jpg",
    "image/jpg": ".jpg",
    "image/webp": ".webp",
    "image/gif": ".gif",
    "video/mp4": ".mp4",
    "video/quicktime": ".mov",
    "video/webm": ".webm",
    "audio/mpeg": ".mp3",
    "audio/mp3": ".mp3",
    "audio/wav": ".wav",
    "audio/x-wav": ".wav",
    "audio/aac": ".aac",
    "audio/mp4": ".m4a",
    "audio/x-m4a": ".m4a",
    "audio/ogg": ".ogg",
};

/** 拿不到 content-type 时的兜底后缀 —— 按素材类型给原生端口最认的那个。 */
const KIND_FALLBACK_EXT = { image: ".png", video: ".mp4", audio: ".mp3" };

/** 日志/告警里的人话名字。 */
const KIND_LABEL = { image: "参考图", video: "参考视频", audio: "参考音频" };

function mediaExt(mime, kind) {
    return MEDIA_EXT[String(mime || "").toLowerCase()] || KIND_FALLBACK_EXT[kind] || ".bin";
}

/** 浏览器只能给到 base64（或给一个我们够得着的 URL），MochiAni 的导入工具只认本机绝对路径 —— 所以先落盘。 */
function decodeDataUrl(dataUrl, kind = "image") {
    const match = /^data:([^;,]+)?(;base64)?,([\s\S]*)$/.exec(String(dataUrl || ""));
    if (!match) return null;
    const mime = (match[1] || "").toLowerCase() || (kind === "video" ? "video/mp4" : kind === "audio" ? "audio/mpeg" : "image/png");
    const buffer = match[2] ? Buffer.from(match[3], "base64") : Buffer.from(decodeURIComponent(match[3]), "utf8");
    if (!buffer.length) return null;
    return { mime, buffer, ext: mediaExt(mime, kind) };
}

/** 一条参考素材落成临时文件：优先 `dataUrl`（浏览器直传），没有就下载 `url`。 */
async function materializeReference(item, kind, timeoutMs = 180000) {
    const record = typeof item === "string" ? { dataUrl: item } : item || {};
    const dataUrl = String(record.dataUrl || "");
    if (dataUrl.startsWith("data:")) return decodeDataUrl(dataUrl, kind);
    const url = String(record.url || "").trim();
    if (!/^https?:\/\//i.test(url)) return null;
    const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), redirect: "follow" });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const buffer = Buffer.from(await response.arrayBuffer());
    if (!buffer.length) return null;
    const mime = String(response.headers.get("content-type") || "").split(";")[0].trim();
    return { mime, buffer, ext: mediaExt(mime, kind) };
}

/** 等素材上传真的完成（节点建出来 ≠ 图已经在 MochiAni 侧可用）。 */
async function waitNodeMedia(pageId, origin, nodeId, timeoutMs = 20000) {
    const deadline = Date.now() + timeoutMs;
    let last = null;
    while (Date.now() < deadline) {
        last = await callTool("mochiani_canvas_get_node", { pageId, origin, nodeId }).catch(() => null);
        const media = last?.media || {};
        if (media.uploadConfirmed === true || media.remoteUrlsPresent === true) return true;
        if (media.uploadError) return false;
        await sleep(450);
    }
    return false;
}

/**
 * 参考素材：落盘 → upload_and_connect（导入 + 按原生端口规则连线一步到位）。
 *
 * 图 / 视频 / 音频走同一条路，只有 `mediaType` 不同 —— MCP 那边
 * `mochiani_canvas_upload_and_connect` 支持三种，端口不兼容时它会拒。
 *
 * ⚠️ 只剩「必须串行」的那一段留在这里：写画布要吃 revision，并发会互相踩掉。
 *    下载（纯网络）挪去 `prepareReferenceFiles()` 并发取；上传确认（只读）挪去
 *    `confirmReferenceUploads()` 并发核 —— 以前这两件都在循环里 `await`，
 *    9 张图 = 9 份下载 + 9 份 1.2s 轮询，光这两项就白等二十秒。
 */
async function importReferenceMedia(job, pageId, origin, nodeId, kind, files) {
    const list = Array.isArray(job[`${kind}s`]) ? job[`${kind}s`] : [];
    const connected = [];
    if (!list.length) return connected;
    const label = KIND_LABEL[kind] || "参考素材";

    for (let index = 0; index < list.length; index += 1) {
        const file = files?.[index];
        // 取不回来的那些在 prepare 阶段已经记过日志和 warning，这里跳过就好
        if (!file) continue;
        // 一张图挂不上不该把整单带崩：重试过还是不行就记 warning、继续下一张，
        // 让预检能走完（用户看得到具体缺哪张，而不是一个没头的 502）。
        let receipt = null;
        try {
            receipt = await canvasWrite(
                pageId,
                origin,
                "mochiani_canvas_upload_and_connect",
                { localPath: file, mediaType: kind, targetNodeId: nodeId },
                { job, label: `${label} ${index + 1}` },
            );
        } catch (error) {
            pushLog(job, `${label} ${index + 1} 没能连上：${describeCanvasError(error)}`);
            job.warnings.push(`${label} ${index + 1} 没能连上（${error?.code || "未知错误"}）`);
            continue;
        }
        const mediaNodeId = pickNodeId(receipt);
        if (!mediaNodeId) {
            pushLog(job, `${label} ${index + 1} 没读到节点 ID，可能没导进去`);
            job.warnings.push(`${label} ${index + 1} 导入回执里没有节点 ID`);
            continue;
        }
        if (receipt?.connectionVerified === false) {
            pushLog(job, `${label} ${index + 1} 已导入，但连线未确认（端口可能不兼容）`);
            job.warnings.push(`${label} ${index + 1} 连线未确认`);
        } else {
            pushLog(job, `${label} ${index + 1} 已导入并连上视频节点`);
        }
        connected.push({ nodeId: mediaNodeId, label: `${label} ${index + 1}`, kind, index, title: "" });
    }
    // 标题是「把 @图片N 换成 MochiAni 引用名」要用的，必须读回来。但它是纯读、彼此独立，
    // 并发送一遍就好 —— 别在串行的上传循环里一张张等（5 张图 = 5 个多余往返）。
    const titles = await mapLimit(connected, 6, (item) => readNodeTitle(pageId, origin, item.nodeId));
    titles.forEach((result, position) => {
        if (result.ok) connected[position].title = result.value || "";
    });
    return connected;
}

/**
 * 读一个节点在 MochiAni 里的**标题**。
 *
 * 为什么要它：MochiAni 把我们上传的图命名成 `mj_<id>-image-N`，提示词里能锁定的就是这个名字
 * （结构化引用渲染出来也是 `@这个名字`）。所以我们上传完必须把它读回来，才能把 `@图片N` 换过去。
 * 读不到就返回空串 —— 调用方会退化成「这条编号没有对应素材」的告警，而不是瞎猜一个名字。
 */
async function readNodeTitle(pageId, origin, nodeId) {
    try {
        const node = await callTool("mochiani_canvas_get_node", { pageId, origin, nodeId });
        const record = node?.node || node;
        const title = record?.title ?? record?.name ?? record?.media?.name ?? "";
        return typeof title === "string" ? title.trim() : "";
    } catch {
        return "";
    }
}

/** 参考素材的下载并发数：MochiAni 侧是浏览器页面，太高会被它排队挡回来，4 比较稳。 */
const REFERENCE_FETCH_CONCURRENCY = 4;

/**
 * 把这一批参考素材**并发**取回本机临时文件，返回与 `job[`${kind}s`]` 等长的数组（取不到的是 null）。
 *
 * 下载占总耗时的比例很高（图床/R2 的公网地址，一张几 MB），而它们彼此完全独立。
 * 串行 9 张 ≈ 9 × RTT；并发 4 ≈ 3 轮。
 */
async function prepareReferenceFiles(job, kinds) {
    const dir = path.join(os.tmpdir(), "mochiani-bridge-refs");
    fs.mkdirSync(dir, { recursive: true });
    const prepared = {};
    for (const kind of kinds) {
        const list = Array.isArray(job[`${kind}s`]) ? job[`${kind}s`] : [];
        if (!list.length) {
            prepared[kind] = [];
            continue;
        }
        const label = KIND_LABEL[kind] || "参考素材";
        const results = await mapLimit(list, REFERENCE_FETCH_CONCURRENCY, async (item, index) => {
            const decoded = await materializeReference(item, kind);
            if (!decoded) {
                pushLog(job, `${label} ${index + 1} 既不是可导入的文件、也不是能下载的地址，跳过`);
                job.warnings.push(`${label} ${index + 1} 无法读取`);
                return null;
            }
            const file = path.join(dir, `${job.id}-${kind}-${index + 1}${decoded.ext}`);
            await fs.promises.writeFile(file, decoded.buffer);
            return file;
        });
        results.forEach((result, index) => {
            if (result.ok) return;
            pushLog(job, `${label} ${index + 1} 取不回来：${result.error?.message || result.error}`);
            job.warnings.push(`${label} ${index + 1} 下载失败`);
        });
        prepared[kind] = results.map((result) => (result.ok ? result.value : null));
    }
    return prepared;
}

/**
 * 一次性并发核「参考素材上传完没有」。
 *
 * `canvas_get_node` 是纯读，互不影响；串行时每张至少 1.2s 轮询，并发后总耗时 ≈ 最慢那张。
 */
async function confirmReferenceUploads(job, pageId, origin, items) {
    const list = (Array.isArray(items) ? items : []).filter((item) => item?.nodeId);
    if (!list.length) return;
    const results = await mapLimit(list, 6, (item) => waitNodeMedia(pageId, origin, item.nodeId));
    results.forEach((result, index) => {
        const ok = result.ok && result.value === true;
        if (ok) return;
        const label = list[index]?.label || "参考素材";
        pushLog(job, `${label} 上传还没确认，别急着下单`);
        job.warnings.push(`${label} 上传未确认`);
    });
}

/**
 * 发送完之后，把 MochiAni 自己那张画布排一下。
 *
 * 参考素材是 `upload_and_connect` 一张张塞进去的，MochiAni 会把新节点就近丢在视频节点旁边，
 * 一连 9 张就叠成一坨（用户反馈「全都叠在一起了」）。
 *
 * 参考节点走**原生** `canvas_layout`（grid）：它自己知道自己的尺寸，比自己算网格稳。
 * 但原生 grid **只认这一批节点**，完全不管画布上已有的东西 —— 多发送几次，新一批参考图
 * 就会整整齐齐地叠在上一批身上（用户反馈「又形成了叠压」）。所以排完还要过一遍
 * `resolveCanvasOverlaps()`：真叠了就整批挪开。
 *
 * 排布是顺手的事，**失败只记 warning**，绝不能把预检带崩。
 */
async function arrangeCanvasNodes(job, pageId, origin, videoNodeId, refIds) {
    const ids = (Array.isArray(refIds) ? refIds : []).filter((id) => typeof id === "string" && id && id !== videoNodeId);
    if (!ids.length) return;
    try {
        if (ids.length > 1) {
            const columns = Math.min(4, Math.max(2, Math.ceil(Math.sqrt(ids.length))));
            await canvasWrite(
                pageId,
                origin,
                "mochiani_canvas_layout",
                { nodeIds: ids, mode: "grid", columns },
                { job, label: "参考节点排版" },
            );
            pushLog(job, `${ids.length} 个参考节点已排成 ${columns} 列网格`);
        }
        const after = await canvasRead(pageId, origin);
        const nodes = (Array.isArray(after?.nodes) ? after.nodes : []).map(nodeRect);
        const refs = nodes.filter((node) => ids.includes(node.id));
        if (!refs.length) return;
        const right = Math.max(...refs.map((node) => node.right));
        const top = Math.min(...refs.map((node) => node.y));
        await canvasWrite(
            pageId,
            origin,
            "mochiani_canvas_move_nodes",
            { moves: [{ nodeId: videoNodeId, x: Math.round(right + 360), y: Math.round(top) }] },
            { job, label: "挪动视频节点" },
        );
        pushLog(job, "视频节点已挪到参考图右侧");
    } catch (error) {
        job.warnings.push(`自动排布没成功（${error?.message || error}），不影响生成`);
    }
}

/**
 * 这一批新节点（视频节点 + 参考图）跟画布上**已有**内容叠了没有？叠了就整批挪开。
 *
 * 为什么必须做：原生 `canvas_layout` 的 grid 只在这批节点内部排版，锚点不管别的节点，
 * 所以每次发送都往同一个位置糊，几轮下来就叠成一坨。这里改成「先量后挪」：
 *   1. 读全画布，按矩形算我们这批跟别人的交叠；
 *   2. 有交叠 → 把这批**整体平移**到「所有别人的最右边界 + 200」，内部相对位置不动；
 *   3. 再读一遍复核（最多 3 轮）。留复核是因为 x/y 语义万一不是左上角，
 *      第一轮会算少一半宽度，第二轮按实测几何再补 —— 有反馈就不会一直错下去。
 *
 * 排布不参与成败：整段失败只记 warning。
 */
async function resolveCanvasOverlaps(job, pageId, origin, batchIds) {
    const ids = new Set((Array.isArray(batchIds) ? batchIds : []).filter(Boolean));
    if (!ids.size) return;
    for (let round = 1; round <= 3; round += 1) {
        let read = null;
        try {
            read = await canvasRead(pageId, origin);
        } catch (error) {
            job.warnings.push(`叠压检查没读成（${describeCanvasError(error)}），不影响生成`);
            return;
        }
        const nodes = (Array.isArray(read?.nodes) ? read.nodes : []).map(nodeRect);
        const mine = nodes.filter((node) => ids.has(node.id));
        const others = nodes.filter((node) => node.id && !ids.has(node.id));
        if (!mine.length || !others.length) return;

        const crowded = mine.filter((item) => others.some((other) => rectsOverlap(item, other)));
        if (!crowded.length) {
            if (round > 1) pushLog(job, "画布已无叠压");
            return;
        }

        // 整批挪到「别人的最右边界 + 200」，内部相对位置原样保留
        const wall = Math.max(...others.map((node) => node.right));
        const shift = Math.round(wall + 200 - Math.min(...mine.map((node) => node.x)));
        if (!Number.isFinite(shift) || shift <= 0) return;
        try {
            await canvasWrite(
                pageId,
                origin,
                "mochiani_canvas_move_nodes",
                { moves: mine.map((node) => ({ nodeId: node.id, x: Math.round(node.x + shift), y: Math.round(node.y) })) },
                { job, label: "挪开叠压的节点" },
            );
            pushLog(job, `${crowded.length} 个节点和画布上已有内容叠压，整批右移 ${shift}px`);
        } catch (error) {
            job.warnings.push(`叠压没挪开（${describeCanvasError(error)}），不影响生成`);
            return;
        }
    }
}

/**
 * 整张画布的「整理」：只动**真撞在一起**的节点，把它们挪到不撞的位置。
 *
 * 和 `resolveCanvasOverlaps` 的区别：那个只管我们刚发过去的那一批（发送时自动跑），
 * 这个管全画布（用户手工点「整理」，收拾历史遗留的叠压）。
 *
 * 摆法对人有意义：先试「往撞到的那个节点下面放」（同类节点竖着排好看），
 * 下面也被占了再往右推。只有真被挪过的节点才发 move，别的保持原位不动。
 */
async function tidyCanvasOverlaps(pageId, origin) {
    let moved = 0;
    for (let round = 1; round <= 6; round += 1) {
        const read = await canvasRead(pageId, origin);
        const nodes = (Array.isArray(read?.nodes) ? read.nodes : []).map(nodeRect).filter((node) => node.id);
        // 从左到右、从上到下摆：先到位的先占坑，后来的让路
        const ordered = nodes.slice().sort((a, b) => a.x - b.x || a.y - b.y);
        const placed = [];
        const moves = [];
        for (const node of ordered) {
            let x = node.x;
            let y = node.y;
            let guard = 0;
            while (guard < 60) {
                const self = { ...node, x, y, right: x + node.w, bottom: y + node.h };
                const hits = placed.filter((other) => rectsOverlap(self, other));
                if (!hits.length) break;
                // 先往「撞到的那些节点的最下面」放
                y = Math.max(...hits.map((other) => other.bottom)) + 72;
                const lowered = { ...node, x, y, right: x + node.w, bottom: y + node.h };
                if (!placed.some((other) => rectsOverlap(lowered, other))) break;
                // 还撞：往右推
                x = Math.max(...hits.map((other) => other.right)) + 200;
                guard += 1;
            }
            if (x !== node.x || y !== node.y) {
                moves.push({ nodeId: node.id, x: Math.round(x), y: Math.round(y) });
            }
            placed.push({ ...node, x, y, right: x + node.w, bottom: y + node.h });
        }
        if (!moves.length) return { moved, rounds: round - 1 };
        await canvasWrite(pageId, origin, "mochiani_canvas_move_nodes", { moves }, { label: "整理画布" });
        moved += moves.length;
    }
    return { moved, rounds: 6 };
}

/* ─────────────────── 画布口径：把「@图片N」换成 MochiAni 能锁定的引用 ─────────────────── */

/**
 * 我们画布的资源标签 → MochiAni 画布的资源标签，**两套名字根本不一样**。
 *
 * 用户报障（2026-11-15）：「画布模式下发送过去的资产绑定，我的画布是 @图片1、@图片2，
 * 而 mochani 的画布资产锁定似乎是另一个名字，需要发送过去的时候把资产锁定自行适配成
 * mochani 画布能锁定的名字。」
 *
 * 实测（`mochiani_canvas_read`）：我们上传的每张图在 MochiAni 里被命名成
 * `mj_mwh8qa6b_drnkc-image-1`、`-image-2`…（= 上传节点的 `title`），
 * 而 `mochiani_canvas_generation_context` 的 `currentPrompt` 里，用户手动插的那个 chip 渲染成
 * `粉裙女@mj_mwh8qa6b_drnkc-image-1@@图片1` ——
 *   · chip（结构化引用）→ 渲染成 `@<节点标题>`；
 *   · 我们写过去的 `@图片1` → 只是一段**死文字**，MochiAni 不认，锁不住任何素材。
 *
 * 所以这里做的是「换名字」：把 `@图片N / 视频N / 音频N` 换成 MochiAni 侧的引用
 * （优先结构化 chip，其次退化成 `@<节点标题>` 文本）。
 *
 * ⚠️ 编号口径必须与前端一致：同类型**各自**计数（图片1、图片2…），且顺序 = 连线到达顺序
 * = 我们上传的顺序。所以 `titles.image[i]` 就是 `图片(i+1)`。
 */
const REFERENCE_MARKER_RE = /@(图片|视频|音频)\s*(\d{1,2})/gu;
const REFERENCE_MARKER_KIND = { 图片: "image", 视频: "video", 音频: "audio" };

/** 从一条引用记录里抠出 id（字段名没文档，见过的写法都收）。 */
function pickReferenceId(reference) {
    const value = reference?.referenceId ?? reference?.id ?? reference?.refId ?? reference?.token;
    return typeof value === "string" ? value.trim() : "";
}

/** 从一条引用记录里抠出它在 MochiAni 里显示的名字。 */
function pickReferenceName(reference) {
    const value = reference?.name ?? reference?.label ?? reference?.title ?? reference?.displayName ?? reference?.nodeTitle;
    return typeof value === "string" ? value.trim() : "";
}

/** `mochiani_canvas_references` 的回执 → `[{ id, name }]`（去重、丢掉没有 id 的）。 */
export function collectCanvasReferences(payload) {
    const out = [];
    const seen = new Set();
    const lists = [payload?.references, payload?.availableReferences, payload?.available];
    for (const list of lists) {
        if (!Array.isArray(list)) continue;
        for (const reference of list) {
            const id = pickReferenceId(reference);
            if (!id || seen.has(id)) continue;
            seen.add(id);
            out.push({ id, name: pickReferenceName(reference) });
        }
    }
    return out;
}

/** 名字能不能对上（先精确，再双向包含 —— MochiAni 可能给标题加后缀/去扩展名）。 */
function referenceNameMatches(left, right) {
    const a = String(left || "").trim().toLowerCase();
    const b = String(right || "").trim().toLowerCase();
    if (!a || !b) return false;
    return a === b || a.includes(b) || b.includes(a);
}

/**
 * 把提示词里的 `@图片1 / 视频2 / 音频1` 换成 MochiAni 的引用片段。纯函数，不读 store、不发请求。
 *
 * @param prompt 我们画布写好的提示词（含 `@图片N` 死文字）
 * @param titles `{ image: [上传节点标题…], video: [...], audio: [...] }`，下标 = 编号 - 1
 * @param references `collectCanvasReferences()` 的结果；空数组 = 只能退化成名字文本
 *
 * @returns `{ segments, rendered, chipCount, textCount, unresolved }`
 *  - `segments` 直接喂 `mochiani_canvas_edit_references`；
 *  - `rendered` = 期望 MochiAni 侧渲染出来的提示词（`@图片1` 换成 `@<标题>`），用于回读核验；
 *  - 列表里没有对应标题的编号（比如 `@图片9` 但只连了 5 张）**原样保留**，不猜。
 */
export function planPromptAssetBindings({ prompt, titles, references } = {}) {
    const text = String(prompt || "");
    const titleMap = titles || {};
    const refs = Array.isArray(references) ? references : [];
    const segments = [];
    const unresolved = [];
    let rendered = "";
    let chipCount = 0;
    let textCount = 0;
    let cursor = 0;

    for (const match of text.matchAll(REFERENCE_MARKER_RE)) {
        const kind = REFERENCE_MARKER_KIND[match[1]];
        const index = Number(match[2]) - 1;
        const list = Array.isArray(titleMap[kind]) ? titleMap[kind] : [];
        const title = String(list[index] || "").trim();
        if (!title) {
            // 这一种素材没连 / 编号超界：文字原样留着（最后统一走 pushText），别静默删掉用户的话
            unresolved.push({ marker: match[0], kind, index });
            continue;
        }
        const before = text.slice(cursor, match.index);
        if (before) segments.push({ text: before });
        rendered += before;
        cursor = match.index + match[0].length;

        const reference = refs.find((item) => referenceNameMatches(pickReferenceName(item), title));
        // 引用记录的 id 字段名不统一（`referenceId` / `id`），必须统一走 `pickReferenceId`，
        // 否则 chip 段会变成 `{ referenceId: undefined }` —— 探针就是这么把这个 bug 抓出来的。
        const referenceId = reference ? pickReferenceId(reference) : "";
        if (referenceId) {
            segments.push({ referenceId });
            chipCount += 1;
        } else {
            // 拿不到 referenceId（面板没挂载 / 引用还没生成）→ 至少把名字换成 MochiAni 认识的那个
            segments.push({ text: `@${title}` });
            textCount += 1;
        }
        rendered += `@${title}`;
    }

    const tail = text.slice(cursor);
    if (tail) segments.push({ text: tail });
    rendered += tail;

    return { segments, rendered, chipCount, textCount, unresolved };
}

/**
 * 回读核验用：提示词是不是「同一段」。
 *
 * 先按原样比（严格）；只有空白 / `@` 不同才放过 —— 这两样都是 chip 渲染的副产物，不由我们控制
 * （实测出现过 `@名字 、` 的空格，也出现过 `@名字@@图片1` 这种多吐一个 `@`）。
 * 但**多一段 / 少一段文字**必须报错（多镜头提示词丢了段落就是废片）。
 */
export function isSameCanvasPrompt(actual, expected) {
    const left = String(actual ?? "");
    const right = String(expected ?? "");
    if (left.trim() === right.trim()) return true;
    const squeeze = (text) => text.replace(/\s+/g, "");
    if (squeeze(left) === squeeze(right)) return true;
    // 再退一步：连 `@` 也不比。实测 chip 渲染会在名字后面多吐一个 `@`
    // （`粉裙女@mj_xxx-image-1@@图片1`），这个不是我们能控制的，但**文字内容**必须一模一样。
    const bare = (text) => squeeze(text).replace(/@/g, "");
    return bare(left) === bare(right);
}

/**
 * 写提示词。
 *
 * ⚠️ 一旦节点连上参考图，提示词在 MochiAni 侧就变成「结构化文档」（有 documentToken + references），
 * 这时 `set_prompt` 会被页面拒绝，而且它吐的错误是没填模板的 `画布操作未执行：{reason}`（页面侧 bug，
 * 看不出真实原因）。所以这里先读 references，有引用就走 `edit_references`，没有才用 `set_prompt`。
 *
 * 🔴 2026-11-15 起：写之前先把 `@图片N` 换成 MochiAni 的引用（见 `planPromptAssetBindings`）——
 * 否则那段资产绑定在 MochiAni 里只是死文字，锁不住任何素材。
 */
async function writeCanvasPrompt(job, pageId, origin, nodeId, fallbackRevision) {
    const refs = await callTool("mochiani_canvas_references", { pageId, origin, nodeId }).catch(() => null);
    const references = collectCanvasReferences(refs);
    const hasReferences = Boolean(refs?.documentToken) && references.length > 0;

    // ① 资产绑定换名字：`@图片1` → MochiAni 的引用 / `@mj_xxx-image-1`
    const binding = planPromptAssetBindings({ prompt: job.prompt, titles: job.refTitles, references });
    job.promptRendered = binding.rendered;
    if (binding.chipCount || binding.textCount) {
        pushLog(
            job,
            `资产绑定已适配成 MochiAni 的引用：${binding.chipCount} 条结构化引用` +
                (binding.textCount ? `、${binding.textCount} 条按名字写入（没读到引用 ID）` : ""),
        );
    }
    if (binding.unresolved.length) {
        const markers = [...new Set(binding.unresolved.map((item) => item.marker))].join("、");
        pushLog(job, `这些编号在 MochiAni 侧没有对应素材，按原文保留：${markers}`);
        job.warnings.push(`资产绑定里有 ${binding.unresolved.length} 处编号没有对应素材（${markers}）`);
    }

    if (hasReferences) {
        // 文档本来就有的引用片段要留着（否则等于把用户之前插的 chip 删了），但不重复插我们刚插的那些。
        const inserted = new Set(binding.segments.filter((segment) => segment.referenceId).map((segment) => segment.referenceId));
        const kept = (Array.isArray(refs.segments) ? refs.segments : [])
            .filter((segment) => segment && typeof segment.referenceId === "string" && segment.referenceId && !inserted.has(segment.referenceId))
            .map((segment) => ({ referenceId: segment.referenceId }));
        await canvasWrite(
            pageId,
            origin,
            "mochiani_canvas_edit_references",
            {
                nodeId,
                expectedDocument: refs.documentToken,
                segments: [...binding.segments, ...kept],
            },
            { job, label: "写提示词（结构化引用）" },
        );
        pushLog(job, "提示词已写进节点（带参考图，走结构化引用）");
        return;
    }

    const before = await callTool("mochiani_canvas_generation_context", { pageId, origin, nodeId });
    await canvasWrite(
        pageId,
        origin,
        "mochiani_canvas_set_prompt",
        {
            nodeId,
            // 没有结构化引用可插时用 `rendered`：名字已经是 MochiAni 那一套，至少不是死编号。
            prompt: binding.rendered,
            expectedPrompt: before.currentPrompt ?? "",
        },
        { job, label: "写提示词" },
    );
    pushLog(job, "提示词已写进节点");
}

async function planCanvasJob(job, ctx) {
    const { pageId, origin } = ctx;
    const read = await canvasRead(pageId, origin);
    pushLog(job, `画布版本 ${read?.revision}，现有 ${read?.totalNodes ?? 0} 个节点`);

    const position = nextNodePosition(read);
    const created = await canvasWrite(
        pageId,
        origin,
        "mochiani_canvas_create_nodes",
        { nodes: [{ kind: "video", x: position.x, y: position.y }] },
        { job, label: "新建视频节点" },
    );
    const nodeId = pickNodeId(created);
    if (!nodeId) throw new BridgeError("节点已经提交，但没读到节点 ID", "NODE_ID_MISSING", created);
    job.nodeId = nodeId;
    pushLog(job, `已在 MochiAni 画布建好视频节点 ${nodeId}`);

    // 1) 面板 + 模型/渠道/参数（必须在连参考图之前完成：带连线的节点不让切模型）
    let controls = await waitPanelControls(pageId, origin, nodeId);
    if (job.modelKey || job.channelId || Object.keys(job.params || {}).length || job.videoCategory != null) {
        controls = await applyModelConfig(job, pageId, origin, nodeId, controls);
    }
    if (job.videoCategory != null) {
        const active = controls?.activeVideoCategory;
        if (active != null && Number(active) !== Number(job.videoCategory)) {
            job.warnings.push(
                `生成模式没切成功：要 ${VIDEO_CATEGORY_LABEL[job.videoCategory] || job.videoCategory}，节点上是 ${VIDEO_CATEGORY_LABEL[Number(active)] || active}`,
            );
        }
    }
    job.modelTarget = {
        modelKey: String(controls?.modelKey || ""),
        channelId: String(controls?.channelId || ""),
        params: controls?.configParams || {},
    };

    // 2) 参考素材：图 → 视频 → 音频（顺序固定，原生端口有容量上限，主素材先占位）
    //    ① 先把这批素材并发下载回本机（纯网络，串行 N 张 = N 份等待）
    //    ② 再逐张 upload_and_connect（写画布吃 revision，必须串行）
    //    ③ 上传确认只读，甩到最后和「排布 / 写提示词」并发，不占关键路径
    const prepared = await prepareReferenceFiles(job, ["image", "video", "audio"]);
    const connectedRefs = [];
    for (const kind of ["image", "video", "audio"]) {
        const list = job[`${kind}s`];
        if (Array.isArray(list) && list.length) {
            const connected = await importReferenceMedia(job, pageId, origin, nodeId, kind, prepared[kind]);
            connectedRefs.push(...connected);
        }
    }
    const refNodeIds = connectedRefs.map((item) => item.nodeId);
    /**
     * 编号 → MochiAni 节点标题（`图片1` = `refTitles.image[0]`）。
     *
     * 顺序必须与前端编号一致：同类型各自计数，且下标就是**原列表下标**（上传失败的那几张留空），
     * 不能按 `connectedRefs` 的顺序重排 —— 少一张就会整体错位，把 A 的脸锁到 B 身上。
     */
    job.refTitles = { image: [], video: [], audio: [] };
    for (const item of connectedRefs) {
        const list = job.refTitles[item.kind];
        if (!Array.isArray(list) || !Number.isInteger(item.index)) continue;
        list[item.index] = String(item.title || "").trim();
    }
    const uploadCheck = confirmReferenceUploads(job, pageId, origin, connectedRefs).catch(() => null);

    // 2.5) 排一下 MochiAni 画布：参考图网格，视频节点挪到右侧（失败只告警）
    await arrangeCanvasNodes(job, pageId, origin, nodeId, refNodeIds);

    // 2.6) 多发送几次会跟上一批叠在一起：真叠了就把这一整批挪到空白处（失败只告警）
    await resolveCanvasOverlaps(job, pageId, origin, [nodeId, ...refNodeIds]);

    // 3) 提示词
    await writeCanvasPrompt(job, pageId, origin, nodeId, created.revision);

    // 3.5) 收一下前面甩出去的「上传确认」：这时它基本已经跑完了，等于零成本
    await uploadCheck;

    // 4) 回读核验：提示词、模型、渠道三样都必须对上，否则宁可停在预检
    const after = await callTool("mochiani_canvas_generation_context", { pageId, origin, nodeId });
    // 比的是 `promptRendered`：`@图片1` 已经被换成 `@mj_xxx-image-1`（chip 就是这么渲染的），
    // 拿原始 `job.prompt` 比会永远不等。空白差异（chip 前后有没有空格）不算改动，按去空白比。
    if (!isSameCanvasPrompt(after.currentPrompt, job.promptRendered ?? job.prompt)) {
        throw new BridgeError("提示词写入后回读不一致，先别下单，去 MochiAni 画布看一眼", "PROMPT_VERIFY_FAILED", after);
    }
    if (job.modelKey && String(after.modelKey || "") !== job.modelKey) {
        throw new BridgeError(
            `模型没切成：要 ${job.modelKey}，节点上实际是 ${after.modelKey || "未知"}`,
            "MODEL_VERIFY_FAILED",
            after,
        );
    }
    if (job.channelId && String(after.channelId || after.modelSupplierId || "") !== job.channelId) {
        pushLog(job, `注意：渠道没切成功（要 ${job.channelId}，实际 ${after.channelId || after.modelSupplierId || "未知"}）`);
        job.warnings.push(`渠道未生效，实际 ${after.channelId || after.modelSupplierId || "未知"}`);
    }

    job.estimate = {
        points: after.estimatedPoints ?? null,
        isEstimate: after.pricingIsEstimate !== false,
        configParams: after.configParams || {},
        labels: after.parameterDisplay?.configParams?.labels || {},
    };
    job.model = { id: after.modelId || "", key: after.modelKey || "", supplierId: after.modelSupplierId || "" };
    pushLog(
        job,
        `预检通过：${describeCost(job.estimate)}${job.estimate.isEstimate ? "（页面预估，非最终扣费）" : ""}`,
    );
    job.stage = "ready";
}

function describeCost(estimate) {
    const labels = estimate?.labels || {};
    const params = Object.entries(labels)
        .filter(([, value]) => value)
        .map(([key, value]) => `${key}=${value}`)
        .join(" / ");
    const cost = estimate?.points != null ? `${estimate.points} 灵点` : "费用未知";
    return params ? `${cost}，${params}` : cost;
}

async function confirmCanvasJob(job) {
    const { pageId, origin } = job.work;
    const read = await canvasRead(pageId, origin);
    const ctx = await callTool("mochiani_canvas_generation_context", { pageId, origin, nodeId: job.nodeId });
    if (!isSameCanvasPrompt(ctx.currentPrompt, job.promptRendered ?? job.prompt)) {
        throw new BridgeError("画布上的提示词被改过了，请重新预检", "PROMPT_CHANGED", ctx);
    }
    job.stage = "submitting";
    pushLog(job, "已确认，下发视频生成");
    let receipt;
    try {
        receipt = await callTool("mochiani_canvas_generate_node", {
            pageId,
            origin,
            // 版本用 generation_context 回读到的那个，比前面 canvas_read 的更新
            expectedRevision: String(ctx.revision || read.revision || ""),
            idempotencyKey: randomUUID(),
            nodeId: job.nodeId,
            expectedContext: ctx.contextToken,
            confirmedByUser: true,
        });
    } catch (error) {
        job.stage = "error";
        job.error = error.message;
        pushLog(job, `下发失败：${error.message}`);
        throw error;
    }
    job.operationId = String(receipt?.operationId || "");
    job.receipt = receipt;
    if (!job.operationId) {
        job.stage = "error";
        job.error = "页面已受理，但没返回 operationId，去 MochiAni 画布看节点状态";
        pushLog(job, job.error);
        return job;
    }
    pushLog(job, `已受理，操作 ${job.operationId.slice(0, 8)}`);
    job.stage = "generating";
    startPolling(job);
    return job;
}

async function pollCanvasJob(job) {
    const { pageId, origin } = job.work;
    const op = await callTool("mochiani_canvas_generation_operation", { pageId, origin, operationId: job.operationId });
    const state = String(op?.state || "");
    if (state === "failed") {
        job.stage = "error";
        job.error = String(op?.error || op?.generation?.error || "生成失败");
        pushLog(job, `失败：${job.error}`);
        return "stop";
    }
    const done = op?.completionConfirmed === true || String(op?.generation?.status || "") === "completed";
    if (!done) return "continue";

    const node = await callTool("mochiani_canvas_get_node", { pageId, origin, nodeId: job.nodeId });
    const url = findVideoUrl(node);
    if (!url) {
        pushLog(job, "任务已完成，但节点还没给出视频地址，下一轮再取");
        return "continue";
    }
    job.videoUrl = url;
    job.stage = "done";
    job.error = "";
    pushLog(job, "视频已生成，可以回画布了");
    return "stop";
}

// ------------------------------------------------------- carton 数据适配

/**
 * 漫剧编辑器（carton-editor）跟无限画布是**两套完全不同的口径**：
 *
 * | 想发的东西 | 无限画布 | 漫剧编辑器 |
 * |---|---|---|
 * | 提示词 | 节点 `currentPrompt` | 分镜 `script` |
 * | 人物/场景/道具 | 参考图（上传） | 素材库真 ID（characterIds / sceneIds / propIds） |
 * | 配音 | 音频参考 | 分镜级配音项（characterId + text） |
 * | 模型 | `canvas_model_options` | `get_generation_settings.video.available_options` |
 *
 * 所以这里单独一层适配：模型目录从 generation_settings 拼，素材从素材库按**名字**匹配，
 * 配音按「角色名：台词」解析。别跟 canvas 那套混用。
 */

const CARTON_MODEL_PREFIX = "carton:";

const CARTON_ASSET_LABEL = { character: "出场人物", scene: "场景", prop: "道具", other: "其他素材" };

/**
 * 视频「生成模式」= MochiAni 的 `specific_type`（视频分类），不是模型参数。
 *
 * 来源：MochiAni 前端自己的映射表（`{0:智能参考,1:首尾帧,3:多参考图,4:首帧,9:文生视频,11:全能参考,12:合规资产}`），
 * 它的视频面板默认就是「取第一个 specific_type=11（全能参考）的模型」——
 * 所以我们这边默认也走 11，跟原生一致。
 *
 * ⚠️ 各模式能吃什么素材完全不同：11/3/0 收图+视频+音频，1（首尾帧）只收 2 张图，9（文生视频）不收素材。
 */
const VIDEO_CATEGORY_LABEL = {
    0: "智能参考",
    1: "首尾帧",
    3: "多参考图",
    4: "首帧",
    9: "文生视频",
    11: "全能参考",
    12: "合规资产",
};

/** 默认生成模式：全能参考（MochiAni 原生视频面板的默认值）。 */
const DEFAULT_VIDEO_CATEGORY = 11;

/** 一条模型候选上的分类字段 —— 页面侧几种写法都兜住，别因为换了个 key 就整块失效。 */
function readVideoCategory(item) {
    const raw = item?.specific_type ?? item?.specificType ?? item?.model_specific_type;
    const value = Number(raw);
    return Number.isFinite(value) && value >= 0 ? value : null;
}

function readGenerationSettings(pageId, origin) {
    return callTool("mochiani_get_generation_settings", { pageId, origin });
}

function settingsSection(settings, key) {
    const root = settings?.generationSettings || settings || {};
    const section = root[key];
    return section && typeof section === "object" ? section : null;
}

/** `config_options` 里的 value 可能是数字（duration=15）也可能是字符串，面板统一按字符串收。 */
function normalizeConfigOptions(raw) {
    const out = {};
    if (!raw || typeof raw !== "object") return out;
    for (const [key, list] of Object.entries(raw)) {
        if (!Array.isArray(list)) continue;
        out[key] = list
            .map((item) => {
                if (item == null) return null;
                if (typeof item === "object") {
                    const value = item.value ?? item.val ?? item.id;
                    if (value == null) return null;
                    return { label: String(item.label ?? item.name ?? value), value: String(value) };
                }
                return { label: String(item), value: String(item) };
            })
            .filter(Boolean);
    }
    return out;
}

function mergeConfigOptions(base, extra) {
    const out = { ...base };
    for (const [key, list] of Object.entries(extra || {})) if (!out[key]?.length) out[key] = list;
    return out;
}

/**
 * `video.available_options` → 面板的「模型 → 渠道 → 参数」。
 *
 * ⚠️ 一条 option = 一个 (model_id, supplier_id) 组合，实测 106 条 / 44 个 model_id。
 * 同名不同 id（Minimax H3 = 185/189、Seedance 2.0 = 17/131/183）必须分成两条 ——
 * 它们的渠道池不一样，合并会串号。面板那边会自动给重名的补 `· #id`。
 */
function buildCartonVideoModels(video) {
    const options = Array.isArray(video?.available_options) ? video.available_options : [];
    const models = new Map();
    for (const item of options) {
        const modelId = String(item?.model_id ?? "").trim();
        if (!modelId) continue;
        const modelKey = `${CARTON_MODEL_PREFIX}${modelId}`;
        if (!models.has(modelKey)) {
            models.set(modelKey, {
                modelId,
                modelKey,
                modelName: String(item?.model_name || modelId).trim(),
                kind: "video",
                configInfo: {},
                channels: [],
                mediaLimits: null,
                /** 视频分类（11=全能参考）—— 前端按它做「生成模式」筛选与默认选中。 */
                specificType: readVideoCategory(item),
            });
        }
        const entry = models.get(modelKey);
        const configInfo = normalizeConfigOptions(item?.config_options);
        entry.configInfo = mergeConfigOptions(entry.configInfo, configInfo);
        if (item?.is_available === false) continue;
        const supplierId = String(item?.supplier_id ?? "").trim();
        if (!supplierId || entry.channels.some((channel) => channel.id === supplierId)) continue;
        entry.channels.push({
            id: supplierId,
            name: String(item?.supplier_name || supplierId).trim(),
            avgTime: Number(item?.average_time_seconds) || 0,
            successRate: Number(item?.success_rate) || 0,
            price: Number(item?.unit_price) || 0,
            currency: String(item?.currency || ""),
            configInfo,
            defaultParams: normalizeDefaultParams(item?.default_config),
        });
    }

    const limits = video?.limits || {};
    const mediaLimits = {
        image: { required: Number(limits.min_image_num) || 0, max: Number(limits.image_num) || 9 },
        video: { max: Number(limits.video_num) || 0 },
        audio: { max: Number(limits.audio_num) || 0 },
    };
    const list = [...models.values()].filter((item) => item.channels.length);
    for (const item of list) {
        item.mediaLimits = mediaLimits;
        const first = item.channels[0];
        if (first?.defaultParams && Object.keys(first.defaultParams).length) item.defaultParams = first.defaultParams;
    }
    return list;
}

function normalizeDefaultParams(raw) {
    const out = {};
    if (!raw || typeof raw !== "object") return out;
    for (const [key, value] of Object.entries(raw)) {
        if (value == null) continue;
        if (typeof value === "object") continue;
        out[key] = String(value);
    }
    return out;
}

/**
 * 面板回传的参数是字符串，模型那边要的是原类型（duration=15 是数字）。
 * 按候选值反查一次，把类型还原回去；查不到就原样给，让 MochiAni 自己报错。
 */
function coerceCartonParams(params, option) {
    const out = {};
    for (const [key, raw] of Object.entries(params || {})) {
        if (raw == null || raw === "") continue;
        const list = Array.isArray(option?.config_options?.[key]) ? option.config_options[key] : [];
        const hit = list.find((item) => String(item?.value ?? item) === String(raw));
        out[key] = hit ? (hit.value ?? hit) : raw;
    }
    return out;
}

function findCartonOption(video, modelId, supplierId) {
    const options = Array.isArray(video?.available_options) ? video.available_options : [];
    return (
        options.find((item) => String(item?.model_id) === String(modelId) && String(item?.supplier_id) === String(supplierId)) ||
        options.find((item) => String(item?.model_id) === String(modelId)) ||
        null
    );
}

/** 名字 → 素材类别。素材库里几个字段口径不一样，全拼起来一起判。 */
function normalizeAssetKind(token) {
    const text = String(token || "").toLowerCase();
    if (/character|角色|人物|演员|cast/.test(text)) return "character";
    if (/scene|场景|环境|location/.test(text)) return "scene";
    if (/prop|道具|物品|object/.test(text)) return "prop";
    if (/more|other|其他|额外/.test(text)) return "other";
    return "";
}

/**
 * 从 `get_asset_matching_context` 的返回里把素材捞出来。
 *
 * 那个工具的输出结构没写死（角色/场景/道具可能在不同层级、不同键名下），所以按
 * 「有 id + 有 name」认对象，再靠字段名 / 所在键名 / 中文标签判类别。
 */
function collectCartonAssets(root) {
    const out = [];
    const seen = new Set();
    const visit = (value, trail) => {
        if (!value || typeof value !== "object") return;
        if (Array.isArray(value)) {
            for (const item of value) visit(item, trail);
            return;
        }
        const id = String(value.id ?? value.assetId ?? value.asset_id ?? value.assetID ?? "").trim();
        const name = String(value.name ?? value.assetName ?? value.asset_name ?? value.title ?? "").trim();
        if (id && name && !seen.has(id)) {
            seen.add(id);
            const kind =
                normalizeAssetKind([value.assetType, value.asset_type, value.type, value.kind, value.category, trail].filter(Boolean).join(" ")) ||
                "";
            out.push({ id, name, kind, raw: value });
        }
        for (const [key, child] of Object.entries(value)) visit(child, `${trail} ${key}`);
    };
    visit(root, "");
    return out;
}

/**
 * 列出 MochiAni **无限画布**上可以拉回我们画布的节点。
 *
 * 节点媒体的真实形状是 `node.media = { url, previewUrl, type, name }`（见 `firstMediaUrl`），
 * 只收能得到地址的节点 —— 空壳节点（纯文本/分组）不列，免得用户勾了一堆没反应。
 *
 * `scope` 恒为 `canvas`：这是前端 `ImportScope` 的口径（按「来源」分，不按「图/视频」分），
 * `kind` 才是 image / video。两者以前混用，前端按 scope 过滤会一条都筛不出来。
 */
async function listCanvasAssets(ctx) {
    const read = await canvasRead(ctx.pageId, ctx.origin);
    const nodes = Array.isArray(read?.nodes) ? read.nodes : [];
    const items = [];
    for (const node of nodes) {
        const url = firstMediaUrl(node);
        if (!url) continue;
        const kindOfNode = String(node?.kind || node?.type || "").toLowerCase();
        /**
         * 判图还是视频：`media.type` 是 MochiAni 自己标的（`image` / `video` / `audio`），
         * 比看扩展名准 —— 临时 CDN 地址常是 `.webp` 却装着视频缩略图。
         */
        const mediaType = String(node?.media?.type || "").toLowerCase();
        // 音频不是这次要回传的东西（视频节点才能用），跳过免得混进图里
        if (mediaType === "audio") continue;
        const kind =
            mediaType === "video" || /video/.test(kindOfNode) || /\.(mp4|mov|webm|mkv|m4v)(\?|#|$)/i.test(url) ? "video" : "image";
        items.push({
            id: String(node.id || ""),
            name:
                String(node.title || node?.media?.name || node.name || node.label || "").trim() ||
                (kind === "video" ? "视频节点" : "图片节点"),
            kind,
            scope: "canvas",
            url,
            width: Number(node.width) || undefined,
            height: Number(node.height) || undefined,
        });
    }
    return items;
}

/**
 * 从画布节点对象里找第一个像媒体地址的字段。
 *
 * 🔴 `mochiani_canvas_read` 的真实形状是 `node.media = { url, previewUrl, type, name }`，
 *    **不在顶层**。以前只查 `url/src/...` 这几个顶层键，于是每个节点都判成「没有媒体」，
 *    `/api/assets` 恒回 0 条（2026-12-06 实测：画布明明 5 个节点，清单是空的）。
 *    这里把 `media` 显式排在最前，并优先要 `url` 而不是 `previewUrl`（后者是缩略图）。
 */
function firstMediaUrl(node) {
    if (!node || typeof node !== "object") return "";
    const ok = (value) => typeof value === "string" && /^(https?:\/\/|data:)/i.test(value.trim());
    const media = node.media;
    if (media && typeof media === "object") {
        for (const key of ["url", "videoUrl", "imageUrl", "previewUrl"]) {
            if (ok(media[key])) return media[key].trim();
        }
    }
    const keys = ["url", "src", "mediaUrl", "imageUrl", "videoUrl", "content"];
    for (const key of keys) {
        if (ok(node[key])) return node[key].trim();
    }
    // 缩略图只在「实在没有原图」时兜底，免得把 200px 的预览当资产搬回去
    if (ok(node.thumbnail) && !node.thumbnailDeleted) return node.thumbnail.trim();
    for (const nested of [node.metadata, node.data]) {
        if (nested && typeof nested === "object") {
            const inner = firstMediaUrl(nested);
            if (inner) return inner;
        }
    }
    return "";
}

/**
 * 列出 MochiAni **漫剧编辑器**里可以拉回的素材图 / 分镜图 / 分镜视频。
 *
 * 素材图：`get_asset_matching_context` 里的素材对象（有 id+name），再逐一
 * `get_asset_images` 拿真实图地址 —— 但那工具一次最多 6 张，所以这里**只列素材清单**，
 * 真实字节由前端按需点「取回」时再走 `/api/asset-image` + `get_asset_images` 拿。
 *
 * 分镜图 / 分镜视频：`get_work_summary` 的 `storyboards` 里带 shot 清单；取回时
 * 图走 `get_storyboard_images`（image 块），视频走 `get_shot_media_versions`（URL）。
 *
 * ⚠️ 这一发要页面在前台（`active:true`），后台会 EDITOR_TIMEOUT，属于预期。
 */
async function listCartonAssets(ctx) {
    const items = [];
    const seen = new Set();
    const push = (item) => {
        if (!item?.id || !item?.name) return;
        const key = `${item.scope}:${item.id}`;
        if (seen.has(key)) return;
        seen.add(key);
        items.push(item);
    };

    // ① 素材库（角色 / 场景 / 道具）
    const context = await callTool("mochiani_get_asset_matching_context", { pageId: ctx.pageId, origin: ctx.origin }).catch(() => null);
    for (const asset of collectCartonAssets(context)) {
        push({
            id: asset.id,
            name: asset.name,
            kind: asset.kind || "character",
            scope: asset.kind || "character",
            url: "", // 素材图地址要在取回时按 assetId 现读（`get_asset_images` 一次最多 6 张）
            needsFetch: true,
            assetType: asset.kind || "character",
        });
    }

    // ② 分镜（分镜图 / 分镜视频各算一条，名字带镜号便于认）
    try {
        const summary = await callTool("mochiani_get_work_summary", { pageId: ctx.pageId, origin: ctx.origin });
        for (const shot of collectStoryboardShots(summary)) {
            const label = shot.title || shot.label || "";
            const no = shot.no ? `镜 ${shot.no}` : "";
            const baseName = [no, label].filter(Boolean).join(" · ") || shot.id;
            if (shot.hasImage) {
                push({ id: shot.id, name: `${baseName}（分镜图）`, kind: "image", scope: "shot-image", url: "", needsFetch: true, frame: "first" });
            }
            if (shot.videoUrl) {
                push({ id: shot.id, name: `${baseName}（分镜视频）`, kind: "video", scope: "shot-video", url: shot.videoUrl });
            } else if (shot.hasVideo) {
                push({ id: shot.id, name: `${baseName}（分镜视频）`, kind: "video", scope: "shot-video", url: "", needsFetch: true });
            }
        }
    } catch (error) {
        // 分镜读不到不要连累素材清单一起空 —— 用户至少还能取素材图。
        console.warn("[bridge] 读分镜清单失败：", error?.message || error);
    }

    return items;
}

/**
 * 从 `get_work_summary` 里捞出分镜列表。
 *
 * 只做**结构化**识别，不猜：找 `storyboards` / `shots` / `shotList` 这类数组，
 * 每项至少要有 id 才认。字段名各家不一（`shotId` / `id`、`title` / `name` /
 * `shotTitle`、`index` / `no` / `order`），都用候选键收。
 */
function collectStoryboardShots(summary) {
    const out = [];
    const seen = new Set();
    const pickId = (node) => {
        for (const key of ["shotId", "shot_id", "id", "uuid"]) {
            const value = node?.[key];
            if ((typeof value === "string" || typeof value === "number") && String(value).trim()) return String(value).trim();
        }
        return "";
    };
    const pickName = (node) => {
        for (const key of ["shotTitle", "title", "name", "label", "description"]) {
            const value = node?.[key];
            if (typeof value === "string" && value.trim()) return value.trim().slice(0, 40);
        }
        return "";
    };
    const pickNo = (node) => {
        for (const key of ["shotNo", "shot_no", "no", "index", "order", "seq"]) {
            const value = node?.[key];
            if (typeof value === "number") return String(value + 1);
            if (typeof value === "string" && value.trim()) return value.trim();
        }
        return "";
    };
    const hasTruthy = (node, keys) => keys.some((key) => node?.[key] === true || (typeof node?.[key] === "string" && node[key].trim()) || (typeof node?.[key] === "number" && node[key] > 0));

    const visit = (value, depth) => {
        if (!value || depth > 6) return;
        if (Array.isArray(value)) {
            for (const entry of value) {
                if (!entry || typeof entry !== "object") continue;
                const id = pickId(entry);
                // 分镜项一定带「图片/视频/时长/台词」这类编辑态字段；纯 id 数组不算
                const looksShot = ["shotId", "shotTitle", "shotNo", "imageUrl", "videoUrl", "mediaUrl", "firstFrame", "lastFrame", "duration", "dialogue", "order"].some((key) => key in entry);
                if (id && looksShot && !seen.has(id)) {
                    seen.add(id);
                    out.push({
                        id,
                        title: pickName(entry),
                        no: pickNo(entry),
                        hasImage: hasTruthy(entry, ["imageUrl", "image_url", "firstFrame", "first_frame", "frame", "storyboardImage", "hasImage", "image"]),
                        hasVideo: hasTruthy(entry, ["videoUrl", "video_url", "mediaUrl", "media_url", "hasVideo", "video"]),
                        videoUrl: findVideoUrl(entry),
                    });
                }
                visit(entry, depth + 1);
            }
            return;
        }
        if (typeof value === "object") {
            for (const child of Object.values(value)) visit(child, depth + 1);
        }
    };
    visit(summary, 0);
    return out;
}

/** 精确 → 去空格 → 包含（取最长的那个），都命中不了返回 null。 */
function matchCartonAsset(name, assets) {    const target = String(name || "").trim();
    if (!target) return null;
    const exact = assets.find((item) => item.name === target);
    if (exact) return exact;
    const loose = assets.find((item) => item.name.replace(/\s+/g, "") === target.replace(/\s+/g, ""));
    if (loose) return loose;
    const partial = assets
        .filter((item) => item.name.length >= 2 && (item.name.includes(target) || target.includes(item.name)))
        .sort((a, b) => b.name.length - a.name.length)[0];
    return partial || null;
}

function splitNames(text) {    return String(text || "")
        .split(/[\n,，、;；|]/)
        .map((item) => item.trim())
        .filter(Boolean);
}

/**
 * 配音只能挂到「读取配音设置返回的真实角色」上，所以先从 `voiceover` 段里捞角色。
 * 返回 [{id, name}]；捞不到就退回素材库里的角色（resolveCartonAssets 的 voiceCandidates）。
 */
function collectVoiceCharacters(settings) {
    const voiceover = settingsSection(settings, "voiceover");
    const out = [];
    const seen = new Set();
    const visit = (value, trail) => {
        if (!value || typeof value !== "object") return;
        if (Array.isArray(value)) {
            for (const item of value) visit(item, trail);
            return;
        }
        const id = String(value.characterId ?? value.character_id ?? value.id ?? "").trim();
        const name = String(value.characterName ?? value.character_name ?? value.name ?? "").trim();
        if (id && name && /character|角色|voice/i.test(`${trail} ${Object.keys(value).join(" ")}`) && !seen.has(id)) {
            seen.add(id);
            out.push({ id, name });
        }
        for (const [key, child] of Object.entries(value)) visit(child, `${trail} ${key}`);
    };
    visit(voiceover, "voiceover");
    return out;
}

/** 「角色名：台词」逐行解析；没有冒号的行算旁白（characterId 留空）。 */
function parseVoiceLines(text) {
    const out = [];
    for (const line of String(text || "").split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        const match = trimmed.match(/^([^：:]{1,20})[：:]\s*(.+)$/);
        if (match) out.push({ characterName: match[1].trim(), text: match[2].trim() });
        else out.push({ characterName: "", text: trimmed });
    }
    return out.filter((item) => item.text);
}

/**
 * MochiAni 的硬规矩：**关联了哪个素材，分镜文案里就必须出现它的完整正式名**，
 * 否则页面直接拒写。所以缺的名字要补进去，并且告诉用户补了什么。
 */
function composeCartonScript(prompt, groups) {
    const missing = new Map();
    for (const [kind, names] of Object.entries(groups)) {
        for (const name of names) {
            if (!name) continue;
            if (String(prompt).includes(name)) continue;
            if (!missing.has(kind)) missing.set(kind, []);
            if (!missing.get(kind).includes(name)) missing.get(kind).push(name);
        }
    }
    if (!missing.size) return { script: prompt, added: [] };
    const lines = [...missing.entries()].map(([kind, names]) => `${CARTON_ASSET_LABEL[kind] || "素材"}：${names.join("、")}`);
    return {
        script: `${prompt}\n\n${lines.join("\n")}`,
        added: [...missing.values()].flat(),
    };
}

/**
 * 从分镜文案里读出「哪张图是谁」。
 *
 * 两种真实写法都要认：
 *
 * 1. 连接词在前：`@图片1 为男主，图片2 为女主` → 整段是给桥看的声明，进分镜前整条摘掉。
 * 2. 名字在前 + 冒号：`@图片1 女模：女模人物参考，锁定面容…`（脚本生成器「资产锁定」那种）
 *    → 只摘掉 `@图片1` 这个标记，`女模：女模人物参考…` 留在文案里
 *    （名字留着正好满足 MochiAni「关联素材名必须出现在文案里」的硬规矩）。
 *
 * 画布连进来的参考图顺序就是 `job.images` 的顺序（`图片1` = 第 1 张），解析结果
 * `[{ marker, index, kind, name }]` 由 planCartonJob 建素材 + 传素材图。
 *
 * **不写连接词、后面也不跟冒号的，一律不解析** —— 否则「参考图片1 和图片2」会被读成素材名。
 */
const CARTON_IMAGE_MARKER =
    /@?图片\s*([0-9]{1,2})\s*(?:(?:作为|当作|为|是|＝|=|→|->|:|：)\s*([^\s，,。；;、：:!！?？"'（）()\[\]【】]{1,20})|([^\s：:，,。；;、]{1,20})\s*(?=[：:]))/gu;
/** 名字里带类别前缀时顺带定类型：`图片2 为场景咖啡馆`。 */
const CARTON_NAME_KIND_HINT = [
    { prefix: "角色", kind: "character" },
    { prefix: "人物", kind: "character" },
    { prefix: "场景", kind: "scene" },
    { prefix: "道具", kind: "prop" },
];

/**
 * 按**词尾**猜素材类型（只在用户没写类别前缀时兜底）。
 *
 * 为什么值得猜：`@图片2 白色得皮包：…` 默认当角色建，包里那张图就会挂成「角色」——
 * 图是能挂上，但素材库分类就乱了、分镜里也会按角色绑。猜错的代价只是类型不同，图照样挂上，
 * 所以这里用「宁窄勿宽」的词尾表，别拿它当语义理解。
 */
const CARTON_PROP_SUFFIX = [
    "包", "袋", "鞋", "靴", "帽", "裙", "裤", "衣", "外套", "手套", "围巾",
    "眼镜", "墨镜", "手机", "手表", "项链", "耳环", "手链", "戒指", "发夹",
    "车", "桌", "椅", "床", "沙发", "灯", "杯", "瓶", "伞", "枪", "刀", "剑",
    "盒", "箱", "扇", "钟", "镜", "书本", "画框", "花瓶",
];
const CARTON_SCENE_SUFFIX = [
    "室", "厅", "房", "街", "楼", "店", "馆", "场", "园", "山", "海", "林",
    "桥", "站", "廊", "阳台", "天台", "院", "巷", "教室", "办公室", "厨房",
    "卧室", "走廊", "客厅", "洗手间",
];

function guessAssetKindByName(name) {
    const key = String(name || "").trim();
    if (!key) return "character";
    if (CARTON_PROP_SUFFIX.some((suffix) => key.endsWith(suffix))) return "prop";
    if (CARTON_SCENE_SUFFIX.some((suffix) => key.endsWith(suffix))) return "scene";
    return "character";
}

function parseImageBindings(prompt, imageCount) {
    const out = [];
    const seen = new Set();
    const text = String(prompt || "");
    for (const match of text.matchAll(CARTON_IMAGE_MARKER)) {
        const index = Number(match[1]) - 1;
        if (!Number.isInteger(index) || index < 0 || index >= imageCount) continue;
        // 组 2 = 连接词在前的写法；组 3 = 「名字 + 冒号」的写法
        let name = String(match[2] || match[3] || "").trim();
        if (!name) continue;
        let kind = match[2] ? "character" : guessAssetKindByName(name);
        let typed = false;
        for (const hint of CARTON_NAME_KIND_HINT) {
            if (name.startsWith(hint.prefix) && name.length > hint.prefix.length) {
                kind = hint.kind;
                name = name.slice(hint.prefix.length).trim();
                typed = true;
                break;
            }
        }
        if (!typed) {
            // `图片2 为场景 咖啡馆`：类别词被空格隔开单独成词时，名字在它后面
            const hint = CARTON_NAME_KIND_HINT.find((item) => item.prefix === name);
            if (hint) {
                const rest = text.slice(match.index + match[0].length);
                const next = /^\s*[:：]?\s*([^\s，,。；;、：:!！?？"'（）()\[\]【】]{1,20})/.exec(rest);
                if (next) {
                    kind = hint.kind;
                    name = next[1].trim();
                }
            }
        }
        // `图片1 为男主（林晚）`：括号里是备注，素材名只用前面的「男主」
        name = name.replace(/[（(][^（）()]*[）)]$/, "").trim();
        if (!name) continue;
        const key = `${kind}:${name}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({ marker: `图片${match[1]}`, index, kind, name });
    }
    return out;
}

/**
 * 「图片节点标题 = 素材名」这条**零填写**路径。
 *
 * 前端把连线进来的每张图连同**节点标题**和它在 `job.images` 里的下标一起塞进 `cast.images`，
 * `kind` 标成 `"auto"`。这里翻成素材绑定（类型按名字词尾猜）。
 *
 * 标题是「图片1 / 屏幕截图 / image_2」这种没语义的**直接跳过** ——
 * 凭空建一堆叫「图片1」的素材，比不挂图更糟。
 */
const CARTON_PLACEHOLDER_TITLE =
    /^(?:图片|图像|参考图|截图|屏幕截图|未命名|image|img|photo|screenshot|untitled|ref)[\s_#.-]*\d*$/i;

function collectAutoImageBindings(castImages) {
    const out = [];
    const seen = new Set();
    for (const entry of Array.isArray(castImages) ? castImages : []) {
        if (String(entry?.kind || "") !== "auto") continue;
        const name = String(entry?.name || "").trim();
        if (!name || CARTON_PLACEHOLDER_TITLE.test(name)) continue;
        if (seen.has(name)) continue;
        seen.add(name);
        out.push({
            name,
            kind: guessAssetKindByName(name),
            index: Number.isInteger(entry?.index) ? entry.index : -1,
            entry,
        });
    }
    return out;
}

/**
 * 只数「文案点了哪几张图」（1 起），用来发现「写了 @图片3 但只连了 1 张图」这种静默丢失。
 */
function readImageMarkerIndices(prompt) {
    const out = [];
    for (const match of String(prompt || "").matchAll(CARTON_IMAGE_MARKER)) out.push(Number(match[1]));
    return out;
}

/**
 * 把「`@图片1 为男主`」这类**只给桥看**的指图声明从分镜文案里摘掉。
 *
 * 不摘的话这行会原样进 MochiAni 的分镜文案，被视频模型当成画面内容（"图片1"、"为"）。
 * 摘掉之后素材正式名可能就不在文案里了 —— 这没关系，`composeCartonScript()`
 * 会按 MochiAni 的硬要求补一行「出场人物：男主、女主」。
 */
function stripImageBindingMarkers(prompt) {
    return String(prompt || "")
        // 连接词写法整条摘掉；「名字：描述」写法只摘 `@图片N` 标记，名字留在文案里
        .replace(CARTON_IMAGE_MARKER, (_match, _num, _connected, colonName) => (colonName ? colonName : ""))
        .replace(/[，,、；;](?:[ \t]*[，,、；;])+/g, "，")
        .replace(/^[ \t]*[，,、；;。.][ \t]*/gm, "")
        .replace(/[ \t]{2,}/g, " ")
        .replace(/\n{3,}/g, "\n\n")
        .trim();
}

/**
 * 把前端给的图（`dataUrl` 或 `http(s)` 地址）落成本机临时文件。
 *
 * 为什么必须落盘：MochiAni 的 `mochiani_upload_asset_images` 只收**本机绝对路径**，
 * 不认 URL、更不认 base64。画布上的图通常是图床/R2 的公网地址，桥所在机器能直接下载。
 */
const CAST_IMAGE_MAX_BYTES = 12 * 1024 * 1024;
const CAST_IMAGE_EXT = { "image/png": "png", "image/jpeg": "jpg", "image/jpg": "jpg", "image/webp": "webp", "image/gif": "gif" };

async function materializeReferenceImage(entry, sink) {
    const dir = path.join(os.tmpdir(), "mochiani-bridge-images");
    await fs.promises.mkdir(dir, { recursive: true });

    const write = async (buffer, mime) => {
        if (!buffer?.length) throw new Error("图是空的");
        if (buffer.length > CAST_IMAGE_MAX_BYTES) throw new Error(`图超过 ${CAST_IMAGE_MAX_BYTES / 1024 / 1024}MB`);
        const ext = CAST_IMAGE_EXT[String(mime || "").toLowerCase()] || "png";
        const file = path.join(dir, `${randomUUID()}.${ext}`);
        await fs.promises.writeFile(file, buffer);
        sink.push(file);
        return file;
    };

    const dataUrl = String(entry?.dataUrl || "");
    if (dataUrl.startsWith("data:")) {
        const match = /^data:([^;,]+)?(;base64)?,([\s\S]*)$/.exec(dataUrl);
        if (!match) throw new Error("dataUrl 格式不对");
        const buffer = match[2] ? Buffer.from(match[3], "base64") : Buffer.from(decodeURIComponent(match[3]), "utf8");
        return write(buffer, match[1] || "image/png");
    }

    const url = String(entry?.url || "");
    if (/^https?:\/\//i.test(url)) {
        const response = await fetch(url);
        if (!response.ok) throw new Error(`下载失败 HTTP ${response.status}`);
        const buffer = Buffer.from(await response.arrayBuffer());
        return write(buffer, response.headers.get("content-type") || "image/png");
    }
    throw new Error("既没有 dataUrl 也没有 http 地址");
}

/**
 * 从 `mochiani_create_asset` 的回执里读素材 ID。
 *
 * 回执形状没在文档里写死，直接字段之外再探一层嵌套（`{asset:{id}}` / `{data:{assetId}}`），
 * 否则「素材建出来了、图没挂上」会变成最难查的一类静默失败。
 */
function readAssetId(payload) {
    const direct = firstString(payload, [/^asset_?id$/i, /^created_?asset_?id$/i, /^id$/i]);
    if (direct) return direct;
    for (const key of ["asset", "created", "data", "result"]) {
        const nested = payload?.[key];
        if (!nested || typeof nested !== "object") continue;
        const id = firstString(nested, [/^asset_?id$/i, /^id$/i]);
        if (id) return id;
    }
    return "";
}

/**
 * 素材名 → 真实 ID。库里没有的按用户选择自动新建（`mochiani_create_asset`）。
 * 返回三类 ID 数组 + 新建/匹配的日志行。
 */
async function resolveCartonAssets({ pageId, origin, projectId, projectName, workId, workName }, groupNames, options = {}) {
    const outcome = {
        ids: { character: [], scene: [], prop: [], other: [] },
        resolvedNames: { character: [], scene: [], prop: [], other: [] },
        /** 名字 → 真实素材 ID（匹配到别名/新建都记），上传素材图时按它对齐。 */
        byName: { character: {}, scene: {}, prop: {}, other: {} },
        created: [],
        missing: [],
        notes: [],
        // 配音兜底用：素材库里的角色也算候选（配音设置里没配角色时靠它）
        voiceCandidates: [],
    };
    const wanted = Object.entries(groupNames).filter(([, names]) => names.length);
    if (!wanted.length) return outcome;

    let assets = [];
    try {
        const context = await callTool("mochiani_get_asset_matching_context", { pageId, origin });
        assets = collectCartonAssets(context);
    } catch (error) {
        outcome.notes.push(`素材库没读到（${error.message}），先按新建处理`);
    }
    outcome.voiceCandidates = assets.filter((item) => item.kind === "character").map((item) => ({ id: item.id, name: item.name }));

    /**
     * 三段式：① 纯内存匹配 → ② 没命中的**并发**新建 → ③ 按原顺序回填。
     *
     * 以前是 `for name { match ; await create }` 一条条串，10 个素材名就是 10 次往返。
     * 新建素材彼此独立（幂等键按 `workId:kind:name` 算，重复重试不会建两份），所以可以并发；
     * 但**结果必须按用户填写的顺序回填** —— `characterIds` 的顺序就是分镜里关联的顺序。
     */
    const entries = [];
    for (const [kind, names] of wanted) {
        for (const name of names) entries.push({ kind, name, order: entries.length });
    }

    const hits = new Map(); // order -> { id, name, bucket }
    const misses = [];
    const missByName = new Map(); // 同名跨类别只建一次，避免「角色铜钥匙 / 道具铜钥匙」建出两份
    for (const entry of entries) {
        const hit = matchCartonAsset(entry.name, assets);
        if (hit) {
            hits.set(entry.order, { id: hit.id, name: hit.name, bucket: hit.kind || entry.kind });
            continue;
        }
        if (options.autoCreate === false) {
            outcome.missing.push(entry.name);
            continue;
        }
        const existing = missByName.get(entry.name);
        if (existing) {
            existing.orders.push(entry.order);
            continue;
        }
        const miss = { name: entry.name, kind: entry.kind, orders: [entry.order] };
        missByName.set(entry.name, miss);
        misses.push(miss);
    }

    if (misses.length) {
        // 3 路并发：MochiAni 是浏览器页面，太高的并发会被它自己排队挡回来
        const results = await mapLimit(misses, 3, (miss) =>
            callTool("mochiani_create_asset", {
                origin,
                pageId,
                projectId,
                projectName,
                workId,
                workName,
                assetType: miss.kind === "other" ? "other" : miss.kind,
                name: miss.name,
                description: options.descriptions?.[miss.name] || "",
                idempotencyKey: stableUuid(`asset:${workId}:${miss.kind}:${miss.name}`),
            }),
        );
        results.forEach((result, index) => {
            const miss = misses[index];
            if (!result.ok) {
                const reason = `新建失败：${result.error?.message || result.error}`;
                for (const order of miss.orders) outcome.missing.push(`${entries[order].name}（${reason}）`);
                return;
            }
            const newId = readAssetId(result.value);
            if (!newId) {
                for (const order of miss.orders) outcome.missing.push(`${miss.name}（新建成功但没读到素材 ID）`);
                return;
            }
            for (const order of miss.orders) {
                hits.set(order, { id: newId, name: miss.name, bucket: entries[order].kind, created: true });
            }
            assets.push({ id: newId, name: miss.name, kind: miss.kind });
        });
    }

    // 按填写顺序回填
    for (const entry of entries) {
        const hit = hits.get(entry.order);
        if (!hit) continue;
        const bucket = hit.bucket;
        if (!outcome.ids[bucket].includes(hit.id)) {
            outcome.ids[bucket].push(hit.id);
            outcome.resolvedNames[bucket].push(hit.name);
        }
        // 原名和命中名都记一份：用户填「林晚」、库里叫「林晚_正式」，图也得挂得上。
        outcome.byName[bucket][entry.name] = hit.id;
        outcome.byName[bucket][hit.name] = hit.id;
        if (hit.created) {
            outcome.created.push(`${CARTON_ASSET_LABEL[bucket]}「${hit.name}」`);
        } else if (hit.name !== entry.name) {
            outcome.notes.push(`「${entry.name}」匹配到素材「${hit.name}」`);
        }
    }
    return outcome;
}

// ------------------------------------------------------------ carton session

async function planCartonJob(job, ctx) {
    const { pageId, origin } = ctx;
    const summary = await callTool("mochiani_get_work_summary", { pageId, origin });
    const { projectId, workId, projectName, workName } = readWorkIdentity(summary);
    if (!projectId || !workId) {
        throw new BridgeError("页面连上了，但读不到作品 ID。请确认当前页是某个作品的编辑页。", "NO_ACTIVE_WORK", summary);
    }
    job.work.projectId = projectId;
    job.work.projectName = projectName;
    job.work.workId = workId;
    job.work.workName = workName;
    pushLog(job, `作品：${workName} / 项目：${projectName}`);

    const workRef = { pageId, origin, projectId, projectName, workId, workName };

    // 1) 视频模型 / 渠道 / 参数 —— 只有跟当前配置不一样才切（切换本身不下发任务）
    const settings = await readGenerationSettings(pageId, origin);
    const video = settingsSection(settings, "video");
    const wantedModelId = job.modelKey.startsWith(CARTON_MODEL_PREFIX) ? job.modelKey.slice(CARTON_MODEL_PREFIX.length) : "";
    let option = wantedModelId ? findCartonOption(video, wantedModelId, job.channelId) : null;

    /**
     * 生成模式（视频分类）在漫剧编辑器里**是模型自带的**，不是单独的开关 ——
     * 「全能参考」= 挑一个 `specific_type=11` 的模型。所以没指定模型时按模式挑第一个可用的，
     * 指定了但不是那个模式就如实告警（不偷偷换成别的模型）。
     */
    const wantedCategory = job.videoCategory == null ? null : Number(job.videoCategory);
    if (!option && wantedCategory != null) {
        const options = Array.isArray(video?.available_options) ? video.available_options : [];
        const hit = options.find((item) => readVideoCategory(item) === wantedCategory && item?.is_available !== false);
        if (hit) {
            option = hit;
            pushLog(job, `生成模式「${VIDEO_CATEGORY_LABEL[wantedCategory] || wantedCategory}」→ 选模型 ${hit.model_name || hit.model_id}`);
        } else {
            job.warnings.push(`漫剧编辑器里没有「${VIDEO_CATEGORY_LABEL[wantedCategory] || wantedCategory}」模式可用的模型，沿用当前模型`);
        }
    }
    if (option && wantedCategory != null) {
        const actual = readVideoCategory(option);
        if (actual != null && actual !== wantedCategory) {
            job.warnings.push(
                `你选的模型属于「${VIDEO_CATEGORY_LABEL[actual] || actual}」模式，不是「${VIDEO_CATEGORY_LABEL[wantedCategory] || wantedCategory}」；以模型为准`,
            );
        }
    }
    const modelId = String(option?.model_id || job.modelKey.replace(CARTON_MODEL_PREFIX, "") || video?.model_id || "");
    const supplierId = String(option?.supplier_id || job.channelId || video?.supplier_id || "");
    const selectedConfig = { ...(video?.selected_config || {}), ...coerceCartonParams(job.params, option) };
    job.modelTarget = { modelKey: modelId ? `${CARTON_MODEL_PREFIX}${modelId}` : "", channelId: supplierId, params: selectedConfig };
    job.model = { id: modelId, key: String(option?.model_name || video?.model_name || ""), supplierId };

    const configChanged =
        String(video?.model_id || "") !== modelId ||
        String(video?.supplier_id || "") !== supplierId ||
        Object.entries(coerceCartonParams(job.params, option)).some(([key, value]) => String(video?.selected_config?.[key]) !== String(value));
    // 只有真的切了才把 modelId / supplierId 显式带给 generate_video ——
    // 没切就让它沿用编辑器当前配置，别让 MochiAni 以为我们在「未经用户要求改配置」。
    job.modelSwitched = configChanged;
    if (configChanged && modelId && supplierId) {
        try {
            await callTool("mochiani_update_video_generation_config", {
                ...workRef,
                modelId,
                supplierId,
                selectedConfig,
                expectedConfig: video?.selected_config || {},
                userExplicitlyRequestedModelOrChannelChange: true,
                userRequest: `开源画布节点指定：${option?.model_name || modelId} / ${option?.supplier_name || supplierId}`,
                idempotencyKey: stableUuid(`vcfg:${job.id}`),
            });
            pushLog(job, `视频配置已切到 ${option?.model_name || modelId} / ${option?.supplier_name || supplierId}`);
        } catch (error) {
            job.warnings.push(`切模型失败，仍按当前配置走：${error.message}`);
            pushLog(job, `切模型失败（继续用当前配置）：${error.message}`);
        }
    }

    // 2) 人物 / 场景 / 道具 —— 名字匹配真实 ID，缺的自动新建
    const cast = job.cast || {};
    const castImages = Array.isArray(cast.images) ? cast.images : [];
    /**
     * 文案里指名的图（`@图片1 为男主`）并进素材清单一起解析 ——
     * 用户只写文案、不填「出场素材」是最常见的情况，不并进来的话图就落不到任何素材上。
     */
    const bindings = parseImageBindings(job.prompt, Array.isArray(job.images) ? job.images.length : 0);
    /**
     * 静默丢失是本功能最容易踩的坑：写 `@图片3 为路人` 但只连了 2 张图时，
     * 图根本不会上传，用户却只看到「文字过去了、图没过去」。这里主动告警。
     */
    const imageTotal = Array.isArray(job.images) ? job.images.length : 0;
    const outOfRange = [...new Set(readImageMarkerIndices(job.prompt))].filter((n) => n > imageTotal);
    if (outOfRange.length) {
        const list = outOfRange.map((n) => `图片${n}`).join("、");
        job.warnings.push(`文案里的 ${list} 没有对应参考图（只连了 ${imageTotal} 张），这几张图不会上传`);
    }
    /** 零填写路径：连线图片的**节点标题就是素材名**（`kind:"auto"`，见 collectAutoImageBindings）。 */
    const autoBindings = collectAutoImageBindings(castImages);
    const groups = {
        character: [...(cast.characters || [])],
        scene: [...(cast.scenes || [])],
        prop: [...(cast.props || [])],
    };
    for (const binding of bindings) {
        if (!groups[binding.kind].includes(binding.name)) groups[binding.kind].push(binding.name);
        pushLog(job, `文案指定：${binding.marker} → ${CARTON_ASSET_LABEL[binding.kind]}「${binding.name}」`);
    }
    for (const binding of autoBindings) {
        if (groups[binding.kind].includes(binding.name)) continue;
        groups[binding.kind].push(binding.name);
        pushLog(job, `图片标题：${binding.name} → ${CARTON_ASSET_LABEL[binding.kind]}`);
    }
    /**
     * 连了图却一个素材名都拿不到 —— 这是「图静默丢失」最常见的形态，必须说出来。
     * 两种情况：图片节点标题是「图片1」这种没语义的；文案里也没写「@图片1 为名字」。
     */
    const namedAny = bindings.length + autoBindings.length > 0;
    const castFilled = groups.character.length + groups.scene.length + groups.prop.length > 0;
    if (imageTotal > 0 && !namedAny && !castFilled) {
        job.warnings.push(
            `连了 ${imageTotal} 张图，但没有任何素材名：把图片节点标题改成角色/场景/道具名，或在文案里写「@图片1 为名字」`,
        );
    }
    const resolved = await resolveCartonAssets(workRef, groups, { autoCreate: cast.autoCreate !== false });
    for (const line of resolved.notes) pushLog(job, line);
    if (resolved.created.length) pushLog(job, `新建素材：${resolved.created.join("、")}`);
    if (resolved.missing.length) job.warnings.push(`这些素材没关联上：${resolved.missing.join("、")}`);
    job.cast = {
        characters: resolved.resolvedNames.character,
        scenes: resolved.resolvedNames.scene,
        props: resolved.resolvedNames.prop,
        created: resolved.created,
    };
    if (resolved.ids.character.length || resolved.ids.scene.length || resolved.ids.prop.length) {
        pushLog(
            job,
            `关联素材：人物 ${resolved.ids.character.length} · 场景 ${resolved.ids.scene.length} · 道具 ${resolved.ids.prop.length}`,
        );
    }

    /**
     * 2.5) 素材图 —— 三个来源，上传前合并去重（优先级从高到低）：
     *  a) 节点「图块」里按名字对上的（`cast.images`，kind = characters/scenes/props）；
     *  b) 文案里点名的图（`@图片1 为男主` → `job.images[0]`，1.6.5 起）；
     *  c) 连线图片的**节点标题就是素材名**（`kind:"auto"`，1.6.7 起，零填写）。
     *
     * 图只补形象，不参与分镜文案；一张传失败不影响出片，只记 warning。
     * 顺序必须在素材解析之后（要真 ID）、上传完再建分镜（MochiAni 建分镜时就要用到素材现图）。
     */
    const uploads = [];
    const tempFiles = [];
    const queueUpload = (assetType, name, entry, label) => {
        const assetId = String(resolved.byName?.[assetType]?.[name] || "");
        if (!assetId) {
            job.warnings.push(`${label}「${name}」没对上素材 ID，跳过`);
            return;
        }
        uploads.push({ assetType, assetId, name, entry, label });
    };
    const typeOfKind = { characters: "character", scenes: "scene", props: "prop" };
    for (const entry of castImages) {
        const assetType = typeOfKind[String(entry?.kind || "")];
        const name = String(entry?.name || "").trim();
        if (!assetType || !name) continue;
        queueUpload(assetType, name, entry, "素材图");
    }
    for (const binding of bindings) {
        const entry = job.images[binding.index];
        if (!entry) continue;
        queueUpload(binding.kind, binding.name, entry, `${binding.marker} 素材图`);
    }
    // 文案点名过的下标不再走标题路径（同一张图不挂两个素材）
    const claimedIndices = new Set(bindings.map((binding) => binding.index));
    for (const binding of autoBindings) {
        if (claimedIndices.has(binding.index)) continue;
        queueUpload(binding.kind, binding.name, binding.entry, `图片「${binding.name}」`);
    }
    if (uploads.length) {
        // 同一个素材只传一张：显式挂的图排前面，文案指名的图不覆盖它
        const seenAssets = new Set();
        const planned = [];
        let skipped = 0;
        for (const upload of uploads) {
            const key = `${upload.assetType}:${upload.assetId}`;
            if (seenAssets.has(key)) {
                skipped += 1;
                continue;
            }
            seenAssets.add(key);
            planned.push(upload);
        }
        // 下载（图床/R2 公网地址）彼此独立，并发 4 取；以前串行，10 张图就是 10 份等待
        const materialized = await mapLimit(planned, 4, (upload) => materializeReferenceImage(upload.entry, tempFiles));
        const items = [];
        materialized.forEach((result, index) => {
            const upload = planned[index];
            if (!result.ok) {
                job.warnings.push(`${upload.label}「${upload.name}」没传：${result.error?.message || result.error}`);
                return;
            }
            items.push({ assetType: upload.assetType, assetId: upload.assetId, localPath: result.value });
        });
        if (skipped) pushLog(job, `${skipped} 张图对应同一素材，只传了第一张`);
        if (items.length) {
            try {
                await callTool("mochiani_upload_asset_images", { ...workRef, items });
                pushLog(job, `素材图已上传 ${items.length} 张（人物/场景/道具的形象图）`);
            } catch (error) {
                /**
                 * 整批失败时逐张重试：一批里有一张坏图（素材被删、图超大）会连坐整批，
                 * 而用户要的是「尽量多挂上」，所以降级成单张重试，只把真失败的那张记 warning。
                 */
                let okCount = 0;
                const failures = [];
                for (const item of items) {
                    try {
                        await callTool("mochiani_upload_asset_images", { ...workRef, items: [item] });
                        okCount += 1;
                    } catch (itemError) {
                        failures.push(itemError.message);
                    }
                }
                if (okCount) pushLog(job, `素材图逐张重试后成功 ${okCount}/${items.length} 张`);
                if (failures.length) {
                    job.warnings.push(`素材图上传失败 ${failures.length} 张（仍按文字素材继续）：${failures[0]}`);
                }
                if (!okCount && !failures.length) job.warnings.push(`素材图上传失败：${error.message}`);
            }
        }
        for (const file of tempFiles) fs.promises.rm(file, { force: true }).catch(() => {});
    }

    // 3) 分镜文案：素材正式名必须出现在文案里，缺的补一行
    //    指图声明（`@图片1 为男主`）是给桥看的，不能原样进分镜文案
    const script = composeCartonScript(bindings.length ? stripImageBindingMarkers(job.prompt) : job.prompt, {
        character: resolved.resolvedNames.character,
        scene: resolved.resolvedNames.scene,
        prop: resolved.resolvedNames.prop,
    });
    if (script.added.length) {
        pushLog(job, `文案里补了素材名：${script.added.join("、")}`);
        job.warnings.push(`自动补了素材名（MochiAni 要求）：${script.added.join("、")}`);
    }
    job.script = script.script;

    const created = await callTool("mochiani_create_shot", {
        ...workRef,
        script: script.script,
        characterIds: resolved.ids.character.length ? resolved.ids.character : undefined,
        sceneIds: resolved.ids.scene.length ? resolved.ids.scene : undefined,
        propIds: resolved.ids.prop.length ? resolved.ids.prop : undefined,
        idempotencyKey: stableUuid(`plan:${job.id}`),
    });
    const shotId =
        firstString(created, [/^shot_?id$/i, /^created_?shot_?id$/i]) ||
        collectStrings(created, (v) => /^[A-Za-z0-9_-]{6,}$/.test(v))[0] ||
        "";
    if (!shotId) throw new BridgeError("分镜已提交，但没读到 shotId，去 MochiAni 作品里确认", "SHOT_ID_MISSING", created);
    job.nodeId = shotId;
    pushLog(job, `分镜已创建：${shotId}`);

    // 4) 配音 —— 「角色名：台词」逐条写成分镜配音项（这里只写不进，生成放在确认之后）
    const lines = parseVoiceLines(job.voiceoverText || "");
    if (lines.length) {
        const voiceCharacters = collectVoiceCharacters(settings);
        const pool = voiceCharacters.length ? voiceCharacters : resolved.voiceCandidates || [];
        const byName = new Map(pool.map((item) => [item.name, item.id]));
        // 先筛出「能写」的（纯内存），再并发写；幂等键按**行号**算 ——
        // 以前用 `items.length`，并发/重试时会漂成别的行，等于换个 key 重复写一条。
        const pending = [];
        lines.forEach((line, index) => {
            const characterId = line.characterName ? byName.get(line.characterName) || "" : "";
            if (line.characterName && !characterId) {
                job.warnings.push(`配音「${line.characterName}」没匹配到角色，这条跳过`);
                return;
            }
            if (!characterId) {
                job.warnings.push(`配音「${line.text.slice(0, 12)}…」没写角色名，MochiAni 要求必须指定角色，跳过`);
                return;
            }
            // `text` 的 schema 上限是 200 字，超了会被 MCP 挡回来
            const spoken = line.text.length > 200 ? line.text.slice(0, 200) : line.text;
            if (spoken !== line.text) job.warnings.push(`配音「${line.characterName}」超过 200 字，已截断`);
            pending.push({ index, line, characterId, spoken });
        });
        const written = await mapLimit(pending, 3, (item) =>
            callTool("mochiani_create_voiceover_item", {
                ...workRef,
                shotId,
                characterId: item.characterId,
                text: item.spoken,
                idempotencyKey: stableUuid(`vo:${job.id}:${item.index}`),
            }),
        );
        const items = [];
        written.forEach((result, index) => {
            const item = pending[index];
            if (!result.ok) {
                job.warnings.push(`配音写入失败（${item.line.characterName}）：${result.error?.message || result.error}`);
                return;
            }
            const itemId = firstString(result.value, [/^item_?id$/i, /^voiceover_?item_?id$/i, /^id$/i]);
            items.push({ itemId, characterId: item.characterId, characterName: item.line.characterName, text: item.line.text });
        });
        job.voiceItems = items;
        if (items.length) pushLog(job, `配音已写入 ${items.length} 条${job.generateVoice ? "，确认后一起生成" : "（不生成音频）"}`);
    }

    let preflight = null;
    let blocked = "";
    try {
        preflight = await callTool("mochiani_preflight_generation", {
            ...workRef,
            taskType: "video",
            shotIds: [shotId],
        });
    } catch (error) {
        preflight = error.payload ?? { message: error.message };
        blocked = error.message;
        pushLog(job, `预检提示：${error.message}`);
    }
    job.preflight = preflight;
    job.stage = blocked ? "blocked" : "ready";
    if (blocked) job.error = blocked;
    else pushLog(job, "预检通过，等待确认后再花钱生成");
}

async function confirmCartonJob(job) {
    const { origin, pageId, projectId, projectName, workId, workName } = job.work;
    const workRef = { origin, pageId, projectId, projectName, workId, workName };
    job.stage = "submitting";

    // 配音先走：视频生成时会按「分镜现有配音」决定要不要补样音，顺序反了就得再生成一次。
    const voiceItems = Array.isArray(job.voiceItems) ? job.voiceItems : [];
    if (job.generateVoice && voiceItems.length) {
        pushLog(job, `先下发 ${voiceItems.length} 条配音`);
        try {
            /**
             * ⚠️ `items` 的每一项是 `{ shotId, itemIds }`（`itemIds` 是**数组**），
             * 不是 `{ itemId, characterId, text }` —— 后者会被 schema 的
             * `additionalProperties: false` 直接挡回来（报 Invalid arguments）。
             */
            const itemIds = voiceItems.map((item) => item.itemId).filter(Boolean);
            const receipt = await callTool("mochiani_generate_voiceovers", {
                ...workRef,
                shotIds: [job.nodeId],
                mode: "all",
                ...(itemIds.length ? { items: [{ shotId: job.nodeId, itemIds }] } : {}),
                idempotencyKey: stableUuid(`vogen:${job.id}`),
            });
            job.voiceReceipt = receipt;
            pushLog(job, "配音已受理（音频在 MochiAni 里出）");
        } catch (error) {
            job.warnings.push(`配音生成失败（视频照常下发）：${error.message}`);
            pushLog(job, `配音生成失败，继续视频：${error.message}`);
        }
    }

    pushLog(job, "已确认，下发视频生成");
    const receipt = await callTool("mochiani_generate_video", {
        ...workRef,
        shotId: job.nodeId,
        count: 1,
        ...(job.modelSwitched
            ? {
                  modelId: job.model?.id || undefined,
                  supplierId: job.model?.supplierId || undefined,
                  userExplicitlyRequestedModelOrChannelChange: true,
                  userRequest: `开源画布节点指定：${job.model?.key || job.model?.id || ""}`,
              }
            : {}),
        idempotencyKey: stableUuid(`gen:${job.id}`),
    });
    job.receipt = receipt;
    job.taskId = firstString(receipt, [/^task_?uuid$/i, /^task_?id$/i]) || "";
    pushLog(job, job.taskId ? `已受理，任务 ${job.taskId}` : "已受理，改为看分镜媒体");
    job.stage = "generating";
    startPolling(job);
    return job;
}

async function pollCartonJob(job) {
    const { origin, pageId, projectId, projectName, workId, workName } = job.work;
    const versions = await callTool("mochiani_get_shot_media_versions", {
        origin,
        pageId,
        projectId,
        projectName,
        workId,
        workName,
        shotIds: [job.nodeId],
    }).catch(() => null);
    const url = versions ? findVideoUrl(versions) : "";
    if (url) {
        job.videoUrl = url;
        job.stage = "done";
        job.error = "";
        pushLog(job, "视频已生成，可以回画布了");
        return "stop";
    }
    if (job.taskId) {
        const status = await callTool("mochiani_get_generation_task_status", {
            origin,
            pageId,
            workId,
            mediaType: "video",
            status: "all",
            taskIds: [job.taskId],
            limit: 5,
        }).catch(() => null);
        const failed = status ? collectStrings(status, (v) => /^(failed|failure|cancelled|canceled|rejected)$/i.test(v)).length > 0 : false;
        if (failed) {
            job.stage = "error";
            job.error = "MochiAni 侧标记这个任务失败了，先去作品里看报错，别直接重发";
            job.preflight = status;
            pushLog(job, job.error);
            return "stop";
        }
    }
    return "continue";
}

// -------------------------------------------------------------------- job queue

const jobs = new Map();
const timers = new Map();

function nowIso() {
    return new Date().toISOString();
}

function pushLog(job, message) {
    job.log.push({ at: nowIso(), message: String(message || "") });
    if (job.log.length > 120) job.log.splice(0, job.log.length - 120);
    job.updatedAt = nowIso();
}

function publicJob(job) {
    return {
        id: job.id,
        kind: job.kind,
        stage: job.stage,
        prompt: job.prompt,
        nodeId: job.nodeId,
        taskId: job.taskId,
        operationId: job.operationId,
        videoUrl: job.videoUrl,
        work: job.work,
        preflight: job.preflight,
        estimate: job.estimate,
        model: job.model,
        modelTarget: job.modelTarget || null,
        videoCategory: job.videoCategory ?? null,
        videoCategoryLabel: job.videoCategory == null ? "" : VIDEO_CATEGORY_LABEL[job.videoCategory] || "",
        imageCount: Array.isArray(job.images) ? job.images.length : 0,
        videoCount: Array.isArray(job.videos) ? job.videos.length : 0,
        audioCount: Array.isArray(job.audios) ? job.audios.length : 0,
        // carton 专有：关联上的素材、写进去的配音、以及补过名字之后真正发出去的分镜文案
        cast: job.cast || null,
        script: job.script || "",
        voiceCount: Array.isArray(job.voiceItems) ? job.voiceItems.length : 0,
        voiceItems: Array.isArray(job.voiceItems)
            ? job.voiceItems.map((item) => ({ characterName: item.characterName, text: item.text }))
            : [],
        warnings: job.warnings || [],
        error: job.error,
        createdAt: job.createdAt,
        updatedAt: job.updatedAt,
        log: job.log.slice(-30),
    };
}

function createJob(kind, prompt, page, extras = {}) {
    const id = `mj_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
    const job = {
        id,
        kind,
        prompt,
        stage: "planning",
        nodeId: "",
        taskId: "",
        operationId: "",
        videoUrl: "",
        work: { pageId: page.pageId, origin: page.origin, siteName: page.siteName || page.siteKind },
        preflight: null,
        estimate: null,
        model: null,
        modelTarget: null,
        // 用户在面板里选的「模型 / 渠道 / 参数 / 参考素材（图 / 视频 / 音频）」
        modelKey: String(extras.modelKey || "").trim(),
        channelId: String(extras.channelId || "").trim(),
        params: extras.params && typeof extras.params === "object" ? { ...extras.params } : {},
        /**
         * 视频生成模式（MochiAni 的 `specific_type`）：11=全能参考。
         * 空 = 不干预，沿用编辑器/节点当前模式。
         */
        videoCategory: extras.videoCategory == null || extras.videoCategory === "" ? null : Number(extras.videoCategory),
        images: Array.isArray(extras.images) ? extras.images : [],
        videos: Array.isArray(extras.videos) ? extras.videos : [],
        audios: Array.isArray(extras.audios) ? extras.audios : [],
        // carton（漫剧编辑器）专有：出场素材 / 配音 / 是否一起生成配音
        cast: extras.cast && typeof extras.cast === "object" ? extras.cast : null,
        voiceoverText: String(extras.voiceover || ""),
        generateVoice: extras.generateVoice !== false,
        script: "",
        voiceItems: [],
        warnings: [],
        receipt: null,
        error: "",
        createdAt: nowIso(),
        updatedAt: nowIso(),
        log: [],
        planExpiresAt: Date.now() + PLAN_TTL_MS,
    };
    jobs.set(id, job);
    return job;
}

function pruneJobs() {
    const cutoff = Date.now() - 6 * 60 * 60 * 1000;
    for (const [id, job] of jobs) {
        if (job.stage === "generating") continue;
        if (new Date(job.updatedAt).getTime() < cutoff) {
            jobs.delete(id);
            const timer = timers.get(id);
            if (timer) clearInterval(timer);
            timers.delete(id);
        }
    }
}

/**
 * 预检分两步：`readTargetContext`（要读页面，几秒）必须同步等，之后的重活
 * （建素材 / 传图 / 拉模型参数）可以放到后台跑。
 *
 * 为什么要拆：远程链路（Tailscale Funnel）上 `/api/plan` 经常被浏览器报成
 * `CORS 缺 ACAO + 408` —— 那不是 CORS 问题，是**响应迟迟没回来**（服务端还在算），
 * 反代/浏览器先放弃了。1.6.8 起默认「先回 job（stage=planning）再后台算」，
 * 前端本来就有 3s 一次的 job 轮询，日志会一点点刷出来。
 */
async function planJob(prompt, preferredPageId, extras = {}, options = {}) {
    if (!String(prompt || "").trim()) throw new BridgeError("指令不能为空", "EMPTY_PROMPT");
    const ctx = await readTargetContext(preferredPageId);
    const job = createJob(ctx.kind, String(prompt).trim(), ctx.page, extras);
    pushLog(job, `目标：${ctx.page.siteName || ctx.page.siteKind}（${ctx.kind === "canvas" ? "无限画布" : "漫剧编辑器"}）`);
    if (options.background) {
        job.stage = "planning";
        pushLog(job, "后台预检中…（每完成一步会在这里多一行）");
        void runPlanWork(job, ctx).catch(() => {});
        return job;
    }
    await runPlanWork(job, ctx);
    return job;
}

async function runPlanWork(job, ctx) {
    const startedAt = Date.now();
    try {
        return await jobScope.run(job, async () => {
            if (ctx.kind === "canvas") await planCanvasJob(job, ctx);
            else await planCartonJob(job, ctx);
            pushTimingSummary(job, startedAt);
            return job;
        });
    } catch (error) {
        job.stage = "error";
        job.error = describeCanvasError(error);
        pushLog(job, job.error);
        throw error;
    }
}

/**
 * 收尾打一行「时间都花哪了」。
 *
 * 只统计 MCP 往返，不含我们自己的 sleep —— 所以两者差得多时，说明瓶颈在「等页面」
 * （`waitCanvasIdle` / `waitNodeMedia`），而不是页面处理慢。排查提速时先看这一行。
 */
function pushTimingSummary(job, startedAt) {
    const total = Date.now() - startedAt;
    if (total < 1500) return;
    const rows = Object.entries(job.timing || {})
        .sort((a, b) => b[1].ms - a[1].ms)
        .slice(0, 5)
        .map(([name, stat]) => `${name.replace(/^mochiani_/, "")} ${(stat.ms / 1000).toFixed(1)}s×${stat.n}`);
    const calls = Object.values(job.timing || {}).reduce((sum, stat) => sum + stat.ms, 0);
    const waiting = Math.max(0, total - calls);
    const text = `⏱ 总共 ${(total / 1000).toFixed(1)}s｜接口 ${(calls / 1000).toFixed(1)}s · 等页面 ${(waiting / 1000).toFixed(1)}s${rows.length ? `｜${rows.join(" · ")}` : ""}`;
    pushLog(job, text);
    job.timingSummary = text;
}

async function confirmJob(job) {
    if (job.stage === "generating" || job.stage === "done") return job;
    if (job.stage !== "ready") throw new BridgeError(`当前状态是「${job.stage}」，不能下发`, "JOB_NOT_READY");
    job.error = "";
    return job.kind === "canvas" ? confirmCanvasJob(job) : confirmCartonJob(job);
}

function startPolling(job) {
    stopPolling(job.id);
    const deadline = Date.now() + JOB_TIMEOUT_MS;
    let busy = false;
    const tick = async () => {
        if (busy) return;
        busy = true;
        try {
            if (Date.now() > deadline) {
                job.stage = "error";
                job.error = "等待超时（1 小时）。视频可能还在 MochiAni 里跑，别重复下单。";
                pushLog(job, job.error);
                stopPolling(job.id);
                return;
            }
            const verdict = job.kind === "canvas" ? await pollCanvasJob(job) : await pollCartonJob(job);
            if (verdict === "stop") stopPolling(job.id);
        } catch (error) {
            pushLog(job, `轮询出错（继续等）：${error?.message || String(error)}`);
        } finally {
            busy = false;
        }
    };
    timers.set(job.id, setInterval(() => void tick(), POLL_MS));
    void tick();
}

function stopPolling(id) {
    const timer = timers.get(id);
    if (timer) clearInterval(timer);
    timers.delete(id);
}

function cancelJob(job) {
    stopPolling(job.id);
    job.stage = "cancelled";
    pushLog(job, "已停止本机轮询。MochiAni 那边的任务不会因此取消，也不会退点。");
    return job;
}

// ------------------------------------------------------------------ http glue

function cors(res) {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Private-Network", "true");
    res.setHeader("Access-Control-Allow-Methods", "GET,POST,DELETE,OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, X-Requested-With, X-Mochiani-Token");
    res.setHeader("Access-Control-Max-Age", "86400");
}

function send(res, status, body) {
    cors(res);
    res.statusCode = status;
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    const json = JSON.stringify(body);
    /**
     * 🔴 **大 JSON 必须压缩**（2026-12-06：`/api/models` 227 KB，公网 Tailscale Funnel 实测
     * 6 / 15 / 24 秒三次都不一样，抖得很厉害；浏览器在 body 传到一半断开时只会扔
     * `TypeError: Failed to fetch`，面板上就显示「模型 / 渠道：Failed to fetch」，
     * 而 /health、/api/context、/api/account 这些小响应一直是好的 —— 那个假象骗过我们一轮）。
     *
     * 227 KB → 压缩后约 20~30 KB，在 10~40 KB/s 的中继上差 7~10 倍。
     * 浏览器 `fetch` 会自动解压，前端一行都不用改；只压 `send()` 出来的 JSON，
     * 媒体流走的是另外的裸 write 分支，不受影响。
     */
    const acceptsGzip = res.mochianiAcceptsGzip === true;
    if (acceptsGzip && json.length >= 1024) {
        try {
            const zipped = gzipSync(Buffer.from(json, "utf8"));
            res.setHeader("Content-Encoding", "gzip");
            res.setHeader("Vary", "Accept-Encoding");
            res.setHeader("Content-Length", zipped.length);
            res.end(zipped);
            return;
        } catch {
            // 压缩失败就老实发原文，别把接口弄挂。
            res.removeHeader("Content-Encoding");
            res.removeHeader("Vary");
        }
    }
    res.end(json);
}

function readBody(req) {
    return new Promise((resolve) => {
        const chunks = [];
        req.on("data", (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
        req.on("end", () => {
            const raw = Buffer.concat(chunks).toString("utf8").trim();
            if (!raw) return resolve({});
            try {
                resolve(JSON.parse(raw));
            } catch {
                resolve({});
            }
        });
        req.on("error", () => resolve({}));
    });
}

async function handleAccount(query) {
    try {
        const ctx = await readTargetContext(query.pageId || "");
        if (ctx.kind !== "canvas") return { ok: false, error: "余额读取只支持无限画布页面" };
        const data = await callTool("mochiani_canvas_account_context", { pageId: ctx.pageId, origin: ctx.origin });
        return {
            ok: true,
            user: data?.user?.nickname || "",
            points: data?.user?.pointSummary || null,
            source: data?.source || "",
        };
    } catch (error) {
        return { ok: false, code: error.code || "ACCOUNT_FAILED", error: error.message };
    }
}

/** `model_options` 的数组可能叫 options / list / models，取第一个有内容的；都没有就是空。 */
function readOptionList(payload) {
    for (const candidate of [payload?.options, payload?.list, payload?.models]) {
        if (Array.isArray(candidate) && candidate.length) return candidate;
    }
    return [];
}

/**
 * `model_controls.editableParameters` → `{ 参数键: [{label,value,priceRatio}] }`。
 *
 * 🔴 这是**唯一**能拿到完整参数表的地方。MochiAni 的画幅（`model_size`）挂在**模型**的
 * `modelSize` 逗号串上，由它前端在 `configInfo` 缺这一项时临时合进去；而 `model_options`
 * 和渠道 `configInfo` 里都没有这一项 —— 所以只看 `configInfo` 的画幅选择器会凭空消失
 * （`Seedance2.0 fast` 的 AL 线路、`Wan3.0` 的阿里云线路全是这种情况）。
 */
function readParamOptions(controls) {
    const out = {};
    const list = Array.isArray(controls?.editableParameters) ? controls.editableParameters : [];
    for (const item of list) {
        const key = String(item?.key || "").trim();
        const options = Array.isArray(item?.options) ? item.options : [];
        if (!key || !options.length) continue;
        const normalized = options
            .map((option) => {
                const value = String(option?.value ?? option?.label ?? "").trim();
                const label = String(option?.label ?? option?.value ?? "").trim() || value;
                return { label, value, priceRatio: Number(option?.priceRatio) || 1 };
            })
            .filter((option) => option.value);
        if (normalized.length) out[key] = normalized;
    }
    return out;
}

/**
 * 真实模型目录 —— 面板要像「视频生成窗口」那样先选模型/渠道，就必须读 MochiAni 自己的
 * model_options，不能凭模型名猜（46 个模型里有同名不同 id 的）。
 *
 * model_options 只认 nodeId：画布上没有视频节点时临时建一个当探针（不生成、不花钱），
 * 面板后续把 nodeId 回传给 /api/plan 就能直接复用，不会留一堆空节点。
 */
async function handleModels(query) {
    try {
        const ctx = await readTargetContext(query.pageId || "");
        if (ctx.kind !== "canvas") {
            // 漫剧编辑器没有 `model_options`，模型目录从 generation_settings 的
            // `video.available_options` 拼（一条 = 模型 × 渠道，带 MochiAni 自己的参数与指标）。
            const settings = await readGenerationSettings(ctx.pageId, ctx.origin);
            const video = settingsSection(settings, "video");
            const models = buildCartonVideoModels(video);
            if (!models.length) {
                return { ok: false, code: "NO_CARTON_MODELS", error: "读到了漫剧编辑器，但视频模型目录是空的（去编辑器里看一眼当前模型）" };
            }
            const currentModelKey = video?.model_id ? `${CARTON_MODEL_PREFIX}${video.model_id}` : "";
            /**
             * 「生成模式」候选：优先用设置里直接给的 `video_categories`（原生面板口径），
             * 没有就从模型目录里实际出现的分类倒推 —— 没出现的模式不给，免得选了没模型。
             */
            const nativeCategories = Array.isArray(video?.video_categories) ? video.video_categories : [];
            const categoryKeys = [...new Set(models.map((item) => item.specificType).filter((value) => value != null))].sort((a, b) => a - b);
            const videoCategories = nativeCategories.length
                ? nativeCategories.map((item) => ({
                      key: Number(item?.key ?? item?.value ?? item?.specific_type),
                      label: String(item?.label || VIDEO_CATEGORY_LABEL[Number(item?.key ?? item?.value)] || ""),
                      compatible: item?.compatible !== false,
                      reason: String(item?.reason || ""),
                  }))
                : categoryKeys.map((key) => ({
                      key,
                      label: VIDEO_CATEGORY_LABEL[key] || `分类 ${key}`,
                      compatible: true,
                      modelCount: models.filter((item) => item.specificType === key).length,
                  }));
            const currentCategory =
                video?.active_video_category != null
                    ? Number(video.active_video_category)
                    : (videoCategories.find((item) => item.key === models.find((m) => m.modelKey === currentModelKey)?.specificType)?.key ?? null);
            return {
                ok: true,
                kind: "carton",
                models,
                videoCategories,
                activeVideoCategory: currentCategory,
                current: {
                    modelKey: currentModelKey,
                    channelId: String(video?.supplier_id || ""),
                    params: normalizeDefaultParams(video?.selected_config),
                },
                work: {
                    projectId: String(settings?.project?.id || ""),
                    projectName: String(settings?.project?.title || ""),
                    workId: String(settings?.work?.id || ""),
                    workName: String(settings?.work?.title || ""),
                },
            };
        }
        const { pageId, origin } = ctx;
        const read = await canvasRead(pageId, origin);
        const existing = pickVideoNode(read);
        let nodeId = String(query.nodeId || "") || String(existing?.id || "");
        let probeCreated = false;
        if (!nodeId) {
            const position = nextNodePosition(read);
            const created = await callTool("mochiani_canvas_create_nodes", {
                pageId,
                origin,
                expectedRevision: read.revision,
                idempotencyKey: randomUUID(),
                nodes: [{ kind: "video", x: position.x, y: position.y }],
            });
            nodeId = pickNodeId(created);
            probeCreated = Boolean(nodeId);
        }
        if (!nodeId) return { ok: false, error: "画布上没有视频节点，临时建一个也没成功" };

        // ⚠️ MochiAni 的 model_options 是从「已挂载的生成面板」里读的，不是现成的接口。
        // 节点在视口外（画布做了虚拟化）或页面被浏览器挂起时，panelMounted=false、
        // options=[] —— 这时**不是没有模型**。按 MCP 自己的建议先 locate_node 把节点
        // 挪进视口、唤醒面板，再重读一次；还是空就明确报错，别让面板安静地留个空下拉。
        let options = await callTool("mochiani_canvas_model_options", { pageId, origin, nodeId });
        let controls = await callTool("mochiani_canvas_model_controls", { pageId, origin, nodeId }).catch(() => null);

        /**
         * 空目录 ≠ 没模型。实测最常见的两种情况：
         *  ① 桥跑久了，MCP 侧还捏着旧的页面会话 —— 节点 id 对得上，读出来却是空数组。
         *     （重启桥立刻恢复 44 个模型，所以这是**会话陈旧**，不是页面本身的问题。）
         *  ② 视频节点在视口外 / 页面被浏览器挂起，生成面板没挂载。
         * 所以先掐掉 MCP 连接重连一次（不重启进程），还空再去 locate 唤醒面板。
         */
        let wokePanel = false;
        let reconnected = false;
        if (!readOptionList(options).length) {
            resetClient("模型目录为空，掐掉 MCP 连接重读一次");
            reconnected = true;
            try {
                options = await callTool("mochiani_canvas_model_options", { pageId, origin, nodeId });
                controls = await callTool("mochiani_canvas_model_controls", { pageId, origin, nodeId }).catch(() => null);
            } catch {
                // 重连也读不到就往下走 locate，别在这里抛 —— 报错文案要能同时覆盖两种情况。
            }
        }
        if (!readOptionList(options).length) {
            wokePanel = true;
            try {
                await callTool("mochiani_canvas_locate_node", { pageId, origin, nodeId });
            } catch (error) {
                // locate 需要页面回执。超时 = 浏览器把 MochiAni 那个标签页挂起了（冻结的后台页
                // 不跑 JS），纯读还能拿到缓存，所以只有这一步会超时。
                if (/超时|timeout|暂停|suspend/i.test(String(error?.message || ""))) {
                    return {
                        ok: false,
                        code: "PAGE_SUSPENDED",
                        error: "MochiAni 页面被浏览器挂起了，模型目录读不到。切到那个标签页点一下（或刷新）再点「重新读取」。",
                        nodeId,
                        probeCreated,
                    };
                }
                throw error;
            }
            await sleep(400);
            options = await callTool("mochiani_canvas_model_options", { pageId, origin, nodeId });
            controls = await callTool("mochiani_canvas_model_controls", { pageId, origin, nodeId }).catch(() => null);
        }
        const models = readOptionList(options);
        if (!models.length) {
            return {
                ok: false,
                code: "MODEL_OPTIONS_EMPTY",
                error: reconnected
                    ? "MochiAni 的模型目录读出来是空的（已自动重连 + 定位节点重试过）。去 MochiAni 页面看一眼那个视频节点的模型/渠道还在不在，然后点「重新读取」。"
                    : "MochiAni 读到了生成面板，但模型目录是空的：去看一眼那个视频节点当前的模型/渠道还在不在。",
                nodeId,
                probeCreated,
                revision: String(options?.revision || read.revision || ""),
            };
        }
        return {
            ok: true,
            nodeId,
            probeCreated,
            wokePanel,
            reconnected,
            revision: String(options?.revision || read.revision || ""),
            models,
            panel: controls?.panelMounted
                ? {
                      modelKey: controls.modelKey,
                      modelId: String(controls.modelId || ""),
                      channelId: String(controls.channelId || ""),
                      configParams: controls.configParams || {},
                      /** 节点当前模型/渠道的**完整**参数候选（含 `configInfo` 里没有的画幅）。 */
                      editableParameters: readParamOptions(controls),
                      videoCategories: controls.videoCategories || [],
                      activeVideoCategory: controls.activeVideoCategory ?? null,
                      channelAvailability: controls.channelAvailability || [],
                  }
                : null,
        };
    } catch (error) {
        return { ok: false, code: error.code || "MODELS_FAILED", error: error.message };
    }
}

/** 参数探测按节点排队：并发 `configure_model` 会互相踩 revision / configToken。 */
const paramQueues = new Map();
function serializeByNode(nodeId, task) {
    const previous = paramQueues.get(nodeId) || Promise.resolve();
    const next = previous.then(task, task);
    paramQueues.set(
        nodeId,
        next.catch(() => null),
    );
    return next;
}

/**
 * 按「用户选的模型 / 渠道 / 生成模式」回读节点上真实的参数表。
 *
 * 🔴 为什么非要多打这一趟：`configInfo` 只管渠道级参数，**画幅不在里面**（见 `readParamOptions`）。
 * 完整参数表只存在于 `model_controls.editableParameters`，而它描述的是「节点当前那套模型/渠道」——
 * 所以想查「用户选的这套」有什么参数，只能先把节点切过去再读回来。
 *
 * 顺序照 `applyModelConfig`：生成模式 → 模型 → 渠道（换模式会把模型整套重置）。
 * 每一步都容错：切不动只记 warning，仍然把当前参数表返给面板，别让选择器整个空掉。
 */
async function handleParams(query) {
    try {
        const ctx = await readTargetContext(query.pageId || "");
        if (ctx.kind !== "canvas") {
            return {
                ok: false,
                code: "NOT_CANVAS",
                error: "只有无限画布这条链路需要参数探测（漫剧编辑器的参数在模型目录的 configInfo 里）",
            };
        }
        const { pageId, origin } = ctx;
        const read = await canvasRead(pageId, origin);
        const existing = pickVideoNode(read);
        let nodeId = String(query.nodeId || "").trim() || String(existing?.id || "");
        let probeCreated = false;
        if (!nodeId) {
            const position = nextNodePosition(read);
            const created = await callTool("mochiani_canvas_create_nodes", {
                pageId,
                origin,
                expectedRevision: read.revision,
                idempotencyKey: randomUUID(),
                nodes: [{ kind: "video", x: position.x, y: position.y }],
            });
            nodeId = pickNodeId(created);
            probeCreated = Boolean(nodeId);
        }
        if (!nodeId) return { ok: false, code: "NO_VIDEO_NODE", error: "画布上没有视频节点，临时建一个也没成功" };

        return await serializeByNode(nodeId, async () => {
            let controls = await waitPanelControls(pageId, origin, nodeId, 20000);
            const applied = [];
            const warnings = [];
            const step = async (payload, label) => {
                try {
                    await callTool("mochiani_canvas_configure_model", {
                        pageId,
                        origin,
                        expectedRevision: String(controls?.revision || ""),
                        idempotencyKey: randomUUID(),
                        nodeId,
                        expectedConfig: String(controls?.configToken || ""),
                        ...payload,
                    });
                    controls = await waitPanelControls(pageId, origin, nodeId, 15000);
                    applied.push(label);
                } catch (error) {
                    warnings.push(`${label}没成功（${error?.message || error}）`);
                }
            };

            const wantedCategory = query.videoCategory == null || query.videoCategory === "" ? null : Number(query.videoCategory);
            if (wantedCategory != null && String(controls.activeVideoCategory ?? "") !== String(wantedCategory)) {
                const hit = (controls.videoCategories || []).find((item) => Number(item.key) === wantedCategory);
                if (hit && hit.compatible === false) {
                    warnings.push(`「${hit.label}」当前不可用（${hit.reason || "渠道不支持"}），沿用原模式`);
                } else {
                    await step({ action: "video_category", value: String(wantedCategory) }, `生成模式切到 ${hit?.label || wantedCategory}`);
                }
            }

            const wantedModel = String(query.modelKey || "").trim();
            if (wantedModel && wantedModel !== String(controls.modelKey || "")) {
                await step({ action: "model", value: wantedModel }, `模型切到 ${wantedModel}`);
            }

            const wantedChannel = String(query.channelId || "").trim();
            if (wantedChannel && wantedChannel !== String(controls.channelId || "")) {
                await step({ action: "channel", value: wantedChannel }, `渠道切到 ${wantedChannel}`);
            }

            return {
                ok: true,
                nodeId,
                probeCreated,
                modelKey: String(controls.modelKey || ""),
                modelId: String(controls.modelId || ""),
                channelId: String(controls.channelId || ""),
                activeVideoCategory: controls.activeVideoCategory ?? null,
                params: controls.configParams || {},
                options: readParamOptions(controls),
                categories: controls.videoCategories || [],
                applied,
                warnings,
            };
        });
    } catch (error) {
        return { ok: false, code: error?.code || "PARAMS_FAILED", error: error?.message || String(error) };
    }
}

/** 令牌可以走 `x-mochiani-token` 头、`Authorization: Bearer`，或 `?token=`（方便直接贴 URL）。 */
function readRequestToken(req, url) {
    const header = String(req.headers["x-mochiani-token"] || "").trim();
    if (header) return header;
    const auth = String(req.headers["authorization"] || "").trim();
    if (/^bearer\s+/i.test(auth)) return auth.replace(/^bearer\s+/i, "").trim();
    return String(url.searchParams.get("token") || "").trim();
}

/**
 * 读当前页面上下文，返回 `{status, body}` 而不是直接写响应 —— `/api/context` 与
 * `/api/bootstrap` 共用（聚合接口里它还要决定后续 account/models 用哪个 pageId）。
 */
async function buildContextResult(pageIdRaw) {
    try {
        const ctx = await readTargetContext(pageIdRaw || "");
        const body = { ok: true, kind: ctx.kind, pages: ctx.pages, target: describePage(ctx.page) };
        if (ctx.kind === "canvas") {
            const read = await canvasRead(ctx.pageId, ctx.origin);
            body.work = { workId: read?.workId || "", nodeCount: read?.totalNodes ?? 0, revision: read?.revision || "" };
        } else {
            const summary = await callTool("mochiani_get_work_summary", { pageId: ctx.pageId, origin: ctx.origin });
            const identity = readWorkIdentity(summary);
            body.work = {
                projectId: identity.projectId,
                projectName: identity.projectName,
                workId: identity.workId,
                workName: identity.workName,
            };
        }
        return { status: 200, body };
    } catch (error) {
        let pages = [];
        try {
            pages = (await listPages()).map(describePage);
        } catch {
            pages = [];
        }
        return {
            status: 409,
            body: { ok: false, code: error.code || "CONTEXT_FAILED", error: error.message, detail: error.payload ?? null, pages },
        };
    }
}

async function handle(req, res) {
    // 让 send() 知道能不能 gzip（见 send() 里那段：/api/models 227 KB 走公网会拖到 20 秒以上）。
    res.mochianiAcceptsGzip = /\bgzip\b/i.test(String(req.headers["accept-encoding"] || ""));
    if (req.method === "OPTIONS") {
        cors(res);
        res.statusCode = 204;
        res.end();
        return;
    }
    const url = new URL(req.url || "/", `http://${HOST}:${PORT}`);
    const pathname = url.pathname.replace(/\/+$/, "") || "/";
    const isHealth = req.method === "GET" && (pathname === "/" || pathname === "/health");

    // 设了令牌就除了 /health 全要验：健康检查留在外面，画布那边才能区分
    // 「桥没开」和「桥开着但令牌不对」。
    if (TOKEN && !isHealth && readRequestToken(req, url) !== TOKEN) {
        send(res, 401, {
            ok: false,
            code: "UNAUTHORIZED",
            error: "本机桥开启了访问令牌：地址里要带 ?token=…（或在节点里直接填 https://你的域名/?token=你的令牌）",
        });
        return;
    }

    if (isHealth) {
        pruneJobs();
        send(res, 200, {
            ok: true,
            service: "mochiani-canvas-bridge",
            version: BRIDGE_VERSION,
            mcp: { ...mcpState, root: MCP_ROOT, url: MCP_URL },
            pollMs: POLL_MS,
            jobs: jobs.size,
            authRequired: Boolean(TOKEN),
            hint: TOKEN ? "远程模式：地址需带 ?token=…" : "画布侧默认连 http://127.0.0.1:17399",
        });
        return;
    }

    // 诊断用：睡 N 毫秒再回。用来量「公网反代到底能等多久」（浏览器侧报的是 CORS/408，
    // 实际是反代等不及）。例：/api/__sleep?ms=45000&token=…
    if (req.method === "GET" && pathname === "/api/__sleep") {
        const ms = Math.min(600000, Math.max(0, Number(url.searchParams.get("ms") || 1000) || 0));
        const t0 = Date.now();
        await new Promise((resolve) => setTimeout(resolve, ms));
        send(res, 200, { ok: true, requestedMs: ms, sleptMs: Date.now() - t0 });
        return;
    }

    if (req.method === "GET" && pathname === "/api/context") {
        const result = await buildContextResult(url.searchParams.get("pageId") || "");
        send(res, result.status, result.body);
        return;
    }

    /**
     * 一次把「首屏要的东西」全拿回来（context + account + models，可选 job）。
     *
     * 起因：节点一挂载要打 4 个接口（health → context → account → models → jobs），
     * 公网 Tailscale Funnel 每个冷连接 TLS 握手 ~1.9s、热连接每次往返 ~0.5s，
     * 串起来就是四五秒的「点开节点先转圈」。合并成 1 次往返后只剩一个 RTT，
     * 内部仍按依赖顺序走：先定页面（context），再并行取 account / models / job。
     */
    if (req.method === "GET" && pathname === "/api/bootstrap") {
        const startedAt = Date.now();
        const context = await buildContextResult(url.searchParams.get("pageId") || "");
        const pageId = context.body?.target?.pageId || "";
        const nodeId = url.searchParams.get("nodeId") || "";
        const jobId = url.searchParams.get("jobId") || "";
        const settle = (promise, code) => promise
            .then((body) => body)
            .catch((error) => ({ ok: false, code: error?.code || code, error: error?.message || String(error) }));
        const [account, models, job] = await Promise.all([
            settle(handleAccount({ pageId }), "ACCOUNT_FAILED"),
            settle(handleModels({ pageId, nodeId }), "MODELS_FAILED"),
            jobId
                ? Promise.resolve(jobs.get(jobId) ? { ok: true, job: publicJob(jobs.get(jobId)) } : { ok: false, code: "NO_JOB", error: "没有这个任务" })
                : Promise.resolve(null),
        ]);
        send(res, 200, {
            ok: true,
            health: {
                ok: true,
                service: "mochiani-canvas-bridge",
                version: BRIDGE_VERSION,
                mcp: { ...mcpState, root: MCP_ROOT, url: MCP_URL },
                pollMs: POLL_MS,
                jobs: jobs.size,
                authRequired: Boolean(TOKEN),
            },
            /**
             * 🔴 这里必须发 `context.body`，**不能**发 `buildContextResult()` 的整个返回。
             *
             * 那个返回是 `{status, body}`（给 `/api/context` 的 `send(res, status, body)` 用的）。
             * 直接塞进来就多了一层壳：前端 `refreshContext()` 读 `data.ok` 拿到的是 `undefined`，
             * 于是每次都走 "读不到当前页面" 分支 —— 而用户点「刷新」走的是单层 `/api/context`，
             * 又一切正常。表现就是「MochiAni 节点第一次打开报黄色错、刷新一下才读到页面」。
             * HTTP 状态另开 `contextStatus` 字段留给排查用。
             */
            context: context.body,
            contextStatus: context.status,
            account,
            models,
            ...(job ? { job } : {}),
            ms: Date.now() - startedAt,
        });
        return;
    }

    if (req.method === "GET" && pathname === "/api/account") {
        send(res, 200, await handleAccount({ pageId: url.searchParams.get("pageId") || "" }));
        return;
    }

    if (req.method === "GET" && pathname === "/api/models") {
        const body = await handleModels({
            pageId: url.searchParams.get("pageId") || "",
            nodeId: url.searchParams.get("nodeId") || "",
        });
        send(res, body.ok ? 200 : 409, body);
        return;
    }

    if (req.method === "GET" && pathname === "/api/params") {
        const body = await handleParams({
            pageId: url.searchParams.get("pageId") || "",
            nodeId: url.searchParams.get("nodeId") || "",
            modelKey: url.searchParams.get("modelKey") || "",
            channelId: url.searchParams.get("channelId") || "",
            videoCategory: url.searchParams.get("videoCategory"),
        });
        send(res, body.ok ? 200 : 409, body);
        return;
    }

    // 整理画布：把撞在一起的节点挪开（发送时只自动检查「刚发的这一批」，历史遗留靠这个收拾）
    if (req.method === "POST" && pathname === "/api/tidy") {
        const body = await readBody(req);
        try {
            const ctx = await readTargetContext(body.pageId ? String(body.pageId) : "");
            if (ctx.kind !== "canvas") {
                send(res, 409, { ok: false, error: "只有「无限画布」能整理节点排版，漫剧编辑器不走这套" });
                return;
            }
            const result = await tidyCanvasOverlaps(ctx.pageId, ctx.origin);
            send(res, 200, { ok: true, pageId: ctx.pageId, moved: result.moved, rounds: result.rounds });
        } catch (error) {
            send(res, 502, { ok: false, code: error.code || "TIDY_FAILED", error: describeCanvasError(error), detail: error.payload ?? null });
        }
        return;
    }

    if (req.method === "POST" && pathname === "/api/plan") {
        const body = await readBody(req);
        try {
            const job = await planJob(body.prompt, body.pageId ? String(body.pageId) : "", {
                modelKey: body.modelKey,
                channelId: body.channelId,
                params: body.params,
                images: body.images,
                videos: body.videos,
                audios: body.audios,
                // 视频生成模式（11=全能参考）；不传就沿用页面当前模式
                videoCategory: body.videoCategory,
                // 漫剧编辑器：出场素材（名字数组）+ 配音台词 + 是否一起生成配音
                cast: body.cast,
                voiceover: body.voiceover,
                generateVoice: body.generateVoice,
                // 同步模式（老行为）：`?sync=1`。默认后台跑，避免公网链路把长请求掐成 408。
            }, { background: !body.sync });
            send(res, 200, { ok: true, pending: job.stage === "planning", job: publicJob(job) });
        } catch (error) {
            send(res, 502, { ok: false, code: error.code || "PLAN_FAILED", error: describeCanvasError(error), detail: error.payload ?? null });
        }
        return;
    }

    const jobMatch = pathname.match(/^\/api\/jobs\/([^/]+)(\/confirm|\/cancel)?$/);
    if (jobMatch) {
        const job = jobs.get(jobMatch[1]);
        if (!job) {
            send(res, 404, { ok: false, error: "没有这个任务" });
            return;
        }
        if (jobMatch[2] === "/confirm" && req.method === "POST") {
            try {
                const done = await confirmJob(job);
                send(res, 200, { ok: true, job: publicJob(done) });
            } catch (error) {
                send(res, 502, { ok: false, code: error.code || "CONFIRM_FAILED", error: error.message, detail: error.payload ?? null, job: publicJob(job) });
            }
            return;
        }
        if (jobMatch[2] === "/cancel" && req.method === "POST") {
            send(res, 200, { ok: true, job: publicJob(cancelJob(job)) });
            return;
        }
        if (!jobMatch[2] && req.method === "GET") {
            send(res, 200, { ok: true, job: publicJob(job) });
            return;
        }
        send(res, 405, { ok: false, error: "method not allowed" });
        return;
    }

    if (req.method === "GET" && pathname === "/api/jobs") {
        pruneJobs();
        const list = [...jobs.values()].sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1)).map(publicJob);
        send(res, 200, { ok: true, jobs: list });
        return;
    }

    // 列出「MochiAni 那边已有、可以拉回我们画布」的媒体（只读，不生成不花钱）。
    // 画布口径列 canvas 节点；漫剧口径列素材图 / 分镜图 / 分镜视频。
    // 前端拿到 items 后按需逐条走 `/api/asset-media` 取字节，不在这一发里塞图片数据。
    if (req.method === "GET" && pathname === "/api/assets") {
        try {
            const ctx = await readTargetContext(url.searchParams.get("pageId") || "");
            const scope = String(url.searchParams.get("scope") || "all"); // all | canvas | character | scene | prop | shot-image | shot-video
            const items = ctx.kind === "canvas"
                ? await listCanvasAssets(ctx)
                : await listCartonAssets(ctx);
            const filtered = scope === "all" ? items : items.filter((item) => item.scope === scope || item.kind === scope);
            send(res, 200, { ok: true, kind: ctx.kind, scope, items: filtered });
        } catch (error) {
            send(res, 200, { ok: false, code: error.code || "ASSETS_FAILED", error: describeCanvasError(error), detail: error.payload ?? null });
        }
        return;
    }

    // 取单个资产的字节（桥代下，绕开 CDN 鉴权 / 跨域）。前端拿 blob 后自己 `uploadMediaFile`。
    //
    // 入参二选一：
    //   · `url=`       —— 已知媒体地址（画布节点、分镜视频已解析出的地址）
    //   · `shotId=`    —— 只给分镜 id，桥现去 `get_shot_media_versions` 解析出视频地址再下
    // 另带 `kind=image|video`。
    if (req.method === "GET" && pathname === "/api/asset-media") {
        let target = String(url.searchParams.get("url") || "").trim();
        const shotId = String(url.searchParams.get("shotId") || "").trim();
        const kind = String(url.searchParams.get("kind") || "image");
        const fail = (status, message) => {
            cors(res);
            res.statusCode = status;
            res.setHeader("Content-Type", "application/json; charset=utf-8");
            res.setHeader("Cache-Control", "no-store");
            res.end(JSON.stringify({ ok: false, error: message }));
        };
        // 只给了 shotId：先解析出真实视频地址
        if (!target && shotId) {
            try {
                const ctx = await readTargetContext(url.searchParams.get("pageId") || "");
                if (ctx.kind !== "carton") return fail(400, "分镜只在漫剧编辑器下有效");
                const summary = await callTool("mochiani_get_work_summary", { pageId: ctx.pageId, origin: ctx.origin });
                const identity = readWorkIdentity(summary);
                if (!identity.workId) return fail(200, "读不到作品 ID，先把漫剧编辑器页面切到前台");
                const versions = await callTool("mochiani_get_shot_media_versions", {
                    pageId: ctx.pageId,
                    origin: ctx.origin,
                    projectId: identity.projectId,
                    projectName: identity.projectName,
                    workId: identity.workId,
                    workName: identity.workName,
                    shotIds: [shotId],
                }).catch(() => null);
                target = versions ? findVideoUrl(versions) : "";
                if (!target) return fail(200, "这个分镜还没有可下载的视频（可能还在生成，或只出了图）");
            } catch (error) {
                return fail(200, `解析分镜视频失败：${describeCanvasError(error)}`);
            }
        }
        if (!target) return fail(400, "缺 url 或 shotId");
        // 内联数据（MochiAni 的 get_asset_images 可能直接回 data URL）——原样吐回字节。
        if (target.startsWith("data:")) {
            const decoded = decodeDataUrl(target, kind);
            if (!decoded) return fail(400, "data URL 解不开");
            cors(res);
            res.statusCode = 200;
            res.setHeader("Content-Type", decoded.mime);
            res.setHeader("Content-Length", decoded.buffer.length);
            res.setHeader("Cache-Control", "no-store");
            res.end(decoded.buffer);
            return;
        }
        try {
            const upstream = await fetch(target, { redirect: "follow", signal: AbortSignal.timeout(180000) });
            if (!upstream.ok) return fail(200, `上游返回 HTTP ${upstream.status}`);
            const buffer = Buffer.from(await upstream.arrayBuffer());
            if (!buffer.length) return fail(200, "上游返回 0 字节");
            cors(res);
            res.statusCode = 200;
            res.setHeader("Content-Type", upstream.headers.get("content-type") || (kind === "video" ? "video/mp4" : "image/png"));
            res.setHeader("Content-Length", buffer.length);
            res.setHeader("Cache-Control", "no-store");
            res.end(buffer);
        } catch (error) {
            return fail(200, `取资产字节失败：${error.message}`);
        }
        return;
    }

    // 按素材 / 分镜 ID 现取真实图片字节（carton 口径）。
    //
    // `get_asset_images` / `get_storyboard_images` 是「读给视觉模型看」的工具：图以
    // `{type:"image", mimeType, data:base64}` 块回来（不是 URL）。这里把第一个 image 块
    // 直接吐成二进制流，前端拿 blob 交给 `uploadMediaFile` 落成我们画布的节点。
    // 入参：kind=asset|shot，id=<assetId|shotId>，frame=first|last（仅 shot 用）。
    if (req.method === "GET" && pathname === "/api/asset-image") {
        const fail = (status, message) => {
            cors(res);
            res.statusCode = status;
            res.setHeader("Content-Type", "application/json; charset=utf-8");
            res.setHeader("Cache-Control", "no-store");
            res.end(JSON.stringify({ ok: false, error: message }));
        };
        const targetKind = String(url.searchParams.get("kind") || "asset");
        const id = String(url.searchParams.get("id") || "").trim();
        const frame = String(url.searchParams.get("frame") || "");
        if (!id) return fail(400, "缺 id");
        try {
            const ctx = await readTargetContext(url.searchParams.get("pageId") || "");
            if (ctx.kind === "canvas") return fail(400, "无限画布的图请走 /api/asset-media（节点自带 URL）");
            const args = { pageId: ctx.pageId, origin: ctx.origin };
            let name = "mochiani_get_asset_images";
            if (targetKind === "shot") {
                name = "mochiani_get_storyboard_images";
                args.shotIds = [id];
                if (frame) args.frame = frame;
            } else {
                args.assets = [{ assetType: String(url.searchParams.get("assetType") || "character"), assetId: id }];
            }
            const res2 = await callToolContent(name, args);
            const blocks = Array.isArray(res2?.content) ? res2.content : [];
            const image = blocks.find((block) => block?.type === "image" && block.data);
            if (!image) {
                const text = contentText(res2);
                return fail(200, `没取到图片（${text.slice(0, 120) || "空回执"}）`);
            }
            const buffer = Buffer.from(String(image.data), "base64");
            cors(res);
            res.statusCode = 200;
            res.setHeader("Content-Type", image.mimeType || "image/png");
            res.setHeader("Content-Length", buffer.length);
            res.setHeader("Cache-Control", "no-store");
            res.end(buffer);
        } catch (error) {
            return fail(200, `取图片失败：${describeCanvasError(error)}`);
        }
        return;
    }

    // 调试用：直调任意 MochiAni 工具（仅本机监听）。
    if (req.method === "POST" && pathname === "/api/tool") {
        const body = await readBody(req);
        if (!body?.name) {
            send(res, 400, { ok: false, error: "缺 name" });
            return;
        }
        try {
            const data = await callTool(String(body.name), body.args || {});
            send(res, 200, { ok: true, data });
        } catch (error) {
            send(res, 200, { ok: false, code: error.code || "TOOL_ERROR", error: error.message, detail: error.payload ?? null });
        }
        return;
    }

    send(res, 404, { ok: false, error: "not found" });
}

/**
 * 请求访问日志：只记 `/api/*`，一行一条（状态 + 耗时 + 请求体大小）。
 * 起因：远程（Tailscale Funnel）报 `CORS 缺 ACAO + 408`，但那是**响应根本没回来**
 * —— 浏览器把网络层的失败一律报成 CORS。有了这行日志才能区分
 * 「请求没到桥」/「到了桥、桥算太久」/「桥回了但反代等不及」。
 */
function formatBytes(size) {
    const n = Number(size);
    if (!Number.isFinite(n) || n <= 0) return "0B";
    if (n < 1024) return `${n}B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)}KB`;
    return `${(n / 1024 / 1024).toFixed(2)}MB`;
}

const server = http.createServer((req, res) => {
    const startedAt = Date.now();
    const apiPath = String(req.url || "/").split("?")[0];
    if (apiPath.startsWith("/api/")) {
        res.on("finish", () => {
            const ms = Date.now() - startedAt;
            const slow = ms > 8000 ? " ⚠️慢（反代可能等不及）" : "";
            console.log(
                `[bridge] ${req.method} ${apiPath} -> ${res.statusCode} ${ms}ms 请求体${formatBytes(req.headers["content-length"])}${slow}`,
            );
        });
    }
    handle(req, res).catch((error) => send(res, 500, { ok: false, error: error?.message || String(error) }));
});

// 公网反代链路慢的时候，node 自己的 300s 上限会先掐掉长请求并发 408（而且不带 CORS 头）。
// 放宽到 15 分钟，真正「跑太久」交给前端自己的 busy 状态去提示。
server.requestTimeout = 15 * 60 * 1000;
server.headersTimeout = 120 * 1000;
server.keepAliveTimeout = 65 * 1000;

/**
 * 探针模式：`MOCHIANI_BRIDGE_NO_LISTEN=1` 时只把函数加载进来、不起监听也不连 MCP，
 * 供 `probe-*.mjs` 直接 import 纯函数做离线校验（例如 carton 的模型/素材解析）。
 */
if (process.env.MOCHIANI_BRIDGE_NO_LISTEN === "1") {
    console.log("[mochiani-bridge] probe 模式：不监听端口");
} else {
    server.listen(PORT, HOST, () => {
        console.log(`[mochiani-bridge] listening http://${HOST}:${PORT}`);
        console.log(`[mochiani-bridge] MCP root: ${MCP_ROOT}`);
        console.log(
            TOKEN
                ? "[mochiani-bridge] 远程模式：已启用访问令牌（画布地址要带 ?token=…）"
                : "[mochiani-bridge] 本机模式：无鉴权。若要暴露到公网，请设置 MOCHIANI_BRIDGE_TOKEN",
        );
        if (process.env.MOCHIANI_BRIDGE_LAZY === "1") {
            // 部署形态（服务器上先起桥、MochiAni 后登录）用：不在启动时就抢 MCP 会话。
            console.log("[mochiani-bridge] lazy 模式：等第一次调用接口时再连 MCP");
            return;
        }
        ensureClient()
            .then(() => console.log("[mochiani-bridge] MCP connected"))
            .catch((error) => console.warn("[mochiani-bridge] MCP connect failed:", error?.message || error));
    });
}

export {
    buildCartonVideoModels,
    collectCartonAssets,
    collectAutoImageBindings,
    collectVoiceCharacters,
    composeCartonScript,
    coerceCartonParams,
    guessAssetKindByName,
    matchCartonAsset,
    parseImageBindings,
    parseVoiceLines,
    readImageMarkerIndices,
    normalizeConfigOptions,
    readParamOptions,
    readWorkIdentity,
    stableUuid,
    stripImageBindingMarkers,
};
