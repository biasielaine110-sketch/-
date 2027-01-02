/**
 * 出片工作流 / HappyWan / 漫剧老李的剧本对话、资产对话、分镜对话：
 * 后续修改若能解析成完整结果，就回写文本节点和内部数据。
 * 出图、重写分镜、铺视频仍由用户再点按钮。
 */
import { nanoid } from "nanoid";

import { DEFAULT_CANVAS_FONT_SIZE, NODE_DEFAULT_SIZE } from "@/constant/canvas";
import { createCanvasNode } from "@/lib/canvas/canvas-node-factory";
import { collectCanvasOccupied, planRightwardChainSlots } from "@/lib/canvas/canvas-free-space";
import { resolveConnectionPairs } from "@/lib/canvas/canvas-node-geometry";
import {
    extractJsonObject,
    formatProduceAssetPlan,
    formatProduceShotPlan,
    parseProduceAssets,
    parseProduceScriptRevision,
    parseProduceShots,
    produceOptimizedScriptBody,
    produceShotsMissingBlocking,
    produceWorkflowScript,
    readProduceWorkflow,
    type CanvasProduceWorkflowState,
    type ProduceWorkflowShot,
} from "@/lib/canvas/produce-workflow";
import {
    formatHappywanSegmentPlan,
    parseHappywanSegments,
    readProduceWorkflowHappywan,
    type CanvasProduceWorkflowHappywanState,
} from "@/lib/canvas/produce-workflow-happywan";
import { readProduceWorkflowLaoli, type CanvasProduceWorkflowLaoliState } from "@/lib/canvas/produce-workflow-laoli";
import {
    formatZhiguaiSegmentPlan,
    parseZhiguaiSegments,
    readProduceWorkflowZhiguai,
    type CanvasProduceWorkflowZhiguaiState,
} from "@/lib/canvas/produce-workflow-zhiguai";
import { CanvasNodeType, type CanvasConnection, type CanvasNodeData } from "@/types/canvas";

const GAP = 96;
const PRODUCE_SHOT_REVISION_LIMIT = 240;

type PlanChatKind = "script" | "assets" | "shots" | "happywan-shots" | "zhiguai-shots";

type PlanChatOwner = {
    workflow: CanvasNodeData;
    kind: PlanChatKind;
};

/**
 * 工作流提交整图时，对话节点可能已经写完、或用户消息已经排进气泡。
 * 提交快照若还停在生成中、或少了这些消息，就留住画布上更新的对话，避免自行修改一直显示排队中。
 */
export function keepLiveChatNodes(snapshot: CanvasNodeData[], live: CanvasNodeData[]) {
    const liveById = new Map(live.map((node) => [node.id, node]));
    return snapshot.map((node) => {
        if (node.type !== CanvasNodeType.Chat) return node;
        const current = liveById.get(node.id);
        if (!current || current.type !== CanvasNodeType.Chat) return node;
        const currentMessages = current.metadata?.messages || [];
        const snapshotMessages = node.metadata?.messages || [];
        const sameMessages =
            currentMessages.length === snapshotMessages.length &&
            currentMessages.every((message, index) => {
                const other = snapshotMessages[index];
                return message.id === other?.id && message.text === other.text && Boolean(message.queued) === Boolean(other.queued) && message.role === other.role;
            });
        if (sameMessages && current.metadata?.status === node.metadata?.status) return node;
        if (currentMessages.length < snapshotMessages.length) return node;
        return {
            ...node,
            metadata: {
                ...node.metadata,
                messages: currentMessages,
                status: current.metadata?.status,
                errorDetails: current.metadata?.errorDetails,
            },
        };
    });
}

