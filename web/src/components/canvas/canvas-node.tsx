import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { ReactNode } from "react";
import { App, Dropdown } from "antd";
import { BookOpen, ChevronDown, ChevronRight, Clapperboard, Clock, Combine, Copy, Download, FolderSearch, Grid2x2, Group, Highlighter, Image as ImageIcon, Maximize2, MessageSquareText, Minus, Music2, Pause, Play, Plus, Puzzle, RefreshCw, ScrollText, Square, Star, Tag, Trash2, Video, Wand2, Workflow } from "lucide-react";

import { CanvasDisplayImage, CANVAS_DISPLAY_MAX_EDGE } from "@/lib/canvas/canvas-display-image";
import { CanvasLazyMedia } from "@/lib/canvas/canvas-lazy-media";
import type { TextExportFormat } from "@/lib/canvas/document-text";
import { canvasThemes, withAlpha } from "@/lib/canvas-theme";
import { generationElapsedKey } from "@/hooks/elapsed-seconds-registry";
import { useElapsedSeconds } from "@/hooks/use-elapsed-seconds";
import { formatBytes, formatDuration } from "@/lib/image-utils";
import { getNodeDefinition } from "@/lib/canvas/node-registry";
import { videoExtension } from "@/lib/canvas/canvas-generation-helpers";
import {
    getNativeVideoQueueSnapshot,
    pickNativeVideoQueueEntryForNode,
    subscribeNativeVideoQueue,
} from "@/lib/canvas/native-video-job-queue";
import { describeVideoContainer, describeVideoMediaError, describeVideoSummary, explainRemoteVideoFetchError, readVideoContainer } from "@/lib/media-container";
import { getMediaBlob, refreshMediaUrl, resolveMediaUrl, uploadMediaFile } from "@/services/file-storage";
import { buildAuthVideoContentFetchTargets, buildAuthVideoContentPlaybackSrc, forceProxyMediaUrl, isLocalNetworkUrl, proxyMediaUrl } from "@/lib/api-proxy";
import { downgradePublicGatewayUrl, isLocalGatewayPublicUrl } from "@/lib/local-gateway";
import { awaitLoopbackReachability, canUseLocalNetworkDirectly, localNetworkIsRelayed, subscribeLoopbackReachability } from "@/lib/local-network-access";
import { portableMediaUrls, preferPublicMediaUrl } from "@/lib/media-portable";
import { isDeadBlobUrl } from "@/lib/object-url";
import { isRateLimitErrorDetail, needsMediaRecovery } from "@/lib/canvas/media-recovery";
import { resolveBlobSource, saveBlobAs, triggerRemoteUrlDownload } from "@/lib/fs/save-blob";
import { useThemeStore } from "@/stores/use-theme-store";
import { CanvasChatContent, type ChatCanvasGenSettingsPatch } from "./canvas-chat-content";
import { CanvasResourceMentionTextarea } from "./canvas-resource-mention-textarea";
import { CanvasTextPromptPicker } from "./canvas-text-prompt-picker";
import { CanvasNodeType, type CanvasNodeData, type CanvasNodeImage, type Position } from "@/types/canvas";
import type { CanvasResourceReference } from "@/lib/canvas/canvas-resource-references";
import { useTranslation } from "react-i18next";

import { DEFAULT_CANVAS_FONT_SIZE } from "@/constant/canvas";

function formatNativeVideoQueueLabel(
    t: (key: string, options?: Record<string, unknown>) => string,
    position?: number,
    total?: number,
    phase?: "queued" | "running",
) {
    if (!(position && total && total > 0 && phase)) return null;
    if (total === 1 && phase === "running") return t("canvas.node.generating");
    if (phase === "running") return t("canvas.node.queueRunning", { position, total });
    return t("canvas.node.queueWaiting", { position, total });
}

/** Always read the live FIFO — metadata goes stale on cancel and would keep dead jobs in the total. */
function useNativeVideoQueueLabel(nodeId: string, _metadata?: CanvasNodeData["metadata"]) {
    const { t } = useTranslation();
    const snapshot = useSyncExternalStore(subscribeNativeVideoQueue, getNativeVideoQueueSnapshot, getNativeVideoQueueSnapshot);
    if (!nodeId) return null;
    const entry = pickNativeVideoQueueEntryForNode(snapshot, nodeId);
    return formatNativeVideoQueueLabel(t, entry?.position, entry?.total, entry?.phase);
}

type ResizeCorner = "top-left" | "top-right" | "bottom-left" | "bottom-right";
const selectionBlue = "#2f80ff";
const CANVAS_NODE_SCROLL_POSITION_KEY = "infinite-atelier:canvas-node-scroll-position";

type CanvasNodeProps = {
    data: CanvasNodeData;
    /** Read current viewport scale without forcing a re-render on every zoom tick. */
    getScale: () => number;
    /** Temporary drag translate; kept out of node state until mouseup. */
    previewOffset?: Position;
    isSelected: boolean;
    isRelated: boolean;
    isFocusRelated: boolean;
    isConnectionTarget: boolean;
    isConnecting: boolean;
    showPanel: boolean;
    showImageInfo: boolean;
    mentionReferences?: CanvasResourceReference[];
    renderPanel?: (node: CanvasNodeData) => ReactNode;
    renderNodeContent?: (node: CanvasNodeData) => ReactNode;
    groupChildCount?: number;
    isGroupDropTarget?: boolean;
    batchExpanded?: boolean;
    /** When true, skip hover state (legacy; prefer getSuppressHover to keep memo stable). */
    suppressHover?: boolean;
    /** Stable getter for drag-time hover suppression — must not change identity across clicks. */
    getSuppressHover?: () => boolean;
    onMouseDown: (event: React.MouseEvent, nodeId: string) => void;
    onSelectCapture?: (event: React.MouseEvent, nodeId: string) => void;
    onHoverStart: (nodeId: string) => void;
    onHoverEnd: (nodeId: string) => void;
    onConnectStart: (event: React.MouseEvent, nodeId: string, handleType: "source" | "target") => void;
    onResizeStart: (nodeId: string) => void;
    onResize: (nodeId: string, width: number, height: number, position?: Position) => void;
    onResizeEnd: (nodeId: string) => void;
    onContentChange: (nodeId: string, content: string) => void;
    onTitleChange: (nodeId: string, title: string) => void;
    onToggleBatch?: (nodeId: string) => void;
    onSetBatchPrimary?: (nodeId: string, imageId: string) => void;
    onDuplicateBatchImage?: (node: CanvasNodeData, imageId: string) => void;
    onRetryBatchImage?: (node: CanvasNodeData, imageId: string) => void;
    onDeleteBatchImage?: (nodeId: string, imageId: string | string[]) => void;
    onRetry?: (node: CanvasNodeData) => void;
    /**
     * 「找回本地文件」：只读 IndexedDB 重读字节，**不调用任何生成接口**。
     * 媒体缺失时优先给这个按钮，而不是直接走 `onRetry`（那个会花钱）。
     */
    onRecoverMedia?: (node: CanvasNodeData) => void | Promise<void>;
    /**
     * 「重新取回成片」：用节点上已存的上游 task id 再查一次，**不重新提交**。
     * 后台已出片、前台一直转圈时用。
     */
    onRefetchVideoTask?: (node: CanvasNodeData) => void | Promise<void>;
    /** 「转码成 H.264」：浏览器播不了的视频（HEVC / ProRes…）交给本机 ffmpeg 服务转码。 */
    onTranscodeVideoNode?: (node: CanvasNodeData) => void | Promise<void>;
    onCancelGeneration?: (nodeId: string) => void;
    /** 与底部提示栏同一口径：请求仍在跑时节点画面也要挂读秒/取消。 */
    generationActive?: boolean;
    onGenerateImage?: (node: CanvasNodeData) => void;
    onCreateChat?: (node: CanvasNodeData) => void;
    /** 文本节点：「15秒-小说转剧本分镜」一键改写。 */
    onNovelToScript?: (node: CanvasNodeData) => void;
    onExportDocument?: (node: CanvasNodeData, options?: { textFormat?: TextExportFormat }) => void;
    onSendChat?: (nodeId: string, text: string, options?: import("@/lib/canvas/canvas-chat-helpers").ChatSendOptions) => void;
    onChatModelChange?: (nodeId: string, model: string) => void;
    onChatImageModelChange?: (nodeId: string, model: string) => void;
    onChatModesChange?: (nodeId: string, options: import("@/lib/canvas/canvas-chat-helpers").ChatSendOptions) => void;
    onChatImageUseAgentPromptChange?: (nodeId: string, enabled: boolean) => void;
    onChatSkillsChange?: (nodeId: string, skillIds: string[]) => void;
    onChatCanvasGenSettingsChange?: (nodeId: string, patch: ChatCanvasGenSettingsPatch) => void;
    onChatAgentChange?: (nodeId: string, agentId: string | undefined) => void;
    onDeleteChatMessage?: (nodeId: string, messageId: string) => void;
    onInsertChatImage?: (image: import("@/types/canvas").CanvasAssistantImage) => void;
    onResolveChatImageReference?: (chatNodeId: string, image: import("@/types/canvas").CanvasAssistantImage) => Promise<CanvasResourceReference | null> | CanvasResourceReference | null;
    onToggleChatDock?: (nodeId: string) => void;
    dockedChatNodeId?: string | null;
    onFontSizeChange?: (nodeId: string, fontSize: number) => void;
    onFontColorChange?: (nodeId: string, fontColor: string) => void;
    onReorderLinkedMedia?: (nodeId: string, orderedNodeIds: string[]) => void;
    onEditText?: (node: CanvasNodeData) => void;
    onViewImage?: (node: CanvasNodeData, imageId?: string) => void;
    onAnnotate?: (node: CanvasNodeData) => void;
    onContextMenu: (event: React.MouseEvent, nodeId: string) => void;
};

type NodeContentRendererProps = {
    node: CanvasNodeData;
    theme: (typeof canvasThemes)[keyof typeof canvasThemes];
    isEditingContent: boolean;
    textareaRef: React.RefObject<HTMLTextAreaElement | null>;
    isBatchRoot: boolean;
    batchCount: number;
    batchExpanded: boolean;
    renderNodeContent?: (node: CanvasNodeData) => ReactNode;
    onContentChange: (nodeId: string, content: string) => void;
    onStartEditing?: () => void;
    onStopEditing: () => void;
    mentionReferences: CanvasResourceReference[];
    onRetry?: (node: CanvasNodeData) => void;
    /**
     * 「找回本地文件」：只读 IndexedDB 重读字节，**不调用任何生成接口**。
     * 媒体缺失时优先给这个按钮，而不是直接走 `onRetry`（那个会花钱）。
     */
    onRecoverMedia?: (node: CanvasNodeData) => void | Promise<void>;
    /** 「重新取回成片」：续查上游已提交任务，不重新生成。 */
    onRefetchVideoTask?: (node: CanvasNodeData) => void | Promise<void>;
    /**
     * 「转码成 H.264」：这条视频浏览器播不了（HEVC / ProRes / MPEG-4 Part2…，
     * 见 `metadata.transcodeNeeded`）时，交给本机 ffmpeg 服务转一遍再原地替换字节。
     */
    onTranscodeVideoNode?: (node: CanvasNodeData) => void | Promise<void>;
    onCancelGeneration?: (nodeId: string) => void;
    /** 与底部提示栏同一口径：请求仍在跑时节点画面也要挂读秒/取消。 */
    generationActive?: boolean;
    onGenerateImage?: (node: CanvasNodeData) => void;
    onCreateChat?: (node: CanvasNodeData) => void;
    /** 文本节点：「15秒-小说转剧本分镜」一键改写。 */
    onNovelToScript?: (node: CanvasNodeData) => void;
    onExportDocument?: (node: CanvasNodeData, options?: { textFormat?: TextExportFormat }) => void;
    onSendChat?: (nodeId: string, text: string, options?: import("@/lib/canvas/canvas-chat-helpers").ChatSendOptions) => void;
    onChatModelChange?: (nodeId: string, model: string) => void;
    onChatImageModelChange?: (nodeId: string, model: string) => void;
    onChatModesChange?: (nodeId: string, options: import("@/lib/canvas/canvas-chat-helpers").ChatSendOptions) => void;
    onChatImageUseAgentPromptChange?: (nodeId: string, enabled: boolean) => void;
    onChatSkillsChange?: (nodeId: string, skillIds: string[]) => void;
    onChatCanvasGenSettingsChange?: (nodeId: string, patch: ChatCanvasGenSettingsPatch) => void;
    onChatAgentChange?: (nodeId: string, agentId: string | undefined) => void;
    onDeleteChatMessage?: (nodeId: string, messageId: string) => void;
    onInsertChatImage?: (image: import("@/types/canvas").CanvasAssistantImage) => void;
    onResolveChatImageReference?: (chatNodeId: string, image: import("@/types/canvas").CanvasAssistantImage) => Promise<CanvasResourceReference | null> | CanvasResourceReference | null;
    onToggleChatDock?: (nodeId: string) => void;
    dockedChatNodeId?: string | null;
    onFontSizeChange?: (nodeId: string, fontSize: number) => void;
    onFontColorChange?: (nodeId: string, fontColor: string) => void;
    onReorderLinkedMedia?: (nodeId: string, orderedNodeIds: string[]) => void;
    onEditText?: (node: CanvasNodeData) => void;
    onToggleBatch?: () => void;
    onSetBatchPrimary?: (imageId: string) => void;
    onDuplicateBatchImage?: (imageId: string) => void;
    onRetryBatchImage?: (imageId: string) => void;
    onDeleteBatchImage?: (imageId: string | string[]) => void;
    onViewBatchImage?: (imageId: string) => void;
    onAnnotate?: (node: CanvasNodeData) => void;
    groupChildCount: number;
};

