import { saveAs } from "file-saver";

import i18n from "@/i18n";
import { createZip } from "@/lib/zip";
import { getMediaBlob, setMediaBlob } from "@/services/file-storage";
import { getImageBlob, setImageBlob } from "@/services/image-storage";
import { getLocalMediaLibraryMeta, isLocalMediaLibraryReady, requestLocalMediaLibraryAccess } from "@/services/local-media-library";
import type { CanvasExportAsset, CanvasExportFile } from "@/types/canvas-export";
import type { CanvasProject } from "@/stores/canvas/use-canvas-store";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

export type BuildCanvasZipOptions = {
    /** 默认 false：草稿保存绝不能卡在授权框上。完整导出再传 true。 */
    promptLocalLibrary?: boolean;
    /** 默认 false：草稿不拉取远程 https（易超时挂死）。完整导出再传 true。 */
    fetchRemote?: boolean;
    /**
     * 是否把媒体字节打进 zip。
     * 草稿手动保存应传 true（且 fetchRemote:false）：本地拖入没有 https，不打包就等于草稿里没有图。
     * 自动保存可 false，但应先调用 healProjectMediaToDurableStore。
     */
    includeMedia?: boolean;
    /** 单文件打包超时，默认 2s。 */
    blobTimeoutMs?: number;
    /** 超过此大小的媒体跳过打包（避免 zip 卡死），默认 12MB。完整导出可传 Infinity。 */
    maxMediaBytes?: number;
    /** zip 总超时；带媒体草稿建议 60s+。 */
    zipTimeoutMs?: number;
};

export async function buildCanvasProjectsZip(projects: CanvasProject[], options?: BuildCanvasZipOptions) {
    const promptLocalLibrary = Boolean(options?.promptLocalLibrary);
    const fetchRemote = Boolean(options?.fetchRemote);
    const includeMedia = Boolean(options?.includeMedia);
    const blobTimeoutMs = options?.blobTimeoutMs ?? 2_000;
    const maxMediaBytes = options?.maxMediaBytes ?? 12 * 1024 * 1024;
    const zipTimeoutMs = options?.zipTimeoutMs ?? (includeMedia ? 60_000 : 8_000);

    // 只有完整导出才弹本地库授权；且授权本身也必须有超时，否则 Chrome 会永久挂起。
    if (includeMedia && promptLocalLibrary && (await getLocalMediaLibraryMeta())) {
        try {
            if (!(await isLocalMediaLibraryReady())) {
                await withTimeout(requestLocalMediaLibraryAccess(), 4_000);
            }
        } catch {
            // Continue; recovery below may still find in-memory object URLs / data URLs.
        }
    }

    const zipFiles: { name: string; data: BlobPart }[] = [];
    const exportedProjects = await Promise.all(
        projects.map(async (project) => {
            const files: CanvasExportAsset[] = [];
            if (includeMedia) {
                const contentByKey = collectContentUrlsByStorageKey(project);
                const keys = collectStorageKeys(project);
                // 限流并发，避免一次 Promise.all 几百个大文件把主线程/内存打爆。
                const concurrency = 4;
                for (let index = 0; index < keys.length; index += concurrency) {
                    const slice = keys.slice(index, index + concurrency);
                    await Promise.all(
                        slice.map(async (storageKey) => {
                            const blob = await resolveExportBlob(storageKey, contentByKey.get(storageKey), {
                                fetchRemote,
                                timeoutMs: blobTimeoutMs,
                                maxBytes: maxMediaBytes,
                            });
                            if (!blob) return;
                            const path = `projects/${project.id}/files/${safeFileName(storageKey)}.${fileExtension(blob.type, storageKey)}`;
                            files.push({ storageKey, path, mimeType: blob.type || "application/octet-stream", bytes: blob.size });
                            zipFiles.push({ name: path, data: blob });
                        }),
                    );
                }
            }
            return { project: scrubProjectBlobUrls(project), files };
        }),
    );

    const data: CanvasExportFile = { app: "infinite-canvas", version: 3, exportedAt: new Date().toISOString(), projects: exportedProjects };
    // 草稿只有 JSON 时几乎瞬时；带媒体时 zip 也可能因体积过大卡住。
    const zip = await withTimeout(createZip([{ name: "projects.json", data: JSON.stringify(data, null, 2) }, ...zipFiles]), zipTimeoutMs);
    if (!zip) throw new Error("DRAFT_ZIP_TIMEOUT");
    return zip;
}

