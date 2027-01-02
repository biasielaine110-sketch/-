/**
 * 独立出片工作流执行器。
 * 只被「出片工作流」节点调用；生图 / 生视频走传入的 generateNode（现有 handleGenerateNode）。
 */
import { nanoid } from "nanoid";

import { DEFAULT_CANVAS_FONT_SIZE, DEFAULT_CHAT_FONT_SIZE, NODE_DEFAULT_SIZE } from "@/constant/canvas";
import { applyNodeConfigPatch, createCanvasNode } from "@/lib/canvas/canvas-node-factory";
import { canvasRectsOverlap, collectCanvasOccupied, findFreeColumnX, planRightwardChainSlots, type CanvasFreeRect } from "@/lib/canvas/canvas-free-space";
import { resolveConnectionPairs } from "@/lib/canvas/canvas-node-geometry";
import { nodeSizeFromRatio } from "@/lib/canvas/canvas-node-size";
import { buildNodeMentionReferences } from "@/lib/canvas/canvas-resource-references";
import {
    buildMergedProducePrompt,
    buildProduceAssetMessages,
    buildProduceSupplementAssetMessages,
    buildProduceEpisodeSplitMessages,
    buildProduceOptimizeScriptMessages,
    buildProduceScriptMessages,
    buildProduceShotMessages,
    collapseProduceAssets,
    buildProduceVoiceReferenceLines,
    collectCanvasProduceVoices,
    collectProduceWorkflowInputs,
    formatProduceAssetPlan,
    formatProduceEpisodePlan,
    formatProduceShotPlan,
    stripProduceVoiceDescriptions,
    planProduceGroupVoices,
    groupProduceShotsForVideo,
    parseProduceAssets,
    parseProduceEpisodes,
    parseProduceShots,
    normalizeProduceSceneTitle,
    produceSceneRoot,
    estimateProduceScriptSeconds,
    formatProduceEpisodeSplitStatus,
    PRODUCE_SINGLE_EPISODE_SECONDS,
    produceEpisodeCount,
    produceEpisodesCoverScript,
    produceScriptNeedsEpisodeSplit,
    renumberProduceEpisodes,
    produceAssetMatchKey,
    produceIncludesBlockingPrompt,
    produceOptimizesScript,
    PRODUCE_OPTIMIZED_SCRIPT_MARK,
    produceOptimizedScriptBody,
    produceWorkflowScript,
    produceShotsMissingBlocking,
    lockProduceCharacterMentions,
    quoteProduceSpokenLines,
    peelProduceBlockingSpeech,
    completeProduceShotPrompt,
    stripProduceVideoModelLine,
    withProduceShotBlocking,
    collectProduceAssetImageLocks,
    produceAssetOwnerKey,
    produceVideoLayoutKey,
    produceVideoLayoutSignature,
    produceVideoGroupKey,
    normalizeProduceVideoRatio,
    readProduceWorkflow,
    withProduceVideoComplianceSuffix,
    type CanvasProduceWorkflowState,
    type ProduceWorkflowAsset,
    type ProduceWorkflowEpisode,
    type ProduceWorkflowShot,
    type ProduceWorkflowVoice,
} from "@/lib/canvas/produce-workflow";
import {
    applyProduceReviewShotPatches,
    buildProduceReviewMessages,
    parseProduceReviewPlan,
    produceReviewAffectedGroupKeys,
    produceReviewForceRegenKeys,
    produceReviewKeepsVideoMedia,
    produceReviewNotesFilled,
    resolveReviewRegenAssetTitles,
    produceReviewVideoRows,
    produceShotNosToVideoNos,
    type ProduceReviewPlan,
} from "@/lib/canvas/produce-workflow-review";
import {
    ensureProduceWorkflowFullSkillsInstalled,
    missingProduceWorkflowFullSkills,
    PRODUCE_FULL_ASSET_SKILL_IDS,
    PRODUCE_FULL_SCRIPT_SKILL_IDS,
    PRODUCE_FULL_SHOT_SKILL_IDS,
} from "@/lib/canvas/produce-workflow-full-skills";
import {
    ensureProduceWorkflowSkillsInstalled,
    missingProduceWorkflowSkills,
    PRODUCE_ASSET_SKILL_IDS,
    PRODUCE_SCRIPT_SKILL_IDS,
    PRODUCE_SHOT_SKILL_IDS,
} from "@/lib/canvas/produce-workflow-skills";
import {
    CAPTAIN_ASSET_SKILL_IDS,
    CAPTAIN_SCRIPT_SKILL_IDS,
    CAPTAIN_SHOT_SKILL_IDS,
    ensureCaptainDramaSkillsInstalled,
    missingCaptainDramaSkills,
} from "@/lib/canvas/captain-drama-skills";
import {
    ensureOldx3dStoryboardSkillsInstalled,
    missingOldx3dStoryboardSkills,
    OLDX3D_ASSET_SKILL_IDS,
    OLDX3D_SCRIPT_SKILL_IDS,
    OLDX3D_SHOT_SKILL_IDS,
} from "@/lib/canvas/oldx3d-storyboard-skills";
import { videoMergeClipFromNode } from "@/lib/canvas/video-merge";
import type { AiTextMessage } from "@/services/api/image";
import { CanvasNodeType, type CanvasConnection, type CanvasNodeData, type CanvasVideoMergeClip } from "@/types/canvas";

export type ProduceWorkflowAction =
    | "script"
    | "assets"
    | "supplementAssets"
    | "generateAssets"
    | "confirmAssets"
    | "shots"
    | "layoutVideos"
    | "generateSelectedVideos"
    | "generateVideos"
    | "merge"
    | "analyzeReview"
    | "applyReview"
    | "oneClickImages"
    | "oneClickLayout"
    | "oneClickVideos";

/** 一键按钮：按序执行对应步骤，每步从最新状态读依赖，出错或暂停即停。 */
const ONE_CLICK_STEPS: Record<"oneClickImages" | "oneClickLayout" | "oneClickVideos", readonly ProduceWorkflowAction[]> = {
    oneClickImages: ["script", "assets", "generateAssets"],
    oneClickLayout: ["script", "assets", "generateAssets", "confirmAssets", "shots", "layoutVideos"],
    oneClickVideos: ["script", "assets", "generateAssets", "confirmAssets", "shots", "layoutVideos", "generateVideos"],
};

export type ProduceWorkflowRunDeps = {
    getNodes: () => CanvasNodeData[];
    getConnections: () => CanvasConnection[];
    commitGraph: (nodes: CanvasNodeData[], connections: CanvasConnection[]) => void;
    patchWorkflow: (nodeId: string, patch: Partial<CanvasProduceWorkflowState>) => void;
    generateNode: (nodeId: string, mode: "text" | "image" | "video", prompt: string) => Promise<void>;
    askText: (nodeId: string, messages: AiTextMessage[], onDelta?: (text: string) => void, signal?: AbortSignal) => Promise<string>;
    sendChat: (nodeId: string, text: string, options?: { isolateHistory?: boolean }) => Promise<string>;
    shouldPause?: () => boolean;
    signal?: AbortSignal;
    setActiveNode?: (nodeId: string) => void;
    ensureReady: (mode: "text" | "image" | "video") => boolean;
    textModel: string;
    imageModel: string;
    videoModel: string;
    textModelLabel: string;
    imageModelLabel: string;
    videoModelLabel: string;
    /** 铺视频时把目标秒数收进当前视频模型的时长区间。 */
    clampVideoSeconds?: (seconds: string) => string;
};

const GAP = 96;
/** 资产图并发批次：一拨最多同时出 10 张（用户 2026-12-20 晚间）。 */
export const PRODUCE_ASSET_GENERATE_BATCH = 10;
/** 资产图每列最多 6 张，超出换下一列，避免铺得太长太靠下。 */
export const PRODUCE_ASSET_MAX_PER_COLUMN = 6;

function nodeById(nodes: CanvasNodeData[], id?: string) {
    return id ? nodes.find((node) => node.id === id) : undefined;
}

function connect(fromNodeId: string, toNodeId: string, nodes: CanvasNodeData[], connections: CanvasConnection[]) {
    const existing = new Set(connections.map((item) => `${item.fromNodeId}->${item.toNodeId}`));
    const pairs = resolveConnectionPairs(fromNodeId, toNodeId, nodes, "source");
    const additions = pairs.filter((pair) => !existing.has(`${pair.fromNodeId}->${pair.toNodeId}`)).map((pair) => ({ id: nanoid(), ...pair }));
    return additions.length ? [...connections, ...additions] : connections;
}

function disconnect(fromNodeId: string, toNodeId: string, connections: CanvasConnection[]) {
    return connections.filter((item) => !(item.fromNodeId === fromNodeId && item.toNodeId === toNodeId));
}

function paused(deps: ProduceWorkflowRunDeps) {
    return Boolean(deps.shouldPause?.() || deps.signal?.aborted);
}

function markPaused(deps: ProduceWorkflowRunDeps, nodeId: string, stage: CanvasProduceWorkflowState["stage"], statusText: string) {
    deps.patchWorkflow(nodeId, { stage, error: "", statusText });
}

function placeRight(anchor: CanvasNodeData, sizes: Array<{ width: number; height: number }>, nodes: CanvasNodeData[]) {
    return planRightwardChainSlots({
        source: { position: anchor.position, width: anchor.width, height: anchor.height },
        sizes,
        occupied: collectCanvasOccupied(nodes),
        gap: GAP,
    });
}

/**
 * 重铺视频链路时，把已有成片的旧视频节点复制一份存档到新节点的左侧。
 * 完整复制视频内容、存储键、缩略图、视频提示词与模型参数，并一同复制所有指向旧节点的
 * 上游连线（资产图 / 角色音频），让存档节点也能独立回放与核对提示词。
 * 仅当旧节点确实有视频（mediaReady）时调用；无视频不复制。
 */
function cloneVideoArchive(
    source: CanvasNodeData,
    preferredLeftX: number,
    occupied: readonly CanvasFreeRect[],
    connections: CanvasConnection[],
): { archive: CanvasNodeData; archiveConnections: CanvasConnection[] } {
    const width = source.width || NODE_DEFAULT_SIZE[CanvasNodeType.Video].width;
    const height = source.height || NODE_DEFAULT_SIZE[CanvasNodeType.Video].height;
    const top = source.position.y;
    // 从新节点左侧往左找第一个不压任何占位节点的 x（与 findFreeColumnX 对称，方向相反）。
    let left = preferredLeftX;
    for (let guard = 0; guard < 64; guard += 1) {
        const rect: CanvasFreeRect = { x: left, y: top, width, height };
        const hits = occupied.filter((other) => canvasRectsOverlap(other, rect));
        if (!hits.length) break;
        left = Math.min(...hits.map((other) => other.x)) - GAP - width;
    }
    const archive = {
        ...createCanvasNode(
            CanvasNodeType.Video,
            { x: left + width / 2, y: top + height / 2 },
            {
                ...source.metadata,
                produceArchivedVideoOf: source.id,
                produceArchivedVideoContent: String(source.metadata?.content || source.metadata?.storageKey || ""),
            },
        ),
        title: `${source.title || "视频"} · 存档`,
        width,
        height,
        position: { x: left, y: top },
    };
    const archiveConnections = connections
        .filter((item) => item.toNodeId === source.id)
        .map((item) => ({ id: nanoid(), fromNodeId: item.fromNodeId, toNodeId: archive.id }));
    return { archive, archiveConnections };
}

function flattenMessages(messages: AiTextMessage[]) {
    return messages
        .map((message) => (typeof message.content === "string" ? message.content : message.content.map((part) => (part.type === "text" ? part.text : "")).join("\n")))
        .filter(Boolean)
        .join("\n\n");
}

function upsertChatNode(input: {
    existingId?: string;
    title: string;
    anchor: CanvasNodeData;
    nodes: CanvasNodeData[];
    connections: CanvasConnection[];
    linkFromIds: string[];
    textModel: string;
    imageModel: string;
    skillIds: string[];
}) {
    const existing = nodeById(input.nodes, input.existingId);
    if (existing && existing.type === CanvasNodeType.Chat) {
        const nodes = input.nodes.map((node) =>
            node.id === existing.id
                ? {
                      ...node,
                      title: input.title,
                      metadata: {
                          ...node.metadata,
                          model: input.textModel || node.metadata?.model,
                          imageModel: input.imageModel || node.metadata?.imageModel,
                          chatTextEnabled: true,
                          chatImageEnabled: false,
                          chatSkillIds: input.skillIds,
                      },
                  }
                : node,
        );
        let connections = input.connections;
        connections = connect(input.anchor.id, existing.id, nodes, connections);
        for (const fromId of input.linkFromIds) connections = connect(fromId, existing.id, nodes, connections);
        return { nodeId: existing.id, nodes, connections };
    }
    const spec = NODE_DEFAULT_SIZE[CanvasNodeType.Chat];
    const [slot] = placeRight(input.anchor, [spec], input.nodes);
    const created = {
        ...createCanvasNode(CanvasNodeType.Chat, slot, {
            status: "idle",
            messages: [],
            fontSize: DEFAULT_CHAT_FONT_SIZE,
            chatTextEnabled: true,
            chatImageEnabled: false,
            chatSkillIds: input.skillIds,
            ...(input.textModel ? { model: input.textModel } : {}),
            ...(input.imageModel ? { imageModel: input.imageModel } : {}),
        }),
        title: input.title,
    };
    const nodes = [...input.nodes, created];
    let connections = input.connections;
    connections = connect(input.anchor.id, created.id, nodes, connections);
    for (const fromId of input.linkFromIds) connections = connect(fromId, created.id, nodes, connections);
    return { nodeId: created.id, nodes, connections };
}

