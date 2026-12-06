/**
 * bridge-guard.cjs — 守住 MochiAni 本机桥 + 它的公网入口
 *
 * 为什么需要它（2026-12-06）：
 *  - 画布在手机上用，必须走公网 → 只有 Tailscale Funnel 这一条路；
 *  - 桥是普通 node 进程（`node server.mjs`），重启电脑 / 崩了就没了，画布就开始报
 *    `连不上本机桥: Failed to fetch`；
 *  - Funnel 的 `/mochiani` 路径会和 `/`、`/qf`、`/muse` 共用一份 serve 配置，
 *    `funnel --set-path` 每次都重写整份 → 别的路径一补，它可能就掉了；
 *  - 老地址还常被抄成 `:8443`（早就不监听）→ 必须打印正确地址，别让人再抄错。
 *
 * 每 30 秒做四件事：
 *  1) 桥进程在不在（探 127.0.0.1:<port>/health），不在就拉起来；
 *  2) 四条 Funnel 路由都在不在、指向对不对，缺了/错了立刻补（其它三条一起补，避免互挤）；
 *  3) 用 curl 从公网探一次 /mochiani/health（与浏览器同一条路径），记录入口是否可用；
 *  4) 地址变了就在日志里打出来（画布/别的设备要填的那一行）。
 *
 * 为什么不用裸 tls.connect / https.request 探入口：实测它们在 Funnel 上会假阴性
 * （连续超时，而同刻 curl 200）→ 一律用 curl.exe 探。
 *
 * 启动：node bridge-guard.cjs
 * 停止：Ctrl+C（或 taskkill /F /PID <status 文件里的 pid>）
 */
