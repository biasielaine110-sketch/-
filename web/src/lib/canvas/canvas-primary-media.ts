import type { CanvasNodeData, CanvasNodeImage } from "@/types/canvas";

/**
 * 画布节点「最上层可见」媒体槽 —— 与 `canvas-node.tsx` 折叠主图口径一致：
 *  - `primaryImageId`（须仍在 `images[]` 里）优先；
 *  - 否则取 `images` **末尾**（最近执行），绝不用 `images[0]`（最旧）；
 *  - 没有版本列表时，才回落节点顶层 `metadata.content` / `storageKey`。
 *
 * 对话识别 / 连线参考图 / @提及解析只认这一槽，忽略折叠里的历史版本。
 */
export type CanvasPrimaryMediaSlot = {
    id?: string;
    content?: string;
    storageKey?: string;
    thumbnailContent?: string;
    thumbnailStorageKey?: string;
    mimeType?: string;
    naturalWidth?: number;
    naturalHeight?: number;
    bytes?: number;
    /** 来自 `images[]` 主槽；false 表示仅有顶层 metadata 遗留字段 */
    fromImagesList: boolean;
};

/** 解析当前主图 / 主视频条目（若有版本列表）。 */
export function resolvePrimaryImageEntry(node: CanvasNodeData): CanvasNodeImage | undefined {
    const listed = node.metadata?.images || [];
    if (!listed.length) return undefined;
    const primaryId =
        (node.metadata?.primaryImageId && listed.some((image) => image.id === node.metadata?.primaryImageId)
            ? node.metadata.primaryImageId
            : undefined) || listed[listed.length - 1]?.id;
    return listed.find((image) => image.id === primaryId) || listed[listed.length - 1];
}

export function resolvePrimaryMediaSlot(node: CanvasNodeData): CanvasPrimaryMediaSlot | null {
    const meta = node.metadata;
    if (!meta) return null;
    const primary = resolvePrimaryImageEntry(node);
    if (primary) {
        return {
            id: primary.id,
            content: primary.content,
            storageKey: primary.storageKey,
            thumbnailContent: primary.thumbnailContent,
            thumbnailStorageKey: primary.thumbnailStorageKey,
            mimeType: primary.mimeType,
            naturalWidth: primary.naturalWidth,
            naturalHeight: primary.naturalHeight,
            bytes: primary.bytes,
            fromImagesList: true,
        };
    }
    const content = String(meta.content || "").trim();
    const storageKey = String(meta.storageKey || "").trim();
    const thumbnailContent = String(meta.thumbnailContent || "").trim();
    const thumbnailStorageKey = String(meta.thumbnailStorageKey || "").trim();
    if (!content && !storageKey && !thumbnailContent && !thumbnailStorageKey) return null;
    return {
        content: meta.content,
        storageKey: meta.storageKey,
        thumbnailContent: meta.thumbnailContent,
        thumbnailStorageKey: meta.thumbnailStorageKey,
        mimeType: meta.mimeType,
        naturalWidth: meta.naturalWidth,
        naturalHeight: meta.naturalHeight,
        bytes: meta.bytes,
        fromImagesList: false,
    };
}
