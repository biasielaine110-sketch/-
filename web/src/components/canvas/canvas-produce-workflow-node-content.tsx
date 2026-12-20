import { useCallback, useEffect, useMemo, useState } from "react";
import { Button, Input } from "antd";
import { Clapperboard, Film, Image as ImageIcon, Link2, Pause, ScrollText } from "lucide-react";

import { canvasThemes } from "@/lib/canvas-theme";
import { produceWorkflowStageLabel, readProduceWorkflow, type ProduceWorkflowInputs } from "@/lib/canvas/produce-workflow";
import type { ProduceWorkflowAction } from "@/lib/canvas/produce-workflow-run";
import { useThemeStore } from "@/stores/use-theme-store";
import type { CanvasNodeData, CanvasNodeMetadata } from "@/types/canvas";

type CanvasProduceWorkflowNodeContentProps = {
    node: CanvasNodeData;
    inputs: ProduceWorkflowInputs;
    textModelLabel: string;
    imageModelLabel: string;
    videoModelLabel: string;
    busy?: boolean;
    onConfigChange: (nodeId: string, patch: Partial<CanvasNodeMetadata>) => void;
    onRun: (nodeId: string, action: ProduceWorkflowAction) => void;
    onPause?: (nodeId: string) => void;
};

export function CanvasProduceWorkflowNodeContent({
    node,
    inputs,
    textModelLabel,
    imageModelLabel,
    videoModelLabel,
    busy,
    onConfigChange,
    onRun,
    onPause,
}: CanvasProduceWorkflowNodeContentProps) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const state = useMemo(() => readProduceWorkflow(node.metadata), [node.metadata]);
    const [briefDraft, setBriefDraft] = useState(state.brief || "");
    const stage = state.stage || "idle";
    const running = Boolean(busy);
    const softBorder = `1px solid ${theme.node.stroke}`;
    const stopDragOnInteractive = useCallback((event: React.SyntheticEvent) => {
        const target = event.target as HTMLElement | null;
        if (target?.closest?.("textarea,input,button,[contenteditable],.ant-input,.ant-btn")) event.stopPropagation();
    }, []);

    useEffect(() => {
        setBriefDraft(state.brief || "");
    }, [node.id]);

    const saveBrief = (value: string) => {
        setBriefDraft(value);
        onConfigChange(node.id, { produceWorkflow: { ...readProduceWorkflow(node.metadata), brief: value } });
    };

    return (
        <div
            className="flex h-full w-full flex-col gap-2 p-3 text-[13px]"
            style={{ color: theme.node.text, cursor: "default" }}
            data-canvas-no-zoom
            onMouseDown={stopDragOnInteractive}
            onPointerDown={stopDragOnInteractive}
        >
            <div className="flex items-center gap-2">
                <Clapperboard size={14} style={{ color: "#38bdf8" }} className="shrink-0" />
                <span className="min-w-0 flex-1 truncate text-xs font-semibold opacity-80">出片工作流</span>
                <span className="truncate text-[11px] opacity-55">{produceWorkflowStageLabel(stage)}</span>
            </div>

            <div className="rounded-md px-2.5 py-2 text-[11px] leading-relaxed" style={{ border: softBorder }}>
                <div>文本：{textModelLabel || "未配置"}</div>
                <div>生图：{imageModelLabel || "未配置"}</div>
                <div>视频：{videoModelLabel || "未配置"}</div>
            </div>

            <div className="rounded-md px-2.5 py-2" style={{ border: softBorder }}>
                <div className="mb-1 flex items-center gap-1.5 text-[11px] opacity-70">
                    <Link2 size={11} />
                    <span>
                        连线材料 {inputs.texts.length} 文本 · {inputs.images.length} 图 · {inputs.videos.length} 视频
                    </span>
                </div>
                <Input.TextArea
                    value={briefDraft}
                    onChange={(event) => saveBrief(event.target.value)}
                    placeholder="写下创作需求。可把参考视频、参考图、已有剧本连进本节点。"
                    autoSize={{ minRows: 3, maxRows: 6 }}
                />
            </div>

            <div className="flex min-h-0 flex-1 flex-col gap-1.5 overflow-y-auto">
                {running ? (
                    <Button size="small" danger icon={<Pause size={12} />} onClick={() => onPause?.(node.id)}>
                        暂停
                    </Button>
                ) : null}
                <Button size="small" icon={<ScrollText size={12} />} disabled={running} onClick={() => onRun(node.id, "script")}>
                    1 对话写剧本
                </Button>
                <Button size="small" disabled={running || !state.scriptNodeId} onClick={() => onRun(node.id, "assets")}>
                    2 整理资产提示词
                </Button>
                <Button size="small" icon={<ImageIcon size={12} />} disabled={running || !state.assets?.length} onClick={() => onRun(node.id, "generateAssets")}>
                    3 确认并生成资产图
                </Button>
                <Button size="small" disabled={running || stage !== "assets_ready"} onClick={() => onRun(node.id, "confirmAssets")}>
                    4 资产已确认
                </Button>
                <Button size="small" disabled={running || !state.assetsConfirmed} onClick={() => onRun(node.id, "shots")}>
                    5 写分镜
                </Button>
                <Button size="small" icon={<Film size={12} />} disabled={running || !state.shots?.length || !state.assetsConfirmed} onClick={() => onRun(node.id, "generateVideos")}>
                    6 确认并生成视频
                </Button>
                <Button size="small" disabled={running || !state.videoNodeIds?.length} onClick={() => onRun(node.id, "merge")}>
                    7 创建视频合并
                </Button>
            </div>

            {state.statusText || state.error ? (
                <div className="text-[11px] leading-relaxed" style={{ color: state.error ? "#f87171" : theme.node.text, opacity: state.error ? 1 : 0.7 }}>
                    {state.error || state.statusText}
                </div>
            ) : null}
        </div>
    );
}
