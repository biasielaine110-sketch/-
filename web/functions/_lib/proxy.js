/** Edge-compatible CORS proxy for Cloudflare Pages Functions. */

// HTTP-triggered Workers/Functions have NO wall-clock duration limit and waiting on a
// subrequest does not count toward CPU time, so we can afford the same ~5 min budget as the
// Vercel handler (web/api/proxy.js). Keep it just under the canvas's documented
// "线上代理最长约 5 分钟" expectation (apiErrors.proxyTimedOut).
const PROXY_TIMEOUT_MS = 290_000;
/**
 * 单条请求可以申请更长的预算（`?timeout=<ms>`），给生图慢模型用。
 *
 * 为什么需要：`gpt-image-2`（`image.codesonline.dev` / `www.aicost.me`）在逆向网关上排到
 * 5–9 分钟才出图是常态，290s 一到代理就回 504，画布上就是「渠道后台已经出图了、前端十分钟
 * 还没有」。等待上游不算 CPU 时间，所以放宽是安全的；但必须有硬上限，不能让一条请求把边缘
 * 实例吊死。上限 540s 与客户端 560s 配合：**永远让代理先给出可解释的 504**，而不是客户端
 * 先 abort 成一句「网络异常」。
 */
const PROXY_TIMEOUT_MAX_MS = 540_000;
const PROXY_TIMEOUT_MIN_MS = 10_000;

/**
 * @param {URL} requestUrl
 * @returns {number}
 */
function resolveProxyTimeoutMs(requestUrl) {
    const raw = Number(requestUrl.searchParams.get("timeout") || 0);
    if (!Number.isFinite(raw) || raw <= 0) return PROXY_TIMEOUT_MS;
    return Math.min(PROXY_TIMEOUT_MAX_MS, Math.max(PROXY_TIMEOUT_MIN_MS, Math.round(raw)));
}
/**
 * Buffered multipart ceiling.
 *
 * Streaming a multipart body from the edge to the origin is what the canvas sees as
 * `net::ERR_HTTP2_PROTOCOL_ERROR` (or ERR_CONNECTION_CLOSED) on
 * `/api/proxy?target=…/task/openapi/upload`: the origin answers before the body is drained, so the
 * HTTP/2 stream is reset mid-upload. The old 8MB ceiling pushed every reference clip (5–30MB) onto
 * that streaming path, which is why image uploads worked and clip uploads died. Workers get ~128MB
 * of memory per isolate, so a 32MB buffer leaves plenty of headroom for the response.
 */
const UPLOAD_BUFFER_MAX = 40_000_000;

// Error responses MUST carry CORS headers too. Without them the browser classifies the
// response as a cross-origin failure, the canvas maps it to apiErrors.networkFailed and the
// user is told to "check the Base URL / CORS" — hiding the real cause (proxy → upstream).
const CORS_HEADERS = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET,HEAD,POST,PUT,PATCH,DELETE,OPTIONS",
};

/**
 * @param {string} body
 * @param {number} status
 * @param {Request} request
 */
function corsErrorResponse(body, status, request) {
    return new Response(body, {
        status,
        headers: {
            ...CORS_HEADERS,
            "Access-Control-Allow-Headers": request.headers.get("Access-Control-Request-Headers") || "*",
            "Content-Type": "text/plain; charset=utf-8",
        },
    });
}

// Keep content-length for multipart uploads to ComfyUI/nginx.
const SKIP_HEADERS = new Set([
    "host",
    "connection",
    "transfer-encoding",
    "accept-encoding",
    "origin",
    "referer",
    "cookie",
    "x-nww-job",
    "sec-fetch-site",
    "sec-fetch-mode",
    "sec-fetch-dest",
    "sec-fetch-user",
    "sec-ch-ua",
    "sec-ch-ua-mobile",
    "sec-ch-ua-platform",
    "cf-connecting-ip",
    "cf-ray",
    "cf-visitor",
    "cdn-loop",
    "x-forwarded-for",
    "x-forwarded-proto",
    "x-real-ip",
]);

