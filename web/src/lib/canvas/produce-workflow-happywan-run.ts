/**
 * 出片工作流-happywan 执行器。
 * 剧本、资产、确认、合并交给原出片执行器，只是把新节点临时看成原节点来读状态。
 * 写分镜、铺视频、生成视频走 HappyWan 分段，不改原出片工作流的输出。
 */
import { nanoid } from "nanoid";

import { DEFAULT_CHAT_FONT_SIZE, NODE_DEFAULT_SIZE } from "@/constant/canvas";
import { createCanvasNode } from "@/lib/canvas/canvas-node-factory";
import { collectCanvasOccupied, planRightwardChainSlots } from "@/lib/canvas/canvas-free-space";
import { resolveConnectionPairs } from "@/lib/canvas/canvas-node-geometry";
import { buildNodeMentionReferences } from "@/lib/canvas/canvas-resource-references";
import { ensureHappyWanDirectorSkillsInstalled } from "@/lib/canvas/happywan-director-skills";
import {
    collectProduceAssetImageLocks,
    collectProduceVoices,
    collectProduceWorkflowInputs,
    filterProduceVoiceDescriptions,
    formatProduceVoiceBinding,
    lockProduceCharacterMentions,
    produceAssetMatchKey,
    produceAssetOwnerKey,
    produceIncludesBlockingPrompt,
    produceVideoGroupKey,
    produceWorkflowScript,
    readProduceWorkflow,
    withProduceVideoComplianceSuffix,
    type ProduceWorkflowAsset,
    type ProduceWorkflowShot,
    type ProduceWorkflowVideoGroup,
    type ProduceWorkflowVoice,
} from "@/lib/canvas/produce-workflow";
import {
    applyProduceSegmentBlocking,
    expandProduceSegmentReviewNotes,
    flattenPlanShotAssetRefs,
    groupProduceSegmentsForVideo,
    produceSegmentLayoutSignature,
} from "@/lib/canvas/produce-workflow-segment";
import {
    buildHappywanShotMessages,
    clampHappywanSegmentSeconds,
    formatHappywanLayoutPrompt,
    formatHappywanSegmentPlan,
    happywanShotSkillIds,
    HAPPYWAN_PROMPT_MAX_CHARS,
    parseHappywanSegments,
    readProduceWorkflowHappywan,
    type CanvasProduceWorkflowHappywanState,
    type HappywanSegment,
} from "@/lib/canvas/produce-workflow-happywan";
import {
    applyHappywanReviewSegmentPatches,
    buildHappywanReviewMessages,
    parseHappywanReviewPlan,
    produceReviewKeepsVideoMedia,
    produceReviewNotesFilled,
    resolveReviewRegenAssetTitles,
} from "@/lib/canvas/produce-workflow-review";
import { planShotAssets, produceAssetMediaReady, runProduceWorkflowAction, seedProduceAssetImageStack, type ProduceWorkflowAction, type ProduceWorkflowRunDeps } from "@/lib/canvas/produce-workflow-run";
import { useChatSkillPacksStore } from "@/stores/use-chat-skill-packs-store";
import { CanvasNodeType, type CanvasConnection, type CanvasNodeData } from "@/types/canvas";

export type ProduceWorkflowHappywanRunDeps = Omit<ProduceWorkflowRunDeps, "patchWorkflow"> & {
    patchWorkflow: (nodeId: string, patch: Partial<CanvasProduceWorkflowHappywanState>) => void;
};

const SHARED_ACTIONS = new Set<ProduceWorkflowAction>(["script", "assets", "supplementAssets", "generateAssets", "confirmAssets", "merge"]);
const ONE_CLICK_STEPS: Record<"oneClickImages" | "oneClickLayout" | "oneClickVideos", readonly ProduceWorkflowAction[]> = {
    oneClickImages: ["script", "assets", "generateAssets"],
    oneClickLayout: ["script", "assets", "generateAssets", "confirmAssets", "shots", "layoutVideos"],
    oneClickVideos: ["script", "assets", "generateAssets", "confirmAssets", "shots", "layoutVideos", "generateVideos"],
};
const GAP = 96;

