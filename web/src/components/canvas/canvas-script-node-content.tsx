import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type DragEvent as ReactDragEvent, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from "react";
import { createPortal } from "react-dom";
import { App, InputNumber, Modal } from "antd";
import copy from "copy-to-clipboard";
import { ArrowDown, ArrowUp, ArrowUpRight, AlignJustify, Ban, Clapperboard, Combine, Copy, CopyPlus, CornerDownRight, FileText, Film, GripVertical, Image as ImageIcon, Layers, Link2, Loader2, Lock, MapPinned, Maximize2, Minus, Minimize2, Music2, Pause, PencilLine, Play, Plus, Ratio, RotateCcw, ScrollText, Sparkles, Square, Table2, Trash2, Unlock, User, Video, Wand2, X } from "lucide-react";
import { useTranslation } from "react-i18next";

import { ModelChannelPicker } from "@/components/canvas/model-channel-picker";
import { useOrderDrag } from "@/hooks/use-order-drag";
import { CanvasImagePreviewModal } from "@/components/canvas/canvas-image-preview-modal";
import { CanvasScriptAssetDialog, isAssetFile, type ScriptAssetCandidate, type ScriptAssetLinkSelection, type ScriptAssetPoolAsset, type ScriptRowAssetMode } from "@/components/canvas/canvas-script-asset-dialog";
import { CanvasScriptAssetInheritDialog } from "@/components/canvas/canvas-script-asset-inherit-dialog";
import { CanvasScriptBatchAssetDialog } from "@/components/canvas/canvas-script-batch-asset-dialog";
import { CanvasStylePicker } from "@/components/canvas/canvas-style-picker";
import { CanvasTextEditDialog } from "@/components/canvas/canvas-text-edit-dialog";
import { buildScriptGhostPrefill, buildScriptMashuPrefill, buildScriptMomanPrefill, buildScriptSchemePrefill, buildScriptSchemeSeed, resolveSchemeDefaultMergeMode, resolveScriptPromptValues, resolveScriptSchemeId, SCRIPT_SCHEME_IDS, shouldPinScriptPrompt, type ScriptLibrarySchemeId, type ScriptPromptField, type ScriptSchemeId, type ScriptSchemePrefill } from "@/constant/script-scheme";
import { isMochianiVideoEngine, MOCHIANI_VIDEO_ENGINE } from "@/constant/mochiani-video";

import { useChatSkillPacksStore } from "@/stores/use-chat-skill-packs-store";
import {
    buildStoryScriptAssetDescriptionHints,
    collectScriptCellPromptCandidate,
    collectStoryScriptAssetFillTargets,
    countStoryScriptTemplateShots,
    dropStoryScriptCellAssetColumn,
    dropStoryScriptRowColumn,
    getStoryScriptColumns,
    getStoryScriptColumnsWithExtras,
    getStoryScriptPreset,
    getStoryScriptSystemPrompt,
    groupStoryScriptRows,
    hasScriptGenerationPrompt,
    hasScriptSystemPromptOverride,
    isScriptAssetColumn,
    nextScriptAssetRole,
    nextStoryScriptExtraColumnKey,
    normalizeStoryScriptExtraColumns,
    normalizeStoryScriptMergeGroups,
    remapStoryScriptCellAssets,
    remapStoryScriptRowAssets,
    remapStoryScriptRowAudios,
    remapStoryScriptRowNotes,
    repairStoryScriptDialogue,
    resolveStoryScriptDialogueSource,
    reorderStoryScriptRows,
    resolveScriptAssetRole,
    resolveScriptAssetMountMode,
    resolveStoryScriptDisplayColumns,
    resolveStoryScriptFontSize,
    isMultiNameAssetColumn,
    isScriptTotalSecondsUnlimited,
    resolveScriptTotalSeconds,
    resolveStoryScriptImageSize,
    resolveStoryScriptVideoRatio,
    nextStoryScriptVideoRatio,
    resolveStoryScriptMergeMode,
    resolveStoryScriptPresetId,
    resolveStoryScriptSegmentSeconds,
    scriptCellAssetIds,
    scriptCellNameLockIds,
    scriptNameLockIds,
    scriptNameLockName,
    scriptRowAssetIds,
    scriptRowAudioIds,
    SCRIPT_EXTRA_COLUMN_ROLE_IDS,
    shiftStoryScriptCellAssetsAfterDelete,
    shiftStoryScriptMergeGroupsAfterDelete,
    shiftStoryScriptRowAssetsAfterDelete,
    shiftStoryScriptRowAudiosAfterDelete,
    splitScriptAssetNames,
    stepStoryScriptFontSize,
    STORY_SCRIPT_MAX_EXTRA_COLUMNS,
    storyScriptExtraColumnsToColumns,
    storyScriptGroupDuration,
    resolveStoryScriptSegmentTargetSeconds,
    isStoryScriptSegmentTargetAdjusted,
    storyScriptShotSecondsLabel,
    storyScriptMergeGroupSize,
    STORY_SCRIPT_SHOTS_PER_15S,
    STORY_SCRIPT_SEGMENT_TARGET_SECONDS,
    storyScriptRowNote,
    storyScriptToMarkdown,
    dedupeStoryScriptRepeatedContent,
    compactStoryScriptCellAssets,
    collapseRepeatedStoryScriptCell,
    restoreStoryScriptLensTypos,
    STORY_SCRIPT_REPEAT_COLLAPSE_KEYS,
    storyScriptToTsv,
    STORY_SCRIPT_MERGE_MODES,
    SCRIPT_PIPELINE_MERGE_ALL,
    SCRIPT_VIDEO_CHAIN_SHOTS_PER_CLIP_ALL,
    SCRIPT_VIDEO_CHAIN_CLIP_SECONDS_DEFAULT,
    SCRIPT_VIDEO_CHAIN_CLIP_SECONDS_MAX,
    SCRIPT_VIDEO_CHAIN_CLIP_SECONDS_MIN,
    SCRIPT_VIDEO_CHAIN_SHOTS_PER_CLIP_DEFAULT,
    SCRIPT_VIDEO_CHAIN_SHOTS_PER_CLIP_MAX,
    SCRIPT_VIDEO_CHAIN_SHOTS_PER_CLIP_OFF,
    SCRIPT_VIDEO_CHAIN_SHOTS_PER_CLIP_SECONDS,
    SCRIPT_TOTAL_SECONDS_MAX,
    SCRIPT_TOTAL_SECONDS_MIN,
    DEFAULT_SCRIPT_TOTAL_SECONDS,
    isScriptShotsPerClipAll,
    isScriptShotsPerClipOff,
    isScriptShotsPerClipSeconds,
    normalizeScriptClipSeconds,
    normalizeScriptShotsPerClip,
    readScriptClipSeconds,
    readScriptShotsPerClip,
    STORY_SCRIPT_PRESET_IDS,
    type ScriptAssetRole,
    type StoryScriptExtraColumn,
    type StoryScriptPresetId,
} from "@/constant/story-script";
import { withAlpha, type CanvasTheme } from "@/lib/canvas-theme";
import type { CanvasResourceReference } from "@/lib/canvas/canvas-resource-references";
import { isUsableMediaUrl } from "@/lib/object-url";
import { refreshImageUrl } from "@/services/image-storage";
import { CanvasReferenceThumb, canShowReferenceThumb } from "@/components/canvas/canvas-reference-thumb";
import { isSameScriptAssetByName, isScriptAssetAlignSkipped, planScriptAssetAlignment, shouldApplyScriptAssetAlignment, type ScriptAssetAlignCandidate } from "@/lib/canvas/script-asset-align";
import { collectScriptShotVoiceSpeakers, planScriptVoiceAlignment, shouldApplyScriptVoiceAlignment } from "@/lib/canvas/script-voice-align";
import {
    applyScriptAssetNameRenames,
    buildScriptAssetBatchItems,
    buildScriptAssetRenamesForTable,
    isScriptAssetDirectRole,
    mergeScriptAssetBatchLockedIds,
    type ScriptAssetBatchItem,
} from "@/lib/canvas/script-asset-batch";
import { normalizeScriptCharacterLookLevel, nextScriptCharacterLookLevel } from "@/lib/canvas/script-character-look";
import type { ScriptAssetInheritOptions, ScriptAssetInheritSource } from "@/lib/canvas/script-asset-inherit";
import type { OneClickVideoRun } from "@/lib/canvas/one-click-video";
/**
 * 「一键生图 / 一键铺视频链路并生成」的运行态 + 暂停（用户 2026-11-18）：
 * 按钮运行中**不再 disabled**，再点一次就是「暂停后续操作」。
 */
import type { ScriptTaskKind, ScriptTaskRun } from "@/lib/canvas/script-task-run";
// 铺链路「逐个点生成」的间隔：提示文案必须读同一个常量，否则改了节奏文案还是旧数字。
import { SCRIPT_PIPELINE_GENERATE_INTERVAL_MS } from "@/lib/canvas/script-pipeline-run";
import { defaultConfig, resolveModelForCapability, useConfigStore } from "@/stores/use-config-store";
import type { CanvasNodeData, CanvasNodeMetadata } from "@/types/canvas";

/** 素材候选由 project.tsx 计算后传进来，这里只做展示与选择。 */
export type { ScriptAssetCandidate, ScriptAssetLinkSelection };

/**
 * 脚本节点（分镜脚本表）。
 *
 * 与 Chat 节点一样是 hidePanel 节点：内容区自己承担全部交互（模型选择、输出格式预设、剧本
 * 输入、生成/停止、表格查看与编辑、导出），并沿用 chat 内容区的两条画布约定：
 *  1) 外壳 `cursor-move`，内部真实控件用 pointer/mouse 捕获把事件挡在节点拖拽之外；
 *  2) 滚动容器挂原生 wheel stopPropagation + `data-canvas-no-zoom`，否则画布会把滚轮吃掉当缩放。
 *
 * 字号：表格是十几列的宽表（经典预设约 2.9k px），基准字号**默认 15px**（20px 时整表太占地方，
 * 用户 2026-10-17 要求降到 15），工具条 23px（1.154 倍），再由画布缩放进退。基准字号可由顶部「A− / A+」调档
 * （`metadata.scriptFontSize`）：外壳挂基准 px，**其余字号一律写成 em**，所以只改一个值就整体缩放。
 *
 * 表格内容默认**完整显示**（不做 line-clamp 截断，见 `showFullText`），但单格正文超过 6 行后
 * 收进**格内滚动**（`TABLE_CELL_MAX_LINES`）：行高由这一行最高的格子决定，长提示词一旦整段铺开，
 * 旁边短内容的格子就全变成留白 —— 这是用户第十五轮反馈「镜头之间间距太大」的根因。
 * 嫌占地方仍可在底部切到「精简」（4 行 + 悬停看全文）。
 *
 * 输出格式由 `metadata.scriptPreset` 决定（见 constant/story-script.ts）：列定义、系统提示词、
 * 行操作按钮全部按预设分派。切换预设会清空已生成的分镜表（原文与补充要求保留），因为两套预设
 * 的列完全不同，旧行在新表里会全空。**生成链路不变**：`runScriptGeneration` 只是多读一个 preset。
 */

/**
 * 单元格文本兜底收敛：分镜提示词等长格若来自旧存盘 / 手动粘贴 / 查找替换，可能带 LLM 大段复读。
 * 打开弹窗与保存时都过一遍，幂等且不碰合法文本；只对白名单里的文本列生效。
 */
function collapseEditableScriptCell(key: string, value: string): string {
    // 镜头术语误改（「35毫米丫头」）也可能落在白名单外的列，先兜一遍再折叠重复。
    const lensRestored = restoreStoryScriptLensTypos(value);
    if (!(STORY_SCRIPT_REPEAT_COLLAPSE_KEYS as readonly string[]).includes(key)) return lensRestored;
    return collapseRepeatedStoryScriptCell(lensRestored);
}

/** 顶部工具条字号相对正文基准的倍数（改造前 15px / 13px），跟着基准字号一起缩放。 */
const HEADER_FONT_SCALE = 1.154;
/**
 * 操作列：勾选 / 复制 / 送画布 / 建视频 / 重生成 / 补资产 / 改剧情 / 上移下移 / 删除。
 *
 * 2026-10-17（第十五轮）：这一列改成**右侧吸附**（`sticky right-0`）——经典预设整表约 4.2k px，
 * 操作列在最右边，不吸附就得一路横向拖到底才够得到「补资产 / 重生成」，用户因此只看得见底部的
 * 「整表补齐」。列宽同时 132 → 160、按钮收到 20px，所有按钮两行内排完，不再把每行撑高。
 *
 * 2026-11-06：表尾补一个**行勾选框**（与最左第一列同一个 `selectedRows`）——表太宽，从开头选够不到。
 * 160 → 182 是为了把多出来的那一个 20px 按钮塞进**同一行**里，不额外撑高每行。
 */
const TABLE_ACTION_WIDTH = 182;
/** 勾选列（批量重生成 / 批量铺视频）的宽度：只有一个圆形勾选按钮。 */
const TABLE_SELECT_WIDTH = 34;
/**
 * 「声音」列宽度。放在**镜号之后**（表宽 4.2k px，最左边只有前几列可见）：
 * 声音是「这一镜配什么音」的最基本信息，跟镜号贴在一起才不用横向滚动就能看到 / 点开。
 * 一格能横排两个音频胶囊（图标 + 截断的名字），再多就换行。
 */
const TABLE_AUDIO_WIDTH = 210;
/**
 * 「镜头图」列已于 2026-10-17 按用户要求从表里移除（`ROW_IMAGE_COLUMN_WIDTH` 同时删除）。
 * `metadata.scriptRowAssets`（逐镜图片）与铺链路对它的处理**都还在**——只是表里不再有这一列入口；
 * 以后要恢复，把 colgroup / thead / tbody 三段各补回来即可（旧的弹窗与回调也还留在本文件里）。
 */

/**
 * 生成后按「内容多少」自动适配节点窗口尺寸的边界。
 * 高度贴合全部行（不再只露三四行）；宽度贴合表格实际宽度，但封顶——经典预设 16 列约 2.9k px，
 * 若真按宽度撑开节点会宽到没法用，所以超出部分仍靠表体横向滚动（配「全屏」看整表）。
 *
 * 高度上限 3200（第十五轮按用户要求「分镜表的长度比现在长 1 倍」从 1600 翻上来）：
 * 配合同轮的行高收紧（格内长文最多 6 行、超出格内滚动），同一窗口能看到的镜头数约翻倍，
 * 二十镜以上的长表也能一次铺开。
 */
/**
 * 宽度上下限都钉在 2200（= `NODE_DEFAULT_SIZE.Script` = 分镜表自动适配上限）。
 *
 * 配置态与生成后必须同宽：表列放大后 `tableWidth` 总会顶到上限，若配置态仍用 1520，
 * 生成前后标题栏 / 方案行按钮会因换行位置「乱飞」（用户 2026-12-09）。
 */
const AUTO_SIZE_MIN_WIDTH = 2200;
const AUTO_SIZE_MAX_WIDTH = 2200;
const AUTO_SIZE_MIN_HEIGHT = 460;
const AUTO_SIZE_MAX_HEIGHT = 3200;
const AUTO_SIZE_PADDING_X = 24;
/**
 * 「缩放」态（分镜表收起）的高度下限。
 *
 * 收起后节点只剩「表头 + 一行动作条 + 一条提示」，所以高度由实际测量决定
 * （`shell` 里标题栏 + 提示条的高度），这里只是兜住「量出来是 0」的极端情况，别写死一个好看的数。
 */
const COLLAPSED_MIN_HEIGHT = 96;
/**
 * 单元格正文最多显示几行。行高由「这一行最高的那一格」决定：经典预设的「分镜提示词 /
 * 视频运动提示词」有 440px 宽、动辄三四百字，完整显示会把整行撑到 300px 起 —— 旁边短内容的
 * 格子就剩一大片留白，也就是用户说的「镜头与镜头之间间距太大」。超过这个行数后改成**格内滚动**：
 * 内容一个字不少（悬停有全文 title、双击仍是完整的编辑弹窗），但行高不再被它绑架。
 */
const TABLE_CELL_MAX_LINES = 6;

/**
 * 分镜表表体的滚动位置（横向为主，纵向顺手一起记）。
 *
 * 为什么必须自己记：节点**离开视口就被画布裁剪卸载**（`project.tsx` 的 `visibleNodes`），
 * `bodyRef` 连同它的 `scrollLeft` 一起消失，回来时是全新的 DOM，浏览器只能给 0 ——
 * 用户看到的就是「滑到第 8 列，切走再切回来，又回到最左边」。表宽 2.6k~4.2k px，
 * 每次都要重新横着找列，非常难用。
 *
 * 为什么不用 metadata：滚动是每帧都可能发生的事，逐帧 `onConfigChange` 会让整张画布重渲。
 * 这里跟文本节点 / 通用节点保持同一套做法 —— 落 localStorage，按节点 id 分键。
 */
const SCRIPT_TABLE_SCROLL_KEY = "infinite-atelier:script-table-scroll";

type ScriptTableScrollPosition = { left: number; top: number };

function readScriptTableScroll(nodeId: string): ScriptTableScrollPosition | null {
    try {
        const stored = window.localStorage.getItem(SCRIPT_TABLE_SCROLL_KEY);
        if (!stored) return null;
        const positions = JSON.parse(stored) as Record<string, ScriptTableScrollPosition | undefined>;
        const position = positions[nodeId];
        if (!position) return null;
        const left = Number(position.left);
        const top = Number(position.top);
        if (!Number.isFinite(left) && !Number.isFinite(top)) return null;
        return { left: Number.isFinite(left) ? Math.max(0, left) : 0, top: Number.isFinite(top) ? Math.max(0, top) : 0 };
    } catch {
        return null;
    }
}

function writeScriptTableScroll(nodeId: string, position: ScriptTableScrollPosition) {
    try {
        const stored = window.localStorage.getItem(SCRIPT_TABLE_SCROLL_KEY);
        const positions = stored ? (JSON.parse(stored) as Record<string, ScriptTableScrollPosition>) : {};
        positions[nodeId] = position;
        window.localStorage.setItem(SCRIPT_TABLE_SCROLL_KEY, JSON.stringify(positions));
    } catch {
        // 隐私模式 / 配额满：滚动照常可用，只是记不住位置。
    }
}

/** 三个「试一试」快捷动作（对应剧集画布 ScriptNode 的 SCRIPT_ACTIONS）：在脚本节点左侧建好对应上游节点并连边。 */
export type ScriptGenAction = "fromScript" | "fromVideoRef" | "fromCharacter";

const SCRIPT_ACTIONS: Array<{ key: ScriptGenAction; labelKey: string; Icon: typeof AlignJustify }> = [
    { key: "fromScript", labelKey: "canvas.scriptNode.actionFromScript", Icon: AlignJustify },
    { key: "fromVideoRef", labelKey: "canvas.scriptNode.actionFromVideoRef", Icon: Video },
    { key: "fromCharacter", labelKey: "canvas.scriptNode.actionFromCharacter", Icon: User },
];

type CanvasScriptNodeContentProps = {
    node: CanvasNodeData;
    theme: CanvasTheme;
    isRunning: boolean;
    /** 上游（连线接入）的文本，作为没有手填剧本时的兜底来源。 */
    connectedText: string;
    connectedTextCount: number;
    /** 上游接入的素材引用（图片/视频/文本），用于引用条与生成时的多模态输入。 */
    references?: CanvasResourceReference[];
    onConfigChange: (nodeId: string, patch: Partial<CanvasNodeData["metadata"]>) => void;
    /**
     * `overrides` 带上当前输入框里的草稿：输入框是本地态、失焦才写回 metadata，
     * 直接把草稿传下去就不会出现「刚打完字立刻点生成、结果用了旧值」。
     */
    onGenerate: (nodeId: string, overrides?: { scriptSource: string; scriptPrompt: string }) => void;
    onStop: (nodeId: string) => void;
    /**
     * 「一键视频」（用户 2026-11-08 第 02 条）：在「生成脚本」按钮**下方**，
     * 点一下把「生成分镜表 → 一键直接生图 → 一键铺视频链路并生成」串成一条自动化。
     * 运行态放内存（不落 metadata），所以刷新即清空 —— 见 `OneClickVideoRun` 的注释。
     */
    oneClickVideo?: OneClickVideoRun;
    onOneClickVideo?: (nodeId: string) => void;
    /**
     * 「一键生表生图」（用户 2026-11-20）：**分镜表还没出来**的时候，在「一键视频」下面那颗按钮。
     * 点一下只做「生成分镜表 → 一键直接生图」，**不铺视频链路**。
     *
     * 与分镜表出来以后表体里的「一键生图」（`onDirectGenerateAssets`）**不是一回事**：
     * 那颗的前提是表已经有了、只补资产图；这颗是从「连表都没有」一路做到资产图。
     * 表出来之后这颗按钮就消失（换成「一键视频」继续），所以两者永远不会同时出现在一个意图上。
     */
    onOneClickStoryboardImages?: (nodeId: string) => void;
    /**
     * 「一键生图」/「一键铺视频链路并生成」的运行态（用户 2026-11-18）：
     * 运行中再点一次那两颗按钮 = 暂停后续操作（`onPauseScriptTask`）。
     */
    imageTaskRun?: ScriptTaskRun;
    videoTaskRun?: ScriptTaskRun;
    onPauseScriptTask?: (nodeId: string, kind: ScriptTaskKind) => void;
    onInsertPrompt?: (nodeId: string, text: string, title: string) => void;
    /** 「试一试」快捷动作：建上游节点并连边。 */
    onScriptAction?: (nodeId: string, action: ScriptGenAction) => void;
    /** 「添加资产」候选：画布上还没连到这个脚本节点的图片 / 视频 / 文本节点。 */
    assetCandidates?: ScriptAssetCandidate[];
    /** 导入本地图片 / 视频：上传建节点并连成上游素材，同时按 role 记下分类。 */
    onImportAssets?: (nodeId: string, files: File[], role: ScriptAssetRole) => void;
    /** 链接画布上已有的节点为上游素材（带分类）。 */
    onLinkAssets?: (nodeId: string, links: ScriptAssetLinkSelection[]) => void;
    /**
     * 没有现成素材时，直接用一段描述生成一张资产图：上层会建图片节点、连成上游素材、
     * 写入分类并立刻触发生图。`title` 是建出来的节点标题（角色类靠它做名字匹配），
     * `styleTemplateId` 是本次挑的风格模板（落成新节点的风格），`size` 是生图比例（`9:16` / `16:9`…）。
     */
    onGenerateAsset?: (nodeId: string, role: ScriptAssetRole, prompt: string, title: string, styleTemplateId?: string, size?: string) => void;
    /**
     * **一键批量生成资产图**：把分镜表汇总出来的角色 / 场景 / 道具一次性铺成画布上的图片节点并触发生图。
     * 传进来的 `items` 已经过用户在弹窗里勾选（取消勾选 = 这个不生）；上层负责排布（脚本节点右侧整齐网格）
     * 与提交生成。
     */
    onBatchGenerateAssets?: (nodeId: string, items: ScriptAssetBatchItem[], options?: { styleTemplateId?: string; size?: string; model?: string }) => void;
    /**
     * 「一键直接生图」：**不弹勾选窗**，把表里还缺图的角色 / 场景 / 道具一次铺成图片节点并立刻开生。
     *
     * 与 `onBatchGenerateAssets` 的唯一区别就是「不筛」——已经出过图的也照生；
     * 画幅由上层按分类定（角色 9:16、场景 / 道具 16:9），模型走「配置偏好 → 默认生图模型」。
     */
    onDirectGenerateAssets?: (nodeId: string) => void;
    /** 已链接素材的分类（节点 id → 分类），用于在引用条上回显 / 切换。 */
    assetRoles?: Record<string, string>;
    /** 切换某张已链接素材的分类（角色 / 场景 / 道具 / 站位图）。 */
    onAssetRoleChange?: (nodeId: string, assetNodeId: string, role: ScriptAssetRole) => void;
    /**
     * 一键铺「分镜 → 图片 → 视频」链路。
     * 传 `rowIndexes` 就是「选择铺链路」：只铺勾选的这一段，且这一段合成**一个**视频节点。
     * 传 `options.videoOnly` 就是简洁版「只铺视频」：只铺视频节点窗口，不建文本 / 图片节点
     * （用户原话：「一键铺链路，需要有一个简洁版的按钮，即只铺视频节点窗口」）。
     * 传 `options.mergeEvery = N` 则强制「每 N 镜合并为 1 镜」的固定切片，
     * 忽略节点上的分段档位与手动合并组（用户原话：「仍然使用每 4 镜合并为 1 镜输出的原则」）。
     * 传 `options.storyboardImages` = 「一键铺故事板分镜图链路」：先按视频链路铺，再转为 9:16 图片节点。
     */
    onBuildPipeline?: (
        nodeId: string,
        rowIndexes?: number[],
        options?: { videoOnly?: boolean; group?: boolean; autoGenerate?: boolean; mergeEvery?: number; storyboardImages?: boolean },
    ) => void;
    /** 只给某一行分镜建一个视频节点（预填该镜的视频提示词与时长）。 */
    onBuildShotVideo?: (nodeId: string, rowIndex: number) => void;
    /** 勾选多镜后批量建视频节点（每镜一个节点，自带该镜的提示词 / 时长 / 素材连线）。 */
    onBuildShotVideos?: (nodeId: string, rowIndexes: number[]) => void;
    /** 按镜重生成：只重写这一行的全部列（保留 shot_no），并带上一镜 / 下一镜作为上下文。 */
    onRegenerateShot?: (nodeId: string, rowIndex: number) => void;
    /**
     * 批量 / 带要求地重生成：一次重写多镜（串行），`extraPlot` 只作用于这批镜，
     * `keepBlocking === false` 表示这一批镜的人物站位可以重新安排（不必和上下镜一致）。
     */
    onRegenerateRows?: (nodeId: string, rowIndexes: number[], options?: { extraPlot?: string; keepBlocking?: boolean }) => void;
    /** 二次识别补缺失资产：只补这一镜**空着**的资产列，已有内容一个字都不改（append-only）。 */
    onFillShotAssets?: (nodeId: string, rowIndex: number) => void;
    /**
     * 整表补齐资产：把**所有还有缺列**的镜头逐条串行补一遍（跳过不缺的行，一条汇总提示）。
     * 漏资产往往不是单镜的问题，逐镜点太累，所以给一个整表入口。
     */
    onFillAllShotAssets?: (nodeId: string) => void;
    /** 逐镜备注（`metadata.scriptRowNotes`：镜号 → 用户给这一镜追加的剧情 / 修改要求）。 */
    rowNotes?: Record<string, string>;
    /** 重新生成整表：整张分镜表推倒重来（用于追回缺失的资产 / 列）。 */
    onRegenerateAll?: (nodeId: string) => void;
    /** 逐镜图片：镜号 → 已关联的图片节点 id（存在 metadata.scriptRowAssets，见 constant/story-script.ts）。 */
    rowAssets?: Record<string, string[]>;
    /** 画布上全部图片节点的候选：供「镜头图」列解析缩略图、以及逐镜弹窗里勾选。 */
    imageCandidates?: ScriptAssetCandidate[];
    /** 逐镜关联变更：整组替换这一镜的图片节点 id（传空数组即解绑）。 */
    onRowAssetsChange?: (nodeId: string, shotNo: number, ids: string[]) => void;
    /** 逐镜导入本地图片：建节点并立刻关联到这一镜。 */
    onRowAssetImport?: (nodeId: string, shotNo: number, files: File[]) => void;
    /** 逐镜 AI 生成图片：建节点、关联到这一镜并立刻触发生图（`styleTemplateId` 是本次挑的风格模板，`size` 是生图比例）。 */
    onRowAssetGenerate?: (nodeId: string, shotNo: number, prompt: string, title: string, styleTemplateId?: string, size?: string) => void;
    /**
     * **逐镜声音**：镜号 → 已关联的音频节点 id（存在 `metadata.scriptRowAudios`）。
     * 表里「声音」列链接 / 导入的音频，铺链路时**只直连这一镜（或该分段）的视频节点** —— 只连视频，不参与生图。
     */
    rowAudios?: Record<string, string[]>;
    /** 画布上全部音频节点的候选：供「声音」列解析名字、以及弹窗里勾选链接。 */
    audioCandidates?: ScriptAssetCandidate[];
    /** 逐镜声音关联变更：整组替换这一镜的音频节点 id（传空数组即解绑）。 */
    onRowAudiosChange?: (nodeId: string, shotNo: number, ids: string[]) => void;
    /**
     * 逐镜导入本地音频：建音频节点并立刻关联到这一镜。
     * 返回新建的音频节点 id —— 弹窗据此把它们并入勾选并**保持打开**，方便一镜连挂好几条。
     */
    onRowAudioImport?: (nodeId: string, shotNo: number, files: File[]) => void | Promise<string[] | void>;
    /**
     * **按镜按资产**挂图：`"镜号:资产列key"`（如 `"3:scene"`）→ 图片节点 id 列表
     * （存在 metadata.scriptCellAssets）。在资产列格子里导入 / 链接 / 生成，铺链路时只连到这一镜的那一个资产。
     */
    cellAssets?: Record<string, string[]>;
    /** 按镜按资产关联变更：整组替换这一格的图片节点 id（传空数组即解绑）。 */
    onCellAssetsChange?: (nodeId: string, shotNo: number, columnKey: string, ids: string[]) => void;
    /** 按镜按资产导入本地图片：建节点并立刻关联到这一格。 */
    onCellAssetImport?: (nodeId: string, shotNo: number, columnKey: string, files: File[]) => void;
    /** 按镜按资产 AI 生成图片：建节点、关联到这一格并立刻触发生图（`model` 是这一格单独挑的生图模型，`styleTemplateId` 是本次挑的风格模板，`size` 是生图比例）。 */
    onCellAssetGenerate?: (nodeId: string, shotNo: number, columnKey: string, prompt: string, title: string, model?: string, styleTemplateId?: string, size?: string) => void;
    /**
     * **资产池**：已经连到本脚本节点的素材（带分类）。「按镜按资产」弹窗据此多出一个「@ 资产池」tab ——
     * 池里的图点一下就能挂进某一格，不用重新上传，也不用重新连一次上游。
     */
    poolAssets?: ScriptAssetPoolAsset[];
    /** 「按镜按资产」弹窗里默认的生图模型（存 metadata.scriptCellImageModel）。 */
    cellModel?: string;
    /** 资产格子里换了生图模型：落库成节点的默认值。 */
    onCellModelChange?: (nodeId: string, model: string) => void;
    /**
     * **资产锁定**：资产名 → 画布图片节点 id（`metadata.scriptNameLocks`）。
     * 表里凡是出现这个名字的镜头，铺链路时都用这几张图（「张三」→ @图片1、「客厅」→ @图片2）。
     */
    nameLocks?: Record<string, string[]>;
    /** 给某个资产名上锁（`ids` = 这一格当前的图）/ 解锁（`ids` 为空）。 */
    onNameLockChange?: (nodeId: string, name: string, ids: string[]) => void;
    /** 解除本表全部资产锁定。 */
    onClearNameLocks?: (nodeId: string) => void;
    /**
     * **预挂资产自动对齐**：把「连到本节点、标题≈表里资产名」的图自动写进 `scriptNameLocks`
     * （顺带修正分类）。上层只负责合并 metadata —— 判定与写什么全在
     * `lib/canvas/script-asset-align.ts`，组件不自己算。
     */
    onAlignAssets?: (nodeId: string, metadata: Partial<CanvasNodeMetadata>) => void;
    /**
     * **自动获取资产**：从整张画布识别资产图与音频节点，把分镜表里还缺的名字锁 / 分类 /
     * 逐镜声音补上，并把命中的节点连成脚本节点的上游素材。只补缺失、不动已有。
     */
    onAutoFetchAssets?: (nodeId: string) => void;
    /**
     * **资产池缩略图拖拽换位**：把本节点上游素材的连线按新顺序重排。
     * 顺序会跟随「铺链路」时把资产条素材接到图片 / 视频节点的先后，所以想让某张参考图排在前面就拖它。
     */
    onReorderScriptAssets?: (nodeId: string, orderedNodeIds: string[]) => void;
    /**
     * 资产池缩略图上的「解除链接」：断开这条上游连线，并把这张素材从本表的按格 / 逐镜 / 按名引用里摘干净。
     * 只断线不清引用的话，表里仍会显示一张已经不属于这张表的图，和「删除链接」对不上。
     */
    onRemoveScriptAsset?: (nodeId: string, assetNodeId: string) => void;
    /**
     * **沿用资产**：画布上其它脚本节点（一般就是上一集），各自算好「可沿用的资产 / 自建列 / 出片参数」。
     * 空数组 = 画布上还没有别的集，按钮会提示「还没有可沿用的脚本节点」。
     */
    inheritSources?: ScriptAssetInheritSource[];
    /** 沿用资产：上层负责补连线 + 合并 metadata（锁 / 分类 / 自建列 / 出片参数）。 */
    onInheritAssets?: (nodeId: string, payload: { sourceId: string; assetNodeIds: string[]; options: ScriptAssetInheritOptions; auto: boolean }) => void;
    /** 当前节点记着的来源集 id（`metadata.scriptAssetInheritSource`，用于弹窗默认选中）。 */
    inheritSourceId?: string;
    /** 自动沿用开关当前值（`metadata.scriptAssetInheritAuto`）。 */
    inheritAuto?: boolean;
    /** 生成后按内容多少自动适配节点窗口尺寸（高贴合行数、宽贴合表格宽并封顶）。 */
    onNodeSizeChange?: (nodeId: string, width: number, height: number) => void;
};

