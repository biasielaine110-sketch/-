/**
 * 媒体字节专用 IndexedDB —— **独立库名**，不跟 app_state / draft_files 抢同一个
 * `infinite-canvas` 的 version upgrade。
 *
 * 以前 image_files / media_files 挂在同一库里：页面启动时多个 localforage 实例同时
 * open，升级被 block，setItem/getItem 会偶发失败。表现就是「拖入当时看得到，
 * 刷新本地文件缺失」；生成图有 https 回落所以看不出来。这就是「以前好好的、
 * 后来越修越丢」的结构性原因。
 */

import { decodeDurableBlob, encodeDurableBlob, type DurableBlobRecord } from "@/services/durable-blob-store";

const DB_NAME = "infinite-canvas-media-v2";
const STORE_NAME = "blobs";
const DB_VERSION = 1;

type LegacyLocalForageLike = {
    getItem: <T>(key: string) => Promise<T | null>;
};

let dbPromise: Promise<IDBDatabase> | null = null;
const legacyReaders = new Map<string, LegacyLocalForageLike>();

function openDb() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open(DB_NAME, DB_VERSION);
        request.onupgradeneeded = () => {
            const db = request.result;
            if (!db.objectStoreNames.contains(STORE_NAME)) {
                db.createObjectStore(STORE_NAME);
            }
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => {
            dbPromise = null;
            reject(request.error || new Error("Failed to open media IndexedDB"));
        };
        request.onblocked = () => {
            console.warn("[durable-idb] open blocked; waiting for other connections to close");
        };
    });
    return dbPromise;
}

function idbRequest<T>(request: IDBRequest<T>) {
    return new Promise<T>((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error || new Error("IndexedDB request failed"));
    });
}

export function registerLegacyMediaStore(kind: "image" | "media", store: LegacyLocalForageLike) {
    legacyReaders.set(kind, store);
}

/**
 * 写入前先拷成独立 Blob：不要把可能挂磁盘路径的 File 直接丢进 IDB。
 * 新写入优先存 Blob（Chrome IDB 原生支持，刷新回读稳）；旧的 DurableBlobRecord 仍可读。
 */
export async function putDurableMediaBlob(storageKey: string, blob: Blob) {
    const buffer = await blob.arrayBuffer();
    if (!buffer.byteLength) throw new Error(`[durable-idb] empty blob for ${storageKey}`);
    const durableBlob = new Blob([buffer], { type: blob.type || "application/octet-stream" });
    const db = await openDb();
    await idbRequest(db.transaction(STORE_NAME, "readwrite").objectStore(STORE_NAME).put(durableBlob, storageKey));
    const verify = await idbRequest<DurableBlobRecord | Blob | undefined>(
        db.transaction(STORE_NAME, "readonly").objectStore(STORE_NAME).get(storageKey),
    );
    const decoded = verify instanceof Blob && verify.size > 0 ? verify : decodeDurableBlob(verify);
    if (!decoded || decoded.size !== durableBlob.size) {
        // Blob 回读异常时再落一份字节记录兜底（兼容偶发 structured-clone 问题）。
        const record = await encodeDurableBlob(durableBlob);
        await idbRequest(db.transaction(STORE_NAME, "readwrite").objectStore(STORE_NAME).put(record, storageKey));
        const again = decodeDurableBlob(
            await idbRequest<DurableBlobRecord | Blob | undefined>(db.transaction(STORE_NAME, "readonly").objectStore(STORE_NAME).get(storageKey)),
        );
        if (!again || again.size !== durableBlob.size) {
            throw new Error(`[durable-idb] verify failed for ${storageKey}`);
        }
        return again;
    }
    return decoded;
}

export async function getDurableMediaBlob(storageKey: string): Promise<Blob | null> {
    try {
        const db = await openDb();
        const record = await idbRequest<DurableBlobRecord | Blob | undefined>(
            db.transaction(STORE_NAME, "readonly").objectStore(STORE_NAME).get(storageKey),
        );
        if (record instanceof Blob && record.size > 0) return record;
        const decoded = decodeDurableBlob(record);
        if (decoded?.size) return decoded;
    } catch (error) {
        console.warn("[durable-idb] read failed", storageKey, error);
    }

    // 兼容旧版挂在 infinite-canvas / image_files|media_files 里的数据（纯 Blob 或 Durable 记录）。
    const kind = storageKey.startsWith("image:") ? "image" : "media";
    const legacy = legacyReaders.get(kind);
    if (!legacy) return null;
    try {
        const raw = await legacy.getItem(storageKey);
        const old = decodeDurableBlob(raw) || (raw instanceof Blob && raw.size > 0 ? raw : null);
        if (!old?.size) return null;
        void putDurableMediaBlob(storageKey, old).catch(() => undefined);
        return old;
    } catch {
        return null;
    }
}

export async function deleteDurableMediaBlob(storageKey: string) {
    try {
        const db = await openDb();
        await idbRequest(db.transaction(STORE_NAME, "readwrite").objectStore(STORE_NAME).delete(storageKey));
    } catch {
        // ignore
    }
}

export async function listDurableMediaKeys() {
    const db = await openDb();
    return idbRequest<IDBValidKey[]>(db.transaction(STORE_NAME, "readonly").objectStore(STORE_NAME).getAllKeys());
}
