import localforage from "localforage";

import { supportsDirectoryPicker } from "@/lib/canvas/canvas-draft";
import {
    clearLocalDiskCacheManualPath,
    deleteLocalDiskCacheBlob,
    ensureLocalDiskCache,
    probeLocalDiskCache,
    readLocalDiskCacheBlob,
    setLocalDiskCachePath,
    writeLocalDiskCacheBlob,
} from "@/services/local-disk-cache";

export type LocalMediaLibraryMeta = {
    folderName: string;
    boundAt: string;
    hasDirectory: boolean;
    /** 本机磁盘绝对路径；浏览器文件夹授权拿不到这一项。 */
    path?: string;
    source?: "picker" | "manual" | "default";
};

type StoredLibrary = LocalMediaLibraryMeta & {
    directoryHandle?: FileSystemDirectoryHandle;
};

export type LocalMediaMigrateProgress = {
    total: number;
    done: number;
    currentKey?: string;
    bytesCopied: number;
};

export type LocalMediaMigrateResult = {
    total: number;
    copied: number;
    skipped: number;
    failed: number;
    bytesCopied: number;
    errors: string[];
};

export type LocalMediaLibraryPermissionState = "unsupported" | "unbound" | "granted" | "prompt" | "denied";

const META_KEY = "library";
const libraryStore = localforage.createInstance({ name: "infinite-canvas", storeName: "media_library" });

let accessEpoch = 0;
const accessListeners = new Set<() => void>();

export function supportsLocalMediaLibrary() {
    return supportsDirectoryPicker() || (typeof window !== "undefined" && /^(localhost|127\.0\.0\.1|\[::1\])$/i.test(window.location.hostname));
}

async function diskMeta(): Promise<LocalMediaLibraryMeta | null> {
    const status = await ensureLocalDiskCache();
    if (!status.available) return null;
    return {
        folderName: status.path,
        path: status.path,
        source: status.source === "manual" ? "manual" : "default",
        boundAt: "",
        hasDirectory: true,
    };
}

/**
 * Bumped every time the bound folder becomes readable again.
 * The canvas subscribes to this so media that failed while permission was missing can re-hydrate
 * without the user reloading the page.
 */
export function getLocalMediaLibraryAccessEpoch() {
    return accessEpoch;
}

export function subscribeLocalMediaLibraryAccess(listener: () => void) {
    accessListeners.add(listener);
    return () => {
        accessListeners.delete(listener);
    };
}

function notifyLocalMediaLibraryAccess() {
    accessEpoch += 1;
    accessListeners.forEach((listener) => {
        try {
            listener();
        } catch {
            // A throwing subscriber must not break the grant flow.
        }
    });
}

/**
 * Silent permission probe — never prompts.
 * `readwrite` permission on a persisted directory handle lapses when the browser restarts, so a
 * bound folder can be unreadable while every other part of the app still looks healthy.
 */
export async function getLocalMediaLibraryPermissionState(): Promise<LocalMediaLibraryPermissionState> {
    if (!supportsLocalMediaLibrary()) return "unsupported";
    const directory = await getLocalMediaLibraryDirectory();
    if (directory) {
        try {
            const state = await directory.queryPermission({ mode: "readwrite" });
            if (state === "granted") return "granted";
            return state === "denied" ? "denied" : "prompt";
        } catch {
            return "denied";
        }
    }
    const disk = await probeLocalDiskCache();
    if (disk.available) return "granted";
    return "unbound";
}

/** True when a folder is bound but its `readwrite` permission has lapsed (typical after a restart). */
export async function isLocalMediaLibraryPermissionLost() {
    const state = await getLocalMediaLibraryPermissionState();
    return state === "prompt" || state === "denied";
}

