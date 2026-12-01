import { saveAs } from "file-saver";
import localforage from "localforage";

import i18n from "@/i18n";
import { createZip, readZipStreaming } from "@/lib/zip";
import { decodeDurableBlob } from "@/services/durable-blob-store";
import { setImageBlob } from "@/services/image-storage";
import { setMediaBlob } from "@/services/file-storage";
import type { CanvasAgentDefinition } from "@/constant/canvas-agents";
import type { LocalSkillPack } from "@/lib/chat-skill-pack";
import { buildChatSkillSnapshot, resolveImportedChatSkillView, type ExportedChatSkill } from "@/lib/chat-skills";
import { useCanvasStore, type CanvasProject } from "@/stores/canvas/use-canvas-store";
import { useAssetStore, type Asset } from "@/stores/use-asset-store";
import { useCanvasAgentsStore } from "@/stores/use-canvas-agents-store";
import { useChatSkillPacksStore } from "@/stores/use-chat-skill-packs-store";
import { useConfigStore, type AiConfig } from "@/stores/use-config-store";

const imageStore = localforage.createInstance({ name: "infinite-canvas", storeName: "image_files" });
const mediaStore = localforage.createInstance({ name: "infinite-canvas", storeName: "media_files" });

type BackupItem = { storageKey: string; path: string; mimeType: string };

type AppBackupFile = {
    app: "infinite-canvas";
    version: 1;
    exportedAt: string;
    projects: CanvasProject[];
    assets: Asset[];
    config: AiConfig;
    files: BackupItem[];
    /** 用户安装的本地技能；旧版备份可能没有该字段 */
    chatSkillPacks?: LocalSkillPack[];
    /** 技能列表完整快照（内置 + 本地，含隐藏项与顺序）；旧版备份可能没有该字段 */
    chatSkills?: ExportedChatSkill[];
    /** 技能列表的用户排序与显示隐藏；旧版备份可能没有这两个字段 */
    chatSkillOrder?: string[];
    chatSkillHiddenIds?: string[];
    /** 用户导入的本地 agent；旧版备份可能没有该字段 */
    canvasAgents?: CanvasAgentDefinition[];
};

// Export every canvas project, asset, media file, and configuration as a single zip that can be restored later.
export async function exportAppBackup() {
    const { projects } = useCanvasStore.getState();
    const { assets } = useAssetStore.getState();
    const { config } = useConfigStore.getState();
    const skillState = useChatSkillPacksStore.getState();
    const chatSkillPacks = skillState.packs;
    // 技能清单 + 全量排序 + 显隐一起进备份：恢复后技能面板的样子要和导出时一模一样
    // （只有半截排序时，没登记的技能会被甩到末尾，看起来就是「顺序没继承」）。
    const skillSnapshot = buildChatSkillSnapshot();
    const canvasAgents = useCanvasAgentsStore.getState().agents;
    const files: BackupItem[] = [];
    const zipFiles: { name: string; data: BlobPart }[] = [];
    const { listIndexedDbImageEntries } = await import("@/services/image-storage");
    const { listIndexedDbMediaEntries } = await import("@/services/file-storage");
    for (const entry of await listIndexedDbImageEntries()) {
        const extension = fileExtension(entry.blob.type);
        const path = `files/${safeFileName(entry.storageKey)}.${extension}`;
        files.push({ storageKey: entry.storageKey, path, mimeType: entry.blob.type || "application/octet-stream" });
        zipFiles.push({ name: path, data: entry.blob });
    }
    for (const entry of await listIndexedDbMediaEntries()) {
        const extension = fileExtension(entry.blob.type);
        const path = `files/${safeFileName(entry.storageKey)}.${extension}`;
        files.push({ storageKey: entry.storageKey, path, mimeType: entry.blob.type || "application/octet-stream" });
        zipFiles.push({ name: path, data: entry.blob });
    }
    const data: AppBackupFile = {
        app: "infinite-canvas",
        version: 1,
        exportedAt: new Date().toISOString(),
        projects,
        assets,
        config,
        files,
        chatSkillPacks,
        // 排序与显示隐藏也进备份：全量恢复后技能面板的样子要和导出时一致。
        chatSkills: skillSnapshot.skills,
        chatSkillOrder: skillSnapshot.order,
        chatSkillHiddenIds: skillSnapshot.hiddenIds,
        canvasAgents,
    };
    zipFiles.push({ name: "backup.json", data: new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }) });
    const zip = await createZip(zipFiles);
    const stamp = new Date().toISOString().slice(0, 10);
    saveAs(zip, `infinite-canvas-backup-${stamp}.zip`);
}

