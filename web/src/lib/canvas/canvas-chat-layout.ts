import { CanvasNodeType, type CanvasNodeData, type Position } from "@/types/canvas";
import { NODE_DEFAULT_SIZE } from "@/constant/canvas";
import { resolveChatCanvasImageAssetKind } from "@/lib/canvas/canvas-chat-helpers";
import { CANVAS_FREE_SPACE_GAP, canvasRectsOverlap, collectCanvasOccupied, findFreeColumnX, type CanvasFreeRect } from "@/lib/canvas/canvas-free-space";

/** 对话画布三列：①资产图 ②镜头关键帧 ③对应视频。 */
export type ChatCanvasLayoutColumn = "asset" | "keyframe" | "video";

export type ChatCanvasPlacement = {
    column: ChatCanvasLayoutColumn;
    shotNo?: number;
};

const IMAGE_W = NODE_DEFAULT_SIZE[CanvasNodeType.Image].width;
const IMAGE_H = NODE_DEFAULT_SIZE[CanvasNodeType.Image].height;
const VIDEO_W = NODE_DEFAULT_SIZE[CanvasNodeType.Video].width;
const VIDEO_H = NODE_DEFAULT_SIZE[CanvasNodeType.Video].height;

/**
 * 从标题 / 提示词里抠镜头号：
 * 「镜头7」「第7镜」「第7号镜头」「shot 7」「#7」「镜07」等。
 */
