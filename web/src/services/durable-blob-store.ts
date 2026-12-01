/**
 * 本地拖入素材的持久化：
 * 1) IndexedDB 存独立字节记录（非 Blob 句柄，避免 Chrome 刷新丢底层文件）
 * 2) OPFS 镜像（Chrome 同源私有文件系统，无需授权，刷新可回读）
 *
 * 生成图有 https 回落所以不易察觉；本地拖入只有 storageKey，这两层缺一就会「本地文件缺失」。
 */

export type DurableBlobRecord = {
    __icDurableBlob: 1;
    mimeType: string;
    /** Uint8Array 比 Blob / 裸 ArrayBuffer 在 Chrome IndexedDB 里更稳。 */
    bytes: Uint8Array;
};

const OPFS_DIR = "ic-durable-media";

export async function encodeDurableBlob(blob: Blob): Promise<DurableBlobRecord> {
    const buffer = await blob.arrayBuffer();
    if (!buffer.byteLength) throw new Error("Empty blob");
    return {
        __icDurableBlob: 1,
        mimeType: blob.type || "application/octet-stream",
        bytes: new Uint8Array(buffer),
    };
}

function copyBytesToBlob(bytes: unknown, mimeType: string): Blob | null {
    if (bytes instanceof Uint8Array && bytes.byteLength > 0) {
        // 拷一份再建 Blob，避免 IDB 读出的 view 被后续事务 detach。
        return new Blob([bytes.slice()], { type: mimeType });
    }
    if (typeof ArrayBuffer !== "undefined" && bytes instanceof ArrayBuffer && bytes.byteLength > 0) {
        return new Blob([bytes.slice(0)], { type: mimeType });
    }
    if (ArrayBuffer.isView(bytes) && bytes.byteLength > 0) {
        const view = bytes;
        const copy = new Uint8Array(view.byteLength);
        copy.set(new Uint8Array(view.buffer, view.byteOffset, view.byteLength));
        return new Blob([copy], { type: mimeType });
    }
    return null;
}

export function decodeDurableBlob(value: unknown): Blob | null {
    if (value instanceof Blob) return value.size > 0 ? value : null;
    if (!value || typeof value !== "object") return null;
    const record = value as { __icDurableBlob?: number; mimeType?: string; bytes?: unknown };
    if (record.__icDurableBlob !== 1) return null;
    return copyBytesToBlob(record.bytes, record.mimeType || "application/octet-stream");
}

export function durableStoredByteLength(value: unknown): number {
    if (value instanceof Blob) return value.size;
    if (!value || typeof value !== "object") return 0;
    const record = value as { __icDurableBlob?: number; bytes?: unknown };
    if (record.__icDurableBlob !== 1) return 0;
    const bytes = record.bytes;
    if (bytes instanceof Uint8Array) return bytes.byteLength;
    if (typeof ArrayBuffer !== "undefined" && bytes instanceof ArrayBuffer) return bytes.byteLength;
    if (ArrayBuffer.isView(bytes)) return bytes.byteLength;
    return 0;
}

/**
 * 在 drop 事件尚未交还浏览器前启动拷贝：DataTransfer 结束后 File 可能被抽空。
 * 得到的是与磁盘路径脱钩的独立 File，可安全异步入库。
 */
export async function materializeLocalFile(file: File): Promise<File> {
    const buffer = await file.arrayBuffer();
    if (!buffer.byteLength) throw new Error("Empty file");
    return new File([buffer], file.name || "file", {
        type: file.type || "application/octet-stream",
        lastModified: file.lastModified || Date.now(),
    });
}

function opfsFileName(storageKey: string) {
    // 不要保留 `:` —— 部分环境下 OPFS 文件名含冒号会创建失败（Windows 更明显）。
    return storageKey.replace(/[^a-zA-Z0-9._-]/g, "_");
}

async function getOpfsMediaDirectory() {
    if (typeof navigator === "undefined" || !navigator.storage?.getDirectory) return null;
    try {
        const root = await navigator.storage.getDirectory();
        return await root.getDirectoryHandle(OPFS_DIR, { create: true });
    } catch {
        return null;
    }
}

/** OPFS 写入真实字节；无需用户授权，刷新后仍可 getFile。 */
export async function writeOpfsBlob(storageKey: string, blob: Blob): Promise<boolean> {
    const directory = await getOpfsMediaDirectory();
    if (!directory) return false;
    try {
        const handle = await directory.getFileHandle(opfsFileName(storageKey), { create: true });
        const writable = await handle.createWritable({ keepExistingData: false });
        try {
            // 写独立 buffer，避免把可能被 detach 的 Blob 句柄交给 OPFS。
            const bytes = new Uint8Array(await blob.arrayBuffer());
            if (!bytes.byteLength) return false;
            await writable.write(bytes);
        } finally {
            await writable.close();
        }
        return true;
    } catch {
        return false;
    }
}

export async function readOpfsBlob(storageKey: string): Promise<Blob | null> {
    const directory = await getOpfsMediaDirectory();
    if (!directory) return null;
    try {
        const handle = await directory.getFileHandle(opfsFileName(storageKey), { create: false });
        const file = await handle.getFile();
        if (!file.size) return null;
        // 再拷成普通 Blob，带上尽量保留的 type（OPFS File.type 常为空）。
        const bytes = new Uint8Array(await file.arrayBuffer());
        return new Blob([bytes], { type: file.type || "application/octet-stream" });
    } catch {
        return null;
    }
}

export async function deleteOpfsBlob(storageKey: string): Promise<void> {
    const directory = await getOpfsMediaDirectory();
    if (!directory) return;
    try {
        await directory.removeEntry(opfsFileName(storageKey));
    } catch {
        // ignore
    }
}