export async function runProduceWorkflowHappywanAction(nodeId: string, action: ProduceWorkflowAction, deps: ProduceWorkflowHappywanRunDeps) {
    const workflow = deps.getNodes().find((node) => node.id === nodeId);
    if (!workflow || workflow.type !== CanvasNodeType.ProduceWorkflowHappywan) return;

    const comboSteps = ONE_CLICK_STEPS[action as keyof typeof ONE_CLICK_STEPS];
    if (comboSteps) {
        deps.patchWorkflow(nodeId, { selectedVideoGroupKeys: [] });
        for (const step of comboSteps) {
            if (paused(deps)) return;
            await runProduceWorkflowHappywanAction(nodeId, step, deps);
            if (paused(deps)) return;
            const current = readProduceWorkflowHappywan(deps.getNodes().find((item) => item.id === nodeId)?.metadata);
            if (current.stage === "error") return;
        }
        return;
    }

    if (SHARED_ACTIONS.has(action)) {
        await runProduceWorkflowAction(nodeId, action, bridgeOriginalDeps(nodeId, deps));
        if (action === "script") {
            deps.patchWorkflow(nodeId, { segments: [], videoNodeIds: [], videoLayoutKey: "", shotPlanNodeId: "" });
        }
        if (action === "confirmAssets") {
            const latest = readProduceWorkflowHappywan(deps.getNodes().find((node) => node.id === nodeId)?.metadata);
            if (latest.assetsConfirmed && latest.reviewPlan?.status === "awaiting_assets") await finishHappywanReviewVideos(nodeId, deps);
        }
        return;
    }

    if (action === "analyzeReview") {
        await analyzeHappywanReview(nodeId, deps);
        return;
    }
    if (action === "applyReview") {
        await applyHappywanReview(nodeId, deps);
        return;
    }
    if (action === "shots") {
        await writeHappywanShots(nodeId, deps);
        return;
    }
    if (action === "layoutVideos") {
        layoutHappywanVideos(nodeId, deps);
        return;
    }
    if (action === "generateVideos" || action === "generateSelectedVideos") {
        if (action === "generateSelectedVideos") {
            const latest = readProduceWorkflowHappywan(deps.getNodes().find((node) => node.id === nodeId)?.metadata);
            if (!(latest.selectedVideoGroupKeys || []).length) {
                deps.patchWorkflow(nodeId, { stage: "error", error: "请先勾选要重新生成的视频段。", statusText: "" });
                return;
            }
        }
        await generateHappywanVideos(nodeId, deps);
    }
}

function bridgeOriginalDeps(nodeId: string, deps: ProduceWorkflowHappywanRunDeps): ProduceWorkflowRunDeps {
    const virtualize = (nodes: CanvasNodeData[]) =>
        nodes.map((node) => {
            if (node.id !== nodeId) return node;
            const state = readProduceWorkflowHappywan(node.metadata);
            return {
                ...node,
                type: CanvasNodeType.ProduceWorkflow,
                metadata: { ...node.metadata, produceWorkflow: state },
            };
        });
    const realize = (nodes: CanvasNodeData[]) =>
        nodes.map((node) => {
            if (node.id !== nodeId) return node;
            const previous = readProduceWorkflowHappywan(node.metadata);
            const produced = readProduceWorkflow(node.metadata);
            const metadata = { ...(node.metadata || {}) };
            delete metadata.produceWorkflow;
            return {
                ...node,
                type: CanvasNodeType.ProduceWorkflowHappywan,
                metadata: {
                    ...metadata,
                    produceWorkflowHappywan: {
                        ...previous,
                        ...produced,
                        happywanAspect: previous.happywanAspect || "9:16",
                        segments: previous.segments || [],
                    },
                },
            };
        });
    return {
        ...deps,
        getNodes: () => virtualize(deps.getNodes()),
        commitGraph: (nodes, connections) => deps.commitGraph(realize(nodes), connections),
        patchWorkflow: (id, patch) => deps.patchWorkflow(id, patch),
    };
}

async function analyzeHappywanReview(nodeId: string, deps: ProduceWorkflowHappywanRunDeps) {
    const workflow = deps.getNodes().find((node) => node.id === nodeId);
    if (!workflow) return;
    const state = readProduceWorkflowHappywan(workflow.metadata);
    const fail = (error: string) => deps.patchWorkflow(nodeId, { stage: "error", error, statusText: "" });
    const segments = state.segments || [];
    if (!segments.length || !state.videoNodeIds?.length) {
        fail("请先出完分段视频，再写审片意见。");
        return;
    }
    if (!produceReviewNotesFilled(state.reviewNotes)) {
        fail("请先写下要改的分段问题，或整体意见。");
        return;
    }
    if (!deps.ensureReady("text")) return;
    deps.patchWorkflow(nodeId, { error: "", statusText: "正在按审片意见整理分层改动清单…" });
    const scriptNode = deps.getNodes().find((node) => node.id === state.scriptNodeId);
    const groups = groupProduceSegmentsForVideo(state);
    const reply = (await deps.askText(nodeId, buildHappywanReviewMessages({
        script: produceWorkflowScript(state, scriptNode),
        assets: state.assets || [],
        segments,
        notes: expandProduceSegmentReviewNotes(state.reviewNotes, groups),
    }), undefined, deps.signal)).trim();
    if (paused(deps)) {
        deps.patchWorkflow(nodeId, { stage: state.stage || "videos_ready", error: "", statusText: "已暂停整理审片清单。可再次点击「整理改动清单」继续。" });
        return;
    }
    const plan = parseHappywanReviewPlan(reply, state, scriptNode);
    if ("error" in plan) {
        fail(plan.error);
        return;
    }
    deps.patchWorkflow(nodeId, { reviewPlan: plan, error: "", statusText: `${plan.summary} 请核对改动清单后点「确认并执行改动」。` });
}

