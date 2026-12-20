/**
 * 独立出片工作流执行器。
 * 只被「出片工作流」节点调用；生图 / 生视频走传入的 generateNode（现有 handleGenerateNode）。
 */
import { nanoid } from "nanoid";

import { DEFAULT_CANVAS_FONT_SIZE, DEFAULT_CHAT_FONT_SIZE, NODE_DEFAULT_SIZE } from "@/constant/canvas";
import { applyNodeConfigPatch, createCanvasNode } from "@/lib/canvas/canvas-node-factory";
import { collectCanvasOccupied, findFreeColumnX, planRightwardChainSlots } from "@/lib/canvas/canvas-free-space";
import { resolveConnectionPairs } from "@/lib/canvas/canvas-node-geometry";
import { nodeSizeFromRatio } from "@/lib/canvas/canvas-node-size";
import {
    buildProduceAssetMessages,
    buildProduceScriptMessages,
    buildProduceShotMessages,
    collapseProduceAssets,
    collectProduceWorkflowInputs,
    formatProduceAssetPlan,
    formatProduceShotPlan,
    parseProduceAssets,
    parseProduceShots,
    produceAssetOwnerKey,
    readProduceWorkflow,
    textNodeBody,
    type CanvasProduceWorkflowState,
    type ProduceWorkflowAsset,
    type ProduceWorkflowShot,
} from "@/lib/canvas/produce-workflow";
import {
    ensureProduceWorkflowSkillsInstalled,
    missingProduceWorkflowSkills,
    PRODUCE_ASSET_SKILL_IDS,
    PRODUCE_SCRIPT_SKILL_IDS,
    PRODUCE_SHOT_SKILL_IDS,
    produceWorkflowSkillHint,
} from "@/lib/canvas/produce-workflow-skills";
import { videoMergeClipFromNode } from "@/lib/canvas/video-merge";
import type { AiTextMessage } from "@/services/api/image";
import { CanvasNodeType, type CanvasConnection, type CanvasNodeData, type CanvasVideoMergeClip } from "@/types/canvas";

export type ProduceWorkflowAction = "script" | "assets" | "generateAssets" | "confirmAssets" | "shots" | "generateVideos" | "merge";

export type ProduceWorkflowRunDeps = {
    getNodes: () => CanvasNodeData[];
    getConnections: () => CanvasConnection[];
    commitGraph: (nodes: CanvasNodeData[], connections: CanvasConnection[]) => void;
    patchWorkflow: (nodeId: string, patch: Partial<CanvasProduceWorkflowState>) => void;
    generateNode: (nodeId: string, mode: "text" | "image" | "video", prompt: string) => Promise<void>;
    askText: (nodeId: string, messages: AiTextMessage[], onDelta?: (text: string) => void, signal?: AbortSignal) => Promise<string>;
    sendChat: (nodeId: string, text: string) => Promise<string>;
    shouldPause?: () => boolean;
    signal?: AbortSignal;
    setActiveNode?: (nodeId: string) => void;
    ensureReady: (mode: "text" | "image" | "video") => boolean;
    textModel: string;
    imageModel: string;
    textModelLabel: string;
    imageModelLabel: string;
    videoModelLabel: string;
};

const GAP = 96;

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
                          model: node.metadata?.model || input.textModel,
                          imageModel: node.metadata?.imageModel || input.imageModel,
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
        }),
        title: input.title,
    };
    const nodes = [...input.nodes, created];
    let connections = input.connections;
    connections = connect(input.anchor.id, created.id, nodes, connections);
    for (const fromId of input.linkFromIds) connections = connect(fromId, created.id, nodes, connections);
    return { nodeId: created.id, nodes, connections };
}

async function waitSettled(getNodes: () => CanvasNodeData[], nodeId: string) {
    for (let i = 0; i < 40; i += 1) {
        const node = getNodes().find((item) => item.id === nodeId);
        const status = node?.metadata?.status;
        if (status === "success" || status === "error") return node;
        await new Promise((resolve) => setTimeout(resolve, 50));
    }
    return getNodes().find((item) => item.id === nodeId);
}

function mediaReady(node: CanvasNodeData | undefined) {
    return Boolean(node && (node.metadata?.status === "success" || node.metadata?.content || node.metadata?.storageKey) && (node.metadata?.content || node.metadata?.storageKey));
}

function produceAssetNodeSize(asset: ProduceWorkflowAsset) {
    const spec = NODE_DEFAULT_SIZE[CanvasNodeType.Image];
    return nodeSizeFromRatio(asset.size, spec.width, spec.height) || { width: spec.width, height: spec.height };
}

