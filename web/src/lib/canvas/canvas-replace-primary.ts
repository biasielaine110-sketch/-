import { CanvasNodeType, type CanvasConnection, type CanvasNodeData } from "@/types/canvas";

/**
 * 「替换首图 / 替换视频」候选：连进目标节点的一份媒体拷贝
 * （content / storageKey / 缩略图 / 原始尺寸一起搬）。
 *
 * 字段口径与「连线即拾取 → Annotate 载图」（project.tsx）完全一致：先取列表里的主图/主视频，
 * 没有列表才回落 `metadata.content` 那份旧版单媒体。
 *
 * ⚠️ 刷新 / 落盘后 `content` 常被 scrub，只剩 `storageKey`（见 project 里
 * `imageSlotHasRetainedMedia`）。候选必须认 storageKey，否则「替换首图 / 批量替换」整片消失。
 */
export type ReplacePrimaryCandidate = {
    /** 链接媒体所在的源节点（多版本源节点会产出多个候选）。 */
    nodeId: string;
    /** 源节点里这一份媒体自己的 id（多版本源的 React key / 去重用）。 */
    imageId: string;
    /** 源节点标题，选择弹窗里显示用。 */
    title: string;
    content: string;
    storageKey: string;
    thumbnailContent?: string;
    thumbnailStorageKey?: string;
    naturalWidth: number;
    naturalHeight: number;
    bytes: number;
    mimeType: string;
};

/** 批量替换时的一个目标：图片节点换首图，或视频节点换主视频。 */
export type ReplaceMediaBatchTarget = {
    nodeId: string;
    kind: "image" | "video";
    candidates: ReplacePrimaryCandidate[];
};

const IMAGE_STATUS_LOADING = "loading";

/** 这份媒体还在不在（活 URL 或本地 key 任一即可；生成中的不算）。 */
export function hasReplaceableMedia(
    image: { content?: string; storageKey?: string; thumbnailContent?: string; thumbnailStorageKey?: string; status?: string } | null | undefined,
): boolean {
    if (!image || image.status === IMAGE_STATUS_LOADING) return false;
    return Boolean(
        String(image.content || "").trim() ||
            String(image.storageKey || "").trim() ||
            String(image.thumbnailContent || "").trim() ||
            String(image.thumbnailStorageKey || "").trim(),
    );
}

function payloadFromImage(
    node: CanvasNodeData,
    imageId: string,
    image: {
        content?: string;
        storageKey?: string;
        thumbnailContent?: string;
        thumbnailStorageKey?: string;
        naturalWidth?: number;
        naturalHeight?: number;
        bytes?: number;
        mimeType?: string;
    },
): ReplacePrimaryCandidate {
    const meta = node.metadata;
    return {
        nodeId: node.id,
        imageId,
        title: node.title || "",
        content: image.content || "",
        storageKey: image.storageKey || meta?.storageKey || "",
        thumbnailContent: image.thumbnailContent || meta?.thumbnailContent,
        thumbnailStorageKey: image.thumbnailStorageKey || meta?.thumbnailStorageKey,
        naturalWidth: image.naturalWidth || meta?.naturalWidth || 0,
        naturalHeight: image.naturalHeight || meta?.naturalHeight || 0,
        bytes: image.bytes || meta?.bytes || 0,
        mimeType: image.mimeType || meta?.mimeType || "",
    };
}

/**
 * 一个图片 / 标注 / 视频节点上所有「能当主媒体」的条目：
 * - 有批列表（`metadata.images`）→ 列出全部成功且仍保留媒体的条目；
 * - 没有列表 → 回落旧版单媒体 `metadata.content` / `storageKey`。
 */
