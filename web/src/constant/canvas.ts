import i18n from "@/i18n";
import { CanvasNodeType } from "@/types/canvas";
import type { CanvasNodeMetadata } from "@/types/canvas";
import { getNodeSpec as getRegistryNodeSpec } from "@/lib/canvas/node-registry";
import { DEFAULT_CHAT_SKILL_IDS } from "@/lib/chat-skills";
import { SCRIPT_VIDEO_CHAIN_SHOTS_PER_CLIP_DEFAULT } from "@/constant/story-script";
import { DEFAULT_CANVAS_STYLE_TEMPLATE_ID } from "@/constant/style-templates";

/** Default font size for text nodes on the canvas. */
export const DEFAULT_CANVAS_FONT_SIZE = 16;
/** Default font size for the chat node UI and message body. */
export const DEFAULT_CHAT_FONT_SIZE = 20;

type CanvasNodeSpec = {
    width: number;
    height: number;
    title: string;
    metadata?: CanvasNodeMetadata;
};

export const NODE_DEFAULT_SIZE = {
    [CanvasNodeType.Image]: { width: 340, height: 240, get title() { return i18n.t("canvas.nodeTypes.image"); } },
    [CanvasNodeType.Text]: { width: 340, height: 480, get title() { return i18n.t("canvas.nodeTypes.text"); } },
    [CanvasNodeType.Config]: { width: 340, height: 240, get title() { return i18n.t("canvas.nodeTypes.config"); } },
    [CanvasNodeType.Video]: { width: 420, height: 236, get title() { return i18n.t("canvas.nodeTypes.video"); } },
    [CanvasNodeType.Audio]: { width: 340, height: 120, get title() { return i18n.t("canvas.nodeTypes.audio"); } },
    [CanvasNodeType.Group]: { width: 760, height: 480, get title() { return i18n.t("canvas.nodeTypes.group"); } },
    [CanvasNodeType.Director]: { width: 340, height: 240, get title() { return i18n.t("canvas.nodeTypes.director"); } },
    [CanvasNodeType.Chat]: { width: 840, height: 1387, get title() { return i18n.t("canvas.nodeTypes.chat"); } },
    [CanvasNodeType.Annotate]: { width: 420, height: 320, get title() { return i18n.t("canvas.nodeTypes.annotate"); } },
    [CanvasNodeType.Marker]: { width: 280, height: 120, get title() { return i18n.t("canvas.nodeTypes.marker"); } },
    [CanvasNodeType.Merge]: { width: 480, height: 420, get title() { return i18n.t("canvas.nodeTypes.merge"); } },
    // 宽度 2200 = 分镜表自动适配上限：配置态必须与「生成分镜后」同宽，
    // 否则标题栏 / 方案行按钮会在生成前后因换行位置乱跳（用户 2026-12-09）。
    [CanvasNodeType.Script]: { width: 2200, height: 520, get title() { return i18n.t("canvas.nodeTypes.script"); } },
    [CanvasNodeType.VideoMerge]: { width: 560, height: 600, get title() { return i18n.t("canvas.nodeTypes.videoMerge"); } },
    // 反推视频命令集合内容较多，保持宽 460；高度按用户要求加高 1/2（645→968，2026-12-30），让 01~04 分区更宽松完整露出。
    [CanvasNodeType.ReverseVideo]: { width: 460, height: 968, get title() { return i18n.t("canvas.nodeTypes.reverseVideo"); } },
    [CanvasNodeType.Mochiani]: { width: 560, height: 820, get title() { return i18n.t("canvas.nodeTypes.mochiani"); } },
    [CanvasNodeType.ProduceWorkflow]: { width: 560, height: 1110, get title() { return i18n.t("canvas.nodeTypes.produceWorkflow"); } },
    [CanvasNodeType.ProduceWorkflowHappywan]: { width: 560, height: 1860, get title() { return i18n.t("canvas.nodeTypes.produceWorkflowHappywan"); } },
    [CanvasNodeType.ProduceWorkflowLaoli]: { width: 560, height: 2100, get title() { return i18n.t("canvas.nodeTypes.produceWorkflowLaoli"); } },
    [CanvasNodeType.ProduceWorkflowFull]: { width: 560, height: 1110, get title() { return i18n.t("canvas.nodeTypes.produceWorkflowFull"); } },
    [CanvasNodeType.ProduceWorkflowZhiguai]: { width: 560, height: 1860, get title() { return i18n.t("canvas.nodeTypes.produceWorkflowZhiguai"); } },
    [CanvasNodeType.ProduceWorkflowCaptain]: { width: 560, height: 1380, get title() { return i18n.t("canvas.nodeTypes.produceWorkflowCaptain"); } },
    [CanvasNodeType.ProduceWorkflowOldx3d]: { width: 560, height: 1380, get title() { return i18n.t("canvas.nodeTypes.produceWorkflowOldx3d"); } },
} satisfies Record<CanvasNodeType, { width: number; height: number; title: string }>;

