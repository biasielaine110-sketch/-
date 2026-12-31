import { useCallback, useEffect, useMemo, useState } from "react";
import { Button, Input, Select } from "antd";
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
    produceIncludesBlockingPrompt,
    produceOptimizesScript,
    normalizeProduceScriptSeconds,
    normalizeProduceVideoRatio,
    produceVideoLayoutKey,
    produceVideoGroupKey,
    PRODUCE_VIDEO_RATIOS,
    produceWorkflowStageLabel,
    readProduceWorkflow,
    type ProduceWorkflowInputs,
} from "@/lib/canvas/produce-workflow";
import type { ProduceWorkflowAction } from "@/lib/canvas/produce-workflow-run";
import { resolveModelForCapability, useConfigStore } from "@/stores/use-config-store";
import { useThemeStore } from "@/stores/use-theme-store";
import type { CanvasNodeData, CanvasNodeMetadata } from "@/types/canvas";

type CanvasProduceWorkflowNodeContentProps = {
    node: CanvasNodeData;
    inputs: ProduceWorkflowInputs;
    busy?: boolean;
    onConfigChange: (nodeId: string, patch: Partial<CanvasNodeMetadata>) => void;
    onRun: (nodeId: string, action: ProduceWorkflowAction) => void;
    onPause?: (nodeId: string) => void;
    panelTitle?: string;
};