export const CanvasNode = React.memo(function CanvasNode({
    data,
    getScale,
    previewOffset,
    isSelected,
    isRelated,
    isFocusRelated,
    isConnectionTarget,
    isConnecting,
    showPanel,
    showImageInfo,
    mentionReferences = [],
    renderPanel,
    renderNodeContent,
    groupChildCount = 0,
    isGroupDropTarget = false,
    batchExpanded = false,
    suppressHover = false,
    getSuppressHover,
    onMouseDown,
    onSelectCapture,
    onHoverStart,
    onHoverEnd,
    onConnectStart,
    onResizeStart,
    onResize,
    onResizeEnd,
    onContentChange,
    onTitleChange,
    onToggleBatch,
    onSetBatchPrimary,
    onDuplicateBatchImage,
    onRetryBatchImage,
    onDeleteBatchImage,
    onRetry,
    onRecoverMedia,
    onRefetchVideoTask,
    onTranscodeVideoNode,
    onCancelGeneration,
    generationActive = false,
    onGenerateImage,
    onCreateChat,
    onNovelToScript,
    onExportDocument,
    onSendChat,
    onChatModelChange,
    onChatImageModelChange,
    onChatModesChange,
    onChatImageUseAgentPromptChange,
    onChatSkillsChange,
    onChatCanvasGenSettingsChange,
    onChatAgentChange,
    onDeleteChatMessage,
    onInsertChatImage,
    onResolveChatImageReference,
    onToggleChatDock,
    dockedChatNodeId,
    onFontSizeChange,
    onFontColorChange,
    onReorderLinkedMedia,
    onEditText,
    onViewImage,
    onAnnotate,
    onContextMenu,
}: CanvasNodeProps) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const { t } = useTranslation();
    const [hovered, setHovered] = useState(false);
    /**
     * 提示词面板（尤其是多资产视频节点）挂载很重：等选中框先画一帧再挂，
     * 避免点击后整段交互卡住、像「选中才弹文本框特别顿」。
     */
    const [panelReady, setPanelReady] = useState(false);
    useEffect(() => {
        if (!showPanel) {
            setPanelReady(false);
            return;
        }
        let alive = true;
        let inner = 0;
        const outer = window.requestAnimationFrame(() => {
            inner = window.requestAnimationFrame(() => {
                if (alive) setPanelReady(true);
            });
        });
        return () => {
            alive = false;
            window.cancelAnimationFrame(outer);
            if (inner) window.cancelAnimationFrame(inner);
        };
    }, [showPanel]);
    const definition = getNodeDefinition(data.type);
    const [isEditingContent, setIsEditingContent] = useState(false);
    const [isEditingTitle, setIsEditingTitle] = useState(false);
    const [titleDraft, setTitleDraft] = useState(data.title || "");
    // 刷新后 content 会被 scrub 成空串，但 storageKey 仍在 —— 有 key 就算「有媒体」，
    // 交给播放器/图片组件从 IndexedDB 自愈，别先渲染成空节点。
    const hasImageContent =
        (data.type === CanvasNodeType.Image || data.type === CanvasNodeType.Annotate) &&
        Boolean(data.metadata?.content || data.metadata?.storageKey || data.metadata?.thumbnailStorageKey || data.metadata?.thumbnailContent);
    const hasVideoContent = data.type === CanvasNodeType.Video && Boolean(data.metadata?.content || data.metadata?.storageKey);
    const hasAudioContent =
        data.type === CanvasNodeType.Audio &&
        Boolean(
            data.metadata?.content ||
                data.metadata?.storageKey ||
                data.metadata?.images?.some((image) => image.content || image.storageKey),
        );
    const isGroup = data.type === CanvasNodeType.Group;
    const batchCount =
        data.type === CanvasNodeType.Image || data.type === CanvasNodeType.Video || data.type === CanvasNodeType.Audio
            ? data.metadata?.images?.length || 0
            : 0;
    const isBatchRoot = batchCount > 1;
    // Nodes with the interaction/move toggle ignore content pointer events in move mode and allow interaction in interactive mode.
    // forceInteractive states such as editing stay interactive, as do empty nodes so their upload and generation actions remain usable.
    const supportsInteractionToggle = Boolean(definition?.interactionToggle);
    const forceInteractive = supportsInteractionToggle ? Boolean(definition?.forceInteractive?.(data)) : false;
    const contentInteractive = !supportsInteractionToggle || forceInteractive || !data.metadata?.content ? true : Boolean(data.metadata?.interactive);
    // Transparent nodes such as SVGs blend into the canvas while retaining outlines for selected or related states.
    const transparentBg = Boolean(definition?.transparentBackground);
    const isActive = isConnectionTarget || isSelected || isFocusRelated;
    const imageBorderColor = isActive ? selectionBlue : isRelated ? theme.node.muted : "transparent";
    const textareaRef = useRef<HTMLTextAreaElement>(null);
    const nodeContentRef = useRef<HTMLDivElement>(null);
    const titleInputRef = useRef<HTMLInputElement>(null);
    const resizeRef = useRef({
        isResizing: false,
        corner: "bottom-right" as ResizeCorner,
        startX: 0,
        startY: 0,
        startLeft: 0,
        startTop: 0,
        startWidth: 0,
        startHeight: 0,
        keepRatio: false,
        ratio: 1,
    });

    useEffect(() => {
        setTitleDraft(data.title || "");
    }, [data.title]);

    useEffect(() => {
        if (!isEditingTitle) return;
        titleInputRef.current?.focus();
        titleInputRef.current?.select();
    }, [isEditingTitle]);

    const finishTitleEditing = useCallback(() => {
        const title = titleDraft.trim() || data.title || t("canvas.node.untitled");
        setTitleDraft(title);
        setIsEditingTitle(false);
        if (title !== data.title) onTitleChange(data.id, title);
    }, [data.id, data.title, onTitleChange, t, titleDraft]);

    useEffect(() => {
        const root = nodeContentRef.current;
        if (!root) return;

        // `data-canvas-scroll-managed="self"` 的容器自己记位置（分镜表：表体随视图 / 生成状态进出
        // DOM，用索引当 key 会错位），这里跳过，免得两套恢复逻辑互相覆盖。
        const scrollables = Array.from(root.querySelectorAll<HTMLElement>("[data-canvas-scroll-position], [data-canvas-no-zoom]")).filter(
            (element) => element.dataset.canvasScrollManaged !== "self",
        );
        if (!scrollables.length) return;

        let saved: Record<string, { top: number; left: number }> = {};
        try {
            const stored = window.localStorage.getItem(CANVAS_NODE_SCROLL_POSITION_KEY);
            saved = stored ? (JSON.parse(stored) as Record<string, { top: number; left: number }>) : {};
        } catch {
            saved = {};
        }

        const entries = scrollables.map((element, index) => {
            const localKey = element.dataset.canvasScrollPosition || String(index);
            const key = `${data.id}:${localKey}`;
            const restore = () => {
                const position = saved[key];
                if (!position) return;
                element.scrollTop = Math.min(Math.max(0, position.top), Math.max(0, element.scrollHeight - element.clientHeight));
                element.scrollLeft = Math.min(Math.max(0, position.left), Math.max(0, element.scrollWidth - element.clientWidth));
            };
            const save = () => {
                try {
                    const stored = window.localStorage.getItem(CANVAS_NODE_SCROLL_POSITION_KEY);
                    const positions = stored ? (JSON.parse(stored) as Record<string, { top: number; left: number }>) : {};
                    positions[key] = { top: element.scrollTop, left: element.scrollLeft };
                    window.localStorage.setItem(CANVAS_NODE_SCROLL_POSITION_KEY, JSON.stringify(positions));
                } catch {
                    // Ignore storage failures; scrolling should remain fully functional in private mode.
                }
            };
            restore();
            const frame = window.requestAnimationFrame(restore);
            element.addEventListener("scroll", save, { passive: true });
            return { element, save, frame };
        });

        return () => {
            entries.forEach(({ element, save, frame }) => {
                window.cancelAnimationFrame(frame);
                save();
                element.removeEventListener("scroll", save);
            });
        };
    }, [data.id]);

    useEffect(() => {
        if (!isEditingTitle) return;
        const handleOutsidePointerDown = (event: PointerEvent) => {
            const target = event.target;
            if (target instanceof Node && titleInputRef.current?.contains(target)) return;
            finishTitleEditing();
        };
        window.addEventListener("pointerdown", handleOutsidePointerDown, true);
        return () => window.removeEventListener("pointerdown", handleOutsidePointerDown, true);
    }, [finishTitleEditing, isEditingTitle]);

    useEffect(() => {
        const textarea = textareaRef.current;
        if (!textarea) return;

        const handleWheel = (event: WheelEvent) => event.stopPropagation();
        textarea.addEventListener("wheel", handleWheel, { passive: false });
        return () => textarea.removeEventListener("wheel", handleWheel);
    }, [data.type, isEditingContent]);

    useEffect(() => {
        if (!isEditingContent) return;
        const textarea = textareaRef.current;
        textarea?.focus();
        textarea?.setSelectionRange(textarea.value.length, textarea.value.length);
    }, [isEditingContent]);

    useEffect(() => {
        if (!isEditingContent) return;

        const handleOutsidePointerDown = (event: PointerEvent) => {
            const target = event.target;
            if (!(target instanceof Node)) return;
            if (isEditingContent && textareaRef.current?.contains(target)) return;

            setIsEditingContent(false);
        };

        window.addEventListener("pointerdown", handleOutsidePointerDown, true);
        return () => window.removeEventListener("pointerdown", handleOutsidePointerDown, true);
    }, [isEditingContent]);

    const handleResizeMove = useCallback(
        (event: MouseEvent) => {
            if (!resizeRef.current.isResizing) return;

            const scale = getScale() || 1;
            const dx = (event.clientX - resizeRef.current.startX) / scale;
            const dy = (event.clientY - resizeRef.current.startY) / scale;
            const minWidth = 220;
            const minHeight = 160;
            const startRight = resizeRef.current.startLeft + resizeRef.current.startWidth;
            const startBottom = resizeRef.current.startTop + resizeRef.current.startHeight;
            const fromLeft = resizeRef.current.corner.includes("left");
            const fromTop = resizeRef.current.corner.includes("top");
            const rawWidth = Math.max(minWidth, resizeRef.current.startWidth + (fromLeft ? -dx : dx));
            const rawHeight = Math.max(minHeight, resizeRef.current.startHeight + (fromTop ? -dy : dy));
            let width = rawWidth;
            let height = rawHeight;
            if (resizeRef.current.keepRatio) {
                const ratio = resizeRef.current.ratio;
                if (Math.abs(dx) >= Math.abs(dy)) {
                    height = width / ratio;
                } else {
                    width = height * ratio;
                }
                if (height < minHeight) {
                    height = minHeight;
                    width = height * ratio;
                }
                if (width < minWidth) {
                    width = minWidth;
                    height = width / ratio;
                }
            }

            onResize(data.id, width, height, {
                x: fromLeft ? startRight - width : resizeRef.current.startLeft,
                y: fromTop ? startBottom - height : resizeRef.current.startTop,
            });
        },
        [data.id, getScale, onResize],
    );

    const handleResizeUp = useCallback(() => {
        resizeRef.current.isResizing = false;
        window.removeEventListener("mousemove", handleResizeMove);
        window.removeEventListener("mouseup", handleResizeUp);
        onResizeEnd(data.id);
    }, [data.id, handleResizeMove, onResizeEnd]);

    const handleResizeMouseDown = (event: React.MouseEvent, corner: ResizeCorner) => {
        event.stopPropagation();
        event.preventDefault();
        onResizeStart(data.id);
        resizeRef.current = {
            isResizing: true,
            corner,
            startX: event.clientX,
            startY: event.clientY,
            startLeft: data.position.x,
            startTop: data.position.y,
            startWidth: data.width,
            startHeight: data.height,
            keepRatio: (data.type === CanvasNodeType.Image && !data.metadata?.freeResize) || data.type === CanvasNodeType.Video || Boolean(definition?.keepAspectRatio?.(data)),
            ratio: (data.metadata?.naturalWidth || data.width) / (data.metadata?.naturalHeight || data.height || 1),
        };
        window.addEventListener("mousemove", handleResizeMove);
        window.addEventListener("mouseup", handleResizeUp);
    };

    useEffect(() => {
        return () => {
            window.removeEventListener("mousemove", handleResizeMove);
            window.removeEventListener("mouseup", handleResizeUp);
        };
    }, [handleResizeMove, handleResizeUp]);

    return (
        <div
            data-node-id={data.id}
            data-node-selected={isSelected ? "1" : undefined}
            className={`node-element absolute flex flex-col transition-shadow duration-200 ${data.type === CanvasNodeType.Text || data.type === CanvasNodeType.Script || data.type === CanvasNodeType.Chat ? "" : "select-none"} ${isGroup ? "z-[5]" : isSelected ? "z-50" : "z-10"}`}
            style={{
                // --node-drag-x/y are set during live DOM drag so React position commits cannot wipe the preview.
                transform: `translate(calc(${data.position.x + (previewOffset?.x || 0)}px + var(--node-drag-x, 0px)), calc(${data.position.y + (previewOffset?.y || 0)}px + var(--node-drag-y, 0px)))`,
                width: data.width,
                height: data.height,
                transition: "box-shadow 200ms ease",
                // NOTE: no `paint` in contain — the title chip / hover toolbar / resize handles
                // overflow the node box and must stay visible while the node is on screen.
                contain: "layout style",
                // content-visibility lets the browser skip layout+paint for nodes that end up
                // off-screen (e.g. retained by the viewport-culling grace window). Scoped to
                // media nodes only: text/chat nodes restore inner scrollTop from localStorage
                // on mount, and skipped content reports scrollHeight=0 which would clamp and
                // destroy the saved scroll position. Paint/size containment only applies while
                // skipped, so on-screen overflow UI is unaffected.
                // Interactive states must keep the subtree rendered even if the node box
                // itself scrolls out: the prompt panel (showPanel/isSelected), the expanded
                // batch strip and content/title editors all OVERFLOW the node box — skipping
                // would make them vanish while still on screen.
                // Keep content-visibility while selected (chrome overlays are siblings). Only drop it
                // when the prompt panel / editors mount — those overflow and need a live subtree.
                contentVisibility:
                    (data.type === CanvasNodeType.Image || data.type === CanvasNodeType.Video || data.type === CanvasNodeType.Audio) &&
                    !showPanel && !batchExpanded && !isEditingContent && !isEditingTitle
                        ? "auto"
                        : undefined,
                containIntrinsicSize:
                    (data.type === CanvasNodeType.Image || data.type === CanvasNodeType.Video || data.type === CanvasNodeType.Audio) &&
                    !showPanel && !batchExpanded && !isEditingContent && !isEditingTitle
                        ? `${data.width}px ${data.height}px`
                        : undefined,
                willChange: previewOffset ? "transform" : undefined,
            }}
            onMouseEnter={() => {
                if (suppressHover || getSuppressHover?.()) return;
                setHovered(true);
                onHoverStart(data.id);
            }}
            onMouseLeave={() => {
                if (suppressHover || getSuppressHover?.()) return;
                setHovered(false);
                onHoverEnd(data.id);
            }}
            onMouseDownCapture={(event) => onSelectCapture?.(event, data.id)}
            onContextMenu={(event) => onContextMenu(event, data.id)}
        >
            {(isSelected || hovered || isEditingTitle) && (
                <div className="absolute left-3 top-[-28px] z-[65] max-w-[calc(100%-24px)]" onMouseDown={(event) => event.stopPropagation()} onPointerDown={(event) => event.stopPropagation()}>
                    {isEditingTitle ? (
                        <input
                            ref={titleInputRef}
                            value={titleDraft}
                            maxLength={64}
                            className="h-6 max-w-full border-0 border-b border-dashed bg-transparent px-0 text-left text-xs font-medium outline-none"
                            style={{ borderColor: theme.node.muted, color: theme.node.text }}
                            onChange={(event) => setTitleDraft(event.target.value)}
                            onBlur={finishTitleEditing}
                            onKeyDown={(event) => {
                                if (event.key === "Enter") finishTitleEditing();
                                if (event.key === "Escape") {
                                    setTitleDraft(data.title || "");
                                    setIsEditingTitle(false);
                                }
                            }}
                        />
                    ) : (
                        <button
                            type="button"
                            className="block max-w-full truncate border-b border-dashed border-transparent px-0 py-0.5 text-left text-xs font-medium opacity-75 transition hover:border-current hover:opacity-100"
                            style={{ color: theme.node.text }}
                            title={t("canvas.node.renameHint")}
                            onDoubleClick={(event) => {
                                event.stopPropagation();
                                setIsEditingTitle(true);
                            }}
                        >
                            {data.title || t("canvas.node.untitled")}
                        </button>
                    )}
                </div>
            )}

            <div
                data-node-frame
                className="relative h-full w-full overflow-visible rounded-3xl border-2"
                style={{
                    background: isGroup ? withAlpha(theme.toolbar.panel, 0.4) : hasImageContent || hasVideoContent || transparentBg ? "transparent" : theme.node.fill,
                    borderColor: isGroup
                        ? isGroupDropTarget || isActive
                            ? selectionBlue
                            : theme.node.stroke
                        : hasImageContent
                          ? imageBorderColor
                          : isActive
                            ? selectionBlue
                            : isRelated
                              ? theme.node.muted
                              : transparentBg
                                ? "transparent"
                                : theme.node.stroke,
                    borderStyle: isGroup ? "dashed" : "solid",
                    // 选中态高亮加倍：4px 实色外圈 + 柔和光晕（原 1px/33% 太弱看不清）；
                    // 连线目标 / 聚焦关联态适度加强，拖放目标态保持原样式。
                    boxShadow: isGroupDropTarget
                        ? `0 0 0 2px ${selectionBlue}66, inset 0 0 0 999px ${selectionBlue}10`
                        : isSelected
                          ? `0 0 0 4px ${selectionBlue}cc, 0 0 22px 3px ${selectionBlue}66`
                          : isActive
                            ? `0 0 0 2px ${selectionBlue}88`
                            : isRelated
                              ? `0 0 0 1px ${theme.node.muted}55, 0 18px 48px rgba(0,0,0,.14)`
                              : undefined,
                }}
                onMouseDown={(event) => onMouseDown(event, data.id)}
                onDoubleClick={(event) => {
                    if (data.type === CanvasNodeType.Annotate && hasImageContent) {
                        event.stopPropagation();
                        onAnnotate?.(data);
                        return;
                    }
                    if (data.type === CanvasNodeType.Image && hasImageContent) {
                        event.stopPropagation();
                        onViewImage?.(data);
                        return;
                    }
                    if (data.type === CanvasNodeType.Marker) {
                        event.stopPropagation();
                        setIsEditingContent(true);
                        return;
                    }
                    if (data.type !== CanvasNodeType.Text) return;
                    event.stopPropagation();
                    if (onEditText) {
                        onEditText(data);
                        return;
                    }
                    setIsEditingContent(true);
                }}
            >
                <div
                    ref={nodeContentRef}
                    className={`relative flex h-full w-full items-center justify-center rounded-[inherit] ${isBatchRoot ? "overflow-visible" : "overflow-hidden"}`}
                    style={
                        {
                            background: isGroup ? "transparent" : hasImageContent || hasVideoContent || transparentBg ? "transparent" : theme.node.fill,
                            pointerEvents: contentInteractive ? undefined : "none",
                        } as React.CSSProperties
                    }
                >
                    <NodeContent
                        node={data}
                        theme={theme}
                        isEditingContent={isEditingContent}
                        textareaRef={textareaRef}
                        isBatchRoot={isBatchRoot}
                        batchCount={batchCount}
                        batchExpanded={batchExpanded}
                        renderNodeContent={renderNodeContent}
                        mentionReferences={mentionReferences}
                        onContentChange={onContentChange}
                        onStartEditing={() => setIsEditingContent(true)}
                        onStopEditing={() => setIsEditingContent(false)}
                        onRetry={onRetry}
                        onRecoverMedia={onRecoverMedia}
                        onRefetchVideoTask={onRefetchVideoTask}
                        onTranscodeVideoNode={onTranscodeVideoNode}
                        onCancelGeneration={onCancelGeneration}
                        generationActive={generationActive}
                        onGenerateImage={onGenerateImage}
                        onCreateChat={onCreateChat}
                        onNovelToScript={onNovelToScript}
                        onExportDocument={onExportDocument}
                        onSendChat={onSendChat}
                        onChatModelChange={onChatModelChange}
                        onChatImageModelChange={onChatImageModelChange}
                        onChatModesChange={onChatModesChange}
                        onChatImageUseAgentPromptChange={onChatImageUseAgentPromptChange}
                        onChatSkillsChange={onChatSkillsChange}
                        onChatCanvasGenSettingsChange={onChatCanvasGenSettingsChange}
                        onChatAgentChange={onChatAgentChange}
                        onDeleteChatMessage={onDeleteChatMessage}
                        onInsertChatImage={onInsertChatImage}
                        onResolveChatImageReference={onResolveChatImageReference}
                        onToggleChatDock={onToggleChatDock}
                        dockedChatNodeId={dockedChatNodeId}
                        onFontSizeChange={onFontSizeChange}
                        onFontColorChange={onFontColorChange}
                        onReorderLinkedMedia={onReorderLinkedMedia}
                        onEditText={onEditText}
                        onToggleBatch={() => onToggleBatch?.(data.id)}
                        onSetBatchPrimary={(imageId) => onSetBatchPrimary?.(data.id, imageId)}
                        onDuplicateBatchImage={(imageId) => onDuplicateBatchImage?.(data, imageId)}
                        onRetryBatchImage={(imageId) => onRetryBatchImage?.(data, imageId)}
                        onDeleteBatchImage={(imageId) => onDeleteBatchImage?.(data.id, imageId)}
                        onViewBatchImage={(imageId) => onViewImage?.(data, imageId)}
                        onAnnotate={onAnnotate}
                        groupChildCount={groupChildCount}
                    />
                </div>

                {showImageInfo && hasImageContent ? <ImageInfoBar node={data} /> : null}

                {!isGroup && !hasImageContent && !hasVideoContent && !hasAudioContent ? (
                    <div className="pointer-events-none absolute inset-x-0 bottom-0 h-12" style={{ background: `linear-gradient(to top, ${theme.canvas.background}66, transparent)` }} />
                ) : null}

                {typeof data.metadata?.scheduledAt === "number" && !isGroup ? (
                    <div
                        className="pointer-events-none absolute right-2 top-2 z-[60] flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium shadow-sm"
                        style={{ background: theme.toolbar.panel, border: `1px solid ${theme.node.stroke}`, color: theme.node.text }}
                        title={t("canvas.schedule.current", { time: formatScheduledAt(data.metadata.scheduledAt) })}
                    >
                        <Clock className="size-3" />
                        <span>{formatScheduledAt(data.metadata.scheduledAt)}</span>
                    </div>
                ) : null}

                <ResizeHandle corner="top-left" onMouseDown={handleResizeMouseDown} />
                <ResizeHandle corner="top-right" onMouseDown={handleResizeMouseDown} />
                <ResizeHandle corner="bottom-left" onMouseDown={handleResizeMouseDown} />
                <ResizeHandle corner="bottom-right" onMouseDown={handleResizeMouseDown} />
            </div>

            <ConnectionHandleDot side="left" visible={(definition?.hasTargetHandle ?? true) && (hovered || isSelected || isConnecting)} onMouseDown={(event) => onConnectStart(event, data.id, "target")} />
            <ConnectionHandleDot
                side="right"
                visible={(definition?.hasSourceHandle ?? true) && data.type !== CanvasNodeType.Config && (hovered || isSelected || isConnecting)}
                onMouseDown={(event) => onConnectStart(event, data.id, "source")}
            />

            {showPanel && panelReady && !isGroup && renderPanel ? <div className="absolute left-1/2 top-full z-[70] w-[600px] max-w-none -translate-x-1/2 pt-4">{renderPanel(data)}</div> : null}
        </div>
    );
});

function nodeHasLocalMediaKey(node: CanvasNodeData) {
    const meta = node.metadata;
    if (!meta) return false;
    if (meta.storageKey || meta.thumbnailStorageKey) return true;
    return Boolean(meta.images?.some((image) => image.storageKey || image.thumbnailStorageKey));
}

function NodeContent(props: NodeContentRendererProps) {
    if (props.node.type === CanvasNodeType.Config && props.renderNodeContent) return props.renderNodeContent(props.node);
    if (props.node.type === CanvasNodeType.Merge && props.renderNodeContent) return props.renderNodeContent(props.node);
    if (props.node.type === CanvasNodeType.VideoMerge && props.renderNodeContent) return props.renderNodeContent(props.node);
    if (props.node.type === CanvasNodeType.Script && props.renderNodeContent) return props.renderNodeContent(props.node);
    if (props.node.type === CanvasNodeType.ReverseVideo && props.renderNodeContent) return props.renderNodeContent(props.node);
    if (props.node.type === CanvasNodeType.Mochiani && props.renderNodeContent) return props.renderNodeContent(props.node);
    if ((props.node.type === CanvasNodeType.ProduceWorkflow || props.node.type === CanvasNodeType.ProduceWorkflowHappywan || props.node.type === CanvasNodeType.ProduceWorkflowLaoli || props.node.type === CanvasNodeType.ProduceWorkflowFull || props.node.type === CanvasNodeType.ProduceWorkflowZhiguai || props.node.type === CanvasNodeType.ProduceWorkflowCaptain || props.node.type === CanvasNodeType.ProduceWorkflowOldx3d) && props.renderNodeContent) return props.renderNodeContent(props.node);
    if (props.node.type === CanvasNodeType.Chat) return <ChatNodeContent {...props} />;
    if (
        props.isBatchRoot ||
        ((props.node.type === CanvasNodeType.Image || props.node.type === CanvasNodeType.Video || props.node.type === CanvasNodeType.Audio) &&
            (props.node.metadata?.images?.length || 0) > 0)
    ) {
        if (props.node.type === CanvasNodeType.Video) return <VideoBatchContent {...props} />;
        if (props.node.type === CanvasNodeType.Audio) return <AudioBatchContent {...props} />;
        return <ImageNodeContent {...props} />;
    }

    const meta = props.node.metadata;
    const hasLocalKey = nodeHasLocalMediaKey(props.node);
    const isMediaNode =
        props.node.type === CanvasNodeType.Image ||
        props.node.type === CanvasNodeType.Video ||
        props.node.type === CanvasNodeType.Audio ||
        props.node.type === CanvasNodeType.Annotate;
    // 刷新恢复中 / 被误判「本地文件缺失」时：只要还有 storageKey，就挂真实媒体组件让它自愈。
    // 🔴 以前 loading/error 直接短路到转圈或 ErrorContent，VideoNodeContent 根本进不去，
    // 播放器无法 resolveMediaUrl —— 用户截图里的「本地文件缺失」就是这条死路。
    const preferMediaSelfHeal =
        isMediaNode &&
        hasLocalKey &&
        (Boolean(meta?.mediaRestoring) || (meta?.status === "error" && needsMediaRecovery(props.node)));

    if (meta?.status === "loading" && !preferMediaSelfHeal) {
        // 已有旧画面时不要整块换成 LoadingContent：用户要看见旧图上的「生成中读秒 / 取消」。
        // 空节点仍走转圈槽位。generationActive 时也保留媒体层（metadata 可能还没标上 loading）。
        const hasExistingMedia =
            Boolean(meta?.content || meta?.storageKey || meta?.thumbnailContent || meta?.thumbnailStorageKey) ||
            Boolean((meta?.images || []).some((image) => image.content || image.storageKey || image.thumbnailContent || image.thumbnailStorageKey));
        if (!(isMediaNode && (hasExistingMedia || props.generationActive))) {
            return (
                <LoadingContent
                    theme={props.theme}
                    nodeId={props.node.id}
                    metadata={props.node.metadata}
                    onCancel={props.onCancelGeneration ? () => props.onCancelGeneration?.(props.node.id) : undefined}
                    onRefetchVideoTask={
                        props.onRefetchVideoTask &&
                        ((props.node.type === CanvasNodeType.Video && props.node.metadata?.videoTask?.id) ||
                            ((props.node.type === CanvasNodeType.Image || props.node.type === CanvasNodeType.Annotate) &&
                                props.node.metadata?.imageTask?.id))
                            ? () => void props.onRefetchVideoTask?.(props.node)
                            : undefined
                    }
                />
            );
        }
    }
    if (meta?.status === "error" && !preferMediaSelfHeal) {
        // 视频 / 图片错误态给续查入口（无 task 时点下去会 toast 说明）；刷新中断后也要能点到。
        const canOfferMediaRefetch =
            Boolean(props.onRefetchVideoTask) &&
            (props.node.type === CanvasNodeType.Video ||
                props.node.type === CanvasNodeType.Image ||
                props.node.type === CanvasNodeType.Annotate);
        return (
            <ErrorContent
                node={props.node}
                theme={props.theme}
                onRetry={props.onRetry}
                onRecoverMedia={props.onRecoverMedia}
                onRefetchVideoTask={canOfferMediaRefetch ? () => void props.onRefetchVideoTask?.(props.node) : undefined}
            />
        );
    }

    const Renderer = nodeContentRenderers[props.node.type as CanvasNodeType];
    if (Renderer) return <Renderer {...props} />;

    return <MissingPluginContent theme={props.theme} type={props.node.type} />;
}

const nodeContentRenderers = {
    [CanvasNodeType.Text]: TextContent,
    [CanvasNodeType.Image]: ImageNodeContent,
    [CanvasNodeType.Annotate]: AnnotateNodeContent,
    [CanvasNodeType.Marker]: MarkerNodeContent,
    [CanvasNodeType.Config]: EmptyImageContent,
    [CanvasNodeType.Video]: VideoNodeContent,
    [CanvasNodeType.Audio]: AudioNodeContent,
    [CanvasNodeType.Group]: GroupNodeContent,
    [CanvasNodeType.Director]: DirectorNodeContent,
    [CanvasNodeType.Chat]: ChatNodeContent,
    [CanvasNodeType.Merge]: EmptyMergeContent,
    [CanvasNodeType.VideoMerge]: EmptyVideoMergeContent,
    [CanvasNodeType.Script]: EmptyScriptContent,
    [CanvasNodeType.ReverseVideo]: EmptyReverseVideoContent,
    [CanvasNodeType.Mochiani]: EmptyMochianiContent,
    [CanvasNodeType.ProduceWorkflow]: EmptyProduceWorkflowContent,
    [CanvasNodeType.ProduceWorkflowHappywan]: EmptyProduceWorkflowHappywanContent,
    [CanvasNodeType.ProduceWorkflowLaoli]: EmptyProduceWorkflowLaoliContent,
    [CanvasNodeType.ProduceWorkflowFull]: EmptyProduceWorkflowFullContent,
    [CanvasNodeType.ProduceWorkflowZhiguai]: EmptyProduceWorkflowZhiguaiContent,
    [CanvasNodeType.ProduceWorkflowCaptain]: EmptyProduceWorkflowCaptainContent,
    [CanvasNodeType.ProduceWorkflowOldx3d]: EmptyProduceWorkflowOldx3dContent,
} satisfies Record<CanvasNodeType, (props: NodeContentRendererProps) => ReactNode>;