export function produceChatOwnerBusy(
    chatNodeId: string,
    nodes: CanvasNodeData[],
    produceBusy: ReadonlySet<string>,
    happywanBusy: ReadonlySet<string>,
    laoliBusy: ReadonlySet<string> = new Set(),
    zhiguaiBusy: ReadonlySet<string> = new Set(),
) {
    const owner = findPlanChatOwner(chatNodeId, nodes);
    if (!owner) return false;
    if (owner.workflow.type === CanvasNodeType.ProduceWorkflowHappywan) return happywanBusy.has(owner.workflow.id);
    if (owner.workflow.type === CanvasNodeType.ProduceWorkflowLaoli) return laoliBusy.has(owner.workflow.id);
    if (owner.workflow.type === CanvasNodeType.ProduceWorkflowZhiguai) return zhiguaiBusy.has(owner.workflow.id);
    return produceBusy.has(owner.workflow.id);
}

export function produceChatRevisionHint(chatNodeId: string, nodes: CanvasNodeData[]) {
    const owner = findPlanChatOwner(chatNodeId, nodes);
    if (!owner) return "";
    if (owner.kind === "script") {
        const state = readOwnerState(owner.workflow);
        const chat = nodes.find((node) => node.id === state.scriptNodeId);
        const script = produceWorkflowScript(state, chat);
        return [
            "你正在按用户要求修改这一步的剧本。只输出修改后的完整可拍摄分场剧本，不要解释，不要只输出改动的一场。",
            "场景标题用「内/外 · 地点 · 时间」。对白写「角色：台词」。动作必须看得见、拍得出来。",
            script ? `当前完整剧本：\n${script}` : "",
        ]
            .filter(Boolean)
            .join("\n");
    }
    if (owner.kind === "assets") {
        const state = readOwnerState(owner.workflow);
        return [
            "你正在修改这一步的资产提示词。只输出完整 JSON，不要解释。",
            '格式：{"assets":[{"role":"character|scene|prop","title":"资产名","prompt":"生图提示词","size":"9:16或16:9"}]}',
            "必须输出修改后的全部资产，不要只输出改动的一条。",
            "角色要覆盖剧本里所有会露脸、开口或有动作的人物，除主角和关键人物外，有名字、有台词、有互动、反复出场或推动情节的重要配角也要各出一条，不要只保留关键角色；每个角色只出一条，不同角色分开写。",
            "剧本里实际发生的主要处所要各出一条场景（role 为 scene，标题只用干净地点名如「现代地下室」「仓库」，不要加「内·」「外·」前缀、不要带任何时间段或天气词如「日」「夜」「白天」「深夜」「日间」「雨夜」「黄昏」，也不要带「场次 28-29」「第3场」这类场次编号，size 用 16:9、2x2 四拼）；同一处所的不同区域/角落（正厅、卧室、走廊、门口、院子等）全部合在一条里，不要每个区域各出一条，只列主要处所、宁少勿多，也不要漏掉主要处所。",
            state.assets?.length ? `当前完整资产：\n${JSON.stringify({ assets: state.assets })}` : "",
        ]
            .filter(Boolean)
            .join("\n");
    }
    if (owner.kind === "shots") {
        const state = readProduceWorkflow(owner.workflow.metadata);
        return [
            "你正在修改这一步的分镜。只输出完整 JSON，不要解释。",
            '格式：{"shots":[{"no":1,"title":"镜头1","prompt":"视频提示词","blocking":"人物站位描述","seconds":"5","assetTitles":["资产名"],"episode":1}]}',
            "必须输出修改后的全部镜头，不要只输出改动的一镜，更不要只输出其中一集或两集。拆成几集就要把全部集数的镜头都写全。每镜都要有人物站位 blocking。多集时每镜保留 episode。",
            "每镜 prompt 必须保留「场景：」一行，从已确认资产的场景名里原样挑一个干净地点名（如「现代地下室」「仓库」），不要自行加「内·」「外·」前缀、不要带任何时间段或天气词（如「日」「夜」「白天」「深夜」「黄昏」）、也不要带场次编号；每镜 blocking 开头第一句也写明这个干净地点名，让场景图能准确连进视频链路。",
            "每镜若有人开口说话，prompt 里必须保留「角色音色：角色名：年纪与音色描述」一行，逐个写清每个说话角色的年纪与音色（如「胡景元：四十多岁男声，音色低沉温厚，语速偏慢」），多个说话角色用「｜」分隔；没有人说话就不写这行。",
            state.shots?.length ? `当前完整分镜：\n${JSON.stringify({ shots: state.shots })}` : "",
        ]
            .filter(Boolean)
            .join("\n");
    }
    if (owner.kind === "zhiguai-shots") {
        const state = readProduceWorkflowZhiguai(owner.workflow.metadata);
        return [
            "你正在修改这一步的志怪分镜。只输出完整 JSON，不要解释。",
            '格式：{"segments":[{"title":"第1段","seconds":"15","prompt":"志怪视频提示词全文","assetTitles":["资产名"],"episode":1}]}',
            "必须输出修改后的全部分段，不要只输出改动的一段。多集时每段保留 episode。prompt 保持志怪 JAC 格式。",
            state.segments?.length ? `当前完整分段：\n${JSON.stringify({ segments: state.segments })}` : "",
        ]
            .filter(Boolean)
            .join("\n");
    }
    const state = readProduceWorkflowHappywan(owner.workflow.metadata);
    return [
        "你正在修改这一步的 HappyWan 分镜。只输出完整 JSON，不要解释。",
        '格式：{"segments":[{"title":"第1段","seconds":"15","prompt":"HappyWan 提示词全文","assetTitles":["资产名"],"episode":1}]}',
        "必须输出修改后的全部分段，不要只输出改动的一段。多集时每段保留 episode。",
        state.segments?.length ? `当前完整分段：\n${JSON.stringify({ segments: state.segments })}` : "",
    ]
        .filter(Boolean)
        .join("\n");
}

