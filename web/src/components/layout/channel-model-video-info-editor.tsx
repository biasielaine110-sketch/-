import { Button, Input, Modal } from "antd";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { defaultDurationByResolution, formatVideoModelInfoDetail, inferVideoModelInfo, resolveVideoModelInfo, splitVideoResolutions } from "@/lib/canvas/video-model-info";
import { normalizeChannelModelVideoInfo, type ChannelModel, type ChannelModelVideoInfo } from "@/stores/use-config-store";

/**
 * 渠道编辑器里给生视频模型手填规格。
 * 占位符显示目录默认值；留空 = 继续用默认；填了就覆盖对应字段。
 */
export function ChannelModelVideoInfoEditor({
    open,
    model,
    baseUrl = "",
    onSave,
    onClose,
}: {
    open: boolean;
    model: ChannelModel | null;
    baseUrl?: string;
    onSave: (info: ChannelModelVideoInfo | undefined) => void;
    onClose: () => void;
}) {
    const { t } = useTranslation();
    const [draft, setDraft] = useState<ChannelModelVideoInfo>({});

    const inferred = useMemo(() => (model ? inferVideoModelInfo(model.name, model.baseUrl || baseUrl) : {}), [model, baseUrl]);

    useEffect(() => {
        if (!open || !model) return;
        // 打开时：已有手填用手动值，缺的用目录默认预填，方便直接改。
        setDraft({
            resolution: model.videoInfo?.resolution || inferred.resolution || "",
            duration: model.videoInfo?.duration || inferred.duration || "",
            durationByResolution: defaultDurationByResolution(
                model.videoInfo?.resolution || inferred.resolution || "",
                model.videoInfo?.duration || inferred.duration || "",
                model.videoInfo?.durationByResolution,
            ),
            ratios: model.videoInfo?.ratios || inferred.ratios || "",
            eta: model.videoInfo?.eta || "",
            note: model.videoInfo?.note || "",
        });
    }, [open, model, inferred.resolution, inferred.duration, inferred.ratios]);
    const draftResolutions = splitVideoResolutions(draft.resolution);
    const preview = useMemo(() => {
        if (!model) return "";
        return formatVideoModelInfoDetail(
            resolveVideoModelInfo(
                {
                    name: model.name,
                    capability: "video",
                    videoInfo: normalizeChannelModelVideoInfo(draft),
                },
                model.baseUrl || baseUrl,
            ),
        );
    }, [draft, model]);

    if (!model) return null;

    return (
        <Modal
            open={open}
            title={t("config.channelEditor.videoInfoTitle")}
            onCancel={onClose}
            destroyOnHidden
            footer={[
                <Button
                    key="clear"
                    onClick={() => {
                        onSave(undefined);
                        onClose();
                    }}
                >
                    {t("config.channelEditor.videoInfoClear")}
                </Button>,
                <Button key="cancel" onClick={onClose}>
                    {t("common.cancel")}
                </Button>,
                <Button
                    key="ok"
                    type="primary"
                    onClick={() => {
                        onSave(normalizeChannelModelVideoInfo(draft));
                        onClose();
                    }}
                >
                    {t("common.save")}
                </Button>,
            ]}
        >
            <p className="mb-3 text-xs text-stone-500">{t("config.channelEditor.videoInfoHint", { model: model.name })}</p>
            <div className="space-y-3">
                <label className="block">
                    <span className="mb-1 block text-sm font-medium">{t("config.channelEditor.videoInfoResolution")}</span>
                    <Input
                        value={draft.resolution || ""}
                        placeholder={inferred.resolution || t("config.channelEditor.videoInfoResolutionPh")}
                        onChange={(event) =>
                            setDraft((current) => {
                                const resolution = event.target.value;
                                return {
                                    ...current,
                                    resolution,
                                    durationByResolution: defaultDurationByResolution(resolution, current.duration || "", current.durationByResolution),
                                };
                            })
                        }
                    />
                </label>
                <label className="block">
                    <span className="mb-1 block text-sm font-medium">{t("config.channelEditor.videoInfoDuration")}</span>
                    <Input
                        value={draft.duration || ""}
                        placeholder={inferred.duration || t("config.channelEditor.videoInfoDurationPh")}
                        onChange={(event) =>
                            setDraft((current) => {
                                const duration = event.target.value;
                                return {
                                    ...current,
                                    duration,
                                    durationByResolution: defaultDurationByResolution(current.resolution || "", duration, current.durationByResolution),
                                };
                            })
                        }
                    />
                </label>
                {draftResolutions.length > 1 ? (
                    <div className="space-y-2">
                        <div>
                            <span className="block text-sm font-medium">{t("config.channelEditor.videoInfoDurationByResolution")}</span>
                            <span className="text-xs text-stone-500">{t("config.channelEditor.videoInfoDurationByResolutionHint")}</span>
                        </div>
                        {draftResolutions.map((resolution) => (
                            <label key={resolution} className="flex items-center gap-3">
                                <span className="w-16 shrink-0 text-xs text-stone-500">{resolution}</span>
                                <Input
                                    value={draft.durationByResolution?.[resolution] || draft.duration || ""}
                                    placeholder={draft.duration || inferred.duration || t("config.channelEditor.videoInfoDurationPh")}
                                    onChange={(event) =>
                                        setDraft((current) => ({
                                            ...current,
                                            durationByResolution: { ...(current.durationByResolution || {}), [resolution]: event.target.value },
                                        }))
                                    }
                                />
                            </label>
                        ))}
                    </div>
                ) : null}
                <label className="block">
                    <span className="mb-1 block text-sm font-medium">{t("config.channelEditor.videoInfoRatios")}</span>
                    <Input
                        value={draft.ratios || ""}
                        placeholder={inferred.ratios || t("config.channelEditor.videoInfoRatiosPh")}
                        onChange={(event) => setDraft((current) => ({ ...current, ratios: event.target.value }))}
                    />
                </label>
                <label className="block">
                    <span className="mb-1 block text-sm font-medium">{t("config.channelEditor.videoInfoEta")}</span>
                    <Input
                        value={draft.eta || ""}
                        placeholder={t("config.channelEditor.videoInfoEtaPh")}
                        onChange={(event) => setDraft((current) => ({ ...current, eta: event.target.value }))}
                    />
                </label>
                <label className="block">
                    <span className="mb-1 block text-sm font-medium">{t("config.channelEditor.videoInfoNote")}</span>
                    <Input.TextArea
                        value={draft.note || ""}
                        placeholder={t("config.channelEditor.videoInfoNotePh")}
                        autoSize={{ minRows: 2, maxRows: 4 }}
                        onChange={(event) => setDraft((current) => ({ ...current, note: event.target.value }))}
                    />
                </label>
            </div>
            {preview ? (
                <div className="mt-3 rounded-lg border border-stone-200 px-3 py-2 text-xs text-stone-600 dark:border-stone-700 dark:text-stone-300">
                    <div className="mb-0.5 opacity-60">{t("config.channelEditor.videoInfoPreview")}</div>
                    <div className="break-words">{preview}</div>
                </div>
            ) : null}
        </Modal>
    );
}