/**
 * @param {string} pathname
 * @param {string | null} contentType
 * @param {string | null} contentLength
 */
function shouldBufferBody(pathname, contentType, contentLength) {
    const len = Number(contentLength || 0);
    const isUpload = /\/upload(\/|$)/i.test(pathname);
    const isMultipart = (contentType || "").toLowerCase().includes("multipart/form-data");
    // Upload / multipart: always buffer when it fits the ceiling — including when the browser did
    // not report a length (chunked), because a streamed multipart is exactly what breaks.
    if (isUpload || isMultipart) return !(Number.isFinite(len) && len > UPLOAD_BUFFER_MAX);
    if (Number.isFinite(len) && len > 0 && len <= UPLOAD_BUFFER_MAX) return true;
    return false;
}

/**
 * @param {string} target
 * @param {RequestInit} init
 * @param {number} attempts
 */
async function fetchWithRetry(target, init, attempts = 3) {
    let lastError;
    for (let i = 0; i < attempts; i += 1) {
        try {
            return await fetch(target, init);
        } catch (error) {
            lastError = error;
            if (i >= attempts - 1) break;
            await new Promise((r) => setTimeout(r, 800 * (i + 1)));
        }
    }
    throw lastError;
}

/**
 * 429 退避 + 多 Key failover 的总时间预算。对话链路上游限流时，代理先换下一把 Key，
 * 全被挡回来再按 Retry-After 退避；预算到了就把最后那条真实 429 透传给前端（前端还有一层重试）。
 */
const RATE_LIMIT_FAILOVER_DEADLINE_MS = 20_000;
const RATE_LIMIT_BASE_DELAY_MS = 400;

/** 读 Retry-After（秒或 HTTP 日期），上限 30s，避免被上游超长值吊死。 */
function readRetryAfterMs(headers) {
    const raw = headers?.get?.("retry-after");
    if (!raw) return 0;
    const text = String(raw).trim();
    if (/^\d+(\.\d+)?$/.test(text)) return Math.min(30_000, Math.round(Number(text) * 1000));
    const date = Date.parse(text);
    if (!Number.isNaN(date)) return Math.min(30_000, Math.max(0, date - Date.now()));
    return 0;
}

function sleepMs(ms, signal) {
    if (ms <= 0) return Promise.resolve();
    return new Promise((resolve) => {
        if (signal?.aborted) return resolve();
        const timer = setTimeout(() => {
            signal?.removeEventListener("abort", onAbort);
            resolve();
        }, ms);
        function onAbort() {
            clearTimeout(timer);
            resolve();
        }
        signal?.addEventListener("abort", onAbort, { once: true });
    });
}

/** 每次 failover 重建一份干净的出站头，避免上一轮注入的 Key 残留。 */
function buildOutboundHeaders(request, targetUrl) {
    const headers = new Headers();
    for (const [key, value] of request.headers.entries()) {
        if (SKIP_HEADERS.has(key.toLowerCase())) continue;
        headers.set(key, value);
    }
    headers.set("host", targetUrl.host);
    headers.set("accept-encoding", "identity");
    return headers;
}

/**
 * 把上游请求归类到两条独立的并发硬上限（Durable Object）通道：
 * - chat：对话/文本类，默认上限 16
 * - media：图片/视频生成类，默认上限 30
 * 轮询/查询、上传、GET/HEAD、音频等非生成请求返回 null，不占并发槽位。
 * 两条通道用不同的 DO scope（渠道 + 通道类型）隔离，互不挤占计数。
 *
 * @param {string} pathname
 * @param {string} method
 * @param {(path: string) => boolean} isPoll
 * @returns {"chat" | "media" | null}
 */
