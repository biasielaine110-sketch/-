/**
 * Short-lived public media hosting for providers that only accept HTTPS URLs
 * (e.g. apipath.top video reference_images) but offer no /files/upload.
 *
 * Backing store: same Upstash / Vercel KV REST env as canvas-bridge.
 * TTL default 2h — long enough for video queues, short enough to limit quota use.
 */

const DEFAULT_TTL_SECONDS = 2 * 60 * 60;
const MAX_BYTES = 8 * 1024 * 1024;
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

/**
 * @param {Request} request
 * @param {Record<string, string | undefined>} env
 */
export async function handleTempMediaRequest(request, env = {}) {
    if (request.method === "OPTIONS") {
        return new Response(null, { status: 204, headers: corsHeaders() });
    }

    const url = new URL(request.url);
    const parts = url.pathname.split("/").filter(Boolean);
    // /api/temp-media or /api/temp-media/{id}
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

async function storeTempMedia(request, env) {
    const cfg = redisConfig(env);
    if (!cfg.useRedis) {
        return new Response(JSON.stringify({ error: "temp_media_store_unavailable", message: "KV/Upstash is not configured" }), {
            status: 503,
            headers: { "Content-Type": "application/json", ...corsHeaders() },
        });
    }

    const contentType = request.headers.get("content-type") || "";
    let bytes;
    let mime = "application/octet-stream";
    let filename = "reference.bin";

    if (contentType.includes("multipart/form-data")) {
        const form = await request.formData();
        const file = form.get("file") || form.get("source") || form.get("image");
        if (!file || typeof file === "string") {
            return new Response(JSON.stringify({ error: "file_required" }), {
                status: 400,
                headers: { "Content-Type": "application/json", ...corsHeaders() },
            });
        }
        const buffer = await file.arrayBuffer();
        bytes = new Uint8Array(buffer);
        mime = file.type || mime;
        filename = file.name || filename;
    } else {
        const buffer = await request.arrayBuffer();
        bytes = new Uint8Array(buffer);
        mime = contentType.split(";")[0].trim() || mime;
        filename = request.headers.get("x-file-name") || filename;
    }

    if (!bytes.byteLength) {
        return new Response(JSON.stringify({ error: "empty_file" }), {
            status: 400,
            headers: { "Content-Type": "application/json", ...corsHeaders() },
        });
    }
    if (bytes.byteLength > MAX_BYTES) {
        return new Response(JSON.stringify({ error: "file_too_large", maxBytes: MAX_BYTES }), {
            status: 413,
            headers: { "Content-Type": "application/json", ...corsHeaders() },
        });
    }

    const id = randomId();
    const payload = JSON.stringify({
        mime,
        filename,
        b64: bytesToBase64(bytes),
        createdAt: Date.now(),
    });
    await redis(cfg, ["SET", `${KEY_PREFIX}:${id}`, payload, "EX", String(DEFAULT_TTL_SECONDS)]);

    const publicUrl = `${publicOrigin(request)}/api/temp-media/${id}`;
    return new Response(JSON.stringify({ url: publicUrl, id, expiresIn: DEFAULT_TTL_SECONDS }), {
        status: 200,
        headers: { "Content-Type": "application/json", ...corsHeaders() },
    });
}

async function serveTempMedia(request, env, id) {
    const cfg = redisConfig(env);
    if (!cfg.useRedis) {
        return new Response("temp media store unavailable", { status: 503, headers: corsHeaders() });
    }
    if (!/^[a-zA-Z0-9_-]{8,128}$/.test(id)) {
        return new Response("not found", { status: 404, headers: corsHeaders() });
    }

    const raw = await redis(cfg, ["GET", `${KEY_PREFIX}:${id}`]);
    if (!raw) {
        return new Response("gone", { status: 404, headers: corsHeaders() });
    }

    let parsed;
    try {
        parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
    } catch {
        return new Response("corrupt", { status: 500, headers: corsHeaders() });
    }
    if (!parsed?.b64) {
        return new Response("corrupt", { status: 500, headers: corsHeaders() });
    }

    const bytes = base64ToBytes(String(parsed.b64));
    return new Response(bytes, {
        status: 200,
        headers: {
            "Content-Type": String(parsed.mime || "application/octet-stream"),
            "Cache-Control": "public, max-age=3600",
            "Content-Length": String(bytes.byteLength),
            ...corsHeaders(),
        },
    });
}
