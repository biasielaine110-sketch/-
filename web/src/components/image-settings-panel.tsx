import { type ReactNode, useState } from "react";
import { ConfigProvider, Switch } from "antd";
import { useTranslation } from "react-i18next";

import i18n from "@/i18n";
import { type CanvasTheme } from "@/lib/canvas-theme";
import { isKrea2MjStyleWorkflowId, isMinimaxH3FourViewWorkflowId, isMinimaxH3RefTopWorkflowId, isMinimaxH3SelfLiftWorkflowId, isMinimaxH3StoryWorkflowId, isMinimaxH3VibeShortWorkflowId, krea2MjFlavorWeights } from "@/lib/runninghub-workflow";
import { isMidjourneyModel, isZhenzhenMuseImageModel } from "@/services/api/image";
import { imageQualityChoicesForAdmin } from "@/lib/admin-model-params";
import { modelOptionName, type AiConfig } from "@/stores/use-config-store";

const qualityOptions = [
    { value: "auto", labelKey: "auto" },
    { value: "high", labelKey: "high" },
    { value: "medium", labelKey: "medium" },
    { value: "low", labelKey: "low" },
];
const DIMENSION_STEP = 16;

const aspectOptions = [
    { value: "1:1", label: "1:1", width: 1024, height: 1024, icon: "square" },
    { value: "3:2", label: "3:2", width: 1536, height: 1024, icon: "landscape" },
    { value: "2:3", label: "2:3", width: 1024, height: 1536, icon: "portrait" },
    { value: "4:3", label: "4:3", width: 1360, height: 1024, icon: "landscape" },
    { value: "3:4", label: "3:4", width: 1024, height: 1360, icon: "portrait" },
    { value: "2:1", label: "2:1", width: 2048, height: 1024, icon: "landscape" },
    { value: "16:9", label: "16:9", width: 1824, height: 1024, icon: "landscape" },
    { value: "21:9", label: "21:9", width: 2384, height: 1024, icon: "landscape" },
    { value: "9:16", label: "9:16", width: 1024, height: 1824, icon: "portrait" },
    { value: "1:1-2k", label: "1:1(2k)", size: "2048x2048", width: 2048, height: 2048, icon: "square" },
    { value: "16:9-2k", label: "16:9(2k)", size: "2048x1152", width: 2048, height: 1152, icon: "landscape" },
    { value: "9:16-2k", label: "9:16(2k)", size: "1152x2048", width: 1152, height: 2048, icon: "portrait" },
    { value: "16:9-4k", label: "16:9(4k)", size: "3840x2160", width: 3840, height: 2160, icon: "landscape" },
    { value: "9:16-4k", label: "9:16(4k)", size: "2160x3840", width: 2160, height: 3840, icon: "portrait" },
    { value: "auto", label: "auto", width: 0, height: 0, icon: "auto" },
];

const midjourneyVersionOptions = [
    { value: "8.2", label: "v8.2" },
    { value: "8.1", label: "v8.1" },
    { value: "7", label: "v7" },
    { value: "6.1", label: "v6.1" },
    { value: "5.2", label: "v5.2" },
    { value: "5.1", label: "v5.1" },
    { value: "niji7", label: "Niji 7" },
    { value: "niji6", label: "Niji 6" },
];
export const imageQualityOptions = qualityOptions.map((item) => ({ value: item.value, get label() { return i18n.t(`settingsPanels.common.${item.labelKey}`); } }));
export const imageAspectOptions = aspectOptions.map((item) => ({ value: item.size || item.value, label: item.label }));

export function midjourneyVersionLabel(value: string) {
    return midjourneyVersionOptions.find((item) => item.value === value)?.label || value || "v8.1";
}

type ImageSettingsPanelProps = {
    config: AiConfig;
    onConfigChange: (key: "quality" | "size" | "count" | "background" | "mjVersion" | "mjFlavor" | "videoSeconds" | "videoResolution", value: string) => void;
    theme: CanvasTheme;
    showTitle?: boolean;
    className?: string;
    maxCount?: number;
    quickCount?: number;
};

const storyboardDurationOptions = [3, 6, 10, 15];
// ResolutionSelector megapixels — 1/2/4 mirror the workflow's own valid set (2 = baked default).
const storyboardResolutionOptions = [
    { value: "1", label: "1MP ≈720p" },
    { value: "2", label: "2MP ≈1080p" },
    { value: "4", label: "4MP ≈1440p" },
];
// MJ 风格 V2.0: scales the two MJ LoRAs only (210 影视柔光 / 211 风格滤镜). `standard` is the
// workflow's own 0.55 / 0.60 and writes nothing; `off` zeroes them but keeps the rest of the stack.
const mjFlavorOptions = [
    { value: "strong", labelKey: "mjFlavorStrong" },
    { value: "standard", labelKey: "mjFlavorStandard" },
    { value: "light", labelKey: "mjFlavorLight" },
    { value: "off", labelKey: "mjFlavorOff" },
];