function planProduceAssetGrid(anchor: CanvasNodeData, assets: ProduceWorkflowAsset[], occupied: ReturnType<typeof collectCanvasOccupied>) {
    const roles: Array<ProduceWorkflowAsset["role"]> = ["character", "scene", "prop"];
    const groups = roles.map((role) => assets.map((asset, index) => ({ asset, index })).filter((item) => item.asset.role === role));
    const sizes = assets.map((asset) => produceAssetNodeSize(asset));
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

export async function runProduceWorkflowAction(nodeId: string, action: ProduceWorkflowAction, deps: ProduceWorkflowRunDeps) {
    const workflow = deps.getNodes().find((node) => node.id === nodeId);
    if (!workflow || workflow.type !== CanvasNodeType.ProduceWorkflow) return;
    const state = readProduceWorkflow(workflow.metadata);
    const inputs = collectProduceWorkflowInputs(nodeId, deps.getNodes(), deps.getConnections());
    const brief = (state.brief || "").trim();
    const linkedIds = [...inputs.texts, ...inputs.images, ...inputs.videos].map((item) => item.id);

    const fail = (error: string) => {
        deps.patchWorkflow(nodeId, { stage: "error", error, statusText: "" });
    };

    const requireSkills = (ids: readonly string[]) => {
        ensureProduceWorkflowSkillsInstalled();
        const missing = missingProduceWorkflowSkills(ids);
        if (!missing.length) return true;
        fail(`出片技能未就绪：${missing.join("、")}。请刷新页面后再试。`);
        return false;
    };

    const withSkillHint = (ids: readonly string[], messages: AiTextMessage[]) => {
        const hint = produceWorkflowSkillHint(ids);
        return hint ? [{ role: "system" as const, content: hint }, ...messages] : messages;
    };

    try {
        if (action === "script") {
            if (!brief && !inputs.texts.length && !inputs.images.length && !inputs.videos.length) {
                fail("请先填写创作需求，或把参考材料连进本节点。");
                return;
            }
            if (!deps.ensureReady("text")) return;
            if (!requireSkills(PRODUCE_SCRIPT_SKILL_IDS)) return;
            deps.patchWorkflow(nodeId, { stage: "writing_script", error: "", statusText: "正在用对话节点写剧本，并调用编剧与短剧技能…" });
            const placed = upsertChatNode({
                existingId: state.scriptNodeId,
                title: "出片剧本",
                anchor: workflow,
                nodes: deps.getNodes(),
                connections: deps.getConnections(),
                linkFromIds: linkedIds,
                textModel: deps.textModel,
                imageModel: deps.imageModel,
                skillIds: [...PRODUCE_SCRIPT_SKILL_IDS],
            });
            deps.commitGraph(placed.nodes, placed.connections);
            deps.patchWorkflow(nodeId, { scriptNodeId: placed.nodeId });
            deps.setActiveNode?.(placed.nodeId);

            const prompt = flattenMessages(
                buildProduceScriptMessages({
                    brief,
                    texts: inputs.texts,
                    imageCount: inputs.images.length,
                    videoTitles: inputs.videos.map((item) => item.title),
                    textModelLabel: deps.textModelLabel,
                }),
            );
            const answer = (await deps.sendChat(placed.nodeId, prompt)).trim();
            if (paused(deps)) {
                markPaused(deps, nodeId, "idle", "已暂停写剧本。可再次点击「对话写剧本」继续。");
                return;
            }
            if (!answer) {
                const chat = nodeById(deps.getNodes(), placed.nodeId);
                fail(String(chat?.metadata?.errorDetails || "").trim() || "对话节点没有返回剧本。");
                return;
            }
            deps.patchWorkflow(nodeId, {
                stage: "script_ready",
                scriptNodeId: placed.nodeId,
                error: "",
                statusText: "剧本已写在对话节点里。确认后再整理资产。",
                assetsConfirmed: false,
            });
            return;
        }

        if (action === "assets") {
            const script = textNodeBody(nodeById(deps.getNodes(), state.scriptNodeId));
            if (!script) {
                fail("还没有剧本。请先写剧本。");
                return;
            }
            if (!deps.ensureReady("text")) return;
            if (!requireSkills(PRODUCE_ASSET_SKILL_IDS)) return;
            deps.patchWorkflow(nodeId, { stage: "planning_assets", error: "", statusText: "正在整理资产提示词，并调用短剧写作技能…" });
            const placed = upsertTextNode({
                existingId: state.assetPlanNodeId,
                title: "出片资产提示词",
                content: "",
                anchor: nodeById(deps.getNodes(), state.scriptNodeId) || workflow,
                nodes: deps.getNodes(),
                connections: deps.getConnections(),
                linkFromIds: state.scriptNodeId ? [state.scriptNodeId] : [],
            });
            deps.commitGraph(placed.nodes, placed.connections);
            deps.setActiveNode?.(placed.nodeId);
            const answer = (await deps.askText(
                placed.nodeId,
                withSkillHint(PRODUCE_ASSET_SKILL_IDS, buildProduceAssetMessages({ brief, script, imageModelLabel: deps.imageModelLabel })),
                (streamed) => {
                    const nodes = deps.getNodes().map((node) =>
                        node.id === placed.nodeId ? { ...node, metadata: { ...node.metadata, content: streamed, status: "loading" as const } } : node,
                    );
                    deps.commitGraph(nodes, deps.getConnections());
                },
                deps.signal,
            )).trim();
            if (paused(deps)) {
                markPaused(deps, nodeId, "script_ready", "已暂停整理资产提示词。可再次点击「整理资产提示词」继续。");
                return;
            }
            const assets = parseProduceAssets(answer);
            const written = upsertTextNode({
                existingId: placed.nodeId,
                title: "出片资产提示词",
                content: assets.length ? formatProduceAssetPlan(assets) : answer || "（空）",
                anchor: workflow,
                nodes: deps.getNodes(),
                connections: deps.getConnections(),
                linkFromIds: state.scriptNodeId ? [state.scriptNodeId] : [],
            });
            deps.commitGraph(written.nodes, written.connections);
            if (!assets.length) {
                fail("资产提示词没有解析出可用条目。请看资产提示词文本节点后重试。");
                deps.patchWorkflow(nodeId, { assetPlanNodeId: written.nodeId });
                return;
            }
            deps.patchWorkflow(nodeId, {
                stage: "assets_planned",
                assetPlanNodeId: written.nodeId,
                assets,
                assetsConfirmed: false,
                error: "",
                statusText: `已整理 ${assets.length} 条资产。确认后再生成资产图。`,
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
            if (!deps.ensureReady("image")) return;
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
                });
                deps.commitGraph(plan.nodes, plan.connections);
            }
            deps.patchWorkflow(nodeId, { stage: "generating_assets", error: "", statusText: "正在用默认生图模型出资产图…", assetsConfirmed: false });
            const resumeAssets = state.stage === "generating_assets" && !assetsChanged;
            const previousIds = state.assetNodeIds || [];
            const previousNodes = previousIds.map((id) => nodeById(deps.getNodes(), id)).filter((node): node is CanvasNodeData => Boolean(node && node.type === CanvasNodeType.Image));
            const used = new Set<string>();
            const assetNodeIds: string[] = [];
            let nodes = deps.getNodes();
            let connections = deps.getConnections();
            const anchor = nodeById(nodes, state.assetPlanNodeId) || workflow;
            const slots = planProduceAssetGrid(anchor, assets, collectCanvasOccupied(nodes, previousIds));
            for (let index = 0; index < assets.length; index += 1) {
                const asset = assets[index];
                const slot = slots[index];
                const reusable = previousNodes.find((node) => {
                    if (used.has(node.id)) return false;
                    if (node.title === asset.title) return true;
                    return asset.role === "character" && produceAssetOwnerKey(node.title || "") === produceAssetOwnerKey(asset.title);
                });
                if (reusable) {
                    used.add(reusable.id);
                    nodes = nodes.map((node) => {
                        if (node.id !== reusable.id) return node;
                        const sized = applyNodeConfigPatch(
                            {
                                ...node,
                                title: asset.title,
                                width: NODE_DEFAULT_SIZE[CanvasNodeType.Image].width,
                                height: NODE_DEFAULT_SIZE[CanvasNodeType.Image].height,
                                metadata: {
                                    ...node.metadata,
                                    content: assetsChanged ? "" : node.metadata?.content,
                                    storageKey: assetsChanged ? undefined : node.metadata?.storageKey,
                                    thumbnailContent: assetsChanged ? "" : node.metadata?.thumbnailContent,
                                    thumbnailStorageKey: assetsChanged ? undefined : node.metadata?.thumbnailStorageKey,
                                    status: assetsChanged ? "idle" : node.metadata?.status,
                                },
                            },
                            { prompt: asset.prompt, composerContent: asset.prompt, size: asset.size },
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
            const leftoverIds = previousIds.filter((id) => !used.has(id));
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
            deps.commitGraph(nodes, connections);
            deps.patchWorkflow(nodeId, { assetNodeIds: [...assetNodeIds], assets });
            for (let index = 0; index < assets.length; index += 1) {
                if (paused(deps)) {
                    markPaused(deps, nodeId, "generating_assets", `已暂停出资产图。已完成 ${assetNodeIds.filter((id) => mediaReady(nodeById(deps.getNodes(), id))).length}/${assets.length}，可再次点击「确认并生成资产图」继续。`);
                    return;
                }
                const asset = assets[index];
                const imageId = assetNodeIds[index];
                deps.patchWorkflow(nodeId, { statusText: `正在生成资产 ${index + 1}/${assets.length}：${asset.title}` });
                if (resumeAssets && mediaReady(nodeById(deps.getNodes(), imageId))) continue;
                deps.setActiveNode?.(imageId);
                await deps.generateNode(imageId, "image", asset.prompt);
                if (paused(deps)) {
                    markPaused(deps, nodeId, "generating_assets", `已暂停出资产图。已完成 ${assetNodeIds.filter((id) => mediaReady(nodeById(deps.getNodes(), id))).length}/${assets.length}，可再次点击「确认并生成资产图」继续。`);
                    return;
                }
                const done = await waitSettled(deps.getNodes, imageId);
                if (!mediaReady(done)) {
                    fail(`资产「${asset.title}」生成失败。`);
                    return;
                }
            }
            deps.patchWorkflow(nodeId, {
                stage: "assets_ready",
                assetNodeIds,
                assets,
                assetsConfirmed: false,
                error: "",
                statusText: "资产图已出。请检查后点「资产已确认」。",
            });
            return;
        }

        if (action === "confirmAssets") {
            const ids = state.assetNodeIds || [];
            if (!ids.length || ids.some((id) => !mediaReady(nodeById(deps.getNodes(), id)))) {
                fail("资产图还没齐，不能确认。");
                return;
            }
            deps.patchWorkflow(nodeId, {
                assetsConfirmed: true,
                stage: "assets_ready",
                error: "",
                statusText: "资产已确认，可以写分镜。",
            });
            return;
        }

        if (action === "shots") {
            if (!state.assetsConfirmed) {
                fail("请先确认资产图。");
                return;
            }
            const script = textNodeBody(nodeById(deps.getNodes(), state.scriptNodeId));
            if (!script) {
                fail("还没有剧本。");
                return;
            }
            if (!deps.ensureReady("text")) return;
            if (!requireSkills(PRODUCE_SHOT_SKILL_IDS)) return;
            deps.patchWorkflow(nodeId, { stage: "planning_shots", error: "", statusText: "正在写分镜，并调用镜头提示词技能…" });
            const placed = upsertTextNode({
                existingId: state.shotPlanNodeId,
                title: "出片分镜",
                content: "",
                anchor: nodeById(deps.getNodes(), state.assetPlanNodeId) || workflow,
                nodes: deps.getNodes(),
                connections: deps.getConnections(),
                linkFromIds: [state.scriptNodeId, state.assetPlanNodeId, ...(state.assetNodeIds || [])].filter((id): id is string => Boolean(id)),
            });
            deps.commitGraph(placed.nodes, placed.connections);
            deps.setActiveNode?.(placed.nodeId);
            const answer = (await deps.askText(
                placed.nodeId,
                withSkillHint(
                    PRODUCE_SHOT_SKILL_IDS,
                    buildProduceShotMessages({
                        brief,
                        script,
                        assets: state.assets || [],
                        videoModelLabel: deps.videoModelLabel,
                    }),
                ),
                (streamed) => {
                    const nodes = deps.getNodes().map((node) =>
                        node.id === placed.nodeId ? { ...node, metadata: { ...node.metadata, content: streamed, status: "loading" as const } } : node,
                    );
                    deps.commitGraph(nodes, deps.getConnections());
                },
                deps.signal,
            )).trim();
            if (paused(deps)) {
                markPaused(deps, nodeId, "assets_ready", "已暂停写分镜。可再次点击「写分镜」继续。");
                return;
            }
            const shots = parseProduceShots(answer);
            const written = upsertTextNode({
                existingId: placed.nodeId,
                title: "出片分镜",
                content: shots.length ? formatProduceShotPlan(shots) : answer || "（空）",
                anchor: workflow,
                nodes: deps.getNodes(),
                connections: deps.getConnections(),
                linkFromIds: [state.scriptNodeId].filter((id): id is string => Boolean(id)),
            });
            deps.commitGraph(written.nodes, written.connections);
            if (!shots.length) {
                fail("分镜没有解析出可用镜头。请看分镜文本节点后重试。");
                deps.patchWorkflow(nodeId, { shotPlanNodeId: written.nodeId });
                return;
            }
            deps.patchWorkflow(nodeId, {
                stage: "shots_ready",
                shotPlanNodeId: written.nodeId,
                shots,
                error: "",
                statusText: `已写出 ${shots.length} 镜。确认后再生成视频。`,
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
            if (!deps.ensureReady("video")) return;
            deps.patchWorkflow(nodeId, { stage: "generating_videos", error: "", statusText: "正在用默认视频模型出片…" });
            const resumeVideos = state.stage === "generating_videos";
            const videoNodeIds: string[] = [];
            const videoSpec = NODE_DEFAULT_SIZE[CanvasNodeType.Video];
            const assets = state.assets || [];
            const assetNodeIds = state.assetNodeIds || [];
            for (let index = 0; index < shots.length; index += 1) {
                if (paused(deps)) {
                    markPaused(deps, nodeId, "generating_videos", `已暂停出视频。已完成 ${videoNodeIds.length}/${shots.length}，可再次点击「确认并生成视频」继续。`);
                    return;
                }
                const shot = shots[index];
                deps.patchWorkflow(nodeId, { statusText: `正在生成视频 ${index + 1}/${shots.length}：${shot.title}` });
                const existingId = state.videoNodeIds?.[index];
                const existing = nodeById(deps.getNodes(), existingId);
                let videoId = existing && existing.type === CanvasNodeType.Video ? existing.id : "";
                const matchedAssetIds = matchAssetNodeIds(shot, assets, assetNodeIds);
                if (!videoId) {
                    const [slot] = placeRight(nodeById(deps.getNodes(), state.shotPlanNodeId) || workflow, [videoSpec], deps.getNodes());
                    const created = {
                        ...createCanvasNode(CanvasNodeType.Video, { x: slot.x, y: slot.y + index * (videoSpec.height + 36) }, {
                            prompt: shot.prompt,
                            composerContent: shot.prompt,
                            promptSyncAt: Date.now(),
                            status: "idle",
                            seconds: shot.seconds,
                        }),
                        title: shot.title || `镜头${shot.no}`,
                    };
                    const nodes = [...deps.getNodes(), created];
                    let connections = deps.getConnections();
                    for (const assetId of matchedAssetIds) connections = connect(assetId, created.id, nodes, connections);
                    deps.commitGraph(nodes, connections);
                    videoId = created.id;
                } else {
                    const nodes = deps.getNodes().map((node) =>
                        node.id === videoId
                            ? { ...node, title: shot.title || node.title, metadata: { ...node.metadata, prompt: shot.prompt, composerContent: shot.prompt, seconds: shot.seconds } }
                            : node,
                    );
                    let connections = deps.getConnections();
                    if (state.shotPlanNodeId) connections = disconnect(state.shotPlanNodeId, videoId, connections);
                    for (const assetId of matchedAssetIds) connections = connect(assetId, videoId, nodes, connections);
                    deps.commitGraph(nodes, connections);
                }
                videoNodeIds.push(videoId);
                deps.patchWorkflow(nodeId, { videoNodeIds: [...videoNodeIds] });
                if (resumeVideos && mediaReady(nodeById(deps.getNodes(), videoId))) continue;
                deps.setActiveNode?.(videoId);
                await deps.generateNode(videoId, "video", shot.prompt);
                if (paused(deps)) {
                    markPaused(deps, nodeId, "generating_videos", `已暂停出视频。已完成 ${videoNodeIds.filter((id) => mediaReady(nodeById(deps.getNodes(), id))).length}/${shots.length}，可再次点击「确认并生成视频」继续。`);
                    return;
                }
                const done = await waitSettled(deps.getNodes, videoId);
                if (!mediaReady(done)) {
                    fail(`镜头「${shot.title}」生成失败。`);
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

function matchAssetNodeIds(shot: ProduceWorkflowShot, assets: ProduceWorkflowAsset[], assetNodeIds: string[]) {
    const wanted = new Set(shot.assetTitles.map((title) => title.trim()).filter(Boolean));
    const wantedKeys = new Set([...wanted].map((title) => produceAssetOwnerKey(title)));
    const matched = assets
        .map((asset, index) => ({ asset, id: assetNodeIds[index] }))
        .filter((item) => item.id && (wanted.size === 0 || wanted.has(item.asset.title) || (item.asset.role === "character" && wantedKeys.has(produceAssetOwnerKey(item.asset.title)))))
        .map((item) => item.id as string);
    return matched.length ? matched : assetNodeIds.filter(Boolean);
}