function EmptyMochianiContent({ theme }: NodeContentRendererProps) {
    const { t } = useTranslation();
    return (
        <div className="flex h-full w-full flex-col items-center justify-center gap-2 px-4 text-center" style={{ color: theme.node.placeholder }}>
            <Clapperboard className="size-7 opacity-35" />
            <span className="text-sm">{t("canvas.nodeTypes.mochiani")}</span>
        </div>
    );
}

function EmptyProduceWorkflowContent({ theme }: NodeContentRendererProps) {
    const { t } = useTranslation();
    return (
        <div className="flex h-full w-full flex-col items-center justify-center gap-2 px-4 text-center" style={{ color: theme.node.placeholder }}>
            <Workflow className="size-7 opacity-35" />
            <span className="text-sm">{t("canvas.nodeTypes.produceWorkflow")}</span>
        </div>
    );
}

function EmptyProduceWorkflowHappywanContent({ theme }: NodeContentRendererProps) {
    const { t } = useTranslation();
    return (
        <div className="flex h-full w-full flex-col items-center justify-center gap-2 px-4 text-center" style={{ color: theme.node.placeholder }}>
            <Workflow className="size-7 opacity-35" />
            <span className="text-sm">{t("canvas.nodeTypes.produceWorkflowHappywan")}</span>
        </div>
    );
}

function EmptyProduceWorkflowLaoliContent({ theme }: NodeContentRendererProps) {
    const { t } = useTranslation();
    return (
        <div className="flex h-full w-full flex-col items-center justify-center gap-2 px-4 text-center" style={{ color: theme.node.placeholder }}>
            <Workflow className="size-7 opacity-35" />
            <span className="text-sm">{t("canvas.nodeTypes.produceWorkflowLaoli")}</span>
        </div>
    );
}

function EmptyProduceWorkflowFullContent({ theme }: NodeContentRendererProps) {
    const { t } = useTranslation();
    return (
        <div className="flex h-full w-full flex-col items-center justify-center gap-2 px-4 text-center" style={{ color: theme.node.placeholder }}>
            <Workflow className="size-7 opacity-35" />
            <span className="text-sm">{t("canvas.nodeTypes.produceWorkflowFull")}</span>
        </div>
    );
}

function EmptyProduceWorkflowZhiguaiContent({ theme }: NodeContentRendererProps) {
    const { t } = useTranslation();
    return (
        <div className="flex h-full w-full flex-col items-center justify-center gap-2 px-4 text-center" style={{ color: theme.node.placeholder }}>
            <Workflow className="size-7 opacity-35" />
            <span className="text-sm">{t("canvas.nodeTypes.produceWorkflowZhiguai")}</span>
        </div>
    );
}

function EmptyProduceWorkflowCaptainContent({ theme }: NodeContentRendererProps) {
    const { t } = useTranslation();
    return (
        <div className="flex h-full w-full flex-col items-center justify-center gap-2 px-4 text-center" style={{ color: theme.node.placeholder }}>
            <Workflow className="size-7 opacity-35" />
            <span className="text-sm">{t("canvas.nodeTypes.produceWorkflowCaptain")}</span>
        </div>
    );
}

function EmptyProduceWorkflowOldx3dContent({ theme }: NodeContentRendererProps) {
    const { t } = useTranslation();
    return (
        <div className="flex h-full w-full flex-col items-center justify-center gap-2 px-4 text-center" style={{ color: theme.node.placeholder }}>
            <Workflow className="size-7 opacity-35" />
            <span className="text-sm">{t("canvas.nodeTypes.produceWorkflowOldx3d")}</span>
        </div>
    );
}

function EmptyReverseVideoContent({ theme }: NodeContentRendererProps) {
    const { t } = useTranslation();
    return (
        <div className="flex h-full w-full flex-col items-center justify-center gap-2 px-4 text-center" style={{ color: theme.node.placeholder }}>
            <Wand2 className="size-7 opacity-35" />
            <span className="text-sm">{t("canvas.nodeTypes.reverseVideo")}</span>
        </div>
    );
}

function EmptyScriptContent({ theme }: NodeContentRendererProps) {
    const { t } = useTranslation();
    return (
        <div className="flex h-full w-full flex-col items-center justify-center gap-2 px-4 text-center" style={{ color: theme.node.placeholder }}>
            <ScrollText className="size-7 opacity-35" />
            <span className="text-sm">{t("canvas.scriptNode.empty")}</span>
        </div>
    );
}

function EmptyMergeContent({ theme }: NodeContentRendererProps) {
    const { t } = useTranslation();
    return (
        <div className="flex h-full w-full flex-col items-center justify-center gap-2 px-4 text-center" style={{ color: theme.node.placeholder }}>
            <Grid2x2 className="size-7 opacity-35" />
            <span className="text-sm">{t("canvas.mergeNode.empty")}</span>
        </div>
    );
}

function EmptyVideoMergeContent({ theme }: NodeContentRendererProps) {
    const { t } = useTranslation();
    return (
        <div className="flex h-full w-full flex-col items-center justify-center gap-2 px-4 text-center" style={{ color: theme.node.placeholder }}>
            <Combine className="size-7 opacity-35" />
            <span className="text-sm">{t("canvas.videoMerge.empty")}</span>
        </div>
    );
}

function AnnotateNodeContent({ node, theme, onAnnotate }: NodeContentRendererProps) {
    const { t } = useTranslation();
    const content = node.metadata?.content;
    const annotations = node.metadata?.annotations || [];
    if (!content) {
        return (
            <div className="pointer-events-none flex h-full w-full flex-col items-center justify-center gap-2 p-4 text-center" style={{ color: theme.node.placeholder }}>
                <span className="grid size-11 place-items-center rounded-2xl" style={{ background: theme.toolbar.activeBg, color: theme.node.muted }}>
                    <Highlighter className="size-5" />
                </span>
                <span className="text-sm font-semibold" style={{ color: theme.node.text }}>
                    {t("canvas.nodeTypes.annotate")}
                </span>
                <span className="text-xs opacity-55">{t("canvas.annotate.emptyHint")}</span>
            </div>
        );
    }
    return (
        <div className="relative h-full w-full overflow-hidden rounded-[inherit]">
            <CanvasLazyMedia>
                <CanvasDisplayImage
                    src={content}
                    previewSrc={node.metadata?.thumbnailContent}
                    storageKey={node.metadata?.storageKey}
                    previewStorageKey={node.metadata?.thumbnailStorageKey}
                    alt={node.title}
                    maxEdge={CANVAS_DISPLAY_MAX_EDGE}
                    className="pointer-events-none block h-full w-full select-none object-contain"
                />
            </CanvasLazyMedia>
            {annotations.length ? (
                <svg className="pointer-events-none absolute inset-0 h-full w-full" viewBox="0 0 1 1" preserveAspectRatio="none">
                    {annotations.map((item) => {
                        const sw = Math.max(1, item.strokeWidth);
                        const strokeProps = { stroke: item.stroke, strokeWidth: sw, fill: "none" as const, vectorEffect: "non-scaling-stroke" as const };
                        if (item.kind === "rect") return <rect key={item.id} x={item.x} y={item.y} width={item.w} height={item.h} {...strokeProps} />;
                        if (item.kind === "ellipse") return <ellipse key={item.id} cx={item.x + item.w / 2} cy={item.y + item.h / 2} rx={item.w / 2} ry={item.h / 2} {...strokeProps} />;
                        if (item.kind === "arrow") {
                            const angle = Math.atan2(item.y2 - item.y1, item.x2 - item.x1);
                            const head = Math.max(0.005, Math.min(0.012, item.strokeWidth * 0.0025));
                            const lx = item.x2 - head * Math.cos(angle - Math.PI / 6);
                            const ly = item.y2 - head * Math.sin(angle - Math.PI / 6);
                            const rx = item.x2 - head * Math.cos(angle + Math.PI / 6);
                            const ry = item.y2 - head * Math.sin(angle + Math.PI / 6);
                            return (
                                <g key={item.id}>
                                    <line x1={item.x1} y1={item.y1} x2={item.x2} y2={item.y2} {...strokeProps} />
                                    <polyline points={`${lx},${ly} ${item.x2},${item.y2} ${rx},${ry}`} {...strokeProps} />
                                </g>
                            );
                        }
                        return (
                            <text key={item.id} x={item.x} y={item.y} fill={item.color} fontSize={item.fontSize / 700} fontWeight={600}>
                                {item.text}
                            </text>
                        );
                    })}
                </svg>
            ) : null}
            <div className="pointer-events-none absolute left-2 top-2 rounded-full px-2 py-0.5 text-[10px] font-medium text-white" style={{ background: "rgba(15,23,42,.55)" }}>
                {t("canvas.annotate.badge", { count: annotations.length })}
            </div>
            <button
                type="button"
                className="absolute bottom-2.5 right-2.5 z-30 flex h-8 items-center gap-1.5 rounded-full border px-3 text-xs font-semibold shadow-[0_6px_18px_rgba(28,25,23,.16)] backdrop-blur-md transition hover:scale-[1.02]"
                style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.toolbar.activeText }}
                title={t("canvas.annotate.openTitle")}
                onClick={(event) => {
                    event.stopPropagation();
                    onAnnotate?.(node);
                }}
                onMouseDown={(event) => event.stopPropagation()}
                onPointerDown={(event) => event.stopPropagation()}
            >
                <Highlighter className="size-3.5" />
                {t("canvas.annotate.open")}
            </button>
        </div>
    );
}

function ChatNodeContent({ node, theme, mentionReferences, onSendChat, onChatModelChange, onChatImageModelChange, onChatModesChange, onChatImageUseAgentPromptChange, onChatSkillsChange, onChatCanvasGenSettingsChange, onChatAgentChange, onDeleteChatMessage, onInsertChatImage, onResolveChatImageReference, onToggleChatDock, dockedChatNodeId, onFontSizeChange, onCancelGeneration, onReorderLinkedMedia }: NodeContentRendererProps) {
    // 吸附态由页面左侧 dock 单实例渲染，画布上的节点只留占位，避免双挂载丢草稿。
    if (dockedChatNodeId === node.id) {
        return (
            <div className="pointer-events-none flex h-full w-full flex-col items-center justify-center gap-2 p-4 text-center opacity-55">
                <MessageSquareText className="size-6 opacity-50" />
                <span className="text-sm font-medium" style={{ color: theme.node.text }}>
                    {node.title || "Chat"}
                </span>
            </div>
        );
    }
    // Exclude this chat node itself: its resource text is the latest reply and must not fill the composer.
    const upstreamReferences = mentionReferences.filter((reference) => reference.nodeId !== node.id);
    const connectedTexts = upstreamReferences.filter((reference) => reference.active && reference.kind === "text" && reference.text?.trim()).map((reference) => reference.text!.trim());
    return (
        <CanvasChatContent
            node={node}
            theme={theme}
            connectedTexts={connectedTexts}
            mentionReferences={upstreamReferences}
            onSend={(nodeId, text, options) => onSendChat?.(nodeId, text, options)}
            onStop={onCancelGeneration}
            onModelChange={(nodeId, model) => onChatModelChange?.(nodeId, model)}
            onImageModelChange={(nodeId, model) => onChatImageModelChange?.(nodeId, model)}
            onModesChange={(nodeId, options) => onChatModesChange?.(nodeId, options)}
            onImageUseAgentPromptChange={(nodeId, enabled) => onChatImageUseAgentPromptChange?.(nodeId, enabled)}
            onSkillsChange={(nodeId, skillIds) => onChatSkillsChange?.(nodeId, skillIds)}
            onCanvasGenSettingsChange={onChatCanvasGenSettingsChange}
            onAgentChange={(nodeId, agentId) => onChatAgentChange?.(nodeId, agentId)}
            onDeleteMessage={onDeleteChatMessage}
            onInsertImage={onInsertChatImage}
            onResolveImageReference={onResolveChatImageReference ? (image) => onResolveChatImageReference(node.id, image) : undefined}
            onFontSizeChange={onFontSizeChange}
            onReorderLinkedMedia={onReorderLinkedMedia}
            onToggleDock={onToggleChatDock ? () => onToggleChatDock(node.id) : undefined}
        />
    );
}

function DirectorNodeContent({ theme }: NodeContentRendererProps) {
    const { t } = useTranslation();
    return (
        <div className="pointer-events-none flex h-full w-full flex-col items-center justify-center gap-2 p-4 text-center">
            <span className="grid size-11 place-items-center rounded-2xl" style={{ background: theme.toolbar.activeBg, color: theme.node.muted }}>
                <Clapperboard className="size-5" />
            </span>
            <span className="text-sm font-semibold" style={{ color: theme.node.text }}>
                {t("canvas.nodeTypes.director")}
            </span>
            <span className="text-xs opacity-55">{t("canvas.director.openHint")}</span>
        </div>
    );
}

function GroupNodeContent({ node, theme, groupChildCount }: NodeContentRendererProps) {
    const { t } = useTranslation();
    return (
        <div className="pointer-events-none flex h-full w-full flex-col p-4">
            <div className="flex items-center gap-2 text-sm font-semibold" style={{ color: theme.node.text }}>
                <span className="grid size-8 place-items-center rounded-xl" style={{ background: theme.toolbar.activeBg, color: theme.node.muted }}>
                    <Group className="size-4" />
                </span>
                <span>{t("canvas.node.group")}</span>
                <span className="ml-auto rounded-full px-2 py-1 text-[11px] font-medium" style={{ background: theme.node.fill, color: theme.node.muted }}>
                    {t("canvas.node.nodeCount", { count: groupChildCount })}
                </span>
            </div>
            <div className="mt-3 flex-1 rounded-2xl border border-dashed" style={{ borderColor: theme.node.stroke, background: `${theme.node.fill}55` }} />
        </div>
    );
}

function LoadingContent({
    theme,
    nodeId,
    metadata,
    onCancel,
    onRefetchVideoTask,
}: Pick<NodeContentRendererProps, "theme"> & {
    nodeId?: string;
    metadata?: CanvasNodeData["metadata"];
    onCancel?: () => void;
    onRefetchVideoTask?: () => void;
}) {
    const { t } = useTranslation();
    const queueLabel = useNativeVideoQueueLabel(nodeId || "", metadata);
    // 🔴 刷新后的「从本地库读字节」不是生成任务：文案、计时、取消按钮全都要区别对待，
    // 否则用户看到「生成中 4 秒」会以为在跑付费任务（2026-11-19 反馈）。
    const restoring = Boolean(metadata?.mediaRestoring);
    const elapsed = useElapsedSeconds(
        !restoring,
        nodeId ? generationElapsedKey(nodeId, "loading", metadata?.generationStartedAt) : undefined,
        metadata?.generationStartedAt,
    );
    // 父级已决定可续查（有 task / 错误态）时立刻亮按钮；刷新后不能再卡 30 秒。
    const showRefetch = Boolean(onRefetchVideoTask) && !restoring;
    return (
        <div className="flex h-full w-full flex-col items-center justify-center gap-3" style={{ color: theme.node.activeStroke }}>
            <div className="size-10 animate-spin rounded-full border-2" style={{ borderColor: theme.node.stroke, borderTopColor: theme.node.activeStroke }} />
            <span
                className="max-w-full whitespace-nowrap text-xs font-semibold tracking-wide"
                title={restoring ? t("canvas.mediaRecover.restoringHint") : undefined}
            >
                {restoring ? t("canvas.mediaRecover.restoring") : queueLabel || t("canvas.node.generating")}
                {restoring ? null : <span className="ml-1.5 font-medium opacity-70">{formatDuration(elapsed * 1000)}</span>}
            </span>
            <div className="flex max-w-full flex-wrap items-center justify-center gap-2">
                {showRefetch ? (
                    <button
                        type="button"
                        className="pointer-events-auto inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-3 text-xs font-medium transition hover:scale-[1.02]"
                        style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }}
                        onClick={(event) => {
                            event.stopPropagation();
                            onRefetchVideoTask?.();
                        }}
                        onMouseDown={(event) => event.stopPropagation()}
                        onPointerDown={(event) => event.stopPropagation()}
                        title={t("canvas.videoTaskRecover.actionHint")}
                    >
                        <Download className="size-3.5" />
                        {t("canvas.videoTaskRecover.action")}
                    </button>
                ) : null}
                {onCancel && !restoring ? (
                    <button
                        type="button"
                        className="pointer-events-auto inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-3 text-xs font-medium transition hover:scale-[1.02]"
                        style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }}
                        onClick={(event) => {
                            event.stopPropagation();
                            onCancel();
                        }}
                        onMouseDown={(event) => event.stopPropagation()}
                        onPointerDown={(event) => event.stopPropagation()}
                    >
                        <Square className="size-3 fill-current" />
                        {t("canvas.node.cancel")}
                    </button>
                ) : null}
            </div>
        </div>
    );
}

function ErrorContent({
    node,
    theme,
    onRetry,
    onRecoverMedia,
    onRefetchVideoTask,
}: Pick<NodeContentRendererProps, "node" | "theme" | "onRetry" | "onRecoverMedia"> & { onRefetchVideoTask?: () => void }) {
    const { t } = useTranslation();
    // 🔴 「媒体缺失」不是「生成失败」：本地库里可能还有字节，只是 object URL 死了。
    // 这时候主按钮必须是「找回本地文件」（只读、免费），「重新生成」退成次要按钮并明确标价。
    const recoverable = needsMediaRecovery(node);
    // 进错误态就自动再读一次本地库，别让用户必须先点按钮才发现其实能找回。
    useEffect(() => {
        if (!recoverable || !onRecoverMedia) return;
        void onRecoverMedia(node);
        // 只在挂载时尝试一次；node/onRecoverMedia 引用变化不重复打。
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [node.id, recoverable]);
    const stop = (event: React.MouseEvent) => {
        event.stopPropagation();
    };
    return (
        <div className="flex max-w-[260px] flex-col items-center gap-3 px-5 text-center">
            <div className="text-xs leading-5 text-red-300">{node.metadata?.errorDetails || t("canvas.node.failed")}</div>
            {onRefetchVideoTask ? (
                <button
                    type="button"
                    className="inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-xs font-medium transition hover:scale-[1.02]"
                    style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }}
                    onClick={(event) => {
                        stop(event);
                        onRefetchVideoTask();
                    }}
                    onMouseDown={stop}
                    title={t("canvas.videoTaskRecover.actionHint")}
                >
                    <Download className="size-3.5" />
                    {t("canvas.videoTaskRecover.action")}
                </button>
            ) : null}
            {recoverable ? (
                <>
                    <button
                        type="button"
                        className="inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-xs font-medium transition hover:scale-[1.02]"
                        style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }}
                        onClick={(event) => {
                            stop(event);
                            void onRecoverMedia?.(node);
                        }}
                        onMouseDown={stop}
                        title={t("canvas.mediaRecover.actionHint")}
                    >
                        <FolderSearch className="size-3.5" />
                        {t("canvas.mediaRecover.action")}
                    </button>
                    <button
                        type="button"
                        className="inline-flex h-7 items-center gap-1 rounded-full border px-2.5 text-[11px] font-medium opacity-70 transition hover:opacity-100"
                        style={{ background: "transparent", borderColor: theme.toolbar.border, color: theme.node.text }}
                        onClick={(event) => {
                            stop(event);
                            onRetry?.(node);
                        }}
                        onMouseDown={stop}
                        title={t("canvas.mediaRecover.regenerateHint")}
                    >
                        <RefreshCw className="size-3" />
                        {t("canvas.node.retry")}
                    </button>
                </>
            ) : (
                <button
                    type="button"
                    className="inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-xs font-medium transition hover:scale-[1.02]"
                    style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }}
                    onClick={(event) => {
                        stop(event);
                        onRetry?.(node);
                    }}
                    onMouseDown={stop}
                >
                    <RefreshCw className="size-3.5" />
                    {t("canvas.node.retry")}
                </button>
            )}
        </div>
    );
}

function MissingPluginContent({ theme, type }: Pick<NodeContentRendererProps, "theme"> & { type: string }) {
    const { t } = useTranslation();
    return (
        <div className="flex h-full w-full flex-col items-center justify-center gap-2 px-4 text-center" style={{ color: theme.node.placeholder }}>
            <Puzzle className="size-7 opacity-40" />
            <span className="text-sm">{t("canvas.node.missingPlugin")}</span>
            <span className="text-[11px] opacity-70">{t("canvas.node.missingPluginDescription", { type })}</span>
        </div>
    );
}

const MARKER_COLORS = ["#ff4d4f", "#fa8c16", "#fadb14", "#52c41a", "#1677ff", "#722ed1", "#ffffff", "#111111"];
const MARKER_FONT_MIN = 12;
const MARKER_FONT_MAX = 260;