export async function getLocalMediaLibraryMeta(): Promise<LocalMediaLibraryMeta | null> {
    const stored = await libraryStore.getItem<StoredLibrary>(META_KEY);
    if (stored?.directoryHandle || stored?.folderName) {
        return {
            folderName: stored.folderName || stored.directoryHandle?.name || "",
            boundAt: stored.boundAt || "",
            hasDirectory: Boolean(stored.directoryHandle),
            source: "picker",
        };
    }
    return diskMeta();
}

export async function getLocalMediaLibraryDirectory() {
    const stored = await libraryStore.getItem<StoredLibrary>(META_KEY);
    return stored?.directoryHandle || null;
}

export async function clearLocalMediaLibraryBinding() {
    await libraryStore.removeItem(META_KEY);
    await clearLocalDiskCacheManualPath().catch(() => undefined);
    notifyLocalMediaLibraryAccess();
}

/** 手动指定本机绝对路径。之后不再走默认的 D:\HuaBu_huancun。 */
export async function bindLocalMediaLibraryPath(path: string) {
    await libraryStore.removeItem(META_KEY);
    const status = await setLocalDiskCachePath(path);
    notifyLocalMediaLibraryAccess();
    return {
        folderName: status.path,
        path: status.path,
        source: "manual" as const,
        boundAt: new Date().toISOString(),
        hasDirectory: true,
    } satisfies LocalMediaLibraryMeta;
}

/** 新电脑 / 新建画布：没有手动路径时创建并启用默认缓存目录。 */
export async function ensureDefaultLocalMediaCache() {
    const stored = await libraryStore.getItem<StoredLibrary>(META_KEY);
    if (stored?.directoryHandle) return getLocalMediaLibraryMeta();
    return diskMeta();
}

export async function bindLocalMediaLibraryDirectory(directory?: FileSystemDirectoryHandle) {
    if (!supportsLocalMediaLibrary() || !window.showDirectoryPicker) {
        throw new Error("FILE_SYSTEM_ACCESS_UNSUPPORTED");
    }
    const handle = directory || (await window.showDirectoryPicker({ mode: "readwrite" }));
    const allowed = await requestLibraryPermission(handle);
    if (!allowed) throw new Error("FILE_PERMISSION_DENIED");
    // Ensure subfolders exist up front.
    await handle.getDirectoryHandle("images", { create: true });
    await handle.getDirectoryHandle("media", { create: true });
    const meta: StoredLibrary = {
        folderName: handle.name,
        boundAt: new Date().toISOString(),
        hasDirectory: true,
        source: "picker",
        directoryHandle: handle,
    };
    await libraryStore.setItem(META_KEY, meta);
    notifyLocalMediaLibraryAccess();
    return {
        folderName: meta.folderName,
        boundAt: meta.boundAt,
        hasDirectory: true,
        source: "picker",
    } satisfies LocalMediaLibraryMeta;
}

/** Silent readiness check — never prompts. Safe for background read/write paths. */
export async function isLocalMediaLibraryReady() {
    const directory = await getLocalMediaLibraryDirectory();
    if (directory) return hasLibraryPermission(directory);
    const disk = await ensureLocalDiskCache();
    return disk.available;
}

/** 文件夹授权必须在用户手势里调用；本机磁盘缓存不需要授权。 */
export async function requestLocalMediaLibraryAccess() {
    const directory = await getLocalMediaLibraryDirectory();
    if (!directory) {
        const disk = await ensureLocalDiskCache();
        return disk.available;
    }
    const allowed = await requestLibraryPermission(directory);
    if (allowed) notifyLocalMediaLibraryAccess();
    return allowed;
}

export async function writeLocalMediaBlob(storageKey: string, blob: Blob) {
    const directory = await getLocalMediaLibraryDirectory();
    if (directory) {
        // Background writes must not call requestPermission (requires user activation).
        if (!(await hasLibraryPermission(directory))) return false;
        const { folder, fileName } = resolveLibraryPath(storageKey);
        const folderHandle = await directory.getDirectoryHandle(folder, { create: true });
        const fileHandle = await folderHandle.getFileHandle(fileName, { create: true });
        const writable = await fileHandle.createWritable({ keepExistingData: false });
        try {
            await writable.write(blob);
        } finally {
            await writable.close();
        }
        return true;
    }
    return writeLocalDiskCacheBlob(storageKey, blob);
}

