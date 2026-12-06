/**
 * 「从 MochiAni 取回」——把 MochiAni 画布 / 漫剧编辑器里**已有**的图、视频拉回我们的画布。
 *
 * 用户需求（2026-12-06）：随手挑几张、几个内容返回，**回来的节点保持原名**。
 *
 * 和「发送」是镜像方向：
 *   · 发送：我们画布 → 桥 `/api/plan` → MochiAni（上传素材 + 生成）
 *   · 取回：MochiAni → 桥 `/api/assets`（列清单）→ 桥 `/api/asset-media|asset-image`（取字节）→ 我们画布建节点
 *
 * 为什么字节要过桥代取：MochiAni 的图一部分是临时 CDN 地址（`tencentcloud.mochiani.com/temporary/…`，
 * 会失效、且不给跨域），一部分只以 base64 图片块回给「视觉模型」（`get_asset_images`）。
 * 浏览器直连都拿不稳，桥在本机代下最可靠。
 *
 * 🔴 为什么必须「先 fetch 成 Blob」而不是直接把 URL 丢给 `uploadImage(url)`：
 * 桥在远程模式下要 `x-mochiani-token` 头，而 `<img src>` / `fetch` 的简单请求都带不上自定义头 ——
 * 直接把桥地址当媒体 URL 用，公网场景一律 401。所以这里统一自己 `fetch`（带头）拿 Blob，
 * 再交给画布走它原本的入库链路。本机直连场景同样成立，不用分叉。
 */

export type ImportScope = "canvas" | "character" | "scene" | "prop" | "shot-image" | "shot-video";

export type ImportItem = {
    id: string;
    name: string;
    kind: string;
    scope: string;
    /** 可直接取字节的地址。为空 = 要通过 assetId 现读（carton 素材图）。 */
    url: string;
    needsFetch?: boolean;
    assetType?: string;
    width?: number;
    height?: number;
    frame?: string;
};

type BridgeBody = Record<string, unknown>;

function parseBridge(base: string) {
    const raw = String(base || "").trim();
    try {
        const parsed = new URL(raw);
        const token = parsed.searchParams.get("token") || "";
        parsed.search = "";
        parsed.hash = "";
        return { origin: parsed.toString().replace(/\/+$/, ""), token };
    } catch {
        const [head, query] = raw.split("?");
        const match = /(?:^|&)token=([^&]+)/.exec(query || "");
        return { origin: (head || "").replace(/\/+$/, ""), token: match ? decodeURIComponent(match[1]) : "" };
    }
}

function authHeaders(token: string): Record<string, string> {
    return token ? { "x-mochiani-token": token } : {};
}

async function bridgeJson(base: string, path: string): Promise<BridgeBody> {
    const { origin, token } = parseBridge(base);
    const response = await fetch(`${origin}${path}`, { headers: authHeaders(token) });
    const text = await response.text();
    let data: BridgeBody | null = null;
    try {
        data = JSON.parse(text) as BridgeBody;
    } catch {
        throw new Error(text.slice(0, 200) || `桥返回了非 JSON（HTTP ${response.status}）`);
    }
    if (!data.ok) throw new Error(String(data.error || "读取失败"));
    return data;
}

/** 列出 MochiAni 那边可回传的条目。`scope` 为 all 时全部列出。 */
export async function listMochianiImportItems(base: string, pageId: string, scope: ImportScope | "all"): Promise<ImportItem[]> {
    const query = new URLSearchParams({ scope });
    if (pageId) query.set("pageId", pageId);
    const data = await bridgeJson(base, `/api/assets?${query.toString()}`);
    const items = Array.isArray(data.items) ? (data.items as ImportItem[]) : [];
    return items.filter((item) => item && item.id && item.name);
}

/** 条目要走哪条取字节接口，以及该带什么参数。 */
function fetchPlan(item: ImportItem): { path: string; query: URLSearchParams } | { directUrl: string } {
    if (item.url && /^(https?:\/\/|data:)/i.test(item.url)) return { directUrl: item.url };
    if (item.scope === "shot-image") {
        // 分镜图：`get_storyboard_images` 直接回 base64 图片块，走 asset-image 剥成二进制
        const query = new URLSearchParams({ kind: "shot", id: item.id });
        if (item.frame) query.set("frame", item.frame);
        return { path: "/api/asset-image", query };
    }
    if (item.scope === "shot-video") {
        // 分镜视频：只给 shotId，由桥去 `get_shot_media_versions` 解析真实地址再下
        return { path: "/api/asset-media", query: new URLSearchParams({ kind: "video", shotId: item.id }) };
    }
    // 素材库图：按 assetId 现读
    const query = new URLSearchParams({ kind: "asset", id: item.id });
    if (item.assetType) query.set("assetType", item.assetType);
    return { path: "/api/asset-image", query };
}

