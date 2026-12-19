import { App, Button, Checkbox, Form, Input, Modal, Progress, Segmented, Select, Switch, Tabs } from "antd";
import { Download, FileUp, FolderOpen, GripVertical, HardDrive, Pencil, Plus, Trash2, Upload } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { nanoid } from "nanoid";

import { ACCESS_GATE_PASSWORD } from "@/lib/access-gate";

/** 打开配置前的固定口令（仅前端门禁，防误触/随手打开）。站点访问密码与它同源，见 `lib/access-gate.ts`。 */
export const CONFIG_GATE_PASSWORD = ACCESS_GATE_PASSWORD;

// 口令弹窗单独成模块（见 config-password-modal.tsx）——画布那侧只引它，别再被拽进整块配置面板。
import { ConfigPasswordModal } from "@/components/layout/config-password-modal";

import { ModelPicker } from "@/components/model-picker";
import { CanvasFindReplaceTextArea } from "@/components/canvas/canvas-find-replace-textarea";
import { ChannelEditorDrawer } from "@/components/layout/channel-editor-drawer";
import { exportAppConfig, importAppConfig } from "@/services/config-file";
import { syncAdminChannels } from "@/lib/billing-client";
import { useAccountStore } from "@/stores/use-account-store";
import { exportAppBackup, importAppBackup } from "@/services/backup-restore";
import { listIndexedDbImageEntries, removeIndexedDbImages } from "@/services/image-storage";
import { listIndexedDbMediaEntries, removeIndexedDbMedia } from "@/services/file-storage";
import {
    bindLocalMediaLibraryDirectory,
    clearLocalMediaLibraryBinding,
    getLocalMediaLibraryMeta,
    hasLocalMediaBlob,
    migrateIndexedDbBlobsToLocalLibrary,
    requestLocalMediaLibraryAccess,
    supportsLocalMediaLibrary,
    type LocalMediaLibraryMeta,
    type LocalMediaMigrateProgress,
} from "@/services/local-media-library";
import {
    clearJianyingDirectWriteConfig,
    JIANYING_DRAFT_ROOT_HINT,
    looksLikeAbsoluteDraftRoot,
    pickJianyingDraftRoot,
    readJianyingDirectWriteStatus,
    saveJianyingRootPath,
    storeJianyingRoot,
    supportsJianyingDirectWrite,
} from "@/lib/canvas/jianying-direct";
import { audioFormatOptions, audioVoiceOptions, normalizeAudioSpeedValue } from "@/lib/audio-generation";
import { parseCanvasAgentSources } from "@/constant/canvas-agents";
import { localSkillPackDisplayName, parseSkillSources } from "@/lib/chat-skill-pack";
import { listChatSkills, orderChatSkillsById } from "@/lib/chat-skills";
import { useOrderDrag } from "@/hooks/use-order-drag";
import { CONFIG_GATE_ID, isGateUnlocked, markGateUnlocked } from "@/lib/gate-unlock";
import { defaultTextPrompts, isTextPromptEnabled } from "@/constant/text-prompt-library";
import { MOCHIANI_ASPECT_RATIO_OPTIONS, resolveMochianiPreference, type MochianiPreference } from "@/constant/mochiani-video";
import { useCanvasAgentsStore } from "@/stores/use-canvas-agents-store";
import { useChatSkillPacksStore } from "@/stores/use-chat-skill-packs-store";
import {
    channelProtocolSummary,
    createModelChannel,
    findPreferredModelOption,
    isChannelEnabled,
    modelOptionsFromChannels,
    normalizeModelOptionValue,
    selectableModelsByCapability,
    useConfigStore,
    type AiConfig,
    type ApiCallFormat,
    type ApiTransport,
    type ConfigTabKey,
    type ModelCapability,
    type ModelChannel,
    type TextPromptEntry,
} from "@/stores/use-config-store";

const SKILL_IMPORT_READABLE_RE = /\.(json|md|markdown|txt)$/i;
const SKILL_IMPORT_STANDALONE_RE = /\.(json|md|markdown)$/i;
const AGENT_IMPORT_READABLE_RE = /\.(json|md|markdown|txt)$/i;
const AGENT_IMPORT_STANDALONE_RE = /\.(json|md|markdown)$/i;

type ModelGroup = {
    capability: ModelCapability;
    modelKey: "imageModel" | "videoModel" | "textModel" | "audioModel";
    labelKey: string;
};

const modelGroups: ModelGroup[] = [
    { capability: "image", modelKey: "imageModel", labelKey: "config.preferences.defaultImageModel" },
    { capability: "video", modelKey: "videoModel", labelKey: "config.preferences.defaultVideoModel" },
    { capability: "text", modelKey: "textModel", labelKey: "config.preferences.defaultTextModel" },
    { capability: "audio", modelKey: "audioModel", labelKey: "config.preferences.defaultAudioModel" },
];