function MarkerNodeContent({ node, theme, isEditingContent, textareaRef, onContentChange, onStartEditing, onStopEditing, onFontSizeChange, onFontColorChange }: NodeContentRendererProps) {
    const { t } = useTranslation();
    const fontSize = Math.max(MARKER_FONT_MIN, Math.min(MARKER_FONT_MAX, node.metadata?.fontSize || 28));
    const color = /^#[0-9a-fA-F]{6}$/.test(node.metadata?.fontColor || "") ? node.metadata!.fontColor! : "#ff4d4f";
    const textStyle = { fontSize: `${fontSize}px`, lineHeight: 1.25, color, fontWeight: 700, boxSizing: "border-box" } as React.CSSProperties;
    const adjustFontSize = (direction: -1 | 1) => {
        // 字号越大步长越大，方便从默认 28px 快速调到 260px，同时小字号仍可精细调节。
        const step = fontSize >= 160 ? 24 : fontSize >= 80 ? 12 : 4;
        const next = Math.max(MARKER_FONT_MIN, Math.min(MARKER_FONT_MAX, fontSize + direction * step));
        if (next !== fontSize) onFontSizeChange?.(node.id, next);
    };
    // 只有按钮 / 输入框拦事件，其余区域（工具栏空白、Tag 图标、文字展示区）都放行给节点外壳拖动。
    // 之前工具栏整行 stopPropagation，标记节点空白时用户抓这一行根本拖不动。
    const stopIfInteractive = (event: React.MouseEvent | React.PointerEvent) => {
        const target = event.target;
        if (!(target instanceof Element)) return;
        if (target.closest("button,textarea,input,[data-canvas-text-input]")) event.stopPropagation();
    };
    return (
        <div className="relative flex h-full w-full cursor-move flex-col" onMouseDown={stopIfInteractive} onPointerDown={stopIfInteractive}>
            <div className="flex items-center gap-1 px-2 pt-2">
                <Tag className="size-3.5 shrink-0" style={{ color }} />
                <button type="button" className="grid size-6 place-items-center rounded-full border text-xs" style={{ borderColor: theme.node.stroke, color: theme.node.text }} disabled={fontSize <= MARKER_FONT_MIN} onClick={() => adjustFontSize(-1)} title={t("canvas.marker.smaller")}>−</button>
                <span className="min-w-7 text-center text-[11px]" style={{ color: theme.node.muted }}>{fontSize}</span>
                <button type="button" className="grid size-6 place-items-center rounded-full border text-xs" style={{ borderColor: theme.node.stroke, color: theme.node.text }} disabled={fontSize >= MARKER_FONT_MAX} onClick={() => adjustFontSize(1)} title={t("canvas.marker.larger")}>+</button>
                <span className="mx-1 h-4 w-px" style={{ background: theme.node.stroke }} />
                {MARKER_COLORS.map((item) => (
                    <button
                        key={item}
                        type="button"
                        className="size-4 rounded-full border"
                        style={{ background: item, borderColor: item === color ? theme.node.text : "transparent", boxShadow: item === color ? `0 0 0 1px ${theme.node.text}` : undefined }}
                        title={t("canvas.marker.color")}
                        onClick={() => onFontColorChange?.(node.id, item)}
                    />
                ))}
            </div>
            {isEditingContent ? (
                <textarea
                    ref={textareaRef}
                    className="min-h-0 w-full flex-1 resize-none border-none bg-transparent px-3 py-2 outline-none"
                    style={textStyle}
                    value={node.metadata?.content || ""}
                    data-canvas-text-input
                    data-canvas-shortcuts-ignore
                    placeholder={t("canvas.marker.placeholder")}
                    onChange={(event) => onContentChange(node.id, event.target.value)}
                    onBlur={onStopEditing}
                    onKeyDown={(event) => {
                        if (event.key === "Escape") onStopEditing();
                    }}
                    onMouseDown={(event) => event.stopPropagation()}
                    onPointerDown={(event) => event.stopPropagation()}
                    onWheel={(event) => event.stopPropagation()}
                />
            ) : (
                <div
                    className="min-h-0 flex-1 cursor-move select-none overflow-hidden whitespace-pre-wrap break-words px-3 py-2"
                    style={textStyle}
                    onDoubleClick={(event) => {
                        event.stopPropagation();
                        onStartEditing?.();
                    }}
                >
                    {node.metadata?.content || <span style={{ color: theme.node.placeholder, fontWeight: 500 }}>{t("canvas.marker.placeholder")}</span>}
                </div>
            )}
        </div>
    );
}

