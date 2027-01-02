import { Clapperboard, Combine, FileText, Group, Grid2x2, Highlighter, Image as ImageIcon, MessageSquareText, Music2, ScrollText, Settings2, Tag, Video, Wand2, Workflow } from "lucide-react";

import i18n from "@/i18n";

import { NODE_SPECS } from "@/constant/canvas";
import { storyScriptToTsv } from "@/constant/story-script";
import { registerNodeDefinitions } from "@/lib/canvas/node-registry";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";
import type { CanvasNodeDefinition, CanvasNodeResource } from "@/types/canvas-plugin";

// Extensible metadata for built-in nodes, reusing NODE_SPECS for size and initial metadata.
// Rendering remains in canvas-node's internal renderer, so no Content component is provided.
function builtinResource(node: CanvasNodeData): CanvasNodeResource | null {
    if (node.type === CanvasNodeType.Image && node.metadata?.content) return { kind: "image", url: node.metadata.content };
    if (node.type === CanvasNodeType.Annotate && node.metadata?.content) return { kind: "image", url: node.metadata.content };
    if (node.type === CanvasNodeType.Video && node.metadata?.content) return { kind: "video", url: node.metadata.content };
    if (node.type === CanvasNodeType.Audio && node.metadata?.content) return { kind: "audio", url: node.metadata.content };
    if (node.type === CanvasNodeType.Text && (node.metadata?.content || node.metadata?.prompt)) return { kind: "text", text: node.metadata.content || node.metadata.prompt };
    if (node.type === CanvasNodeType.Chat) {
        const last = [...(node.metadata?.messages || [])].reverse().find((message) => message.role === "assistant" || message.role === "user");
        return last?.text ? { kind: "text", text: last.text } : null;
    }
    if (node.type === CanvasNodeType.Script && node.metadata?.scriptRows?.length) {
        return { kind: "text", text: storyScriptToTsv(node.metadata.scriptRows, node.metadata.scriptTitle) };
    }
    return null;
}

const iconClass = "size-5";