async function applyHappywanReview(nodeId: string, deps: ProduceWorkflowHappywanRunDeps) {
    const workflow = deps.getNodes().find((node) => node.id === nodeId);
    if (!workflow) return;
    const state = readProduceWorkflowHappywan(workflow.metadata);
    const fail = (error: string) => deps.patchWorkflow(nodeId, { stage: "error", error, statusText: "" });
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
        deps.patchWorkflow(nodeId, { scriptText: plan.scriptText, videoLayoutKey: "" });
        const scriptNode = deps.getNodes().find((node) => node.id === state.episodeNodeId);
        if (scriptNode?.type === CanvasNodeType.Text) {
            const written = upsertTextNode({
                existingId: state.episodeNodeId,
                title: scriptNode.title || "出片剧本",
                content: plan.scriptText,
                anchor: deps.getNodes().find((node) => node.id === state.scriptNodeId) || workflow,
                nodes: deps.getNodes(),
                connections: deps.getConnections(),
                linkFromIds: state.scriptNodeId ? [state.scriptNodeId] : [],
                textModel: deps.textModel,
            });
            deps.commitGraph(written.nodes, written.connections);
        }
    }
    if (plan.needsAssetConfirm) {
        const assets = plan.assets?.length ? plan.assets : state.assets || [];
        if (state.assetPlanNodeId) {
            const written = upsertTextNode({
                existingId: state.assetPlanNodeId,
                title: "出片资产提示词",
                content: assets.map((asset, index) => `${index + 1}. ${asset.title}\n${asset.prompt}`).join("\n\n"),
                anchor: deps.getNodes().find((node) => node.id === state.scriptNodeId) || workflow,
                nodes: deps.getNodes(),
                connections: deps.getConnections(),
                linkFromIds: state.scriptNodeId ? [state.scriptNodeId] : [],
                textModel: deps.textModel,
            });
            deps.commitGraph(written.nodes, written.connections);
        }
        const regenAssetTitles = resolveReviewRegenAssetTitles(plan, state);
        deps.patchWorkflow(nodeId, {
            assets,
            assetsConfirmed: false,
            reviewPlan: { ...plan, regenAssetTitles, status: "awaiting_assets" },
            stage: "assets_ready",
            error: "",
            statusText: "审片改动涉及资产、场景或剧情。正在重新生成相关资产图，原图会留在节点叠压里。完成后请点「资产已确认」。",
        });
        await runProduceWorkflowAction(nodeId, "generateAssets", bridgeOriginalDeps(nodeId, deps));
        return;
    }
    await finishHappywanReviewVideos(nodeId, deps);
}

async function finishHappywanReviewVideos(nodeId: string, deps: ProduceWorkflowHappywanRunDeps) {
    const state = readProduceWorkflowHappywan(deps.getNodes().find((node) => node.id === nodeId)?.metadata);
    const fail = (error: string) => deps.patchWorkflow(nodeId, { stage: "error", error, statusText: "" });
    const plan = state.reviewPlan;
    if (!plan) {
        fail("还没有待执行的审片改动清单。");
        return;
    }
    if (!state.assetsConfirmed) {
        fail("请先确认资产图。");
        return;
    }
    const segments = applyHappywanReviewSegmentPatches(state.segments || [], plan.segmentPatches || []);
    let segmentNos = plan.affectedShotNos.length ? plan.affectedShotNos : (plan.segmentPatches || []).map((segment) => segment.no);
    if (!segmentNos.length && plan.regenAssetTitles.length) {
        const keys = new Set(plan.regenAssetTitles.map((title) => title.trim()));
        segmentNos = segments.filter((segment) => segment.assetTitles.some((title) => keys.has(title.trim()))).map((segment) => segment.no);
    }
    if (!segmentNos.length) {
        fail("审片清单没有标出要重出的分段。");
        return;
    }
    const workflow = deps.getNodes().find((node) => node.id === nodeId);
    if (state.shotPlanNodeId && workflow) {
        const written = upsertTextNode({
            existingId: state.shotPlanNodeId,
            title: "HappyWan 分镜",
            content: formatHappywanSegmentPlan(segments),
            anchor: deps.getNodes().find((node) => node.id === state.shotChatNodeId) || workflow,
            nodes: deps.getNodes(),
            connections: deps.getConnections(),
            linkFromIds: [state.shotChatNodeId, state.scriptNodeId].filter((id): id is string => Boolean(id)),
            textModel: deps.textModel,
        });
        deps.commitGraph(written.nodes, written.connections);
    }
    const nextState = { ...state, segments };
    const groups = groupProduceSegmentsForVideo(nextState);
    const keys = happywanAffectedGroupKeys(nextState, segmentNos);
    const partial = keys.length > 0 && keys.length < groups.length;
    deps.patchWorkflow(nodeId, {
        segments,
        videoLayoutKey: "",
        selectedVideoGroupKeys: partial ? keys : [],
        error: "",
        statusText: `正在只更新受影响的 ${partial ? keys.length : groups.length} 段视频提示词…`,
    });
    layoutHappywanVideos(nodeId, deps);
    const afterLayout = readProduceWorkflowHappywan(deps.getNodes().find((node) => node.id === nodeId)?.metadata);
    if (afterLayout.stage === "error" || paused(deps)) return;
    deps.patchWorkflow(nodeId, {
        reviewPlan: { ...plan, status: "applied" },
        selectedVideoGroupKeys: partial ? keys : [],
        stage: "videos_planned",
        error: "",
        statusText: partial
            ? `已按审片清单只改第${segmentNos.join("、")}段的分镜和视频提示词，原视频留在节点叠压里。受影响的段已勾选，请检查后点「只重出勾选段」。未点名的分段保持不变。`
            : `已按审片清单改好第${segmentNos.join("、")}段的分镜和视频提示词，原视频留在节点叠压里。请检查后点「确认生成视频」。`,
    });
}