function TextContent({ node, theme, isEditingContent, textareaRef, mentionReferences, onContentChange, onStopEditing, onGenerateImage, onCreateChat, onNovelToScript, onExportDocument, onEditText, onFontSizeChange }: NodeContentRendererProps) {
    const { t } = useTranslation();
    const fontSize = Math.max(10, Math.min(48, node.metadata?.fontSize || DEFAULT_CANVAS_FONT_SIZE));
    const textStyle = { fontSize: `${fontSize}px`, lineHeight: `${Math.round(fontSize * 1.65)}px`, color: theme.node.text, boxSizing: "border-box" } as React.CSSProperties;
    const actionButtonStyle = { background: withAlpha(theme.toolbar.panel, 0.87), borderColor: theme.node.stroke, color: theme.node.text };
    const scrollRef = useRef<HTMLDivElement | null>(null);
    const restoredScrollNodeRef = useRef<string | null>(null);
    const SCROLL_KEY = "infinite-atelier:canvas-text-scroll-position";

    // Restore the text node's scroll position once, on first mount. Nodes outside
    // the visible viewport are culled by the canvas and remounted on return, and
    // reopening the canvas remounts every node from scratch — so the position must
    // live outside React state.
    useEffect(() => {
        if (restoredScrollNodeRef.current === node.id) return;
        restoredScrollNodeRef.current = node.id;
        const el = scrollRef.current || textareaRef.current;
        if (!el) return;
        let savedTop = 0;
        try {
            const stored = window.localStorage.getItem(SCROLL_KEY);
            const positions = stored ? (JSON.parse(stored) as Record<string, number>) : {};
            savedTop = Number.isFinite(positions[node.id]) ? Math.max(0, positions[node.id]) : 0;
        } catch {
            savedTop = 0;
        }
        const restore = () => {
            el.scrollTop = Math.min(savedTop, Math.max(0, el.scrollHeight - el.clientHeight));
        };
        restore();
        const frame = window.requestAnimationFrame(restore);
        return () => window.cancelAnimationFrame(frame);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [node.id]);

    // Save the scroll position as the user scrolls the active text surface. This
    // effect rebinds whenever editing toggles, because the scrollable element swaps
    // between the textarea (editing) and the read-only div.
    useEffect(() => {
        const el = isEditingContent ? textareaRef.current : scrollRef.current;
        if (!el) return;
        const save = () => {
            try {
                const stored = window.localStorage.getItem(SCROLL_KEY);
                const positions = stored ? (JSON.parse(stored) as Record<string, number>) : {};
                positions[node.id] = el.scrollTop;
                window.localStorage.setItem(SCROLL_KEY, JSON.stringify(positions));
            } catch {
                // Ignore storage failures; scrolling should remain fully functional in private mode.
            }
        };
        el.addEventListener("scroll", save, { passive: true });
        return () => {
            save();
            el.removeEventListener("scroll", save);
        };
    }, [node.id, isEditingContent, textareaRef]);

    const adjustFontSize = (delta: number) => {
        if (!onFontSizeChange) return;
        const next = Math.max(10, Math.min(48, fontSize + delta));
        if (next === fontSize) return;
        onFontSizeChange(node.id, next);
    };

    // The canvas swallows the bubbling pointerdown antd's own outside-click detection relies on, so
    // the export picker is closed from a capture-phase listener instead — same as the prompt picker
    // sitting next to it in this row.
    const exportRootRef = useRef<HTMLSpanElement | null>(null);
    const [exportOpen, setExportOpen] = useState(false);
    const exportContent = (node.metadata?.content || node.metadata?.prompt || "").trim();

    useEffect(() => {
        if (!exportOpen) return;
        const closeOnOutside = (event: PointerEvent | KeyboardEvent) => {
            if (event instanceof KeyboardEvent) {
                if (event.key === "Escape") setExportOpen(false);
                return;
            }
            const target = event.target instanceof Element ? event.target : null;
            if (target && (exportRootRef.current?.contains(target) || target.closest(".ant-dropdown"))) return;
            setExportOpen(false);
        };
        window.addEventListener("pointerdown", closeOnOutside, true);
        window.addEventListener("keydown", closeOnOutside);
        return () => {
            window.removeEventListener("pointerdown", closeOnOutside, true);
            window.removeEventListener("keydown", closeOnOutside);
        };
    }, [exportOpen]);

    // Align with Chat / Script: chrome/empty areas drag the node; text widgets + selectable
    // copy regions block bubbling so drag does not steal the selection (Ctrl+C would otherwise fail).
    const stopIfInteractive = (event: React.MouseEvent | React.PointerEvent) => {
        const target = event.target;
        if (!(target instanceof Element)) return;
        if (target.closest("[data-canvas-text-input],[data-canvas-selectable-text],textarea,button,input,[contenteditable='true']")) {
            event.stopPropagation();
        }
    };

    return (
        <div className="relative flex h-full w-full cursor-move flex-col overflow-hidden" onMouseDown={stopIfInteractive} onPointerDown={stopIfInteractive}>
            <div className="relative z-20 flex shrink-0 flex-wrap items-center justify-end gap-1.5 px-3 pb-2 pt-2">
                {onFontSizeChange ? (
                    <div className="inline-flex h-7 shrink-0 items-center gap-0.5 rounded-full border px-1 backdrop-blur-md" style={actionButtonStyle}>
                        <button
                            type="button"
                            className="grid size-6 place-items-center rounded-full opacity-85 transition hover:opacity-100 disabled:opacity-35"
                            disabled={fontSize <= 10}
                            title={t("canvas.nodeToolbar.decreaseFont")}
                            aria-label={t("canvas.nodeToolbar.decreaseFont")}
                            onClick={(event) => {
                                event.stopPropagation();
                                adjustFontSize(-2);
                            }}
                            onMouseDown={(event) => event.stopPropagation()}
                            onPointerDown={(event) => event.stopPropagation()}
                        >
                            <Minus className="size-3" />
                        </button>
                        <span className="min-w-7 text-center text-[10px] font-medium tabular-nums opacity-70">{fontSize}</span>
                        <button
                            type="button"
                            className="grid size-6 place-items-center rounded-full opacity-85 transition hover:opacity-100 disabled:opacity-35"
                            disabled={fontSize >= 48}
                            title={t("canvas.nodeToolbar.increaseFont")}
                            aria-label={t("canvas.nodeToolbar.increaseFont")}
                            onClick={(event) => {
                                event.stopPropagation();
                                adjustFontSize(2);
                            }}
                            onMouseDown={(event) => event.stopPropagation()}
                            onPointerDown={(event) => event.stopPropagation()}
                        >
                            <Plus className="size-3" />
                        </button>
                    </div>
                ) : null}
                <CanvasTextPromptPicker
                    buttonStyle={actionButtonStyle}
                    className="inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-full border px-2 text-[11px] font-medium opacity-85 backdrop-blur-md transition hover:scale-[1.02] hover:opacity-100"
                    onSelect={(prompt) => onContentChange(node.id, prompt.content)}
                />
                <span ref={exportRootRef} className="inline-flex">
                    <Dropdown
                        open={exportOpen}
                        onOpenChange={setExportOpen}
                        trigger={["click"]}
                        placement="bottomRight"
                        // Keep the menu under the trigger (into the text node); auto-flip occasionally
                        // puts it above the node on a transformed canvas.
                        autoAdjustOverflow={false}
                        getPopupContainer={() => document.body}
                        disabled={!exportContent}
                        menu={{
                            items: [
                                { key: "docx", label: t("canvas.nodeToolbar.exportDocumentDocx"), onClick: () => onExportDocument?.(node, { textFormat: "docx" }) },
                                { key: "md", label: t("canvas.nodeToolbar.exportDocumentMarkdown"), onClick: () => onExportDocument?.(node, { textFormat: "md" }) },
                            ],
                        }}
                    >
                        <button
                            type="button"
                            className="inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-full border px-2 text-[11px] font-medium opacity-85 backdrop-blur-md transition hover:scale-[1.02] hover:opacity-100 disabled:opacity-35"
                            style={actionButtonStyle}
                            disabled={!exportContent}
                            onClick={(event) => event.stopPropagation()}
                            onMouseDown={(event) => event.stopPropagation()}
                            onPointerDown={(event) => event.stopPropagation()}
                            title={t("canvas.nodeToolbar.exportDocumentTitle")}
                            aria-label={t("canvas.nodeToolbar.exportDocument")}
                        >
                            <Download className="size-3.5 shrink-0" />
                            {t("canvas.nodeToolbar.exportDocument")}
                            <ChevronDown className="size-3 shrink-0 opacity-70" />
                        </button>
                    </Dropdown>
                </span>
                <button
                    type="button"
                    className="inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-full border px-2 text-[11px] font-medium opacity-85 backdrop-blur-md transition hover:scale-[1.02] hover:opacity-100"
                    style={actionButtonStyle}
                    onClick={(event) => {
                        event.stopPropagation();
                        onCreateChat?.(node);
                    }}
                    onMouseDown={(event) => event.stopPropagation()}
                    onPointerDown={(event) => event.stopPropagation()}
                    title={t("canvas.node.createChatTitle")}
                    aria-label={t("canvas.node.createChat")}
                >
                    <MessageSquareText className="size-3.5 shrink-0" />
                    {t("canvas.node.createChat")}
                </button>
                {onNovelToScript ? (
                    <button
                        type="button"
                        className="inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-full border px-2 text-[11px] font-medium opacity-85 backdrop-blur-md transition hover:scale-[1.02] hover:opacity-100 disabled:opacity-35"
                        style={actionButtonStyle}
                        disabled={!exportContent}
                        onClick={(event) => {
                            event.stopPropagation();
                            onNovelToScript(node);
                        }}
                        onMouseDown={(event) => event.stopPropagation()}
                        onPointerDown={(event) => event.stopPropagation()}
                        title={t("canvas.node.novelToScriptTitle")}
                        aria-label={t("canvas.node.novelToScript")}
                    >
                        <BookOpen className="size-3.5 shrink-0" />
                        {t("canvas.node.novelToScript")}
                    </button>
                ) : null}
                <button
                    type="button"
                    className="inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-full border px-2 text-[11px] font-medium opacity-85 backdrop-blur-md transition hover:scale-[1.02] hover:opacity-100"
                    style={actionButtonStyle}
                    onClick={(event) => {
                        event.stopPropagation();
                        onGenerateImage?.(node);
                    }}
                    onMouseDown={(event) => event.stopPropagation()}
                    onPointerDown={(event) => event.stopPropagation()}
                    title={t("canvas.node.generateImage")}
                    aria-label={t("canvas.node.generateImage")}
                >
                    <ImageIcon className="size-3.5 shrink-0" />
                    {t("canvas.node.generate")}
                </button>
            </div>
            {isEditingContent ? (
                <CanvasResourceMentionTextarea
                    ref={textareaRef}
                    className="thin-scrollbar block min-h-0 w-full flex-1 resize-none overflow-y-auto whitespace-pre-wrap break-words border-none bg-transparent pl-4 pr-4 pt-0 pb-4 m-0 font-mono outline-none select-text appearance-none"
                    style={textStyle}
                    value={node.metadata?.content || ""}
                    references={mentionReferences}
                    highlightLabels={false}
                    data-canvas-no-zoom
                    data-canvas-text-input
                    onChange={(value) => onContentChange(node.id, value)}
                    onBlur={onStopEditing}
                    onKeyDown={(event) => {
                        if (event.key === "Escape") onStopEditing();
                    }}
                    onMouseDown={(event) => event.stopPropagation()}
                    onPointerDown={(event) => event.stopPropagation()}
                    onWheel={(event) => event.stopPropagation()}
                    onDoubleClick={(event) => {
                        event.stopPropagation();
                        onEditText?.(node);
                        onStopEditing();
                    }}
                />
            ) : (
                <div ref={scrollRef} data-canvas-no-zoom className="min-h-0 flex-1 overflow-y-auto" onWheel={(event) => event.stopPropagation()}>
                    <div
                        data-canvas-selectable-text
                        className="block w-full cursor-text select-text whitespace-pre-wrap break-words bg-transparent pl-4 pr-4 pt-0 pb-4 font-mono"
                        style={textStyle}
                    >
                        {node.metadata?.content || <span style={{ color: theme.node.placeholder }}>{t("canvas.node.editText")}</span>}
                    </div>
                </div>
            )}
        </div>
    );
}

function VideoBatchContent(props: NodeContentRendererProps) {
    return (
        <ImageContent
            node={props.node}
            batchExpanded={props.batchExpanded}
            onToggleBatch={props.onToggleBatch}
            onSetBatchPrimary={props.onSetBatchPrimary}
            onDuplicateBatchImage={props.onDuplicateBatchImage}
            onRetryBatchImage={props.onRetryBatchImage}
            onDeleteBatchImage={props.onDeleteBatchImage}
            onViewBatchImage={props.onViewBatchImage}
            onCancelGeneration={props.onCancelGeneration}
            generationActive={props.generationActive}
            onRefetchVideoTask={props.onRefetchVideoTask}
        />
    );
}

function AudioBatchContent(props: NodeContentRendererProps) {
    return (
        <ImageContent
            node={props.node}
            batchExpanded={props.batchExpanded}
            onToggleBatch={props.onToggleBatch}
            onSetBatchPrimary={props.onSetBatchPrimary}
            onDuplicateBatchImage={props.onDuplicateBatchImage}
            onRetryBatchImage={props.onRetryBatchImage}
            onDeleteBatchImage={props.onDeleteBatchImage}
            onViewBatchImage={props.onViewBatchImage}
            onCancelGeneration={props.onCancelGeneration}
            generationActive={props.generationActive}
        />
    );
}

function ImageNodeContent(props: NodeContentRendererProps) {
    const meta = props.node.metadata;
    const hasLocalOrRemote =
        Boolean(meta?.content || meta?.storageKey || meta?.thumbnailContent || meta?.thumbnailStorageKey) ||
        Boolean(meta?.images?.length) ||
        props.isBatchRoot;
    if (!hasLocalOrRemote) return <EmptyImageContent {...props} />;

    return (
        <ImageContent
            node={props.node}
            batchExpanded={props.batchExpanded}
            onToggleBatch={props.onToggleBatch}
            onSetBatchPrimary={props.onSetBatchPrimary}
            onDuplicateBatchImage={props.onDuplicateBatchImage}
            onRetryBatchImage={props.onRetryBatchImage}
            onDeleteBatchImage={props.onDeleteBatchImage}
            onViewBatchImage={props.onViewBatchImage}
            onCancelGeneration={props.onCancelGeneration}
            generationActive={props.generationActive}
            onRefetchVideoTask={props.onRefetchVideoTask}
        />
    );
}

function EmptyImageContent({ theme }: NodeContentRendererProps) {
    const { t } = useTranslation();
    return (
        <div className="flex h-full w-full flex-col items-center justify-center gap-3" style={{ color: theme.node.placeholder }}>
            <div className="flex size-14 items-center justify-center rounded-2xl" style={{ background: theme.toolbar.activeBg }}>
                <ImageIcon className="size-6 opacity-30" />
            </div>
            <span className="text-[10px] tracking-[0.18em] opacity-50">{t("canvas.node.emptyImage")}</span>
        </div>
    );
}

// Last playback position per video (CanvasLazyMedia unmounts off-screen players, which would
// otherwise reset them to 0). The poster + play button always come back on remount — playback
// only ever starts from an explicit click; the saved position is then used as the seek target.
// Keyed by node/image id; soft-capped FIFO to bound memory.
const videoPlaybackMemory = new Map<string, { time: number }>();
const rememberVideoPlayback = (key: string, value: { time: number }) => {
    if (videoPlaybackMemory.size > 300) {
        const oldest = videoPlaybackMemory.keys().next().value;
        if (oldest !== undefined) videoPlaybackMemory.delete(oldest);
    }
    videoPlaybackMemory.set(key, value);
};

// Registry of media nodes that can react to the global Space shortcut and to the node context
// menu's media actions. Each entry maps a stable node key to a toggle() that plays/pauses the
// node's media. `toggle` is only present for media that is actually playing-addressable (an
// activated video / any audio node) — a video that is still showing its poster intentionally omits
// it so Space keeps its usual canvas-pan behaviour. `maximize` is always present for videos so the
// right-click "最大化显示" entry works before the player is activated.
export type CanvasMediaToggle = { kind: "video" | "audio"; toggle?: () => void; maximize?: () => void };
const canvasMediaRegistry = new Map<string, CanvasMediaToggle>();
export const registerCanvasMedia = (key: string, entry: CanvasMediaToggle) => {
    canvasMediaRegistry.set(key, entry);
    return () => {
        if (canvasMediaRegistry.get(key) === entry) canvasMediaRegistry.delete(key);
    };
};
export const getCanvasMediaToggle = (key: string) => canvasMediaRegistry.get(key);

// Scheduled-generation badge label: today shows `HH:mm`, other days prefix `MM-DD`.
function formatScheduledAt(at: number) {
    const date = new Date(at);
    const pad = (value: number) => String(value).padStart(2, "0");
    const now = new Date();
    const sameDay = date.getFullYear() === now.getFullYear() && date.getMonth() === now.getMonth() && date.getDate() === now.getDate();
    const clock = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
    return sameDay ? clock : `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${clock}`;
}

// Compact `m:ss` readout for the inline scrubber. Videos here are short generations, so minutes are
// allowed past 60 instead of growing an hour segment.
function formatClock(seconds: number) {
    if (!Number.isFinite(seconds) || seconds <= 0) return "0:00";
    const total = Math.floor(seconds);
    return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

/**
 * 「这条成片正走公网中继」的提示，**每个标签页只弹一次**。
 *
 * 为什么要弹（2026-11-26 报障「qf 成片读取/下载非常缓慢」）：Funnel 是 DERP 中继，
 * 单连接实测 ~45 KB/s，一个 15 s 成片就是 40 s 的等待；而 Chrome 里允许「本地网络访问」之后
 * 同一个文件只要 10 ms。用户不知道这层差别的存在，只会觉得「画布坏了 / 这个模型很慢」。
 *
 * 只在真的被降级时提示（`localNetworkIsRelayed()`），且只提示一次 —— 每挂一个节点弹一次
 * 就成了新的噪音。用 sessionStorage 而不是 localStorage：下次开浏览器、授权状态可能已变。
 */
const RELAY_HINT_KEY = "canvas:local-relay-hint-shown";

function takeRelayHintSlot(): boolean {
    try {
        if (sessionStorage.getItem(RELAY_HINT_KEY)) return false;
        sessionStorage.setItem(RELAY_HINT_KEY, "1");
        return true;
    } catch {
        // 无痕 / 存储被禁：宁可不提示，也别每次渲染都弹。
        return false;
    }
}

/** 播放器后台把「只有远程 URL、没有 storageKey」的成片补进本地库后通知画布。 */
export const CANVAS_VIDEO_STORAGE_HEALED_EVENT = "canvas:video-storage-healed";

export type CanvasVideoStorageHealedDetail = {
    memoryKey: string;
    storageKey: string;
    content: string;
    bytes: number;
    mimeType: string;
};

type CanvasNodeVideoPlayerProps = {
    src: string;
    posterSrc?: string;
    storageKey?: string;
    mimeType?: string;
    model?: string;
    memoryKey?: string;
    /** 生成任务的计费 job id：鉴权取片口（/videos/{id}/content）靠它让代理复用任务钉住的 Key。 */
    billingJobId?: string;
};

function videoPlayerPropsEqual(prev: CanvasNodeVideoPlayerProps, next: CanvasNodeVideoPlayerProps) {
    return (
        prev.src === next.src &&
        prev.posterSrc === next.posterSrc &&
        prev.storageKey === next.storageKey &&
        prev.mimeType === next.mimeType &&
        prev.model === next.model &&
        prev.memoryKey === next.memoryKey &&
        prev.billingJobId === next.billingJobId
    );
}

const CanvasNodeVideoPlayer = React.memo(function CanvasNodeVideoPlayer({ src, posterSrc, storageKey, mimeType, model, memoryKey: memoryKeyProp, billingJobId }: CanvasNodeVideoPlayerProps) {
    const { t } = useTranslation();
    const { message } = App.useApp();
    const videoRef = useRef<HTMLVideoElement>(null);
    // Prefer the caller's stable id (node/image id): src/storageKey can be filled in async
    // after a drop, which would otherwise split one video's memory across two keys.
    const memoryKey = memoryKeyProp || storageKey || src;
    /**
     * 生成时若 CDN 无 CORS、代理一时取不到字节，节点会以「远程 URL + 空 storageKey」落成。
     * 播放器挂载后再试一次入库：成功则本会话下载走本地副本，并广播事件让画布写回 metadata。
     */
    const [healedStorageKey, setHealedStorageKey] = useState(String(storageKey || "").trim());
    useEffect(() => {
        setHealedStorageKey(String(storageKey || "").trim());
    }, [storageKey]);
    const [activated, setActivated] = useState(false);
    const [playing, setPlaying] = useState(false);
    /**
     * 🔴 首帧就用「该用的那条地址」：线上页面里的 `127.0.0.1:17800` 必定 `ERR_CONNECTION_REFUSED`
     * （换设备 / 网关没起 / 本机被代理接管），等到 `onError` 再换只是补救 —— 控制台那一屏红字
     * 用户已经看见了。这里直接把能推出的公开地址拿来当初始 src（`preferPublicMediaUrl`，
     * 推不出来就原样返回，绝不猜）。
     */
    // 🔴 鉴权取片口（coze.mqnuo.com /videos/{id}/content 等）首帧就走同源代理 + `nww_job`，
    // 让 `<video>` 直接复用任务钉住的 Key 拿到 MP4；否则裸连必 401/无 ACAO → code 4，
    // 只能等后台补落库碰运气。有本地副本时下面的 useEffect 会立刻换成 blob:。
    const [playableSrc, setPlayableSrc] = useState(() => buildAuthVideoContentPlaybackSrc(src, billingJobId) || preferPublicMediaUrl(src));
    const retriesRef = useRef(0);
    /**
     * 存量节点里的**本机网关成片地址**（`http://127.0.0.1:17800/v1/files/<id>.mp4`）。
     *
     * 新生成的成片在解析阶段就换成了渠道公开地址（`services/api/video.ts`），但这些节点的
     * `metadata.content` 已经写死了 `127.0.0.1` —— 换设备 / 网关重启之后必定 `ERR_CONNECTION_REFUSED`，
     * 而字节经公开域名其实取得到。这里按当前配置重拼出公开地址，播放失败时逐个换过去自愈。
     */
    const portableRef = useRef<string[]>([]);
    const portableIndexRef = useRef(0);
    /**
     * 已经用过的地址（含首帧那条）。`tryPortableCandidate` 必须跳过它 ——
     * 首帧已经按 `preferPublicMediaUrl` 用上公开地址时，候选表的第一条往往就是同一个地址，
     * 失败后「换」到同一地址既不会触发重新加载，又让调用方以为换源成功而把错误吞掉，
     * 用户最后看到一个没有任何提示的黑框。
     */
    const triedRef = useRef<Set<string>>(new Set(playableSrc ? [playableSrc] : []));
    // Saved position from a previous mount, consumed as the seek target on activation.
    const restoredRef = useRef<{ time: number } | null>(videoPlaybackMemory.get(memoryKey) ?? null);
    const pendingSeekRef = useRef<number | null>(null);
    // Play intent, kept across blob-URL refreshes so a refreshed URL respects play/pause state.
    const wantPlayRef = useRef(false);
    // A "最大化显示" request made while the player is still on its poster: activation has to render
    // the <video> first, so we remember the intent and honour it right after the element mounts.
    const pendingFullscreenRef = useRef(false);
    // Inline scrubber state. `duration` 0 means "metadata not loaded yet" — the track then stays
    // non-interactive rather than seeking into a zero-length timeline.
    const [currentTime, setCurrentTime] = useState(0);
    const [duration, setDuration] = useState(0);
    const scrubTrackRef = useRef<HTMLDivElement>(null);
    // While a drag is in flight the pointer owns the position; timeupdate must not fight it.
    const scrubbingRef = useRef(false);

    // A real source switch (different video in this slot) resets the player — but a playableSrc
    // swap for the SAME video (blob URL refreshed after a load error) must not, or it would
    // reset the player every time a video retries its URL.
    const [prevSource, setPrevSource] = useState({ src, storageKey, billingJobId });
    if (prevSource.src !== src || prevSource.storageKey !== storageKey || prevSource.billingJobId !== billingJobId) {
        setPrevSource({ src, storageKey, billingJobId });
        // 换视频也要走「该用哪条地址」的判定：鉴权取片口首帧走同源代理带 nww_job，
        // 本机网关地址首帧走公开地址。
        const preferred = buildAuthVideoContentPlaybackSrc(src, billingJobId) || preferPublicMediaUrl(src);
        setPlayableSrc(preferred);
        triedRef.current = new Set(preferred ? [preferred] : []);
        retriesRef.current = 0;
        // 换视频才重算「公开地址候选」；同一条视频的 blob 刷新不该把已试过的候选清零。
        portableRef.current = portableMediaUrls(src, model);
        portableIndexRef.current = 0;
        restoredRef.current = null;
        pendingSeekRef.current = null;
        wantPlayRef.current = false;
        setActivated(false);
        setPlaying(false);
        setCurrentTime(0);
        setDuration(0);
    }

    /**
     * 🔴 有本地副本就**先放本地**（2026-11-28 用户第三次报障「qf 成片预览和下载非常慢」）。
     *
     * 以前 `getMediaBlob(storageKey)` 只在「下载」和「播放出错后修复」时被用到，**预览永远从
     * `src` 那个网址流式播放** —— 哪怕成片字节已经好好躺在 IndexedDB 里。结果是：中继慢、LNA 没
     * 授权、网关重启，任何一个都足以让预览卡住，而其实本机就有字节。
     *
     * 现在挂载后先试着读本地副本（`resolveMediaUrl` 复用 `file-storage` 的 object URL 缓存，
     * 不重复建），读到就换成 `blob:` —— 预览零网络、零授权依赖。读不到（换电脑 / 清过缓存）
     * 就保持原来的网址，由 `handleVideoError` 的候选表继续兜。
     */
    const localBlobKeyRef = useRef<string>("");
    useEffect(() => {
        const key = String(healedStorageKey || storageKey || "").trim();
        if (!key) return;
        localBlobKeyRef.current = key;
        let cancelled = false;
        void resolveMediaUrl(key)
            .then((url) => {
                if (cancelled || localBlobKeyRef.current !== key) return;
                if (!url || !url.startsWith("blob:")) return;
                setPlayableSrc((prev) => (prev === url ? prev : url));
                // 打开草稿后 content 常被 scrub 成空，播放器已靠 storageKey 读出 blob。
                // 把活地址写回节点并撤掉 mediaRestoring，否则顶上「正在读取本地文件」永不消失。
                const incoming = String(src || "").trim();
                if (!incoming || isDeadBlobUrl(incoming) || incoming !== url) {
                    window.dispatchEvent(
                        new CustomEvent<CanvasVideoStorageHealedDetail>(CANVAS_VIDEO_STORAGE_HEALED_EVENT, {
                            detail: {
                                memoryKey,
                                storageKey: key,
                                content: url,
                                bytes: 0,
                                mimeType: mimeType || "video/mp4",
                            },
                        }),
                    );
                }
            })
            .catch(() => {
                // 读不到本地库不影响预览：继续用原来的网址。
            });
        return () => {
            cancelled = true;
        };
    }, [healedStorageKey, memoryKey, mimeType, src, storageKey]);

    /** 无 storageKey 的远程成片：后台再试一次入库，修好本会话下载，并通知画布写回。 */
    useEffect(() => {
        if (String(storageKey || "").trim()) return;
        const remote = String(src || "").trim();
        if (!/^https?:\/\//i.test(remote) || /^blob:/i.test(remote)) return;
        let cancelled = false;
        const timer = window.setTimeout(() => {
            // 🔴 鉴权取片口（coze.mqnuo.com /videos/{id}/content 等）：裸直连必 401，先经同源代理
            // 带 X-Nww-Job 让服务端复用任务钉住的 Key 取到字节，再交给 uploadMediaFile(blob) 落库；
            // 否则这一条永远只有裸 URL、没有本地副本，播放就是裸 code 4。
            const fetchBlob = async (): Promise<Blob | string> => {
                const targets = buildAuthVideoContentFetchTargets(remote, billingJobId);
                for (const target of targets) {
                    try {
                        const response = await fetch(target.url, { headers: target.headers });
                        if (!response.ok) continue;
                        const blob = await response.blob();
                        if (blob.size) return blob;
                    } catch {
                        // 换下一条候选取字节
                    }
                }
                return remote;
            };
            void fetchBlob()
                .then((input) => uploadMediaFile(input, "video"))
                .then((uploaded) => {
                    if (cancelled || !uploaded.storageKey) return;
                    setHealedStorageKey(uploaded.storageKey);
                    if (uploaded.url?.startsWith("blob:")) {
                        setPlayableSrc((prev) => (prev === uploaded.url ? prev : uploaded.url));
                    }
                    window.dispatchEvent(
                        new CustomEvent<CanvasVideoStorageHealedDetail>(CANVAS_VIDEO_STORAGE_HEALED_EVENT, {
                            detail: {
                                memoryKey,
                                storageKey: uploaded.storageKey,
                                content: uploaded.url,
                                bytes: uploaded.bytes,
                                mimeType: uploaded.mimeType || mimeType || "video/mp4",
                            },
                        }),
                    );
                })
                .catch((error) => {
                    console.warn("[canvas-video] 后台补落本地库失败（播放不受影响）", error);
                });
        }, 800);
        return () => {
            cancelled = true;
            window.clearTimeout(timer);
        };
    }, [src, storageKey, memoryKey, mimeType, billingJobId]);

    /**
     * 🔴 首帧别急着掉进中继（2026-11-28 第五次报障「以前一点就放，现在要读秒」）。
     *
     * 取 src 是同步的，探测结论通常还没回来，`preferPublicMediaUrl` 只能保守给公网入口；
     * 而那一跳是 Tailscale DERP 中继，实测 45–260 KB/s —— 1.85 MB 的成片要 40 s 才起播，
     * 同一份字节走 loopback 只要 10 ms。这里的取舍是：宁可多花最多 800 ms 把
     * 「这台机器的 loopback 到底通不通」问清楚，也别让用户对着黑框等半分钟。
     *
     * 只换「还没开播」时的地址；本地副本（`blob:`）本来就零网络，绝不动它。
     */
    useEffect(() => {
        const target = String(src || "").trim();
        if (!/^https?:\/\//i.test(target)) return;
        const local = isLocalGatewayPublicUrl(target)
            ? downgradePublicGatewayUrl(target)
            : isLocalNetworkUrl(target)
              ? target
              : "";
        if (!local) return;
        let cancelled = false;
        void awaitLoopbackReachability(local, 800).then((reach) => {
            if (cancelled || reach !== "reachable") return;
            if (activated || wantPlayRef.current) return;
            setPlayableSrc((prev) => {
                if (prev.startsWith("blob:")) return prev;
                const next = preferPublicMediaUrl(target);
                return prev === next ? prev : next;
            });
        });
        return () => {
            cancelled = true;
        };
    }, [src, activated]);

    /**
     * 🔴 探测结论晚到也要「换回直连」（2026-11-26 第三次报障「成片无法播放」的收尾）。
     *
     * 首帧必须保守：LNA 授权还没探明时先给公网地址（loopback 可能静默挂起）。但一旦真实探测
     * 确认这个 origin 通，还留在 Funnel 上就是白等 —— 同一份 1.85 MB 成片 10 ms 对 40 s。
     *
     * 只在**还没开播**时换（`activated` / `wantPlayRef` 都是 false）：正在播的视频换 src 会
     * 直接黑一下再从头缓冲，比慢更糟。已经换过的地址记进 `triedRef`，避免失败后被反复换回。
     */
    useEffect(() => {
        if (activated || wantPlayRef.current) return;
        const swap = () => {
            if (wantPlayRef.current) return;
            const local = (() => {
                const current = String(playableSrc || "");
                if (!current || !isLocalGatewayPublicUrl(current)) return "";
                const next = downgradePublicGatewayUrl(current);
                if (!next || next === current) return "";
                // 这里必须把 loopback 地址本身传进去：权限名读不出来时靠真实探测定夺。
                if (!canUseLocalNetworkDirectly(next)) return "";
                return next;
            })();
            if (!local || triedRef.current.has(local)) return;
            triedRef.current.add(local);
            setPlayableSrc((prev) => (prev === local ? prev : local));
        };
        swap();
        return subscribeLoopbackReachability(() => swap());
    }, [activated, playableSrc]);

    // A dead blob: URL (revoked mid-session / failed hydration) leaves a plain <video> black
    // forever. Rebuild a fresh object URL from the stored blob and retry a few times. After the
    // retries are exhausted, surface a toast — silent play() rejection used to look like a dead
    // Play button when the stored bytes were a non-video (e.g. a VHS preview gif mislabeled mp4).
    /**
     * 读库里那条 blob 认容器，把 Chrome 那句含糊报错翻成人话。
     *
     * 截断的 MP4、GIF 预览、MPEG-TS 流、HEVC 编码的处置方式完全不同，一律回一句「请重新生成」
     * 是最差的建议 —— 上游任务其实已经成功、钱已经花了，多数情况只需要重新取一次成片。
     *
     * 🔴 两句分工：`describeVideoContainer` 说「哪儿不对」，`describeVideoSummary` 说「实际拿到了
     * 什么」（容器 / 视频编码 / 音轨 / profile / 大小）。只报一句 `MEDIA_ELEMENT_ERROR: Format
     * error` 谁也修不了；而 HEVC / AC-3 音轨这类问题重取一百次都是同一份字节，必须让用户看见
     * 真实编码，才知道要改的是「生成参数」而不是「再取一次」。
     * 读不到库就返回空串，退回原始 media error。
     */
    const describeStoredVideoProblem = async () => {
        /**
         * 🔴 本机网关地址（quota-flow `:17800` / ComfyUI / 本机 relay）**根本没有落库副本**：
         * `storageKey` 是空的，成片只躺在那个进程的磁盘上。直连失败就只有一个原因 ——
         * 网关没起来或文件已过期（用户 2026-11-25 第 04 条：既播不了也下载不了）。
         * 这种情况再去读库、再报 `Format error` 都是误导。
         */
        if (isLocalNetworkUrl(src)) {
            const host = (String(src).match(/^https?:\/\/([^/?#]+)/i) || [])[1] || "本机网关";
            if (!storageKey) {
                const candidates = ensurePortableCandidates();
                const triedPublic = candidates.length > 0 && candidates.every((candidate) => triedRef.current.has(candidate));
                return triedPublic
                    ? `这条成片只存在本机网关（${host}），直连和渠道公开地址都取不到 —— 先启动该网关再试；网关里的文件被清理了就只能重新生成`
                    : `这条成片只存在本机网关（${host}），没有存进画布 —— 先启动该网关再试；网关里的文件被清理了就只能重新生成`;
            }
        }
        /**
         * 🔴 没有本地副本时（生成取字节失败、只留远程 URL 的成片）别再 `return ""` ——
         * 这正是用户看到 `视频无法播放，具体原因见括号里的成片诊断 (code 4)` 却没有任何诊断的根源。
         * 用同源代理尝试取一次字节认容器：拿到 HTML/JSON 错误页、截断 MP4、HEVC 编码都能说清；
         * 连字节都取不到（401/403/404/CORS/超时）就把底层报错翻成人话。
         */
        const probeRemote = async (): Promise<string> => {
            // 优先原始 `src`：鉴权取片口已经被 playableSrc 改写成同源代理（相对路径），
            // 只有原始绝对 URL 才能命中 isAuthVideoContentUrl 并构造带 X-Nww-Job 的代理候选。
            const remote = String(src || playableSrc || "").trim();
            if (!/^https?:\/\//i.test(remote)) return "";
            // 鉴权取片口带 X-Nww-Job 走同源代理排最前，让服务端复用任务钉住的 Key；其余候选裸取。
            const authed = buildAuthVideoContentFetchTargets(remote, billingJobId);
            const plain = [...new Set([proxyMediaUrl(remote), forceProxyMediaUrl(remote), remote].filter(Boolean))]
                .filter((url) => !authed.some((item) => item.url === url))
                .map((url) => ({ url, headers: {} as Record<string, string> }));
            const targets = [...authed, ...plain];
            let lastError = "";
            let httpError = "";
            for (const target of targets) {
                const controller = new AbortController();
                const timer = window.setTimeout(() => controller.abort(), 12_000);
                try {
                    const response = await fetch(target.url, { signal: controller.signal, headers: target.headers });
                    if (!response.ok) {
                        lastError = `HTTP ${response.status}`;
                        if (!httpError) httpError = lastError;
                        continue;
                    }
                    const blob = await response.blob();
                    if (!blob.size) {
                        lastError = "返回 0 字节";
                        continue;
                    }
                    const info = await readVideoContainer(blob);
                    const problem = describeVideoContainer(info);
                    const summary = describeVideoSummary(info);
                    return problem
                        ? summary
                            ? `${problem}（实际拿到 ${summary}）`
                            : problem
                        : summary
                          ? `实际拿到 ${summary}，但浏览器仍无法解码播放`
                          : "";
                } catch (error) {
                    lastError =
                        error instanceof Error && error.name === "AbortError"
                            ? "读取超时"
                            : error instanceof Error
                              ? error.message
                              : String(error);
                } finally {
                    window.clearTimeout(timer);
                }
            }
            // 裸直连无 ACAO 的 `Failed to fetch` 会盖掉真正有信息量的 HTTP 401/403，
            // 优先报代理跳拿到的 HTTP 状态，用户才知道是鉴权而不是「网关没启动」。
            return explainRemoteVideoFetchError(httpError || lastError);
        };
        if (!storageKey) return probeRemote();
        try {
            const blob = await getMediaBlob(storageKey);
            if (!blob) return probeRemote();
            const info = await readVideoContainer(blob);
            const problem = describeVideoContainer(info);
            const summary = describeVideoSummary(info);
            if (problem) return summary ? `${problem}（实际拿到 ${summary}）` : problem;
            return summary ? `实际拿到 ${summary}` : "";
        } catch {
            return probeRemote();
        }
    };

    /**
     * 换到下一个公开地址候选（`portableMediaUrls` 推出的 Funnel 地址），没有可换的返回 false。
     *
     * 🔴 换电脑全靠这条路：节点 `metadata.content` 存的是 `127.0.0.1:17800`，而 `storageKey`
     * 指向的是**那台机器自己的本地库** —— 换一台电脑 / 清过缓存 / 无痕窗口里根本读不到 blob。
     * 旧写法在 `refreshMediaUrl` 返回空时就 `return` 了，`src` 一直不变，`onError` 再也不会
     * 触发，播放器永久停在错误态，公开地址一次都不会试（用户 2026-11-25 第 07 条：
     * 「能在别的电脑网络下载读取吗」）。
     */
    /**
     * 候选表按需补算。
     *
     * 🔴 首次渲染**不会**进上面那段「换视频才重算」的分支（`prevSource` 的初值就等于当前的
     * `src` / `storageKey`），所以 `portableRef` 一直是空的。换一台电脑打开存量画布时，
     * `tryPortableCandidate()` 会直接返回 false —— 公开地址一次都不会试，白修。另外配置里的
     * 渠道是异步加载的，挂载那一刻算出来的候选可能不全，回到「真要用的时候再算」最稳。
     */
    const ensurePortableCandidates = () => {
        if (!portableRef.current.length) {
            portableRef.current = portableMediaUrls(src, model);
        }
        return portableRef.current;
    };

    const tryPortableCandidate = () => {
        const candidates = ensurePortableCandidates();
        while (portableIndexRef.current < candidates.length) {
            const next = candidates[portableIndexRef.current];
            portableIndexRef.current += 1;
            if (!next || triedRef.current.has(next)) continue;
            triedRef.current.add(next);
            // 函数式更新：异步回调里闭包里的 `playableSrc` 是旧值，比较它会漏判。
            setPlayableSrc((prev) => (next === prev ? prev : next));
            return true;
        }
        return false;
    };

    const handleVideoError = () => {
        if (!playableSrc) return;
        if (storageKey && retriesRef.current < 2) {
            retriesRef.current += 1;
            void refreshMediaUrl(storageKey)
                .then((next) => {
                    if (next) {
                        setPlayableSrc((prev) => (next === prev ? prev : next));
                        return;
                    }
                    // 本地库没有这条 blob（换电脑 / 清过缓存）→ 别停在错上，继续试公开地址。
                    tryPortableCandidate();
                })
                // 读本地库直接抛（无权限 / 库不存在）同样别停在错上。
                .catch(() => tryPortableCandidate());
            return;
        }
        /**
         * 本机网关地址：同一份字节经渠道公开域名（Funnel）也能取到 —— 换一次公开地址再试。
         * 这条专治存量节点（`metadata.content` 已写死 `127.0.0.1:17800`），新成片不会再走到这里。
         */
        if (tryPortableCandidate()) return;
        void (async () => {
            const base = describeVideoMediaError(videoRef.current?.error);
            const reason = await describeStoredVideoProblem();
            const detail = [base, reason].filter(Boolean).join(" · ");
            message.error(detail ? `${t("canvas.video.playbackFailed")} (${detail})` : t("canvas.video.playbackFailed"));
        })();
    };

    const reportPlayFailure = (reason?: unknown) => {
        /**
         * 还有没试过的公开地址 → 先换源再试，别把「本机地址连不上」报给用户。
         *
         * 换电脑打开存量画布时，`127.0.0.1:17800` 的 `play()` 会以 `NotSupportedError` 立刻
         * 拒绝（同时 `<video>` 也会 `onError`）。两条路都会走到这里 / `handleVideoError`，
         * 谁先到谁换源；候选试完才弹错误提示。
         */
        if (tryPortableCandidate()) return;
        const mediaErr = videoRef.current?.error;
        const dom =
            reason && typeof reason === "object" && "name" in reason
                ? String((reason as { name?: string }).name || "")
                : "";
        void (async () => {
            const container = await describeStoredVideoProblem();
            const detail =
                describeVideoMediaError(mediaErr) ||
                (dom && dom !== "AbortError" ? dom : "") ||
                container;
            const combined = [detail, detail === container ? "" : container].filter(Boolean).join(" · ");
            message.error(combined ? `${t("canvas.video.playbackFailed")} (${combined})` : t("canvas.video.playbackFailed"));
        })();
    };

    const runPlay = (video: HTMLVideoElement) => {
        // Prefer fetching bytes once the user asked to play — avoid React toggling preload=
        // mid-flight, which can abort an in-progress play() and surface a false "损坏" toast.
        try {
            video.preload = "auto";
        } catch {
            // ignore
        }
        void video
            .play()
            .then(() => setPlaying(true))
            .catch((error: unknown) => {
                const name = error && typeof error === "object" && "name" in error ? String((error as { name?: string }).name) : "";
                // load()/src swaps abort the previous play() — ignore and let the next attempt win.
                if (name === "AbortError") return;
                // First-click play used to run from a post-render effect and lost the user gesture;
                // muted play is a last-resort unlock for that class of rejection, then unmute.
                const wasMuted = video.muted;
                video.muted = true;
                void video
                    .play()
                    .then(() => {
                        setPlaying(true);
                        video.muted = wasMuted;
                    })
                    .catch((retryError: unknown) => {
                        const retryName =
                            retryError && typeof retryError === "object" && "name" in retryError
                                ? String((retryError as { name?: string }).name)
                                : "";
                        video.muted = wasMuted;
                        if (retryName === "AbortError") return;
                        setPlaying(false);
                        reportPlayFailure(retryError);
                    });
            });
    };

    // After a blob-URL refresh, resume if the user still wants playback. Do NOT call video.load()
    // here — it aborts an in-flight play() from the click handler and looked like a corrupt file.
    useLayoutEffect(() => {
        const video = videoRef.current;
        if (!video || !playableSrc) return;
        const restored = restoredRef.current;
        if (restored) {
            restoredRef.current = null;
            if (restored.time > 0) pendingSeekRef.current = restored.time;
        }
        if (!wantPlayRef.current || !activated) return;
        runPlay(video);
        // playableSrc dep: after a blob-URL refresh, resume (or stay paused) per the same intent.
    }, [playableSrc]);

    const remember = () => {
        const video = videoRef.current;
        if (!video) return;
        // A restored seek that hasn't landed yet must not be overwritten with ~0 by a play event.
        const time = pendingSeekRef.current ?? video.currentTime;
        rememberVideoPlayback(memoryKey, { time });
    };

    const stopShell = (event: React.SyntheticEvent) => {
        event.stopPropagation();
    };

    const handlePlayClick = (event: React.MouseEvent) => {
        event.stopPropagation();
        event.preventDefault();
        wantPlayRef.current = true;
        setActivated(true);
        // <video> stays mounted (see below), so play() runs inside the click gesture — deferred
        // play() from a post-mount effect used to lose activation and look "unplayable".
        const video = videoRef.current;
        if (video) runPlay(video);
    };

    // Enter/leave fullscreen on the <video> element itself. Shared by the bottom-right button and
    // the right-click menu so both paths behave identically.
    const requestVideoFullscreen = () => {
        const video = videoRef.current;
        if (!video) return;
        if (document.fullscreenElement) {
            void document.exitFullscreen().catch(() => {});
            return;
        }
        const anyVideo = video as HTMLVideoElement & { webkitEnterFullscreen?: () => void };
        if (typeof video.requestFullscreen === "function") {
            void video.requestFullscreen().catch(() => {});
        } else if (typeof anyVideo.webkitEnterFullscreen === "function") {
            anyVideo.webkitEnterFullscreen();
        }
    };

    const handleFullscreen = (event: React.MouseEvent) => {
        event.stopPropagation();
        event.preventDefault();
        requestVideoFullscreen();
    };

    // "最大化显示": reveal controls (activated) then fullscreen the always-mounted <video>.
    // Activation alone never starts playback — playback stays tied to the play button / Space.
    const maximizeVideo = () => {
        setActivated(true);
        const video = videoRef.current;
        if (video) {
            requestVideoFullscreen();
            return;
        }
        pendingFullscreenRef.current = true;
    };

    // The download re-fetches the video (a remote source goes through the media proxy), which can
    // take a while — a second click must not start the whole transfer again.
    const downloadingRef = useRef(false);
    const handleDownload = async (event: React.MouseEvent) => {
        event.stopPropagation();
        event.preventDefault();
        if (downloadingRef.current) return;
        downloadingRef.current = true;
        // 🔴 先给反馈再干活：远程视频要经代理重下，慢的时候几十秒到两分钟，期间界面毫无反应
        // 就是用户眼里的「按钮点了没作用」（2026-11-26 报障）。同 key 复用一条 message 才能原地
        // 把文案从「正在读取文件」改成「正在读取 62%」，`message.loading()` 只能关掉再新开（会闪）。
        const progressKey = `canvas-video-download:${memoryKey}`;
        let lastTick = 0;
        const showProgress = (content: string, force = false) => {
            const now = Date.now();
            if (!force && now - lastTick < 250) return;
            lastTick = now;
            message.open({ key: progressKey, type: "loading", content, duration: 0 });
        };
        showProgress(t("common.downloadPreparing"), true);
        try {
            // Prefer the stored bytes: they are the ones on screen, need no network and cannot be
            // refused by CORS. Only re-fetch the source URL when the stored blob is gone.
            const effectiveKey = String(healedStorageKey || storageKey || "").trim();
            const stored = effectiveKey ? await getMediaBlob(effectiveKey).catch(() => null) : null;
            // 远程直链过期 / `blob:` 被回收时，`resolveBlobSource` 里还有一次「本地副本」兜底
            // （同一套顺序见 `lib/fs/save-blob.ts`），所以这里把 storageKey 一并带下去。
            /**
             * 走网络取字节时给百分比（本机直连 10 ms 读完，基本看不到；公网中继要几十秒，
             * 一个静止的「正在读取文件」和卡死没区别）。节流放在 showProgress 里。
             */
            const onProgress = (percent: number | null) => {
                showProgress(
                    percent == null ? t("common.downloadPreparing") : t("common.downloadProgress", { percent }),
                    percent === 100,
                );
            };
            /**
             * 播放器里可能还握着一个活的 `blob:`（本地库读回 / 生成刚落盘），而 `playableSrc`
             * 状态已经被切回远程 URL。下载优先吃这条活 blob，避免再去撞 CORS。
             */
            const liveSrc = String(videoRef.current?.currentSrc || videoRef.current?.src || "").trim();
            const sourceCandidates = [...new Set([
                liveSrc.startsWith("blob:") ? liveSrc : "",
                playableSrc,
                src,
            ].filter(Boolean))];
            const remoteFallback = sourceCandidates.find((item) => /^https?:\/\//i.test(item) && !item.startsWith("data:")) || "";
            let blob = stored && stored.size > 0 ? stored : null;
            let lastError: unknown;
            if (!blob) {
                for (const candidate of sourceCandidates) {
                    try {
                        blob = await resolveBlobSource(candidate, { storageKey: effectiveKey, model, onProgress });
                        if (blob?.size) break;
                    } catch (error) {
                        lastError = error;
                    }
                }
            }
            if (!blob?.size) {
                // fetch 全灭但直链还在：用浏览器打开/另存为，别只丢一句 CORS 报错。
                const extension = videoExtension(mimeType);
                const fileName = `canvas-video.${extension}`;
                if (remoteFallback && triggerRemoteUrlDownload(remoteFallback, fileName)) {
                    message.warning(t("common.downloadOpenedRemoteLink"));
                    return;
                }
                throw lastError instanceof Error ? lastError : new Error("no media bytes");
            }
            // Name the file after the real container. Calling WebM bytes ".mp4" is not cosmetic:
            // save-blob re-types the blob to match the extension, so the file would not play.
            // The blob's own type is frequently the generic "application/octet-stream" (ComfyUI
            // /view and several proxies reply that way), so fall back to the recorded mimeType.
            const fromBlob = videoExtension(blob.type);
            const extension = fromBlob !== "mp4" ? fromBlob : videoExtension(mimeType);
            const result = await saveBlobAs(blob, `canvas-video.${extension}`, { fallbackRemoteUrl: remoteFallback });
            if (result.method === "draft") {
                message.success(t("canvas.draft.savedToFolder", { name: result.fileName, folder: result.folderName || "" }));
            } else if (result.method === "link") {
                message.warning(t("common.downloadOpenedRemoteLink"));
            }
        } catch (error) {
            // Swallowing this is what made the button look dead: a CORS-blocked remote video, a
            // dead blob URL or a lost permission all failed silently.
            message.error(`${t("common.downloadFailed")}: ${error instanceof Error ? error.message : String(error)}`);
        } finally {
            message.destroy(progressKey);
            downloadingRef.current = false;
        }
    };

    // Toggle play/pause. Only registered once the video is activated; Space switches playback
    // while the native controls handle their own click-to-toggle via the play button.
    const togglePlayback = () => {
        const video = videoRef.current;
        if (!video) return;
        if (video.paused) {
            wantPlayRef.current = true;
            setActivated(true);
            runPlay(video);
        } else {
            wantPlayRef.current = false;
            video.pause();
            setPlaying(false);
        }
    };

    // ---- Inline scrubber -------------------------------------------------
    // Prefer the element's own duration so the track stays correct, falling back to the value the
    // last metadata event reported (some containers only expose a finite duration after a decode).
    const readDuration = () => {
        const raw = videoRef.current?.duration;
        if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) return raw;
        return duration;
    };

    const seekToClientX = (clientX: number) => {
        const track = scrubTrackRef.current;
        const video = videoRef.current;
        if (!track || !video) return;
        const total = readDuration();
        const rect = track.getBoundingClientRect();
        if (!(total > 0) || rect.width <= 0) return;
        const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
        const target = ratio * total;
        // An explicit drag supersedes a not-yet-applied "restore last position" seek.
        pendingSeekRef.current = null;
        if (Math.abs(video.currentTime - target) < 0.02) return;
        video.currentTime = target;
        setCurrentTime(target);
    };

    const handleScrubStart = (event: React.PointerEvent<HTMLDivElement>) => {
        // Keep the pointerdown off the node shell: otherwise dragging the handle would drag the
        // whole node across the canvas instead of scrubbing.
        event.stopPropagation();
        event.preventDefault();
        scrubbingRef.current = true;
        try {
            event.currentTarget.setPointerCapture(event.pointerId);
        } catch {
            // Capture is best-effort; the move handler still works while the pointer stays inside.
        }
        seekToClientX(event.clientX);
    };

    const handleScrubMove = (event: React.PointerEvent<HTMLDivElement>) => {
        if (!scrubbingRef.current) return;
        event.stopPropagation();
        seekToClientX(event.clientX);
    };

    const handleScrubEnd = (event: React.PointerEvent<HTMLDivElement>) => {
        if (!scrubbingRef.current) return;
        event.stopPropagation();
        scrubbingRef.current = false;
        try {
            if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
        } catch {
            // Already released (pointercancel / lost capture) — nothing to undo.
        }
        remember();
    };

    // Arrow keys nudge playback once the track has focus, bounded so it can never leave the clip.
    const handleScrubKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
        const video = videoRef.current;
        if (!video) return;
        const total = readDuration();
        if (!(total > 0)) return;
        const step = event.key === "ArrowLeft" ? -5 : event.key === "ArrowRight" ? 5 : 0;
        if (!step) return;
        event.preventDefault();
        event.stopPropagation();
        const target = Math.min(total, Math.max(0, video.currentTime + step));
        video.currentTime = target;
        setCurrentTime(target);
        remember();
    };

    const scrubPercent = duration > 0 ? Math.min(100, Math.max(0, (currentTime / duration) * 100)) : 0;

    // Register the entry exposed to the canvas: `toggle` powers the global Space shortcut (only
    // once activated, so an un-started video leaves Space to the canvas pan) and `maximize` backs
    // the right-click "最大化显示" entry for this node. Keyed by memoryKey (the node id for
    // node-level videos, `nodeId:imageId` for batch images) so the handlers can resolve it by id.
    useEffect(() => {
        return registerCanvasMedia(memoryKey, {
            kind: "video",
            ...(activated ? { toggle: togglePlayback } : {}),
            maximize: maximizeVideo,
        });
        // togglePlayback/maximizeVideo close over the videoRef + state setters, all stable across renders.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [activated, memoryKey]);

    // Honour a maximize requested while the player was still on its poster. A layout effect (not a
    // passive one) so the fullscreen request stays inside the click's transient user-activation
    // window; the <video> is committed by the time we run, so videoRef is already populated.
    useLayoutEffect(() => {
        if (!activated || !pendingFullscreenRef.current) return;
        pendingFullscreenRef.current = false;
        requestVideoFullscreen();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [activated]);

    return (
        <div
            className="relative h-full w-full overflow-hidden"
            onMouseDown={(event) => {
                // 只在点击自定义叠加按钮（下载/最大化显示，已用 stopShell 单独处理）时阻止冒泡；
                // 点住视频画面空白处要允许事件冒泡到节点容器，才能正常拖动节点。
                if (event.target instanceof Element && event.target.closest("[data-video-action]")) {
                    event.stopPropagation();
                }
            }}
            onPointerDown={(event) => {
                if (event.target instanceof Element && event.target.closest("[data-video-action]")) {
                    event.stopPropagation();
                }
            }}
        >
            {/* Keep <video> mounted so the first Play click can call play() inside the user gesture. */}
            <video
                ref={videoRef}
                src={playableSrc || undefined}
                poster={posterSrc || undefined}
                className={`h-full w-full rounded-[18px] bg-black object-contain ${activated ? "" : "opacity-0"}`}
                playsInline
                preload="metadata"
                data-canvas-no-zoom
                onLoadedMetadata={() => {
                    // 元数据回来了但字节还要慢慢爬 → 说明这条走的是公网中继（本机直连不会慢）。
                    // 只提示一次，且只在真的被降级时提示，见 `takeRelayHintSlot`。
                    if (isLocalGatewayPublicUrl(playableSrc) && localNetworkIsRelayed() && takeRelayHintSlot()) {
                        message.info({ content: t("canvas.relaySlowHint"), duration: 12 });
                    }
                    const video = videoRef.current;
                    if (!video) return;
                    const known = typeof video.duration === "number" && Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
                    setDuration(known);
                    if (pendingSeekRef.current != null) {
                        const target = pendingSeekRef.current;
                        pendingSeekRef.current = null;
                        const total = known > 0 ? known : target;
                        video.currentTime = Math.min(target, Math.max(0, total - 0.05));
                    }
                    setCurrentTime(video.currentTime);
                }}
                onDurationChange={() => {
                    const raw = videoRef.current?.duration;
                    setDuration(typeof raw === "number" && Number.isFinite(raw) && raw > 0 ? raw : 0);
                }}
                onTimeUpdate={() => {
                    remember();
                    const video = videoRef.current;
                    // A drag owns the position while the pointer is down, and stepping the handle
                    // only at 0.1s granularity keeps the node from re-rendering on every tick.
                    if (!video || scrubbingRef.current) return;
                    setCurrentTime((previous) => (Math.abs(previous - video.currentTime) >= 0.1 ? video.currentTime : previous));
                }}
                onError={handleVideoError}
                onPlay={() => {
                    wantPlayRef.current = true;
                    setPlaying(true);
                    remember();
                }}
                onPause={() => {
                    // 缩放/平移手势期临时暂停视频解码降档（data-canvas-gesture-paused），
                    // 手势结束立即恢复播放 —— 不要当成用户主动暂停，避免翻转 wantPlayRef / playing 状态。
                    if (videoRef.current?.dataset.canvasGesturePaused === "1") return;
                    wantPlayRef.current = false;
                    setPlaying(false);
                    remember();
                }}
                onEnded={() => {
                    setPlaying(false);
                    rememberVideoPlayback(memoryKey, { time: 0 });
                    // Park the handle at the end; the remembered position is still 0 so the next
                    // activation replays from the start.
                    setCurrentTime(readDuration());
                }}
            />
            {!activated ? (
                posterSrc ? (
                    <img src={posterSrc} alt="" decoding="async" draggable={false} className="pointer-events-none absolute inset-0 h-full w-full rounded-[18px] bg-black object-contain" />
                ) : (
                    <div className="absolute inset-0 rounded-[18px] bg-black" aria-hidden />
                )
            ) : null}
            {!activated ? (
                <button
                    type="button"
                    className="absolute left-1/2 top-1/2 z-20 grid size-14 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full border border-white/25 bg-black/55 text-white shadow-[0_10px_28px_rgba(0,0,0,.35)] backdrop-blur-md transition hover:scale-[1.04] hover:bg-black/65"
                    title={t("canvas.controls.play")}
                    aria-label={t("canvas.controls.play")}
                    onMouseDown={stopShell}
                    onPointerDown={stopShell}
                    onClick={handlePlayClick}
                >
                    <Play className="size-6 translate-x-[1px] fill-current" />
                </button>
            ) : null}
            {activated ? (
                <button
                    type="button"
                    data-video-action
                    className={`absolute left-1/2 top-1/2 z-30 grid size-14 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full border text-white transition hover:scale-[1.04] ${
                        playing
                            ? "border-white/10 bg-black/20 opacity-20 shadow-none backdrop-blur-0 hover:border-white/25 hover:bg-black/55 hover:opacity-90 hover:shadow-[0_10px_28px_rgba(0,0,0,.35)] hover:backdrop-blur-md"
                            : "border-white/25 bg-black/55 opacity-100 shadow-[0_10px_28px_rgba(0,0,0,.35)] backdrop-blur-md hover:bg-black/65"
                    }`}
                    title={playing ? t("canvas.controls.pause") : t("canvas.controls.play")}
                    aria-label={playing ? t("canvas.controls.pause") : t("canvas.controls.play")}
                    onMouseDown={stopShell}
                    onPointerDown={stopShell}
                    onClick={(event) => {
                        event.stopPropagation();
                        togglePlayback();
                    }}
                >
                    {playing ? <Pause className="size-6 fill-current" /> : <Play className="size-6 translate-x-[1px] fill-current" />}
                </button>
            ) : null}
            {/* 非最大化状态下也能拖动选择播放位置：滑条排在最下方（按钮行之下），靠 data-video-action 阻止节点拖动 */}
            {activated ? (
                <div
                    data-video-action
                    className="absolute inset-x-3 bottom-2 z-30 flex items-center gap-2 rounded-full border border-white/15 bg-black/50 px-3 py-1.5 backdrop-blur-md"
                    onMouseDown={stopShell}
                    onPointerDown={stopShell}
                    onClick={stopShell}
                >
                    <div
                        ref={scrubTrackRef}
                        role="slider"
                        tabIndex={0}
                        aria-label={t("canvas.controls.seek")}
                        aria-valuemin={0}
                        aria-valuemax={Math.round(duration)}
                        aria-valuenow={Math.round(currentTime)}
                        title={t("canvas.controls.seek")}
                        className={`group relative h-4 flex-1 touch-none select-none ${duration > 0 ? "cursor-pointer" : "cursor-default"}`}
                        onPointerDown={handleScrubStart}
                        onPointerMove={handleScrubMove}
                        onPointerUp={handleScrubEnd}
                        onPointerCancel={handleScrubEnd}
                        onKeyDown={handleScrubKeyDown}
                    >
                        <div className="pointer-events-none absolute inset-x-0 top-1/2 h-1 -translate-y-1/2 overflow-hidden rounded-full bg-white/30">
                            <div className="h-full rounded-full bg-white" style={{ width: `${scrubPercent}%` }} />
                        </div>
                        {duration > 0 ? (
                            <div
                                className="pointer-events-none absolute top-1/2 size-3 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white shadow-[0_2px_6px_rgba(0,0,0,.45)] transition-transform group-hover:scale-110"
                                style={{ left: `${scrubPercent}%` }}
                            />
                        ) : null}
                    </div>
                    <span className="shrink-0 text-[10px] font-medium leading-none tabular-nums text-white/90">
                        {formatClock(currentTime)} / {formatClock(duration)}
                    </span>
                </div>
            ) : null}
            {activated ? (
                <div
                    data-video-action
                    className="absolute bottom-11 right-2 z-30 flex items-center gap-1.5"
                    onMouseDown={stopShell}
                    onPointerDown={stopShell}
                    onClick={stopShell}
                >
                    <button
                        type="button"
                        className="grid size-8 place-items-center rounded-full border border-white/25 bg-black/55 text-white shadow-[0_6px_18px_rgba(0,0,0,.35)] backdrop-blur-md transition hover:scale-[1.05] hover:bg-black/65"
                        title={t("common.download")}
                        aria-label={t("common.download")}
                        onClick={handleDownload}
                    >
                        <Download className="size-4" />
                    </button>
                    <button
                        type="button"
                        className="grid size-8 place-items-center rounded-full border border-white/25 bg-black/55 text-white shadow-[0_6px_18px_rgba(0,0,0,.35)] backdrop-blur-md transition hover:scale-[1.05] hover:bg-black/65"
                        title={t("canvas.controls.maximize")}
                        aria-label={t("canvas.controls.maximize")}
                        onClick={handleFullscreen}
                    >
                        <Maximize2 className="size-4" />
                    </button>
                </div>
            ) : null}
        </div>
    );
}, videoPlayerPropsEqual);

function VideoNodeContent({ node, theme, onDeleteBatchImage, onTranscodeVideoNode, generationActive = false, onCancelGeneration, onRefetchVideoTask }: NodeContentRendererProps) {
    const { t } = useTranslation();
    const content = String(node.metadata?.content || "").trim();
    const storageKey = String(node.metadata?.storageKey || "").trim();
    const transcode = node.metadata?.transcodeNeeded;
    const [transcoding, setTranscoding] = useState(false);
    // generationActive 时 NodeContent 会跳过 LoadingContent。空视频节点还没写入 images[] 时会落到这里，必须自己挂读秒。
    const restoring = Boolean(node.metadata?.mediaRestoring) && !generationActive && node.metadata?.status !== "loading";
    const isGenerating = Boolean(generationActive) || node.metadata?.status === "loading";
    /**
     * 「这条浏览器解不开」的浮层（2026-12-06）。
     *
     * 🔴 以前这条视频会在入库时被直接拒掉，用户拖进来什么都没发生 —— 素材和文件名一起没了。
     *    现在字节照常存下、节点照常建，这里负责说清「为什么播不了 + 怎么救我」。
     *    转码必须在**本机服务**做（Chrome 没有 HEVC 解码器），所以按钮点下去服务不在线时
     *    要明确报「去双击 start-transcode.bat」，不能静默失败。
     */
    const transcodeBanner = transcode ? (
        <div className="absolute inset-x-0 bottom-0 z-30 flex flex-col gap-1.5 border-t px-2.5 py-2 backdrop-blur-md" style={{ background: withAlpha(theme.toolbar.panel, 0.92), borderColor: theme.toolbar.border, color: theme.node.text }}>
            <span className="text-[13px] leading-snug opacity-85">{transcode.reason}</span>
            <button
                type="button"
                disabled={transcoding || !onTranscodeVideoNode}
                className="inline-flex w-fit items-center gap-1.5 rounded-full px-2.5 py-1 text-[13px] font-medium transition disabled:opacity-45"
                style={{ background: theme.node.text, color: theme.node.fill }}
                title="用本机 ffmpeg 转成 H.264 MP4（需在本机启动转码服务）"
                onMouseDown={(event) => event.stopPropagation()}
                onPointerDown={(event) => event.stopPropagation()}
                onClick={(event) => {
                    event.stopPropagation();
                    if (!onTranscodeVideoNode || transcoding) return;
                    setTranscoding(true);
                    void Promise.resolve(onTranscodeVideoNode(node)).finally(() => setTranscoding(false));
                }}
            >
                <RefreshCw className={`size-3.5 shrink-0 ${transcoding ? "animate-spin" : ""}`} />
                <span>{transcoding ? "转码中…" : "转码成 H.264"}</span>
            </button>
        </div>
    ) : null;
    // 🔴 刷新后 content 被 scrub 成空，但 storageKey 还在。以前这里直接画「空视频」，
    // 播放器根本挂不上，也就无法从 IndexedDB 自愈 —— 用户看到的就是「导入视频刷新丢失」。
    if (!content && !storageKey) {
        if (isGenerating || restoring) {
            return (
                <LoadingContent
                    theme={theme}
                    nodeId={node.id}
                    metadata={node.metadata}
                    onCancel={onCancelGeneration ? () => onCancelGeneration(node.id) : undefined}
                    onRefetchVideoTask={onRefetchVideoTask && node.metadata?.videoTask?.id ? () => void onRefetchVideoTask(node) : undefined}
                />
            );
        }
        // 取消取回或旧逻辑把节点打成 idle 后，只要上游任务号还在，就不能只剩「空视频节点」。
        if (node.metadata?.videoTask?.id && onRefetchVideoTask) {
            return (
                <div className="flex h-full w-full flex-col items-center justify-center gap-3 px-4 text-center">
                    <span className="max-w-full text-xs leading-5" style={{ color: theme.node.text }}>
                        {node.metadata?.errorDetails || t("canvas.videoTaskRecover.paused")}
                    </span>
                    <button
                        type="button"
                        className="pointer-events-auto inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-3 text-xs font-medium transition hover:scale-[1.02]"
                        style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }}
                        onClick={(event) => {
                            event.stopPropagation();
                            void onRefetchVideoTask(node);
                        }}
                        onMouseDown={(event) => event.stopPropagation()}
                        onPointerDown={(event) => event.stopPropagation()}
                        title={t("canvas.videoTaskRecover.actionHint")}
                    >
                        <Download className="size-3.5" />
                        {t("canvas.videoTaskRecover.action")}
                    </button>
                </div>
            );
        }
        return (
            <div className="flex h-full w-full flex-col items-center justify-center gap-3" style={{ color: theme.node.placeholder }}>
                <Video className="size-7 opacity-35" />
                <span className="text-sm">{t("canvas.node.emptyVideo")}</span>
            </div>
        );
    }
    return (
        <div className="relative h-full w-full overflow-hidden rounded-[inherit]">
            <CanvasLazyMedia>
                <CanvasNodeVideoPlayer src={content} posterSrc={node.metadata?.thumbnailContent} storageKey={storageKey || undefined} mimeType={node.metadata?.mimeType} model={node.metadata?.model} memoryKey={node.id} billingJobId={node.metadata?.videoTask?.billingJobId} />
            </CanvasLazyMedia>
            {transcodeBanner}
            <button
                type="button"
                className="absolute right-2.5 top-2.5 z-30 grid size-8 place-items-center rounded-full border shadow-[0_6px_18px_rgba(28,25,23,.16)] backdrop-blur-md transition hover:scale-[1.02]"
                style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }}
                title={t("common.delete")}
                aria-label={t("common.delete")}
                onClick={(event) => {
                    event.stopPropagation();
                    onDeleteBatchImage?.(node.metadata?.primaryImageId || node.metadata?.images?.[0]?.id || "__primary__");
                }}
            >
                <Trash2 className="size-3.5" />
            </button>
        </div>
    );
}

function CanvasNodeAudioPlayer({
    src,
    storageKey,
    registerKey,
    compact = false,
    label,
}: {
    src: string;
    storageKey?: string;
    registerKey: string;
    compact?: boolean;
    label?: string;
}) {
    const audioRef = useRef<HTMLAudioElement>(null);
    const [playableSrc, setPlayableSrc] = useState(src);

    useEffect(() => {
        return registerCanvasMedia(registerKey, {
            kind: "audio",
            toggle: () => {
                const audio = audioRef.current;
                if (!audio) return;
                if (audio.paused) void audio.play();
                else audio.pause();
            },
        });
    }, [registerKey]);

    useEffect(() => {
        if (src) {
            setPlayableSrc(src);
            return;
        }
        const key = String(storageKey || "").trim();
        if (!key) {
            setPlayableSrc("");
            return;
        }
        let cancelled = false;
        void resolveMediaUrl(key)
            .then((url) => {
                if (!cancelled && url) setPlayableSrc(url);
            })
            .catch(() => undefined);
        return () => {
            cancelled = true;
        };
    }, [src, storageKey]);

    if (!playableSrc) {
        return (
            <div className={`flex h-full w-full flex-col items-center justify-center gap-2 opacity-60 ${compact ? "px-3" : ""}`}>
                <Music2 className={compact ? "size-5" : "size-7"} />
            </div>
        );
    }

    return (
        <div
            className={`flex h-full w-full flex-col justify-center ${compact ? "gap-2 px-3" : "gap-3 px-4"}`}
            // 拦掉浏览器原生音频菜单，让事件冒泡到节点右键（复制 / 删除）。
            onContextMenu={(event) => event.preventDefault()}
        >
            {label ? (
                <div className="flex min-w-0 items-center gap-2 text-sm opacity-70">
                    <Music2 className="size-4 shrink-0" />
                    <span className="truncate">{label}</span>
                </div>
            ) : null}
            <audio ref={audioRef} src={playableSrc} controls className="w-full" data-canvas-no-zoom />
        </div>
    );
}

function AudioNodeContent({ node, theme, generationActive = false, onCancelGeneration }: NodeContentRendererProps) {
    const { t } = useTranslation();
    const content = String(node.metadata?.content || "").trim();
    const storageKey = String(node.metadata?.storageKey || "").trim();
    // NodeContent 在 generationActive 时会跳过 LoadingContent 进本组件，必须自己挂读秒（与视频左上角同口径）。
    const restoring = Boolean(node.metadata?.mediaRestoring) && !generationActive && node.metadata?.status !== "loading";
    const isGenerating = generationActive || node.metadata?.status === "loading";
    const canCancel = Boolean(onCancelGeneration) && isGenerating && !restoring;
    const elapsed = useElapsedSeconds(
        isGenerating && !restoring,
        generationElapsedKey(node.id, "media", node.metadata?.generationStartedAt),
        node.metadata?.generationStartedAt,
    );

    const elapsedBadge =
        isGenerating || restoring ? (
            <div
                className="pointer-events-none absolute left-2.5 top-2.5 z-[55] flex max-w-[calc(100%-1.25rem)] items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-semibold shadow-[0_6px_18px_rgba(28,25,23,.16)] backdrop-blur-md"
                style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }}
                title={restoring ? t("canvas.mediaRecover.restoringHint") : `${t("canvas.node.generating")} ${formatDuration(elapsed * 1000)}`}
            >
                <span className="min-w-0 truncate">{restoring ? t("canvas.mediaRecover.restoring") : t("canvas.node.generating")}</span>
                {restoring ? null : <span className="shrink-0 tabular-nums font-semibold opacity-90">{formatDuration(elapsed * 1000)}</span>}
            </div>
        ) : null;

    const cancelButton = canCancel ? (
        <div className="absolute bottom-2.5 left-1/2 z-[55] flex -translate-x-1/2 items-center gap-2">
            <button
                type="button"
                className="pointer-events-auto flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-3 text-xs font-semibold shadow-[0_6px_18px_rgba(28,25,23,.16)] backdrop-blur-md transition hover:scale-[1.02]"
                style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }}
                onClick={(event) => {
                    event.stopPropagation();
                    onCancelGeneration?.(node.id);
                }}
                onMouseDown={(event) => event.stopPropagation()}
                onPointerDown={(event) => event.stopPropagation()}
            >
                <Square className="size-3 fill-current" />
                {t("canvas.node.cancel")}
            </button>
        </div>
    ) : null;

    if (!content && !storageKey) {
        if (isGenerating || restoring) {
            return (
                <div className="relative flex h-full w-full flex-col items-center justify-center gap-3" style={{ color: theme.node.activeStroke }}>
                    {elapsedBadge}
                    <div className="size-10 animate-spin rounded-full border-2" style={{ borderColor: theme.node.stroke, borderTopColor: theme.node.activeStroke }} />
                    {cancelButton}
                </div>
            );
        }
        return (
            <div className="flex h-full w-full flex-col items-center justify-center gap-2" style={{ color: theme.node.placeholder }}>
                <Music2 className="size-7 opacity-35" />
                <span className="text-sm">{t("canvas.node.emptyAudio")}</span>
            </div>
        );
    }
    return (
        <div className="relative flex h-full w-full flex-col justify-center" style={{ background: theme.node.fill, color: theme.node.text }}>
            {elapsedBadge}
            <CanvasNodeAudioPlayer src={content} storageKey={storageKey || undefined} registerKey={node.id} label={t("canvas.node.audio")} />
            {cancelButton}
        </div>
    );
}

function ImageContent({
    node,
    batchExpanded,
    onToggleBatch,
    onSetBatchPrimary,
    onDuplicateBatchImage,
    onRetryBatchImage,
    onDeleteBatchImage,
    onViewBatchImage,
    onCancelGeneration,
    generationActive = false,
    onRefetchVideoTask,
}: {
    node: CanvasNodeData;
    batchExpanded: boolean;
    onToggleBatch?: () => void;
    onSetBatchPrimary?: (imageId: string) => void;
    onDuplicateBatchImage?: (imageId: string) => void;
    onRetryBatchImage?: (imageId: string) => void;
    onDeleteBatchImage?: (imageId: string | string[]) => void;
    onViewBatchImage?: (imageId: string) => void;
    onCancelGeneration?: (nodeId: string) => void;
    generationActive?: boolean;
    onRefetchVideoTask?: (node: CanvasNodeData) => void | Promise<void>;
}) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const { t } = useTranslation();
    const isVideo = node.type === CanvasNodeType.Video;
    const isAudio = node.type === CanvasNodeType.Audio;
    const images = node.metadata?.images || [];
    const batchCount = images.length;
    const isBatchRoot = batchCount > 1;
    // 折叠约定：当前主图在最外面。primaryImageId 优先；缺失时回退**末尾**（最近执行），绝不能 images[0]（最旧）。
    const primaryImageId =
        (node.metadata?.primaryImageId && images.some((image) => image.id === node.metadata?.primaryImageId)
            ? node.metadata.primaryImageId
            : undefined) || images[images.length - 1]?.id;
    const primaryImage = images.find((image) => image.id === primaryImageId);
    // 已有主图槽时只用槽内媒体，禁止回落到 node.metadata.content / storageKey
    // （同窗重生时主槽是空的 loading 格，回落会把上一段成片当成「正在生成的结果」）。
    const primaryContent = primaryImage ? primaryImage.content || "" : node.metadata?.content || "";
    const primaryThumb = primaryImage ? primaryImage.thumbnailContent || "" : node.metadata?.thumbnailContent || "";
    // After refresh, full blob may fail to hydrate while thumb still resolves — prefer any visible source.
    const displaySrc = primaryContent || primaryThumb || (!primaryImage ? node.metadata?.content || node.metadata?.thumbnailContent || "" : "");
    const primaryStorageKey = primaryImage ? primaryImage.storageKey || "" : node.metadata?.storageKey || "";
    const primaryThumbKey = primaryImage ? primaryImage.thumbnailStorageKey || "" : node.metadata?.thumbnailStorageKey || "";
    // 有本地 key 也要挂载播放器/图片：刷新后 content 常被 scrub 成空，靠组件内 resolve 自愈。
    const canMountMedia = Boolean(displaySrc || primaryStorageKey || primaryThumbKey);
    const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
    // 🔴 `loading` 在本项目有两种含义：真在跑生成任务 / 刷新后从本地库读字节。
    // 历史版本（`images[]`）里单张死 blob 也会被标成 loading —— 那种带 `mediaRestoring`，
    // 不能算「生成中」，否则主图好好的老节点会一直显示「生成中 N 秒」（2026-11-19 二次反馈）。
    const nodeLoading = node.metadata?.status === "loading";
    const imagesGenerating = images.some((image) => image.status === "loading" && !image.mediaRestoring);
    // generationActive = 底部提示栏同一信号；metadata 偶发未及时标 loading 时画面上也不能丢读秒/取消。
    const isGenerating = nodeLoading || imagesGenerating || Boolean(generationActive);
    // 刷新后「从本地库读字节」复用 loading 状态，但不是生成任务：不显示秒数、不给取消按钮。
    // 🔴 最后一道保险：**画面已经出来了就不再算恢复中**。状态机的收口在
    // `clearRestoringMedia / settleRestoringMedia`，但任何一个环节漏清（尤其是多版本视频节点），
    // 用户看到的就是「视频都能放了，顶上还一直写着正在读取本地文件」（2026-11-20 / 2026-12-08 反馈）。
    //
    // 🔴 绝不能把「有 storageKey、content 还空」单独当成恢复中：打开草稿时 content 常被 scrub，
    // 播放器已经靠 storageKey 自愈播起来了，但 metadata.content 还没写回 —— 旧逻辑会永久挂
    // 「正在读取本地文件」。只认显式的 `mediaRestoring`（以及带该标记的历史版本槽）。
    const hasVisibleMedia = Boolean(displaySrc);
    // 真有「非恢复」的 loading 槽 = 付费生成在跑：优先读秒，别被节点上残留的 mediaRestoring 盖成「正在读取」。
    const restoring =
        !imagesGenerating &&
        !hasVisibleMedia &&
        (Boolean(node.metadata?.mediaRestoring) ||
            Boolean(primaryImage?.mediaRestoring) ||
            images.some((image) => Boolean(image.mediaRestoring) && image.status === "loading" && !image.content && !image.thumbnailContent));
    const canCancel = Boolean(onCancelGeneration) && isGenerating && !restoring;
    const queueLabel = useNativeVideoQueueLabel(node.id, node.metadata);
    // 读秒 key 必须和提示栏 / ImageSlotStatus 分开；并带上 generationStartedAt，每次点生成从 0 计。
    const elapsed = useElapsedSeconds(
        isGenerating && !restoring,
        generationElapsedKey(node.id, "media", node.metadata?.generationStartedAt),
        node.metadata?.generationStartedAt,
    );
    // 生成中 ≥30s / 错误态 / 已落盘的上游 task → 都亮「重新取回成片」。
    // ⚠️ 有 images[] 的视频走本组件，不会进 ErrorContent；续查按钮必须在这里出现，否则用户只看见「重试」。
    // 🔴 刷新后常被 markRestoringMedia 盖成 mediaRestoring：有 task 时仍要亮按钮，不能被 !restoring 吃掉。
    // 点下去若无 task 会 toast 说明，不至于误扣费。
    const rateLimitedError = isRateLimitErrorDetail(node.metadata?.errorDetails) || isRateLimitErrorDetail(primaryImage?.errorDetails);
    const failedSlot = node.metadata?.status === "error" || primaryImage?.status === "error" || rateLimitedError;
    const hasPersistedMediaTask = Boolean(node.metadata?.videoTask?.id || node.metadata?.imageTask?.id);
    const canRefetchVideo =
        (isVideo || (!isVideo && !isAudio)) &&
        Boolean(onRefetchVideoTask) &&
        (hasPersistedMediaTask || failedSlot || (isGenerating && !restoring && elapsed >= 30));

    useEffect(() => {
        if (!batchExpanded) setSelectedIds(new Set());
    }, [batchExpanded]);

    const toggleSelected = (imageId: string) => {
        setSelectedIds((current) => {
            const next = new Set(current);
            if (next.has(imageId)) next.delete(imageId);
            else next.add(imageId);
            return next;
        });
    };

    const deleteSelected = () => {
        if (!selectedIds.size) return;
        onDeleteBatchImage?.([...selectedIds]);
        setSelectedIds(new Set());
    };

    return (
        <BatchFrame batchCount={batchCount} batchExpanded={batchExpanded}>
            {batchExpanded
                ? images
                      .filter((image) => image.id !== primaryImageId)
                      .map((image, index) => (
                          <ExpandedImageCard
                              key={image.id}
                              node={node}
                              image={image}
                              index={index}
                              isVideo={isVideo}
                              isAudio={isAudio}
                              selected={selectedIds.has(image.id)}
                              onToggleSelect={() => toggleSelected(image.id)}
                              onView={() => onViewBatchImage?.(image.id)}
                              onSetPrimary={() => onSetBatchPrimary?.(image.id)}
                              onDuplicate={() => onDuplicateBatchImage?.(image.id)}
                              onRetry={() => onRetryBatchImage?.(image.id)}
                              onDelete={() => onDeleteBatchImage?.(image.id)}
                              onCancel={onCancelGeneration ? () => onCancelGeneration(node.id) : undefined}
                              onRefetchVideoTask={onRefetchVideoTask ? () => void onRefetchVideoTask(node) : undefined}
                          />
                      ))
                : null}
            <div className="relative h-full w-full overflow-hidden rounded-3xl">
                {/* 读秒靠左上。文案可截断，秒数 shrink-0 必须可见（竖图窄节点上旧 truncate 会把「生成中 5秒」裁成「生...」）。 */}
                {isGenerating || restoring ? (
                    <div
                        className="pointer-events-none absolute left-2.5 top-2.5 z-[55] flex max-w-[calc(100%-1.25rem)] items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-semibold shadow-[0_6px_18px_rgba(28,25,23,.16)] backdrop-blur-md"
                        style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }}
                        title={restoring ? t("canvas.mediaRecover.restoringHint") : `${queueLabel || t("canvas.node.generating")} ${formatDuration(elapsed * 1000)}`}
                    >
                        <span className="min-w-0 truncate">{restoring ? t("canvas.mediaRecover.restoring") : queueLabel || t("canvas.node.generating")}</span>
                        {restoring ? null : <span className="shrink-0 tabular-nums font-semibold opacity-90">{formatDuration(elapsed * 1000)}</span>}
                    </div>
                ) : null}
                {canMountMedia && (canCancel || canRefetchVideo) ? (
                    <div
                        className={`absolute left-1/2 z-[55] flex -translate-x-1/2 items-center gap-2 ${isVideo ? "bottom-14" : "bottom-2.5"}`}
                    >
                        {canRefetchVideo ? (
                            <button
                                type="button"
                                className="pointer-events-auto flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-3 text-xs font-semibold shadow-[0_6px_18px_rgba(28,25,23,.16)] backdrop-blur-md transition hover:scale-[1.02]"
                                style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }}
                                onClick={(event) => {
                                    event.stopPropagation();
                                    void onRefetchVideoTask?.(node);
                                }}
                                onMouseDown={(event) => event.stopPropagation()}
                                onPointerDown={(event) => event.stopPropagation()}
                                title={t("canvas.videoTaskRecover.actionHint")}
                            >
                                <Download className="size-3.5" />
                                {t("canvas.videoTaskRecover.action")}
                            </button>
                        ) : null}
                        {canCancel ? (
                            <button
                                type="button"
                                className="pointer-events-auto flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-3 text-xs font-semibold shadow-[0_6px_18px_rgba(28,25,23,.16)] backdrop-blur-md transition hover:scale-[1.02]"
                                style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }}
                                onClick={(event) => {
                                    event.stopPropagation();
                                    onCancelGeneration?.(node.id);
                                }}
                                onMouseDown={(event) => event.stopPropagation()}
                                onPointerDown={(event) => event.stopPropagation()}
                            >
                                <Square className="size-3 fill-current" />
                                {t("canvas.node.cancel")}
                            </button>
                        ) : null}
                    </div>
                ) : null}
                {canMountMedia ? (
                    isAudio ? (
                        <div className="h-full w-full" style={{ background: theme.node.fill, color: theme.node.text }}>
                            <CanvasNodeAudioPlayer
                                src={displaySrc}
                                storageKey={primaryStorageKey || undefined}
                                registerKey={node.id}
                                label={t("canvas.node.audio")}
                            />
                        </div>
                    ) : isVideo ? (
                        <CanvasLazyMedia>
                            <CanvasNodeVideoPlayer src={displaySrc} posterSrc={primaryThumb} storageKey={primaryStorageKey || undefined} mimeType={primaryImage?.mimeType || node.metadata?.mimeType} model={node.metadata?.model} memoryKey={`${node.id}:${primaryImageId || "primary"}`} billingJobId={node.metadata?.videoTask?.billingJobId} />
                        </CanvasLazyMedia>
                    ) : (
                        <>
                            <CanvasLazyMedia>
                                <CanvasDisplayImage
                                    src={displaySrc}
                                    previewSrc={primaryThumb}
                                    storageKey={primaryStorageKey || undefined}
                                    previewStorageKey={primaryThumbKey || undefined}
                                    alt={node.title}
                                    maxEdge={CANVAS_DISPLAY_MAX_EDGE}
                                    onDragStart={(event) => event.preventDefault()}
                                    className={`pointer-events-none block h-full w-full select-none ${node.metadata?.freeResize ? "object-fill" : "object-contain"}`}
                                />
                            </CanvasLazyMedia>
                            {(node.metadata?.annotations?.length || 0) > 0 ? (
                                <svg className="pointer-events-none absolute inset-0 h-full w-full" viewBox="0 0 1 1" preserveAspectRatio="none">
                                    {node.metadata!.annotations!.map((item) => {
                                        const sw = Math.max(1, item.strokeWidth);
                                        const strokeProps = { stroke: item.stroke, strokeWidth: sw, fill: "none" as const, vectorEffect: "non-scaling-stroke" as const };
                                        if (item.kind === "rect") return <rect key={item.id} x={item.x} y={item.y} width={item.w} height={item.h} {...strokeProps} />;
                                        if (item.kind === "ellipse") return <ellipse key={item.id} cx={item.x + item.w / 2} cy={item.y + item.h / 2} rx={item.w / 2} ry={item.h / 2} {...strokeProps} />;
                                        if (item.kind === "arrow") {
                                            const angle = Math.atan2(item.y2 - item.y1, item.x2 - item.x1);
                                            const head = Math.max(0.005, Math.min(0.012, item.strokeWidth * 0.0025));
                                            const lx = item.x2 - head * Math.cos(angle - Math.PI / 6);
                                            const ly = item.y2 - head * Math.sin(angle - Math.PI / 6);
                                            const rx = item.x2 - head * Math.cos(angle + Math.PI / 6);
                                            const ry = item.y2 - head * Math.sin(angle + Math.PI / 6);
                                            return (
                                                <g key={item.id}>
                                                    <line x1={item.x1} y1={item.y1} x2={item.x2} y2={item.y2} {...strokeProps} />
                                                    <polyline points={`${lx},${ly} ${item.x2},${item.y2} ${rx},${ry}`} {...strokeProps} />
                                                </g>
                                            );
                                        }
                                        return (
                                            <text key={item.id} x={item.x} y={item.y} fill={item.color} fontSize={item.fontSize / 700} fontWeight={600}>
                                                {item.text}
                                            </text>
                                        );
                                    })}
                                </svg>
                            ) : null}
                        </>
                    )
                ) : (
                    <ImageSlotStatus
                        nodeId={node.id}
                        metadata={node.metadata}
                        image={
                            primaryImage || {
                                id: "__missing__",
                                status: node.metadata?.status === "loading" ? "loading" : "error",
                                // 只认显式恢复标记；有 storageKey 不等于「正在读本地」（否则生成读秒被关掉）。
                                mediaRestoring: node.metadata?.mediaRestoring,
                                content: "",
                                storageKey: primaryStorageKey,
                                thumbnailStorageKey: primaryThumbKey || undefined,
                                naturalWidth: 0,
                                naturalHeight: 0,
                                bytes: 0,
                                mimeType: "",
                                errorDetails: node.metadata?.errorDetails,
                            }
                        }
                        // 有成片时左上角已挂读秒，中间只转圈；空节点（首生/重生清槽）中间必须自己显示读秒，
                        // 否则窄竖图上左上角徽章被裁成「生...」时用户完全看不到秒数。
                        hideElapsedLabel={(isGenerating || restoring) && canMountMedia}
                        // 无画面时取消只放在槽位里；有画面时改走底部浮层，避免叠两个「取消」。
                        onCancel={canCancel ? () => onCancelGeneration?.(node.id) : undefined}
                        onRefetchVideoTask={
                            // 用左上角同一口径的 canRefetchVideo（≥30s），别再吃 :slot 的残留计时。
                            canRefetchVideo ? () => void onRefetchVideoTask?.(node) : undefined
                        }
                    />
                )}
            </div>
            {primaryImage?.status === "error" || failedSlot || (hasPersistedMediaTask && !hasVisibleMedia) ? (
                <BatchImageFailureActions
                    placement="left"
                    onRetry={() => {
                        const id = primaryImage?.id || primaryImageId;
                        if (id) onRetryBatchImage?.(id);
                    }}
                    onDelete={() => {
                        const id = primaryImage?.id || primaryImageId;
                        if (id) onDeleteBatchImage?.(id);
                    }}
                    // 错误态 / 已落盘 task：挂续查（刷新后也要能点到，不能只剩「重试」）。
                    onRefetch={onRefetchVideoTask ? () => void onRefetchVideoTask(node) : undefined}
                />
            ) : null}
            {/*
             * 音频：原生 controls 的播放键在左下，悬浮删除贴太近，误触会清掉成片。
             * 音频删/复制走节点右键菜单（canvas.controls.delete / duplicate），不再挂悬浮垃圾桶。
             */}
            {displaySrc && primaryImage?.status !== "error" && !isAudio ? (
                <button
                    type="button"
                    className={`absolute z-[70] grid size-8 place-items-center rounded-full border shadow-[0_6px_18px_rgba(28,25,23,.16)] backdrop-blur-md transition hover:scale-[1.02] ${isVideo ? "right-2.5 top-2.5" : "bottom-2.5 left-2.5"}`}
                    style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }}
                    title={t("common.delete")}
                    aria-label={t("common.delete")}
                    onClick={(event) => {
                        event.stopPropagation();
                        // Batch slot id when present; otherwise clear the node's sole media payload.
                        onDeleteBatchImage?.(primaryImage?.id || "__primary__");
                    }}
                >
                    <Trash2 className="size-3.5" />
                </button>
            ) : null}
            {batchExpanded && selectedIds.size > 0 ? (
                <button
                    type="button"
                    className={`absolute left-1/2 z-40 flex h-9 -translate-x-1/2 items-center gap-1.5 rounded-full border px-3 text-xs font-semibold shadow-[0_6px_18px_rgba(28,25,23,.16)] backdrop-blur-md transition hover:scale-[1.02] ${isVideo ? "bottom-14" : "bottom-2.5"}`}
                    style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.toolbar.activeText }}
                    onClick={(event) => (event.stopPropagation(), deleteSelected())}
                >
                    <Trash2 className="size-3.5" />
                    {t("canvas.node.deleteSelected", { count: selectedIds.size })}
                </button>
            ) : null}
            {isBatchRoot ? (
                <button
                    type="button"
                    className={`absolute top-2.5 z-[70] flex h-8 items-center justify-center gap-1.5 rounded-full border px-3 text-xs font-semibold shadow-[0_6px_18px_rgba(28,25,23,.16)] backdrop-blur-md transition hover:scale-[1.02] ${isVideo && displaySrc && primaryImage?.status !== "error" ? "right-12" : "right-2.5"}`}
                    style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.toolbar.activeText }}
                    aria-label={batchExpanded ? t("canvas.node.batchExpanded") : t("canvas.node.batchCollapsed")}
                    onClick={(event) => {
                        event.stopPropagation();
                        onToggleBatch?.();
                    }}
                    onMouseDown={(event) => event.stopPropagation()}
                    onPointerDown={(event) => event.stopPropagation()}
                >
                    <span className="leading-none">
                        {t(isAudio ? "canvas.controls.audios" : isVideo ? "canvas.controls.videos" : "canvas.controls.images", { count: batchCount })}
                    </span>
                    <ChevronRight className={`size-3.5 opacity-80 transition-transform ${batchExpanded ? "rotate-90" : ""}`} />
                </button>
            ) : null}
        </BatchFrame>
    );
}

