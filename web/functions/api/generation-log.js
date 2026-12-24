import { createKvBillingStore } from "../_lib/billing-api.js";
import { createGenerationLog } from "../_lib/generation-log.js";

function json(body, status = 200) {
    return new Response(JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
    });
}

function readCookie(request, name) {
    const raw = request.headers.get("cookie") || "";
    for (const part of raw.split(";")) {
        const index = part.indexOf("=");
        if (index < 0) continue;
        if (part.slice(0, index).trim() === name) return decodeURIComponent(part.slice(index + 1).trim());
    }
    return "";
}

export async function onRequest(context) {
    const request = context.request;
    if (request.method === "OPTIONS") return new Response(null, { status: 204 });
    const env = context.env || {};
    const token = readCookie(request, "nww_session");
    if (!token) return json({ ok: false, error: "请先登录" }, 401);
    const store = createKvBillingStore(env.TEMP_MEDIA_KV);
    let session = await store.readSession(token);
    if (!session?.user) {
        const state = await store.read();
        const saved = (state.sessions || []).find((item) => item.token === token && Number(item.expiresAt) > Date.now());
        const account = saved ? (state.users || []).find((item) => item.id === saved.userId && !item.disabled) : null;
        if (account) {
            session = { user: { id: account.id, username: account.username, role: account.role, credits: account.credits, disabled: false, createdAt: account.createdAt }, expiresAt: saved.expiresAt };
            await store.writeSession(token, session);
        }
    }
    const user = session?.user;
    if (!user || Number(session.expiresAt) <= Date.now()) return json({ ok: false, error: "请先刷新页面后再查看" }, 401);
    const log = createGenerationLog(env.TEMP_MEDIA_KV);
    const url = new URL(request.url);

    if (request.method === "POST") {
        if (user.role !== "user") return json({ ok: true, ignored: true });
        let body = {};
        try { body = await request.json(); } catch { body = {}; }
        const model = String(body.model || "").trim();
        const rawKind = String(body.kind || "").trim();
        if (!model) return json({ ok: false, error: "缺少模型" }, 400);
        try {
            await log.append({
                id: crypto.randomUUID(),
                userId: user.id,
                username: user.username,
                model,
                kind: ["image", "video", "audio", "text"].includes(rawKind) ? rawKind : "image",
                createdAt: Date.now(),
            });
        } catch (error) {
            console.error("[generation-log] append failed", error);
            return json({ ok: false, error: "生成记录没有保存" }, 500);
        }
        return json({ ok: true });
    }

    if (request.method === "GET") {
        if (user.role !== "admin") return json({ ok: false, error: "只有管理员可以查看生成记录" }, 403);
        const userId = String(url.searchParams.get("userId") || "").trim();
        if (!userId) return json({ ok: false, error: "缺少用户" }, 400);
        return json({ ok: true, items: await log.list(userId) });
    }

    return json({ ok: false, error: "接口不存在" }, 404);
}