export function applyProduceChatReply(input: {
    chatNodeId: string;
    reply: string;
    nodes: CanvasNodeData[];
    connections: CanvasConnection[];
}): { nodes: CanvasNodeData[]; connections: CanvasConnection[] } | null {
    const owner = findPlanChatOwner(input.chatNodeId, input.nodes);
    if (!owner) return null;
    const reply = String(input.reply || "").trim();
    if (!reply) return null;
    if (owner.kind === "script") return applyScriptReply(owner, reply, input.nodes, input.connections);
    if (owner.kind === "assets") return applyAssetReply(owner, reply, input.nodes, input.connections);
    if (owner.kind === "shots") return applyShotReply(owner, reply, input.nodes, input.connections);
    if (owner.kind === "zhiguai-shots") return applyZhiguaiShotReply(owner, reply, input.nodes, input.connections);
    return applyHappywanShotReply(owner, reply, input.nodes, input.connections);
}

function findPlanChatOwner(chatNodeId: string, nodes: CanvasNodeData[]): PlanChatOwner | null {
    for (const node of nodes) {
        if (node.type === CanvasNodeType.ProduceWorkflow || node.type === CanvasNodeType.ProduceWorkflowFull || node.type === CanvasNodeType.ProduceWorkflowCaptain || node.type === CanvasNodeType.ProduceWorkflowOldx3d) {
            const state = readProduceWorkflow(node.metadata);
            if (state.scriptNodeId === chatNodeId) return { workflow: node, kind: "script" };
            if (state.assetChatNodeId === chatNodeId) return { workflow: node, kind: "assets" };
            if (state.shotChatNodeId === chatNodeId) return { workflow: node, kind: "shots" };
        }
        if (node.type === CanvasNodeType.ProduceWorkflowHappywan) {
            const state = readProduceWorkflowHappywan(node.metadata);
            if (state.scriptNodeId === chatNodeId) return { workflow: node, kind: "script" };
            if (state.assetChatNodeId === chatNodeId) return { workflow: node, kind: "assets" };
            if (state.shotChatNodeId === chatNodeId) return { workflow: node, kind: "happywan-shots" };
        }
        if (node.type === CanvasNodeType.ProduceWorkflowLaoli) {
            const state = readProduceWorkflowLaoli(node.metadata);
            if (state.scriptNodeId === chatNodeId) return { workflow: node, kind: "script" };
        }
        if (node.type === CanvasNodeType.ProduceWorkflowZhiguai) {
            const state = readProduceWorkflowZhiguai(node.metadata);
            if (state.scriptNodeId === chatNodeId) return { workflow: node, kind: "script" };
            if (state.assetChatNodeId === chatNodeId) return { workflow: node, kind: "assets" };
            if (state.shotChatNodeId === chatNodeId) return { workflow: node, kind: "zhiguai-shots" };
        }
    }
    return null;
}

