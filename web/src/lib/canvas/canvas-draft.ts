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
    zipTimeoutMs: 8_000,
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

export async function writeBlobToFileHandle(handle: FileSystemFileHandle, blob: Blob, options?: { promptPermission?: boolean }) {
    const allowed = await ensureWritePermission(handle, { prompt: options?.promptPermission !== false });
    if (!allowed) throw new Error("FILE_PERMISSION_DENIED");
    // keepExistingData:false truncates first so each save fully replaces the previous draft.
    const writable = await handle.createWritable({ keepExistingData: false });
    try {
        await writable.write(blob);
    } finally {
        await writable.close();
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
    options?: { promptPermission?: boolean; promptLocalLibrary?: boolean; quiet?: boolean },
) {
    const quiet = Boolean(options?.quiet);
    await healProjectMediaToDurableStore(project, { timeoutMs: quiet ? 4_000 : 8_000 });
    const zip = await buildCanvasProjectsZip([project], quiet ? DRAFT_QUIET_ZIP : DRAFT_MANUAL_ZIP);
    await writeBlobToFileHandle(handle, zip, { promptPermission: options?.promptPermission !== false });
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
export async function overwriteCanvasDraft(project: CanvasProject, options?: { quiet?: boolean }) {
    const stored = await draftStore.getItem<StoredDraft>(draftKey(project.id));
    if (!stored?.handle) return null;
    const quiet = Boolean(options?.quiet);
    try {
        // quiet=自动保存：禁止弹权限框（无手势会挂死「正在保存草稿」）；仍 heal 浏览器存储。
        return await saveCanvasDraftToHandle(project, stored.handle, stored.directoryHandle, {
            promptPermission: !quiet,
            promptLocalLibrary: false,
            quiet,
        });
    } catch (error) {
        if (error instanceof Error && error.message === "FILE_PERMISSION_DENIED") throw error;
        // Handle may be stale after browser restart; drop it so the user must rebind the same file.
        await draftStore.setItem(draftKey(project.id), {
            projectId: project.id,
            fileName: stored.fileName,
            folderName: stored.folderName,
            lastSavedAt: stored.lastSavedAt,
        });
        throw error;
    }
}