function classifyProxyLane(pathname, method, isPoll) {
    const path = String(pathname || "").toLowerCase();
    // 轮询/查询/取片是被动读取，不算活跃生成任务，绝不占槽位。
    if (isPoll(path)) return null;
    // 只有写方法才是发起生成；GET/HEAD 一律放行。
    if (method !== "POST" && method !== "PUT" && method !== "PATCH") return null;
    // 音频/语音/tts/suno 不在本次硬上限范围。
    if (path.includes("/audio") || path.includes("/speech") || path.includes("/tts") || path.includes("/suno")) return null;
    if (
        /\/(images?|videos?|edits|generations|upscale)\b/.test(path) ||
        path.includes("/mj") ||
        path.includes("midjourney") ||
        path.includes("/media/generations")
    ) {
        return "media";
    }
    if (
        path.includes("/chat/") ||
        /\/responses\b/.test(path) ||
        path.includes("generatecontent") ||
        path.includes("/messages") ||
        /\/completions\b/.test(path)
    ) {
        return "chat";
    }
    return null;
}

/** 读一个 lease 的 DO 实例并 try-acquire；失败返回 null（fail-open），闸门拒绝返回 { ok:false }。 */
async function acquireChannelSlot(namespace, scope, limit, leaseMs) {
    const id = namespace.idFromName(String(scope || "default"));
    const stub = namespace.get(id);
    const res = await stub.fetch(new Request("https://channel-limiter/acquire", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ limit, leaseMs }),
        signal: AbortSignal.timeout(4_000),
    }));
    return await res.json();
}

/** 归还 lease；best-effort，异常由调用方吞掉。 */
async function releaseChannelSlot(namespace, scope, token) {
    const id = namespace.idFromName(String(scope || "default"));
    const stub = namespace.get(id);
    await stub.fetch(new Request("https://channel-limiter/release", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token }),
        signal: AbortSignal.timeout(4_000),
    }));
}

/**
 * DO 硬上限拒绝时返回带短 Retry-After 的 429，前端已有的 429 退避重试会接住并排队。
 * 这里刻意不回租约到期时间（可能 30s+）：前端总重试预算只有 24s，回一个长值反而会让它
 * 直接放弃；回 1s 让前端按自身指数退避柔和重试，等前一个请求 release 后即可拿到槽位。
 */
function corsRateLimitResponse(request) {
    return new Response("渠道并发已达上限，请稍后重试", {
        status: 429,
        headers: {
            ...CORS_HEADERS,
            "Access-Control-Allow-Headers": request.headers.get("Access-Control-Request-Headers") || "*",
            "Content-Type": "text/plain; charset=utf-8",
            "Retry-After": "1",
        },
    });
}

/**
 * @param {Request} request
 * @param {Record<string, unknown>} [env]
 * @returns {Promise<Response>}
 */