async function writeHappywanShots(nodeId: string, deps: ProduceWorkflowHappywanRunDeps) {
    const workflow = deps.getNodes().find((node) => node.id === nodeId);
    if (!workflow) return;
    const state = readProduceWorkflowHappywan(workflow.metadata);
    const fail = (error: string) => deps.patchWorkflow(nodeId, { stage: "error", error, statusText: "" });
    if (!state.assetsConfirmed) {
        fail("请先确认资产图。");
        return;
    }
    const script = produceWorkflowScript(state, deps.getNodes().find((node) => node.id === state.scriptNodeId));
    if (!script) {
        fail("还没有剧本。");
        return;
    }
    if (!deps.ensureReady("text")) return;
    ensureHappyWanDirectorSkillsInstalled();
    const skillIds = happywanShotSkillIds(script);
    const missing = skillIds.filter((id) => !useChatSkillPacksStore.getState().getPack(id));
    if (missing.length) {
        fail(`HappyWan 技能未就绪：${missing.join("、")}。请刷新页面后再试。`);
        return;
    }
    const episodes = state.episodes?.length ? state.episodes : [];
    const jobs = episodes.length > 1 ? episodes : [{ no: 1, title: "", script }];
    const aspect = state.happywanAspect === "16:9" ? "16:9" : "9:16";
    deps.patchWorkflow(nodeId, {
        stage: "planning_shots",
        error: "",
        statusText: jobs.length > 1 ? `正在分别写 ${jobs.length} 集 HappyWan 分镜…` : "正在用 HappyWan 技能写分镜…",
    });
    const anchor = deps.getNodes().find((node) => node.id === state.assetPlanNodeId) || workflow;
    const chat = upsertChatNode({
        existingId: state.shotChatNodeId,
        title: "HappyWan 分镜对话",
        anchor,
        nodes: deps.getNodes(),
        connections: deps.getConnections(),
        linkFromIds: [state.scriptNodeId, state.assetPlanNodeId, ...(state.assetNodeIds || [])].filter((id): id is string => Boolean(id)),
        textModel: deps.textModel,
        imageModel: deps.imageModel,
        skillIds,
    });
    deps.commitGraph(chat.nodes, chat.connections);
    deps.patchWorkflow(nodeId, { shotChatNodeId: chat.nodeId });
    deps.setActiveNode?.(chat.nodeId);

    const segments: HappywanSegment[] = [];
    let nextNo = 1;
    try {
        for (const episode of jobs) {
            if (paused(deps)) {
                deps.patchWorkflow(nodeId, { stage: "assets_ready", error: "", statusText: "已暂停写分镜。可再次点击「写分镜」继续。" });
                return;
            }
            if (jobs.length > 1) deps.patchWorkflow(nodeId, { statusText: `正在写${episode.title || `第${episode.no}集`} HappyWan 分镜…` });
            const messages = buildHappywanShotMessages({
                brief: state.brief || "",
                script: episode.script,
                aspect,
                assets: (state.assets || []).map((asset) => ({ role: asset.role, title: asset.title })),
                episodeLabel: jobs.length > 1 ? episode.title || `第${episode.no}集` : "",
            });
            const answer = (await deps.sendChat(chat.nodeId, flattenMessages(messages))).trim();
            if (paused(deps)) {
                deps.patchWorkflow(nodeId, { stage: "assets_ready", error: "", statusText: "已暂停写分镜。可再次点击「写分镜」继续。" });
                return;
            }
            const parsed = parseHappywanSegments(answer);
            if (!parsed.length) {
                fail(`${jobs.length > 1 ? episode.title || `第${episode.no}集` : "分镜"}没有解析出可用的 HappyWan 分段。请看分镜对话后重试。`);
                deps.patchWorkflow(nodeId, { shotChatNodeId: chat.nodeId });
                return;
            }
            for (const segment of parsed) {
                segments.push({
                    ...segment,
                    no: nextNo++,
                    title: jobs.length > 1 ? `${episode.title || `第${episode.no}集`} · ${segment.title}` : segment.title,
                    ...(jobs.length > 1 ? { episode: episode.no } : {}),
                });
            }
        }
    } catch (error) {
        if (paused(deps)) {
            deps.patchWorkflow(nodeId, { stage: "assets_ready", error: "", statusText: "已暂停写分镜。可再次点击「写分镜」继续。" });
            return;
        }
        fail(error instanceof Error ? error.message : "HappyWan 分镜失败");
        return;
    }

    const written = upsertTextNode({
        existingId: state.shotPlanNodeId,
        title: "HappyWan 分镜",
        content: formatHappywanSegmentPlan(segments),
        anchor: deps.getNodes().find((node) => node.id === chat.nodeId) || workflow,
        nodes: deps.getNodes(),
        connections: deps.getConnections(),
        linkFromIds: [chat.nodeId, state.scriptNodeId].filter((id): id is string => Boolean(id)),
        textModel: deps.textModel,
    });
    deps.commitGraph(written.nodes, written.connections);
    deps.patchWorkflow(nodeId, {
        stage: "shots_ready",
        shotChatNodeId: chat.nodeId,
        shotPlanNodeId: written.nodeId,
        segments,
        videoLayoutKey: "",
        error: "",
        statusText: `已写出 ${segments.length} 段 HappyWan 分镜。可在「HappyWan 分镜对话」里继续修改。请检查后点「铺视频链路」。`,
    });
}