export async function readLocalMediaBlob(storageKey: string): Promise<Blob | null> {
    const directory = await getLocalMediaLibraryDirectory();
    if (directory) {
        if (!(await hasLibraryPermission(directory))) return null;
        try {
            const { folder, fileName } = resolveLibraryPath(storageKey);
            const folderHandle = await directory.getDirectoryHandle(folder, { create: false });
            const fileHandle = await folderHandle.getFileHandle(fileName, { create: false });
            return await fileHandle.getFile();
        } catch {
            return null;
        }
    }
    return readLocalDiskCacheBlob(storageKey);
}

export async function hasLocalMediaBlob(storageKey: string) {
    const blob = await readLocalMediaBlob(storageKey);
    return Boolean(blob);
}

export async function deleteLocalMediaBlob(storageKey: string) {
    const directory = await getLocalMediaLibraryDirectory();
    if (directory) {
        if (!(await hasLibraryPermission(directory))) return false;
        try {
            const { folder, fileName } = resolveLibraryPath(storageKey);
            const folderHandle = await directory.getDirectoryHandle(folder, { create: false });
            await folderHandle.removeEntry(fileName);
            return true;
        } catch {
            return false;
        }
    }
    return deleteLocalDiskCacheBlob(storageKey);
}

export async function migrateIndexedDbBlobsToLocalLibrary(
    entries: Array<{ storageKey: string; blob: Blob | null }>,
    onProgress?: (progress: LocalMediaMigrateProgress) => void,
): Promise<LocalMediaMigrateResult> {
    const ready = await requestLocalMediaLibraryAccess();
    if (!ready) throw new Error("FILE_PERMISSION_DENIED");

    const result: LocalMediaMigrateResult = {
        total: entries.length,
        copied: 0,
        skipped: 0,
        failed: 0,
        bytesCopied: 0,
        errors: [],
    };

    for (let index = 0; index < entries.length; index += 1) {
        const entry = entries[index]!;
        onProgress?.({
            total: entries.length,
            done: index,
            currentKey: entry.storageKey,
            bytesCopied: result.bytesCopied,
        });

        try {
            if (!entry.blob || entry.blob.size <= 0) {
                result.skipped += 1;
                continue;
            }
            if (await hasLocalMediaBlob(entry.storageKey)) {
                result.skipped += 1;
                continue;
            }
            const wrote = await writeLocalMediaBlob(entry.storageKey, entry.blob);
            if (!wrote) throw new Error("FILE_PERMISSION_DENIED");
            result.copied += 1;
            result.bytesCopied += entry.blob.size;
        } catch (error) {
            result.failed += 1;
            result.errors.push(`${entry.storageKey}: ${error instanceof Error ? error.message : String(error)}`);
        }
    }

    onProgress?.({
        total: entries.length,
        done: entries.length,
        bytesCopied: result.bytesCopied,
    });

    return result;
}

function resolveLibraryPath(storageKey: string) {
    const safe = storageKey.replace(/:/g, "__").replace(/[\\/:*?"<>|]/g, "_");
    if (storageKey.startsWith("image:")) return { folder: "images", fileName: safe };
    return { folder: "media", fileName: safe };
}

async function hasLibraryPermission(handle: FileSystemDirectoryHandle) {
    try {
        return (await handle.queryPermission({ mode: "readwrite" })) === "granted";
    } catch {
        return false;
    }
}

async function requestLibraryPermission(handle: FileSystemDirectoryHandle) {
    try {
        if (await hasLibraryPermission(handle)) return true;
        const next = await handle.requestPermission({ mode: "readwrite" });
        return next === "granted";
    } catch {
        // SecurityError when called without user activation — treat as denied.
        return false;
    }
}
