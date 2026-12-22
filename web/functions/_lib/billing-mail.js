/**
 * 注册验证码发信。
 * 优先走 Resend HTTP API；没有 Resend 时走 SMTP 465。
 * 本地 Node 用 TLS，Cloudflare Pages 用 TCP socket。MAIL_DEV_INBOX=1 时只写到本地文件。
 */

const CODE_TTL_MINUTES = 10;

function mailFrom(env) {
    return String(env?.MAIL_FROM || env?.SMTP_USER || "").trim();
}

function smtpUser(env) {
    return String(env?.SMTP_USER || env?.MAIL_FROM || "").trim();
}

function inferSmtpHost(mailbox) {
    const domain = String(mailbox || "").trim().toLowerCase().split("@")[1] || "";
    if (domain === "qq.com" || domain === "foxmail.com") return "smtp.qq.com";
    if (domain === "163.com") return "smtp.163.com";
    if (domain === "126.com") return "smtp.126.com";
    if (domain === "yeah.net") return "smtp.yeah.net";
    return "";
}

function smtpHost(env) {
    return String(env?.SMTP_HOST || "").trim() || inferSmtpHost(smtpUser(env) || mailFrom(env));
}

export function isMailDevInbox(env) {
    return String(env?.MAIL_DEV_INBOX || "").trim() === "1";
}

export function isMailConfigured(env) {
    if (isMailDevInbox(env)) return true;
    if (String(env?.RESEND_API_KEY || "").trim() && mailFrom(env)) return true;
    return Boolean(smtpHost(env) && smtpUser(env) && String(env?.SMTP_PASS || "").trim() && mailFrom(env));
}

function registerMailText(code) {
    return `你的注册验证码是 ${code}，${CODE_TTL_MINUTES} 分钟内有效。如果不是你本人操作，请忽略这封邮件。`;
}

function adminGrantMailText(code) {
    return `管理员积分变更验证码是 ${code}，${CODE_TTL_MINUTES} 分钟内有效。请在管理页面完成发放或扣减；如果不是你本人操作，请忽略这封邮件。`;
}

function utf8Base64(value) {
    const bytes = new TextEncoder().encode(String(value || ""));
    let binary = "";
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return btoa(binary);
}

async function sendByResend(env, to, code, purpose = "register") {
    const subject = purpose === "admin-grant" ? "管理员积分变更验证码" : "注册验证码";
    const text = purpose === "admin-grant" ? adminGrantMailText(code) : registerMailText(code);
    const response = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: {
            Authorization: `Bearer ${String(env.RESEND_API_KEY || "").trim()}`,
            "Content-Type": "application/json",
        },
        body: JSON.stringify({
            from: mailFrom(env),
            to: [to],
            subject,
            text,
        }),
    });
    if (!response.ok) {
        const detail = await response.text().catch(() => "");
        throw new Error(detail.trim() || `发信失败 (${response.status})`);
    }
}

function encodeSmtpLine(value) {
    return String(value || "").replace(/\r?\n/g, " ");
}

function createSmtpIo(readChunk, writeBytes, close) {
    const decoder = new TextDecoder();
    const encoder = new TextEncoder();
    let buffer = "";

    async function readReply() {
        while (true) {
            const lines = buffer.split(/\r?\n/).filter(Boolean);
            const last = lines[lines.length - 1] || "";
            if (/^\d{3} /.test(last)) {
                const text = buffer;
                buffer = "";
                return { code: Number(last.slice(0, 3)), text };
            }
            const chunk = await readChunk();
            if (!chunk) break;
            buffer += decoder.decode(chunk, { stream: true });
        }
        return { code: 0, text: buffer };
    }

    async function command(line, expected) {
        if (line != null) await writeBytes(encoder.encode(`${line}\r\n`));
        const reply = await readReply();
        if (expected && !expected.includes(reply.code)) {
            throw new Error(`SMTP ${reply.code || "无响应"}`);
        }
        return reply;
    }

    return { command, close };
}

