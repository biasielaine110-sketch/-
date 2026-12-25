import { useEffect, useMemo, useRef, useState, type CSSProperties, type DragEvent as ReactDragEvent, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { App, Input } from "antd";
import copy from "copy-to-clipboard";
import { AtSign, Bot, Check, Combine, Copy, CopyPlus, Download, Eye, EyeOff, FolderOpen, GripVertical, Image as ImageIcon, LayoutGrid, ListChecks, ListEnd, MessageSquareText, Minus, Music, Pencil, Plus, ScanSearch, ScrollText, SendHorizontal, Settings2, Sparkles, Square, Trash2, Upload, Video, Wrench, X } from "lucide-react";
import { useTranslation } from "react-i18next";

import { ModelChannelPicker } from "@/components/canvas/model-channel-picker";
import { CanvasImagePreviewModal } from "@/components/canvas/canvas-image-preview-modal";
import { CanvasPromptChipInput, type CanvasPromptChipInputHandle } from "@/components/canvas/canvas-prompt-chip-input";
import { CanvasStylePicker } from "@/components/canvas/canvas-style-picker";
import { CanvasTextEditDialog } from "@/components/canvas/canvas-text-edit-dialog";
import { imageAspectOptions, imageQualityOptions } from "@/components/image-settings-panel";
import { videoResolutionChoicesFor, videoSizeChoicesFor } from "@/components/video-settings-panel";
import { useOrderDrag } from "@/hooks/use-order-drag";
import { imageChargeResolution, videoChargeResolution } from "@/lib/billing-price";
import { imageExtension } from "@/lib/canvas/canvas-generation-helpers";
import { canvasThemes, withAlpha, type CanvasTheme } from "@/lib/canvas-theme";
import type { CanvasResourceReference } from "@/lib/canvas/canvas-resource-references";
import {
    CHAT_CANVAS_DEFAULT_VIDEO_SIZE,
    CHAT_CANVAS_DEFAULT_VIDEO_VQUALITY,
    resolveChatCanvasImageSize,
    resolveChatCanvasVideoSize,
    resolveChatCanvasVideoVquality,
    resolveChatSendOptions,
    type ChatSendOptions,
} from "@/lib/canvas/canvas-chat-helpers";
import { clearChatDraft, getChatDraft, setChatDraft } from "@/lib/canvas/canvas-chat-draft-store";
import { getChatSkillDisplayName, getChatSkillListHint, listChatSkills, resolveChatSkillIds, splitChatSkillsByVisibility } from "@/lib/chat-skills";
import { localSkillPackDisplayName, parseSkillSources } from "@/lib/chat-skill-pack";
import { normalizeAutodlH3Resolution } from "@/lib/autodl-h3-comfy";
import { saveBlobAs } from "@/lib/fs/save-blob";
import { resolveMediaUrl } from "@/services/file-storage";
import { resolveImageUrl } from "@/services/image-storage";
import { listCanvasAgents, parseCanvasAgentSources, resolveCanvasAgent } from "@/constant/canvas-agents";
import { DEFAULT_CANVAS_FONT_SIZE, DEFAULT_CHAT_FONT_SIZE } from "@/constant/canvas";
import { useCanvasAgentsStore } from "@/stores/use-canvas-agents-store";
import { useChatSkillPacksStore } from "@/stores/use-chat-skill-packs-store";
import { CURSOR_AGENT_MODEL_ID, defaultConfig, isCursorAgentModel, resolveModelForCapability, useConfigStore, type AiConfig } from "@/stores/use-config-store";
import type { CanvasAssistantImage, CanvasAssistantMessage, CanvasNodeData, CanvasNodeMetadata } from "@/types/canvas";

/** 画布配置弹窗可改、并同步到关联图/视频节点的字段。 */
export type ChatCanvasGenSettingsPatch = Partial<
    Pick<
        CanvasNodeMetadata,
        | "chatCanvasImageModel"
        | "chatCanvasVideoModel"
        | "chatCanvasImageSize"
        | "chatCanvasImageQuality"
        | "chatCanvasVideoSize"
        | "chatCanvasVideoVquality"
        | "chatCanvasStyleTemplateId"
    >
>;

/** 按当前视频模型取画幅 / 分辨率选项（与节点视频设置面板同源，H3 含 768p横 / 768p竖）。 */
function chatCanvasVideoChoices(config: AiConfig, model: string, sizeLabel: (labelKey: string, value: string) => string) {
    const nextConfig = { ...config, model: model || config.model || config.videoModel || "" };
    const sizes = videoSizeChoicesFor(nextConfig).map((item) => ({
        value: item.value,
        label: sizeLabel(item.labelKey, item.value),
    }));
    const resolutions = videoResolutionChoicesFor(nextConfig);
    return { sizes, resolutions };
}

/** 把画质收到当前模型白名单里；空则回默认 720，H3 再按画幅吸附成 768p横/竖。 */
function snapChatCanvasVideoVquality(raw: string, model: string, size: string, resolutions: Array<{ value: string }>) {
    const preferred =
        String(raw || "").trim() ||
        resolveChatCanvasVideoVquality({ chatCanvasVideoVquality: "", chatCanvasVideoSize: size }, model);
    if (resolutions.some((item) => item.value === preferred)) return preferred;
    const sizeHint = String(size || "").trim() || CHAT_CANVAS_DEFAULT_VIDEO_SIZE;
    const normalized = normalizeAutodlH3Resolution(preferred, model, sizeHint);
    if (resolutions.some((item) => item.value === normalized)) return normalized;
    const landscape768 = resolutions.find((item) => /768p横|^720$|^720p$/i.test(item.value))?.value;
    return landscape768 || resolutions[0]?.value || preferred;
}

function snapChatCanvasVideoSize(raw: string, sizes: Array<{ value: string }>) {
    const preferred = String(raw || "").trim() || CHAT_CANVAS_DEFAULT_VIDEO_SIZE;
    if (sizes.some((item) => item.value === preferred)) return preferred;
    return sizes.find((item) => item.value === CHAT_CANVAS_DEFAULT_VIDEO_SIZE)?.value || sizes[0]?.value || preferred;
}

const MIN_CHAT_FONT_SIZE = 10;
const MAX_CHAT_FONT_SIZE = 48;
const CHAT_FONT_SIZE_STEP = 2;
const CHAT_SCROLL_POSITION_KEY = "infinite-atelier:canvas-chat-scroll-position";
/** 技能导入时只读这些后缀的文件（文件夹导入会连带一堆图片/字体，别去读） */
const SKILL_IMPORT_READABLE_RE = /\.(json|md|markdown|txt)$/i;
/** 能单独成一份技能的文件（.txt 只能在文件夹里当参考文件，不能单独装） */
const SKILL_IMPORT_STANDALONE_RE = /\.(json|md|markdown)$/i;
/** Agent 导入与技能同一套可读后缀；.txt 只在文件夹里当参考文件 */
const AGENT_IMPORT_READABLE_RE = /\.(json|md|markdown|txt)$/i;
const AGENT_IMPORT_STANDALONE_RE = /\.(json|md|markdown)$/i;
/** 画布技能模型选择器里「跟随偏好」的哨兵值（写入 metadata 时存空串）。 */
const CANVAS_MODEL_FOLLOW = "__follow__";

type CanvasChatContentProps = {
    node: CanvasNodeData;
    theme: CanvasTheme;
    connectedTexts?: string[];
    mentionReferences?: CanvasResourceReference[];
    onSend: (nodeId: string, text: string, options: ChatSendOptions) => void;
    onStop?: (nodeId: string) => void;
    onModelChange: (nodeId: string, model: string) => void;
    onImageModelChange?: (nodeId: string, model: string) => void;
    onModesChange?: (nodeId: string, options: ChatSendOptions) => void;
    /** 「Agent 写词 + 出图」开关（对话与生图都开时才显示）。 */
    onImageUseAgentPromptChange?: (nodeId: string, enabled: boolean) => void;
    onSkillsChange?: (nodeId: string, skillIds: string[]) => void;
    /**
     * 画布技能生成参数（模型 / 画幅 / 分辨率 / 风格）；空串字段 = 跟随偏好或不指定风格。
     * 会写回本对话节点，并同步到与本对话连线关联的生图 / 生视频节点。
     */
    onCanvasGenSettingsChange?: (nodeId: string, patch: ChatCanvasGenSettingsPatch) => void;
    /** 绑定 / 解绑 agent（传 undefined = 回到普通对话）。 */
    onAgentChange?: (nodeId: string, agentId: string | undefined) => void;
    onDeleteMessage?: (nodeId: string, messageId: string) => void;
    onInsertImage?: (image: CanvasAssistantImage) => void;
    /**
     * 气泡图尚未出现在 @ 列表时：物化/连线后返回可插入的引用。
     * 已在 mentionReferences 里的图不会走到这里。
     */
    onResolveImageReference?: (image: CanvasAssistantImage) => Promise<CanvasResourceReference | null> | CanvasResourceReference | null;
    onFontSizeChange?: (nodeId: string, fontSize: number) => void;
    onReorderLinkedMedia?: (nodeId: string, orderedNodeIds: string[]) => void;
    /** 当前是否处于左侧吸附态（由页面分栏承载）。 */
    docked?: boolean;
    /** 双击对话空白：吸附到左侧 / 再双击可取消。 */
    onToggleDock?: () => void;
};

export function CanvasChatContent({
    node,
    theme,
    connectedTexts = [],
    mentionReferences = [],
    onSend,
    onStop,
    onModelChange,
    onImageModelChange: _onImageModelChange,
    onModesChange,
    onImageUseAgentPromptChange: _onImageUseAgentPromptChange,
    onSkillsChange,
    onCanvasGenSettingsChange,
    onAgentChange,
    onDeleteMessage,
    onInsertImage,
    onResolveImageReference,
    onFontSizeChange,
    onReorderLinkedMedia,
    docked = false,
    onToggleDock,
}: CanvasChatContentProps) {
    const { t } = useTranslation();
    const { message, modal } = App.useApp();
    const composerRef = useRef<CanvasPromptChipInputHandle>(null);
    /** 刚物化/连上、props 还没刷新前，先靠本地 extras 保住 chip 标签解析。 */
    const [citeExtras, setCiteExtras] = useState<CanvasResourceReference[]>([]);
    const globalConfig = useConfigStore((state) => state.config);
    const openConfigDialog = useConfigStore((state) => state.openConfigDialog);
    const openPreferencesDialog = useConfigStore((state) => state.openPreferencesDialog);
    const installedPacks = useChatSkillPacksStore((state) => state.packs);
    const upsertPack = useChatSkillPacksStore((state) => state.upsert);
    const setSkillAlias = useChatSkillPacksStore((state) => state.setAlias);
    const uninstallPack = useChatSkillPacksStore((state) => state.uninstall);
    // 隐藏只在列表层面生效；订阅一下，配置页里改了这里要立刻跟着变。
    const hiddenSkillIds = useChatSkillPacksStore((state) => state.hiddenSkillIds);
    const setSkillHidden = useChatSkillPacksStore((state) => state.setSkillHidden);
    // 拖出来的顺序也存在同一处，改完立刻重排列表。
    const skillOrder = useChatSkillPacksStore((state) => state.skillOrder);
    const setSkillOrder = useChatSkillPacksStore((state) => state.setSkillOrder);
    const skillPackInputRef = useRef<HTMLInputElement>(null);
    const skillFolderInputRef = useRef<HTMLInputElement>(null);
    // 屏外节点会被 visibleNodes 卸载：草稿必须进 store，否则移回视野后输入框是空的。
    const [draft, setDraftState] = useState(() => getChatDraft(node.id));
    const updateDraft = (next: string | ((prev: string) => string)) => {
        setDraftState((prev) => {
            const value = typeof next === "function" ? next(prev) : next;
            setChatDraft(node.id, value);
            return value;
        });
    };
    const [draftEditorOpen, setDraftEditorOpen] = useState(false);
    const [previewMessageId, setPreviewMessageId] = useState<string | null>(null);
    const [previewMedia, setPreviewMedia] = useState<CanvasAssistantImage | null>(null);
    const listRef = useRef<HTMLDivElement>(null);
    const syncedConnectedRef = useRef("");
    const restoredScrollNodeRef = useRef<string | null>(null);
    const shouldFollowTailRef = useRef(true);
    const lastScrollTopRef = useRef(0);
    const restoreFramesRef = useRef<number[]>([]);
    const messages = (node.metadata?.messages || []) as CanvasAssistantMessage[];
    const loading = node.metadata?.status === "loading";
    const sendOptions = resolveChatSendOptions(node.metadata);
    // 画布技能始终可用；其余发送选项保留现有兼容解析。
    const textEnabled = sendOptions.text;
    const enabledSkillIds = Array.from(new Set([...resolveChatSkillIds(node.metadata?.chatSkillIds), "canvas"]));
    const canvasSkillEnabled = true;
    const skills = useMemo(() => listChatSkills(), [installedPacks, skillOrder]);
    const [skillsOpen, setSkillsOpen] = useState(false);
    /** 面板在「可见技能」和「已隐藏技能」两种列表之间切换（对应词库里的显隐）。 */
    const [skillsShowHidden, setSkillsShowHidden] = useState(false);
    // 词库那套口径：隐藏的从主列表里收起来，但已在本节点勾选的不藏（否则勾了却取消不掉）。
    // 「画布」已提到工具栏单独开关，Skills 面板里不再重复列出。
    const skillGroups = useMemo(() => {
        const groups = splitChatSkillsByVisibility(skills, enabledSkillIds);
        return {
            visible: groups.visible.filter((skill) => skill.id !== "canvas"),
            hidden: groups.hidden.filter((skill) => skill.id !== "canvas"),
        };
    }, [skills, hiddenSkillIds, enabledSkillIds]);
    const listedSkills = skillsShowHidden ? skillGroups.hidden : skillGroups.visible;
    const otherSkillCount = enabledSkillIds.filter((id) => id !== "canvas").length;
    /**
     * 拖拽排序：始终基于「全量技能顺序」挪动（而不是当前可见列表），
     * 这样隐藏中的技能不会被挤出列表、也不会因为看不见就丢掉位置。
     */
    const reorderSkills = (fromId: string, toId: string) => {
        if (!fromId || !toId || fromId === toId) return;
        const ids = skills.map((skill) => skill.id);
        const from = ids.indexOf(fromId);
        const to = ids.indexOf(toId);
        if (from < 0 || to < 0) return;
        const next = [...ids];
        const [moved] = next.splice(from, 1);
        next.splice(to, 0, moved);
        setSkillOrder(next);
    };
    const skillDrag = useOrderDrag(reorderSkills);
    const customAgents = useCanvasAgentsStore((state) => state.agents);
    const upsertAgent = useCanvasAgentsStore((state) => state.upsert);
    const uninstallAgent = useCanvasAgentsStore((state) => state.uninstall);
    const agentFolderInputRef = useRef<HTMLInputElement>(null);
    const agentInputRef = useRef<HTMLInputElement>(null);
    const skillsRootRef = useRef<HTMLDivElement>(null);
    const skillsPanelRef = useRef<HTMLDivElement>(null);
    const [skillsPanelStyle, setSkillsPanelStyle] = useState<CSSProperties>({});
    const agentRootRef = useRef<HTMLDivElement>(null);
    const canvasModelsRootRef = useRef<HTMLDivElement>(null);
    const [agentOpen, setAgentOpen] = useState(false);
    const [canvasModelsOpen, setCanvasModelsOpen] = useState(false);
    const availableAgents = useMemo(() => listCanvasAgents(customAgents), [customAgents]);
    const activeAgent = useMemo(() => resolveCanvasAgent(node.metadata?.agentId, customAgents), [node.metadata?.agentId, customAgents]);
    const canvasImageModelStored = String(node.metadata?.chatCanvasImageModel || "").trim();
    const canvasVideoModelStored = String(node.metadata?.chatCanvasVideoModel || "").trim();
    const canvasImageSizeStored = String(node.metadata?.chatCanvasImageSize || "").trim();
    const canvasImageQualityStored = String(node.metadata?.chatCanvasImageQuality || "").trim();
    const canvasVideoSizeStored = String(node.metadata?.chatCanvasVideoSize || "").trim();
    const canvasVideoVqualityStored = String(node.metadata?.chatCanvasVideoVquality || "").trim();
    const canvasStyleTemplateId = String(node.metadata?.chatCanvasStyleTemplateId || "").trim();
    const canvasImageModelValue = canvasImageModelStored || CANVAS_MODEL_FOLLOW;
    const canvasVideoModelValue = canvasVideoModelStored || CANVAS_MODEL_FOLLOW;
    const preferenceImageModel = resolveModelForCapability(globalConfig, undefined, "image");
    const preferenceVideoModel = resolveModelForCapability(globalConfig, undefined, "video");
    const effectiveVideoModel = canvasVideoModelStored || preferenceVideoModel;
    const followOption = useMemo(() => [{ value: CANVAS_MODEL_FOLLOW, label: t("canvas.chat.followPreference"), title: t("canvas.chat.followPreference") }], [t]);
    /** 生图画幅与节点 ImageSettingsPanel 同源（含 16:9(2k) 等，不丢档）。 */
    const imageSizeChoices = useMemo(() => imageAspectOptions.map((item) => ({ value: item.value, label: item.label })), []);
    const imageQualityChoices = useMemo(() => imageQualityOptions.map((item) => ({ value: item.value, label: item.label })), []);
    const videoChoices = useMemo(
        () =>
            chatCanvasVideoChoices(globalConfig, effectiveVideoModel, (labelKey, value) => {
                const translated = t(`settingsPanels.video.sizes.${labelKey}`, { defaultValue: "" });
                if (translated && translated !== `settingsPanels.video.sizes.${labelKey}`) return `${value} · ${translated}`;
                return value;
            }),
        [effectiveVideoModel, globalConfig, t],
    );
    const videoSizeChoices = videoChoices.sizes;
    const videoResolutionChoices = videoChoices.resolutions;
    const effectiveImageSize = resolveChatCanvasImageSize(node.metadata);
    const effectiveVideoSize = snapChatCanvasVideoSize(resolveChatCanvasVideoSize(node.metadata), videoSizeChoices);
    const effectiveVideoVquality = snapChatCanvasVideoVquality(
        resolveChatCanvasVideoVquality(node.metadata, effectiveVideoModel),
        effectiveVideoModel,
        effectiveVideoSize,
        videoResolutionChoices,
    );
    const patchCanvasGen = (patch: ChatCanvasGenSettingsPatch) => onCanvasGenSettingsChange?.(node.id, patch);
    const patchCanvasVideoModel = (model: string) => {
        const nextModel = model === CANVAS_MODEL_FOLLOW ? "" : model;
        const resolvedModel = nextModel || preferenceVideoModel;
        const nextChoices = chatCanvasVideoChoices(globalConfig, resolvedModel, (labelKey, value) => value);
        const nextSize = snapChatCanvasVideoSize(canvasVideoSizeStored || CHAT_CANVAS_DEFAULT_VIDEO_SIZE, nextChoices.sizes);
        const nextVquality = snapChatCanvasVideoVquality(canvasVideoVqualityStored || CHAT_CANVAS_DEFAULT_VIDEO_VQUALITY, resolvedModel, nextSize, nextChoices.resolutions);
        patchCanvasGen({
            chatCanvasVideoModel: nextModel,
            chatCanvasVideoSize: nextSize,
            chatCanvasVideoVquality: nextVquality,
        });
    };
    // 画布会吞掉冒泡的 pointerdown（平移/缩放），antd 那套「点外部关闭」在这些浮层上本来就不生效，
    // 所以 pill 面板都在捕获阶段自己判：点到面板外 / 按 Esc 就收起。
    useEffect(() => {
        if (!skillsOpen && !agentOpen && !canvasModelsOpen) return;
        const close = (event: PointerEvent | KeyboardEvent) => {
            if (event instanceof KeyboardEvent) {
                if (event.key === "Escape") {
                    setSkillsOpen(false);
                    setAgentOpen(false);
                    setCanvasModelsOpen(false);
                }
                return;
            }
            const target = event.target instanceof Element ? event.target : null;
            const insideSkills = skillsOpen && Boolean(target && (skillsRootRef.current?.contains(target) || skillsPanelRef.current?.contains(target)));
            const insideAgent = agentOpen && Boolean(target && agentRootRef.current?.contains(target));
            const insideCanvasModels = canvasModelsOpen && Boolean(target && canvasModelsRootRef.current?.contains(target));
            // antd Select / 风格模板面板都 portal 到 body：点选项不算齿轮面板内，但仍要放行，
            // 否则 pointerdown 捕获阶段先关弹层，onChange 永远到不了（表现为一直「不指定风格」）。
            const insideAntDropdown = Boolean(target?.closest(".ant-select-dropdown"));
            const insideStylePicker = Boolean(target?.closest(".canvas-style-picker"));
            if (insideSkills || insideAgent || insideCanvasModels || insideAntDropdown || insideStylePicker) return;
            setSkillsOpen(false);
            setAgentOpen(false);
            setCanvasModelsOpen(false);
        };
        window.addEventListener("pointerdown", close, true);
        window.addEventListener("keydown", close);
        return () => {
            window.removeEventListener("pointerdown", close, true);
            window.removeEventListener("keydown", close);
        };
    }, [skillsOpen, agentOpen, canvasModelsOpen]);
    // 对话节点外壳是 overflow-hidden，画布还有 scale。技能面板若继续 absolute 在节点里，
    // 列表会被裁成一条，名字只剩 happyw...。改挂到 body，按按钮位置固定摆放。
    useEffect(() => {
        if (!skillsOpen) return;
        const place = () => {
            const anchor = skillsRootRef.current;
            if (!anchor) return;
            const rect = anchor.getBoundingClientRect();
            const margin = 12;
            const gap = 8;
            const width = Math.min(448, Math.max(280, window.innerWidth - margin * 2));
            const left = Math.max(margin, Math.min(window.innerWidth - width - margin, rect.left));
            const spaceAbove = rect.top - margin;
            const spaceBelow = window.innerHeight - rect.bottom - margin;
            const openUp = spaceAbove >= 280 || spaceAbove >= spaceBelow;
            setSkillsPanelStyle({
                position: "fixed",
                zIndex: 1200,
                width,
                left,
                ...(openUp
                    ? { bottom: window.innerHeight - rect.top + gap, maxHeight: Math.max(200, spaceAbove - gap) }
                    : { top: rect.bottom + gap, maxHeight: Math.max(200, spaceBelow - gap) }),
            });
        };
        place();
        window.addEventListener("resize", place);
        window.addEventListener("scroll", place, true);
        return () => {
            window.removeEventListener("resize", place);
            window.removeEventListener("scroll", place, true);
        };
    }, [skillsOpen]);
    const connectedText = useMemo(
        () =>
            connectedTexts
                .map((item) => item.trim())
                .filter(Boolean)
                .join("\n\n"),
        [connectedTexts],
    );
    const seededContent = (node.metadata?.content || "").trim();
    const contextText = connectedText || seededContent;
    const composerReferences = useMemo(() => {
        const byNodeId = new Map<string, CanvasResourceReference>();
        for (const reference of mentionReferences) byNodeId.set(reference.nodeId, reference);
        for (const reference of citeExtras) {
            if (!byNodeId.has(reference.nodeId)) byNodeId.set(reference.nodeId, { ...reference, active: true });
        }
        return Array.from(byNodeId.values());
    }, [citeExtras, mentionReferences]);

    useEffect(() => {
        if (!citeExtras.length) return;
        const known = new Set(mentionReferences.map((reference) => reference.nodeId));
        setCiteExtras((prev) => {
            const next = prev.filter((reference) => !known.has(reference.nodeId));
            return next.length === prev.length ? prev : next;
        });
    }, [citeExtras.length, mentionReferences]);

    const activeReferences = composerReferences.filter((reference) => reference.active);
    /**
     * 「已链接媒体」= 连进这个对话节点的图片 / 视频 / **音频**。
     *
     * 🔴 音频必须收（用户 2026-12-06：「给 ai 对话窗口输入音频节点，没有在引用的位置显示出来」）：
     * 以前只收 image|video，连了音频 chips 里能 @ 到、引用区却一张都没有，看着像根本没连上。
     * 发送时不会因此多传什么 —— `resolveCanvasReferenceImages()` 内部只挑 `kind === "image"`。
     */
    const linkedMedia = useMemo(
        () => activeReferences.filter((reference) => reference.kind === "image" || reference.kind === "video" || reference.kind === "audio"),
        [activeReferences],
    );
    const textModel = resolveModelForCapability(globalConfig, node.metadata?.model, "text");

    const citeReference = (reference: CanvasResourceReference) => {
        composerRef.current?.insertReference(reference);
        composerRef.current?.focus();
    };

    const citeBubbleImage = async (image: CanvasAssistantImage) => {
        const sourceId = String(image.sourceNodeId || "").trim();
        let reference =
            (sourceId ? activeReferences.find((item) => item.nodeId === sourceId) : undefined) ||
            (sourceId ? citeExtras.find((item) => item.nodeId === sourceId) : undefined);
        if (!reference && onResolveImageReference) {
            try {
                reference = (await onResolveImageReference(image)) || undefined;
            } catch (error) {
                message.error(error instanceof Error ? error.message : String(error));
                return;
            }
            if (reference) {
                setCiteExtras((prev) => [...prev.filter((item) => item.nodeId !== reference!.nodeId), reference!]);
            }
        }
        if (!reference) {
            message.warning(t("canvas.chat.citeReferenceUnavailable"));
            return;
        }
        citeReference(reference);
    };
    const canSend = Boolean(draft.trim() || contextText || linkedMedia.length) && !loading && textEnabled;
    const storedFont = node.metadata?.fontSize;
    const fontSize = Math.max(
        MIN_CHAT_FONT_SIZE,
        Math.min(MAX_CHAT_FONT_SIZE, !storedFont || storedFont === DEFAULT_CANVAS_FONT_SIZE ? DEFAULT_CHAT_FONT_SIZE : storedFont),
    );
    const bodyTextStyle = { fontSize: `${fontSize}px`, lineHeight: `${Math.round(fontSize * 1.55)}px` } as const;
    const metaTextStyle = { fontSize: "20px" } as const;
    const previewMessage = previewMessageId ? messages.find((message) => message.id === previewMessageId) || null : null;
    const previewText = (previewMessage?.text || "").trim();
    const previewTitle = previewMessage
        ? previewMessage.role === "user"
            ? t("canvas.chat.viewUserMessageTitle")
            : previewMessage.role === "error"
              ? t("common.error")
              : t("canvas.chat.viewReplyTitle")
        : t("canvas.chat.viewMessageTitle");

    const adjustFontSize = (delta: number) => {
        const next = Math.max(MIN_CHAT_FONT_SIZE, Math.min(MAX_CHAT_FONT_SIZE, fontSize + delta));
        if (next === fontSize) return;
        onFontSizeChange?.(node.id, next);
    };

    // 两排「小抓手」拖动排序（上游媒体列表 + @ 提及 chip）—— **指针事件，不用 HTML5 drag**。
    //
    // 2026-11-07 报障「只有图片 / 视频窗口的抓手管用，对话窗口的抓手拖动没反应」：
    // 这两排原来是 `draggable` + `onDragStart`，原生 drag 在画布节点里拖起即被取消
    // （拖影一闪、光标回弹、之后不再响应）。根因与取舍见 `hooks/use-order-drag.ts` 顶部注释。
    // 现在统一走 `useOrderDrag`（pointerdown + window 捕获 + 4px 阈值），和参考图 chip 同一套。
    // 键用下标字符串（`String(index)`），落点换算成「移动后的下标」再写回引用顺序。
    const reorderMedia = (fromKey: string, toKey: string) => {
        const fromIndex = Number(fromKey);
        const toIndex = Number(toKey);
        if (!Number.isFinite(fromIndex) || !Number.isFinite(toIndex) || fromIndex === toIndex) return;
        if (fromIndex < 0 || fromIndex >= linkedMedia.length || toIndex < 0 || toIndex >= linkedMedia.length) return;
        const next = [...linkedMedia];
        const [movedItem] = next.splice(fromIndex, 1);
        next.splice(toIndex, 0, movedItem);
        onReorderLinkedMedia?.(node.id, next.map((reference) => reference.nodeId));
    };
    const mediaDrag = useOrderDrag(reorderMedia);

    const reorderChips = (fromKey: string, toKey: string) => {
        const fromIndex = Number(fromKey);
        const toIndex = Number(toKey);
        if (!Number.isFinite(fromIndex) || !Number.isFinite(toIndex) || fromIndex === toIndex) return;
        if (fromIndex < 0 || fromIndex >= activeReferences.length || toIndex < 0 || toIndex >= activeReferences.length) return;
        const next = [...activeReferences];
        const [moved] = next.splice(fromIndex, 1);
        next.splice(toIndex, 0, moved);
        onReorderLinkedMedia?.(node.id, next.map((reference) => reference.nodeId));
    };
    const chipDrag = useOrderDrag(reorderChips);

    const placeholder = useMemo(() => {
        if (contextText) return t("canvas.chat.placeholderLinked");
        return t("canvas.chat.placeholder");
    }, [contextText, t]);

    useEffect(() => {
        const stored = getChatDraft(node.id);
        setDraftState(stored);
        syncedConnectedRef.current = "";
        restoredScrollNodeRef.current = null;
    }, [node.id]);

    useEffect(() => {
        const previous = syncedConnectedRef.current;
        const currentDraft = draft.trim();
        // 有用户草稿（含 store 恢复的）时，不要被上游链接文本覆盖。
        if (!currentDraft || currentDraft === previous) {
            updateDraft(connectedText);
        }
        syncedConnectedRef.current = connectedText;
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [connectedText, node.id]);

    useEffect(() => {
        const list = listRef.current;
        if (!list || restoredScrollNodeRef.current === node.id) return;
        restoredScrollNodeRef.current = node.id;

        let savedTop = 0;
        try {
            const stored = window.localStorage.getItem(CHAT_SCROLL_POSITION_KEY);
            const positions = stored ? (JSON.parse(stored) as Record<string, number>) : {};
            savedTop = Number.isFinite(positions[node.id]) ? Math.max(0, positions[node.id]) : 0;
        } catch {
            savedTop = 0;
        }

        // Restore across several frames: message content (and any images) finishes layout
        // asynchronously after remount, so a single rAF often clamps scrollTop before the real
        // scrollHeight is known — which is why the position looked "reset to the top".
        const restore = () => {
            if (!list.isConnected) return;
            const maxTop = Math.max(0, list.scrollHeight - list.clientHeight);
            // Honour the saved position; only follow the tail on new messages when the user was
            // already parked at the bottom (or there was no saved position yet).
            const target = Math.min(savedTop, maxTop);
            list.scrollTop = target;
            shouldFollowTailRef.current = maxTop - target < 24;
            lastScrollTopRef.current = list.scrollTop;
        };
        restore();
        for (let frame = 1; frame <= 6; frame += 1) {
            restoreFramesRef.current.push(window.requestAnimationFrame(restore));
        }
        const settle = window.setTimeout(restore, 300);
        return () => {
            restoreFramesRef.current.forEach((frame) => window.cancelAnimationFrame(frame));
            restoreFramesRef.current = [];
            window.clearTimeout(settle);
        };
    }, [node.id]);

    useEffect(() => {
        const list = listRef.current;
        if (!list) return;
        const save = () => {
            const top = list.scrollTop;
            // Nodes are unmounted entirely when scrolled off-canvas (visibleNodes filter), and
            // the browser fires a final scroll event with a clamped/zero scrollTop during that
            // teardown. Persist only while the list is genuinely visible on screen — use the
            // bounding rect, which is reliable regardless of whether hiding is done via
            // display:none or a viewport cull that unmounts the node.
            const rect = list.getBoundingClientRect();
            const onScreen = list.isConnected && rect.width > 0 && rect.height > 0 && rect.bottom > 0 && rect.top < window.innerHeight && rect.right > 0 && rect.left < window.innerWidth;
            if (!onScreen) return;
            // Skip the teardown scroll event that resets scrollTop to 0 while content is scrollable.
            const maxTop = list.scrollHeight - list.clientHeight;
            if (top === 0 && maxTop > 0 && lastScrollTopRef.current > 0) return;
            lastScrollTopRef.current = top;
            shouldFollowTailRef.current = maxTop - top < 24;
            try {
                const stored = window.localStorage.getItem(CHAT_SCROLL_POSITION_KEY);
                const positions = stored ? (JSON.parse(stored) as Record<string, number>) : {};
                positions[node.id] = top;
                window.localStorage.setItem(CHAT_SCROLL_POSITION_KEY, JSON.stringify(positions));
            } catch {
                // Ignore storage failures; scrolling should remain fully functional in private mode.
            }
        };
        list.addEventListener("scroll", save, { passive: true });
        return () => {
            list.removeEventListener("scroll", save);
        };
    }, [node.id]);

    useEffect(() => {
        const list = listRef.current;
        if (!list || !shouldFollowTailRef.current) return;
        const frame = window.requestAnimationFrame(() => {
            list.scrollTop = list.scrollHeight;
        });
        return () => window.cancelAnimationFrame(frame);
    }, [messages, loading, contextText]);

    // Canvas container preventDefaults wheel (for zoom). Stop it on the list target
    // so overflow scrolling works — same pattern as text-node textarea.
    useEffect(() => {
        const list = listRef.current;
        if (!list) return;
        const handleWheel = (event: WheelEvent) => {
            event.stopPropagation();
        };
        list.addEventListener("wheel", handleWheel, { passive: true });
        return () => list.removeEventListener("wheel", handleWheel);
    }, []);

    const submit = () => {
        const text = draft.trim() || contextText;
        if ((!text && !linkedMedia.length) || !textEnabled) return;
        updateDraft("");
        clearChatDraft(node.id);
        // 正在跑的时候也不丢掉：交给画布按顺序排队（见 project.tsx 的 chatSendQueueRef）。
        onSend(node.id, text, { ...sendOptions, linkedMedia });
    };

    /** 跑着的时候快捷回复照样可点 —— 会排进队列，等这一轮结束再执行。 */
    const canQuickReply = textEnabled;
    const quickReplies = useMemo(
        () =>
            [
                {
                    // 「转为剧本格式」排在「按照你的建议继续」上面（用户 2026-12-10）：
                    // 点按钮发出带范例的格式说明正文，不是按钮标签。
                    key: "toScriptFormat",
                    label: t("canvas.chat.toScriptFormat"),
                    hint: t("canvas.chat.toScriptFormatHint"),
                    text: t("canvas.chat.toScriptFormatMessage"),
                    icon: ScrollText,
                },
                { key: "continue", label: t("canvas.chat.continueSuggestion"), hint: t("canvas.chat.continueSuggestionHint"), icon: Sparkles },
                {
                    // 「梳理资产提示词」排在「确认并生图」**左边**（用户 2026-12-06）：
                    // 先把资产提示词理清楚，再确认生图。
                    key: "organizeAssets",
                    label: t("canvas.chat.organizeAssetPrompts"),
                    hint: t("canvas.chat.organizeAssetPromptsHint"),
                    text: t("canvas.chat.organizeAssetPromptsMessage"),
                    icon: ListChecks,
                },
                {
                    key: "image",
                    label: t("canvas.chat.confirmGenerateImage"),
                    hint: t("canvas.chat.confirmGenerateImageHint"),
                    // 发出的是正文，不是按钮标签：点「确认并生图」→ 发送「确认并生成相关资产图。」
                    text: t("canvas.chat.confirmGenerateImageMessage"),
                    icon: ImageIcon,
                },
                {
                    // 「识别资产内容」排在「确认并生图」**右边**（用户 2026-12-09）：
                    // 发出的是正文「识别我提供给你的资产和音频内容。」，不是按钮标签。
                    key: "identifyAssets",
                    label: t("canvas.chat.identifyAssets"),
                    hint: t("canvas.chat.identifyAssetsHint"),
                    text: t("canvas.chat.identifyAssetsMessage"),
                    icon: ScanSearch,
                },
                { key: "organize15s", label: t("canvas.chat.organizeVideoPrompts15s"), hint: t("canvas.chat.organizeVideoPrompts15sHint"), icon: Pencil },
                {
                    // 「梳理成45秒一段」：点按钮发出的正文与标签一致（用户 2026-12-16）。
                    key: "organize45s",
                    label: t("canvas.chat.organizeVideoPrompts45s"),
                    hint: t("canvas.chat.organizeVideoPrompts45sHint"),
                    text: t("canvas.chat.organizeVideoPrompts45sMessage"),
                    icon: Pencil,
                },
                {
                    key: "video",
                    label: t("canvas.chat.confirmGenerateVideo"),
                    hint: t("canvas.chat.confirmGenerateVideoHint"),
                    text: t("canvas.chat.confirmGenerateVideoMessage"),
                    icon: Video,
                },
                {
                    key: "videoMerge",
                    label: t("canvas.chat.createVideoMerge"),
                    hint: t("canvas.chat.createVideoMergeHint"),
                    text: t("canvas.chat.createVideoMergeMessage"),
                    icon: Combine,
                },
            ] as const,
        [t],
    );
    const submitQuickReply = (text: string) => {
        if (!canQuickReply || !text.trim()) return;
        updateDraft("");
        clearChatDraft(node.id);
        onSend(node.id, text.trim(), { ...sendOptions, linkedMedia });
    };

    const toggleText = () => {};

    const toggleSkill = (skillId: string) => {
        if (skillId === "canvas") return;
        const selected = new Set(enabledSkillIds);
        if (selected.has(skillId)) selected.delete(skillId);
        else selected.add(skillId);
        onSkillsChange?.(node.id, Array.from(selected));
    };

    /**
     * 技能导入：一个 .json 工具包、一个 .md 文档技能，或者整个技能文件夹（选目录）。
     * 三种都先收成 `{ path, text }[]` 再交给 parseSkillSources 判型 ——
     * 判型只写在一处，UI 这边不重复一套规则，免得两边慢慢走偏。
     */
    const importSkillPack = async (fileList: FileList | File[] | null | undefined) => {
        // 文件夹里往往混着图片/字体，只读文本类：读二进制既没意义又容易撑爆内存。
        const files = Array.from(fileList || []).filter((file) => SKILL_IMPORT_READABLE_RE.test(file.webkitRelativePath || file.name));
        if (!files.length) {
            message.error(t("canvas.chat.skillsNoReadableFile"));
            return;
        }
        try {
            const sources = await Promise.all(
                files.map(async (file) => ({ path: file.webkitRelativePath || file.name, text: await file.text() })),
            );
            /*
             * 两种选法要分开处理，否则会误报「文件夹里没有 SKILL.md」：
             *  - 选目录（路径里带 /）或一组文件合起来是一个技能 → 只装一个；
             *  - 平铺多选几个 .json/.md → 每个都是独立技能，逐个装。
             */
            const standalone = sources.length > 1 && sources.every((source) => !source.path.includes("/") && SKILL_IMPORT_STANDALONE_RE.test(source.path));
            const packs = (standalone ? sources.map((source) => parseSkillSources([source])) : [parseSkillSources(sources)]).map((pack) => upsertPack(pack));
            const nextIds = Array.from(new Set([...enabledSkillIds, ...packs.map((pack) => pack.id)]));
            onSkillsChange?.(node.id, nextIds);
            message.success(
                packs.length > 1
                    ? t("canvas.chat.skillsPackInstalledMany", {
                          count: packs.length,
                          names: packs.map((pack) => localSkillPackDisplayName(pack)).join("、"),
                      })
                    : t("canvas.chat.skillsPackInstalled", { name: localSkillPackDisplayName(packs[0]) }),
            );
        } catch (error) {
            message.error(t("canvas.chat.skillsPackInstallFailed", { error: error instanceof Error ? error.message : String(error) }));
        } finally {
            if (skillPackInputRef.current) skillPackInputRef.current.value = "";
            if (skillFolderInputRef.current) skillFolderInputRef.current.value = "";
        }
    };

    const removeSkillPack = (skillId: string) => {
        uninstallPack(skillId);
        onSkillsChange?.(
            node.id,
            enabledSkillIds.filter((id) => id !== skillId),
        );
        message.success(t("canvas.chat.skillsPackRemoved"));
    };

    const renameSkillAlias = (skillId: string) => {
        const pack = installedPacks.find((item) => item.id === skillId);
        if (!pack) return;
        let nextAlias = pack.alias || "";
        modal.confirm({
            title: t("canvas.chat.skillsAliasTitle"),
            content: (
                <div className="space-y-2 pt-1">
                    <div className="text-xs opacity-60">{t("canvas.chat.skillsAliasHint", { name: pack.name })}</div>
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
                setSkillAlias(skillId, nextAlias);
                message.success(t("canvas.chat.skillsAliasSaved"));
            },
        });
    };

    const bindAgent = (agentId: string | undefined) => {
        onAgentChange?.(node.id, agentId);
        setAgentOpen(false);
    };

    /**
     * Agent 导入：一个 .json、一个 .md（人设正文），或整个 agent 文件夹。
     * 判型集中在 parseCanvasAgentSources，UI 只负责收文件。
     */
    const importAgent = async (fileList: FileList | File[] | null | undefined) => {
        const files = Array.from(fileList || []).filter((file) => AGENT_IMPORT_READABLE_RE.test(file.webkitRelativePath || file.name));
        if (!files.length) {
            message.error(t("canvas.chat.agentNoReadableFile"));
            return;
        }
        try {
            const sources = await Promise.all(
                files.map(async (file) => ({ path: file.webkitRelativePath || file.name, text: await file.text() })),
            );
            const standalone = sources.length > 1 && sources.every((source) => !source.path.includes("/") && AGENT_IMPORT_STANDALONE_RE.test(source.path));
            const agents = (standalone ? sources.map((source) => parseCanvasAgentSources([source])) : [parseCanvasAgentSources(sources)]).map((agent) =>
                upsertAgent(agent),
            );
            onAgentChange?.(node.id, agents[0].id);
            setAgentOpen(false);
            message.success(
                agents.length > 1
                    ? t("canvas.chat.agentInstalledMany", { count: agents.length, names: agents.map((agent) => agent.name).join("、") })
                    : t("canvas.chat.agentInstalled", { name: agents[0].name }),
            );
        } catch (error) {
            message.error(t("canvas.chat.agentInstallFailed", { error: error instanceof Error ? error.message : String(error) }));
        } finally {
            if (agentInputRef.current) agentInputRef.current.value = "";
            if (agentFolderInputRef.current) agentFolderInputRef.current.value = "";
        }
    };

    const removeAgent = (agentId: string) => {
        uninstallAgent(agentId);
        if (node.metadata?.agentId === agentId) onAgentChange?.(node.id, undefined);
        message.success(t("canvas.chat.agentRemoved"));
    };

    const stopIfInteractive = (event: ReactMouseEvent | ReactPointerEvent) => {
        const target = event.target;
        if (!(target instanceof Element)) return;
        if (target.closest("[data-canvas-selectable-text],[data-canvas-text-input],textarea,button,input,[contenteditable='true'],.ant-select")) {
            event.stopPropagation();
        }
    };

    /**
     * 消息列表内容拖动查看（对齐脚本生成器表体手感）：
     * - 中键按住拖：快速滑动内容（约 2.5×），不用抓手光标
     * - 空格 + 左键拖：与脚本表相同的 grab 平移
     */
    const MIDDLE_SCROLL_SPEED = 2.5;
    const [spacePanArmed, setSpacePanArmed] = useState(false);
    const [listPanMode, setListPanMode] = useState<"middle" | "space" | null>(null);
    const spaceHeldRef = useRef(false);
    const spaceHoverRef = useRef(false);
    const listPanRef = useRef<{
        pointerId: number;
        startX: number;
        startY: number;
        scrollLeft: number;
        scrollTop: number;
        mode: "middle" | "space";
        speed: number;
    } | null>(null);

    useEffect(() => {
        const isEditableTarget = (target: EventTarget | null) => {
            if (!(target instanceof Element)) return false;
            return (
                target instanceof HTMLInputElement ||
                target instanceof HTMLTextAreaElement ||
                target instanceof HTMLSelectElement ||
                Boolean(target.closest("[contenteditable='true'],[data-canvas-text-input]"))
            );
        };
        const syncArmed = () => setSpacePanArmed(spaceHeldRef.current && spaceHoverRef.current);
        const handleKeyDown = (event: KeyboardEvent) => {
            if (event.code !== "Space") return;
            spaceHeldRef.current = true;
            if (isEditableTarget(event.target)) return;
            // 悬停在消息列表上时挡掉页面空格滚动，与脚本表一致。
            if (spaceHoverRef.current) event.preventDefault();
            syncArmed();
        };
        const handleKeyUp = (event: KeyboardEvent) => {
            if (event.code !== "Space") return;
            spaceHeldRef.current = false;
            if (listPanRef.current?.mode === "space") {
                listPanRef.current = null;
                setListPanMode(null);
            }
            syncArmed();
        };
        const handleBlur = () => {
            spaceHeldRef.current = false;
            listPanRef.current = null;
            setListPanMode(null);
            syncArmed();
        };
        window.addEventListener("keydown", handleKeyDown);
        window.addEventListener("keyup", handleKeyUp);
        window.addEventListener("blur", handleBlur);
        return () => {
            window.removeEventListener("keydown", handleKeyDown);
            window.removeEventListener("keyup", handleKeyUp);
            window.removeEventListener("blur", handleBlur);
        };
    }, []);

    const endListPan = (pointerId?: number) => {
        const pan = listPanRef.current;
        if (!pan) return;
        if (pointerId != null && pan.pointerId !== pointerId) return;
        listPanRef.current = null;
        setListPanMode(null);
        try {
            if (pointerId != null) listRef.current?.releasePointerCapture(pointerId);
        } catch {
            // ignore
        }
    };

    const handleListPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
        // 列表区域一律不冒泡到节点拖拽；标题条仍可拖动窗口。
        event.stopPropagation();
        const list = listRef.current;
        if (!list) return;

        const middle = event.button === 1;
        const spaceLeft = event.button === 0 && spacePanArmed;
        if (!middle && !spaceLeft) return;

        event.preventDefault();
        const mode = middle ? "middle" : "space";
        listPanRef.current = {
            pointerId: event.pointerId,
            startX: event.clientX,
            startY: event.clientY,
            scrollLeft: list.scrollLeft,
            scrollTop: list.scrollTop,
            mode,
            speed: middle ? MIDDLE_SCROLL_SPEED : 1,
        };
        setListPanMode(mode);
        try {
            list.setPointerCapture(event.pointerId);
        } catch {
            // ignore
        }
    };

    const handleListPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
        const pan = listPanRef.current;
        if (!pan || pan.pointerId !== event.pointerId) return;
        const list = listRef.current;
        if (!list) return;
        event.preventDefault();
        list.scrollLeft = pan.scrollLeft - (event.clientX - pan.startX) * pan.speed;
        list.scrollTop = pan.scrollTop - (event.clientY - pan.startY) * pan.speed;
    };

    const handleListPointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
        endListPan(event.pointerId);
    };

    const sendLabel = t("canvas.chat.send");

    const handleBlankDoubleClick = (event: ReactMouseEvent) => {
        if (!onToggleDock) return;
        const target = event.target;
        if (!(target instanceof Element)) return;
        if (
            target.closest(
                "button,a,input,textarea,select,label,[contenteditable='true'],[data-canvas-selectable-text],[data-canvas-text-input],.ant-select,.ant-select-dropdown,img,video,audio,[data-ref-chip],[data-ref-chip-handle]",
            )
        ) {
            return;
        }
        event.preventDefault();
        event.stopPropagation();
        onToggleDock();
    };

    return (
        <div
            className={`canvas-chat-shell flex h-full w-full flex-col overflow-hidden text-[20px] ${docked ? "cursor-auto pt-1" : "cursor-move pt-16"}`}
            style={{ color: theme.node.text }}
            title={onToggleDock ? (docked ? t("canvas.chat.dockHint") : t("canvas.chat.doubleClickDock")) : undefined}
            onDoubleClick={handleBlankDoubleClick}
        >
            <div className={`z-20 flex flex-col gap-1 px-2 ${docked ? "relative shrink-0 pb-1" : "absolute inset-x-2 top-2"}`}>
                <div className="flex items-center gap-2">
                    {/* 吸附态顶栏已有标题，这里只留模型选择，避免再占一整行空白。 */}
                    {!docked ? (
                        <div className="inline-flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1.5 text-[20px] font-medium opacity-80" style={{ background: withAlpha(theme.toolbar.panel, 0.87), borderColor: theme.node.stroke }}>
                            <MessageSquareText className="size-4" />
                            {t("canvas.chat.title")}
                        </div>
                    ) : null}
                    {textEnabled ? (
                        <div className="min-w-0 flex-1 cursor-auto" onMouseDown={(event) => event.stopPropagation()} onPointerDown={(event) => event.stopPropagation()}>
                            <ModelChannelPicker
                                config={{ ...globalConfig, model: textModel, reasoningEffort: node.metadata?.reasoningEffort || globalConfig.reasoningEffort || defaultConfig.reasoningEffort }}
                                value={textModel}
                                onChange={(model) => {
                                    if (isCursorAgentModel(model) && !String(globalConfig.cursorApiKey || "").trim()) {
                                        openPreferencesDialog();
                                        return;
                                    }
                                    onModelChange(node.id, model);
                                }}
                                capability="text"
                                onMissingConfig={() => openConfigDialog(true)}
                                className="w-full min-w-0"
                                buttonClassName="!h-11 !w-full !max-w-full !rounded-full !border !px-3.5 !text-[20px] !font-medium"
                                buttonStyle={{ borderColor: theme.node.stroke, background: withAlpha(theme.toolbar.panel, 0.87) }}
                                placement="bottomLeft"
                                size="comfortable"
                                fallbackColor={theme.node.panel === canvasThemes.dark.node.panel ? "#38bdf8" : "#0284c7"}
                                placeholder={t("canvas.chat.selectTextModel")}
                                extraOptions={[
                                    {
                                        value: CURSOR_AGENT_MODEL_ID,
                                        label: t("canvas.chat.cursorAgentOption"),
                                        title: t("canvas.chat.cursorAgentOptionHint"),
                                    },
                                ]}
                            />
                        </div>
                    ) : null}
                </div>
            </div>

            <div
                ref={listRef}
                data-canvas-no-zoom
                data-canvas-scroll-managed="self"
                className={`thin-scrollbar min-h-0 flex-1 space-y-2 overflow-y-auto overscroll-contain px-3 pb-2 pt-1 ${
                    listPanMode === "space"
                        ? "cursor-grabbing select-none"
                        : listPanMode === "middle"
                          ? "select-none"
                          : spacePanArmed
                            ? "cursor-grab"
                            : ""
                }`}
                onWheel={(event) => event.stopPropagation()}
                onPointerEnter={() => {
                    spaceHoverRef.current = true;
                    setSpacePanArmed(spaceHeldRef.current);
                }}
                onPointerLeave={() => {
                    spaceHoverRef.current = false;
                    setSpacePanArmed(false);
                }}
                onMouseDown={(event) => {
                    // 左键点空白仍可能拖节点；空格平移 / 中键滚动必须拦住。
                    if (event.button === 1 || (event.button === 0 && spacePanArmed)) {
                        event.preventDefault();
                        event.stopPropagation();
                        return;
                    }
                    stopIfInteractive(event);
                }}
                onAuxClick={(event) => {
                    // 拦掉浏览器中键默认「自动滚动」圆环，改由我们按住拖动滑动。
                    if (event.button === 1) {
                        event.preventDefault();
                        event.stopPropagation();
                    }
                }}
                onDragStart={(event) => {
                    // 中键/空格拖时禁止拖出图片。
                    if (listPanRef.current) event.preventDefault();
                }}
                onPointerDown={handleListPointerDown}
                onPointerMove={handleListPointerMove}
                onPointerUp={handleListPointerUp}
                onPointerCancel={handleListPointerUp}
            >
                {contextText || linkedMedia.length ? (
                    <div className="space-y-2 rounded-xl border px-3 py-2 leading-relaxed opacity-80" style={{ ...bodyTextStyle, background: theme.node.panel, borderColor: theme.node.stroke }}>
                        {contextText ? (
                            <div data-canvas-selectable-text className="cursor-text select-text">
                                <div className="mb-1 font-semibold uppercase opacity-50" style={metaTextStyle}>{t("canvas.chat.linkedInputLabel")}</div>
                                <div className="line-clamp-4 whitespace-pre-wrap break-words">{contextText}</div>
                            </div>
                        ) : null}
                        {linkedMedia.length ? (
                            <div>
                                <div className="mb-1.5 text-[20px] font-semibold uppercase opacity-50">{t("canvas.chat.linkedMediaLabel")}</div>
                                <div className="flex flex-wrap gap-1.5">
                                    {linkedMedia.map((reference, index) => {
                                        const dragging = mediaDrag.draggingId === String(index);
                                        const isDropTarget = mediaDrag.dragOverId === String(index) && Boolean(mediaDrag.draggingId) && !dragging;
                                        return (
                                            <div
                                                key={reference.id}
                                                {...mediaDrag.rowProps(String(index))}
                                                className={`relative flex h-14 items-stretch overflow-hidden rounded-lg border transition ${isDropTarget ? "ring-2 ring-sky-500" : ""} ${dragging ? "opacity-40" : ""}`}
                                                style={{ borderColor: isDropTarget ? "#0ea5e9" : theme.node.stroke, touchAction: "none", userSelect: "none", WebkitUserDrag: "none" } as React.CSSProperties}
                                                title={reference.title}
                                                onMouseDown={(event) => event.stopPropagation()}
                                            >
                                                <span
                                                    className="flex w-4 shrink-0 cursor-grab touch-none items-center justify-center opacity-50 active:cursor-grabbing"
                                                    title={t("canvas.chat.reorderHint")}
                                                    aria-label={t("canvas.chat.reorderHint")}
                                                    {...(onReorderLinkedMedia ? mediaDrag.handleProps(String(index)) : {})}
                                                >
                                                    <GripVertical className="size-3" />
                                                </span>
                                                <span className="relative min-w-0 flex-1">
                                                    {reference.kind === "audio" ? (
                                                        // 音频没有可当封面的帧：图标 + 标题，和图片 / 视频同一排显示，
                                                        // 让「连进来的音轨」在引用区能被看见（用户 2026-12-06）。
                                                        <div
                                                            className="flex h-full w-32 flex-col justify-end gap-0.5 px-1.5 pb-1"
                                                            title={reference.title}
                                                        >
                                                            <Music className="size-3.5 shrink-0 opacity-60" />
                                                            <span className="truncate text-[10px] leading-tight opacity-80">{reference.title}</span>
                                                        </div>
                                                    ) : reference.kind === "image" && reference.previewUrl ? (
                                                        <img src={reference.previewUrl} alt={reference.title} decoding="async" className="pointer-events-none h-full w-full select-none object-cover" draggable={false} />
                                                    ) : reference.kind === "video" && reference.previewUrl ? (
                                                        <video src={reference.previewUrl} muted playsInline preload="metadata" className="pointer-events-none h-full w-full object-cover" draggable={false} />
                                                    ) : (
                                                        <div className="flex h-full w-full items-center justify-center opacity-50">{reference.kind === "video" ? <Video className="size-4" /> : <ImageIcon className="size-4" />}</div>
                                                    )}
                                                    {reference.kind === "video" ? (
                                                        <span className="absolute bottom-0.5 right-0.5 rounded bg-black/65 px-1 text-[9px] text-white">
                                                            <Video className="inline size-2.5" />
                                                        </span>
                                                    ) : null}
                                                    <button
                                                        type="button"
                                                        className="absolute left-0.5 top-0.5 inline-flex items-center gap-0.5 rounded bg-black/70 px-1 py-0.5 text-[9px] font-medium text-white opacity-90 transition hover:opacity-100"
                                                        title={t("canvas.chat.citeReferenceHint")}
                                                        aria-label={t("canvas.chat.citeReference")}
                                                        onMouseDown={(event) => event.stopPropagation()}
                                                        onPointerDown={(event) => event.stopPropagation()}
                                                        onClick={(event) => {
                                                            event.stopPropagation();
                                                            citeReference(reference);
                                                        }}
                                                    >
                                                        <AtSign className="size-2.5" />
                                                        {t("canvas.chat.citeReference")}
                                                    </button>
                                                </span>
                                            </div>
                                        );
                                    })}
                                </div>
                            </div>
                        ) : null}
                    </div>
                ) : null}

                {messages.length === 0 ? (
                    <div className="flex h-full min-h-32 flex-col items-center justify-center gap-2 px-4 text-center opacity-55" style={bodyTextStyle}>
                        <MessageSquareText className="size-6 opacity-40" />
                        <span>{contextText || linkedMedia.length ? t("canvas.chat.emptyWithLinked") : t("canvas.chat.empty")}</span>
                    </div>
                ) : (
                    messages.map((message) => (
                        <ChatBubble
                            key={message.id}
                            message={message}
                            theme={theme}
                            fontSize={fontSize}
                            onInsertImage={onInsertImage}
                            onCiteImage={citeBubbleImage}
                            onPreviewMedia={setPreviewMedia}
                            onMaximize={() => setPreviewMessageId(message.id)}
                            onDelete={() => {
                                if (previewMessageId === message.id) setPreviewMessageId(null);
                                onDeleteMessage?.(node.id, message.id);
                            }}
                        />
                    ))
                )}
            </div>

            <div className="shrink-0 cursor-auto border-t p-2" style={{ borderColor: theme.node.stroke }} onMouseDown={(event) => event.stopPropagation()} onPointerDown={(event) => event.stopPropagation()}>
                {activeReferences.length ? (
                    <div className="mb-1.5 flex flex-wrap items-center gap-1">
                        {activeReferences.slice(0, 6).map((reference, index) => {
                            const dragging = chipDrag.draggingId === String(index);
                            const isDropTarget = chipDrag.dragOverId === String(index) && Boolean(chipDrag.draggingId) && !dragging;
                            return (
                                <span
                                    key={reference.id}
                                    {...chipDrag.rowProps(String(index))}
                                    data-ref-chip={index}
                                    className={`inline-flex max-w-36 items-center gap-1 rounded-md border px-2 py-1 text-[20px] ${isDropTarget ? "ring-2 ring-sky-500" : ""} ${dragging ? "opacity-40" : ""}`}
                                    style={{ borderColor: isDropTarget ? "#0ea5e9" : theme.node.stroke, background: theme.node.panel, touchAction: "none", userSelect: "none" }}
                                    title={reference.title}
                                >
                                    <span
                                        data-ref-chip-handle={index}
                                        className="cursor-grab touch-none opacity-45 active:cursor-grabbing"
                                        title={t("canvas.chat.reorderHint")}
                                        aria-label={t("canvas.chat.reorderHint")}
                                        {...(onReorderLinkedMedia ? chipDrag.handleProps(String(index)) : {})}
                                    >
                                        <GripVertical className="size-3" />
                                    </span>
                                    <button
                                        type="button"
                                        className="inline-flex min-w-0 max-w-full items-center gap-1 rounded-sm opacity-90 transition hover:opacity-100"
                                        title={t("canvas.chat.citeReferenceHint")}
                                        aria-label={`${t("canvas.chat.citeReference")} ${reference.label}`}
                                        onMouseDown={(event) => event.stopPropagation()}
                                        onPointerDown={(event) => event.stopPropagation()}
                                        onClick={(event) => {
                                            event.stopPropagation();
                                            if (chipDrag.draggingId) return;
                                            citeReference(reference);
                                        }}
                                    >
                                        {reference.kind === "image" && reference.previewUrl ? <img src={reference.previewUrl} alt="" draggable={false} className="size-5 rounded object-cover" /> : null}
                                        {reference.kind === "video" ? <Video className="size-4 opacity-70" /> : null}
                                        <AtSign className="size-3 shrink-0 opacity-60" />
                                        <span className="truncate">{reference.label}</span>
                                    </button>
                                </span>
                            );
                        })}
                    </div>
                ) : null}

                <div className="mb-1.5 flex flex-wrap items-center gap-1">
                    <ModeToggle active={true} label={t("canvas.chat.modeText")} icon={<MessageSquareText className="size-4" />} theme={theme} onClick={toggleText} locked />
                    {/* 「画布」单独提出：右侧齿轮配置生图/视频模型（默认跟随偏好）。生图改走画布技能，不再单独开「生图」开关。 */}
                    {textEnabled ? (
                        <div className="relative flex items-center gap-0.5" ref={canvasModelsRootRef}>
                            <ModeToggle
                                active={canvasSkillEnabled}
                                label={t("canvas.chat.skillCanvas")}
                                title={t("canvas.chat.skillCanvasDesc")}
                                icon={<LayoutGrid className="size-4" />}
                                theme={theme}
                                onClick={() => undefined}
                                locked
                            />
                            <button
                                type="button"
                                className="inline-flex size-8 shrink-0 items-center justify-center rounded-full border transition"
                                style={{
                                    background: canvasModelsOpen ? theme.toolbar.activeBg : withAlpha(theme.toolbar.panel, 0.67),
                                    color: canvasModelsOpen ? theme.toolbar.activeText : theme.node.text,
                                    borderColor: canvasModelsOpen ? "transparent" : theme.node.stroke,
                                    opacity: canvasModelsOpen ? 1 : 0.75,
                                }}
                                title={t("canvas.chat.canvasModelsConfig")}
                                aria-label={t("canvas.chat.canvasModelsConfig")}
                                onClick={() => {
                                    setCanvasModelsOpen((open) => !open);
                                    setSkillsOpen(false);
                                    setAgentOpen(false);
                                }}
                            >
                                <Settings2 className="size-3.5" />
                            </button>
                            {canvasModelsOpen ? (
                                <div
                                    data-canvas-no-zoom
                                    className="absolute bottom-full left-0 z-30 mb-1 w-[26rem] max-h-[min(70vh,36rem)] overflow-y-auto rounded-xl border p-2.5 shadow-lg text-[20px]"
                                    style={{ background: theme.toolbar.panel, borderColor: theme.node.stroke, color: theme.node.text }}
                                    onMouseDown={(event) => event.stopPropagation()}
                                    onPointerDown={(event) => event.stopPropagation()}
                                    onWheel={(event) => event.stopPropagation()}
                                >
                                    <div className="mb-1.5 flex items-center justify-between gap-2">
                                        <div className="min-w-0 truncate text-[20px] font-semibold uppercase opacity-55">{t("canvas.chat.canvasModelsTitle")}</div>
                                        <button
                                            type="button"
                                            className="grid size-6 shrink-0 place-items-center rounded-md opacity-55 transition hover:opacity-100"
                                            style={{ color: theme.node.text }}
                                            title={t("common.close")}
                                            aria-label={t("common.close")}
                                            onClick={() => setCanvasModelsOpen(false)}
                                        >
                                            <X className="size-3.5" />
                                        </button>
                                    </div>
                                    <div className="space-y-3">
                                        <div>
                                            <div className="mb-1 text-[18px] font-medium opacity-70">{t("canvas.chat.canvasStyle")}</div>
                                            <CanvasStylePicker
                                                value={canvasStyleTemplateId || undefined}
                                                onChange={(styleTemplateId) => patchCanvasGen({ chatCanvasStyleTemplateId: styleTemplateId || "" })}
                                                buttonClassName="!h-9 !w-full !max-w-full !justify-start !rounded-xl !px-3"
                                                placement="topLeft"
                                            />
                                        </div>
                                        <div>
                                            <div className="mb-1 text-[18px] font-medium opacity-70">{t("canvas.chat.canvasImageModel")}</div>
                                            <ModelChannelPicker
                                                config={{ ...globalConfig, model: canvasImageModelStored || preferenceImageModel }}
                                                value={canvasImageModelValue}
                                                onChange={(model) => patchCanvasGen({ chatCanvasImageModel: model === CANVAS_MODEL_FOLLOW ? "" : model })}
                                                capability="image"
                                                onMissingConfig={() => openConfigDialog(true)}
                                                className="w-full min-w-0"
                                                buttonClassName="!h-11 !w-full !max-w-full !justify-start !rounded-xl !px-3"
                                                placement="topLeft"
                                                size="comfortable"
                                                placeholder={t("canvas.chat.followPreference")}
                                                extraOptions={followOption}
                                                resolution={imageChargeResolution({ quality: canvasImageQualityStored || "high", size: effectiveImageSize })}
                                            />
                                        </div>
                                        <CanvasSettingChoiceRow
                                            label={t("canvas.chat.canvasImageSize")}
                                            theme={theme}
                                            choices={imageSizeChoices}
                                            value={effectiveImageSize}
                                            onChange={(size) => patchCanvasGen({ chatCanvasImageSize: size })}
                                        />
                                        <CanvasSettingChoiceRow
                                            label={t("canvas.chat.canvasImageQuality")}
                                            theme={theme}
                                            choices={imageQualityChoices}
                                            value={canvasImageQualityStored || "high"}
                                            onChange={(quality) => patchCanvasGen({ chatCanvasImageQuality: quality })}
                                        />
                                        <div className="border-t pt-2" style={{ borderColor: withAlpha(theme.node.stroke, 0.55) }}>
                                            <div className="mb-1 text-[18px] font-medium opacity-70">{t("canvas.chat.canvasVideoModel")}</div>
                                            <ModelChannelPicker
                                                config={{ ...globalConfig, model: canvasVideoModelStored || preferenceVideoModel }}
                                                value={canvasVideoModelValue}
                                                onChange={patchCanvasVideoModel}
                                                capability="video"
                                                onMissingConfig={() => openConfigDialog(true)}
                                                className="w-full min-w-0"
                                                buttonClassName="!h-11 !w-full !max-w-full !justify-start !rounded-xl !px-3"
                                                placement="topLeft"
                                                size="comfortable"
                                                placeholder={t("canvas.chat.followPreference")}
                                                extraOptions={followOption}
                                                resolution={videoChargeResolution(effectiveVideoVquality)}
                                            />
                                        </div>
                                        <CanvasSettingChoiceRow
                                            label={t("canvas.chat.canvasVideoSize")}
                                            theme={theme}
                                            choices={videoSizeChoices}
                                            value={effectiveVideoSize}
                                            onChange={(size) => {
                                                const nextVquality = snapChatCanvasVideoVquality(
                                                    canvasVideoVqualityStored || effectiveVideoVquality,
                                                    effectiveVideoModel,
                                                    size,
                                                    videoResolutionChoices,
                                                );
                                                patchCanvasGen({ chatCanvasVideoSize: size, chatCanvasVideoVquality: nextVquality });
                                            }}
                                        />
                                        <CanvasSettingChoiceRow
                                            label={t("canvas.chat.canvasVideoResolution")}
                                            theme={theme}
                                            choices={videoResolutionChoices}
                                            value={effectiveVideoVquality}
                                            onChange={(vquality) => patchCanvasGen({ chatCanvasVideoVquality: vquality })}
                                        />
                                    </div>
                                </div>
                            ) : null}
                        </div>
                    ) : null}
                    {textEnabled ? (
                        <div className="relative" ref={skillsRootRef}>
                            <ModeToggle
                                active={otherSkillCount > 0 || skillsOpen}
                                label={otherSkillCount ? `${t("canvas.chat.skills")} ${otherSkillCount}` : t("canvas.chat.skills")}
                                icon={<Wrench className="size-4" />}
                                theme={theme}
                                onClick={() => {
                                    setSkillsOpen((open) => !open);
                                    setAgentOpen(false);
                                    setCanvasModelsOpen(false);
                                }}
                            />
                            {skillsOpen ? createPortal(
                                <div
                                    ref={skillsPanelRef}
                                    data-canvas-no-zoom
                                    data-canvas-shortcuts-ignore
                                    className="flex flex-col rounded-xl border p-2.5 shadow-lg text-[20px]"
                                    style={{ ...skillsPanelStyle, background: theme.toolbar.panel, borderColor: theme.node.stroke, color: theme.node.text }}
                                    onMouseDown={(event) => event.stopPropagation()}
                                    onPointerDown={(event) => event.stopPropagation()}
                                    /*
                                     * 画布把滚轮当缩放（atelier-canvas 的 handleWheel 只放行 `data-canvas-no-zoom`）。
                                     * 少了这两个，面板里滚动会缩放整个画布、列表一动不动 —— 用户反馈过的那个 bug。
                                     * 两个都要：`data-canvas-no-zoom` 让画布的 React/native 两个监听都提前 return，
                                     * `onWheel` 再兜一层，保证事件根本不上浮到画布容器。
                                     */
                                    onWheel={(event) => event.stopPropagation()}
                                >
                                    <div className="mb-2 flex items-center justify-between gap-2">
                                        <div className="min-w-0 truncate text-[20px] font-semibold uppercase opacity-55">{t("canvas.chat.skillsTitle")}</div>
                                        <div className="flex shrink-0 items-center gap-1">
                                            <button
                                                type="button"
                                                className="inline-flex items-center gap-1 whitespace-nowrap rounded-md border px-2 py-1 text-[20px] opacity-80 transition hover:opacity-100"
                                                style={{ borderColor: theme.node.stroke }}
                                                onClick={() => skillPackInputRef.current?.click()}
                                                title={t("canvas.chat.skillsImportHint")}
                                            >
                                                <Upload className="size-3.5" />
                                                {t("canvas.chat.skillsImport")}
                                            </button>
                                            {/* 一个 input 不能既选文件又选目录，所以文件夹单独一个隐藏 input + 一个按钮。
                                                图标按钮而不是文字：中英文按钮并排会把这一行撑破（面板是定宽）。 */}
                                            <button
                                                type="button"
                                                className="grid size-6 shrink-0 place-items-center rounded-md border opacity-80 transition hover:opacity-100"
                                                style={{ borderColor: theme.node.stroke, color: theme.node.text }}
                                                onClick={() => skillFolderInputRef.current?.click()}
                                                title={t("canvas.chat.skillsImportFolderHint")}
                                                aria-label={t("canvas.chat.skillsImportFolder")}
                                            >
                                                <FolderOpen className="size-3.5" />
                                            </button>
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
                                                // webkitdirectory 是 Chromium 的目录选择开关，React 的类型里没有，只能展开塞进去。
                                                {...({ webkitdirectory: "", directory: "" } as Record<string, string>)}
                                                className="hidden"
                                                onChange={(event) => void importSkillPack(event.target.files)}
                                            />
                                            <button
                                                type="button"
                                                className="grid size-6 shrink-0 place-items-center rounded-md opacity-55 transition hover:opacity-100"
                                                style={{ color: theme.node.text }}
                                                title={t("common.close")}
                                                aria-label={t("common.close")}
                                                onClick={() => setSkillsOpen(false)}
                                            >
                                                <X className="size-3.5" />
                                            </button>
                                        </div>
                                    </div>
                                    <div className="thin-scrollbar min-h-0 flex-1 space-y-0.5 overflow-y-auto overscroll-contain">
                                        {listedSkills.map((skill) => {
                                            const active = enabledSkillIds.includes(skill.id);
                                            const hidden = (hiddenSkillIds || []).includes(skill.id);
                                            const skillName = getChatSkillDisplayName(skill);
                                            const skillHint = getChatSkillListHint(skill, 48);
                                            const rowTitle = skillHint ? `${skillName}\n${skillHint}` : skillName;
                                            return (
                                                <div
                                                    key={skill.id}
                                                    {...skillDrag.rowProps(skill.id)}
                                                    className={`flex w-full items-center gap-1.5 rounded-lg border px-2 py-1.5 ${hidden ? "opacity-60" : ""} ${
                                                        skillDrag.dragOverId === skill.id && skillDrag.draggingId !== skill.id ? "ring-2 ring-sky-500" : ""
                                                    }`}
                                                    style={{
                                                        borderColor: active ? theme.toolbar.activeBg : theme.node.stroke,
                                                        background: active ? `${theme.toolbar.activeBg}22` : "transparent",
                                                    }}
                                                >
                                                    <span
                                                        className="shrink-0 cursor-grab touch-none opacity-45 active:cursor-grabbing"
                                                        title={t("canvas.chat.skillsReorder")}
                                                        aria-label={t("canvas.chat.skillsReorder")}
                                                        {...skillDrag.handleProps(skill.id)}
                                                    >
                                                        <GripVertical className="size-3" />
                                                    </span>
                                                    <button type="button" className="flex min-w-0 flex-1 items-center gap-2 text-left" onClick={() => toggleSkill(skill.id)} title={rowTitle}>
                                                        <span
                                                            className="grid size-5 shrink-0 place-items-center rounded border text-[20px]"
                                                            style={{ borderColor: active ? theme.toolbar.activeBg : theme.node.stroke, background: active ? theme.toolbar.activeBg : "transparent", color: active ? "#fff" : theme.node.text }}
                                                        >
                                                            {active ? <Check className="size-3" /> : null}
                                                        </span>
                                                        <span className="min-w-0 flex-1 truncate text-[20px] font-medium leading-tight">{skillName}</span>
                                                        {skill.source === "local" ? (
                                                            <span className="shrink-0 text-[16px] font-normal opacity-45">
                                                                {skill.kind === "doc" ? t("canvas.chat.skillsDocBadge") : t("canvas.chat.skillsLocalBadge")}
                                                            </span>
                                                        ) : null}
                                                    </button>
                                                    {/* 显示 / 隐藏：跟词库的开关同口径，只影响列表，不影响已勾选的节点。 */}
                                                    <button
                                                        type="button"
                                                        className="grid size-6 shrink-0 place-items-center rounded-md opacity-55 transition hover:opacity-100"
                                                        style={{ color: theme.node.text }}
                                                        title={hidden ? t("canvas.chat.skillsUnhide") : t("canvas.chat.skillsHide")}
                                                        aria-label={hidden ? t("canvas.chat.skillsUnhide") : t("canvas.chat.skillsHide")}
                                                        onClick={() => setSkillHidden(skill.id, !hidden)}
                                                    >
                                                        {hidden ? <Eye className="size-3" /> : <EyeOff className="size-3" />}
                                                    </button>
                                                    {skill.removable ? (
                                                        <>
                                                            <button
                                                                type="button"
                                                                className="grid size-6 shrink-0 place-items-center rounded-md opacity-55 transition hover:opacity-100"
                                                                style={{ color: theme.node.text }}
                                                                title={t("canvas.chat.skillsAlias")}
                                                                aria-label={t("canvas.chat.skillsAlias")}
                                                                onClick={() => renameSkillAlias(skill.id)}
                                                            >
                                                                <Pencil className="size-3" />
                                                            </button>
                                                            <button
                                                                type="button"
                                                                className="grid size-6 shrink-0 place-items-center rounded-md opacity-55 transition hover:opacity-100"
                                                                style={{ color: theme.node.text }}
                                                                title={t("canvas.chat.skillsUninstall")}
                                                                aria-label={t("canvas.chat.skillsUninstall")}
                                                                onClick={() => removeSkillPack(skill.id)}
                                                            >
                                                                <Trash2 className="size-3" />
                                                            </button>
                                                        </>
                                                    ) : null}
                                                </div>
                                            );
                                        })}
                                        {listedSkills.length ? null : (
                                            <div className="px-2 py-4 text-center text-[18px] opacity-55">
                                                {skillsShowHidden ? t("canvas.chat.skillsHiddenEmpty") : t("canvas.chat.skillsNone")}
                                            </div>
                                        )}
                                    </div>
                                    {skillGroups.hidden.length ? (
                                        <button
                                            type="button"
                                            className="mt-1.5 flex w-full items-center justify-center gap-1.5 rounded-md border px-2 py-1 text-[18px] opacity-70 transition hover:opacity-100"
                                            style={{ borderColor: theme.node.stroke, color: theme.node.text }}
                                            title={skillsShowHidden ? t("canvas.chat.skillsBackToVisible") : t("canvas.chat.skillsHiddenHint")}
                                            onClick={() => setSkillsShowHidden((value) => !value)}
                                        >
                                            {skillsShowHidden ? <Eye className="size-3.5" /> : <EyeOff className="size-3.5" />}
                                            {skillsShowHidden
                                                ? t("canvas.chat.skillsBackToVisible")
                                                : t("canvas.chat.skillsHiddenCount", { count: skillGroups.hidden.length })}
                                        </button>
                                    ) : null}
                                </div>,
                                document.body,
                            ) : null}
                        </div>
                    ) : null}
                    {textEnabled ? (
                        <div className="relative" ref={agentRootRef}>
                            <ModeToggle
                                active={Boolean(activeAgent) || agentOpen}
                                label={activeAgent ? `${activeAgent.emoji} ${activeAgent.name}` : t("canvas.chat.agent")}
                                icon={<Bot className="size-4" />}
                                theme={theme}
                                onClick={() => {
                                    setAgentOpen((open) => !open);
                                    setSkillsOpen(false);
                                    setCanvasModelsOpen(false);
                                }}
                            />
                            {agentOpen ? (
                                <div
                                    data-canvas-no-zoom
                                    className="absolute bottom-full left-0 z-30 mb-1 w-80 rounded-xl border p-2.5 shadow-lg text-[20px]"
                                    style={{ background: theme.toolbar.panel, borderColor: theme.node.stroke, color: theme.node.text }}
                                    onMouseDown={(event) => event.stopPropagation()}
                                    onPointerDown={(event) => event.stopPropagation()}
                                    /* 同上：不带 data-canvas-no-zoom 的话滚轮会缩画布，面板列表滚不动。 */
                                    onWheel={(event) => event.stopPropagation()}
                                >
                                    <div className="mb-2 flex items-center justify-between gap-2">
                                        <div className="min-w-0 truncate text-[20px] font-semibold uppercase opacity-55">{t("canvas.chat.agentTitle")}</div>
                                        <div className="flex shrink-0 items-center gap-1">
                                            <button
                                                type="button"
                                                className="inline-flex items-center gap-1 whitespace-nowrap rounded-md border px-2 py-1 text-[20px] opacity-80 transition hover:opacity-100"
                                                style={{ borderColor: theme.node.stroke }}
                                                onClick={() => agentInputRef.current?.click()}
                                                title={t("canvas.chat.agentImportHint")}
                                            >
                                                <Upload className="size-3.5" />
                                                {t("canvas.chat.agentImport")}
                                            </button>
                                            <button
                                                type="button"
                                                className="grid size-6 shrink-0 place-items-center rounded-md border opacity-80 transition hover:opacity-100"
                                                style={{ borderColor: theme.node.stroke, color: theme.node.text }}
                                                onClick={() => agentFolderInputRef.current?.click()}
                                                title={t("canvas.chat.agentImportFolderHint")}
                                                aria-label={t("canvas.chat.agentImportFolder")}
                                            >
                                                <FolderOpen className="size-3.5" />
                                            </button>
                                            <input
                                                ref={agentInputRef}
                                                type="file"
                                                multiple
                                                accept="application/json,.json,.agent.json,.md,.markdown,text/markdown"
                                                className="hidden"
                                                onChange={(event) => void importAgent(event.target.files)}
                                            />
                                            <input
                                                ref={agentFolderInputRef}
                                                type="file"
                                                multiple
                                                {...({ webkitdirectory: "", directory: "" } as Record<string, string>)}
                                                className="hidden"
                                                onChange={(event) => void importAgent(event.target.files)}
                                            />
                                            <button
                                                type="button"
                                                className="grid size-6 shrink-0 place-items-center rounded-md opacity-55 transition hover:opacity-100"
                                                style={{ color: theme.node.text }}
                                                title={t("common.close")}
                                                aria-label={t("common.close")}
                                                onClick={() => setAgentOpen(false)}
                                            >
                                                <X className="size-3.5" />
                                            </button>
                                        </div>
                                    </div>
                                    <div className="thin-scrollbar max-h-72 space-y-1 overflow-y-auto overscroll-contain">
                                        <button
                                            type="button"
                                            className="flex w-full items-center gap-2 rounded-lg border px-2.5 py-2 text-left transition"
                                            style={{ borderColor: activeAgent ? theme.node.stroke : theme.toolbar.activeBg, background: activeAgent ? "transparent" : `${theme.toolbar.activeBg}22` }}
                                            onClick={() => bindAgent(undefined)}
                                        >
                                            <span className="grid size-5 shrink-0 place-items-center rounded border text-[20px]" style={{ borderColor: activeAgent ? theme.node.stroke : theme.toolbar.activeBg, background: activeAgent ? "transparent" : theme.toolbar.activeBg, color: activeAgent ? theme.node.text : "#fff" }}>
                                                {activeAgent ? null : <Check className="size-3" />}
                                            </span>
                                            <span className="min-w-0 flex-1 text-[20px]">{t("canvas.chat.agentNone")}</span>
                                        </button>
                                        {availableAgents.map((agent) => {
                                            const active = activeAgent?.id === agent.id;
                                            return (
                                                <div
                                                    key={agent.id}
                                                    className="flex w-full items-start gap-2 rounded-lg border px-2.5 py-2"
                                                    style={{ borderColor: active ? theme.toolbar.activeBg : theme.node.stroke, background: active ? `${theme.toolbar.activeBg}22` : "transparent" }}
                                                >
                                                    <button type="button" className="flex min-w-0 flex-1 items-start gap-2 text-left" onClick={() => bindAgent(agent.id)} title={agent.description || agent.name}>
                                                        <span className="mt-0.5 text-[20px] leading-none">{agent.emoji}</span>
                                                        <span className="min-w-0">
                                                            <span className="block text-[20px] font-medium">
                                                                {agent.name}
                                                                {agent.builtin ? <span className="ml-1 text-[20px] font-normal opacity-50">{t("canvas.chat.agentBuiltin")}</span> : null}
                                                                {active ? <Check className="ml-1 inline size-3" /> : null}
                                                            </span>
                                                            {agent.description ? <span className="block text-[20px] leading-snug opacity-60">{agent.description}</span> : null}
                                                            <span className="block text-[20px] opacity-45">
                                                                {[t("canvas.chat.agentSkills", { count: agent.skillIds.length }), t("canvas.chat.agentRounds", { count: agent.maxToolRounds })].join(" · ")}
                                                            </span>
                                                        </span>
                                                    </button>
                                                    {agent.builtin ? null : (
                                                        <button
                                                            type="button"
                                                            className="mt-0.5 grid size-6 shrink-0 place-items-center rounded-md opacity-55 transition hover:opacity-100"
                                                            style={{ color: theme.node.text }}
                                                            title={t("canvas.chat.skillsUninstall")}
                                                            aria-label={t("canvas.chat.skillsUninstall")}
                                                            onClick={() => removeAgent(agent.id)}
                                                        >
                                                            <Trash2 className="size-3" />
                                                        </button>
                                                    )}
                                                </div>
                                            );
                                        })}
                                    </div>
                                </div>
                            ) : null}
                        </div>
                    ) : null}
                    {onFontSizeChange ? (
                        <div className="ml-auto inline-flex items-center gap-0.5 rounded-full border px-1.5 py-1" style={{ borderColor: theme.node.stroke, background: withAlpha(theme.toolbar.panel, 0.67) }}>
                            <button
                                type="button"
                                className="grid size-7 place-items-center rounded-full opacity-80 transition hover:opacity-100 disabled:opacity-35"
                                style={{ color: theme.node.text }}
                                disabled={fontSize <= MIN_CHAT_FONT_SIZE}
                                title={t("canvas.nodeToolbar.decreaseFont")}
                                aria-label={t("canvas.nodeToolbar.decreaseFont")}
                                onClick={() => adjustFontSize(-CHAT_FONT_SIZE_STEP)}
                            >
                                <Minus className="size-3.5" />
                            </button>
                            <span className="min-w-8 text-center text-[20px] font-medium tabular-nums opacity-70" style={{ color: theme.node.text }}>
                                {fontSize}
                            </span>
                            <button
                                type="button"
                                className="grid size-7 place-items-center rounded-full opacity-80 transition hover:opacity-100 disabled:opacity-35"
                                style={{ color: theme.node.text }}
                                disabled={fontSize >= MAX_CHAT_FONT_SIZE}
                                title={t("canvas.nodeToolbar.increaseFont")}
                                aria-label={t("canvas.nodeToolbar.increaseFont")}
                                onClick={() => adjustFontSize(CHAT_FONT_SIZE_STEP)}
                            >
                                <Plus className="size-3.5" />
                            </button>
                        </div>
                    ) : null}
                </div>

                {activeAgent ? (
                    <div className="mb-1.5 flex items-center gap-1 text-[20px] opacity-55" style={{ color: theme.node.text }}>
                        <Bot className="size-3.5 shrink-0" />
                        <span className="truncate">{t("canvas.chat.agentActiveHint", { name: activeAgent.name })}</span>
                    </div>
                ) : null}

                <div className="mb-1.5 flex flex-wrap gap-1.5">
                    {quickReplies.map((item) => {
                        const Icon = item.icon;
                        return (
                            <button
                                key={item.key}
                                type="button"
                                disabled={!canQuickReply}
                                className="inline-flex max-w-full items-center gap-1.5 rounded-full border px-2.5 py-1 text-[18px] font-medium transition disabled:opacity-35"
                                style={{
                                    borderColor: theme.node.stroke,
                                    background: withAlpha(theme.toolbar.panel, 0.72),
                                    color: theme.node.text,
                                }}
                                title={item.hint}
                                aria-label={item.label}
                                onMouseDown={(event) => event.stopPropagation()}
                                onPointerDown={(event) => event.stopPropagation()}
                                onClick={() => submitQuickReply("text" in item && item.text ? item.text : item.label)}
                            >
                                <Icon className="size-3.5 shrink-0 opacity-70" />
                                <span className="truncate">{item.label}</span>
                            </button>
                        );
                    })}
                </div>

                <div className="flex items-end gap-2 rounded-2xl border px-2 py-1.5" style={{ background: theme.node.fill, borderColor: theme.node.stroke }}>
                    <div
                        className="min-w-0 flex-1"
                        onDoubleClick={(event) => {
                            event.stopPropagation();
                            setDraftEditorOpen(true);
                        }}
                    >
                        <CanvasPromptChipInput
                            ref={composerRef}
                            value={draft}
                            references={composerReferences}
                            onChange={updateDraft}
                            onSubmit={submit}
                            referenceAtPrefix
                            className="thin-scrollbar max-h-[288px] min-h-[132px] w-full cursor-text overflow-y-auto px-1 py-1 outline-none"
                            style={{ ...bodyTextStyle, color: theme.node.text, background: "transparent" }}
                            placeholder={placeholder}
                        />
                    </div>
                    {loading && (draft.trim() || contextText || linkedMedia.length) ? (
                        <button
                            type="button"
                            disabled={!textEnabled}
                            className="inline-flex h-9 shrink-0 items-center justify-center rounded-full border px-3 transition disabled:opacity-35"
                            style={{ background: theme.toolbar.panel, color: theme.node.text, borderColor: theme.node.stroke }}
                            onClick={submit}
                            aria-label={t("canvas.chat.queueSend")}
                            title={t("canvas.chat.queueSendHint")}
                        >
                            <ListEnd className="size-4" />
                        </button>
                    ) : null}
                    <button
                        type="button"
                        disabled={loading ? !onStop : !canSend}
                        className="inline-flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-full px-3 transition disabled:opacity-35"
                        style={{ background: loading ? "#dc2626" : theme.toolbar.activeBg, color: "#fff", minWidth: loading ? 72 : 36 }}
                        onClick={() => (loading ? onStop?.(node.id) : submit())}
                        aria-label={loading ? t("canvas.chat.stop") : sendLabel}
                        title={loading ? t("canvas.chat.stop") : sendLabel}
                    >
                        {loading ? (
                            <>
                                <Square className="size-3.5 fill-current" />
                                <span className="text-[20px] font-medium">{t("canvas.chat.stop")}</span>
                            </>
                        ) : (
                            <SendHorizontal className="size-5" />
                        )}
                    </button>
                </div>
            </div>

            <CanvasTextEditDialog
                open={draftEditorOpen}
                value={draft}
                title={t("canvas.chat.editMessageTitle")}
                placeholder={placeholder}
                fontSize={fontSize}
                onFontSizeChange={(next) => onFontSizeChange?.(node.id, next)}
                onClose={() => setDraftEditorOpen(false)}
                onSave={updateDraft}
            />

            <CanvasTextEditDialog
                open={Boolean(previewMessage && previewText)}
                value={previewMessage?.text || ""}
                title={previewTitle}
                fontSize={Math.max(fontSize, 16)}
                readOnly
                onClose={() => setPreviewMessageId(null)}
            />

            {previewMedia?.kind === "video" ? (
                <ChatVideoPreviewModal media={previewMedia} theme={theme} onClose={() => setPreviewMedia(null)} onInsertImage={onInsertImage} onCiteImage={citeBubbleImage} />
            ) : previewMedia ? (
                <ChatImagePreviewHost media={previewMedia} onClose={() => setPreviewMedia(null)} />
            ) : null}
        </div>
    );
}