/**
 * 保存草稿 / 刷新前：把仍活着的 blob:/data: 与已入库字节重新写入 IndexedDB + OPFS。
 * 草稿 zip 以前不带媒体时，刷新只能靠浏览器存储；这里用「保存当下还活着的 object URL」把本地拖入救回来。
 */
export async function healProjectMediaToDurableStore(
    project: CanvasProject,
    options?: { timeoutMs?: number; budgetMs?: number },
) {
    const timeoutMs = options?.timeoutMs ?? 8_000;
    const budgetMs = options?.budgetMs ?? Number.POSITIVE_INFINITY;
    const deadline = Date.now() + budgetMs;
    const contentByKey = collectContentUrlsByStorageKey(project);
    const keys = collectStorageKeys(project);
    let healed = 0;
    for (const storageKey of keys) {
        // 总预算耗尽就停止 heal：大画布媒体一多时，串行 heal 会把整轮自动保存超时吃光。
        const remaining = deadline - Date.now();
        if (remaining <= 0) break;
        const perOpTimeout = Math.max(200, Math.min(timeoutMs, remaining));
        try {
            const existing = await withTimeout(
                storageKey.startsWith("image:") ? getImageBlob(storageKey) : getMediaBlob(storageKey),
                perOpTimeout,
            );
            if (existing && existing.size > 0) {
                await withTimeout(
                    storageKey.startsWith("image:") ? setImageBlob(storageKey, existing) : setMediaBlob(storageKey, existing),
                    perOpTimeout,
                );
                healed += 1;
                continue;
            }
            const url = String(contentByKey.get(storageKey) || "").trim();
            if (!url || /^https?:\/\//i.test(url)) continue;
            if (!url.startsWith("blob:") && !url.startsWith("data:")) continue;
            const fromLive = await withTimeout(fetch(url).then((response) => response.blob()), perOpTimeout);
            if (!fromLive || fromLive.size <= 0) continue;
            await withTimeout(
                storageKey.startsWith("image:") ? setImageBlob(storageKey, fromLive) : setMediaBlob(storageKey, fromLive),
                perOpTimeout,
            );
            healed += 1;
        } catch {
            // 单个 key 失败不挡草稿保存。
        }
    }
    return healed;
}

export async function exportCanvasProjects(projects: CanvasProject[], fileName = i18n.t("canvas.export.defaultProjectName")) {
    const zip = await buildCanvasProjectsZip(projects, {
        promptLocalLibrary: true,
        fetchRemote: true,
        includeMedia: true,
        blobTimeoutMs: 12_000,
        maxMediaBytes: Number.POSITIVE_INFINITY,
    });
    saveAs(zip, `${safeFileName(fileName)}.zip`);
}

export async function exportCanvasNodes(nodes: CanvasNodeData[], fileName = i18n.t("canvas.export.defaultNodesName")) {
    const zipFiles: { name: string; data: BlobPart }[] = [];
    const used = new Set<string>();
    const uniqueName = (base: string, ext: string) => {
        const safe = safeFileName(base) || i18n.t("canvas.export.item");
        let name = `${safe}.${ext}`;
        for (let i = 1; used.has(name); i += 1) name = `${safe}-${i}.${ext}`;
        used.add(name);
        return name;
    };

    await Promise.all(
        nodes.map(async (node) => {
            const title = node.title || node.type;
            const storageKey = node.metadata?.storageKey || "";
            if (storageKey) {
                const blob = await resolveExportBlob(storageKey, node.metadata?.content);
                if (blob) return void zipFiles.push({ name: uniqueName(title, fileExtension(blob.type, storageKey)), data: blob });
            }
            if (node.type === CanvasNodeType.Text) return void zipFiles.push({ name: uniqueName(title, "txt"), data: node.metadata?.content || node.metadata?.prompt || "" });
            const content = node.metadata?.content;
            if (content && content.startsWith("data:")) {
                const blob = await (await fetch(content)).blob();
                return void zipFiles.push({ name: uniqueName(title, fileExtension(blob.type, storageKey)), data: blob });
            }
            zipFiles.push({ name: uniqueName(title, "json"), data: JSON.stringify(node, null, 2) });
        }),
    );

    const zip = await createZip(zipFiles);
    saveAs(zip, `${safeFileName(fileName)}.zip`);
}

async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | null> {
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

async function resolveExportBlob(
    storageKey: string,
    contentUrl?: string,
    options?: { fetchRemote?: boolean; timeoutMs?: number; maxBytes?: number },
) {
    const timeoutMs = options?.timeoutMs ?? 2_000;
    const maxBytes = options?.maxBytes ?? 12 * 1024 * 1024;
    // 单文件打包超时：缺失媒体 / 远程拉取绝不能拖死整份草稿保存。
    const fromStore = await withTimeout(
        storageKey.startsWith("image:") ? getImageBlob(storageKey) : getMediaBlob(storageKey),
        timeoutMs,
    );
    if (fromStore) return fromStore.size > maxBytes ? null : fromStore;
    const url = String(contentUrl || "").trim();
    if (!url) return null;
    const isRemote = url.startsWith("http:") || url.startsWith("https:");
    if (isRemote && !options?.fetchRemote) return null;
    if (url.startsWith("blob:") || url.startsWith("data:") || isRemote) {
        try {
            const blob = await withTimeout(fetch(url).then((response) => response.blob()), timeoutMs);
            if (!blob || blob.size > maxBytes) return null;
            return blob;
        } catch {
            return null;
        }
    }
    return null;
}

function collectStorageKeys(value: unknown, keys = new Set<string>()) {
    if (!value || typeof value !== "object") return [...keys];
    const record = value as Record<string, unknown>;
    for (const field of ["storageKey", "thumbnailStorageKey"] as const) {
        const key = record[field];
        if (typeof key === "string" && key.includes(":")) keys.add(key);
    }
    Object.values(record).forEach((item) => (Array.isArray(item) ? item.forEach((child) => collectStorageKeys(child, keys)) : collectStorageKeys(item, keys)));
    return [...keys];
}

function collectContentUrlsByStorageKey(value: unknown, map = new Map<string, string>()) {
    if (!value || typeof value !== "object") return map;
    const record = value as Record<string, unknown>;
    const storageKey = typeof record.storageKey === "string" ? record.storageKey : "";
    const thumbnailStorageKey = typeof record.thumbnailStorageKey === "string" ? record.thumbnailStorageKey : "";
    const content = typeof record.content === "string" ? record.content : typeof record.dataUrl === "string" ? record.dataUrl : "";
    const thumbnailContent = typeof record.thumbnailContent === "string" ? record.thumbnailContent : "";
    if (storageKey.includes(":") && content && !map.has(storageKey)) map.set(storageKey, content);
    if (thumbnailStorageKey.includes(":") && thumbnailContent && !map.has(thumbnailStorageKey)) map.set(thumbnailStorageKey, thumbnailContent);
    Object.values(record).forEach((item) => (Array.isArray(item) ? item.forEach((child) => collectContentUrlsByStorageKey(child, map)) : collectContentUrlsByStorageKey(item, map)));
    return map;
}

/** Drop machine-local blob: URLs so the other computer doesn't try to open dead addresses. */
function scrubProjectBlobUrls(project: CanvasProject): CanvasProject {
    return JSON.parse(JSON.stringify(project, (_key, value) => (typeof value === "string" && value.startsWith("blob:") ? "" : value))) as CanvasProject;
}

function safeFileName(value: string) {
    return value.replace(/[\\/:*?"<>|]/g, "_");
}

function fileExtension(mimeType: string, storageKey: string) {
    if (mimeType.includes("png")) return "png";
    if (mimeType.includes("jpeg")) return "jpg";
    if (mimeType.includes("webp")) return "webp";
    if (mimeType.includes("gif")) return "gif";
    if (mimeType.includes("mp4")) return "mp4";
    if (mimeType.includes("webm")) return "webm";
    if (mimeType.includes("mpeg") || mimeType.includes("mp3")) return "mp3";
    if (mimeType.includes("wav")) return "wav";
    if (mimeType.includes("ogg")) return "ogg";
    return storageKey.startsWith("image:") ? "png" : "bin";
}