async function runSmtpConversation(io, env, to, code, purpose = "register") {
    const subject = purpose === "admin-grant" ? "管理员积分变更验证码" : "注册验证码";
    const text = purpose === "admin-grant" ? adminGrantMailText(code) : registerMailText(code);
    await io.command(null, [220]);
    await io.command("EHLO localhost", [250]);
    await io.command("AUTH LOGIN", [334]);
    await io.command(utf8Base64(smtpUser(env)), [334]);
    await io.command(utf8Base64(String(env.SMTP_PASS || "")), [235]);
    const from = mailFrom(env);
    await io.command(`MAIL FROM:<${from}>`, [250]);
    await io.command(`RCPT TO:<${to}>`, [250, 251]);
    await io.command("DATA", [354]);
    const payload = [
        `From: ${encodeSmtpLine(from)}`,
        `To: ${encodeSmtpLine(to)}`,
        "Subject: =?UTF-8?B?" + utf8Base64(subject) + "?=",
        "MIME-Version: 1.0",
        "Content-Type: text/plain; charset=UTF-8",
        "",
        text,
        ".",
    ].join("\r\n");
    await io.command(payload, [250]);
    await io.command("QUIT", [221, 250]).catch(() => {});
}

async function sendByNodeSmtp(env, to, code, purpose = "register") {
    const tls = await import("node:tls");
    const host = smtpHost(env);
    const port = Number(env.SMTP_PORT || 465);
    const socket = await new Promise((resolve, reject) => {
        const next = tls.connect({ host, port, servername: host }, () => resolve(next));
        next.once("error", reject);
    });
    const pending = [];
    const queued = [];
    let closed = false;
    const flush = (chunk) => {
        if (pending.length) pending.shift()(chunk);
        else queued.push(chunk);
    };
    socket.on("data", flush);
    socket.on("end", () => {
        closed = true;
        flush(null);
    });
    socket.on("error", () => {
        closed = true;
        flush(null);
    });
    const io = createSmtpIo(
        () =>
            new Promise((resolve) => {
                if (queued.length) resolve(queued.shift());
                else if (closed) resolve(null);
                else pending.push(resolve);
            }),
        (bytes) => {
            socket.write(bytes);
        },
        () => socket.end(),
    );
    try {
        await runSmtpConversation(io, env, to, code, purpose);
    } finally {
        io.close();
    }
}

async function sendByCloudflareSmtp(env, to, code, purpose = "register") {
    const { connect } = await import("cloudflare:sockets");
    const host = smtpHost(env);
    const port = Number(env.SMTP_PORT || 465);
    const socket = connect({ hostname: host, port }, { secureTransport: "on" });
    await socket.opened;
    const reader = socket.readable.getReader();
    const writer = socket.writable.getWriter();
    const io = createSmtpIo(
        async () => {
            const { value, done } = await reader.read();
            return done ? null : value;
        },
        (bytes) => writer.write(bytes),
        async () => {
            try {
                writer.releaseLock();
            } catch {}
            try {
                reader.releaseLock();
            } catch {}
            await socket.close().catch(() => {});
        },
    );
    try {
        await runSmtpConversation(io, env, to, code, purpose);
    } finally {
        await io.close();
    }
}

async function sendBySmtp(env, to, code, purpose = "register") {
    const host = smtpHost(env);
    const port = Number(env.SMTP_PORT || 465);
    if (!host) throw new Error("无法识别 SMTP 服务器，请填写 SMTP_HOST");
    if (port !== 465) throw new Error("SMTP 请使用 465 端口 SSL，或改用 Resend");
    let useCloudflare = false;
    try {
        await import("cloudflare:sockets");
        useCloudflare = true;
    } catch {
        useCloudflare = false;
    }
    if (useCloudflare) await sendByCloudflareSmtp(env, to, code, purpose);
    else await sendByNodeSmtp(env, to, code, purpose);
}

async function writeDevInbox(to, code) {
    const { mkdirSync, writeFileSync } = await import("node:fs");
    const { dirname, resolve } = await import("node:path");
    const { fileURLToPath } = await import("node:url");
    const file = resolve(dirname(fileURLToPath(import.meta.url)), "../../.data/mail-dev.json");
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify({ to, code, sentAt: Date.now() }, null, 2), "utf8");
}

/**
 * @param {Record<string, string | undefined>} env
 * @param {{ to: string, code: string, purpose?: "register" | "admin-grant" }} payload
 */
export async function sendRegisterCodeEmail(env, payload) {
    const to = String(payload.to || "").trim().toLowerCase();
    const code = String(payload.code || "").trim();
    const purpose = payload.purpose === "admin-grant" ? "admin-grant" : "register";
    if (!to || !code) throw new Error("发信参数不完整");
    if (!isMailConfigured(env)) throw new Error("尚未配置发信邮箱，请先设置 SMTP 或 Resend");
    if (isMailDevInbox(env)) {
        await writeDevInbox(to, code);
        return;
    }
    if (String(env.RESEND_API_KEY || "").trim()) {
        await sendByResend(env, to, code, purpose);
        return;
    }
    await sendBySmtp(env, to, code, purpose);
}
