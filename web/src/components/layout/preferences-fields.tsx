import { Button, Form, Input, Segmented, Select, Switch } from "antd";
import { GripVertical, Plus, Trash2 } from "lucide-react";
import { nanoid } from "nanoid";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { CanvasFindReplaceTextArea } from "@/components/canvas/canvas-find-replace-textarea";
import { ConfigPasswordModal } from "@/components/layout/config-password-modal";
import { useGateUnlocked, useLibraryGateId } from "@/lib/gate-unlock";
import { useAccountStore } from "@/stores/use-account-store";
import { canEditSystemConfig } from "@/lib/billing-runtime";
import { ModelChannelPicker } from "@/components/canvas/model-channel-picker";
import { MOCHIANI_ASPECT_RATIO_OPTIONS, resolveMochianiPreference, type MochianiPreference } from "@/constant/mochiani-video";
import { defaultTextPrompts, isTextPromptEnabled } from "@/constant/text-prompt-library";
import { useOrderDrag } from "@/hooks/use-order-drag";
import { audioFormatOptions, audioVoiceOptions, normalizeAudioSpeedValue } from "@/lib/audio-generation";
import { resolveModelForCapability, useConfigStore, type ApiTransport, type ModelCapability, type TextPromptEntry } from "@/stores/use-config-store";
import { usePersonalPromptLibraryStore } from "@/stores/use-personal-prompt-library-store";

type ModelGroup = {
    capability: ModelCapability;
    modelKey: "imageModel" | "videoModel" | "textModel" | "audioModel";
    labelKey: string;
};

const EMPTY_PERSONAL_PROMPTS: TextPromptEntry[] = [];

const modelGroups: ModelGroup[] = [
    { capability: "image", modelKey: "imageModel", labelKey: "config.preferences.defaultImageModel" },
    { capability: "video", modelKey: "videoModel", labelKey: "config.preferences.defaultVideoModel" },
    { capability: "text", modelKey: "textModel", labelKey: "config.preferences.defaultTextModel" },
    { capability: "audio", modelKey: "audioModel", labelKey: "config.preferences.defaultAudioModel" },
];

function normalizeImageCount(value: string) {
    return String(Math.max(1, Math.min(15, Math.floor(Math.abs(Number(value)) || 3))));
}

/** 默认模型：管理员可改并同步；普通账户只读跟随管理员。 */
export function ModelPreferencesFields() {
    const { t } = useTranslation();
    const config = useConfigStore((state) => state.config);
    const updateConfig = useConfigStore((state) => state.updateConfig);
    const role = useAccountStore((state) => state.user?.role);
    const readOnly = role === "user";

    return (
        <Form layout="vertical" requiredMark={false}>
            <div className="mb-2 text-sm font-semibold">{t("config.preferences.defaultModels")}</div>
            {readOnly ? <div className="mb-3 text-xs text-stone-500">{t("config.preferences.defaultModelsSynced")}</div> : null}
            {/* 两列宽字段：四列会把模型名、渠道和单价挤成竖排。字号跟表单控件对齐，不再用 20px 舒适档。 */}
            <div className="mb-4 grid gap-4 md:grid-cols-2">
                {modelGroups.map((group) => (
                    <Form.Item key={group.modelKey} label={t(group.labelKey)} className="mb-0">
                        <ModelChannelPicker
                            config={config}
                            value={resolveModelForCapability(config, config[group.modelKey], group.capability)}
                            onChange={(model) => {
                                if (readOnly) return;
                                updateConfig(group.modelKey, model);
                            }}
                            capability={group.capability}
                            className="w-full min-w-0"
                            buttonClassName="!h-10 w-full !rounded-xl !px-3"
                            placement="bottomLeft"
                            disabled={readOnly}
                        />
                    </Form.Item>
                ))}
            </div>
        </Form>
    );
}