export function CanvasScriptNodeContent({
    node,
    theme,
    isRunning,
    connectedText,
    connectedTextCount,
    references,
    onConfigChange,
    onGenerate,
    onStop,
    oneClickVideo,
    onOneClickVideo,
    onOneClickStoryboardImages,
    imageTaskRun,
    videoTaskRun,
    onPauseScriptTask,
    onInsertPrompt,
    onScriptAction,
    assetCandidates,
    onImportAssets,
    onLinkAssets,
    onGenerateAsset,
    onBatchGenerateAssets,
    onDirectGenerateAssets,
    assetRoles,
    onAssetRoleChange,
    onBuildPipeline,
    onBuildShotVideo,
    onBuildShotVideos,
    onRegenerateShot,
    onRegenerateRows,
    onFillShotAssets,
    onFillAllShotAssets,
    rowNotes,
    onRegenerateAll,
    rowAssets,
    imageCandidates,
    onRowAssetsChange,
    onRowAssetImport,
    onRowAssetGenerate,
    rowAudios,
    audioCandidates,
    onRowAudiosChange,
    onRowAudioImport,
    cellAssets,
    onCellAssetsChange,
    onCellAssetImport,
    onCellAssetGenerate,
    poolAssets,
    cellModel,
    onCellModelChange,
    nameLocks,
    onNameLockChange,
    onClearNameLocks,
    onAlignAssets,
    onAutoFetchAssets,
    onReorderScriptAssets,
    onRemoveScriptAsset,
    inheritSources,
    onInheritAssets,
    inheritSourceId,
    inheritAuto,
    onNodeSizeChange,
}: CanvasScriptNodeContentProps) {
    const { t } = useTranslation();
    const { message, modal } = App.useApp();
    const globalConfig = useConfigStore((state) => state.config);
    const openConfigDialog = useConfigStore((state) => state.openConfigDialog);

    const rows = useMemo(() => node.metadata?.scriptRows || [], [node.metadata?.scriptRows]);
    const repeatDedupeSignatureRef = useRef("");
    const dialogueRepairSignatureRef = useRef("");
    const scriptTitle = node.metadata?.scriptTitle || "";
    const scriptRaw = node.metadata?.scriptRaw || "";
    const scriptStatus = node.metadata?.scriptStatus || "idle";
    const source = node.metadata?.scriptSource || "";
    const extraPrompt = node.metadata?.scriptPrompt || "";
    const connectedTextValue = connectedText.trim();
    const textModel = resolveModelForCapability(globalConfig, node.metadata?.model, "text");
    /**
     * 标题栏「视频模型」选择器的当前值（用户 2026-11-10 第 01 条）。
     *
     * 两个字段合成一个值：走 MochiAni 节点时显示引擎哨兵；否则 `scriptVideoModel` 有值就用它，
     * **空 = 跟随偏好**（与画布技能同口径）。按钮上显示偏好里的视频模型名。铺链路：空就不写
     * `metadata.model`，视频节点自己跟全局偏好。
     */
    const videoModelStored = isMochianiVideoEngine(node.metadata?.scriptVideoEngine)
        ? MOCHIANI_VIDEO_ENGINE
        : String(node.metadata?.scriptVideoModel || "").trim();
    /** 没单独选过时仍跟随偏好，但按钮上显示偏好里的视频模型名，不再写「跟随偏好」。 */
    const preferenceVideoModel = resolveModelForCapability(globalConfig, undefined, "video");
    const videoModelValue = videoModelStored || preferenceVideoModel;

    // 内容基准字号（px）。组件内所有字号都写成 em，所以只改这一个值就能整体缩放
    // （档位见 story-script.ts 的 STORY_SCRIPT_FONT_SIZES，避开 13.5px 这种糊字）。
    // 默认档是 20px（用户要求默认可读），要更密就点顶部 A−。
    const baseFontSize = resolveStoryScriptFontSize(node.metadata?.scriptFontSize);
    const smallerFontSize = stepStoryScriptFontSize(baseFontSize, -1);
    const largerFontSize = stepStoryScriptFontSize(baseFontSize, 1);

    // 输出格式预设：列定义、行操作都从这里来。
    const presetId = resolveStoryScriptPresetId(node.metadata?.scriptPreset);
    const preset = useMemo(() => getStoryScriptPreset(presetId), [presetId]);
    // 已生成的表里若有整句复读，打开节点时收掉，不必等用户再生成一次。
    useEffect(() => {
        if (isRunning || !rows.length) return;
        const compact = dedupeStoryScriptRepeatedContent(rows, presetId);
        if (compact === rows) {
            repeatDedupeSignatureRef.current = "";
            return;
        }
        // 签名必须覆盖所有会去重的列（尤其 shot_prompt / video_motion_prompt 这类长提示词列），
        // 否则旧存盘里只有提示词列带重复、而 blocking 长度未变时，会被误判为"已处理过"跳过清洗。
        const signature = `${node.id}:${rows.length}:${compact
            .map((row) => STORY_SCRIPT_REPEAT_COLLAPSE_KEYS.map((key) => String((row as unknown as Record<string, unknown>)[key] ?? "")).join("|"))
            .join("\n").length}`;
        if (repeatDedupeSignatureRef.current === signature) return;
        repeatDedupeSignatureRef.current = signature;
        onConfigChange(node.id, {
            scriptRows: compact,
            scriptRaw: storyScriptToMarkdown(compact, node.metadata?.scriptTitle, presetId),
        });
    }, [isRunning, node.id, node.metadata?.scriptTitle, onConfigChange, presetId, rows]);
    // 已生成的表如果对白被改字、少字，打开节点时按剧本原文回填，不必再生成一次。
    useEffect(() => {
        if (isRunning || !rows.length) return;
        const dialogueSource = resolveStoryScriptDialogueSource(source, connectedTextValue);
        if (!dialogueSource) return;
        const repaired = repairStoryScriptDialogue(rows, dialogueSource);
        const changed = repaired.some(
            (row, index) =>
                row.dialogue !== rows[index]?.dialogue ||
                row.video_motion_prompt !== rows[index]?.video_motion_prompt ||
                row.shot_prompt !== rows[index]?.shot_prompt,
        );
        if (!changed) {
            dialogueRepairSignatureRef.current = "";
            return;
        }
        const signature = `${node.id}:${dialogueSource.length}:${repaired.map((row) => `${row.dialogue || ""}|${row.video_motion_prompt || ""}`).join("\n").length}`;
        if (dialogueRepairSignatureRef.current === signature) return;
        dialogueRepairSignatureRef.current = signature;
        onConfigChange(node.id, {
            scriptRows: repaired,
            scriptRaw: storyScriptToMarkdown(repaired, node.metadata?.scriptTitle, presetId),
        });
    }, [connectedTextValue, isRunning, node.id, node.metadata?.scriptTitle, onConfigChange, presetId, rows, source]);
    /**
     * 「五套执行方案」：`builtin` = 预设自带的内置提示词；`library` = 词库（分镜表 · 首帧图和视频提示词）；
     * `x20` = 词库（火_X20_主图分镜图_简洁版）；`director` = 词库（影视分镜导演）；`muse` = 词库（muse-长视频）
     * —— **默认是第四套（境界原版）**，见 `resolveAutoApplyScriptScheme`（词库里没「影视分镜导演」才退第七套、第二套）；其余各套只手动选。
     *
     * 为什么只预填、不另开注入通道：三个字段本来就是节点级覆盖入口，预填完用户还能照常点开改；
     * 而且切换方案**绝不碰 `scriptSource`** —— 用户单独设定的分镜表识别内容（第四套那套
     * `**主体与动作提示词：**` / `- **景别／机位**：` 模版）必须被方案原样继承（这正是用户 02/03 的要求）。
     */
    const schemeId = resolveScriptSchemeId(node.metadata?.scriptScheme);
    /**
     * 第六套的「自定义 / 分镜」提示词来自**画布技能库**（doc 技能的 `systemHint`），不是词库 ——
     * 运行时按标题取，用户在设置里改了技能内容，这里自动跟着变；代码里不写死任何一段提示词全文。
     */
    const skillPacks = useChatSkillPacksStore((state) => state.packs);
    /** 各套方案的预填内容（第一套没有预填），按方案 id 取，避免再多几套时到处写三元表达式。 */
    const schemePrefills = useMemo<Record<ScriptLibrarySchemeId, ScriptSchemePrefill>>(
        () => ({
            library: buildScriptSchemePrefill(globalConfig?.textPrompts, "library"),
            x20: buildScriptSchemePrefill(globalConfig?.textPrompts, "x20"),
            director: buildScriptSchemePrefill(globalConfig?.textPrompts, "director"),
            muse: buildScriptSchemePrefill(globalConfig?.textPrompts, "muse"),
            ghost: buildScriptGhostPrefill(globalConfig?.textPrompts, skillPacks),
            moman: buildScriptMomanPrefill(globalConfig?.textPrompts, skillPacks),
            mashu: buildScriptMashuPrefill(globalConfig?.textPrompts, skillPacks),
            // 第九套：自定义 / 分镜跟链接文本走，资产仍取词库。
            novideo: buildScriptSchemePrefill(globalConfig?.textPrompts, "novideo", connectedText),
        }),
        [connectedText, globalConfig?.textPrompts, skillPacks],
    );
    const libraryPrefill = schemePrefills.library;
    const x20Prefill = schemePrefills.x20;
    const directorPrefill = schemePrefills.director;
    const musePrefill = schemePrefills.muse;
    const ghostPrefill = schemePrefills.ghost;
    const momanPrefill = schemePrefills.moman;
    const mashuPrefill = schemePrefills.mashu;
    const novideoPrefill = schemePrefills.novideo;
    /** 当前方案对应的预填（第一套没有预填）。 */
    const schemePrefill: ScriptSchemePrefill | null = schemeId === "builtin" ? null : schemePrefills[schemeId];
    /**
     * 三段的**实际取值** —— 默认跟随**实时词库**，只有被「固定」的那段才用节点上存的那份。
     *
     * 用户 2026-11-08 报障：「词库更新了，脚本生成器生图却适配不上」。根因是三段提示词在建节点时
     * 从词库**预填一次**进 metadata，之后生成读的是那份快照 —— 词库改了也不动，等于固定化。
     * 现在解析收在 `resolveScriptPromptValues`（与生成链路 `project.tsx` 的 `resolveScriptPromptsOf`
     * **同一个函数**）：界面显示的就是「此刻真正会发给模型的内容」，不再有第二份真相。
     */
    const promptPins = node.metadata?.scriptPromptPins;
    const scriptPromptValues = useMemo(
        () =>
            resolveScriptPromptValues({
                scheme: schemeId,
                textPrompts: globalConfig?.textPrompts,
                skills: skillPacks,
                linkedText: connectedText,
                pins: promptPins,
                stored: {
                    system: node.metadata?.scriptSystemPrompt,
                    asset: node.metadata?.scriptAssetPrompt,
                    shot: node.metadata?.scriptShotPrompt,
                },
            }),
        [connectedText, globalConfig?.textPrompts, node.metadata?.scriptAssetPrompt, node.metadata?.scriptPromptPins, node.metadata?.scriptShotPrompt, node.metadata?.scriptSystemPrompt, promptPins, schemeId, skillPacks],
    );
    /** 这套方案**有没有**可跟随的词库内容（第一套没有 → 三段只能靠节点自己那份）。 */
    const schemeHasLibraryPrompts = Boolean(scriptPromptValues.live);
    /** 取消某一段的「固定」（回到跟随词库）。 */
    const unpinPrompt = (field: ScriptPromptField) => {
        const next = { ...(promptPins || {}) };
        delete next[field];
        return next;
    };
    /**
     * 手动追加的资产列（用户自建：「宠物」「车辆」…）。行为与内置资产列一致 ——
     * 格子里能挂图、能上锁，铺链路时按 `role` 连进这一镜的图片节点。
     */
    const extraColumns = useMemo(() => normalizeStoryScriptExtraColumns(node.metadata?.scriptExtraColumns), [node.metadata?.scriptExtraColumns]);
    // 存量资产挂载收敛（2027-01-02）：打开节点就把「一个名称多张图」写回收成每名 1 张，
    // 不必等铺链路 / 重新生成。收敛函数幂等，收敛后 changed=false 不再写回。
    useEffect(() => {
        if (isRunning || !rows.length) return;
        const compact = compactStoryScriptCellAssets({
            cells: node.metadata?.scriptCellAssets,
            locks: node.metadata?.scriptNameLocks,
            rows,
            extras: extraColumns,
            preset: presetId,
        });
        if (!compact.changed) return;
        onConfigChange(node.id, {
            scriptCellAssets: compact.cells,
            scriptNameLocks: compact.locks,
        });
    }, [isRunning, node.id, node.metadata?.scriptCellAssets, node.metadata?.scriptNameLocks, onConfigChange, presetId, rows, extraColumns]);
    /**
     * 资产挂载口径（`metadata.scriptAssetMountMode`）：缺省 = `strict`（只挂这一镜真的写到的资产）。
     * 表格右上角那颗「资产精简 / 资产全量」按钮改的就是它；生成分镜表、铺链路、单镜铺视频三处都读同一个键。
     */
    const assetMountMode = resolveScriptAssetMountMode(node.metadata?.scriptAssetMountMode);
    /** 铺视频链路前是否按方案04排版写入（**缺省关**，2026-12-07 用户要求默认关闭；显式 `true` 才开）。 */
    const scheme04FormatPrompt = node.metadata?.scriptScheme04FormatPrompt === true;
    /** 铺视频链路是否按 AB 镜六段式写入（**缺省开**，用户 2026-12-06 要求默认 AB 镜；显式 `false` 才关，开时优先于方案04）。 */
    const abShotFormatPrompt = node.metadata?.scriptAbShotFormatPrompt !== false;
    /** 铺视频链路是否写入人物站位描述（缺省开；显式 `false` 才关）。 */
    const includeBlockingPrompt = node.metadata?.scriptIncludeBlockingPrompt !== false;
    /** 铺视频链路是否移除「- **人物站位与构图：**」行（缺省开 = 移除）。 */
    const omitBlockingComposition = node.metadata?.scriptOmitBlockingCompositionPrompt !== false;
    /** 加剧情重生成是否保持与上下镜站位一致（缺省开；显式 `false` 才关）。 */
    const keepBlockingConsistency = node.metadata?.scriptKeepBlocking !== false;
    // 表格实际渲染的列 = 预设列 + 自建资产列（解析 / 导出仍只按预设列走，自建列是用户手填的）。
    const columns = useMemo(() => getStoryScriptColumnsWithExtras(presetId, extraColumns), [presetId, extraColumns]);
    /**
     * 展开后的分镜表固定走简洁版：描述、站位展开、音色、音效、风格这些长列不画出来。
     * **不删数据** —— 行里那些字段照旧，铺链路和导出仍读完整行。
     * 完整版不再作为显示档切换。旧节点若存过 `scriptCompactColumns: false`，展开后也按简洁版画。
     */
    const compactColumns = true;
    /**
     * 渲染用的列：简洁版过滤 + 列宽放大（`STORY_SCRIPT_COLUMN_WIDTH_SCALE`，用户要求横向宽度增宽 1 倍）。
     * ⚠️ 只有**渲染 / 表宽 / 自动适配签名**走它；行编辑、导出、铺链、任务书仍用完整的 `columns`。
     */
    const displayColumns = useMemo(() => resolveStoryScriptDisplayColumns(columns, compactColumns), [columns, compactColumns]);
    /**
     * 「缩放」态 = 整张分镜表**收起不显示**（用户 2026-11-11 第 03 条）。
     *
     * 显示只在缩放版和简洁版之间切换。缩放后表格内容全部收起，只是不显示，
     * 不影响铺链路和资产连线。默认缩放版，要看表时再点开。
     *
     * 两个硬约束：
     *  ① **只是不渲染**：`rows` / `metadata.scriptCellAssets` / 连线一个字节都不动，铺链路、一键视频、
     *     批量重生成读的都是 metadata，所以收起态下照常能跑（这也是为什么不能「收起就清空行」）；
     *  ② 默认收起（`undefined` 按收起算），所以必须给一条**看得懂的提示条**，否则用户会以为表丢了。
     */
    const tableCollapsed = node.metadata?.scriptTableCollapsed !== false;
    const collapsedStripRef = useRef<HTMLDivElement | null>(null);
    // 勾选列只在「支持批量操作」时出现（没接线就完全不占宽度）。
    const showRowSelect = Boolean(onRegenerateRows || onBuildShotVideos);
    // 「声音」列：逐镜挂台词配音 / 音效。接线了才出现（旧调用点不受影响）。
    const showRowAudios = Boolean(onRowAudiosChange || onRowAudioImport);
    // 勾选列挂在 preset 列之前，所以表格实际宽度要把它一起算上（否则自动适配会窄）。
    const tableWidth = useMemo(
        () =>
            displayColumns.reduce((sum, column) => sum + column.width, 0) +
            TABLE_ACTION_WIDTH +
            (showRowSelect ? TABLE_SELECT_WIDTH : 0) +
            (showRowAudios ? TABLE_AUDIO_WIDTH : 0),
        [displayColumns, showRowSelect, showRowAudios],
    );

    const [view, setView] = useState<"source" | "table">(rows.length ? "table" : "source");
    const [editing, setEditing] = useState<{ rowIndex: number; key: string } | null>(null);
    /**
     * 双击缩略图看大图（分镜表里的参考图缩略图、插入资产格里的图）。
     *
     * 引用条的缩略图**单击另有含义**（轮转资产分类：角色 → 场景 → 道具…），而浏览器在双击时会先补两次
     * `click` —— 直接挂 `onDoubleClick` 的结果是「分类先连转两格，才弹大图」。所以单击延迟 260ms 再执行，
     * 第二击落在窗口内就撤销那一击、只走预览。`key` 用来区分是不是同一张图（连点两张不同的图不该判双击）。
     */
    const [previewImage, setPreviewImage] = useState<{ src: string; title: string } | null>(null);
    const singleClickRef = useRef<{ key: string; timer: number; run: () => void } | null>(null);
    /** 返回 `true` = 这一击构成双击（单击动作已被撤销，调用方去开预览）。 */
    const armSingleClick = (key: string, run: () => void) => {
        const pending = singleClickRef.current;
        if (pending) {
            window.clearTimeout(pending.timer);
            singleClickRef.current = null;
            if (pending.key === key) return true;
            // 点了另一张图：把上一击补上，别把它吞掉。
            pending.run();
        }
        const timer = window.setTimeout(() => {
            singleClickRef.current = null;
            run();
        }, 260);
        singleClickRef.current = { key, timer, run };
        return false;
    };
    useEffect(
        () => () => {
            if (singleClickRef.current) window.clearTimeout(singleClickRef.current.timer);
        },
        [],
    );
    // 剧本原文 / 补充要求走本地草稿，失焦才写回 metadata：每个字都 setNodes 会让整张画布
    // 逐键重渲（文本节点也是靠对话框规避这一点的），生成时再显式把草稿交给上层。
    const [sourceDraft, setSourceDraft] = useState(source);
    const [promptDraft, setPromptDraft] = useState(extraPrompt);
    const bodyRef = useRef<HTMLDivElement>(null);
    /** 分镜表上沿的横向滑条：和表体 `scrollLeft` 双向同步，内容多时不用滚到最底下再左右拖。 */
    const topScrollRef = useRef<HTMLDivElement>(null);
    const topScrollInnerRef = useRef<HTMLDivElement>(null);
    const [topScrollVisible, setTopScrollVisible] = useState(false);
    /** 生成分镜表时的流式原文区：必须自己拦 wheel，否则画布会当成缩放。 */
    const streamScrollRef = useRef<HTMLPreElement>(null);
    // 自动适配窗口尺寸时用来实测内容高度：表体是滚动容器，scrollHeight 会被窗口高度顶住，
    // 所以量 <table> 自身的布局高度（不受滚动影响），chrome 用「外壳高 − 表体可视高」反推。
    const tableRef = useRef<HTMLTableElement>(null);
    const shellRef = useRef<HTMLDivElement>(null);
    // 从 metadata 恢复「已适配过的内容签名」：节点滚出视口会卸载，回来时若签名已记录就不再
    // 重新适配，免得把用户手动拉伸的尺寸又拽回内容尺寸。
    const lastAutoSizeKeyRef = useRef(node.metadata?.scriptAutoSizeKey || "");
    // 全屏查看：内容区改走 portal 铺满视口（z 值卡在画布 chrome 之上、antd Modal 之下）。
    const [fullscreen, setFullscreen] = useState(false);
    const [assetDialogOpen, setAssetDialogOpen] = useState(false);
    /** 「一键批量生成资产图」弹窗（勾选哪些不生 / 只生哪一类）。 */
    const [batchAssetOpen, setBatchAssetOpen] = useState(false);
    /** 「沿用资产」弹窗（从上一集搬资产：图 / 资产名锁 / 自建列 / 出片参数）。 */
    const [inheritOpen, setInheritOpen] = useState(false);
    /** 逐镜「镜头图」弹窗当前瞄准的那一镜（null = 未打开）。 */
    const [rowAssetTarget, setRowAssetTarget] = useState<{ shotNo: number; ids: string[] } | null>(null);
    /** 「按镜按资产」弹窗当前瞄准的那一格（null = 未打开）。 */
    const [cellAssetTarget, setCellAssetTarget] = useState<{ shotNo: number; columnKey: string; label: string; ids: string[] } | null>(null);
    /** 「声音」列弹窗当前瞄准的那一镜（null = 未打开）。 */
    const [rowAudioTarget, setRowAudioTarget] = useState<{ shotNo: number; ids: string[] } | null>(null);
    /** 正把文件从系统拖到节点上（显示落区提示）。 */
    const [fileDragging, setFileDragging] = useState(false);
    // 「自定义提示词」弹窗：三种用途共用一个文本编辑弹窗（见下方 dialog）：
    //  - system：整段替换系统提示词（= 换一个生成器）；
    //  - asset / shot：只往任务书里加一段专项要求，各管一组列（见 story-script.ts 的 *PromptSection）。
    const [customPromptKind, setCustomPromptKind] = useState<"system" | "asset" | "shot" | null>(null);
    // 是否已自定义：决定 chip 的高亮态与是否显示「恢复预设提示词」。
    // ⚠️ 判据是**固定标记**（`scriptPromptPins`），不是「字段里有没有字」—— 词库方案下那三段随时都有
    // 内容（跟随词库），按「有字」判会让每颗 chip 永远高亮（用户 2026-11-08：「不要固定化」）。
    // 第一套没有词库内容，那时字段里有字就是用户自己写的，仍按老口径判。
    const hasCustomSystemPrompt = Boolean(promptPins?.system) || (!schemeHasLibraryPrompts && hasScriptSystemPromptOverride(node.metadata?.scriptSystemPrompt));
    /** 「资产提示词」是否已固定（角色 / 场景 / 道具 / 人物站位怎么写）。 */
    const hasCustomAssetPrompt = Boolean(promptPins?.asset) || (!schemeHasLibraryPrompts && hasScriptGenerationPrompt(node.metadata?.scriptAssetPrompt));
    /** 「分镜提示词」是否已固定（分镜提示词 / 视频运动提示词 / 风格提示词怎么写）。 */
    const hasCustomShotPrompt = Boolean(promptPins?.shot) || (!schemeHasLibraryPrompts && hasScriptGenerationPrompt(node.metadata?.scriptShotPrompt));
    /**
     * 勾选的行（存 rowIndex，不是镜号）。只服务于「批量重生成 / 批量铺视频」。
     * 任何会改变行顺序或行数的操作（调序 / 删行 / 重新生成整表）都会把它清空——
     * 索引一变，勾选就指到别人身上了，清空比错位安全。
     */
    const [selectedRows, setSelectedRows] = useState<Set<number>>(() => new Set());
    /** 「加剧情 / 批量重生成」弹窗：瞄准的行索引（空 = 未打开）。 */
    const [rowEditTarget, setRowEditTarget] = useState<number[] | null>(null);
    const [rowPlotDraft, setRowPlotDraft] = useState("");
    /**
     * 单元格是否完整显示。默认 `true`（用户要求：不用拖滑条也要看全内容），
     * 切到 `false` 时退回「4 行 + 悬停看全文」，用来把很长的提示词列压扁。
     */
    const [showFullText, setShowFullText] = useState(true);
    /** 「添加资产列」弹窗：列名草稿 + 分类（默认场景 = 对每一镜都成立，最不容易「只连到一镜」）。 */
    const [addColumnOpen, setAddColumnOpen] = useState(false);
    const [addColumnLabel, setAddColumnLabel] = useState("");
    const [addColumnRole, setAddColumnRole] = useState<ScriptAssetRole>("scene");
    // 「按住空格 = 小抓手」：光标变 grab，按住拖动直接平移表体（scrollLeft/scrollTop），不用去够滑条。
    // 与画布的空格平移是同一手势，但这里作用在表体上 —— 表体内按下必须截住 mousedown/pointerdown，
    // 否则 project.tsx 的 handleNodeMouseDown（节点外壳 onMouseDown）会把整个节点拖走。
    const [spacePanArmed, setSpacePanArmed] = useState(false);
    const [spacePanning, setSpacePanning] = useState(false);
    const spaceHeldRef = useRef(false);
    const spaceHoverRef = useRef(false);
    const spacePanStateRef = useRef<{ pointerId: number; startX: number; startY: number; scrollLeft: number; scrollTop: number } | null>(null);

    useEffect(() => {
        const isEditableTarget = (target: EventTarget | null) => {
            if (!(target instanceof Element)) return false;
            return target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement || Boolean(target.closest("[contenteditable='true'],[data-canvas-text-input]"));
        };
        const syncArmed = () => setSpacePanArmed(spaceHeldRef.current && spaceHoverRef.current);
        const handleKeyDown = (event: KeyboardEvent) => {
            if (event.code !== "Space") return;
            spaceHeldRef.current = true;
            // 输入框里按空格是打字，不拦截；只在表体悬停时亮抓手。
            if (isEditableTarget(event.target)) return;
            // 与画布空格平移一致：挡掉空格默认的页面滚动。
            event.preventDefault();
            syncArmed();
        };
        const handleKeyUp = (event: KeyboardEvent) => {
            if (event.code !== "Space") return;
            spaceHeldRef.current = false;
            spacePanStateRef.current = null;
            setSpacePanning(false);
            syncArmed();
        };
        const handleBlur = () => {
            spaceHeldRef.current = false;
            spacePanStateRef.current = null;
            setSpacePanning(false);
            syncArmed();
        };
        window.addEventListener("keydown", handleKeyDown);
        window.addEventListener("keyup", handleKeyUp);
        window.addEventListener("blur", handleBlur);
        return () => {
            window.removeEventListener("keydown", handleKeyDown);
            window.removeEventListener("keyup", handleKeyUp);
            window.removeEventListener("blur", handleBlur);
        };
    }, []);

    useEffect(() => {
        setSourceDraft(source);
    }, [source]);

    useEffect(() => {
        setPromptDraft(extraPrompt);
    }, [extraPrompt]);

    const canGenerate = Boolean(sourceDraft.trim() || connectedTextValue) && !isRunning;
    /**
     * 「一键视频」的按钮文案：跑起来后显示**当前阶段**（用户不点开控制台也要知道卡在哪一步），
     * 暂停态显示「已暂停」，让用户一眼看出这条自动化停下来了。
     */
    const oneClickRunning = oneClickVideo?.status === "running";
    const oneClickLabel = oneClickRunning
        ? t(oneClickVideo?.stage === "script" ? "canvas.scriptNode.oneClickStageScript" : oneClickVideo?.stage === "image" ? "canvas.scriptNode.oneClickStageImage" : "canvas.scriptNode.oneClickStagePipeline")
        : oneClickVideo?.status === "paused"
          ? t("canvas.scriptNode.oneClickPaused")
          : t("canvas.scriptNode.oneClickVideo");
    /**
     * 「一键生表生图」（用户 2026-11-20）：与「一键视频」**共用同一条运行态**（同一个 `oneClickVideoRuns`）——
     * 它本来就是同一条编排只把第三步关掉，另开一套状态会让暂停令牌 / 防连点各走一路，反而容易互掐。
     *
     * 所以只有文案要分开：跑起来仍显示当前阶段（用户要知道卡在哪一步），但**空闲态不能回落到
     * 「一键视频」**（那条跑完 `stage` 是 `pipeline`），这里最多到「生成图片…」。
     */
    const storyboardImagesLabel = oneClickRunning
        ? t(oneClickVideo?.stage === "script" ? "canvas.scriptNode.oneClickStageScript" : "canvas.scriptNode.oneClickStageImage")
        : oneClickVideo?.status === "paused"
          ? t("canvas.scriptNode.oneClickPaused")
          : t("canvas.scriptNode.oneClickStoryboardImages");
    /**
     * 「一键生图 / 一键铺视频链路并生成」三态（用户 2026-11-18：**再点一次 = 暂停**）。
     *
     * 🔴 运行中**不能 disabled** —— 以前 disabled 就是「点了没反应」的根因：
     * 用户想停只能去画布上逐张点停止。现在运行中可点，点了交给 `onPauseScriptTask` 打暂停令牌，
     * 上层循环读到就**不再发下一张图 / 下一段视频、也不再重试**。
     */
    const imageTaskRunning = imageTaskRun?.status === "running";
    const imageTaskPaused = imageTaskRun?.status === "paused";
    const imageTaskLabel = imageTaskRunning ? t("canvas.scriptNode.taskPause") : imageTaskPaused ? t("canvas.scriptNode.taskPaused") : t("canvas.scriptNode.directAsset");
    const videoTaskRunning = videoTaskRun?.status === "running";
    const videoTaskPaused = videoTaskRun?.status === "paused";
    const videoTaskLabel = videoTaskRunning ? t("canvas.scriptNode.taskPause") : videoTaskPaused ? t("canvas.scriptNode.taskPaused") : t("canvas.scriptNode.pipelineVideoGenerate");
    /** 运行 / 暂停两态的公共描边色：红色 = 「这条自动化停下了 / 再点就停」，与「一键视频」暂停态一致。 */
    const taskTone = (running: boolean, paused: boolean) => (running ? theme.toolbar.activeText : paused ? "#dc2626" : theme.toolbar.activeText);
    /**
     * 源内容里认到的「逐镜模版」块数（`- **首帧图片提示词**：…` 那种）。
     * >0 就说明「分镜提示词 / 视频运动提示词 / 风格提示词」会按模版原文填进去。
     * 以前这个判断完全不可见：三列为空时用户只能猜是「没认出来」还是「模型没生成」。
     */
    const templateShots = useMemo(() => countStoryScriptTemplateShots(sourceDraft), [sourceDraft]);
    const activeReferences = useMemo(() => (references || []).filter((item) => item.active), [references]);
    // 「试一试」只在真·空场景出现（没结果、没连线、没手填），否则会挤占输入区。
    const showTryActions = !rows.length && activeReferences.length === 0 && !sourceDraft.trim();
    // 「添加资产」入口：导入 / 链接 / 生成（含一键批量生成）里有一条能用就显示。
    const showAssetEntry = Boolean(onImportAssets || onLinkAssets || onGenerateAsset || onBatchGenerateAssets);

    /**
     * 一键批量生成的候选：分镜表里能抽出来的角色 / 场景 / 道具（按名字去重）。
     *
     * 判断「这个资产已经有图了吗」有三条来源（口径全在 `lib/canvas/script-asset-*.ts`，组件不自己算）：
     *  ① 已连到本节点的图片，**精确同名 + 同分类**（老口径：出过图的资产图会变成上游素材）；
     *  ② 同上，**名字相近**（`林晚 定妆（正面）` 也算 `林晚`）—— 用户「把图连上来、改个大概相关的名字、
     *     别再生一遍」走的就是这条；
     *  ③ `scriptNameLocks` 里已经指定的图（上一集沿用来 / 在「按镜按资产」里逐格挑的，未必连在本节点）。
     * 对不上就当作没有 —— 宁可多勾一条让用户取消，也别静默漏掉一张该出的资产图。
     */
    const aliveImageIds = useMemo(() => (imageCandidates || []).map((item) => item.id), [imageCandidates]);
    const batchAssetItems = useMemo(() => {
        if (!onBatchGenerateAssets || !rows.length) return [] as ScriptAssetBatchItem[];
        // 分类**原样**传（可能是 null）：没在画布上分类过的素材只按名字认 —— 用户刚拖进来的场景图
        // 默认落在「角色」上，要是连分类一起卡死，它就永远认不上场景，会被重复生成一遍。
        // 用户亲手解绑过的图不算「已有图」：格子已经空了，批量生图得重新出一张。
        const alignSkip = node.metadata?.scriptAssetAlignSkip;
        const existing = activeReferences
            .filter((reference) => reference.kind === "image")
            .filter((reference) => !isScriptAssetAlignSkipped(alignSkip, reference.title))
            .map((reference) => ({ nodeId: reference.nodeId, title: reference.title, role: assetRoles?.[reference.nodeId] ?? null }));
        return mergeScriptAssetBatchLockedIds(buildScriptAssetBatchItems(rows, existing), nameLocks, aliveImageIds);
    }, [activeReferences, aliveImageIds, assetRoles, nameLocks, node.metadata?.scriptAssetAlignSkip, onBatchGenerateAssets, rows]);
    /**
     * **预挂资产自动对齐**（用户 2026-11-13 口径：「把图连上来、改个大概相关的名字，就自动挂到表里、
     * 不再二次生成」）。
     *
     * 为什么做成 effect 而不是挂在「连线成功」的回调上：用户常常**先连线、后改标题**，而改标题发生在
     * 画布节点上、没有任何回调能钩。这里拿「连进来的素材 id + 标题」当签名，签名一变就算一遍：
     *  - 幂等：`shouldApplyScriptAssetAlignment` 只在真有新锁 / 新分类时才为真，写完之后再算就是空；
     *  - 不自激：写 metadata → 重渲染 → 签名没变 → `alignBusyRef` 直接短路（否则会无限写）。
     */
    /**
     * 对白说话人指纹：表生成 / 改对白后必须重跑音色挂载。
     * 🔴 以前签名只看「连进来的图/音频 id+标题」——先连音频、对白还是「无」，图对齐成功后
     * `alignBusyRef` 锁死同一签名；用户后来才把第 5 镜改成「角色A：…」时，音色永远不会再挂上去。
     */
    const dialogueVoiceFingerprint = useMemo(
        () =>
            rows
                .map((row, index) => {
                    const shotNo = Number(row?.shot_no) || index + 1;
                    // 与挂载判据同源：只扫对白列说话人。
                    return `${shotNo}:${collectScriptShotVoiceSpeakers(row).join(",")}`;
                })
                .join("|"),
        [rows],
    );
    /**
     * 🔴 图片对齐 / 音色对齐必须分签名、分忙碌锁。
     * 以前共用一个 `alignBusyRef`：图先对上 → 写入成功就锁死整段签名 → 同一次里音色没挂上，
     * 之后对白明明是「红月：…」、音频标题也是「红月」，也永远不会再跑音色对齐。
     */
    const assetAlignSignature = useMemo(
        () =>
            activeReferences
                .filter((reference) => reference.kind === "image")
                .map((reference) => `${reference.nodeId}:${reference.title}`)
                .join("|"),
        [activeReferences],
    );
    const voiceAlignSignature = useMemo(
        () => {
            const refs = activeReferences
                .filter((reference) => reference.kind === "audio")
                .map((reference) => `${reference.nodeId}:${reference.title}`)
                .join("|");
            // v2：只按对白挂，并允许摘掉错挂；升版本逼一次重跑，清掉「每镜全挂」的旧数据。
            return `v2-dialogue::${refs}::${dialogueVoiceFingerprint}`;
        },
        [activeReferences, dialogueVoiceFingerprint],
    );
    const assetAlignBusyRef = useRef("");
    const voiceAlignBusyRef = useRef("");
    useEffect(() => {
        if (!onAlignAssets || !rows.length || isRunning) return;
        const patch: Partial<CanvasNodeMetadata> = {};
        let voicePlanApplied: ReturnType<typeof planScriptVoiceAlignment> | null = null;

        if (assetAlignSignature && assetAlignBusyRef.current !== assetAlignSignature) {
            const candidates: ScriptAssetAlignCandidate[] = activeReferences
                .filter((reference) => reference.kind === "image")
                .map((reference) => ({ nodeId: reference.nodeId, title: reference.title }));
            // `scriptAssetAlignSkip` = 用户亲手解绑过的图片 / 音频标题。
            const plan = planScriptAssetAlignment({
                scriptNode: node,
                candidates,
                rows,
                preset: presetId,
                extras: extraColumns,
                skipNames: node.metadata?.scriptAssetAlignSkip,
            });
            assetAlignBusyRef.current = assetAlignSignature;
            if (shouldApplyScriptAssetAlignment(plan)) Object.assign(patch, plan.metadata);
        }

        if (voiceAlignSignature && voiceAlignBusyRef.current !== voiceAlignSignature) {
            /**
             * **音色**：只按对白列说话人挂。标题带「红月」的音频，
             * 对白写着 `红月：“…”` 的那一镜才进「声音」列；角色列有人也不挂。
             */
            const voiceCandidates = activeReferences
                .filter((reference) => reference.kind === "audio")
                .map((reference) => ({ nodeId: reference.nodeId, title: reference.title }));
            const voicePlan = planScriptVoiceAlignment({
                scriptNode: node,
                candidates: voiceCandidates,
                rows,
                skipNames: node.metadata?.scriptAssetAlignSkip,
            });
            voiceAlignBusyRef.current = voiceAlignSignature;
            if (shouldApplyScriptVoiceAlignment(voicePlan)) {
                Object.assign(patch, voicePlan.metadata);
                voicePlanApplied = voicePlan;
            }
        }

        if (!Object.keys(patch).length) return;
        onAlignAssets(node.id, patch);
        if (voicePlanApplied) {
            const names = Array.from(new Set(voicePlanApplied.matches.map((item) => item.title).filter(Boolean)));
            if (names.length) message.success(t("canvas.scriptNode.alignVoiceMounted", { count: names.length, names: names.join("、") }));
            const unmatched = voicePlanApplied.unmatched.map((item) => item.title).filter(Boolean);
            if (unmatched.length) message.info(t("canvas.scriptNode.alignVoiceUnmatched", { names: unmatched.join("、") }));
        }
    }, [activeReferences, assetAlignSignature, extraColumns, isRunning, message, node, onAlignAssets, presetId, rows, t, voiceAlignSignature]);
    /**
     * 表内残留「女主/男主」、叠坏的 `（便服）（便服）…`、或视频提示词八段被压成一行 → 自愈。
     */
    const assetNameSyncBusyRef = useRef("");
    useEffect(() => {
        if (isRunning || !rows.length) return;
        const proseBlob = rows
            .map((row) =>
                [
                    row.dialogue,
                    row.sound,
                    row.character_voice,
                    row.character_1,
                    row.character_2,
                    row.blocking_detail,
                    row.character_action,
                    row.visual_description,
                    row.video_motion_prompt,
                    row.shot_prompt,
                ]
                    .filter(Boolean)
                    .join("\n"),
            )
            .join("\n");
        // 裸占位 `女主` 与占位+造型 `女主（便服）` 都要自愈。
        const hasBarePlaceholder = /(?:女主人公|女主角|女一号|女主|女一|男主人公|男主角|男一号|男主|男一)/u.test(proseBlob);
        const hasStackedVariant = /（([^（）]{1,4})）（\1）/.test(proseBlob);
        const hasFlattenedVideoPrompt = rows.some((row) => {
            const blob = `${row.video_motion_prompt || ""}\n${row.shot_prompt || ""}`;
            return /-\s*\*\*[^*\n]+?\*\*/.test(blob) && (blob.match(/-\s*\*\*/g) || []).length >= 2 && !/\n\s*-\s*\*\*/.test(blob);
        });
        if (!hasBarePlaceholder && !hasStackedVariant && !hasFlattenedVideoPrompt) {
            assetNameSyncBusyRef.current = "";
            return;
        }
        const lockKeys = Object.keys(node.metadata?.scriptNameLocks || {}).sort().join(",");
        const roleKeys = Object.entries(node.metadata?.scriptAssetRoles || {})
            .map(([id, role]) => `${id}:${role}`)
            .sort()
            .join(",");
        const signature = `${rows.length}:${proseBlob.length}:${lockKeys}:${roleKeys}:${assetAlignSignature}:${hasFlattenedVideoPrompt ? 1 : 0}`;
        if (assetNameSyncBusyRef.current === signature) return;
        const lockNodes = activeReferences
            .filter((reference) => reference.kind === "image")
            .map((reference) => ({ id: reference.nodeId, title: reference.title }));
        for (const [name, ids] of Object.entries(node.metadata?.scriptNameLocks || {})) {
            for (const id of ids || []) {
                if (lockNodes.some((item) => item.id === id)) continue;
                lockNodes.push({ id, title: name });
            }
        }
        const roles = node.metadata?.scriptAssetRoles || {};
        const renames = buildScriptAssetRenamesForTable({
            rows,
            locks: node.metadata?.scriptNameLocks,
            allNodes: lockNodes,
            preset: presetId,
            extras: extraColumns,
            cells: node.metadata?.scriptCellAssets,
            roles,
        });
        const applied = applyScriptAssetNameRenames({
            rows,
            locks: node.metadata?.scriptNameLocks,
            renames,
            preset: presetId,
            extras: extraColumns,
            allNodes: lockNodes,
            cells: node.metadata?.scriptCellAssets,
            roles,
        });
        // 还改不动（锁/角色图尚未齐）→ 别占住 signature，等资产齐了再跑。
        if (!applied.changed) {
            if (hasBarePlaceholder) assetNameSyncBusyRef.current = "";
            else assetNameSyncBusyRef.current = signature;
            return;
        }
        assetNameSyncBusyRef.current = signature;
        onConfigChange(node.id, {
            scriptRows: applied.rows,
            scriptRaw: storyScriptToMarkdown(applied.rows, node.metadata?.scriptTitle, presetId),
            scriptNameLocks: applied.locks,
        });
    }, [
        activeReferences,
        assetAlignSignature,
        extraColumns,
        isRunning,
        node.id,
        node.metadata?.scriptAssetRoles,
        node.metadata?.scriptCellAssets,
        node.metadata?.scriptNameLocks,
        node.metadata?.scriptTitle,
        onConfigChange,
        presetId,
        rows,
    ]);
    /**
     * 「一键直接生图」要生的那几条（只算按钮显不显示 / 提示里的数字）。
     *
     * 与 `batchAssetItems` 的差别：① 不管人物站位图；② 只计**还缺图**的（`existingNodeIds` 为空）——
     * 与 `handleDirectGenerateScriptAssets` 跳过已有图的口径一致，避免提示写「76 个全部生成」。
     */
    const directAssetItems = useMemo(
        () => batchAssetItems.filter((item) => isScriptAssetDirectRole(item.role) && !item.existingNodeIds.length),
        [batchAssetItems],
    );
    // 「镜头图」列已从表里移除（见文件头常量处的说明），所以这里不再判断是否显示它。
    // 「按镜按资产」图位：资产列（角色1 / 场景 / 道具 / 人物站位 + 自建资产列）格子里的缩略图 + 「+」。
    const showCellAssets = Boolean(onCellAssetsChange || onCellAssetImport || onCellAssetGenerate);
    /**
     * 每一镜「缺哪些资产」（整组都空才算缺）。三处共用这一份：
     *  - 行内「补资产」按钮（这一镜真有缺列才出现）；
     *  - 底部「补齐全部资产」按钮（计数 + 可点性）；
     *  - 批量补齐时决定跳过哪些行（空数组的行不发请求）。
     */
    const rowAssetFillTargets = useMemo(
        () => rows.map((row) => collectStoryScriptAssetFillTargets(presetId, row, extraColumns)),
        [rows, presetId, extraColumns],
    );
    const missingAssetRowCount = useMemo(() => rowAssetFillTargets.filter((targets) => targets.length).length, [rowAssetFillTargets]);
    /**
     * 「资产描述只在首现镜写全」→ 后面几镜的描述格是空的。纯显示用的占位表：`镜号:描述列key` → 首现镜号。
     * 只影响这一格的提示文案，**不改数据**（导出 / 下游看到的仍是空，不是「（同第 3 镜）」）。
     */
    const assetDescriptionHints = useMemo(() => buildStoryScriptAssetDescriptionHints(rows, presetId), [rows, presetId]);
    // 缩略图 / 标题查表（按节点 id）。节点被删后取不到，渲染时会退化成占位图标。
    const imageLookup = useMemo(() => {
        const map = new Map<string, ScriptAssetCandidate>();
        for (const item of imageCandidates || []) map.set(item.id, item);
        return map;
    }, [imageCandidates]);
    /** 音频节点查表（声音列的胶囊要显示文件名；顺带过滤掉已经不在画布上的 id）。 */
    const audioLookup = useMemo(() => {
        const map = new Map<string, ScriptAssetCandidate>();
        for (const item of audioCandidates || []) map.set(item.id, item);
        return map;
    }, [audioCandidates]);
    /**
     * 声音试听：整张表共用一个 `<audio>` 元素，同一时刻只播一条（点另一条会自动停掉上一条）。
     * 音频节点的 `content` 就是可播放的 URL（本地 blob 或远端 CDN 地址）。
     */
    const audioPlayerRef = useRef<HTMLAudioElement | null>(null);
    const [playingAudioId, setPlayingAudioId] = useState<string | null>(null);
    const toggleAudioPreview = (audioId: string, url: string) => {
        const current = audioPlayerRef.current;
        if (playingAudioId === audioId) {
            current?.pause();
            setPlayingAudioId(null);
            return;
        }
        if (!url) return;
        // 用局部常量收口：直接读 `ref.current` 的话 TS 的 null 收窄会被「ref 可能被改」打断。
        const player = current || new Audio();
        if (!current) {
            audioPlayerRef.current = player;
            player.addEventListener("ended", () => setPlayingAudioId(null));
        }
        if (player.src !== url) player.src = url;
        void player.play().then(
            () => setPlayingAudioId(audioId),
            () => setPlayingAudioId(null),
        );
    };

    // ---- 资产池缩略图：拖拽换位 + 解除链接 ----
    // 换位走**指针事件**（`useOrderDrag`），不再用 HTML5 drag：原生 drag 在画布节点里拖起即被
    // 取消（2026-11-07「小抓手拖不动」，根因见 `hooks/use-order-drag.ts`）。
    // 抓手只挂在缩略图底部那条细横条上，缩略图本体保留 click = 「轮转资产分类」。
    const reorderScriptAssets = (fromKey: string, toKey: string) => {
        if (!onReorderScriptAssets) return;
        const fromIndex = Number(fromKey);
        const toIndex = Number(toKey);
        if (!Number.isFinite(fromIndex) || !Number.isFinite(toIndex) || fromIndex === toIndex) return;
        if (fromIndex < 0 || toIndex < 0 || fromIndex >= activeReferences.length || toIndex >= activeReferences.length) return;
        const next = [...activeReferences];
        const [moved] = next.splice(fromIndex, 1);
        next.splice(toIndex, 0, moved);
        onReorderScriptAssets(
            node.id,
            next.map((reference) => reference.nodeId),
        );
    };
    const assetDrag = useOrderDrag(reorderScriptAssets);

    // 无结果时回到输入态；首次生成出结果时自动切到分镜表——否则用户停在「剧本原文」，
    // 既看不到表格，也看不到表格底部的「铺链路」入口。
    useEffect(() => {
        if (!rows.length) {
            setView("source");
            return;
        }
        setView((current) => (current === "source" ? "table" : current));
    }, [rows.length]);

    // 画布在外层对 wheel 做 preventDefault（缩放），节点内滚动必须自己拦下来。
    // `fullscreen` 也得进依赖：进出全屏时 `shell` 会被 portal 挪走，表体是**新的 DOM**，
    // 不重绑就只在窗口里生效、全屏时滚轮又变回缩放画布。
    useEffect(() => {
        const el = bodyRef.current;
        if (!el) return;
        const stop = (event: WheelEvent) => event.stopPropagation();
        el.addEventListener("wheel", stop, { passive: true });
        return () => el.removeEventListener("wheel", stop);
    }, [fullscreen, view, rows.length, isRunning]);

    // 生成中的流式原文 `<pre>` 不在 `bodyRef` 表体里（`isRunning` 时整段换成 runningPanel），
    // 必须单独挂 data-canvas-no-zoom + 原生 stopPropagation，否则滚轮只缩放画布、文滚不动。
    useEffect(() => {
        if (!isRunning) return;
        const el = streamScrollRef.current;
        if (!el) return;
        const stop = (event: WheelEvent) => event.stopPropagation();
        el.addEventListener("wheel", stop, { passive: true });
        return () => el.removeEventListener("wheel", stop);
    }, [fullscreen, isRunning]);

    // 节点窗口自动适配：
    //  - **宽**：配置态与有表态共用同一目标（`AUTO_SIZE_*`，当前钉死 2200），避免生成前后按钮换行乱跳；
    //  - **高**：有表时按内容撑开；配置态只校正宽度、高度保持用户/默认值。
    // 只在「内容签名」变化时算一次，否则每次 setNodes 都会重跑，用户手动拉伸会被不停拽回去。
    useEffect(() => {
        if (!onNodeSizeChange || fullscreen) return;
        const width = Math.round(Math.min(AUTO_SIZE_MAX_WIDTH, Math.max(AUTO_SIZE_MIN_WIDTH, tableWidth + AUTO_SIZE_PADDING_X)));

        // 还没分镜 / 停在剧本原文：只把宽度对齐到生成后口径，高度不动。
        if (!rows.length || view !== "table") {
            const signature = `source-width:v1:${width}`;
            if (signature === lastAutoSizeKeyRef.current) return;
            lastAutoSizeKeyRef.current = signature;
            if (Math.abs(width - node.width) < 8) return;
            onNodeSizeChange(node.id, width, node.height);
            return;
        }

        const shell = shellRef.current;
        if (!shell) return;
        /**
         * 「缩放」态：表体不渲染，所以量不到表高 —— 直接把节点收成「标题栏 + 提示条」那么高。
         *
         * 高度不用固定值：`提示条.offsetTop` 就是标题栏（+ 错误条）的高度（`shell` 是 relative，
         * 它就是 offsetParent），加自身高度即得目标值，所以字号档位不同也不会裁掉半行字。
         * 宽度仍按目标宽写回：收起时若沿用旧的 1520，展开再顶到 2200 仍会跳。
         * 🔴 收完必须把签名清空：展开时若签名与上次相同，下面会直接 return，节点就永远停在 96px。
         */
        if (tableCollapsed) {
            const strip = collapsedStripRef.current;
            if (!strip) return;
            lastAutoSizeKeyRef.current = "";
            const height = Math.round(Math.max(COLLAPSED_MIN_HEIGHT, strip.offsetTop + strip.offsetHeight + 4));
            if (Math.abs(width - node.width) < 8 && Math.abs(height - node.height) < 8) return;
            onNodeSizeChange(node.id, width, height);
            return;
        }
        const table = tableRef.current;
        const body = bodyRef.current;
        if (!table || !body) return;
        const contentHeight = table.offsetHeight;
        if (!contentHeight) return;
        // 签名带行数、单元格总字数、基准字号与「完整/精简」：增删行、改字、调字号、切显示都会变，纯切换视图不会。
        // 前缀 `v2` 是「版式版本」：行高压缩 / 移除镜头图列之后，老节点存下的签名不再命中，会重新适配一次。
        // `v3`（第十五轮）：格内长文封顶 8 行 + 操作列吸附，行高整体变了，同样强制重适配一次。
        // `v4`（本轮）：新增「声音」列（+210px），宽度变了，老节点也要重算一次。
        // `v5`：列宽整体放大一倍 + 「简洁版」隐藏六列，表宽变化很大 → 老节点强制重适配一次。
        // `v6`：配置态与有表态同宽 2200，强制存量节点再适配一次。
        // `v7`：展开只走简洁版，并多藏描述 / 站位展开 / 音色 / 音效 / 风格等长列。
        const signature = `v7:${presetId}:${baseFontSize}:${showFullText ? "full" : "compact"}:slim:${displayColumns.length}:${tableWidth}:${showRowAudios ? 1 : 0}:${rows.length}:${rows.reduce((sum, row) => sum + columns.reduce((acc, column) => acc + String(row[column.key] ?? "").length, 0), 0)}`;
        if (signature === lastAutoSizeKeyRef.current) return;
        const chromeHeight = Math.max(0, shell.clientHeight - body.clientHeight);
        const height = Math.round(Math.min(AUTO_SIZE_MAX_HEIGHT, Math.max(AUTO_SIZE_MIN_HEIGHT, chromeHeight + contentHeight + 2)));
        lastAutoSizeKeyRef.current = signature;
        onConfigChange(node.id, { scriptAutoSizeKey: signature });
        if (Math.abs(width - node.width) < 8 && Math.abs(height - node.height) < 8) return;
        onNodeSizeChange(node.id, width, height);
    }, [baseFontSize, columns, compactColumns, displayColumns, fullscreen, isRunning, node.height, node.id, node.width, onConfigChange, onNodeSizeChange, presetId, rows, showFullText, showRowAudios, tableCollapsed, tableWidth, view]);

    /**
     * 表体的滚动位置：卸载 / 重挂之后不许归位。
     *
     * 触发点有四个，看起来像四种问题，成因是同一个 —— **表体 DOM 被重建了**，浏览器只能给 0：
     *  ① 节点滚出视口被画布裁剪卸载（`project.tsx` 的 `visibleNodes`），再滚回来；
     *  ② 进 / 出「全屏」：`shell` 被 `createPortal` 挪到 body 下，元素是新的；
     *  ③ 「剧本原文 ↔ 分镜表」来回切；
     *  ④ 重新生成期间表体换成运行面板，结束后再挂回来。
     * 表宽 2.6k~4.2k px，横向滚到第 8 列再切走就等于白找一次，所以位置必须记下来。
     *
     * 为什么退出 `canvas-node.tsx` 的通用机制（`data-canvas-scroll-managed="self"`）：
     * 那套按「DOM 里的第几个滚动容器」当 key，而本节点里滚动容器会随视图 / 引用条增减变化，
     * 索引一漂就把别的位置套到表体上（或者干脆套不上）。这里用节点 id 当 key，稳定。
     */
    useEffect(() => {
        if (view !== "table" || !rows.length || isRunning) return;
        const el = bodyRef.current;
        if (!el) return;

        const saved = readScriptTableScroll(node.id);
        let cancelled = false;
        /**
         * 最后一次**有效**的滚动位置 —— 落库只认它。
         *
         * ⚠️ 绝不在卸载时回读 DOM：React 删除节点是「先摘 DOM、后跑 effect cleanup」，
         * 游离元素没有布局盒，`el.scrollLeft` 恒为 0。老版本正是在 cleanup 里读了 DOM，
         * 于是每次切走都把用户滚到的位置覆盖成 0 —— 表现就是「离开界面后自动归位」。
         */
        let latest: ScriptTableScrollPosition = saved ?? { left: el.scrollLeft, top: el.scrollTop };
        // 自己写 scrollLeft 也会派发 scroll 事件：不挡掉就会把「被布局夹小的值」当成用户的
        // 操作再存一遍，下次真的回不去了。
        let applying = false;
        const apply = () => {
            if (cancelled || !saved) return;
            applying = true;
            el.scrollLeft = Math.min(saved.left, Math.max(0, el.scrollWidth - el.clientWidth));
            el.scrollTop = Math.min(saved.top, Math.max(0, el.scrollHeight - el.clientHeight));
            window.requestAnimationFrame(() => {
                applying = false;
            });
        };

        // 连补几帧：上面「自动适配尺寸」的 effect 会在这之后改节点宽高，宽度一变可滚动范围跟着变，
        // 浏览器会把 scrollLeft 夹回去 —— 只在第一帧写等于白写。再挂一个 240ms 的兜底
        // （单元格缩略图解码完可能又让表宽变了一点）。
        apply();
        let frames = 0;
        let frame = window.requestAnimationFrame(function step() {
            apply();
            frames += 1;
            if (frames < 4) frame = window.requestAnimationFrame(step);
        });
        const timer = window.setTimeout(apply, 240);

        const save = () => {
            if (applying) return;
            // 表体还没被撑开（自动适配尺寸之前 / 刚重建）时 scrollLeft 会被浏览器夹成 0，
            // 那不是用户的操作，不能拿它覆盖已存的位置。
            if (el.scrollWidth - el.clientWidth <= 0 && latest.left > 0) return;
            latest = { left: el.scrollLeft, top: el.scrollTop };
            writeScriptTableScroll(node.id, latest);
        };
        el.addEventListener("scroll", save, { passive: true });

        return () => {
            cancelled = true;
            window.cancelAnimationFrame(frame);
            window.clearTimeout(timer);
            el.removeEventListener("scroll", save);
            // 元素还在文档里（视图切换 / 重挂 effect）才回读 DOM；已被摘走就落最后有效值。
            if (el.isConnected && (el.scrollWidth - el.clientWidth > 0 || latest.left === 0)) {
                latest = { left: el.scrollLeft, top: el.scrollTop };
            }
            writeScriptTableScroll(node.id, latest);
        };
    }, [fullscreen, isRunning, node.id, rows.length, tableWidth, view]);

    /**
     * 分镜表上沿横向滑条：宽度跟表体 `scrollWidth` 对齐，拖它等于拖表体。
     * 表体自己底部那根还在；内容一多，不用先竖着滚到最底下才能左右拖。
     */
    useEffect(() => {
        if (view !== "table" || !rows.length || isRunning || tableCollapsed) {
            setTopScrollVisible(false);
            return;
        }
        const body = bodyRef.current;
        const top = topScrollRef.current;
        const inner = topScrollInnerRef.current;
        if (!body || !top || !inner) return;

        let syncing = false;
        const syncFrom = (source: HTMLDivElement, target: HTMLDivElement) => {
            if (syncing) return;
            syncing = true;
            target.scrollLeft = source.scrollLeft;
            syncing = false;
        };
        const measure = () => {
            const overflow = body.scrollWidth - body.clientWidth > 1;
            inner.style.width = `${body.scrollWidth}px`;
            // 跟表体可视宽度对齐，避开右侧竖向滑条，上下两根横向滑条的滑块才对得上。
            top.style.width = `${body.clientWidth}px`;
            setTopScrollVisible(overflow);
            if (overflow) syncFrom(body, top);
        };
        const onBodyScroll = () => syncFrom(body, top);
        const onTopScroll = () => syncFrom(top, body);
        const stopWheel = (event: WheelEvent) => event.stopPropagation();

        measure();
        const observer = new ResizeObserver(measure);
        observer.observe(body);
        if (tableRef.current) observer.observe(tableRef.current);
        body.addEventListener("scroll", onBodyScroll, { passive: true });
        top.addEventListener("scroll", onTopScroll, { passive: true });
        top.addEventListener("wheel", stopWheel, { passive: true });

        return () => {
            observer.disconnect();
            body.removeEventListener("scroll", onBodyScroll);
            top.removeEventListener("scroll", onTopScroll);
            top.removeEventListener("wheel", stopWheel);
        };
    }, [fullscreen, isRunning, rows.length, showFullText, tableCollapsed, tableWidth, topScrollVisible, view]);

    // 全屏时 Esc 退出；单元格编辑弹窗开着时让 Esc 先归它（否则会连带把全屏也关掉）。
    useEffect(() => {
        if (!fullscreen || editing) return;
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key === "Escape") setFullscreen(false);
        };
        window.addEventListener("keydown", onKeyDown);
        return () => window.removeEventListener("keydown", onKeyDown);
    }, [editing, fullscreen]);

    const totalDuration = rows.reduce((sum, row) => sum + (Number(row.duration) || 0), 0);

    const patchMetadata = (patch: Partial<CanvasNodeData["metadata"]>) => onConfigChange(node.id, patch);

    /**
     * **「资产精简 / 资产全量」开关**（用户 2026-11-19）。
     *
     * 🔴 这份 JSX 必须被**三个面板同时引用**：输入视图（生成分镜表之前）、表体工具条、缩放后的收起面板。
     * 第一版只放进了表体工具条 → 用户在还没出表 / 表已收起时**根本看不到这颗按钮**
     * （用户 2026-11-20：「「资产精简 / 资产全量」没有看到这个开关」）。
     * 它决定的是「生成分镜表时要不要少写资产」+「铺链路挂几张」，**生成前就要能改**，
     * 所以输入视图那一处比表体更要紧。
     *
     * 视频合并下面的选择项：保持默认选中，灰色不可改。未选项灰色，已选项仍显示选中。
     */
    const lockedIdleStyle = {
        borderColor: theme.node.stroke,
        background: "transparent",
        color: theme.node.muted,
        opacity: 0.55,
        cursor: "not-allowed" as const,
    };
    const lockedToggleOnStyle = {
        borderColor: theme.toolbar.activeText,
        color: theme.toolbar.activeText,
        background: `${theme.toolbar.activeText}14`,
        opacity: 1,
        cursor: "not-allowed" as const,
    };
    const lockedSchemeOnStyle = {
        borderColor: theme.toolbar.activeText,
        background: theme.toolbar.activeText,
        color: theme.node.panel,
        opacity: 1,
        cursor: "not-allowed" as const,
    };
    const lockedPresetOnStyle = {
        borderColor: theme.node.stroke,
        background: theme.toolbar.activeBg,
        color: theme.toolbar.activeText,
        opacity: 1,
        cursor: "not-allowed" as const,
    };

    const assetMountControl = (
        <button
            type="button"
            className="inline-flex h-6 items-center gap-1 rounded-full border px-2 text-[0.923em] transition disabled:cursor-not-allowed"
            style={assetMountMode === "strict" ? lockedToggleOnStyle : lockedIdleStyle}
            disabled
            onMouseDown={(event) => event.stopPropagation()}
            onPointerDown={(event) => event.stopPropagation()}
            title={assetMountMode === "strict" ? t("canvas.scriptNode.assetMountStrictHint") : t("canvas.scriptNode.assetMountAutoHint")}
        >
            <Layers className="size-3" />
            {assetMountMode === "strict" ? t("canvas.scriptNode.assetMountStrict") : t("canvas.scriptNode.assetMountAuto")}
        </button>
    );

    /**
     * 「自动获取资产」：从整张画布识别资产图与音频节点，把分镜表里还缺的名字锁 / 分类 /
     * 逐镜声音补上，并把命中的节点连成脚本节点的上游素材。只补缺失、不动已有。
     * 🔴 与 `assetMountControl` 一样**三处共用同一份 JSX**（输入视图 / 收起面板 / 表体右下角）——
     * 早期只挂在表体右下角，用户在收起态或还没出表时根本找不到这颗按钮（2026-12-30 用户反馈）。
     */
    const autoFetchAssetsControl = onAutoFetchAssets ? (
        <button
            type="button"
            className="inline-flex h-7 items-center gap-1 rounded-full border px-2.5 text-[0.923em] transition hover:opacity-100"
            style={{ borderColor: theme.node.stroke, opacity: 0.85 }}
            onMouseDown={(event) => event.stopPropagation()}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => {
                event.stopPropagation();
                onAutoFetchAssets(node.id);
            }}
            title={t("canvas.scriptNode.autoFetchHint")}
        >
            <Link2 className="size-3.5" />
            {t("canvas.scriptNode.autoFetch")}
        </button>
    ) : null;

    /**
     * 「转格式04提示词」：铺视频链路时是否按方案04排版直接写入。
     * 与资产挂载开关同形态，输入视图 / 表体 / 收起面板三处共用这份 JSX。
     */
    const scheme04FormatPromptControl = (
        <button
            type="button"
            className="inline-flex h-7 items-center gap-1 rounded-full border px-2.5 text-[0.923em] transition disabled:cursor-not-allowed"
            style={scheme04FormatPrompt ? lockedToggleOnStyle : lockedIdleStyle}
            disabled
            aria-pressed={scheme04FormatPrompt}
            onMouseDown={(event) => event.stopPropagation()}
            onPointerDown={(event) => event.stopPropagation()}
            title={scheme04FormatPrompt ? t("canvas.scriptNode.scheme04FormatPromptOnHint") : t("canvas.scriptNode.scheme04FormatPromptOffHint")}
        >
            <Clapperboard className="size-3.5" />
            {t("canvas.scriptNode.scheme04FormatPrompt")}
        </button>
    );

    /**
     * 「AB镜格式」：铺视频链路时是否按 Seedance/H3 六段式直接写入（优先于方案04）。
     * 与「转格式04提示词」同形态，三处工具条共用。
     */
    const abShotFormatPromptControl = (
        <button
            type="button"
            className="inline-flex h-7 items-center gap-1 rounded-full border px-2.5 text-[0.923em] transition disabled:cursor-not-allowed"
            style={abShotFormatPrompt ? lockedToggleOnStyle : lockedIdleStyle}
            disabled
            aria-pressed={abShotFormatPrompt}
            onMouseDown={(event) => event.stopPropagation()}
            onPointerDown={(event) => event.stopPropagation()}
            title={abShotFormatPrompt ? t("canvas.scriptNode.abShotFormatPromptOnHint") : t("canvas.scriptNode.abShotFormatPromptOffHint")}
        >
            <Film className="size-3.5" />
            {t("canvas.scriptNode.abShotFormatPrompt")}
        </button>
    );

    /** 「人物站位」：铺视频链路是否把人物站位描述写入提示词（默认开）。 */
    const includeBlockingPromptControl = (
        <button
            type="button"
            className="inline-flex h-7 items-center gap-1 rounded-full border px-2.5 text-[0.923em] transition disabled:cursor-not-allowed"
            style={includeBlockingPrompt ? lockedToggleOnStyle : lockedIdleStyle}
            disabled
            aria-pressed={includeBlockingPrompt}
            onMouseDown={(event) => event.stopPropagation()}
            onPointerDown={(event) => event.stopPropagation()}
            title={includeBlockingPrompt ? t("canvas.scriptNode.includeBlockingPromptOnHint") : t("canvas.scriptNode.includeBlockingPromptOffHint")}
        >
            <MapPinned className="size-3.5" />
            {t("canvas.scriptNode.includeBlockingPrompt")}
        </button>
    );

    /** 「移除人物站位与构图」：铺链路时去掉 `- **人物站位与构图：**` 行（默认开）。 */
    const omitBlockingCompositionControl = (
        <button
            type="button"
            className="inline-flex h-7 items-center gap-1 rounded-full border px-2.5 text-[0.923em] transition disabled:cursor-not-allowed"
            style={omitBlockingComposition ? lockedToggleOnStyle : lockedIdleStyle}
            disabled
            aria-pressed={omitBlockingComposition}
            onMouseDown={(event) => event.stopPropagation()}
            onPointerDown={(event) => event.stopPropagation()}
            title={omitBlockingComposition ? t("canvas.scriptNode.omitBlockingCompositionOnHint") : t("canvas.scriptNode.omitBlockingCompositionOffHint")}
        >
            <Ban className="size-3.5" />
            {t("canvas.scriptNode.omitBlockingComposition")}
        </button>
    );

    /** 「保持站位一致」：加剧情 / 批量重生成时是否锁定与上下镜站位（默认开；与弹窗共用 metadata）。 */
    const keepBlockingConsistencyControl = (
        <button
            type="button"
            className="inline-flex h-7 items-center gap-1 rounded-full border px-2.5 text-[0.923em] transition disabled:cursor-not-allowed"
            style={keepBlockingConsistency ? lockedToggleOnStyle : lockedIdleStyle}
            disabled
            aria-pressed={keepBlockingConsistency}
            onMouseDown={(event) => event.stopPropagation()}
            onPointerDown={(event) => event.stopPropagation()}
            title={keepBlockingConsistency ? t("canvas.scriptNode.keepBlockingOnHint") : t("canvas.scriptNode.keepBlockingOffHint")}
        >
            <Lock className="size-3.5" />
            {t("canvas.scriptNode.keepBlocking")}
        </button>
    );

    /**
     * 分镜表只在两档之间切换：`collapsed`（缩放，默认）↔ `compact`（简洁版）。
     * 完整版不再进入这个切换。
     * ⚠️ 必须定义在 `patchMetadata` **之后**（依赖数组里直接引用它，前置会 TDZ 崩）。
     */
    const tableDisplayMode: "collapsed" | "compact" = tableCollapsed ? "collapsed" : "compact";
    const cycleTableDisplay = useCallback(() => {
        if (tableDisplayMode === "collapsed") {
            patchMetadata({ scriptTableCollapsed: false, scriptCompactColumns: true });
            return;
        }
        patchMetadata({ scriptTableCollapsed: true });
    }, [patchMetadata, tableDisplayMode]);

    /**
     * 铺链路「每几镜合一个视频节点」（用户 2026-11-11 第 01 条，2026-11-14 加 2 镜档 + 默认开启；
     * 2026-04-05 加「全镜合一个视频」）。
     *
     * 值是 `-1` / `2` / `3` / `4` / `6` / `1`：`-1` = 全镜合一个，`2` / `3` / `4` / `6` = 点开了对应那颗档位，
     * `1` = 显式关闭（哨兵）。
     * **没写过 = 单独新建脚本默认 12 镜**；从反推创建的脚本会写死反推侧档位（默认 6）。
     * `readScriptShotsPerClip` 返回档位（含关闭 / 全镜哨兵），铺链路一律走
     * `resolveScriptPipelineMergeEvery`，别拿这个值直接当 mergeEvery。
     * `shotsPerClipForPipeline` 同时喂「一键铺视频链路」按钮的 `mergeEvery` 与提示文案，
     * 保证按钮上写的数 = 实际铺法：显式关闭时回退 `SCRIPT_VIDEO_CHAIN_SHOTS_PER_CLIP_DEFAULT`（12）；
     * 全镜时回退 `SCRIPT_PIPELINE_MERGE_ALL`。
     */
    const compactShotsPerClip = readScriptShotsPerClip(node.metadata);
    const mergeAllShots = isScriptShotsPerClipAll(node.metadata);
    const mergeBySeconds = isScriptShotsPerClipSeconds(node.metadata);
    const clipSeconds = readScriptClipSeconds(node.metadata);
    /** 秒数档时返回 0，铺链路走 `groupStoryScriptRows` 的 duration 累加切段（见 `resolveScriptPipelineMergeEvery`）。 */
    const shotsPerClipForPipeline = isScriptShotsPerClipOff(node.metadata)
        ? SCRIPT_VIDEO_CHAIN_SHOTS_PER_CLIP_DEFAULT
        : mergeAllShots
          ? SCRIPT_PIPELINE_MERGE_ALL
          : mergeBySeconds
            ? 0
            : compactShotsPerClip || SCRIPT_VIDEO_CHAIN_SHOTS_PER_CLIP_DEFAULT;
    /**
     * 开关的**唯一写入口**（输入视图 / 表体共用）。
     *
     * 2026-01-01 起合并口径收为三选一：「全镜合一个视频」(`-1`) /「每 [12] 镜合一个视频」
     * (`2~99`，默认 12，可手改) /「每 [45] 秒合一个视频」(`-2` + `scriptClipSeconds`，默认 45，可手改)。
     * 三者同级互斥，都写进同一个 `scriptShotsPerClip` 键。
     * 🔴 在已选档上**再点一次 = 写关闭哨兵 `1`**（显式关闭），不是删键 —— 删键会回到默认 12 镜。
     */
    const toggleShotsPerClip = (count: number) => {
        patchMetadata({ scriptShotsPerClip: compactShotsPerClip === count ? SCRIPT_VIDEO_CHAIN_SHOTS_PER_CLIP_OFF : count });
    };

    /**
     * 手填「每 N 镜」草稿：与 `scriptShotsPerClip` 同步；镜数档（≥2）显示数字，其余档清空。
     * 失焦或回车时写入（钳到 2~MAX）；非法输入回滚显示，不改 metadata。
     */
    const [shotsPerClipDraft, setShotsPerClipDraft] = useState(() => (compactShotsPerClip >= 2 ? String(compactShotsPerClip) : ""));
    useEffect(() => {
        setShotsPerClipDraft(compactShotsPerClip >= 2 ? String(compactShotsPerClip) : "");
    }, [compactShotsPerClip]);
    const commitShotsPerClipDraft = () => {
        const raw = Math.round(Number(String(shotsPerClipDraft).trim()));
        if (!Number.isFinite(raw) || raw < 2) {
            setShotsPerClipDraft(compactShotsPerClip >= 2 ? String(compactShotsPerClip) : "");
            return;
        }
        const next = normalizeScriptShotsPerClip(Math.min(SCRIPT_VIDEO_CHAIN_SHOTS_PER_CLIP_MAX, raw));
        if (next < 2) {
            setShotsPerClipDraft(compactShotsPerClip >= 2 ? String(compactShotsPerClip) : "");
            return;
        }
        if (next !== compactShotsPerClip) patchMetadata({ scriptShotsPerClip: next });
        setShotsPerClipDraft(String(next));
    };
    /** 镜数手填框在「镜数档」点亮（含默认 12 与手填任意 2~MAX），与全镜 / 秒数档互斥。 */
    const shotsPerClipInputActive = compactShotsPerClip >= 2;

    /**
     * 手填「每 N 秒」草稿：与 `scriptClipSeconds` 同步，秒数档时显示数字，其余档显示默认 45。
     * 失焦或回车写入 `scriptShotsPerClip = -2` + `scriptClipSeconds`（钳到 5~600）；非法输入回滚。
     */
    const [clipSecondsDraft, setClipSecondsDraft] = useState(() => String(mergeBySeconds ? clipSeconds : SCRIPT_VIDEO_CHAIN_CLIP_SECONDS_DEFAULT));
    useEffect(() => {
        setClipSecondsDraft(String(mergeBySeconds ? clipSeconds : SCRIPT_VIDEO_CHAIN_CLIP_SECONDS_DEFAULT));
    }, [mergeBySeconds, clipSeconds]);
    const commitClipSecondsDraft = () => {
        const raw = Math.round(Number(String(clipSecondsDraft).trim()));
        const next = normalizeScriptClipSeconds(raw);
        if (!Number.isFinite(raw) || raw < SCRIPT_VIDEO_CHAIN_CLIP_SECONDS_MIN || raw > SCRIPT_VIDEO_CHAIN_CLIP_SECONDS_MAX) {
            setClipSecondsDraft(String(mergeBySeconds ? clipSeconds : SCRIPT_VIDEO_CHAIN_CLIP_SECONDS_DEFAULT));
            return;
        }
        if (!mergeBySeconds || next !== clipSeconds) patchMetadata({ scriptShotsPerClip: SCRIPT_VIDEO_CHAIN_SHOTS_PER_CLIP_SECONDS, scriptClipSeconds: next });
        setClipSecondsDraft(String(next));
    };

    /**
     * 「第四套（境界原版）是默认方案」——用户 2026-12-10 的要求
     * （词库里没有「影视分镜导演」时回落第七套「魔漫」、再退第二套「分镜表」；都没有就停在内置）。
     *
     * 为什么靠挂载后**自动预填一次**，而不是把 `resolveScriptSchemeId` 的默认值改掉：
     * 那个函数只做归一化。默认值一改、三段却没填，生成时照样走内置提示词 —— 界面与行为对不上，
     * 比不默认更糟。唯一正确的落点是「挂载后真的把三段填进去」。
     *
     * 判断条件（已选方案 / 手填过 / 词库里取不到 / prefill 未就绪 → 不动）收在
     * `buildScriptSchemeSeed`（内部走 `resolveAutoApplyScriptScheme`）里，探针能钉住；这里只管落库。
     * 老节点不再迁移：已写进 metadata 的方案（含曾默认的第七套）一律尊重。
     */
    const schemeAutoAppliedRef = useRef(false);
    useEffect(() => {
        if (schemeAutoAppliedRef.current) return;
        /**
         * 与 `runVideoReverse`（03 反推视频建脚本节点）**调同一个纯函数**：算出「该用哪套方案 +
         * 默认视频分段 + 三段预填」。03 必须在**建节点时**就把这份补丁写进 metadata —— 组件还没挂载，
         * `runScriptGeneration` 就已经跑了，等这条 effect 补上时表已经按第一套内置格式生成完
         * （用户 2026-11-09 报障的「视频运动提示词格式不对」）。两处各写一套必然漂，所以收进
         * `buildScriptSchemeSeed`，这里只负责落库。
         */
        const seed = buildScriptSchemeSeed({
            scheme: node.metadata?.scriptScheme,
            textPrompts: globalConfig?.textPrompts,
            skills: skillPacks,
            mergeMode: node.metadata?.scriptMergeMode,
            stored: {
                system: node.metadata?.scriptSystemPrompt,
                asset: node.metadata?.scriptAssetPrompt,
                shot: node.metadata?.scriptShotPrompt,
            },
        });
        if (!seed) return;
        schemeAutoAppliedRef.current = true;
        patchMetadata(seed);
        // patchMetadata 每次渲染都是新函数；真正的闸门是 seed 与 ref，重复执行最多「看一眼就退出」。
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [globalConfig?.textPrompts, node.metadata?.scriptAssetPrompt, node.metadata?.scriptMergeMode, node.metadata?.scriptScheme, node.metadata?.scriptShotPrompt, node.metadata?.scriptSystemPrompt, skillPacks]);

    /**
     * 老节点补默认档位：`scriptMergeMode` **没设过**（= 用户从没点过「视频分段」，一直是归一化出来的
     * 「单镜」）而方案已经落在第 1~6 套上的，挂载时补一次 `每 6 镜一段`。
     *
     * 为什么需要这条：上面那条自动预填只在「方案为空」时才跑，而改造前建好的节点早就写死了
     * `scriptScheme = director` —— 不补的话用户会看到「改了代码但旧脚本还是单镜」，以为没生效。
     * ⚠️ 只要 `scriptMergeMode` 有值（哪怕就是 "shot"，用户手点过）就一个字都不动。
     * ⚠️ 第 7 / 8 套（moman / mashu）由 `resolveSchemeDefaultMergeMode` 返回 null 自动跳过。
     */
    const schemeMergeDefaultRef = useRef(false);
    useEffect(() => {
        if (schemeMergeDefaultRef.current) return;
        if (node.metadata?.scriptMergeMode) {
            schemeMergeDefaultRef.current = true;
            return;
        }
        // 方案为空时交给上面那条自动预填（它会连方案和档位一起写），这里只管「方案已定」的老节点。
        if (!node.metadata?.scriptScheme) return;
        const mode = resolveSchemeDefaultMergeMode(node.metadata.scriptScheme);
        if (!mode) {
            schemeMergeDefaultRef.current = true;
            return;
        }
        schemeMergeDefaultRef.current = true;
        patchMetadata({ scriptMergeMode: mode });
        // patchMetadata 每次渲染都是新函数，真正的闸门是 ref + 上面两个 metadata 判断。
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [node.metadata?.scriptMergeMode, node.metadata?.scriptScheme]);

    const updateRow = (rowIndex: number, key: string, value: string) => {
        const numeric = columns.some((column) => column.key === key && column.numeric);
        const next = rows.map((row, index) => {
            if (index !== rowIndex) return row;
            if (numeric) {
                const parsed = Number(String(value).match(/\d+(\.\d+)?/)?.[0] ?? "");
                const fallback = key === "shot_no" ? index + 1 : Number(row.duration) || 0;
                return { ...row, [key]: Number.isFinite(parsed) ? Math.max(0, Math.round(parsed)) : fallback };
            }
            return { ...row, [key]: collapseEditableScriptCell(key, value) };
        });
        patchMetadata({ scriptRows: next });
    };

    const deleteRow = (rowIndex: number) => {
        const next = rows
            .filter((_, index) => index !== rowIndex)
            .map((row, index) => ({ ...row, shot_no: index + 1 }));
        // 镜号会整体前移，逐镜图片的关联键必须跟着挪，否则「第 5 镜的图」会落到新的第 5 镜上。
        const deletedShotNo = rows[rowIndex]?.shot_no ?? rowIndex + 1;
        patchMetadata({
            scriptRows: next,
            scriptRowAssets: shiftStoryScriptRowAssetsAfterDelete(node.metadata?.scriptRowAssets, deletedShotNo),
            // 「按镜按资产」的键里也有镜号，同样要跟着前移。
            scriptCellAssets: shiftStoryScriptCellAssetsAfterDelete(node.metadata?.scriptCellAssets, deletedShotNo, extraColumns),
            // 逐镜声音同理：不移的话「第 5 镜的配音」会挂到删行后顶上来的新第 5 镜身上。
            scriptRowAudios: shiftStoryScriptRowAudiosAfterDelete(node.metadata?.scriptRowAudios, deletedShotNo),
            // 手动合并组按**行下标**存：删掉的行要从组里摘掉，后面的下标整体前移一位。
            scriptMergeGroups: shiftStoryScriptMergeGroupsAfterDelete(node.metadata?.scriptMergeGroups, rowIndex),
        });
        setSelectedRows(new Set());
        message.success(t("canvas.scriptNode.rowDeleted"));
    };

    /**
     * 调序：把这一镜往上 / 往下挪一格，镜号跟着重排成 1..N。
     *
     * 三张按镜号存的表（逐镜图 / 按镜按资产 / 逐镜备注）**必须一起挪**，否则图会挂到隔壁镜头上；
     * `reorderStoryScriptRows` 返回的 mapping 就是干这个的。
     */
    const moveRow = (rowIndex: number, delta: number) => {
        const target = rowIndex + delta;
        if (target < 0 || target >= rows.length) return;
        const { rows: nextRows, mapping } = reorderStoryScriptRows(rows, rowIndex, target);
        patchMetadata({
            scriptRows: nextRows,
            scriptRowAssets: remapStoryScriptRowAssets(node.metadata?.scriptRowAssets, mapping),
            scriptCellAssets: remapStoryScriptCellAssets(node.metadata?.scriptCellAssets, mapping, extraColumns),
            scriptRowAudios: remapStoryScriptRowAudios(node.metadata?.scriptRowAudios, mapping),
            scriptRowNotes: remapStoryScriptRowNotes(node.metadata?.scriptRowNotes, mapping),
            // 手动合并组记的是「相邻几行」：顺序一变就是另一组了，直接清掉比错位合并安全。
            scriptMergeGroups: [],
        });
        // 勾选按 rowIndex 存，顺序一变就指到别人身上了 —— 清空。
        setSelectedRows(new Set());
    };

    const toggleRowSelected = (rowIndex: number) => {
        setSelectedRows((current) => {
            const next = new Set(current);
            if (next.has(rowIndex)) next.delete(rowIndex);
            else next.add(rowIndex);
            return next;
        });
    };

    const toggleAllRows = () => {
        setSelectedRows((current) => (current.size === rows.length ? new Set() : new Set(rows.map((_, index) => index))));
    };

    /**
     * 「全选 / 全不选」按钮：表头**首尾各铺一个**。
     * 整表 4.2k px 宽，横向拖到最右边（正在操作的那一镜）时够不到最左边那一格，
     * 所以表尾吸附的操作列里也放一个；两处共用这一份实现，状态与样式永远一致。
     */
    const renderSelectAllButton = () => {
        const all = rows.length > 0 && selectedRows.size === rows.length;
        return (
            <button
                type="button"
                className="inline-flex size-5 items-center justify-center rounded-md border text-[0.7em] transition"
                style={{
                    borderColor: all ? theme.toolbar.activeBg : theme.node.stroke,
                    background: all ? theme.toolbar.activeBg : "transparent",
                    color: all ? theme.toolbar.activeText : theme.node.text,
                    opacity: all ? 1 : 0.7,
                }}
                onMouseDown={(event) => event.stopPropagation()}
                onPointerDown={(event) => event.stopPropagation()}
                onClick={(event) => {
                    event.stopPropagation();
                    toggleAllRows();
                }}
                title={all ? t("canvas.scriptNode.selectNone") : t("canvas.scriptNode.selectAll")}
            >
                {all ? "✓" : ""}
            </button>
        );
    };

    /**
     * 单行勾选按钮：首列与表尾操作列共用同一份 `selectedRows`。
     * 两处是**同一个状态的两个入口**，在哪边勾都能互相同步（不是两份独立数据）。
     */
    const renderRowSelectButton = (rowIndex: number) => {
        const picked = selectedRows.has(rowIndex);
        return (
            <button
                type="button"
                className="inline-flex size-5 items-center justify-center rounded-md border text-[0.7em] transition"
                style={{
                    borderColor: picked ? theme.toolbar.activeBg : theme.node.stroke,
                    background: picked ? theme.toolbar.activeBg : "transparent",
                    color: picked ? theme.toolbar.activeText : theme.node.text,
                    opacity: picked ? 1 : 0.6,
                }}
                onMouseDown={(event) => event.stopPropagation()}
                onPointerDown={(event) => event.stopPropagation()}
                onClick={(event) => {
                    event.stopPropagation();
                    toggleRowSelected(rowIndex);
                }}
                title={t("canvas.scriptNode.selectRow")}
            >
                {picked ? "✓" : ""}
            </button>
        );
    };

    /*
     * 2026-11-11 用户要求删掉「合并为一镜」按钮 —— 手动建组这条路不再从界面提供，
     * `mergeSelectedRows` / `unmergeSelectedRows` / `selectedAllMerged` 一并移除（留着就是死代码）。
     *
     * ⚠️ 能力本身**没有废掉**：`metadata.scriptMergeGroups` 照旧被铺链路读（见 `manualMergeGroups`），
     * 历史合并组仍然生效、表里的「合并」徽标也照常显示；只是用户不能再新建或局部取消，
     * 只能整表「解除合并组」清空（见下面的 `mergeManualActions`）。
     * 要恢复入口：把被删的那颗按钮加回 `mergeManualActions`，`patchMetadata({ scriptMergeGroups })` 这条路是通的。
     */

    /** 打开「加剧情 / 重生成」弹窗：单镜（行按钮）或整批（勾选后底部按钮）都走这里。 */
    const openRowEdit = (indexes: number[]) => {
        const valid = indexes.filter((index) => index >= 0 && index < rows.length);
        if (!valid.length) return;
        // 单镜时把上次给这一镜写的剧情带出来（改一行字重跑一遍，不用重打）。
        const only = valid.length === 1 ? rows[valid[0]] : undefined;
        setRowPlotDraft(only ? storyScriptRowNote(node.metadata?.scriptRowNotes, only.shot_no || valid[0] + 1) : "");
        setRowEditTarget(valid);
    };

    const submitRowEdit = () => {
        if (!rowEditTarget?.length) return;
        onRegenerateRows?.(node.id, rowEditTarget, {
            extraPlot: rowPlotDraft.trim() || undefined,
            keepBlocking: keepBlockingConsistency,
        });
        setRowEditTarget(null);
        setSelectedRows(new Set());
    };

    /**
     * 「添加资产列」：自建一列（例「宠物」），行为与内置资产列一致 ——
     * 格子里能挂图位、能上资产锁，铺链路时按 `role` 连进这一镜的图片节点。
     *
     * key 用 `extra_<n>` 且**永久不变**（改列名只改 `label`），这样列名改了图位不会丢。
     */
    const submitAddColumn = () => {
        const label = addColumnLabel.trim();
        if (!label) {
            message.warning(t("canvas.scriptNode.extraColumnNeedName"));
            return;
        }
        if (extraColumns.length >= STORY_SCRIPT_MAX_EXTRA_COLUMNS) {
            message.warning(t("canvas.scriptNode.extraColumnLimit", { count: STORY_SCRIPT_MAX_EXTRA_COLUMNS }));
            return;
        }
        if (extraColumns.some((item) => item.label === label)) {
            message.warning(t("canvas.scriptNode.extraColumnExists", { label }));
            return;
        }
        const next: StoryScriptExtraColumn[] = [...extraColumns, { key: nextStoryScriptExtraColumnKey(extraColumns), label, role: addColumnRole }];
        patchMetadata({ scriptExtraColumns: next });
        setAddColumnOpen(false);
        setAddColumnLabel("");
        setAddColumnRole("scene");
    };

    /** 删除自建资产列：连这一列的行文本 + 图位一起清掉（只删表头会留下野数据）。 */
    const removeExtraColumn = (column: { key: string; label: string }) => {
        modal.confirm({
            title: t("canvas.scriptNode.extraColumnRemoveConfirm", { label: column.label }),
            okText: t("canvas.scriptNode.extraColumnRemove"),
            cancelText: t("common.cancel"),
            onOk: () => {
                patchMetadata({
                    scriptExtraColumns: extraColumns.filter((item) => item.key !== column.key),
                    scriptRows: dropStoryScriptRowColumn(rows, column.key),
                    // 传「删之前的 extraColumns」：要删的这一列此刻还必须算合法列，否则它的图位早被当归一化野键丢掉了。
                    scriptCellAssets: dropStoryScriptCellAssetColumn(node.metadata?.scriptCellAssets, column.key, extraColumns),
                });
            },
        });
    };

    const toastCopied = () => message.success(t("common.copied"));
    const copyValue = (value: string) => {
        if (!value.trim()) {
            message.warning(t("canvas.scriptNode.nothingToCopy"));
            return;
        }
        copy(value);
        toastCopied();
    };

    const copyMarkdown = () => {
        copyValue(storyScriptToMarkdown(rows, scriptTitle, presetId));
    };

    const clearRows = () => {
        modal.confirm({
            title: t("canvas.scriptNode.clearConfirm"),
            okText: t("canvas.scriptNode.clear"),
            cancelText: t("common.cancel"),
            onOk: () => {
                patchMetadata({ scriptRows: [], scriptTitle: "", scriptRaw: "", scriptStatus: "idle", errorDetails: undefined });
                setSelectedRows(new Set());
                setView("source");
            },
        });
    };

    // 切预设 = 换一整套列，旧行在新表里会全空，所以有结果时先确认再清空重来。
    const applyPreset = (next: StoryScriptPresetId) => {
        patchMetadata({ scriptPreset: next, scriptRows: [], scriptTitle: "", scriptRaw: "", scriptStatus: "idle", errorDetails: undefined });
        setView("source");
    };
    const switchPreset = (next: StoryScriptPresetId) => {
        if (next === presetId) return;
        if (!rows.length) {
            applyPreset(next);
            return;
        }
        modal.confirm({
            title: t("canvas.scriptNode.presetSwitchConfirm"),
            okText: t("canvas.scriptNode.presetSwitch"),
            cancelText: t("common.cancel"),
            onOk: () => applyPreset(next),
        });
    };

    /** 方案 toast 里「缺了哪一段」的中文名。 */
    const schemePartLabel = (part: "system" | "asset" | "shot") => t(`canvas.scriptNode.schemePart_${part}`);
    /** 方案 toast 的 i18n 名（`library` → `Library` / `x20` → `X20` / `director` → `Director` / `muse` → `Muse`）。 */
    const schemeToastName = (id: ScriptLibrarySchemeId) =>
        id === "library"
            ? "Library"
            : id === "x20"
              ? "X20"
              : id === "director"
                ? "Director"
                : id === "muse"
                  ? "Muse"
                  : id === "ghost"
                    ? "Ghost"
                    : id === "moman"
                      ? "Moman"
                      : id === "mashu"
                        ? "Mashu"
                        : "Novideo";

    /**
     * 真正落地方案切换。
     *
     * 口径（用户 2026-10-23 拍板）：**选哪套就按哪套执行**，缺内容用第一套内置提示词补，不许跨方案回落。
     *
     * - 第二 / 第三 / 第四 / 第五套 = 把词库里的三段提示词一键填进那三个输入框（填完用户仍可打开弹窗改一两句）。
     *   词库里**没找到**的段落显式**清空**（不是保持原样）：字段留空 → 生成时回落到该预设自带的
     *   内置提示词/任务书，这正是「以第一套内置补充」。若保持上一次方案填进去的文案，会出现
     *   「按钮写着第四套、实际跑的是第二套的句子」——比缺内容更难懂。
     * - 切回第一套 = 还原成「切到词库方案之前」的样子（走 `scriptLibraryBackup`，没设过就清空）。
     * - 各套都**不动** `scriptSource` / `scriptRows`：前者是用户单独设定的分镜表识别内容（02/03 要继承），
     *   后者是已有结果 —— 换方案只影响下一次生成，没必要清空。
     */
    const applyScheme = (next: ScriptSchemeId) => {
        // 第 1~6 套统一默认「每 6 镜一分段」（与脚本生成器默认档对齐）；第 7 / 8 套返回 null = 不动用户的档位。
        const defaultMergeMode = resolveSchemeDefaultMergeMode(next);
        if (next === "builtin") {
            const backup = node.metadata?.scriptLibraryBackup;
            patchMetadata({
                scriptScheme: "builtin",
                scriptLibraryBackup: undefined,
                // 换方案 = 换生成器：把三段固定标记一起清掉，否则「旧方案的固定文本」会压住新方案的内容。
                scriptPromptPins: undefined,
                ...(defaultMergeMode ? { scriptMergeMode: defaultMergeMode } : {}),
                scriptSystemPrompt: backup?.system,
                scriptAssetPrompt: backup?.asset,
                scriptShotPrompt: backup?.shot,
            });
            message.success(t("canvas.scriptNode.schemeBuiltinApplied"));
            return;
        }
        const prefill = schemePrefills[next];
        const toastName = schemeToastName(next);
        patchMetadata({
            scriptScheme: next,
            /**
             * 第 1~6 套：**切过去就默认「每 6 镜一分段」**（与脚本生成器默认档对齐）——
             * 这几套的输出本来就是「一段 = 连续几镜凑满一个成片时长」，单镜一分段会让每一行
             * 只出几秒的碎片。第 7 / 8 套不动（`resolveSchemeDefaultMergeMode` 返回 null）。
             */
            ...(defaultMergeMode ? { scriptMergeMode: defaultMergeMode } : {}),
            /**
             * 第八套（麻薯 · 分镜组）**切过去就默认「每镜 15 秒」**（用户 2026-11-06 明确要求）：
             * 这套的 `video_motion_prompt` 一行就是一个 15 秒分镜组（组内 3+5+2+5 这类组合），
             * 时长停在默认 5 秒会让每一行只出 5 秒成片，整组表演被砍掉三分之二。
             * ⚠️ 第八套**只**动「每镜时长」：它自己一行就是一段，所以上面 `defaultMergeMode` 对它是 null，
             * 铺链时仍按用户原来选的档位走（不会被外面的「每 6 镜」顶掉）。
             */
            ...(next === "mashu" ? { scriptSegmentSeconds: "15" as const } : {}),
            /**
             * 换方案 = 换生成器：三段固定标记一并清掉。
             * 不清的话，上一套里被固定的那段会继续压住新方案的内容（界面写着新方案、生成还用旧文本）。
             * 下面仍照老口径把新方案的词库内容写进 metadata —— 它现在只是「词条被删时的兜底」，
             * 生效值由 `resolveScriptPromptValues` 按实时词库算。
             */
            scriptPromptPins: undefined,
            // 只在**离开第一套**时备份：词库方案之间互换时若再备份，存进去的会是刚被另一套预填的文案，
            // 用户真正手写的那份就永久丢了。
            ...(schemeId === "builtin"
                ? {
                      scriptLibraryBackup: {
                          system: node.metadata?.scriptSystemPrompt,
                          asset: node.metadata?.scriptAssetPrompt,
                          shot: node.metadata?.scriptShotPrompt,
                      },
                  }
                : {}),
            // 缺段也照写（空串）：空 = 生成时用预设内置提示词补，见本函数注释。
            scriptSystemPrompt: prefill.system,
            scriptAssetPrompt: prefill.asset,
            scriptShotPrompt: prefill.shot,
        });
        if (prefill.missing.length) {
            message.warning(
                t(`canvas.scriptNode.scheme${toastName}Partial`, {
                    names: prefill.missing.map(schemePartLabel).join(" / "),
                }),
            );
        } else {
            message.success(t(`canvas.scriptNode.scheme${toastName}Applied`));
        }
    };

    const switchScheme = (next: ScriptSchemeId) => {
        if (next === schemeId) {
            // 再点当前方案 = 按当前词库重新预填（用户刚在设置里改了词条时用得上）；第一套没得刷新。
            if (next !== "builtin") applyScheme(next);
            return;
        }
        // 切回第一套会把词库方案填进去的三段提示词撤掉 —— 手动改过就确认一下，别默默丢内容。
        if (next === "builtin" && (hasCustomSystemPrompt || hasCustomAssetPrompt || hasCustomShotPrompt)) {
            modal.confirm({
                title: t("canvas.scriptNode.schemeSwitchBackConfirm"),
                okText: t("canvas.scriptNode.schemeSwitchBack"),
                cancelText: t("common.cancel"),
                onOk: () => applyScheme(next),
            });
            return;
        }
        applyScheme(next);
    };

    const stopIfInteractive = (event: ReactMouseEvent | ReactPointerEvent) => {
        const target = event.target;
        if (!(target instanceof Element)) return;
        if (target.closest("textarea,input,button,[contenteditable='true'],.ant-select,[data-canvas-text-input],[data-canvas-selectable-text]")) {
            event.stopPropagation();
        }
    };

    const chromeButtonClass = "inline-flex h-8 shrink-0 items-center gap-1 rounded-full border px-2.5 font-medium transition disabled:opacity-35";

    /**
     * 字号档位开关。分镜表是十几列的宽表，小屏读不动、大屏又太挤，所以给个「A− / 13 / A+」。
     * 用自绘按钮而不是 antd 组件：画布浮层会被自身 pointerdown 吞掉（见项目备忘）。
     * 档位写进 `metadata.scriptFontSize`，外壳的基准 font-size 与全表的 em 字号都跟着走。
     */
    const fontSizeStepper = (
        <span
            className="inline-flex shrink-0 items-center gap-0.5 rounded-full border px-1 py-0.5"
            style={{ borderColor: theme.node.stroke, background: withAlpha(theme.toolbar.panel, 0.67), color: theme.node.text }}
            title={t("canvas.scriptNode.fontSizeHint")}
        >
            <button
                type="button"
                className="grid size-6 shrink-0 place-items-center rounded-full transition hover:opacity-100 disabled:opacity-30"
                style={{ opacity: 0.8 }}
                disabled={smallerFontSize === null}
                onMouseDown={(event) => event.stopPropagation()}
                onPointerDown={(event) => event.stopPropagation()}
                onClick={(event) => {
                    event.stopPropagation();
                    if (smallerFontSize !== null) patchMetadata({ scriptFontSize: smallerFontSize });
                }}
                title={t("canvas.nodeToolbar.decreaseFont")}
                aria-label={t("canvas.nodeToolbar.decreaseFont")}
            >
                <Minus className="size-3.5" />
            </button>
            <span className="min-w-5 text-center text-[0.8em] font-medium tabular-nums opacity-75">{baseFontSize}</span>
            <button
                type="button"
                className="grid size-6 shrink-0 place-items-center rounded-full transition hover:opacity-100 disabled:opacity-30"
                style={{ opacity: 0.8 }}
                disabled={largerFontSize === null}
                onMouseDown={(event) => event.stopPropagation()}
                onPointerDown={(event) => event.stopPropagation()}
                onClick={(event) => {
                    event.stopPropagation();
                    if (largerFontSize !== null) patchMetadata({ scriptFontSize: largerFontSize });
                }}
                title={t("canvas.nodeToolbar.increaseFont")}
                aria-label={t("canvas.nodeToolbar.increaseFont")}
            >
                <Plus className="size-3.5" />
            </button>
        </span>
    );

    /**
     * 「用哪个文本模型 / 哪个视频模型 / 哪套风格模板」这三个控件 —— header 与**缩放态**共用。
     *
     * 用户 2026-11-12：「脚本生成器，在缩小后的界面需要能够展示这些按钮……风格模板、对话和生视频模型选择」。
     * 缩放态（`tableCollapsed`）原来只剩一句提示 + 一个展开按钮，想换个模型 / 换套风格都得先把表展开；
     * 抽成变量后两处引用同一份 JSX，口径永远一致（不会出现「表体能选、缩放态还显示旧值」）。
     * 🔴 必须定义在 `header` **之前**：header 是 JSX 变量，定义那一刻就要取值，后置会 TDZ 崩溃。
     */
    const textModelPicker = (
        <ModelChannelPicker
            config={{ ...globalConfig, model: textModel, reasoningEffort: node.metadata?.reasoningEffort || globalConfig.reasoningEffort || defaultConfig.reasoningEffort }}
            value={textModel}
            onChange={(model) => patchMetadata({ model })}
            capability="text"
            onMissingConfig={() => openConfigDialog(true)}
            className="w-full"
            buttonClassName="!h-9 !px-3.5 !text-[1.05em] !font-semibold"
            placement="bottomLeft"
            placeholder={t("canvas.chat.selectTextModel")}
            buttonStyle={{ border: "1px solid #0284c7" }}
        />
    );

    /** 生视频引擎：默认显示偏好里的视频模型；可选具体模型或 MochiAni 窗口。 */
    const videoModelPicker = (
        <ModelChannelPicker
            config={{ ...globalConfig, model: videoModelValue || preferenceVideoModel }}
            value={videoModelValue}
            onChange={(model) => {
                if (!String(model || "").trim() || model === preferenceVideoModel) {
                    patchMetadata({ scriptVideoEngine: undefined, scriptVideoModel: undefined });
                    return;
                }
                if (isMochianiVideoEngine(model)) {
                    patchMetadata({ scriptVideoEngine: MOCHIANI_VIDEO_ENGINE });
                    return;
                }
                patchMetadata({ scriptVideoEngine: undefined, scriptVideoModel: model });
            }}
            capability="video"
            onMissingConfig={() => openConfigDialog(true)}
            className="max-w-[240px]"
            buttonClassName="!h-9 !px-3.5 !text-[1.05em] !font-semibold"
            placement="bottomLeft"
            placeholder={t("settingsPanels.model.select")}
            buttonStyle={{ border: "1px solid #d97706" }}
            extraOptions={[{ value: MOCHIANI_VIDEO_ENGINE, label: t("canvas.scriptNode.videoEngineMochiani"), title: t("canvas.scriptNode.videoEngineMochianiHint") }]}
        />
    );

    /** 风格模板：选中的只落到**新建的图片节点**的 `metadata.styleTemplateId`，不改脚本正文。 */
    const styleTemplatePicker = (
        <CanvasStylePicker
            value={node.metadata?.styleTemplateId}
            onChange={(styleTemplateId) => patchMetadata({ styleTemplateId })}
            buttonClassName="!h-9 !max-w-[160px] !shrink-0 !justify-start !rounded-full !px-3.5 !text-[1.05em] !font-semibold"
            buttonStyle={{ border: "1px solid #16a34a", background: "rgba(22,163,74,0.16)", color: theme.node.fill === "#292524" ? "#4ade80" : "#15803d" }}
            placement="bottomLeft"
        />
    );

    /**
     * 视频画幅（用户 2026-11-16）：**只约束铺视频链路**建出来的视频节点 ——
     * 一键铺链路 / 单镜铺视频会把这一档写进视频节点的 `metadata.size`（MochiAni 引擎则写 `aspectRatio`），
     * 生图比例完全不受它影响（`scriptImageSize` 仍走「AI 生成」弹窗那套 + 角色硬规则）。
     *
     * 档位 `16:9 / 9:16 / 1:1 / 4:3 / 3:4`，**默认 16:9**（没写过 metadata 也是 16:9，
     * `resolveStoryScriptVideoRatio` 收口）。位置在「风格选项」左边，点击循环切换。
     */
    const videoRatio = resolveStoryScriptVideoRatio(node.metadata?.scriptVideoSize);
    const videoRatioSelector = (
        <button
            type="button"
            className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full border px-2.5 font-semibold transition"
            style={{ border: "1px solid #16a34a", background: "rgba(22,163,74,0.16)", color: theme.node.fill === "#292524" ? "#4ade80" : "#15803d" }}
            onMouseDown={(event) => event.stopPropagation()}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => {
                event.stopPropagation();
                patchMetadata({ scriptVideoSize: nextStoryScriptVideoRatio(node.metadata?.scriptVideoSize) });
            }}
            title={t("canvas.scriptNode.videoRatioHint", { ratio: videoRatio })}
        >
            <Ratio className="size-3.5" />
            <span className="opacity-80">{t("canvas.scriptNode.videoRatioLabel")}</span>
            <span className="font-medium">{videoRatio}</span>
        </button>
    );

    /**
     * 角色外貌差异化（用户 2026-11-24）：**只影响角色资产图**的生图提示词 ——
     * 点一下切一档（关闭 → 轻度 → 标准 → 强制），写进 `metadata.scriptAssetLookLevel`。
     *
     * 为什么放在节点标题栏、而不是某个生图弹窗里：「一键直接生图」根本不走弹窗，
     * 挂在这里三个入口（一键直接生图 / 批量生成 / 单格生成）读到的才是同一个值，
     * 用户也一眼能看到现在是哪一档（空 / 脏值 = 轻度，见 `normalizeScriptCharacterLookLevel`）。
     */
    const scriptCharacterLookLevel = normalizeScriptCharacterLookLevel(node.metadata?.scriptAssetLookLevel);
    const characterLookSelector = (
        <button
            type="button"
            className="inline-flex h-6 shrink-0 items-center gap-1 rounded-full border px-2 text-[0.85em] font-medium transition"
            style={{ borderColor: theme.node.stroke, background: withAlpha(theme.toolbar.panel, 0.67), color: theme.node.text }}
            onMouseDown={(event) => event.stopPropagation()}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => {
                event.stopPropagation();
                patchMetadata({ scriptAssetLookLevel: nextScriptCharacterLookLevel(node.metadata?.scriptAssetLookLevel) });
            }}
            title={t("canvas.scriptNode.characterLookHint", { level: t(`canvas.scriptNode.characterLook_${scriptCharacterLookLevel}`) })}
        >
            <User className="size-3" />
            <span className="opacity-60">{t("canvas.scriptNode.characterLookLabel")}</span>
            <span className="font-medium">{t(`canvas.scriptNode.characterLook_${scriptCharacterLookLevel}`)}</span>
        </button>
    );

    const header = (
        <div
            className="flex flex-wrap items-center gap-1.5 px-2 pb-1.5 pt-2"
            style={{ fontSize: `${HEADER_FONT_SCALE}em` }}
            onMouseDown={stopIfInteractive}
            onPointerDown={stopIfInteractive}
        >
            <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-1 font-medium opacity-85" style={{ background: withAlpha(theme.toolbar.panel, 0.87), borderColor: theme.node.stroke }}>
                <ScrollText className="size-4" />
                {t("canvas.scriptNode.title")}
            </span>
            <span className="inline-flex shrink-0 items-center rounded-full border px-2 py-0.5 text-[0.8em] opacity-80" style={{ borderColor: theme.node.stroke }} title={t(`canvas.scriptNode.preset_${presetId}_hint`)}>
                {t(`canvas.scriptNode.preset_${presetId}`)}
            </span>
            <div className="min-w-0 flex-1" />

            {rows.length ? (
                <>
                    {/* 展开分镜表时右下角已有「一键铺链路」，标题栏不再重复一颗（用户 2026-12-09）。
                        收起态 / 剧本原文视图仍靠标题栏这颗，否则找不到完整铺链路入口。 */}
                    {onBuildPipeline && (tableCollapsed || view !== "table") ? (
                        <button
                            type="button"
                            className={chromeButtonClass}
                            style={{ borderColor: theme.node.stroke, background: theme.toolbar.activeBg, color: theme.toolbar.activeText }}
                            onMouseDown={(event) => event.stopPropagation()}
                            onPointerDown={(event) => event.stopPropagation()}
                            onClick={(event) => {
                                event.stopPropagation();
                                onBuildPipeline(node.id);
                            }}
                            title={t("canvas.scriptNode.pipelineHint")}
                        >
                            <Wand2 className="size-3.5" />
                            {t("canvas.scriptNode.pipelineBuild")}
                        </button>
                    ) : null}
                    <button
                        type="button"
                        className={chromeButtonClass}
                        style={{ borderColor: theme.node.stroke, background: view === "table" ? theme.toolbar.activeBg : withAlpha(theme.toolbar.panel, 0.67), color: view === "table" ? theme.toolbar.activeText : theme.node.text }}
                        onClick={() => setView("table")}
                        title={t("canvas.scriptNode.viewTable")}
                    >
                        <Table2 className="size-3.5" />
                        {t("canvas.scriptNode.viewTable")}
                    </button>
                    <button
                        type="button"
                        className={chromeButtonClass}
                        style={{ borderColor: theme.node.stroke, background: view === "source" ? theme.toolbar.activeBg : withAlpha(theme.toolbar.panel, 0.67), color: view === "source" ? theme.toolbar.activeText : theme.node.text }}
                        onClick={() => setView("source")}
                        title={t("canvas.scriptNode.editSource")}
                    >
                        <PencilLine className="size-3.5" />
                        {t("canvas.scriptNode.editSource")}
                    </button>
                    <button type="button" className={chromeButtonClass} style={{ borderColor: theme.node.stroke }} onClick={() => copyValue(storyScriptToTsv(rows, scriptTitle, presetId))} title={t("canvas.scriptNode.copyTsv")}>
                        <Copy className="size-3.5" />
                        TSV
                    </button>
                    <button type="button" className={chromeButtonClass} style={{ borderColor: theme.node.stroke }} onClick={copyMarkdown} title={t("canvas.scriptNode.copyMarkdown")}>
                        <FileText className="size-3.5" />
                        MD
                    </button>
                    <button type="button" className={chromeButtonClass} style={{ borderColor: theme.node.stroke }} onClick={clearRows} title={t("canvas.scriptNode.clear")}>
                        <Trash2 className="size-3.5" />
                    </button>
                </>
            ) : null}

            {/* 对话模型紧挨视频画幅左侧（用户 2026-12-09）；定宽避免再拉成整行空长条。 */}
            <div className="w-[260px] max-w-full shrink-0">{textModelPicker}</div>
            {/* 脚本生成器的风格模板：控件与可选项都和图片节点那套**完全一致**（用户 2026-11-08 第 04 条）。
                选中的模板不会去改脚本正文，而是跟着「铺链路 / 一键直接生图 / 逐镜生成 / 按格生成」
                落到**新建的图片节点**的 `metadata.styleTemplateId` 上 —— 生图链路读的就是节点自己这个字段。
                面板朝下开：这个控件在节点标题栏，朝上开会顶出画布顶部。 */}
            {videoRatioSelector}
            {styleTemplatePicker}
            {/* 角色外貌差异化：排在风格之后 —— 「视频画幅紧挨风格选项左边」是既有排版约定
                （`script-video-ratio-probe` 守着），新人别插在它俩中间。 */}
            {characterLookSelector}

            {/* 生视频引擎（用户 2026-11-10 第 01 条）：「铺视频链路 / 一键视频」每一段要建哪种窗口。
                默认 = 跟随偏好里的默认视频模型（空值 = 不写 model，视频节点自己跟随全局）；
                也可以直接选「MochiAni 生视频节点」——之后每段建的都是 MochiAni 窗口，
                提示词 / 参考图 / 风格 / 合并连线与普通视频节点完全一样，只是「生成」由 MochiAni 的「预检」驱动。
                两个选择分开存（`scriptVideoModel` / `scriptVideoEngine`），来回切不会互相冲掉。 */}
            {videoModelPicker}

            {fontSizeStepper}

            <button
                type="button"
                className="inline-flex size-8 shrink-0 items-center justify-center rounded-full border transition"
                style={{ borderColor: theme.node.stroke, background: withAlpha(theme.toolbar.panel, 0.67), color: theme.node.text }}
                onMouseDown={(event) => event.stopPropagation()}
                onPointerDown={(event) => event.stopPropagation()}
                onClick={(event) => {
                    event.stopPropagation();
                    setFullscreen((current) => !current);
                }}
                title={fullscreen ? t("canvas.scriptNode.exitFullscreen") : t("canvas.scriptNode.fullscreen")}
            >
                {fullscreen ? <Minimize2 className="size-4" /> : <Maximize2 className="size-4" />}
            </button>

            {/* 「生成脚本」和它**下面**的「一键视频」竖排（用户 2026-11-08 第 02 条点名「生成脚本按钮的下面」）。
                竖排而不是并排：header 是 flex-wrap 的一行，并排会把右上角那排按钮整排挤到第二行。 */}
            <div className="flex shrink-0 flex-col items-stretch gap-1">
                {isRunning ? (
                    <button
                        type="button"
                        className="inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-full px-3 font-medium text-white"
                        style={{ background: "#dc2626" }}
                        onClick={() => onStop(node.id)}
                        title={t("canvas.scriptNode.stop")}
                    >
                        <Square className="size-3.5 fill-current" />
                        {t("canvas.scriptNode.stop")}
                    </button>
                ) : (
                    <button
                        type="button"
                        className="inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-full px-3 font-semibold text-white transition disabled:opacity-35"
                        style={{ background: "#2563eb", boxShadow: "0 0 0 1px rgba(37,99,235,0.35)" }}
                        disabled={!canGenerate}
                        onClick={() => onGenerate(node.id, { scriptSource: sourceDraft, scriptPrompt: promptDraft })}
                        title={rows.length ? t("canvas.scriptNode.regenerate") : t("canvas.scriptNode.generate")}
                    >
                        <Play className="size-3.5" />
                        {rows.length ? t("canvas.scriptNode.regenerate") : t("canvas.scriptNode.generate")}
                    </button>
                )}
                {onOneClickVideo ? (
                    <button
                        type="button"
                        className="inline-flex h-7 shrink-0 items-center justify-center gap-1.5 rounded-full border px-2.5 text-[0.923em] font-medium transition disabled:opacity-35"
                        style={{
                            borderColor: oneClickVideo?.status === "paused" ? "#dc2626" : theme.node.stroke,
                            color: oneClickVideo?.status === "paused" ? "#dc2626" : theme.node.text,
                            background: withAlpha(theme.toolbar.panel, 0.8),
                        }}
                        /**
                         * 🔴 运行中**不再 disabled**（用户 2026-11-18：「点击后再次点击可以暂停」）。
                         * `canGenerate` 里含 `!isRunning`，分镜阶段它一定是 false —— 照旧 disabled 的话，
                         * 恰恰是最该暂停的那一段点不动。所以运行中一律可点。
                         */
                        disabled={!oneClickRunning && !canGenerate}
                        onClick={(event) => {
                            event.stopPropagation();
                            onOneClickVideo(node.id);
                        }}
                        // 暂停原因写在 title 上：按钮太小放不下一整句，但用户能悬停看到「为什么停在这」。
                        title={oneClickRunning ? t("canvas.scriptNode.taskPauseHint") : oneClickVideo?.message || t("canvas.scriptNode.oneClickVideoHint")}
                    >
                        {oneClickRunning ? <Loader2 className="size-3.5 animate-spin" /> : <Sparkles className="size-3.5" />}
                        {oneClickLabel}
                    </button>
                ) : null}
                {/* 「一键生表生图」（用户 2026-11-20）：就在「一键视频」**下面**那颗。
                    🔴 只在分镜表**还没出来**时出现（`!rows.length`）—— 用户点名「是在未执行生成分镜前的界面里的」。
                    表一出来它就消失，接着走的是表头的「一键视频」或表体里的「一键生图」，
                    所以它跟「执行生成分镜后的一键生图」永远不会混在一起。 */}
                {onOneClickStoryboardImages && !rows.length ? (
                    <button
                        type="button"
                        className="inline-flex h-7 shrink-0 items-center justify-center gap-1.5 rounded-full border px-2.5 text-[0.923em] font-semibold transition disabled:opacity-35"
                        style={{
                            border: oneClickVideo?.status === "paused" ? "1px solid #dc2626" : "1px solid #2563eb",
                            color: oneClickVideo?.status === "paused" ? "#dc2626" : theme.node.fill === "#292524" ? "#60a5fa" : "#2563eb",
                            background: oneClickVideo?.status === "paused" ? "rgba(220,38,38,0.12)" : "rgba(37,99,235,0.16)",
                        }}
                        // 运行中不 disabled：与「一键视频」同一条流程，再点一次同样是「暂停后续」。
                        disabled={!oneClickRunning && !canGenerate}
                        onClick={(event) => {
                            event.stopPropagation();
                            onOneClickStoryboardImages(node.id);
                        }}
                        title={oneClickRunning ? t("canvas.scriptNode.taskPauseHint") : t("canvas.scriptNode.oneClickStoryboardImagesHint")}
                    >
                        {oneClickRunning ? <Loader2 className="size-3.5 animate-spin" /> : <Table2 className="size-3.5" />}
                        {storyboardImagesLabel}
                    </button>
                ) : null}
            </div>
        </div>
    );

    // 字号写在各文本节点上、不写在容器上：里面的「复制原文」按钮是更小的一档（0.846em），
    // 容器若也带 font-size，em 会连乘，按钮会比预期小一圈。
    const errorBanner =
        scriptStatus === "error" && !isRunning && node.metadata?.errorDetails ? (
            <div className="mx-2 mb-1.5 shrink-0 rounded-lg border px-2 py-1.5 leading-snug" style={{ borderColor: "#dc2626", background: "#dc26261a", color: theme.node.text }}>
                <div className="text-[0.923em] font-medium">{t("canvas.scriptNode.errorTitle")}</div>
                <div className="mt-0.5 text-[0.923em] opacity-80">{node.metadata.errorDetails}</div>
                {scriptRaw ? (
                    <button type="button" className="mt-1 inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[0.846em]" style={{ borderColor: theme.node.stroke }} onClick={() => copyValue(scriptRaw)}>
                        <Copy className="size-3" />
                        {t("canvas.scriptNode.copyRaw")}
                    </button>
                ) : null}
            </div>
        ) : null;

    const runningPanel = (
        <div className="flex min-h-0 flex-1 flex-col gap-2 px-2 pb-2" data-canvas-no-zoom>
            <div className="flex shrink-0 items-center gap-2 text-[1em] opacity-75" style={{ color: theme.node.text }}>
                <Loader2 className="size-4 animate-spin" />
                {t("canvas.scriptNode.generating")}
            </div>
            <pre
                ref={streamScrollRef}
                data-canvas-no-zoom
                className="thin-scrollbar min-h-0 flex-1 overflow-auto overscroll-contain whitespace-pre-wrap break-words rounded-xl border p-2 text-[0.923em] leading-relaxed opacity-70"
                style={{ borderColor: theme.node.stroke, background: theme.node.panel, color: theme.node.text }}
                onWheel={(event) => event.stopPropagation()}
            >
                {scriptRaw || "…"}
            </pre>
        </div>
    );

    // 引用条：编号缩略图 + 资产分类（对应剧集画布 ScriptReferencesRow）。
    //  - 图片 / 视频 / 音频：胶囊可点，点一下就在「角色 → 场景 → 道具 → 站位图 → 音频」之间轮转（铺链路时决定这条素材连到哪些镜）；
    //  - 文本：只作为剧本原文来源，不参与分类。
    // 用自绘胶囊而不是 antd Select：画布浮层会被自身 pointerdown 吞掉（见项目备忘）。
    const classifiableReferences = activeReferences.filter((reference) => reference.kind === "image" || reference.kind === "video" || reference.kind === "audio");
    const referencesRow = activeReferences.length ? (
        <div className="flex shrink-0 flex-col gap-0.5">
            {classifiableReferences.length ? (
                // 同理：容器不挂 font-size，两段文字各挂各的档，避免 em 连乘。
                <div className="flex flex-wrap items-center gap-1.5 opacity-60" style={{ color: theme.node.text }}>
                    <span className="text-[0.923em]">{t("canvas.scriptNode.assetRoleLabel")}</span>
                    {onAssetRoleChange ? <span className="text-[0.846em] opacity-90">· {t("canvas.scriptNode.assetRoleHint")}</span> : null}
                </div>
            ) : null}
            <div className="flex flex-wrap items-center gap-1.5">
                {activeReferences.map((reference, index) => {
                    const canPreviewImage =
                        reference.kind === "image" && canShowReferenceThumb(reference.previewUrl, reference.previewStorageKey);
                    const classifiable = reference.kind === "image" || reference.kind === "video" || reference.kind === "audio";
                    const role = resolveScriptAssetRole(assetRoles?.[reference.nodeId]);
                    // 拖拽换位 / 解除链接只在有上层回调时启用（别的节点复用这个内容区时可能没有）。
                    const reorderable = Boolean(onReorderScriptAssets);
                    const isDragging = assetDrag.draggingId === String(index);
                    const isDropTarget = assetDrag.dragOverId === String(index) && Boolean(assetDrag.draggingId);
                    const openReferencePreview = () => {
                        if (!canPreviewImage) return;
                        const ready = reference.previewUrl && isUsableMediaUrl(reference.previewUrl) ? reference.previewUrl : "";
                        if (ready) {
                            setPreviewImage({ src: ready, title: reference.title });
                            return;
                        }
                        const key = String(reference.previewStorageKey || "").trim();
                        if (!key) return;
                        void refreshImageUrl(key).then((url) => {
                            if (url && isUsableMediaUrl(url)) setPreviewImage({ src: url, title: reference.title });
                        });
                    };
                    const thumb = (
                        <span
                            className={`relative flex size-12 items-center justify-center overflow-hidden rounded-md border ${isDragging ? "opacity-45" : ""}`}
                            style={{ borderColor: isDropTarget ? "#0ea5e9" : theme.node.stroke, background: theme.node.fill, color: theme.node.text }}
                        >
                            {canPreviewImage ? (
                                // 图片自带 native drag（拖出来是半透明快照），必须关掉，否则抢走缩略图的拖拽换位。
                                <CanvasReferenceThumb url={reference.previewUrl} storageKey={reference.previewStorageKey} alt={reference.title} className="size-full object-cover" />
                            ) : reference.kind === "video" ? (
                                <Video className="size-5" />
                            ) : reference.kind === "audio" ? (
                                <Music2 className="size-5" />
                            ) : reference.kind === "text" ? (
                                <span className="text-[0.923em] font-semibold">T</span>
                            ) : (
                                <FileText className="size-5" />
                            )}
                            <span className="absolute right-0.5 top-0.5 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-black/45 px-0.5 text-[0.692em] leading-none text-white">{index + 1}</span>
                            {reorderable ? (
                                // 抓手：底部一条细横条，拖它才换位（点缩略图本体仍是轮转分类）。
                                <span
                                    className="absolute inset-x-0 bottom-0 flex h-3 cursor-grab touch-none items-center justify-center bg-black/35 text-white opacity-0 transition active:cursor-grabbing group-hover/asset:opacity-100"
                                    title={t("canvas.scriptNode.poolAssetReorderHint")}
                                    aria-label={t("canvas.scriptNode.poolAssetReorderHint")}
                                    {...assetDrag.handleProps(String(index))}
                                >
                                    <GripVertical className="size-2.5" />
                                </span>
                            ) : null}
                        </span>
                    );
                    return (
                        <span
                            key={reference.nodeId}
                            {...assetDrag.rowProps(String(index))}
                            className={`group/asset relative flex flex-col items-center gap-0.5 rounded-md ${isDropTarget ? "ring-2 ring-sky-500" : ""}`}
                            title={reorderable ? `${reference.title} · ${t("canvas.scriptNode.poolAssetReorderHint")}` : reference.title}
                        >
                            {classifiable && onAssetRoleChange ? (
                                <button
                                    type="button"
                                    className="flex cursor-pointer flex-col items-center gap-0.5 rounded-md transition"
                                    style={{ opacity: 0.9 }}
                                    title={`${reference.title} · ${t("canvas.scriptNode.assetRoleHint")}`}
                                    onMouseDown={(event) => event.stopPropagation()}
                                    onPointerDown={(event) => event.stopPropagation()}
                                    onClick={(event) => {
                                        event.stopPropagation();
                                        // 单击 = 轮转分类；同一张图 260ms 内第二击 = 看大图。
                                        const double = armSingleClick(`ref:${reference.nodeId}`, () => onAssetRoleChange(node.id, reference.nodeId, nextScriptAssetRole(role)));
                                        if (double) openReferencePreview();
                                    }}
                                >
                                    {thumb}
                                    <span className="text-[0.769em] leading-none opacity-75">{t(`canvas.scriptNode.assetRole_${role}`)}</span>
                                </button>
                            ) : (
                                // 不可分类（或上层没给改分类的回调）时缩略图本身没有单击动作，双击直接看大图。
                                <span
                                    className="flex flex-col items-center gap-0.5"
                                    onDoubleClick={
                                        canPreviewImage
                                            ? (event) => {
                                                  event.stopPropagation();
                                                  openReferencePreview();
                                              }
                                            : undefined
                                    }
                                >
                                    {thumb}
                                </span>
                            )}
                            {onRemoveScriptAsset ? (
                                <button
                                    type="button"
                                    className="absolute -right-1 -top-1 z-10 flex size-4 cursor-pointer items-center justify-center rounded-full border opacity-70 shadow-sm transition hover:scale-110 hover:opacity-100"
                                    style={{ background: theme.toolbar.panel, borderColor: theme.node.stroke, color: theme.node.text }}
                                    onMouseDown={(event) => event.stopPropagation()}
                                    onPointerDown={(event) => event.stopPropagation()}
                                    onClick={(event) => {
                                        event.preventDefault();
                                        event.stopPropagation();
                                        onRemoveScriptAsset(node.id, reference.nodeId);
                                    }}
                                    title={t("canvas.scriptNode.poolAssetRemove")}
                                >
                                    <X className="size-2.5" />
                                </button>
                            ) : null}
                        </span>
                    );
                })}
            </div>
        </div>
    ) : null;

    // 「沿用资产」：把上一集的资产（图 + 资产名锁 + 自建列 + 可选出片参数）搬到本集。
    // 开着自动沿用时按钮高亮并带上来源集的标题 —— 否则只有一个弹窗入口，用户过几天就忘了
    // 「这一集的资产是从哪一集来的」。
    const inheritSourceTitle = (inheritSources || []).find((item) => item.nodeId === inheritSourceId)?.title || "";
    const inheritEntry = onInheritAssets ? (
        <button
            type="button"
            className="inline-flex h-7 items-center gap-1 rounded-full border px-2.5 text-[0.923em] transition"
            style={{
                borderColor: inheritAuto ? theme.toolbar.activeBg : theme.node.stroke,
                background: inheritAuto ? `${theme.toolbar.activeBg}1f` : withAlpha(theme.toolbar.panel, 0.67),
                color: inheritAuto ? theme.toolbar.activeBg : theme.node.text,
            }}
            onMouseDown={(event) => event.stopPropagation()}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => {
                event.stopPropagation();
                setInheritOpen(true);
            }}
            title={inheritAuto ? t("canvas.scriptNode.inheritEntryActiveHint", { title: inheritSourceTitle || t("canvas.scriptNode.inheritEntryUnknownSource") }) : t("canvas.scriptNode.inheritEntryHint")}
        >
            <CopyPlus className="size-3.5" />
            {inheritAuto ? t("canvas.scriptNode.inheritEntryActive", { title: inheritSourceTitle || t("canvas.scriptNode.inheritEntryUnknownSource") }) : t("canvas.scriptNode.inheritEntry")}
        </button>
    ) : null;

    // 「+ 添加资产」按钮：编辑视图与表格视图**都要有**。
    // 表格视图才是用户平时看的地方 —— 之前入口只放在编辑视图里，用户在表格上根本找不到
    // 「导入图片 / 链接图片」，看起来就像「这个表不能加图」。
    const assetEntryRow = showAssetEntry || onInheritAssets ? (
        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
            {showAssetEntry ? (
                <button
                    type="button"
                    className="inline-flex h-7 items-center gap-1 rounded-full border px-2.5 text-[0.923em] transition"
                    style={{ borderColor: theme.node.stroke, background: withAlpha(theme.toolbar.panel, 0.67), color: theme.node.text }}
                    onMouseDown={(event) => event.stopPropagation()}
                    onPointerDown={(event) => event.stopPropagation()}
                    onClick={(event) => {
                        event.stopPropagation();
                        setAssetDialogOpen(true);
                    }}
                    title={t("canvas.scriptNode.addAssetHint")}
                >
                    <Plus className="size-3.5" />
                    {t("canvas.scriptNode.addAsset")}
                </button>
            ) : null}
            {inheritEntry}
            {/*
             * 「一键批量生成」2026-11-11 已搬到**右下角「一键直接生图」的左边**
             * （用户要求：「把一键批量生成放在一键直接生图的左侧」）。
             * 两颗都是「表里的资产一次出图」，只差筛选与弹窗，摆在一起才好对比；
             * 留在顶部这一行反而离「直接生图」隔了整整一个表格。见右下角那一列。
             */}
            {/* 资产锁定：一旦有「资产名 → 图片」的锁，就在入口旁边挂一个总开关（点它可一键全解）。 */}
            {Object.keys(nameLocks || {}).length && onClearNameLocks ? (
                <button
                    type="button"
                    className="inline-flex h-7 items-center gap-1 rounded-full border px-2.5 text-[0.923em] transition"
                    style={{ borderColor: theme.toolbar.activeBg, color: theme.toolbar.activeBg, background: `${theme.toolbar.activeBg}14` }}
                    onMouseDown={(event) => event.stopPropagation()}
                    onPointerDown={(event) => event.stopPropagation()}
                    onClick={(event) => {
                        event.stopPropagation();
                        modal.confirm({
                            title: t("canvas.scriptNode.nameLockClearConfirmTitle"),
                            content: t("canvas.scriptNode.nameLockClearConfirmBody"),
                            okText: t("canvas.scriptNode.nameLockClear"),
                            cancelText: t("common.cancel"),
                            onOk: () => {
                                onClearNameLocks(node.id);
                                message.success(t("canvas.scriptNode.nameLockCleared"));
                            },
                        });
                    }}
                    title={t("canvas.scriptNode.nameLockClear")}
                >
                    <Lock className="size-3.5" />
                    {t("canvas.scriptNode.nameLockCount", { count: Object.keys(nameLocks || {}).length })}
                </button>
            ) : null}
        </div>
    ) : null;

    // 表格视图顶部的「引用条 + 资产入口」：已链接的素材缩略图在这里也能看到、也能点分类胶囊轮转。
    const assetToolbar =
        activeReferences.length || assetEntryRow ? (
            <div className="flex shrink-0 flex-col gap-1 pb-1.5">
                {referencesRow}
                {assetEntryRow}
            </div>
        ) : null;

    const tryActions =
        showTryActions && onScriptAction ? (
            <div className="shrink-0">
                <div className="text-[0.923em] opacity-60" style={{ color: theme.node.text }}>
                    {t("canvas.scriptNode.tryLabel")}
                </div>
                <div className="mt-1 flex flex-col">
                    {SCRIPT_ACTIONS.map((action) => {
                        const Icon = action.Icon;
                        return (
                            <button
                                key={action.key}
                                type="button"
                                className="inline-flex items-center gap-2 self-start rounded-lg px-1.5 py-1.5 text-left text-[1em] transition hover:opacity-100"
                                style={{ color: theme.node.text, opacity: 0.85 }}
                                onPointerDown={(event) => event.stopPropagation()}
                                onClick={(event) => {
                                    event.stopPropagation();
                                    onScriptAction(node.id, action.key);
                                }}
                            >
                                <Icon className="size-4 shrink-0" />
                                <span className="truncate">{t(action.labelKey)}</span>
                            </button>
                        );
                    })}
                </div>
            </div>
        ) : null;

    // 「执行方案」总开关：第一套 = 预设自带的内置提示词；第二套 = 词库（分镜表 · 首帧图和视频提示词）；
    // 第三套 = 词库（火_X20_主图分镜图_简洁版）；第四套 = 词库（影视分镜导演）；第五套 = 词库（muse-长视频）。
    // —— **默认是第四套（境界原版）**（词库里没「影视分镜导演」才退第七套、第二套），换哪套由用户自己点（其余各套只手点，不参与默认判定）。
    // 放在预设切换行**之前**——预设决定「出哪些列」，方案决定「用哪套提示词」，后者层次更高。
    // 九套统一灰胶囊（用户 2026-12-10：第九套「不执行视频方案」取消专属上色）。
    const schemeSelector = (
        <div className="flex shrink-0 flex-wrap items-center gap-1.5 text-[0.923em]" style={{ color: theme.node.text }}>
            <span className="opacity-60">{t("canvas.scriptNode.schemeLabel")}</span>
            {SCRIPT_SCHEME_IDS.map((id) => {
                const active = id === schemeId;
                return (
                    <button
                        key={id}
                        type="button"
                        className="inline-flex h-6 items-center rounded-full border px-2.5 transition"
                        style={{
                            borderColor: active ? theme.toolbar.activeText : theme.node.stroke,
                            // 选中态必须实心：`activeBg` 是浅米色，和未选中的半透明底几乎没差别，
                            // 看起来像「没点上」（这坑在时长 pill 上踩过）。
                            background: active ? theme.toolbar.activeText : withAlpha(theme.toolbar.panel, 0.67),
                            color: active ? theme.node.panel : theme.node.text,
                            opacity: active ? 1 : 0.7,
                        }}
                        aria-pressed={active}
                        onMouseDown={(event) => event.stopPropagation()}
                        onPointerDown={(event) => event.stopPropagation()}
                        onClick={(event) => {
                            event.stopPropagation();
                            switchScheme(id);
                        }}
                        title={t(`canvas.scriptNode.scheme_${id}_hint`)}
                    >
                        {t(`canvas.scriptNode.scheme_${id}`)}
                    </button>
                );
            })}
            {/* 词库方案在词库里没找全时给个显式提示，否则用户会以为「点了没反应」（内容其实是原样保留的）。 */}
            {schemePrefill && schemePrefill.missing.length ? (
                <span className="opacity-60" title={t("canvas.scriptNode.schemeLibraryMissingHint")}>
                    {t("canvas.scriptNode.schemeLibraryMissing", { count: schemePrefill.missing.length })}
                </span>
            ) : null}
            {/* 默认是第四套；各套都取不到「自定义 / 分镜」那一段时自动切不动，必须说清楚
                「为什么还亮着第一套」，否则看着像功能失效。判据只认那一段 —— 资产段几套共用，
                只有资产词条时切过去也等于没切（见 `resolveAutoApplyScriptScheme`）。
                第五 / 第六套只手动选、不参与默认判定，但要一起数进来判断「到底有没有词可用」；
                第六套那一段来自技能库，没装技能时同样是空。 */}
            {!node.metadata?.scriptScheme && !directorPrefill.system && !directorPrefill.shot && !x20Prefill.system && !x20Prefill.shot && !libraryPrefill.system && !libraryPrefill.shot && !musePrefill.system && !musePrefill.shot && !ghostPrefill.system && !ghostPrefill.shot && !momanPrefill.system && !momanPrefill.shot && !mashuPrefill.system && !mashuPrefill.shot && !novideoPrefill.system && !novideoPrefill.shot ? (
                <span className="opacity-60">{t("canvas.scriptNode.schemeDefaultOff")}</span>
            ) : null}
        </div>
    );

    // 输出格式预设切换：放在输入区（它只影响「生成什么」，且切换会清空结果回到输入态）。
    const presetSwitcher = (
        <div className="flex shrink-0 flex-wrap items-center gap-1.5 text-[0.923em]" style={{ color: theme.node.text }}>
            <span className="opacity-60">{t("canvas.scriptNode.presetLabel")}</span>
            {STORY_SCRIPT_PRESET_IDS.map((id) => {
                const active = id === presetId;
                return (
                    <button
                        key={id}
                        type="button"
                        className="inline-flex h-6 items-center gap-1 rounded-full border px-2.5 transition disabled:cursor-not-allowed"
                        style={active ? lockedPresetOnStyle : lockedIdleStyle}
                        disabled
                        aria-pressed={active}
                        onMouseDown={(event) => event.stopPropagation()}
                        onPointerDown={(event) => event.stopPropagation()}
                        title={t(`canvas.scriptNode.preset_${id}_hint`)}
                    >
                        {t(`canvas.scriptNode.preset_${id}`)}
                    </button>
                );
            })}
            <span className="mx-0.5 h-4 w-px shrink-0" style={{ background: theme.node.stroke, opacity: 0.6 }} />
            <button
                type="button"
                className="inline-flex h-6 items-center gap-1 rounded-full border px-2.5 transition disabled:cursor-not-allowed"
                style={hasCustomSystemPrompt ? lockedPresetOnStyle : lockedIdleStyle}
                disabled
                onMouseDown={(event) => event.stopPropagation()}
                onPointerDown={(event) => event.stopPropagation()}
                title={t("canvas.scriptNode.customPromptHint")}
            >
                <ScrollText className="size-3.5" />
                {hasCustomSystemPrompt ? t("canvas.scriptNode.customPromptActive") : t("canvas.scriptNode.customPrompt")}
            </button>
            {hasCustomSystemPrompt ? (
                <button
                    type="button"
                    className="inline-flex h-6 items-center rounded-full border px-2.5 transition disabled:cursor-not-allowed"
                    style={lockedIdleStyle}
                    disabled
                    onMouseDown={(event) => event.stopPropagation()}
                    onPointerDown={(event) => event.stopPropagation()}
                    title={t("canvas.scriptNode.customPromptReset")}
                >
                    {t("canvas.scriptNode.customPromptReset")}
                </button>
            ) : null}
            <span className="mx-0.5 h-4 w-px shrink-0" style={{ background: theme.node.stroke, opacity: 0.6 }} />
            {/* 「资产」/「分镜提示词」：两路互不干扰的专项要求（用户原话「资产的生成和分镜提示词的生成
                使用不同的提示词来控制」）。已自定义时用实心底 + 深字 —— 浅色 activeBg 在一排描边胶囊里
                读起来像禁用（这个坑在时长 pill 上踩过）。 */}
            {[
                { kind: "asset" as const, active: hasCustomAssetPrompt, label: t("canvas.scriptNode.assetPromptChip"), hint: t("canvas.scriptNode.assetPromptHint") },
                { kind: "shot" as const, active: hasCustomShotPrompt, label: t("canvas.scriptNode.shotPromptChip"), hint: t("canvas.scriptNode.shotPromptHint") },
            ].map((item) => (
                <button
                    key={item.kind}
                    type="button"
                    className="inline-flex h-6 items-center gap-1 rounded-full border px-2.5 transition disabled:cursor-not-allowed"
                    style={item.active ? lockedSchemeOnStyle : lockedIdleStyle}
                    disabled
                    onMouseDown={(event) => event.stopPropagation()}
                    onPointerDown={(event) => event.stopPropagation()}
                    title={item.hint}
                >
                    <Wand2 className="size-3.5" />
                    {item.label}
                </button>
            ))}
        </div>
    );

    // 「每镜时长」：5 秒（默认，**上限**：每镜不超过 5 秒）/ 10 秒 / 15 秒（**锁定**：每镜就是它）/ 不限制。
    //
    // 选了之后「铺链」怎么切，由旁边的「视频分段」决定：
    // - 单镜（默认）：**每一镜就是一整段**（用户原话「每个镜头不超过 5 秒，也能选 10 / 15」），
    //   铺链时 10/15 直接锁定成片秒数，5 秒按表里时长取、超出压到 5；
    // - 按每段时长：连续几镜合并凑够 N 秒；
    // - 每 2 / 3 镜：N 镜合成一段。
    //
    // ⚠️ 这里**不自动改「视频分段」**。早先版本一选 10/15 就强切到「按每段时长」，
    // 结果想要「每镜 10 秒」的人反而拿到「3+3+4 合成一段 10 秒」——镜头被合并掉了。
    const segmentSeconds = resolveStoryScriptSegmentSeconds(node.metadata?.scriptSegmentSeconds);
    const mergeMode = resolveStoryScriptMergeMode(node.metadata?.scriptMergeMode);
    /**
     * 「每 N 镜」这一族的**实际**每段秒数。
     *
     * 「每镜时长」在合并模式下被当成「每段合计」，可它的默认值 5 秒本来是**单镜上限**语义：
     * 5 ÷ 4 = 1.25 秒/镜，任务书就成了「约每镜 1 秒」，30 秒剧本拆出十几个碎镜（2026-11-07 报障）。
     * 所以一旦算出每镜不足 3 秒，就按「每 15 秒 4 镜」的节律把段长抬回来（4 镜那档正好 15 秒）。
     * 这里取的就是抬完之后的值 —— 徽标必须显示真实生效的秒数，不能显示用户点过的那个数。
     */
    const mergeSegmentTarget = resolveStoryScriptSegmentTargetSeconds(segmentSeconds, mergeMode);
    /** 段长是否被「每 15 秒 4 镜」的节律抬过 —— 徽标 / title 各用一套文案，别让用户以为选 5 秒就出 5 秒片。 */
    const mergeSegmentAdjusted = isStoryScriptSegmentTargetAdjusted(segmentSeconds, mergeMode);
    /** 每镜秒数的可写区间（`3~4`），徽标 title 里跟实际段长一起给出来。 */
    const mergePerShotLabel = storyScriptShotSecondsLabel(mergeSegmentTarget / Math.max(1, storyScriptMergeGroupSize(mergeMode)));
    /**
     * **手动合并组**：表里勾了几行点「合并为一镜」写进 `metadata.scriptMergeGroups`（存的是行下标）。
     * 它**优先于**上面的「视频分段」档位 —— 手动勾中的几镜一定合成一个视频节点，其余行照档位切。
     * 每次渲染都过一遍归一化：删行 / 调序之后越界或重叠的组会被自动丢掉，不会把不相邻的镜硬凑一起。
     */
    const manualMergeGroups = useMemo(() => normalizeStoryScriptMergeGroups(node.metadata?.scriptMergeGroups, rows.length), [node.metadata?.scriptMergeGroups, rows.length]);
    /** 行下标 → 它所在的合并组（`null` = 没合并）。铺链路与表里的「合并」徽标共用这一份。 */
    const mergeGroupOfRow = useMemo(() => {
        const map = new Map<number, number[]>();
        manualMergeGroups.forEach((span) => span.forEach((index) => map.set(index, span)));
        return map;
    }, [manualMergeGroups]);
    /**
     * 「成片总时长」：关掉「不限制」后，按输入秒数拆镜；单独新建默认开「不限制」。
     *
     * 存 `metadata.scriptTotalSeconds` —— **和反推节点 03 写进来的是同一个键**，两条路进来看到的
     * 数字必须一致。读值走 `resolveScriptTotalSeconds`（未开不限制时，没设 / 脏值 = 默认秒数）。
     *
     * ⚠️ 输入过程用本地草稿 `totalSecondsDraft`：直接把受控值 clamp 到 5 秒，用户敲「3」「0」
     * 会变成「5」「50」（第一个键就被抬到下限）。所以草稿期间照原样显示，只有落进 5~500 才回写，
     * 失焦 / 回车后清草稿 → 显示真实生效值。
     */
    const totalSeconds = resolveScriptTotalSeconds(node.metadata);
    const [totalSecondsDraft, setTotalSecondsDraft] = useState<number | null>(null);
    // 外部改了这个值（03 反推同步 / 撤销）→ 丢掉草稿，否则框里会一直停在旧数字。
    useEffect(() => {
        setTotalSecondsDraft(null);
    }, [node.id, node.metadata?.scriptTotalSeconds]);
    /** 就地「不限制」：贴长篇小说 / 长剧本照抄时用，打开后任务书不再追加时长硬要求块。 */
    const totalSecondsUnlimited = isScriptTotalSecondsUnlimited(node.metadata);
    const totalSecondsSelector = (
        <div
            className="flex shrink-0 flex-wrap items-center gap-1.5 rounded-xl border px-2 py-1 text-[0.923em]"
            style={{ color: theme.node.text, borderColor: "rgba(225,29,72,0.45)", background: "rgba(225,29,72,0.10)" }}
        >
            <span className="font-semibold" style={{ color: "#be123c" }}>{t("canvas.scriptNode.totalSecondsLabel")}</span>
            {/* 包一层：`data-canvas-text-input` 让画布快捷键让路，`stopPropagation` 防止拖节点。 */}
            <span className="inline-flex" data-canvas-text-input data-canvas-no-zoom onMouseDown={(event) => event.stopPropagation()} onPointerDown={(event) => event.stopPropagation()}>
                <InputNumber
                    size="small"
                    className="!w-[104px]"
                    min={SCRIPT_TOTAL_SECONDS_MIN}
                    max={SCRIPT_TOTAL_SECONDS_MAX}
                    step={5}
                    precision={0}
                    disabled={totalSecondsUnlimited}
                    value={totalSecondsDraft ?? totalSeconds}
                    addonAfter={t("canvas.scriptNode.totalSecondsUnit")}
                    onChange={(value) => {
                        if (value === null || value === undefined) {
                            // 清空途中：只丢草稿，不回写（回写会立刻被 30 秒覆盖，框里跳一下）。
                            setTotalSecondsDraft(null);
                            return;
                        }
                        const next = Math.round(Number(value));
                        if (!Number.isFinite(next)) return;
                        setTotalSecondsDraft(next);
                        // 只有落进合法区间才回写；「3」「0」这种打一半的状态不写，避免被下限 5 掐住。
                        if (next >= SCRIPT_TOTAL_SECONDS_MIN && next <= SCRIPT_TOTAL_SECONDS_MAX) patchMetadata({ scriptTotalSeconds: next });
                    }}
                    onBlur={() => setTotalSecondsDraft(null)}
                    aria-label={t("canvas.scriptNode.totalSecondsLabel")}
                    title={t("canvas.scriptNode.totalSecondsHint", { seconds: DEFAULT_SCRIPT_TOTAL_SECONDS })}
                />
            </span>
            <button
                type="button"
                className="inline-flex h-6 items-center rounded-full border px-2.5 transition"
                style={{
                    borderColor: totalSecondsUnlimited ? theme.toolbar.activeText : theme.node.stroke,
                    // 与其它 pill 同口径：选中实心。
                    background: totalSecondsUnlimited ? theme.toolbar.activeText : withAlpha(theme.toolbar.panel, 0.67),
                    color: totalSecondsUnlimited ? theme.node.panel : theme.node.text,
                    opacity: totalSecondsUnlimited ? 1 : 0.7,
                }}
                aria-pressed={totalSecondsUnlimited}
                onMouseDown={(event) => event.stopPropagation()}
                onPointerDown={(event) => event.stopPropagation()}
                onClick={(event) => {
                    event.stopPropagation();
                    patchMetadata({ scriptTotalSecondsUnlimited: totalSecondsUnlimited ? undefined : true });
                }}
                title={t("canvas.scriptNode.totalSecondsUnlimitedHint", { seconds: DEFAULT_SCRIPT_TOTAL_SECONDS })}
            >
                {t("canvas.scriptNode.totalSecondsUnlimited")}
            </button>
        </div>
    );

    /**
     * 「每镜时长」选择器已**移除**（用户 2026-11-12：「生图比例和每镜时长去掉，因为我基本都已经约束了」）。
     *
     * 只删控件、不删语义：`resolveStoryScriptSegmentSeconds(undefined)` 仍有默认档（5 秒上限），
     * 任务书里的「每镜时长要求」、铺链路的单镜秒数、以及「视频分段 → 按每段时长」的目标秒数
     * 都还读它 —— 用户以前在节点上选过的值（metadata 里存着）继续生效。
     * 口径改动集中在 `segmentSeconds` / `mergeMode` 这两个解析值上，与控件是否存在无关。
     */

    /**
     * 「AI 生图比例」已从节点上**移除**（用户 2026-11-12：「生图比例和每镜时长去掉，因为我基本都已经约束了」）。
     *
     * 保留 `imageSize` 只为了给四个「AI 生成」弹窗当**初始值**：用户以前在这个节点存过画幅的，
     * 打开弹窗时仍然带着它；弹窗里选完仍会回写 `metadata.scriptImageSize`，一键铺链路继续用它。
     * 节点上不再有任何地方能改这个值（也不再显示），要改就在弹窗里改。
     *
     * 为什么不一并删掉这个键：铺链路建出来的图片节点要写 `metadata.size`，删键等于把
     * 「同一张画布上竖屏短剧 / 横屏素材各用各的」这条能力一起砍掉，而用户只要求去掉控件。
     */
    const imageSize = resolveStoryScriptImageSize(node.metadata?.scriptImageSize);

    /**
     * 「每 2 / 3 / 4 镜 / 全镜合一个视频」开关 —— **输入视图版**
     * （用户 2026-11-11 第 04 条、2026-11-14 加 2 镜档、2026-04-05 加全镜）。
     *
     * 截图里输入视图只有「生成脚本 / 一键视频」两颗按钮，而开关原来只长在表体视图的铺链路
     * 按钮列里：想「打开 N 镜 → 直接一键视频」的人根本找不到它。
     * 文案 / 提示复用表体那颗的 i18n（`shotsPerClipToggle` / `OnHint` / `OffHint`），
     * 两处说法必须一致，否则用户会以为是两个不同的开关。
     *
     * 各档按钮**同级互斥**（都写同一个 `scriptShotsPerClip`）：点了哪颗就是那颗；
     * **没写过 = 默认 3 镜开启**（用户 2026-11-14），再点同一颗 = 写关闭哨兵 1。
     * 数字档位数组遍历；「全镜」单独一颗（文案不同，不进 OPTIONS）。
     */
    /**
     * 「每几镜合一个视频」芯片的**底色**：跟模型选择按钮同一套深色底（用户 2026-12-20）。
     *
     * 以前这些芯片是「透明底 + 灰字」，夹在「视频画幅 / 风格 / 模型」那排控件里，
     * 看上去像普通文字标签，不像一档设置项。模型选择器（`ModelChannelPicker`）的触发钮
     * 用的是 `triggerFill`：深色主题 `#141414`、浅色主题 `#ffffff` ——
     * 这里沿用同一套色值，两类控件在标题栏里才像同一族。
     */
    const shotsPerClipFill = theme.node.fill === "#292524" ? "#141414" : "#ffffff";
    const renderShotsPerClipChip = (count: number, opts: { compact?: boolean } = {}) => {
        const on = compactShotsPerClip === count;
        const all = count === SCRIPT_VIDEO_CHAIN_SHOTS_PER_CLIP_ALL;
        const heightClass = opts.compact ? "h-6" : "h-7";
        const iconClass = opts.compact ? "size-3" : "size-3.5";
        return (
            <button
                key={count}
                type="button"
                className={`inline-flex ${heightClass} items-center gap-1 rounded-full border px-2.5 transition`}
                style={
                    opts.compact
                        ? {
                              borderColor: on ? theme.node.activeStroke : theme.node.stroke,
                              background: shotsPerClipFill,
                              color: theme.node.text,
                              opacity: on ? 1 : 0.8,
                          }
                        : {
                              borderColor: on ? theme.toolbar.activeText : theme.node.stroke,
                              color: on ? theme.toolbar.activeText : theme.node.text,
                              background: shotsPerClipFill,
                              opacity: on ? 1 : 0.8,
                          }
                }
                aria-pressed={on}
                onMouseDown={(event) => event.stopPropagation()}
                onPointerDown={(event) => event.stopPropagation()}
                onClick={(event) => {
                    event.stopPropagation();
                    toggleShotsPerClip(count);
                }}
                title={
                    all
                        ? t(on ? "canvas.scriptNode.shotsPerClipAllOnHint" : "canvas.scriptNode.shotsPerClipAllOffHint", {
                              fallback: SCRIPT_VIDEO_CHAIN_SHOTS_PER_CLIP_DEFAULT,
                          })
                        : t(on ? "canvas.scriptNode.shotsPerClipOnHint" : "canvas.scriptNode.shotsPerClipOffHint", {
                              count,
                              fallback: SCRIPT_VIDEO_CHAIN_SHOTS_PER_CLIP_DEFAULT,
                          })
                }
            >
                <Layers className={iconClass} />
                {all ? t("canvas.scriptNode.shotsPerClipAllToggle") : t("canvas.scriptNode.shotsPerClipToggle", { count })}
                {opts.compact && on ? <span className="opacity-80">{t("canvas.scriptNode.shotsPerClipOnSuffix")}</span> : null}
            </button>
        );
    };

    const renderShotsPerClipCustomInput = (opts: { compact?: boolean } = {}) => {
        const on = shotsPerClipInputActive;
        const heightClass = opts.compact ? "h-6" : "h-7";
        const inputWidth = opts.compact ? "w-8" : "w-9";
        return (
            <label
                className={`inline-flex ${heightClass} items-center gap-1 rounded-full border px-2.5 transition`}
                style={
                    opts.compact
                        ? {
                              borderColor: on ? theme.node.activeStroke : theme.node.stroke,
                              background: shotsPerClipFill,
                              color: theme.node.text,
                              opacity: on ? 1 : 0.8,
                          }
                        : {
                              borderColor: on ? theme.toolbar.activeText : theme.node.stroke,
                              color: on ? theme.toolbar.activeText : theme.node.text,
                              background: shotsPerClipFill,
                              opacity: on ? 1 : 0.8,
                          }
                }
                title={t("canvas.scriptNode.shotsPerClipCustomHint", { max: SCRIPT_VIDEO_CHAIN_SHOTS_PER_CLIP_MAX })}
                onMouseDown={(event) => event.stopPropagation()}
                onPointerDown={(event) => event.stopPropagation()}
            >
                <Layers className={opts.compact ? "size-3" : "size-3.5"} />
                <span>{t("canvas.scriptNode.shotsPerClipCustomPrefix")}</span>
                <input
                    data-canvas-text-input
                    data-canvas-no-zoom
                    type="number"
                    min={2}
                    max={SCRIPT_VIDEO_CHAIN_SHOTS_PER_CLIP_MAX}
                    inputMode="numeric"
                    className={`${inputWidth} rounded border-0 bg-transparent p-0 text-center text-[1em] outline-none [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none`}
                    style={{ color: "inherit" }}
                    value={shotsPerClipDraft}
                    aria-label={t("canvas.scriptNode.shotsPerClipCustomAria")}
                    onChange={(event) => setShotsPerClipDraft(event.target.value)}
                    onBlur={commitShotsPerClipDraft}
                    onKeyDown={(event) => {
                        if (event.key === "Enter") {
                            event.preventDefault();
                            (event.currentTarget as HTMLInputElement).blur();
                        }
                    }}
                    onClick={(event) => event.stopPropagation()}
                />
                <span>{t("canvas.scriptNode.shotsPerClipCustomSuffix")}</span>
                {opts.compact && on ? <span className="opacity-80">{t("canvas.scriptNode.shotsPerClipOnSuffix")}</span> : null}
            </label>
        );
    };

    const renderClipSecondsCustomInput = (opts: { compact?: boolean } = {}) => {
        const on = mergeBySeconds;
        const heightClass = opts.compact ? "h-6" : "h-7";
        const inputWidth = opts.compact ? "w-9" : "w-10";
        const chipStyleValue = opts.compact
            ? {
                  borderColor: on ? theme.node.activeStroke : theme.node.stroke,
                  background: shotsPerClipFill,
                  color: theme.node.text,
                  opacity: on ? 1 : 0.8,
              }
            : {
                  borderColor: on ? theme.toolbar.activeText : theme.node.stroke,
                  color: on ? theme.toolbar.activeText : theme.node.text,
                  background: shotsPerClipFill,
                  opacity: on ? 1 : 0.8,
              };
        return (
            <label
                className={`inline-flex ${heightClass} items-center gap-1 rounded-full border px-2.5 transition`}
                style={chipStyleValue}
                title={t("canvas.scriptNode.clipSecondsCustomHint", { min: SCRIPT_VIDEO_CHAIN_CLIP_SECONDS_MIN, max: SCRIPT_VIDEO_CHAIN_CLIP_SECONDS_MAX })}
                onMouseDown={(event) => event.stopPropagation()}
                onPointerDown={(event) => event.stopPropagation()}
            >
                <Layers className={opts.compact ? "size-3" : "size-3.5"} />
                <span>{t("canvas.scriptNode.clipSecondsCustomPrefix")}</span>
                <input
                    data-canvas-text-input
                    data-canvas-no-zoom
                    type="number"
                    min={SCRIPT_VIDEO_CHAIN_CLIP_SECONDS_MIN}
                    max={SCRIPT_VIDEO_CHAIN_CLIP_SECONDS_MAX}
                    inputMode="numeric"
                    className={`${inputWidth} rounded border-0 bg-transparent p-0 text-center text-[1em] outline-none [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none`}
                    style={{ color: "inherit" }}
                    value={clipSecondsDraft}
                    aria-label={t("canvas.scriptNode.clipSecondsCustomAria")}
                    onChange={(event) => setClipSecondsDraft(event.target.value)}
                    onBlur={commitClipSecondsDraft}
                    onKeyDown={(event) => {
                        if (event.key === "Enter") {
                            event.preventDefault();
                            (event.currentTarget as HTMLInputElement).blur();
                        }
                    }}
                    onClick={(event) => event.stopPropagation()}
                />
                <span>{t("canvas.scriptNode.clipSecondsCustomSuffix")}</span>
                {opts.compact && on ? <span className="opacity-80">{t("canvas.scriptNode.shotsPerClipOnSuffix")}</span> : null}
            </label>
        );
    };

    const shotsPerClipSelector = (
        <div className="flex shrink-0 flex-wrap items-center gap-1.5 text-[0.923em]" style={{ color: theme.node.text }}>
            <span className="opacity-60">{t("canvas.scriptNode.shotsPerClipLabel")}</span>
            {renderShotsPerClipChip(SCRIPT_VIDEO_CHAIN_SHOTS_PER_CLIP_ALL, { compact: true })}
            {renderShotsPerClipCustomInput({ compact: true })}
            {renderClipSecondsCustomInput({ compact: true })}
        </div>
    );

    /**
     * 生成前口径条：每几镜合一视频 / 转格式04 / AB镜。
     * 成片总时长改挂在「一键铺故事板分镜图链路」正下方（用户 2026-12-20）。
     */
    const preGenerateOptionsStrip = (
        <div className="flex shrink-0 flex-col gap-1.5 px-2 pb-1">
            {shotsPerClipSelector}
            <div className="flex flex-wrap items-center gap-1.5">
                {scheme04FormatPromptControl}
                {abShotFormatPromptControl}
            </div>
        </div>
    );

    const sourcePanel = (
        <div className="flex min-h-0 flex-1 flex-col gap-1.5 px-2 pb-2">
            {schemeSelector}
            {presetSwitcher}
            {/* 成片总时长 / 每几镜 / 转格式04 / AB镜 → 标题栏「一键生表生图」下方（见 shell）。
                「每镜时长」「生图比例」两个选择器已按用户要求移除（2026-11-12）。 */}
            {/* 资产挂载口径：**生成前就要能改**（它同时决定「生成分镜表时写多少资产」），
                所以输入视图这一处比表体工具条更要紧。 */}
            <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                {assetMountControl}
                {keepBlockingConsistencyControl}
                {includeBlockingPromptControl}
                {omitBlockingCompositionControl}
            </div>
            <div className="flex shrink-0 items-center gap-2 text-[0.923em] opacity-60" style={{ color: theme.node.text }}>
                <span>{t("canvas.scriptNode.sourceLabel")}</span>
                {connectedTextCount ? <span>· {t("canvas.scriptNode.connectedHint", { count: connectedTextCount })}</span> : null}
            </div>
            {referencesRow}
            {assetEntryRow}
            <textarea
                data-canvas-text-input
                data-canvas-no-zoom
                className="thin-scrollbar min-h-0 flex-1 resize-none rounded-xl border px-2 py-1.5 text-[1em] leading-relaxed outline-none"
                style={{ borderColor: theme.node.stroke, background: theme.node.fill, color: theme.node.text }}
                value={sourceDraft}
                onChange={(event) => setSourceDraft(event.target.value)}
                onBlur={() => {
                    if (sourceDraft !== source) patchMetadata({ scriptSource: sourceDraft });
                }}
                placeholder={connectedTextValue ? t("canvas.scriptNode.sourcePlaceholderLinked") : t("canvas.scriptNode.sourcePlaceholder")}
            />
            {templateShots ? (
                <div
                    className="shrink-0 rounded-lg border px-2 py-1 text-[0.923em] leading-snug"
                    style={{ borderColor: "#16a34a66", background: "#16a34a14", color: theme.node.text }}
                >
                    {t("canvas.scriptNode.templateDetected", { count: templateShots })}
                    {/* 02：词库方案（第二 / 第三套）**继承**这段识别内容（只有提示词被换掉，模版本身一个字不动）。 */}
                    {schemeId !== "builtin" ? ` ${t("canvas.scriptNode.schemeTemplateInherited")}` : ""}
                </div>
            ) : null}
            <input
                data-canvas-text-input
                className="shrink-0 rounded-xl border px-2 py-1.5 text-[1em] outline-none"
                style={{ borderColor: theme.node.stroke, background: theme.node.fill, color: theme.node.text }}
                value={promptDraft}
                onChange={(event) => setPromptDraft(event.target.value)}
                onBlur={() => {
                    if (promptDraft !== extraPrompt) patchMetadata({ scriptPrompt: promptDraft });
                }}
                placeholder={t("canvas.scriptNode.promptPlaceholder")}
            />
            {tryActions}
            {rows.length ? (
                <button type="button" className="shrink-0 self-start rounded-full border px-2.5 py-1 text-[0.923em]" style={{ borderColor: theme.node.stroke }} onClick={() => setView("table")}>
                    <Table2 className="mr-1 inline size-3" />
                    {t("canvas.scriptNode.viewTable")}
                </button>
            ) : null}
        </div>
    );

    // 全屏时表体放宽 + 字号上调：经典预设 16 列约 2.6k px，节点里只能横向滚着看。
    const tableStyle = fullscreen
        ? { width: "100%", minWidth: tableWidth, tableLayout: "fixed" as const, fontSize: `${HEADER_FONT_SCALE}em`, color: theme.node.text }
        : { width: tableWidth, tableLayout: "fixed" as const, fontSize: "1em", color: theme.node.text };

    // 「视频分段」：铺链路时把连续镜头合并进同一个视频节点（多个分镜提示词 → 一条视频提示词）。
    // 「按每段时长」要有目标时长才能凑，选「不限制」时置灰。
    // 顺便把「按当前设置会切成几段、每段多长」算出来直接显示 —— 这是「选了之后到底有没有生效」
    // 唯一看得见的证据（表格里没有任何字段会因为选 5 / 10 秒而变化）。
    //
    // 单镜模式也要显示（「每镜 5 秒以内 · 共 20 段」/「每镜 10 秒 · 共 20 段」）：以前这里只在
    // 「按每段时长」时才算，于是选了档位 + 单镜的用户屏幕上什么都没变，看起来就像设置没生效。
    const segmentPreview = useMemo(() => {
        if (!rows.length) return "";
        const groups = groupStoryScriptRows(rows, mergeMode, segmentSeconds, manualMergeGroups);
        // 手动合并了镜头时，**真实段数**才是用户关心的（「我勾的这几镜到底合成一条了吗」）。
        // 这时候档位说明只是兜底，所以文案换成「手动合并 N 组 · 共 M 段」。
        if (manualMergeGroups.length) {
            return t("canvas.scriptNode.segmentPreviewManual", { groups: manualMergeGroups.length, count: groups.length });
        }
        if (segmentSeconds === "none") return "";
        if (mergeMode === "shot") {
            // 5 秒是「上限」（默认档），10 / 15 是「锁定」，两种文案不能混。
            const capped = Number(segmentSeconds) < 10;
            return t(capped ? "canvas.scriptNode.segmentPreviewShotCap" : "canvas.scriptNode.segmentPreviewShot", {
                seconds: segmentSeconds,
                count: rows.length,
            });
        }
        if (!groups.length) return "";
        if (mergeMode === "duration") {
            return t("canvas.scriptNode.segmentPreview", {
                seconds: segmentSeconds,
                count: groups.length,
                lengths: groups.map((group) => storyScriptGroupDuration(group)).join(" / "),
            });
        }
        // 「每 N 镜」：段长不再是「每镜时长」，而是「N × 每镜秒数」。按「每 15 秒 4 镜」的拆镜节律，
        // 4 镜那档就是 15 秒；用户把「每镜时长」留在 5 秒（单镜上限的默认值）时会被节律抬上来，
        // 所以这里必须显示**实际生效**的秒数，否则「选 5 秒却按 15 秒出片」又是一次报障。
        return t(mergeSegmentAdjusted ? "canvas.scriptNode.segmentPreviewMergeAdjusted" : "canvas.scriptNode.segmentPreviewMerge", {
            shots: mergeMode,
            count: groups.length,
            seconds: mergeSegmentTarget,
        });
    }, [manualMergeGroups, mergeMode, mergeSegmentAdjusted, mergeSegmentTarget, rows, segmentSeconds, t]);
    const mergeSelector = (
        <div className="flex flex-wrap items-center gap-1.5" style={{ color: theme.node.text }}>
            <span className="opacity-60">{t("canvas.scriptNode.mergeLabel")}</span>
            {STORY_SCRIPT_MERGE_MODES.map((id) => {
                const active = id === mergeMode;
                const disabled = id === "duration" && segmentSeconds === "none";
                return (
                    <button
                        key={id}
                        type="button"
                        className="inline-flex h-6 items-center rounded-full border px-2 transition disabled:opacity-35"
                        style={{
                            borderColor: active ? theme.toolbar.activeText : theme.node.stroke,
                            background: active ? theme.toolbar.activeText : withAlpha(theme.toolbar.panel, 0.67),
                            color: active ? theme.node.panel : theme.node.text,
                            opacity: disabled ? 0.4 : active ? 1 : 0.7,
                        }}
                        disabled={disabled}
                        onMouseDown={(event) => event.stopPropagation()}
                        onPointerDown={(event) => event.stopPropagation()}
                        onClick={(event) => {
                            event.stopPropagation();
                            if (disabled) return;
                            patchMetadata({ scriptMergeMode: id });
                        }}
                        title={disabled ? t("canvas.scriptNode.mergeDurationDisabled") : t("canvas.scriptNode.mergeHint")}
                    >
                        {t(`canvas.scriptNode.merge_${id}`)}
                    </button>
                );
            })}
            {segmentPreview ? (
                <span
                    className="whitespace-nowrap rounded border px-1.5"
                    style={{ borderColor: theme.toolbar.activeText, color: theme.toolbar.activeText }}
                    title={
                        manualMergeGroups.length
                            ? t("canvas.scriptNode.segmentPreviewManualHint")
                            : mergeMode === "shot"
                              ? t(Number(segmentSeconds) < 10 ? "canvas.scriptNode.segmentPreviewShotCapHint" : "canvas.scriptNode.segmentPreviewShotHint", { seconds: segmentSeconds })
                              : mergeMode === "duration"
                                ? t("canvas.scriptNode.segmentPreviewHint")
                                : t(mergeSegmentAdjusted ? "canvas.scriptNode.segmentPreviewMergeAdjustedHint" : "canvas.scriptNode.segmentPreviewMergeHint", {
                                      shots: mergeMode,
                                      seconds: mergeSegmentTarget,
                                      perShot: mergePerShotLabel,
                                      density: STORY_SCRIPT_SEGMENT_TARGET_SECONDS,
                                      perDensity: STORY_SCRIPT_SHOTS_PER_15S,
                                  })
                    }
                >
                    {segmentPreview}
                </span>
            ) : null}
            {/*
             * 「解除合并组」按钮与「合并为一镜」成对，位置见下面的 `mergeManualActions`
             * （用户 2026-11-09 第 03 条要求把它们放到「生图比例」左边）。
             */}
        </div>
    );

    /**
     * 「解除合并组」—— 2026-11-11 用户要求**删掉「合并为一镜」按钮**（连带「取消合并」态），
     * 这里就只剩清理入口。
     *
     * 为什么清理入口不能一起删：`metadata.scriptMergeGroups` 仍然被铺链路读取（手动组优先于
     * 「视频分段」档位），表里的「合并」徽标也照旧显示。入口一删，用户看到几行被合并了却
     * **没有任何办法退回按档位切**，只能去改配置 —— 所以整表清空这颗必须留着。
     *
     * 没有合并组时返回 `null`：右下角那一行只剩「生图比例」，不留一颗永远灰的按钮。
     */
    const mergeManualActions = manualMergeGroups.length ? (
        <div className="flex items-center gap-1.5">
            <button
                type="button"
                className="inline-flex h-7 items-center gap-1 rounded-full border px-2.5 transition hover:opacity-100"
                style={{ borderColor: theme.node.stroke, opacity: 0.85 }}
                onMouseDown={(event) => event.stopPropagation()}
                onPointerDown={(event) => event.stopPropagation()}
                onClick={(event) => {
                    event.stopPropagation();
                    patchMetadata({ scriptMergeGroups: [] });
                }}
                title={t("canvas.scriptNode.mergeManualClearHint")}
            >
                <X className="size-3.5" />
                {t("canvas.scriptNode.mergeManualClear", { count: manualMergeGroups.length })}
            </button>
        </div>
    ) : null;

    /**
     * 「声音」列的一格：这一镜已链接的音频（文件名 + 试听 + 解绑）+ 「+」。
     *
     * 与「按镜按资产」图位同一套交互口径（`×` 解绑、`+` 开弹窗），区别只是内容是音频：
     * 胶囊左边是播放/停止（免得为了确认「这段配音对不对」还要把节点拖出来听），右边是解绑。
     * 播放器整表共用一个（`audioPlayerRef`），点另一条会自动换掉上一条。
     */
    const renderAudioCell = (shotNo: number) => {
        const ids = scriptRowAudioIds(rowAudios, shotNo);
        // 已经不在画布上（被删）的音频不再显示 —— 铺链路也会按 existingNodeIds 滤掉，两处口径一致。
        const visibleIds = ids.filter((id) => !audioCandidates || audioLookup.has(id));
        return (
            <td className="border-b px-2 py-0.5 align-top" style={{ borderColor: theme.node.stroke }}>
                <div className="flex flex-col gap-0.5" onClick={(event) => event.stopPropagation()} onDoubleClick={(event) => event.stopPropagation()}>
                    {visibleIds.map((audioId) => {
                        const meta = audioLookup.get(audioId);
                        const url = meta?.previewUrl || "";
                        const playing = playingAudioId === audioId;
                        return (
                            <span
                                key={audioId}
                                className="group relative flex h-6 w-full min-w-0 items-center gap-1 rounded-md border pl-0.5 pr-1"
                                style={{ borderColor: theme.node.stroke, background: theme.node.fill, color: theme.node.text }}
                                title={meta?.title || audioId}
                            >
                                <button
                                    type="button"
                                    className="inline-flex size-5 shrink-0 items-center justify-center rounded transition hover:opacity-100"
                                    style={{ opacity: url ? 0.85 : 0.3 }}
                                    disabled={!url}
                                    onMouseDown={(event) => event.stopPropagation()}
                                    onPointerDown={(event) => event.stopPropagation()}
                                    onClick={(event) => {
                                        event.stopPropagation();
                                        toggleAudioPreview(audioId, url);
                                    }}
                                    title={playing ? t("canvas.scriptNode.rowAudioStop") : t("canvas.scriptNode.rowAudioPlay")}
                                >
                                    {playing ? <Square className="size-2.5" /> : <Play className="size-2.5" />}
                                </button>
                                <Music2 className="size-3 shrink-0 opacity-60" />
                                <span className="min-w-0 flex-1 truncate text-[0.846em]">{meta?.title || audioId}</span>
                                {onRowAudiosChange ? (
                                    <button
                                        type="button"
                                        className="hidden size-4 shrink-0 items-center justify-center rounded bg-black/50 text-white group-hover:flex"
                                        onMouseDown={(event) => event.stopPropagation()}
                                        onPointerDown={(event) => event.stopPropagation()}
                                        onClick={(event) => {
                                            event.stopPropagation();
                                            onRowAudiosChange(node.id, shotNo, ids.filter((id) => id !== audioId));
                                        }}
                                        title={t("canvas.scriptNode.rowAudioRemove")}
                                    >
                                        <X className="size-2.5" />
                                    </button>
                                ) : null}
                            </span>
                        );
                    })}
                    <button
                        type="button"
                        className="inline-flex h-6 w-full items-center justify-center gap-1 rounded-md border text-[0.846em] transition hover:opacity-100"
                        style={{ borderColor: theme.node.stroke, opacity: 0.8, color: theme.node.text }}
                        onMouseDown={(event) => event.stopPropagation()}
                        onPointerDown={(event) => event.stopPropagation()}
                        onClick={(event) => {
                            event.stopPropagation();
                            setRowAudioTarget({ shotNo, ids });
                        }}
                        // 这一格是**复数**的：文案永远表达「再挂一条」，绝不写「改声音」——
                        // 否则会让人以为点进去是把已有那条换掉，而不是追加。
                        title={visibleIds.length ? t("canvas.scriptNode.rowAudioAddMore", { no: shotNo, count: visibleIds.length }) : t("canvas.scriptNode.rowAudioAdd", { no: shotNo })}
                    >
                        {visibleIds.length ? <Plus className="size-3" /> : <Music2 className="size-3" />}
                        {visibleIds.length ? t("canvas.scriptNode.rowAudioAddMoreShort", { count: visibleIds.length }) : t("canvas.scriptNode.rowAudioAddShort")}
                    </button>
                </div>
            </td>
        );
    };

    /**
     * 铺链路的三个动作按钮 —— **表体右下角与缩放态共用**。
     *
     * 用户 2026-11-12：「在缩小后的界面需要能够展示这些按钮……一键直接生图、一键铺视频链路、
     * 一键铺视频链路并生成」。缩放态原来只剩一句提示，想铺链路得先点开表格；抽成变量让两处引用
     * 同一份实现 —— 否则「视频分段 / 每 3 镜合一视频」改了某一边忘改另一边，就会静默出现
     * 「表里铺 4 镜、缩放态铺 3 镜」这种不一致（`tableDisplayControl` 也是这么抽的）。
     */
    const directAssetButton =
        onDirectGenerateAssets && (directAssetItems.length || imageTaskRun) ? (
            <button
                type="button"
                className="inline-flex h-7 items-center gap-1 rounded-full border px-2.5 font-semibold transition hover:opacity-100"
                style={{
                    borderColor: imageTaskPaused ? "#dc2626" : "#d97706",
                    color: imageTaskPaused ? "#dc2626" : "#b45309",
                    background: imageTaskPaused ? "rgba(220,38,38,0.12)" : "rgba(217,119,6,0.16)",
                }}
                onMouseDown={(event) => event.stopPropagation()}
                onPointerDown={(event) => event.stopPropagation()}
                onClick={(event) => {
                    event.stopPropagation();
                    // 再点一次 = 暂停后续（用户 2026-11-18）；已暂停时点 = 重新开始。
                    if (imageTaskRunning) {
                        onPauseScriptTask?.(node.id, "image");
                        return;
                    }
                    onDirectGenerateAssets(node.id);
                }}
                title={
                    imageTaskRunning
                        ? t("canvas.scriptNode.taskPauseHint")
                        : imageTaskPaused
                          ? imageTaskRun?.message || t("canvas.scriptNode.taskPausedHint")
                          : t("canvas.scriptNode.directAssetHint", { count: directAssetItems.length })
                }
            >
                {imageTaskRunning ? <Loader2 className="size-3.5 animate-spin" /> : imageTaskPaused ? <Pause className="size-3.5" /> : <ImageIcon className="size-3.5" />}
                {imageTaskLabel}
            </button>
        ) : null;

    const buildVideoChainButton = onBuildPipeline ? (
        <button
            type="button"
            className="inline-flex h-7 items-center gap-1 rounded-full border px-2.5 font-semibold transition hover:opacity-100"
            style={{ borderColor: "#22c55e", color: theme.node.fill === "#292524" ? "#4ade80" : "#16a34a", background: "rgba(34,197,94,0.18)" }}
            onMouseDown={(event) => event.stopPropagation()}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => {
                event.stopPropagation();
                onBuildPipeline(node.id, selectedRows.size ? Array.from(selectedRows).sort((a, b) => a - b) : undefined, {
                    videoOnly: true,
                    mergeEvery: shotsPerClipForPipeline,
                });
            }}
            title={
                mergeAllShots
                    ? t("canvas.scriptNode.pipelineVideoChainHintAll")
                    : mergeBySeconds
                      ? t("canvas.scriptNode.pipelineVideoChainHintSeconds", { count: clipSeconds })
                      : t("canvas.scriptNode.pipelineVideoChainHint", { count: shotsPerClipForPipeline })
            }
        >
            <Video className="size-3.5" />
            {t("canvas.scriptNode.pipelineVideoChain")}
        </button>
    ) : null;

    /** 「一键铺故事板分镜图链路」：同视频链路切片，铺完就地转成 9:16 图片节点并加故事板前缀。 */
    const buildStoryboardImagesButton = onBuildPipeline ? (
        <button
            type="button"
            className="inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-[0.923em] font-semibold shadow-sm transition hover:opacity-100 disabled:cursor-not-allowed disabled:opacity-35"
            style={{ borderColor: "#2563eb", color: theme.node.fill === "#292524" ? "#60a5fa" : "#2563eb", background: "rgba(37,99,235,0.22)" }}
            // 没有分镜表时与「一键生表生图」一样不可点（用户 2026-12-20）。
            disabled={!rows.length}
            onMouseDown={(event) => event.stopPropagation()}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => {
                event.stopPropagation();
                if (!rows.length) return;
                onBuildPipeline(node.id, selectedRows.size ? Array.from(selectedRows).sort((a, b) => a - b) : undefined, {
                    videoOnly: true,
                    mergeEvery: shotsPerClipForPipeline,
                    storyboardImages: true,
                });
            }}
            title={
                !rows.length
                    ? t("canvas.scriptNode.pipelineStoryboardImagesNeedRows")
                    : mergeAllShots
                      ? t("canvas.scriptNode.pipelineStoryboardImagesHintAll")
                      : mergeBySeconds
                        ? t("canvas.scriptNode.pipelineStoryboardImagesHintSeconds", { count: clipSeconds })
                        : t("canvas.scriptNode.pipelineStoryboardImagesHint", { count: shotsPerClipForPipeline })
            }
        >
            <ImageIcon className="size-3.5" />
            {t("canvas.scriptNode.pipelineStoryboardImages")}
        </button>
    ) : null;

    /** 标题栏正下方固定一条：故事板按钮在上，成片总时长紧挨它正下方（用户 2026-12-20）。 */
    const storyboardImagesActionStrip =
        !isRunning ? (
            <div
                className="mx-2 mb-1.5 flex shrink-0 flex-col items-end gap-1.5"
                onMouseDown={stopIfInteractive}
                onPointerDown={stopIfInteractive}
            >
                {buildStoryboardImagesButton}
                {totalSecondsSelector}
            </div>
        ) : null;

    const pipelineVideoGenerateButton = onBuildPipeline ? (
        <button
            type="button"
            className="inline-flex h-7 items-center gap-1 rounded-full border px-2.5 transition hover:opacity-100"
            style={{ borderColor: taskTone(videoTaskRunning, videoTaskPaused), color: videoTaskPaused ? "#dc2626" : theme.node.text, opacity: 0.9 }}
            onMouseDown={(event) => event.stopPropagation()}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => {
                event.stopPropagation();
                // 再点一次 = 暂停后续（用户 2026-11-18）：不再点下一段视频、也不再换模型重试。
                if (videoTaskRunning) {
                    onPauseScriptTask?.(node.id, "video");
                    return;
                }
                onBuildPipeline(node.id, selectedRows.size ? Array.from(selectedRows).sort((a, b) => a - b) : undefined, {
                    videoOnly: true,
                    group: true,
                    autoGenerate: true,
                });
            }}
            title={
                videoTaskRunning
                    ? t("canvas.scriptNode.taskPauseHint")
                    : videoTaskPaused
                      ? videoTaskRun?.message || t("canvas.scriptNode.taskPausedHint")
                      : t("canvas.scriptNode.pipelineVideoGenerateTip", { seconds: SCRIPT_PIPELINE_GENERATE_INTERVAL_MS / 1000 })
            }
        >
            {videoTaskRunning ? <Loader2 className="size-3.5 animate-spin" /> : videoTaskPaused ? <Pause className="size-3.5" /> : <Play className="size-3.5" />}
            {videoTaskLabel}
        </button>
    ) : null;

    /**
     * 显示档按钮（缩放 ↔ 简洁版）。标签写的是**下一个状态**：
     * 收起时显示「简洁版」，简洁版时显示「缩放」。
     *
     * ⚠️ 只定义一次、两处复用：表体操作条里一份，收起提示条里再一份。
     * 收起时表体整块不渲染，如果按钮只长在表体里，用户就再也点不回来了（死锁）。
     */
    const tableDisplayControl = (
        <button
            type="button"
            className="inline-flex h-6 items-center gap-1 rounded-full border px-2 transition"
            style={{
                /**
                 * 🔴 固定绿色（不跟主题走）。
                 *
                 * 用户 2026-12-06：「切换显示模式的按钮给一个绿色，不然经常变位置找不到」。
                 * 这排胶囊会随状态增减（收起时只剩少数几颗、展开后一长排），按钮宽度也跟着换文案变，
                 * 光靠描边灰底永远要靠「读字」才认得出。绿色是这一排里唯一的彩色，位置一变也能一眼扫到。
                 */
                borderColor: "#16a34a",
                background: "#16a34a",
                color: "#ffffff",
                fontWeight: 600,
            }}
            onMouseDown={(event) => event.stopPropagation()}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => {
                event.stopPropagation();
                cycleTableDisplay();
            }}
            title={tableDisplayMode === "collapsed" ? t("canvas.scriptNode.zoomExpandHint") : t("canvas.scriptNode.zoomCollapseHint")}
        >
            {tableDisplayMode === "compact" ? <Minimize2 className="size-3" /> : <AlignJustify className="size-3" />}
            {tableDisplayMode === "collapsed" ? t("canvas.scriptNode.compactColumns") : t("canvas.scriptNode.zoomCollapse")}
        </button>
    );

    /**
     * 「缩放」态：表体整块不渲染，但**操作条一条不少**。
     *
     * 用户要求「表格中内容全部收起不显示，但只是不显示，不影响其正常功能的推进和链接图」，
     * 所以这里**绝不能**顺手把 `rows` 清掉或断连线 —— 铺链路 / 一键视频 / 批量重生成读的都是
     * `metadata`，收起态下照常能跑。
     *
     * 用户 2026-11-12：「在缩小后的界面需要能够展示这些按钮 —— 展示使用的第几套执行方案、
     * 风格模板、对话和生视频模型选择、一键直接生图、一键铺视频链路、一键铺视频链路并生成、
     * 生图比例、每 3 镜合一个视频开关、简洁缩小开关」。原来这里只剩一句提示，改任何一项都得先
     * 把表展开；现在把这些控件按「设置 → 铺链路口径 → 动作」三行排进去，都是**引用同一份 JSX 变量**
     * （`schemeSelector` / `styleTemplatePicker` / `textModelPicker` / `videoModelPicker` /
     * `shotsPerClipSelector` / 三个动作按钮 / `tableDisplayControl`），
     * 所以口径与表体、输入视图完全一致，不会出现「两边选项不同 / 缩放态还显示旧值」。
     *
     * ⚠️ 同一天稍后又按要求**移除了「生图比例」「每镜时长」**（「这两个去掉，因为我基本都已经约束了」），
     * 所以这里只剩「每 2 / 3 镜合一个视频」这组口径开关；上面那句是当天的原始需求，留作沿革。
     *
     * 高度不写死：自动适配那段按 `提示条.offsetTop + offsetHeight` 算，控件多了节点自己会长高。
     */
    const collapsedPanel = (
        <div
            ref={collapsedStripRef}
            className="mx-2 mb-2 flex shrink-0 flex-col gap-1.5 rounded-xl border px-2.5 py-2 text-[0.923em]"
            style={{ borderColor: theme.node.stroke, background: theme.node.panel, color: theme.node.text }}
        >
            <div className="flex items-center gap-2">
                <AlignJustify className="size-3.5 shrink-0 opacity-60" />
                <span className="min-w-0 flex-1 truncate opacity-70">
                    {t("canvas.scriptNode.tableCollapsedNotice", { count: rows.length })}
                </span>
                {autoFetchAssetsControl}
                {tableDisplayControl}
            </div>

            {/* 「用哪套提示词」比「出什么画幅」更上位，排第一行（与输入视图同序）。
                画幅 / 风格 / 对话模型 / 视频模型只留标题栏一份，收起条不再重复（用户 2026-12-09）。 */}
            {schemeSelector}

            {/* 铺链路口径（每 N 镜合一视频）+ 批量动作 —— 同一行、整体贴右。 */}
            <div className="flex flex-wrap items-center justify-end gap-x-2 gap-y-1.5">
                {assetMountControl}
                {scheme04FormatPromptControl}
                {abShotFormatPromptControl}
                {keepBlockingConsistencyControl}
                {includeBlockingPromptControl}
                {omitBlockingCompositionControl}
                {shotsPerClipSelector}
                {/* 「一键铺视频链路并生成」在「一键直接生图」左边（用户 2026-12-18）。 */}
                {pipelineVideoGenerateButton}
                {directAssetButton}
                {buildVideoChainButton}
                {/* 「一键铺故事板分镜图链路」**不在这里**（用户 2026-12-20）：
                    它只长在标题栏正下方那条固定条里，收起态 / 表体不再重复一颗 ——
                    同一个动作在同一个节点上摆三遍，用户分不清哪颗才是真的。 */}
            </div>
        </div>
    );

    const tablePanel = (
        <div className="flex min-h-0 flex-1 flex-col px-2 pb-2">
            {assetToolbar}
            {/* 表体上沿再放一根横向滑条：分镜表又宽又长时，不用先滚到最底下才能左右拖。 */}
            <div
                ref={topScrollRef}
                data-canvas-no-zoom
                role="scrollbar"
                aria-label={t("canvas.scriptNode.tableTopScroll")}
                aria-orientation="horizontal"
                aria-hidden={!topScrollVisible}
                className={`script-scrollbar mb-1 shrink-0 overflow-x-auto overflow-y-hidden ${topScrollVisible ? "" : "hidden"}`}
                style={{ minHeight: 16 }}
                onMouseDown={(event) => event.stopPropagation()}
                onPointerDown={(event) => event.stopPropagation()}
            >
                <div ref={topScrollInnerRef} className="h-px" />
            </div>
            {/* `data-canvas-scroll-managed="self"`：滚动位置由本组件自己记（见上面的 effect），
                让 canvas-node 的通用机制跳过它 —— 那套按 DOM 索引当 key，表体会漂。 */}
            <div
                ref={bodyRef}
                data-canvas-no-zoom
                data-canvas-scroll-managed="self"
                className={`script-scrollbar min-h-0 flex-1 overflow-auto overscroll-contain rounded-xl border ${spacePanning ? "cursor-grabbing select-none" : spacePanArmed ? "cursor-grab" : ""}`}
                style={{ borderColor: theme.node.stroke, background: theme.node.panel }}
                onPointerEnter={() => {
                    spaceHoverRef.current = true;
                    setSpacePanArmed(spaceHeldRef.current);
                }}
                onPointerLeave={() => {
                    spaceHoverRef.current = false;
                    setSpacePanArmed(false);
                }}
                // 按住空格按下 = 开始平移：截住 mousedown + pointerdown 两条传播链
                // （节点拖拽挂在 onMouseDown，画布滚轮/平移看 data-canvas-no-zoom），preventDefault 防止拖黑选中文字。
                onPointerDown={(event) => {
                    if (!spacePanArmed || event.button !== 0) return;
                    const el = bodyRef.current;
                    if (!el) return;
                    event.stopPropagation();
                    event.preventDefault();
                    el.setPointerCapture(event.pointerId);
                    spacePanStateRef.current = { pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, scrollLeft: el.scrollLeft, scrollTop: el.scrollTop };
                    setSpacePanning(true);
                }}
                onMouseDown={(event) => {
                    if (!spacePanArmed || event.button !== 0) return;
                    event.stopPropagation();
                    event.preventDefault();
                }}
                /**
                 * 🔴 表格单元格里的文字按下时**不要启动节点拖拽**（2026-12-07「很多复制不上」）：
                 * 节点拖拽挂在 `onMouseDown`（冒泡），一按下就把节点标记成「待拖动」，
                 * 鼠标一移动节点就跟着走、浏览器选区当场作废 —— 表现就是「在脚本表里选字选不住」。
                 *
                 * 节点选中走的是 `onMouseDownCapture`（在节点根上），这里 stopPropagation 不影响选中；
                 * 拖节点仍有抓手：上方工具条 / 表头 / 面板留白都还在冒泡链上。
                 * 与对话节点 `stopIfInteractive` 同一套做法。
                 */
                onMouseDownCapture={(event) => {
                    const target = event.target;
                    if (!(target instanceof Element)) return;
                    if (!target.closest("[data-canvas-selectable-text]")) return;
                    event.stopPropagation();
                }}
                onPointerMove={(event) => {
                    const pan = spacePanStateRef.current;
                    if (!pan || pan.pointerId !== event.pointerId) return;
                    const el = bodyRef.current;
                    if (!el) return;
                    el.scrollLeft = pan.scrollLeft - (event.clientX - pan.startX);
                    el.scrollTop = pan.scrollTop - (event.clientY - pan.startY);
                }}
                onPointerUp={(event) => {
                    const pan = spacePanStateRef.current;
                    if (!pan || pan.pointerId !== event.pointerId) return;
                    spacePanStateRef.current = null;
                    setSpacePanning(false);
                    bodyRef.current?.releasePointerCapture(event.pointerId);
                }}
                onPointerCancel={() => {
                    spacePanStateRef.current = null;
                    setSpacePanning(false);
                }}
            >
                <table ref={tableRef} className="border-separate border-spacing-0 leading-tight" style={tableStyle}>
                    <colgroup>
                        {showRowSelect ? <col style={{ width: TABLE_SELECT_WIDTH }} /> : null}
                        {displayColumns.map((column) => (
                            <Fragment key={column.key}>
                                <col style={{ width: column.width }} />
                                {/* 「声音」列紧跟在镜号之后：镜号 + 这一镜配什么音，是同一层信息。 */}
                                {showRowAudios && column.key === "shot_no" ? <col style={{ width: TABLE_AUDIO_WIDTH }} /> : null}
                            </Fragment>
                        ))}
                        <col style={{ width: TABLE_ACTION_WIDTH }} />
                    </colgroup>
                    <thead>
                        <tr>
                            {showRowSelect ? (
                                <th className="sticky top-0 z-10 border-b px-1 py-1" style={{ borderColor: theme.node.stroke, background: theme.toolbar.panel }}>
                                    {renderSelectAllButton()}
                                </th>
                            ) : null}
                            {displayColumns.map((column) => {
                                // 自建资产列的表头多一个「×」：删列（连带清掉行文本与图位，先确认）。
                                const extra = extraColumns.find((item) => item.key === column.key);
                                return (
                                    <Fragment key={column.key}>
                                        <th
                                            className={`sticky top-0 z-10 border-b px-2 py-1 text-left font-semibold whitespace-nowrap ${column.numeric ? "text-right" : ""}`}
                                            style={{ borderColor: theme.node.stroke, background: theme.toolbar.panel, color: theme.node.text }}
                                            title={extra ? t("canvas.scriptNode.extraColumnHint", { role: t(`canvas.scriptNode.assetRole_${extra.role}`) }) : undefined}
                                        >
                                            <span className="inline-flex items-center gap-1">
                                                {column.label}
                                                {extra ? (
                                                    <button
                                                        type="button"
                                                        className="inline-flex size-4 items-center justify-center rounded border opacity-60 transition hover:opacity-100"
                                                        style={{ borderColor: theme.node.stroke }}
                                                        onMouseDown={(event) => event.stopPropagation()}
                                                        onPointerDown={(event) => event.stopPropagation()}
                                                        onClick={(event) => {
                                                            event.stopPropagation();
                                                            removeExtraColumn(extra);
                                                        }}
                                                        title={t("canvas.scriptNode.extraColumnRemove")}
                                                    >
                                                        <X className="size-2.5" />
                                                    </button>
                                                ) : null}
                                            </span>
                                        </th>
                                        {showRowAudios && column.key === "shot_no" ? (
                                            <th
                                                className="sticky top-0 z-10 border-b px-2 py-1 text-left font-semibold whitespace-nowrap"
                                                style={{ borderColor: theme.node.stroke, background: theme.toolbar.panel, color: theme.node.text }}
                                                title={t("canvas.scriptNode.rowAudioColumnHint")}
                                            >
                                                <span className="inline-flex items-center gap-1">
                                                    <Music2 className="size-3" />
                                                    {t("canvas.scriptNode.rowAudioColumn")}
                                                </span>
                                            </th>
                                        ) : null}
                                    </Fragment>
                                );
                            })}
                            <th className="sticky right-0 top-0 z-30 border-b border-l px-2 py-1 text-left font-semibold whitespace-nowrap" style={{ borderColor: theme.node.stroke, background: theme.toolbar.panel, color: theme.node.text }}>
                                <span className="inline-flex items-center gap-1">
                                    {/*
                                     * 表尾「全选」：整表 4.2k px 宽，勾完一镜后已经横向拖到最右边了，
                                     * 再拖回最左边点全选非常难够到 —— 这一列本来就是吸附的，就地再放一个。
                                     */}
                                    {showRowSelect ? renderSelectAllButton() : null}
                                    {t("canvas.scriptNode.columnActions")}
                                </span>
                            </th>
                        </tr>
                    </thead>
                    <tbody>
                        {rows.map((row, rowIndex) => (
                            <tr
                                key={`${row.shot_no}-${rowIndex}`}
                                className="align-top"
                                /* 手动合并组整行打一层极淡底色：一眼看出「这几镜会合成一个视频节点」。 */
                                style={mergeGroupOfRow.has(rowIndex) ? { background: `${theme.toolbar.activeBg}12` } : undefined}
                            >
                                {showRowSelect ? (
                                    <td className="border-b px-1 py-1.5" style={{ borderColor: theme.node.stroke }}>
                                        {renderRowSelectButton(rowIndex)}
                                    </td>
                                ) : null}
                                {displayColumns.map((column) => {
                                    const value = String(row[column.key] ?? "");
                                    // 「按镜按资产」图位：挂在资产列（角色1 / 角色2 / 场景 / 道具 / 人物站位 **+ 自建资产列**）上。
                                    // 这一格的图**只属于这一镜的这一列**，铺链路时也只连到这一镜的图片 / 视频节点。
                                    const cellShotNo = row.shot_no || rowIndex + 1;
                                    // 这一格**自己**挂的图：精准指定，只属于这一镜的这一列。
                                    const cellIds = scriptCellAssetIds(cellAssets, cellShotNo, column.key, extraColumns);
                                    const showCellSlot = showCellAssets && isScriptAssetColumn(column.key, extraColumns);
                                    // 资产锁定：这一格的**资产名**（「张三」「客厅」）一旦被锁到某张图上，
                                    // 表里**别的镜**再出现同一个名字就直接显示同一张图 —— 也就是「同样的资产名
                                    // 只链接一次，就落到所有小格子里」。口径与铺链路的 `scriptShotPreciseAssetRefs`
                                    // 完全一致：**格子图优先、名字锁兜底**（格子自己挂了图就听格子的）。
                                    // 一格多角色（「苏晚、阿杰、小雨」）时逐人取锁再并起来，与铺链路的
                                    // `scriptShotPreciseAssetRefs` 同口径 —— 否则群里只挂到第一个人的图。
                                    const cellLockIds = scriptCellNameLockIds(nameLocks, column.key, row[column.key], extraColumns);
                                    // 角色列 / 道具列 / **场景列**一格可以写好多个（「苏晚、阿杰、小雨」/
                                    // 「宁宁的智能手机、佳佳的智能手机」/「电竞房,办公室」）：拆开逐个上锁 / 逐个解锁，
                                    // 不能把整串当成一个资产名（那样锁出来的是叫「宁宁的智能手机、佳佳的智能手机」的假资产，
                                    // 永远命中不了任何一格）。场景 2026-11-17 起也拆 —— 见 `isMultiNameAssetRole`。
                                    const cellNameList =
                                        showCellSlot && isMultiNameAssetColumn(column.key, extraColumns)
                                            ? splitScriptAssetNames(row[column.key])
                                            : [scriptNameLockName(row[column.key])].filter(Boolean);
                                    const cellName = cellNameList.join("、") || scriptNameLockName(row[column.key]);
                                    const cellLocked = cellLockIds.length > 0;
                                    const cellFromLock = cellIds.length === 0 && cellLockIds.length > 0;
                                    /**
                                     * 一格多角色（`宁宁、明明、佳佳`）：这一格要显示**每个人自己的图**，
                                     * 不是「格子挂了哪张就只显示哪张」。
                                     *
                                     * 用户 2026-11-08 第 17 条报障：单镜头识别到多个资产时，表里只挂上一张图
                                     * （红笔划的就是「宁宁、明明、佳佳」只剩宁宁那张）→ 后续铺链路也只连一张。
                                     * 所以多名字格取**并集**：格子自己的图 ∪ 各名字锁定的图；单名字格仍是老口径
                                     * （格子自己挂了图就听格子的，锁只作跨镜兜底）。
                                     *
                                     * ⚠️ 并集里的「锁」那一半由 `scriptCellNameLockIds` **截到 N 张**（N = 名字个数）：
                                     * 否则一格 3 个角色会因为历史广播脏数据攒出 5 张（用户 2026-11-09 第 01 条）。
                                     * 格子自己挂的图不截断 —— 用户手动挂几张就显示几张。
                                     */
                                    const multiName = cellNameList.length > 1;
                                    /**
                                     * 名字是空 /「无」→ 不展示挂图（即使用户或旧逻辑在 `scriptCellAssets`
                                     * 里留下了脏 id）。否则会出现「角色列写着无，下面却挂着角色缩略图」。
                                     * 站位等无独立名字、格子正文本身即内容的列：`cellNameList` 会带上正文，不受影响。
                                     */
                                    // 🔴 2027-01-02：格子自己挂的图也按「名字数」收敛（一个资产名只留一张），
                                    // 与 `scriptShotPreciseAssetRefs` / `compactStoryScriptCellAssets` 同口径。
                                    // 否则存量被批量生图攒出的十几张仍照单全收（用户截图「汪姐」11 张）。
                                    const cappedCellIds = cellNameList.length > 1
                                        ? cellIds.slice(0, cellNameList.length)
                                        : cellIds.slice(0, 1);
                                    const cellDisplayIds = !cellNameList.length
                                        ? []
                                        : multiName
                                          ? Array.from(new Set([...cappedCellIds, ...cellLockIds])).slice(0, cellNameList.length)
                                          : cappedCellIds.length
                                            ? cappedCellIds
                                            : cellLockIds;
                                    return (
                                        <Fragment key={column.key}>
                                            <td
                                                data-canvas-selectable-text
                                                className={`cursor-text select-text border-b px-2 py-0.5 ${column.numeric ? "text-right tabular-nums" : ""}`}
                                                style={{ borderColor: theme.node.stroke }}
                                                title={value || t("canvas.scriptNode.noContent")}
                                                onDoubleClick={(event) => {
                                                    event.stopPropagation();
                                                    setEditing({ rowIndex, key: column.key });
                                                }}
                                            >
                                            {value ? (
                                                // 默认**完整显示**（不截断），但超过 6 行后收进格内滚动：行高由这一行
                                                // 最高的格子决定，长提示词一完整展开就会把整行撑到 300px 起，
                                                // 旁边短内容的格子全变成留白（用户反馈的「镜头之间间距太大」）。
                                                // 内容一个字没少：悬停有全文 title，双击仍是完整的编辑弹窗。
                                                <div
                                                    className={`whitespace-pre-wrap break-words ${showFullText ? "thin-scrollbar overflow-y-auto" : "line-clamp-4"}`}
                                                    style={showFullText ? { maxHeight: `${(TABLE_CELL_MAX_LINES * 1.25).toFixed(2)}em` } : undefined}
                                                >
                                                    {value}
                                                </div>
                                            ) : (
                                                // 描述列空着但同名前文已经写过 → 给个「同第 N 镜」的弱提示，
                                                // 免得用户以为是漏生成（数据仍是空，双击编辑也仍是真正的空）。
                                                assetDescriptionHints[`${cellShotNo}:${column.key}`] ? (
                                                    <div className="flex items-center gap-1 opacity-45">
                                                        <CornerDownRight className="size-2.5 shrink-0" />
                                                        <span>{t("canvas.scriptNode.assetDescriptionSameAsShot", { no: assetDescriptionHints[`${cellShotNo}:${column.key}`] })}</span>
                                                    </div>
                                                ) : (
                                                    <div className="opacity-35">{t("canvas.scriptNode.noContent")}</div>
                                                )
                                            )}
                                            {/* 镜号格：这一镜属于某个「手动合并组」时标出组内位置（2/3 = 三镜合一的第二镜）。 */}
                                            {column.key === "shot_no" && mergeGroupOfRow.has(rowIndex) ? (
                                                <div
                                                    className="mt-0.5 inline-flex items-center gap-0.5 rounded border px-1 text-[0.7em] leading-tight"
                                                    style={{ borderColor: theme.toolbar.activeText, color: theme.toolbar.activeText }}
                                                    title={t("canvas.scriptNode.mergeManualRowTag", {
                                                        no: (mergeGroupOfRow.get(rowIndex)?.indexOf(rowIndex) ?? 0) + 1,
                                                        total: mergeGroupOfRow.get(rowIndex)?.length ?? 0,
                                                    })}
                                                >
                                                    <Combine className="size-2.5" />
                                                    {(mergeGroupOfRow.get(rowIndex)?.indexOf(rowIndex) ?? 0) + 1}/{mergeGroupOfRow.get(rowIndex)?.length ?? 0}
                                                </div>
                                            ) : null}
                                            {showCellSlot ? (
                                                <div className="mt-0.5 flex flex-wrap items-center gap-1" onDoubleClick={(event) => event.stopPropagation()}>
                                                    {cellDisplayIds.map((imageId) => {
                                                        const meta = imageLookup.get(imageId);
                                                        // 这张图是不是「名字锁落下来的」：一格多角色时并集里既有本格自己挂的图，
                                                        // 也有各人名字锁带进来的图 —— 逐张算，不能再用整格一个布尔。
                                                        const idFromLock = !cellIds.includes(imageId);
                                                        // 缩略图 56px（原 84px）：行高按用户要求压掉约 1/3，图也一起收一号，
                                                        // 否则资产列会把整行撑到 84px 起。表里仍能看清是谁。
                                                        return (
                                                            <span
                                                                key={imageId}
                                                                className="group relative flex size-14 shrink-0 items-center justify-center overflow-hidden rounded-md border"
                                                                style={{
                                                                    borderColor: idFromLock || cellLocked ? theme.toolbar.activeBg : theme.node.stroke,
                                                                    background: theme.node.fill,
                                                                    color: theme.node.text,
                                                                    // 这个资产名已上锁 → 缩略图描一圈高亮边，一眼看出「已经锁定」。
                                                                    boxShadow: idFromLock || cellLocked ? `0 0 0 1px ${theme.toolbar.activeBg}` : undefined,
                                                                }}
                                                                title={
                                                                    cellFromLock
                                                                        ? t("canvas.scriptNode.cellAssetFromNameLock", { name: cellName })
                                                                        : cellLocked
                                                                          ? t("canvas.scriptNode.nameLockTag", { name: cellName })
                                                                          : meta?.title || imageId
                                                                }
                                                                // 双击资产格里的图 → 看大图。必须 stopPropagation：
                                                                // 这一格的父级双击是「编辑单元格」，图上的双击不该把人踢进编辑态。
                                                                onDoubleClick={(event) => {
                                                                    event.stopPropagation();
                                                                    if (meta?.previewUrl) setPreviewImage({ src: meta.previewUrl, title: meta.title || imageId });
                                                                }}
                                                            >
                                                                {meta?.previewUrl ? <img src={meta.previewUrl} alt={meta.title} className="size-full object-cover" /> : <ImageIcon className="size-6" />}
                                                                {idFromLock ? (
                                                                    // 这张图不是「格子自己链接的」，而是同名的资产锁落下来的 —— 挂个小锁标。
                                                                    <span className="absolute left-0 top-0 flex size-5 items-center justify-center rounded-br-md bg-black/55 text-white">
                                                                        <Lock className="size-3" />
                                                                    </span>
                                                                ) : null}
                                                                {idFromLock ? (
                                                                    // 锁来的图：点 × 是「解开这个资产名的锁」（格子自己没有链接可删）。
                                                                    onNameLockChange ? (
                                                                        <button
                                                                            type="button"
                                                                            className="absolute right-0 top-0 hidden size-6 items-center justify-center rounded-bl-md bg-black/60 text-white group-hover:flex"
                                                                            onMouseDown={(event) => event.stopPropagation()}
                                                                            onPointerDown={(event) => event.stopPropagation()}
                                                                            onClick={(event) => {
                                                                                event.stopPropagation();
                                                                                // 一格多角色：只解「这张图所属的那个人」，别把同格另外两人的锁一起清掉。
                                                                                const owner = cellNameList.find((name) => scriptNameLockIds(nameLocks, name).includes(imageId));
                                                                                onNameLockChange(node.id, owner || cellName, []);
                                                                            }}
                                                                            title={t("canvas.scriptNode.nameLockToggleOff", { name: cellName })}
                                                                        >
                                                                            <X className="size-3" />
                                                                        </button>
                                                                    ) : null
                                                                ) : onCellAssetsChange ? (
                                                                    <button
                                                                        type="button"
                                                                        className="absolute right-0 top-0 hidden size-6 items-center justify-center rounded-bl-md bg-black/60 text-white group-hover:flex"
                                                                        onMouseDown={(event) => event.stopPropagation()}
                                                                        onPointerDown={(event) => event.stopPropagation()}
                                                                        onClick={(event) => {
                                                                            event.stopPropagation();
                                                                            onCellAssetsChange(node.id, cellShotNo, column.key, cellIds.filter((id) => id !== imageId));
                                                                        }}
                                                                        title={t("canvas.scriptNode.cellAssetRemove")}
                                                                    >
                                                                        <X className="size-3" />
                                                                    </button>
                                                                ) : null}
                                                            </span>
                                                        );
                                                    })}
                                                    <button
                                                        type="button"
                                                        className="inline-flex size-6 shrink-0 items-center justify-center rounded-md border transition hover:opacity-100"
                                                        style={{ borderColor: theme.node.stroke, opacity: 0.8 }}
                                                        onMouseDown={(event) => event.stopPropagation()}
                                                        onPointerDown={(event) => event.stopPropagation()}
                                                        onClick={(event) => {
                                                            event.stopPropagation();
                                                            setCellAssetTarget({ shotNo: cellShotNo, columnKey: column.key, label: column.label, ids: cellDisplayIds });
                                                        }}
                                                        title={cellDisplayIds.length ? t("canvas.scriptNode.cellAssetEdit", { label: column.label }) : t("canvas.scriptNode.cellAssetAdd", { label: column.label })}
                                                    >
                                                        <Plus className="size-3" />
                                                    </button>
                                                    {onNameLockChange && cellName ? (
                                                        <button
                                                            type="button"
                                                            className="inline-flex size-6 shrink-0 items-center justify-center rounded-md border transition"
                                                            style={{
                                                                borderColor: cellLocked ? theme.toolbar.activeBg : theme.node.stroke,
                                                                background: cellLocked ? `${theme.toolbar.activeBg}1f` : "transparent",
                                                                color: cellLocked ? theme.toolbar.activeBg : theme.node.text,
                                                                opacity: cellLocked ? 1 : 0.75,
                                                            }}
                                                            onMouseDown={(event) => event.stopPropagation()}
                                                            onPointerDown={(event) => event.stopPropagation()}
                                                            onClick={(event) => {
                                                                event.stopPropagation();
                                                                // 已锁 → 解锁（一格多角色就逐人解）；未锁 → 把这一格当前的图锁成「这个资产名 → 这几张图」。
                                                                const targets = cellNameList.length ? cellNameList : [cellName];
                                                                if (cellLocked) {
                                                                    for (const name of targets) onNameLockChange(node.id, name, []);
                                                                    return;
                                                                }
                                                                if (!cellDisplayIds.length) {
                                                                    message.warning(t("canvas.scriptNode.nameLockNeedImage", { name: cellName }));
                                                                    return;
                                                                }
                                                                // 一格多角色：只锁「还没自己的图」的那几个人（已锁好的人不覆盖），
                                                                // 且只锁本格自己链接的图 —— 否则一群人会被共享成同一张图。
                                                                const pending =
                                                                    cellNameList.length > 1
                                                                        ? cellNameList.filter((name) => scriptNameLockIds(nameLocks, name).length === 0)
                                                                        : targets;
                                                                const lockIds = cellNameList.length > 1 && cellIds.length ? cellIds : cellDisplayIds;
                                                                for (const name of pending.length ? pending : targets) onNameLockChange(node.id, name, lockIds);
                                                            }}
                                                            title={cellLocked ? t("canvas.scriptNode.nameLockToggleOff", { name: cellName }) : t("canvas.scriptNode.nameLockToggleOn", { name: cellName })}
                                                        >
                                                            {cellLocked ? <Lock className="size-3" /> : <Unlock className="size-3" />}
                                                        </button>
                                                    ) : null}
                                                </div>
                                            ) : null}
                                            </td>
                                            {/* 「声音」列紧跟在镜号之后（与 colgroup / thead 同序）。 */}
                                            {showRowAudios && column.key === "shot_no" ? renderAudioCell(cellShotNo) : null}
                                        </Fragment>
                                    );
                                })}
                                {/* 右侧吸附：整表 4.2k px 宽，操作列不吸附就得横向拖到底才够得到。 */}
                                <td className="sticky right-0 z-10 border-b border-l px-1 py-1" style={{ borderColor: theme.node.stroke, background: theme.node.panel }}>
                                    <div className="flex flex-wrap items-center gap-0.5">
                                        {/*
                                         * 表尾勾选：与最左第一列**同一份 `selectedRows`**。
                                         * 分镜表横向 4.2k px，勾第 8 镜时视线和滚动条都在最右边，
                                         * 要回到最左边那格去点非常难够到（用户原话：「比较长，从最开头选不好选」）。
                                         * 这一列是吸附的，所以就地再放一个入口，两处互相同步。
                                         */}
                                        {showRowSelect ? (
                                            <span className="mr-0.5 inline-flex items-center pr-1" style={{ borderRight: `1px solid ${theme.node.stroke}` }}>
                                                {renderRowSelectButton(rowIndex)}
                                            </span>
                                        ) : null}
                                        {/* 复制类动作改成纯图标：带文字的按钮一行只放得下一个，两行复制按钮
                                            就够把每行撑高 50px（用户反馈的「镜头之间间距太大」有一半来自这里）。 */}
                                        {preset.rowActions.map((action) => (
                                            <button
                                                key={action.key}
                                                type="button"
                                                className="inline-flex size-5 items-center justify-center rounded-md border transition hover:opacity-100"
                                                style={{ borderColor: theme.node.stroke, opacity: 0.8 }}
                                                onMouseDown={(event) => event.stopPropagation()}
                                                onPointerDown={(event) => event.stopPropagation()}
                                                onClick={() => copyValue(String(row[action.key] ?? ""))}
                                                title={t(`canvas.scriptNode.${action.labelKey}`)}
                                            >
                                                <Copy className="size-3" />
                                            </button>
                                        ))}
                                        {onInsertPrompt ? (
                                            <button
                                                type="button"
                                                className="inline-flex size-5 items-center justify-center rounded-md border transition hover:opacity-100"
                                                style={{ borderColor: theme.node.stroke, opacity: 0.8 }}
                                                onMouseDown={(event) => event.stopPropagation()}
                                                onPointerDown={(event) => event.stopPropagation()}
                                                onClick={() =>
                                                    onInsertPrompt(
                                                        node.id,
                                                        String(row[preset.insertKey] ?? "") || String(row.visual_description ?? ""),
                                                        `${t("canvas.scriptNode.shotLabel", { no: row.shot_no })} · ${t(`canvas.scriptNode.${preset.rowActions[0].labelKey}`)}`,
                                                    )
                                                }
                                                title={t("canvas.scriptNode.sendToCanvas")}
                                            >
                                                <ArrowUpRight className="size-3" />
                                            </button>
                                        ) : null}
                                        {onBuildShotVideo ? (
                                            <button
                                                type="button"
                                                className="inline-flex size-5 items-center justify-center rounded-md border transition hover:opacity-100"
                                                style={{ borderColor: theme.node.stroke, opacity: 0.8 }}
                                                onMouseDown={(event) => event.stopPropagation()}
                                                onPointerDown={(event) => event.stopPropagation()}
                                                onClick={() => onBuildShotVideo(node.id, rowIndex)}
                                                title={t("canvas.scriptNode.buildShotVideoHint")}
                                            >
                                                <Video className="size-3" />
                                            </button>
                                        ) : null}
                                        {onRegenerateShot ? (
                                            <button
                                                type="button"
                                                className="inline-flex size-5 items-center justify-center rounded-md border transition hover:opacity-100"
                                                style={{ borderColor: theme.node.stroke, opacity: 0.8 }}
                                                onMouseDown={(event) => event.stopPropagation()}
                                                onPointerDown={(event) => event.stopPropagation()}
                                                onClick={() => onRegenerateShot(node.id, rowIndex)}
                                                title={t("canvas.scriptNode.regenShot")}
                                            >
                                                <RotateCcw className="size-3" />
                                            </button>
                                        ) : null}
                                        {/* 加剧情 / 带要求重生成：只改这一镜，可关掉「与上下镜站位一致」。 */}
                                        {onRegenerateRows ? (
                                            <button
                                                type="button"
                                                className="inline-flex size-5 items-center justify-center rounded-md border transition hover:opacity-100"
                                                style={{ borderColor: storyScriptRowNote(rowNotes, row.shot_no || rowIndex + 1) ? theme.toolbar.activeBg : theme.node.stroke, opacity: 0.86 }}
                                                onMouseDown={(event) => event.stopPropagation()}
                                                onPointerDown={(event) => event.stopPropagation()}
                                                onClick={(event) => {
                                                    event.stopPropagation();
                                                    openRowEdit([rowIndex]);
                                                }}
                                                title={
                                                    storyScriptRowNote(rowNotes, row.shot_no || rowIndex + 1)
                                                        ? `${t("canvas.scriptNode.rowEditNote", { note: storyScriptRowNote(rowNotes, row.shot_no || rowIndex + 1) })}`
                                                        : t("canvas.scriptNode.rowEdit")
                                                }
                                            >
                                                <Wand2 className="size-3" />
                                            </button>
                                        ) : null}
                                        {/*
                                         * 单镜补齐资产：**只补这一镜**空着的资产列（不再只靠「整表补齐」）。
                                         *
                                         * 两个刻意的相反做法（上一版是「没缺列就整颗按钮消失」+ 主色描边）：
                                         * ① **常驻显示**：缺列才点亮，资产齐了变成禁用态并提示「没有缺失的资产列」。
                                         *    之前整颗消失，用户只会觉得「按钮一直是灰的 / 坏的」，根本分不清能不能点。
                                         * ② **点亮态用实心**：操作列十几个描边小图标，描边按钮在这张表里读不出「可点」；
                                         *    实心（深底浅字）在两种主题下都是全表最显眼的一颗。
                                         */}
                                        {onFillShotAssets ? (
                                            <button
                                                type="button"
                                                className="inline-flex h-5 items-center gap-0.5 rounded-md border px-1 text-[0.769em] font-medium transition disabled:cursor-not-allowed disabled:opacity-30"
                                                style={
                                                    rowAssetFillTargets[rowIndex]?.length
                                                        ? { borderColor: theme.toolbar.activeText, background: theme.toolbar.activeText, color: theme.node.panel }
                                                        : { borderColor: theme.node.stroke, background: "transparent", color: theme.node.text }
                                                }
                                                disabled={!rowAssetFillTargets[rowIndex]?.length}
                                                onMouseDown={(event) => event.stopPropagation()}
                                                onPointerDown={(event) => event.stopPropagation()}
                                                onClick={(event) => {
                                                    event.stopPropagation();
                                                    if (!rowAssetFillTargets[rowIndex]?.length) return;
                                                    onFillShotAssets(node.id, rowIndex);
                                                }}
                                                title={
                                                    rowAssetFillTargets[rowIndex]?.length
                                                        ? t("canvas.scriptNode.assetFillHint", {
                                                              labels: rowAssetFillTargets[rowIndex].map((target) => target.label).join(" / "),
                                                          })
                                                        : t("canvas.scriptNode.assetFillNothing")
                                                }
                                            >
                                                <Sparkles className="size-3" />
                                                {t("canvas.scriptNode.assetFillShot")}
                                            </button>
                                        ) : null}
                                        {rows.length > 1 ? (
                                            <>
                                                <button
                                                    type="button"
                                                    className="inline-flex size-5 items-center justify-center rounded-md border transition hover:opacity-100 disabled:opacity-30"
                                                    style={{ borderColor: theme.node.stroke, opacity: 0.8 }}
                                                    disabled={rowIndex === 0}
                                                    onMouseDown={(event) => event.stopPropagation()}
                                                    onPointerDown={(event) => event.stopPropagation()}
                                                    onClick={(event) => {
                                                        event.stopPropagation();
                                                        moveRow(rowIndex, -1);
                                                    }}
                                                    title={t("canvas.scriptNode.moveRowUp")}
                                                >
                                                    <ArrowUp className="size-3" />
                                                </button>
                                                <button
                                                    type="button"
                                                    className="inline-flex size-5 items-center justify-center rounded-md border transition hover:opacity-100 disabled:opacity-30"
                                                    style={{ borderColor: theme.node.stroke, opacity: 0.8 }}
                                                    disabled={rowIndex === rows.length - 1}
                                                    onMouseDown={(event) => event.stopPropagation()}
                                                    onPointerDown={(event) => event.stopPropagation()}
                                                    onClick={(event) => {
                                                        event.stopPropagation();
                                                        moveRow(rowIndex, 1);
                                                    }}
                                                    title={t("canvas.scriptNode.moveRowDown")}
                                                >
                                                    <ArrowDown className="size-3" />
                                                </button>
                                            </>
                                        ) : null}
                                        <button
                                            type="button"
                                            className="inline-flex size-5 items-center justify-center rounded-md border transition hover:opacity-100"
                                            style={{ borderColor: theme.node.stroke, opacity: 0.8 }}
                                            onMouseDown={(event) => event.stopPropagation()}
                                            onPointerDown={(event) => event.stopPropagation()}
                                            onClick={() => deleteRow(rowIndex)}
                                            title={t("canvas.scriptNode.deleteRow")}
                                        >
                                            <Trash2 className="size-3" />
                                        </button>
                                    </div>
                                </td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            </div>
            {/*
             * 分镜表操作条。
             *
             * DOM 上仍是表体的兄弟节点（放在最后），但用 `order-first` 排到最前面 => **视觉上就是表格右上角**。
             * 以前这排按钮在表格左下角，翻到表尾才看得见，用户一直找不到「添加资产列 / 整表补齐」；
             * 换位置比新加按钮更管用，所以内容一个字没改，只动了容器。
             */}
            <div className="order-first mb-1 flex shrink-0 flex-wrap items-center justify-end gap-1.5 text-[0.923em]" style={{ color: theme.node.text }}>
                <span className="rounded border px-1.5 opacity-90" style={{ borderColor: theme.node.stroke }}>
                    {t(`canvas.scriptNode.preset_${presetId}`)}
                </span>
                <span className="opacity-55">
                    {scriptTitle ? `${scriptTitle} · ` : ""}
                    {t("canvas.scriptNode.shotCount", { count: rows.length })} · {t("canvas.scriptNode.totalDuration", { seconds: totalDuration })}
                </span>
                {/* 执行方案也放到表体操作条：看表时想「换套提示词再重生成」不用切回输入视图。
                    ⚠️「视频分段」在右下角「一键铺链路」下面；「每镜时长」「生图比例」两个选择器
                    已按用户要求移除（2026-11-12）—— 时长按表格里的 `duration` 走，比例在生成弹窗里选。 */}
                {/* 成片总时长已挪到标题栏「一键铺故事板分镜图链路」正下方，表体不再重复一份。 */}
                {schemeSelector}
                {/*
                 * 资产挂载口径（用户 2026-11-19：「每个镜头挂载的资产有点多，很多用不上的也挂上了」）。
                 *
                 * - `strict`（缺省）：每镜只挂**这一镜文字里真的写到**的资产 —— 没有专属列时拿整行文字扫名字，
                 *   不再「整类全挂」；也不做「只有一张候选就兜底挂」；每类还有张数上限（场景 2 / 角色 6 / 道具 3 / 站位 1）。
                 *   生成分镜表时同时挂上「资产精简」提示段，让模型别把群演 / 背景小物 / 备选场景写进资产列。
                 * - `auto`：老口径（信息不足时宁可多挂），给「就是要整类全连」的老表用。
                 * 状态写进 metadata，铺链路 / 单镜铺视频 / 整表生成三处都读它。
                 * ⚠️ 按钮本身在 `assetMountControl` 里（输入视图 / 收起面板也各挂一份），别在这儿再写一遍。
                 * 「转格式04提示词」挂在右下角铺视频链路旁（见下方），不放这里 —— 表体顶栏太挤、用户找铺链路时看不到。
                 */}
                {assetMountControl}
                {/* 手动添加资产列（「宠物」「车辆」…）：自建列的行为与内置资产列一致，铺链路会按分类把图连进图片节点。
                    常驻显示、到上限才禁用 —— 之前到 8 列直接消失，看起来像「这个功能没了 / 加不上」。 */}
                <button
                    type="button"
                    className="inline-flex h-6 items-center gap-1 rounded-full border px-2 font-medium transition disabled:cursor-not-allowed disabled:opacity-30"
                    style={{ borderColor: theme.toolbar.activeText, color: theme.toolbar.activeText, background: `${theme.toolbar.activeText}14` }}
                    disabled={extraColumns.length >= STORY_SCRIPT_MAX_EXTRA_COLUMNS}
                    onMouseDown={(event) => event.stopPropagation()}
                    onPointerDown={(event) => event.stopPropagation()}
                    onClick={(event) => {
                        event.stopPropagation();
                        if (extraColumns.length >= STORY_SCRIPT_MAX_EXTRA_COLUMNS) return;
                        setAddColumnLabel("");
                        setAddColumnRole("scene");
                        setAddColumnOpen(true);
                    }}
                    title={
                        extraColumns.length >= STORY_SCRIPT_MAX_EXTRA_COLUMNS
                            ? t("canvas.scriptNode.extraColumnLimit", { count: STORY_SCRIPT_MAX_EXTRA_COLUMNS })
                            : t("canvas.scriptNode.extraColumnAddHint")
                    }
                >
                    <Plus className="size-3" />
                    {t("canvas.scriptNode.extraColumnAdd")}
                </button>
                {/* 整表补齐资产：还有缺列时才出现（数量就是「还有几镜缺资产」）。 */}
                {onFillAllShotAssets && missingAssetRowCount ? (
                    <button
                        type="button"
                        className="inline-flex h-6 items-center gap-1 rounded-full border px-2 transition hover:opacity-100"
                        style={{ borderColor: theme.node.stroke, opacity: 0.9 }}
                        onMouseDown={(event) => event.stopPropagation()}
                        onPointerDown={(event) => event.stopPropagation()}
                        onClick={(event) => {
                            event.stopPropagation();
                            onFillAllShotAssets(node.id);
                        }}
                        title={t("canvas.scriptNode.assetFillAllHint", { count: missingAssetRowCount })}
                    >
                        <Sparkles className="size-3" />
                        {t("canvas.scriptNode.assetFillAll", { count: missingAssetRowCount })}
                    </button>
                ) : null}
                {/* 显示档（缩放 / 简洁版，同一个按钮切换）：
                    缩放 = 整张表不渲染；简洁版 = 只留镜号、时长、角色、场景、道具、景别、对白和提示词。
                    与旁边「完整显示 / 精简」不是一回事：那个是压单格行数。
                    两档都只影响显示（行数据一个字不删），状态写进 metadata —— 节点被卸载回来仍是用户选的那一档。 */}
                {tableDisplayControl}
                {/* 完整显示 / 精简：默认完整（不用拖滑条就能看全每格内容），太长时再切精简。 */}
                <button
                    type="button"
                    className="inline-flex h-6 items-center gap-1 rounded-full border px-2 transition"
                    style={{
                        borderColor: theme.node.stroke,
                        background: showFullText ? `${theme.toolbar.activeBg}1f` : "transparent",
                        color: showFullText ? theme.toolbar.activeBg : theme.node.text,
                        opacity: showFullText ? 1 : 0.75,
                    }}
                    onMouseDown={(event) => event.stopPropagation()}
                    onPointerDown={(event) => event.stopPropagation()}
                    onClick={(event) => {
                        event.stopPropagation();
                        setShowFullText((current) => !current);
                    }}
                    title={showFullText ? t("canvas.scriptNode.cellFullOnHint") : t("canvas.scriptNode.cellFullOffHint")}
                >
                    {showFullText ? <Minimize2 className="size-3" /> : <Maximize2 className="size-3" />}
                    {showFullText ? t("canvas.scriptNode.cellFull") : t("canvas.scriptNode.cellCompact")}
                </button>
                {/* 批量条：勾了行才出现，避免平时占地方。 */}
                {showRowSelect && selectedRows.size ? (
                    <span className="inline-flex items-center gap-1">
                        <span className="rounded border px-1.5 opacity-90" style={{ borderColor: theme.toolbar.activeBg, color: theme.toolbar.activeBg }}>
                            {t("canvas.scriptNode.selectedCount", { count: selectedRows.size })}
                        </span>
                        {onRegenerateRows ? (
                            <button
                                type="button"
                                className="inline-flex h-6 items-center gap-1 rounded-full border px-2 transition"
                                style={{ borderColor: theme.node.stroke }}
                                onMouseDown={(event) => event.stopPropagation()}
                                onPointerDown={(event) => event.stopPropagation()}
                                onClick={(event) => {
                                    event.stopPropagation();
                                    openRowEdit(Array.from(selectedRows));
                                }}
                                title={t("canvas.scriptNode.regenSelectedHint")}
                            >
                                <Wand2 className="size-3" />
                                {t("canvas.scriptNode.regenSelected")}
                            </button>
                        ) : null}
                        {onBuildShotVideos ? (
                            <button
                                type="button"
                                className="inline-flex h-6 items-center gap-1 rounded-full border px-2 transition"
                                style={{ borderColor: theme.node.stroke }}
                                onMouseDown={(event) => event.stopPropagation()}
                                onPointerDown={(event) => event.stopPropagation()}
                                onClick={(event) => {
                                    event.stopPropagation();
                                    onBuildShotVideos(node.id, Array.from(selectedRows));
                                    setSelectedRows(new Set());
                                }}
                                title={t("canvas.scriptNode.buildSelectedVideosHint")}
                            >
                                <Video className="size-3" />
                                {t("canvas.scriptNode.buildSelectedVideos")}
                            </button>
                        ) : null}
                        {/*
                         * 「合并为一镜 / 取消合并」已经搬到**右下角**（「一键铺链路」下面）：
                         * 用户要求「合并为一镜和解除合并组都需要放在最右边，一键铺链路的下面」——
                         * 筛选/批量动作留在左边这条批量条，铺链路相关的都归到右边那一列。
                         */}
                        <button
                            type="button"
                            className="inline-flex size-6 items-center justify-center rounded-full border transition"
                            style={{ borderColor: theme.node.stroke, opacity: 0.8 }}
                            onMouseDown={(event) => event.stopPropagation()}
                            onPointerDown={(event) => event.stopPropagation()}
                            onClick={(event) => {
                                event.stopPropagation();
                                setSelectedRows(new Set());
                            }}
                            title={t("canvas.scriptNode.selectNone")}
                        >
                            <X className="size-3" />
                        </button>
                    </span>
                ) : null}
                {/*
                 * 右下角这一列：铺链路相关的动作全部挂在「一键铺链路」**下面**（用户 2026-11-06 要求）。
                 * 分镜表横向 4.2k px，滚到表尾时鼠标就在右下角，按钮就地排列不用再跑回左边；
                 * 竖排三行、右对齐，与表格右边缘齐平。
                 *
                 * 行 1：整表重生成
                 * 行 2：一键铺链路（完整版）+ 只铺视频窗口（简洁版）并排，**完整版在左**
                 *       （用户 2026-11-08：「把一键铺链路按钮放在只铺视频窗口按钮的左边」）
                 * 行 3：「视频分段」+「生图比例」（用户 2026-11-07：
                 *       「视频分段和生图比例都放在一键铺链路的下面」—— 这两个决定的就是「铺链路怎么铺」）
                 * 行 4：选择铺链路（勾几镜 → 合成**一个**视频链路）
                 * 行 5：合并为一镜 / 取消合并 + 解除合并组（从左边批量条与「视频分段」旁搬来）
                 */}
                <div className="ml-auto flex flex-col items-end gap-1">
                    <div className="flex items-center gap-1.5">
                        {autoFetchAssetsControl}
                        {onRegenerateAll ? (
                            <button
                                type="button"
                                className="inline-flex h-7 items-center gap-1 rounded-full border px-2.5 transition hover:opacity-100"
                                style={{ borderColor: theme.node.stroke, opacity: 0.85 }}
                                onMouseDown={(event) => event.stopPropagation()}
                                onPointerDown={(event) => event.stopPropagation()}
                                onClick={(event) => {
                                    event.stopPropagation();
                                    modal.confirm({
                                        title: t("canvas.scriptNode.regenAllConfirm"),
                                        okText: t("canvas.scriptNode.regenAll"),
                                        cancelText: t("common.cancel"),
                                        onOk: () => onRegenerateAll(node.id),
                                    });
                                }}
                                title={t("canvas.scriptNode.regenAllHint")}
                            >
                                <RotateCcw className="size-3.5" />
                                {t("canvas.scriptNode.regenAll")}
                            </button>
                        ) : null}
                    </div>
                    {/* 「一键铺链路」+「只铺视频窗口」同一行，**一键铺链路在左**（用户 2026-11-08 要求）。
                        这两个本来就是同一件事的完整版 / 简洁版：完整版每镜铺「文本 → 图片 → 视频」三个节点，
                        简洁版只铺视频节点窗口（提示词 / 时长 / 资产图 / 音频都连好，但按分段算窗口数）。
                        位置放在「视频分段 / 生图比例」**上面**：一是 2026-11-07 那条「分段与比例放在一键铺链路下面」
                        仍然成立，二是这颗本来就是整表级动作，跟上面「重新生成整表」挨着才顺。 */}
                    {onBuildPipeline ? (
                        <div className="flex max-w-full flex-wrap items-center justify-end gap-1.5">
                            {/* 「转格式04 / AB镜 / 保持站位一致 / 人物站位」紧挨铺视频链路入口。 */}
                            {scheme04FormatPromptControl}
                            {abShotFormatPromptControl}
                            {keepBlockingConsistencyControl}
                            {includeBlockingPromptControl}
                            {omitBlockingCompositionControl}
                            <button
                                type="button"
                                className="inline-flex h-7 items-center gap-1 rounded-full px-2.5 font-medium text-white transition"
                                style={{ background: theme.toolbar.activeBg }}
                                onMouseDown={(event) => event.stopPropagation()}
                                onPointerDown={(event) => event.stopPropagation()}
                                onClick={(event) => {
                                    event.stopPropagation();
                                    onBuildPipeline(node.id);
                                }}
                                title={t("canvas.scriptNode.pipelineHint")}
                            >
                                <Wand2 className="size-3.5" />
                                {t("canvas.scriptNode.pipelineBuild")}
                            </button>
                            {/*
                             * 2026-11-11 用户要求删除「只铺视频窗口」这颗按钮（原简洁版入口）。
                             * 能力**没有进垃圾堆**：`onBuildPipeline(..., { videoOnly: true })` 这条路仍在，
                             * 由下面两颗接管 —— 「一键铺视频链路」（videoOnly + 固定 mergeEvery）与
                             * 「一键直接生图」左边的「一键铺视频链路并生成」（videoOnly + group + autoGenerate）。
                             * 也就是说「只铺视频节点窗口」的效果全部保留，只是不再单独摆一颗按钮。
                             */}
                            {/* 「一键铺视频链路」（用户 2026-11-09 第 02 条）：紧跟在「一键铺链路」右边。
                                与「一键铺视频链路并生成」的区别 —— **固定每 N 镜合并成 1 段**、不自动生成
                                （不看「视频分段」档位、也不看手动合并组），铺出来的视频节点自动接进一个
                                「视频合并」节点；不建文本 / 图片节点。
                                「一键铺视频链路并生成」已挪到「一键直接生图」左边（用户 2026-12-18）。 */}
                            {buildVideoChainButton}
                            {/* 「全镜 / 每 [12] 镜 / 每 [45] 秒合一个视频」：三选一互斥，所有铺链路入口都按这档切片；
                                单独新建默认每 12 镜；再点全镜 = 写关闭哨兵 1（交回「视频分段」档位）。
                                镜数 / 秒数手填任意合法值（2~99 镜、5~600 秒），靠 `scriptShotsPerClip` 只存一个数字天然互斥。 */}
                            {renderShotsPerClipChip(SCRIPT_VIDEO_CHAIN_SHOTS_PER_CLIP_ALL)}
                            {renderShotsPerClipCustomInput()}
                            {renderClipSecondsCustomInput()}
                        </div>
                    ) : null}
                    {/* 「视频分段」：紧贴在「一键铺链路」下面（用户 2026-11-07 点名）。
                        它不改节点内容、改的是**这次怎么铺**（几镜合成一段），所以和铺链路按钮放在一起。
                        ⚠️「生图比例」已按用户要求从节点上移除（2026-11-12）：比例在「AI 生成」弹窗里选，
                        铺链路建图片节点时沿用节点上存的那一档（没有就跟随全局）。 */}
                    <div className="flex max-w-full flex-wrap items-center justify-end gap-1.5">{mergeSelector}</div>
                    {/* 「合并为一镜 / 取消合并 + 解除合并组」（用户 2026-11-09 第 03 条）。 */}
                    <div className="flex max-w-full flex-wrap items-center justify-end gap-1.5">{mergeManualActions}</div>
                    {/* 「选择铺链路」：勾几镜 → 只铺这几镜，并把它们合成一个视频链路（一段视频）。
                        勾选态必须**实心高对比**：`activeBg` 是浅米色（浅色主题 #e7e5df、深色主题 #3a3631），
                        拿它当描边 + 12% 填充 + 文字色，在同样浅/同样暗的节点面板上等于没变化，
                        用户看到的就是「勾了镜头它还是灰的」。这里改用 `activeText` 实心（浅色主题深底、
                        深色主题浅底），未勾选才保留灰描边 + 半透明 —— 与上面「紧凑版」那个按钮同一口径。 */}
                    {onBuildPipeline ? (
                        <button
                            type="button"
                            className="inline-flex h-7 items-center gap-1 rounded-full border px-2.5 transition"
                            style={{
                                borderColor: selectedRows.size ? theme.toolbar.activeText : theme.node.stroke,
                                background: selectedRows.size ? theme.toolbar.activeText : "transparent",
                                color: selectedRows.size ? theme.node.panel : theme.node.text,
                                opacity: selectedRows.size ? 1 : 0.55,
                                boxShadow: selectedRows.size ? `0 0 0 3px ${theme.toolbar.activeText}1a` : undefined,
                                cursor: selectedRows.size ? "pointer" : "not-allowed",
                            }}
                            // 不用真 `disabled`：disabled 元素悬停不弹 title，用户看不到「先勾几行」，
                            // 只会看到一个死的灰按钮。改成 aria-disabled + 点击弹提示，语义与可发现性都在。
                            aria-disabled={!selectedRows.size}
                            onMouseDown={(event) => event.stopPropagation()}
                            onPointerDown={(event) => event.stopPropagation()}
                            onClick={(event) => {
                                event.stopPropagation();
                                if (!selectedRows.size) {
                                    message.info(t("canvas.scriptNode.pipelineBuildSelectedNone"));
                                    return;
                                }
                                onBuildPipeline(node.id, Array.from(selectedRows).sort((a, b) => a - b));
                            }}
                            title={selectedRows.size ? t("canvas.scriptNode.pipelineBuildSelectedHint", { count: selectedRows.size }) : t("canvas.scriptNode.pipelineBuildSelectedNone")}
                        >
                            <Sparkles className="size-3.5" />
                            {selectedRows.size
                                ? t("canvas.scriptNode.pipelineBuildSelectedCount", { count: selectedRows.size })
                                : t("canvas.scriptNode.pipelineBuildSelected")}
                        </button>
                    ) : null}
                    {/* 右下角末行：批量生成 → 铺视频链路并生成 → 直接生图。
                        「一键铺视频链路并生成」在「一键直接生图」左边（用户 2026-12-18）。
                        ⚠️「一键铺故事板分镜图链路」**不在这一行**：它只长在标题栏正下方那条固定条里
                        （用户 2026-12-20），这里再摆一颗就成了同一个动作两处入口。 */}
                    {onDirectGenerateAssets || onBuildPipeline || (onBatchGenerateAssets && batchAssetItems.length) ? (
                        <div className="flex flex-wrap items-center justify-end gap-1.5">
                            {/* 「一键批量生成」：把表里的角色 / 场景 / 道具一次铺成右侧整齐的图片网格
                                （可勾选跳过 / 只生一类）。位置在「一键直接生图」左边。 */}
                            {onBatchGenerateAssets && batchAssetItems.length ? (
                                <button
                                    type="button"
                                    className="inline-flex h-7 items-center gap-1 rounded-full border px-2.5 transition hover:opacity-100"
                                    style={{ borderColor: theme.toolbar.activeText, color: theme.toolbar.activeText, background: `${theme.toolbar.activeText}14` }}
                                    onMouseDown={(event) => event.stopPropagation()}
                                    onPointerDown={(event) => event.stopPropagation()}
                                    onClick={(event) => {
                                        event.stopPropagation();
                                        setBatchAssetOpen(true);
                                    }}
                                    title={t("canvas.scriptNode.batchAssetHint")}
                                >
                                    <Sparkles className="size-3.5" />
                                    {t("canvas.scriptNode.batchAssetOpen", { count: batchAssetItems.length })}
                                </button>
                            ) : null}
                            {pipelineVideoGenerateButton}
                            {directAssetButton}
                        </div>
                    ) : null}
                </div>
            </div>
        </div>
    );

    const editingColumn = editing ? columns.find((column) => column.key === editing.key) : undefined;
    const editingValue = editing
        ? collapseEditableScriptCell(editing.key, String(rows[editing.rowIndex]?.[editing.key] ?? ""))
        : "";

    // 直接把文件从系统拖到脚本节点上就能导入素材（省掉「添加资产 → 上传文件 → 选文件」三步）。
    // 只认 OS 拖进来的文件（`dataTransfer.types` 含 "Files"），不会跟节点拖动打架（那是 pointer 事件）。
    // 默认归到「角色」，落进来后用引用条上的胶囊一格格改成场景 / 道具 / 站位图 / 音频。
    const dropZone = onImportAssets
        ? {
              onDragOver: (event: ReactDragEvent<HTMLElement>) => {
                  if (!event.dataTransfer?.types?.includes("Files")) return;
                  event.preventDefault();
                  event.stopPropagation();
                  if (!fileDragging) setFileDragging(true);
              },
              onDragLeave: (event: ReactDragEvent<HTMLElement>) => {
                  if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
                  setFileDragging(false);
              },
              onDrop: (event: ReactDragEvent<HTMLElement>) => {
                  if (!event.dataTransfer?.types?.includes("Files")) return;
                  event.preventDefault();
                  event.stopPropagation();
                  setFileDragging(false);
                  const files = Array.from(event.dataTransfer.files || []).filter(isAssetFile);
                  if (!files.length) return;
                  onImportAssets(node.id, files, "character");
              },
          }
        : {};

    const shell = (
        <div
            ref={shellRef}
            className={`relative flex h-full w-full flex-col overflow-hidden ${fullscreen ? "" : "cursor-move"}`}
            style={{ color: theme.node.text, fontSize: `${baseFontSize}px` }}
            onMouseDown={stopIfInteractive}
            onPointerDown={stopIfInteractive}
            {...dropZone}
        >
            {header}
            {errorBanner}
            {/* 「一键铺故事板分镜图链路」+ 成片总时长：标题栏正下方固定条，生成分镜前后都看得到。 */}
            {storyboardImagesActionStrip}
            {/* 每几镜 / 转格式04 / AB镜：仅输入 / 原文视图；表体自己有一份。 */}
            {!isRunning && !(view === "table" && rows.length) ? preGenerateOptionsStrip : null}
            {/* 收起态（`tableCollapsed`）只换「表体」这一块：表头、错误条、视图切换全都还在，
                所以节点在收起时依然能「生成 / 一键视频 / 切回剧本原文」。 */}
            {isRunning ? runningPanel : view === "table" && rows.length ? (tableCollapsed ? collapsedPanel : tablePanel) : sourcePanel}
            {fileDragging ? (
                <div
                    className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center rounded-xl border-2 border-dashed px-3 text-center text-[0.923em]"
                    style={{ borderColor: theme.toolbar.activeBg, background: `${theme.node.fill}f2`, color: theme.toolbar.activeBg }}
                >
                    {t("canvas.scriptNode.assetDropNode", { role: t("canvas.scriptNode.assetRole_character") })}
                </div>
            ) : null}
        </div>
    );

    const assetDialog = showAssetEntry ? (
        <CanvasScriptAssetDialog
            open={assetDialogOpen}
            theme={theme}
            candidates={assetCandidates || []}
            rows={rows}
            onClose={() => setAssetDialogOpen(false)}
            onLink={(links) => onLinkAssets?.(node.id, links)}
            onImport={(files, role) => onImportAssets?.(node.id, files, role)}
            imageSize={imageSize}
            onImageSizeChange={(size) => patchMetadata({ scriptImageSize: size || undefined })}
            onGenerate={onGenerateAsset ? (role, prompt, title, styleTemplateId, size) => onGenerateAsset(node.id, role, prompt, title, styleTemplateId, size) : undefined}
        />
    ) : null;

    // 一键批量生成资产图：勾选「哪些不生 / 只生哪一类」，交回上层去建节点 + 编排 + 触发生成。
    const batchAssetDialog = onBatchGenerateAssets ? (
        <CanvasScriptBatchAssetDialog
            open={batchAssetOpen}
            theme={theme}
            items={batchAssetItems}
            imageSize={imageSize}
            onImageSizeChange={(size) => patchMetadata({ scriptImageSize: size || undefined })}
            onCancel={() => setBatchAssetOpen(false)}
            onSubmit={(selected, options) => {
                setBatchAssetOpen(false);
                if (!selected.length) return;
                onBatchGenerateAssets(node.id, selected, options);
            }}
        />
    ) : null;

    // 沿用资产：从画布上别的脚本节点（上一集）把资产图 / 资产名锁 / 自建列搬过来。
    // 真正的搬运在 project.tsx（补连线 + 合并 metadata），这里只负责问清楚「从哪一集、带哪些」。
    const inheritDialog = onInheritAssets ? (
        <CanvasScriptAssetInheritDialog
            open={inheritOpen}
            theme={theme}
            sources={inheritSources || []}
            defaultSourceId={inheritSourceId}
            auto={Boolean(inheritAuto)}
            onCancel={() => setInheritOpen(false)}
            onConfirm={(payload) => {
                setInheritOpen(false);
                onInheritAssets(node.id, payload);
            }}
        />
    ) : null;

    // 逐镜「镜头图」弹窗：只给这一镜关联图片。分类 / 按描述生图都不适用，所以走 rowMode。
    // 三条路的回调都直接交给上层（project.tsx 负责建节点并把 id 写回 metadata.scriptRowAssets）。
    const rowAssetDialog = rowAssetTarget ? (
        <CanvasScriptAssetDialog
            open
            theme={theme}
            candidates={imageCandidates || []}
            rows={rows}
            onClose={() => setRowAssetTarget(null)}
            onLink={() => undefined}
            onImport={() => undefined}
            imageSize={imageSize}
            onImageSizeChange={(size) => patchMetadata({ scriptImageSize: size || undefined })}
            rowMode={{
                no: rowAssetTarget.shotNo,
                selectedIds: rowAssetTarget.ids,
                prompt: preset.buildShotPrompts(
                    rows.find((row) => (row.shot_no || 0) === rowAssetTarget.shotNo) || { shot_no: rowAssetTarget.shotNo, duration: 0 },
                    extraColumns,
                    { directorScheme: schemeId === "director" },
                ).imagePrompt,
                title: t("canvas.scriptNode.pipelineImage", { no: rowAssetTarget.shotNo }),
                onLink: (nodeIds) => onRowAssetsChange?.(node.id, rowAssetTarget.shotNo, nodeIds),
                onImport: (files) => onRowAssetImport?.(node.id, rowAssetTarget.shotNo, files),
                onGenerate: onRowAssetGenerate ? (prompt, title, _model, styleTemplateId, size) => onRowAssetGenerate(node.id, rowAssetTarget.shotNo, prompt, title, styleTemplateId, size) : undefined,
            }}
        />
    ) : null;

    // 「按镜按资产」弹窗：给某一镜的某一个资产列（角色1 / 角色2 / 场景 / 道具 / 人物站位）挂图。
    // 与「镜头图」共用同一个弹窗组件，只是多带了 columnKey / label / candidate —— 生成 tab 的默认
    // 提示词因此收敛到「这一镜这一列」的描述，而不是整表汇总出来的候选。
    const cellAssetDialog = cellAssetTarget ? (
        <CanvasScriptAssetDialog
            open
            theme={theme}
            candidates={imageCandidates || []}
            rows={rows}
            poolAssets={poolAssets}
            onClose={() => setCellAssetTarget(null)}
            onLink={() => undefined}
            onImport={() => undefined}
            imageSize={imageSize}
            onImageSizeChange={(size) => patchMetadata({ scriptImageSize: size || undefined })}
            rowMode={{
                no: cellAssetTarget.shotNo,
                columnKey: cellAssetTarget.columnKey,
                label: cellAssetTarget.label,
                selectedIds: cellAssetTarget.ids,
                candidate: collectScriptCellPromptCandidate(cellAssetTarget.columnKey, rows.find((row) => (row.shot_no || 0) === cellAssetTarget.shotNo) || null, extraColumns, rows),
                title: t("canvas.scriptNode.cellAssetDialogTitle", { no: cellAssetTarget.shotNo, label: cellAssetTarget.label }),
                model: cellModel,
                onModelChange: (model) => onCellModelChange?.(node.id, model),
                onLink: (nodeIds) => onCellAssetsChange?.(node.id, cellAssetTarget.shotNo, cellAssetTarget.columnKey, nodeIds),
                onImport: (files) => onCellAssetImport?.(node.id, cellAssetTarget.shotNo, cellAssetTarget.columnKey, files),
                onGenerate: onCellAssetGenerate
                    ? (prompt, title, model, styleTemplateId, size) => onCellAssetGenerate(node.id, cellAssetTarget.shotNo, cellAssetTarget.columnKey, prompt, title, model, styleTemplateId, size)
                    : undefined,
            }}
        />
    ) : null;

    // 「声音」列弹窗：只给这一镜挂音频（台词配音 / 音效）。候选只列音频节点、上传只收音频文件，
    // 也不显示「AI 生成」tab —— 声音没有「按描述生成」这回事。三条路都写回 metadata.scriptRowAudios。
    const rowAudioDialog = rowAudioTarget ? (
        <CanvasScriptAssetDialog
            open
            theme={theme}
            candidates={audioCandidates || []}
            rows={rows}
            onClose={() => setRowAudioTarget(null)}
            onLink={() => undefined}
            onImport={() => undefined}
            rowMode={{
                no: rowAudioTarget.shotNo,
                selectedIds: rowAudioTarget.ids,
                audio: true,
                onLink: (nodeIds) => onRowAudiosChange?.(node.id, rowAudioTarget.shotNo, nodeIds),
                onImport: (files) => onRowAudioImport?.(node.id, rowAudioTarget.shotNo, files),
            }}
        />
    ) : null;

    // 「加剧情 / 批量重生成」弹窗：一段只作用于这批镜的剧情 / 要求 + 一个「保持站位一致」开关。
    // 用 antd Modal（portal 到 body，不受画布 pointerdown 吞事件影响）；里面只放 textarea 与自绘 chip，
    // 不放 antd Select / Dropdown 这类自带浮层的控件（画布上容易被全局 pointerdown 判成「点外部」）。
    const rowEditIndexes = rowEditTarget || [];
    const rowEditShots = rowEditIndexes.map((index) => rows[index]?.shot_no || index + 1);
    const rowEditDialog = onRegenerateRows ? (
        <Modal
            open={Boolean(rowEditIndexes.length)}
            title={
                rowEditIndexes.length > 1
                    ? t("canvas.scriptNode.rowEditTitleBatch", { count: rowEditIndexes.length, shots: rowEditShots.join("、") })
                    : t("canvas.scriptNode.rowEditTitle", { no: rowEditShots[0] ?? "" })
            }
            okText={t("canvas.scriptNode.rowEditRun")}
            cancelText={t("common.cancel")}
            width={580}
            onOk={submitRowEdit}
            onCancel={() => setRowEditTarget(null)}
        >
            <div className="flex flex-col gap-3 text-[14px]">
                <div className="opacity-70">{t("canvas.scriptNode.rowEditHint")}</div>
                <textarea
                    className="thin-scrollbar min-h-32 w-full resize-y rounded-lg border p-2 leading-relaxed outline-none"
                    style={{ borderColor: theme.node.stroke, background: theme.node.fill, color: theme.node.text }}
                    value={rowPlotDraft}
                    placeholder={t("canvas.scriptNode.rowEditPlaceholder")}
                    onChange={(event) => setRowPlotDraft(event.target.value)}
                />
                {/* 与主工具栏共用 `scriptKeepBlocking`；默认开，关掉允许这一镜重排站位。 */}
                {keepBlockingConsistencyControl}
                {rowEditIndexes.length > 1 ? <div className="text-[12px] opacity-60">{t("canvas.scriptNode.rowEditBatchNote")}</div> : null}
            </div>
        </Modal>
    ) : null;

    // 「添加资产列」弹窗：列名 + 分类。自建列和内置资产列一样，铺链路时按分类把图连进图片节点。
    const addColumnDialog = (
        <Modal
            open={addColumnOpen}
            title={t("canvas.scriptNode.extraColumnTitle")}
            okText={t("canvas.scriptNode.extraColumnAdd")}
            cancelText={t("common.cancel")}
            width={480}
            onOk={submitAddColumn}
            onCancel={() => setAddColumnOpen(false)}
        >
            <div className="flex flex-col gap-3 text-[14px]">
                <div className="opacity-70">{t("canvas.scriptNode.extraColumnHint2")}</div>
                <input
                    className="h-9 w-full rounded-lg border px-2 outline-none"
                    style={{ borderColor: theme.node.stroke, background: theme.node.fill, color: theme.node.text }}
                    value={addColumnLabel}
                    placeholder={t("canvas.scriptNode.extraColumnPlaceholder")}
                    onChange={(event) => setAddColumnLabel(event.target.value)}
                    onKeyDown={(event) => {
                        if (event.key === "Enter") submitAddColumn();
                    }}
                />
                <div className="flex flex-col gap-1.5">
                    <span className="opacity-70">{t("canvas.scriptNode.extraColumnRole")}</span>
                    <div className="flex flex-wrap gap-1.5">
                        {SCRIPT_EXTRA_COLUMN_ROLE_IDS.map((role) => {
                            const active = role === addColumnRole;
                            return (
                                <button
                                    key={role}
                                    type="button"
                                    className="inline-flex h-7 items-center rounded-full border px-2.5 transition"
                                    style={{
                                        borderColor: active ? theme.toolbar.activeBg : theme.node.stroke,
                                        background: active ? `${theme.toolbar.activeBg}1f` : "transparent",
                                        color: active ? theme.toolbar.activeBg : theme.node.text,
                                    }}
                                    onClick={() => setAddColumnRole(role)}
                                    title={t("canvas.scriptNode.extraColumnRoleHint")}
                                >
                                    {t(`canvas.scriptNode.assetRole_${role}`)}
                                </button>
                            );
                        })}
                    </div>
                </div>
            </div>
        </Modal>
    );

    return (
        <>
            {fullscreen
                ? createPortal(
                      // z-[500]：压在画布自绘浮层（最高 z-[120]）之上，又留在 antd Modal（1000）之下，
                      // 所以全屏里照样能弹出「添加资产」。
                      <div className="fixed inset-0 z-[500] flex items-center justify-center p-3" style={{ background: "rgba(0, 0, 0, 0.55)" }}>
                          <div
                              className="flex h-full w-full max-w-[1800px] flex-col overflow-hidden rounded-2xl border shadow-2xl"
                              style={{ borderColor: theme.node.stroke, background: theme.node.panel }}
                          >
                              {shell}
                          </div>
                      </div>,
                      document.body,
                  )
                : shell}

            <CanvasTextEditDialog
                open={Boolean(editing)}
                value={editingValue}
                title={editing ? `${t("canvas.scriptNode.shotLabel", { no: rows[editing.rowIndex]?.shot_no ?? editing.rowIndex + 1 })} · ${editingColumn?.label ?? ""}` : ""}
                fontSize={Math.round(baseFontSize * (fullscreen ? 1.23 : 1.08))}
                onClose={() => setEditing(null)}
                onSave={(value) => {
                    if (editing) updateRow(editing.rowIndex, editing.key, value);
                    setEditing(null);
                }}
            />
            {/* 自定义提示词：三种用途共用这个文本编辑弹窗（textarea + 字号 + 提示词库），保存留空即恢复预设。
                - system：整段替换系统提示词（换生成器）；
                - asset / shot：只加一段任务书专项要求（各管一组列，互不影响）。
                ⚠️ 弹窗里显示的是**此刻真正生效的内容**（跟随词库时就是词库正文），不是 metadata 里的旧快照。 */}
            <CanvasTextEditDialog
                open={customPromptKind !== null}
                value={
                    customPromptKind === "asset"
                        ? scriptPromptValues.asset
                        : customPromptKind === "shot"
                          ? scriptPromptValues.shot
                          : scriptPromptValues.system || getStoryScriptSystemPrompt(presetId)
                }
                title={
                    customPromptKind === "asset"
                        ? t("canvas.scriptNode.assetPromptTitle")
                        : customPromptKind === "shot"
                          ? t("canvas.scriptNode.shotPromptTitle")
                          : t("canvas.scriptNode.customPromptTitle", { preset: t(`canvas.scriptNode.preset_${presetId}`) })
                }
                placeholder={
                    customPromptKind === "asset"
                        ? t("canvas.scriptNode.assetPromptPlaceholder")
                        : customPromptKind === "shot"
                          ? t("canvas.scriptNode.shotPromptPlaceholder")
                          : t("canvas.scriptNode.customPromptPlaceholder", { count: columns.length })
                }
                onClose={() => setCustomPromptKind(null)}
                onSave={(value) => {
                    const kind = customPromptKind;
                    if (!kind) return;
                    const trimmed = value.trim();
                    /**
                     * 「固定」判定（用户 2026-11-08）：
                     *  - 内容与**当前生效值**一致 → 不算自定义（继续跟随词库，一个字都不写进节点）；
                     *    否则用户只是点开看了一眼再保存，就会被悄悄从「跟随词库」变成「固定」。
                     *  - 留空 → 取消固定 = 回到跟随词库（第一套没有词库内容时就是回落到预设内置提示词）。
                     */
                    const pin = Boolean(trimmed) && shouldPinScriptPrompt(trimmed, scriptPromptValues[kind]);
                    patchMetadata({
                        ...(kind === "system" ? { scriptSystemPrompt: trimmed ? value : undefined } : {}),
                        ...(kind === "asset" ? { scriptAssetPrompt: trimmed ? value : undefined } : {}),
                        ...(kind === "shot" ? { scriptShotPrompt: trimmed ? value : undefined } : {}),
                        scriptPromptPins: pin ? { ...(promptPins || {}), [kind]: true } : unpinPrompt(kind),
                    });
                    setCustomPromptKind(null);
                    if (trimmed && !pin) message.success(t("canvas.scriptNode.customPromptFollowLibrary"));
                    else if (trimmed) message.success(t(kind === "system" ? "canvas.scriptNode.customPromptSaved" : "canvas.scriptNode.promptOverrideSaved", { count: trimmed.length }));
                    else message.success(t("canvas.scriptNode.promptOverrideCleared"));
                }}
            />
            {/* 旧的自定义提示词弹窗已合并到上面这一个（按 customPromptKind 分三种）。 */}
            {assetDialog}
            {batchAssetDialog}
            {inheritDialog}
            {rowAssetDialog}
            {cellAssetDialog}
            {rowAudioDialog}
            {rowEditDialog}
            {addColumnDialog}
            {/* 双击缩略图看大图：直接复用画布那套预览（滚轮缩放 / 拖拽平移 / 下载），
                不另做一套「小窗」，免得用户在两个弹窗里操作手感不一致。 */}
            <CanvasImagePreviewModal open={Boolean(previewImage)} src={previewImage?.src} title={previewImage?.title} fileName={previewImage?.title} onClose={() => setPreviewImage(null)} />
        </>
    );
}