function layoutHappywanVideos(nodeId: string, deps: ProduceWorkflowHappywanRunDeps) {
    const workflow = deps.getNodes().find((node) => node.id === nodeId);
    if (!workflow) return;
    const state = readProduceWorkflowHappywan(workflow.metadata);
    const fail = (error: string) => deps.patchWorkflow(nodeId, { stage: "error", error, statusText: "" });
    if (!state.assetsConfirmed) {
        fail("请先确认资产图。");
        return;
    }
    const segments = state.segments || [];
    if (!segments.length) {
        fail("还没有 HappyWan 分镜。");
        return;
    }
    const assets = state.assets || [];
    const assetNodeIds = state.assetNodeIds || [];
    if (!assets.length || assetNodeIds.length !== assets.length || assetNodeIds.some((id) => !produceAssetMediaReady(deps.getNodes().find((node) => node.id === id)))) {
        fail("资产图还没齐，不能铺视频链路。");
        return;
    }
    const inputs = collectProduceWorkflowInputs(nodeId, deps.getNodes(), deps.getConnections());
    let voices: ProduceWorkflowVoice[] = [];
    try {
        voices = collectProduceVoices(inputs.audios);
    } catch (error) {
        fail(error instanceof Error ? error.message : "角色音色连线有冲突。");
        return;
    }
    const aspect = state.happywanAspect === "16:9" ? "16:9" : "9:16";
    const groups = groupProduceSegmentsForVideo(state);
    if (!groups.length) {
        fail("还没有可铺的视频段。");
        return;
    }
    deps.patchWorkflow(nodeId, { stage: "laying_out_videos", error: "", statusText: `正在铺 HappyWan 视频链路（${groups.length} 段 / ${segments.length} 镜）…` });

    const videoSpec = NODE_DEFAULT_SIZE[CanvasNodeType.Video];
    const previousIds = state.videoNodeIds || [];
    const previousNodes = previousIds
        .map((id) => deps.getNodes().find((node) => node.id === id))
        .filter((node): node is CanvasNodeData => Boolean(node && node.type === CanvasNodeType.Video));
    const usedPrevious = new Set<string>();
    const anchor = deps.getNodes().find((node) => node.id === state.shotPlanNodeId) || workflow;
    let nodes = deps.getNodes();
    let connections = deps.getConnections();
    const [baseSlot] = planRightwardChainSlots({
        source: { position: anchor.position, width: anchor.width, height: anchor.height },
        sizes: [videoSpec],
        occupied: collectCanvasOccupied(nodes.filter((node) => !previousIds.includes(node.id))),
        gap: GAP,
    });
    const videoNodeIds: string[] = [];
    const styleTemplateId = (state.styleTemplateId || "").trim();
    const validGroupKeys = new Set(groups.map(produceVideoGroupKey));
    const selectedKeys = (state.selectedVideoGroupKeys || []).filter((key) => validGroupKeys.has(key));
    const partialMode = selectedKeys.length > 0 && selectedKeys.length < groups.length;
    const selectedSet = new Set(selectedKeys);
    const reviewing = produceReviewKeepsVideoMedia(state.reviewPlan);

    try {
        for (let index = 0; index < groups.length; index += 1) {
            const group = groups[index];
            const groupKey = produceVideoGroupKey(group);
            if (partialMode && !selectedSet.has(groupKey)) {
                const kept = previousNodes.find((node) => !usedPrevious.has(node.id) && (node.id === previousIds[index] || node.title === group.title));
                if (kept) {
                    usedPrevious.add(kept.id);
                    videoNodeIds.push(kept.id);
                    continue;
                }
            }
            const plan = planShotAssets(group.shots, assets, assetNodeIds);
            const matched = flattenPlanShotAssetRefs(plan);
            const matchedAssetIds = matched.map((item) => item.id);
            const matchedVoices = voicesForShots(group.shots, assets, voices);
            const secondsRaw = group.shots.length === 1 ? String(clampHappywanSegmentSeconds(group.shots[0].seconds)) : group.seconds;
            const seconds = deps.clampVideoSeconds ? deps.clampVideoSeconds(secondsRaw) : secondsRaw;
            const existing = previousNodes.find((node) => !usedPrevious.has(node.id) && (node.id === previousIds[index] || node.title === group.title));
            const position = { x: baseSlot.x, y: baseSlot.y + index * (videoSpec.height + 36) };
            const target = existing ?? createCanvasNode(CanvasNodeType.Video, position, { status: "idle" });
            const graph = existing ? nodes : [...nodes, target];
            if (!existing) nodes = graph;
            connections = bindSegmentReferences(target.id, matchedAssetIds, matchedVoices.map((voice) => voice.id), assetNodeIds, voices.map((voice) => voice.id), connections, graph);
            const prompt = buildHappywanVideoPrompt(group, matched, matchedVoices, target, graph, connections, produceIncludesBlockingPrompt(state));
            if (prompt.length > HAPPYWAN_PROMPT_MAX_CHARS) {
                throw new Error(`第${group.shots[0]?.no || index + 1}段提示词有 ${prompt.length} 字，超过 ${HAPPYWAN_PROMPT_MAX_CHARS} 字。请减少合镜数量，或重新写分镜把这一段拆短。`);
            }
            if (existing) {
                usedPrevious.add(existing.id);
                const layoutChanged =
                    existing.title !== group.title ||
                    existing.metadata?.prompt !== prompt ||
                    existing.metadata?.seconds !== seconds ||
                    Boolean(deps.videoModel && existing.metadata?.model !== deps.videoModel);
                nodes = nodes.map((node) =>
                    node.id === existing.id
                        ? {
                              ...node,
                              title: group.title,
                              position: { x: position.x - (existing.width || videoSpec.width) / 2, y: position.y - (existing.height || videoSpec.height) / 2 },
                              metadata: {
                                  ...node.metadata,
                                  prompt,
                                  composerContent: prompt,
                                  promptSyncAt: Date.now(),
                                  seconds,
                                  styleTemplateId: styleTemplateId || undefined,
                                  ...(deps.videoModel ? { model: deps.videoModel } : {}),
                                  ...(layoutChanged && !partialMode && !reviewing
                                      ? { content: "", storageKey: undefined, thumbnailContent: "", thumbnailStorageKey: undefined, status: "idle" as const, errorDetails: undefined }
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
                    metadata: {
                        ...target.metadata,
                        prompt,
                        composerContent: prompt,
                        promptSyncAt: Date.now(),
                        seconds,
                        styleTemplateId: styleTemplateId || undefined,
                        ...(deps.videoModel ? { model: deps.videoModel } : {}),
                    },
                };
                nodes = nodes.map((node) => (node.id === created.id ? created : node));
                videoNodeIds.push(created.id);
            }
        }
    } catch (error) {
        fail(error instanceof Error ? error.message : "铺视频链路失败");
        return;
    }

    const leftoverIds = previousIds.filter((id) => !usedPrevious.has(id));
    const dropIds = reviewing ? leftoverIds.filter((id) => !produceAssetMediaReady(nodes.find((node) => node.id === id))) : leftoverIds;
    if (dropIds.length) {
        const remove = new Set(dropIds);
        nodes = nodes.filter((node) => !remove.has(node.id));
        connections = connections.filter((item) => !remove.has(item.fromNodeId) && !remove.has(item.toNodeId));
    }
    deps.commitGraph(nodes, connections);
    deps.patchWorkflow(nodeId, {
        stage: "videos_planned",
        videoNodeIds,
        videoLayoutKey: produceSegmentLayoutSignature(aspect, groups),
        error: "",
        statusText: reviewing
            ? `已铺好 ${groups.length} 段 HappyWan 视频链路（${segments.length} 镜），原视频留在节点叠压里。请检查提示词与时长，确认后再生成视频。`
            : `已铺好 ${groups.length} 段 HappyWan 视频链路（${segments.length} 镜）。请检查提示词与时长，确认后再生成视频。`,
    });
}

async function generateHappywanVideos(nodeId: string, deps: ProduceWorkflowHappywanRunDeps) {
    const workflow = deps.getNodes().find((node) => node.id === nodeId);
    if (!workflow) return;
    const state = readProduceWorkflowHappywan(workflow.metadata);
    const fail = (error: string) => deps.patchWorkflow(nodeId, { stage: "error", error, statusText: "" });
    if (!state.assetsConfirmed) {
        fail("请先确认资产图。");
        return;
    }
    const segments = state.segments || [];
    if (!segments.length) {
        fail("还没有 HappyWan 分镜。");
        return;
    }
    if (!deps.ensureReady("video")) return;
    const plannedIds = state.videoNodeIds || [];
    const plannedNodes = plannedIds.map((id) => deps.getNodes().find((node) => node.id === id));
    if (!plannedIds.length || plannedNodes.some((node) => !node || node.type !== CanvasNodeType.Video)) {
        fail("请先点「铺视频链路」，检查提示词与时长后再生成视频。");
        return;
    }
    const aspect = state.happywanAspect === "16:9" ? "16:9" : "9:16";
    const groups = groupProduceSegmentsForVideo(state);
    if (state.videoLayoutKey !== produceSegmentLayoutSignature(aspect, groups) || plannedNodes.length !== groups.length) {
        fail("分镜、画幅或合镜设置已变化，请先重新点「铺视频链路」核对后再生成视频。");
        return;
    }
    const inputs = collectProduceWorkflowInputs(nodeId, deps.getNodes(), deps.getConnections());
    let voices: ProduceWorkflowVoice[] = [];
    try {
        voices = collectProduceVoices(inputs.audios);
    } catch (error) {
        fail(error instanceof Error ? error.message : "角色音色连线有冲突。");
        return;
    }

    deps.patchWorkflow(nodeId, { stage: "generating_videos", error: "", statusText: "正在用当前视频模型出片…" });
    const resumeVideos = state.stage === "generating_videos";
    const validGroupKeys = new Set(groups.map(produceVideoGroupKey));
    const selectedKeys = (state.selectedVideoGroupKeys || []).filter((key) => validGroupKeys.has(key));
    const partialMode = selectedKeys.length > 0 && selectedKeys.length < groups.length;
    const selectedSet = new Set(selectedKeys);
    try {
        for (let index = 0; index < groups.length; index += 1) {
            const group = groups[index];
            const groupKey = produceVideoGroupKey(group);
            if (partialMode && !selectedSet.has(groupKey)) continue;
            if (paused(deps)) {
                const done = plannedIds.filter((id) => produceAssetMediaReady(deps.getNodes().find((node) => node.id === id))).length;
                deps.patchWorkflow(nodeId, { stage: "generating_videos", error: "", statusText: `已暂停出视频。已完成 ${done}/${groups.length}，可再次点击「确认生成视频」继续。` });
                return;
            }
            const video = deps.getNodes().find((node) => node.id === plannedIds[index]);
            if (!video || video.type !== CanvasNodeType.Video) throw new Error("视频节点已被移除，请重新铺视频链路。");
            const matched = flattenPlanShotAssetRefs(planShotAssets(group.shots, state.assets || [], state.assetNodeIds || []));
            const prompt = buildHappywanVideoPrompt(group, matched, voicesForShots(group.shots, state.assets || [], voices), video, deps.getNodes(), deps.getConnections(), produceIncludesBlockingPrompt(state));
            if (prompt !== video.metadata?.composerContent) throw new Error("资产连线或提示词已变化，请重新铺视频链路。");
            if (deps.videoModel && video.metadata?.model !== deps.videoModel) {
                deps.commitGraph(
                    deps.getNodes().map((node) => (node.id === video.id ? { ...node, metadata: { ...node.metadata, model: deps.videoModel } } : node)),
                    deps.getConnections(),
                );
            }
            if (!partialMode && resumeVideos && produceAssetMediaReady(deps.getNodes().find((node) => node.id === video.id))) continue;
            deps.setActiveNode?.(video.id);
            deps.patchWorkflow(nodeId, { statusText: `正在生成视频 ${index + 1}/${groups.length}：${group.title}` });
            await deps.generateNode(video.id, "video", prompt);
            if (paused(deps)) {
                const done = plannedIds.filter((id) => produceAssetMediaReady(deps.getNodes().find((node) => node.id === id))).length;
                deps.patchWorkflow(nodeId, { stage: "generating_videos", error: "", statusText: `已暂停出视频。已完成 ${done}/${groups.length}，可再次点击「确认生成视频」继续。` });
                return;
            }
            const settled = await waitSettled(deps.getNodes, video.id);
            if (!produceAssetMediaReady(settled)) {
                fail(`「${group.title}」生成失败。`);
                return;
            }
        }
    } catch (error) {
        if (paused(deps)) {
            deps.patchWorkflow(nodeId, { stage: "generating_videos", error: "", statusText: "已暂停出视频。可再次点击「确认生成视频」继续。" });
            return;
        }
        fail(error instanceof Error ? error.message : "生成视频失败");
        return;
    }
    deps.patchWorkflow(nodeId, {
        stage: "videos_ready",
        videoNodeIds: plannedIds,
        error: "",
        statusText: "分段视频已出，可以创建视频合并。",
    });
}

function buildHappywanVideoPrompt(
    group: ProduceWorkflowVideoGroup,
    refs: Array<ProduceWorkflowAsset & { id: string }>,
    voices: ProduceWorkflowVoice[],
    video: CanvasNodeData,
    nodes: CanvasNodeData[],
    connections: CanvasConnection[],
    includeBlocking: boolean,
) {
    const references = buildNodeMentionReferences(video, nodes, connections);
    const labels = new Map(references.filter((ref) => ref.kind === "image").map((ref) => [ref.nodeId, ref.label]));
    const audioLabels = new Map(references.filter((ref) => ref.kind === "audio").map((ref) => [ref.nodeId, ref.label]));
    const { locks: assetLocks, speakerNames } = collectProduceAssetImageLocks(refs, labels);
    const bindings = refs.map((asset) => {
        const label = labels.get(asset.id);
        if (!label) throw new Error(`第${group.shots[0]?.no || 1}段资产「${asset.title}」缺少有效图片或连线，请检查资产图并重新铺视频链路。`);
        return `${label}（${asset.title}）`;
    });
    const spoken = group.shots
        .map((shot) => {
            const text = applyProduceSegmentBlocking(formatHappywanLayoutPrompt(shot.prompt, speakerNames), includeBlocking);
            return group.shots.length > 1 ? `【第${shot.no}段】\n${text}` : text;
        })
        .join("\n\n");
    const locked = lockProduceCharacterMentions(spoken, assetLocks);
    const promptBody = bindings.length ? `参考资产：${bindings.join("、")}\n${locked}` : locked;
    const voiceLines = voices.map((voice) => {
        const label = audioLabels.get(voice.id);
        if (!label) throw new Error(`角色「${voice.owner}」的音色缺少有效音频或连线，请检查后重新铺视频链路。`);
        return formatProduceVoiceBinding(label, voice.owner);
    });
    const filtered = filterProduceVoiceDescriptions(promptBody, voices);
    const body = voiceLines.length ? `${filtered}\n参考音色：\n${voiceLines.join("\n")}` : filtered;
    return withProduceVideoComplianceSuffix(body);
}

function voicesForShots(shots: ProduceWorkflowShot[], assets: ProduceWorkflowAsset[], voices: ProduceWorkflowVoice[]) {
    if (!voices.length) return [];
    const text = shots.map((shot) => `${shot.title}\n${shot.prompt}\n${shot.assetTitles.join("、")}`).join("\n");
    const characterNames = assets.filter((asset) => asset.role === "character").map((asset) => produceAssetOwnerKey(asset.title) || asset.title);
    return voices.filter((voice) => {
        const keys = [voice.owner, produceAssetOwnerKey(voice.owner), ...characterNames.filter((name) => produceAssetMatchKey(name) === produceAssetMatchKey(voice.owner))]
            .map((name) => String(name || "").trim())
            .filter(Boolean);
        return keys.some((name) => text.includes(name));
    });
}

function happywanAffectedGroupKeys(state: CanvasProduceWorkflowHappywanState, segmentNos: number[]) {
    const wanted = new Set(segmentNos);
    return groupProduceSegmentsForVideo(state)
        .filter((group) => group.shots.some((shot) => wanted.has(shot.no)))
        .map((group) => produceVideoGroupKey(group));
}

function bindSegmentReferences(
    targetId: string,
    matchedAssetIds: string[],
    matchedVoiceIds: string[],
    assetNodeIds: string[],
    voiceNodeIds: string[],
    connections: CanvasConnection[],
    nodes: CanvasNodeData[],
) {
    let next = connections;
    for (const assetId of assetNodeIds) {
        if (!matchedAssetIds.includes(assetId)) next = next.filter((item) => !(item.fromNodeId === assetId && item.toNodeId === targetId));
    }
    for (const voiceId of voiceNodeIds) {
        if (!matchedVoiceIds.includes(voiceId)) next = next.filter((item) => !(item.fromNodeId === voiceId && item.toNodeId === targetId));
    }
    for (const assetId of matchedAssetIds) next = connect(assetId, targetId, nodes, next);
    for (const voiceId of matchedVoiceIds) next = connect(voiceId, targetId, nodes, next);
    return next;
}

function flattenMessages(messages: Array<{ content: string | Array<{ type: string; text?: string }> }>) {
    return messages
        .map((message) => (typeof message.content === "string" ? message.content : message.content.map((part) => (part.type === "text" ? part.text || "" : "")).join("\n")))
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
    const existing = input.existingId ? input.nodes.find((node) => node.id === input.existingId) : undefined;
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
    const [slot] = planRightwardChainSlots({
        source: { position: input.anchor.position, width: input.anchor.width, height: input.anchor.height },
        sizes: [spec],
        occupied: collectCanvasOccupied(input.nodes),
        gap: GAP,
    });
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

function connect(fromNodeId: string, toNodeId: string, nodes: CanvasNodeData[], connections: CanvasConnection[]) {
    const existing = new Set(connections.map((item) => `${item.fromNodeId}->${item.toNodeId}`));
    const pairs = resolveConnectionPairs(fromNodeId, toNodeId, nodes, "source");
    const additions = pairs.filter((pair) => !existing.has(`${pair.fromNodeId}->${pair.toNodeId}`)).map((pair) => ({ id: nanoid(), ...pair }));
    return additions.length ? [...connections, ...additions] : connections;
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
    const existing = input.existingId ? input.nodes.find((node) => node.id === input.existingId) : undefined;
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
            status: input.content ? "success" : "idle",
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

function paused(deps: ProduceWorkflowHappywanRunDeps) {
    return Boolean(deps.shouldPause?.() || deps.signal?.aborted);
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
