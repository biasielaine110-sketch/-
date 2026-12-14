import { CanvasNodeType, type CanvasNodeData, type CanvasNodeImage } from "@/types/canvas";

/**
 * Chrome 把标签页丢到后台时：上游可能早就出片了，但轮询 / 写盘的 await 被挂住，
 * 或完成写回后 loading 槽没收口 → 前台无限读秒。
 *
 * 回到前台时：对「请求表里已经不在跑、但画面/槽位已有成片」的节点收口 loading。
 * 仍挂着请求的节点不动（视频挂死轮询走 `listStuckVideoTaskNodes` 续查）。
 */
export function settleStuckGenerationNodes(
    nodes: readonly CanvasNodeData[],
    isActivelyGenerating: (nodeId: string) => boolean,
): CanvasNodeData[] {
    let changed = false;
    const next = nodes.map((node) => {
        if (isActivelyGenerating(node.id)) return node;
        const statusLoading = node.metadata?.status === "loading";
        const images = node.metadata?.images || [];
        const loadingSlots = images.filter((image) => image.status === "loading" && !image.mediaRestoring);
        if (!statusLoading && !loadingSlots.length) return node;

        const hasNodeMedia = Boolean(node.metadata?.content || node.metadata?.storageKey);
        const successImage = images.find((image) => image.status === "success" && (image.content || image.storageKey));
        if (!hasNodeMedia && !successImage) return node;

        /**
         * 空 loading 槽 = 还在等新成片（同窗重生会清空顶层 content、主槽指向新 versionId）。
         * 若仍挂着 `videoTask`，绝不能用历史 success 槽伪装收口 —— 否则回到前台后
         * 看起来像「第二轮结果还是第一个视频」，且 `listStuckVideoTaskNodes` 因已有 content 不再续查。
         */
        const emptyPendingSlots = loadingSlots.filter((image) => !image.content && !image.storageKey);
        if (emptyPendingSlots.length && node.metadata?.videoTask?.id) return node;

        changed = true;
        const settledImages: CanvasNodeImage[] = images.map((image) => {
            if (image.status !== "loading" || image.mediaRestoring) return image;
            if (image.content || image.storageKey) {
                return { ...image, status: "success", mediaRestoring: undefined, errorDetails: undefined };
            }
            return { ...image, status: "error", mediaRestoring: undefined, errorDetails: image.errorDetails || "settled" };
        });
        const primary =
            (successImage && (settledImages.find((image) => image.id === successImage.id) || successImage)) ||
            settledImages.find((image) => image.status === "success" && (image.content || image.storageKey));
        return {
            ...node,
            metadata: {
                ...node.metadata,
                status: "success",
                mediaRestoring: undefined,
                errorDetails: undefined,
                images: settledImages.length ? settledImages : node.metadata?.images,
                ...(primary
                    ? {
                          primaryImageId: primary.id,
                          content: node.metadata?.content || primary.content,
                          storageKey: node.metadata?.storageKey || primary.storageKey,
                          thumbnailContent: node.metadata?.thumbnailContent || primary.thumbnailContent,
                          thumbnailStorageKey: node.metadata?.thumbnailStorageKey || primary.thumbnailStorageKey,
                      }
                    : {}),
            },
        };
    });
    return changed ? next : (nodes as CanvasNodeData[]);
}

/**
 * 仍显示生成中、且带有可续查 task id、还没有可播放成片的视频节点。
 * 回到前台时对**请求表里已经不在跑**的节点 resume（不重新提交、不重复扣费）。
 * 调用方必须再滤掉仍在 `generationRequestsRef` 里的节点，否则会 abort 活轮询、读秒归零。
 */
export function listStuckVideoTaskNodes(nodes: readonly CanvasNodeData[]): CanvasNodeData[] {
    return nodes.filter((node) => {
        if (node.type !== CanvasNodeType.Video) return false;
        if (!node.metadata?.videoTask?.id) return false;
        if (node.metadata.videoTask.provider === "plugin") return false;
        const statusLoading = node.metadata?.status === "loading";
        const slotLoading = (node.metadata?.images || []).some((image) => image.status === "loading" && !image.mediaRestoring);
        if (!statusLoading && !slotLoading) return false;
        return !node.metadata?.content && !node.metadata?.storageKey;
    });
}
