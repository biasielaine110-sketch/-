/**
 * Cursor Agent 本地桥：浏览器画布「AI 对话」→ 本机 Node → `@cursor/sdk`。
 * - 流式文本经 SSE 回传
 * - 画布技能以 customTools 注册；调用时 SSE 下发 tool_call，浏览器执行后 POST tool-result
 * - 多轮靠 agentId resume；内置 shell/编辑工具关闭，只开 mcp（承载 customTools）
 */

import { randomUUID } from "node:crypto";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const apiDir = dirname(fileURLToPath(import.meta.url));
const DEFAULT_CWD = resolve(apiDir, "../..");
const DEFAULT_MODEL = "composer-2.5";
const TOOL_WAIT_MS = 5 * 60 * 1000;

/** @type {Map<string, { pending: Map<string, { resolve: (v: string) => void, reject: (e: Error) => void }>, closed: boolean }>} */
const sessions = new Map();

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

const AB_SHOT_ANCHOR = /^\s*subject_definitions\s*:/im;
const BOLD_TITLE_LINE = /^\*\*[^*\n]{2,120}\*\*\s*$/;

function latinLetterCount(text) {
    return (String(text || "").match(/[A-Za-z]/g) || []).length;
}

function cjkCount(text) {
    return (String(text || "").match(/[\u4e00-\u9fff]/g) || []).length;
}

function isBoldProgressTitle(line) {
    const raw = String(line || "").trim();
    if (!BOLD_TITLE_LINE.test(raw)) return false;
    const inner = raw.slice(2, -2).trim();
    if (cjkCount(inner) > 0) return false;
    return latinLetterCount(inner) >= 4;
}

function isMostlyEnglishLine(line) {
    const raw = String(line || "").trim();
    if (!raw) return false;
    if (isBoldProgressTitle(raw)) return true;
    const latin = latinLetterCount(raw);
    const cjk = cjkCount(raw);
    if (cjk > 0 && cjk >= Math.max(1, Math.floor(latin / 3))) return false;
    return latin >= 8 && latin > cjk * 3;
}

function looksLikeAgentEnglishProgress(text) {
    const raw = String(text || "").trim();
    if (!raw) return false;
    const lines = raw
        .split(/\n/)
        .map((line) => line.trim())
        .filter(Boolean);
    const boldTitles = lines.filter((line) => isBoldProgressTitle(line)).length;
    const englishLines = lines.filter((line) => isMostlyEnglishLine(line) && !isBoldProgressTitle(line)).length;
    const latin = latinLetterCount(raw);
    const cjk = cjkCount(raw);
    if (boldTitles >= 1 && englishLines >= 1 && latin > cjk * 2) return true;
    if (boldTitles >= 2 && latin > cjk * 3) return true;
    if (englishLines >= 2 && latin > 40 && latin > cjk * 3) return true;
    return false;
}

function stripLeadingEnglishProgressBlocks(text) {
    const lines = String(text || "").replace(/^\uFEFF/, "").split("\n");
    let i = 0;
    while (i < lines.length && !lines[i].trim()) i += 1;
    if (i >= lines.length || !isBoldProgressTitle(lines[i])) return String(text || "");

    while (i < lines.length && isBoldProgressTitle(lines[i].trim())) {
        i += 1;
        while (i < lines.length && !lines[i].trim()) i += 1;
        while (i < lines.length) {
            const trimmed = lines[i].trim();
            if (!trimmed) {
                i += 1;
                continue;
            }
            if (isBoldProgressTitle(trimmed)) break;
            if (!isMostlyEnglishLine(trimmed)) {
                while (i < lines.length && !lines[i].trim()) i += 1;
                return lines.slice(i).join("\n");
            }
            i += 1;
        }
    }

    while (i < lines.length && !lines[i].trim()) i += 1;
    if (i >= lines.length) return "";
    return lines.slice(i).join("\n");
}

function stripAgentProgressEnglish(text) {
    let t = String(text || "")
        .replace(/<think\b[^>]*>[\s\S]*?<\/think>/gi, "")
        .replace(/<\/?think\b[^>]*>/gi, "");
    if (!t.trim()) return "";

    const ab = t.search(AB_SHOT_ANCHOR);
    if (ab > 0) {
        const preamble = t.slice(0, ab);
        if (looksLikeAgentEnglishProgress(preamble) || /^\s*\*\*[^*\n]+\*\*\s*$/m.test(preamble)) {
            return t.slice(ab).replace(/^\s+/, "");
        }
    }

    t = stripLeadingEnglishProgressBlocks(t);
    if (looksLikeAgentEnglishProgress(t) && cjkCount(t) === 0) return "";
    return t.replace(/^\s+/, "");
}

