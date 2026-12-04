/**
 * Short-lived public media hosting for providers that only accept HTTPS URLs
 * (e.g. apipath.top video reference_images) but offer no /files/upload.
 *
 * Backing store priority:
 *   1) Upstash / Vercel KV REST（与 canvas-bridge 同一套环境变量）
 *   2) Cloudflare KV binding `TEMP_MEDIA_KV`（wrangler.toml 已绑定）
 *   3) Cache API（仅同边缘可读；通联等跨机房拉取会 404，客户端应拒绝）
 */

const DEFAULT_TTL_SECONDS = 2 * 60 * 60;
/** 对齐对话侧大视频内联上限，方便反推把整段原片挂到本站公网直链。 */
const MAX_BYTES = 20 * 1024 * 1024;
const KEY_PREFIX = "temp-media";

function redisConfig(env = {}) {
    const redisUrl = (
        env.KV_REST_API_URL ||
        env.UPSTASH_REDIS_REST_URL ||
        env.UPSTASH_REDIS_REST_KV_REST_API_URL ||
        ""
    ).replace(/\/+$/, "");
    const redisToken =
        env.KV_REST_API_TOKEN ||
        env.UPSTASH_REDIS_REST_TOKEN ||
        env.UPSTASH_REDIS_REST_KV_REST_API_TOKEN ||
        "";
    return {
        redisUrl,
        redisToken,
        useRedis: Boolean(redisUrl && redisToken),
    };
}

function kvBinding(env = {}) {
    return env.TEMP_MEDIA_KV || env.TEMP_MEDIA || null;
}

async function redis(cfg, command) {
    const response = await fetch(cfg.redisUrl, {
        method: "POST",
        headers: {
            Authorization: `Bearer ${cfg.redisToken}`,
            "Content-Type": "application/json",
        },
        body: JSON.stringify(command),
    });
    const data = await response.json().catch(() => null);
    if (!response.ok || data?.error) {
        throw new Error(data?.error || `Redis REST request failed: ${response.status}`);
    }
    return data?.result;
}

function bytesToBase64(bytes) {
    if (typeof Buffer !== "undefined") return Buffer.from(bytes).toString("base64");
    let binary = "";
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
        binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
    }
    return btoa(binary);
}

function base64ToBytes(b64) {
    if (typeof Buffer !== "undefined") return new Uint8Array(Buffer.from(b64, "base64"));
    const binary = atob(b64);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
    return out;
}

function randomId() {
    if (typeof crypto !== "undefined" && crypto.randomUUID) return crypto.randomUUID().replace(/-/g, "");
    return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
}

function publicOrigin(request) {
    const url = new URL(request.url);
    const proto = request.headers.get("x-forwarded-proto") || url.protocol.replace(":", "") || "https";
    const host = request.headers.get("x-forwarded-host") || request.headers.get("host") || url.host;
    return `${proto}://${host}`;
}

function corsHeaders() {
    return {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type, Authorization",
    };
}

function mediaResponse(bytes, mime) {
    return new Response(bytes, {
        status: 200,
        headers: {
            "Content-Type": String(mime || "application/octet-stream"),
            "Cache-Control": `public, max-age=${DEFAULT_TTL_SECONDS}`,
            "Content-Length": String(bytes.byteLength),
            ...corsHeaders(),
        },
    });
}

/**
 * @param {Request} request
 * @param {Record<string, any>} env
 */
export async function handleTempMediaRequest(request, env = {}) {
    if (request.method === "OPTIONS") {
        return new Response(null, { status: 204, headers: corsHeaders() });
    }

    const url = new URL(request.url);
    const parts = url.pathname.split("/").filter(Boolean);
    const idIndex = parts.findIndex((part) => part === "temp-media");
    const mediaId = idIndex >= 0 ? parts[idIndex + 1] || "" : "";

    if (request.method === "GET" && mediaId) {
        return serveTempMedia(request, env, mediaId);
    }
    if (request.method === "POST" && !mediaId) {
        return storeTempMedia(request, env);
    }
    return new Response(JSON.stringify({ error: "method_not_allowed" }), {
        status: 405,
        headers: { "Content-Type": "application/json", ...corsHeaders() },
    });
}