/**
 * 取回一条资产的原始字节，包成 Blob 交给画布。
 *
 * 失败一律抛错（带可读原因），由调用方汇总成一条提示 —— 不要把错误咽掉变成「静默没反应」。
 */
export async function fetchImportBlob(base: string, item: ImportItem): Promise<{ kind: "image" | "video"; blob: Blob; name: string }> {
    const kind: "image" | "video" = item.kind === "video" ? "video" : "image";
    const { origin, token } = parseBridge(base);
    const plan = fetchPlan(item);
    const url = "directUrl" in plan ? plan.directUrl : `${origin}${plan.path}?${plan.query.toString()}`;
    // 本机桥下载大视频可能要几十秒，别用默认短超时
    const timeoutMs = kind === "video" ? 300000 : 120000;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        const response = await fetch(url, { headers: authHeaders(token), signal: controller.signal });
        const type = String(response.headers.get("content-type") || "");
        if (!response.ok) {
            // 桥的失败也回 200 + JSON；这里两种都要认
            throw new Error(`HTTP ${response.status}`);
        }
        if (type.includes("application/json")) {
            const text = await response.text();
            let reason = text.slice(0, 160);
            try {
                const parsed = JSON.parse(text) as BridgeBody;
                reason = String(parsed.error || reason);
            } catch {
                /* 保持原文 */
            }
            throw new Error(reason || "桥没返回媒体字节");
        }
        const blob = await response.blob();
        if (!blob.size) throw new Error("拿到 0 字节");
        return { kind, blob, name: item.name };
    } catch (error) {
        if (error instanceof DOMException && error.name === "AbortError") {
            throw new Error(kind === "video" ? "下载超时（5 分钟）" : "下载超时（2 分钟）");
        }
        throw error;
    } finally {
        clearTimeout(timer);
    }
}

/**
 * 已知媒体地址 → **走桥代下**取字节（`GET /api/asset-media?url=…&kind=…`）。
 *
 * 用在「MochiAni 成片要在本机留档」这条链上：`tencentcloud.mochiani.com` 的临时地址
 * 不给跨域，浏览器直下必失败，但桥在本机（或用户的电脑上）下就没这问题。
 * 失败一律抛错，由调用方决定是放弃还是只提示。
 */
export async function fetchMediaBlobViaBridge(base: string, mediaUrl: string, kind: "image" | "video"): Promise<Blob> {
    const target = String(mediaUrl || "").trim();
    if (!target) throw new Error("没有媒体地址");
    const { origin, token } = parseBridge(base);
    const query = new URLSearchParams({ url: target, kind });
    const timeoutMs = kind === "video" ? 300000 : 120000;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        const response = await fetch(`${origin}/api/asset-media?${query.toString()}`, {
            headers: authHeaders(token),
            signal: controller.signal,
        });
        const type = String(response.headers.get("content-type") || "");
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        if (type.includes("application/json")) {
            const text = await response.text();
            let reason = text.slice(0, 160);
            try {
                const parsed = JSON.parse(text) as BridgeBody;
                reason = String(parsed.error || reason);
            } catch {
                /* 保持原文 */
            }
            throw new Error(reason || "桥没返回媒体字节");
        }
        const blob = await response.blob();
        if (!blob.size) throw new Error("拿到 0 字节");
        return blob;
    } catch (error) {
        if (error instanceof DOMException && error.name === "AbortError") {
            throw new Error(kind === "video" ? "下载超时（5 分钟）" : "下载超时（2 分钟）");
        }
        throw error;
    } finally {
        clearTimeout(timer);
    }
}

export const IMPORT_SCOPE_LABEL: Record<ImportScope, string> = {
    canvas: "画布图片",
    character: "角色素材",
    scene: "场景素材",
    prop: "道具素材",
    "shot-image": "分镜图",
    "shot-video": "分镜视频",
};