const CURSOR_REPLY_GUARD =
    "【强制输出规则】只用简体中文回复用户。禁止输出英文步骤摘要、思考过程、进度小标题（例如 **Preserved structural integrity** 这类 Title Case 加粗块及其后英文段落）。不要复述工具过程。直接给出最终答案正文；若答案是 AB 镜格式，从 subject_definitions: 起输出。";

function closeSession(sessionId, reason) {
    const session = sessions.get(sessionId);
    if (!session) return;
    session.closed = true;
    for (const [, waiter] of session.pending) {
        waiter.reject(new Error(reason || "Cursor Agent 会话已结束"));
    }
    session.pending.clear();
    sessions.delete(sessionId);
}

/**
 * 浏览器回传画布技能执行结果。
 * POST /api/cursor-agent/tool-result  { sessionId, callId, result?, error? }
 */
async function handleToolResult(req, res) {
    let body;
    try {
        body = await readJsonBody(req);
    } catch {
        sendJson(res, 400, { error: "请求体不是合法 JSON" });
        return;
    }
    const sessionId = String(body.sessionId || "").trim();
    const callId = String(body.callId || "").trim();
    if (!sessionId || !callId) {
        sendJson(res, 400, { error: "缺少 sessionId 或 callId" });
        return;
    }
    const session = sessions.get(sessionId);
    if (!session || session.closed) {
        sendJson(res, 404, { error: "会话不存在或已结束" });
        return;
    }
    const waiter = session.pending.get(callId);
    if (!waiter) {
        sendJson(res, 404, { error: "找不到对应的工具调用" });
        return;
    }
    session.pending.delete(callId);
    if (body.error) {
        waiter.resolve(`工具执行失败：${String(body.error)}`);
    } else {
        waiter.resolve(typeof body.result === "string" ? body.result : JSON.stringify(body.result ?? ""));
    }
    sendJson(res, 200, { ok: true });
}

/**
 * @param {Array<{ name?: string, description?: string, parameters?: Record<string, unknown> }>} toolDefs
 * @param {string} sessionId
 * @param {import("node:http").ServerResponse} res
 */