const BUILTIN_DEFINITIONS: CanvasNodeDefinition[] = [
    { type: CanvasNodeType.Text, title: i18n.t("assets.kinds.text"), icon: <FileText className={iconClass} />, minimapColor: undefined, resource: builtinResource },
    { type: CanvasNodeType.Image, title: i18n.t("assets.kinds.image"), icon: <ImageIcon className={iconClass} />, minimapColor: "#10b981", keepAspectRatio: (node: CanvasNodeData) => !node.metadata?.freeResize, resource: builtinResource },
    { type: CanvasNodeType.Annotate, title: i18n.t("canvas.nodeTypes.annotate"), icon: <Highlighter className={iconClass} />, minimapColor: "#f43f5e", keepAspectRatio: () => true, resource: builtinResource, hidePanel: true },
    { type: CanvasNodeType.Marker, title: i18n.t("canvas.nodeTypes.marker"), icon: <Tag className={iconClass} />, minimapColor: "#facc15", hasSourceHandle: false, hasTargetHandle: false, hidePanel: true, transparentBackground: true },
    { type: CanvasNodeType.Video, title: i18n.t("assets.kinds.video"), icon: <Video className={iconClass} />, minimapColor: "#f97316", keepAspectRatio: () => true, resource: builtinResource },
    { type: CanvasNodeType.Audio, title: i18n.t("assets.kinds.audio"), icon: <Music2 className={iconClass} />, minimapColor: "#a855f7", resource: builtinResource },
    { type: CanvasNodeType.Config, title: i18n.t("canvas.configNode.title"), icon: <Settings2 className={iconClass} />, minimapColor: "#60a5fa", hasSourceHandle: false },
    { type: CanvasNodeType.Merge, title: i18n.t("canvas.nodeTypes.merge"), icon: <Grid2x2 className={iconClass} />, minimapColor: "#0ea5e9", hasSourceHandle: false, hidePanel: true },
    { type: CanvasNodeType.Group, title: i18n.t("canvas.node.group"), icon: <Group className={iconClass} />, minimapColor: "#94a3b8" },
    { type: CanvasNodeType.Director, title: i18n.t("canvas.nodeTypes.director"), icon: <Clapperboard className={iconClass} />, hasSourceHandle: false, hasTargetHandle: false, minimapColor: "#14b8a6" },
    { type: CanvasNodeType.Script, title: i18n.t("canvas.nodeTypes.script"), icon: <ScrollText className={iconClass} />, minimapColor: "#f59e0b", resource: builtinResource, hidePanel: true },
    { type: CanvasNodeType.VideoMerge, title: i18n.t("canvas.nodeTypes.videoMerge"), icon: <Combine className={iconClass} />, minimapColor: "#d946ef", hasSourceHandle: false, hidePanel: true },
    { type: CanvasNodeType.Chat, title: i18n.t("canvas.nodeTypes.chat"), icon: <MessageSquareText className={iconClass} />, minimapColor: "#38bdf8", resource: builtinResource, hidePanel: true },
    // 反推视频：只收视频（走左侧 target 连线），产物是它自己建的对话 / 文本 / 脚本节点，
    // 所以不需要 source 手柄 —— 从这里拖出一根线到别处什么也不会发生。
    { type: CanvasNodeType.ReverseVideo, title: i18n.t("canvas.nodeTypes.reverseVideo"), icon: <Wand2 className={iconClass} />, minimapColor: "#a78bfa", hasSourceHandle: false, hidePanel: true },
    // MochiAni 生视频：整个「视频生成窗口」就是一个节点，不再用遮罩弹窗盖住画布。
    // 它只跟本机桥对话（127.0.0.1:17399），产物是它自己建的视频节点，所以不需要 source 手柄。
    { type: CanvasNodeType.Mochiani, title: i18n.t("canvas.nodeTypes.mochiani"), icon: <Clapperboard className={iconClass} />, minimapColor: "#f472b6", hasSourceHandle: false, hidePanel: true },
    // 独立出片工作流：只收参考材料，产物是它自己建的文本 / 图片 / 视频 / 合并节点。
    { type: CanvasNodeType.ProduceWorkflow, title: i18n.t("canvas.nodeTypes.produceWorkflow"), icon: <Workflow className={iconClass} />, minimapColor: "#22d3ee", hasSourceHandle: false, hidePanel: true },
    { type: CanvasNodeType.ProduceWorkflowHappywan, title: i18n.t("canvas.nodeTypes.produceWorkflowHappywan"), icon: <Workflow className={iconClass} />, minimapColor: "#f59e0b", hasSourceHandle: false, hidePanel: true },
    { type: CanvasNodeType.ProduceWorkflowLaoli, title: i18n.t("canvas.nodeTypes.produceWorkflowLaoli"), icon: <Workflow className={iconClass} />, minimapColor: "#e11d48", hasSourceHandle: false, hidePanel: true },
    { type: CanvasNodeType.ProduceWorkflowFull, title: i18n.t("canvas.nodeTypes.produceWorkflowFull"), icon: <Workflow className={iconClass} />, minimapColor: "#a78bfa", hasSourceHandle: false, hidePanel: true },
    { type: CanvasNodeType.ProduceWorkflowZhiguai, title: i18n.t("canvas.nodeTypes.produceWorkflowZhiguai"), icon: <Workflow className={iconClass} />, minimapColor: "#84cc16", hasSourceHandle: false, hidePanel: true },
    { type: CanvasNodeType.ProduceWorkflowCaptain, title: i18n.t("canvas.nodeTypes.produceWorkflowCaptain"), icon: <Workflow className={iconClass} />, minimapColor: "#0ea5e9", hasSourceHandle: false, hidePanel: true },
    { type: CanvasNodeType.ProduceWorkflowOldx3d, title: i18n.t("canvas.nodeTypes.produceWorkflowOldx3d"), icon: <Workflow className={iconClass} />, minimapColor: "#2dd4bf", hasSourceHandle: false, hidePanel: true },
].map((def) => {
    const spec = NODE_SPECS[def.type];
    return { ...def, title: spec.title, defaultSize: { width: spec.width, height: spec.height }, defaultMetadata: spec.metadata };
});

let registered = false;
export function registerBuiltinNodes() {
    if (registered) return;
    registered = true;
    registerNodeDefinitions(BUILTIN_DEFINITIONS);
}
