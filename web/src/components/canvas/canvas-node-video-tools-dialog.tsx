import { useEffect, useMemo, useRef, useState } from "react";
import { App, Button, InputNumber, Modal, Segmented, Slider, Tabs } from "antd";
import { Clapperboard, Film, ImagePlus, Scaling, Scissors, Sparkles } from "lucide-react";
import { useTranslation } from "react-i18next";

import { ModelChannelPicker } from "./model-channel-picker";
import {
    extractVideoFrameDataUrl,
    formatVideoClock,
    isVideoUpscalerModel,
    loadVideoBlob,
    scaleVideoBlob,
    trimVideoBlob,
    upscaleResolutionFromModelName,
    upscaleResolutionOptionsFor,
    VIDEO_SCALE_PERCENTAGES,
    type VideoScalePercentage,
    type VideoUpscaleResolution,
} from "@/lib/canvas/canvas-video-tools";
import { proxyMediaUrl } from "@/lib/api-proxy";
import { findPreferredModelOption, resolveModelRequestConfig, selectableModelsByCapability, type AiConfig } from "@/stores/use-config-store";

export type VideoToolsTab = "trim" | "frame" | "upscale" | "scale";

export type VideoToolsTrimResult = { blob: Blob; startSec: number; endSec: number };
export type VideoToolsFrameResult = { dataUrl: string; timeSec: number };
export type VideoToolsUpscaleResult = { model: string; resolution: VideoUpscaleResolution };
export type VideoToolsScaleResult = { blob: Blob; width: number; height: number; percent: number };

type CanvasNodeVideoToolsDialogProps = {
    open: boolean;
    videoUrl: string;
    /** 节点在 IndexedDB / 本地媒体库里的 key：直链过期或没带 CORS 时靠它拿原片字节。 */
    videoStorageKey?: string;
    config: AiConfig;
    initialTab?: VideoToolsTab;
    onClose: () => void;
    onTrim: (result: VideoToolsTrimResult) => Promise<void> | void;
    onFrame: (result: VideoToolsFrameResult) => Promise<void> | void;
    onUpscale: (result: VideoToolsUpscaleResult, signal?: AbortSignal) => Promise<void> | void;
    onScale: (result: VideoToolsScaleResult) => Promise<void> | void;
    onMissingConfig?: () => void;
};

