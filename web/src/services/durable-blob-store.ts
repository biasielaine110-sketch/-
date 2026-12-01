/**
 * Chrome 对「拖入 File / 某些 Blob」写入 IndexedDB 后，刷新可能丢底层文件
 *（chrome://blob-internals 仍有条目但磁盘文件没了）。生成图有 https 回落所以不明显，
 * 本地拖入只有 storageKey → 刷新就「本地文件缺失」。
 *
 * 落盘改存独立 ArrayBuffer 记录；读回再 new Blob。兼容旧版直接存的 Blob。
 */

export type DurableBlobRecord = {
    __icDurableBlob: 1;
    mimeType: string;
    bytes: ArrayBuffer;
};

export async function encodeDurableBlob(blob: Blob): Promise<DurableBlobRecord> {
    const bytes = await blob.arrayBuffer();
    if (!bytes.byteLength) throw new Error("Empty blob");
    return {
        __icDurableBlob: 1,
        mimeType: blob.type || "application/octet-stream",
        bytes,
    };
}

export function decodeDurableBlob(value: unknown): Blob | null {
    if (value instanceof Blob) return value.size > 0 ? value : null;
    if (!value || typeof value !== "object") return null;
    const record = value as Partial<DurableBlobRecord>;
    if (record.__icDurableBlob !== 1) return null;
    const bytes = record.bytes;
    const mimeType = record.mimeType || "application/octet-stream";
    if (bytes instanceof ArrayBuffer && bytes.byteLength > 0) {
        return new Blob([bytes], { type: mimeType });
    }
    if (ArrayBuffer.isView(bytes) && bytes.byteLength > 0) {
        return new Blob([bytes], { type: mimeType });
    }
    return null;
}

export function durableStoredByteLength(value: unknown): number {
    if (value instanceof Blob) return value.size;
    if (!value || typeof value !== "object") return 0;
    const record = value as Partial<DurableBlobRecord>;
    if (record.__icDurableBlob !== 1) return 0;
    const bytes = record.bytes;
    if (bytes instanceof ArrayBuffer) return bytes.byteLength;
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
