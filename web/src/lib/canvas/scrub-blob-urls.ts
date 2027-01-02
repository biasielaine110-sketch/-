/**
 * 持久化前清掉运行时媒体字段：
 * - `blob:` 刷新后必失效
 * - 已有 storageKey / thumbnailStorageKey 时，`data:` 正文也不该再进项目 JSON（字节在独立媒体库）
 * 保留 https / 空串 + storageKey。
 */

const MEDIA_URL_KEYS = new Set(["content", "dataUrl", "url", "coverUrl", "thumbnailContent", "thumbnailUrl"]);

function shouldStripMediaString(key: string, value: string, owner: Record<string, unknown> | null) {
    if (value.startsWith("blob:")) return true;
    if (!value.startsWith("data:") || !owner) return false;
    if (key === "thumbnailContent") return Boolean(owner.thumbnailStorageKey || owner.storageKey);
    return Boolean(owner.storageKey || owner.thumbnailStorageKey);
}

/** One JSON pass for persist — strips ephemeral media and avoids stringify→parse→stringify. */
export function stringifyScrubbingBlobUrls(value: unknown): string {
    return JSON.stringify(value, function scrub(this: unknown, key, next) {
        if (typeof next === "string" && MEDIA_URL_KEYS.has(key)) {
            const owner = this && typeof this === "object" && !Array.isArray(this) ? (this as Record<string, unknown>) : null;
            if (shouldStripMediaString(key, next, owner)) return "";
        }
        return next;
    });
}

/**
 * Fingerprint for skip-if-unchanged.
 * Ignores `updatedAt` churn and `viewport` (pan/zoom is persisted to a tiny separate
 * store — see use-canvas-store.ts — so a gesture must never rewrite the multi-MB library).
 */
export function canvasPersistFingerprint(value: unknown): string {
    return JSON.stringify(value, function scrub(this: unknown, key, next) {
        if (key === "updatedAt" || key === "viewport") return undefined;
        if (typeof next === "string" && MEDIA_URL_KEYS.has(key)) {
            const owner = this && typeof this === "object" && !Array.isArray(this) ? (this as Record<string, unknown>) : null;
            if (shouldStripMediaString(key, next, owner)) return "";
        }
        return next;
    });
}

export function scrubProjectsBlobUrls<T>(projects: T): T {
    try {
        return JSON.parse(stringifyScrubbingBlobUrls(projects)) as T;
    } catch {
        return projects;
    }
}