export function imagePayloadsFromNode(node: CanvasNodeData | undefined): ReplacePrimaryCandidate[] {
    if (!node?.metadata) return [];
    const meta = node.metadata;
    const listed = (meta.images || []).filter(hasReplaceableMedia);
    if (listed.length) {
        return listed.map((image) => payloadFromImage(node, image.id, image));
    }
    if (!hasReplaceableMedia(meta)) return [];
    return [
        payloadFromImage(node, meta.primaryImageId || `legacy-${node.id}`, {
            content: meta.content,
            storageKey: meta.storageKey,
            thumbnailContent: meta.thumbnailContent,
            thumbnailStorageKey: meta.thumbnailStorageKey,
            naturalWidth: meta.naturalWidth,
            naturalHeight: meta.naturalHeight,
            bytes: meta.bytes,
            mimeType: meta.mimeType,
        }),
    ];
}

function collectLinkedNodeIds(nodeId: string, connections: CanvasConnection[]): Set<string> {
    const linkedIds = new Set<string>();
    for (const connection of connections) {
        if (connection.toNodeId === nodeId) linkedIds.add(connection.fromNodeId);
        else if (connection.fromNodeId === nodeId) linkedIds.add(connection.toNodeId);
    }
    linkedIds.delete(nodeId);
    return linkedIds;
}

function isImageSource(node: CanvasNodeData): boolean {
    return node.type === CanvasNodeType.Image || node.type === CanvasNodeType.Annotate;
}

function isVideoSource(node: CanvasNodeData): boolean {
    return node.type === CanvasNodeType.Video;
}

function isHubNode(node: CanvasNodeData): boolean {
    return node.type === CanvasNodeType.Config || node.type === CanvasNodeType.Merge;
}

/**
 * 目标节点可取的媒体源：
 * - 直连的 Image/Annotate（换图）或 Video（换视频）；
 * - 若直连 / 双向连了 Config/Merge 枢纽，再收枢纽上接入的同类媒体
 *   （老布局：资源只挂在 Config 上，目标只连 Config）。
 */
function collectMediaSourceNodes(
    nodeId: string,
    nodes: CanvasNodeData[],
    connections: CanvasConnection[],
    kind: "image" | "video",
): CanvasNodeData[] {
    const byId = new Map(nodes.map((item) => [item.id, item]));
    const linkedIds = collectLinkedNodeIds(nodeId, connections);
    if (!linkedIds.size) return [];

    const accept = kind === "image" ? isImageSource : isVideoSource;
    const sources: CanvasNodeData[] = [];
    const seen = new Set<string>();

    const push = (source: CanvasNodeData | undefined) => {
        if (!source || source.id === nodeId || seen.has(source.id) || !accept(source)) return;
        if (!imagePayloadsFromNode(source).length) return;
        seen.add(source.id);
        sources.push(source);
    };

    const pushHubInputs = (hubId: string) => {
        for (const connection of connections) {
            if (connection.toNodeId === hubId) push(byId.get(connection.fromNodeId));
        }
    };

    for (const id of linkedIds) {
        const linked = byId.get(id);
        if (!linked) continue;
        if (isHubNode(linked)) {
            pushHubInputs(linked.id);
            continue;
        }
        push(linked);
    }
    return sources;
}

/**
 * 「替换首图」的候选集：图片节点上**连着的**图片 / 标注节点（连线即拾取的那批）。
 *
 * - 只认 `Image` / `Annotate` 两类源（其它类型就算带了 content 也不是图）；
 * - 排除自己（理论上不会有自环，保险）；
 * - 连线两个方向都算：拖手柄 / 按 X 拾取 / 右键连线的落点方向不统一，
 *   Annotate 载图那条路也是双向认的，这里保持同口径。
 * - Config/Merge 枢纽上的图也会收进来（直连为空时的老布局兜底，以及「资源→Config→目标」）。
 */
export function collectReplacePrimaryCandidates(node: CanvasNodeData | undefined, nodes: CanvasNodeData[], connections: CanvasConnection[]): ReplacePrimaryCandidate[] {
    if (!node) return [];
    const candidates: ReplacePrimaryCandidate[] = [];
    for (const source of collectMediaSourceNodes(node.id, nodes, connections, "image")) {
        candidates.push(...imagePayloadsFromNode(source));
    }
    return candidates;
}

