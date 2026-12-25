import { isContentReviewRejection } from "@/lib/billing-client";
import { CanvasNodeType, type CanvasNodeData, type CanvasNodeImage } from "@/types/canvas";

/** 节点或槽位已经因内容审核失败。这类任务上游不会再出片，自动取回没有意义。 */
export function nodeFailedContentReview(node: CanvasNodeData) {
    if (isContentReviewRejection(node.metadata?.errorDetails)) return true;
    return (node.metadata?.images || []).some((image) => isContentReviewRejection(image.errorDetails));
}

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
    const next = nodes.map((node): CanvasNodeData => {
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
 * 带有可续查 task id、还没有可播放成片的视频节点。
 * 含：仍显示生成中 / 刷新后被标成 interrupted 错误态 / 槽位 error 但 task 还在。
 * 回到前台或**打开项目**时对**请求表里已经不在跑**的节点 resume（不重新提交、不重复扣费）。
 * 调用方必须再滤掉仍在 `generationRequestsRef` 里的节点，否则会 abort 活轮询、读秒归零。
 */
export function listStuckVideoTaskNodes(nodes: readonly CanvasNodeData[]): CanvasNodeData[] {
    return nodes.filter((node) => {
        if (node.type !== CanvasNodeType.Video) return false;
        if (!node.metadata?.videoTask?.id) return false;
        if (node.metadata.videoTask.provider === "plugin") return false;
        // 用户只是暂停取回：保留任务和按钮，但不要在打开项目 / 回到前台时立刻再查。
        if (node.metadata.mediaTaskRetrievePaused) return false;
        // 审核失败已经是终局：自动续查也取不回成片。生成中的节点仍可续查。
        if (node.metadata?.status !== "loading" && nodeFailedContentReview(node)) return false;
        const status = node.metadata?.status;
        // 取消取回若被旧逻辑打成 idle，任务号还在、成片还没有，打开项目时仍应能续查。
        const statusPending = status === "loading" || status === "error" || status === "idle" || !status;
        const slotPending = (node.metadata?.images || []).some(
            (image) => (image.status === "loading" || image.status === "error") && !image.mediaRestoring && !image.content && !image.storageKey,
        );
        if (!statusPending && !slotPending) return false;
        // 顶层已有成片就不用续查；同窗重生会清掉顶层 content/storageKey，这时仍要续查。
        return !node.metadata?.content && !node.metadata?.storageKey;
    });
}

/**
 * 带有可续查 imageTask、还没有可见成片的图片节点（刷新中断后可点「重新取回成片」）。
 */
export function listStuckImageTaskNodes(nodes: readonly CanvasNodeData[]): CanvasNodeData[] {
    return nodes.filter((node) => {
        if (node.type !== CanvasNodeType.Image && node.type !== CanvasNodeType.Annotate) return false;
        if (!node.metadata?.imageTask?.id) return false;
        if (node.metadata.mediaTaskRetrievePaused) return false;
        if (node.metadata?.status !== "loading" && nodeFailedContentReview(node)) return false;
        const status = node.metadata?.status;
        const statusPending = status === "loading" || status === "error" || status === "idle" || !status;
        const slotPending = (node.metadata?.images || []).some(
            (image) => (image.status === "loading" || image.status === "error") && !image.mediaRestoring && !image.content && !image.storageKey,
        );
        if (!statusPending && !slotPending) return false;
        return !node.metadata?.content && !node.metadata?.storageKey;
    });
}