function upsertTextNode(input: {
    existingId?: string;
    title: string;
    content: string;
    anchor: CanvasNodeData;
    nodes: CanvasNodeData[];
    connections: CanvasConnection[];
    linkFromIds: string[];
    textModel?: string;
}) {
    const existing = nodeById(input.nodes, input.existingId);
    if (existing && existing.type === CanvasNodeType.Text) {
        const nodes = input.nodes.map((node) =>
            node.id === existing.id
                ? {
                      ...node,
                      title: input.title,
                      metadata: {
                          ...node.metadata,
                          content: input.content,
                          prompt: input.content,
                          composerContent: input.content,
                          status: "success" as const,
                          ...(input.textModel ? { model: input.textModel } : {}),
                      },
                  }
                : node,
        );
        let connections = input.connections;
        for (const fromId of input.linkFromIds) connections = connect(fromId, existing.id, nodes, connections);
        return { nodeId: existing.id, nodes, connections };
    }
    const spec = NODE_DEFAULT_SIZE[CanvasNodeType.Text];
    const [slot] = placeRight(input.anchor, [spec], input.nodes);
    const created = {
        ...createCanvasNode(CanvasNodeType.Text, slot, {
            content: input.content,
            prompt: input.content,
            composerContent: input.content,
            status: input.content ? "success" : "idle",
            fontSize: DEFAULT_CANVAS_FONT_SIZE,
            ...(input.textModel ? { model: input.textModel } : {}),
        }),
        title: input.title,
    };
    const nodes = [...input.nodes, created];
    let connections = input.connections;
    connections = connect(input.anchor.id, created.id, nodes, connections);
    for (const fromId of input.linkFromIds) connections = connect(fromId, created.id, nodes, connections);
    return { nodeId: created.id, nodes, connections };
}

async function requestProduceEpisodeSplit(input: {
    script: string;
    episodeCount: number;
    nodeId: string;
    deps: ProduceWorkflowRunDeps;
    paused: (deps: ProduceWorkflowRunDeps) => boolean;
}): Promise<{ episodes: ProduceWorkflowEpisode[]; answer: string } | null> {
    const answer = (await input.deps.askText(
        input.nodeId,
        buildProduceEpisodeSplitMessages(input.script, input.episodeCount),
        (streamed) => {
            const nodes = input.deps.getNodes().map((node) =>
                node.id === input.nodeId ? { ...node, metadata: { ...node.metadata, content: streamed, status: "loading" as const } } : node,
            );
            input.deps.commitGraph(nodes, input.deps.getConnections());
        },
        input.deps.signal,
    )).trim();
    if (input.paused(input.deps)) return null;
    return { episodes: parseProduceEpisodes(answer), answer };
}

export async function ensureProduceEpisodes(input: {
    nodeId: string;
    script: string;
    scriptNodeId?: string;
    deps: ProduceWorkflowRunDeps;
    paused: (deps: ProduceWorkflowRunDeps) => boolean;
}): Promise<ProduceWorkflowEpisode[] | null> {
    const state = readProduceWorkflow(input.deps.getNodes().find((node) => node.id === input.nodeId)?.metadata);
    const scriptNodeId = input.scriptNodeId || state.scriptNodeId || "";
    const needed = produceEpisodeCount(input.script);
    if (!produceScriptNeedsEpisodeSplit(input.script)) {
        if (state.episodes?.length || state.episodeSource) input.deps.patchWorkflow(input.nodeId, { episodes: [], episodeSource: "" });
        return [];
    }
    if (state.episodeSource === input.script && produceEpisodesCoverScript(state.episodes || [], input.script)) return state.episodes || [];
    if (!input.deps.ensureReady("text")) return null;
    input.deps.patchWorkflow(input.nodeId, { statusText: `剧本约 ${estimateProduceScriptSeconds(input.script)} 秒，超过单集 ${PRODUCE_SINGLE_EPISODE_SECONDS} 秒，正在拆成 ${needed} 集…`, error: "" });
    const workflow = input.deps.getNodes().find((node) => node.id === input.nodeId);
    if (!workflow) return null;
    const placed = upsertTextNode({
        existingId: state.episodeNodeId,
        title: "出片分集",
        content: "",
        anchor: nodeById(input.deps.getNodes(), scriptNodeId) || workflow,
        nodes: input.deps.getNodes(),
        connections: input.deps.getConnections(),
        linkFromIds: scriptNodeId ? [scriptNodeId] : [],
        textModel: input.deps.textModel,
    });
    input.deps.commitGraph(placed.nodes, placed.connections);
    const first = await requestProduceEpisodeSplit({
        script: input.script,
        episodeCount: needed,
        nodeId: placed.nodeId,
        deps: input.deps,
        paused: input.paused,
    });
    if (!first) return null;
    let episodes = first.episodes.length >= needed ? renumberProduceEpisodes(first.episodes) : [];
    let answer = first.answer;
    for (let pass = 0; pass < 4 && episodes.length && episodes.some((episode) => estimateProduceScriptSeconds(episode.script) > PRODUCE_SINGLE_EPISODE_SECONDS); pass += 1) {
        const next: ProduceWorkflowEpisode[] = [];
        for (const episode of episodes) {
            if (estimateProduceScriptSeconds(episode.script) <= PRODUCE_SINGLE_EPISODE_SECONDS) {
                next.push(episode);
                continue;
            }
            const extra = produceEpisodeCount(episode.script);
            input.deps.patchWorkflow(input.nodeId, { statusText: `${episode.title}仍超过 ${PRODUCE_SINGLE_EPISODE_SECONDS} 秒，正在再拆成 ${extra} 集…`, error: "" });
            const split = await requestProduceEpisodeSplit({
                script: episode.script,
                episodeCount: extra,
                nodeId: placed.nodeId,
                deps: input.deps,
                paused: input.paused,
            });
            if (!split) return null;
            if (split.episodes.length < extra) {
                episodes = [];
                answer = split.answer;
                break;
            }
            next.push(...split.episodes);
        }
        episodes = episodes.length ? renumberProduceEpisodes(next) : [];
    }
    const written = upsertTextNode({
        existingId: placed.nodeId,
        title: "出片分集",
        content: episodes.length ? formatProduceEpisodePlan(episodes) : answer || "（空）",
        anchor: workflow,
        nodes: input.deps.getNodes(),
        connections: input.deps.getConnections(),
        linkFromIds: scriptNodeId ? [scriptNodeId] : [],
        textModel: input.deps.textModel,
    });
    input.deps.commitGraph(written.nodes, written.connections);
    if (!produceEpisodesCoverScript(episodes, input.script)) {
        input.deps.patchWorkflow(input.nodeId, { episodeNodeId: written.nodeId, stage: "error", error: `剧本没有拆成每集不超过 ${PRODUCE_SINGLE_EPISODE_SECONDS} 秒的分集。请看分集文本节点后重试。`, statusText: "" });
        return null;
    }
    input.deps.patchWorkflow(input.nodeId, {
        episodes,
        episodeSource: input.script,
        episodeNodeId: written.nodeId,
        error: "",
        statusText: formatProduceEpisodeSplitStatus(episodes),
    });
    return episodes;
}

