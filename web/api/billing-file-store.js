import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { emptyBillingState } from "../functions/_lib/billing-api.js";

const webDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dataDir = resolve(webDir, ".data");
const dataFile = resolve(dataDir, "billing.json");
const generationEventFile = resolve(dataDir, "generation-events.json");
const sessionFile = resolve(dataDir, "billing-sessions.json");
const jobFile = resolve(dataDir, "billing-jobs.json");

let queue = Promise.resolve();

function readState() {
    try {
        if (!existsSync(dataFile)) return emptyBillingState();
        return JSON.parse(readFileSync(dataFile, "utf8"));
    } catch {
        return emptyBillingState();
    }
}

function writeState(state) {
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(dataFile, JSON.stringify(state, null, 2), "utf8");
}

export function createFileBillingStore() {
    return {
        read() {
            const run = queue.then(() => readState());
            queue = run.catch(() => {});
            return run;
        },
        write(state) {
            const run = queue.then(() => {
                writeState(state);
                return state;
            });
            queue = run.catch(() => {});
            return run;
        },
        async readActiveSession(userId) {
            try {
                if (!userId || !existsSync(sessionFile)) return "";
                const saved = JSON.parse(readFileSync(sessionFile, "utf8"));
                const active = saved?.[`__active:${userId}`];
                return typeof active === "string" ? active : "";
            } catch {
                return "";
            }
        },
        async readSession(token) {
            try {
                if (!existsSync(sessionFile)) return null;
                const saved = JSON.parse(readFileSync(sessionFile, "utf8"));
                const session = saved?.[token];
                if (!session?.user || Number(session.expiresAt) <= Date.now()) return null;
                const active = saved?.[`__active:${session.user.id}`];
                if (typeof active === "string" && active !== token) return null;
                return { user: session.user, expiresAt: Number(session.expiresAt) };
            } catch {
                return null;
            }
        },
        async writeSession(token, session) {
            mkdirSync(dataDir, { recursive: true });
            const current = existsSync(sessionFile) ? JSON.parse(readFileSync(sessionFile, "utf8")) : {};
            current[token] = session;
            if (session?.user?.id) current[`__active:${session.user.id}`] = token;
            writeFileSync(sessionFile, JSON.stringify(current), "utf8");
        },
        async deleteSession(token) {
            if (!token || !existsSync(sessionFile)) return;
            const current = JSON.parse(readFileSync(sessionFile, "utf8"));
            if (!current || typeof current !== "object" || !(token in current)) return;
            delete current[token];
            writeFileSync(sessionFile, JSON.stringify(current), "utf8");
        },
        async readJob(jobId) {
            const id = String(jobId || "").trim();
            if (!id) return null;
            try {
                if (!existsSync(jobFile)) return null;
                const saved = JSON.parse(readFileSync(jobFile, "utf8"));
                return saved?.[id] || null;
            } catch {
                return null;
            }
        },
        async writeJob(job) {
            if (!job?.id) return;
            mkdirSync(dataDir, { recursive: true });
            const current = existsSync(jobFile) ? JSON.parse(readFileSync(jobFile, "utf8")) : {};
            current[job.id] = job;
            writeFileSync(jobFile, JSON.stringify(current), "utf8");
        },
    };
}

/** 本地开发用的生成统计存储。和积分账本分开，避免一次积分快照覆盖把点击记录冲掉。 */
export function createFileGenerationEventKv() {
    return {
        async get(key) {
            try {
                if (!existsSync(generationEventFile)) return null;
                const parsed = JSON.parse(readFileSync(generationEventFile, "utf8"));
                return parsed && typeof parsed === "object" ? parsed[key] ?? null : null;
            } catch {
                return null;
            }
        },
        async put(key, value) {
            mkdirSync(dataDir, { recursive: true });
            const current = existsSync(generationEventFile) ? JSON.parse(readFileSync(generationEventFile, "utf8")) : {};
            current[key] = JSON.parse(value);
            writeFileSync(generationEventFile, JSON.stringify(current), "utf8");
        },
        async list({ prefix = "", cursor } = {}) {
            const current = existsSync(generationEventFile) ? JSON.parse(readFileSync(generationEventFile, "utf8")) : {};
            const names = Object.keys(current || {}).filter((name) => name.startsWith(prefix)).sort();
            const start = cursor ? Number(cursor) : 0;
            const slice = names.slice(start, start + 1000);
            return {
                keys: slice.map((name) => ({ name })),
                list_complete: start + slice.length >= names.length,
                cursor: start + slice.length >= names.length ? undefined : String(start + slice.length),
            };
        },
    };
}
