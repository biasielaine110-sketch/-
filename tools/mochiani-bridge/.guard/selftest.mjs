// 一次性自测：直接 import 桥的 helper 不方便，改为「另起一个临时端口」跑同一份代码验证路由 + 取字节。
// 用法：node .guard/selftest.mjs
import { spawn } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

const PORT = 17497;
const TOKEN = "selftest-token";
const cwd = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const child = spawn(process.execPath, ["server.mjs"], {
    cwd,
    env: { ...process.env, PORT: String(PORT), MOCHIANI_BRIDGE_TOKEN: TOKEN, MOCHIANI_BRIDGE_PORT: String(PORT) },
    stdio: ["ignore", "pipe", "pipe"],
});
const logs = [];
child.stdout.on("data", (d) => logs.push(String(d)));
child.stderr.on("data", (d) => logs.push(String(d)));

const base = `http://127.0.0.1:${PORT}`;
const headers = { "x-mochiani-token": TOKEN };

async function req(path) {
    const res = await fetch(`${base}${path}`, { headers, signal: AbortSignal.timeout(120000) });
    const type = res.headers.get("content-type") || "";
    if (type.includes("json")) return { status: res.status, json: await res.json() };
    const buf = Buffer.from(await res.arrayBuffer());
    return { status: res.status, bytes: buf.length, type };
}

try {
    // 等就绪
    for (let i = 0; i < 40; i += 1) {
        try {
            const r = await fetch(`${base}/health`, { headers, signal: AbortSignal.timeout(2000) });
            if (r.ok) break;
        } catch {
            /* 还没起 */
        }
        await sleep(500);
    }
    console.log("HEALTH", JSON.stringify(await req("/health")).slice(0, 300));

    const assets = await req("/api/assets?scope=all");
    console.log("ASSETS status=", assets.status);
    const items = assets.json?.items || [];
    console.log("ASSETS ok=", assets.json?.ok, "kind=", assets.json?.kind, "count=", items.length);
    if (assets.json?.error) console.log("ASSETS error=", String(assets.json.error).slice(0, 200));
    const byScope = {};
    for (const item of items) byScope[item.scope] = (byScope[item.scope] || 0) + 1;
    console.log("BY SCOPE", JSON.stringify(byScope));
    console.log("SAMPLE", JSON.stringify(items.slice(0, 3), null, 1).slice(0, 700));

    // 逐类抽一条，真取一次字节，验证 asset-image / asset-media 能通
    {
        const direct = items.find((item) => item.url && /^https?:\/\//i.test(item.url));
        if (direct) {
            const r = await req(`/api/asset-media?kind=${direct.kind}&url=${encodeURIComponent(direct.url)}`);
            console.log(`FETCH direct(${direct.kind}): ${r.bytes != null ? `bytes=${r.bytes} type=${r.type}` : JSON.stringify(r.json).slice(0, 240)}`);
        }
    }
    for (const scope of ["character", "scene", "prop", "shot-image", "shot-video", "canvas"]) {
        const hit = items.find((item) => item.scope === scope);
        if (!hit) {
            console.log(`FETCH ${scope}: (清单里没有)`);
            continue;
        }
        const plan = hit.url && /^(https?:\/\/|data:)/i.test(hit.url)
            ? null
            : scope === "shot-image"
              ? `/api/asset-image?kind=shot&id=${encodeURIComponent(hit.id)}${hit.frame ? `&frame=${hit.frame}` : ""}`
              : scope === "shot-video"
                ? `/api/asset-media?kind=video&shotId=${encodeURIComponent(hit.id)}`
                : `/api/asset-image?kind=asset&id=${encodeURIComponent(hit.id)}&assetType=${encodeURIComponent(hit.assetType || "character")}`;
        if (!plan) {
            const r = await req(`/api/asset-media?kind=${hit.kind}&url=${encodeURIComponent(hit.url)}`);
            console.log(`FETCH ${scope}: ${r.bytes != null ? `bytes=${r.bytes} type=${r.type}` : JSON.stringify(r.json).slice(0, 200)}`);
        } else {
            const r = await req(plan);
            console.log(`FETCH ${scope}: ${r.bytes != null ? `bytes=${r.bytes} type=${r.type}` : JSON.stringify(r.json).slice(0, 200)}`);
        }
    }
} finally {
    child.kill();
    console.log("\n--- bridge log tail ---");
    console.log(logs.join("").split("\n").slice(-15).join("\n"));
    process.exit(0);
}
