import { useEffect, useRef, useState, useSyncExternalStore, type ClipboardEvent as ReactClipboardEvent } from "react";
import { createPortal } from "react-dom";
import { App, Button, Input, Modal } from "antd";
import type { TextAreaRef } from "antd/es/input/TextArea";
import { Clapperboard, LoaderCircle, Minus, Plus, ScrollText, ShieldCheck, SquarePen, WandSparkles } from "lucide-react";
import { useTranslation } from "react-i18next";

import { insertTextIntoInputElement, readClipboardEventText } from "@/lib/canvas/clipboard-paste";
import { EDIT_PROMPT_SYSTEM, buildEditPromptUserMessage, finalizeEditedPrompt } from "@/lib/canvas/edit-prompt";
import { getH3OptimizeQueueState, startH3OptimizeQueue, stopH3OptimizeQueue, subscribeH3OptimizeQueue } from "@/lib/canvas/h3-optimize-runner";
import { convertPromptToChanganFormatDeterministic, convertPromptToScheme04FormatDeterministic } from "@/lib/canvas/prompt-format-rearrange";
import { splitChanganAssetLockBlock } from "@/lib/canvas/changan-prompt-format";
import type { AiConfig } from "@/stores/use-config-store";
import { ModelPicker } from "@/components/model-picker";
import { useTextFindReplace } from "./canvas-text-find-replace";
import { CanvasTextPromptPicker } from "./canvas-text-prompt-picker";
import { DEFAULT_CANVAS_FONT_SIZE } from "@/constant/canvas";
import { CameraMoveMentionGrid } from "@/components/canvas/canvas-camera-move-mention-grid";
import { cameraMoveIdFromMention, cameraMoveMentionReferences } from "@/lib/canvas/camera-move-mentions";
import type { CanvasResourceReference } from "@/lib/canvas/canvas-resource-references";
import { canvasThemes } from "@/lib/canvas-theme";
import { useThemeStore } from "@/stores/use-theme-store";

const MIN_FONT_SIZE = 10;
const MAX_FONT_SIZE = 48;
const FONT_SIZE_STEP = 2;

/**
 * 「h3 提示词优化」入口配置 —— 图片 / 视频提示词放大窗、文本节点双击编辑窗都会传。
 *
 * `config` 是 **capability=text** 的配置（模型单独选，默认跟 `config.textModel` 走），
 * `systemPrompt` 已经是技能库 / 词库里的正文，弹窗自己不碰技能解析。
 */
export type CanvasTextEditDialogH3Optimize = {
    config: AiConfig;
    systemPrompt: string;
    /** 来源标题（技能名 / 词条名），显示在按钮旁 */
    sourceTitle: string;
    /** 命中技能库还是回落词库 —— 决定提示文案 */
    fromSkill: boolean;
    /**
     * 这条提示词属于哪个节点 —— 后台队列按 `field` 回写，**弹窗关掉也照样写完**。
     * （用户 2026-11-07：点了优化就只能干等，别的什么都干不了。）
     */
    job: { id: string; title: string; field: "prompt" | "composerContent" };
    /** 每转出一点就写回节点；由提示词面板提供（它同时会把自己的 `prompt` state 一起更新） */
    applyOptimized: (text: string) => void;
};

/**
 * 「违规优化」入口配置 —— 生图 / 生视频放大窗与文本双击编辑窗共用。
 *
 * 与 h3 的区别（用户 2026-11-11 第 01 条）：
 *  - instruction 只来自**词库**那条「--------------提示词---违规优化-------------」；
 *  - 模型不给选，**恒跟随偏好里的文本模型**（`config.textModel`）。
 *
 * 请求走同一个后台队列（`kind: "violation"`）；多节点可并行，同节点同时只跑一条。
 */
export type CanvasTextEditDialogViolationOptimize = {
    /** capability=text 的配置（模型已经带好 = 偏好里的文本模型） */
    config: AiConfig;
    systemPrompt: string;
    /** 词条标题，显示「词库「…」」 */
    sourceTitle: string;
    /** true = 命中用户词库；false = 用了内置兜底文案 */
    fromLibrary: boolean;
    job: { id: string; title: string; field: "prompt" | "composerContent" };
    applyOptimized: (text: string) => void;
};

/**
 * 「编辑提示词」入口配置 —— 生图 / 生视频放大窗与文本双击编辑窗共用（用户 2026-11-11 第 01 条）。
 *
 * 与前两条的区别：
 *  - 指令是**内置**的（`EDIT_PROMPT_SYSTEM`），不走技能库也不走词库 —— 用户要的是「照我说的改」；
 *  - 用户先填一段**反馈**（修改意见），点「执行」才发请求；
 *  - 模型不给选，**恒跟随偏好里的文本模型**（`config.textModel`）；
 *  - 要求「保持原文本架构、不加注解备注」，输出的清洗走 `finalizeEditedPrompt`。
 *
 * 同样跑后台队列（`kind: "edit"`），关掉弹窗也会把结果写回节点。
 */
export type CanvasTextEditDialogPromptEdit = {
    /** capability=text 的配置（模型已经带好 = 偏好里的文本模型） */
    config: AiConfig;
    /** 只读展示用：偏好里的文本模型名 */
    modelName: string;
    job: { id: string; title: string; field: "prompt" | "composerContent" };
    applyOptimized: (text: string) => void;
};