// Restore projects, assets, media files, and configuration from a backup zip, replacing current data.
export async function importAppBackup(file: File) {
    // Pass 1: stream the archive to read only the manifest (backup.json). Media bytes are skipped
    // without being retained, so even a multi-hundred-MB backup costs little memory here.
    let manifestText = "";
    await readZipStreaming(file, (name, blob) => {
        if (name === "backup.json") void blob.text().then((text) => (manifestText = text));
    });

    let data: AppBackupFile;
    try {
        data = JSON.parse(manifestText) as AppBackupFile;
    } catch {
        throw new Error(i18n.t("backup.invalidFile"));
    }
    if (data.app !== "infinite-canvas" || data.version !== 1 || !Array.isArray(data.projects) || !Array.isArray(data.assets) || !data.config) throw new Error(i18n.t("backup.invalidFile"));

    // Pass 2: stream again, persisting each media blob to storage as it is decompressed, with bounded
    // concurrency. Peak memory stays near a single file rather than the whole archive.
    const filesByPath = new Map(data.files.map((item) => [item.path, item] as const));
    const writes: Array<Promise<void>> = [];
    await readZipStreaming(file, async (name, blob) => {
        if (name === "backup.json") return;
        const item = filesByPath.get(name);
        if (!item) return;
        const typedBlob = blob.type ? blob : blob.slice(0, blob.size, item.mimeType || "application/octet-stream");
        writes.push(
            (async () => {
                await (item.storageKey.startsWith("image:") ? setImageBlob(item.storageKey, typedBlob) : setMediaBlob(item.storageKey, typedBlob));
            })().catch(() => undefined),
        );
        if (writes.length >= 8) await Promise.all(writes.splice(0, 8));
    });
    await Promise.all(writes);

    useConfigStore.setState({ config: data.config });
    useCanvasStore.getState().replaceProjects(data.projects);
    useAssetStore.getState().replaceAssets(data.assets);
    if (Array.isArray(data.chatSkillPacks)) {
        useChatSkillPacksStore.getState().replacePacks(data.chatSkillPacks);
    }
    // 旧版备份没带这些字段时 view 是空的，replaceSkillView 会整段跳过，保留本地排序与隐藏。
    const skillView = resolveImportedChatSkillView({
        chatSkills: data.chatSkills,
        chatSkillOrder: data.chatSkillOrder,
        chatSkillHiddenIds: data.chatSkillHiddenIds,
    });
    useChatSkillPacksStore.getState().replaceSkillView({ order: skillView.order, hiddenIds: skillView.hiddenIds });
    if (Array.isArray(data.canvasAgents)) {
        useCanvasAgentsStore.getState().replaceAgents(data.canvasAgents);
    }
}

async function collectStoreFiles(store: LocalForage, files: BackupItem[], zipFiles: { name: string; data: BlobPart }[]) {
    await store.iterate((value, key) => {
        const blob = decodeDurableBlob(value);
        if (!blob) return;
        const extension = fileExtension(blob.type);
        const path = `files/${safeFileName(key)}.${extension}`;
        files.push({ storageKey: key, path, mimeType: blob.type || "application/octet-stream" });
        zipFiles.push({ name: path, data: blob });
    });
}

function safeFileName(value: string) {
    return value.replace(/[\\/:*?"<>|]/g, "_");
}

function fileExtension(mimeType: string) {
    if (mimeType.includes("png")) return "png";
    if (mimeType.includes("jpeg")) return "jpg";
    if (mimeType.includes("webp")) return "webp";
    if (mimeType.includes("gif")) return "gif";
    if (mimeType.includes("mp4")) return "mp4";
    if (mimeType.includes("webm")) return "webm";
    if (mimeType.includes("mp3")) return "mp3";
    if (mimeType.includes("wav")) return "wav";
    return "bin";
}
