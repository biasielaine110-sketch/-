/**
 * 渠道级并发硬上限（Durable Object）。
 *
 * 每个渠道一个 DO 实例（由 idFromName(channelScope) 决定），单线程串行地维护
 * 活跃租约表，保证「同一时刻活跃请求数 <= limit」是确定性的硬上限，不受
 * KV 读-改-写竞态影响。
 *
 * 租约存 SQLite：DO 休眠/重启后计数不丢，且过期租约自动回收，避免上游崩溃或
 * 客户端断连导致计数泄漏、把渠道永久卡死。
 */

function clampLimit(value) {
    const n = Number(value);
    if (!Number.isFinite(n) || n <= 0) return 16;
    return Math.min(64, Math.max(1, Math.round(n)));
}

function clampLease(value) {
    const n = Number(value);
    if (!Number.isFinite(n) || n <= 0) return 120_000;
    return Math.min(600_000, Math.max(10_000, Math.round(n)));
}

export class ChannelLimiter {
    constructor(state, env) {
        this.state = state;
        this.env = env;
        this.sql = state.storage.sql;
        this.sql.exec(`
            CREATE TABLE IF NOT EXISTS leases (
                token TEXT PRIMARY KEY,
                expires_at INTEGER NOT NULL
            )
        `);
    }

    async fetch(request) {
        const url = new URL(request.url);
        if (url.pathname === "/acquire" && request.method === "POST") return this.acquire(request);
        if (url.pathname === "/release" && request.method === "POST") return this.release(request);
        if (url.pathname === "/health") {
            return Response.json({ ok: true, service: "ChannelLimiter" });
        }
        return new Response("not found", { status: 404 });
    }

    async acquire(request) {
        let body = {};
        try {
            body = await request.json();
        } catch {
            // 空 body 用默认参数
        }
        const limit = clampLimit(body.limit ?? this.env?.CHANNEL_CONCURRENCY_LIMIT ?? 16);
        const leaseMs = clampLease(body.leaseMs);
        const now = Date.now();

        // 惰性回收过期租约：单线程执行，先清后判，计数绝对准确。
        this.sql.exec("DELETE FROM leases WHERE expires_at <= ?", now);
        const active = Number(this.sql.exec("SELECT COUNT(*) AS active FROM leases").one()?.active || 0);

        if (active >= limit) {
            const next = this.sql.exec("SELECT MIN(expires_at) AS next_expire FROM leases").one();
            const retryAfterMs = Math.max(0, Math.min(30_000, Number(next?.next_expire || now) - now));
            return Response.json(
                { ok: false, active, limit, retryAfterMs },
                { status: 429, headers: { "retry-after": String(Math.max(1, Math.ceil(retryAfterMs / 1000))) } },
            );
        }

        const token = crypto.randomUUID();
        this.sql.exec("INSERT INTO leases (token, expires_at) VALUES (?, ?)", token, now + leaseMs);
        return Response.json({ ok: true, token, active: active + 1, limit });
    }

    async release(request) {
        let body = {};
        try {
            body = await request.json();
        } catch {
            // 空 body 不删任何租约
        }
        const token = String(body.token || "");
        if (token) this.sql.exec("DELETE FROM leases WHERE token = ?", token);
        const active = Number(this.sql.exec("SELECT COUNT(*) AS active FROM leases").one()?.active || 0);
        return Response.json({ ok: true, active });
    }
}

export default {
    async fetch(request) {
        if (new URL(request.url).pathname === "/health") {
            return Response.json({ ok: true, service: "infinite-atelier-limiter" });
        }
        return new Response("ChannelLimiter DO worker", { status: 200 });
    },
};