/**
 * 「《长安异闻录》格式」入口配置 —— 生图 / 生视频放大窗与文本双击编辑窗共用（用户 2026-11-23）。
 * 2026-12-21 起改**确定性重排**（与 AB 镜同款纯函数直出，不调模型），不再需要模型配置。
 */
export type CanvasTextEditDialogChanganFormat = {
    job: { id: string; title: string; field: "prompt" | "composerContent" };
    applyOptimized: (text: string) => void;
};

/** 「转为方案04格式」—— 视频节点提示词编辑窗（确定性重排，同长安）。 */
export type CanvasTextEditDialogScheme04Format = {
    job: { id: string; title: string; field: "prompt" | "composerContent" };
    applyOptimized: (text: string) => void;
};

type CanvasTextEditDialogProps = {
    open: boolean;
    value: string;
    title?: string;
    placeholder?: string;
    fontSize?: number;
    readOnly?: boolean;
    onFontSizeChange?: (fontSize: number) => void;
    /** 传了才显示「h3 提示词优化」那一行。 */
    h3Optimize?: CanvasTextEditDialogH3Optimize | null;
    /** 传了才显示「违规优化」那一行（模型固定跟随偏好里的文本模型）。 */
    violationOptimize?: CanvasTextEditDialogViolationOptimize | null;
    /** 传了才显示「编辑提示词」那一行（按用户反馈增量改，模型固定跟随偏好里的文本模型）。 */
    promptEdit?: CanvasTextEditDialogPromptEdit | null;
    /** 传了才显示「长安异闻录格式」那一行（转 14 章节模板，模型固定跟随偏好里的文本模型）。 */
    changanFormat?: CanvasTextEditDialogChanganFormat | null;
    /** 传了才显示「转为方案04格式」（视频节点；【资产锁定】不参与转换）。 */
    scheme04Format?: CanvasTextEditDialogScheme04Format | null;
    /** 图片 / 视频提示词放大窗：输入 @ 可把运镜说明插到光标处。 */
    cameraMoveMentions?: boolean;
    onClose: () => void;
    onSave?: (content: string) => void;
};