export function AppConfigPanel({ showDoneButton = false, initialTab = "channels" }: { showDoneButton?: boolean; initialTab?: ConfigTabKey }) {
    const { message } = App.useApp();
    const { i18n, t } = useTranslation();
    const configInputRef = useRef<HTMLInputElement>(null);
    const [activeTab, setActiveTab] = useState<ConfigTabKey>(initialTab);
    const [editingChannelId, setEditingChannelId] = useState("");
    const [exportOpen, setExportOpen] = useState(false);
    const [exportIncludeTextPrompts, setExportIncludeTextPrompts] = useState(true);
    const [exporting, setExporting] = useState(false);
    const config = useConfigStore((state) => state.config);
    const updateConfig = useConfigStore((state) => state.updateConfig);
    const shouldPromptContinue = useConfigStore((state) => state.shouldPromptContinue);
    const setConfigDialogOpen = useConfigStore((state) => state.setConfigDialogOpen);
    const clearPromptContinue = useConfigStore((state) => state.clearPromptContinue);
    const editingChannel = config.channels.find((channel) => channel.id === editingChannelId) || null;
    useEffect(() => setActiveTab(initialTab), [initialTab]);

    const saveConfig = (nextConfig: AiConfig) => {
        (Object.keys(nextConfig) as Array<keyof AiConfig>).forEach((key) => updateConfig(key, nextConfig[key]));
        if (useAccountStore.getState().user?.role === "admin") {
            void syncAdminChannels(nextConfig.channels).catch(() => {});
        }
    };

    const finishConfig = () => {
        // A channel counts as configured when the unified API is filled in, or when at least one
        // of its models carries its own independent endpoint + key.
        const ready = config.channels.some(
            (channel) =>
                channel.models.length > 0 &&
                Boolean(channel.baseUrl.trim() || channel.models.some((model) => model.baseUrl?.trim())) &&
                Boolean(channel.apiKey.trim() || channel.models.some((model) => model.apiKey?.trim() || model.apiKeys?.length)),
        );
        setConfigDialogOpen(false);
        if (!ready) return;
        message.success(t(shouldPromptContinue ? "config.savedContinue" : "config.saved"));
        clearPromptContinue();
    };

    const loadConfigFile = async (file: File) => {
        try {
            const result = await importAppConfig(file);
            // 只有文件真的带了技能信息（-1 = 旧版文件没带）才提「已还原」，否则会虚报。
            const hasSkillView = result.skillOrderCount >= 0 || result.skillHiddenCount >= 0;
            const viewKey = result.skillPackSkipped > 0 ? "config.importedSkillViewSkipped" : "config.importedSkillView";
            message.success(
                hasSkillView
                    ? t(viewKey, {
                          skills: result.skillCount,
                          packs: result.skillPackCount,
                          skipped: result.skillPackSkipped,
                          order: Math.max(result.skillOrderCount, 0),
                          hidden: Math.max(result.skillHiddenCount, 0),
                      })
                    : t("config.imported"),
            );
        } catch (error) {
            message.error(error instanceof Error ? error.message : t("config.importFailed"));
        } finally {
            if (configInputRef.current) configInputRef.current.value = "";
        }
    };

    const confirmExportConfig = async () => {
        setExporting(true);
        try {
            const result = await exportAppConfig({ includeTextPrompts: exportIncludeTextPrompts });
            const counts = {
                skills: result.skillCount,
                packs: result.skillPackCount,
                order: result.skillOrderCount,
                hidden: result.skillHiddenCount,
            };
            message.success(
                result.method === "draft"
                    ? t("config.exportedToFolderSkillView", { name: result.fileName, folder: result.folderName || "", ...counts })
                    : t("config.exportedSkillView", counts),
            );
            setExportOpen(false);
        } catch (error) {
            message.error(error instanceof Error ? error.message : t("config.exportFailed"));
        } finally {
            setExporting(false);
        }
    };

    const updateChannels = (channels: ModelChannel[]) => saveConfig(withChannels(config, channels));

    const addChannel = () => {
        const channel = createModelChannel({ name: t("config.channels.numberedName", { count: config.channels.length + 1 }) });
        updateChannels([...config.channels, channel]);
        setEditingChannelId(channel.id);
    };

    const deleteChannel = (id: string) => {
        if (config.channels.length <= 1) {
            message.warning(t("config.channels.keepOne"));
            return;
        }
        updateChannels(config.channels.filter((channel) => channel.id !== id));
    };

    const saveChannel = (channel: ModelChannel) => {
        updateChannels(config.channels.map((item) => (item.id === channel.id ? channel : item)));
    };

    const setChannelEnabled = (id: string, enabled: boolean) => {
        updateChannels(
            config.channels.map((channel) =>
                channel.id === id ? { ...channel, enabled: enabled ? undefined : false } : channel,
            ),
        );
    };

    const reorderChannels = (fromId: string, toId: string) => {
        if (!fromId || !toId || fromId === toId) return;
        const fromIndex = config.channels.findIndex((channel) => channel.id === fromId);
        const toIndex = config.channels.findIndex((channel) => channel.id === toId);
        if (fromIndex < 0 || toIndex < 0 || fromIndex === toIndex) return;
        const next = [...config.channels];
        const [moved] = next.splice(fromIndex, 1);
        next.splice(toIndex, 0, moved);
        updateChannels(next);
    };

    // 排序走指针事件（`useOrderDrag`），不再用 HTML5 drag：原生 drag 在画布 / 弹窗里拖起即被
    // 取消（2026-11-07「渠道模型的小抓手拖不动」）。取舍与根因见 `hooks/use-order-drag.ts`。
    const channelDrag = useOrderDrag(reorderChannels);

    return (
        <>
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-stone-200 pb-3 dark:border-stone-800">
                <div className="text-xs text-stone-500">{t("config.fileSecurity")}</div>
                <div className="flex gap-2">
                    <Button icon={<Upload className="size-4" />} onClick={() => configInputRef.current?.click()}>
                        {t("config.import")}
                    </Button>
                    <Button
                        icon={<Download className="size-4" />}
                        onClick={() => {
                            setExportIncludeTextPrompts(true);
                            setExportOpen(true);
                        }}
                    >
                        {t("config.export")}
                    </Button>
                    <input ref={configInputRef} type="file" accept="application/json,.json" className="hidden" onChange={(event) => event.target.files?.[0] && void loadConfigFile(event.target.files[0])} />
                </div>
            </div>
            <Modal
                title={t("config.exportTitle")}
                open={exportOpen}
                onCancel={() => !exporting && setExportOpen(false)}
                onOk={() => void confirmExportConfig()}
                okText={t("config.exportConfirm")}
                cancelText={t("common.cancel")}
                confirmLoading={exporting}
                destroyOnHidden
            >
                <p className="mb-3 text-sm text-stone-600 dark:text-stone-400">{t("config.exportDescription")}</p>
                <Checkbox checked={exportIncludeTextPrompts} onChange={(event) => setExportIncludeTextPrompts(event.target.checked)}>
                    {t("config.exportIncludeTextPrompts")}
                </Checkbox>
            </Modal>
            <Tabs
                activeKey={activeTab}
                onChange={(key) => setActiveTab(key as ConfigTabKey)}
                items={[
                    {
                        key: "channels",
                        label: t("config.tabs.channels"),
                        children: (
                            <div>
                                <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
                                    <div className="text-xs text-stone-500">
                                        <div>{t("config.channels.description")}</div>
                                        <div className="mt-1">{t("config.channels.reorderHint")}</div>
                                    </div>
                                    <Button type="primary" icon={<Plus className="size-4" />} onClick={addChannel}>
                                        {t("config.channels.add")}
                                    </Button>
                                </div>
                                <div className="space-y-2">
                                    {config.channels.map((channel) => {
                                        const enabled = isChannelEnabled(channel);
                                        const dragging = channelDrag.draggingId === channel.id;
                                        const isDropTarget = channelDrag.dragOverId === channel.id && Boolean(channelDrag.draggingId);
                                        return (
                                        <div
                                            key={channel.id}
                                            {...channelDrag.rowProps(channel.id)}
                                            className={`flex items-center justify-between gap-3 rounded-lg border px-3 py-3 transition-colors dark:border-stone-800 ${
                                                dragging || !enabled ? "opacity-50" : ""
                                            } ${isDropTarget ? "border-sky-400 bg-sky-50 dark:border-sky-500 dark:bg-sky-950/40" : "border-stone-200"}`}
                                        >
                                            <div className="flex min-w-0 flex-1 items-center gap-2">
                                                <span
                                                    className="inline-flex shrink-0 cursor-grab touch-none text-stone-400 active:cursor-grabbing"
                                                    title={t("config.channels.dragHandle")}
                                                    aria-label={t("config.channels.dragHandle")}
                                                    {...channelDrag.handleProps(channel.id)}
                                                >
                                                    <GripVertical className="size-4" />
                                                </span>
                                                <div className="min-w-0">
                                                    <div className={`truncate text-sm font-semibold ${enabled ? "" : "line-through text-stone-400"}`}>{channel.name || t("config.channels.unnamed")}</div>
                                                    <div className="mt-1 truncate text-xs text-stone-500">
                                                        {channelProtocolLabel(channel, t)} · {t("config.channels.modelCount", { count: channel.models.length })} · {channel.baseUrl || t("config.channels.missingUrl")}
                                                    </div>
                                                </div>
                                            </div>
                                            <div className="flex shrink-0 items-center gap-2">
                                                <Switch
                                                    size="small"
                                                    checked={enabled}
                                                    onChange={(checked) => setChannelEnabled(channel.id, checked)}
                                                    checkedChildren={t("config.channels.enabled")}
                                                    unCheckedChildren={t("config.channels.disabled")}
                                                    title={enabled ? t("config.channels.disableTitle") : t("config.channels.enableTitle")}
                                                />
                                                <Button size="small" icon={<Pencil className="size-3.5" />} onClick={() => setEditingChannelId(channel.id)}>
                                                    {t("common.edit")}
                                                </Button>
                                                <Button size="small" danger icon={<Trash2 className="size-3.5" />} onClick={() => deleteChannel(channel.id)} />
                                            </div>
                                        </div>
                                        );
                                    })}
                                </div>
                            </div>
                        ),
                    },
                    {
                        key: "preferences",
                        label: t("config.tabs.preferences"),
                        children: (
                            <Form layout="vertical" requiredMark={false}>
                                <div className="mb-2 text-sm font-semibold">{t("config.preferences.defaultModels")}</div>
                                <div className="mb-4 grid gap-4 md:grid-cols-2 xl:grid-cols-4">
                                    {modelGroups.map((group) => (
                                        <Form.Item key={group.modelKey} label={t(group.labelKey)} className="mb-0">
                                            <ModelPicker config={config} value={config[group.modelKey]} onChange={(model) => updateConfig(group.modelKey, model)} capability={group.capability} fullWidth />
                                        </Form.Item>
                                    ))}
                                </div>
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
                                <TextPromptLibraryPreferences prompts={config.textPrompts || []} onChange={(textPrompts) => updateConfig("textPrompts", textPrompts)} />
                            </Form>
                        ),
                    },
                    {
                        key: "skills",
                        label: t("config.tabs.skills"),
                        children: <ConfigSkillsTab />,
                    },
                    {
                        key: "agents",
                        label: t("config.tabs.agents"),
                        children: <ConfigAgentsTab />,
                    },
                    {
                        key: "backup",
                        label: t("config.tabs.backup"),
                        children: <ConfigBackupTab />,
                    },
                ]}
            />
            {showDoneButton ? (
                <div className="mt-4 flex justify-end">
                    <Button type="primary" onClick={finishConfig}>
                        {t("common.done")}
                    </Button>
                </div>
            ) : null}
            <ChannelEditorDrawer open={Boolean(editingChannel)} channel={editingChannel} onSave={saveChannel} onClose={() => setEditingChannelId("")} />
        </>
    );
}
export function AppConfigModal() {
    const { t } = useTranslation();
    const isConfigOpen = useConfigStore((state) => state.isConfigOpen);
    const configTab = useConfigStore((state) => state.configTab);
    const setConfigDialogOpen = useConfigStore((state) => state.setConfigDialogOpen);
    const [unlocked, setUnlocked] = useState(false);

    useEffect(() => {
        if (!isConfigOpen) setUnlocked(false);
    }, [isConfigOpen]);

    // 7 天内通过过密码就直接进（渲染期同步判断，避免门禁闪一下再消失）。
    // localStorage 不可用时 isGateUnlocked 恒为 false，退化成每次都要输密码。
    const gatePassed = unlocked || isGateUnlocked(CONFIG_GATE_ID);

    const closeConfig = () => {
        setUnlocked(false);
        setConfigDialogOpen(false);
    };

    return (
        <>
            <ConfigPasswordModal
                open={isConfigOpen && !gatePassed}
                gateId={CONFIG_GATE_ID}
                onCancel={closeConfig}
                onUnlock={() => setUnlocked(true)}
            />
            <Modal
                title={
                    <div>
                        <div className="text-lg font-semibold">{t("config.title")}</div>
                        <div className="mt-1 text-xs font-normal text-stone-500">{t("config.modalDescription")}</div>
                    </div>
                }
                open={isConfigOpen && gatePassed}
                width={980}
                centered
                destroyOnHidden
                onCancel={closeConfig}
                styles={{ body: { maxHeight: "72vh", overflowY: "auto", paddingRight: 12 } }}
                footer={null}
            >
                <AppConfigPanel showDoneButton initialTab={configTab} />
            </Modal>
        </>
    );
}

