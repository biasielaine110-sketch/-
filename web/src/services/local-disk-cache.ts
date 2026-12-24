/**
 * 本机磁盘缓存：本地 Node 把媒体写到 `D:\HuaBu_huancun`（或用户手动指定的绝对路径）。
 * 线上静态站没有这个接口，探测失败就当不可用。
 */

export type LocalDiskCacheStatus = {
    available: boolean;
    path: string;
    source: "manual" | "default" | "none";
    defaultPath: string;
    manualPath: string;
    exists: boolean;
    ensured: boolean;
};

const EMPTY_STATUS: LocalDiskCacheStatus = {
    available: false,
    path: "",
    source: "none",
    defaultPath: "",
    manualPath: "",
    exists: false,
    ensured: false,
};

let cachedStatus: LocalDiskCacheStatus | null = null;
let probeInflight: Promise<LocalDiskCacheStatus> | null = null;

function pageIsLocal() {
    if (typeof window === "undefined") return false;
    const host = window.location.hostname.toLowerCase();
    return host === "localhost" || host === "127.0.0.1" || host === "[::1]" || host === "::1";
}

async function readStatus(response: Response): Promise<LocalDiskCacheStatus> {
    if (!response.ok) return EMPTY_STATUS;
    const data = (await response.json()) as Partial<LocalDiskCacheStatus>;
    return {
        available: Boolean(data.available && data.path),
        path: String(data.path || ""),
        source: data.source === "manual" || data.source === "default" ? data.source : "none",
        defaultPath: String(data.defaultPath || ""),
        manualPath: String(data.manualPath || ""),
        exists: Boolean(data.exists),
        ensured: Boolean(data.ensured),
    };
}

export async function probeLocalDiskCache(force = false): Promise<LocalDiskCacheStatus> {
    if (!pageIsLocal()) return EMPTY_STATUS;
    if (!force && cachedStatus) return cachedStatus;
    if (!force && probeInflight) return probeInflight;
    probeInflight = (async () => {
        try {
            const response = await fetch("/api/local-cache", { cache: "no-store" });
            cachedStatus = await readStatus(response);
        } catch {
            cachedStatus = EMPTY_STATUS;
        } finally {
            probeInflight = null;
        }
        return cachedStatus || EMPTY_STATUS;
    })();
    return probeInflight;
}

export async function ensureLocalDiskCache(): Promise<LocalDiskCacheStatus> {
    if (!pageIsLocal()) return EMPTY_STATUS;
    try {
        const response = await fetch("/api/local-cache/ensure", { method: "POST", cache: "no-store" });
        cachedStatus = await readStatus(response);
        return cachedStatus;
    } catch {
        cachedStatus = EMPTY_STATUS;
        return EMPTY_STATUS;
    }
}

export async function setLocalDiskCachePath(path: string): Promise<LocalDiskCacheStatus> {
    const response = await fetch("/api/local-cache/path", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path }),
    });
    if (!response.ok) {
        let detail = "";
        try {
            const data = (await response.json()) as { error?: string };
            detail = String(data.error || "");
        } catch {
            detail = "";
        }
        throw new Error(detail || "LOCAL_CACHE_PATH_INVALID");
    }
    cachedStatus = await readStatus(response);
    return cachedStatus;
}

export async function clearLocalDiskCacheManualPath(): Promise<LocalDiskCacheStatus> {
    const response = await fetch("/api/local-cache/path", { method: "DELETE" });
    cachedStatus = await readStatus(response);
    return cachedStatus;
}

export async function isLocalDiskCacheReady() {
    if (cachedStatus?.ensured) return true;
    const status = await ensureLocalDiskCache();
    return status.available;
}

export async function writeLocalDiskCacheBlob(storageKey: string, blob: Blob) {
    if (!(await isLocalDiskCacheReady())) return false;
    const response = await fetch(`/api/local-cache/blob?key=${encodeURIComponent(storageKey)}`, {
        method: "PUT",
        headers: { "Content-Type": blob.type || "application/octet-stream" },
        body: blob,
    });
    return response.ok;
}

export async function readLocalDiskCacheBlob(storageKey: string): Promise<Blob | null> {
    if (!(await isLocalDiskCacheReady())) return null;
    try {
        const response = await fetch(`/api/local-cache/blob?key=${encodeURIComponent(storageKey)}`, { cache: "no-store" });
        if (!response.ok) return null;
        const blob = await response.blob();
        return blob.size > 0 ? blob : null;
    } catch {
        return null;
    }
}

export async function deleteLocalDiskCacheBlob(storageKey: string) {
    if (!(await isLocalDiskCacheReady())) return false;
    try {
        const response = await fetch(`/api/local-cache/blob?key=${encodeURIComponent(storageKey)}`, { method: "DELETE" });
        return response.ok;
    } catch {
        return false;
    }
}