export function CanvasTextEditDialog({ open, value, title, placeholder, fontSize, readOnly = false, onFontSizeChange, h3Optimize = null, violationOptimize = null, promptEdit = null, changanFormat = null, scheme04Format = null, cameraMoveMentions = false, onClose, onSave }: CanvasTextEditDialogProps) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const [cameraMention, setCameraMention] = useState<{ start: number; query: string } | null>(null);
    const [cameraMentionIndex, setCameraMentionIndex] = useState(0);
    const cameraMoves = cameraMoveMentionReferences();
    const cameraMentionCandidates = cameraMention
        ? cameraMoves.filter((item) => {
              const query = cameraMention.query.trim().toLowerCase();
              if (!query) return true;
              return `${item.label} ${item.title} ${item.text || ""}`.toLowerCase().includes(query);
          })
        : [];
    const { t } = useTranslation();
    const { message } = App.useApp();
    const textAreaRef = useRef<TextAreaRef>(null);
    const draftRef = useRef(value);
    const [draft, setDraft] = useState(value);
    const [localFontSize, setLocalFontSize] = useState(Math.max(MIN_FONT_SIZE, Math.min(MAX_FONT_SIZE, fontSize || DEFAULT_CANVAS_FONT_SIZE)));
    const resolvedFontSize = onFontSizeChange
        ? Math.max(MIN_FONT_SIZE, Math.min(MAX_FONT_SIZE, fontSize || DEFAULT_CANVAS_FONT_SIZE))
        : localFontSize;

    // h3 提示词优化：模型可单独选（空 = 用默认文本模型）。
    // ⚠️ 真正的请求跑在 `lib/canvas/h3-optimize-runner.ts` 的**后台队列**里：点一下就开始，
    // 弹窗随手关掉（或去点别的节点）也不中断，结果按 `h3Optimize.job.field` 写回节点。
    // 这里只是订阅流式正文，让「弹窗还开着」的那段时间能看到文字在长。
    const [optimizeModel, setOptimizeModel] = useState("");
    const queue = useSyncExternalStore(subscribeH3OptimizeQueue, getH3OptimizeQueueState);
    const findQueueItem = (id: string) => (id ? queue.items.find((item) => item.id === id) : undefined);
    /** 本节点这条 kind 是否在排队 / 执行（多节点可并行，按 items.kind + id 认）。 */
    const isJobActive = (id: string, kind: NonNullable<typeof queue.currentKind> | "h3" | "violation" | "edit" | "changan" | "scheme04") => {
        if (!queue.running || !id) return false;
        const item = findQueueItem(id);
        if (item) {
            if (item.kind && item.kind !== kind) return false;
            return item.status === "running" || item.status === "pending";
        }
        // 兼容旧快照（还没 items.kind 时）：回落到 currentId + currentKind。
        return queue.currentKind === kind && queue.currentId === id;
    };
    /** 本节点已有任意优化在跑（同 id）—— 再开别的 kind 会被队列按 id 拒掉，按钮也别让点。 */
    const isNodeOccupied = (id: string) => {
        if (!queue.running || !id) return false;
        const item = findQueueItem(id);
        if (item) return item.status === "running" || item.status === "pending";
        return queue.currentId === id;
    };
    const canH3Optimize = Boolean(h3Optimize && h3Optimize.systemPrompt.trim() && !readOnly);
    const h3JobId = h3Optimize?.job.id || "";
    /** kind 一起判：多节点可并行；同节点占用中则按钮改停 / 禁用。 */
    const h3Running = isJobActive(h3JobId, "h3");
    const h3BlockedByOtherKind = Boolean(h3JobId) && isNodeOccupied(h3JobId) && !h3Running;
    const h3Item = findQueueItem(h3JobId);
    const h3Error = h3Running ? h3Item?.error || queue.currentError : "";

    // 「违规优化」：指令来自词库，模型不给选（恒跟 config.textModel）。
    const canViolationOptimize = Boolean(violationOptimize && violationOptimize.systemPrompt.trim() && !readOnly);
    const violationJobId = violationOptimize?.job.id || "";
    const violationRunning = isJobActive(violationJobId, "violation");
    const violationBlockedByOtherKind = Boolean(violationJobId) && isNodeOccupied(violationJobId) && !violationRunning;
    const violationItem = findQueueItem(violationJobId);
    const violationError = violationRunning ? violationItem?.error || queue.currentError : "";
    const violationModel = String(violationOptimize?.config.textModel || violationOptimize?.config.model || "").trim();

    // 「编辑提示词」：用户填反馈 → 点执行。模型不给选（恒跟偏好里的文本模型）。
    const canPromptEdit = Boolean(promptEdit && !readOnly);
    const promptEditJobId = promptEdit?.job.id || "";
    const promptEditRunning = isJobActive(promptEditJobId, "edit");
    const promptEditBlockedByOtherKind = Boolean(promptEditJobId) && isNodeOccupied(promptEditJobId) && !promptEditRunning;
    const promptEditItem = findQueueItem(promptEditJobId);
    const promptEditError = promptEditRunning ? promptEditItem?.error || queue.currentError : "";
    const [promptEditOpen, setPromptEditOpen] = useState(false);
    const [promptEditFeedback, setPromptEditFeedback] = useState("");

    // 「长安异闻录格式」/「转为方案04格式」：2026-12-21 起改确定性重排（纯函数直出，不调模型），
    // 不再订阅后台队列 —— 点一下立即改写编辑区，结果同步写回节点。
    const canChanganFormat = Boolean(changanFormat && !readOnly);
    const canScheme04Format = Boolean(scheme04Format && !readOnly);

    /** 任意一条优化正在转**这个**节点 —— 流式正文都要同步进编辑区。 */
    const anyRunningHere = h3Running || violationRunning || promptEditRunning;
    const streamingTextHere =
        (h3Running && (h3Item?.text || queue.currentText)) ||
        (violationRunning && (violationItem?.text || queue.currentText)) ||
        (promptEditRunning && (promptEditItem?.text || queue.currentText)) ||
        "";

    draftRef.current = draft;

    const writeDraft = (text: string) => {
        draftRef.current = text;
        setDraft(text);
    };

    // 队列正在转这一条 → 流式正文同步进编辑区（关掉弹窗后改由 `applyOptimized` 写节点）。
    useEffect(() => {
        if (!anyRunningHere || !streamingTextHere) return;
        draftRef.current = streamingTextHere;
        setDraft(streamingTextHere);
    }, [anyRunningHere, streamingTextHere]);

    // 只在「打开瞬间」同步外部 value，避免打开后父级回写冲掉弹窗内粘贴内容。
    useEffect(() => {
        if (!open) return;
        setDraft(value);
        draftRef.current = value;
        setLocalFontSize(Math.max(MIN_FONT_SIZE, Math.min(MAX_FONT_SIZE, fontSize || DEFAULT_CANVAS_FONT_SIZE)));
        // 每次打开都收起「编辑提示词」的反馈框、清掉上一次的意见（换节点时别带着别人的意见发出去）。
        setPromptEditOpen(false);
        setPromptEditFeedback("");
        // eslint-disable-next-line react-hooks/exhaustive-deps -- sync once per open
    }, [open]);

    const runH3Optimize = () => {
        if (!h3Optimize || !canH3Optimize) return;
        // 正在转这一条 → 再点 = 停止（队列停在当前这条，已经写进节点的内容保留）。
        if (h3Running) {
            stopH3OptimizeQueue();
            return;
        }
        const original = draftRef.current;
        if (!original.trim()) return;
        const model = optimizeModel.trim() || h3Optimize.config.textModel || h3Optimize.config.model;
        void startH3OptimizeQueue({
            jobs: [{ ...h3Optimize.job, text: original }],
            config: { ...h3Optimize.config, model },
            systemPrompt: h3Optimize.systemPrompt,
            kind: "h3",
            onApply: (_target, text) => h3Optimize.applyOptimized(text),
        });
    };

    /**
     * 违规优化：用词库那条 instruction 把当前内容改写成能过审的版本。
     * 模型不选、恒跟偏好里的文本模型；同样跑后台队列，关窗也会写完。
     */
    const runViolationOptimize = () => {
        if (!violationOptimize || !canViolationOptimize) return;
        if (violationRunning) {
            stopH3OptimizeQueue();
            return;
        }
        const original = draftRef.current;
        if (!original.trim()) return;
        void startH3OptimizeQueue({
            jobs: [{ ...violationOptimize.job, text: original }],
            config: { ...violationOptimize.config, model: violationModel || violationOptimize.config.model },
            systemPrompt: violationOptimize.systemPrompt,
            kind: "violation",
            onApply: (_target, text) => violationOptimize.applyOptimized(text),
        });
    };

    /**
     * 「编辑提示词」：把「原提示词 + 用户填的修改意见」发给模型，做**增量**改写。
     *
     * 三条约束（用户 2026-11-11 第 01 条原话）：
     *  - 模型恒跟偏好里的文本模型 → 不给 `ModelPicker`，`config.model` 已经在面板侧换成 `textModel`；
     *  - 保持原文本架构 → 指令是内置的 `EDIT_PROMPT_SYSTEM`（结构锁定 + 只改点名处）；
     *  - 不要多余注解备注 → 输出再走 `finalizeEditedPrompt`（剥首部客套 / 尾部注释 / 代码围栏）。
     */
    const runPromptEdit = () => {
        if (!promptEdit || !canPromptEdit) return;
        if (promptEditRunning) {
            stopH3OptimizeQueue();
            return;
        }
        if (promptEditBlockedByOtherKind) {
            message.warning(t("canvas.h3Optimize.busyNode"));
            return;
        }
        const original = draftRef.current;
        const feedback = promptEditFeedback.trim();
        if (!original.trim() || !feedback) return;
        void startH3OptimizeQueue({
            jobs: [{ ...promptEdit.job, text: original, feedback }],
            config: promptEdit.config,
            systemPrompt: EDIT_PROMPT_SYSTEM,
            kind: "edit",
            buildUserMessage: (job) => buildEditPromptUserMessage(job.text, String(job.feedback || "")),
            transform: finalizeEditedPrompt,
            onApply: (_target, text) => promptEdit.applyOptimized(text),
        }).then((result) => {
            if (!result.started && result.reason === "busy") message.warning(t("canvas.h3Optimize.busyNode"));
        });
    };

    /**
     * 「《长安异闻录》格式」：**确定性重排**（2026-12-21，用户：转 AB 镜很快，这两个怎么还要生成？）。
     * 纯函数直出不调模型：解析编辑区里的标签 / 对白 / 镜头块，按 13 章节模板重排，
     * 内容零生成零改写，点完立即改写编辑区并同步写回节点（经 `applyOptimized`）。
     * 「【资产锁定】」块不参与转换、转完原样接回最前（由重排函数内部处理）。
     */
    const runChanganFormat = () => {
        if (!changanFormat || !canChanganFormat) return;
        const original = draftRef.current;
        if (!splitChanganAssetLockBlock(original).rest.trim()) {
            message.warning(t("canvas.textEditDialog.changanFormatEmptyBody"));
            return;
        }
        const text = convertPromptToChanganFormatDeterministic(original);
        if (!text || text === original) return;
        writeDraft(text);
        changanFormat.applyOptimized(text);
    };

    /** 「转为方案04格式」：确定性重排（同长安），多镜连续片段 + 末尾合规尾巴与铺链路同文。 */
    const runScheme04Format = () => {
        if (!scheme04Format || !canScheme04Format) return;
        const original = draftRef.current;
        if (!splitChanganAssetLockBlock(original).rest.trim()) {
            message.warning(t("canvas.textEditDialog.scheme04FormatEmptyBody"));
            return;
        }
        const text = convertPromptToScheme04FormatDeterministic(original);
        if (!text || text === original) return;
        writeDraft(text);
        scheme04Format.applyOptimized(text);
    };

    const findReplace = useTextFindReplace({
        value: draft,
        onChange: setDraft,
        getTarget: () => textAreaRef.current?.resizableTextArea?.textArea || null,
        readOnly,
        resetKey: open,
    });

    const insertCameraMove = (promptText: string) => {
        if (!cameraMention) return;
        const area = textAreaRef.current?.resizableTextArea?.textArea;
        const end = area?.selectionStart ?? draft.length;
        const insertText = `${promptText} `;
        const next = `${draft.slice(0, cameraMention.start)}${insertText}${draft.slice(end)}`;
        draftRef.current = next;
        setDraft(next);
        setCameraMention(null);
        requestAnimationFrame(() => {
            area?.focus();
            try {
                area?.setSelectionRange(cameraMention.start + insertText.length, cameraMention.start + insertText.length);
            } catch {
                // ignore
            }
        });
    };

    const handleSave = () => {
        onSave?.(draft);
        onClose();
    };

    const adjustFontSize = (delta: number) => {
        const next = Math.max(MIN_FONT_SIZE, Math.min(MAX_FONT_SIZE, resolvedFontSize + delta));
        if (next === resolvedFontSize) return;
        if (onFontSizeChange) onFontSizeChange(next);
        else setLocalFontSize(next);
    };

    const handlePaste = (event: ReactClipboardEvent<HTMLTextAreaElement>) => {
        // 全程自己写入：不依赖原生插入（受控 TextArea + 画布 window paste 抢事件时更稳）。
        event.preventDefault();
        event.stopPropagation();
        if (readOnly) return;
        const text = readClipboardEventText(event.clipboardData);
        if (!text) return;
        const area = textAreaRef.current?.resizableTextArea?.textArea || event.currentTarget;
        const current = draftRef.current;
        const { next, caret } = insertTextIntoInputElement(area, text, current);
        draftRef.current = next;
        setDraft(next);
        requestAnimationFrame(() => {
            area.focus();
            try {
                area.setSelectionRange(caret, caret);
            } catch {
                // ignore
            }
        });
    };

    return createPortal(
        <div
            data-canvas-shortcuts-ignore
            data-canvas-text-edit-dialog
            onMouseDown={(event) => event.stopPropagation()}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => event.stopPropagation()}
            onPaste={(event) => {
                // 焦点落在弹窗容器而不是 textarea 时（antd focus trap），仍把文字写进编辑区。
                if (readOnly) return;
                const target = event.target;
                if (target instanceof HTMLTextAreaElement || target instanceof HTMLInputElement) return;
                event.preventDefault();
                event.stopPropagation();
                const text = readClipboardEventText(event.clipboardData);
                if (!text) return;
                const area = textAreaRef.current?.resizableTextArea?.textArea;
                if (!area) {
                    const next = `${draftRef.current}${text}`;
                    draftRef.current = next;
                    setDraft(next);
                    return;
                }
                area.focus();
                const current = draftRef.current;
                const { next, caret } = insertTextIntoInputElement(area, text, current);
                draftRef.current = next;
                setDraft(next);
                requestAnimationFrame(() => {
                    try {
                        area.setSelectionRange(caret, caret);
                    } catch {
                        // ignore
                    }
                });
            }}
            onKeyDown={(event) => findReplace.handleShortcutKeyDown(event)}
        >
            <Modal
                title={title || (readOnly ? t("canvas.chat.viewMessageTitle") : t("canvas.nodeToolbar.editTextTitle"))}
                open={open}
                onCancel={onClose}
                onOk={readOnly ? onClose : handleSave}
                okText={readOnly ? t("common.close") : t("common.save")}
                cancelText={t("common.cancel")}
                centered
                width={readOnly ? 900 : 720}
                zIndex={4000}
                destroyOnHidden
                getContainer={false}
                mask={{ closable: true }}
                afterOpenChange={(visible) => {
                    if (!visible) return;
                    // 打开后强制聚焦编辑区，避免 Ctrl+V 打在 mask/wrap 上。
                    window.setTimeout(() => {
                        const area = textAreaRef.current?.resizableTextArea?.textArea;
                        area?.focus();
                        if (!readOnly && area) {
                            const end = area.value.length;
                            try {
                                area.setSelectionRange(end, end);
                            } catch {
                                // ignore
                            }
                        }
                    }, 0);
                }}
                footer={
                    readOnly
                        ? [
                              <Button key="close" type="primary" onClick={onClose}>
                                  {t("common.close")}
                              </Button>,
                          ]
                        : [
                              <Button key="cancel" onClick={onClose}>
                                  {t("common.cancel")}
                              </Button>,
                              <Button key="save" type="primary" onClick={handleSave}>
                                  {t("common.save")}
                              </Button>,
                          ]
                }
            >
                <div className="mb-3 flex items-center justify-between gap-2">
                    <span className="text-xs text-stone-500">
                        {readOnly ? t("canvas.chat.viewMessageHint") : t("canvas.textPromptLibrary.hint")}
                    </span>
                    <div className="flex items-center gap-2">
                        {/* 字数统计（用户 2026-11-24）：双击最大化弹窗实时显示编辑区文字数量。
                            `draft` 随输入 / 粘贴 / 优化流式回写一起更新，包括只读查看模式。 */}
                        <span
                            className="shrink-0 rounded-full border border-stone-200 px-2.5 py-0.5 text-[11px] font-medium tabular-nums text-stone-500 dark:border-stone-700 dark:text-stone-400"
                            title={t("canvas.textEditDialog.charCountTitle")}
                        >
                            {t("canvas.textEditDialog.charCount", { count: draft.length })}
                        </span>
                        {findReplace.toggle}
                        <div className="inline-flex items-center gap-0.5 rounded-full border border-stone-200 px-1 py-0.5 dark:border-stone-700">
                            <button
                                type="button"
                                className="grid size-6 place-items-center rounded-full opacity-80 transition hover:opacity-100 disabled:opacity-35"
                                disabled={resolvedFontSize <= MIN_FONT_SIZE}
                                title={t("canvas.nodeToolbar.decreaseFont")}
                                aria-label={t("canvas.nodeToolbar.decreaseFont")}
                                onClick={() => adjustFontSize(-FONT_SIZE_STEP)}
                            >
                                <Minus className="size-3" />
                            </button>
                            <span className="min-w-7 text-center text-[10px] font-medium tabular-nums opacity-70">{resolvedFontSize}</span>
                            <button
                                type="button"
                                className="grid size-6 place-items-center rounded-full opacity-80 transition hover:opacity-100 disabled:opacity-35"
                                disabled={resolvedFontSize >= MAX_FONT_SIZE}
                                title={t("canvas.nodeToolbar.increaseFont")}
                                aria-label={t("canvas.nodeToolbar.increaseFont")}
                                onClick={() => adjustFontSize(FONT_SIZE_STEP)}
                            >
                                <Plus className="size-3" />
                            </button>
                        </div>
                        {readOnly ? null : (
                            <CanvasTextPromptPicker size="small" className="inline-flex h-7 items-center gap-1 rounded-full border border-stone-200 px-2.5 text-xs font-medium dark:border-stone-700" onSelect={(prompt) => setDraft(prompt.content)} />
                        )}
                    </div>
                </div>

                {findReplace.panel ? <div className="mb-3">{findReplace.panel}</div> : null}

                {/* h3 提示词优化：技能正文当 system、当前编辑内容当 user，模型可单独选（默认文本模型）。
                    点一下就开始，任务跑在后台队列里 —— 这个弹窗随手关掉也不会中断，结果直接写回节点。 */}
                {canH3Optimize && h3Optimize ? (
                    <div className="mb-2 flex flex-wrap items-center gap-2 rounded-xl border border-stone-200 px-2 py-1.5 dark:border-stone-700" data-canvas-h3-optimize>
                        <Button
                            size="small"
                            type="primary"
                            ghost
                            className="!h-7 !shrink-0 !rounded-full !px-2.5"
                            icon={h3Running ? <LoaderCircle className="size-3.5 animate-spin" /> : <WandSparkles className="size-3.5" />}
                            disabled={h3BlockedByOtherKind || (!h3Running && !draft.trim())}
                            onClick={runH3Optimize}
                            title={t(h3Optimize.fromSkill ? "canvas.textEditDialog.h3OptimizeTitleSkill" : "canvas.textEditDialog.h3OptimizeTitleLibrary", { title: h3Optimize.sourceTitle })}
                        >
                            <span className="text-xs">{h3Running ? t("canvas.textEditDialog.h3OptimizeStop") : t("canvas.textEditDialog.h3Optimize")}</span>
                        </Button>
                        <span className="shrink-0 text-[11px] text-stone-500">{t("canvas.textEditDialog.h3OptimizeModel")}</span>
                        <ModelPicker
                            config={h3Optimize.config}
                            value={optimizeModel || h3Optimize.config.textModel}
                            onChange={setOptimizeModel}
                            capability="text"
                            className="max-w-[220px]"
                        />
                        <span className="min-w-0 flex-1 truncate text-[11px] text-stone-400">
                            {t(h3Optimize.fromSkill ? "canvas.textEditDialog.h3OptimizeSourceSkill" : "canvas.textEditDialog.h3OptimizeSourceLibrary", { title: h3Optimize.sourceTitle })}
                        </span>
                        {h3Running ? <span className="shrink-0 text-[11px] text-amber-600 dark:text-amber-400">{t("canvas.textEditDialog.h3OptimizeBackground")}</span> : null}
                        {h3Error ? <span className="max-w-full truncate text-[11px] text-red-500">{h3Error}</span> : null}
                    </div>
                ) : null}

                {/* 违规优化：instruction 来自词库「--------------提示词---违规优化-------------」，
                    模型固定跟随偏好里的文本模型（所以这里只有一个只读的模型名，不给选择器）。
                    同 h3 一样跑后台队列，关掉弹窗也会把结果写回节点。 */}
                {canViolationOptimize && violationOptimize ? (
                    <div className="mb-2 flex flex-wrap items-center gap-2 rounded-xl border border-stone-200 px-2 py-1.5 dark:border-stone-700" data-canvas-violation-optimize>
                        <Button
                            size="small"
                            type="primary"
                            ghost
                            className="!h-7 !shrink-0 !rounded-full !px-2.5"
                            icon={violationRunning ? <LoaderCircle className="size-3.5 animate-spin" /> : <ShieldCheck className="size-3.5" />}
                            disabled={violationBlockedByOtherKind || (!violationRunning && !draft.trim())}
                            onClick={runViolationOptimize}
                            title={t("canvas.textEditDialog.violationOptimizeTitle", { title: violationOptimize.sourceTitle })}
                        >
                            <span className="text-xs">{violationRunning ? t("canvas.textEditDialog.violationOptimizeStop") : t("canvas.textEditDialog.violationOptimize")}</span>
                        </Button>
                        <span className="shrink-0 text-[11px] text-stone-500">{t("canvas.textEditDialog.violationOptimizeModel")}</span>
                        <span className="shrink-0 text-[11px] tabular-nums text-stone-600 dark:text-stone-300">{violationModel || t("canvas.textEditDialog.violationOptimizeModelEmpty")}</span>
                        <span className="min-w-0 flex-1 truncate text-[11px] text-stone-400">
                            {violationOptimize.fromLibrary
                                ? t("canvas.textEditDialog.violationOptimizeSourceLibrary", { title: violationOptimize.sourceTitle })
                                : t("canvas.textEditDialog.violationOptimizeSourceBuiltin")}
                        </span>
                        {violationRunning ? <span className="shrink-0 text-[11px] text-amber-600 dark:text-amber-400">{t("canvas.textEditDialog.violationOptimizeBackground")}</span> : null}
                        {violationError ? <span className="max-w-full truncate text-[11px] text-red-500">{violationError}</span> : null}
                    </div>
                ) : null}

                {/* 编辑提示词（用户 2026-11-11 第 01 条）：点「编辑提示词」展开反馈框 → 填意见 → 点「执行」。
                    指令内置、模型恒跟偏好里的文本模型；要求保持原架构、不加注解备注。
                    同 h3 / 违规优化一样跑后台队列，关掉弹窗也会把结果写回节点。 */}
                {canPromptEdit && promptEdit ? (
                    <div className="mb-2 rounded-xl border border-stone-200 px-2 py-1.5 dark:border-stone-700" data-canvas-prompt-edit>
                        <div className="flex flex-wrap items-center gap-2">
                            <Button
                                size="small"
                                type="primary"
                                ghost
                                className="!h-7 !shrink-0 !rounded-full !px-2.5"
                                icon={<SquarePen className="size-3.5" />}
                                onClick={() => setPromptEditOpen((current) => !current)}
                                title={t("canvas.textEditDialog.promptEditTitle")}
                                aria-expanded={promptEditOpen}
                            >
                                <span className="text-xs">{t("canvas.textEditDialog.promptEdit")}</span>
                            </Button>
                            <span className="shrink-0 text-[11px] text-stone-500">{t("canvas.textEditDialog.promptEditModel")}</span>
                            <span className="shrink-0 text-[11px] tabular-nums text-stone-600 dark:text-stone-300">
                                {promptEdit.modelName || t("canvas.textEditDialog.promptEditModelEmpty")}
                            </span>
                            <span className="min-w-0 flex-1 truncate text-[11px] text-stone-400">
                                {promptEditOpen ? t("canvas.textEditDialog.promptEditHint") : t("canvas.textEditDialog.promptEditCollapsedHint")}
                            </span>
                            {promptEditRunning ? <span className="shrink-0 text-[11px] text-amber-600 dark:text-amber-400">{t("canvas.textEditDialog.h3OptimizeBackground")}</span> : null}
                            {promptEditError ? <span className="max-w-full truncate text-[11px] text-red-500">{promptEditError}</span> : null}
                        </div>
                        {promptEditOpen ? (
                            <div className="mt-1.5">
                                <Input.TextArea
                                    value={promptEditFeedback}
                                    rows={2}
                                    autoFocus
                                    className="font-mono"
                                    placeholder={t("canvas.textEditDialog.promptEditPlaceholder")}
                                    onChange={(event) => setPromptEditFeedback(event.target.value)}
                                    data-canvas-shortcuts-ignore
                                    data-canvas-text-input
                                />
                                <div className="mt-1.5 flex items-center justify-end gap-2">
                                    <Button size="small" className="!h-7 !shrink-0 !rounded-full !px-2.5" onClick={() => setPromptEditOpen(false)}>
                                        <span className="text-xs">{t("common.cancel")}</span>
                                    </Button>
                                    <Button
                                        size="small"
                                        type="primary"
                                        className="!h-7 !shrink-0 !rounded-full !px-2.5"
                                        icon={promptEditRunning ? <LoaderCircle className="size-3.5 animate-spin" /> : <SquarePen className="size-3.5" />}
                                        disabled={promptEditBlockedByOtherKind || (!promptEditRunning && (!promptEditFeedback.trim() || !draft.trim()))}
                                        onClick={runPromptEdit}
                                        title={t("canvas.textEditDialog.promptEditRunTitle")}
                                    >
                                        <span className="text-xs">{promptEditRunning ? t("canvas.textEditDialog.promptEditStop") : t("canvas.textEditDialog.promptEditRun")}</span>
                                    </Button>
                                </div>
                            </div>
                        ) : null}
                    </div>
                ) : null}

                {/* 长安异闻录格式（2026-12-21 起确定性重排）：点一下立即把当前内容转成 13 章节模板；
                    与 AB 镜同款纯函数直出、不调模型不排队；@图片N 资产锁定整段不参与转换。 */}
                {canChanganFormat && changanFormat ? (
                    <div className="mb-2 flex flex-wrap items-center gap-2 rounded-xl border border-stone-200 px-2 py-1.5 dark:border-stone-700" data-canvas-changan-format>
                        <Button
                            size="small"
                            type="primary"
                            ghost
                            className="!h-7 !shrink-0 !rounded-full !px-2.5"
                            icon={<ScrollText className="size-3.5" />}
                            disabled={!draft.trim()}
                            onClick={runChanganFormat}
                            title={t("canvas.textEditDialog.changanFormatTitle")}
                        >
                            <span className="text-xs">{t("canvas.textEditDialog.changanFormat")}</span>
                        </Button>
                        <span className="min-w-0 flex-1 truncate text-[11px] text-stone-400">
                            {t("canvas.textEditDialog.changanFormatInstantHint")}
                        </span>
                    </div>
                ) : null}

                {canScheme04Format && scheme04Format ? (
                    <div className="mb-2 flex flex-wrap items-center gap-2 rounded-xl border border-stone-200 px-2 py-1.5 dark:border-stone-700" data-canvas-scheme04-format>
                        <Button
                            size="small"
                            type="primary"
                            ghost
                            className="!h-7 !shrink-0 !rounded-full !px-2.5"
                            icon={<Clapperboard className="size-3.5" />}
                            disabled={!draft.trim()}
                            onClick={runScheme04Format}
                            title={t("canvas.textEditDialog.scheme04FormatTitle")}
                        >
                            <span className="text-xs">{t("canvas.textEditDialog.scheme04Format")}</span>
                        </Button>
                        <span className="min-w-0 flex-1 truncate text-[11px] text-stone-400">
                            {t("canvas.textEditDialog.scheme04FormatInstantHint")}
                        </span>
                    </div>
                ) : null}

                <Input.TextArea
                    ref={textAreaRef}
                    value={draft}
                    rows={readOnly ? 22 : 14}
                    autoFocus
                    readOnly={readOnly}
                    placeholder={placeholder || t("canvas.node.editTextPlaceholder")}
                    onChange={
                        readOnly
                            ? undefined
                            : (event) => {
                                  const next = event.target.value;
                                  setDraft(next);
                                  if (!cameraMoveMentions) return;
                                  const cursor = event.target.selectionStart || 0;
                                  const match = /(^|\s)@([^\s@]*)$/.exec(next.slice(0, cursor));
                                  if (!match) {
                                      setCameraMention(null);
                                      return;
                                  }
                                  setCameraMention({ start: cursor - match[2].length - 1, query: match[2] });
                                  setCameraMentionIndex(0);
                              }
                    }
                    onKeyDown={(event) => {
                        if (!cameraMoveMentions || !cameraMention || !cameraMentionCandidates.length) return;
                        if (event.key === "ArrowDown" || event.key === "ArrowRight") {
                            event.preventDefault();
                            setCameraMentionIndex((index) => (index + 1) % cameraMentionCandidates.length);
                            return;
                        }
                        if (event.key === "ArrowUp" || event.key === "ArrowLeft") {
                            event.preventDefault();
                            setCameraMentionIndex((index) => (index - 1 + cameraMentionCandidates.length) % cameraMentionCandidates.length);
                            return;
                        }
                        if (event.key === "Enter") {
                            event.preventDefault();
                            insertCameraMove(cameraMentionCandidates[Math.min(cameraMentionIndex, cameraMentionCandidates.length - 1)].text || "");
                            return;
                        }
                        if (event.key === "Escape") {
                            event.preventDefault();
                            setCameraMention(null);
                        }
                    }}
                    onCopy={(event) => event.stopPropagation()}
                    onCut={(event) => event.stopPropagation()}
                    onPaste={handlePaste}
                    className={`font-mono ${readOnly ? "cursor-text" : ""}`}
                    style={{ fontSize: `${resolvedFontSize}px`, lineHeight: `${Math.round(resolvedFontSize * 1.55)}px` }}
                    data-canvas-shortcuts-ignore
                    data-canvas-text-input
                />
                {cameraMoveMentions && cameraMention && cameraMentionCandidates.length ? (
                    <CameraMoveMentionOverlay
                        theme={theme}
                        references={cameraMentionCandidates}
                        activeId={cameraMoveIdFromMention(cameraMentionCandidates[Math.min(cameraMentionIndex, cameraMentionCandidates.length - 1)] || cameraMentionCandidates[0])}
                        anchor={textAreaRef.current?.resizableTextArea?.textArea?.getBoundingClientRect() || null}
                        onSelect={(reference) => insertCameraMove(reference.text || reference.label)}
                        onClose={() => setCameraMention(null)}
                    />
                ) : null}
            </Modal>
        </div>,
        document.body,
    );
}