/** 独立配置页用的口令门禁：未解锁时只显示密码框。 */
export function ConfigPasswordGate({ children }: { children: ReactNode }) {
    const { t } = useTranslation();
    const [unlocked, setUnlocked] = useState(() => isGateUnlocked(CONFIG_GATE_ID));
    const [password, setPassword] = useState("");
    const [wrong, setWrong] = useState(false);
    const inputRef = useRef<HTMLInputElement>(null);

    if (unlocked) return <>{children}</>;

    const submit = () => {
        if (password === CONFIG_GATE_PASSWORD) {
            markGateUnlocked(CONFIG_GATE_ID);
            setUnlocked(true);
            setWrong(false);
            return;
        }
        setWrong(true);
        setPassword("");
        inputRef.current?.focus();
    };

    return (
        <div className="mx-auto flex max-w-md flex-col gap-3 rounded-xl border border-stone-200 bg-white p-6 shadow-sm dark:border-stone-800 dark:bg-stone-950">
            <div className="text-base font-semibold">{t("config.passwordTitle")}</div>
            <div className="text-xs text-stone-500">{t("config.passwordHint")}</div>
            <Input.Password
                ref={inputRef as never}
                value={password}
                status={wrong ? "error" : undefined}
                placeholder={t("config.passwordPlaceholder")}
                autoComplete="current-password"
                visibilityToggle={false}
                onChange={(event) => {
                    setPassword(event.target.value);
                    if (wrong) setWrong(false);
                }}
                onPressEnter={submit}
            />
            {wrong ? <div className="text-xs text-red-500">{t("config.passwordWrong")}</div> : null}
            <Button type="primary" onClick={submit}>
                {t("config.passwordConfirm")}
            </Button>
        </div>
    );
}