function ExpandedImageCard({
    node,
    image,
    index,
    isVideo,
    isAudio = false,
    selected,
    onToggleSelect,
    onView,
    onSetPrimary,
    onDuplicate,
    onRetry,
    onDelete,
    onCancel,
    onRefetchVideoTask,
}: {
    node: CanvasNodeData;
    image: CanvasNodeImage;
    index: number;
    isVideo: boolean;
    isAudio?: boolean;
    selected: boolean;
    onToggleSelect: () => void;
    onView: () => void;
    onSetPrimary: () => void;
    onDuplicate: () => void;
    onRetry: () => void;
    onDelete: () => void;
    onCancel?: () => void;
    onRefetchVideoTask?: () => void;
}) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const { t } = useTranslation();
    const count = node.metadata?.images?.length || 0;
    const columns = Math.min(count, 4);
    const rows = Math.ceil(count / columns);
    const rootSlot = (rows - 1) * columns;
    const slot = index >= rootSlot ? index + 1 : index;
    const column = slot % columns;
    const row = Math.floor(slot / columns);
    const x = column * (node.width + 18);
    const y = (row - rows + 1) * (node.height + 18);
    const setPrimaryLabel = isAudio ? "canvas.node.setPrimaryAudio" : isVideo ? "canvas.node.setPrimaryVideo" : "canvas.node.setPrimary";
    const hasMedia = Boolean(image.content || image.thumbnailContent || image.storageKey || image.thumbnailStorageKey);

    return (
        <div
            className="absolute z-20 overflow-hidden rounded-3xl border shadow-[0_18px_50px_rgba(28,25,23,.18)]"
            style={
                {
                    left: x,
                    top: y,
                    width: node.width,
                    height: node.height,
                    background: theme.node.panel,
                    borderColor: selected ? selectionBlue : theme.node.stroke,
                    boxShadow: selected ? `0 0 0 2px ${selectionBlue}` : undefined,
                    "--batch-from-x": `${-x}px`,
                    "--batch-from-y": `${-y}px`,
                    "--batch-from-rotate": `${4 + index * 2}deg`,
                    animation: `canvas-batch-child-in 320ms ${index * 35}ms cubic-bezier(.2,.85,.18,1) both`,
                } as React.CSSProperties
            }
            onMouseDown={(event) => event.stopPropagation()}
            onPointerDown={(event) => event.stopPropagation()}
            onDoubleClick={(event) => {
                if (isAudio || !(image.content || image.thumbnailContent) || (event.target instanceof Element && event.target.closest("button"))) return;
                event.stopPropagation();
                onView();
            }}
        >
            {hasMedia ? (
                isAudio ? (
                    <div className="h-full w-full pt-12" style={{ background: theme.node.fill, color: theme.node.text }}>
                        <CanvasNodeAudioPlayer
                            src={image.content || ""}
                            storageKey={image.storageKey}
                            registerKey={`${node.id}:${image.id}`}
                            compact
                            label={t("canvas.node.audio")}
                        />
                    </div>
                ) : isVideo ? (
                    <CanvasLazyMedia className="h-full w-full">
                        <CanvasNodeVideoPlayer src={image.content || image.thumbnailContent || ""} posterSrc={image.thumbnailContent} storageKey={image.storageKey} mimeType={image.mimeType} model={node.metadata?.model} memoryKey={`${node.id}:${image.id}`} billingJobId={node.metadata?.videoTask?.billingJobId} />
                    </CanvasLazyMedia>
                ) : (
                    <CanvasLazyMedia className="h-full w-full">
                        <CanvasDisplayImage
                            src={image.content || image.thumbnailContent || ""}
                            previewSrc={image.thumbnailContent}
                            storageKey={image.storageKey}
                            previewStorageKey={image.thumbnailStorageKey}
                            alt={node.title}
                            maxEdge={CANVAS_DISPLAY_MAX_EDGE}
                            className="pointer-events-none h-full w-full select-none object-contain"
                        />
                    </CanvasLazyMedia>
                )
            ) : (
                <ImageSlotStatus nodeId={node.id} metadata={node.metadata} image={image} onCancel={onCancel} />
            )}
            {hasMedia ? (
                <div className="absolute inset-x-2 top-2 z-30 flex items-center gap-1">
                    <button
                        type="button"
                        className="grid size-8 shrink-0 place-items-center rounded-lg border shadow-[0_6px_18px_rgba(15,23,42,.16)] backdrop-blur-md transition hover:scale-[1.02]"
                        style={{ background: selected ? selectionBlue : theme.toolbar.panel, borderColor: selected ? selectionBlue : theme.toolbar.border, color: selected ? "#fff" : theme.toolbar.activeText }}
                        title={t("canvas.node.selectVersion")}
                        aria-label={t("canvas.node.selectVersion")}
                        onClick={(event) => (event.stopPropagation(), onToggleSelect())}
                    >
                        <span className="text-sm font-bold leading-none">{selected ? "✓" : ""}</span>
                    </button>
                    <button
                        type="button"
                        className="flex h-8 min-w-0 flex-1 items-center justify-center gap-1 rounded-lg border px-1.5 text-[10px] font-medium shadow-[0_6px_18px_rgba(15,23,42,.16)] backdrop-blur-md transition hover:scale-[1.02]"
                        style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.toolbar.activeText }}
                        title={t("canvas.node.createCopy")}
                        onClick={(event) => (event.stopPropagation(), onDuplicate())}
                    >
                        <Copy className="size-3 shrink-0" />
                        <span className="truncate">{t("canvas.node.createCopy")}</span>
                    </button>
                    <button
                        type="button"
                        className="flex h-8 min-w-0 flex-1 items-center justify-center gap-1 rounded-lg border px-1.5 text-[10px] font-medium shadow-[0_6px_18px_rgba(15,23,42,.16)] backdrop-blur-md transition hover:scale-[1.02]"
                        style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.toolbar.activeText }}
                        title={t(setPrimaryLabel)}
                        onClick={(event) => (event.stopPropagation(), onSetPrimary())}
                    >
                        <Star className="size-3 shrink-0" style={{ color: selectionBlue }} />
                        <span className="truncate">{t(setPrimaryLabel)}</span>
                    </button>
                    <button
                        type="button"
                        className="grid size-8 shrink-0 place-items-center rounded-lg border shadow-[0_6px_18px_rgba(15,23,42,.16)] backdrop-blur-md transition hover:scale-[1.02]"
                        style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }}
                        title={t("common.delete")}
                        aria-label={t("common.delete")}
                        onClick={(event) => (event.stopPropagation(), onDelete())}
                    >
                        <Trash2 className="size-3.5" />
                    </button>
                </div>
            ) : null}
            {image.status === "error" ? (
                <BatchImageFailureActions
                    placement="right"
                    onRetry={onRetry}
                    onDelete={onDelete}
                    onRefetch={onRefetchVideoTask ? () => void onRefetchVideoTask() : undefined}
                />
            ) : null}
        </div>
    );
}

