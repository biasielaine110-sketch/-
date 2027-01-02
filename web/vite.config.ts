import { pipeline } from "node:stream/promises";
import { Readable } from "node:stream";
import { appendFileSync, writeFileSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

import { outboundFetch } from "./api/outbound-fetch.js";
import { handleCanvasBridge } from "./api/canvas-bridge.js";
import { handleCursorAgent } from "./api/cursor-agent.js";
import { handleLocalCache } from "./api/local-cache.js";
import { handleMioraQueue } from "./api/miora-queue.js";
import { handleTempMediaRequest } from "./functions/_lib/temp-media.js";
import { authorizeProxyRequest } from "./functions/_lib/billing-api.js";
import { getLocalBillingStore, handleLocalBilling, handleLocalGenerationLog } from "./api/billing-node.js";

const webDir = dirname(fileURLToPath(import.meta.url));
const siteBuildId = process.env.CF_PAGES_COMMIT_SHA || process.env.GITHUB_SHA || process.env.BUILD_ID || `build-${Date.now()}`;

/**
 * work-fisher（`rh-*` 工作流模型）的 `/v1/videos` 请求/响应落盘到 `video-diag.log`。
 *
 * 为什么只抓这一个站：它的完成态响应体不按 OpenAI 形状给直链（`metadata.url` 有时有、
 * 有时在 `output/outputs` 里），而中转又不给文档 —— 每次都得靠「真实响应长什么样」才能修。
 * 只抓创建与「已完成/失败」的轮询，正常 pending 轮询不写（每 3 秒一条会把盘写爆）。
 * 请求体里没有密钥（Authorization 在 header，不落盘）。
 */
function isWorkFisherVideoUrl(url: URL) {
    if (!/(^|\.)work-fisher\.com$/i.test(url.hostname)) return false;
    // 只认创建（`/v1/videos`）与单任务轮询（`/v1/videos/<id>`）。
    // `/v1/videos/<id>/content` 是**视频字节**本身 —— 抓它会把整条片子读进内存。
    return /^\/v1\/videos\/?$/i.test(url.pathname) || /^\/v1\/videos\/[^/]+\/?$/i.test(url.pathname);
}

async function captureVideoDiag(targetUrl: URL, method: string, body: Uint8Array | undefined, upstream: { status: number; clone(): { text(): Promise<string> } }) {
    if (!isWorkFisherVideoUrl(targetUrl)) return;
    try {
        const isPoll = /^\/v1\/videos\/\d/.test(targetUrl.pathname);
        const text = await upstream.clone().text();
        if (isPoll) {
            let status = "";
            try {
                const parsed = JSON.parse(text) as { status?: unknown; data?: { status?: unknown } };
                status = String(parsed.status ?? parsed.data?.status ?? "");
            } catch {
                status = "";
            }
            const settled = /completed|succeed|success|failed|error|cancel/i.test(status) || upstream.status >= 400;
            if (!settled) return;
        }
        const requestPreview = body ? Buffer.from(body).toString("utf8").slice(0, 1500) : "";
        appendFileSync(
            resolve(webDir, "video-diag.log"),
            `[${new Date().toISOString()}] ${method} ${upstream.status} ${targetUrl.href}\nrequest: ${requestPreview}\nresponse: ${text.slice(0, 4000)}\n\n`,
        );
    } catch {
        // 抓日志失败绝不影响代理本身
    }
}

/** undici/Node wrap the real failure (DNS, refused, reset, abort) in `cause` — surface it. */
function describeError(error: unknown): string {
    const base = error instanceof Error ? error.message : String(error);
    const cause = error instanceof Error && error.cause instanceof Error ? error.cause.message : "";
    return cause && !base.includes(cause) ? `${base} (${cause})` : base;
}

// Transient stream/network errors must not take down the whole dev server (an unhandled
// Readable 'error' event crashes Node). Only swallow these known-benign categories; real
// bugs still propagate through the outer catch / crash normally.
// `terminated` 是 undici 在 AbortSignal 超时/客户端断开时抛的 —— 之前没列进来，
// 一次视频下载被中断就把整个 vite dev server 干掉了（fatal uncaught exception）。
const BENIGN_STREAM_ERROR = /timeout|abort|terminated|ECONNRESET|EPIPE|premature close|fetch failed|UND_ERR|other side closed/i;
process.on("uncaughtException", (error) => {
    if (BENIGN_STREAM_ERROR.test(`${error.message} ${error.name}`)) {
        console.warn(`[api-proxy] ignored transient error: ${describeError(error)}`);
        return;
    }
    console.error("[api-proxy] fatal uncaught exception:", error);
    process.exit(1);
});

// Dev-server forward proxy for CORS-blocked API targets (relay/中转 API providers usually
// do not send CORS headers). Frontend calls /api-proxy?target=<full api url>; this middleware
// forwards the request server-side and streams the response back, bypassing browser CORS.
function apiProxyPlugin(): Plugin {
    return {
        name: "canvas-api-proxy",
        apply: "serve",
        configureServer(server) {
            server.middlewares.use("/api-proxy", (req, res, next) => {
                void (async () => {
                    try {
                        const url = new URL(req.url || "", "http://localhost");
                        const target = url.searchParams.get("target");
                        if (!target) {
                            res.statusCode = 400;
                            res.end("missing target");
                            return;
                        }
                        const targetUrl = new URL(target);
                        const headers: Record<string, string> = {};
                        const skipHeaders = new Set([
                            "host",
                            "connection",
                            "content-length",
                            "transfer-encoding",
                            "accept-encoding",
                            "origin",
                            "referer",
                            "cookie",
                            "x-nww-job",
                            "sec-fetch-site",
                            "sec-fetch-mode",
                            "sec-fetch-dest",
                            "sec-ch-ua",
                            "sec-ch-ua-mobile",
                            "sec-ch-ua-platform",
                        ]);
                        for (const [key, value] of Object.entries(req.headers)) {
                            if (!value || skipHeaders.has(key.toLowerCase())) continue;
                            headers[key] = Array.isArray(value) ? value.join(", ") : value;
                        }
                        headers.host = targetUrl.host;
                        // Ask upstream for plain bodies. Stripping content-encoding while
                        // still receiving gzip bytes makes JSON clients see binary garbage.
                        headers["accept-encoding"] = "identity";
                        const body = ["POST", "PUT", "PATCH"].includes(req.method || "") ? await readRequestBody(req) : undefined;
                        const headerBag = new Headers();
                        for (const [key, value] of Object.entries(headers)) headerBag.set(key, value);
                        const cookie = req.headers.cookie;
                        const billingHeaders = new Headers();
                        if (cookie) billingHeaders.set("cookie", Array.isArray(cookie) ? cookie.join("; ") : cookie);
                        // 出站头会丢掉 x-nww-job；本地代理校验要带上原始扣费任务和渠道。
                        for (const name of ["x-nww-job", "x-nww-channel"]) {
                            const value = req.headers[name];
                            if (!value) continue;
                            billingHeaders.set(name, Array.isArray(value) ? value.join(", ") : value);
                        }
                        const billingRequest = new Request(`http://localhost${req.url || "/api-proxy"}`, {
                            method: req.method || "GET",
                            headers: billingHeaders,
                        });
                        const billing = await authorizeProxyRequest(billingRequest, targetUrl, headerBag, body ? new Uint8Array(body) : undefined, getLocalBillingStore());
                        if (!billing.ok) {
                            res.statusCode = billing.status || 401;
                            res.end(billing.message);
                            return;
                        }
                        const outboundHeaders: Record<string, string> = {};
                        headerBag.forEach((value, key) => {
                            outboundHeaders[key] = value;
                        });
                        const outboundBody = billing.body ? (billing.body instanceof Uint8Array ? billing.body : new Uint8Array(billing.body)) : body ? new Uint8Array(body) : undefined;
                        const upstream = await outboundFetch(targetUrl, {
                            method: req.method,
                            headers: outboundHeaders,
                            body: outboundBody ? Buffer.from(outboundBody) : undefined,
                            // 与线上代理同口径：慢模型（gpt-image-2）客户端会给到 560s，dev 这跳不能更短。
                            signal: AbortSignal.timeout(560_000),
                        });
                        if (upstream.status >= 400) {
                            const errorText = await upstream.clone().text().catch(() => "");
                            const bodyPreview = body ? Buffer.from(body).toString("utf8").slice(0, 800) : "";
                            console.warn(
                                `[api-proxy] ${upstream.status} ${targetUrl.href}\nrequest: ${bodyPreview}\nresponse: ${errorText.slice(0, 800)}`,
                            );
                        }
                        await captureVideoDiag(targetUrl, req.method || "GET", body, upstream);
                        res.statusCode = upstream.status;
                        upstream.headers.forEach((value, key) => {
                            if (!["content-encoding", "content-length", "transfer-encoding", "connection"].includes(key)) res.setHeader(key, value);
                        });
                        if (upstream.body) {
                            const stream = Readable.fromWeb(upstream.body as import("node:stream/web").ReadableStream);
                            // pipeline forwards/handles stream errors (unlike bare pipe(), whose
                            // unhandled 'error' event kills the whole dev server process).
                            try {
                                await pipeline(stream, res);
                            } catch (streamError) {
                                console.warn(`[api-proxy] stream aborted: ${describeError(streamError)}`);
                                res.destroy();
                            }
                        } else {
                            res.end();
                        }
                    } catch (error) {
                        // undici's bare "fetch failed" hides the real reason (DNS / refused / reset)
                        // in `cause` — surface it so a 502 here is diagnosable.
                        const detail = describeError(error);
                        console.warn(`[api-proxy] outbound failed: ${detail}`);
                        if (res.headersSent) {
                            res.destroy();
                            return;
                        }
                        res.statusCode = 502;
                        res.end(`proxy error: ${detail}`);
                    }
                })();
            });
        },
    };
}

function canvasBridgePlugin(): Plugin {
    const handler = (req: IncomingMessage, res: import("node:http").ServerResponse, next: () => void) => {
        const pathname = (req.url || "").split("?")[0];
        if (pathname !== "/mcp" && !pathname.startsWith("/api/canvas-bridge")) {
            next();
            return;
        }
        void handleCanvasBridge(req, res).catch((error: unknown) => {
            if (res.headersSent) return;
            res.statusCode = 500;
            res.end(error instanceof Error ? error.message : String(error));
        });
    };
    return {
        name: "canvas-workbuddy-bridge",
        configureServer(server) {
            server.middlewares.stack.unshift({ route: "", handle: handler });
        },
        configurePreviewServer(server) {
            server.middlewares.stack.unshift({ route: "", handle: handler });
        },
    };
}

/** Local file-queue API for WorkBuddy ImageGen / VideoGen (canvas → WorkBuddy → canvas). */
function mioraQueuePlugin(): Plugin {
    const handler = (req: IncomingMessage, res: import("node:http").ServerResponse, next: () => void) => {
        const pathname = (req.url || "").split("?")[0];
        if (!pathname.startsWith("/api/miora")) {
            next();
            return;
        }
        void handleMioraQueue(req, res).catch((error: unknown) => {
            if (res.headersSent) return;
            res.statusCode = 500;
            res.end(error instanceof Error ? error.message : String(error));
        });
    };
    return {
        name: "miora-queue",
        configureServer(server) {
            server.middlewares.stack.unshift({ route: "", handle: handler });
        },
        configurePreviewServer(server) {
            server.middlewares.stack.unshift({ route: "", handle: handler });
        },
    };
}

/** Cursor Agent bridge：画布 AI 对话 → `@cursor/sdk`（仅本地 Node，浏览器不能直跑 SDK）。 */
function cursorAgentPlugin(): Plugin {
    const handler = (req: IncomingMessage, res: import("node:http").ServerResponse, next: () => void) => {
        const pathname = (req.url || "").split("?")[0];
        if (!pathname.startsWith("/api/cursor-agent")) {
            next();
            return;
        }
        void handleCursorAgent(req, res).catch((error: unknown) => {
            if (res.headersSent) return;
            res.statusCode = 500;
            res.end(error instanceof Error ? error.message : String(error));
        });
    };
    return {
        name: "cursor-agent-bridge",
        configureServer(server) {
            server.middlewares.stack.unshift({ route: "", handle: handler });
        },
        configurePreviewServer(server) {
            server.middlewares.stack.unshift({ route: "", handle: handler });
        },
    };
}

/** Local `/api/temp-media` — same handler as Pages/Vercel, for apipath reference rehosting. */
function billingPlugin(): Plugin {
    const handler = (req: IncomingMessage, res: import("node:http").ServerResponse, next: () => void) => {
        const pathname = (req.url || "").split("?")[0] || "";
        if (pathname === "/site-version.json") {
            res.statusCode = 200;
            res.setHeader("Content-Type", "application/json; charset=utf-8");
            res.setHeader("Cache-Control", "no-store, max-age=0");
            res.end(JSON.stringify({ buildId: siteBuildId }));
            return;
        }
        if (pathname === "/api/generation-log") {
            void handleLocalGenerationLog(req, res).catch((error: unknown) => {
                if (res.headersSent) return;
                res.statusCode = 500;
                res.end(error instanceof Error ? error.message : String(error));
            });
            return;
        }
        if (!pathname.startsWith("/api/billing")) {
            next();
            return;
        }
        void handleLocalBilling(req, res).catch((error: unknown) => {
            if (res.headersSent) return;
            res.statusCode = 500;
            res.end(error instanceof Error ? error.message : String(error));
        });
    };
    return {
        name: "billing-api",
        configureServer(server) {
            server.middlewares.stack.unshift({ route: "", handle: handler });
        },
        configurePreviewServer(server) {
            server.middlewares.stack.unshift({ route: "", handle: handler });
        },
    };
}

/** 本机磁盘缓存：默认 `D:\Nww画布\画布媒体库`（缺 D 盘落 E 盘），浏览器自己建不了这个目录。 */
function localCachePlugin(): Plugin {
    const handler = (req: IncomingMessage, res: import("node:http").ServerResponse, next: () => void) => {
        const pathname = (req.url || "").split("?")[0] || "";
        if (!pathname.startsWith("/api/local-cache")) {
            next();
            return;
        }
        void handleLocalCache(req, res).catch((error: unknown) => {
            if (res.headersSent) return;
            res.statusCode = 500;
            res.end(error instanceof Error ? error.message : String(error));
        });
    };
    return {
        name: "local-cache",
        configureServer(server) {
            server.middlewares.stack.unshift({ route: "", handle: handler });
        },
        configurePreviewServer(server) {
            server.middlewares.stack.unshift({ route: "", handle: handler });
        },
    };
}

/** Local `/api/temp-media` — same handler as Pages/Vercel, for apipath reference rehosting. */
function tempMediaPlugin(): Plugin {
    const handler = (req: IncomingMessage, res: import("node:http").ServerResponse, next: () => void) => {
        const pathname = (req.url || "").split("?")[0] || "";
        if (!pathname.startsWith("/api/temp-media")) {
            next();
            return;
        }
        void (async () => {
            const proto = "http";
            const host = req.headers.host || "localhost";
            const url = `${proto}://${host}${req.url || "/api/temp-media"}`;
            const headers = new Headers();
            for (const [key, value] of Object.entries(req.headers || {})) {
                if (value == null) continue;
                if (Array.isArray(value)) value.forEach((item) => headers.append(key, String(item)));
                else headers.set(key, String(value));
            }
            const method = req.method || "GET";
            let request: Request;
            if (method === "GET" || method === "HEAD" || method === "OPTIONS") {
                request = new Request(url, { method, headers });
            } else {
                const body = await readRequestBody(req);
                request = new Request(url, { method, headers, body: body ? new Uint8Array(body) : undefined });
            }
            const response = await handleTempMediaRequest(request, process.env as Record<string, string | undefined>);
            res.statusCode = response.status;
            response.headers.forEach((value: string, key: string) => {
                if (key.toLowerCase() === "transfer-encoding") return;
                res.setHeader(key, value);
            });
            const buf = Buffer.from(await response.arrayBuffer());
            res.end(buf);
        })().catch((error: unknown) => {
            if (res.headersSent) return;
            res.statusCode = 500;
            res.end(error instanceof Error ? error.message : String(error));
        });
    };
    return {
        name: "temp-media",
        configureServer(server) {
            server.middlewares.stack.unshift({ route: "", handle: handler });
        },
        configurePreviewServer(server) {
            server.middlewares.stack.unshift({ route: "", handle: handler });
        },
    };
}

function readRequestBody(req: IncomingMessage): Promise<Buffer | undefined> {
    return new Promise((resolveBody) => {
        const chunks: Buffer[] = [];
        req.on("data", (chunk) => chunks.push(chunk));
        req.on("end", () => resolveBody(chunks.length ? Buffer.concat(chunks) : undefined));
        req.on("error", () => resolveBody(undefined));
    });
}

/**
 * 拆包口径（治「空画布打开也慢」）。
 *
 * 之前一个 `index-*.js` 5.7MB 把 antd / pro-components / three / mediabunny / CodeMirror
 * 和我们自己的代码全揉在一起，后果有两个：
 *   ① 首屏必须**下完 + 解析完** 5.7MB 才能画第一帧（空项目也一样，节点多少完全不影响）；
 *   ② 每次部署 `index` 的 hash 都变 —— 哪怕只改一行提示词，用户也得把 5.7MB 全部重下。
 * 拆成「三方库 × 稳定 hash + 我们自己的 app chunk」后，部署只让 app chunk 换名字，
 * 三方库走浏览器缓存；同时几个大库能并行下载。
 *
 * ⚠️ 只按**包名**切，不按文件切，避免把同一个库撕到两个 chunk 里造成循环依赖 / TDZ。
 */
function manualChunks(id: string) {
    if (!id.includes("node_modules")) return;
    if (/node_modules[\\/](react|react-dom|scheduler|react-router|react-router-dom)[\\/]/.test(id)) return "vendor-react";
    if (/node_modules[\\/](antd|@ant-design|@rc-component|rc-[^\\/]+|dayjs)[\\/]/.test(id)) return "vendor-antd";
    if (/node_modules[\\/]three[\\/]/.test(id)) return "vendor-three";
    if (/node_modules[\\/]mediabunny[\\/]/.test(id)) return "vendor-media";
    if (/node_modules[\\/](@codemirror|@lezer|@uiw|codemirror)[\\/]/.test(id)) return "vendor-editor";
    if (/node_modules[\\/](streamdown|react-markdown|remark[^\\/]*|rehype[^\\/]*|micromark[^\\/]*|mdast[^\\/]*|hast[^\\/]*|unified|unist[^\\/]*)[\\/]/.test(id)) return "vendor-markdown";
    return "vendor";
}

export default defineConfig({
    base: process.env.VITE_BASE || "/",
    plugins: [
        react(),
        billingPlugin(),
        apiProxyPlugin(),
        canvasBridgePlugin(),
        mioraQueuePlugin(),
        cursorAgentPlugin(),
        localCachePlugin(),
        tempMediaPlugin(),
        {
            name: "write-site-version",
            apply: "build",
            closeBundle() {
                writeFileSync(resolve(webDir, "dist/site-version.json"), JSON.stringify({ buildId: siteBuildId }), "utf8");
            },
        },
    ],
    resolve: {
        alias: {
            "@": resolve(webDir, "src"),
        },
    },
    define: {
        __NWW_BUILD_ID__: JSON.stringify(siteBuildId),
    },
    build: {
        rollupOptions: {
            output: { manualChunks },
        },
    },
});