function buildCustomTools(toolDefs, sessionId, res) {
    /** @type {Record<string, import("@cursor/sdk").SDKCustomTool>} */
    const customTools = {};
    for (const def of toolDefs) {
        const name = String(def?.name || "").trim();
        if (!name || customTools[name]) continue;
        const description = String(def.description || name);
        const inputSchema =
            def.parameters && typeof def.parameters === "object"
                ? def.parameters
                : { type: "object", properties: {}, additionalProperties: true };

        customTools[name] = {
            description,
            inputSchema,
            annotations: {
                title: name,
                openWorldHint: true,
                destructiveHint: /^(create_|generate_|update_|connect_)/.test(name),
            },
            execute: async (args, context) => {
                const session = sessions.get(sessionId);
                if (!session || session.closed) {
                    return { content: [{ type: "text", text: "会话已关闭，无法执行画布技能" }], isError: true };
                }
                const callId = String(context?.toolCallId || randomUUID());
                const resultPromise = new Promise((resolve, reject) => {
                    const timer = setTimeout(() => {
                        session.pending.delete(callId);
                        reject(new Error(`画布技能超时：${name}`));
                    }, TOOL_WAIT_MS);
                    session.pending.set(callId, {
                        resolve: (value) => {
                            clearTimeout(timer);
                            resolve(value);
                        },
                        reject: (error) => {
                            clearTimeout(timer);
                            reject(error);
                        },
                    });
                });

                writeSse(res, {
                    type: "tool_call",
                    sessionId,
                    callId,
                    name,
                    args: args && typeof args === "object" ? args : {},
                });

                try {
                    const result = await resultPromise;
                    return String(result ?? "");
                } catch (error) {
                    const message = error instanceof Error ? error.message : String(error);
                    return { content: [{ type: "text", text: message }], isError: true };
                }
            },
        };
    }
    return customTools;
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

    if (req.method === "POST" && pathname === "/api/cursor-agent/tool-result") {
        await handleToolResult(req, res);
        return;
    }

    if (req.method !== "POST" || pathname !== "/api/cursor-agent/chat") {
        sendJson(res, 405, { error: "仅支持 POST /api/cursor-agent/chat 或 /api/cursor-agent/tool-result" });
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
    const toolDefs = Array.isArray(body.tools) ? body.tools : [];

    if (!apiKey) {
        sendJson(res, 401, { error: "缺少 Cursor API Key。请在画布偏好设置里填写，或设置环境变量 CURSOR_API_KEY。" });
        return;
    }
    if (!prompt) {
        sendJson(res, 400, { error: "prompt 不能为空" });
        return;
    }

    const sessionId = randomUUID();
    sessions.set(sessionId, { pending: new Map(), closed: false });

    res.statusCode = 200;
    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    if (typeof res.flushHeaders === "function") res.flushHeaders();

    let disposed = false;
    req.on("close", () => {
        disposed = true;
        closeSession(sessionId, "客户端断开连接");
    });

    writeSse(res, { type: "session", sessionId });

    let agent;
    try {
        const { Agent } = await import("@cursor/sdk");
        const customTools = buildCustomTools(toolDefs, sessionId, res);
        const hasCanvasTools = Object.keys(customTools).length > 0;

        const common = {
            apiKey,
            model: { id: modelId },
            // 关闭内置文件/终端工具；有画布技能时仅开放 mcp（承载 customTools）。
            tools: hasCanvasTools ? ["mcp"] : [],
            ...(hasCanvasTools ? { local: { cwd, settingSources: [], customTools } } : { local: { cwd, settingSources: [] } }),
        };

        if (agentId) {
            agent = await Agent.resume(agentId, {
                apiKey: common.apiKey,
                model: common.model,
                tools: common.tools,
                local: common.local,
            });
        } else {
            agent = await Agent.create({
                ...common,
                name: "Canvas Chat",
            });
        }

        // resume 后若本轮才带上技能，用 send 的 local.customTools 覆盖。
        // 前置中文输出约束：抑制 Composer 把英文步骤摘要写进 assistant text。
        const guardedPrompt = `${CURSOR_REPLY_GUARD}\n\n${prompt}`;
        const run = await agent.send(guardedPrompt, hasCanvasTools ? { local: { customTools } } : undefined);
        let lastAssistant = "";
        let lastClean = "";
        let runId = "";

        for await (const event of run.stream()) {
            if (disposed) break;
            if (event?.run_id) runId = String(event.run_id);
            if (event?.type === "assistant") {
                const text = extractAssistantText(event);
                if (!text) continue;
                lastAssistant = text;
                const clean = stripAgentProgressEnglish(text);
                // 还在吐英文进度、正文未到：不往画布灌，避免用户看见一堆 Title Case。
                if (!clean) continue;
                const delta = clean.startsWith(lastClean) ? clean.slice(lastClean.length) : clean;
                lastClean = clean;
                if (delta) writeSse(res, { type: "delta", text: delta });
            } else if (event?.type === "tool_call") {
                // SDK 也会发 tool_call 状态事件；真正执行走 customTools.execute → 我们另发的 tool_call。
                writeSse(res, {
                    type: "tool_status",
                    name: event.name,
                    status: event.status,
                    callId: event.call_id,
                });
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
            const finalRaw = String(result?.result || lastAssistant || "").trim();
            const finalText = stripAgentProgressEnglish(finalRaw) || stripAgentProgressEnglish(lastAssistant) || lastClean;
            if (finalText && finalText !== lastClean) {
                const delta = finalText.startsWith(lastClean) ? finalText.slice(lastClean.length) : finalText;
                if (delta) writeSse(res, { type: "delta", text: delta });
                lastClean = finalText;
            }
            writeSse(res, {
                type: "done",
                text: lastClean,
                agentId: finalAgentId,
                runId: result?.id || runId,
                status: result?.status || "finished",
                sessionId,
            });
        }
    } catch (error) {
        const message =
            error && typeof error === "object" && "message" in error && typeof error.message === "string"
                ? error.message
                : String(error || "Cursor Agent 启动失败");
        const retryable = Boolean(error && typeof error === "object" && "isRetryable" in error && error.isRetryable);
        writeSse(res, { type: "error", message, retryable, sessionId });
    } finally {
        closeSession(sessionId, "本轮结束");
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
