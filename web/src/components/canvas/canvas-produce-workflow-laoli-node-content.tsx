import { useCallback, useEffect, useMemo, useState } from "react";
import { Button, Input } from "antd";
import { Clapperboard, Film, Image as ImageIcon, Link2, Pause, ScrollText } from "lucide-react";

import { ModelChannelPicker } from "@/components/canvas/model-channel-picker";
import { CanvasStylePicker } from "@/components/canvas/canvas-style-picker";
import { CanvasProduceWorkflowReviewPanel } from "@/components/canvas/canvas-produce-workflow-review-panel";
import { canvasThemes } from "@/lib/canvas-theme";
import {
    groupProduceShotsForVideo,
    normalizeProduceMergeSeconds,
    normalizeProduceMergeShots,
    PRODUCE_MERGE_SECONDS_OPTIONS,
    PRODUCE_MERGE_SHOTS_OPTIONS,
    produceVideoLayoutSignature,
    type ProduceWorkflowInputs,
} from "@/lib/canvas/produce-workflow";
import { laoliLayoutSignature, laoliStageLabel, readProduceWorkflowLaoli, type ProduceWorkflowLaoliAction } from "@/lib/canvas/produce-workflow-laoli";
import { resolveModelForCapability, useConfigStore } from "@/stores/use-config-store";
import { useThemeStore } from "@/stores/use-theme-store";
import type { CanvasNodeData, CanvasNodeMetadata } from "@/types/canvas";

type Props = {
    node: CanvasNodeData;
    inputs: ProduceWorkflowInputs;
    busy?: boolean;
    onConfigChange: (nodeId: string, patch: Partial<CanvasNodeMetadata>) => void;
    onRun: (nodeId: string, action: ProduceWorkflowLaoliAction) => void;
    onPause?: (nodeId: string) => void;
};

