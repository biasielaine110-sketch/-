/**
 * 出片工作流-漫剧老李执行器。
 * 资产出图、确认和合并交给原出片执行器。写剧本、资产提示词、分镜和铺视频走漫剧老李规程。
 * 不改原出片工作流，也不改 HappyWan 工作流。
 */
import { nanoid } from "nanoid";

import { DEFAULT_CHAT_FONT_SIZE, DEFAULT_CANVAS_FONT_SIZE, NODE_DEFAULT_SIZE } from "@/constant/canvas";
import { applyNodeConfigPatch, createCanvasNode } from "@/lib/canvas/canvas-node-factory";
import { nodeSizeFromRatio } from "@/lib/canvas/canvas-node-size";
import { collectCanvasOccupied, planRightwardChainSlots } from "@/lib/canvas/canvas-free-space";
import { resolveConnectionPairs } from "@/lib/canvas/canvas-node-geometry";
import { buildNodeMentionReferences } from "@/lib/canvas/canvas-resource-references";
import { chatSkillsSystemHint } from "@/lib/chat-skills";
import {
    ensureManjuLaoliSkillsInstalled,
    laoliShotSkillIds,
    LAOLI_ASSET_SKILL_IDS,
    LAOLI_SCRIPT_SKILL_IDS,
    missingManjuLaoliSkills,
} from "@/lib/canvas/manju-laoli-skills";
import {
    buildProduceEpisodeSplitMessages,
    collectProduceAssetImageLocks,
    collectProduceVoices,
    collectProduceWorkflowInputs,
    estimateProduceScriptSeconds,
    formatProduceAssetPlan,
    formatProduceEpisodePlan,
    formatProduceEpisodeSplitStatus,
    filterProduceVoiceDescriptions,
    formatProduceVoiceBinding,
    groupProduceShotsForVideo,
    collapseProduceAssets,
    buildProduceSupplementAssetMessages,
    lockProduceCharacterMentions,
    parseProduceAssets,
    parseProduceEpisodes,
    produceAssetMatchKey,
    produceAssetOwnerKey,
    produceEpisodeCount,
    produceEpisodesCoverScript,
    produceIncludesBlockingPrompt,
    produceOptimizesScript,
    produceScriptNeedsEpisodeSplit,
    produceVideoGroupKey,
    produceVideoLayoutSignature,
    produceWorkflowScript,
    readProduceWorkflow,
    renumberProduceEpisodes,
    textNodeBody,
    withProduceVideoComplianceSuffix,
    PRODUCE_SINGLE_EPISODE_SECONDS,
    type ProduceWorkflowAsset,
    type ProduceWorkflowEpisode,
    type ProduceWorkflowShot,
    type ProduceWorkflowVoice,
} from "@/lib/canvas/produce-workflow";
import {
    buildLaoliAssetMessages,
    buildLaoliOptimizeScriptMessages,
    buildLaoliScriptMessages,
    buildLaoliShotMessages,
    formatLaoliShotPlan,
    laoliLayoutSignature,
    laoliIntensityTitle,
    laoliIntensityWriting,
    laoliLockLine,
    readLaoliIntensity,
    laoliReviewVideoRows,
    laoliShotIssues,
    laoliShotNosToVideoNos,
    parseLaoliAssets,
    parseLaoliShots,
    readProduceWorkflowLaoli,
    type CanvasProduceWorkflowLaoliState,
    type ProduceWorkflowLaoliAction,
} from "@/lib/canvas/produce-workflow-laoli";
import {
    applyProduceReviewShotPatches,
    buildLaoliReviewMessages,
    parseLaoliReviewPlan,
    produceReviewAffectedGroupKeys,
    produceReviewForceRegenKeys,
    produceReviewKeepsVideoMedia,
    produceReviewNotesFilled,
    resolveReviewRegenAssetTitles,
} from "@/lib/canvas/produce-workflow-review";
import { flattenPlanShotAssetRefs } from "@/lib/canvas/produce-workflow-segment";
import { planShotAssets, PRODUCE_ASSET_GENERATE_BATCH, produceAssetMediaReady, runProduceWorkflowAction, seedProduceAssetImageStack, type ProduceWorkflowRunDeps } from "@/lib/canvas/produce-workflow-run";
import type { AiTextMessage } from "@/services/api/image";
import { CanvasNodeType, type CanvasConnection, type CanvasNodeData } from "@/types/canvas";

export type ProduceWorkflowLaoliRunDeps = Omit<ProduceWorkflowRunDeps, "patchWorkflow"> & {
    patchWorkflow: (nodeId: string, patch: Partial<CanvasProduceWorkflowLaoliState>) => void;
};

const GAP = 96;

const ONE_CLICK_STEPS: Record<"oneClickImages" | "oneClickLayout" | "oneClickVideos", readonly ProduceWorkflowLaoliAction[]> = {
    oneClickImages: ["script", "assets", "generateAssets"],
    oneClickLayout: ["script", "assets", "generateAssets", "confirmAssets", "shots", "layoutVideos"],
    oneClickVideos: ["script", "assets", "generateAssets", "confirmAssets", "shots", "layoutVideos", "generateVideos"],
};

export async function runProduceWorkflowLaoliAction(nodeId: string, action: ProduceWorkflowLaoliAction, deps: ProduceWorkflowLaoliRunDeps) {
    const workflow = deps.getNodes().find((node) => node.id === nodeId);
    if (!workflow || workflow.type !== CanvasNodeType.ProduceWorkflowLaoli) return;

    const comboSteps = ONE_CLICK_STEPS[action as keyof typeof ONE_CLICK_STEPS];
    if (comboSteps) {
        deps.patchWorkflow(nodeId, { selectedVideoGroupKeys: [] });
        for (const step of comboSteps) {
            if (paused(deps)) return;
            await runProduceWorkflowLaoliAction(nodeId, step, deps);
            if (paused(deps)) return;
            const current = readProduceWorkflowLaoli(deps.getNodes().find((item) => item.id === nodeId)?.metadata);
            if (current.stage === "error") return;
        }
        return;
    }

    if (action === "confirmAssets" || action === "merge") {
        const shots = readProduceWorkflowLaoli(workflow.metadata).shots || [];
        await runProduceWorkflowAction(nodeId, action, bridgeOriginalDeps(nodeId, deps));
        deps.patchWorkflow(nodeId, { shots });
        if (action === "confirmAssets") {
            const latest = readProduceWorkflowLaoli(deps.getNodes().find((node) => node.id === nodeId)?.metadata);
            if (latest.assetsConfirmed && latest.reviewPlan?.status === "awaiting_assets") await finishLaoliReviewVideos(nodeId, deps);
        }
        return;
    }
    if (action === "analyzeReview") {
        await analyzeLaoliReview(nodeId, deps);
        return;
    }
    if (action === "applyReview") {
        await applyLaoliReview(nodeId, deps);
        return;
    }
    if (action === "script") {
        await writeLaoliScript(nodeId, deps);
        return;
    }
    if (action === "optimizeScript") {
        await optimizeLaoliScript(nodeId, deps);
        return;
    }
    if (action === "assets") {
        await writeLaoliAssets(nodeId, deps);
        return;
    }
    if (action === "supplementAssets") {
        await supplementLaoliAssets(nodeId, deps);
        return;
    }
    if (action === "generateAssets") {
        await generateLaoliAssets(nodeId, deps);
        return;
    }
    if (action === "shots") {
        await writeLaoliShots(nodeId, deps);
        return;
    }
    if (action === "layoutVideos") {
        layoutLaoliVideos(nodeId, deps);
        return;
    }
    if (action === "generateVideos" || action === "generateSelectedVideos") {
        if (action === "generateSelectedVideos") {
            const latest = readProduceWorkflowLaoli(deps.getNodes().find((node) => node.id === nodeId)?.metadata);
            if (!(latest.selectedVideoGroupKeys || []).length) {
                deps.patchWorkflow(nodeId, { stage: "error", error: "请先勾选要重新生成的视频段。", statusText: "" });
                return;
            }
        }
        await generateLaoliVideos(nodeId, deps);
    }
}