/** 画布配置弹窗里的画幅 / 分辨率胶囊行（与生图/生视频面板同源档位）。 */
function CanvasSettingChoiceRow({
    label,
    theme,
    choices,
    value,
    onChange,
}: {
    label: string;
    theme: CanvasTheme;
    choices: Array<{ value: string; label: string }>;
    value: string;
    onChange: (next: string) => void;
}) {
    return (
        <div>
            <div className="mb-1 text-[18px] font-medium opacity-70">{label}</div>
            <div className="flex flex-wrap gap-1.5">
                {choices.map((item) => (
                    <CanvasSettingPill key={item.value} active={value === item.value} theme={theme} onClick={() => onChange(item.value)}>
                        {item.label}
                    </CanvasSettingPill>
                ))}
            </div>
        </div>
    );
}

function CanvasSettingPill({ active, theme, onClick, children }: { active: boolean; theme: CanvasTheme; onClick: () => void; children: ReactNode }) {
    return (
        <button
            type="button"
            className="h-7 rounded-full border px-2.5 text-[15px] transition"
            style={{
                borderColor: active ? "transparent" : theme.node.stroke,
                background: active ? theme.toolbar.activeBg : withAlpha(theme.toolbar.panel, 0.45),
                color: active ? theme.toolbar.activeText : theme.node.text,
                opacity: active ? 1 : 0.72,
            }}
            onClick={onClick}
        >
            {children}
        </button>
    );
}