export function PreferencesFields() {
    const { t } = useTranslation();
    const config = useConfigStore((state) => state.config);
    const updateConfig = useConfigStore((state) => state.updateConfig);
    const role = useAccountStore((state) => state.user?.role);
    if (role === "user" || !canEditSystemConfig()) return <PersonalPreferencesFields />;
    return (
        <>
            <ModelPreferencesFields />
            <Form layout="vertical" requiredMark={false}>
                <Form.Item label={t("config.preferences.apiTransport")} extra={t("config.preferences.apiTransportDescription")} className="mb-6">
                    <Segmented
                        block
                        value={config.apiTransport || "proxy"}
                        options={[
                            { label: t("config.preferences.apiTransportProxy"), value: "proxy" },
                            { label: t("config.preferences.apiTransportDirect"), value: "direct" },
                        ]}
                        onChange={(value) => updateConfig("apiTransport", value as ApiTransport)}
                    />
                </Form.Item>
            <div className="mb-2 text-sm font-semibold">{t("config.preferences.generation")}</div>
            <div className="grid gap-4 md:grid-cols-4">
                <Form.Item label={t("config.preferences.canvasImageCount")} extra={t("config.preferences.canvasImageCountDescription")} className="mb-4">
                    <Input
                        type="number"
                        min={1}
                        max={15}
                        value={config.canvasImageCount}
                        onChange={(event) => updateConfig("canvasImageCount", event.target.value)}
                        onBlur={(event) => updateConfig("canvasImageCount", normalizeImageCount(event.target.value))}
                    />
                </Form.Item>
                <Form.Item label={t("config.preferences.audioVoice")} className="mb-4">
                    <Select value={config.audioVoice} options={audioVoiceOptions} onChange={(value) => updateConfig("audioVoice", value)} />
                </Form.Item>
                <Form.Item label={t("config.preferences.audioFormat")} className="mb-4">
                    <Select value={config.audioFormat} options={audioFormatOptions} onChange={(value) => updateConfig("audioFormat", value)} />
                </Form.Item>
                <Form.Item label={t("config.preferences.audioSpeed")} className="mb-4">
                    <Input
                        type="number"
                        min={0.25}
                        max={4}
                        step={0.05}
                        value={config.audioSpeed}
                        onChange={(event) => updateConfig("audioSpeed", event.target.value)}
                        onBlur={(event) => updateConfig("audioSpeed", normalizeAudioSpeedValue(event.target.value))}
                    />
                </Form.Item>
            </div>
            <Form.Item label={t("config.preferences.audioInstructions")} className="mb-4">
                <CanvasFindReplaceTextArea rows={2} value={config.audioInstructions} resetKey="audio-instructions" placeholder={t("config.preferences.audioInstructionsPlaceholder")} onChange={(value) => updateConfig("audioInstructions", value)} />
            </Form.Item>
            <Form.Item label={t("config.preferences.systemPrompt")} className="mb-6">
                <CanvasFindReplaceTextArea rows={4} value={config.systemPrompt} resetKey="system-prompt" placeholder={t("config.preferences.systemPromptPlaceholder")} onChange={(value) => updateConfig("systemPrompt", value)} />
            </Form.Item>
            <Form.Item label={t("config.preferences.cursorApiKey")} className="mb-2" extra={t("config.preferences.cursorApiKeyHint")}>
                <Input.Password
                    value={config.cursorApiKey || ""}
                    placeholder={t("config.preferences.cursorApiKeyPlaceholder")}
                    autoComplete="off"
                    onChange={(event) => updateConfig("cursorApiKey", event.target.value)}
                />
            </Form.Item>
            <Form.Item label={t("config.preferences.cursorAgentModel")} className="mb-6">
                <Input
                    value={config.cursorAgentModel || "composer-2.5"}
                    placeholder="composer-2.5"
                    onChange={(event) => updateConfig("cursorAgentModel", event.target.value)}
                />
            </Form.Item>
            <MochianiPreferenceForm value={config.mochiani} onChange={(mochiani) => updateConfig("mochiani", mochiani)} />
            </Form>
            <LibraryAccess />
        </>
    );
}

/**
 * MochiAni 生视频偏好（用户 2026-11-10 第 03 条）。
 *
 * 存的是「铺链路建 MochiAni 节点时的预填值」：模型 / 线路 / 生成模式 / 画幅 / 自由参数。
 * 为什么不做成下拉：MochiAni 的模型目录只在**本机桥**里（`/api/models`），配置面板拿不到，
 * 硬去拉一次还得依赖用户当时开没开桥。所以这里让用户填**桥里看到的那个名字**（节点窗口的模型
 * 下拉里就有），留空则节点自己读 —— 配置面板在桥没开时也永远可用。
 *
 * 参数用 JSON 文本框：MochiAni 的参数表是「模型 / 线路决定的可选集」，写死几个 input 一定会漏；
 * 解析失败时**保留上一次可用的值**（不清空、不抛错），只是把边框标红 + 提示。
 */
