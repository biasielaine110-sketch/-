import i18n from "@/i18n";

/**
 * 浏览器存储「持久化」与配额压力检测（2026-12-07 用户：「怎么又丢我生成的视频了」）。
 *
 * 背景：本站在 IndexedDB / OPFS 里存的是**真实字节**（图片、视频、音频，一条片子几十 MB）。
 * Chrome 默认把站点存成 `best-effort`：磁盘一紧张就会**清掉整个站点的存储**，
 * 用户看到的就是「刷新后一批视频变黑 / 图片全坏」，而节点元数据还在项目里 —— 于是只剩
 * 「本地文件缺失」，找回必然 0 个（字节是真的没了）。
 *
 * `navigator.storage.persist()` 会把本站升级成 `persistent`，浏览器**不会**在清理时动它
 * （只有用户手动清站点数据才会删）。这个调用是静默的、不需要用户点确认（Chrome 按站点
 * 参与度自动批准），所以启动时直接要一次。
 *
 * 🔴 另外每次都把 `usage / quota` 打出来：下次再「丢了」，先看这条日志就知道是**配额被清**
 * 还是**写盘失败**，不用再靠猜。
 */

let inflight: Promise<StorageHealth> | null = null;

export type StorageHealth = {
    usage: number;
    quota: number;
    /** 已用占配额的比例（0~1）；拿不到配额时为 0。 */
    ratio: number;
    /** 浏览器是否已把本站当持久存储。 */
    persisted: boolean;
    /** 这次是不是刚申请下来的（首次访问时 persist() 会真去申请）。 */
    grantedNow: boolean;
};

export function formatStorageBytes(bytes: number) {
    if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
    const units = ["B", "KB", "MB", "GB", "TB"];
    let value = bytes;
    let unit = 0;
    while (value >= 1024 && unit < units.length - 1) {
        value /= 1024;
        unit += 1;
    }
    return `${value >= 100 || unit === 0 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
}

/**
 * 申请持久化存储并读一次用量。
 *
 * 🔴 全程 try/catch：不支持 `navigator.storage` 的浏览器（Safari 老版、隐私模式）不能被这条
 * 打挂 —— 它只是「更稳」，不是「必须」。
 */
export async function probeStorageHealth(): Promise<StorageHealth> {
    const empty: StorageHealth = { usage: 0, quota: 0, ratio: 0, persisted: false, grantedNow: false };
    if (typeof navigator === "undefined" || !navigator.storage) return empty;

    let persisted = false;
    let grantedNow = false;
    try {
        persisted = await navigator.storage.persisted?.() ?? false;
        if (!persisted && navigator.storage.persist) {
            persisted = await navigator.storage.persist();
            grantedNow = persisted;
        }
    } catch {
        // 隐私模式 / 策略禁用 → 保持 best-effort，继续读用量即可。
    }

    let usage = 0;
    let quota = 0;
    try {
        const estimate = await navigator.storage.estimate?.();
        usage = Number(estimate?.usage) || 0;
        quota = Number(estimate?.quota) || 0;
    } catch {
        // ignore
    }

    return { usage, quota, ratio: quota > 0 ? usage / quota : 0, persisted, grantedNow };
}

/**
 * 启动时调一次（同一页面内只探一次，StrictMode 双调用不会真的发两次申请）。
 * 失败静默 —— 这条永远不能挡首屏。
 */
export function ensurePersistentStorage(): Promise<StorageHealth> {
    if (!inflight) {
        inflight = probeStorageHealth()
            .then((health) => {
                console.info(
                    `[storage] 持久化=${health.persisted ? "是" : "否"}${health.grantedNow ? "（本次申请成功）" : ""}，已用 ${formatStorageBytes(health.usage)} / ${formatStorageBytes(health.quota)}${health.quota ? `（${Math.round(health.ratio * 100)}%）` : ""}`,
                );
                return health;
            })
            .catch(() => ({ usage: 0, quota: 0, ratio: 0, persisted: false, grantedNow: false }));
    }
    return inflight;
}

/** 配额压力阈值：超过它就在画布上提醒用户先导出备份。 */
export const STORAGE_PRESSURE_RATIO = 0.85;

/** 本会话已经提示过就别再弹（用户每开一个画布弹一次会很烦）。 */
const WARNED_KEY = "nww-storage-pressure-warned";

/**
 * 打开画布时调用：只在「配额快满」时给一条提醒。
 *
 * 🔴 这里只**提醒**，绝不自动清理任何字节 —— 清理是用户主动行为（且有一道 90% 闸门）。
 * 丢了字节就是丢钱（要重新生成），提醒比清理重要得多。
 */
export async function warnStoragePressure(): Promise<StorageHealth | null> {
    const health = await ensurePersistentStorage();
    if (!health.quota || health.ratio < STORAGE_PRESSURE_RATIO) return health;
    try {
        if (sessionStorage.getItem(WARNED_KEY)) return health;
        sessionStorage.setItem(WARNED_KEY, "1");
    } catch {
        // sessionStorage 不可用时每次都提醒（隐私模式），不影响主流程。
    }
    const text = i18n.t("canvas.storage.pressure", {
        used: formatStorageBytes(health.usage),
        quota: formatStorageBytes(health.quota),
        percent: Math.round(health.ratio * 100),
    });
    // 动态 import 避免把 antd 的 message 拖进首屏关键路径。
    void import("antd")
        .then(({ message }) => message.warning(text, 8))
        .catch(() => undefined);
    return health;
}