function readOwnerState(node: CanvasNodeData) {
    if (node.type === CanvasNodeType.ProduceWorkflowHappywan) return readProduceWorkflowHappywan(node.metadata);
    if (node.type === CanvasNodeType.ProduceWorkflowLaoli) return readProduceWorkflowLaoli(node.metadata);
    if (node.type === CanvasNodeType.ProduceWorkflowZhiguai) return readProduceWorkflowZhiguai(node.metadata);
    return readProduceWorkflow(node.metadata);
}

function previousAssistantScript(chat: CanvasNodeData | undefined) {
    const messages = chat?.metadata?.messages || [];
    let skippedLatest = false;
    for (let index = messages.length - 1; index >= 0; index -= 1) {
        const message = messages[index];
        if (message.role !== "assistant" || !String(message.text || "").trim()) continue;
        if (!skippedLatest) {
            skippedLatest = true;
            continue;
        }
        return produceOptimizedScriptBody(String(message.text));
    }
    return "";
}

function applyScriptReply(owner: PlanChatOwner, reply: string, nodes: CanvasNodeData[], connections: CanvasConnection[]) {
    const state = readOwnerState(owner.workflow);
    const chat = nodes.find((node) => node.id === state.scriptNodeId);
    const previous = String(state.scriptText || "").trim() || previousAssistantScript(chat);
    const script = parseProduceScriptRevision(reply, previous);
    if (!script) {
        return patchOwner(owner.workflow, nodes, connections, {
            ...(previous ? { scriptText: previous } : {}),
            statusText: "这次修改没有给出完整剧本，内部数据没有改。",
        });
    }
    const changed = script !== previous;
    let nextNodes = nodes;
    let nextConnections = connections;
    // 剧本改完后把新正文同步到对话右侧的文本节点，而不只是存进工作流内部数据。
    // 右侧已有文本节点时原地更新（保留其标题），不凭空另起一个，避免「数据变了、右侧还显示旧内容」。
    if (changed && chat) {
        const written = writePlanText({
            existingId: state.episodeNodeId,
            title: "出片剧本",
            content: script,
            anchor: chat,
            nodes: nextNodes,
            connections: nextConnections,
            linkFromIds: [state.scriptNodeId].filter((id): id is string => Boolean(id)),
            textModel: state.textModel,
            preserveTitle: true,
            reuseRightward: true,
            onlyReuseExisting: true,
        });
        nextNodes = written.nodes;
        nextConnections = written.connections;
    }
    return patchOwner(owner.workflow, nextNodes, nextConnections, {
        stage: "script_ready",
        scriptText: script,
        error: "",
        ...(changed
            ? {
                  assetsConfirmed: false,
                  episodes: [],
                  episodeSource: "",
                  videoLayoutKey: "",
              }
            : {}),
        statusText: changed ? "已按对话更新剧本。资产、分镜和视频没有自动重出，确认后再继续。" : "对话里的剧本和当前内部数据一致。",
    });
}