function MochianiPreferenceForm({ value, onChange }: { value?: MochianiPreference; onChange: (next: MochianiPreference) => void }) {
    const { t } = useTranslation();
    const pref = resolveMochianiPreference({ mochiani: value });
    const paramsText = JSON.stringify(pref.params || {}, null, 2);
    const [paramsDraft, setParamsDraft] = useState(paramsText);
    const [paramsError, setParamsError] = useState("");

    // 外部改动（导入配置 / 恢复默认 / 另一个标签页写入）时把草稿同步过来；草稿自己还没提交时不打断。
    useEffect(() => {
        setParamsDraft((current) => (parseMochianiParams(current) ? paramsText : current));
    }, [paramsText]);

    const patch = (next: Partial<MochianiPreference>) => onChange({ ...pref, ...next });

    return (
        <div className="mb-6">
            <div className="mb-1 text-sm font-semibold">{t("config.preferences.mochianiTitle")}</div>
            <div className="mb-3 text-xs opacity-60">{t("config.preferences.mochianiDescription")}</div>
            <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
                <Form.Item label={t("config.preferences.mochianiModel")} className="mb-0">
                    <Input value={pref.modelKey} placeholder={t("config.preferences.mochianiModelPlaceholder")} onChange={(event) => patch({ modelKey: event.target.value })} />
                </Form.Item>
                <Form.Item label={t("config.preferences.mochianiChannel")} className="mb-0">
                    <Input value={pref.channelId} placeholder={t("config.preferences.mochianiChannelPlaceholder")} onChange={(event) => patch({ channelId: event.target.value })} />
                </Form.Item>
                <Form.Item label={t("config.preferences.mochianiCategory")} className="mb-0">
                    <Select
                        value={pref.videoCategory}
                        onChange={(videoCategory: string) => patch({ videoCategory })}
                        options={[
                            { value: "", label: t("config.preferences.mochianiCategoryAuto") },
                            { value: "11", label: `${t("config.preferences.mochianiCategoryAll")} (11)` },
                            { value: "3", label: `${t("config.preferences.mochianiCategoryMulti")} (3)` },
                            { value: "1", label: `${t("config.preferences.mochianiCategoryFrames")} (1)` },
                            { value: "9", label: `${t("config.preferences.mochianiCategoryText")} (9)` },
                        ]}
                    />
                </Form.Item>
                <Form.Item label={t("config.preferences.mochianiAspect")} extra={t("config.preferences.mochianiAspectHint")} className="mb-0">
                    <Select value={pref.aspectRatio} onChange={(aspectRatio: string) => patch({ aspectRatio })} options={MOCHIANI_ASPECT_RATIO_OPTIONS.map((item) => ({ value: item, label: item }))} />
                </Form.Item>
            </div>
            <Form.Item label={t("config.preferences.mochianiParams")} className="mt-4 mb-0" validateStatus={paramsError ? "error" : undefined} help={paramsError || undefined}>
                <CanvasFindReplaceTextArea
                    rows={3}
                    value={paramsDraft}
                    resetKey="mochiani-params"
                    placeholder={t("config.preferences.mochianiParamsPlaceholder")}
                    onChange={(next) => {
                        setParamsDraft(next);
                        const parsed = parseMochianiParams(next);
                        if (!parsed) {
                            setParamsError(t("config.preferences.mochianiParamsInvalid"));
                            return;
                        }
                        setParamsError("");
                        patch({ params: parsed });
                    }}
                />
            </Form.Item>
        </div>
    );
}

/** JSON 文本 → 参数对象；不是对象 / 含非字符串值 / 语法错 → `null`（调用方保留旧值）。 */
function parseMochianiParams(text: string): Record<string, string> | null {
    const raw = text.trim();
    if (!raw) return {};
    try {
        const parsed = JSON.parse(raw) as unknown;
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
        const entries = Object.entries(parsed as Record<string, unknown>);
        if (entries.some(([, value]) => typeof value !== "string")) return null;
        return Object.fromEntries(entries.map(([key, value]) => [key, String(value)]));
    } catch {
        return null;
    }
}

export function PersonalPreferencesFields() {
    return <><ModelPreferencesFields /><PersonalPromptLibraryFields /><LibraryAccess readOnly /></>;
}

