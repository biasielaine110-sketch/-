#!/usr/bin/env node
/**
 * 本机视频转码服务（H.265/HEVC / ProRes → H.264 MP4）。
 *
 * 🔴 为什么必须在**服务端**转：Chrome 报「没装 HEVC 扩展时无法解码」不是缺个参数，而是
 *    浏览器里根本没有 HEVC 解码器 —— `<video>`、WebCodecs、mediabunny 三条路都依赖同一个
 *    系统解码能力，所以画布前端永远做不到「把 HEVC 解出来再重编码」。只能把字节交给本机
 *    ffmpeg，转完再传回来。
 *
 * 因此本服务天然**只在本机有效**：别人访问线上 pages.dev 时，他们电脑上没有这个服务，
 * 前端探测失败就如实说「需要在这台电脑上运行转码服务」，绝不假装在转。
 *
 * 用法：
 *   node tools/video-transcode/server.mjs            # 默认 127.0.0.1:17400
 *   start-transcode.bat                              # Windows 双击启动
 *
 * 环境变量：
 *   TRANSCODE_PORT    监听端口，默认 17400
 *   TRANSCODE_HOST    监听地址，默认 127.0.0.1（别改成 0.0.0.0 除非你知道代价）
 *   TRANSCODE_TOKEN   可选访问令牌，设了就要带 ?token=
 *   FFMPEG_PATH       显式指定 ffmpeg 可执行文件
 */
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";

const PORT = Number(process.env.TRANSCODE_PORT || 17400);
const HOST = process.env.TRANSCODE_HOST || "127.0.0.1";
const TOKEN = String(process.env.TRANSCODE_TOKEN || "").trim();
/** 单次请求上限：HEVC 原片动辄几百 MB，给到 2GB；再大就请用户先剪短。 */
const MAX_UPLOAD_BYTES = 2 * 1024 * 1024 * 1024;
/** 转码超时：长片 + 软编可以很慢，给 30 分钟。 */
const TRANSCODE_TIMEOUT_MS = 30 * 60 * 1000;

function log(...args) {
    console.log(`[transcode] ${new Date().toISOString()}`, ...args);
}

/** 找 ffmpeg：环境变量 → 本机已知安装位置 → PATH。 */
function resolveFfmpeg() {
    const explicit = String(process.env.FFMPEG_PATH || "").trim();
    if (explicit && fs.existsSync(explicit)) return explicit;
    const workspaceNodeModules = path.join(os.homedir(), ".workbuddy", "binaries", "node", "workspace", "node_modules");
    const candidates = [
        path.join(workspaceNodeModules, "@ffmpeg-installer", "win32-x64", "ffmpeg.exe"),
        path.join(workspaceNodeModules, "@ffmpeg-installer", "darwin-x64", "ffmpeg"),
        path.join(workspaceNodeModules, "@ffmpeg-installer", "linux-x64", "ffmpeg"),
        "ffmpeg",
    ];
    for (const candidate of candidates) {
        if (candidate === "ffmpeg") return "ffmpeg";
        if (fs.existsSync(candidate)) return candidate;
    }
    return "ffmpeg";
}

const FFMPEG = resolveFfmpeg();

function cors(res) {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Private-Network", "true");
    res.setHeader("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, X-Requested-With, X-Mochiani-Token");
    res.setHeader("Access-Control-Expose-Headers", "Content-Type, X-Transcode-Duration");
    res.setHeader("Access-Control-Max-Age", "86400");
}

function sendJson(res, status, body) {
    cors(res);
    res.statusCode = status;
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    res.end(JSON.stringify(body));
}

function readRequestToken(req, url) {
    const header = String(req.headers["x-mochiani-token"] || "").trim();
    if (header) return header;
    return String(url.searchParams.get("token") || "").trim();
}

/** 把请求体原样落到临时文件 —— 几百 MB 不能全塞内存。 */
function receiveToFile(req, filePath) {
    return new Promise((resolve, reject) => {
        let bytes = 0;
        const out = fs.createWriteStream(filePath);
        req.on("data", (chunk) => {
            bytes += chunk.length;
            if (bytes > MAX_UPLOAD_BYTES) {
                req.destroy();
                out.destroy();
                reject(new Error("文件超过 2GB 上限，请先剪短再转"));
                return;
            }
        });
        req.on("error", (error) => {
            out.destroy();
            reject(error);
        });
        out.on("error", reject);
        out.on("finish", () => resolve(bytes));
        req.pipe(out);
    });
}

/**
 * 跑 ffmpeg。统一输出：H.264 High / yuv420p / AAC 48k 立体声 / faststart，
 * 这是 Chrome 最稳的一档（High@L4.0 以内、8bit 4:2:0）。
 */
