import { useEffect, useState, useSyncExternalStore, type CSSProperties } from "react";
import { Image as ImageIcon, LoaderCircle, MessageSquare, Music2, Play, Settings2, Square, Video } from "lucide-react";
import { Button, Segmented } from "antd";
import { useTranslation } from "react-i18next";

import { ModelPicker } from "@/components/model-picker";
import { generationElapsedKey } from "@/hooks/elapsed-seconds-registry";
import { useElapsedSeconds } from "@/hooks/use-elapsed-seconds";
import { defaultConfig, resolveModelForCapability, resolveModelScript, useConfigStore, useEffectiveConfig, type AiConfig } from "@/stores/use-config-store";
import { resolveNativeH3VideoSettingDefaults } from "@/lib/comfyui-native";
import { resolveAutodlH3VideoSettingDefaults } from "@/lib/autodl-h3-comfy";
import { resolveHuimiaoVideoSettingDefaults } from "@/services/api/huimiaovip-media";
import { estimatedImageCharge, estimatedVideoCharge, findBillingPriceEntry, formatEstimatedCharge, videoChargeResolution, imageChargeResolution } from "@/lib/billing-price";
import { reconcileVideoSecondsForConfig, typedVideoSecondsAllowedForConfig, videoSecondsDefaultForConfig, videoSecondsInRangeForConfig } from "@/components/video-settings-panel";
import { getBillingCatalogPrices, subscribeBillingCatalogPrices } from "@/lib/billing-runtime";
import { canvasThemes } from "@/lib/canvas-theme";
import { formatDuration } from "@/lib/image-utils";
import { useThemeStore } from "@/stores/use-theme-store";
import { CanvasImageSettingsPopover } from "./canvas-image-settings-popover";
import { CanvasAudioSettingsPopover, type CanvasAudioSettingKey } from "./canvas-audio-settings-popover";
import { CanvasVideoSettingsPopover } from "./canvas-video-settings-popover";
import { CanvasTextSettingsPopover } from "./canvas-text-settings-popover";
import type { CanvasGenerationMode, CanvasNodeData, CanvasNodeMetadata } from "@/types/canvas";

type CanvasConfigNodePanelProps = {
    node: CanvasNodeData;
    isRunning: boolean;
    inputSummary: { textCount: number; imageCount: number; videoCount: number; audioCount: number };
    onConfigChange: (nodeId: string, patch: Partial<CanvasNodeMetadata>) => void;
    onGenerate: (nodeId: string) => void;
    onStop: (nodeId: string) => void;
    onComposerToggle: () => void;
};