function PersonalPromptLibraryFields() {
    const { t } = useTranslation();
    const userId = useAccountStore((state) => state.user?.role === "user" ? state.user.id : "");
    const prompts = usePersonalPromptLibraryStore((state) => userId ? state.libraries[userId] || EMPTY_PERSONAL_PROMPTS : EMPTY_PERSONAL_PROMPTS);
    const setLibrary = usePersonalPromptLibraryStore((state) => state.setLibrary);
    if (!userId) return null;
    return (
        <section className="mb-6 border-t border-stone-200 pt-4 dark:border-stone-700">
            <div className="mb-3 text-sm font-semibold">{t("canvas.personalPromptLibrary.title")}</div>
            <TextPromptLibraryPreferences prompts={prompts} onChange={(items) => setLibrary(userId, items)} />
        </section>
    );
}

function LibraryAccess({ readOnly = false }: { readOnly?: boolean }) {
    const { t } = useTranslation();
    const gateId = useLibraryGateId();
    const [pending, setPending] = useState<string | null>(null);
    const unlocked = useGateUnlocked(gateId);
    const prompts = useConfigStore((state) => unlocked ? state.config.textPrompts : undefined);
    const updateConfig = useConfigStore((state) => state.updateConfig);
    if (!unlocked) {
        if (readOnly) return null;
        return (
            <>
                <Button onClick={() => setPending(gateId)}>{t("canvas.textPromptLibrary.manage")}</Button>
                <ConfigPasswordModal key={gateId} open={pending === gateId} gateId={gateId} title={t("canvas.textPromptLibrary.passwordTitle")}
                    hint={t("canvas.textPromptLibrary.passwordTitle")} onCancel={() => setPending(null)} onUnlock={() => setPending(null)} />
            </>
        );
    }
    if (!readOnly) return <TextPromptLibraryPreferences prompts={prompts || []} onChange={(items) => updateConfig("textPrompts", items)} />;
    const visible = (prompts || []).filter(isTextPromptEnabled);
    return (
        <section className="space-y-3 border-t border-stone-200 pt-4 dark:border-stone-700">
            <h3 className="text-sm font-semibold">{t("canvas.textPromptLibrary.title")}</h3>
            {visible.length === 0 && <p>{t("canvas.textPromptLibrary.empty")}</p>}
            {visible.map((item) => (
                <details key={item.id} className="rounded-lg border border-stone-200 p-3 dark:border-stone-700">
                    <summary className="cursor-pointer font-medium">{item.title}</summary>
                    <div className="mt-2 select-text whitespace-pre-wrap break-words text-sm">{item.content}</div>
                </details>
            ))}
        </section>
    );
}