function BatchImageFailureActions({
    placement,
    onRetry,
    onDelete,
    onRefetch,
}: {
    placement: "left" | "right";
    onRetry: () => void;
    onDelete: () => void;
    /** 有上游 task id 时：「重新取回成片」（不重新提交）。 */
    onRefetch?: () => void;
}) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const { t } = useTranslation();
    return (
        <div className={`absolute top-3 z-30 flex max-w-[calc(100%-1.5rem)] flex-wrap items-center gap-1.5 ${placement === "left" ? "left-3" : "right-3"}`}>
            {onRefetch ? (
                <button
                    type="button"
                    className="flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-semibold shadow-sm transition hover:scale-[1.02]"
                    style={{ background: theme.toolbar.activeBg, borderColor: theme.node.activeStroke, color: theme.node.activeStroke }}
                    onClick={(event) => (event.stopPropagation(), onRefetch())}
                    title={t("canvas.videoTaskRecover.actionHint")}
                >
                    <Download className="size-3.5" />
                    {t("canvas.videoTaskRecover.action")}
                </button>
            ) : null}
            <button
                type="button"
                className="flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium shadow-sm transition hover:scale-[1.02]"
                style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }}
                onClick={(event) => (event.stopPropagation(), onRetry())}
            >
                <RefreshCw className="size-3.5" />
                {t("canvas.node.retry")}
            </button>
            <button
                type="button"
                className="grid size-8 place-items-center rounded-lg border shadow-sm transition hover:scale-[1.02]"
                style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }}
                onClick={(event) => (event.stopPropagation(), onDelete())}
                aria-label={t("common.delete")}
                title={t("common.delete")}
            >
                <Trash2 className="size-3.5" />
            </button>
        </div>
    );
}