export function CanvasConfigNodePanel({ node, isRunning, inputSummary, onConfigChange, onGenerate, onStop, onComposerToggle }: CanvasConfigNodePanelProps) {
    const { t } = useTranslation();
    const globalConfig = useEffectiveConfig();
    const openConfigDialog = useConfigStore((state) => state.openConfigDialog);
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const mode = node.metadata?.generationMode || "image";
    const config = buildNodeConfig(globalConfig, node, mode);
    const billingPrices = useSyncExternalStore(subscribeBillingCatalogPrices, getBillingCatalogPrices, getBillingCatalogPrices);
    const billingEntry = findBillingPriceEntry(billingPrices, config.channelId || "", config.model);
    const estimatedCharge = mode === "image"
        ? estimatedImageCharge(billingEntry, config.count, imageChargeResolution(config))
        : mode === "video"
          ? estimatedVideoCharge(billingEntry, config.videoSeconds, videoChargeResolution(config.vquality))
          : 0;
    const estimatedPrice = formatEstimatedCharge(estimatedCharge);
    const generateText = estimatedPrice ? `${t("canvas.configNode.generate")} · ${estimatedPrice}` : t("canvas.configNode.generate");

    useEffect(() => {
        if (mode !== "video") return;
        const raw = String(node.metadata?.seconds || "").trim();
        if (raw && typedVideoSecondsAllowedForConfig(config, raw) && !videoSecondsInRangeForConfig(config, raw)) return;
        const next = reconcileVideoSecondsForConfig(config, raw || config.videoSeconds);
        if (next && next !== raw) onConfigChange(node.id, { seconds: next });
    }, [config, mode, node.id, node.metadata?.seconds, onConfigChange]);
    const chipStyle = { background: theme.node.fill, borderColor: theme.node.stroke, color: theme.node.text };
    const hasAnyInput = Boolean(inputSummary.textCount || inputSummary.imageCount || inputSummary.videoCount || inputSummary.audioCount);
    const hasComposerContent = Boolean((node.metadata?.composerContent ?? node.metadata?.prompt ?? "").trim());
    const canGenerate = hasComposerContent || (mode === "audio" ? inputSummary.textCount > 0 : hasAnyInput);
    const [localRunning, setLocalRunning] = useState(false);
    const running = isRunning || localRunning;
    const elapsed = useElapsedSeconds(
        running,
        generationElapsedKey(node.id, "config", node.metadata?.generationStartedAt),
        node.metadata?.generationStartedAt,
    );

    useEffect(() => {
        if (isRunning) {
            setLocalRunning(false);
            return;
        }
        if (!localRunning) return;
        const timer = window.setTimeout(() => setLocalRunning(false), 120);
        return () => window.clearTimeout(timer);
    }, [isRunning, localRunning, node.id]);

    // Video mode: allow another submit while one is running (canvas FIFO queues native H3 jobs).
    const allowQueueWhileRunning = mode === "video";

    const handleGenerate = () => {
        if ((running && !allowQueueWhileRunning) || !canGenerate) return;
        setLocalRunning(true);
        onGenerate(node.id);
    };

    const handleStop = () => {
        setLocalRunning(false);
        onStop(node.id);
    };

    return (
        <div className="flex h-full w-full cursor-move flex-col px-3 pb-3 pt-7 text-sm" style={{ color: theme.node.text }} onWheel={(event) => event.stopPropagation()}>
            <div className="mb-2 flex items-center justify-between gap-3">
                <div className="shrink-0 text-sm font-semibold">{t("canvas.configNode.title")}</div>
                <div className="cursor-default" onMouseDown={(event) => event.stopPropagation()}>
                    <Segmented
                        size="small"
                        className="canvas-config-mode !rounded-md !p-0.5"
                        value={mode}
                        onChange={(value) => onConfigChange(node.id, { generationMode: value as CanvasGenerationMode })}
                        options={[
                            {
                                value: "image",
                                label: (
                                    <span className="inline-flex items-center gap-1">
                                        <ImageIcon className="size-3.5" />
                                        {t("canvas.configNode.image")}
                                    </span>
                                ),
                            },
                            {
                                value: "text",
                                label: (
                                    <span className="inline-flex items-center gap-1">
                                        <MessageSquare className="size-3.5" />
                                        {t("canvas.configNode.text")}
                                    </span>
                                ),
                            },
                            {
                                value: "video",
                                label: (
                                    <span className="inline-flex items-center gap-1">
                                        <Video className="size-3.5" />
                                        {t("canvas.configNode.video")}
                                    </span>
                                ),
                            },
                            {
                                value: "audio",
                                label: (
                                    <span className="inline-flex items-center gap-1">
                                        <Music2 className="size-3.5" />
                                        {t("canvas.configNode.audio")}
                                    </span>
                                ),
                            },
                        ]}
                    />
                </div>
            </div>

            <div className="mb-2 flex flex-wrap gap-1.5">
                <InputChip label={t("canvas.configNode.prompt")} value={t("canvas.configNode.items", { count: inputSummary.textCount })} style={chipStyle} />
                <InputChip label={t("canvas.configNode.references")} value={t("canvas.configNode.images", { count: inputSummary.imageCount })} style={chipStyle} />
                <InputChip label={t("canvas.configNode.videoReferences")} value={t("canvas.configNode.items", { count: inputSummary.videoCount })} style={chipStyle} />
                <InputChip label={t("canvas.configNode.audioReferences")} value={t("canvas.configNode.items", { count: inputSummary.audioCount })} style={chipStyle} />
                <button type="button" className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-md border px-2 text-[11px]" style={chipStyle} onMouseDown={(event) => event.stopPropagation()} onClick={onComposerToggle}>
                    <Settings2 className="size-3.5" />
                    {t("canvas.configNode.compose")}
                </button>
            </div>

            <div className="mb-2 grid min-w-0 cursor-default grid-cols-[minmax(0,1fr)_148px] items-center gap-2" onMouseDown={(event) => event.stopPropagation()}>
                <ModelPicker
                    className="canvas-compact-control h-10"
                    config={config}
                    value={config.model}
                    onChange={(model) => {
                        if (mode !== "video") {
                            onConfigChange(node.id, { model });
                            return;
                        }
                        const nextConfig = {
                            ...config,
                            model,
                            videoModel: model,
                            videoSeconds: "",
                        };
                        onConfigChange(node.id, {
                            model,
                            seconds: String(videoSecondsDefaultForConfig(nextConfig)),
                        });
                    }}
                    capability={mode}
                    onMissingConfig={() => openConfigDialog(true)}
                    fullWidth
                />
                {mode === "video" ? (
                    <CanvasVideoSettingsPopover config={config} placement="topRight" buttonClassName="canvas-compact-control !h-10 !w-full !justify-start !rounded-lg !px-2" onConfigChange={(key, value, extra) => onConfigChange(node.id, videoConfigPatch(key, value, extra))} />
                ) : mode === "image" ? (
                    <CanvasImageSettingsPopover config={config} placement="topRight" autoAdjustOverflow={false} buttonClassName="canvas-compact-control !h-10 !w-full !justify-start !rounded-lg !px-2" onConfigChange={(key, value) => onConfigChange(node.id, key === "count" ? { count: Number(value) || 1 } : key === "videoSeconds" ? { seconds: value } : { [key]: value })} />
                ) : mode === "audio" ? (
                    <CanvasAudioSettingsPopover config={config} placement="topRight" buttonClassName="canvas-compact-control !h-10 !w-full !justify-start !rounded-lg !px-2" onConfigChange={(key, value) => onConfigChange(node.id, audioConfigPatch(key, value))} />
                ) : (
                    <CanvasTextSettingsPopover config={config} count={node.metadata?.textCount || 1} placement="topRight" buttonClassName="canvas-compact-control !h-10 !w-full !justify-start !rounded-lg !px-2" onConfigChange={(_, value) => onConfigChange(node.id, { reasoningEffort: value })} onCountChange={(textCount) => onConfigChange(node.id, { textCount })} />
                )}
            </div>

            {running ? (
                <div className="mb-2 inline-flex h-8 w-full items-center justify-center gap-1.5 rounded-lg border text-xs font-semibold tabular-nums" style={{ borderColor: "currentColor", opacity: 0.9 }}>
                    <LoaderCircle className="size-3.5 animate-spin" />
                    <span>{t("canvas.node.generating")}</span>
                    <span className="opacity-80">{formatDuration(elapsed * 1000)}</span>
                </div>
            ) : null}
            {running && allowQueueWhileRunning ? (
                <div className="mt-auto grid grid-cols-2 gap-2">
                    <Button
                        type="primary"
                        className="!h-9 !w-full !cursor-pointer !rounded-lg"
                        disabled={!canGenerate}
                        onMouseDown={(event) => event.stopPropagation()}
                        onClick={handleGenerate}
                    >
                        <span className="inline-flex items-center gap-1.5">
                            <Play className="size-4" />
                            <span>{generateText}</span>
                        </span>
                    </Button>
                    <Button
                        type="primary"
                        danger
                        className="!h-9 !w-full !cursor-pointer !rounded-lg"
                        onMouseDown={(event) => event.stopPropagation()}
                        onClick={handleStop}
                    >
                        <span className="inline-flex items-center gap-1.5">
                            <Square className="size-3.5 fill-current" />
                            <span>{t("canvas.configNode.stop")}</span>
                        </span>
                    </Button>
                </div>
            ) : (
                <Button
                    type="primary"
                    className="mt-auto !h-9 !w-full !cursor-pointer !rounded-lg"
                    danger={running}
                    disabled={!running && !canGenerate}
                    onMouseDown={(event) => event.stopPropagation()}
                    onClick={() => (running ? handleStop() : handleGenerate())}
                >
                    <span className="inline-flex items-center gap-1.5">
                        {running ? (
                            <>
                                <Square className="size-3.5 fill-current" />
                                <span>{t("canvas.configNode.stop")}</span>
                            </>
                        ) : (
                            <>
                                <Play className="size-4" />
                                <span>{generateText}</span>
                            </>
                        )}
                    </span>
                </Button>
            )}
        </div>
    );
}