function ModeToggle({ active, label, icon, theme, onClick, title, locked = false }: { active: boolean; label: string; icon: ReactNode; theme: CanvasTheme; onClick: () => void; title?: string; locked?: boolean }) {
    return (
        <button
            type="button"
            className="inline-flex h-11 items-center gap-1.5 rounded-full border px-3 text-[20px] font-medium transition"
            style={{
                background: active ? theme.toolbar.activeBg : withAlpha(theme.toolbar.panel, 0.67),
                color: active ? theme.toolbar.activeText : theme.node.text,
                borderColor: active ? "transparent" : theme.node.stroke,
                opacity: active ? 1 : 0.75,
            }}
            title={title}
            aria-pressed={active}
            onClick={locked ? undefined : onClick}
            disabled={locked}
        >
            {icon}
            {label}
        </button>
    );
}

/** 气泡成片：落盘后 dataUrl 可能被 scrub 成空串，这里按 storageKey 现场补可显示 URL。 */
function useChatBubbleMediaSrc(image: CanvasAssistantImage) {
    const raw = String(image.dataUrl || "").trim();
    const storageKey = String(image.storageKey || "").trim();
    // 只在空串时补（scrub 后的常态）；已有 https / data: / 活 blob 直接用，避免重复读库。
    const needsResolve = Boolean(storageKey) && !raw;
    const [resolved, setResolved] = useState(raw);
    useEffect(() => {
        let cancelled = false;
        if (!needsResolve) {
            setResolved(raw);
            return;
        }
        const kind = image.kind === "video" ? "video" : "image";
        void (kind === "video" ? resolveMediaUrl(storageKey, "") : resolveImageUrl(storageKey, ""))
            .then((url) => {
                if (!cancelled && url) setResolved(url);
            })
            .catch(() => {
                if (!cancelled) setResolved(raw);
            });
        return () => {
            cancelled = true;
        };
    }, [image.kind, needsResolve, raw, storageKey]);
    return resolved || raw;
}