const { execFileSync, spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');

const HERE = path.dirname(process.argv[1] || path.join(__dirname, 'bridge-guard.cjs'));
const BRIDGE_DIR = fs.existsSync(path.join(HERE, 'server.mjs')) ? HERE : __dirname;

const TS = 'C:\\Program Files\\Tailscale\\tailscale.exe';
const HOST = 'wb2api.tailb5bc86.ts.net';
const BRIDGE_PATH = '/mochiani';
const BRIDGE_PORT = Number(process.env.MOCHIANI_BRIDGE_PORT || readEnvValue('MOCHIANI_BRIDGE_PORT') || 17399);
const CURL = process.platform === 'win32' ? 'C:\\Windows\\System32\\curl.exe' : 'curl';
const NODE_CANDIDATES = [
  process.execPath,
  'C:\\Program Files\\nodejs\\node.exe',
  path.join(process.env.LOCALAPPDATA || '', 'Programs', 'nodejs', 'node.exe')
];

/** 这个域名下必须共存的全部 Funnel 路由（缺一条就补，指向错了就改回去） */
const ROUTES = [
  { path: '/', target: 'http://127.0.0.1:7863', owner: 'wb2api 根站' },
  { path: '/qf', target: 'http://127.0.0.1:17800', owner: 'Quota-Flow 网关' },
  { path: '/muse', target: 'http://127.0.0.1:18610', owner: 'muse 反重力' },
  { path: BRIDGE_PATH, target: `http://127.0.0.1:${BRIDGE_PORT}`, owner: 'MochiAni 桥' }
];

const LOG_DIR = path.join(BRIDGE_DIR, '.guard');
const LOG = path.join(LOG_DIR, 'bridge-guard.log');
const STATUS = path.join(LOG_DIR, 'bridge-guard-status.json');

const TICK_MS = 30_000;
const PROBE_TIMEOUT_S = 15;

let bridgeChild = null;
let lastIngressOk = null;
let lastBridgeOk = null;
let failStreak = 0;
let fixCount = 0;
let bridgeStarts = 0;

function log(msg) {
  const line = `[${new Date().toISOString()}] ${msg}`;
  try {
    fs.mkdirSync(LOG_DIR, { recursive: true });
    fs.appendFileSync(LOG, line + '\n');
  } catch {}
  console.log(line);
}

function readEnvValue(key) {
  try {
    const raw = fs.readFileSync(path.join(BRIDGE_DIR, 'remote.env'), 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)$/);
      if (m && m[1] === key) return m[2].trim().replace(/^["']|["']$/g, '');
    }
  } catch {}
  return '';
}

function readToken() {
  return readEnvValue('MOCHIANI_BRIDGE_TOKEN');
}

/** 本地探桥：直接 TCP 连一下，不依赖 HTTP 语义 */
function bridgeListening() {
  return new Promise((resolve) => {
    const sock = net.connect({ host: '127.0.0.1', port: BRIDGE_PORT });
    const done = (ok) => {
      sock.destroy();
      resolve(ok);
    };
    const timer = setTimeout(() => done(false), 2500);
    sock.once('connect', () => {
      clearTimeout(timer);
      done(true);
    });
    sock.once('error', () => {
      clearTimeout(timer);
      done(false);
    });
  });
}

function pickNode() {
  for (const c of NODE_CANDIDATES) {
    try {
      if (c && fs.existsSync(c)) return c;
    } catch {}
  }
  return 'node.exe';
}

/** 拉起桥：进程 detached 但父进程仍持有句柄，guard 退出时一并结束 */
function startBridge() {
  const token = readToken();
  if (!token) {
    log('桥没凭证：remote.env 缺 MOCHIANI_BRIDGE_TOKEN，无法拉起');
    return false;
  }
  const nodeExe = pickNode();
  try {
    bridgeChild = spawn(nodeExe, ['server.mjs'], {
      cwd: BRIDGE_DIR,
      env: {
        ...process.env,
        MOCHIANI_BRIDGE_TOKEN: token,
        MOCHIANI_BRIDGE_PORT: String(BRIDGE_PORT),
        MOCHIANI_BRIDGE_REMOTE: '1'
      },
      stdio: ['ignore', fs.openSync(path.join(LOG_DIR, 'bridge-stdout.log'), 'a'), fs.openSync(path.join(LOG_DIR, 'bridge-stderr.log'), 'a')],
      windowsHide: true
    });
    bridgeChild.on('exit', (code, signal) => {
      log(`桥进程退出 code=${code} signal=${signal}`);
      bridgeChild = null;
    });
    bridgeStarts++;
    log(`已拉起桥 pid=${bridgeChild.pid} node=${nodeExe}`);
    return true;
  } catch (e) {
    log('拉起桥失败：' + (e && e.message));
    return false;
  }
}

function funnelStatus() {
  try {
    return execFileSync(TS, ['funnel', 'status'], { encoding: 'utf8', timeout: 15000 });
  } catch (e) {
    return 'ERR:' + (e.message || '');
  }
}

function parseRoutes(st) {
  const m = new Map();
  for (const line of String(st).split(/\r?\n/)) {
    const g = line.match(/\|\s*--\s*(\S+)\s+proxy\s+(\S+)/);
    if (g) m.set(g[1], g[2]);
  }
  return m;
}

function ensureRoute(pathname, target) {
  const args = ['funnel', '--bg'];
  if (pathname !== '/') args.push('--set-path', pathname);
  args.push(target);
  try {
    execFileSync(TS, args, { encoding: 'utf8', timeout: 25000 });
    return true;
  } catch (e) {
    log(`补路由失败 ${pathname}: ${e.message || e}`);
    return false;
  }
}

/** curl 从公网探一次（不带代理：本机直接走 Tailscale 出网） */
function probePublic(pathname) {
  const started = Date.now();
  const args = [
    '--noproxy', '*',
    '-s', '-o', process.platform === 'win32' ? 'NUL' : '/dev/null',
    '--max-time', String(PROBE_TIMEOUT_S),
    '-w', '%{http_code}|%{time_appconnect}|%{time_starttransfer}',
    `https://${HOST}${pathname}`
  ];
  try {
    const out = execFileSync(CURL, args, { encoding: 'utf8', timeout: (PROBE_TIMEOUT_S + 8) * 1000 });
    const [code, appc, ttfb] = String(out).trim().split('|');
    const s = (v) => Math.round(Number(v) * 1000);
    return { code: Number(code) || code, tlsMs: s(appc), ttfbMs: s(ttfb), ms: Date.now() - started };
  } catch (e) {
    return {
      code: 'ERR',
      tlsMs: 0,
      ttfbMs: 0,
      ms: Date.now() - started,
      detail: String(e.stderr || e.message || '').slice(0, 100)
    };
  }
}

function publicUrl() {
  const token = readToken();
  return `https://${HOST}${BRIDGE_PATH}/${token ? '?token=' + token : ''}`;
}

async function tick() {
  // 1) 桥进程
  let alive = await bridgeListening();
  if (!alive) {
    log('桥没在监听 → 拉起');
    startBridge();
    // 给 3 秒起来，下一轮再确认
    await new Promise((r) => setTimeout(r, 3000));
    alive = await bridgeListening();
  }
  const bridgeOk = alive;
  if (bridgeOk !== lastBridgeOk) log(bridgeOk ? '桥在线' : '桥仍不可用');
  lastBridgeOk = bridgeOk;

  // 2) 四条路由
  let routes = parseRoutes(funnelStatus());
  const wrong = ROUTES.filter((r) => !routes.has(r.path) || routes.get(r.path) !== r.target);
  if (wrong.length) {
    log(
      '路由异常 → ' +
        wrong.map((r) => `${r.path} ${routes.get(r.path) || '缺失'}(应为 ${r.target})`).join('、') +
        ' → 补回'
    );
    for (const r of wrong) ensureRoute(r.path, r.target);
    fixCount++;
    routes = parseRoutes(funnelStatus());
    const still = ROUTES.filter((r) => !routes.has(r.path) || routes.get(r.path) !== r.target);
    if (still.length) log('补路由后仍有异常：' + still.map((r) => r.path).join('、'));
    else log('路由已补齐（/、/qf、/muse、/mochiani）');
  }

  // 3) 公网入口
  const pub = probePublic(`${BRIDGE_PATH}/health`);
  const ingressOk = pub.code === 200;
  if (ingressOk) {
    if (lastIngressOk !== true) {
      log(`RECOVERED 公网入口可用 code=200 TLS=${pub.tlsMs}ms 首包=${pub.ttfbMs}ms`);
      log(`画布/手机要填的地址：${publicUrl()}`);
    }
    failStreak = 0;
  } else {
    failStreak++;
    const why =
      pub.code === 'ERR' || pub.code === 28
        ? '超时/连接失败（请求没回包 → Tailscale 入口侧）'
        : String(pub.code).startsWith('4')
          ? '4xx（多半是 /mochiani 路由丢了，请求落到根站）'
          : String(pub.code).startsWith('5')
            ? '5xx（路由通了但桥自己报错）'
            : String(pub.code);
    if (lastIngressOk !== false || failStreak % 10 === 0) log(`公网入口不可用：${why}，连续 ${failStreak} 次`);
  }
  lastIngressOk = ingressOk;

  // 4) 状态落盘
  try {
    fs.writeFileSync(
      STATUS,
      JSON.stringify(
        {
          pid: process.pid,
          updatedAt: new Date().toISOString(),
          bridgeOk,
          bridgePort: BRIDGE_PORT,
          bridgePid: bridgeChild ? bridgeChild.pid : null,
          bridgeStarts,
          ingressOk,
          ingressCode: pub.code,
          ingressTlsMs: pub.tlsMs,
          ingressTtfbMs: pub.ttfbMs,
          failStreak,
          fixCount,
          routes: Object.fromEntries(routes),
          url: publicUrl()
        },
        null,
        2
      )
    );
  } catch {}
}

log(`guard started pid=${process.pid} tick=${TICK_MS / 1000}s host=${HOST} bridge=127.0.0.1:${BRIDGE_PORT}`);
log(`画布/手机要填的地址：${publicUrl()}`);

/** 单实例锁：占一个高位端口，占不到说明已经有一份 guard 在跑（开机自启和手动双击不会打架） */
const LOCK_PORT = 17398;
const lock = net.createServer();
lock.once('error', (e) => {
  if (e && e.code === 'EADDRINUSE') {
    log('已有一份 guard 在跑（锁被占），本实例退出');
    process.exit(0);
  }
  log('单实例锁异常（忽略继续）：' + (e && e.message));
});
lock.listen(LOCK_PORT, '127.0.0.1', () => {
  log(`单实例锁已占 127.0.0.1:${LOCK_PORT}`);
});

tick().catch((e) => log('tick error: ' + (e && e.message)));
setInterval(() => {
  tick().catch((e) => log('tick error: ' + (e && e.message)));
}, TICK_MS);

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    log(`guard stopped pid=${process.pid} (${sig})`);
    if (bridgeChild) {
      try {
        bridgeChild.kill();
      } catch {}
    }
    process.exit(0);
  });
}