export function CanvasNodeVideoToolsDialog({ open, videoUrl, videoStorageKey, config, initialTab = "trim", onClose, onTrim, onFrame, onUpscale, onScale, onMissingConfig }: CanvasNodeVideoToolsDialogProps) {
    const { t } = useTranslation();
    const { message } = App.useApp();
    const videoRef = useRef<HTMLVideoElement>(null);
    const [tab, setTab] = useState<VideoToolsTab>(initialTab);
    const [duration, setDuration] = useState(0);
    const [currentTime, setCurrentTime] = useState(0);
    const [range, setRange] = useState<[number, number]>([0, 1]);
    const [frameTime, setFrameTime] = useState(0);
    const [framePreview, setFramePreview] = useState<string | null>(null);
    const [upscaleModel, setUpscaleModel] = useState("");
    const [resolution, setResolution] = useState<VideoUpscaleResolution>("1080p");
    const [scalePercent, setScalePercent] = useState<VideoScalePercentage>(50);
    const [sourceSize, setSourceSize] = useState<{ width: number; height: number }>({ width: 0, height: 0 });
    const [busy, setBusy] = useState(false);
    const [progress, setProgress] = useState(0);
    const [storagePreviewUrl, setStoragePreviewUrl] = useState("");
    const abortRef = useRef<AbortController | null>(null);

    // 刷新后 content 常空、只剩 storageKey：从本地库解出 blob URL 才能预览/裁段。
    useEffect(() => {
        if (!open || videoUrl || !videoStorageKey) {
            setStoragePreviewUrl((current) => {
                if (current.startsWith("blob:")) URL.revokeObjectURL(current);
                return "";
            });
            return;
        }
        let cancelled = false;
        void loadVideoBlob("", videoStorageKey)
            .then((blob) => {
                if (cancelled || !blob.size) return;
                const objectUrl = URL.createObjectURL(blob);
                setStoragePreviewUrl((current) => {
                    if (current.startsWith("blob:")) URL.revokeObjectURL(current);
                    return objectUrl;
                });
            })
            .catch(() => {
                if (!cancelled) {
                    setStoragePreviewUrl((current) => {
                        if (current.startsWith("blob:")) URL.revokeObjectURL(current);
                        return "";
                    });
                }
            });
        return () => {
            cancelled = true;
            setStoragePreviewUrl((current) => {
                if (current.startsWith("blob:")) URL.revokeObjectURL(current);
                return "";
            });
        };
    }, [open, videoStorageKey, videoUrl]);

    const previewSrc = useMemo(() => {
        const src = videoUrl || storagePreviewUrl;
        if (!src) return "";
        return src.startsWith("blob:") || src.startsWith("data:") ? src : proxyMediaUrl(src);
    }, [storagePreviewUrl, videoUrl]);

    const videoModels = useMemo(() => selectableModelsByCapability(config, "video"), [config]);
    /** `火山-超分-720p` 这类档位模型名里写死了输出分辨率：锁住档位选择，别让用户白点。 */
    const lockedResolution = useMemo(() => upscaleResolutionFromModelName(upscaleModel), [upscaleModel]);
    /** 档位候选按渠道收：hfsyapi 的 `video-upscale` 只认 720p / 1080p / 4k（2K 会被上游拒）。 */
    const upscaleResolutionOptions = useMemo(
        () => upscaleResolutionOptionsFor(upscaleModel, upscaleModel ? resolveModelRequestConfig(config, upscaleModel).baseUrl || "" : ""),
        [config, upscaleModel],
    );
    const preferredUpscaler = useMemo(() => {
        const fromPreferred = findPreferredModelOption(config.channels, "video", ["video-upscale", "seedvr2-7b", "seedvr", "zhenzhen-upscaler", "volc-enhance", "超分"]);
        if (fromPreferred) return fromPreferred;
        const match = videoModels.find((model) => isVideoUpscalerModel(model));
        return match || videoModels[0] || "";
    }, [config.channels, videoModels]);

    useEffect(() => {
        if (!open) return;
        setTab(initialTab);
        setBusy(false);
        setProgress(0);
        setFramePreview(null);
        setUpscaleModel(preferredUpscaler);
        setResolution("1080p");
        setScalePercent(50);
        abortRef.current?.abort();
        abortRef.current = null;
    }, [open, initialTab, preferredUpscaler, videoUrl]);

    // 档位模型（`-720p` / `-1080p`）只能输出它那一档，跟着模型名把档位拉过去。
    useEffect(() => {
        if (lockedResolution) setResolution(lockedResolution);
    }, [lockedResolution]);

    // 换了渠道 / 模型导致档位候选变了：当前档不在候选里就收回 1080p（绝不把上游不认的档提交上去）。
    useEffect(() => {
        if (lockedResolution) return;
        if (upscaleResolutionOptions.some((item) => item.value === resolution)) return;
        setResolution("1080p");
    }, [lockedResolution, resolution, upscaleResolutionOptions]);

    useEffect(() => {
        if (!open || tab !== "frame") return;
        let cancelled = false;
        const timer = window.setTimeout(() => {
            void extractVideoFrameDataUrl(previewSrc || videoUrl, frameTime).then((dataUrl) => {
                if (!cancelled) setFramePreview(dataUrl);
            });
        }, 180);
        return () => {
            cancelled = true;
            window.clearTimeout(timer);
        };
    }, [frameTime, open, previewSrc, tab, videoUrl]);

    const seekTo = (time: number) => {
        const video = videoRef.current;
        if (!video) return;
        const next = Math.min(Math.max(0, time), Math.max(0, (duration || video.duration || 0) - 0.05));
        try {
            video.pause();
            video.currentTime = next;
            setCurrentTime(next);
        } catch {
            // ignore seek errors on unfinished metadata
        }
    };

    const updateTrimRange = (next: [number, number], preferEnd = false) => {
        const prev = range;
        const startChanged = Math.abs(next[0] - prev[0]) > 0.001;
        const endChanged = Math.abs(next[1] - prev[1]) > 0.001;
        setRange(next);
        if (preferEnd || (endChanged && !startChanged)) seekTo(next[1]);
        else if (startChanged) seekTo(next[0]);
        else seekTo(preferEnd ? next[1] : next[0]);
    };

    const handleLoadedMetadata = () => {
        const video = videoRef.current;
        if (!video) return;
        const nextDuration = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
        setDuration(nextDuration);
        setRange([0, nextDuration || 1]);
        setFrameTime(Math.min(0.1, Math.max(0, nextDuration / 10)));
        setCurrentTime(video.currentTime || 0);
        if (video.videoWidth && video.videoHeight) {
            setSourceSize({ width: video.videoWidth, height: video.videoHeight });
        }
    };

    /** 「缩放」页签里显示的目标分辨率（按原尺寸百分比，偶数取整 —— h264 要求）。 */
    const scaleTarget = useMemo(() => {
        const even = (value: number) => {
            const rounded = Math.max(2, Math.round(value));
            return rounded % 2 === 0 ? rounded : rounded - 1;
        };
        if (!sourceSize.width || !sourceSize.height) return "";
        const ratio = scalePercent / 100;
        return `${even(sourceSize.width * ratio)} × ${even(sourceSize.height * ratio)}`;
    }, [scalePercent, sourceSize]);

    const runTrim = async () => {
        if (busy) return;
        const [start, end] = range;
        if (end - start < 0.05) {
            message.warning(t("canvas.videoTools.trimTooShort"));
            return;
        }
        setBusy(true);
        setProgress(0);
        try {
            const source = await loadVideoBlob(videoUrl, videoStorageKey);
            const blob = await trimVideoBlob(source, start, end, setProgress);
            await onTrim({ blob, startSec: start, endSec: end });
        } catch (error) {
            message.error(error instanceof Error ? error.message : t("canvas.videoTools.trimFailed"));
        } finally {
            setBusy(false);
            setProgress(0);
        }
    };

    const runScale = async () => {
        if (busy) return;
        setBusy(true);
        setProgress(0);
        try {
            const source = await loadVideoBlob(videoUrl, videoStorageKey);
            const result = await scaleVideoBlob(source, scalePercent, setProgress);
            await onScale(result);
        } catch (error) {
            message.error(error instanceof Error ? error.message : t("canvas.videoTools.scaleFailed"));
        } finally {
            setBusy(false);
            setProgress(0);
        }
    };

    const runFrame = async () => {
        if (busy) return;
        setBusy(true);
        try {
            const dataUrl = framePreview || (await extractVideoFrameDataUrl(previewSrc || videoUrl, frameTime));
            if (!dataUrl) throw new Error(t("canvas.videoTools.frameFailed"));
            await onFrame({ dataUrl, timeSec: frameTime });
        } catch (error) {
            message.error(error instanceof Error ? error.message : t("canvas.videoTools.frameFailed"));
        } finally {
            setBusy(false);
        }
    };

    const runUpscale = async () => {
        if (busy) return;
        if (!upscaleModel) {
            onMissingConfig?.();
            message.warning(t("canvas.videoTools.upscaleModelRequired"));
            return;
        }
        setBusy(true);
        const controller = new AbortController();
        abortRef.current = controller;
        try {
            // 父级一点就开始建 loading 节点并转后台；这里很快返回，对话框可关，读秒挂在新节点上。
            await onUpscale({ model: upscaleModel, resolution }, controller.signal);
            if (!controller.signal.aborted) onClose();
        } catch (error) {
            if (!(error instanceof DOMException && error.name === "AbortError")) {
                message.error(error instanceof Error ? error.message : t("canvas.videoTools.upscaleFailed"));
            }
        } finally {
            if (abortRef.current === controller) abortRef.current = null;
            setBusy(false);
        }
    };

    const cancelBusy = () => {
        abortRef.current?.abort();
        abortRef.current = null;
        setBusy(false);
    };

    return (
        <Modal
            title={null}
            open={open && Boolean(videoUrl)}
            onCancel={() => {
                /**
                 * 🔴 后台执行（2026-12-07 用户：「视频超分要能后台执行，别点画布其他地方就取消」）。
                 *
                 * 超分是长任务（聚算 SeedVR2 常常好几分钟），关窗只是**隐藏界面**，
                 * 绝不能再顺手 `abort()` —— 那就是「点一下画布就把任务掐死」的根因。
                 * 终止只留给面板里的「取消」按钮（`cancelBusy`）。
                 */
                if (busy) message.info(t("canvas.videoTools.upscaleRunningInBackground"));
                onClose();
            }}
            footer={null}
            width={920}
            centered
            destroyOnHidden
        >
            <div className="space-y-4">
                <div>
                    <h2 className="text-xl font-semibold">{t("canvas.videoTools.title")}</h2>
                    <p className="mt-1 text-sm opacity-60">{t("canvas.videoTools.subtitle")}</p>
                </div>

                <div className="grid gap-5 md:grid-cols-[minmax(280px,1fr)_340px]">
                    <div className="space-y-3 rounded-xl border p-3">
                        <div className="overflow-hidden rounded-lg bg-black">
                            <video
                                ref={videoRef}
                                src={previewSrc}
                                className="max-h-[360px] w-full object-contain"
                                controls
                                playsInline
                                preload="metadata"
                                onLoadedMetadata={handleLoadedMetadata}
                                onTimeUpdate={(event) => setCurrentTime(event.currentTarget.currentTime)}
                            />
                        </div>
                        <div className="flex items-center justify-between text-sm">
                            <span className="opacity-60">{t("canvas.videoTools.currentTime")}</span>
                            <span className="font-semibold">{formatVideoClock(currentTime)} / {formatVideoClock(duration)}</span>
                        </div>
                        {tab === "frame" && framePreview ? (
                            <div className="rounded-lg border bg-black/5 p-2">
                                <img src={framePreview} alt="" className="mx-auto max-h-40 rounded object-contain" draggable={false} />
                            </div>
                        ) : null}
                    </div>

                    <div className="space-y-4">
                        <Tabs
                            activeKey={tab}
                            onChange={(key) => setTab(key as VideoToolsTab)}
                            items={[
                                {
                                    key: "trim",
                                    label: (
                                        <span className="inline-flex items-center gap-1.5">
                                            <Scissors className="size-3.5" />
                                            {t("canvas.videoTools.tabs.trim")}
                                        </span>
                                    ),
                                    children: (
                                        <div className="space-y-4 pt-1">
                                            <div className="space-y-2">
                                                <div className="text-sm font-medium opacity-75">{t("canvas.videoTools.trimRange")}</div>
                                                <Slider
                                                    range
                                                    min={0}
                                                    max={Math.max(duration, 0.1)}
                                                    step={0.1}
                                                    value={range}
                                                    disabled={!duration || busy}
                                                    onChange={(value) => {
                                                        updateTrimRange(value as [number, number]);
                                                    }}
                                                />
                                                <div className="grid grid-cols-2 gap-2">
                                                    <label className="space-y-1 text-xs opacity-70">
                                                        <span>{t("canvas.videoTools.start")}</span>
                                                        <InputNumber
                                                            className="!w-full"
                                                            min={0}
                                                            max={range[1]}
                                                            step={0.1}
                                                            value={Number(range[0].toFixed(1))}
                                                            disabled={!duration || busy}
                                                            onChange={(value) => {
                                                                const start = Math.max(0, Number(value) || 0);
                                                                updateTrimRange([start, Math.max(start + 0.1, range[1])], false);
                                                            }}
                                                        />
                                                    </label>
                                                    <label className="space-y-1 text-xs opacity-70">
                                                        <span>{t("canvas.videoTools.end")}</span>
                                                        <InputNumber
                                                            className="!w-full"
                                                            min={range[0]}
                                                            max={Math.max(duration, range[0] + 0.1)}
                                                            step={0.1}
                                                            value={Number(range[1].toFixed(1))}
                                                            disabled={!duration || busy}
                                                            onChange={(value) => {
                                                                const end = Math.max(range[0] + 0.1, Number(value) || 0);
                                                                updateTrimRange([range[0], end], true);
                                                            }}
                                                        />
                                                    </label>
                                                </div>
                                            </div>
                                            <div className="rounded-xl border px-3 py-2 text-sm">
                                                <div className="flex justify-between">
                                                    <span className="opacity-60">{t("canvas.videoTools.clipDuration")}</span>
                                                    <span className="font-semibold">{formatVideoClock(Math.max(0, range[1] - range[0]))}</span>
                                                </div>
                                                {busy && progress > 0 ? (
                                                    <div className="mt-1 flex justify-between">
                                                        <span className="opacity-60">{t("canvas.videoTools.progress")}</span>
                                                        <span className="font-semibold">{Math.round(progress * 100)}%</span>
                                                    </div>
                                                ) : null}
                                            </div>
                                            <Button type="primary" size="large" block icon={<Film className="size-4" />} loading={busy} disabled={!duration} onClick={() => void runTrim()}>
                                                {t("canvas.videoTools.trimAction")}
                                            </Button>
                                        </div>
                                    ),
                                },
                                {
                                    key: "frame",
                                    label: (
                                        <span className="inline-flex items-center gap-1.5">
                                            <ImagePlus className="size-3.5" />
                                            {t("canvas.videoTools.tabs.frame")}
                                        </span>
                                    ),
                                    children: (
                                        <div className="space-y-4 pt-1">
                                            <div className="space-y-2">
                                                <div className="text-sm font-medium opacity-75">{t("canvas.videoTools.frameTime")}</div>
                                                <Slider
                                                    min={0}
                                                    max={Math.max(duration, 0.1)}
                                                    step={0.1}
                                                    value={frameTime}
                                                    disabled={!duration || busy}
                                                    onChange={(value) => {
                                                        const next = Number(value) || 0;
                                                        setFrameTime(next);
                                                        seekTo(next);
                                                    }}
                                                />
                                                <InputNumber
                                                    className="!w-full"
                                                    min={0}
                                                    max={Math.max(duration, 0)}
                                                    step={0.1}
                                                    value={Number(frameTime.toFixed(1))}
                                                    disabled={!duration || busy}
                                                    onChange={(value) => {
                                                        const next = Math.max(0, Number(value) || 0);
                                                        setFrameTime(next);
                                                        seekTo(next);
                                                    }}
                                                />
                                            </div>
                                            <Button type="primary" size="large" block icon={<ImagePlus className="size-4" />} loading={busy} disabled={!duration} onClick={() => void runFrame()}>
                                                {t("canvas.videoTools.frameAction")}
                                            </Button>
                                        </div>
                                    ),
                                },
                                {
                                    key: "upscale",
                                    label: (
                                        <span className="inline-flex items-center gap-1.5">
                                            <Sparkles className="size-3.5" />
                                            {t("canvas.videoTools.tabs.upscale")}
                                        </span>
                                    ),
                                    children: (
                                        <div className="space-y-4 pt-1">
                                            <div className="space-y-2">
                                                <div className="text-sm font-medium opacity-75">{t("canvas.videoTools.upscaleModel")}</div>
                                                {/* 与图片 / 视频节点同一套「先选模型族 → 再选线路」两级选择器（用户 2026-12-07 第 05 条）。 */}
                                                <ModelChannelPicker
                                                    config={config}
                                                    value={upscaleModel}
                                                    onChange={setUpscaleModel}
                                                    capability="video"
                                                    className="w-full"
                                                    onMissingConfig={onMissingConfig}
                                                    placeholder={t("canvas.videoTools.upscaleModel")}
                                                    resolution={resolution}
                                                />
                                            </div>
                                            <div className="space-y-2">
                                                <div className="text-sm font-medium opacity-75">{t("canvas.videoTools.resolution")}</div>
                                                <Segmented
                                                    block
                                                    value={resolution}
                                                    options={upscaleResolutionOptions.map((item) => ({ label: item.label, value: item.value }))}
                                                    onChange={(value) => setResolution(value as VideoUpscaleResolution)}
                                                    disabled={busy || Boolean(lockedResolution)}
                                                />
                                            </div>
                                            <div className="rounded-xl border px-3 py-2 text-xs leading-5 opacity-70">
                                                {lockedResolution
                                                    ? t("canvas.videoTools.upscaleResolutionLocked", { resolution: lockedResolution })
                                                    : t("canvas.videoTools.upscaleHint")}
                                            </div>
                                            <div className="flex gap-2">
                                                {busy ? (
                                                    <Button size="large" block onClick={cancelBusy}>
                                                        {t("common.cancel")}
                                                    </Button>
                                                ) : null}
                                                <Button type="primary" size="large" block icon={<Clapperboard className="size-4" />} loading={busy} onClick={() => void runUpscale()}>
                                                    {t("canvas.videoTools.upscaleAction")}
                                                </Button>
                                            </div>
                                        </div>
                                    ),
                                },
                                {
                                    key: "scale",
                                    label: (
                                        <span className="inline-flex items-center gap-1.5">
                                            <Scaling className="size-3.5" />
                                            {t("canvas.videoTools.tabs.scale")}
                                        </span>
                                    ),
                                    children: (
                                        <div className="space-y-4 pt-1">
                                            <div className="space-y-2">
                                                <div className="text-sm font-medium opacity-75">{t("canvas.videoTools.scalePercent")}</div>
                                                <Segmented
                                                    block
                                                    value={scalePercent}
                                                    options={VIDEO_SCALE_PERCENTAGES.map((item) => ({ label: `${item}%`, value: item }))}
                                                    onChange={(value) => setScalePercent(value as VideoScalePercentage)}
                                                    disabled={busy}
                                                />
                                                <div className="flex justify-between text-xs opacity-70">
                                                    <span>{t("canvas.videoTools.scaleOutput")}</span>
                                                    <span className="font-semibold">
                                                        {scaleTarget || t("canvas.videoTools.scaleUnknownSize")}
                                                    </span>
                                                </div>
                                            </div>
                                            <div className="rounded-xl border px-3 py-2 text-sm">
                                                {busy && progress > 0 ? (
                                                    <div className="flex justify-between">
                                                        <span className="opacity-60">{t("canvas.videoTools.progress")}</span>
                                                        <span className="font-semibold">{Math.round(progress * 100)}%</span>
                                                    </div>
                                                ) : (
                                                    <span className="text-xs leading-5 opacity-70">{t("canvas.videoTools.scaleHint")}</span>
                                                )}
                                            </div>
                                            <Button type="primary" size="large" block icon={<Scaling className="size-4" />} loading={busy} onClick={() => void runScale()}>
                                                {t("canvas.videoTools.scaleAction")}
                                            </Button>
                                        </div>
                                    ),
                                },
                            ]}
                        />
                    </div>
                </div>
            </div>
        </Modal>
    );
}
