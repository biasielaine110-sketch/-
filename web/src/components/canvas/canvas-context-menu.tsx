import { useEffect, useMemo, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { AlignVerticalJustifyStart, Clapperboard, Combine, Download, Film, FolderInput, FolderOutput, FolderPlus, GripVertical, Group as GroupIcon, Image as ImageIcon, Info, Link2, Maximize2, Plus, Copy, Replace, Scissors, ScrollText, Settings2, SlidersHorizontal, Sparkles, Trash2, Unlink2, Video, WandSparkles } from "lucide-react";
import { useTranslation } from "react-i18next";

import { useOrderDrag } from "@/hooks/use-order-drag";

import { canvasThemes } from "@/lib/canvas-theme";
import { useThemeStore } from "@/stores/use-theme-store";
import { useConfigStore } from "@/stores/use-config-store";
import { mergeOrderedIds, reorderIds, sortByOrder } from "@/lib/canvas/menu-order";
import { nodeConversionTargets } from "@/lib/canvas/node-type-conversion";
import { CanvasNodeType, type CanvasNodeData, type ContextMenuState } from "@/types/canvas";
import {
    buildImageToolbarTools,
    defaultImageQuickToolIds,
    normalizeImageQuickToolIds,
    type ImageQuickToolId,
    type ImageToolHandlers,
} from "@/components/canvas/canvas-image-toolbar-tools";

type ContextMenuTool = {
    id: string;
    label: string;
    icon: ReactNode;
    active?: boolean;
    danger?: boolean;
    onClick: () => void;
};

/** 「转换为 XX 节点」的文案键 —— 一个源类型可能有好几个目标。 */
const CONVERT_LABEL_KEYS: Partial<Record<string, string>> = {
    [CanvasNodeType.Image]: "canvas.controls.convertToImage",
    [CanvasNodeType.Video]: "canvas.controls.convertToVideo",
    [CanvasNodeType.Mochiani]: "canvas.controls.convertToMochiani",
};

export function CanvasNodeContextMenu({
    menu,
    node,
    imageHandlers,
    elevated = false,
    onClose,
    onBeforeAction,
    onDuplicate,
    onCopyImage,
    onDelete,
    onInfo,
    onDownload,
    onMaximizeVideo,
    onSaveAsset,
    onOpenVideoTools,
    onOpenAudioTools,
    onOpenAudioMerge,
    onConvertType,
    convertCounts,
    batchGenerateCount = 0,
    onBatchGenerate,
    groupCount = 0,
    onGroupSelected,
    organizeCount = 0,
    onOrganizeSelected,
    /** 选区里可「另存为新画布」的节点数（>=1 就出现）。 */
    saveAsCanvasCount = 0,
    onSaveAsCanvas,
    /** 选区里可「添加到现有画布」的节点数（>=1 就出现）。 */
    addToCanvasCount = 0,
    onAddToCanvas,
    h3OptimizeCount = 0,
    onH3OptimizeSelected,
    /** 选区里可批量转《长安异闻录》格式的节点数（图片 / 视频且提示词非空）。>=1 就出现。 */
    changanFormatCount = 0,
    onChanganFormatSelected,
    /** 选区里可批量转方案04格式的视频节点数。>=2 才出现。 */
    scheme04FormatCount = 0,
    onScheme04FormatSelected,
    /** 选区里可「AB镜格式转换」的视频节点数（提示词非空且还不是 AB 镜）。>=1 就出现。 */
    abShotFormatCount = 0,
    onAbShotFormatSelected,
    /** 选区里可「转为 muse 格式」的节点数（图片 / 视频 / 文本，提示词非空且还不是 muse 脚本）。>=1 就出现。 */
    museFormatCount = 0,
    onMuseFormatSelected,
    /** 选区里可批量改图片参数的节点数（图片节点、且不在生成中）。>=2 才在菜单顶部出现。 */
    imageBatchCount = 0,
    onImageBatchSettings,
    videoBatchCount = 0,
    onVideoBatchSettings,
    /** 图片节点上连着的链接图数量。>=1 才出现「替换首图」。 */
    replacePrimaryCount = 0,
    onReplacePrimaryImage,
    /** 视频节点上连着的链接视频数量。>=1 才出现「替换视频」。 */
    replaceVideoCount = 0,
    onReplaceVideo,
    /**
     * 选区里可批量替换首图/视频的节点数（各有对应链接媒体）。
     * >=2 才在菜单顶部出现「批量替换」。
     */
    batchReplaceMediaCount = 0,
    /** 批量替换文案：纯图 / 纯视频 / 混合。 */
    batchReplaceMediaKind = "image" as "image" | "video" | "mixed",
    onBatchReplaceMedia,
    scriptAssetShareCount = 0,
    onScriptAssetShare,
}: {
    menu: ContextMenuState;
    node?: CanvasNodeData | null;
    imageHandlers?: ImageToolHandlers | null;
    /** Raise above fullscreen image preview / Ant Modal layers. */
    elevated?: boolean;
    onClose: () => void;
    /** Runs before any menu action (e.g. close image preview so edit dialogs are visible). */
    onBeforeAction?: () => void;
    onDuplicate: () => void;
    /** Copy the image bitmap to the system clipboard (for pasting outside the canvas). */
    onCopyImage?: () => void;
    onDelete: () => void;
    onInfo?: (node: CanvasNodeData) => void;
    onDownload?: (node: CanvasNodeData) => void;
    /** Open the video in maximized (fullscreen) view. Video nodes only. */
    onMaximizeVideo?: (node: CanvasNodeData) => void;
    onSaveAsset?: (node: CanvasNodeData) => void;
    onOpenVideoTools?: (node: CanvasNodeData, tab?: "trim" | "frame" | "upscale" | "scale") => void;
    onOpenAudioTools?: (node: CanvasNodeData) => void;
    onOpenAudioMerge?: () => void;
    /** Switch the node's generation type in place (image ↔ video); connections are kept. */
    onConvertType?: (node: CanvasNodeData, targetType: CanvasNodeType) => void;
    /**
     * 每个目标类型在**选区里**可转的节点数（多选时才有值）。
     *
     * 多选右键「转换为 …」作用于整个选区（用户 2026-12-06），所以菜单得把数量标出来，
     * 否则用户以为还是只转光标下那一个。混合选区里各目标的数量可以不同 ——
     * 例如同时选了图片和视频，「转为 MochiAni 节点」只有视频节点能转。
     */
    convertCounts?: Partial<Record<CanvasNodeType, number>>;
    /** 选区里可批量生成的节点数（图片 / 视频）。>=2 才在菜单顶部出现「一键生成」。 */
    batchGenerateCount?: number;
    onBatchGenerate?: () => void;
    /** 选区里可成组的节点数（非分组节点）。>=2 才在菜单顶部出现「成组」。 */
    groupCount?: number;
    onGroupSelected?: () => void;
    /** 选区里可整理的节点数。>=2 才在菜单出现「整理节点」。 */
    organizeCount?: number;
    onOrganizeSelected?: () => void;
    /** 选区里可「另存为新画布」的节点数。>=1 才出现「另存画布」。 */
    saveAsCanvasCount?: number;
    onSaveAsCanvas?: () => void;
    /** 选区里可「添加到现有画布」的节点数。>=1 才出现「添加到画布」。 */
    addToCanvasCount?: number;
    onAddToCanvas?: () => void;
    /** 选区里可做「h3 提示词优化」的节点数（图片 / 视频且提示词非空）。>=1 就出现。 */
    h3OptimizeCount?: number;
    onH3OptimizeSelected?: () => void;
    /** 选区里可批量转《长安异闻录》格式的节点数（图片 / 视频且提示词非空）。>=1 就出现。 */
    changanFormatCount?: number;
    onChanganFormatSelected?: () => void;
    /** 选区里可批量转方案04格式的视频节点数（提示词非空）。>=2 才出现。 */
    scheme04FormatCount?: number;
    onScheme04FormatSelected?: () => void;
    /** 选区里可「AB镜格式转换」的视频节点数（提示词非空且还不是 AB 镜）。>=1 就出现。 */
    abShotFormatCount?: number;
    onAbShotFormatSelected?: () => void;
    /** 选区里可「转为 muse 格式」的节点数（图片 / 视频 / 文本，提示词非空且还不是 muse 脚本）。>=1 就出现。 */
    museFormatCount?: number;
    onMuseFormatSelected?: () => void;
    /** 选区里可批量改视频参数的节点数（视频节点、且不在生成中）。>=2 才在菜单顶部出现。 */
    videoBatchCount?: number;
    onVideoBatchSettings?: () => void;
    /** 选区里可批量改图片参数的节点数（图片节点、且不在生成中）。>=2 才在菜单顶部出现。 */
    imageBatchCount?: number;
    onImageBatchSettings?: () => void;
    /** 图片节点连着的链接图数量（图片 / 标注源）。>=1 才显示「替换首图」。 */
    replacePrimaryCount?: number;
    onReplacePrimaryImage?: () => void;
    /** 视频节点连着的链接视频数量。>=1 才显示「替换视频」。 */
    replaceVideoCount?: number;
    onReplaceVideo?: () => void;
    /** 选区里可批量替换首图/视频的节点数。>=2 才显示批量入口。 */
    batchReplaceMediaCount?: number;
    batchReplaceMediaKind?: "image" | "video" | "mixed";
    onBatchReplaceMedia?: () => void;
    /** 选区里的脚本节点数（`CanvasNodeType.Script`）。>=2 才出现「资产关联」。 */
    scriptAssetShareCount?: number;
    onScriptAssetShare?: () => void;
}) {
    const { t } = useTranslation();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const imageQuickTools = useConfigStore((state) => state.config.imageQuickTools);
    const imageContextMenuOrder = useConfigStore((state) => state.config.imageContextMenuOrder);
    const updateConfig = useConfigStore((state) => state.updateConfig);
    const hasImage = Boolean(node && node.type === CanvasNodeType.Image && node.metadata?.content);
    const hasVideo = Boolean(node && node.type === CanvasNodeType.Video && (node.metadata?.content || node.metadata?.storageKey));
    const hasAudio = Boolean(node && node.type === CanvasNodeType.Audio && node.metadata?.content);
    const isAudio = Boolean(node && node.type === CanvasNodeType.Audio);
    // Image and video nodes are the same generation slot in two flavours; a video node can also
    // become a MochiAni node (same prompt + same incoming references, work goes to the bridge).
    // Other node types have no target and simply never show the entry.
    //
    // 多选时取**光标节点 ∪ 选区里真有节点能转的目标**：混合选区（图片 + 视频）光标落在图片上，
    // 「转为 MochiAni 节点」也得出现，否则那几个视频就转不了（转换本身按选区生效）。
    const convertTargets = node
        ? Array.from(
              new Set([
                  ...nodeConversionTargets(node.type),
                  // convertCounts 只在多选时才有值（单选服务端直接返回空），所以不用另传选区数。
                  ...(Object.keys(convertCounts || {}) as CanvasNodeType[]).filter((target) => (convertCounts?.[target] || 0) > 0),
              ]),
          )
        : [];
    const showBatchGenerate = menu.type === "node" && Boolean(node) && batchGenerateCount > 1 && Boolean(onBatchGenerate);
    const showGroup = menu.type === "node" && Boolean(node) && groupCount > 1 && Boolean(onGroupSelected);
    const showOrganize = menu.type === "node" && Boolean(node) && organizeCount > 1 && Boolean(onOrganizeSelected);
    const showSaveAsCanvas = menu.type === "node" && Boolean(node) && saveAsCanvasCount >= 1 && Boolean(onSaveAsCanvas);
    const showAddToCanvas = menu.type === "node" && Boolean(node) && addToCanvasCount >= 1 && Boolean(onAddToCanvas);
    // h3 提示词优化作用在**选区**上（点一次逐个转格式），所以哪怕只选了 1 个也出现。
    const showH3Optimize = menu.type === "node" && Boolean(node) && h3OptimizeCount > 0 && Boolean(onH3OptimizeSelected);
    // 「《长安异闻录》格式」同样作用在选区上（多选右键批量转，用户 2026-11-23 晚间第 03 条）：>=1 就出现。
    const showChanganFormat = menu.type === "node" && Boolean(node) && changanFormatCount > 0 && Boolean(onChanganFormatSelected);
    // 「转为方案04格式」：图片 / 视频 / 文本，选区有正文即可（>=1）。
    const showScheme04Format = menu.type === "node" && Boolean(node) && scheme04FormatCount > 0 && Boolean(onScheme04FormatSelected);
    // 「AB镜格式转换」：只认视频节点（含 Mochiani），纯函数直出、不用模型。
    // 🔴 2026-12-07 用户第二次反馈「右键视频节点，转 AB 镜的按钮怎么没有加上」：
    // 以前用 `abShotFormatCount > 0` 当**显示**条件，只要这条视频的提示词是空的、或者已经转过了，
    // 菜单项就整块消失 —— 用户根本找不到这个功能。现在改成：
    // **只要是视频/Mochiani 节点就永远显示**，不可用时置灰 + 说明原因（`abShotFormatHint`）。
    const isAbShotNode = menu.type === "node" && Boolean(node) && (node!.type === CanvasNodeType.Video || node!.type === CanvasNodeType.Mochiani);
    const showAbShotFormat = isAbShotNode && Boolean(onAbShotFormatSelected);
    const abShotFormatEnabled = abShotFormatCount > 0;
    // 「转为 muse 格式」：图片 / 视频 / 文本，纯函数直出不调模型，选区有正文即可（>=1）。
    const showMuseFormat = menu.type === "node" && Boolean(node) && museFormatCount > 0 && Boolean(onMuseFormatSelected);
    // 批量改图片参数作用在选区里的**图片节点**上：>=2 才叫批量（1 个直接用节点自己的设置面板）。
    // 与视频批量同一条门槛：只认目标类型、跳过生成中的节点，数字由调用方算好传进来。
    const showImageBatch = menu.type === "node" && Boolean(node) && imageBatchCount > 1 && Boolean(onImageBatchSettings);
    // 批量改视频参数作用在选区里的**视频节点**上：>=2 才叫批量（1 个直接用节点自己的设置面板）。
    const showVideoBatch = menu.type === "node" && Boolean(node) && videoBatchCount > 1 && Boolean(onVideoBatchSettings);
    // 「资产关联」只对脚本节点有意义（多集 / 多分场共用一套角色场景图）：>=2 个脚本节点才出现。
    const showScriptAssetShare = menu.type === "node" && Boolean(node) && (scriptAssetShareCount ?? 0) > 1 && Boolean(onScriptAssetShare);
    // 批量替换首图/视频：选区里至少 2 个节点各自有对应链接媒体才出现。
    const showBatchReplaceMedia = menu.type === "node" && Boolean(node) && batchReplaceMediaCount > 1 && Boolean(onBatchReplaceMedia);
    const showSelectionActions = showBatchGenerate || showGroup || showOrganize || showSaveAsCanvas || showAddToCanvas || showH3Optimize || showChanganFormat || showScheme04Format || showAbShotFormat || showMuseFormat || showImageBatch || showVideoBatch || showScriptAssetShare || showBatchReplaceMedia;

    const quickImageToolIds = useMemo(() => {
        const normalized = normalizeImageQuickToolIds(imageQuickTools?.ids || []);
        return normalized.length ? normalized : defaultImageQuickToolIds;
    }, [imageQuickTools?.ids]);

    const tools = useMemo<ContextMenuTool[]>(() => {
        if (menu.type !== "node" || !node) {
            return [
                {
                    id: "delete",
                    label: t(menu.type === "connection" ? "canvas.controls.disconnect" : "canvas.controls.delete"),
                    icon: menu.type === "connection" ? <Unlink2 className="size-4" /> : <Trash2 className="size-4" />,
                    danger: true,
                    onClick: onDelete,
                },
            ];
        }

        if (!hasImage || !imageHandlers) {
            // 音频：复制 / 删除置顶（悬浮垃圾桶已去掉，右键是主入口）。
            if (isAudio) {
                return [
                    { id: "duplicate", label: t("canvas.controls.duplicate"), icon: <Copy className="size-4" />, onClick: onDuplicate },
                    { id: "delete", label: t("canvas.controls.delete"), icon: <Trash2 className="size-4" />, danger: true, onClick: onDelete },
                    ...(hasAudio && onOpenAudioTools
                        ? [
                              {
                                  id: "audioTools",
                                  label: t("canvas.audioTools.open"),
                                  icon: <Scissors className="size-4" />,
                                  onClick: () => {
                                      onOpenAudioTools(node);
                                      onClose();
                                  },
                              },
                          ]
                        : []),
                    ...(onOpenAudioMerge
                        ? [
                              {
                                  id: "audioMerge",
                                  label: t("canvas.audioMerge.open"),
                                  icon: <Combine className="size-4" />,
                                  onClick: () => {
                                      onOpenAudioMerge();
                                      onClose();
                                  },
                              },
                          ]
                        : []),
                ];
            }
            return [
                { id: "duplicate", label: t("canvas.controls.duplicate"), icon: <Plus className="size-4" />, onClick: onDuplicate },
                // Video-only actions: download the file and open it in maximized (fullscreen) view.
                ...(hasVideo && onDownload
                    ? [
                          {
                              id: "download",
                              label: t("common.download"),
                              icon: <Download className="size-4" />,
                              onClick: () => {
                                  onDownload(node);
                                  onClose();
                              },
                          },
                      ]
                    : []),
                ...(hasVideo && onMaximizeVideo
                    ? [
                          {
                              id: "maximize",
                              label: t("canvas.controls.maximize"),
                              icon: <Maximize2 className="size-4" />,
                              onClick: () => {
                                  onMaximizeVideo(node);
                                  onClose();
                              },
                          },
                      ]
                    : []),
                ...(hasVideo && onOpenVideoTools
                    ? [
                          {
                              id: "videoTools",
                              label: t("canvas.videoTools.open"),
                              icon: <Scissors className="size-4" />,
                              onClick: () => {
                                  onOpenVideoTools(node);
                                  onClose();
                              },
                          },
                      ]
                    : []),
                { id: "delete", label: t("canvas.controls.delete"), icon: <Trash2 className="size-4" />, danger: true, onClick: onDelete },
            ];
        }

        const quickSet = new Set(quickImageToolIds);
        const runAndClose = (action: () => void) => {
            onBeforeAction?.();
            action();
            onClose();
        };

        const imageTools = buildImageToolbarTools(node, imageHandlers)
            .filter((tool) => quickSet.has(tool.id as ImageQuickToolId))
            .map((tool) => ({
                id: tool.id,
                label: tool.label,
                icon: tool.icon,
                active: tool.active,
                onClick: () => runAndClose(tool.onClick),
            }));

        return [
            ...(onInfo && quickSet.has("info")
                ? [
                      {
                          id: "info",
                          label: t("canvas.nodeToolbar.info"),
                          icon: <Info className="size-4" />,
                          onClick: () => runAndClose(() => onInfo(node)),
                      },
                  ]
                : []),
            ...(onDownload && quickSet.has("download")
                ? [
                      {
                          id: "download",
                          label: t("common.download"),
                          icon: <Download className="size-4" />,
                          onClick: () => runAndClose(() => onDownload(node)),
                      },
                  ]
                : []),
            ...(onSaveAsset && quickSet.has("saveAsset")
                ? [
                      {
                          id: "saveAsset",
                          label: t("canvas.nodeToolbar.saveAsset"),
                          icon: <FolderPlus className="size-4" />,
                          onClick: () => runAndClose(() => onSaveAsset(node)),
                      },
                  ]
                : []),
            ...imageTools,
            ...(onCopyImage
                ? [
                      {
                          id: "copy",
                          label: t("common.copy"),
                          icon: <Copy className="size-4" />,
                          onClick: () => runAndClose(onCopyImage),
                      },
                  ]
                : []),
            {
                id: "duplicate",
                label: t("canvas.controls.duplicateNode"),
                icon: <Plus className="size-4" />,
                onClick: () => runAndClose(onDuplicate),
            },
            {
                id: "delete",
                label: t("canvas.controls.delete"),
                icon: <Trash2 className="size-4" />,
                danger: true,
                onClick: () => runAndClose(onDelete),
            },
        ];
    }, [hasAudio, hasImage, hasVideo, isAudio, imageHandlers, menu.type, node, onBeforeAction, onClose, onCopyImage, onDelete, onDownload, onDuplicate, onInfo, onMaximizeVideo, onOpenAudioTools, onOpenAudioMerge, onOpenVideoTools, onSaveAsset, quickImageToolIds, t]);

    const menuOrder = useMemo(() => mergeOrderedIds(imageContextMenuOrder || [], tools.map((tool) => tool.id)), [imageContextMenuOrder, tools]);
    const orderedTools = useMemo(() => sortByOrder(tools, menuOrder), [menuOrder, tools]);
    const canReorder = hasImage && menu.type === "node" && orderedTools.length > 1;

    useEffect(() => {
        const close = (event: PointerEvent) => {
            const target = event.target;
            if (target instanceof Element && target.closest("[data-canvas-node-context-menu],.ant-popover")) return;
            onClose();
        };
        window.addEventListener("pointerdown", close, true);
        return () => window.removeEventListener("pointerdown", close, true);
    }, [onClose]);

    const persistOrder = (nextOrder: string[]) => {
        updateConfig("imageContextMenuOrder", nextOrder);
        const quickSet = new Set(quickImageToolIds);
        const nextQuick = nextOrder.filter((id): id is ImageQuickToolId => quickSet.has(id as ImageQuickToolId));
        for (const id of quickImageToolIds) {
            if (!nextQuick.includes(id)) nextQuick.push(id);
        }
        updateConfig("imageQuickTools", { ids: nextQuick, showLabels: Boolean(imageQuickTools?.showLabels) });
    };

    // 排序走指针事件（`useOrderDrag`）：HTML5 drag 一 setState 就被 React 重渲染打断，
    // 菜单还是 `position: fixed` 浮层，原生 drag 更容易被浏览器取消。
    const toolDrag = useOrderDrag((fromId, toId) => persistOrder(reorderIds(menuOrder, fromId, toId)));

    const menuNode = (
        <div
            data-canvas-node-context-menu
            className={`fixed max-h-[min(70vh,520px)] min-w-52 overflow-y-auto rounded-xl border py-1 shadow-2xl thin-scrollbar ${elevated ? "z-[5100]" : "z-[80]"}`}
            style={{ left: menu.x, top: menu.y, background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }}
            onPointerDown={(event) => event.stopPropagation()}
            onContextMenu={(event) => event.preventDefault()}
        >
            {/* 多选批量动作：作用于**整个选区**而不是「右键的这个节点」，所以跟单节点工具项分开。
                都不能塞进 `orderedTools`（那套会被写进 imageContextMenuOrder 排序配置）。 */}
            {showSelectionActions ? (
                <div className="mb-1 border-b pb-1" style={{ borderColor: theme.toolbar.border }}>
                    {showBatchGenerate ? (
                        <MenuButton
                            icon={<Sparkles className="size-4" />}
                            label={t("canvas.contextMenu.batchGenerate", { count: batchGenerateCount })}
                            onClick={() => {
                                onBeforeAction?.();
                                onBatchGenerate?.();
                                onClose();
                            }}
                        />
                    ) : null}
                    {showBatchReplaceMedia ? (
                        <MenuButton
                            icon={<Replace className="size-4" />}
                            label={t(
                                batchReplaceMediaKind === "video"
                                    ? "canvas.contextMenu.batchReplaceVideo"
                                    : batchReplaceMediaKind === "mixed"
                                      ? "canvas.contextMenu.batchReplaceMedia"
                                      : "canvas.contextMenu.batchReplacePrimary",
                                { count: batchReplaceMediaCount },
                            )}
                            onClick={() => {
                                onBeforeAction?.();
                                onBatchReplaceMedia?.();
                                onClose();
                            }}
                        />
                    ) : null}
                    {/* 批量设置图片参数：只对选区里的图片节点生效（弹窗里可一次改模型 / 画幅 / 分辨率 / 风格）。
                        放在「一键生成」之后、视频批量之前 —— 图片 / 视频两块参数各归各的，按生成类型贴近排。 */}
                    {showImageBatch ? (
                        <MenuButton
                            icon={<SlidersHorizontal className="size-4" />}
                            label={t("canvas.contextMenu.imageBatch", { count: imageBatchCount })}
                            onClick={() => {
                                onBeforeAction?.();
                                onImageBatchSettings?.();
                                onClose();
                            }}
                        />
                    ) : null}
                    {/* 批量设置视频参数：只对选区里的视频节点生效（弹窗里可一次改模型 / 分辨率 / 比例）。
                        放在「一键生成」之后、「成组」之前 —— 它属于生成参数，不是结构操作。 */}
                    {showVideoBatch ? (
                        <MenuButton
                            icon={<Settings2 className="size-4" />}
                            label={t("canvas.contextMenu.videoBatch", { count: videoBatchCount })}
                            onClick={() => {
                                onBeforeAction?.();
                                onVideoBatchSettings?.();
                                onClose();
                            }}
                        />
                    ) : null}
                    {showGroup ? (
                        <MenuButton
                            icon={<GroupIcon className="size-4" />}
                            label={t("canvas.contextMenu.group", { count: groupCount })}
                            onClick={() => {
                                onGroupSelected?.();
                                onClose();
                            }}
                        />
                    ) : null}
                    {showOrganize ? (
                        <MenuButton
                            icon={<AlignVerticalJustifyStart className="size-4" />}
                            label={t("canvas.contextMenu.organize", { count: organizeCount })}
                            onClick={() => {
                                onOrganizeSelected?.();
                                onClose();
                            }}
                        />
                    ) : null}
                    {showSaveAsCanvas ? (
                        <MenuButton
                            icon={<FolderOutput className="size-4" />}
                            label={t("canvas.contextMenu.saveAsCanvas", { count: saveAsCanvasCount })}
                            onClick={() => {
                                onBeforeAction?.();
                                onSaveAsCanvas?.();
                                onClose();
                            }}
                        />
                    ) : null}
                    {showAddToCanvas ? (
                        <MenuButton
                            icon={<FolderInput className="size-4" />}
                            label={t("canvas.contextMenu.addToCanvas", { count: addToCanvasCount })}
                            onClick={() => {
                                onBeforeAction?.();
                                onAddToCanvas?.();
                                onClose();
                            }}
                        />
                    ) : null}
                    {showScriptAssetShare ? (
                        <MenuButton
                            icon={<Link2 className="size-4" />}
                            label={t("canvas.contextMenu.scriptAssetShare", { count: scriptAssetShareCount })}
                            onClick={() => {
                                onBeforeAction?.();
                                onScriptAssetShare?.();
                                onClose();
                            }}
                        />
                    ) : null}
                    {showH3Optimize ? (
                        <MenuButton
                            icon={<WandSparkles className="size-4" />}
                            label={t("canvas.contextMenu.h3Optimize", { count: h3OptimizeCount })}
                            onClick={() => {
                                onBeforeAction?.();
                                onH3OptimizeSelected?.();
                                onClose();
                            }}
                        />
                    ) : null}
                    {/* 《长安异闻录》格式（用户 2026-11-23 晚间第 03 条）：紧跟 h3 优化 —— 同是「整批提示词格式转换」类动作。
                        「【资产锁定】」块不参与转换（发送前摘出、转完接回）。 */}
                    {showChanganFormat ? (
                        <MenuButton
                            icon={<ScrollText className="size-4" />}
                            label={t("canvas.contextMenu.changanFormat", { count: changanFormatCount })}
                            onClick={() => {
                                onBeforeAction?.();
                                onChanganFormatSelected?.();
                                onClose();
                            }}
                        />
                    ) : null}
                    {showScheme04Format ? (
                        <MenuButton
                            icon={<Clapperboard className="size-4" />}
                            label={t("canvas.contextMenu.scheme04Format", { count: scheme04FormatCount })}
                            onClick={() => {
                                onBeforeAction?.();
                                onScheme04FormatSelected?.();
                                onClose();
                            }}
                        />
                    ) : null}
                    {/* AB镜格式转换（用户 2026-12-07）：与脚本生成器勾选「AB镜格式」同一套六段式，
                        纯函数直出、不调模型；资产锁定只写「谁＋锁什么」，不再二次描述长相穿搭。
                        🔴 永远显示（视频节点），不可用时置灰并给出原因，别再整块消失。 */}
                    {showAbShotFormat ? (
                        <MenuButton
                            icon={<Film className="size-4" />}
                            label={abShotFormatCount > 1 ? t("canvas.contextMenu.abShotFormat", { count: abShotFormatCount }) : t("canvas.contextMenu.abShotFormatNoCount")}
                            title={abShotFormatEnabled ? t("canvas.contextMenu.abShotFormatHint") : t("canvas.contextMenu.abShotFormatDisabled")}
                            disabled={!abShotFormatEnabled}
                            onClick={() => {
                                onBeforeAction?.();
                                onAbShotFormatSelected?.();
                                onClose();
                            }}
                        />
                    ) : null}
                    {/* 转为 muse 格式（用户 2026-12-29）：与 AB 镜 / 长安 / 方案04 同款确定性直出，
                        把提示词正文重排成第五套 muse 长视频脚本（### 视频N + 参考生视频 + 共享环境与光线 + 时间轴 + Negative prompt），
                        不调模型、点完立即生效；【资产锁定】块不参与转换。 */}
                    {showMuseFormat ? (
                        <MenuButton
                            icon={<Clapperboard className="size-4" />}
                            label={museFormatCount > 1 ? t("canvas.contextMenu.museFormat", { count: museFormatCount }) : t("canvas.contextMenu.museFormatNoCount")}
                            title={t("canvas.contextMenu.museFormatHint")}
                            onClick={() => {
                                onBeforeAction?.();
                                onMuseFormatSelected?.();
                                onClose();
                            }}
                        />
                    ) : null}
                </div>
            ) : null}
            {/* Type conversion is a structural node operation, not a tool: it stays out of the
                reorderable list (and its saved order) and sits above it. A video node has two
                targets (图像 / MochiAni), so this renders one item per target in declared order. */}
            {convertTargets.length && onConvertType && node ? (
                <div className="mb-1 border-b pb-1" style={{ borderColor: theme.toolbar.border }}>
                    {convertTargets.map((target) => {
                        /** 多选时把「这次会有几个节点被转」标出来；单选不显示数量。 */
                        const count = convertCounts?.[target] || 0;
                        return (
                            <MenuButton
                                key={target}
                                icon={
                                    target === CanvasNodeType.Video ? (
                                        <Video className="size-4" />
                                    ) : target === CanvasNodeType.Mochiani ? (
                                        <Clapperboard className="size-4" />
                                    ) : (
                                        <ImageIcon className="size-4" />
                                    )
                                }
                                label={`${t(CONVERT_LABEL_KEYS[target] || "canvas.controls.convertToImage")}${count > 1 ? t("canvas.controls.convertCountSuffix", { count }) : ""}`}
                                onClick={() => {
                                    // Close an open fullscreen preview first: it is showing the payload of the
                                    // type we are about to leave.
                                    onBeforeAction?.();
                                    onConvertType(node, target);
                                    onClose();
                                }}
                            />
                        );
                    })}
                </div>
            ) : null}
            {/* 替换首图 / 替换视频：结构操作（同「转换为 XX」一样不进可排序工具列表）。
                候选 = 连进来的链接图或链接视频；多份时由弹窗挑一份，原媒体进节点历史。 */}
            {node?.type === CanvasNodeType.Image && replacePrimaryCount > 0 && onReplacePrimaryImage ? (
                <div className="mb-1 border-b pb-1" style={{ borderColor: theme.toolbar.border }}>
                    <MenuButton
                        icon={<Replace className="size-4" />}
                        label={t("canvas.contextMenu.replacePrimary", { count: replacePrimaryCount })}
                        onClick={() => {
                            onBeforeAction?.();
                            onReplacePrimaryImage();
                            onClose();
                        }}
                    />
                </div>
            ) : null}
            {node?.type === CanvasNodeType.Video && replaceVideoCount > 0 && onReplaceVideo ? (
                <div className="mb-1 border-b pb-1" style={{ borderColor: theme.toolbar.border }}>
                    <MenuButton
                        icon={<Replace className="size-4" />}
                        label={t("canvas.contextMenu.replaceVideo", { count: replaceVideoCount })}
                        onClick={() => {
                            onBeforeAction?.();
                            onReplaceVideo();
                            onClose();
                        }}
                    />
                </div>
            ) : null}
            {canReorder ? (
                <div className="px-3 pb-1 pt-1.5 text-[10px] opacity-45">{t("canvas.contextMenu.reorderHint")}</div>
            ) : null}
            {orderedTools.map((tool) => {
                const dragging = toolDrag.draggingId === tool.id;
                const isDropTarget = toolDrag.dragOverId === tool.id && Boolean(toolDrag.draggingId);
                return (
                <div
                    key={tool.id}
                    {...toolDrag.rowProps(tool.id)}
                    className={`flex items-stretch ${dragging ? "opacity-45" : ""} ${isDropTarget ? "bg-sky-500/10" : ""}`}
                >
                    {canReorder ? (
                        <span
                            className="inline-flex shrink-0 cursor-grab items-center self-stretch px-2 opacity-45 transition hover:opacity-90 active:cursor-grabbing"
                            title={t("canvas.contextMenu.dragHandle")}
                            aria-label={t("canvas.contextMenu.dragHandle")}
                            {...toolDrag.handleProps(tool.id)}
                        >
                            <GripVertical className="size-3.5" />
                        </span>
                    ) : null}
                    <MenuButton
                        icon={tool.icon}
                        label={tool.label}
                        active={tool.active}
                        danger={tool.danger}
                        onClick={() => {
                            if (toolDrag.draggingId) return;
                            tool.onClick();
                        }}
                    />
                </div>
                );
            })}
        </div>
    );

    if (elevated && typeof document !== "undefined") {
        return createPortal(menuNode, document.body);
    }

    return menuNode;
}

function MenuButton({
    icon,
    label,
    onClick,
    danger = false,
    active = false,
    disabled = false,
    title,
}: {
    icon: ReactNode;
    label: string;
    onClick?: () => void;
    danger?: boolean;
    active?: boolean;
    /** 置灰但仍显示：用于「这条视频暂时没法转 AB 镜」这类**选项必须看得见**的入口。 */
    disabled?: boolean;
    title?: string;
}) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];

    return (
        <button
            type="button"
            disabled={disabled}
            title={title}
            aria-disabled={disabled}
            className={`flex min-w-0 flex-1 items-center gap-2 px-3 py-2 text-left text-xs transition-colors [&_svg]:size-4 ${disabled ? "cursor-not-allowed opacity-40 hover:opacity-40" : "hover:opacity-80"} ${active ? "opacity-100" : ""}`}
            style={{ color: danger ? "#f87171" : theme.node.text, background: active ? `${theme.node.fill}` : undefined }}
            onClick={disabled ? undefined : onClick}
        >
            {icon}
            <span>{label}</span>
        </button>
    );
}
