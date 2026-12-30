import localforage from "localforage";
import { saveAs } from "file-saver";

import { buildCanvasProjectsZip, healProjectMediaToDurableStore } from "@/lib/canvas/canvas-export";
import type { CanvasProject } from "@/stores/canvas/use-canvas-store";

/** 手动草稿：打包本地媒体（不拉远程），并先 heal 浏览器存储。 */
const DRAFT_MANUAL_ZIP = {
    promptLocalLibrary: false,
    fetchRemote: false,
    includeMedia: true,
    blobTimeoutMs: 8_000,
    maxMediaBytes: 80 * 1024 * 1024,
    zipTimeoutMs: 90_000,
} as const;

/** 自动草稿：只写 JSON 保速，但仍先 heal，让刷新能从 OPFS/IDB 回读。 */
const DRAFT_QUIET_ZIP = {
    promptLocalLibrary: false,
    fetchRemote: false,
    includeMedia: false,
    zipTimeoutMs: 30_000,
} as const;

export type CanvasDraftMeta = {
    projectId: string;
    fileName: string;
    /** Bound folder name when draft storage is a directory. */
    folderName?: string;
    lastSavedAt?: string;
    /** True when a File System Access handle is bound for in-place overwrite. */
    hasHandle?: boolean;
    /** True when the draft folder can receive silent downloads/exports. */
    hasDirectory?: boolean;
};

type StoredDraft = CanvasDraftMeta & {
    handle?: FileSystemFileHandle;
    /** Parent folder of the bound draft zip — used for silent asset/config exports. */
    directoryHandle?: FileSystemDirectoryHandle;
};

const draftStore = localforage.createInstance({ name: "infinite-canvas", storeName: "draft_files" });

export function supportsFileSystemAccess() {
    return typeof window !== "undefined" && typeof window.showSaveFilePicker === "function";
}

export function supportsDirectoryPicker() {
    return typeof window !== "undefined" && typeof window.showDirectoryPicker === "function";
}

function draftKey(projectId: string) {
    return `draft:${projectId}`;
}