async function readUploadBytes(request) {
    const contentType = request.headers.get("content-type") || "";
    let bytes;
    let mime = "application/octet-stream";
    let filename = "reference.bin";

    if (contentType.includes("multipart/form-data")) {
        const form = await request.formData();
        const file = form.get("file") || form.get("source") || form.get("image");
        if (!file || typeof file === "string") {
            return { error: new Response(JSON.stringify({ error: "file_required" }), {
                status: 400,
                headers: { "Content-Type": "application/json", ...corsHeaders() },
            }) };
        }
        bytes = new Uint8Array(await file.arrayBuffer());
        mime = file.type || mime;
        filename = file.name || filename;
    } else {
        bytes = new Uint8Array(await request.arrayBuffer());
        mime = contentType.split(";")[0].trim() || mime;
        filename = request.headers.get("x-file-name") || filename;
    }

    if (!bytes.byteLength) {
        return { error: new Response(JSON.stringify({ error: "empty_file" }), {
            status: 400,
            headers: { "Content-Type": "application/json", ...corsHeaders() },
        }) };
    }
    if (bytes.byteLength > MAX_BYTES) {
        return { error: new Response(JSON.stringify({ error: "file_too_large", maxBytes: MAX_BYTES }), {
            status: 413,
            headers: { "Content-Type": "application/json", ...corsHeaders() },
        }) };
    }
    return { bytes, mime, filename };
}

async function storeTempMedia(request, env) {
    const parsed = await readUploadBytes(request);
    if (parsed.error) return parsed.error;
    const { bytes, mime, filename } = parsed;

    const id = randomId();
    const origin = publicOrigin(request);
    const publicUrl = `${origin}/api/temp-media/${id}`;
    const payload = JSON.stringify({
        mime,
        filename,
        b64: bytesToBase64(bytes),
        createdAt: Date.now(),
    });

    const cfg = redisConfig(env);
    if (cfg.useRedis) {
        await redis(cfg, ["SET", `${KEY_PREFIX}:${id}`, payload, "EX", String(DEFAULT_TTL_SECONDS)]);
        return new Response(JSON.stringify({ url: publicUrl, id, expiresIn: DEFAULT_TTL_SECONDS, storage: "redis" }), {
            status: 200,
            headers: { "Content-Type": "application/json", ...corsHeaders() },
        });
    }

    const kv = kvBinding(env);
    if (kv && typeof kv.put === "function") {
        await kv.put(`${KEY_PREFIX}:${id}`, payload, { expirationTtl: DEFAULT_TTL_SECONDS });
        return new Response(JSON.stringify({ url: publicUrl, id, expiresIn: DEFAULT_TTL_SECONDS, storage: "kv" }), {
            status: 200,
            headers: { "Content-Type": "application/json", ...corsHeaders() },
        });
    }

    // Cache API：无绑定也能写；跨 colo 可能 miss，返回 storage:"cache" 让客户端备 data URL。
    if (typeof caches !== "undefined" && caches.default) {
        const cacheKey = new Request(publicUrl, { method: "GET" });
        await caches.default.put(cacheKey, mediaResponse(bytes, mime));
        return new Response(JSON.stringify({ url: publicUrl, id, expiresIn: DEFAULT_TTL_SECONDS, storage: "cache" }), {
            status: 200,
            headers: { "Content-Type": "application/json", ...corsHeaders() },
        });
    }

    return new Response(JSON.stringify({ error: "temp_media_store_unavailable", message: "KV/Upstash is not configured" }), {
        status: 503,
        headers: { "Content-Type": "application/json", ...corsHeaders() },
    });
}

async function serveTempMedia(request, env, id) {
    if (!/^[a-zA-Z0-9_-]{8,128}$/.test(id)) {
        return new Response("not found", { status: 404, headers: corsHeaders() });
    }

    const cfg = redisConfig(env);
    if (cfg.useRedis) {
        const raw = await redis(cfg, ["GET", `${KEY_PREFIX}:${id}`]);
        const served = decodeStoredPayload(raw);
        if (served) return served;
    }

    const kv = kvBinding(env);
    if (kv && typeof kv.get === "function") {
        const raw = await kv.get(`${KEY_PREFIX}:${id}`);
        const served = decodeStoredPayload(raw);
        if (served) return served;
    }

    if (typeof caches !== "undefined" && caches.default) {
        const cached = await caches.default.match(request);
        if (cached) return cached;
        // 也试规范化 key（去掉 query）
        const clean = new URL(request.url);
        clean.search = "";
        const cachedClean = await caches.default.match(new Request(clean.toString(), { method: "GET" }));
        if (cachedClean) return cachedClean;
    }

    return new Response("gone", { status: 404, headers: corsHeaders() });
}

function decodeStoredPayload(raw) {
    if (!raw) return null;
    let parsed;
    try {
        parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
    } catch {
        return null;
    }
    if (!parsed?.b64) return null;
    return mediaResponse(base64ToBytes(String(parsed.b64)), parsed.mime);
}