function CameraMoveMentionOverlay({
    theme,
    references,
    activeId,
    anchor,
    onSelect,
    onClose,
}: {
    theme: (typeof canvasThemes)[keyof typeof canvasThemes];
    references: CanvasResourceReference[];
    activeId?: string;
    anchor: DOMRect | null;
    onSelect: (reference: CanvasResourceReference) => void;
    onClose: () => void;
}) {
    const width = Math.min(560, window.innerWidth - 16);
    const maxHeight = Math.min(420, window.innerHeight - 24);
    const gap = 8;
    const rect = anchor || new DOMRect(16, 16, 0, 0);
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
    const showAbove = rect.bottom + gap + maxHeight > window.innerHeight && rect.top - gap - Math.min(maxHeight, 240) >= 0;
    const top = showAbove ? Math.max(8, rect.top - gap - maxHeight) : Math.min(rect.bottom + gap, window.innerHeight - 80);

    return createPortal(
        <div
            data-canvas-resource-mention-menu="true"
            data-canvas-no-zoom
            className="fixed z-[4100] overflow-y-auto rounded-xl border p-3 shadow-2xl backdrop-blur-md"
            style={{ left, top, width, maxHeight, background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }}
            onPointerDown={(event) => event.stopPropagation()}
            onMouseDown={(event) => event.stopPropagation()}
            onClick={(event) => event.stopPropagation()}
            onWheel={(event) => event.stopPropagation()}
        >
            <CameraMoveMentionGrid references={references} activeId={activeId} theme={theme} onSelect={onSelect} onClose={onClose} />
        </div>,
        document.body,
    );
}
