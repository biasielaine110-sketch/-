/**
 * 本机画布媒体缓存目录。
 *
 * 浏览器拿不到真实磁盘路径，也不能在没手势时创建本机目录。
 * 本地 Node（vite dev / preview）代为建目录并读写文件。
 * 手动路径记在 `web/.data/local-cache.json`；没手动设置时用默认目录
 * （D:\Nww画布\画布媒体库，缺 D 盘落 E 盘；旧默认 D:\HuaBu_huancun 只读兜底）。
 */
import { createReadStream, createWriteStream, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { mkdir, rename, unlink } from "node:fs/promises";
import { dirname, isAbsolute, resolve, sep } from "node:path";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";

const webDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const CONFIG_PATH = resolve(webDir, ".data", "local-cache.json");
// 默认媒体库（用户 2027-01-03）：D 盘存在用 D:\Nww画布\画布媒体库，缺 D 盘落 E 盘同名目录。
// HUABU_CACHE_DIR 环境变量仍可整体覆盖默认路径。
const DEFAULT_CACHE_CANDIDATES = process.platform === "win32" ? ["D:\\Nww画布\\画布媒体库", "E:\\Nww画布\\画布媒体库"] : [];
// 旧默认目录（2027-01-03 前）：手动路径不存在时，读/删会兜底到旧目录，已生成的媒体不会「消失」。
const LEGACY_DEFAULT_PATH = process.platform === "win32" ? "D:\\HuaBu_huancun" : "";

function defaultCachePath() {
    const env = normalizeAbsolutePath(process.env.HUABU_CACHE_DIR || "");
    if (env) return env;
    for (const candidate of DEFAULT_CACHE_CANDIDATES) {
        const path = normalizeAbsolutePath(candidate);
        if (path && driveRootExists(path)) return path;
    }
    return DEFAULT_CACHE_CANDIDATES.length ? normalizeAbsolutePath(DEFAULT_CACHE_CANDIDATES[0]) : "";
}

function json(res, status, body) {
    res.statusCode = status;
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    res.end(JSON.stringify(body));
}

function isLoopback(req) {
    const ip = String(req.socket?.remoteAddress || "");
    return ip === "127.0.0.1" || ip === "::1" || ip === "::ffff:127.0.0.1";
}

function readManualPath() {
    try {
        if (!existsSync(CONFIG_PATH)) return "";
        const parsed = JSON.parse(readFileSync(CONFIG_PATH, "utf8"));
        return typeof parsed?.manualPath === "string" ? parsed.manualPath.trim() : "";
    } catch {
        return "";
    }
}

function writeManualPath(manualPath) {
    mkdirSync(dirname(CONFIG_PATH), { recursive: true });
    if (!manualPath) {
        writeFileSync(CONFIG_PATH, JSON.stringify({ manualPath: "" }, null, 2));
        return;
    }
    writeFileSync(CONFIG_PATH, JSON.stringify({ manualPath }, null, 2));
}

function normalizeAbsolutePath(value) {
    const raw = String(value || "").trim();
    if (!raw) return "";
    const resolved = resolve(raw);
    if (!isAbsolute(resolved)) return "";
    if (resolved.includes("\0")) return "";
    return resolved;
}

function driveRootExists(absolutePath) {
    if (process.platform !== "win32") return existsSync(absolutePath) || true;
    const root = absolutePath.slice(0, 2);
    return /^[a-zA-Z]:$/.test(root) && existsSync(`${root}\\`);
}

function resolveActiveRoot() {
    const manual = normalizeAbsolutePath(readManualPath());
    if (manual) return { path: manual, source: "manual" };
    const fallback = defaultCachePath();
    if (fallback && driveRootExists(fallback)) return { path: fallback, source: "default" };
    return { path: "", source: "none" };
}

function ensureRoot(root) {
    mkdirSync(root, { recursive: true });
    mkdirSync(resolve(root, "images"), { recursive: true });
    mkdirSync(resolve(root, "media"), { recursive: true });
}

function libraryFile(root, storageKey) {
    const key = String(storageKey || "").trim();
    if (!key || key.length > 240 || /[\\/]/.test(key) || key.includes("..")) return null;
    const safe = key.replace(/:/g, "__").replace(/[\\/:*?"<>|]/g, "_");
    const folder = key.startsWith("image:") ? "images" : "media";
    const file = resolve(root, folder, safe);
    const base = resolve(root, folder) + sep;
    if (!file.startsWith(base)) return null;
    return file;
}

function readBody(req) {
    return new Promise((resolveBody, reject) => {
        const chunks = [];
        req.on("data", (chunk) => chunks.push(chunk));
        req.on("end", () => resolveBody(chunks.length ? Buffer.concat(chunks) : Buffer.alloc(0)));
        req.on("error", reject);
    });
}

function statusPayload(ensured) {
    const active = resolveActiveRoot();
    const exists = Boolean(active.path && existsSync(active.path));
    const legacy = normalizeAbsolutePath(LEGACY_DEFAULT_PATH);
    return {
        available: Boolean(active.path),
        path: active.path,
        source: active.source,
        defaultPath: defaultCachePath(),
        legacyPath: legacy && existsSync(legacy) ? legacy : "",
        manualPath: normalizeAbsolutePath(readManualPath()),
        exists,
        ensured: Boolean(ensured && exists),
    };
}

export async function handleLocalCache(req, res) {
    if (!isLoopback(req)) {
        json(res, 403, { error: "local cache is only available on this machine" });
        return;
    }
    const url = new URL(req.url || "/", "http://127.0.0.1");
    const method = String(req.method || "GET").toUpperCase();

    if (url.pathname === "/api/local-cache" && method === "GET") {
        json(res, 200, statusPayload(false));
        return;
    }

    if (url.pathname === "/api/local-cache/ensure" && method === "POST") {
        const active = resolveActiveRoot();
        if (!active.path) {
            json(res, 409, { ...statusPayload(false), error: "default cache drive is unavailable" });
            return;
        }
        ensureRoot(active.path);
        json(res, 200, statusPayload(true));
        return;
    }

    if (url.pathname === "/api/local-cache/path" && method === "PUT") {
        const body = JSON.parse((await readBody(req)).toString("utf8") || "{}");
        const next = normalizeAbsolutePath(body?.path);
        if (!next) {
            json(res, 400, { error: "path must be an absolute folder" });
            return;
        }
        if (!driveRootExists(next)) {
            json(res, 400, { error: "drive is unavailable" });
            return;
        }
        writeManualPath(next);
        ensureRoot(next);
        json(res, 200, statusPayload(true));
        return;
    }

    if (url.pathname === "/api/local-cache/path" && method === "DELETE") {
        writeManualPath("");
        const active = resolveActiveRoot();
        if (active.path) ensureRoot(active.path);
        json(res, 200, statusPayload(Boolean(active.path)));
        return;
    }

    if (url.pathname === "/api/local-cache/blob") {
        const active = resolveActiveRoot();
        if (!active.path) {
            json(res, 409, { error: "cache path unavailable" });
            return;
        }
        ensureRoot(active.path);
        const file = libraryFile(active.path, url.searchParams.get("key") || "");
        if (!file) {
            json(res, 400, { error: "invalid storage key" });
            return;
        }
        if (method === "GET" || method === "HEAD") {
            if (!existsSync(file) || !statSync(file).isFile()) {
                // 旧默认目录兜底：默认路径切换后（HuaBu_huancun → Nww画布），没手动改过路径的
                // 老用户旧媒体仍在旧目录里，读不到会让历史图片/视频全部「变黑」。
                const legacyRoot = normalizeAbsolutePath(LEGACY_DEFAULT_PATH);
                if (legacyRoot && existsSync(legacyRoot)) {
                    const legacyFile = libraryFile(legacyRoot, url.searchParams.get("key") || "");
                    if (legacyFile && existsSync(legacyFile) && statSync(legacyFile).isFile()) {
                        res.statusCode = 200;
                        res.setHeader("Content-Type", "application/octet-stream");
                        res.setHeader("Cache-Control", "no-store");
                        if (method === "HEAD") {
                            res.end();
                            return;
                        }
                        createReadStream(legacyFile).pipe(res);
                        return;
                    }
                }
                res.statusCode = 404;
                res.end();
                return;
            }
            res.statusCode = 200;
            res.setHeader("Content-Type", "application/octet-stream");
            res.setHeader("Cache-Control", "no-store");
            if (method === "HEAD") {
                res.end();
                return;
            }
            createReadStream(file).pipe(res);
            return;
        }
        if (method === "PUT") {
            await mkdir(dirname(file), { recursive: true });
            const temp = `${file}.part`;
            try {
                await pipeline(req, createWriteStream(temp));
                const bytes = existsSync(temp) ? statSync(temp).size : 0;
                if (!bytes) {
                    await unlink(temp).catch(() => undefined);
                    json(res, 400, { error: "empty body" });
                    return;
                }
                await unlink(file).catch(() => undefined);
                await rename(temp, file);
                json(res, 200, { ok: true, bytes });
            } catch (error) {
                await unlink(temp).catch(() => undefined);
                throw error;
            }
            return;
        }
        if (method === "DELETE") {
            try {
                await unlink(file);
            } catch {
                // already gone
            }
            // 旧默认目录同名文件一并删：清理 IndexedDB 副本时不会误判「本地还有」。
            const legacyRoot = normalizeAbsolutePath(LEGACY_DEFAULT_PATH);
            if (legacyRoot && existsSync(legacyRoot)) {
                const legacyFile = libraryFile(legacyRoot, url.searchParams.get("key") || "");
                if (legacyFile) await unlink(legacyFile).catch(() => undefined);
            }
            json(res, 200, { ok: true });
            return;
        }
    }

    json(res, 404, { error: "not found" });
}