export function CanvasProduceWorkflowNodeContent({
    node,
    inputs,
    busy,
    onConfigChange,
    onRun,
    onPause,
    panelTitle = "出片工作流",
}: CanvasProduceWorkflowNodeContentProps) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const globalConfig = useConfigStore((store) => store.config);
    const openConfigDialog = useConfigStore((store) => store.openConfigDialog);
    const state = useMemo(() => readProduceWorkflow(node.metadata), [node.metadata]);
    const textModel = resolveModelForCapability(globalConfig, state.textModel || globalConfig.textModel, "text");
    const imageModel = resolveModelForCapability(globalConfig, state.imageModel || globalConfig.imageModel, "image");
    const videoModel = resolveModelForCapability(globalConfig, state.videoModel || globalConfig.videoModel, "video");
    const [briefDraft, setBriefDraft] = useState(state.brief || "");
    const [shotsDraft, setShotsDraft] = useState(String(normalizeProduceMergeShots(state.shotsPerVideo)));
    const [scriptSecondsDraft, setScriptSecondsDraft] = useState(state.scriptSeconds ? String(state.scriptSeconds) : "");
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

    useEffect(() => {
        setShotsDraft(String(normalizeProduceMergeShots(state.shotsPerVideo)));
    }, [node.id, state.shotsPerVideo]);

    useEffect(() => {
        setScriptSecondsDraft(state.scriptSeconds ? String(state.scriptSeconds) : "");
    }, [node.id, state.scriptSeconds]);

    const saveBrief = (value: string) => {
        setBriefDraft(value);
        onConfigChange(node.id, { produceWorkflow: { ...readProduceWorkflow(node.metadata), brief: value } });
    };

    const patchWorkflowConfig = (patch: Record<string, unknown>) => {
        onConfigChange(node.id, { produceWorkflow: { ...readProduceWorkflow(node.metadata), ...patch } });
    };

    const mergeMode = state.videoMergeMode === "seconds" ? "seconds" : "shots";
    const shotsPerVideo = normalizeProduceMergeShots(state.shotsPerVideo);
    const secondsPerVideo = normalizeProduceMergeSeconds(state.secondsPerVideo);
    const shotsPreset = (PRODUCE_MERGE_SHOTS_OPTIONS as readonly number[]).includes(shotsPerVideo);
    const commitShotsDraft = () => {
        const next = normalizeProduceMergeShots(shotsDraft);
        setShotsDraft(String(next));
        patchWorkflowConfig({ videoMergeMode: "shots", shotsPerVideo: next });
    };
    const videoGroups = useMemo(() => groupProduceShotsForVideo(state), [state]);
    const videoGroupCount = videoGroups.length;
    const videoRatio = normalizeProduceVideoRatio(state.videoRatio);
    const layoutFresh = Boolean(state.videoLayoutKey) && state.videoLayoutKey === produceVideoLayoutKey(videoGroups, videoRatio);
    const videoGroupKeys = videoGroups.map((group, index) => ({ key: produceVideoGroupKey(group), index, title: group.title, seconds: group.seconds }));
    const selectedKeys = state.selectedVideoGroupKeys || [];
    const toggleGroupKey = (key: string) => {
        const next = selectedKeys.includes(key) ? selectedKeys.filter((item) => item !== key) : [...selectedKeys, key];
        patchWorkflowConfig({ selectedVideoGroupKeys: next.length === videoGroups.length ? [] : next });
    };
    const includeBlockingPrompt = produceIncludesBlockingPrompt(state);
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
                <span className="min-w-0 flex-1 truncate text-xs font-semibold opacity-80">{panelTitle}</span>
                <span className="truncate text-[11px] opacity-55">{produceWorkflowStageLabel(stage)}</span>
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
                        {field === "videoModel" ? (
                            <Select
                                size="small"
                                value={videoRatio}
                                onChange={(next) => {
                                    patchWorkflowConfig({ videoRatio: next, videoLayoutKey: "" });
                                }}
                                options={PRODUCE_VIDEO_RATIOS.map((ratio) => ({ value: ratio, label: ratio }))}
                                popupMatchSelectWidth={false}
                                title="铺视频链路时视频节点的画幅比例（默认 9:16），不影响生资产图比例"
                                className="!w-[74px] shrink-0 !text-[11px]"
                            />
                        ) : null}
                    </div>
                ))}
            </div>

            {/**
             * 风格选择（用户 2026-12-20 第 02 条）。
             * 选中的风格会落到资产图 / 视频节点的 `metadata.styleTemplateId`，
             * 生成时由 `composeStyledPrompt` 追加到提示词尾部。
             */}
            <div className="flex items-center gap-2 rounded-md px-2.5 py-2" style={{ border: softBorder }}>
                <span className="shrink-0 text-[11px] opacity-60">风格</span>
                <CanvasStylePicker
                    value={state.styleTemplateId || undefined}
                    onChange={(styleTemplateId) => onConfigChange(node.id, { produceWorkflow: { ...readProduceWorkflow(node.metadata), styleTemplateId: styleTemplateId || "" } })}
                    buttonClassName="!h-7 !max-w-[150px] !shrink-0 !justify-start !rounded-full !px-2.5 !text-[11px]"
                    placement="topLeft"
                />
            </div>

            {/**
             * 第 6 步铺视频链路前的「合镜」设置：按镜数（几个镜头合一个视频，可手填）或按秒数（15/30/45/60 秒一段）。
             * 改动只影响铺链路时生成的视频节点分组，不会触发任何生成。
             */}
            <div className="flex flex-col gap-1.5 rounded-md px-2.5 py-2" style={{ border: softBorder }}>
                <div className="flex items-center justify-between text-[11px] opacity-70">
                    <span>视频合镜</span>
                    <span>{state.shots?.length ? `共 ${state.shots.length} 镜 → ${videoGroupCount} 段` : "分镜写出后可调"}</span>
                </div>
                <div className="flex flex-wrap items-center gap-1">
                    <button
                        type="button"
                        className={chipBase}
                        style={chipStyle(mergeMode === "shots")}
                        onMouseDown={(event) => event.stopPropagation()}
                        onPointerDown={(event) => event.stopPropagation()}
                        onClick={(event) => {
                            event.stopPropagation();
                            patchWorkflowConfig({ videoMergeMode: "shots" });
                        }}
                    >
                        按镜数
                    </button>
                    {PRODUCE_MERGE_SHOTS_OPTIONS.map((count) => (
                        <button
                            key={count}
                            type="button"
                            className={chipBase}
                            style={chipStyle(mergeMode === "shots" && shotsPerVideo === count)}
                            onMouseDown={(event) => event.stopPropagation()}
                            onPointerDown={(event) => event.stopPropagation()}
                            onClick={(event) => {
                                event.stopPropagation();
                                patchWorkflowConfig({ videoMergeMode: "shots", shotsPerVideo: count });
                            }}
                        >
                            {count} 镜合 1
                        </button>
                    ))}
                    <label
                        className={chipBase}
                        style={chipStyle(mergeMode === "shots" && !shotsPreset)}
                        title="手动填写每几镜合一个视频"
                        onMouseDown={(event) => event.stopPropagation()}
                        onPointerDown={(event) => event.stopPropagation()}
                    >
                        每
                        <input
                            data-canvas-text-input
                            data-canvas-no-zoom
                            type="number"
                            min={1}
                            max={24}
                            inputMode="numeric"
                            aria-label="手动填写每几镜合一个视频"
                            className="w-7 rounded border-0 bg-transparent p-0 text-center text-[11px] outline-none [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
                            style={{ color: "inherit" }}
                            value={shotsDraft}
                            onChange={(event) => setShotsDraft(event.target.value)}
                            onBlur={commitShotsDraft}
                            onKeyDown={(event) => {
                                if (event.key === "Enter") {
                                    event.preventDefault();
                                    (event.currentTarget as HTMLInputElement).blur();
                                }
                            }}
                            onClick={(event) => event.stopPropagation()}
                        />
                        镜合 1
                    </label>
                </div>
                <div className="flex flex-wrap items-center gap-1">
                    <button
                        type="button"
                        className={chipBase}
                        style={chipStyle(mergeMode === "seconds")}
                        onMouseDown={(event) => event.stopPropagation()}
                        onPointerDown={(event) => event.stopPropagation()}
                        onClick={(event) => {
                            event.stopPropagation();
                            patchWorkflowConfig({ videoMergeMode: "seconds" });
                        }}
                    >
                        按秒数
                    </button>
                    {PRODUCE_MERGE_SECONDS_OPTIONS.map((seconds) => (
                        <button
                            key={seconds}
                            type="button"
                            className={chipBase}
                            style={chipStyle(mergeMode === "seconds" && secondsPerVideo === seconds)}
                            onMouseDown={(event) => event.stopPropagation()}
                            onPointerDown={(event) => event.stopPropagation()}
                            onClick={(event) => {
                                event.stopPropagation();
                                patchWorkflowConfig({ videoMergeMode: "seconds", secondsPerVideo: seconds });
                            }}
                        >
                            {seconds} 秒一段
                        </button>
                    ))}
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
                    onChange={(event) => saveBrief(event.target.value)}
                    placeholder="写下创作需求。可把参考视频、参考图、已有剧本、角色音色连进本节点。音色可以是音频文件，标题写角色名、「角色名的音色」，或角色23 这类同一角色的名字。"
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
                    <Button size="small" type="primary" icon={<ImageIcon size={12} />} disabled={running} onClick={() => onRun(node.id, "oneClickImages")} title="依次执行第 1、2、3 步：对话写剧本、整理资产提示词、确认并生成资产图">
                        一键生图
                    </Button>
                    <Button size="small" type="primary" icon={<Link2 size={12} />} disabled={running} onClick={() => onRun(node.id, "oneClickLayout")} title="依次执行第 1～6 步：写剧本、整理资产、生成资产图、确认资产、写分镜、铺视频链路">
                        一键铺链路
                    </Button>
                    <Button size="small" type="primary" icon={<Film size={12} />} disabled={running} onClick={() => onRun(node.id, "oneClickVideos")} title="依次执行第 1～7 步：写剧本、整理资产、生成资产图、确认资产、写分镜、铺视频链路、确认生成视频">
                        一键出视频
                    </Button>
                </div>
                <div className="flex flex-wrap items-center gap-1">
                    <button
                        type="button"
                        className={chipBase}
                        style={chipStyle(includeBlockingPrompt)}
                        aria-pressed={includeBlockingPrompt}
                        onMouseDown={(event) => event.stopPropagation()}
                        onPointerDown={(event) => event.stopPropagation()}
                        onClick={(event) => {
                            event.stopPropagation();
                            patchWorkflowConfig({ includeBlockingPrompt: !includeBlockingPrompt, videoLayoutKey: "" });
                        }}
                        title={includeBlockingPrompt ? "铺视频提示词会写入人物站位。点一下可取消。" : "铺视频提示词不带人物站位。点一下可重新勾选。"}
                    >
                        {includeBlockingPrompt ? "☑" : "☐"} 人物站位
                    </button>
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
                <div className="flex flex-wrap items-center gap-1">
                    <Button size="small" disabled={running || stage !== "assets_ready"} onClick={() => onRun(node.id, "confirmAssets")}>
                        4 资产已确认
                    </Button>
                    <Button
                        size="small"
                        icon={<ImageIcon size={12} />}
                        disabled={running || !state.assets?.length}
                        title="对照剧本筛查是否缺失重要或稍重要的角色、场景与道具，只补充资产提示词；补充后须再次点「3 确认并生成资产图」补出新增资产图，再选择补充或资产已确认"
                        onClick={() => onRun(node.id, "supplementAssets")}
                    >
                        补充资产提示词
                    </Button>
                </div>
                <Button size="small" disabled={running || !state.assetsConfirmed} onClick={() => onRun(node.id, "shots")}>
                    5 写分镜
                </Button>
                {videoGroupKeys.length > 1 ? (
                    <div className="rounded-md border px-2 py-1.5" style={{ borderColor: theme.node.stroke }}>
                        <div className="mb-1 flex items-center justify-between text-[11px]" style={{ color: theme.node.text }}>
                            <span className="opacity-75">勾选要单独更新的段（不选 = 全部重铺）</span>
                            <button
                                type="button"
                                className="cursor-pointer underline opacity-70 hover:opacity-100"
                                style={{ color: theme.node.text }}
                                onMouseDown={stopDragOnInteractive}
                                onPointerDown={stopDragOnInteractive}
                                onClick={() => patchWorkflowConfig({ selectedVideoGroupKeys: [] })}
                            >
                                全选重铺
                            </button>
                        </div>
                        <div className="flex flex-wrap gap-1">
                            {videoGroupKeys.map((item) => {
                                const checked = selectedKeys.includes(item.key);
                                return (
                                    <label
                                        key={`${item.key}-${item.index}`}
                                        className="inline-flex cursor-pointer items-center gap-1 rounded-full border px-2 py-0.5 text-[11px]"
                                        style={{
                                            borderColor: checked ? "#22c55e" : theme.node.stroke,
                                            color: theme.node.text,
                                            background: checked ? "rgba(34,197,94,0.14)" : "transparent",
                                        }}
                                        onMouseDown={stopDragOnInteractive}
                                        onPointerDown={stopDragOnInteractive}
                                        title={`第${item.index + 1}段（首镜 ${item.key}）· ${item.seconds}秒`}
                                    >
                                        <input
                                            type="checkbox"
                                            checked={checked}
                                            disabled={running}
                                            onChange={() => toggleGroupKey(item.key)}
                                            className="size-3 accent-emerald-500"
                                        />
                                        <span>第{item.index + 1}段</span>
                                    </label>
                                );
                            })}
                        </div>
                    </div>
                ) : null}
                <Button size="small" icon={<Link2 size={12} />} disabled={running || !state.shots?.length || !state.assetsConfirmed} onClick={() => onRun(node.id, "layoutVideos")}>
                    6 铺视频链路（{state.shots?.length ? videoGroupCount : 0} 段）{selectedKeys.length ? ` · 仅更新 ${selectedKeys.length} 段` : ""}
                </Button>
                <Button
                    size="small"
                    icon={<Film size={12} />}
                    disabled={running || !state.videoNodeIds?.length || !state.assetsConfirmed || !layoutFresh}
                    title={state.videoNodeIds?.length && !layoutFresh ? "合镜设置已变化，请先重新点「铺视频链路」" : undefined}
                    onClick={() => onRun(node.id, "generateVideos")}
                >
                    7 确认生成视频
                </Button>
                {selectedKeys.length ? (
                    <Button
                        size="small"
                        icon={<Film size={12} />}
                        disabled={running || !state.videoNodeIds?.length || !state.assetsConfirmed}
                        title="只重新生成勾选的段，其余段的提示词、连线与已出视频保持不变"
                        onClick={() => onRun(node.id, "generateSelectedVideos")}
                    >
                        只重出勾选段（{selectedKeys.length}）
                    </Button>
                ) : null}
                <Button size="small" disabled={running || !state.videoNodeIds?.length} onClick={() => onRun(node.id, "merge")}>
                    8 创建视频合并
                </Button>
                {state.shots?.length && state.videoNodeIds?.length ? (
                    <CanvasProduceWorkflowReviewPanel
                        nodeId={node.id}
                        state={state}
                        shots={state.shots}
                        running={running}
                        theme={theme}
                        onPatch={patchWorkflowConfig}
                        onRun={onRun}
                    />
                ) : null}
            </div>

            {state.statusText || state.error ? (
                <div className="text-[22px] leading-relaxed" style={{ color: state.error ? "#f87171" : theme.node.text, opacity: state.error ? 1 : 0.7 }}>
                    {state.error || state.statusText}
                </div>
            ) : null}
        </div>
    );
}