export function CanvasProduceWorkflowLaoliNodeContent({ node, inputs, busy, onConfigChange, onRun, onPause }: Props) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const globalConfig = useConfigStore((store) => store.config);
    const openConfigDialog = useConfigStore((store) => store.openConfigDialog);
    const state = useMemo(() => readProduceWorkflowLaoli(node.metadata), [node.metadata]);
    const textModel = resolveModelForCapability(globalConfig, state.textModel || globalConfig.textModel, "text");
    const imageModel = resolveModelForCapability(globalConfig, state.imageModel || globalConfig.imageModel, "image");
    const videoModel = resolveModelForCapability(globalConfig, state.videoModel || globalConfig.videoModel, "video");
    const [briefDraft, setBriefDraft] = useState(state.brief || "");
    const [shotsDraft, setShotsDraft] = useState(String(normalizeProduceMergeShots(state.shotsPerVideo)));
    const stage = state.stage || "idle";
    const running = Boolean(busy);
    const softBorder = `1px solid ${theme.node.stroke}`;
    const aspect = state.laoliAspect === "16:9" || state.laoliAspect === "21:9" ? state.laoliAspect : "9:16";
    const market = state.laoliMarket === "overseas" ? "overseas" : "domestic";
    const intensity = state.laoliIntensity === "R1" || state.laoliIntensity === "R3" ? state.laoliIntensity : "R2";
    const mergeMode = state.videoMergeMode === "seconds" ? "seconds" : "shots";
    const shotsPerVideo = normalizeProduceMergeShots(state.shotsPerVideo);
    const secondsPerVideo = normalizeProduceMergeSeconds(state.secondsPerVideo);
    const shotsPreset = (PRODUCE_MERGE_SHOTS_OPTIONS as readonly number[]).includes(shotsPerVideo);
    const videoGroups = useMemo(() => groupProduceShotsForVideo(state), [state]);
    const canOptimizeScript = inputs.texts.some((item) => item.content.trim()) || Boolean(state.scriptNodeId);
    const layoutFresh = Boolean(state.videoLayoutKey) && state.videoLayoutKey === laoliLayoutSignature(state, produceVideoLayoutSignature(videoGroups));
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
        setShotsDraft(String(normalizeProduceMergeShots(state.shotsPerVideo)));
    }, [node.id, state.shotsPerVideo]);

    const patchWorkflowConfig = (patch: Record<string, unknown>) => {
        onConfigChange(node.id, { produceWorkflowLaoli: { ...readProduceWorkflowLaoli(node.metadata), ...patch } });
    };

    return (
        <div className="flex h-full w-full flex-col gap-2 p-3 text-[13px]" style={{ color: theme.node.text, cursor: "default" }} data-canvas-no-zoom onMouseDown={stopDragOnInteractive} onPointerDown={stopDragOnInteractive}>
            <div className="flex items-center gap-2">
                <Clapperboard size={14} style={{ color: "#e11d48" }} className="shrink-0" />
                <span className="min-w-0 flex-1 truncate text-xs font-semibold opacity-80">出片工作流-漫剧老李</span>
                <span className="truncate text-[11px] opacity-55">{laoliStageLabel(stage)}</span>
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
                <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                    <span className="shrink-0 text-[11px] opacity-60">画幅</span>
                    {(["9:16", "16:9", "21:9"] as const).map((value) => (
                        <button key={value} type="button" className={`${chipBase} shrink-0`} style={chipStyle(aspect === value)} onClick={(event) => { event.stopPropagation(); patchWorkflowConfig({ laoliAspect: value, videoLayoutKey: "" }); }}>
                            {value}
                        </button>
                    ))}
                </div>
            </div>

            <div className="flex flex-wrap items-center gap-1.5 rounded-md px-2.5 py-2" style={{ border: softBorder }}>
                <span className="shrink-0 text-[11px] opacity-60">发行</span>
                <button type="button" className={chipBase} style={chipStyle(market === "domestic")} onClick={(event) => { event.stopPropagation(); patchWorkflowConfig({ laoliMarket: "domestic" }); }}>国内</button>
                <button type="button" className={chipBase} style={chipStyle(market === "overseas")} onClick={(event) => { event.stopPropagation(); patchWorkflowConfig({ laoliMarket: "overseas" }); }}>海外</button>
                <span className="ml-1 shrink-0 text-[11px] opacity-60">动作</span>
                {(["R1", "R2", "R3"] as const).map((value) => (
                    <button key={value} type="button" className={chipBase} style={chipStyle(intensity === value)} onClick={(event) => { event.stopPropagation(); patchWorkflowConfig({ laoliIntensity: value, videoLayoutKey: "" }); }}>
                        {value}
                    </button>
                ))}
            </div>

            <div className="flex flex-col gap-1.5 rounded-md px-2.5 py-2" style={{ border: softBorder }}>
                <div className="flex items-center justify-between text-[11px] opacity-70">
                    <span>视频合镜</span>
                    <span>{state.shots?.length ? `共 ${state.shots.length} 镜 → ${videoGroups.length} 段` : "分镜写出后可调"}</span>
                </div>
                <div className="flex flex-wrap items-center gap-1">
                    <button type="button" className={chipBase} style={chipStyle(mergeMode === "shots")} onClick={(event) => { event.stopPropagation(); patchWorkflowConfig({ videoMergeMode: "shots" }); }}>按镜数</button>
                    {PRODUCE_MERGE_SHOTS_OPTIONS.map((count) => (
                        <button key={count} type="button" className={chipBase} style={chipStyle(mergeMode === "shots" && shotsPerVideo === count)} onClick={(event) => { event.stopPropagation(); patchWorkflowConfig({ videoMergeMode: "shots", shotsPerVideo: count }); }}>
                            {count} 镜合 1
                        </button>
                    ))}
                    <label className={chipBase} style={chipStyle(mergeMode === "shots" && !shotsPreset)} onMouseDown={(event) => event.stopPropagation()}>
                        每
                        <input
                            data-canvas-text-input
                            data-canvas-no-zoom
                            type="number"
                            min={1}
                            max={24}
                            className="w-7 rounded border-0 bg-transparent p-0 text-center text-[11px] outline-none"
                            style={{ color: "inherit" }}
                            value={shotsDraft}
                            onChange={(event) => setShotsDraft(event.target.value)}
                            onBlur={() => {
                                const next = normalizeProduceMergeShots(shotsDraft);
                                setShotsDraft(String(next));
                                patchWorkflowConfig({ videoMergeMode: "shots", shotsPerVideo: next });
                            }}
                            onClick={(event) => event.stopPropagation()}
                        />
                        镜合 1
                    </label>
                </div>
                <div className="flex flex-wrap items-center gap-1">
                    <button type="button" className={chipBase} style={chipStyle(mergeMode === "seconds")} onClick={(event) => { event.stopPropagation(); patchWorkflowConfig({ videoMergeMode: "seconds" }); }}>按秒数</button>
                    {PRODUCE_MERGE_SECONDS_OPTIONS.map((seconds) => (
                        <button key={seconds} type="button" className={chipBase} style={chipStyle(mergeMode === "seconds" && secondsPerVideo === seconds)} onClick={(event) => { event.stopPropagation(); patchWorkflowConfig({ videoMergeMode: "seconds", secondsPerVideo: seconds }); }}>
                            {seconds} 秒一段
                        </button>
                    ))}
                </div>
            </div>

            <div className="rounded-md px-2.5 py-2" style={{ border: softBorder }}>
                <div className="mb-1 flex items-center gap-1.5 text-[11px] opacity-70">
                    <Link2 size={11} />
                    <span>连线材料 {inputs.texts.length} 文本 · {inputs.images.length} 图 · {inputs.videos.length} 视频 · {inputs.audios.length} 音频</span>
                </div>
                <Input.TextArea
                    value={briefDraft}
                    onChange={(event) => {
                        setBriefDraft(event.target.value);
                        patchWorkflowConfig({ brief: event.target.value });
                    }}
                    placeholder="写下创作需求。剧本、资产和分镜走漫剧老李技能。出图出视频仍用上面选的画布模型。已有资产图会留在原节点。"
                    autoSize={{ minRows: 2, maxRows: 5 }}
                />
            </div>

            <div className="flex min-h-0 flex-1 flex-col gap-1.5 overflow-y-auto">
                {running ? (
                    <Button size="small" danger icon={<Pause size={12} />} onClick={() => onPause?.(node.id)}>暂停</Button>
                ) : null}
                <Button size="small" icon={<ScrollText size={12} />} disabled={running} onClick={() => onRun(node.id, "script")}>1 对话写剧本</Button>
                <Button size="small" disabled={running || !canOptimizeScript} title={canOptimizeScript ? undefined : "请先把要优化的剧本连进本节点"} onClick={() => onRun(node.id, "optimizeScript")}>优化已有剧本</Button>
                <Button size="small" disabled={running || !state.scriptNodeId} onClick={() => onRun(node.id, "assets")}>2 整理资产提示词</Button>
                <Button size="small" icon={<ImageIcon size={12} />} disabled={running || !state.assets?.length} onClick={() => onRun(node.id, "generateAssets")}>3 确认并生成资产图</Button>
                <Button size="small" disabled={running || stage !== "assets_ready"} onClick={() => onRun(node.id, "confirmAssets")}>4 资产已确认</Button>
                <Button size="small" disabled={running || !state.assetsConfirmed} onClick={() => onRun(node.id, "shots")}>5 写漫剧老李分镜</Button>
                <Button size="small" icon={<Link2 size={12} />} disabled={running || !state.shots?.length || !state.assetsConfirmed} onClick={() => onRun(node.id, "layoutVideos")}>6 铺视频链路（{state.shots?.length ? videoGroups.length : 0} 段）</Button>
                <Button size="small" icon={<Film size={12} />} disabled={running || !state.videoNodeIds?.length || !state.assetsConfirmed || !layoutFresh} title={state.videoNodeIds?.length && !layoutFresh ? "分镜、画幅或合镜设置已变化，请先重新点「铺视频链路」" : undefined} onClick={() => onRun(node.id, "generateVideos")}>7 确认生成视频</Button>
                <Button size="small" disabled={running || !state.videoNodeIds?.length} onClick={() => onRun(node.id, "merge")}>8 创建视频合并</Button>
                {state.shots?.length && state.videoNodeIds?.length ? (
                    <CanvasProduceWorkflowReviewPanel
                        nodeId={node.id}
                        state={state}
                        shots={videoGroups.map((group, index) => ({ no: index + 1, title: group.title }))}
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