function bridgeOriginalDeps(nodeId: string, deps: ProduceWorkflowLaoliRunDeps): ProduceWorkflowRunDeps {
    const virtualize = (nodes: CanvasNodeData[]) =>
        nodes.map((node) => {
            if (node.id !== nodeId) return node;
            const state = readProduceWorkflowLaoli(node.metadata);
            return {
                ...node,
                type: CanvasNodeType.ProduceWorkflow,
                metadata: { ...node.metadata, produceWorkflow: state },
            };
        });
    const realize = (nodes: CanvasNodeData[]) =>
        nodes.map((node) => {
            if (node.id !== nodeId) return node;
            const previous = readProduceWorkflowLaoli(node.metadata);
            const produced = readProduceWorkflow(node.metadata);
            const metadata = { ...(node.metadata || {}) };
            delete metadata.produceWorkflow;
            return {
                ...node,
                type: CanvasNodeType.ProduceWorkflowLaoli,
                metadata: {
                    ...metadata,
                    produceWorkflowLaoli: {
                        ...previous,
                        ...produced,
                        shots: previous.shots || [],
                        laoliAspect: previous.laoliAspect || "9:16",
                        laoliMarket: previous.laoliMarket || "domestic",
                        laoliIntensity: readLaoliIntensity(previous.laoliIntensity),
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

async function writeLaoliScript(nodeId: string, deps: ProduceWorkflowLaoliRunDeps) {
    const workflow = deps.getNodes().find((node) => node.id === nodeId);
    if (!workflow) return;
    const state = readProduceWorkflowLaoli(workflow.metadata);
    const fail = (error: string) => deps.patchWorkflow(nodeId, { stage: "error", error, statusText: "" });
    const inputs = collectProduceWorkflowInputs(nodeId, deps.getNodes(), deps.getConnections());
    const brief = (state.brief || "").trim();
    if (!brief && !inputs.texts.length && !inputs.images.length && !inputs.videos.length) {
        fail("请先填写创作需求，或把参考材料连进本节点。");
        return;
    }
    if (!deps.ensureReady("text")) return;
    if (!requireSkills(deps, nodeId, LAOLI_SCRIPT_SKILL_IDS)) return;
    const linkedScript = inputs.texts
        .map((item) => `【${item.title}】\n${item.content}`)
        .join("\n\n")
        .trim();
    if (produceOptimizesScript(state) && linkedScript) {
        await optimizeLaoliScript(nodeId, deps);
        return;
    }
    deps.patchWorkflow(nodeId, { stage: "writing_script", error: "", statusText: "正在用漫剧老李技能写剧本…" });
    const placed = upsertChatNode({
        existingId: state.scriptNodeId,
        title: "漫剧老李剧本",
        anchor: workflow,
        nodes: deps.getNodes(),
        connections: deps.getConnections(),
        linkFromIds: [...inputs.texts, ...inputs.images, ...inputs.videos].map((item) => item.id),
        textModel: deps.textModel,
        imageModel: deps.imageModel,
        skillIds: [...LAOLI_SCRIPT_SKILL_IDS],
    });
    deps.commitGraph(placed.nodes, placed.connections);
    deps.patchWorkflow(nodeId, { scriptNodeId: placed.nodeId });
    deps.setActiveNode?.(placed.nodeId);
    const prompt = flattenMessages(
        buildLaoliScriptMessages({
            brief,
            texts: inputs.texts,
            imageCount: inputs.images.length,
            videoTitles: inputs.videos.map((item) => item.title),
            textModelLabel: deps.textModelLabel,
            locks: laoliLockLine(state),
            scriptSeconds: state.scriptSeconds,
        }),
    );
    const answer = (await deps.sendChat(placed.nodeId, prompt)).trim();
    if (paused(deps)) {
        deps.patchWorkflow(nodeId, { stage: "idle", error: "", statusText: "已暂停写剧本。可再次点击「对话写剧本」继续。" });
        return;
    }
    if (!answer) {
        const chat = deps.getNodes().find((node) => node.id === placed.nodeId);
        fail(String(chat?.metadata?.errorDetails || "").trim() || "对话节点没有返回剧本。");
        return;
    }
    deps.patchWorkflow(nodeId, {
        stage: "script_ready",
        scriptNodeId: placed.nodeId,
        scriptText: answer,
        error: "",
        statusText: "剧本已写在对话节点里。确认后再整理资产。",
        assetsConfirmed: false,
        shots: [],
        episodes: [],
        episodeSource: "",
        videoLayoutKey: "",
    });
    const split = await ensureLaoliEpisodes(nodeId, answer, placed.nodeId, deps);
    if (split === null) {
        if (paused(deps)) deps.patchWorkflow(nodeId, { stage: "script_ready", error: "", statusText: "已暂停拆集。可再次点击「对话写剧本」继续。" });
        return;
    }
    if (split.length > 1) {
        deps.patchWorkflow(nodeId, { stage: "script_ready", statusText: `${formatProduceEpisodeSplitStatus(split)}确认后再整理资产。` });
    }
}

async function optimizeLaoliScript(nodeId: string, deps: ProduceWorkflowLaoliRunDeps) {
    const workflow = deps.getNodes().find((node) => node.id === nodeId);
    if (!workflow) return;
    const state = readProduceWorkflowLaoli(workflow.metadata);
    const fail = (error: string) => deps.patchWorkflow(nodeId, { stage: "error", error, statusText: "" });
    const inputs = collectProduceWorkflowInputs(nodeId, deps.getNodes(), deps.getConnections());
    const linked = inputs.texts
        .map((item) => `【${item.title}】\n${item.content}`)
        .join("\n\n")
        .trim();
    const current = produceWorkflowScript(state, deps.getNodes().find((node) => node.id === state.scriptNodeId));
    const source = linked || current;
    if (!source) {
        fail("请先把要优化的剧本连进本节点。");
        return;
    }
    if (!deps.ensureReady("text")) return;
    if (!requireSkills(deps, nodeId, LAOLI_SCRIPT_SKILL_IDS)) return;
    deps.patchWorkflow(nodeId, { stage: "writing_script", error: "", statusText: "正在优化已有剧本…" });
    const placed = upsertChatNode({
        existingId: state.scriptNodeId,
        title: "漫剧老李剧本",
        anchor: workflow,
        nodes: deps.getNodes(),
        connections: deps.getConnections(),
        linkFromIds: inputs.texts.map((item) => item.id),
        textModel: deps.textModel,
        imageModel: deps.imageModel,
        skillIds: [...LAOLI_SCRIPT_SKILL_IDS],
    });
    deps.commitGraph(placed.nodes, placed.connections);
    deps.patchWorkflow(nodeId, { scriptNodeId: placed.nodeId });
    deps.setActiveNode?.(placed.nodeId);
    const prompt = flattenMessages(
        buildLaoliOptimizeScriptMessages({
            script: source,
            brief: state.brief || "",
            locks: laoliLockLine(state),
            textModelLabel: deps.textModelLabel,
        }),
    );
    const answer = (await deps.sendChat(placed.nodeId, prompt)).trim();
    if (paused(deps)) {
        deps.patchWorkflow(nodeId, { stage: "idle", error: "", statusText: "已暂停优化剧本。可再次点击「优化已有剧本」继续。" });
        return;
    }
    if (!answer) {
        const chat = deps.getNodes().find((node) => node.id === placed.nodeId);
        fail(String(chat?.metadata?.errorDetails || "").trim() || "对话节点没有返回优化后的剧本。");
        return;
    }
    deps.patchWorkflow(nodeId, {
        stage: "script_ready",
        scriptNodeId: placed.nodeId,
        scriptText: answer,
        error: "",
        statusText: "剧本已优化。确认后再整理资产。",
        assetsConfirmed: false,
        shots: [],
        episodes: [],
        episodeSource: "",
        videoLayoutKey: "",
    });
    const split = await ensureLaoliEpisodes(nodeId, answer, placed.nodeId, deps);
    if (split === null) {
        if (paused(deps)) deps.patchWorkflow(nodeId, { stage: "script_ready", error: "", statusText: "已暂停拆集。可再次点击「优化已有剧本」继续。" });
        return;
    }
    if (split.length > 1) {
        deps.patchWorkflow(nodeId, { stage: "script_ready", statusText: `${formatProduceEpisodeSplitStatus(split)}确认后再整理资产。` });
    }
}

async function writeLaoliAssets(nodeId: string, deps: ProduceWorkflowLaoliRunDeps) {
    const workflow = deps.getNodes().find((node) => node.id === nodeId);
    if (!workflow) return;
    const state = readProduceWorkflowLaoli(workflow.metadata);
    const fail = (error: string) => deps.patchWorkflow(nodeId, { stage: "error", error, statusText: "" });
    const script = produceWorkflowScript(state, deps.getNodes().find((node) => node.id === state.scriptNodeId));
    if (!script) {
        fail("还没有剧本。请先写剧本。");
        return;
    }
    if (!deps.ensureReady("text")) return;
    if (!requireSkills(deps, nodeId, LAOLI_ASSET_SKILL_IDS)) return;
    deps.patchWorkflow(nodeId, { stage: "planning_assets", error: "", statusText: "正在用漫剧老李技能整理资产提示词…" });
    const chat = upsertChatNode({
        existingId: state.assetChatNodeId,
        title: "漫剧老李资产对话",
        anchor: deps.getNodes().find((node) => node.id === state.scriptNodeId) || workflow,
        nodes: deps.getNodes(),
        connections: deps.getConnections(),
        linkFromIds: state.scriptNodeId ? [state.scriptNodeId] : [],
        textModel: deps.textModel,
        imageModel: deps.imageModel,
        skillIds: [...LAOLI_ASSET_SKILL_IDS],
    });
    deps.commitGraph(chat.nodes, chat.connections);
    deps.patchWorkflow(nodeId, { assetChatNodeId: chat.nodeId });
    deps.setActiveNode?.(chat.nodeId);
    const answer = (
        await deps.sendChat(
            chat.nodeId,
            flattenMessages(
                withSkillHint(
                    LAOLI_ASSET_SKILL_IDS,
                    buildLaoliAssetMessages({
                        brief: state.brief || "",
                        script,
                        imageModelLabel: deps.imageModelLabel,
                        locks: laoliLockLine(state),
                        aspect: state.laoliAspect || "9:16",
                    }),
                ),
            ),
            { isolateHistory: true },
        )
    ).trim();
    if (paused(deps)) {
        deps.patchWorkflow(nodeId, { stage: "script_ready", error: "", statusText: "已暂停整理资产提示词。可再次点击「整理资产提示词」继续。" });
        return;
    }
    const assets = parseLaoliAssets(answer);
    const written = upsertTextNode({
        existingId: state.assetPlanNodeId,
        title: "漫剧老李资产提示词",
        content: assets.length ? formatProduceAssetPlan(assets) : answer || "（空）",
        anchor: deps.getNodes().find((node) => node.id === chat.nodeId) || workflow,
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
        error: "",
        statusText: `已整理 ${assets.length} 条资产。已有资产图会留在原节点，确认后再生成缺少的图。`,
    });
}

async function supplementLaoliAssets(nodeId: string, deps: ProduceWorkflowLaoliRunDeps) {
    const workflow = deps.getNodes().find((node) => node.id === nodeId);
    if (!workflow) return;
    const state = readProduceWorkflowLaoli(workflow.metadata);
    const fail = (error: string) => deps.patchWorkflow(nodeId, { stage: "error", error, statusText: "" });
    const script = produceWorkflowScript(state, deps.getNodes().find((node) => node.id === state.scriptNodeId));
    const existingAssets = state.assets || [];
    if (!script || !existingAssets.length) {
        fail("还没有剧本或资产提示词。请先写剧本并整理资产。");
        return;
    }
    if (!deps.ensureReady("text")) return;
    if (!requireSkills(deps, nodeId, LAOLI_ASSET_SKILL_IDS)) return;
    deps.patchWorkflow(nodeId, { stage: "planning_assets", error: "", statusText: "正在筛查缺失的重要角色、场景与道具，补充资产提示词…" });
    const chat = upsertChatNode({
        existingId: state.assetChatNodeId,
        title: "漫剧老李资产对话",
        anchor: deps.getNodes().find((node) => node.id === state.scriptNodeId) || workflow,
        nodes: deps.getNodes(),
        connections: deps.getConnections(),
        linkFromIds: state.scriptNodeId ? [state.scriptNodeId] : [],
        textModel: deps.textModel,
        imageModel: deps.imageModel,
        skillIds: [...LAOLI_ASSET_SKILL_IDS],
    });
    deps.commitGraph(chat.nodes, chat.connections);
    deps.patchWorkflow(nodeId, { assetChatNodeId: chat.nodeId });
    deps.setActiveNode?.(chat.nodeId);
    const answer = (
        await deps.sendChat(
            chat.nodeId,
            flattenMessages(buildProduceSupplementAssetMessages({ brief: state.brief || "", script, assets: existingAssets, imageModelLabel: deps.imageModelLabel })),
            { isolateHistory: true },
        )
    ).trim();
    if (paused(deps)) {
        deps.patchWorkflow(nodeId, { stage: "assets_planned", error: "", statusText: "已暂停补充资产提示词。可再次点击「补充资产提示词」继续。" });
        return;
    }
    const parsed = parseProduceAssets(answer).length ? parseProduceAssets(answer) : parseLaoliAssets(answer);
    if (!parsed.length) {
        fail("补充资产没有解析出可用条目。请看资产对话后重试。");
        return;
    }
    const seen = new Set(existingAssets.map((asset) => produceAssetMatchKey(asset.title)));
    const added = parsed.filter((asset) => {
        const key = produceAssetMatchKey(asset.title);
        if (!key || seen.has(key)) return false;
        seen.add(key);
        return true;
    });
    const merged = collapseProduceAssets([...existingAssets, ...added]);
    const written = upsertTextNode({
        existingId: state.assetPlanNodeId,
        title: "漫剧老李资产提示词",
        content: formatProduceAssetPlan(merged),
        anchor: deps.getNodes().find((node) => node.id === chat.nodeId) || workflow,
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
}

async function generateLaoliAssets(nodeId: string, deps: ProduceWorkflowLaoliRunDeps) {
    const workflow = deps.getNodes().find((node) => node.id === nodeId);
    if (!workflow) return;
    const state = readProduceWorkflowLaoli(workflow.metadata);
    const fail = (error: string) => deps.patchWorkflow(nodeId, { stage: "error", error, statusText: "" });
    const assets = state.assets || [];
    if (!assets.length) {
        fail("还没有资产提示词。");
        return;
    }
    if (!deps.ensureReady("image")) return;
    const inputs = collectProduceWorkflowInputs(nodeId, deps.getNodes(), deps.getConnections());
    const styleTemplateId = (state.styleTemplateId || "").trim();
    deps.patchWorkflow(nodeId, {
        stage: "generating_assets",
        error: "",
        statusText: state.reviewPlan?.status === "awaiting_assets" ? "正在重新生成审片相关资产图，原图会留在节点叠压里…" : "正在用当前生图模型出资产图…",
        assetsConfirmed: false,
    });
    const previousIds = state.assetNodeIds || [];
    // 画布别处认领来的资产图单独记账：认领后 id 会进 assetNodeIds，
    // 下一轮再点「确认并生成资产图」时不能因为 previousIds 包含它就被搬进资产区或改写。
    const foreignIds = new Set<string>(state.foreignAssetIds || []);
    const used = new Set<string>();
    const assetNodeIds: string[] = [];
    let nodes = deps.getNodes();
    let connections = deps.getConnections();
    const anchor = nodes.find((node) => node.id === state.assetPlanNodeId) || workflow;
    const imageSpec = NODE_DEFAULT_SIZE[CanvasNodeType.Image];
    for (let index = 0; index < assets.length; index += 1) {
        const asset = assets[index];
        const size = nodeSizeFromRatio(asset.size, imageSpec.width, imageSpec.height) || { width: imageSpec.width, height: imageSpec.height };
        const reusable = findReusableAssetNode(nodes, asset, used, previousIds);
        if (reusable) {
            used.add(reusable.id);
            // 画布别处已经有这张资产图：只认领 id，后面铺视频时原地连线。
            // 不改标题、提示词、尺寸和坐标，删除本工作流时才不会连带改掉或框掉原资产。
            if (foreignIds.has(reusable.id) || !previousIds.includes(reusable.id)) {
                foreignIds.add(reusable.id);
                assetNodeIds.push(reusable.id);
                continue;
            }
            nodes = nodes.map((node) => {
                if (node.id !== reusable.id) return node;
                const keepMedia = nodeHasMedia(node);
                const sized = applyNodeConfigPatch(
                    {
                        ...node,
                        title: asset.title,
                        metadata: {
                            ...node.metadata,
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
                return { ...sized, title: asset.title, width: size.width, height: size.height };
            });
            assetNodeIds.push(reusable.id);
            continue;
        }
        const [slot] = planRightwardChainSlots({
            source: { position: anchor.position, width: anchor.width, height: anchor.height },
            sizes: [size],
            occupied: collectCanvasOccupied(nodes),
            gap: GAP,
        });
        const created = {
            ...applyNodeConfigPatch(
                createCanvasNode(CanvasNodeType.Image, slot, {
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
            width: size.width,
            height: size.height,
        };
        nodes = [...nodes, created];
        assetNodeIds.push(created.id);
    }
    const leftoverIds = previousIds.filter((id) => !used.has(id) && !nodeHasMedia(nodes.find((node) => node.id === id)));
    if (leftoverIds.length) {
        const remove = new Set(leftoverIds);
        nodes = nodes.filter((node) => !remove.has(node.id));
        connections = connections.filter((item) => !remove.has(item.fromNodeId) && !remove.has(item.toNodeId));
    }
    for (const imageId of assetNodeIds) {
        if (state.assetPlanNodeId) connections = connections.filter((item) => !(item.fromNodeId === state.assetPlanNodeId && item.toNodeId === imageId));
        for (const inputImage of inputs.images) connections = connections.filter((item) => !(item.fromNodeId === inputImage.id && item.toNodeId === imageId));
    }
    const latestReviewState = readProduceWorkflowLaoli(deps.getNodes().find((item) => item.id === nodeId)?.metadata);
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
    const reviewForceBefore = new Map<string, string>();
    const missingAssets = assets
        .map((asset, assetIndex) => ({ asset, imageId: assetNodeIds[assetIndex] }))
        .filter((item) => {
            if (!item.imageId) return false;
            const current = deps.getNodes().find((node) => node.id === item.imageId);
            const force = reviewForceKeys.has(produceAssetMatchKey(item.asset.title)) && !foreignIds.has(item.imageId);
            if (force) {
                reviewForceBefore.set(item.imageId, mediaFingerprint(current));
                return true;
            }
            return !produceAssetMediaReady(current);
        });
    if (!missingAssets.length) {
        const reviewWaiting = readProduceWorkflowLaoli(deps.getNodes().find((item) => item.id === nodeId)?.metadata).reviewPlan?.status === "awaiting_assets";
        deps.patchWorkflow(nodeId, {
            stage: "assets_ready",
            assetsConfirmed: false,
            error: "",
            statusText: reviewWaiting ? "审片相关资产图已重新生成，原图留在节点叠压里。请检查后点「资产已确认」，确认后会只改受影响镜头并重铺对应视频提示词，视频请你手动生成。" : "已有资产图都留在原节点里，没有重新出图。请检查后点「资产已确认」。",
        });
        return;
    }
    deps.patchWorkflow(nodeId, {
        statusText: reviewForceKeys.size
            ? `正在重新生成 ${missingAssets.length} 张审片相关资产图，原图留在节点叠压里：${missingAssets.map((item) => item.asset.title).join("、")}`
            : `已有 ${assets.length - missingAssets.length} 张资产图留在原节点，只补 ${missingAssets.length} 张：${missingAssets.map((item) => item.asset.title).join("、")}`,
    });
    for (let index = 0; index < missingAssets.length; index += PRODUCE_ASSET_GENERATE_BATCH) {
        if (paused(deps)) {
            deps.patchWorkflow(nodeId, { stage: "generating_assets", error: "", statusText: "已暂停出资产图。可再次点击「确认并生成资产图」继续。" });
            return;
        }
        const batch = missingAssets.slice(index, index + PRODUCE_ASSET_GENERATE_BATCH).filter((item) => item.imageId && !reviewAssetAlreadyFresh(deps.getNodes(), item.imageId, reviewForceBefore));
        await Promise.all(
            batch.map(async (item) => {
                if (reviewAssetAlreadyFresh(deps.getNodes(), item.imageId, reviewForceBefore)) return;
                deps.setActiveNode?.(item.imageId);
                await deps.generateNode(item.imageId, "image", item.asset.prompt);
                await waitSettled(deps.getNodes, item.imageId, 30_000);
            }),
        );
    }
    if (paused(deps)) {
        deps.patchWorkflow(nodeId, { stage: "generating_assets", error: "", statusText: "已暂停出资产图。可再次点击「确认并生成资产图」继续。" });
        return;
    }
    const missing = assets.filter((asset, assetIndex) => {
        const imageId = assetNodeIds[assetIndex];
        if (!produceAssetMediaReady(deps.getNodes().find((node) => node.id === imageId))) return true;
        return Boolean(imageId) && reviewForceBefore.has(imageId) && !reviewAssetAlreadyFresh(deps.getNodes(), imageId, reviewForceBefore);
    });
    if (missing.length) {
        deps.patchWorkflow(nodeId, {
            stage: "error",
            assetsConfirmed: false,
            error: `还有资产图未齐：${missing.map((asset) => asset.title).join("、")}。可手动重新生成或替换图片。`,
            statusText: "",
        });
        return;
    }
    const reviewWaiting = readProduceWorkflowLaoli(deps.getNodes().find((item) => item.id === nodeId)?.metadata).reviewPlan?.status === "awaiting_assets";
    deps.patchWorkflow(nodeId, {
        stage: "assets_ready",
        assetsConfirmed: false,
        error: "",
        statusText: reviewWaiting ? "审片相关资产图已重新生成，原图留在节点叠压里。请检查后点「资产已确认」，确认后会只改受影响镜头并重铺对应视频提示词，视频请你手动生成。" : "资产图已出。请检查后点「资产已确认」。",
    });
}

async function analyzeLaoliReview(nodeId: string, deps: ProduceWorkflowLaoliRunDeps) {
    const workflow = deps.getNodes().find((node) => node.id === nodeId);
    if (!workflow) return;
    const state = readProduceWorkflowLaoli(workflow.metadata);
    const fail = (error: string) => deps.patchWorkflow(nodeId, { stage: "error", error, statusText: "" });
    const shots = state.shots || [];
    const videos = laoliReviewVideoRows(state);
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
    const scriptNode = deps.getNodes().find((node) => node.id === state.scriptNodeId);
    const reply = (await deps.askText(nodeId, buildLaoliReviewMessages({
        script: produceWorkflowScript(state, scriptNode),
        assets: state.assets || [],
        videos,
        notes: state.reviewNotes || {},
    }), undefined, deps.signal)).trim();
    if (paused(deps)) {
        deps.patchWorkflow(nodeId, { stage: state.stage || "videos_ready", error: "", statusText: "已暂停整理审片清单。可再次点击「整理改动清单」继续。" });
        return;
    }
    const plan = parseLaoliReviewPlan(reply, state, scriptNode, parseLaoliShots, parseLaoliAssets);
    if ("error" in plan) {
        fail(plan.error);
        return;
    }
    deps.patchWorkflow(nodeId, { reviewPlan: plan, error: "", statusText: `${plan.summary} 请核对改动清单后点「确认并执行改动」。` });
}

async function applyLaoliReview(nodeId: string, deps: ProduceWorkflowLaoliRunDeps) {
    const workflow = deps.getNodes().find((node) => node.id === nodeId);
    if (!workflow) return;
    const state = readProduceWorkflowLaoli(workflow.metadata);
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
        deps.patchWorkflow(nodeId, { scriptText: plan.scriptText, episodes: [], episodeSource: "", videoLayoutKey: "" });
        const scriptNode = deps.getNodes().find((node) => node.id === state.episodeNodeId);
        if (scriptNode?.type === CanvasNodeType.Text) {
            const written = upsertTextNode({
                existingId: state.episodeNodeId,
                title: scriptNode.title || "漫剧老李分集",
                content: plan.scriptText,
                anchor: deps.getNodes().find((node) => node.id === state.scriptNodeId) || workflow,
                nodes: deps.getNodes(),
                connections: deps.getConnections(),
                linkFromIds: state.scriptNodeId ? [state.scriptNodeId] : [],
                textModel: deps.textModel,
            });
            deps.commitGraph(written.nodes, written.connections);
        }
        const split = await ensureLaoliEpisodes(nodeId, plan.scriptText, state.scriptNodeId, deps);
        if (split === null) {
            if (paused(deps)) deps.patchWorkflow(nodeId, { stage: state.stage || "videos_ready", error: "", statusText: "已暂停拆集。可再次点击「确认并执行改动」继续。" });
            return;
        }
    }
    if (plan.needsAssetConfirm) {
        const assets = plan.assets?.length ? plan.assets : state.assets || [];
        if (state.assetPlanNodeId) {
            const written = upsertTextNode({
                existingId: state.assetPlanNodeId,
                title: "漫剧老李资产提示词",
                content: formatProduceAssetPlan(assets),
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
        await generateLaoliAssets(nodeId, deps);
        return;
    }
    await finishLaoliReviewVideos(nodeId, deps);
}

async function finishLaoliReviewVideos(nodeId: string, deps: ProduceWorkflowLaoliRunDeps) {
    const state = readProduceWorkflowLaoli(deps.getNodes().find((node) => node.id === nodeId)?.metadata);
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
    const shots = applyProduceReviewShotPatches(state.shots || [], plan.shotPatches);
    if (!shots.length) {
        fail("还没有分镜。");
        return;
    }
    const missingBlocking = shots.filter((shot) => !String(shot.blocking || "").trim()).map((shot) => shot.no);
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
    const workflow = deps.getNodes().find((node) => node.id === nodeId);
    if (state.shotPlanNodeId && workflow) {
        const written = upsertTextNode({
            existingId: state.shotPlanNodeId,
            title: "漫剧老李分镜",
            content: formatLaoliShotPlan(shots),
            anchor: workflow,
            nodes: deps.getNodes(),
            connections: deps.getConnections(),
            linkFromIds: [state.scriptNodeId].filter((id): id is string => Boolean(id)),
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
    layoutLaoliVideos(nodeId, deps);
    const afterLayout = readProduceWorkflowLaoli(deps.getNodes().find((node) => node.id === nodeId)?.metadata);
    if (afterLayout.stage === "error" || paused(deps)) return;
    const videoNos = laoliShotNosToVideoNos(groups, shotNos).join("、");
    deps.patchWorkflow(nodeId, {
        reviewPlan: { ...plan, status: "applied" },
        selectedVideoGroupKeys: partial ? keys : [],
        stage: "videos_planned",
        error: "",
        statusText: partial
            ? `已按审片清单只改第${videoNos}段的分镜和视频提示词，原视频留在节点叠压里。受影响的段已勾选，请检查后点「只重出勾选段」。未点名的视频段保持不变。`
            : `已按审片清单改好第${videoNos}段的分镜和视频提示词，原视频留在节点叠压里。请检查后点「确认生成视频」。`,
    });
}

async function writeLaoliShots(nodeId: string, deps: ProduceWorkflowLaoliRunDeps) {
    const workflow = deps.getNodes().find((node) => node.id === nodeId);
    if (!workflow) return;
    const state = readProduceWorkflowLaoli(workflow.metadata);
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
    const skillIds = laoliShotSkillIds(script, state.laoliIntensity);
    if (!requireSkills(deps, nodeId, skillIds)) return;
    const episodes = await ensureLaoliEpisodes(nodeId, script, state.scriptNodeId, deps);
    if (episodes === null) {
        if (paused(deps)) deps.patchWorkflow(nodeId, { stage: "assets_ready", error: "", statusText: "已暂停拆集。可再次点击「写分镜」继续。" });
        return;
    }
    const jobs = episodes.length > 1 ? episodes : [{ no: 1, title: "", script }];
    deps.patchWorkflow(nodeId, {
        stage: "planning_shots",
        error: "",
        statusText: jobs.length > 1 ? `正在分别写 ${jobs.length} 集漫剧老李分镜…` : "正在用漫剧老李技能写分镜…",
    });
    const chat = upsertChatNode({
        existingId: state.shotChatNodeId,
        title: "漫剧老李分镜对话",
        anchor: deps.getNodes().find((node) => node.id === state.assetPlanNodeId) || workflow,
        nodes: deps.getNodes(),
        connections: deps.getConnections(),
        linkFromIds: [state.scriptNodeId, state.assetPlanNodeId, ...(state.assetNodeIds || [])].filter((id): id is string => Boolean(id)),
        textModel: deps.textModel,
        imageModel: deps.imageModel,
        skillIds: [...skillIds],
    });
    deps.commitGraph(chat.nodes, chat.connections);
    deps.patchWorkflow(nodeId, { shotChatNodeId: chat.nodeId });
    deps.setActiveNode?.(chat.nodeId);
    const shots: ProduceWorkflowShot[] = [];
    let nextNo = 1;
    try {
        for (const episode of jobs) {
            if (paused(deps)) {
                deps.patchWorkflow(nodeId, { stage: "assets_ready", error: "", statusText: "已暂停写分镜。可再次点击「写分镜」继续。" });
                return;
            }
            if (jobs.length > 1) deps.patchWorkflow(nodeId, { statusText: `正在写${episode.title || `第${episode.no}集`}漫剧老李分镜…` });
            const answer = (
                await deps.sendChat(
                    chat.nodeId,
                    flattenMessages(
                        withSkillHint(
                            skillIds,
                            buildLaoliShotMessages({
                                brief: state.brief || "",
                                script: episode.script,
                                assets: state.assets || [],
                                locks: laoliLockLine(state),
                                episodeLabel: jobs.length > 1 ? episode.title || `第${episode.no}集` : "",
                            }),
                        ),
                    ),
                )
            ).trim();
            if (paused(deps)) {
                deps.patchWorkflow(nodeId, { stage: "assets_ready", error: "", statusText: "已暂停写分镜。可再次点击「写分镜」继续。" });
                return;
            }
            const parsed = parseLaoliShots(answer);
            if (!parsed.length) {
                fail(`${jobs.length > 1 ? episode.title || `第${episode.no}集` : "分镜"}没有解析出可用镜头。请看分镜对话后重试。`);
                deps.patchWorkflow(nodeId, { shotChatNodeId: chat.nodeId });
                return;
            }
            const issues = laoliShotIssues(parsed);
            if (issues.length) {
                fail(`${issues.slice(0, 3).join("；")}。请重新点「写分镜」。`);
                deps.patchWorkflow(nodeId, { shotChatNodeId: chat.nodeId, shots: parsed });
                return;
            }
            for (const shot of parsed) shots.push(jobs.length > 1 ? { ...shot, no: nextNo++, episode: episode.no } : shot);
        }
    } catch (error) {
        if (paused(deps)) {
            deps.patchWorkflow(nodeId, { stage: "assets_ready", error: "", statusText: "已暂停写分镜。可再次点击「写分镜」继续。" });
            return;
        }
        fail(error instanceof Error ? error.message : "漫剧老李分镜失败");
        return;
    }
    const written = upsertTextNode({
        existingId: state.shotPlanNodeId,
        title: "漫剧老李分镜",
        content: formatLaoliShotPlan(shots),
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
        shots,
        videoLayoutKey: "",
        error: "",
        statusText: `已写出 ${shots.length} 镜。先选合镜方式，再点「铺视频链路」。视频链路按镜头顺序连续往下铺。`,
    });
}

function layoutLaoliVideos(nodeId: string, deps: ProduceWorkflowLaoliRunDeps) {
    const workflow = deps.getNodes().find((node) => node.id === nodeId);
    if (!workflow) return;
    const state = readProduceWorkflowLaoli(workflow.metadata);
    const fail = (error: string) => deps.patchWorkflow(nodeId, { stage: "error", error, statusText: "" });
    if (!state.assetsConfirmed) {
        fail("请先确认资产图。");
        return;
    }
    const shots = state.shots || [];
    if (!shots.length) {
        fail("还没有分镜。");
        return;
    }
    const assets = state.assets || [];
    const assetNodeIds = state.assetNodeIds || [];
    if (!assets.length || assetNodeIds.length !== assets.length || assetNodeIds.some((id) => !produceAssetMediaReady(deps.getNodes().find((node) => node.id === id)))) {
        fail("资产图还没齐，不能铺视频链路。");
        return;
    }
    const groups = groupProduceShotsForVideo(state);
    if (!groups.length) {
        fail("还没有可铺的视频镜头。");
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
    deps.patchWorkflow(nodeId, { stage: "laying_out_videos", error: "", statusText: `正在铺漫剧老李视频链路（${groups.length} 段 / ${shots.length} 镜）…` });
    const videoSpec = NODE_DEFAULT_SIZE[CanvasNodeType.Video];
    const previousIds = state.videoNodeIds || [];
    const previousNodes = previousIds.map((id) => deps.getNodes().find((node) => node.id === id)).filter((node): node is CanvasNodeData => Boolean(node && node.type === CanvasNodeType.Video));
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
            const existing = previousNodes.find((node) => !usedPrevious.has(node.id) && (node.id === previousIds[index] || node.title === group.title));
            if (partialMode && !selectedSet.has(groupKey)) {
                if (existing) {
                    usedPrevious.add(existing.id);
                    videoNodeIds.push(existing.id);
                    continue;
                }
            }
            const seconds = deps.clampVideoSeconds ? deps.clampVideoSeconds(group.seconds) : group.seconds;
            const position = { x: baseSlot.x, y: baseSlot.y + index * (videoSpec.height + 36) };
            const target = existing ?? createCanvasNode(CanvasNodeType.Video, position, { status: "idle" });
            const graph = existing ? nodes : [...nodes, target];
            if (!existing) nodes = graph;
            const matched = matchGroupAssets(group.shots, assets, assetNodeIds);
            const matchedVoices = voicesForShots(group.shots, assets, voices);
            connections = bindReferences(target.id, matched.map((item) => item.id), matchedVoices.map((voice) => voice.id), assetNodeIds, voices.map((voice) => voice.id), connections, graph);
            const prompt = buildLaoliVideoPrompt(group.shots, matched, matchedVoices, target, graph, connections, state);
            if (existing) {
                usedPrevious.add(existing.id);
                const layoutChanged = existing.title !== group.title || existing.metadata?.prompt !== prompt || existing.metadata?.seconds !== seconds || Boolean(deps.videoModel && existing.metadata?.model !== deps.videoModel);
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
                                  ...(layoutChanged && !partialMode && !reviewing ? { content: "", storageKey: undefined, thumbnailContent: "", thumbnailStorageKey: undefined, status: "idle" as const, errorDetails: undefined } : {}),
                              },
                          }
                        : node,
                );
                videoNodeIds.push(existing.id);
                if (reviewing) nodes = nodes.map((node) => (node.id === existing.id ? seedProduceAssetImageStack(node) : node));
            } else {
                nodes = nodes.map((node) =>
                    node.id === target.id
                        ? {
                              ...target,
                              title: group.title,
                              metadata: { ...target.metadata, prompt, composerContent: prompt, promptSyncAt: Date.now(), seconds, styleTemplateId: styleTemplateId || undefined, ...(deps.videoModel ? { model: deps.videoModel } : {}) },
                          }
                        : node,
                );
                videoNodeIds.push(target.id);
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
        videoLayoutKey: laoliLayoutSignature(state, produceVideoLayoutSignature(groups)),
        error: "",
        statusText: reviewing
            ? `已铺好 ${groups.length} 段视频链路（${shots.length} 镜），原视频留在节点叠压里。请检查提示词与时长，确认后再生成视频。`
            : `已铺好 ${groups.length} 段视频链路（${shots.length} 镜）。请检查提示词与时长，确认后再生成视频。`,
    });
}

async function generateLaoliVideos(nodeId: string, deps: ProduceWorkflowLaoliRunDeps) {
    const workflow = deps.getNodes().find((node) => node.id === nodeId);
    if (!workflow) return;
    const state = readProduceWorkflowLaoli(workflow.metadata);
    const fail = (error: string) => deps.patchWorkflow(nodeId, { stage: "error", error, statusText: "" });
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
    const groups = groupProduceShotsForVideo(state);
    const plannedIds = state.videoNodeIds || [];
    const plannedNodes = plannedIds.map((id) => deps.getNodes().find((node) => node.id === id));
    if (!plannedIds.length || plannedNodes.some((node) => !node || node.type !== CanvasNodeType.Video) || plannedNodes.length !== groups.length) {
        fail("请先点「铺视频链路」，检查提示词与时长后再生成视频。");
        return;
    }
    if (state.videoLayoutKey !== laoliLayoutSignature(state, produceVideoLayoutSignature(groups))) {
        fail("分镜、画幅或合镜设置已变化，请先重新点「铺视频链路」。");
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
            const groupKey = produceVideoGroupKey(groups[index]);
            if (partialMode && !selectedSet.has(groupKey)) continue;
            if (paused(deps)) {
                const done = plannedIds.filter((id) => produceAssetMediaReady(deps.getNodes().find((node) => node.id === id))).length;
                deps.patchWorkflow(nodeId, { stage: "generating_videos", error: "", statusText: `已暂停出视频。已完成 ${done}/${groups.length}，可再次点击「确认生成视频」继续。` });
                return;
            }
            const video = deps.getNodes().find((node) => node.id === plannedIds[index]);
            if (!video || video.type !== CanvasNodeType.Video) throw new Error("视频节点已被移除，请重新铺视频链路。");
            const matched = matchGroupAssets(groups[index].shots, state.assets || [], state.assetNodeIds || []);
            const prompt = buildLaoliVideoPrompt(groups[index].shots, matched, voicesForShots(groups[index].shots, state.assets || [], voices), video, deps.getNodes(), deps.getConnections(), state);
            if (prompt !== video.metadata?.composerContent) throw new Error("资产连线或提示词已变化，请重新铺视频链路。");
            if (!partialMode && resumeVideos && produceAssetMediaReady(deps.getNodes().find((node) => node.id === video.id))) continue;
            deps.setActiveNode?.(video.id);
            deps.patchWorkflow(nodeId, { statusText: `正在生成视频 ${index + 1}/${groups.length}：${groups[index].title}` });
            await deps.generateNode(video.id, "video", prompt);
            if (paused(deps)) {
                const done = plannedIds.filter((id) => produceAssetMediaReady(deps.getNodes().find((node) => node.id === id))).length;
                deps.patchWorkflow(nodeId, { stage: "generating_videos", error: "", statusText: `已暂停出视频。已完成 ${done}/${groups.length}，可再次点击「确认生成视频」继续。` });
                return;
            }
            const settled = await waitSettled(deps.getNodes, video.id);
            if (!produceAssetMediaReady(settled)) {
                fail(`「${groups[index].title}」生成失败。`);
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
    deps.patchWorkflow(nodeId, { stage: "videos_ready", videoNodeIds: plannedIds, error: "", statusText: "视频已出，可以创建视频合并。" });
}

async function ensureLaoliEpisodes(nodeId: string, script: string, scriptNodeId: string | undefined, deps: ProduceWorkflowLaoliRunDeps): Promise<ProduceWorkflowEpisode[] | null> {
    const state = readProduceWorkflowLaoli(deps.getNodes().find((node) => node.id === nodeId)?.metadata);
    const needed = produceEpisodeCount(script);
    if (!produceScriptNeedsEpisodeSplit(script)) {
        if (state.episodes?.length || state.episodeSource) deps.patchWorkflow(nodeId, { episodes: [], episodeSource: "" });
        return [];
    }
    if (state.episodeSource === script && produceEpisodesCoverScript(state.episodes || [], script)) return state.episodes || [];
    if (!deps.ensureReady("text")) return null;
    deps.patchWorkflow(nodeId, { statusText: `剧本约 ${estimateProduceScriptSeconds(script)} 秒，超过单集 ${PRODUCE_SINGLE_EPISODE_SECONDS} 秒，正在拆成 ${needed} 集…`, error: "" });
    const workflow = deps.getNodes().find((node) => node.id === nodeId);
    if (!workflow) return null;
    const placed = upsertTextNode({
        existingId: state.episodeNodeId,
        title: "漫剧老李分集",
        content: "",
        anchor: deps.getNodes().find((node) => node.id === scriptNodeId) || workflow,
        nodes: deps.getNodes(),
        connections: deps.getConnections(),
        linkFromIds: scriptNodeId ? [scriptNodeId] : [],
        textModel: deps.textModel,
    });
    deps.commitGraph(placed.nodes, placed.connections);
    const answer = (await deps.askText(placed.nodeId, buildProduceEpisodeSplitMessages(script, needed), (streamed) => streamText(deps, placed.nodeId, streamed), deps.signal)).trim();
    if (paused(deps)) return null;
    const episodes = parseProduceEpisodes(answer);
    const normalized = episodes.length >= needed ? renumberProduceEpisodes(episodes) : [];
    const written = upsertTextNode({
        existingId: placed.nodeId,
        title: "漫剧老李分集",
        content: normalized.length ? formatProduceEpisodePlan(normalized) : answer || "（空）",
        anchor: workflow,
        nodes: deps.getNodes(),
        connections: deps.getConnections(),
        linkFromIds: scriptNodeId ? [scriptNodeId] : [],
        textModel: deps.textModel,
    });
    deps.commitGraph(written.nodes, written.connections);
    if (!normalized.length || !produceEpisodesCoverScript(normalized, script)) {
        deps.patchWorkflow(nodeId, { stage: "error", error: "分集没有拆完整。请再点一次当前步骤。", statusText: "", episodeNodeId: written.nodeId });
        return null;
    }
    deps.patchWorkflow(nodeId, { episodes: normalized, episodeSource: script, episodeNodeId: written.nodeId });
    return normalized;
}

function buildLaoliVideoPrompt(
    shots: ProduceWorkflowShot[],
    assets: Array<ProduceWorkflowAsset & { id: string }>,
    voices: ProduceWorkflowVoice[],
    video: CanvasNodeData,
    nodes: CanvasNodeData[],
    connections: CanvasConnection[],
    state: CanvasProduceWorkflowLaoliState,
) {
    const references = buildNodeMentionReferences(video, nodes, connections);
    const labels = new Map(references.filter((ref) => ref.kind === "image").map((ref) => [ref.nodeId, ref.label]));
    const audioLabels = new Map(references.filter((ref) => ref.kind === "audio").map((ref) => [ref.nodeId, ref.label]));
    const { locks: assetLocks } = collectProduceAssetImageLocks(assets, labels);
    const bindings = assets.map((asset) => {
        const label = labels.get(asset.id);
        if (!label) throw new Error(`资产「${asset.title}」缺少有效图片或连线，请检查资产图并重新铺视频链路。`);
        return `${label}（${asset.title}）`;
    });
    const body = shots
        .map((shot) => {
            const blocking = String(shot.blocking || "").trim();
            const text = produceIncludesBlockingPrompt(state) && blocking ? `【人物站位】${blocking}\n${shot.prompt}` : shot.prompt;
            return lockProduceCharacterMentions(text, assetLocks);
        })
        .join("\n\n");
    const intensity = readLaoliIntensity(state.laoliIntensity);
    const header = [`【画幅】${state.laoliAspect || "9:16"}`, intensity ? `【动作强度】${laoliIntensityTitle(intensity)}\n${laoliIntensityWriting(intensity)}` : "", bindings.length ? `【参考素材绑定】${bindings.join("、")}` : ""].filter(Boolean).join("\n");
    const voiceLines = voices.map((voice) => {
        const label = audioLabels.get(voice.id);
        if (!label) throw new Error(`角色「${voice.owner}」的音色缺少有效音频或连线，请检查后重新铺视频链路。`);
        return formatProduceVoiceBinding(label, voice.owner);
    });
    const filteredBody = filterProduceVoiceDescriptions(body, voices);
    const prompt = [header, voiceLines.length ? `参考音色：\n${voiceLines.join("\n")}` : "", filteredBody, "【约束】画面不要字幕，不要水印。声音不要配乐，不要旁白。"].filter(Boolean).join("\n");
    return withProduceVideoComplianceSuffix(prompt);
}

function matchGroupAssets(shots: ProduceWorkflowShot[], assets: ProduceWorkflowAsset[], ids: string[]) {
    return flattenPlanShotAssetRefs(planShotAssets(shots, assets, ids));
}

function voicesForShots(shots: ProduceWorkflowShot[], assets: ProduceWorkflowAsset[], voices: ProduceWorkflowVoice[]) {
    if (!voices.length) return [];
    const text = shots.map((shot) => `${shot.title}\n${shot.prompt}\n${shot.blocking || ""}\n${shot.assetTitles.join("、")}`).join("\n");
    const characterNames = assets.filter((asset) => asset.role === "character").map((asset) => produceAssetOwnerKey(asset.title) || asset.title);
    return voices.filter((voice) => {
        const keys = [voice.owner, produceAssetOwnerKey(voice.owner), ...characterNames.filter((name) => produceAssetMatchKey(name) === produceAssetMatchKey(voice.owner))]
            .map((name) => String(name || "").trim())
            .filter(Boolean);
        return keys.some((name) => text.includes(name));
    });
}

function bindReferences(targetId: string, matchedAssetIds: string[], matchedVoiceIds: string[], assetNodeIds: string[], voiceNodeIds: string[], connections: CanvasConnection[], nodes: CanvasNodeData[]) {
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

function mediaFingerprint(node: CanvasNodeData | undefined) {
    return `${node?.metadata?.primaryImageId || ""}|${node?.metadata?.storageKey || ""}|${String(node?.metadata?.content || "").slice(0, 96)}`;
}

function reviewAssetAlreadyFresh(nodes: CanvasNodeData[], imageId: string, forceBefore: Map<string, string>) {
    const node = nodes.find((item) => item.id === imageId);
    if (!produceAssetMediaReady(node)) return false;
    const before = forceBefore.get(imageId);
    if (before == null) return true;
    return mediaFingerprint(node) !== before;
}

function nodeHasMedia(node: CanvasNodeData | undefined) {
    if (!node) return false;
    const slotReady = (slot: { content?: string; storageKey?: string; thumbnailContent?: string; thumbnailStorageKey?: string } | undefined) =>
        Boolean(String(slot?.content || "").trim() || String(slot?.storageKey || "").trim() || String(slot?.thumbnailContent || "").trim() || String(slot?.thumbnailStorageKey || "").trim());
    if (slotReady(node.metadata)) return true;
    return (node.metadata?.images || []).some((image) => slotReady(image));
}

function findReusableAssetNode(nodes: CanvasNodeData[], asset: ProduceWorkflowAsset, used: Set<string>, preferredIds: string[]) {
    const images = nodes.filter((node) => {
        if (node.type !== CanvasNodeType.Image || used.has(node.id)) return false;
        const title = node.title || "";
        if (produceAssetMatchKey(title) && produceAssetMatchKey(title) === produceAssetMatchKey(asset.title)) return true;
        return asset.role === "character" && produceAssetMatchKey(produceAssetOwnerKey(title)) === produceAssetMatchKey(produceAssetOwnerKey(asset.title));
    });
    const preferred = new Set(preferredIds);
    return images.find((node) => preferred.has(node.id) && nodeHasMedia(node)) || images.find((node) => nodeHasMedia(node)) || images.find((node) => preferred.has(node.id)) || images[0];
}

function requireSkills(deps: ProduceWorkflowLaoliRunDeps, nodeId: string, ids: readonly string[]) {
    ensureManjuLaoliSkillsInstalled();
    const missing = missingManjuLaoliSkills(ids);
    if (!missing.length) return true;
    deps.patchWorkflow(nodeId, { stage: "error", error: `漫剧老李技能未就绪：${missing.join("、")}。请刷新页面后再试。`, statusText: "" });
    return false;
}

function withSkillHint(ids: readonly string[], messages: AiTextMessage[]) {
    const hint = chatSkillsSystemHint([...ids]);
    return hint ? [{ role: "system" as const, content: hint }, ...messages] : messages;
}

function flattenMessages(messages: AiTextMessage[]) {
    return messages
        .map((message) => (typeof message.content === "string" ? message.content : message.content.map((part) => (part.type === "text" ? part.text : "")).join("\n")))
        .filter(Boolean)
        .join("\n\n");
}

function streamText(deps: ProduceWorkflowLaoliRunDeps, nodeId: string, streamed: string) {
    const nodes = deps.getNodes().map((node) => (node.id === nodeId ? { ...node, metadata: { ...node.metadata, content: streamed, status: "loading" as const } } : node));
    deps.commitGraph(nodes, deps.getConnections());
}

function upsertChatNode(input: { existingId?: string; title: string; anchor: CanvasNodeData; nodes: CanvasNodeData[]; connections: CanvasConnection[]; linkFromIds: string[]; textModel: string; imageModel: string; skillIds: string[] }) {
    const existing = input.existingId ? input.nodes.find((node) => node.id === input.existingId) : undefined;
    if (existing && existing.type === CanvasNodeType.Chat) {
        const nodes = input.nodes.map((node) =>
            node.id === existing.id
                ? { ...node, title: input.title, metadata: { ...node.metadata, model: input.textModel || node.metadata?.model, imageModel: input.imageModel || node.metadata?.imageModel, chatTextEnabled: true, chatImageEnabled: false, chatSkillIds: input.skillIds } }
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

function upsertTextNode(input: { existingId?: string; title: string; content: string; anchor: CanvasNodeData; nodes: CanvasNodeData[]; connections: CanvasConnection[]; linkFromIds: string[]; textModel?: string }) {
    const existing = input.existingId ? input.nodes.find((node) => node.id === input.existingId) : undefined;
    if (existing && existing.type === CanvasNodeType.Text) {
        const nodes = input.nodes.map((node) =>
            node.id === existing.id
                ? { ...node, title: input.title, metadata: { ...node.metadata, content: input.content, prompt: input.content, composerContent: input.content, status: "success" as const, ...(input.textModel ? { model: input.textModel } : {}) } }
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

function connect(fromNodeId: string, toNodeId: string, nodes: CanvasNodeData[], connections: CanvasConnection[]) {
    const existing = new Set(connections.map((item) => `${item.fromNodeId}->${item.toNodeId}`));
    const pairs = resolveConnectionPairs(fromNodeId, toNodeId, nodes, "source");
    const additions = pairs.filter((pair) => !existing.has(`${pair.fromNodeId}->${pair.toNodeId}`)).map((pair) => ({ id: nanoid(), ...pair }));
    return additions.length ? [...connections, ...additions] : connections;
}

function paused(deps: ProduceWorkflowLaoliRunDeps) {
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