function withChannels(config: AiConfig, channels: ModelChannel[]): AiConfig {
    const next: AiConfig = {
        ...config,
        channels,
        models: modelOptionsFromChannels(channels),
        baseUrl: channels[0]?.baseUrl || config.baseUrl,
        apiKey: channels[0]?.apiKey || config.apiKey,
        apiFormat: channels[0]?.apiFormat || config.apiFormat,
    };
    return {
        ...next,
        imageModel: pickDefaultModel(next, "image", config.imageModel),
        videoModel: pickDefaultModel(next, "video", config.videoModel),
        textModel: pickDefaultModel(next, "text", config.textModel),
        audioModel: pickDefaultModel(next, "audio", config.audioModel),
    };
}

function pickDefaultModel(config: AiConfig, capability: ModelCapability, current: string) {
    const options = selectableModelsByCapability(config, capability);
    const normalized = normalizeModelOptionValue(current, config.channels);
    if (options.includes(normalized)) return normalized;
    if (capability === "text") {
        const preferred = findPreferredModelOption(config.channels, "text", ["deepseek-flash"]);
        if (preferred && options.includes(preferred)) return preferred;
    }
    return options[0] || "";
}

function normalizeImageCount(value: string) {
    return String(Math.max(1, Math.min(15, Math.floor(Math.abs(Number(value)) || 3))));
}

function apiFormatLabel(apiFormat: ApiCallFormat) {
    if (apiFormat === "gemini") return "Gemini";
    return "OpenAI";
}