function TextPromptLibraryPreferences({ prompts, onChange }: { prompts: TextPromptEntry[]; onChange: (prompts: TextPromptEntry[]) => void }) {
    const { t } = useTranslation();

    const updatePrompt = (id: string, patch: Partial<TextPromptEntry>) => {
        onChange(prompts.map((item) => (item.id === id ? { ...item, ...patch } : item)));
    };

    const addPrompt = () => {
        onChange([
            ...prompts,
            {
                id: nanoid(8),
                title: t("config.preferences.textPromptNewTitle"),
                content: "",
            },
        ]);
    };

    const removePrompt = (id: string) => onChange(prompts.filter((item) => item.id !== id));

    const resetDefaults = () => onChange(defaultTextPrompts.map((item) => ({ ...item })));

    const movePrompt = (from: number, to: number) => {
        if (to < 0 || to >= prompts.length || from === to) return;
        const next = [...prompts];
        const [item] = next.splice(from, 1);
        next.splice(to, 0, item);
        onChange(next);
    };

    const reorderPrompts = (fromId: string, toId: string) => {
        if (!fromId || !toId || fromId === toId) return;
        const fromIndex = prompts.findIndex((item) => item.id === fromId);
        const toIndex = prompts.findIndex((item) => item.id === toId);
        movePrompt(fromIndex, toIndex);
    };

    // 同上：指针事件排序，避免 HTML5 drag 在拖起瞬间被 React 重渲染取消。
    const promptDrag = useOrderDrag(reorderPrompts);

    return (
        <div className="mb-0">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <div>
                    <div className="text-sm font-semibold">{t("config.preferences.textPromptLibrary")}</div>
                    <div className="mt-0.5 text-xs text-stone-500">{t("config.preferences.textPromptLibraryDescription")}</div>
                    <div className="mt-0.5 text-xs text-stone-500">{t("config.preferences.textPromptReorderHint")}</div>
                </div>
                <div className="flex gap-2">
                    <Button size="small" onClick={resetDefaults}>
                        {t("config.preferences.textPromptReset")}
                    </Button>
                    <Button size="small" type="primary" icon={<Plus className="size-3.5" />} onClick={addPrompt}>
                        {t("config.preferences.textPromptAdd")}
                    </Button>
                </div>
            </div>
            <div className="space-y-3">
                {prompts.length ? (
                    prompts.map((prompt, index) => {
                        const dragging = promptDrag.draggingId === prompt.id;
                        const isDropTarget = promptDrag.dragOverId === prompt.id && Boolean(promptDrag.draggingId);
                        return (
                        <div
                            key={prompt.id}
                            {...promptDrag.rowProps(prompt.id)}
                            className={`rounded-lg border p-3 transition-colors dark:border-stone-800 ${
                                dragging ? "opacity-50" : ""
                            } ${isTextPromptEnabled(prompt) ? "" : "opacity-60"} ${
                                isDropTarget
                                    ? "border-sky-400 bg-sky-50 dark:border-sky-500 dark:bg-sky-950/40"
                                    : "border-stone-200"
                            }`}
                        >
                            <div className="mb-2 flex flex-wrap items-center gap-2">
                                <span
                                    className="inline-flex shrink-0 cursor-grab touch-none text-stone-400 active:cursor-grabbing"
                                    title={t("config.preferences.textPromptDragHandle")}
                                    aria-label={t("config.preferences.textPromptDragHandle")}
                                    {...promptDrag.handleProps(prompt.id)}
                                >
                                    <GripVertical className="size-4" />
                                </span>
                                <span className="w-6 shrink-0 text-center text-xs text-stone-400 tabular-nums">{index + 1}</span>
                                <Input
                                    className="min-w-0 flex-1"
                                    value={prompt.title}
                                    placeholder={t("config.preferences.textPromptTitlePlaceholder")}
                                    onChange={(event) => updatePrompt(prompt.id, { title: event.target.value })}
                                />
                                <Button size="small" disabled={index === 0} title={t("config.preferences.textPromptMoveTop")} onClick={() => movePrompt(index, 0)}>
                                    ⇈                                </Button>
                                <Button size="small" disabled={index === 0} title={t("config.preferences.textPromptMoveUp")} onClick={() => movePrompt(index, index - 1)}>
                                    ↑                                </Button>
                                <Button size="small" disabled={index === prompts.length - 1} title={t("config.preferences.textPromptMoveDown")} onClick={() => movePrompt(index, index + 1)}>
                                    ↓                                </Button>
                                <Button
                                    size="small"
                                    disabled={index === prompts.length - 1}
                                    title={t("config.preferences.textPromptMoveBottom")}
                                    onClick={() => movePrompt(index, prompts.length - 1)}
                                >
                                    ⇊                                </Button>
                                <Switch
                                    size="small"
                                    checked={isTextPromptEnabled(prompt)}
                                    onChange={(checked) => updatePrompt(prompt.id, { enabled: checked ? undefined : false })}
                                    checkedChildren={t("config.preferences.textPromptEnabled")}
                                    unCheckedChildren={t("config.preferences.textPromptDisabled")}
                                    title={isTextPromptEnabled(prompt) ? t("config.preferences.textPromptDisableTitle") : t("config.preferences.textPromptEnableTitle")}
                                />
                                <Button size="small" danger icon={<Trash2 className="size-3.5" />} onClick={() => removePrompt(prompt.id)} />
                            </div>
                            <CanvasFindReplaceTextArea
                                rows={3}
                                value={prompt.content}
                                resetKey={prompt.id}
                                placeholder={t("config.preferences.textPromptContentPlaceholder")}
                                onChange={(content) => updatePrompt(prompt.id, { content })}
                            />
                        </div>
                        );
                    })
                ) : (
                    <div className="rounded-lg border border-dashed border-stone-200 px-3 py-6 text-center text-sm text-stone-500 dark:border-stone-800">{t("config.preferences.textPromptEmpty")}</div>
                )}
            </div>
        </div>
    );
}
