/**
 * Cursor Agent 本地桥：浏览器画布「AI 对话」→ 本机 Node → `@cursor/sdk`。
 * 第一版只回传 assistant 文本（tools: []），多轮靠 agentId resume。
 */

import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const apiDir = dirname(fileURLToPath(import.meta.url));
const DEFAULT_CWD = resolve(apiDir, "../..");
const DEFAULT_MODEL = "composer-2.5";

function readJsonBody(req) {
    return new Promise((resolveBody, reject) => {
        const chunks = [];
        req.on("data", (chunk) => chunks.push(chunk));
        req.on("end", () => {
            try {
                const raw = Buffer.concat(chunks).toString("utf8").trim();
                resolveBody(raw ? JSON.parse(raw) : {});
            } catch (error) {
                reject(error);
            }
        });
        req.on("error", reject);
    });
}

function sendJson(res, status, body) {
    if (res.headersSent) return;
    res.statusCode = status;
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.end(JSON.stringify(body));
}

function writeSse(res, payload) {
    if (res.writableEnded) return;
    res.write(`data: ${JSON.stringify(payload)}\n\n`);
}

function extractAssistantText(event) {
    if (!event || event.type !== "assistant") return "";
    const blocks = event.message?.content;
    if (!Array.isArray(blocks)) return "";
    return blocks
        .filter((block) => block && block.type === "text" && typeof block.text === "string")
        .map((block) => block.text)
        .join("");
}

/**
 * @param {import("node:http").IncomingMessage} req
 * @param {import("node:http").ServerResponse} res
 */
export async function handleCursorAgent(req, res) {
    const pathname = (req.url || "").split("?")[0] || "";
    if (!pathname.startsWith("/api/cursor-agent")) {
        res.statusCode = 404;
        res.end("not found");
        return;
    }

    if (req.method === "OPTIONS") {
        res.statusCode = 204;
        res.setHeader("Access-Control-Allow-Origin", "*");
        res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
        res.setHeader("Access-Control-Allow-Headers", "Content-Type");
        res.end();
        return;
    }

    if (req.method !== "POST" || pathname !== "/api/cursor-agent/chat") {
        sendJson(res, 405, { error: "仅支持 POST /api/cursor-agent/chat" });
        return;
    }

    let body;
    try {
        body = await readJsonBody(req);
    } catch {
        sendJson(res, 400, { error: "请求体不是合法 JSON" });
        return;
    }

    const apiKey = String(body.apiKey || process.env.CURSOR_API_KEY || "").trim();
    const prompt = String(body.prompt || "").trim();
    const agentId = String(body.agentId || "").trim();
    const modelId = String(body.model || DEFAULT_MODEL).trim() || DEFAULT_MODEL;
    const cwd = String(body.cwd || DEFAULT_CWD).trim() || DEFAULT_CWD;

    if (!apiKey) {
        sendJson(res, 401, { error: "缺少 Cursor API Key。请在画布偏好设置里填写，或设置环境变量 CURSOR_API_KEY。" });
        return;
    }
    if (!prompt) {
        sendJson(res, 400, { error: "prompt 不能为空" });
        return;
    }

    res.statusCode = 200;
    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    if (typeof res.flushHeaders === "function") res.flushHeaders();

    let disposed = false;
    const abort = () => {
        disposed = true;
        try {
            res.end();
        } catch {
            // ignore
        }
    };
    req.on("close", () => {
        disposed = true;
    });

    let agent;
    try {
        const { Agent } = await import("@cursor/sdk");
        const common = {
            apiKey,
            model: { id: modelId },
            // 第一版纯文本：不给内置工具，避免误改仓库文件。
            tools: [],
        };

        if (agentId) {
            agent = await Agent.resume(agentId, {
                ...common,
                local: { cwd, settingSources: [] },
            });
        } else {
            agent = await Agent.create({
                ...common,
                name: "Canvas Chat",
                local: { cwd, settingSources: [] },
            });
        }

        const run = await agent.send(prompt);
        let lastAssistant = "";
        let runId = "";

        for await (const event of run.stream()) {
            if (disposed) break;
            if (event?.run_id) runId = String(event.run_id);
            if (event?.type === "assistant") {
                const text = extractAssistantText(event);
                if (!text) continue;
                // stream 里 assistant 事件多为累计全文；只推增量。
                const delta = text.startsWith(lastAssistant) ? text.slice(lastAssistant.length) : text;
                lastAssistant = text;
                if (delta) writeSse(res, { type: "delta", text: delta });
            } else if (event?.type === "status" && event.status === "ERROR") {
                writeSse(res, { type: "error", message: event.message || "Cursor Agent 运行失败" });
            }
        }

        const result = await run.wait();
        const finalAgentId = String(agent.agentId || agentId || "");
        if (result?.status === "error") {
            writeSse(res, {
                type: "error",
                message: "Cursor Agent 本轮运行失败",
                agentId: finalAgentId,
                runId: result.id || runId,
            });
        } else {
            const finalText = String(result?.result || lastAssistant || "").trim();
            if (finalText && finalText !== lastAssistant) {
                const delta = finalText.startsWith(lastAssistant) ? finalText.slice(lastAssistant.length) : finalText;
                if (delta) writeSse(res, { type: "delta", text: delta });
                lastAssistant = finalText;
            }
            writeSse(res, {
                type: "done",
                text: lastAssistant,
                agentId: finalAgentId,
                runId: result?.id || runId,
                status: result?.status || "finished",
            });
        }
    } catch (error) {
        const message =
            error && typeof error === "object" && "message" in error && typeof error.message === "string"
                ? error.message
                : String(error || "Cursor Agent 启动失败");
        const retryable = Boolean(error && typeof error === "object" && "isRetryable" in error && error.isRetryable);
        writeSse(res, { type: "error", message, retryable });
    } finally {
        try {
            if (agent && typeof agent[Symbol.asyncDispose] === "function") {
                await agent[Symbol.asyncDispose]();
            } else if (agent && typeof agent.close === "function") {
                await agent.close();
            }
        } catch {
            // ignore dispose errors
        }
        if (!res.writableEnded) res.end();
    }
}