function runFfmpeg(inputPath, outputPath, onProgress) {
    const args = [
        "-y",
        "-hide_banner",
        "-loglevel", "error",
        "-i", inputPath,
        // 画面：H.264 High，8bit 4:2:0（Chrome 唯一稳定支持的一组）
        "-c:v", "libx264",
        "-profile:v", "high",
        "-pix_fmt", "yuv420p",
        "-preset", "veryfast",
        "-crf", "20",
        // 音轨：AAC 48k 立体声；没有音轨时 -an 兜底
        "-c:a", "aac",
        "-b:a", "192k",
        "-ar", "48000",
        "-ac", "2",
        // 浏览器边下边播必需
        "-movflags", "+faststart",
        outputPath,
    ];
    return new Promise((resolve, reject) => {
        const child = spawn(FFMPEG, args, { windowsHide: true });
        let stderr = "";
        const timer = setTimeout(() => {
            child.kill("SIGKILL");
            reject(new Error(`转码超时（${Math.round(TRANSCODE_TIMEOUT_MS / 60000)} 分钟）`));
        }, TRANSCODE_TIMEOUT_MS);
        child.stderr.on("data", (chunk) => {
            stderr += chunk.toString();
            if (stderr.length > 8000) stderr = stderr.slice(-8000);
        });
        onProgress?.(child);
        child.on("error", (error) => {
            clearTimeout(timer);
            reject(new Error(`ffmpeg 起不来（${FFMPEG}）：${error.message}`));
        });
        child.on("close", (code) => {
            clearTimeout(timer);
            if (code === 0) {
                resolve(stderr);
                return;
            }
            reject(new Error(`ffmpeg 退出码 ${code}：${stderr.trim().split("\n").slice(-3).join(" ")}`));
        });
    });
}

const server = http.createServer(async (req, res) => {
    if (req.method === "OPTIONS") {
        cors(res);
        res.statusCode = 204;
        res.end();
        return;
    }

    const url = new URL(req.url || "/", `http://${HOST}:${PORT}`);
    const pathname = url.pathname.replace(/\/+$/, "") || "/";
    const isHealth = req.method === "GET" && (pathname === "/" || pathname === "/health");

    if (TOKEN && !isHealth && readRequestToken(req, url) !== TOKEN) {
        sendJson(res, 401, { ok: false, code: "UNAUTHORIZED", error: "转码服务需要令牌：地址里带 ?token=…" });
        return;
    }

    if (isHealth) {
        // 顺便报一下 ffmpeg 到底能不能用，前端据此区分「服务没开」和「服务在但缺 ffmpeg」。
        const ffmpegOk = await new Promise((resolve) => {
            const probe = spawn(FFMPEG, ["-version"], { windowsHide: true });
            probe.on("error", () => resolve(false));
            probe.on("close", (code) => resolve(code === 0));
        });
        sendJson(res, 200, {
            ok: true,
            service: "video-transcode",
            ffmpeg: FFMPEG,
            ffmpegOk,
            authRequired: Boolean(TOKEN),
            hint: "浏览器解不开 HEVC/ProRes，本服务用 ffmpeg 转成 H.264 MP4",
        });
        return;
    }

    if (req.method === "POST" && pathname === "/transcode") {
        const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
        const workDir = path.join(os.tmpdir(), "atelier-transcode", stamp);
        fs.mkdirSync(workDir, { recursive: true });
        const ext = path.extname(String(url.searchParams.get("name") || "")).replace(/[^.a-z0-9]/gi, "") || ".bin";
        const inputPath = path.join(workDir, `input${ext}`);
        const outputPath = path.join(workDir, "output.mp4");
        try {
            const bytes = await receiveToFile(req, inputPath);
            log(`收到 ${(bytes / 1024 / 1024).toFixed(1)}MB，开始转码`);
            const t0 = Date.now();
            await runFfmpeg(inputPath, outputPath);
            const durationMs = Date.now() - t0;
            const stat = fs.statSync(outputPath);
            log(`转码完成 ${(stat.size / 1024 / 1024).toFixed(1)}MB，用时 ${(durationMs / 1000).toFixed(1)}s`);
            cors(res);
            res.statusCode = 200;
            res.setHeader("Content-Type", "video/mp4");
            res.setHeader("Content-Length", String(stat.size));
            res.setHeader("Cache-Control", "no-store");
            res.setHeader("X-Transcode-Duration", String(durationMs));
            const stream = fs.createReadStream(outputPath);
            stream.pipe(res);
            stream.on("close", () => fs.rm(workDir, { recursive: true, force: true }, () => undefined));
            res.on("close", () => fs.rm(workDir, { recursive: true, force: true }, () => undefined));
            return;
        } catch (error) {
            log("转码失败", error?.message || error);
            fs.rm(workDir, { recursive: true, force: true }, () => undefined);
            if (!res.headersSent) {
                sendJson(res, 500, { ok: false, code: "TRANSCODE_FAILED", error: error?.message || String(error) });
            } else {
                res.end();
            }
            return;
        }
    }

    sendJson(res, 404, { ok: false, code: "NOT_FOUND", error: `未知路径 ${pathname}` });
});

server.listen(PORT, HOST, () => {
    log(`listening http://${HOST}:${PORT}`);
    log(`ffmpeg: ${FFMPEG}`);
    if (HOST !== "127.0.0.1") log("⚠️ 监听地址不是 127.0.0.1：任何能访问这台机器的人都能让它转码");
});
