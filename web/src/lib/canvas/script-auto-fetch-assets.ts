import {
    isScriptGlobalAudioTitle,
    planScriptVoiceAlignment,
    shouldApplyScriptVoiceAlignment,
} from "@/lib/canvas/script-voice-align";
import {
    hangScriptNameLocksToCells,
    planScriptAssetAlignment,
    shouldApplyScriptAssetAlignment,
    type ScriptAssetAlignCandidate,
} from "@/lib/canvas/script-asset-align";
import { CanvasNodeType, type CanvasConnection, type CanvasNodeData, type CanvasNodeMetadata } from "@/types/canvas";

export type ScriptAutoFetchAssetsPlan = {
    /** 要合并进脚本节点 metadata 的补丁（名字锁 / 分类 / 逐镜声音）。 */
    metadata: Partial<CanvasNodeMetadata>;
    /** 命中且**还没连进脚本节点**的节点 id（补成上游素材后铺链路才能取到）。 */
    connectNodeIds: string[];
    /** 本次新挂上的资产名（去重，用于提示）。 */
    assetNames: string[];
    /** 本次新挂上的音频标题（去重，用于提示）。 */
    voiceTitles: string[];
    /** 画布上没对上分镜表的素材标题（用于提示）。 */
    unmatched: string[];
    /** 有没有实际写入（锁 / 分类 / 声音格 / 补连线任一变化）。 */
    changed: boolean;
};

/**
 * **自动获取资产**：点击后从**整张画布**识别资产图与音频节点，把分镜表里还缺的
 * 名字锁 / 分类 / 逐镜声音补上，并给出需要补连成脚本节点上游素材的节点 id。
 *
 * 与现有的「预挂资产自动对齐」(`alignScriptAssetsByConnections` / `alignScriptVoicesByConnections`)
 * **共用同一套判定口径** —— 都走 `planScriptAssetAlignment` 与 `planScriptVoiceAlignment`，
 * 只是候选来源从「已经连进脚本节点的素材」扩大到「整张画布上有内容的图片 / 音频」。
 * 这样既能把散落在画布别处的资产图、角色音色自动捞进表里，又不会引入第二套匹配标准
 * （否则铺链路认了、对齐却没认，或反过来）。
 *
 * 纯函数：不读 store、不建节点、不写连线，调用方负责补连线与落库。
 * 幂等：已有锁不覆盖（冲突报出）、已连的节点不重复连线；没有新增就 `changed: false`。
 */
export function planScriptAutoFetchAssets(params: {
    scriptNode: CanvasNodeData;
    nodes: readonly CanvasNodeData[];
    connections: readonly CanvasConnection[];
    rows: readonly import("@/constant/story-script").StoryScriptRow[] | null | undefined;
    preset: string | null | undefined;
    extras?: readonly import("@/constant/story-script").StoryScriptExtraColumn[] | null;
}): ScriptAutoFetchAssetsPlan {
    const empty: ScriptAutoFetchAssetsPlan = {
        metadata: {},
        connectNodeIds: [],
        assetNames: [],
        voiceTitles: [],
        unmatched: [],
        changed: false,
    };
    const { scriptNode, nodes, connections, rows, preset, extras } = params;
    if (!rows?.length) return empty;

    const connected = new Set(
        connections.filter((connection) => connection.toNodeId === scriptNode.id).map((connection) => connection.fromNodeId),
    );
    const byId = new Map(nodes.map((node) => [node.id, node]));
    const titled = (node: CanvasNodeData) => Boolean((node.title || "").trim());
    const hasImage = (node: CanvasNodeData) => Boolean(node.metadata?.content || node.metadata?.storageKey);
    const hasAudio = (node: CanvasNodeData) => Boolean(node.metadata?.content || node.metadata?.storageKey);

    // 候选顺序很关键：已连进来的素材排前面，让它们优先命中；
    // 其余画布素材排在后面，补缺失。planScriptAssetAlignment 对「非完全同名」只取一条。
    const imageNodes = nodes.filter(
        (node) => node.type === CanvasNodeType.Image && hasImage(node) && titled(node) && node.id !== scriptNode.id,
    );
    const sortedImages = [
        ...imageNodes.filter((node) => connected.has(node.id)),
        ...imageNodes.filter((node) => !connected.has(node.id)),
    ];
    const imageCandidates: ScriptAssetAlignCandidate[] = sortedImages.map((node) => ({ nodeId: node.id, title: node.title || "" }));

    const audioNodes = nodes.filter(
        (node) =>
            node.type === CanvasNodeType.Audio &&
            hasAudio(node) &&
            titled(node) &&
            node.id !== scriptNode.id &&
            // 整表 BGM / 配乐不按台词说话人挂进声音格，自动获取只捞角色音色 / 配音。
            !isScriptGlobalAudioTitle(node.title),
    );
    const sortedAudios = [
        ...audioNodes.filter((node) => connected.has(node.id)),
        ...audioNodes.filter((node) => !connected.has(node.id)),
    ];
    const audioCandidates = sortedAudios.map((node) => ({ nodeId: node.id, title: node.title || "" }));

    const skipNames = scriptNode.metadata?.scriptAssetAlignSkip;
    const imagePlan = planScriptAssetAlignment({
        scriptNode,
        candidates: imageCandidates,
        rows,
        preset,
        extras,
        skipNames,
    });
    const voicePlan = planScriptVoiceAlignment({
        scriptNode,
        candidates: audioCandidates,
        rows,
        skipNames,
        preset,
        extras,
    });

    /**
     * 锁写上之后还要把图挂进对应资产格，再按格子补齐名字锁。
     * 对齐本身只写锁：格子空着时表上也许能靠锁兜底出图，但逐格挂图仍是空的。
     */
    const hung = hangScriptNameLocksToCells({
        cells: scriptNode.metadata?.scriptCellAssets,
        locks: imagePlan.metadata.scriptNameLocks || scriptNode.metadata?.scriptNameLocks,
        rows,
        extras,
        preset,
    });
    const metadata: Partial<CanvasNodeMetadata> = {
        ...(shouldApplyScriptAssetAlignment(imagePlan) ? imagePlan.metadata : {}),
        ...(hung.locksChanged ? { scriptNameLocks: hung.locks } : {}),
        ...(hung.cellsChanged ? { scriptCellAssets: hung.cells } : {}),
        ...(shouldApplyScriptVoiceAlignment(voicePlan) ? voicePlan.metadata : {}),
    };
    const connectNodeIds = Array.from(
        new Set([
            ...imagePlan.matches.map((match) => match.nodeId),
            ...voicePlan.matches.map((match) => match.nodeId),
        ]),
    ).filter((id) => !connected.has(id) && byId.has(id));

    const assetNames = Array.from(new Set(imagePlan.matches.map((match) => match.name).filter(Boolean)));
    const voiceTitles = Array.from(new Set(voicePlan.matches.map((match) => match.title).filter(Boolean)));
    const unmatched = Array.from(
        new Set([...imagePlan.unmatched, ...voicePlan.unmatched].map((item) => item.title).filter(Boolean)),
    );
    const changed = Object.keys(metadata).length > 0 || connectNodeIds.length > 0 || hung.cellsChanged || hung.locksChanged;
    return { metadata, connectNodeIds, assetNames, voiceTitles, unmatched, changed };
}