export function parseChatCanvasShotNo(...texts: Array<string | null | undefined>): number | undefined {
    const blob = texts.map((item) => String(item || "").trim()).filter(Boolean).join("\n");
    if (!blob) return undefined;
    const patterns = [
        /(?:第\s*)?(\d{1,3})\s*号?\s*(?:镜(?:头)?|关键帧)/i,
        /(?:镜头|镜号|分镜|关键帧)\s*[#:]?\s*(\d{1,3})/i,
        /\bshot\s*[#:]?\s*(\d{1,3})\b/i,
        /(?:^|[\s_\-./])#\s*(\d{1,3})(?:\b|$)/i,
        /镜\s*(\d{1,3})/i,
    ];
    for (const pattern of patterns) {
        const match = blob.match(pattern);
        if (!match) continue;
        const value = Number(match[1]);
        if (Number.isFinite(value) && value > 0) return Math.floor(value);
    }
    return undefined;
}

function looksLikeKeyframe(title?: string | null, prompt?: string | null): boolean {
    const blob = `${String(title || "")}\n${String(prompt || "")}`;
    return /关键帧|分镜图|镜头图|单帧|key\s*frame|storyboard|still/i.test(blob);
}

/** 推断节点应落在哪一列，以及可选镜头号。 */
export function resolveChatCanvasPlacement(input: {
    media: "image" | "video";
    assetRole?: string | null;
    imageKind?: string | null;
    shotNo?: number | null;
    title?: string | null;
    prompt?: string | null;
}): ChatCanvasPlacement {
    const explicitShot = Number(input.shotNo);
    const shotNo = Number.isFinite(explicitShot) && explicitShot > 0 ? Math.floor(explicitShot) : parseChatCanvasShotNo(input.title, input.prompt);
    if (input.media === "video") return { column: "video", ...(shotNo ? { shotNo } : {}) };

    const kindRaw = String(input.imageKind || "").trim().toLowerCase();
    if (kindRaw === "keyframe" || kindRaw === "shot" || kindRaw === "still") {
        return { column: "keyframe", ...(shotNo ? { shotNo } : {}) };
    }
    if (kindRaw === "asset" || kindRaw === "character" || kindRaw === "scene" || kindRaw === "prop") {
        return { column: "asset" };
    }

    const assetKind = resolveChatCanvasImageAssetKind({
        assetRole: input.assetRole,
        title: input.title,
        prompt: input.prompt,
    });
    if (assetKind === "character" || assetKind === "scene" || assetKind === "prop") {
        return { column: "asset" };
    }
    if (looksLikeKeyframe(input.title, input.prompt) || shotNo) {
        return { column: "keyframe", ...(shotNo ? { shotNo } : {}) };
    }
    // 未标明的普通图：仍进关键帧列，避免挤进资产列。
    return { column: "keyframe", ...(shotNo ? { shotNo } : {}) };
}

function nodeShotNo(node: CanvasNodeData): number | undefined {
    const stored = Number(node.metadata?.chatShotNo);
    if (Number.isFinite(stored) && stored > 0) return Math.floor(stored);
    return parseChatCanvasShotNo(node.title, node.metadata?.prompt, node.metadata?.composerContent);
}

function nodeLayoutColumn(node: CanvasNodeData): ChatCanvasLayoutColumn | undefined {
    const stored = String(node.metadata?.chatLayoutColumn || "").trim();
    if (stored === "asset" || stored === "keyframe" || stored === "video") return stored;
    if (node.type === CanvasNodeType.Video) return "video";
    if (node.type !== CanvasNodeType.Image) return undefined;
    return resolveChatCanvasPlacement({
        media: "image",
        assetRole: undefined,
        title: node.title,
        prompt: node.metadata?.prompt || node.metadata?.composerContent,
        shotNo: node.metadata?.chatShotNo,
    }).column;
}

function columnNodes(nodes: readonly CanvasNodeData[], column: ChatCanvasLayoutColumn, chatNodeId: string): CanvasNodeData[] {
    return nodes.filter((node) => {
        if (node.id === chatNodeId) return false;
        if (node.type === CanvasNodeType.Group) return false;
        return nodeLayoutColumn(node) === column;
    });
}

function maxColumnWidth(nodes: readonly CanvasNodeData[], fallback: number): number {
    if (!nodes.length) return fallback;
    return Math.max(fallback, ...nodes.map((node) => Math.max(1, Number(node.width) || fallback)));
}

function columnOriginX(input: {
    chat: { position: Position; width: number };
    column: ChatCanvasLayoutColumn;
    nodes: readonly CanvasNodeData[];
    chatNodeId: string;
    gap: number;
}): number {
    const chatRight = (Number(input.chat.position.x) || 0) + Math.max(0, Number(input.chat.width) || 0);
    const assets = columnNodes(input.nodes, "asset", input.chatNodeId);
    const keyframes = columnNodes(input.nodes, "keyframe", input.chatNodeId);
    const assetWidth = maxColumnWidth(assets, IMAGE_W);
    const keyframeWidth = maxColumnWidth(keyframes, IMAGE_W);
    const col1 = chatRight + input.gap;
    const col2 = col1 + assetWidth + input.gap;
    const col3 = col2 + keyframeWidth + input.gap;
    if (input.column === "asset") return col1;
    if (input.column === "keyframe") return col2;
    return col3;
}

/** 固定列 x，从上往下找不重叠的空位（返回中心点）。 */
function findFreeInColumn(input: {
    columnX: number;
    size: { width: number; height: number };
    startTop: number;
    occupied: readonly CanvasFreeRect[];
    gap: number;
}): Position {
    const width = Math.max(1, Number(input.size.width) || 1);
    const height = Math.max(1, Number(input.size.height) || 1);
    let top = Number(input.startTop) || 0;
    for (let guard = 0; guard < 96; guard += 1) {
        const trial: CanvasFreeRect = { x: input.columnX, y: top, width, height };
        const hits = input.occupied.filter((other) => canvasRectsOverlap(other, trial));
        if (!hits.length) return { x: input.columnX + width / 2, y: top + height / 2 };
        top = Math.max(...hits.map((other) => other.y + other.height)) + input.gap;
    }
    const x = findFreeColumnX({
        desiredX: input.columnX,
        width,
        top,
        height,
        occupied: input.occupied,
        gap: input.gap,
    });
    return { x: x + width / 2, y: top + height / 2 };
}

function findKeyframeForShot(nodes: readonly CanvasNodeData[], chatNodeId: string, shotNo: number): CanvasNodeData | undefined {
    const matches = columnNodes(nodes, "keyframe", chatNodeId).filter((node) => nodeShotNo(node) === shotNo);
    if (!matches.length) return undefined;
    // 同号多张时取最靠左上的一张，当作该镜主关键帧。
    return [...matches].sort((a, b) => a.position.y - b.position.y || a.position.x - b.position.x)[0];
}

/**
 * 对话画布生图 / 关键帧 / 单镜视频落位：
 *  - 第 1 列：角色 / 场景 / 道具资产图（纵向往下排）；
 *  - 第 2 列：镜头关键帧图；
 *  - 第 3 列：视频；有同号关键帧时，视频中心 y 对齐该关键帧，并排在其右侧。
 */
export function findChatCanvasLayoutSlot(input: {
    chatNode: { id: string; position: Position; width: number; height: number };
    media: "image" | "video";
    size?: { width: number; height: number };
    placement: ChatCanvasPlacement;
    nodes: readonly CanvasNodeData[];
    occupied?: readonly CanvasFreeRect[];
    gap?: number;
}): Position {
    const gap = Math.max(0, input.gap ?? CANVAS_FREE_SPACE_GAP);
    const occupied = input.occupied || collectCanvasOccupied(input.nodes);
    const fallbackSize =
        input.media === "video" ? { width: VIDEO_W, height: VIDEO_H } : { width: IMAGE_W, height: IMAGE_H };
    const size = {
        width: Math.max(1, Number(input.size?.width) || fallbackSize.width),
        height: Math.max(1, Number(input.size?.height) || fallbackSize.height),
    };
    const startTop = Number(input.chatNode.position.y) || 0;

    if (input.placement.column === "video" && input.placement.shotNo) {
        const keyframe = findKeyframeForShot(input.nodes, input.chatNode.id, input.placement.shotNo);
        if (keyframe) {
            const desiredX = keyframe.position.x + Math.max(0, Number(keyframe.width) || IMAGE_W) + gap;
            const centerY = keyframe.position.y + Math.max(0, Number(keyframe.height) || IMAGE_H) / 2;
            const top = centerY - size.height / 2;
            const x = findFreeColumnX({ desiredX, width: size.width, top, height: size.height, occupied, gap });
            // 若同 y 已被占，允许轻微下移，但尽量贴着关键帧中线。
            const trial: CanvasFreeRect = { x, y: top, width: size.width, height: size.height };
            const hits = occupied.filter((other) => canvasRectsOverlap(other, trial));
            if (!hits.length) return { x: x + size.width / 2, y: centerY };
            return findFreeInColumn({ columnX: x, size, startTop: top, occupied, gap });
        }
    }

    const columnX = columnOriginX({
        chat: input.chatNode,
        column: input.placement.column,
        nodes: input.nodes,
        chatNodeId: input.chatNode.id,
        gap,
    });
    return findFreeInColumn({ columnX, size, startTop, occupied, gap });
}