function ChatBubbleMediaThumb({ image, alt, className }: { image: CanvasAssistantImage; alt: string; className?: string }) {
    const src = useChatBubbleMediaSrc(image);
    const isVideo = image.kind === "video";
    if (isVideo) {
        return (
            <video
                src={src}
                poster={image.thumbnailUrl || undefined}
                controls
                playsInline
                preload="metadata"
                className={className || "block max-h-56 w-full bg-black object-contain"}
            />
        );
    }
    return <img src={src} alt={alt} decoding="async" className={className || "block max-h-56 w-full object-contain"} draggable={false} />;
}

function ChatBubble({
    message,
    theme,
    fontSize,
    onInsertImage,
    onCiteImage,
    onPreviewMedia,
    onMaximize,
    onDelete,
}: {
    message: CanvasAssistantMessage;
    theme: CanvasTheme;
    fontSize: number;
    onInsertImage?: (image: CanvasAssistantImage) => void;
    onCiteImage?: (image: CanvasAssistantImage) => void;
    onPreviewMedia?: (image: CanvasAssistantImage) => void;
    onMaximize: () => void;
    onDelete?: () => void;
}) {
    const { t } = useTranslation();
    const { message: toast } = App.useApp();
    const [copied, setCopied] = useState(false);
    const isUser = message.role === "user";
    const isError = message.role === "error";
    const images = message.images || [];
    const text = (message.text || "").trim();
    const bodyStyle = { fontSize: `${fontSize}px`, lineHeight: `${Math.round(fontSize * 1.55)}px` };
    const metaStyle = { fontSize: "20px" };
    const canDelete = Boolean(onDelete);

    const handleCopy = (event: ReactMouseEvent | ReactPointerEvent) => {
        event.stopPropagation();
        event.preventDefault();
        if (!text) return;
        copy(text);
        setCopied(true);
        toast.success(t("common.copied"));
        window.setTimeout(() => setCopied(false), 1500);
    };

    const handleDelete = (event: ReactMouseEvent | ReactPointerEvent) => {
        event.stopPropagation();
        event.preventDefault();
        onDelete?.();
    };

    const openPreview = (event: ReactMouseEvent) => {
        event.stopPropagation();
        event.preventDefault();
        if (!text) return;
        onMaximize();
    };

    const downloadMedia = (image: CanvasAssistantImage) => {
        const isVideo = image.kind === "video";
        const base = (image.prompt || (isVideo ? "chat-video" : "chat-image")).slice(0, 48).replace(/[\\/:*?"<>|]+/g, "_") || (isVideo ? "chat-video" : "chat-image");
        void (async () => {
            let url = String(image.dataUrl || "").trim();
            if (!url && image.storageKey) {
                url =
                    image.kind === "video"
                        ? await resolveMediaUrl(image.storageKey, "").catch(() => "")
                        : await resolveImageUrl(image.storageKey, "").catch(() => "");
            }
            if (!url) throw new Error("empty media");
            const name = isVideo ? `${base}.mp4` : `${base}.${imageExtension(url)}`;
            return saveBlobAs(url, name);
        })()
            .then((result) => {
                if (result.method === "draft") {
                    toast.success(t("canvas.draft.savedToFolder", { name: result.fileName, folder: result.folderName || "" }));
                }
            })
            .catch((error: unknown) => {
                toast.error(t("canvas.chat.mediaDownloadFailed", { error: error instanceof Error ? error.message : String(error) }));
            });
    };

    return (
        <div className={`flex ${isUser ? "justify-end" : "justify-start"}`}>
            <div
                data-canvas-selectable-text
                className="relative max-w-[92%] cursor-text select-text rounded-2xl px-3 py-2 leading-relaxed whitespace-pre-wrap break-words"
                style={{
                    ...bodyStyle,
                    background: isError ? `${theme.node.activeStroke}22` : isUser ? theme.toolbar.activeBg : theme.node.panel,
                    color: isError ? theme.node.activeStroke : theme.node.text,
                    border: `1px solid ${isUser ? "transparent" : theme.node.stroke}`,
                }}
                title={text ? t("canvas.chat.doubleClickMaximize") : undefined}
                onDoubleClick={openPreview}
            >
                <div className="mb-1 flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-1.5">
                        <div className="font-semibold uppercase opacity-50" style={metaStyle}>{isUser ? t("canvas.chat.you") : isError ? t("common.error") : t("canvas.chat.assistant")}</div>
                        {message.queued ? (
                            <span
                                className="shrink-0 rounded-full border px-1.5 py-0.5 opacity-70"
                                style={{ fontSize: "18px", lineHeight: "22px", borderColor: theme.node.stroke, background: `${theme.node.fill}cc` }}
                            >
                                {t("canvas.chat.queuedBadge")}
                            </span>
                        ) : null}
                    </div>
                    {canDelete ? (
                        <button
                            type="button"
                            className="inline-flex size-6 shrink-0 items-center justify-center rounded-md opacity-55 transition hover:opacity-100"
                            style={{ color: theme.node.text, background: `${theme.node.fill}99` }}
                            title={t("canvas.chat.deleteMessage")}
                            aria-label={t("canvas.chat.deleteMessage")}
                            onMouseDown={(event) => event.stopPropagation()}
                            onPointerDown={(event) => event.stopPropagation()}
                            onClick={handleDelete}
                            onDoubleClick={(event) => event.stopPropagation()}
                        >
                            <Trash2 className="size-3" />
                        </button>
                    ) : null}
                </div>
                {text ? <div>{message.text}</div> : message.role === "assistant" && !images.length ? "…" : null}
                {images.length ? (
                    <div className={`mt-2 grid gap-2 ${images.length > 1 ? "grid-cols-2" : "grid-cols-1"}`} onDoubleClick={(event) => event.stopPropagation()}>
                        {images.map((image) => {
                            const isVideo = image.kind === "video";
                            return (
                                <div key={image.id} className="overflow-hidden rounded-xl border" style={{ borderColor: theme.node.stroke }}>
                                    <button
                                        type="button"
                                        className="block w-full cursor-zoom-in bg-black/5 p-0 text-left"
                                        title={t("canvas.chat.doubleClickImagePreview")}
                                        onDoubleClick={(event) => {
                                            event.stopPropagation();
                                            event.preventDefault();
                                            onPreviewMedia?.(image);
                                        }}
                                        onClick={(event) => event.stopPropagation()}
                                    >
                                        <div
                                            onDoubleClick={(event) => {
                                                event.stopPropagation();
                                                event.preventDefault();
                                                onPreviewMedia?.(image);
                                            }}
                                        >
                                            <ChatBubbleMediaThumb
                                                image={image}
                                                alt={image.prompt || t("canvas.chat.generatedImage")}
                                                className={isVideo ? "block max-h-56 w-full bg-black object-contain" : "block max-h-56 w-full object-contain"}
                                            />
                                        </div>
                                    </button>
                                    <div className="flex border-t" style={{ borderColor: theme.node.stroke, background: theme.node.fill }}>
                                        {onCiteImage ? (
                                            <button
                                                type="button"
                                                className="flex flex-1 items-center justify-center gap-1 px-2 py-1.5 text-[10px] font-medium opacity-80 transition hover:opacity-100"
                                                title={t("canvas.chat.citeReferenceHint")}
                                                onClick={(event) => {
                                                    event.stopPropagation();
                                                    onCiteImage(image);
                                                }}
                                            >
                                                <AtSign className="size-3" />
                                                {t("canvas.chat.citeReference")}
                                            </button>
                                        ) : null}
                                        {onInsertImage ? (
                                            <button
                                                type="button"
                                                className={`flex flex-1 items-center justify-center gap-1 px-2 py-1.5 text-[10px] font-medium opacity-80 transition hover:opacity-100 ${onCiteImage ? "border-l" : ""}`}
                                                style={{ borderColor: theme.node.stroke }}
                                                title={t("canvas.chat.createMediaCopy")}
                                                onClick={(event) => {
                                                    event.stopPropagation();
                                                    onInsertImage(image);
                                                }}
                                            >
                                                <CopyPlus className="size-3" />
                                                {t("canvas.chat.createMediaCopy")}
                                            </button>
                                        ) : null}
                                        <button
                                            type="button"
                                            className={`flex flex-1 items-center justify-center gap-1 px-2 py-1.5 text-[10px] font-medium opacity-80 transition hover:opacity-100 ${onCiteImage || onInsertImage ? "border-l" : ""}`}
                                            style={{ borderColor: theme.node.stroke }}
                                            title={t("canvas.chat.downloadMedia")}
                                            onClick={(event) => {
                                                event.stopPropagation();
                                                downloadMedia(image);
                                            }}
                                        >
                                            <Download className="size-3" />
                                            {t("canvas.chat.downloadMedia")}
                                        </button>
                                    </div>
                                </div>
                            );
                        })}
                    </div>
                ) : null}
                {text ? (
                    <div className={`mt-2 flex ${isUser ? "justify-end" : "justify-start"} border-t pt-1.5`} style={{ borderColor: `${theme.node.stroke}66` }}>
                        <button
                            type="button"
                            className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[10px] font-medium opacity-70 transition hover:opacity-100"
                            style={{ color: theme.node.text, background: `${theme.node.fill}99` }}
                            title={t("canvas.chat.copyReply")}
                            aria-label={t("canvas.chat.copyReply")}
                            onMouseDown={(event) => event.stopPropagation()}
                            onPointerDown={(event) => event.stopPropagation()}
                            onClick={handleCopy}
                            onDoubleClick={(event) => event.stopPropagation()}
                        >
                            {copied ? <Check className="size-3" /> : <Copy className="size-3" />}
                            {copied ? t("common.copied") : t("canvas.chat.copyReply")}
                        </button>
                    </div>
                ) : null}
            </div>
        </div>
    );
}

function ChatImagePreviewHost({ media, onClose }: { media: CanvasAssistantImage; onClose: () => void }) {
    const { t } = useTranslation();
    const src = useChatBubbleMediaSrc(media);
    return (
        <CanvasImagePreviewModal
            open
            src={src}
            title={media.prompt || t("canvas.chat.generatedImage")}
            fileName={(media.prompt || "chat-image").slice(0, 48)}
            info={{ title: media.prompt || t("canvas.chat.generatedImage"), prompt: media.prompt, nodeId: media.sourceNodeId }}
            onClose={onClose}
        />
    );
}

function ChatVideoPreviewModal({
    media,
    theme,
    onClose,
    onInsertImage,
    onCiteImage,
}: {
    media: CanvasAssistantImage;
    theme: CanvasTheme;
    onClose: () => void;
    onInsertImage?: (image: CanvasAssistantImage) => void;
    onCiteImage?: (image: CanvasAssistantImage) => void;
}) {
    const { t } = useTranslation();
    const { message: toast } = App.useApp();
    const src = useChatBubbleMediaSrc(media);

    const download = () => {
        const base = (media.prompt || "chat-video").slice(0, 48).replace(/[\\/:*?"<>|]+/g, "_") || "chat-video";
        void saveBlobAs(src || media.dataUrl, `${base}.mp4`)
            .then((result) => {
                if (result.method === "draft") {
                    toast.success(t("canvas.draft.savedToFolder", { name: result.fileName, folder: result.folderName || "" }));
                }
            })
            .catch((error: unknown) => {
                toast.error(t("canvas.chat.mediaDownloadFailed", { error: error instanceof Error ? error.message : String(error) }));
            });
    };

    return (
        <div className="fixed inset-0 z-[4000] flex items-center justify-center bg-black/70 p-4" data-canvas-no-zoom onClick={onClose} onWheel={(event) => event.stopPropagation()}>
            <div
                className="flex max-h-[90dvh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border shadow-2xl"
                style={{ background: theme.toolbar.panel, borderColor: theme.node.stroke, color: theme.node.text }}
                onClick={(event) => event.stopPropagation()}
            >
                <div className="flex items-center justify-between gap-2 border-b px-4 py-3" style={{ borderColor: theme.node.stroke }}>
                    <div className="min-w-0 truncate text-[20px] font-semibold">{media.prompt || t("canvas.chat.generatedVideo")}</div>
                    <button type="button" className="grid size-7 place-items-center rounded-md opacity-70 transition hover:opacity-100" onClick={onClose} aria-label={t("common.close")}>
                        <X className="size-4" />
                    </button>
                </div>
                <div className="min-h-0 flex-1 bg-black p-3">
                    <video src={src} poster={media.thumbnailUrl || undefined} controls autoPlay playsInline className="mx-auto max-h-[70dvh] w-full object-contain" />
                </div>
                <div className="flex flex-wrap gap-2 border-t p-3" style={{ borderColor: theme.node.stroke }}>
                    {onCiteImage ? (
                        <button
                            type="button"
                            className="inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-[18px] font-medium transition hover:opacity-100"
                            style={{ borderColor: theme.node.stroke, background: theme.node.fill }}
                            onClick={() => onCiteImage(media)}
                        >
                            <AtSign className="size-4" />
                            {t("canvas.chat.citeReference")}
                        </button>
                    ) : null}
                    {onInsertImage ? (
                        <button
                            type="button"
                            className="inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-[18px] font-medium transition hover:opacity-100"
                            style={{ borderColor: theme.node.stroke, background: theme.node.fill }}
                            onClick={() => onInsertImage(media)}
                        >
                            <CopyPlus className="size-4" />
                            {t("canvas.chat.createMediaCopy")}
                        </button>
                    ) : null}
                    <button
                        type="button"
                        className="inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-[18px] font-medium transition hover:opacity-100"
                        style={{ borderColor: theme.node.stroke, background: theme.node.fill }}
                        onClick={download}
                    >
                        <Download className="size-4" />
                        {t("canvas.chat.downloadMedia")}
                    </button>
                </div>
            </div>
        </div>
    );
}
