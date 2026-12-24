import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { createGenerationEventStore, handleBillingRequest } from "../functions/_lib/billing-api.js";
import { createGenerationLog } from "../functions/_lib/generation-log.js";
import { createFileBillingStore, createFileGenerationEventKv } from "./billing-file-store.js";

const store = createFileBillingStore();
const generationEvents = createGenerationEventStore(createFileGenerationEventKv());
const generationLog = createGenerationLog(createFileGenerationEventKv());
const webDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function readEnvFile(file) {
    if (!existsSync(file)) return {};
    const values = {};
    for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith("#")) continue;
        const index = trimmed.indexOf("=");
        if (index < 0) continue;
        values[trimmed.slice(0, index).trim()] = trimmed.slice(index + 1).trim();
    }
    return values;
}

function readEnv() {
    const fileEnv = { ...readEnvFile(resolve(webDir, ".env")), ...readEnvFile(resolve(webDir, ".env.local")), ...readEnvFile(resolve(webDir, ".dev.vars")) };
    return {
        ADMIN_USERNAME: process.env.ADMIN_USERNAME || fileEnv.ADMIN_USERNAME,
        ADMIN_PASSWORD: process.env.ADMIN_PASSWORD || fileEnv.ADMIN_PASSWORD,
        MAIL_FROM: process.env.MAIL_FROM || fileEnv.MAIL_FROM,
        MAIL_DEV_INBOX: process.env.MAIL_DEV_INBOX || fileEnv.MAIL_DEV_INBOX,
        RESEND_API_KEY: process.env.RESEND_API_KEY || fileEnv.RESEND_API_KEY,
        SMTP_HOST: process.env.SMTP_HOST || fileEnv.SMTP_HOST,
        SMTP_PORT: process.env.SMTP_PORT || fileEnv.SMTP_PORT,
        SMTP_USER: process.env.SMTP_USER || fileEnv.SMTP_USER,
        SMTP_PASS: process.env.SMTP_PASS || fileEnv.SMTP_PASS,
    };
}

export function getLocalBillingStore() {
    return store;
}

/**
 * @param {import('node:http').IncomingMessage} req
 * @returns {Promise<Request>}
 */
export async function incomingToRequest(req) {
    const host = req.headers.host || "localhost";
    const url = `http://${host}${req.url || "/"}`;
    const headers = new Headers();
    for (const [key, value] of Object.entries(req.headers || {})) {
        if (value == null) continue;
        if (Array.isArray(value)) value.forEach((item) => headers.append(key, String(item)));
        else headers.set(key, String(value));
    }
    const method = req.method || "GET";
    if (method === "GET" || method === "HEAD" || method === "OPTIONS") {
        return new Request(url, { method, headers });
    }
    const chunks = [];
    await new Promise((resolve, reject) => {
        req.on("data", (chunk) => chunks.push(chunk));
        req.on("end", resolve);
        req.on("error", reject);
    });
    const body = chunks.length ? Buffer.concat(chunks) : undefined;
    return new Request(url, { method, headers, body: body ? new Uint8Array(body) : undefined });
}

/**
 * @param {import('node:http').ServerResponse} res
 * @param {Response} response
 */
export async function writeNodeResponse(res, response) {
    res.statusCode = response.status;
    const cookies = typeof response.headers.getSetCookie === "function" ? response.headers.getSetCookie() : [];
    response.headers.forEach((value, key) => {
        if (key.toLowerCase() === "set-cookie") return;
        res.setHeader(key, value);
    });
    if (cookies.length) res.setHeader("Set-Cookie", cookies);
    else {
        const single = response.headers.get("set-cookie");
        if (single) res.setHeader("Set-Cookie", single);
    }
    res.end(Buffer.from(await response.arrayBuffer()));
}

/**
 * @param {import('node:http').IncomingMessage} req
 * @param {import('node:http').ServerResponse} res
 */
export async function handleLocalGenerationLog(req, res) {
    const request = await incomingToRequest(req);
    const token = decodeURIComponent(request.headers.get("cookie")?.match(/(?:^|;\s*)nww_session=([^;]+)/)?.[1] || "");
    let session = token ? await store.readSession?.(token) : null;
    if (token && !session?.user) {
        const state = await store.read();
        const saved = (state.sessions || []).find((item) => item.token === token && Number(item.expiresAt) > Date.now());
        const account = saved ? (state.users || []).find((item) => item.id === saved.userId && !item.disabled) : null;
        if (account) {
            session = { user: { id: account.id, username: account.username, role: account.role, credits: account.credits, disabled: false, createdAt: account.createdAt }, expiresAt: saved.expiresAt };
            await store.writeSession?.(token, session);
        }
    }
    const user = session?.user;
    if (!user) {
        res.statusCode = 401;
        res.setHeader("content-type", "application/json; charset=utf-8");
        res.end(JSON.stringify({ ok: false, error: "请先刷新页面后再查看" }));
        return;
    }
    const url = new URL(request.url);
    if (request.method === "POST") {
        if (user.role !== "user") {
            res.statusCode = 200;
            res.setHeader("content-type", "application/json; charset=utf-8");
            res.end(JSON.stringify({ ok: true, ignored: true }));
            return;
        }
        const body = await request.json().catch(() => ({}));
        await generationLog.append({
            id: crypto.randomUUID(),
            userId: user.id,
            username: user.username,
            model: body.model,
            kind: body.kind,
            createdAt: Date.now(),
        });
    } else if (request.method === "GET" && user.role === "admin") {
        const items = await generationLog.list(url.searchParams.get("userId") || "");
        res.statusCode = 200;
        res.setHeader("content-type", "application/json; charset=utf-8");
        res.end(JSON.stringify({ ok: true, items }));
        return;
    } else {
        res.statusCode = user.role === "admin" ? 404 : 403;
    }
    if (!res.headersSent) {
        res.setHeader("content-type", "application/json; charset=utf-8");
        res.end(JSON.stringify({ ok: res.statusCode < 300, error: res.statusCode < 300 ? undefined : "无法读取生成记录" }));
    }
}

export async function handleLocalBilling(req, res) {
    const request = await incomingToRequest(req);
    const response = await handleBillingRequest(request, store, readEnv(), { generationEvents });
    await writeNodeResponse(res, response);
}