export function ImageSettingsPanel({ config, onConfigChange, theme, showTitle = true, className = "w-[320px] space-y-4 rounded-2xl px-1 py-0.5", maxCount = 15, quickCount = 10 }: ImageSettingsPanelProps) {
    const { t } = useTranslation();
    const [snapDimensionToStep, setSnapDimensionToStep] = useState(true);
    const qualityChoices = imageQualityChoicesForAdmin(
        config,
        qualityOptions.map((item) => ({ value: item.value, label: item.labelKey })),
    );
    const quality = qualityChoices.some((item) => item.value === (config.quality || "auto")) ? config.quality || "auto" : qualityChoices[0]?.value || "auto";
    const count = Math.max(1, Math.min(maxCount, Math.floor(Math.abs(Number(config.count)) || 1)));
    const activeSize = config.size || "auto";
    const transparentBackground = config.background === "transparent";
    const midjourney = isMidjourneyModel(modelOptionName(config.model || config.imageModel || ""));
    /** Seedance.nz muse：一次一张、尺寸与格式由模型定，比例只能取 7 档，清晰度/像素尺寸都不可用。 */
    const museImage = isZhenzhenMuseImageModel(modelOptionName(config.model || config.imageModel || ""));
    const mjVersion = midjourneyVersionOptions.some((item) => item.value === config.mjVersion) ? config.mjVersion : "8.1";
    // MiniMax H3 story storyboard workflow renders a video next to the frames — surface its
    // duration control here (the workflow receives it as the Float (Duration) node value). The
    // 四视图 asset-card graph reads the same two knobs (视频长度（秒）/ ResolutionSelector megapixels),
    // and so do the 氛围感短视频 graph (Float (Duration) node 132 / ResolutionSelector 115) and the
    // SelfLift 双采(简易版) graph (same 132 / 115 pairing).
    const storyboardVideo =
        isMinimaxH3StoryWorkflowId(modelOptionName(config.model || config.imageModel || "")) ||
        isMinimaxH3FourViewWorkflowId(modelOptionName(config.model || config.imageModel || "")) ||
        isMinimaxH3VibeShortWorkflowId(modelOptionName(config.model || config.imageModel || "")) ||
        isMinimaxH3SelfLiftWorkflowId(modelOptionName(config.model || config.imageModel || "")) ||
        isMinimaxH3RefTopWorkflowId(modelOptionName(config.model || config.imageModel || ""));
    const videoDuration = Math.max(1, Math.floor(Number(config.videoSeconds) || 6));
    // MJ 风格 v2.0 pair only — every other model hides the picker rather than showing a dead knob.
    const mjStyle = isKrea2MjStyleWorkflowId(modelOptionName(config.model || config.imageModel || ""));
    const mjFlavor = mjFlavorOptions.some((item) => item.value === config.mjFlavor) ? config.mjFlavor : "standard";
    const selectedFlavorWeights = krea2MjFlavorWeights(mjFlavor);
    const selectedAspect = aspectOptions.find((item) => (item.size || item.value) === activeSize || item.value === activeSize);
    const dimensions = readSizeDimensions(activeSize, selectedAspect || aspectOptions[0]);
    const selectAspect = (value: string) => {
        const option = aspectOptions.find((item) => item.value === value);
        onConfigChange("size", option?.size || option?.value || "auto");
    };
    const updateDimension = (key: "width" | "height", value: number | null) => {
        const next = Math.max(1, Math.floor(value || dimensions[key] || 1024));
        const width = key === "width" ? next : dimensions.width;
        const height = key === "height" ? next : dimensions.height;
        onConfigChange("size", `${alignDimension(width, snapDimensionToStep)}x${alignDimension(height, snapDimensionToStep)}`);
    };

    return (
        <ImageSettingsTheme theme={theme}>
            <div
                className={className}
                style={{ color: theme.node.text }}
                onMouseDown={(event) => {
                    event.stopPropagation();
                    if (event.target instanceof HTMLInputElement) return;
                    if (document.activeElement instanceof HTMLInputElement && event.currentTarget.contains(document.activeElement)) document.activeElement.blur();
                }}
            >
                {showTitle ? <div className="text-lg font-semibold">{t("settingsPanels.image.title")}</div> : null}
                {museImage ? (
                    <div className="rounded-xl border px-3 py-2 text-[11px] leading-5 opacity-70" style={{ borderColor: theme.node.stroke, color: theme.node.muted }}>
                        {t("settingsPanels.image.museHint")}
                    </div>
                ) : null}
                {midjourney ? (
                    <div className="space-y-2.5">
                        <SettingTitle color={theme.node.muted}>{t("settingsPanels.image.mjVersion")}</SettingTitle>
                        <div className="grid grid-cols-4 gap-2.5">
                            {midjourneyVersionOptions.map((item) => (
                                <OptionPill key={item.value} selected={mjVersion === item.value} theme={theme} onClick={() => onConfigChange("mjVersion", item.value)}>
                                    {item.label}
                                </OptionPill>
                            ))}
                        </div>
                    </div>
                ) : null}
                {mjStyle ? (
                    <div className="space-y-2.5">
                        <SettingTitle color={theme.node.muted}>{t("settingsPanels.image.mjFlavor")}</SettingTitle>
                        <div className="grid grid-cols-4 gap-2.5">
                            {mjFlavorOptions.map((item) => {
                                const [soft, filter] = krea2MjFlavorWeights(item.value);
                                return (
                                    <OptionPill key={item.value} selected={mjFlavor === item.value} theme={theme} subtitle={`${weight(soft)}/${weight(filter)}`} onClick={() => onConfigChange("mjFlavor", item.value)}>
                                        {t(`settingsPanels.image.${item.labelKey}`)}
                                    </OptionPill>
                                );
                            })}
                        </div>
                        <div className="space-y-0.5 text-[11px] leading-4" style={{ color: theme.node.muted }}>
                            <div>{`${weight(selectedFlavorWeights[0])} · ${t("settingsPanels.image.mjFlavorSoftLora")}`}</div>
                            <div>{`${weight(selectedFlavorWeights[1])} · ${t("settingsPanels.image.mjFlavorFilterLora")}`}</div>
                            <div className="opacity-75">{t("settingsPanels.image.mjFlavorFixedHint")}</div>
                        </div>
                    </div>
                ) : null}
                <div className="space-y-2.5">
                    <SettingTitle color={theme.node.muted}>{t("settingsPanels.image.quality")}</SettingTitle>
                    <div className="grid grid-cols-4 gap-2.5">
                        {qualityChoices.map((item) => (
                            <OptionPill key={item.value} selected={quality === item.value} theme={theme} onClick={() => onConfigChange("quality", item.value)}>
                                {qualityOptions.find((option) => option.value === item.value) ? t(`settingsPanels.common.${qualityOptions.find((option) => option.value === item.value)!.labelKey}`) : item.label}
                            </OptionPill>
                        ))}
                    </div>
                </div>
                {storyboardVideo ? (
                    <div className="space-y-2.5">
                        <SettingTitle color={theme.node.muted}>{t("settingsPanels.video.duration")}</SettingTitle>
                        <div className="grid grid-cols-5 gap-2.5">
                            {storyboardDurationOptions.map((value) => (
                                <OptionPill key={value} selected={videoDuration === value} theme={theme} onClick={() => onConfigChange("videoSeconds", String(value))}>
                                    {value}s
                                </OptionPill>
                            ))}
                            <DurationInput value={videoDuration} theme={theme} onChange={(value) => onConfigChange("videoSeconds", String(Math.max(1, Math.min(30, Math.floor(value || 6)))))} />
                        </div>
                    </div>
                ) : null}
                {storyboardVideo ? (
                    <div className="space-y-2.5">
                        <SettingTitle color={theme.node.muted}>{t("settingsPanels.video.resolution")}</SettingTitle>
                        <div className="grid grid-cols-3 gap-2.5">
                            {storyboardResolutionOptions.map((item) => (
                                <OptionPill key={item.value} selected={(config.videoResolution || "2") === item.value} theme={theme} onClick={() => onConfigChange("videoResolution", item.value)}>
                                    {item.label}
                                </OptionPill>
                            ))}
                        </div>
                    </div>
                ) : null}
                <div className="space-y-2.5">
                    <div className="flex items-center justify-between gap-3">
                        <SettingTitle color={theme.node.muted}>{t("settingsPanels.image.size")}</SettingTitle>
                        <div className="flex items-center gap-2">
                            <span className="text-xs font-medium" style={{ color: theme.node.muted }}>
                                {t("settingsPanels.image.align16")}
                            </span>
                            <span title={t("settingsPanels.image.align16Hint")} onMouseDown={(event) => event.stopPropagation()}>
                                <Switch size="small" checked={snapDimensionToStep} onChange={setSnapDimensionToStep} />
                            </span>
                        </div>
                    </div>
                    <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-2.5">
                        <DimensionInput prefix="W" value={dimensions.width} disabled={activeSize === "auto"} theme={theme} alignToStep={snapDimensionToStep} onChange={(value) => updateDimension("width", value)} />
                        <span className="text-lg opacity-45">↔</span>
                        <DimensionInput prefix="H" value={dimensions.height} disabled={activeSize === "auto"} theme={theme} alignToStep={snapDimensionToStep} onChange={(value) => updateDimension("height", value)} />
                    </div>
                </div>
                <div className="space-y-2.5">
                    <SettingTitle color={theme.node.muted}>{t("settingsPanels.image.aspectRatio")}</SettingTitle>
                    <div className="grid grid-cols-4 gap-2.5">
                        {aspectOptions.map((item) => (
                            <button
                                key={item.value}
                                type="button"
                                className="flex h-[72px] cursor-pointer flex-col items-center justify-center gap-1.5 rounded-xl border bg-transparent text-sm transition hover:opacity-80"
                                style={{ borderColor: selectedAspect?.value === item.value ? theme.node.text : theme.node.stroke, background: "transparent", color: theme.node.text }}
                                onMouseDown={(event) => event.stopPropagation()}
                                onClick={() => selectAspect(item.value)}
                            >
                                <AspectIcon type={item.icon} width={item.width} height={item.height} color={theme.node.text} />
                                <span>{item.label}</span>
                            </button>
                        ))}
                    </div>
                </div>
                <div className="flex items-center justify-between gap-3">
                    <div className="space-y-0.5">
                        <SettingTitle color={theme.node.muted}>{t("settingsPanels.image.transparent")}</SettingTitle>
                        <div className="text-xs" style={{ color: theme.node.muted, opacity: 0.75 }}>
                            {t("settingsPanels.image.transparentHint")}
                        </div>
                    </div>
                    <span onMouseDown={(event) => event.stopPropagation()}>
                        <Switch size="small" checked={transparentBackground} onChange={(checked) => onConfigChange("background", checked ? "transparent" : "")} />
                    </span>
                </div>
                <div className="space-y-2.5">
                    <SettingTitle color={theme.node.muted}>{t("settingsPanels.image.count")}</SettingTitle>
                    <div className="grid grid-cols-4 gap-2.5">
                        {Array.from({ length: quickCount }, (_, index) => index + 1).map((value) => (
                            <OptionPill key={value} selected={count === value} theme={theme} onClick={() => onConfigChange("count", String(value))}>
                                {t("settingsPanels.image.images", { count: value })}
                            </OptionPill>
                        ))}
                        <CountInput value={count} max={maxCount} theme={theme} onChange={(value) => onConfigChange("count", String(value || 1))} />
                    </div>
                </div>
            </div>
        </ImageSettingsTheme>
    );
}