export async function handleProxy(request, env = {}) {
    if (request.method === "OPTIONS") {
        return new Response(null, {
            status: 204,
            headers: {
                ...CORS_HEADERS,
                "Access-Control-Allow-Headers": request.headers.get("Access-Control-Request-Headers") || "*",
            },
        });
    }

    let timeoutMs = PROXY_TIMEOUT_MS;
    try {
        const requestUrl = new URL(request.url);
        const target = requestUrl.searchParams.get("target");
        timeoutMs = resolveProxyTimeoutMs(requestUrl);
        if (!target) return corsErrorResponse("missing target", 400, request);

        let targetUrl;
        try {
            targetUrl = new URL(target);
        } catch {
            return corsErrorResponse("invalid target", 400, request);
        }

        if (targetUrl.protocol !== "http:" && targetUrl.protocol !== "https:") {
            return corsErrorResponse("unsupported protocol", 400, request);
        }

        const method = request.method || "GET";
        const hasBody = ["POST", "PUT", "PATCH", "DELETE"].includes(method);
        const contentType = request.headers.get("content-type");
        const contentLength = request.headers.get("content-length");
        const bufferUpload =
            hasBody && shouldBufferBody(targetUrl.pathname, contentType, contentLength);

        /** @type {ArrayBuffer | undefined} */
        let bufferedBody;
        if (hasBody && (bufferUpload || Number(contentLength || 0) <= UPLOAD_BUFFER_MAX)) {
            bufferedBody = await request.arrayBuffer();
        }

        // 可将旧 Funnel 的 Muse 路径迁到独立 HTTPS 隧道，无需把上游密钥交给浏览器。
        let museManualRedirect = false;
        if (targetUrl.origin === "https://wb2api.tailb5bc86.ts.net" && targetUrl.pathname.startsWith("/muse/v1/")) {
            museManualRedirect = true;
            if (env.MUSE_PUBLIC_ORIGIN) {
                const gateway = new URL(env.MUSE_PUBLIC_ORIGIN);
                if (gateway.protocol !== "https:" || gateway.username || gateway.password || gateway.pathname !== "/" || gateway.search || gateway.hash) {
                    return corsErrorResponse("Muse 公网入口必须是独立 HTTPS 域名", 503, request);
                }
                gateway.pathname = targetUrl.pathname.slice("/muse".length);
                gateway.search = targetUrl.search;
                targetUrl = gateway;
            }
        }

        const { authorizeProxyRequest, createKvBillingStore, markChannelKeyRateLimited, isPollUpstreamPath } = await import("./billing-api.js");
        const store = createKvBillingStore(env.TEMP_MEDIA_KV);
        const failoverStartedAt = Date.now();
        /** 本轮已经撞过 429 的 Key，避免换到同一把；只有缓冲好的请求体才安全回放。 */
        const excludedKeys = [];
        const canReplayBody = !hasBody || bufferedBody !== undefined;
        /** @type {any} */
        let billing = null;
        /** @type {Response} */
        let upstream = null;
        let attempt = 0;
        const maxAttempts = canReplayBody ? 6 : 1;

        const hardLimitNs = env.CHANNEL_LIMITER;
        const lane = classifyProxyLane(targetUrl.pathname, method, isPollUpstreamPath);
        const hardLimitEnabled = Boolean(hardLimitNs && lane);
        // 对话默认 40，图片/视频默认 60；可通过 CHAT_CONCURRENCY_LIMIT / MEDIA_CONCURRENCY_LIMIT 覆盖，
        // 旧的 CHANNEL_CONCURRENCY_LIMIT 作为对话通道的向后兼容别名。
        const laneLimitEnv = lane === "media"
            ? env.MEDIA_CONCURRENCY_LIMIT
            : (env.CHAT_CONCURRENCY_LIMIT ?? env.CHANNEL_CONCURRENCY_LIMIT);
        const laneDefault = lane === "media" ? 60 : 40;
        const hardLimit = Math.min(64, Math.max(1, Number(laneLimitEnv) || laneDefault));
        // 正常结束会立刻 release；租约只在异常/崩溃时兜底回收。
        // 媒体是长任务，租约需覆盖整个代理超时，避免长任务中途租约过期导致计数虚低、实际并发超上限。
        const hardLimitLeaseMs = lane === "media"
            ? Math.min(600_000, timeoutMs + 20_000)
            : RATE_LIMIT_FAILOVER_DEADLINE_MS + 20_000;
        /** @type {string} */
        let leaseToken = "";
        /** @type {string} */
        let leaseScope = "";

        try {
        for (;;) {
            const headers = buildOutboundHeaders(request, targetUrl);
            billing = await authorizeProxyRequest(request, targetUrl, headers, bufferedBody, store, { excludedKeys });
            if (!billing.ok) return corsErrorResponse(billing.message, billing.status, request);

            // 渠道级并发硬上限：按「渠道 + 通道」隔离 DO 实例（对话 / 媒体互不挤占）；任何异常都 fail-open 放行。
            if (hardLimitEnabled && !leaseToken && billing.channelScope) {
                try {
                    const slotScope = `${billing.channelScope}::${lane}`;
                    const gate = await acquireChannelSlot(hardLimitNs, slotScope, hardLimit, hardLimitLeaseMs);
                    if (gate && gate.ok === false) return corsRateLimitResponse(request);
                    if (gate && gate.ok && gate.token) {
                        leaseToken = gate.token;
                        leaseScope = slotScope;
                    }
                } catch {
                    // DO 绑定缺失或不可用 → 放行，退回现有 Key 冷却 + failover 软限流。
                }
            }

            /** @type {RequestInit} */
            const init = {
                method,
                headers,
                signal: AbortSignal.timeout(timeoutMs),
                redirect: museManualRedirect ? "manual" : "follow",
            };

            if (hasBody) {
                if (billing.body) {
                    const bytes = billing.body instanceof Uint8Array ? billing.body : new Uint8Array(billing.body);
                    init.body = bytes.byteLength ? bytes : undefined;
                    if (bytes.byteLength) headers.set("content-length", String(bytes.byteLength));
                } else if (bufferedBody) {
                    init.body = bufferedBody.byteLength ? bufferedBody : undefined;
                    if (bufferedBody.byteLength) headers.set("content-length", String(bufferedBody.byteLength));
                } else {
                    init.body = request.body;
                }
            }

            upstream = await fetchWithRetry(targetUrl.toString(), init, bufferUpload ? 3 : 1);
            if (upstream.status !== 429 || !canReplayBody || attempt + 1 >= maxAttempts) break;

            // 429：把当前 Key 冷却，换下一把 Key 重试；全部 Key 都被挡回来时按 Retry-After 退避。
            const retryAfterMs = readRetryAfterMs(upstream.headers);
            const scope = billing.scope || "";
            const keyIndex = billing.channelKeys ? billing.channelKeys.indexOf(billing.apiKey) : -1;
            if (billing.apiKey && !excludedKeys.includes(billing.apiKey)) {
                excludedKeys.push(billing.apiKey);
                if (keyIndex >= 0) await markChannelKeyRateLimited(store, scope, keyIndex, retryAfterMs);
            }
            const totalKeys = billing.channelKeys ? billing.channelKeys.length : 0;
            const moreKeys = totalKeys > excludedKeys.length;
            // 还有没试过的 Key：短退避立刻换 Key（时间花在换账户上更划算）；全试完才按 Retry-After 长等。
            const waitMs = moreKeys ? Math.min(800, RATE_LIMIT_BASE_DELAY_MS * (attempt + 1)) : Math.max(retryAfterMs, RATE_LIMIT_BASE_DELAY_MS * 2 ** attempt);
            if (Date.now() + waitMs - failoverStartedAt > RATE_LIMIT_FAILOVER_DEADLINE_MS) break;
            if (request.signal?.aborted) break;
            await upstream.body?.cancel().catch(() => {});
            attempt += 1;
            await sleepMs(waitMs, request.signal);
        }

        const outHeaders = new Headers();
        upstream.headers.forEach((value, key) => {
            const lower = key.toLowerCase();
            if (["content-encoding", "content-length", "transfer-encoding", "connection"].includes(lower)) return;
            outHeaders.set(key, value);
        });
        outHeaders.set("Access-Control-Allow-Origin", "*");
        // 分片取片（`Range: bytes=a-b`）要靠 `content-range` 判断总长与片长；它不是 CORS
        // 安全头，不 expose 浏览器就一个都读不到（axios 拿到 undefined）。暴露这几个只读头即可。
        outHeaders.set("Access-Control-Expose-Headers", "content-range, accept-ranges, content-length, content-type, retry-after");

        return new Response(upstream.body, {
            status: upstream.status,
            statusText: upstream.statusText,
            headers: outHeaders,
        });
        } finally {
            if (leaseToken) {
                try {
                    await releaseChannelSlot(hardLimitNs, leaseScope, leaseToken);
                } catch {
                    // 归还失败不阻断响应；租约会到期自动回收。
                }
            }
        }
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const timedOut = /aborted due to timeout|TimeoutError|timed out/i.test(message);
        const detail = timedOut
            ? `upstream timed out after ${Math.round(timeoutMs / 1000)}s`
            : `upstream unreachable (${message})`;
        // Must use corsErrorResponse — a bare 502 without ACAO is masked as CORS in the canvas.
        return corsErrorResponse(
            `proxy error: ${detail}。站点代理没能连上接口服务器：请稍后重试；` +
                `也可到「配置 → 偏好设置」把「API 请求方式」改为「浏览器直连」。` +
                `（seetacloud / ComfyUI :8443 需给 ComfyUI 开 CORS，或等 pod 空闲再试）`,
            timedOut ? 504 : 502,
            request,
        );
    }
}