function applyAssetReply(owner: PlanChatOwner, reply: string, nodes: CanvasNodeData[], connections: CanvasConnection[]) {
    const assets = parseProduceAssets(reply);
    if (!assets.length) {
        return patchOwner(owner.workflow, nodes, connections, {
            statusText: "这次修改没有解析出完整资产列表，文本节点和内部数据都没有改。",
        });
    }
    const state = readOwnerState(owner.workflow);
    const chat = nodes.find((node) => node.id === state.assetChatNodeId) || owner.workflow;
    const written = writePlanText({
        existingId: state.assetPlanNodeId,
        title: "出片资产提示词",
        content: formatProduceAssetPlan(assets),
        anchor: chat,
        nodes,
        connections,
        linkFromIds: [state.assetChatNodeId, state.scriptNodeId].filter((id): id is string => Boolean(id)),
        textModel: state.textModel,
    });
    const hasImages = Boolean(state.assetNodeIds?.length);
    return patchOwner(owner.workflow, written.nodes, written.connections, {
        stage: hasImages ? "assets_ready" : "assets_planned",
        assetPlanNodeId: written.nodeId,
        assets,
        assetsConfirmed: false,
        videoLayoutKey: "",
        error: "",
        statusText: `已按对话更新 ${assets.length} 条资产。资产图没有自动重出，确认或重新生图后再继续。`,
    });
}

function applyShotReply(owner: PlanChatOwner, reply: string, nodes: CanvasNodeData[], connections: CanvasConnection[]) {
    const parsed = parseProduceShots(reply, PRODUCE_SHOT_REVISION_LIMIT).map((shot, index) => ({ ...shot, no: index + 1 }));
    if (!parsed.length) {
        return patchOwner(owner.workflow, nodes, connections, {
            statusText: "这次修改没有解析出完整分镜列表，文本节点和内部数据都没有改。",
        });
    }
    const missing = produceShotsMissingBlocking(parsed);
    if (missing.length) {
        return patchOwner(owner.workflow, nodes, connections, {
            statusText: `这次修改的第${missing.join("、")}镜没有人物站位，文本节点和内部数据都没有改。`,
        });
    }
    const state = readProduceWorkflow(owner.workflow.metadata);
    if ((state.episodes?.length || 0) > 1) {
        const covered = new Set(parsed.map((shot) => shot.episode));
        const missingEpisodes = (state.episodes || []).filter((episode) => !covered.has(episode.no));
        if (missingEpisodes.length) {
            return patchOwner(owner.workflow, nodes, connections, {
                statusText: `这次修改只覆盖了部分集，缺少${missingEpisodes.map((episode) => episode.title || `第${episode.no}集`).join("、")}，文本节点和内部数据都没有改。请输出全部 ${state.episodes?.length} 集的分镜。`,
            });
        }
    }
    return writeShotPlan(owner, nodes, connections, parsed);
}

function writeShotPlan(owner: PlanChatOwner, nodes: CanvasNodeData[], connections: CanvasConnection[], shots: ProduceWorkflowShot[]) {
    const state = readProduceWorkflow(owner.workflow.metadata);
    const chat = nodes.find((node) => node.id === state.shotChatNodeId) || owner.workflow;
    const written = writePlanText({
        existingId: state.shotPlanNodeId,
        title: "出片分镜",
        content: formatProduceShotPlan(shots),
        anchor: chat,
        nodes,
        connections,
        linkFromIds: [state.shotChatNodeId, state.scriptNodeId].filter((id): id is string => Boolean(id)),
        textModel: state.textModel,
    });
    return patchOwner(owner.workflow, written.nodes, written.connections, {
        stage: "shots_ready",
        shotPlanNodeId: written.nodeId,
        shots,
        videoLayoutKey: "",
        error: "",
        statusText: `已按对话更新 ${shots.length} 镜。视频链路没有自动重铺，需要时再点「铺视频链路」。`,
    });
}