export function ImageSettingsTheme({ theme, children }: { theme: CanvasTheme; children: ReactNode }) {
    return (
        <ConfigProvider
            theme={{
                token: { colorBgContainer: theme.toolbar.panel, colorBgElevated: theme.toolbar.panel, colorBorder: theme.node.stroke, colorPrimary: theme.node.activeStroke, colorText: theme.node.text, colorTextLightSolid: theme.node.panel },
                components: { Button: { defaultBg: theme.toolbar.panel, defaultBorderColor: theme.node.stroke, defaultColor: theme.node.text } },
            }}
        >
            {children}
        </ConfigProvider>
    );
}

export function imageQualityLabel(value: string) {
    return (["auto", "high", "medium", "low"].includes(value) ? i18n.t(`settingsPanels.common.${value}`) : value);
}

export function imageSizeLabel(size: string) {
    return aspectOptions.find((item) => (item.size || item.value) === size || item.value === size)?.label || size;
}

function OptionPill({ selected, theme, onClick, subtitle, children }: { selected: boolean; theme: CanvasTheme; onClick: () => void; subtitle?: ReactNode; children: ReactNode }) {
    return (
        <button
            type="button"
            className={
                subtitle
                    ? "flex h-auto min-h-9 cursor-pointer flex-col items-center justify-center gap-0.5 rounded-xl border px-1 py-1 text-sm leading-tight transition hover:opacity-80"
                    : "h-9 cursor-pointer rounded-full border px-2 text-sm transition hover:opacity-80"
            }
            style={{ background: "transparent", borderColor: selected ? theme.node.text : theme.node.stroke, color: theme.node.text }}
            onMouseDown={(event) => event.stopPropagation()}
            onClick={onClick}
        >
            <span>{children}</span>
            {subtitle ? (
                <span className="text-[11px]" style={{ color: theme.node.muted }}>
                    {subtitle}
                </span>
            ) : null}
        </button>
    );
}