function channelProtocolLabel(channel: ModelChannel, t: (key: string) => string) {
    const summary = channelProtocolSummary(channel);
    if (summary === "mixed") return t("config.channels.mixedProtocol");
    return apiFormatLabel(summary);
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

function ConfigSkillsTab() {
    const { message, modal } = App.useApp();
    const { t } = useTranslation();
    const packs = useChatSkillPacksStore((state) => state.packs);
    const upsertPack = useChatSkillPacksStore((state) => state.upsert);
    const setSkillAlias = useChatSkillPacksStore((state) => state.setAlias);
    const uninstallPack = useChatSkillPacksStore((state) => state.uninstall);
    // 与词库同口径：关掉只是从对话节点的技能列表里收起来，技能本身和已勾选的节点都不动。
    const hiddenSkillIds = useChatSkillPacksStore((state) => state.hiddenSkillIds);
    const setSkillHidden = useChatSkillPacksStore((state) => state.setSkillHidden);
    const skillOrder = useChatSkillPacksStore((state) => state.skillOrder);
    const setSkillOrder = useChatSkillPacksStore((state) => state.setSkillOrder);
    // 与对话节点里的技能列表同一份顺序（内置技能也参与排序，这里只是只显示本地包）。
    const orderedPacks = orderChatSkillsById(packs, skillOrder);
    const reorderSkills = (fromId: string, toId: string) => {
        if (!fromId || !toId || fromId === toId) return;
        const ids = listChatSkills().map((skill) => skill.id);
        const from = ids.indexOf(fromId);
        const to = ids.indexOf(toId);
        if (from < 0 || to < 0) return;
        const next = [...ids];
        const [moved] = next.splice(from, 1);
        next.splice(to, 0, moved);
        setSkillOrder(next);
    };
    const skillDrag = useOrderDrag(reorderSkills);
    const skillPackInputRef = useRef<HTMLInputElement>(null);
    const skillFolderInputRef = useRef<HTMLInputElement>(null);

    const importSkillPack = async (fileList: FileList | File[] | null | undefined) => {
        const files = Array.from(fileList || []).filter((file) => SKILL_IMPORT_READABLE_RE.test(file.webkitRelativePath || file.name));
        if (!files.length) {
            message.error(t("config.skills.noReadableFile"));
            return;
        }
        try {
            const sources = await Promise.all(
                files.map(async (file) => ({ path: file.webkitRelativePath || file.name, text: await file.text() })),
            );
            const standalone = sources.length > 1 && sources.every((source) => !source.path.includes("/") && SKILL_IMPORT_STANDALONE_RE.test(source.path));
            const installed = (standalone ? sources.map((source) => parseSkillSources([source])) : [parseSkillSources(sources)]).map((pack) => upsertPack(pack));
            message.success(
                installed.length > 1
                    ? t("config.skills.installedMany", {
                          count: installed.length,
                          names: installed.map((pack) => localSkillPackDisplayName(pack)).join("、"),
                      })
                    : t("config.skills.installed", { name: localSkillPackDisplayName(installed[0]) }),
            );
        } catch (error) {
            message.error(t("config.skills.installFailed", { error: error instanceof Error ? error.message : String(error) }));
        } finally {
            if (skillPackInputRef.current) skillPackInputRef.current.value = "";
            if (skillFolderInputRef.current) skillFolderInputRef.current.value = "";
        }
    };

    const editSkillAlias = (packId: string) => {
        const pack = packs.find((item) => item.id === packId);
        if (!pack) return;
        let nextAlias = pack.alias || "";
        modal.confirm({
            title: t("config.skills.aliasTitle"),
            content: (
                <div className="space-y-2 pt-1">
                    <div className="text-xs text-stone-500">{t("config.skills.aliasHint", { name: pack.name })}</div>
                    <Input
                        autoFocus
                        maxLength={80}
                        defaultValue={nextAlias}
                        placeholder={pack.name}
                        onChange={(event) => {
                            nextAlias = event.target.value;
                        }}
                    />
                </div>
            ),
            okText: t("common.save"),
            cancelText: t("common.cancel"),
            onOk: () => {
                setSkillAlias(packId, nextAlias);
                message.success(t("config.skills.aliasSaved"));
            },
        });
    };

    const removeSkillPack = (packId: string) => {
        modal.confirm({
            title: t("config.skills.uninstallConfirmTitle"),
            content: t("config.skills.uninstallConfirm"),
            okText: t("config.skills.uninstall"),
            cancelText: t("common.cancel"),
            okButtonProps: { danger: true },
            onOk: () => {
                uninstallPack(packId);
                message.success(t("config.skills.removed"));
            },
        });
    };

    return (
        <div>
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0">
                    <div className="text-sm font-semibold">{t("config.skills.title")}</div>
                    <div className="mt-1 text-xs text-stone-500">{t("config.skills.description")}</div>
                    <div className="mt-1 text-xs text-stone-500">{t("config.skills.importHint")}</div>
                </div>
                <div className="flex shrink-0 flex-wrap gap-2">
                    <Button icon={<Upload className="size-4" />} onClick={() => skillPackInputRef.current?.click()}>
                        {t("config.skills.import")}
                    </Button>
                    <Button icon={<FolderOpen className="size-4" />} onClick={() => skillFolderInputRef.current?.click()}>
                        {t("config.skills.importFolder")}
                    </Button>
                    <input
                        ref={skillPackInputRef}
                        type="file"
                        multiple
                        accept="application/json,.json,.skill.json,.md,.markdown,text/markdown"
                        className="hidden"
                        onChange={(event) => void importSkillPack(event.target.files)}
                    />
                    <input
                        ref={skillFolderInputRef}
                        type="file"
                        multiple
                        {...({ webkitdirectory: "", directory: "" } as Record<string, string>)}
                        className="hidden"
                        onChange={(event) => void importSkillPack(event.target.files)}
                    />
                </div>
            </div>
            {orderedPacks.length ? (
                <div className="space-y-2">
                    {orderedPacks.map((pack) => {
                        const displayName = localSkillPackDisplayName(pack);
                        const desc = String(pack.description || "")
                            .replace(/\s+/g, " ")
                            .trim();
                        const hidden = (hiddenSkillIds || []).includes(pack.id);
                        return (
                            <div
                                key={pack.id}
                                {...skillDrag.rowProps(pack.id)}
                                className={`flex items-center justify-between gap-3 rounded-lg border border-stone-200 px-3 py-2.5 transition-opacity dark:border-stone-800 ${
                                    hidden ? "opacity-60" : ""
                                } ${skillDrag.dragOverId === pack.id && skillDrag.draggingId !== pack.id ? "border-sky-400 ring-2 ring-sky-500" : ""}`}
                            >
                                <span
                                    className="shrink-0 cursor-grab touch-none text-stone-400 active:cursor-grabbing"
                                    title={t("config.skills.reorderHint")}
                                    aria-label={t("config.skills.reorderHint")}
                                    {...skillDrag.handleProps(pack.id)}
                                >
                                    <GripVertical className="size-4" />
                                </span>
                                <div className="min-w-0 flex-1">
                                    <div className="flex min-w-0 items-center gap-2">
                                        <div className="truncate text-sm font-semibold" title={displayName}>
                                            {displayName}
                                        </div>
                                        <span className="shrink-0 text-xs text-stone-500">
                                            {pack.kind === "doc" ? t("config.skills.docBadge") : t("config.skills.packBadge")}
                                        </span>
                                    </div>
                                    {pack.alias ? (
                                        <div className="mt-0.5 truncate text-xs text-stone-400" title={pack.name}>
                                            {t("config.skills.originalName", { name: pack.name })}
                                        </div>
                                    ) : null}
                                    {desc ? (
                                        <div className="mt-0.5 truncate text-xs text-stone-500" title={desc}>
                                            {desc}
                                        </div>
                                    ) : null}
                                    <div className="mt-0.5 text-xs text-stone-400">
                                        {pack.id}
                                        {pack.kind === "doc" ? null : ` · ${t("config.skills.toolsCount", { count: pack.tools.length })}`}
                                    </div>
                                </div>
                                <div className="flex shrink-0 items-center gap-1.5">
                                    <Switch
                                        size="small"
                                        checked={!hidden}
                                        onChange={(checked) => setSkillHidden(pack.id, !checked)}
                                        checkedChildren={t("config.skills.visible")}
                                        unCheckedChildren={t("config.skills.hidden")}
                                        title={hidden ? t("config.skills.showTitle") : t("config.skills.hideTitle")}
                                    />
                                    <Button size="small" icon={<Pencil className="size-3.5" />} onClick={() => editSkillAlias(pack.id)}>
                                        {t("config.skills.alias")}
                                    </Button>
                                    <Button size="small" danger icon={<Trash2 className="size-3.5" />} onClick={() => removeSkillPack(pack.id)}>
                                        {t("config.skills.uninstall")}
                                    </Button>
                                </div>
                            </div>
                        );
                    })}
                </div>
            ) : (
                <div className="rounded-lg border border-dashed border-stone-200 px-3 py-8 text-center text-sm text-stone-500 dark:border-stone-800">
                    {t("config.skills.empty")}
                </div>
            )}
            <div className="mt-4 rounded-lg border border-stone-200 bg-stone-50 px-3 py-2.5 text-xs leading-5 text-stone-600 dark:border-stone-800 dark:bg-stone-900/40 dark:text-stone-400">
                <div className="font-semibold text-stone-700 dark:text-stone-300">{t("config.skills.howtoTitle")}</div>
                <div className="mt-1">{t("config.skills.howto")}</div>
            </div>
        </div>
    );
}

function ConfigAgentsTab() {
    const { message, modal } = App.useApp();
    const { t } = useTranslation();
    const agents = useCanvasAgentsStore((state) => state.agents);
    const upsertAgent = useCanvasAgentsStore((state) => state.upsert);
    const uninstallAgent = useCanvasAgentsStore((state) => state.uninstall);
    const agentInputRef = useRef<HTMLInputElement>(null);
    const agentFolderInputRef = useRef<HTMLInputElement>(null);

    const importAgents = async (fileList: FileList | File[] | null | undefined) => {
        const files = Array.from(fileList || []).filter((file) => AGENT_IMPORT_READABLE_RE.test(file.webkitRelativePath || file.name));
        if (!files.length) {
            message.error(t("config.agents.noReadableFile"));
            return;
        }
        try {
            const sources = await Promise.all(
                files.map(async (file) => ({ path: file.webkitRelativePath || file.name, text: await file.text() })),
            );
            const standalone = sources.length > 1 && sources.every((source) => !source.path.includes("/") && AGENT_IMPORT_STANDALONE_RE.test(source.path));
            const installed = (standalone ? sources.map((source) => parseCanvasAgentSources([source])) : [parseCanvasAgentSources(sources)]).map((agent) =>
                upsertAgent(agent),
            );
            message.success(
                installed.length > 1
                    ? t("config.agents.installedMany", { count: installed.length, names: installed.map((agent) => agent.name).join("、") })
                    : t("config.agents.installed", { name: installed[0].name }),
            );
        } catch (error) {
            message.error(t("config.agents.installFailed", { error: error instanceof Error ? error.message : String(error) }));
        } finally {
            if (agentInputRef.current) agentInputRef.current.value = "";
            if (agentFolderInputRef.current) agentFolderInputRef.current.value = "";
        }
    };

    const removeAgent = (agentId: string) => {
        modal.confirm({
            title: t("config.agents.uninstallConfirmTitle"),
            content: t("config.agents.uninstallConfirm"),
            okText: t("config.agents.uninstall"),
            cancelText: t("common.cancel"),
            okButtonProps: { danger: true },
            onOk: () => {
                uninstallAgent(agentId);
                message.success(t("config.agents.removed"));
            },
        });
    };

    return (
        <div>
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0">
                    <div className="text-sm font-semibold">{t("config.agents.title")}</div>
                    <div className="mt-1 text-xs text-stone-500">{t("config.agents.description")}</div>
                    <div className="mt-1 text-xs text-stone-500">{t("config.agents.importHint")}</div>
                </div>
                <div className="flex shrink-0 flex-wrap gap-2">
                    <Button icon={<Upload className="size-4" />} onClick={() => agentInputRef.current?.click()}>
                        {t("config.agents.import")}
                    </Button>
                    <Button icon={<FolderOpen className="size-4" />} onClick={() => agentFolderInputRef.current?.click()}>
                        {t("config.agents.importFolder")}
                    </Button>
                    <input
                        ref={agentInputRef}
                        type="file"
                        multiple
                        accept="application/json,.json,.agent.json,.md,.markdown,text/markdown"
                        className="hidden"
                        onChange={(event) => void importAgents(event.target.files)}
                    />
                    <input
                        ref={agentFolderInputRef}
                        type="file"
                        multiple
                        {...({ webkitdirectory: "", directory: "" } as Record<string, string>)}
                        className="hidden"
                        onChange={(event) => void importAgents(event.target.files)}
                    />
                </div>
            </div>
            {agents.length ? (
                <div className="space-y-2">
                    {agents.map((agent) => (
                        <div key={agent.id} className="flex items-start justify-between gap-3 rounded-lg border border-stone-200 px-3 py-3 dark:border-stone-800">
                            <div className="min-w-0">
                                <div className="truncate text-sm font-semibold">
                                    <span className="mr-1.5">{agent.emoji || "🤖"}</span>
                                    {agent.name}
                                </div>
                                {agent.description ? <div className="mt-1 truncate text-xs text-stone-500">{agent.description}</div> : null}
                                <div className="mt-1 text-xs text-stone-400">
                                    {agent.id}
                                    {` · ${t("config.agents.skillsCount", { count: agent.skillIds.length })}`}
                                    {` · ${t("config.agents.roundsCount", { count: agent.maxToolRounds })}`}
                                </div>
                            </div>
                            <Button size="small" danger icon={<Trash2 className="size-3.5" />} onClick={() => removeAgent(agent.id)}>
                                {t("config.agents.uninstall")}
                            </Button>
                        </div>
                    ))}
                </div>
            ) : (
                <div className="rounded-lg border border-dashed border-stone-200 px-3 py-8 text-center text-sm text-stone-500 dark:border-stone-800">
                    <div>{t("config.agents.empty")}</div>
                    <div className="mt-1 text-xs">{t("config.agents.builtinHint")}</div>
                </div>
            )}
            <div className="mt-4 rounded-lg border border-stone-200 bg-stone-50 px-3 py-2.5 text-xs leading-5 text-stone-600 dark:border-stone-800 dark:bg-stone-900/40 dark:text-stone-400">
                <div className="font-semibold text-stone-700 dark:text-stone-300">{t("config.agents.howtoTitle")}</div>
                <div className="mt-1">{t("config.agents.howto")}</div>
            </div>
        </div>
    );
}

function ConfigBackupTab() {
    const { message, modal } = App.useApp();
    const { t } = useTranslation();
    const inputRef = useRef<HTMLInputElement>(null);

    const handleBackup = async () => {
        try {
            await exportAppBackup();
            message.success(t("config.backup.exported"));
        } catch (error) {
            message.error(error instanceof Error ? error.message : t("config.backup.exportFailed"));
        }
    };

    const handleImport = async (file?: File) => {
        if (!file) return;
        try {
            modal.confirm({
                title: t("config.backup.importTitle"),
                content: t("config.backup.importDescription"),
                okText: t("common.restore"),
                cancelText: t("common.cancel"),
                okButtonProps: { danger: true },
                onOk: async () => {
                    try {
                        await importAppBackup(file);
                        message.success(t("config.backup.imported"));
                    } catch (error) {
                        message.error(error instanceof Error ? error.message : t("config.backup.importFailed"));
                    }
                },
            });
        } finally {
            if (inputRef.current) inputRef.current.value = "";
        }
    };

    return (
        <div className="space-y-3">
            <section className="rounded-lg border border-stone-200 p-3 dark:border-stone-800">
                <div className="mb-1 text-sm font-semibold">{t("config.backup.title")}</div>
                <div className="mb-3 text-xs text-stone-500">{t("config.backup.description")}</div>
                <div className="flex flex-wrap items-center gap-2">
                    <Button icon={<Download className="size-4" />} onClick={() => void handleBackup()}>
                        {t("config.backup.export")}
                    </Button>
                    <Button icon={<FileUp className="size-4" />} onClick={() => inputRef.current?.click()}>
                        {t("config.backup.import")}
                    </Button>
                </div>
                <input ref={inputRef} type="file" accept="application/zip,.zip" className="hidden" onChange={(event) => void handleImport(event.target.files?.[0])} />
            </section>
            <JianyingExportPathSection />
            <LocalMediaLibrarySection />
        </div>
    );
}

function JianyingExportPathSection() {
    const { message, modal } = App.useApp();
    const { t } = useTranslation();
    const supported = supportsJianyingDirectWrite();
    const [pathDraft, setPathDraft] = useState("");
    const [folderName, setFolderName] = useState("");
    const [loading, setLoading] = useState(false);
    const [saving, setSaving] = useState(false);

    const refresh = async () => {
        const status = await readJianyingDirectWriteStatus();
        setPathDraft(status.path);
        setFolderName(status.folderName);
    };

    useEffect(() => {
        void refresh();
    }, []);

    const handleSavePath = () => {
        const trimmed = pathDraft.trim().replace(/[\\/]+$/, "");
        if (trimmed && !looksLikeAbsoluteDraftRoot(trimmed)) {
            message.error(t("config.jianyingExport.pathInvalid"));
            return;
        }
        setSaving(true);
        try {
            saveJianyingRootPath(trimmed);
            setPathDraft(trimmed);
            message.success(t("config.jianyingExport.pathSaved"));
        } finally {
            setSaving(false);
        }
    };

    const handlePickFolder = async () => {
        if (!supported) {
            message.warning(t("config.jianyingExport.unsupported"));
            return;
        }
        setLoading(true);
        try {
            const handle = await pickJianyingDraftRoot();
            if (!handle) return;
            await storeJianyingRoot(handle);
            setFolderName(handle.name);
            message.success(t("config.jianyingExport.pickFolderDone", { name: handle.name }));
            if (handle.name !== "com.lveditor.draft") {
                message.warning(t("config.jianyingExport.folderMismatch"));
            }
        } catch (error) {
            const aborted = error instanceof DOMException && error.name === "AbortError";
            if (!aborted) message.error(error instanceof Error ? error.message : t("config.jianyingExport.pickFailed"));
        } finally {
            setLoading(false);
        }
    };

    const handleClear = () => {
        modal.confirm({
            title: t("config.jianyingExport.clearTitle"),
            content: t("config.jianyingExport.clearDescription"),
            okText: t("config.jianyingExport.clear"),
            cancelText: t("common.cancel"),
            onOk: async () => {
                await clearJianyingDirectWriteConfig();
                setPathDraft("");
                setFolderName("");
                message.success(t("config.jianyingExport.cleared"));
            },
        });
    };

    return (
        <section className="rounded-lg border border-stone-200 p-3 dark:border-stone-800">
            <div className="mb-1 text-sm font-semibold">{t("config.jianyingExport.title")}</div>
            <div className="mb-3 text-xs text-stone-500">{t("config.jianyingExport.description")}</div>
            {!supported ? <div className="mb-3 text-xs text-amber-600">{t("config.jianyingExport.unsupported")}</div> : null}
            <Form.Item label={t("config.jianyingExport.pathLabel")} className="mb-2" extra={t("config.jianyingExport.pathHint", { hint: JIANYING_DRAFT_ROOT_HINT })}>
                <Input
                    value={pathDraft}
                    spellCheck={false}
                    placeholder={JIANYING_DRAFT_ROOT_HINT}
                    onChange={(event) => setPathDraft(event.target.value)}
                    onPressEnter={handleSavePath}
                />
            </Form.Item>
            <div className="mb-3 text-xs text-stone-500">
                {folderName ? t("config.jianyingExport.folderBound", { name: folderName }) : t("config.jianyingExport.folderUnset")}
                {!pathDraft.trim() ? ` · ${t("config.jianyingExport.pathUnset")}` : null}
            </div>
            <div className="flex flex-wrap items-center gap-2">
                <Button type="primary" loading={saving} onClick={handleSavePath}>
                    {t("config.jianyingExport.savePath")}
                </Button>
                <Button icon={<FolderOpen className="size-4" />} loading={loading} disabled={!supported} onClick={() => void handlePickFolder()}>
                    {t("config.jianyingExport.pickFolder")}
                </Button>
                <Button danger disabled={!pathDraft.trim() && !folderName} onClick={handleClear}>
                    {t("config.jianyingExport.clear")}
                </Button>
            </div>
        </section>
    );
}

function LocalMediaLibrarySection() {
    const { message, modal } = App.useApp();
    const { t } = useTranslation();
    const supported = supportsLocalMediaLibrary();
    const [meta, setMeta] = useState<LocalMediaLibraryMeta | null>(null);
    const [loading, setLoading] = useState(false);
    const [migrating, setMigrating] = useState(false);
    const [cleaning, setCleaning] = useState(false);
    const [progress, setProgress] = useState<LocalMediaMigrateProgress | null>(null);

    useEffect(() => {
        void getLocalMediaLibraryMeta().then(setMeta);
    }, []);

    const refreshMeta = async () => setMeta(await getLocalMediaLibraryMeta());

    const handleBind = async () => {
        if (!supported) {
            message.warning(t("config.mediaLibrary.unsupported"));
            return;
        }
        setLoading(true);
        try {
            const next = await bindLocalMediaLibraryDirectory();
            setMeta(next);
            message.success(t("config.mediaLibrary.bound", { name: next.folderName }));
        } catch (error) {
            const code = error instanceof Error ? error.message : "";
            const aborted = (error instanceof DOMException && error.name === "AbortError") || code === "AbortError";
            if (code === "FILE_PERMISSION_DENIED") message.warning(t("config.mediaLibrary.permissionDenied"));
            else if (!aborted) message.error(error instanceof Error ? error.message : t("config.mediaLibrary.bindFailed"));
        } finally {
            setLoading(false);
        }
    };

    const handleUnbind = () => {
        modal.confirm({
            title: t("config.mediaLibrary.unbindTitle"),
            content: t("config.mediaLibrary.unbindDescription"),
            okText: t("config.mediaLibrary.unbind"),
            cancelText: t("common.cancel"),
            onOk: async () => {
                await clearLocalMediaLibraryBinding();
                setMeta(null);
                message.success(t("config.mediaLibrary.unbound"));
            },
        });
    };

    const handleMigrate = async () => {
        if (!meta?.hasDirectory) {
            message.warning(t("config.mediaLibrary.bindFirst"));
            return;
        }
        setMigrating(true);
        setProgress({ total: 0, done: 0, bytesCopied: 0 });
        try {
            const allowed = await requestLocalMediaLibraryAccess();
            if (!allowed) {
                message.warning(t("config.mediaLibrary.permissionDenied"));
                return;
            }
            const [images, media] = await Promise.all([listIndexedDbImageEntries(), listIndexedDbMediaEntries()]);
            const entries = [...images, ...media];
            if (!entries.length) {
                message.info(t("config.mediaLibrary.nothingToMigrate"));
                return;
            }
            const result = await migrateIndexedDbBlobsToLocalLibrary(entries, setProgress);
            message.success(
                t("config.mediaLibrary.migrateDone", {
                    copied: result.copied,
                    skipped: result.skipped,
                    failed: result.failed,
                    size: formatBytes(result.bytesCopied),
                }),
            );
            if (result.failed > 0 && result.errors[0]) message.warning(result.errors[0]);
        } catch (error) {
            const code = error instanceof Error ? error.message : "";
            if (code === "FILE_PERMISSION_DENIED") message.warning(t("config.mediaLibrary.permissionDenied"));
            else message.error(error instanceof Error ? error.message : t("config.mediaLibrary.migrateFailed"));
        } finally {
            setMigrating(false);
            setProgress(null);
            await refreshMeta();
        }
    };

    const handleCleanup = () => {
        modal.confirm({
            title: t("config.mediaLibrary.cleanupTitle"),
            content: t("config.mediaLibrary.cleanupDescription"),
            okText: t("config.mediaLibrary.cleanup"),
            cancelText: t("common.cancel"),
            okButtonProps: { danger: true },
            onOk: async () => {
                setCleaning(true);
                try {
                    const allowed = await requestLocalMediaLibraryAccess();
                    if (!allowed) {
                        message.warning(t("config.mediaLibrary.permissionDenied"));
                        return;
                    }
                    const [images, media] = await Promise.all([listIndexedDbImageEntries(), listIndexedDbMediaEntries()]);
                    const removableImages: string[] = [];
                    const removableMedia: string[] = [];
                    for (const entry of images) {
                        if (await hasLocalMediaBlob(entry.storageKey)) removableImages.push(entry.storageKey);
                    }
                    for (const entry of media) {
                        if (await hasLocalMediaBlob(entry.storageKey)) removableMedia.push(entry.storageKey);
                    }
                    await removeIndexedDbImages(removableImages);
                    await removeIndexedDbMedia(removableMedia);
                    message.success(t("config.mediaLibrary.cleanupDone", { count: removableImages.length + removableMedia.length }));
                } catch (error) {
                    message.error(error instanceof Error ? error.message : t("config.mediaLibrary.cleanupFailed"));
                } finally {
                    setCleaning(false);
                }
            },
        });
    };

    const percent = progress && progress.total > 0 ? Math.round((progress.done / progress.total) * 100) : migrating ? 0 : 100;

    return (
        <section className="rounded-lg border border-stone-200 p-3 dark:border-stone-800">
            <div className="mb-1 flex items-center gap-2 text-sm font-semibold">
                <HardDrive className="size-4" />
                {t("config.mediaLibrary.title")}
            </div>
            <div className="mb-3 text-xs text-stone-500">{t("config.mediaLibrary.description")}</div>
            {!supported ? <div className="mb-3 text-xs text-amber-600 dark:text-amber-400">{t("config.mediaLibrary.unsupported")}</div> : null}
            <div className="mb-3 rounded-md border border-dashed border-stone-300 px-3 py-2 text-xs dark:border-stone-700">
                {meta?.hasDirectory ? t("config.mediaLibrary.boundPath", { name: meta.folderName }) : t("config.mediaLibrary.pathUnset")}
            </div>
            <div className="flex flex-wrap items-center gap-2">
                <Button type="primary" icon={<FolderOpen className="size-4" />} loading={loading} disabled={!supported || migrating || cleaning} onClick={() => void handleBind()}>
                    {meta?.hasDirectory ? t("config.mediaLibrary.rebind") : t("config.mediaLibrary.bind")}
                </Button>
                {meta?.hasDirectory ? (
                    <Button
                        disabled={!supported || migrating || cleaning}
                        onClick={() => {
                            void requestLocalMediaLibraryAccess().then((allowed) => {
                                if (allowed) message.success(t("config.mediaLibrary.accessGranted"));
                                else message.warning(t("config.mediaLibrary.permissionDenied"));
                            });
                        }}
                    >
                        {t("config.mediaLibrary.grantAccess")}
                    </Button>
                ) : null}
                <Button loading={migrating} disabled={!supported || !meta?.hasDirectory || cleaning} onClick={() => void handleMigrate()}>
                    {t("config.mediaLibrary.migrate")}
                </Button>
                <Button danger loading={cleaning} disabled={!supported || !meta?.hasDirectory || migrating} onClick={handleCleanup}>
                    {t("config.mediaLibrary.cleanup")}
                </Button>
                {meta?.hasDirectory ? (
                    <Button type="text" disabled={migrating || cleaning} onClick={handleUnbind}>
                        {t("config.mediaLibrary.unbind")}
                    </Button>
                ) : null}
            </div>
            {migrating ? (
                <div className="mt-3 space-y-1">
                    <Progress percent={percent} size="small" />
                    <div className="text-[11px] text-stone-500">
                        {t("config.mediaLibrary.migrateProgress", {
                            done: progress?.done || 0,
                            total: progress?.total || 0,
                            size: formatBytes(progress?.bytesCopied || 0),
                        })}
                    </div>
                </div>
            ) : null}
            <div className="mt-3 text-[11px] leading-5 text-stone-500">{t("config.mediaLibrary.hint")}</div>
        </section>
    );
}

function formatBytes(bytes: number) {
    if (!bytes) return "0 B";
    const units = ["B", "KB", "MB", "GB"];
    let value = bytes;
    let unit = 0;
    while (value >= 1024 && unit < units.length - 1) {
        value /= 1024;
        unit += 1;
    }
    return `${value >= 10 || unit === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[unit]}`;
}