export function safeDraftFileName(value: string) {
    const cleaned = value.trim().replace(/[\\/:*?"<>|]/g, "_") || "canvas-draft";
    return cleaned.toLowerCase().endsWith(".zip") ? cleaned : `${cleaned}.zip`;
}

export function safeExportFileName(value: string) {
    return value.trim().replace(/[\\/:*?"<>|]/g, "_") || "download.bin";
}

export async function getCanvasDraftMeta(projectId: string): Promise<CanvasDraftMeta | null> {
    const stored = await draftStore.getItem<StoredDraft>(draftKey(projectId));
    if (!stored) return null;
    return {
        projectId: stored.projectId,
        fileName: stored.fileName,
        folderName: stored.folderName || stored.directoryHandle?.name,
        lastSavedAt: stored.lastSavedAt,
        hasHandle: Boolean(stored.handle),
        hasDirectory: Boolean(stored.directoryHandle),
    };
}

export async function getCanvasDraftHandle(projectId: string) {
    const stored = await draftStore.getItem<StoredDraft>(draftKey(projectId));
    return stored?.handle || null;
}

export async function getCanvasDraftDirectory(projectId: string) {
    const stored = await draftStore.getItem<StoredDraft>(draftKey(projectId));
    return stored?.directoryHandle || null;
}

export async function clearCanvasDraft(projectId: string) {
    await draftStore.removeItem(draftKey(projectId));
}

async function withPermissionTimeout<T>(promise: Promise<T>, ms: number): Promise<T | null> {
    let timer = 0;
    try {
        return await Promise.race([
            promise,
            new Promise<null>((resolve) => {
                timer = window.setTimeout(() => resolve(null), ms);
            }),
        ]);
    } finally {
        if (timer) window.clearTimeout(timer);
    }
}

async function ensureWritePermission(handle: FileSystemFileHandle | FileSystemDirectoryHandle, options?: { prompt?: boolean }) {
    const permission = await handle.queryPermission({ mode: "readwrite" });
    if (permission === "granted") return true;
    // 自动保存没有用户手势：绝不能 requestPermission，否则 Chrome 会挂起，「正在保存草稿」永久转圈。
    if (options?.prompt === false) return false;
    // 手动保存也必须有超时：Chrome 偶发不弹框却永不 resolve。
    const next = await withPermissionTimeout(handle.requestPermission({ mode: "readwrite" }), 5_000);
    return next === "granted";
}

/** Ask the user to choose a folder used as draft storage (the draft zip only — downloads stay in the browser). */
export async function pickCanvasDraftDirectory() {
    if (!supportsDirectoryPicker() || !window.showDirectoryPicker) {
        throw new Error("FILE_SYSTEM_ACCESS_UNSUPPORTED");
    }
    // Chrome 在 Modal 打开时偶发不弹出选择器却永不 resolve —— 必须超时，否则「正在保存草稿」永久转圈。
    const handle = await withPermissionTimeout(window.showDirectoryPicker({ mode: "readwrite" }), 20_000);
    if (!handle) throw new Error("FILE_PICKER_TIMEOUT");
    return handle;
}

/** Legacy file picker kept as fallback when directory picker is unavailable. */
export async function pickCanvasDraftFile(suggestedName: string) {
    if (!supportsFileSystemAccess() || !window.showSaveFilePicker) {
        throw new Error("FILE_SYSTEM_ACCESS_UNSUPPORTED");
    }
    return window.showSaveFilePicker({
        suggestedName: safeDraftFileName(suggestedName),
        types: [
            {
                description: "Infinite Atelier Draft",
                accept: { "application/zip": [".zip"] },
            },
        ],
    });
}

/**
 * 原子覆盖写：createWritable({ keepExistingData:false }) 先写 swap 文件，只有 close() 才原子替换目标草稿。
 * 关键：**写成功才 close()**；一旦写入异常或外部 signal 中止，必须 abort() 丢弃 swap，
 * 否则 finally 里无条件 close() 会把零字节/半截 swap 提交覆盖原草稿（大画布越存越小/存空的根因）。
 */
export async function writeBlobToFileHandle(
    handle: FileSystemFileHandle,
    blob: Blob,
    options?: { promptPermission?: boolean; signal?: AbortSignal },
) {
    const allowed = await ensureWritePermission(handle, { prompt: options?.promptPermission !== false });
    if (!allowed) throw new Error("FILE_PERMISSION_DENIED");
    if (options?.signal?.aborted) throw new Error("DRAFT_WRITE_ABORTED");
    const writable = await handle.createWritable({ keepExistingData: false });
    let committed = false;
    const onAbort = () => {
        // 超时中止底层写：丢弃 swap，避免后台继续改写已截断文件、与下一轮保存并发打架。
        void writable.abort().catch(() => undefined);
    };
    options?.signal?.addEventListener("abort", onAbort, { once: true });
    try {
        await writable.write(blob);
        if (options?.signal?.aborted) throw new Error("DRAFT_WRITE_ABORTED");
        await writable.close();
        committed = true;
    } catch (error) {
        if (!committed) {
            try {
                await writable.abort();
            } catch {
                // abort 失败不覆盖原始错误
            }
        }
        throw error;
    } finally {
        options?.signal?.removeEventListener("abort", onAbort);
    }
}

/** Write a file into the bound draft folder without opening a save picker. */
export async function writeBlobToDraftDirectory(projectId: string, fileName: string, blob: Blob) {
    const directory = await getCanvasDraftDirectory(projectId);
    if (!directory) return null;
    const allowed = await ensureWritePermission(directory);
    if (!allowed) throw new Error("FILE_PERMISSION_DENIED");
    const safeName = safeExportFileName(fileName);
    const fileHandle = await directory.getFileHandle(safeName, { create: true });
    await writeBlobToFileHandle(fileHandle, blob);
    return { fileName: safeName, folderName: directory.name };
}

export async function saveCanvasDraftToDirectory(project: CanvasProject, directory: FileSystemDirectoryHandle, draftName: string) {
    const allowed = await ensureWritePermission(directory);
    if (!allowed) throw new Error("FILE_PERMISSION_DENIED");
    const fileName = safeDraftFileName(draftName || project.title);
    const handle = await directory.getFileHandle(fileName, { create: true });
    // 先把会话里还活着的 blob 写回 IDB/OPFS，再把本地媒体打进 zip（远程 https 不拉）。
    await healProjectMediaToDurableStore(project);
    const zip = await buildCanvasProjectsZip([project], DRAFT_MANUAL_ZIP);
    // 目录已授权后再写文件；文件句柄仍可能要一次 prompt（有用户点击手势）。
    await writeBlobToFileHandle(handle, zip, { promptPermission: true });
    const meta: StoredDraft = {
        projectId: project.id,
        fileName: handle.name || fileName,
        folderName: directory.name,
        lastSavedAt: new Date().toISOString(),
        handle,
        directoryHandle: directory,
        hasHandle: true,
        hasDirectory: true,
    };
    await draftStore.setItem(draftKey(project.id), meta);
    return {
        projectId: meta.projectId,
        fileName: meta.fileName,
        folderName: meta.folderName,
        lastSavedAt: meta.lastSavedAt,
        hasHandle: true,
        hasDirectory: true,
    };
}

export async function saveCanvasDraftToHandle(
    project: CanvasProject,
    handle: FileSystemFileHandle,
    directory?: FileSystemDirectoryHandle | null,
    options?: { promptPermission?: boolean; promptLocalLibrary?: boolean; quiet?: boolean; signal?: AbortSignal },
) {
    const quiet = Boolean(options?.quiet);
    // 自动保存给 heal 设总时间预算（8s），避免几百个媒体串行 heal 吃光整轮超时；手动保存不设上限。
    await healProjectMediaToDurableStore(project, quiet ? { timeoutMs: 3_000, budgetMs: 8_000 } : { timeoutMs: 8_000 });
    const zip = await buildCanvasProjectsZip([project], quiet ? DRAFT_QUIET_ZIP : DRAFT_MANUAL_ZIP);
    await writeBlobToFileHandle(handle, zip, { promptPermission: options?.promptPermission !== false, signal: options?.signal });
    const directoryHandle = directory || undefined;
    const meta: StoredDraft = {
        projectId: project.id,
        fileName: handle.name || safeDraftFileName(project.title),
        folderName: directoryHandle?.name,
        lastSavedAt: new Date().toISOString(),
        handle,
        directoryHandle,
        hasHandle: true,
        hasDirectory: Boolean(directoryHandle),
    };
    await draftStore.setItem(draftKey(project.id), meta);
    return {
        projectId: meta.projectId,
        fileName: meta.fileName,
        folderName: meta.folderName,
        lastSavedAt: meta.lastSavedAt,
        hasHandle: true,
        hasDirectory: Boolean(directoryHandle),
    };
}

export async function saveCanvasDraftFallbackDownload(project: CanvasProject, fileName: string) {
    await healProjectMediaToDurableStore(project);
    const zip = await buildCanvasProjectsZip([project], DRAFT_MANUAL_ZIP);
    const name = safeDraftFileName(fileName || project.title);
    saveAs(zip, name);
    const meta: StoredDraft = {
        projectId: project.id,
        fileName: name,
        lastSavedAt: new Date().toISOString(),
    };
    await draftStore.setItem(draftKey(project.id), meta);
    return { projectId: meta.projectId, fileName: meta.fileName, lastSavedAt: meta.lastSavedAt, hasHandle: false, hasDirectory: false };
}

/** Overwrite the bound draft file in place. Never downloads a new file. */
export async function overwriteCanvasDraft(
    project: CanvasProject,
    options?: { quiet?: boolean; signal?: AbortSignal },
) {
    const stored = await draftStore.getItem<StoredDraft>(draftKey(project.id));
    if (!stored?.handle) return null;
    const quiet = Boolean(options?.quiet);
    try {
        // quiet=自动保存：禁止弹权限框（无手势会挂死「正在保存草稿」）；仍 heal 浏览器存储。
        return await saveCanvasDraftToHandle(project, stored.handle, stored.directoryHandle, {
            promptPermission: !quiet,
            promptLocalLibrary: false,
            quiet,
            signal: options?.signal,
        });
    } catch (error) {
        if (error instanceof Error && error.message === "FILE_PERMISSION_DENIED") throw error;
        // 只有句柄本身失效（文件被删 / 浏览器重启后状态不可用）才摘掉绑定要求重绑；
        // 超时、zip 超时、写入中止都只是本轮慢，必须保留 handle 让下一轮自动保存继续。
        // DOMException 的 NotFoundError / InvalidStateError 在 .name 上，.message 是描述文本，不能读 message。
        const code = error instanceof Error ? error.name : "";
        if (code === "NotFoundError" || code === "InvalidStateError") {
            await draftStore.setItem(draftKey(project.id), {
                projectId: project.id,
                fileName: stored.fileName,
                folderName: stored.folderName,
                lastSavedAt: stored.lastSavedAt,
            });
        }
        throw error;
    }
}