function ImageSlotStatus({
    image,
    onCancel,
    onRefetchVideoTask,
    nodeId,
    metadata,
    hideElapsedLabel = false,
}: {
    image?: CanvasNodeImage;
    onCancel?: () => void;
    onRefetchVideoTask?: () => void;
    nodeId?: string;
    metadata?: CanvasNodeData["metadata"];
    /**
     * 父级（视频/图片节点左上角）已经挂了「生成中读秒」时设为 true：
     * 中间只保留转圈与操作按钮，避免两套计时（且 `:slot` 与 `:media` 起点可能不一致）。
     */
    hideElapsedLabel?: boolean;
}) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const { t } = useTranslation();
    const queueLabel = useNativeVideoQueueLabel(nodeId || "", metadata);
    // 恢复本地字节 ≠ 生成任务。单图自己的 `mediaRestoring` 优先；节点级标记只在槽位没标生成时生效。
    // 真在跑生成（loading 且槽位没标恢复）时必须读秒，不能被节点上残留的 mediaRestoring 掐掉。
    const isLoading = image?.status === "loading";
    const restoring = Boolean(image?.mediaRestoring) || (Boolean(metadata?.mediaRestoring) && !isLoading);
    // 父级已展示读秒时不必再跑 :slot 计时（避免旧 registry 起点把中间时间撑成几十分钟）。
    const elapsed = useElapsedSeconds(
        isLoading && !restoring && !hideElapsedLabel,
        nodeId ? generationElapsedKey(nodeId, "slot", metadata?.generationStartedAt) : undefined,
        metadata?.generationStartedAt,
    );
    const failed = image?.status === "error" || (!isLoading && !image?.content && !image?.thumbnailContent);
    // 父级已按 :media 口径决定是否传入 onRefetchVideoTask（含刷新后落盘的 task）；这里不再卡 30 秒。
    const showRefetch = Boolean(onRefetchVideoTask) && !restoring && (hideElapsedLabel || failed || isLoading);
    const message = failed
        ? image?.errorDetails || (image?.status === "error" ? t("canvas.node.failed") : t("canvas.generation.mediaMissing"))
        : restoring
          ? t("canvas.mediaRecover.restoring")
          : queueLabel || t("canvas.node.generating");
    return (
        <div className="flex h-full w-full flex-col items-center justify-center gap-3 px-4 text-center" style={{ background: theme.node.fill, color: failed ? theme.node.text : theme.node.activeStroke }}>
            {failed ? (
                <span className="max-w-full text-xs leading-5">{message}</span>
            ) : (
                <div className="size-10 animate-spin rounded-full border-2" style={{ borderColor: theme.node.stroke, borderTopColor: theme.node.activeStroke }} />
            )}
            {!failed && !hideElapsedLabel ? (
                <span
                    className="max-w-full whitespace-nowrap text-xs font-semibold tracking-wide"
                    title={restoring ? t("canvas.mediaRecover.restoringHint") : undefined}
                >
                    {message}
                    {restoring ? null : <span className="ml-1.5 font-medium opacity-70">{formatDuration(elapsed * 1000)}</span>}
                </span>
            ) : null}
            <div className="flex max-w-full flex-wrap items-center justify-center gap-2">
                {showRefetch ? (
                    <button
                        type="button"
                        className="pointer-events-auto inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-3 text-xs font-medium transition hover:scale-[1.02]"
                        style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }}
                        onClick={(event) => {
                            event.stopPropagation();
                            onRefetchVideoTask?.();
                        }}
                        onMouseDown={(event) => event.stopPropagation()}
                        onPointerDown={(event) => event.stopPropagation()}
                        title={t("canvas.videoTaskRecover.actionHint")}
                    >
                        <Download className="size-3.5" />
                        {t("canvas.videoTaskRecover.action")}
                    </button>
                ) : null}
                {isLoading && onCancel && !restoring ? (
                    <button
                        type="button"
                        className="pointer-events-auto inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-3 text-xs font-medium transition hover:scale-[1.02]"
                        style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }}
                        onClick={(event) => {
                            event.stopPropagation();
                            onCancel();
                        }}
                        onMouseDown={(event) => event.stopPropagation()}
                        onPointerDown={(event) => event.stopPropagation()}
                    >
                        <Square className="size-3 fill-current" />
                        {t("canvas.node.cancel")}
                    </button>
                ) : null}
            </div>
        </div>
    );
}

function ImageInfoBar({ node }: { node: CanvasNodeData }) {
    const width = Math.round(node.metadata?.naturalWidth || node.width);
    const height = Math.round(node.metadata?.naturalHeight || node.height);
    const size = formatBytes(node.metadata?.bytes || 0);
    return (
        <div className="pointer-events-none absolute bottom-3 right-3 z-40 max-w-[calc(100%-24px)]">
            <span className="max-w-full truncate rounded-md bg-black/55 px-2 py-1 text-[11px] font-medium leading-none text-white backdrop-blur-sm">
                {width} x {height}
                {size ? ` · ${size}` : ""}
            </span>
        </div>
    );
}

function BatchFrame({ batchCount, batchExpanded, children }: { batchCount: number; batchExpanded: boolean; children: ReactNode }) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const isBatchRoot = batchCount > 1;
    return (
        <div className="group/batch relative h-full w-full overflow-visible">
            {isBatchRoot ? (
                <div className="pointer-events-none absolute inset-0 overflow-visible">
                    {Array.from({ length: Math.min(batchCount - 1, 3) }).map((_, index) => (
                        <div
                            key={index}
                            className="absolute rounded-[inherit] border shadow-[0_10px_24px_rgba(68,64,60,.12)] transition-all duration-300 group-hover/batch:translate-x-1"
                            style={{
                                inset: 0,
                                background: `linear-gradient(135deg, ${theme.node.panel}, ${theme.node.fill})`,
                                borderColor: theme.node.stroke,
                                opacity: batchExpanded ? 0 : 1,
                                transform: `translate(${10 + index * 6}px, ${4 + index * 3}px) rotate(${1.5 + index}deg)`,
                                zIndex: -index - 1,
                            }}
                        />
                    ))}
                </div>
            ) : null}
            {children}
        </div>
    );
}
function ResizeHandle({ corner, onMouseDown }: { corner: ResizeCorner; onMouseDown: (event: React.MouseEvent, corner: ResizeCorner) => void }) {
    const positionClass = {
        "top-left": "-left-[14px] -top-[14px] cursor-nwse-resize",
        "top-right": "-right-[14px] -top-[14px] cursor-nesw-resize",
        "bottom-left": "-bottom-[14px] -left-[14px] cursor-nesw-resize",
        "bottom-right": "-bottom-[14px] -right-[14px] cursor-nwse-resize",
    }[corner];

    return <div className={`absolute z-50 size-7 ${positionClass}`} onMouseDown={(event) => onMouseDown(event, corner)} />;
}

function ConnectionHandleDot({ side, visible, onMouseDown }: { side: "left" | "right"; visible: boolean; onMouseDown: (event: React.MouseEvent) => void }) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];

    return (
        <div
            className={`absolute top-1/2 z-30 flex size-12 -translate-y-1/2 cursor-crosshair items-center justify-center transition-opacity duration-150 ${
                side === "left" ? "-left-6" : "-right-6"
            } ${visible ? "pointer-events-auto opacity-100" : "pointer-events-none opacity-0"}`}
            onMouseDown={onMouseDown}
        >
            <div className="size-3 rounded-full border-2 transition-all hover:scale-125" style={{ background: theme.node.panel, borderColor: theme.node.muted }} />
        </div>
    );
}