function InputChip({ label, value, style }: { label: string; value: string; style: CSSProperties }) {
    return (
        <div className="inline-flex h-7 items-center gap-1 rounded-md border px-2 text-[11px]" style={style}>
            <span>{label}</span>
            <span className="font-medium">{value}</span>
        </div>
    );
}

function buildNodeConfig(globalConfig: AiConfig, node: CanvasNodeData, mode: CanvasGenerationMode): AiConfig {
    const model = resolveModelForCapability(globalConfig, node.metadata?.model, mode);
    const nativeVideoDefaults =
        mode === "video" ? resolveNativeH3VideoSettingDefaults(model, resolveModelScript(globalConfig, model)) : {};
    const autodlVideoDefaults = mode === "video" ? resolveAutodlH3VideoSettingDefaults(model) : {};
    const huimiaoVideoDefaults = mode === "video" ? resolveHuimiaoVideoSettingDefaults(model) : {};
    return {
        ...globalConfig,
        model,
        reasoningEffort: node.metadata?.reasoningEffort || globalConfig.reasoningEffort || defaultConfig.reasoningEffort,
        quality: node.metadata?.quality || globalConfig.quality || defaultConfig.quality,
        size: node.metadata?.size || huimiaoVideoDefaults.size || globalConfig.size || defaultConfig.size,
        background: node.metadata?.background ?? globalConfig.background ?? defaultConfig.background,
        videoSeconds: (() => {
            const seconds = node.metadata?.seconds || huimiaoVideoDefaults.videoSeconds || autodlVideoDefaults.videoSeconds || globalConfig.videoSeconds || defaultConfig.videoSeconds;
            if (mode !== "video") return seconds;
            const nextConfig = {
                ...globalConfig,
                model,
                videoModel: model,
                vquality: node.metadata?.vquality || huimiaoVideoDefaults.vquality || autodlVideoDefaults.vquality || nativeVideoDefaults.vquality || globalConfig.vquality || defaultConfig.vquality,
                videoSeconds: String(seconds),
            };
            const raw = String(seconds || "").trim();
            if (raw && typedVideoSecondsAllowedForConfig(nextConfig, raw) && !videoSecondsInRangeForConfig(nextConfig, raw)) return raw;
            return reconcileVideoSecondsForConfig(nextConfig, raw);
        })(),
        videoResolution: node.metadata?.videoResolution || globalConfig.videoResolution || "",
        vquality: node.metadata?.vquality || huimiaoVideoDefaults.vquality || autodlVideoDefaults.vquality || nativeVideoDefaults.vquality || globalConfig.vquality || defaultConfig.vquality,
        videoGenerateAudio: node.metadata?.generateAudio || globalConfig.videoGenerateAudio || defaultConfig.videoGenerateAudio,
        videoWatermark: node.metadata?.watermark || globalConfig.videoWatermark || defaultConfig.videoWatermark,
        videoCropSubtitles: node.metadata?.cropSubtitles || globalConfig.videoCropSubtitles || defaultConfig.videoCropSubtitles,
        videoSteps: node.metadata?.steps || globalConfig.videoSteps || defaultConfig.videoSteps,
        videoRefImageSize: node.metadata?.refImageSize || globalConfig.videoRefImageSize || defaultConfig.videoRefImageSize,
        videoSamplerName: node.metadata?.samplerName || globalConfig.videoSamplerName || defaultConfig.videoSamplerName,
        videoScheduler: node.metadata?.scheduler || globalConfig.videoScheduler || defaultConfig.videoScheduler,
        videoSeedMode: node.metadata?.seedMode || globalConfig.videoSeedMode || defaultConfig.videoSeedMode,
        videoSeed: node.metadata?.seed || globalConfig.videoSeed || defaultConfig.videoSeed,
        videoAudioMode:
            node.metadata?.audioMode ||
            nativeVideoDefaults.videoAudioMode ||
            globalConfig.videoAudioMode ||
            defaultConfig.videoAudioMode,
        videoFisherMode: node.metadata?.fisherMode || globalConfig.videoFisherMode || defaultConfig.videoFisherMode,
        videoFisherLoraStrength: node.metadata?.fisherLoraStrength || globalConfig.videoFisherLoraStrength || defaultConfig.videoFisherLoraStrength,
        videoFisherStyleFields: node.metadata?.fisherStyleFields || globalConfig.videoFisherStyleFields || defaultConfig.videoFisherStyleFields,
        videoRhInstanceType: node.metadata?.rhInstanceType || globalConfig.videoRhInstanceType || defaultConfig.videoRhInstanceType,
        audioVoice: node.metadata?.audioVoice || globalConfig.audioVoice || defaultConfig.audioVoice,
        audioFormat: node.metadata?.audioFormat || globalConfig.audioFormat || defaultConfig.audioFormat,
        audioSpeed: node.metadata?.audioSpeed || globalConfig.audioSpeed || defaultConfig.audioSpeed,
        audioInstructions: node.metadata?.audioInstructions || globalConfig.audioInstructions || defaultConfig.audioInstructions,
        sunoVersion: node.metadata?.sunoVersion || globalConfig.sunoVersion || defaultConfig.sunoVersion,
        sunoCustom: node.metadata?.sunoCustom || globalConfig.sunoCustom || defaultConfig.sunoCustom,
        sunoInstrumental: node.metadata?.sunoInstrumental || globalConfig.sunoInstrumental || defaultConfig.sunoInstrumental,
        sunoTitle: node.metadata?.sunoTitle || globalConfig.sunoTitle || defaultConfig.sunoTitle,
        sunoStyle: node.metadata?.sunoStyle || globalConfig.sunoStyle || defaultConfig.sunoStyle,
        sunoVocalGender: node.metadata?.sunoVocalGender || globalConfig.sunoVocalGender || defaultConfig.sunoVocalGender,
        count: String(node.metadata?.count || (mode === "image" ? globalConfig.canvasImageCount || globalConfig.count : globalConfig.count) || defaultConfig.count),
        mjVersion: node.metadata?.mjVersion || globalConfig.mjVersion || defaultConfig.mjVersion,
        mjFlavor: node.metadata?.mjFlavor || globalConfig.mjFlavor || defaultConfig.mjFlavor,
    };
}