export const NODE_SPECS = {
    [CanvasNodeType.Image]: {
        width: 340, height: 240, get title() { return NODE_DEFAULT_SIZE[CanvasNodeType.Image].title; },
        metadata: { content: "", status: "idle" },
    },
    [CanvasNodeType.Text]: {
        width: 340, height: 480, get title() { return NODE_DEFAULT_SIZE[CanvasNodeType.Text].title; },
        metadata: { content: "", status: "idle", fontSize: DEFAULT_CANVAS_FONT_SIZE },
    },
    [CanvasNodeType.Config]: {
        width: 340, height: 240, get title() { return NODE_DEFAULT_SIZE[CanvasNodeType.Config].title; },
        metadata: { content: "", status: "idle", generationMode: "image" },
    },
    [CanvasNodeType.Video]: {
        width: 420, height: 236, get title() { return NODE_DEFAULT_SIZE[CanvasNodeType.Video].title; },
        metadata: { content: "", status: "idle" },
    },
    [CanvasNodeType.Audio]: {
        width: 340, height: 120, get title() { return NODE_DEFAULT_SIZE[CanvasNodeType.Audio].title; },
        metadata: { content: "", status: "idle" },
    },
    [CanvasNodeType.Group]: {
        width: 760, height: 480, get title() { return NODE_DEFAULT_SIZE[CanvasNodeType.Group].title; },
        metadata: { status: "idle" },
    },
    [CanvasNodeType.Director]: {
        width: 340, height: 240, get title() { return NODE_DEFAULT_SIZE[CanvasNodeType.Director].title; },
        metadata: { status: "idle" },
    },
    [CanvasNodeType.Chat]: {
        width: 840, height: 1387, get title() { return NODE_DEFAULT_SIZE[CanvasNodeType.Chat].title; },
        metadata: { status: "idle", messages: [], fontSize: DEFAULT_CHAT_FONT_SIZE, chatSkillIds: [...DEFAULT_CHAT_SKILL_IDS] },
    },
    [CanvasNodeType.Annotate]: {
        width: 420, height: 320, get title() { return NODE_DEFAULT_SIZE[CanvasNodeType.Annotate].title; },
        metadata: { content: "", status: "idle", annotations: [] },
    },
    [CanvasNodeType.Marker]: {
        width: 280, height: 120, get title() { return NODE_DEFAULT_SIZE[CanvasNodeType.Marker].title; },
        metadata: { content: "", status: "idle", fontSize: 28, fontColor: "#ff4d4f" },
    },
    [CanvasNodeType.Merge]: {
        width: 480, height: 420, get title() { return NODE_DEFAULT_SIZE[CanvasNodeType.Merge].title; },
        metadata: { status: "idle", mergeOrientation: "grid", mergeRows: 2, mergeColumns: 2, mergeAspectRatio: null, mergeSlotIds: [null, null, null, null], mergeOffsets: {} },
    },
    [CanvasNodeType.Script]: {
        width: 2200, height: 520, get title() { return NODE_DEFAULT_SIZE[CanvasNodeType.Script].title; },
        // 单独新建：默认「国产都市」+ 视频模型空（跟随偏好）+ 成片总时长不限制；
        // 反推创建的脚本会在建节点时覆盖风格 / 秒数等项。
        metadata: {
            status: "idle",
            scriptSource: "",
            scriptPrompt: "",
            scriptRows: [],
            styleTemplateId: DEFAULT_CANVAS_STYLE_TEMPLATE_ID,
            scriptShotsPerClip: SCRIPT_VIDEO_CHAIN_SHOTS_PER_CLIP_DEFAULT,
            scriptTotalSecondsUnlimited: true,
        },
    },
    [CanvasNodeType.VideoMerge]: {
        width: 560, height: 600, get title() { return NODE_DEFAULT_SIZE[CanvasNodeType.VideoMerge].title; },
        // 切片列表默认留空 —— 数组不能放在这里共用，否则所有新节点会共享同一个引用。
        metadata: { status: "idle", videoMergeAspect: null },
    },
    [CanvasNodeType.ReverseVideo]: {
        width: 460, height: 968, get title() { return NODE_DEFAULT_SIZE[CanvasNodeType.ReverseVideo].title; },
        metadata: { status: "idle" },
    },
    [CanvasNodeType.Mochiani]: {
        width: 560, height: 820, get title() { return NODE_DEFAULT_SIZE[CanvasNodeType.Mochiani].title; },
        // 表单状态（模型/渠道/参数/任务快照）都写在 metadata 里，刷新或滚出视口不会丢。
        metadata: { status: "idle" },
    },
    [CanvasNodeType.ProduceWorkflow]: {
        width: 560, height: 1380, get title() { return NODE_DEFAULT_SIZE[CanvasNodeType.ProduceWorkflow].title; },
        metadata: { status: "idle", produceWorkflow: { stage: "idle", brief: "" } },
    },
    [CanvasNodeType.ProduceWorkflowHappywan]: {
        width: 560, height: 1860, get title() { return NODE_DEFAULT_SIZE[CanvasNodeType.ProduceWorkflowHappywan].title; },
        metadata: { status: "idle", produceWorkflowHappywan: { stage: "idle", brief: "", happywanAspect: "9:16" } },
    },
    [CanvasNodeType.ProduceWorkflowLaoli]: {
        width: 560, height: 2100, get title() { return NODE_DEFAULT_SIZE[CanvasNodeType.ProduceWorkflowLaoli].title; },
        metadata: { status: "idle", produceWorkflowLaoli: { stage: "idle", brief: "", laoliAspect: "9:16", laoliMarket: "domestic" } },
    },
    [CanvasNodeType.ProduceWorkflowFull]: {
        width: 560, height: 1380, get title() { return NODE_DEFAULT_SIZE[CanvasNodeType.ProduceWorkflowFull].title; },
        metadata: { status: "idle", produceWorkflow: { stage: "idle", brief: "" } },
    },
    [CanvasNodeType.ProduceWorkflowZhiguai]: {
        width: 560, height: 1860, get title() { return NODE_DEFAULT_SIZE[CanvasNodeType.ProduceWorkflowZhiguai].title; },
        metadata: { status: "idle", produceWorkflowZhiguai: { stage: "idle", brief: "", zhiguaiAspect: "16:9" } },
    },
    [CanvasNodeType.ProduceWorkflowCaptain]: {
        width: 560, height: 1380, get title() { return NODE_DEFAULT_SIZE[CanvasNodeType.ProduceWorkflowCaptain].title; },
        metadata: { status: "idle", produceWorkflow: { stage: "idle", brief: "" } },
    },
    [CanvasNodeType.ProduceWorkflowOldx3d]: {
        width: 560, height: 1380, get title() { return NODE_DEFAULT_SIZE[CanvasNodeType.ProduceWorkflowOldx3d].title; },
        metadata: { status: "idle", produceWorkflow: { stage: "idle", brief: "" } },
    },
} satisfies Record<CanvasNodeType, CanvasNodeSpec>;

// Return built-in specs directly and resolve plugin types from the registry.
export function getNodeSpec(type: string) {
    if ((Object.values(CanvasNodeType) as string[]).includes(type)) return NODE_SPECS[type as CanvasNodeType];
    const spec = getRegistryNodeSpec(type);
    return { width: spec.width, height: spec.height, title: spec.title, metadata: spec.metadata };
}
