import { useCallback, useEffect, useMemo, useState } from "react";
import { Button, Input } from "antd";
import { Clapperboard, Film, Image as ImageIcon, Link2, Pause, ScrollText } from "lucide-react";

import { ModelChannelPicker } from "@/components/canvas/model-channel-picker";
import { CanvasStylePicker } from "@/components/canvas/canvas-style-picker";
import { CanvasProduceWorkflowReviewPanel } from "@/components/canvas/canvas-produce-workflow-review-panel";
import { canvasThemes } from "@/lib/canvas-theme";
import { normalizeProduceScriptSeconds, produceOptimizesScript, type ProduceWorkflowInputs } from "@/lib/canvas/produce-workflow";
import { happywanLayoutSignature, happywanStageLabel, readProduceWorkflowHappywan } from "@/lib/canvas/produce-workflow-happywan";
import type { ProduceWorkflowAction } from "@/lib/canvas/produce-workflow-run";
import { resolveModelForCapability, useConfigStore } from "@/stores/use-config-store";
import { useThemeStore } from "@/stores/use-theme-store";
import type { CanvasNodeData, CanvasNodeMetadata } from "@/types/canvas";

type CanvasProduceWorkflowHappywanNodeContentProps = {
    node: CanvasNodeData;
    inputs: ProduceWorkflowInputs;
    busy?: boolean;
    onConfigChange: (nodeId: string, patch: Partial<CanvasNodeMetadata>) => void;
    onRun: (nodeId: string, action: ProduceWorkflowAction) => void;
    onPause?: (nodeId: string) => void;
};