function videoConfigPatch(key: keyof AiConfig, value: string, extra?: { videoSeconds?: string }) {
    if (key === "vquality" && extra?.videoSeconds) return { vquality: value, seconds: extra.videoSeconds };
    if (key === "videoSeconds") return { seconds: value };
    if (key === "videoGenerateAudio") return { generateAudio: value };
    if (key === "videoWatermark") return { watermark: value };
    if (key === "videoCropSubtitles") return { cropSubtitles: value };
    if (key === "videoSteps") return { steps: value };
    if (key === "videoRefImageSize") return { refImageSize: value };
    if (key === "videoSamplerName") return { samplerName: value };
    if (key === "videoScheduler") return { scheduler: value };
    if (key === "videoSeedMode") return { seedMode: value };
    if (key === "videoSeed") return { seed: value };
    if (key === "videoAudioMode") return { audioMode: value };
    if (key === "videoFisherMode") return { fisherMode: value };
    if (key === "videoFisherLoraStrength") return { fisherLoraStrength: value };
    if (key === "videoFisherStyleFields") return { fisherStyleFields: value };
    if (key === "videoRhInstanceType") return { rhInstanceType: value };
    return { [key]: value };
}

function audioConfigPatch(key: CanvasAudioSettingKey, value: string) {
    return { [key]: value };
}
