// 一次性自测：只测 carton 分支（清单 + 取图）。需要漫剧编辑器页面处于前台。
import { spawn } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

const PORT = 17495;
const TOKEN = "selftest-token";
const cwd = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const child = spawn(process.execPath, ["server.mjs"], {
    cwd,
    env: { ...process.env, MOCHIANI_BRIDGE_PORT: String(PORT), MOCHIANI_BRIDGE_TOKEN: TOKEN },
    stdio: ["ignore", "pipe", "pipe"],
});
const logs = [];
child.stdout.on("data", (d) => logs.push(String(d)));
child.stderr.on("data", (d) => logs.push(String(d)));
const base = `http://127.0.0.1:${PORT}`;
const headers = { "x-mochiani-token": TOKEN };

async function getJson(p) {
    const res = await fetch(`${base}${p}`, { headers, signal: AbortSignal.timeout(180000) });
    return res.json();
}

try {
    for (let i = 0; i < 40; i += 1) {
        try {
            const r = await fetch(`${base}/health`, { headers, signal: AbortSignal.timeout(2000) });
            if (r.ok) break;
        } catch {
            /* 还没起 */
        }
        await sleep(500);
    }
    const ctx = await getJson("/api/context");
    if (ctx.kind !== "carton") {
        console.log("SKIP: 当前目标不是漫剧编辑器（kind=" + ctx.kind + "）。请把漫剧编辑器页面切到前台再跑。");
        console.log("PAGES:", JSON.stringify(ctx.pages || []).slice(0, 600));
    } else {
        console.log("TARGET carton ok, work=", ctx.work?.workName);
        const assets = await getJson("/api/assets?scope=all");
        const items = assets.items || [];
        console.log("ASSETS ok=", assets.ok, "count=", items.length, assets.ok ? "" : String(assets.error).slice(0, 200));
        const byScope = {};
        for (const item of items) byScope[item.scope] = (byScope[item.scope] || 0) + 1;
        console.log("BY SCOPE", JSON.stringify(byScope));
        console.log("SAMPLE", JSON.stringify(items.slice(0, 4), null, 1).slice(0, 900));
    }
} finally {
    child.kill();
    console.log("\n--- log ---");
    console.log(logs.join("").split("\n").slice(-10).join("\n"));
    process.exit(0);
}