/** 0.8 → "0.80", 0 → "0.00" — LoRA weights are always shown with two decimals. */
function weight(value: number) {
    return Number(value || 0).toFixed(2);
}

function DimensionInput({ prefix, value, disabled, theme, alignToStep, onChange }: { prefix: string; value: number; disabled: boolean; theme: CanvasTheme; alignToStep: boolean; onChange: (value: number | null) => void }) {
    const commit = (input: HTMLInputElement) => {
        const next = alignDimension(Math.max(1, Math.floor(Number(input.value) || value || 1024)), alignToStep);
        input.value = String(next);
        onChange(next);
    };

    return (
        <label className="flex h-9 overflow-hidden rounded-xl text-sm" style={{ background: theme.node.fill, color: theme.node.text, opacity: disabled ? 0.55 : 1 }}>
            <span className="grid w-9 place-items-center" style={{ color: theme.node.muted }}>
                {prefix}
            </span>
            <input
                type="number"
                min={1}
                disabled={disabled}
                className="min-w-0 flex-1 bg-transparent px-2 outline-none [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
                defaultValue={value || ""}
                key={`${prefix}-${value}`}
                onBlur={(event) => commit(event.currentTarget)}
                onKeyDown={(event) => {
                    if (event.key === "Enter") event.currentTarget.blur();
                }}
                onMouseDown={(event) => event.stopPropagation()}
            />
        </label>
    );
}