function applyZhiguaiShotReply(owner: PlanChatOwner, reply: string, nodes: CanvasNodeData[], connections: CanvasConnection[]) {
    const data = extractJsonObject(reply) as { segments?: unknown } | null;
    const segments = Array.isArray(data?.segments) ? parseZhiguaiSegments(reply) : [];
    if (!segments.length) {
        return patchOwner(owner.workflow, nodes, connections, {
            statusText: "这次修改没有解析出完整志怪分段，文本节点和内部数据都没有改。",
        });
    }
    const state = readProduceWorkflowZhiguai(owner.workflow.metadata);
    const chat = nodes.find((node) => node.id === state.shotChatNodeId) || owner.workflow;
    const written = writePlanText({
        existingId: state.shotPlanNodeId,
        title: "志怪分镜",
        content: formatZhiguaiSegmentPlan(segments),
        anchor: chat,
        nodes,
        connections,
        linkFromIds: [state.shotChatNodeId, state.scriptNodeId].filter((id): id is string => Boolean(id)),
        textModel: state.textModel,
    });
    return patchOwner(owner.workflow, written.nodes, written.connections, {
        stage: "shots_ready",
        shotPlanNodeId: written.nodeId,
        segments,
        videoLayoutKey: "",
        error: "",
        statusText: `已按对话更新 ${segments.length} 段志怪分镜。视频链路没有自动重铺，需要时再点「铺视频链路」。`,
    });
}

function applyHappywanShotReply(owner: PlanChatOwner, reply: string, nodes: CanvasNodeData[], connections: CanvasConnection[]) {
    const data = extractJsonObject(reply) as { segments?: unknown } | null;
    const segments = Array.isArray(data?.segments) ? parseHappywanSegments(reply) : [];
    if (!segments.length) {
        return patchOwner(owner.workflow, nodes, connections, {
            statusText: "这次修改没有解析出完整 HappyWan 分段，文本节点和内部数据都没有改。",
        });
    }
    const state = readProduceWorkflowHappywan(owner.workflow.metadata);
    const chat = nodes.find((node) => node.id === state.shotChatNodeId) || owner.workflow;
    const written = writePlanText({
        existingId: state.shotPlanNodeId,
        title: "HappyWan 分镜",
        content: formatHappywanSegmentPlan(segments),
        anchor: chat,
        nodes,
        connections,
        linkFromIds: [state.shotChatNodeId, state.scriptNodeId].filter((id): id is string => Boolean(id)),
        textModel: state.textModel,
    });
    return patchOwner(owner.workflow, written.nodes, written.connections, {
        stage: "shots_ready",
        shotPlanNodeId: written.nodeId,
        segments,
        videoLayoutKey: "",
        error: "",
        statusText: `已按对话更新 ${segments.length} 段 HappyWan 分镜。视频链路没有自动重铺，需要时再点「铺视频链路」。`,
    });
}

function patchOwner(
    workflow: CanvasNodeData,
    nodes: CanvasNodeData[],
    connections: CanvasConnection[],
    patch: Partial<CanvasProduceWorkflowState> & Partial<CanvasProduceWorkflowHappywanState> & Partial<CanvasProduceWorkflowLaoliState> & Partial<CanvasProduceWorkflowZhiguaiState>,
) {
    return {
        nodes: nodes.map((node) => {
            if (node.id !== workflow.id) return node;
            if (node.type === CanvasNodeType.ProduceWorkflowHappywan) {
                return { ...node, metadata: { ...node.metadata, produceWorkflowHappywan: { ...readProduceWorkflowHappywan(node.metadata), ...patch } } };
            }
            if (node.type === CanvasNodeType.ProduceWorkflowLaoli) {
                return { ...node, metadata: { ...node.metadata, produceWorkflowLaoli: { ...readProduceWorkflowLaoli(node.metadata), ...patch } } };
            }
            if (node.type === CanvasNodeType.ProduceWorkflowZhiguai) {
                return { ...node, metadata: { ...node.metadata, produceWorkflowZhiguai: { ...readProduceWorkflowZhiguai(node.metadata), ...patch } } };
            }
            return { ...node, metadata: { ...node.metadata, produceWorkflow: { ...readProduceWorkflow(node.metadata), ...patch } } };
        }),
        connections,
    };
}