export function CanvasProduceWorkflowHappywanNodeContent({ node, inputs, busy, onConfigChange, onRun, onPause }: CanvasProduceWorkflowHappywanNodeContentProps) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const globalConfig = useConfigStore((store) => store.config);
    const openConfigDialog = useConfigStore((store) => store.openConfigDialog);
    const state = useMemo(() => readProduceWorkflowHappywan(node.metadata), [node.metadata]);
    const textModel = resolveModelForCapability(globalConfig, state.textModel || globalConfig.textModel, "text");
    const imageModel = resolveModelForCapability(globalConfig, state.imageModel || globalConfig.imageModel, "image");
    const videoModel = resolveModelForCapability(globalConfig, state.videoModel || globalConfig.videoModel, "video");
    const [briefDraft, setBriefDraft] = useState(state.brief || "");
    const [scriptSecondsDraft, setScriptSecondsDraft] = useState(state.scriptSeconds ? String(state.scriptSeconds) : "");
    const stage = state.stage || "idle";
    const running = Boolean(busy);
    const softBorder = `1px solid ${theme.node.stroke}`;
    const aspect = state.happywanAspect === "16:9" ? "16:9" : "9:16";
    const segments = state.segments || [];
    const layoutFresh = Boolean(state.videoLayoutKey) && state.videoLayoutKey === happywanLayoutSignature(segments, aspect);
    const optimizeScript = produceOptimizesScript(state);
    const commitScriptSecondsDraft = () => {
        const next = normalizeProduceScriptSeconds(scriptSecondsDraft);
        setScriptSecondsDraft(next ? String(next) : "");
        patchWorkflowConfig({ scriptSeconds: next });
    };
    const chipFill = theme.node.fill === "#292524" ? "#141414" : "#ffffff";
    const chipBase = "inline-flex h-6 items-center rounded-full border px-2 text-[11px] transition";
    const chipStyle = (active: boolean): React.CSSProperties => ({
        borderColor: active ? theme.node.activeStroke : theme.node.stroke,
        background: chipFill,
        color: active ? theme.node.activeStroke : theme.node.text,
        opacity: active ? 1 : 0.72,
    });
    const stopDragOnInteractive = useCallback((event: React.SyntheticEvent) => {
        const target = event.target as HTMLElement | null;
        if (target?.closest?.("textarea,input,button,[contenteditable],.ant-input,.ant-btn")) event.stopPropagation();
    }, []);

    useEffect(() => {
        setBriefDraft(state.brief || "");
    }, [node.id]);

    useEffect(() => {
        setScriptSecondsDraft(state.scriptSeconds ? String(state.scriptSeconds) : "");
    }, [node.id, state.scriptSeconds]);

    const patchWorkflowConfig = (patch: Record<string, unknown>) => {
        onConfigChange(node.id, { produceWorkflowHappywan: { ...readProduceWorkflowHappywan(node.metadata), ...patch } });
    };

    return (
        <div className="flex h-full w-full flex-col gap-2 p-3 text-[13px]" style={{ color: theme.node.text, cursor: "default" }} data-canvas-no-zoom onMouseDown={stopDragOnInteractive} onPointerDown={stopDragOnInteractive}>
            <div className="flex items-center gap-2">
                <Clapperboard size={14} style={{ color: "#f59e0b" }} className="shrink-0" />
                <span className="min-w-0 flex-1 truncate text-xs font-semibold opacity-80">出片工作流-happywan</span>
                <span className="truncate text-[11px] opacity-55">{happywanStageLabel(stage)}</span>
            </div>

            <div className="flex flex-col gap-1.5 rounded-md px-2.5 py-2" style={{ border: softBorder }}>
                {(
                    [
                        ["文本", "text", textModel, "textModel", "#0284c7"],
                        ["生图", "image", imageModel, "imageModel", "#7c3aed"],
                        ["视频", "video", videoModel, "videoModel", "#d97706"],
                    ] as const
                ).map(([label, capability, value, field, color]) => (
                    <div key={field} className="flex items-center gap-2">
                        <span className="w-8 shrink-0 text-[11px] opacity-60">{label}</span>
                        <ModelChannelPicker
                            config={{ ...globalConfig, model: value }}
                            value={value}
                            onChange={(model) => patchWorkflowConfig({ [field]: model })}
                            capability={capability}
                            onMissingConfig={() => openConfigDialog(true)}
                            className="min-w-0 flex-1"
                            buttonClassName="!h-7 !w-full !justify-start !rounded-full !px-2.5 !text-[11px]"
                            placement="bottomLeft"
                            placeholder="选择模型"
                            buttonStyle={{ border: `1px solid ${color}` }}
                        />
                    </div>
                ))}
            </div>

            <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5 rounded-md px-2.5 py-2" style={{ border: softBorder }}>
                <span className="shrink-0 text-[11px] opacity-60">风格</span>
                <CanvasStylePicker
                    value={state.styleTemplateId || undefined}
                    onChange={(styleTemplateId) => patchWorkflowConfig({ styleTemplateId: styleTemplateId || "" })}
                    buttonClassName="!h-7 !max-w-[150px] !shrink-0 !justify-start !rounded-full !px-2.5 !text-[11px]"
                    placement="topLeft"
                />
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <span className="shrink-0 text-[11px] opacity-60">画幅</span>
                    {(["9:16", "16:9"] as const).map((value) => (
                        <button
                            key={value}
                            type="button"
                            className={`${chipBase} shrink-0`}
                            style={chipStyle(aspect === value)}
                            onMouseDown={(event) => event.stopPropagation()}
                            onPointerDown={(event) => event.stopPropagation()}
                            onClick={(event) => {
                                event.stopPropagation();
                                patchWorkflowConfig({ happywanAspect: value, videoLayoutKey: "" });
                            }}
                        >
                            {value === "9:16" ? "9:16 竖屏" : "16:9 横屏"}
                        </button>
                    ))}
                    <span className="text-[11px] opacity-55">{segments.length ? `${segments.length} 段` : "分镜写出后按段铺视频"}</span>
                </div>
            </div>

            <div className="rounded-md px-2.5 py-2" style={{ border: softBorder }}>
                <div className="mb-1 flex items-center gap-1.5 text-[11px] opacity-70">
                    <Link2 size={11} />
                    <span>
                        连线材料 {inputs.texts.length} 文本 · {inputs.images.length} 图 · {inputs.videos.length} 视频 · {inputs.audios.length} 音频
                    </span>
                </div>
                <Input.TextArea
                    value={briefDraft}
                    onChange={(event) => {
                        setBriefDraft(event.target.value);
                        patchWorkflowConfig({ brief: event.target.value });
                    }}
                    placeholder="写下创作需求。可把参考视频、参考图、已有剧本、角色音色连进本节点。剧本和资产仍按原出片工作流来，分镜改用 HappyWan。"
                    autoSize={{ minRows: 3, maxRows: 6 }}
                />
            </div>

            <div className="flex min-h-0 flex-1 flex-col gap-1.5 overflow-y-auto">
                {running ? (
                    <Button size="small" danger icon={<Pause size={12} />} onClick={() => onPause?.(node.id)}>
                        暂停
                    </Button>
                ) : null}
                <div className="flex flex-wrap items-center gap-1">
                    <button
                        type="button"
                        className={chipBase}
                        style={chipStyle(optimizeScript)}
                        aria-pressed={optimizeScript}
                        disabled={running}
                        onMouseDown={(event) => event.stopPropagation()}
                        onPointerDown={(event) => event.stopPropagation()}
                        onClick={(event) => {
                            event.stopPropagation();
                            patchWorkflowConfig({ optimizeScript: !optimizeScript });
                        }}
                        title={optimizeScript ? "已勾选：连入剧本时按原稿梳理不合理处并优化逻辑。只连视频或参考材料时，仍按原来的方式写一集。点一下去掉后，重新出一集。" : "未勾选：按原来的方式重新出一集。点一下可改回优化剧本。"}
                    >
                        {optimizeScript ? "☑" : "☐"} 优化剧本
                    </button>
                    <label
                        className={chipBase}
                        style={chipStyle(Boolean(normalizeProduceScriptSeconds(scriptSecondsDraft)))}
                        title="填写后，重写剧情和优化剧本都按这个总时长处理。这是成片总时长，不是单集时长。不填则用默认时长。超过单集上限时，后面仍按原来的规则拆集。"
                        onMouseDown={(event) => event.stopPropagation()}
                        onPointerDown={(event) => event.stopPropagation()}
                    >
                        总时长
                        <input
                            data-canvas-text-input
                            data-canvas-no-zoom
                            type="number"
                            min={1}
                            max={3600}
                            inputMode="numeric"
                            aria-label="剧本目标总时长，单位秒"
                            placeholder="默认"
                            disabled={running}
                            className="w-10 rounded border-0 bg-transparent p-0 text-center text-[11px] outline-none [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
                            style={{ color: "inherit" }}
                            value={scriptSecondsDraft}
                            onChange={(event) => setScriptSecondsDraft(event.target.value)}
                            onBlur={commitScriptSecondsDraft}
                            onKeyDown={(event) => {
                                if (event.key === "Enter") {
                                    event.preventDefault();
                                    (event.currentTarget as HTMLInputElement).blur();
                                }
                            }}
                            onClick={(event) => event.stopPropagation()}
                        />
                        秒
                    </label>
                </div>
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
                    5 写 HappyWan 分镜
                </Button>
                <Button size="small" icon={<Link2 size={12} />} disabled={running || !segments.length || !state.assetsConfirmed} onClick={() => onRun(node.id, "layoutVideos")}>
                    6 铺视频链路（{segments.length} 段）
                </Button>
                <Button
                    size="small"
                    icon={<Film size={12} />}
                    disabled={running || !state.videoNodeIds?.length || !state.assetsConfirmed || !layoutFresh}
                    title={state.videoNodeIds?.length && !layoutFresh ? "分镜或画幅已变化，请先重新点「铺视频链路」" : undefined}
                    onClick={() => onRun(node.id, "generateVideos")}
                >
                    7 确认生成视频
                </Button>
                <Button size="small" disabled={running || !state.videoNodeIds?.length} onClick={() => onRun(node.id, "merge")}>
                    8 创建视频合并
                </Button>
                {segments.length && state.videoNodeIds?.length ? (
                    <CanvasProduceWorkflowReviewPanel
                        nodeId={node.id}
                        state={state}
                        shots={segments}
                        unit="段"
                        running={running}
                        theme={theme}
                        onPatch={patchWorkflowConfig}
                        onRun={onRun}
                    />
                ) : null}
            </div>

            {state.statusText || state.error ? (
                <div className="text-[11px] leading-relaxed" style={{ color: state.error ? "#f87171" : theme.node.text, opacity: state.error ? 1 : 0.7 }}>
                    {state.error || state.statusText}
                </div>
            ) : null}
        </div>
    );
}