/**
 * 「替换视频」的候选集：视频节点上**连着的**其它视频节点。
 *
 * 口径与「替换首图」对称：只认 `Video` 源、双向连线、排除自己；
 * 多版本视频源会拆成多条候选（与图片批列表同结构）。
 */
export function collectReplaceVideoCandidates(node: CanvasNodeData | undefined, nodes: CanvasNodeData[], connections: CanvasConnection[]): ReplacePrimaryCandidate[] {
    if (!node) return [];
    const candidates: ReplacePrimaryCandidate[] = [];
    for (const source of collectMediaSourceNodes(node.id, nodes, connections, "video")) {
        candidates.push(...imagePayloadsFromNode(source));
    }
    return candidates;
}

/**
 * 选区里可批量「替换首图 / 替换视频」的目标：
 * - 图片节点：至少有一张链接图；
 * - 视频节点：至少有一个链接视频。
 *
 * 若选区里同时包含「源媒体节点」和「被它连着的目标」，源节点本身不当目标
 * （否则会把源图/源视频也换成目标旧媒体）。优先用选区内的源作为候选。
 *
 * 返回顺序跟随 `nodeIds`（选区遍历顺序），方便批量时稳定落库。
 */
export function collectReplaceMediaBatchTargets(
    nodes: readonly CanvasNodeData[] | null | undefined,
    nodeIds: readonly string[] | null | undefined,
    connections: CanvasConnection[],
): ReplaceMediaBatchTarget[] {
    const wanted = nodeIds || [];
    if (!wanted.length) return [];
    const list = (nodes || []) as CanvasNodeData[];
    const selected = new Set(wanted);
    const byId = new Map(list.map((node) => [node.id, node]));
    const raw: ReplaceMediaBatchTarget[] = [];

    for (const id of wanted) {
        const node = byId.get(id);
        if (!node) continue;
        if (node.type === CanvasNodeType.Image) {
            const candidates = collectReplacePrimaryCandidates(node, list, connections);
            if (candidates.length) raw.push({ nodeId: id, kind: "image", candidates });
            continue;
        }
        if (node.type === CanvasNodeType.Video) {
            const candidates = collectReplaceVideoCandidates(node, list, connections);
            if (candidates.length) raw.push({ nodeId: id, kind: "video", candidates });
        }
    }

    /**
     * 双向连线会让「源」和「目标」互为候选。用「被多少个选中目标点名为候选」打分：
     * 分数明显更高的是源（例如 1 源连 2 目标 → 源=2、目标=1），批量时不当目标。
     * 分数打平（例如两节点互连）则不做排除，避免批量入口直接消失。
     */
    const inboundScore = new Map<string, number>();
    for (const target of raw) {
        const seen = new Set<string>();
        for (const candidate of target.candidates) {
            if (!selected.has(candidate.nodeId) || candidate.nodeId === target.nodeId || seen.has(candidate.nodeId)) continue;
            seen.add(candidate.nodeId);
            inboundScore.set(candidate.nodeId, (inboundScore.get(candidate.nodeId) || 0) + 1);
        }
    }
    const scored = [...inboundScore.entries()].filter(([id]) => raw.some((item) => item.nodeId === id));
    const donors = new Set<string>();
    if (scored.length) {
        const max = Math.max(...scored.map(([, score]) => score));
        const min = Math.min(...scored.map(([, score]) => score));
        if (max > min) {
            for (const [id, score] of scored) {
                if (score === max) donors.add(id);
            }
        }
    }

    const targets: ReplaceMediaBatchTarget[] = [];
    for (const target of raw) {
        if (donors.has(target.nodeId)) continue;
        const fromDonor = target.candidates.filter((candidate) => donors.has(candidate.nodeId));
        targets.push(fromDonor.length ? { ...target, candidates: fromDonor } : target);
    }
    return targets;
}