function CountInput({ value, max, theme, onChange }: { value: number; max: number; theme: CanvasTheme; onChange: (value: number | null) => void }) {
    return (
        <label className="col-span-2 flex h-9 overflow-hidden rounded-full border text-sm" style={{ borderColor: theme.node.stroke, color: theme.node.text }}>
            <input
                type="number"
                min={1}
                max={max}
                className="min-w-0 flex-1 bg-transparent px-3 text-center outline-none [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
                style={{ color: theme.node.text, WebkitTextFillColor: theme.node.text }}
                value={value || ""}
                onChange={(event) => onChange(Number(event.target.value) || null)}
                onMouseDown={(event) => event.stopPropagation()}
            />
        </label>
    );
}

function DurationInput({ value, theme, onChange }: { value: number; theme: CanvasTheme; onChange: (value: number | null) => void }) {
    return (
        <label className="flex h-9 overflow-hidden rounded-full border text-sm" style={{ borderColor: theme.node.stroke, color: theme.node.text }}>
            <input
                type="number"
                min={1}
                max={30}
                className="min-w-0 flex-1 bg-transparent px-2 text-center outline-none [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
                style={{ color: theme.node.text, WebkitTextFillColor: theme.node.text }}
                value={value || ""}
                onChange={(event) => onChange(Number(event.target.value) || null)}
                onMouseDown={(event) => event.stopPropagation()}
            />
        </label>
    );
}

function AspectIcon({ type, width, height, color }: { type: string; width: number; height: number; color: string }) {
    if (type === "auto") return null;
    const ratio = width / Math.max(1, height);
    const boxWidth = ratio >= 1 ? 24 : Math.max(10, 24 * ratio);
    const boxHeight = ratio >= 1 ? Math.max(10, 24 / ratio) : 24;
    return (
        <span className="grid h-7 w-9 place-items-center">
            <span className="border-2" style={{ width: boxWidth, height: boxHeight, borderColor: color }} />
        </span>
    );
}

function SettingTitle({ children, color }: { children: string; color: string }) {
    return (
        <div className="text-xs font-medium" style={{ color }}>
            {children}
        </div>
    );
}

function readSizeDimensions(size: string, fallback: { width: number; height: number }) {
    const match = size?.match(/^(\d+)x(\d+)$/);
    return {
        width: match ? Number(match[1]) : fallback.width,
        height: match ? Number(match[2]) : fallback.height,
    };
}

function alignDimension(value: number, enabled: boolean) {
    return enabled ? Math.ceil(value / DIMENSION_STEP) * DIMENSION_STEP : value;
}