async function waitSettled(getNodes: () => CanvasNodeData[], nodeId: string, timeoutMs = 2000) {
    const deadline = Date.now() + Math.max(50, timeoutMs);
    while (Date.now() < deadline) {
        const node = getNodes().find((item) => item.id === nodeId);
        const status = node?.metadata?.status;
        if (status === "success" || status === "error") return node;
        await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return getNodes().find((item) => item.id === nodeId);
}

function mediaSlotReady(slot: { content?: string; storageKey?: string; thumbnailContent?: string; thumbnailStorageKey?: string } | undefined) {
    if (!slot) return false;
    return Boolean(
        String(slot.content || "").trim() ||
            String(slot.storageKey || "").trim() ||
            String(slot.thumbnailContent || "").trim() ||
            String(slot.thumbnailStorageKey || "").trim(),
    );
}

function nodeHasMedia(node: CanvasNodeData | undefined) {
    if (!node) return false;
    if (mediaSlotReady(node.metadata)) return true;
    return (node.metadata?.images || []).some((image) => mediaSlotReady(image));
}

function mediaReady(node: CanvasNodeData | undefined) {
    return nodeHasMedia(node);
}

function mediaFingerprint(node: CanvasNodeData | undefined) {
    return `${node?.metadata?.primaryImageId || ""}|${node?.metadata?.storageKey || ""}|${String(node?.metadata?.content || "").slice(0, 96)}`;
}

/** 普通资产：已有图就算完成。审片强制重出：图还在但指纹没变，说明还是旧图。 */
function reviewAssetAlreadyFresh(nodes: CanvasNodeData[], imageId: string, forceBefore: Map<string, string>) {
    const node = nodeById(nodes, imageId);
    if (!mediaReady(node)) return false;
    const before = forceBefore.get(imageId);
    if (before == null) return true;
    return mediaFingerprint(node) !== before;
}

/** 资产图节点上已经有图。手动重生成或替换后也算，不要求必须是这次自动生成写进去的。 */
export function produceAssetMediaReady(node: CanvasNodeData | undefined) {
    return mediaReady(node);
}

/** 重出图或视频前，把节点上现有主画面写进叠压，避免只有 content、没有 images 时被清掉。 */
export function seedProduceAssetImageStack(node: CanvasNodeData): CanvasNodeData {
    if (!nodeHasMedia(node)) return node;
    const listed = (node.metadata?.images || []).filter((image) => mediaSlotReady(image) && image.status !== "loading");
    if (listed.length) return node;
    const metadata = node.metadata;
    if (!metadata || !mediaSlotReady(metadata)) return node;
    const id = metadata.primaryImageId || `legacy-${node.id}`;
    return {
        ...node,
        metadata: {
            ...metadata,
            primaryImageId: metadata.primaryImageId || id,
            images: [
                {
                    id,
                    status: "success",
                    content: metadata.content || "",
                    storageKey: metadata.storageKey || "",
                    thumbnailContent: metadata.thumbnailContent || "",
                    thumbnailStorageKey: metadata.thumbnailStorageKey || "",
                    naturalWidth: metadata.naturalWidth || 0,
                    naturalHeight: metadata.naturalHeight || 0,
                    bytes: metadata.bytes || 0,
                    mimeType: metadata.mimeType || "",
                },
            ],
        },
    };
}

const PRODUCE_ASSET_STALL_MS = 120_000;

async function settleProduceAssetGeneration(deps: ProduceWorkflowRunDeps, imageId: string, prompt: string) {
    let timedOut = false;
    const task = deps.generateNode(imageId, "image", prompt).then(
        () => "done" as const,
        () => "error" as const,
    );
    const result = await Promise.race([
        task,
        new Promise<"timeout">((resolve) => {
            setTimeout(() => resolve("timeout"), PRODUCE_ASSET_STALL_MS);
        }),
    ]);
    if (result === "timeout") timedOut = true;
    const settled = await waitSettled(deps.getNodes, imageId, timedOut ? 400 : 30_000);
    return { ready: mediaReady(settled) || mediaReady(nodeById(deps.getNodes(), imageId)), timedOut };
}

function produceAssetNodeSize(asset: ProduceWorkflowAsset) {
    const spec = NODE_DEFAULT_SIZE[CanvasNodeType.Image];
    return nodeSizeFromRatio(asset.size, spec.width, spec.height) || { width: spec.width, height: spec.height };
}

function produceAssetNodeMatches(node: CanvasNodeData, asset: ProduceWorkflowAsset) {
    const title = node.title || "";
    if (produceAssetMatchKey(title) && produceAssetMatchKey(title) === produceAssetMatchKey(asset.title)) return true;
    return asset.role === "character" && produceAssetMatchKey(produceAssetOwnerKey(title)) === produceAssetMatchKey(produceAssetOwnerKey(asset.title));
}

/** 已有同名资产图就复用，优先用已经出过图的节点。 */
function findReusableProduceAssetNode(nodes: CanvasNodeData[], asset: ProduceWorkflowAsset, used: Set<string>, preferredIds: string[]) {
    const images = nodes.filter((node) => node.type === CanvasNodeType.Image && !used.has(node.id) && produceAssetNodeMatches(node, asset));
    const preferred = new Set(preferredIds);
    return images.find((node) => preferred.has(node.id) && mediaReady(node))
        || images.find((node) => mediaReady(node))
        || images.find((node) => preferred.has(node.id))
        || images[0];
}

export function planProduceAssetGrid(anchor: CanvasNodeData, assets: ProduceWorkflowAsset[], occupied: ReturnType<typeof collectCanvasOccupied>) {
    const roles: Array<ProduceWorkflowAsset["role"]> = ["character", "scene", "prop"];
    const sizes = assets.map((asset) => produceAssetNodeSize(asset));
    // 每个角色组内按每列最多 PRODUCE_ASSET_MAX_PER_COLUMN 张切分，超过就横向换列，
    // 保持角色 / 场景 / 道具各自成块的顺序，但任何一列都不会拖得太长太靠下。
    const groups = roles.flatMap((role) => {
        const group = assets.map((asset, index) => ({ asset, index })).filter((item) => item.asset.role === role);
        const chunks: Array<typeof group> = [];
        for (let i = 0; i < group.length; i += PRODUCE_ASSET_MAX_PER_COLUMN) {
            chunks.push(group.slice(i, i + PRODUCE_ASSET_MAX_PER_COLUMN));
        }
        return chunks;
    });
    const colWidths = groups.map((group) => (group.length ? Math.max(...group.map((item) => sizes[item.index].width)) : 0));
    const colHeights = groups.map((group) =>
        group.reduce((sum, item, order) => sum + sizes[item.index].height + (order ? GAP : 0), 0),
    );
    const usedCols = colWidths.filter((width) => width > 0);
    const totalWidth = usedCols.reduce((sum, width, order) => sum + width + (order ? GAP : 0), 0) || NODE_DEFAULT_SIZE[CanvasNodeType.Image].width;
    const totalHeight = Math.max(1, ...colHeights);
    let x = findFreeColumnX({
        desiredX: anchor.position.x + anchor.width + GAP,
        width: totalWidth,
        top: anchor.position.y,
        height: totalHeight,
        occupied,
        gap: GAP,
    });
    const slots = assets.map(() => ({ left: 0, top: 0, width: 0, height: 0 }));
    for (let col = 0; col < groups.length; col += 1) {
        const group = groups[col];
        if (!group.length) continue;
        let y = anchor.position.y;
        for (const item of group) {
            const size = sizes[item.index];
            slots[item.index] = {
                left: x + (colWidths[col] - size.width) / 2,
                top: y,
                width: size.width,
                height: size.height,
            };
            y += size.height + GAP;
        }
        x += colWidths[col] + GAP;
    }
    return slots;
}

function sameProduceAssets(left: ProduceWorkflowAsset[], right: ProduceWorkflowAsset[]) {
    return JSON.stringify(left) === JSON.stringify(right);
}

function dropNodes(ids: string[], nodes: CanvasNodeData[], connections: CanvasConnection[]) {
    if (!ids.length) return { nodes, connections };
    const remove = new Set(ids);
    return {
        nodes: nodes.filter((node) => !remove.has(node.id)),
        connections: connections.filter((item) => !remove.has(item.fromNodeId) && !remove.has(item.toNodeId)),
    };
}

/** 审片清单已确认、资产也已确认后：只回写受影响镜头，并只重铺这些段。视频留给用户手动生成。 */
async function finishProduceReviewVideos(nodeId: string, deps: ProduceWorkflowRunDeps, fail: (error: string) => void) {
    const workflow = deps.getNodes().find((node) => node.id === nodeId);
    const state = readProduceWorkflow(workflow?.metadata);
    const plan = state.reviewPlan;
    if (!workflow || !plan) {
        fail("还没有待执行的审片改动清单。");
        return;
    }
    if (!state.assetsConfirmed) {
        fail("请先确认资产图。");
        return;
    }
    const shots = applyProduceReviewShotPatches(state.shots || [], plan.shotPatches);
    if (!shots.length) {
        fail("还没有分镜。");
        return;
    }
    const missingBlocking = produceIncludesBlockingPrompt(state) ? produceShotsMissingBlocking(shots) : [];
    if (missingBlocking.length) {
        fail(`第${missingBlocking.join("、")}镜没有人物站位，审片改动没有写回。`);
        return;
    }
    let shotNos = plan.affectedShotNos.length ? plan.affectedShotNos : plan.shotPatches.map((shot) => shot.no);
    if (!shotNos.length && plan.regenAssetTitles.length) {
        const keys = new Set(plan.regenAssetTitles.map((title) => produceAssetMatchKey(title)));
        shotNos = shots.filter((shot) => shot.assetTitles.some((title) => keys.has(produceAssetMatchKey(title)))).map((shot) => shot.no);
    }
    if (!shotNos.length) {
        fail("审片清单没有标出要重出的镜头。");
        return;
    }
    if (state.shotPlanNodeId) {
        const written = upsertTextNode({
            existingId: state.shotPlanNodeId,
            title: "出片分镜",
            content: formatProduceShotPlan(shots),
            anchor: nodeById(deps.getNodes(), state.shotChatNodeId) || workflow,
            nodes: deps.getNodes(),
            connections: deps.getConnections(),
            linkFromIds: [state.shotChatNodeId, state.scriptNodeId].filter((id): id is string => Boolean(id)),
            textModel: deps.textModel,
        });
        deps.commitGraph(written.nodes, written.connections);
    }
    const nextState = { ...state, shots };
    const groups = groupProduceShotsForVideo(nextState);
    const keys = produceReviewAffectedGroupKeys(nextState, shotNos);
    const partial = keys.length > 0 && keys.length < groups.length;
    deps.patchWorkflow(nodeId, {
        shots,
        videoLayoutKey: "",
        selectedVideoGroupKeys: partial ? keys : [],
        error: "",
        statusText: `正在只更新受影响的 ${keys.length || groups.length} 段视频提示词…`,
    });
    await runProduceWorkflowAction(nodeId, "layoutVideos", deps);
    const afterLayout = readProduceWorkflow(deps.getNodes().find((node) => node.id === nodeId)?.metadata);
    if (afterLayout.stage === "error" || paused(deps)) return;
    const videoNos = produceShotNosToVideoNos(groups, shotNos).join("、");
    deps.patchWorkflow(nodeId, {
        reviewPlan: { ...plan, status: "applied" },
        selectedVideoGroupKeys: partial ? keys : [],
        stage: "videos_planned",
        error: "",
        statusText: partial
            ? `已按审片清单只改第${videoNos}段的分镜和视频提示词，原视频留在节点叠压里。受影响的段已勾选，请检查后点「只重出勾选段」。点「确认生成视频」会重出全部段。未点名的视频段保持不变。`
            : `已按审片清单改好第${videoNos}段的分镜和视频提示词，原视频留在节点叠压里。请检查后点「确认生成视频」。`,
    });
}

export async function runProduceWorkflowAction(nodeId: string, action: ProduceWorkflowAction, deps: ProduceWorkflowRunDeps) {
    const comboSteps = ONE_CLICK_STEPS[action as keyof typeof ONE_CLICK_STEPS];
    if (comboSteps) {
        // 一键是全流程重跑，清掉上一次可能残留的「只更新某几段」勾选，确保全量铺链路。
        deps.patchWorkflow(nodeId, { selectedVideoGroupKeys: [] });
        for (const step of comboSteps) {
            if (paused(deps)) return;
            await runProduceWorkflowAction(nodeId, step, deps);
            if (paused(deps)) return;
            const current = readProduceWorkflow(deps.getNodes().find((item) => item.id === nodeId)?.metadata);
            if (current.stage === "error") return;
        }
        return;
    }
    const workflow = deps.getNodes().find((node) => node.id === nodeId);
    if (!workflow || (workflow.type !== CanvasNodeType.ProduceWorkflow && workflow.type !== CanvasNodeType.ProduceWorkflowFull && workflow.type !== CanvasNodeType.ProduceWorkflowCaptain && workflow.type !== CanvasNodeType.ProduceWorkflowOldx3d)) return;
    const fullSkills = workflow.type === CanvasNodeType.ProduceWorkflowFull;
    const captainSkills = workflow.type === CanvasNodeType.ProduceWorkflowCaptain;
    const oldx3dSkills = workflow.type === CanvasNodeType.ProduceWorkflowOldx3d;
    const scriptSkillIds = oldx3dSkills ? OLDX3D_SCRIPT_SKILL_IDS : captainSkills ? CAPTAIN_SCRIPT_SKILL_IDS : fullSkills ? PRODUCE_FULL_SCRIPT_SKILL_IDS : PRODUCE_SCRIPT_SKILL_IDS;
    const assetSkillIds = oldx3dSkills ? OLDX3D_ASSET_SKILL_IDS : captainSkills ? CAPTAIN_ASSET_SKILL_IDS : fullSkills ? PRODUCE_FULL_ASSET_SKILL_IDS : PRODUCE_ASSET_SKILL_IDS;
    const shotSkillIds = oldx3dSkills ? OLDX3D_SHOT_SKILL_IDS : captainSkills ? CAPTAIN_SHOT_SKILL_IDS : fullSkills ? PRODUCE_FULL_SHOT_SKILL_IDS : PRODUCE_SHOT_SKILL_IDS;
    const state = readProduceWorkflow(workflow.metadata);
    const inputs = collectProduceWorkflowInputs(nodeId, deps.getNodes(), deps.getConnections());
    const brief = (state.brief || "").trim();
    const linkedIds = [...inputs.texts, ...inputs.images, ...inputs.videos].map((item) => item.id);
    /**
     * 风格模板（用户 2026-12-20 第 02 条）：节点上选的风格会落到新建的资产图 / 视频节点上，
     * 生成时由 `composeStyledPrompt` 追加进提示词尾部（生图与生视频都吃这一份）。
     */
    const styleTemplateId = (state.styleTemplateId || "").trim();

    const fail = (error: string) => {
        deps.patchWorkflow(nodeId, { stage: "error", error, statusText: "" });
    };

    const requireSkills = (ids: readonly string[]) => {
        if (oldx3dSkills) {
            ensureOldx3dStoryboardSkillsInstalled();
            ensureCaptainDramaSkillsInstalled();
        } else if (captainSkills) ensureCaptainDramaSkillsInstalled();
        else if (fullSkills) ensureProduceWorkflowFullSkillsInstalled();
        else ensureProduceWorkflowSkillsInstalled();
        const missing = oldx3dSkills ? missingOldx3dStoryboardSkills(ids) : captainSkills ? missingCaptainDramaSkills(ids) : fullSkills ? missingProduceWorkflowFullSkills(ids) : missingProduceWorkflowSkills(ids);
        if (!missing.length) return true;
        fail(`${oldx3dSkills ? "OLDX3D 出片技能" : captainSkills ? "船长出片技能" : fullSkills ? "完整版出片技能" : "出片技能"}未就绪：${missing.join("、")}。请刷新页面后再试。`);
        return false;
    };

    try {
        if (action === "script") {
            if (!brief && !inputs.texts.length && !inputs.images.length && !inputs.videos.length) {
                fail("请先填写创作需求，或把参考材料连进本节点。");
                return;
            }
            if (!deps.ensureReady("text")) return;
            const linkedScript = inputs.texts
                .map((item) => `【${item.title}】\n${item.content}`)
                .join("\n\n")
                .trim();
            // 只连视频、参考图或只填需求时，仍走原来的重写一集。优化只在勾选且连入了剧本正文时执行。
            const optimizeSource = produceOptimizesScript(state) ? linkedScript : "";
            const optimizing = Boolean(optimizeSource);
            if (!requireSkills(scriptSkillIds)) return;
            deps.patchWorkflow(nodeId, {
                stage: "writing_script",
                error: "",
                statusText: optimizing
                    ? oldx3dSkills
                        ? "正在按原稿梳理逻辑并优化剧本，并调用碎云分镜 × OLDX 3D 组合技能…"
                        : captainSkills
                          ? "正在按原稿梳理逻辑并优化剧本，并调用船长编剧技能…"
                          : fullSkills
                            ? "正在按原稿梳理逻辑并优化剧本，并调用完整版编剧与短剧技能…"
                            : "正在按原稿梳理逻辑并优化剧本，并调用编剧与短剧技能…"
                    : oldx3dSkills
                      ? "正在用对话节点写剧本，并调用碎云分镜 × OLDX 3D 组合技能…"
                      : captainSkills
                        ? "正在用对话节点写剧本，并调用船长编剧与开发技能…"
                        : fullSkills
                          ? "正在用对话节点写剧本，并调用完整版编剧与短剧技能…"
                          : "正在用对话节点写剧本，并调用编剧与短剧技能…",
            });
            const placed = upsertChatNode({
                existingId: state.scriptNodeId,
                title: "出片剧本",
                anchor: workflow,
                nodes: deps.getNodes(),
                connections: deps.getConnections(),
                linkFromIds: linkedIds,
                textModel: deps.textModel,
                imageModel: deps.imageModel,
                skillIds: [...scriptSkillIds],
            });
            deps.commitGraph(placed.nodes, placed.connections);
            deps.patchWorkflow(nodeId, { scriptNodeId: placed.nodeId });
            deps.setActiveNode?.(placed.nodeId);

            const prompt = flattenMessages(
                optimizing
                    ? buildProduceOptimizeScriptMessages({
                          brief,
                          script: optimizeSource,
                          imageCount: inputs.images.length,
                          videoTitles: inputs.videos.map((item) => item.title),
                          textModelLabel: deps.textModelLabel,
                          scriptSeconds: state.scriptSeconds,
                      })
                    : buildProduceScriptMessages({
                          brief,
                          texts: inputs.texts,
                          imageCount: inputs.images.length,
                          videoTitles: inputs.videos.map((item) => item.title),
                          textModelLabel: deps.textModelLabel,
                          scriptSeconds: state.scriptSeconds,
                      }),
            );
            const answer = (await deps.sendChat(placed.nodeId, prompt)).trim();
            if (paused(deps)) {
                markPaused(deps, nodeId, "idle", optimizing ? "已暂停优化剧本。可再次点击「对话写剧本」继续。" : "已暂停写剧本。可再次点击「对话写剧本」继续。");
                return;
            }
            if (!answer) {
                const chat = nodeById(deps.getNodes(), placed.nodeId);
                fail(String(chat?.metadata?.errorDetails || "").trim() || (optimizing ? "对话节点没有返回优化后的剧本。" : "对话节点没有返回剧本。"));
                return;
            }
            const script = optimizing ? produceOptimizedScriptBody(answer) : answer;
            if (optimizing && (!answer.includes(PRODUCE_OPTIMIZED_SCRIPT_MARK) || !script)) {
                fail("优化结果里没有找到优化后的剧本。");
                return;
            }
            deps.patchWorkflow(nodeId, {
                stage: "script_ready",
                scriptNodeId: placed.nodeId,
                scriptText: script,
                error: "",
                statusText: optimizing ? "已按原稿梳理逻辑。对话里先列不合理处，后面是优化后的剧本。确认后再整理资产。" : "剧本已写在对话节点里。确认后再整理资产。",
                assetsConfirmed: false,
                episodes: [],
                episodeSource: "",
            });
            const split = await ensureProduceEpisodes({ nodeId, script, scriptNodeId: placed.nodeId, deps, paused });
            if (split === null) {
                if (paused(deps)) markPaused(deps, nodeId, "script_ready", optimizing ? "已暂停拆集。可再次点击「对话写剧本」继续。" : "已暂停拆集。可再次点击「对话写剧本」继续。");
                return;
            }
            if (split.length > 1) {
                deps.patchWorkflow(nodeId, {
                    stage: "script_ready",
                    statusText: `${formatProduceEpisodeSplitStatus(split)}确认后再整理资产。`,
                });
            }
            return;
        }

        if (action === "assets") {
            // 第 2 步可跳过第 1 步直接执行（用户 2027-01-03）：没有第 1 步产出的剧本时，
            // 用连进本节点的剧本文本节点当剧本。命中兜底时把内容写进 state.scriptText，
            // 后续「写分镜」「铺视频链路」等步骤都走 produceWorkflowScript，不断链。
            let script = produceWorkflowScript(state, nodeById(deps.getNodes(), state.scriptNodeId));
            let scriptFromLinkedTexts = false;
            if (!script) {
                const linkedScript = inputs.texts
                    .map((item) => `【${item.title}】\n${item.content}`)
                    .join("\n\n")
                    .trim();
                if (!linkedScript) {
                    fail("还没有剧本：请先点「1 对话写剧本」，或把已有剧本的文本节点连进本节点再整理资产。");
                    return;
                }
                script = linkedScript;
                scriptFromLinkedTexts = true;
            }
            if (!deps.ensureReady("text")) return;
            if (!requireSkills(assetSkillIds)) return;
            deps.patchWorkflow(nodeId, { stage: "planning_assets", error: "", statusText: oldx3dSkills ? "正在用资产对话整理提示词，并调用 OLDX 3D 高密 TAG 扩写技能…" : captainSkills ? "正在用资产对话整理提示词，并调用船长资产技能…" : fullSkills ? "正在用资产对话整理提示词，并调用完整版短剧写作技能…" : "正在用资产对话整理提示词，并调用短剧写作技能…" });
            // 原版和完整版的资产整理只要按 buildProduceAssetMessages 输出完整 JSON；不挂「本步只写剧本」类技能，
            // 否则技能 systemHint 与「只输出资产 JSON」冲突，模型易跑偏成正文导致解析不出资产、一键生图停在这一步。
            // 船长资产技能本身要求输出设定与设定图提示词，画布交付仍以本步 JSON 为准，所以挂上船长资产技能。
            // OLDX3D 组合技能同理：画布交付以本步 JSON 为准，技能只提供七层高密中文 TAG 方法论。
            const chat = upsertChatNode({
                existingId: state.assetChatNodeId,
                title: oldx3dSkills ? "OLDX3D 资产对话" : captainSkills ? "船长资产对话" : "出片资产对话",
                anchor: nodeById(deps.getNodes(), state.scriptNodeId) || workflow,
                nodes: deps.getNodes(),
                connections: deps.getConnections(),
                linkFromIds: state.scriptNodeId ? [state.scriptNodeId] : [],
                textModel: deps.textModel,
                imageModel: deps.imageModel,
                skillIds: oldx3dSkills || captainSkills ? [...assetSkillIds] : [],
            });
            deps.commitGraph(chat.nodes, chat.connections);
            deps.patchWorkflow(nodeId, { assetChatNodeId: chat.nodeId });
            deps.setActiveNode?.(chat.nodeId);
            const answer = (
                await deps.sendChat(chat.nodeId, flattenMessages(buildProduceAssetMessages({ brief, script, imageModelLabel: deps.imageModelLabel })), { isolateHistory: true })
            ).trim();
            if (paused(deps)) {
                markPaused(deps, nodeId, "script_ready", "已暂停整理资产提示词。可再次点击「整理资产提示词」继续。");
                return;
            }
            if (!answer) {
                const chatNode = nodeById(deps.getNodes(), chat.nodeId);
                fail(String(chatNode?.metadata?.errorDetails || "").trim() || "资产对话没有返回提示词。请检查资产对话节点后重试。");
                return;
            }
            const assets = parseProduceAssets(answer);
            const written = upsertTextNode({
                existingId: state.assetPlanNodeId,
                title: "出片资产提示词",
                content: assets.length ? formatProduceAssetPlan(assets) : answer || "（空）",
                anchor: nodeById(deps.getNodes(), chat.nodeId) || workflow,
                nodes: deps.getNodes(),
                connections: deps.getConnections(),
                linkFromIds: [chat.nodeId, state.scriptNodeId].filter((id): id is string => Boolean(id)),
                textModel: deps.textModel,
            });
            deps.commitGraph(written.nodes, written.connections);
            if (!assets.length) {
                fail("资产提示词没有解析出可用条目。请看资产对话后重试。");
                deps.patchWorkflow(nodeId, { assetChatNodeId: chat.nodeId, assetPlanNodeId: written.nodeId });
                return;
            }
            deps.patchWorkflow(nodeId, {
                stage: "assets_planned",
                assetChatNodeId: chat.nodeId,
                assetPlanNodeId: written.nodeId,
                assets,
                assetsConfirmed: false,
                // 跳过第 1 步、直接用连入剧本时：把剧本记进 state，后续分镜/铺链路才有剧本可读。
                scriptText: scriptFromLinkedTexts ? script : state.scriptText,
                error: "",
                statusText: `已整理 ${assets.length} 条资产。可在「出片资产对话」里继续修改。确认后再生成资产图。`,
            });
            return;
        }

        if (action === "supplementAssets") {
            const script = produceWorkflowScript(state, nodeById(deps.getNodes(), state.scriptNodeId));
            const existingAssets = state.assets || [];
            if (!script || !existingAssets.length) {
                fail("还没有剧本或资产提示词。请先写剧本并整理资产。");
                return;
            }
            if (!deps.ensureReady("text")) return;
            if (!requireSkills(assetSkillIds)) return;
            deps.patchWorkflow(nodeId, { stage: "planning_assets", error: "", statusText: "正在筛查缺失的重要角色、场景与道具，补充资产提示词…" });
            const chat = upsertChatNode({
                existingId: state.assetChatNodeId,
                title: "出片资产对话",
                anchor: nodeById(deps.getNodes(), state.scriptNodeId) || workflow,
                nodes: deps.getNodes(),
                connections: deps.getConnections(),
                linkFromIds: state.scriptNodeId ? [state.scriptNodeId] : [],
                textModel: deps.textModel,
                imageModel: deps.imageModel,
                skillIds: [],
            });
            deps.commitGraph(chat.nodes, chat.connections);
            deps.patchWorkflow(nodeId, { assetChatNodeId: chat.nodeId });
            deps.setActiveNode?.(chat.nodeId);
            const answer = (
                await deps.sendChat(
                    chat.nodeId,
                    flattenMessages(buildProduceSupplementAssetMessages({ brief, script, assets: existingAssets, imageModelLabel: deps.imageModelLabel })),
                    { isolateHistory: true },
                )
            ).trim();
            if (paused(deps)) {
                markPaused(deps, nodeId, "assets_planned", "已暂停补充资产提示词。可再次点击「补充资产提示词」继续。");
                return;
            }
            if (!answer) {
                const chatNode = nodeById(deps.getNodes(), chat.nodeId);
                fail(String(chatNode?.metadata?.errorDetails || "").trim() || "补充资产对话没有返回提示词。请检查资产对话节点后重试。");
                return;
            }
            const parsed = parseProduceAssets(answer);
            if (!parsed.length) {
                fail("补充资产没有解析出可用条目。请看资产对话后重试。");
                deps.patchWorkflow(nodeId, { assetChatNodeId: chat.nodeId });
                return;
            }
            // 以现有资产为准保留原有条目，只追加新出现的重要角色 / 道具，避免改写用户已确认的资产。
            const seen = new Set(existingAssets.map((asset) => assetKey(asset.title)));
            const added = parsed.filter((asset) => {
                const key = assetKey(asset.title);
                if (!key || seen.has(key)) return false;
                seen.add(key);
                return true;
            });
            const merged = collapseProduceAssets([...existingAssets, ...added]);
            const written = upsertTextNode({
                existingId: state.assetPlanNodeId,
                title: "出片资产提示词",
                content: formatProduceAssetPlan(merged),
                anchor: nodeById(deps.getNodes(), chat.nodeId) || workflow,
                nodes: deps.getNodes(),
                connections: deps.getConnections(),
                linkFromIds: [chat.nodeId, state.scriptNodeId].filter((id): id is string => Boolean(id)),
                textModel: deps.textModel,
            });
            deps.commitGraph(written.nodes, written.connections);
            deps.patchWorkflow(nodeId, {
                stage: "assets_planned",
                assetChatNodeId: chat.nodeId,
                assetPlanNodeId: written.nodeId,
                assets: merged,
                assetsConfirmed: false,
                videoLayoutKey: "",
                error: "",
                statusText: added.length
                    ? `已补充 ${added.length} 条资产提示词（${added.map((asset) => asset.title).join("、")}）。请点「确认并生成资产图」补出新增资产图，再选择「补充资产提示词」或「资产已确认」。`
                    : "已按剧本复核，未发现遗漏的重要角色、场景或道具。资产提示词保持不变，可点「资产已确认」继续。",
            });
            return;
        }

        if (action === "generateAssets") {
            const previousAssets = state.assets || [];
            const assets = collapseProduceAssets(previousAssets);
            if (!assets.length) {
                fail("还没有资产提示词。");
                return;
            }
            if (!deps.ensureReady("image")) {
                deps.patchWorkflow(nodeId, { stage: "error", error: "生图模型未就绪，请先配置可用的图片模型后再「确认并生成资产图」。", statusText: "" });
                return;
            }
            const assetsChanged = !sameProduceAssets(assets, previousAssets);
            if (assetsChanged) deps.patchWorkflow(nodeId, { assets, assetsConfirmed: false });
            if (state.assetPlanNodeId) {
                const plan = upsertTextNode({
                    existingId: state.assetPlanNodeId,
                    title: "出片资产提示词",
                    content: formatProduceAssetPlan(assets),
                    anchor: nodeById(deps.getNodes(), state.scriptNodeId) || workflow,
                    nodes: deps.getNodes(),
                    connections: deps.getConnections(),
                    linkFromIds: state.scriptNodeId ? [state.scriptNodeId] : [],
                    textModel: deps.textModel,
                });
                deps.commitGraph(plan.nodes, plan.connections);
            }
            const reviewAssetRun = state.reviewPlan?.status === "awaiting_assets";
            deps.patchWorkflow(nodeId, {
                stage: "generating_assets",
                error: "",
                statusText: reviewAssetRun ? "正在重新生成审片相关资产图，原图会留在节点叠压里…" : "正在用默认生图模型出资产图…",
                assetsConfirmed: false,
            });
            const previousIds = state.assetNodeIds || [];
            // 画布别处认领来的资产图单独记账：认领后 id 会进 assetNodeIds，
            // 下一轮再点「确认并生成资产图」时不能因为 previousIds 包含它就被搬进资产区。
            const foreignIds = new Set<string>(state.foreignAssetIds || []);
            const used = new Set<string>();
            const assetNodeIds: string[] = [];
            let nodes = deps.getNodes();
            let connections = deps.getConnections();
            const anchor = nodeById(nodes, state.assetPlanNodeId) || workflow;
            const slots = planProduceAssetGrid(anchor, assets, collectCanvasOccupied(nodes, previousIds));
            for (let index = 0; index < assets.length; index += 1) {
                const asset = assets[index];
                const slot = slots[index];
                const reusable = findReusableProduceAssetNode(nodes, asset, used, previousIds);
                if (reusable) {
                    used.add(reusable.id);
                    // 画布别处已经有这张资产图：只认领并连线，坐标、尺寸和原图都不动。
                    // 搬进当前资产区后，删工作流时框选会把原资产一起删掉。
                    const foreign = foreignIds.has(reusable.id) || !previousIds.includes(reusable.id);
                    if (foreign) foreignIds.add(reusable.id);
                    nodes = nodes.map((node) => {
                        if (node.id !== reusable.id) return node;
                        if (foreign) return node;
                        const keepMedia = nodeHasMedia(node);
                        const sized = applyNodeConfigPatch(
                            {
                                ...node,
                                title: asset.title,
                                width: NODE_DEFAULT_SIZE[CanvasNodeType.Image].width,
                                height: NODE_DEFAULT_SIZE[CanvasNodeType.Image].height,
                                metadata: {
                                    ...node.metadata,
                                    // 已有图留在节点叠压里，重出提示词时不把原图清掉。
                                    content: keepMedia ? node.metadata?.content : "",
                                    storageKey: keepMedia ? node.metadata?.storageKey : undefined,
                                    thumbnailContent: keepMedia ? node.metadata?.thumbnailContent : "",
                                    thumbnailStorageKey: keepMedia ? node.metadata?.thumbnailStorageKey : undefined,
                                    images: keepMedia ? node.metadata?.images : undefined,
                                    primaryImageId: keepMedia ? node.metadata?.primaryImageId : undefined,
                                    status: keepMedia ? node.metadata?.status : "idle",
                                    ...(deps.imageModel ? { model: deps.imageModel } : {}),
                                },
                            },
                            { prompt: asset.prompt, composerContent: asset.prompt, size: asset.size, styleTemplateId: styleTemplateId || undefined },
                        );
                        return {
                            ...sized,
                            title: asset.title,
                            position: { x: slot.left, y: slot.top },
                            width: slot.width,
                            height: slot.height,
                        };
                    });
                    assetNodeIds.push(reusable.id);
                } else {
                    const created = {
                        ...applyNodeConfigPatch(
                            createCanvasNode(CanvasNodeType.Image, { x: slot.left + slot.width / 2, y: slot.top + slot.height / 2 }, {
                                prompt: asset.prompt,
                                composerContent: asset.prompt,
                                promptSyncAt: Date.now(),
                                status: "idle",
                                size: asset.size,
                                ...(deps.imageModel ? { model: deps.imageModel } : {}),
                                ...(styleTemplateId ? { styleTemplateId } : {}),
                            }),
                            { size: asset.size },
                        ),
                        title: asset.title,
                        position: { x: slot.left, y: slot.top },
                        width: slot.width,
                        height: slot.height,
                    };
                    nodes = [...nodes, created];
                    assetNodeIds.push(created.id);
                }
            }
            const leftoverIds = previousIds.filter((id) => !used.has(id) && !nodeHasMedia(nodeById(nodes, id)));
            // 上一轮已经出过图、但这轮名单里没有的资产节点继续留在画布上，不删原图。
            const cleaned = dropNodes(leftoverIds, nodes, connections);
            nodes = cleaned.nodes;
            connections = cleaned.connections;
            for (const imageId of assetNodeIds) {
                if (state.assetPlanNodeId) connections = disconnect(state.assetPlanNodeId, imageId, connections);
                for (const inputImage of inputs.images) connections = disconnect(inputImage.id, imageId, connections);
                for (const otherId of previousIds) {
                    if (otherId !== imageId) connections = disconnect(otherId, imageId, connections);
                }
                for (const otherId of assetNodeIds) {
                    if (otherId !== imageId) connections = disconnect(otherId, imageId, connections);
                }
            }
            const latestReviewState = readProduceWorkflow(deps.getNodes().find((item) => item.id === nodeId)?.metadata);
            const reviewForceKeys = produceReviewForceRegenKeys(latestReviewState.reviewPlan?.status === "awaiting_assets" ? latestReviewState : state);
            if (reviewForceKeys.size) {
                nodes = nodes.map((node) => {
                    const assetIndex = assetNodeIds.indexOf(node.id);
                    if (assetIndex < 0 || foreignIds.has(node.id)) return node;
                    const asset = assets[assetIndex];
                    if (!asset || !reviewForceKeys.has(produceAssetMatchKey(asset.title))) return node;
                    return seedProduceAssetImageStack(node);
                });
            }
            deps.commitGraph(nodes, connections);
            deps.patchWorkflow(nodeId, { assetNodeIds: [...assetNodeIds], foreignAssetIds: [...foreignIds], assets });
            const assetDoneCount = () => assetNodeIds.filter((id) => mediaReady(nodeById(deps.getNodes(), id))).length;
            const reviewForceBefore = new Map<string, string>();
            const missingAssets = assets
                .map((asset, assetIndex) => ({ asset, imageId: assetNodeIds[assetIndex] }))
                .filter((item) => {
                    if (!item.imageId) return false;
                    const current = nodeById(deps.getNodes(), item.imageId);
                    const force = reviewForceKeys.has(produceAssetMatchKey(item.asset.title)) && !foreignIds.has(item.imageId);
                    if (force) {
                        reviewForceBefore.set(item.imageId, mediaFingerprint(current));
                        return true;
                    }
                    return !mediaReady(current);
                });
            if (!missingAssets.length) {
                const reviewWaiting = readProduceWorkflow(deps.getNodes().find((item) => item.id === nodeId)?.metadata).reviewPlan?.status === "awaiting_assets";
                deps.patchWorkflow(nodeId, {
                    stage: "assets_ready",
                    assetNodeIds,
                    assets,
                    assetsConfirmed: false,
                    error: "",
                    statusText: reviewWaiting ? "审片相关资产图已重新生成，原图留在节点叠压里。请检查后点「资产已确认」，确认后会只改受影响镜头并重铺对应视频提示词，视频请你手动生成。" : "已有资产图都留在原节点里，没有重新出图。请检查后点「资产已确认」。",
                });
                return;
            }
            deps.patchWorkflow(nodeId, {
                statusText: reviewForceKeys.size
                    ? `正在重新生成 ${missingAssets.length} 张审片相关资产图，原图留在节点叠压里：${missingAssets.map((item) => item.asset.title).join("、")}`
                    : `已有 ${assetDoneCount()} 张资产图留在原节点，只补 ${missingAssets.length} 张：${missingAssets.map((item) => item.asset.title).join("、")}`,
            });
            const deferred: Array<{ asset: ProduceWorkflowAsset; imageId: string }> = [];
            for (let index = 0; index < missingAssets.length; index += PRODUCE_ASSET_GENERATE_BATCH) {
                if (paused(deps)) {
                    markPaused(deps, nodeId, "generating_assets", `已暂停出资产图。已完成 ${assetDoneCount()}/${assets.length}，可再次点击「确认并生成资产图」继续。`);
                    return;
                }
                const batch = missingAssets.slice(index, index + PRODUCE_ASSET_GENERATE_BATCH).filter((item) => item.imageId && !reviewAssetAlreadyFresh(deps.getNodes(), item.imageId, reviewForceBefore));
                if (!batch.length) continue;
                deps.patchWorkflow(nodeId, {
                    statusText: `正在补缺失资产图 ${index + 1}–${index + batch.length} / 共 ${missingAssets.length} 张：${batch.map((item) => item.asset.title).join("、")}`,
                });
                await Promise.all(
                    batch.map(async (item) => {
                        deps.setActiveNode?.(item.imageId);
                        // 已经有过的资产图不再重出，原图继续留在节点叠压里。审片点名要重出的除外。
                        if (reviewAssetAlreadyFresh(deps.getNodes(), item.imageId, reviewForceBefore)) return;
                        const current = nodeById(deps.getNodes(), item.imageId);
                        if (current?.metadata?.status === "loading") {
                            await waitSettled(deps.getNodes, item.imageId, PRODUCE_ASSET_STALL_MS);
                            if (reviewAssetAlreadyFresh(deps.getNodes(), item.imageId, reviewForceBefore)) return;
                        }
                        const settled = await settleProduceAssetGeneration(deps, item.imageId, item.asset.prompt);
                        if (!settled.ready) deferred.push({ asset: item.asset, imageId: item.imageId });
                    }),
                );
                if (paused(deps)) {
                    markPaused(deps, nodeId, "generating_assets", `已暂停出资产图。已完成 ${assetDoneCount()}/${assets.length}，可再次点击「确认并生成资产图」继续。`);
                    return;
                }
            }
            if (deferred.length) {
                deps.patchWorkflow(nodeId, {
                    statusText: `有 ${deferred.length} 张资产图未出，正在重试：${deferred.map((item) => item.asset.title).join("、")}`,
                });
            }
            for (const item of deferred) {
                if (paused(deps)) {
                    markPaused(deps, nodeId, "generating_assets", `已暂停出资产图。已完成 ${assetDoneCount()}/${assets.length}，可再次点击「确认并生成资产图」继续。`);
                    return;
                }
                if (reviewAssetAlreadyFresh(deps.getNodes(), item.imageId, reviewForceBefore)) continue;
                const current = nodeById(deps.getNodes(), item.imageId);
                if (current?.metadata?.status === "loading") {
                    await waitSettled(deps.getNodes, item.imageId, PRODUCE_ASSET_STALL_MS);
                    if (reviewAssetAlreadyFresh(deps.getNodes(), item.imageId, reviewForceBefore)) continue;
                }
                if (reviewAssetAlreadyFresh(deps.getNodes(), item.imageId, reviewForceBefore)) continue;
                deps.setActiveNode?.(item.imageId);
                await settleProduceAssetGeneration(deps, item.imageId, item.asset.prompt);
            }
            const missing = assets.filter((asset, assetIndex) => {
                const imageId = assetNodeIds[assetIndex];
                if (!mediaReady(nodeById(deps.getNodes(), imageId))) return true;
                return Boolean(imageId) && reviewForceBefore.has(imageId) && !reviewAssetAlreadyFresh(deps.getNodes(), imageId, reviewForceBefore);
            });
            if (missing.length) {
                deps.patchWorkflow(nodeId, {
                    stage: "error",
                    assetNodeIds,
                    assets,
                    assetsConfirmed: false,
                    error: `还有资产图未齐：${missing.map((asset) => asset.title).join("、")}。可手动重新生成或替换图片，齐了会进入确认。`,
                    statusText: "",
                });
                return;
            }
            const reviewWaiting = readProduceWorkflow(deps.getNodes().find((item) => item.id === nodeId)?.metadata).reviewPlan?.status === "awaiting_assets";
            deps.patchWorkflow(nodeId, {
                stage: "assets_ready",
                assetNodeIds,
                assets,
                assetsConfirmed: false,
                error: "",
                statusText: reviewWaiting ? "审片相关资产图已重新生成，原图留在节点叠压里。请检查后点「资产已确认」，确认后会只改受影响镜头并重铺对应视频提示词，视频请你手动生成。" : "资产图已出。请检查后点「资产已确认」。",
            });
            return;
        }

        if (action === "confirmAssets") {
            const ids = state.assetNodeIds || [];
            if (!ids.length || ids.some((id) => !mediaReady(nodeById(deps.getNodes(), id)))) {
                fail("资产图还没齐，不能确认。");
                return;
            }
            const waitingReview = state.reviewPlan?.status === "awaiting_assets";
            deps.patchWorkflow(nodeId, {
                assetsConfirmed: true,
                stage: waitingReview ? "assets_ready" : "assets_ready",
                error: "",
                statusText: waitingReview ? "资产已确认，正在按审片清单只改受影响镜头。" : "资产已确认，可以写分镜。",
            });
            const bridged = Boolean(workflow.metadata?.produceWorkflowHappywan || workflow.metadata?.produceWorkflowLaoli || workflow.metadata?.produceWorkflowZhiguai);
            if (waitingReview && !bridged) await finishProduceReviewVideos(nodeId, deps, fail);
            return;
        }

        if (action === "shots") {
            if (!state.assetsConfirmed) {
                fail("请先确认资产图。");
                return;
            }
            const script = produceWorkflowScript(state, nodeById(deps.getNodes(), state.scriptNodeId));
            if (!script) {
                fail("还没有剧本。");
                return;
            }
            if (!deps.ensureReady("text")) return;
            if (!requireSkills(shotSkillIds)) return;
            const episodes = await ensureProduceEpisodes({ nodeId, script, scriptNodeId: state.scriptNodeId, deps, paused });
            if (episodes === null) {
                if (paused(deps)) markPaused(deps, nodeId, "assets_ready", "已暂停拆集。可再次点击「写分镜」继续。");
                return;
            }
            const multiEpisode = episodes.length > 1;
            const shotJobs = multiEpisode ? episodes : [{ no: 1, title: "", script }];
            const shotSkillLabel = oldx3dSkills ? "OLDX3D" : captainSkills ? "船长" : fullSkills ? "完整版" : "";
            deps.patchWorkflow(nodeId, {
                stage: "planning_shots",
                error: "",
                statusText: multiEpisode
                    ? `正在分别写 ${episodes.length} 集分镜，并调用${shotSkillLabel}镜头提示词技能…`
                    : `正在用分镜对话写分镜，并调用${shotSkillLabel}镜头提示词技能…`,
            });
            const chat = upsertChatNode({
                existingId: readProduceWorkflow(deps.getNodes().find((node) => node.id === nodeId)?.metadata).shotChatNodeId,
                title: oldx3dSkills ? "OLDX3D 分镜对话" : captainSkills ? "船长分镜对话" : "出片分镜对话",
                anchor: nodeById(deps.getNodes(), state.assetPlanNodeId) || workflow,
                nodes: deps.getNodes(),
                connections: deps.getConnections(),
                linkFromIds: [state.scriptNodeId, state.assetPlanNodeId, ...(state.assetNodeIds || [])].filter((id): id is string => Boolean(id)),
                textModel: deps.textModel,
                imageModel: deps.imageModel,
                skillIds: [...shotSkillIds],
            });
            deps.commitGraph(chat.nodes, chat.connections);
            deps.patchWorkflow(nodeId, { shotChatNodeId: chat.nodeId });
            deps.setActiveNode?.(chat.nodeId);
            const shots: ProduceWorkflowShot[] = [];
            let nextNo = 1;
            for (const episode of shotJobs) {
                if (paused(deps)) {
                    markPaused(deps, nodeId, "assets_ready", "已暂停写分镜。可再次点击「写分镜」继续。");
                    return;
                }
                if (multiEpisode) deps.patchWorkflow(nodeId, { statusText: `正在写${episode.title || `第${episode.no}集`}分镜…` });
                const answer = (
                    await deps.sendChat(
                        chat.nodeId,
                        flattenMessages(
                            buildProduceShotMessages({
                                brief,
                                script: episode.script,
                                assets: state.assets || [],
                                videoModelLabel: deps.videoModelLabel,
                                episodeLabel: multiEpisode ? episode.title || `第${episode.no}集` : "",
                                episodeTotal: episodes.length,
                                episodeNo: episode.no,
                            }),
                        ),
                        { isolateHistory: true },
                    )
                ).trim();
                if (paused(deps)) {
                    markPaused(deps, nodeId, "assets_ready", "已暂停写分镜。可再次点击「写分镜」继续。");
                    return;
                }
                const parsed = parseProduceShots(answer);
                if (!parsed.length) {
                    fail(`${multiEpisode ? episode.title || `第${episode.no}集` : "分镜"}没有解析出可用镜头。完整 ${episodes.length} 集分镜未写全，请看分镜对话后重试。`);
                    deps.patchWorkflow(nodeId, { shotChatNodeId: chat.nodeId });
                    return;
                }
                for (const shot of parsed) {
                    shots.push(multiEpisode ? { ...shot, no: nextNo++, episode: episode.no } : shot);
                }
            }
            // 强制校验：拆成几集就必须写出几集，一集都不能少。
            if (multiEpisode) {
                const covered = new Set(shots.map((shot) => shot.episode));
                const missing = episodes.filter((episode) => !covered.has(episode.no));
                if (missing.length) {
                    fail(`分镜只写出部分集，缺少${missing.map((episode) => episode.title || `第${episode.no}集`).join("、")}。请重新点「写分镜」，务必写全全部 ${episodes.length} 集。`);
                    deps.patchWorkflow(nodeId, { shotChatNodeId: chat.nodeId });
                    return;
                }
            }
            const written = upsertTextNode({
                existingId: readProduceWorkflow(deps.getNodes().find((node) => node.id === nodeId)?.metadata).shotPlanNodeId,
                title: "出片分镜",
                content: shots.length ? formatProduceShotPlan(shots) : "（空）",
                anchor: nodeById(deps.getNodes(), chat.nodeId) || workflow,
                nodes: deps.getNodes(),
                connections: deps.getConnections(),
                linkFromIds: [chat.nodeId, state.scriptNodeId].filter((id): id is string => Boolean(id)),
                textModel: deps.textModel,
            });
            deps.commitGraph(written.nodes, written.connections);
            const missingBlocking = produceShotsMissingBlocking(shots);
            if (missingBlocking.length) {
                fail(`第${missingBlocking.join("、")}镜没有人物站位。请重新点「写分镜」。`);
                deps.patchWorkflow(nodeId, { shotChatNodeId: chat.nodeId, shotPlanNodeId: written.nodeId, shots });
                return;
            }
            deps.patchWorkflow(nodeId, {
                stage: "shots_ready",
                shotChatNodeId: chat.nodeId,
                shotPlanNodeId: written.nodeId,
                shots,
                videoLayoutKey: "",
                error: "",
                statusText: multiEpisode
                    ? `已写出 ${episodes.length} 集共 ${shots.length} 镜。可在「出片分镜对话」里继续修改。先选合镜方式，再点「铺视频链路」。视频链路会按镜头顺序连续往下铺，不按集拆开。`
                    : `已写出 ${shots.length} 镜。可在「出片分镜对话」里继续修改。先选合镜方式，再点「铺视频链路」查看提示词，没问题后再生成视频。`,
            });
            return;
        }

        if (action === "layoutVideos") {
            if (!state.assetsConfirmed) {
                fail("请先确认资产图。");
                return;
            }
            const shots = state.shots || [];
            if (!shots.length) {
                fail("还没有分镜。");
                return;
            }
            const missingBlocking = produceIncludesBlockingPrompt(state) ? produceShotsMissingBlocking(shots) : [];
            if (missingBlocking.length) {
                fail(`第${missingBlocking.join("、")}镜没有人物站位。请重新点「写分镜」，再铺视频链路。`);
                return;
            }
            const groups = groupProduceShotsForVideo(state);
            if (!groups.length) {
                fail("还没有可铺的视频镜头。");
                return;
            }
            deps.patchWorkflow(nodeId, { stage: "laying_out_videos", error: "", statusText: `正在铺视频链路（${groups.length} 段 / ${shots.length} 镜）…` });
            const videoNodeIds: string[] = [];
            const videoSpec = NODE_DEFAULT_SIZE[CanvasNodeType.Video];
            // 画幅只作用于铺出来的视频节点 metadata.size；资产图继续用 asset.size，不受影响。
            const videoRatio = normalizeProduceVideoRatio(state.videoRatio);
            const assets = state.assets || [];
            const assetNodeIds = state.assetNodeIds || [];
            // 角色音色音频从整张画布收集（不只连进工作流节点的那批），按本段开口角色筛出并连线、锁定。
            const voices = collectCanvasProduceVoices(deps.getNodes(), inputs.audios);
            const voiceNodeIds = voices.map((voice) => voice.id);
            // 方案二：勾选了部分段时，只重算勾选段的提示词/连线；其余段原样保留（不动提示词、连线与视频）。
            // 先按当前段 key 过滤，避免改分镜后段数变化残留旧 key 导致所有段都被跳过。
            const validGroupKeys = new Set(groups.map(produceVideoGroupKey));
            const selectedKeys = (state.selectedVideoGroupKeys || []).filter((key) => validGroupKeys.has(key));
            const partialMode = selectedKeys.length > 0 && selectedKeys.length < groups.length;
            const selectedSet = new Set(selectedKeys);
            const previousIds = state.videoNodeIds || [];
            const reviewing = produceReviewKeepsVideoMedia(state.reviewPlan);
            const previousNodes = previousIds.map((id) => nodeById(deps.getNodes(), id)).filter((node): node is CanvasNodeData => Boolean(node && node.type === CanvasNodeType.Video));
            const usedPrevious = new Set<string>();
            const anchor = nodeById(deps.getNodes(), state.shotPlanNodeId) || workflow;
            let nodes = deps.getNodes();
            let connections = deps.getConnections();
            const baseSlot = (() => {
                const [slot] = placeRight(anchor, [videoSpec], nodes.filter((node) => !previousIds.includes(node.id)));
                return slot;
            })();
            const assetConnections = (targetId: string, matchedAssetIds: string[], matchedVoiceIds: string[], connections: CanvasConnection[], nodes: CanvasNodeData[]) => {
                let next = connections;
                for (const assetId of assetNodeIds) {
                    if (!matchedAssetIds.includes(assetId)) next = disconnect(assetId, targetId, next);
                }
                for (const voiceId of voiceNodeIds) {
                    if (!matchedVoiceIds.includes(voiceId)) next = disconnect(voiceId, targetId, next);
                }
                for (const assetId of matchedAssetIds) next = connect(assetId, targetId, nodes, next);
                for (const voiceId of matchedVoiceIds) next = connect(voiceId, targetId, nodes, next);
                return next;
            };
            let archivedCount = 0;
            for (let index = 0; index < groups.length; index += 1) {
                if (paused(deps)) {
                    markPaused(deps, nodeId, "shots_ready", "已暂停铺视频链路。可再次点击「铺视频链路」继续。");
                    return;
                }
                const group = groups[index];
                const groupKey = produceVideoGroupKey(group);
                const existing = previousNodes.find((node) => !usedPrevious.has(node.id) && (node.title === group.title || node.metadata?.prompt === group.prompt));
                // 局部模式：未勾选的段完全跳过，保留原来的提示词、连线与已生成视频。
                if (partialMode && !selectedSet.has(groupKey)) {
                    if (existing) {
                        usedPrevious.add(existing.id);
                        videoNodeIds.push(existing.id);
                        continue;
                    }
                }
                const seconds = deps.clampVideoSeconds ? deps.clampVideoSeconds(group.seconds) : group.seconds;
                const plan = planShotAssets(group.shots, assets, assetNodeIds);
                const matchedAssetIds = [...new Set(plan.flatMap(({ refs }) => refs.map((item) => item.id)))];
                const matchedVoices = planProduceGroupVoices(group.shots, assets, voices);
                const position = { x: baseSlot.x, y: baseSlot.y + index * (videoSpec.height + 36) };
                const target = existing ?? createCanvasNode(CanvasNodeType.Video, position, { status: "idle" });
                const reuseWidth = existing?.width || videoSpec.width;
                const reuseHeight = existing?.height || videoSpec.height;
                // Resolve edge endpoints against the complete graph, including this new video node.
                const graph = existing ? nodes : [...nodes, target];
                if (!existing) nodes = graph;
                const incomingBefore = connections.filter((item) => item.toNodeId === target.id);
                connections = assetConnections(target.id, matchedAssetIds, matchedVoices.map((voice) => voice.id), connections, graph);
                const prompt = boundVideoPrompt(plan, matchedVoices, target, graph, connections, produceIncludesBlockingPrompt(state));
                const newConnections = connections.filter((item) => item.toNodeId === target.id);
                const effectiveWidth = existing?.width || videoSpec.width;
                const slotLeft = position.x - effectiveWidth / 2;
                const layoutChanged = existing
                    ? existing.title !== group.title || existing.metadata?.prompt !== prompt || existing.metadata?.seconds !== seconds || existing.metadata?.size !== videoRatio || (deps.videoModel && existing.metadata?.model !== deps.videoModel)
                    : false;
                const connectionsChanged = existing
                    ? incomingBefore.length !== newConnections.length || incomingBefore.some((item) => !newConnections.some((next) => next.fromNodeId === item.fromNodeId))
                    : false;
                // 重铺时若旧节点已有成片，先复制一份存档到新节点左侧（连同旧视频提示词与上游连线）；无视频不复制。
                // 幂等：同一源节点 + 同一份旧视频内容已存过档就不重复复制（不能用 prompt 比对，改写后 prompt 会变）。
                const willRewrite = Boolean(existing) && (layoutChanged || connectionsChanged);
                if (existing && willRewrite && mediaReady(existing) && !reviewing) {
                    const archivedContent = String(existing.metadata?.content || existing.metadata?.storageKey || "");
                    const alreadyArchived = nodes.some((node) => node.metadata?.produceArchivedVideoOf === existing.id && node.metadata?.produceArchivedVideoContent === archivedContent);
                    if (!alreadyArchived) {
                        const occupied = collectCanvasOccupied(nodes);
                        const { archive, archiveConnections } = cloneVideoArchive(existing, slotLeft - GAP - effectiveWidth, occupied, incomingBefore);
                        nodes = [...nodes, archive];
                        connections = [...connections, ...archiveConnections];
                        archivedCount += 1;
                    }
                }
                if (existing) {
                    usedPrevious.add(existing.id);
                    // 局部勾选段：只更新提示词与连线，**不清除已生成的视频**（方案二）。
                    // 全量重铺：layoutChanged 时按原逻辑清空视频待重新生成，旧成片已由左侧存档保留。
                    const clearVideo = layoutChanged && !partialMode && !reviewing;
                    nodes = nodes.map((node) =>
                        node.id === existing.id
                            ? {
                                  ...node,
                                  title: group.title,
                                  position: { x: position.x - reuseWidth / 2, y: position.y - reuseHeight / 2 },
                                  metadata: {
                                      ...node.metadata,
                                      prompt,
                                      composerContent: prompt,
                                      promptSyncAt: Date.now(),
                                      seconds,
                                      size: videoRatio,
                                      styleTemplateId: styleTemplateId || undefined,
                                      ...(deps.videoModel ? { model: deps.videoModel } : {}),
                                      ...(clearVideo
                                          ? {
                                                content: "",
                                                storageKey: undefined,
                                                thumbnailContent: "",
                                                thumbnailStorageKey: undefined,
                                                status: "idle" as const,
                                                errorDetails: undefined,
                                            }
                                          : {}),
                                  },
                              }
                            : node,
                    );
                    videoNodeIds.push(existing.id);
                    if (reviewing) nodes = nodes.map((node) => (node.id === existing.id ? seedProduceAssetImageStack(node) : node));
                } else {
                    const created = {
                        ...target,
                        title: group.title,
                        metadata: { ...target.metadata, prompt, composerContent: prompt, promptSyncAt: Date.now(), seconds, size: videoRatio, styleTemplateId: styleTemplateId || undefined, ...(deps.videoModel ? { model: deps.videoModel } : {}) },
                    };
                    // target 已经进过 nodes，这里只换成带提示词的那份，避免同一 id 留下空节点。
                    nodes = nodes.map((node) => (node.id === created.id ? created : node));
                    videoNodeIds.push(created.id);
                }
            }
            const leftoverIds = previousIds.filter((id) => !usedPrevious.has(id));
            const dropIds = reviewing ? leftoverIds.filter((id) => !mediaReady(nodeById(nodes, id))) : leftoverIds;
            // 被挤掉的旧视频节点若已有成片，同样存档到左侧后再移除，避免直接丢失。
            for (const id of dropIds) {
                const old = nodeById(nodes, id);
                if (!old || !mediaReady(old)) continue;
                const archivedContent = String(old.metadata?.content || old.metadata?.storageKey || "");
                const alreadyArchived = nodes.some((node) => node.metadata?.produceArchivedVideoOf === old.id && node.metadata?.produceArchivedVideoContent === archivedContent);
                if (alreadyArchived) continue;
                const occupied = collectCanvasOccupied(nodes);
                const { archive, archiveConnections } = cloneVideoArchive(old, old.position.x - GAP - (old.width || videoSpec.width), occupied, connections);
                nodes = [...nodes, archive];
                connections = [...connections, ...archiveConnections];
                archivedCount += 1;
            }
            const cleaned = dropNodes(dropIds, nodes, connections);
            nodes = cleaned.nodes;
            connections = cleaned.connections;
            // 所有镜头均能解析后一次落图，避免中途缺图留下半条链路。
            deps.commitGraph(nodes, connections);
            deps.patchWorkflow(nodeId, {
                stage: "videos_planned",
                videoNodeIds,
                videoLayoutKey: produceVideoLayoutKey(groups, videoRatio),
                error: "",
                statusText: (() => {
                    const base = `已铺好 ${groups.length} 段视频链路（${shots.length} 镜）`;
                    const archiveHint = archivedCount ? `，已将 ${archivedCount} 个旧成片连同提示词与连线存档到左侧` : "";
                    const keepHint = reviewing ? "，原视频留在节点叠压里" : "";
                    return `${base}${archiveHint}${keepHint}。请检查提示词与时长，确认后再生成视频。`;
                })(),
            });
            return;
        }

        if (action === "generateSelectedVideos") {
            if (!state.assetsConfirmed) {
                fail("请先确认资产图。");
                return;
            }
            const shots = state.shots || [];
            if (!shots.length) {
                fail("还没有分镜。");
                return;
            }
            const missingBlocking = produceIncludesBlockingPrompt(state) ? produceShotsMissingBlocking(shots) : [];
            if (missingBlocking.length) {
                fail(`第${missingBlocking.join("、")}镜没有人物站位。请重新点「写分镜」，再铺视频链路。`);
                return;
            }
            if (!deps.ensureReady("video")) return;
            const groups = groupProduceShotsForVideo(state);
            const selectedKeys = state.selectedVideoGroupKeys || [];
            if (!selectedKeys.length) {
                fail("请先勾选要重新生成的视频段。");
                return;
            }
            const selectedSet = new Set(selectedKeys);
            const plannedIds = state.videoNodeIds || [];
            const targets = groups
                .map((group, index) => ({ group, index, id: plannedIds[index] }))
                .filter(({ group, id }) => Boolean(id) && selectedSet.has(produceVideoGroupKey(group)));
            if (!targets.length) {
                fail("勾选的段还没有铺出视频链路，请先点「6 铺视频链路」。");
                return;
            }
            deps.patchWorkflow(nodeId, { stage: "generating_videos", error: "", statusText: `正在重新生成勾选的 ${targets.length} 段视频…` });
            for (const { group, index, id } of targets) {
                if (paused(deps)) {
                    markPaused(deps, nodeId, "generating_videos", `已暂停重出勾选段，可再次点击继续。`);
                    return;
                }
                const existing = nodeById(deps.getNodes(), id);
                if (!existing || existing.type !== CanvasNodeType.Video) throw new Error("视频节点已被移除，请重新铺视频链路。");
                const prompt = String(existing.metadata?.composerContent || existing.metadata?.prompt || "").trim();
                if (!prompt) throw new Error("勾选段缺少视频提示词，请先重新铺视频链路。");
                if (deps.videoModel && existing.metadata?.model !== deps.videoModel) {
                    const stamped = deps.getNodes().map((node) => (node.id === id ? { ...node, metadata: { ...node.metadata, model: deps.videoModel } } : node));
                    deps.commitGraph(stamped, deps.getConnections());
                }
                deps.setActiveNode?.(id);
                deps.patchWorkflow(nodeId, { statusText: `正在重新生成勾选段 ${index + 1}/${groups.length}：${group.title}` });
                await deps.generateNode(id, "video", prompt);
                if (paused(deps)) {
                    markPaused(deps, nodeId, "generating_videos", `已暂停重出勾选段，可再次点击继续。`);
                    return;
                }
                const done = await waitSettled(deps.getNodes, id);
                if (!mediaReady(done)) {
                    fail(`镜头「${group.title}」生成失败。`);
                    return;
                }
            }
            deps.patchWorkflow(nodeId, {
                stage: "videos_ready",
                videoNodeIds: plannedIds,
                error: "",
                statusText: `已重新生成勾选的 ${targets.length} 段视频，其余段保持不变。`,
            });
            return;
        }

        if (action === "generateVideos") {
            if (!state.assetsConfirmed) {
                fail("请先确认资产图。");
                return;
            }
            const shots = state.shots || [];
            if (!shots.length) {
                fail("还没有分镜。");
                return;
            }
            const missingBlocking = produceIncludesBlockingPrompt(state) ? produceShotsMissingBlocking(shots) : [];
            if (missingBlocking.length) {
                fail(`第${missingBlocking.join("、")}镜没有人物站位。请重新点「写分镜」，再铺视频链路。`);
                return;
            }
            if (!deps.ensureReady("video")) return;
            const groups = groupProduceShotsForVideo(state);
            const plannedIds = state.videoNodeIds || [];
            const plannedNodes = plannedIds.map((id) => nodeById(deps.getNodes(), id));
            const hasPlanned = plannedIds.length > 0 && plannedNodes.every((node) => Boolean(node && node.type === CanvasNodeType.Video));
            if (!hasPlanned) {
                fail("请先点「铺视频链路」，检查合并后的提示词与时长后再生成视频。");
                return;
            }
            const expectedPrompt = (index: number, video: CanvasNodeData) => boundVideoPrompt(
                planShotAssets(groups[index].shots, state.assets || [], state.assetNodeIds || []),
                planProduceGroupVoices(groups[index].shots, state.assets || [], collectCanvasProduceVoices(deps.getNodes(), inputs.audios)),
                video,
                deps.getNodes(),
                deps.getConnections(),
                produceIncludesBlockingPrompt(state),
            );
            const videoRatio = normalizeProduceVideoRatio(state.videoRatio);
            const legacyLayout = state.videoLayoutKey === produceVideoLayoutSignature(groups);
            const layoutMatches =
                (state.videoLayoutKey === produceVideoLayoutKey(groups, videoRatio) || legacyLayout) &&
                plannedNodes.length === groups.length &&
                plannedNodes.every((node, index) => {
                    const seconds = deps.clampVideoSeconds ? deps.clampVideoSeconds(groups[index].seconds) : groups[index].seconds;
                    return (
                        node &&
                        node.metadata?.seconds === seconds &&
                        (legacyLayout || node.metadata?.size === videoRatio) &&
                        node.metadata?.composerContent === expectedPrompt(index, node)
                    );
                });
            if (!layoutMatches) {
                fail("视频合镜设置或提示词已变化，请先重新点「铺视频链路」核对后再生成视频。");
                return;
            }
            deps.patchWorkflow(nodeId, { stage: "generating_videos", error: "", statusText: "正在用默认视频模型出片…" });
            const resumeVideos = state.stage === "generating_videos";
            const videoNodeIds: string[] = [];
            // 保留完整的已铺节点列表，暂停后仍可继续校验后续镜头。
            for (let index = 0; index < groups.length; index += 1) {
                if (paused(deps)) {
                    markPaused(deps, nodeId, "generating_videos", `已暂停出视频。已完成 ${videoNodeIds.filter((id) => mediaReady(nodeById(deps.getNodes(), id))).length}/${groups.length}，可再次点击「确认并生成视频」继续。`);
                    return;
                }
                const group = groups[index];
                const existingId = state.videoNodeIds?.[index];
                const existing = nodeById(deps.getNodes(), existingId);
                if (!existing || existing.type !== CanvasNodeType.Video) throw new Error("视频节点已被移除，请重新铺视频链路。");
                const videoId = existing.id;
                const prompt = expectedPrompt(index, existing);
                if (prompt !== existing.metadata?.composerContent) throw new Error("资产连线或提示词已变化，请重新铺视频链路。");
                if (deps.videoModel && existing.metadata?.model !== deps.videoModel) {
                    const stamped = deps.getNodes().map((node) => (node.id === videoId ? { ...node, metadata: { ...node.metadata, model: deps.videoModel } } : node));
                    deps.commitGraph(stamped, deps.getConnections());
                }
                videoNodeIds.push(videoId);
                if (resumeVideos && mediaReady(nodeById(deps.getNodes(), videoId))) continue;
                deps.setActiveNode?.(videoId);
                deps.patchWorkflow(nodeId, { statusText: `正在生成视频 ${index + 1}/${groups.length}：${group.title}` });
                await deps.generateNode(videoId, "video", prompt);
                if (paused(deps)) {
                    markPaused(deps, nodeId, "generating_videos", `已暂停出视频。已完成 ${videoNodeIds.filter((id) => mediaReady(nodeById(deps.getNodes(), id))).length}/${groups.length}，可再次点击「确认并生成视频」继续。`);
                    return;
                }
                const done = await waitSettled(deps.getNodes, videoId);
                if (!mediaReady(done)) {
                    fail(`镜头「${group.title}」生成失败。`);
                    return;
                }
            }
            deps.patchWorkflow(nodeId, {
                stage: "videos_ready",
                videoNodeIds,
                error: "",
                statusText: "分段视频已出，可以创建视频合并。",
            });
            return;
        }

        if (action === "analyzeReview") {
            const shots = state.shots || [];
            const videos = produceReviewVideoRows(state);
            if (!shots.length || !videos.length || !state.videoNodeIds?.length) {
                fail("请先出完分段视频，再写审片意见。");
                return;
            }
            if (!produceReviewNotesFilled(state.reviewNotes)) {
                fail("请先写下要改的视频段问题，或整体意见。");
                return;
            }
            if (!deps.ensureReady("text")) return;
            deps.patchWorkflow(nodeId, { error: "", statusText: "正在按审片意见整理分层改动清单…" });
            const scriptNode = nodeById(deps.getNodes(), state.scriptNodeId);
            const reply = (
                await deps.askText(
                    nodeId,
                    buildProduceReviewMessages({
                        script: produceWorkflowScript(state, scriptNode),
                        assets: state.assets || [],
                        videos,
                        notes: state.reviewNotes || {},
                        includeBlocking: produceIncludesBlockingPrompt(state),
                    }),
                    undefined,
                    deps.signal,
                )
            ).trim();
            if (paused(deps)) {
                markPaused(deps, nodeId, state.stage || "videos_ready", "已暂停整理审片清单。可再次点击「整理改动清单」继续。");
                return;
            }
            const plan = parseProduceReviewPlan(reply, state, scriptNode);
            if ("error" in plan) {
                fail(plan.error);
                return;
            }
            deps.patchWorkflow(nodeId, {
                reviewPlan: plan,
                error: "",
                statusText: `${plan.summary} 请核对改动清单后点「确认并执行改动」。`,
            });
            return;
        }

        if (action === "applyReview") {
            const plan = state.reviewPlan;
            if (!plan || plan.status === "applied") {
                fail("还没有待执行的审片改动清单。请先整理改动清单。");
                return;
            }
            if (plan.status === "awaiting_assets") {
                fail("审片改动还在等资产确认。请先检查资产图，再点「资产已确认」。");
                return;
            }
            if (plan.scriptText) {
                deps.patchWorkflow(nodeId, { scriptText: plan.scriptText, episodes: [], episodeSource: "", videoLayoutKey: "" });
                const scriptNode = nodeById(deps.getNodes(), state.episodeNodeId);
                if (scriptNode?.type === CanvasNodeType.Text) {
                    const written = upsertTextNode({
                        existingId: state.episodeNodeId,
                        title: scriptNode.title || "出片剧本",
                        content: plan.scriptText,
                        anchor: nodeById(deps.getNodes(), state.scriptNodeId) || workflow,
                        nodes: deps.getNodes(),
                        connections: deps.getConnections(),
                        linkFromIds: state.scriptNodeId ? [state.scriptNodeId] : [],
                        textModel: deps.textModel,
                    });
                    deps.commitGraph(written.nodes, written.connections);
                }
                const split = await ensureProduceEpisodes({ nodeId, script: plan.scriptText, scriptNodeId: state.scriptNodeId, deps, paused });
                if (split === null) {
                    if (paused(deps)) markPaused(deps, nodeId, state.stage || "videos_ready", "已暂停拆集。可再次点击「确认并执行改动」继续。");
                    return;
                }
            }
            if (plan.needsAssetConfirm) {
                const assets = plan.assets?.length ? plan.assets : state.assets || [];
                const regenAssetTitles = resolveReviewRegenAssetTitles(plan, state);
                if (state.assetPlanNodeId) {
                    const written = upsertTextNode({
                        existingId: state.assetPlanNodeId,
                        title: "出片资产提示词",
                        content: formatProduceAssetPlan(assets),
                        anchor: nodeById(deps.getNodes(), state.scriptNodeId) || workflow,
                        nodes: deps.getNodes(),
                        connections: deps.getConnections(),
                        linkFromIds: state.scriptNodeId ? [state.scriptNodeId] : [],
                        textModel: deps.textModel,
                    });
                    deps.commitGraph(written.nodes, written.connections);
                }
                deps.patchWorkflow(nodeId, {
                    assets,
                    assetsConfirmed: false,
                    reviewPlan: { ...plan, regenAssetTitles, status: "awaiting_assets" },
                    stage: "assets_ready",
                    error: "",
                    statusText: "审片改动涉及资产、场景或剧情。正在重新生成相关资产图，原图会留在节点叠压里。完成后请点「资产已确认」。",
                });
                await runProduceWorkflowAction(nodeId, "generateAssets", deps);
                return;
            }
            await finishProduceReviewVideos(nodeId, deps, fail);
            return;
        }

        if (action === "merge") {
            const videoNodes = (state.videoNodeIds || []).map((id) => nodeById(deps.getNodes(), id)).filter((node): node is CanvasNodeData => Boolean(node && mediaReady(node)));
            if (!videoNodes.length) {
                fail("还没有可合并的视频。");
                return;
            }
            const existing = nodeById(deps.getNodes(), state.mergeNodeId);
            if (existing && existing.type === CanvasNodeType.VideoMerge) {
                deps.patchWorkflow(nodeId, { stage: "merged", error: "", statusText: "视频合并节点已在画布上。" });
                return;
            }
            const clips: CanvasVideoMergeClip[] = videoNodes.map((node) => videoMergeClipFromNode(node)).filter((clip): clip is CanvasVideoMergeClip => Boolean(clip));
            const mergeSpec = NODE_DEFAULT_SIZE[CanvasNodeType.VideoMerge];
            const [slot] = placeRight(videoNodes[videoNodes.length - 1], [mergeSpec], deps.getNodes());
            const mergeNode = {
                ...createCanvasNode(CanvasNodeType.VideoMerge, slot, { status: "idle", videoMergeClips: clips }),
                title: `出片合并 · ${videoNodes.length} 段`,
            };
            const nodes = [...deps.getNodes(), mergeNode];
            let connections = deps.getConnections();
            for (const video of videoNodes) connections = connect(video.id, mergeNode.id, nodes, connections);
            deps.commitGraph(nodes, connections);
            deps.patchWorkflow(nodeId, {
                stage: "merged",
                mergeNodeId: mergeNode.id,
                error: "",
                statusText: "已创建视频合并节点。可在合并节点里导出或渲染。",
            });
        }
    } catch (error) {
        if (paused(deps)) {
            markPaused(deps, nodeId, readProduceWorkflow(deps.getNodes().find((node) => node.id === nodeId)?.metadata).stage || "idle", "已暂停。可再次点击当前步骤继续。");
            return;
        }
        fail(error instanceof Error ? error.message : "出片工作流执行失败");
    }
}

function assetKey(value: string) {
    return produceAssetMatchKey(value);
}

/** 场景标题里的内外/时间/天气修饰词，不算地点主体。 */
const PRODUCE_SCENE_MODIFIER = /^(?:内|外|内外|室内|室外|内景|外景|白天|白昼|日间|日里|夜里|夜晚|晚间|深夜|半夜|午夜|子夜|凌晨|拂晓|破晓|黎明|清晨|早晨|早上|上午|中午|正午|午后|下午|傍晚|黄昏|日落|日出|夜色|雨夜|雨天|雪夜|雪天|晴天|阴天|日景|夜景|夜|日|晨|昏)(?:光线|光|时分|时刻|照明)?$/;

/** 剧本场次编号前缀：「场次 28-29」「第3场」「3 」等，不算地点。 */
const PRODUCE_SCENE_EPISODE_PREFIX = /^(?:第?\s*\d+(?:\s*[-—~至]\s*\d+)?\s*场(?:次)?|场次\s*\d+(?:\s*[-—~至]\s*\d+)?|\d+\s*)\s*/;

/** 从场景资产标题提取地点词，供逐镜正文识别（「内·老宅正厅·夜」→「老宅正厅」「老宅」「正厅」）。 */
function produceScenePlaceTerms(title: string) {
    const cleaned = String(title || "")
        .normalize("NFKC")
        .trim()
        .replace(PRODUCE_SCENE_EPISODE_PREFIX, "");
    const parts = cleaned
        .split(/[·・./|｜\-—\s,，、]+/)
        .map((item) => item.trim())
        .filter(Boolean);
    const terms = new Set<string>();
    const add = (word: string) => {
        const flat = word.replace(/[\s「」【】“”]/g, "");
        if (flat.length >= 2 && !PRODUCE_SCENE_MODIFIER.test(flat)) terms.add(flat);
    };
    for (const place of parts.filter((item) => !PRODUCE_SCENE_MODIFIER.test(item))) {
        add(place);
        // 「老宅正厅」「现代地下室」「仓库内外」同时允许分镜只写「老宅」「地下室」「仓库」，
        // 避免剧本场次标题写得具体、分镜 blocking 写得概括就匹配不到导致场景图丢失。
        if (place.length >= 3) {
            add(place.slice(0, 2));
            add(place.slice(-2));
            if (place.length >= 5) add(place.slice(-3));
        }
    }
    return [...terms];
}

type PoolAsset = ProduceWorkflowAsset & { id: string; key: string };

/** 为本镜挑出标题/正文/站位里出现的最贴切场景资产（最多一个）。 */
function matchProduceSceneForShot(shot: ProduceWorkflowShot, scenes: PoolAsset[]) {
    if (!scenes.length) return undefined;
    const flatText = `${shot.title}\n${shot.prompt}\n${shot.blocking || ""}`.normalize("NFKC").replace(/[\s「」【】“”]/g, "");
    let best: { item: PoolAsset; score: number } | undefined;
    for (const item of scenes) {
        const fullKey = item.key.replace(/[\s「」【】“”]/g, "");
        let score = fullKey.length >= 2 && flatText.includes(fullKey) ? fullKey.length * 2 : 0;
        for (const term of produceScenePlaceTerms(item.title)) {
            const flat = term.replace(/[\s「」【】“”]/g, "");
            if (flat.length >= 2 && flatText.includes(flat)) score = Math.max(score, flat.length);
        }
        if (score > 0 && (!best || score > best.score)) best = { item, score };
    }
    return best?.item;
}

/** 同一份逐镜匹配同时用于连线和正文。没有清单时从本镜文字找，不能跳过整镜。 */
export function planShotAssets(shots: ProduceWorkflowShot[], assets: ProduceWorkflowAsset[], ids: string[]) {
    const pool = assets.map((asset, i) => ({ ...asset, id: ids[i], key: assetKey(asset.title) }));
    const scenes = pool.filter((item) => item.role === "scene");
    const plan = shots.map((shot) => {
        const matches = new Set<typeof pool[number]>();
        for (const name of shot.assetTitles || []) {
            const key = assetKey(name);
            if (!key) continue;
            // 兼容旧分镜把场景写成「内·老宅正厅·夜」：先按原名精确匹配，
            // 再按干净地点名归一后匹配，避免与已规整的资产名对不上而抛错中断铺视频。
            const cleanKey = assetKey(normalizeProduceSceneTitle(name));
            const keys = Array.from(new Set([key, cleanKey].filter(Boolean)));
            // 优先干净地点名精确命中，再退回原名；都未命中才走角色别名兜底。
            const exact = (cleanKey ? pool.filter((item) => item.key === cleanKey) : []).length
                ? pool.filter((item) => item.key === cleanKey)
                : pool.filter((item) => item.key === key);
            // 场景名兜底：旧分镜写「内·老宅正厅·夜」，而资产已按处所根聚类成「老宅」，
            // 归一后「老宅正厅」与「老宅」不逐字相等，用处所根再匹配一次。
            const rootKey = produceSceneRoot(normalizeProduceSceneTitle(name));
            const sceneRootMatch = exact.length
                ? []
                : pool.filter((item) => item.role === "scene" && produceSceneRoot(item.title) === rootKey);
            const candidates = exact.length
                ? exact
                : sceneRootMatch.length
                  ? sceneRootMatch
                  : pool.filter((item) => item.role === "character" && keys.some((candidate) => produceAssetMatchKey(produceAssetOwnerKey(item.key)) === produceAssetMatchKey(produceAssetOwnerKey(candidate))));
            if (candidates.length !== 1) throw new Error(`第${shot.no}镜资产「${name}」未唯一匹配，请核对已确认的资产名称。`);
            matches.add(candidates[0]);
        }
        if (!matches.size) {
            let text = assetKey(`${shot.title}\n${shot.prompt}`);
            for (const item of [...pool].sort((a, b) => b.key.length - a.key.length)) {
                if (!item.key || !text.includes(item.key)) continue;
                matches.add(item);
                text = text.split(item.key).join("\n");
            }
        }
        // 写分镜时 assetTitles 通常只列角色/道具，场景名即使出现在正文/站位也常写成「内/外·地点·时间」，
        // 与场景资产 title 逐字对不上，导致场景图既不连线也不进「参考资产：」锁定。
        // 这里按场景地点核心词补一次匹配，把本镜场景图一并接进视频链路。
        const scene = matchProduceSceneForShot(shot, scenes);
        if (scene) matches.add(scene);
        return { shot, refs: [...matches] };
    });
    if (plan.every(({ refs }) => !refs.length)) {
        // 兼容旧分镜未写任何资产名的整段，延续原来的全量参考。
        for (const entry of plan) entry.refs = pool;
    }
    return plan;
}

function boundVideoPrompt(plan: ReturnType<typeof planShotAssets>, voices: ProduceWorkflowVoice[], video: CanvasNodeData, nodes: CanvasNodeData[], connections: CanvasConnection[], includeBlocking: boolean) {
    const references = buildNodeMentionReferences(video, nodes, connections);
    const labels = new Map(references.filter((ref) => ref.kind === "image").map((ref) => [ref.nodeId, ref.label]));
    const audioLabels = new Map(references.filter((ref) => ref.kind === "audio").map((ref) => [ref.nodeId, ref.label]));
    const { locks: assetLocks, speakerNames } = collectProduceAssetImageLocks(
        plan.flatMap(({ refs }) => refs),
        labels,
    );
    const merged = buildMergedProducePrompt(plan.map(({ shot, refs }) => {
        const prepared = peelProduceBlockingSpeech(String(shot.blocking || ""), completeProduceShotPrompt(shot.prompt, shot.assetTitles, shot.seconds));
        const rawBody = includeBlocking ? withProduceShotBlocking({ ...shot, blocking: prepared.blocking, prompt: prepared.prompt }) : prepared.prompt;
        // 先规整对白（说话人 `**小静**：“汪姐，…”`），再做资产锁定：
        // 锁定只认引号外的名字并锁 `@图片N`，引号内人物说的话一律不锁。若反过来先锁，
        // 对白还没加引号，`汪姐` 会被误锁，且说话人会写成 `（锁定名字）`。
        const quoted = quoteProduceSpokenLines(rawBody, speakerNames);
        const body = lockProduceCharacterMentions(quoted, assetLocks);
        if (!refs.length) return { ...shot, prompt: body };
        const bindings = refs.map(({ id, title }) => {
            const label = labels.get(id);
            if (!label) throw new Error(`第${shot.no}镜资产「${title}」缺少有效图片或连线，请检查资产图并重新铺视频链路。`);
            return `${label}（${title}）`;
        });
        return { ...shot, prompt: `参考资产：${bindings.join("、")}\n${body}` };
    }));
    // 角色音色统一收敛到最上面的首段「参考音色：」，不再散落在每个镜头的对话里：
    // 有音色音频的角色参考音频音色；没有音频参考的说话角色，把分镜里的年纪与音色文字描述写进来。
    const stripped = stripProduceVoiceDescriptions(merged);
    const voiceLines = buildProduceVoiceReferenceLines({ prompt: merged, voices, audioLabels, assetLocks });
    const body = voiceLines.length ? `参考音色：\n${voiceLines.join("\n")}\n${stripped}` : stripped;
    return withProduceVideoComplianceSuffix(body);
}