function writePlanText(input: {
    existingId?: string;
    title: string;
    content: string;
    anchor: CanvasNodeData;
    nodes: CanvasNodeData[];
    connections: CanvasConnection[];
    linkFromIds: string[];
    textModel?: string;
    preserveTitle?: boolean;
    reuseRightward?: boolean;
    onlyReuseExisting?: boolean;
}) {
    let existing = input.existingId ? input.nodes.find((node) => node.id === input.existingId) : undefined;
    if (existing && existing.type !== CanvasNodeType.Text) existing = undefined;
    // 剧本拆集节点 id 可能失效或未记录：从对话节点右侧找最近的文本节点原地更新，
    // 而不是另起一个新节点，避免「数据变了、右侧那个还在显示旧内容」。
    if (!existing && input.reuseRightward) existing = findRightwardTextNode(input.anchor, input.nodes);
    if (existing && existing.type === CanvasNodeType.Text) {
        const nodes = input.nodes.map((node) =>
            node.id === existing.id
                ? {
                      ...node,
                      title: input.preserveTitle ? node.title : input.title,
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
    // 剧本对话右侧本来就没有文本节点时，不凭空造一个，保持原样。
    if (input.onlyReuseExisting) return { nodeId: "", nodes: input.nodes, connections: input.connections };
    const spec = NODE_DEFAULT_SIZE[CanvasNodeType.Text];
    const [slot] = planRightwardChainSlots({
        source: { position: input.anchor.position, width: input.anchor.width, height: input.anchor.height },
        sizes: [spec],
        occupied: collectCanvasOccupied(input.nodes),
        gap: GAP,
    });
    const created = {
        ...createCanvasNode(CanvasNodeType.Text, slot, {
            content: input.content,
            prompt: input.content,
            composerContent: input.content,
            status: "success",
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

/**
 * 找 anchor 右侧、纵向大致对齐的最近「剧本/分集」文本节点，用于 episodeNodeId 失效时原地更新。
 * 只认剧本/分集标题，避免误把「出片资产提示词」「出片分镜」等其它文本节点覆盖成剧本。
 */
function findRightwardTextNode(anchor: CanvasNodeData, nodes: CanvasNodeData[]): CanvasNodeData | undefined {
    const anchorRight = anchor.position.x + anchor.width;
    const anchorMidY = anchor.position.y + anchor.height / 2;
    let best: CanvasNodeData | undefined;
    let bestScore = Infinity;
    for (const node of nodes) {
        if (node.type !== CanvasNodeType.Text) continue;
        if (!/出片剧本|出片分集|出片分集剧本/.test(node.title || "")) continue;
        if (node.position.x < anchorRight - GAP) continue;
        const dx = node.position.x - anchorRight;
        const dy = Math.abs(node.position.y + node.height / 2 - anchorMidY);
        if (dy > Math.max(node.height, anchor.height) + GAP) continue;
        const score = dx + dy;
        if (score < bestScore) {
            bestScore = score;
            best = node;
        }
    }
    return best;
}

function connect(fromNodeId: string, toNodeId: string, nodes: CanvasNodeData[], connections: CanvasConnection[]) {
    const existing = new Set(connections.map((item) => `${item.fromNodeId}->${item.toNodeId}`));
    const pairs = resolveConnectionPairs(fromNodeId, toNodeId, nodes, "source");
    const additions = pairs.filter((pair) => !existing.has(`${pair.fromNodeId}->${pair.toNodeId}`)).map((pair) => ({ id: nanoid(), ...pair }));
    return additions.length ? [...connections, ...additions] : connections;
}
