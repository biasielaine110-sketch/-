import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import type { CSSProperties, KeyboardEvent, MouseEvent, PointerEvent } from "react";
import { createPortal } from "react-dom";
import { Image } from "antd";
import { FileText, Image as ImageIcon, Music2, Video } from "lucide-react";

import i18n from "@/i18n";
import { canvasThemes } from "@/lib/canvas-theme";
import { readClipboardEventText } from "@/lib/canvas/clipboard-paste";
import { imageReferenceAliases, parsePictureReferenceIndex } from "@/lib/image-reference-prompt";
import { isUsableMediaUrl } from "@/lib/object-url";
import { isImeComposing, isPlainEnterKey } from "@/lib/keyboard-event";
import { useThemeStore } from "@/stores/use-theme-store";
import type { CanvasResourceReference } from "@/lib/canvas/canvas-resource-references";
import { CameraMoveMentionGrid } from "@/components/canvas/canvas-camera-move-mention-grid";
import { cameraMoveIdFromMention, cameraMoveMentionReferences, isCameraMoveMention } from "@/lib/canvas/camera-move-mentions";
import { selectEditableRange } from "./canvas-text-find-replace";

type Props = {
    value: string;
    references: CanvasResourceReference[];
    onChange: (value: string) => void;
    onSubmit?: () => void;
    onDoubleClick?: (event: MouseEvent<HTMLDivElement>) => void;
    className?: string;
    style?: CSSProperties;
    placeholder?: string;
    /**
     * 引用 chip 写回正文时带上 `@`（`@图片1` / `@视频 1`）。
     *
     * 🔴 只给 **AI 对话窗口** 打开。以前这里只写裸标签 `图片1`，chat 正文里看不出
     * 这是个引用，模型读起来就是普通名词（用户 2026-12-06：「文本输入窗口还是写的
     * 图片1，没有带上 @，导致会产生不好的对话效果」）。`@图片N` 本来就是本仓
     * 资产锁定 / 提及的统一语法（`imageReferenceAliases` 的首个别名），所以对
     * 解析侧完全兼容，不需要额外改识别逻辑。
     *
     * 节点提示词面板（`canvas-node-prompt-panel`）保持默认 false —— 那边的正文会
     * 直接进脚本生成器/铺链模板，口径不能跟着对话一起动。
     */
    referenceAtPrefix?: boolean;
    /** 图片 / 视频提示词：@ 菜单同时列出运镜，选中后把完整运镜说明写到光标处。 */
    enableCameraMoveMentions?: boolean;
};

export type CanvasPromptChipInputHandle = {
    focus: () => void;
    getEditor: () => HTMLDivElement | null;
    selectRange: (start: number, end: number) => void;
    /** 在光标处（或末尾）插入一张 @ 引用 chip，供对话气泡/链接媒体一键引用。 */
    insertReference: (reference: CanvasResourceReference) => void;
};

type MentionState = {
    query: string;
    rect: DOMRect | null;
};

type Token =
    | { type: "text"; value: string }
    /** label = 规范 chip 标签（如 `图片1`）；serializeAs = 写回正文的原文（如 `<Picture 1>`）。 */
    | { type: "reference"; label: string; serializeAs?: string };

// Prompt-panel contentEditable input: @ references embed thumbnail chips instead of plain label text.
// Serialization converts chips back to reference labels so the generated value matches the former textarea semantics.
export const CanvasPromptChipInput = forwardRef<CanvasPromptChipInputHandle, Props>(function CanvasPromptChipInput(
    { value, references, onChange, onSubmit, onDoubleClick, className, style, placeholder, referenceAtPrefix = false, enableCameraMoveMentions = false },
    ref,
) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const editorRef = useRef<HTMLDivElement>(null);

    const composingRef = useRef(false);
    // Track the last value emitted to the parent. An identical focused value is this component's own echo,
    // so skip rebuilding to preserve the caret and IME. Rebuild external changes even while focused.
    const lastEmittedRef = useRef(value);
    const [mention, setMention] = useState<MentionState | null>(null);
    const [activeIndex, setActiveIndex] = useState(0);
    const [imagePreview, setImagePreview] = useState<string | null>(null);

    const activeReferences = useMemo(() => references.filter((item) => item.active), [references]);
    const mentionPool = useMemo(() => (enableCameraMoveMentions ? [...activeReferences, ...cameraMoveMentionReferences()] : activeReferences), [activeReferences, enableCameraMoveMentions]);
    const referenceByLabel = useMemo(() => new Map(activeReferences.map((item) => [item.label, item])), [activeReferences]);
    // Match longer labels first so a shorter label cannot split a longer one.
    const activeLabels = useMemo(() => Array.from(new Set(activeReferences.map((item) => item.label))).sort((a, b) => b.length - a.length), [activeReferences]);
    const tokens = useMemo(() => parseTokens(value, activeLabels, referenceAtPrefix), [value, activeLabels, referenceAtPrefix]);

    const candidates = useMemo(() => {
        if (!mention) return [];
        const query = mention.query.trim().toLowerCase();
        if (!query) return mentionPool;
        return mentionPool.filter((item) => `${item.label} ${item.title} ${item.kind} ${item.text || ""}`.toLowerCase().includes(query));
    }, [mention, mentionPool]);

    // Rebuild the DOM from value when unfocused, or when a focused value is an external change rather than an emitted echo.
    useEffect(() => {
        const editor = editorRef.current;
        if (!editor) return;
        if (document.activeElement === editor && value === lastEmittedRef.current) return;
        editor.textContent = "";
        tokens.forEach((token) => {
            if (token.type === "text") {
                editor.append(document.createTextNode(token.value));
                return;
            }
            const reference = referenceByLabel.get(token.label);
            if (reference) editor.append(createReferenceChip(reference, theme, setImagePreview, token.serializeAs));
            else editor.append(document.createTextNode(token.serializeAs || token.label));
        });
        // chip 的序列化文本可能与进来的 value 不同（对话窗口给裸 `图片1` 补 `@`）。
        // 不同步回去，父级 draft 就还是旧文本，发出去又变回没 `@` 的样子。
        // 只在 atPrefix 场景同步 —— 节点提示词面板的老行为（`Picture 1` 收成 `图片1`、
        // 但不回写 value）一个字节都不能动。
        const restored = referenceAtPrefix ? serializeEditor(editor) : value;
        if (restored !== value) {
            lastEmittedRef.current = restored;
            onChange(restored);
        } else {
            lastEmittedRef.current = value;
        }
    }, [tokens, referenceByLabel, theme, value, referenceAtPrefix]);

    const emit = (next: string) => {
        lastEmittedRef.current = next;
        onChange(next);
    };

    const syncFromEditor = () => {
        const editor = editorRef.current;
        if (!editor) return;
        emit(serializeEditor(editor));
        syncMention();
    };

    const closeMention = () => {
        setMention(null);
        setActiveIndex(0);
    };

    const insertReference = (reference: CanvasResourceReference) => {
        const editor = editorRef.current;
        if (!editor) return;
        editor.focus();
        removeActiveMention();
        if (isCameraMoveMention(reference)) {
            const insertText = `${reference.text || reference.label} `;
            insertPlainTextAtCaret(editor, insertText);
            closeMention();
            emit(serializeEditor(editor));
            return;
        }
        // 对话窗口引用写 `@图片1`（referenceAtPrefix），节点提示词面板仍是裸 `图片1`。
        const chip = createReferenceChip(reference, theme, setImagePreview, referenceAtPrefix ? referenceSerializeText(reference.label) : undefined);
        const space = document.createTextNode(" ");
        const selection = window.getSelection();
        const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
        const caretInsideEditor = Boolean(range && editor.contains(range.commonAncestorContainer));
        if (range && caretInsideEditor) {
            range.insertNode(space);
            range.insertNode(chip);
            range.setStartAfter(space);
            range.collapse(true);
            selection?.removeAllRanges();
            selection?.addRange(range);
        } else {
            editor.append(chip, space);
            placeCaretAtEnd(editor);
        }
        closeMention();
        emit(serializeEditor(editor));
    };

    useImperativeHandle(ref, () => ({
        focus: () => editorRef.current?.focus(),
        getEditor: () => editorRef.current,
        selectRange: (start, end) => selectEditableRange(editorRef.current, start, end),
        insertReference,
    }));

    const syncMention = () => {
        const text = textBeforeCaret();
        const match = /@([^\s@]*)$/.exec(text);
        if (!match || !mentionPool.length) {
            closeMention();
            return;
        }
        setMention({ query: match[1] || "", rect: caretRect() });
        setActiveIndex(0);
    };

    const showPlaceholder = !value.trim();

    return (
        <div className="relative min-w-0 w-full max-w-full">
            {showPlaceholder && placeholder ? (
                <div className="pointer-events-none absolute left-3 top-2 z-[1] text-sm leading-5" style={{ color: theme.node.placeholder }}>
                    {placeholder}
                </div>
            ) : null}
            <div
                ref={editorRef}
                contentEditable
                suppressContentEditableWarning
                role="textbox"
                aria-multiline="true"
                data-canvas-text-input
                data-canvas-no-zoom
                data-canvas-shortcuts-ignore
                className={`${className || ""} min-w-0 max-w-full select-text overflow-x-hidden overflow-y-auto whitespace-pre-wrap wrap-anywhere outline-none`}
                style={{ ...style, cursor: "text", whiteSpace: "pre-wrap", overflowWrap: "anywhere", wordBreak: "break-word" }}
                onDoubleClick={onDoubleClick}
                onCopy={(event) => event.stopPropagation()}
                onCut={(event) => event.stopPropagation()}
                onPaste={(event) => {
                    // 必须拦掉默认粘贴：剪贴板常带 html/截图，浏览器往 contentEditable 塞 <img>/<div>，
                    // serialize 后变空串，看起来就像「粘贴不上」。统一抽纯文本再写入。
                    event.preventDefault();
                    event.stopPropagation();
                    const editor = editorRef.current;
                    if (!editor) return;
                    const text = readClipboardEventText(event.clipboardData ?? event.nativeEvent.clipboardData);
                    if (!text) return;
                    insertPlainTextAtCaret(editor, text);
                    syncFromEditor();
                }}
                onInput={() => {
                    if (!composingRef.current) syncFromEditor();
                }}
                onCompositionStart={() => {
                    composingRef.current = true;
                }}
                onCompositionEnd={() => {
                    composingRef.current = false;
                    syncFromEditor();
                }}
                onKeyDown={(event: KeyboardEvent<HTMLDivElement>) => {
                    event.stopPropagation();
                    if (isImeComposing(event)) return;
                    if (mention && candidates.length) {
                        if (event.key === "ArrowDown" || event.key === "ArrowRight") {
                            event.preventDefault();
                            setActiveIndex((index) => (index + 1) % candidates.length);
                            return;
                        }
                        if (event.key === "ArrowUp" || event.key === "ArrowLeft") {
                            event.preventDefault();
                            setActiveIndex((index) => (index - 1 + candidates.length) % candidates.length);
                            return;
                        }
                        if (event.key === "Enter") {
                            event.preventDefault();
                            insertReference(candidates[Math.min(activeIndex, candidates.length - 1)]);
                            return;
                        }
                        if (event.key === "Escape") {
                            event.preventDefault();
                            closeMention();
                            return;
                        }
                    }
                    if ((event.key === "Backspace" || event.key === "Delete") && deleteAdjacentReference(event.key)) {
                        event.preventDefault();
                        requestAnimationFrame(syncFromEditor);
                        return;
                    }
                    if (isPlainEnterKey(event) && onSubmit) {
                        event.preventDefault();
                        onSubmit();
                        return;
                    }
                    requestAnimationFrame(syncMention);
                }}
                onBlur={() => window.setTimeout(closeMention, 120)}
            />
            {mention && candidates.length ? (
                <MentionMenu rect={mention.rect} references={candidates} activeIndex={Math.min(activeIndex, candidates.length - 1)} theme={theme} onSelect={insertReference} onClose={closeMention} />
            ) : null}
            {imagePreview ? <Image src={imagePreview} alt={i18n.t("canvas.composer.imagePreview")} style={{ display: "none" }} preview={{ visible: true, src: imagePreview, onVisibleChange: (visible) => !visible && setImagePreview(null) }} /> : null}
        </div>
    );
});

function MentionMenu({ rect, references, activeIndex, theme, onSelect, onClose }: { rect: DOMRect | null; references: CanvasResourceReference[]; activeIndex: number; theme: (typeof canvasThemes)[keyof typeof canvasThemes]; onSelect: (reference: CanvasResourceReference) => void; onClose: () => void }) {
    const selectedRef = useRef(false);
    const activeItemRef = useRef<HTMLButtonElement | null>(null);
    const assetReferences = references.filter((reference) => !isCameraMoveMention(reference));
    const cameraReferences = references.filter((reference) => isCameraMoveMention(reference));
    const activeReference = references[activeIndex];
    const activeCameraId = activeReference && isCameraMoveMention(activeReference) ? cameraMoveIdFromMention(activeReference) : "";

    useEffect(() => {
        activeItemRef.current?.scrollIntoView({ block: "nearest" });
    }, [activeIndex, references]);

    const selectReference = (reference: CanvasResourceReference) => {
        if (selectedRef.current) return;
        selectedRef.current = true;
        onSelect(reference);
    };

    const stopCanvasInteraction = (event: PointerEvent | MouseEvent) => event.stopPropagation();

    const hasCameras = cameraReferences.length > 0;
    const menuWidth = hasCameras ? Math.min(560, window.innerWidth - 16) : 256;
    const maxMenuHeight = hasCameras ? Math.min(420, window.innerHeight - 24) : 224;
    const gap = 6;
    const anchor = rect || new DOMRect(16, 16, 0, 0);
    const left = clamp(anchor.left, 8, window.innerWidth - menuWidth - 8);
    const showAbove = anchor.bottom + gap + maxMenuHeight > window.innerHeight && anchor.top - gap - maxMenuHeight >= 0;
    const top = showAbove ? Math.max(8, anchor.top - gap - maxMenuHeight) : anchor.bottom + gap;

    return createPortal(
        <div
            data-canvas-resource-mention-menu="true"
            data-canvas-no-zoom
            className={`fixed z-[1100] overflow-y-auto rounded-xl border shadow-2xl backdrop-blur-md ${hasCameras ? "p-3" : "max-h-56 w-64 p-1"}`}
            style={{ left, top, width: menuWidth, maxHeight: maxMenuHeight, background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }}
            onPointerDown={stopCanvasInteraction}
            onMouseDown={stopCanvasInteraction}
            onClick={(event) => event.stopPropagation()}
            // portal 到 body，但 React 合成 wheel 仍沿组件树上冒到画布 → 必须 stop，否则滚列表同时缩画布。
            onWheel={(event) => event.stopPropagation()}
        >
            {assetReferences.map((reference) => {
                const index = references.indexOf(reference);
                return (
                    <button
                        key={reference.id}
                        ref={index === activeIndex ? activeItemRef : undefined}
                        type="button"
                        className="flex w-full min-w-0 items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs transition"
                        style={{ background: index === activeIndex ? theme.toolbar.activeBg : "transparent", color: index === activeIndex ? theme.toolbar.activeText : theme.node.text }}
                        onPointerDown={(event) => {
                            event.preventDefault();
                            event.stopPropagation();
                            selectReference(reference);
                        }}
                        onClick={(event) => {
                            event.preventDefault();
                            event.stopPropagation();
                            selectReference(reference);
                        }}
                    >
                        <ReferencePreview reference={reference} />
                        <span className="min-w-0 flex-1">
                            <span className="block font-medium">{reference.label}</span>
                            <span className="block truncate opacity-65">{reference.text || reference.title}</span>
                        </span>
                    </button>
                );
            })}
            {hasCameras ? (
                <div className={assetReferences.length ? "mt-2 border-t pt-2" : ""} style={assetReferences.length ? { borderColor: theme.toolbar.border } : undefined}>
                    <CameraMoveMentionGrid references={cameraReferences} activeId={activeCameraId} theme={theme} onSelect={selectReference} onClose={onClose} />
                </div>
            ) : null}
        </div>,
        document.body,
    );
}

function ReferencePreview({ reference }: { reference: CanvasResourceReference }) {
    // 只接受图片缩略图：视频 preview 若是成片 URL，挂 <video> 会在打开面板时同步解码卡顿。
    // 死 blob 一律退回图标，避免挂 <img> 刷 ERR_FILE_NOT_FOUND。
    if (reference.kind === "image" && reference.previewUrl && isUsableMediaUrl(reference.previewUrl)) {
        return <img src={reference.previewUrl} alt="" loading="lazy" decoding="async" className="size-9 rounded-md object-cover" />;
    }
    if (reference.kind === "video" && reference.previewUrl && isUsableMediaUrl(reference.previewUrl) && !isHeavyMediaPreviewUrl(reference.previewUrl)) {
        return <img src={reference.previewUrl} alt="" loading="lazy" decoding="async" className="size-9 rounded-md bg-black object-cover" />;
    }
    const Icon = reference.kind === "audio" ? Music2 : reference.kind === "video" ? Video : reference.kind === "image" ? ImageIcon : FileText;
    return (
        <span className="grid size-9 shrink-0 place-items-center rounded-md bg-black/10">
            <Icon className="size-4" />
        </span>
    );
}

function isHeavyMediaPreviewUrl(url: string) {
    const value = String(url || "").trim();
    if (!value) return true;
    if (/^data:video\//i.test(value)) return true;
    if (/^data:image\//i.test(value) && value.length > 48_000) return true;
    return /\.(mp4|webm|mov|m4v)(\?|$)/i.test(value);
}

/** chip 写回正文的引用原文：`图片1` → `@图片1`（已经带 `@` 的不重复加）。 */
function referenceSerializeText(label: string) {
    const value = String(label || "").trim();
    if (!value) return value;
    return value.startsWith("@") ? value : `@${value}`;
}

function createReferenceChip(
    reference: CanvasResourceReference,
    theme: (typeof canvasThemes)[keyof typeof canvasThemes],
    onImagePreview: (url: string) => void,
    serializeAs?: string,
) {
    const wrapper = document.createElement("span");
    wrapper.contentEditable = "false";
    wrapper.dataset.refLabel = reference.label;
    // H3 `<Picture N>` 等：UI 用缩略图，写回正文时保留尖括号原文，别收成 `图片N`。
    if (serializeAs) wrapper.dataset.refSerializeAs = serializeAs;
    if (reference.kind === "image" && reference.previewUrl && isUsableMediaUrl(reference.previewUrl) && !isHeavyMediaPreviewUrl(reference.previewUrl)) {
        const image = document.createElement("img");
        image.src = reference.previewUrl;
        image.alt = reference.title;
        image.loading = "lazy";
        image.decoding = "async";
        image.className = "size-6 rounded object-cover";
        // 预览地址中途被 revoke 时只藏图，别让破图留在 chip 里。
        image.addEventListener("error", () => {
            image.remove();
        });
        wrapper.className = "mx-px inline-flex size-6 items-center justify-center overflow-hidden rounded align-middle";
        wrapper.appendChild(image);
        wrapper.addEventListener("click", (event) => {
            event.preventDefault();
            event.stopPropagation();
            onImagePreview(reference.previewUrl || "");
        });
    } else {
        wrapper.className = "mx-px inline-flex h-6 max-w-40 items-center justify-center overflow-hidden rounded-md border px-1 text-xs leading-none align-middle";
        Object.assign(wrapper.style, { background: theme.toolbar.panel, borderColor: theme.node.stroke, color: theme.node.text } as CSSProperties);
        wrapper.title = reference.text || reference.title;
        const text = document.createElement("span");
        text.className = "block truncate";
        // Always show the stable @ label in-editor; full text stays on title tooltip.
        // 对话窗口（referenceAtPrefix）连**看得见的文字**也要带 `@`，否则用户眼里仍是「图片1」。
        text.textContent = serializeAs?.startsWith("@") ? serializeAs : reference.label;
        wrapper.appendChild(text);
    }
    return wrapper;
}

/** 在编辑器光标处插入纯文本；光标不在编辑器内时追加到末尾。 */
function insertPlainTextAtCaret(editor: HTMLElement, text: string) {
    editor.focus();
    const selection = window.getSelection();
    if (selection?.rangeCount) {
        const range = selection.getRangeAt(0);
        if (editor.contains(range.commonAncestorContainer)) {
            range.deleteContents();
            const node = document.createTextNode(text);
            range.insertNode(node);
            range.setStartAfter(node);
            range.collapse(true);
            selection.removeAllRanges();
            selection.addRange(range);
            return;
        }
    }
    // 选区丢了就直接 append，避免 execCommand 在失焦时静默失败。
    const node = document.createTextNode(text);
    editor.appendChild(node);
    const range = document.createRange();
    range.setStartAfter(node);
    range.collapse(true);
    selection?.removeAllRanges();
    selection?.addRange(range);
}

function serializeEditor(editor: HTMLElement) {
    return serializeNodes(editor.childNodes).replace(/﻿/g, "");
}

function serializeNodes(nodes: NodeListOf<ChildNode>) {
    let result = "";
    nodes.forEach((node) => {
        if (node.nodeType === Node.TEXT_NODE) result += node.textContent || "";
        if (!(node instanceof HTMLElement)) return;
        const label = node.dataset.refLabel;
        if (label) result += node.dataset.refSerializeAs || label;
        else if (node.tagName === "BR") result += "\n";
        else result += serializeNodes(node.childNodes);
    });
    return result;
}

function removeActiveMention() {
    const selection = window.getSelection();
    if (!selection?.rangeCount) return;
    const range = selection.getRangeAt(0);
    const text = textBeforeCaret();
    const match = /@([^\s@]*)$/.exec(text);
    if (!match) return;
    range.setStart(range.startContainer, Math.max(0, range.startOffset - (match[1] || "").length - 1));
    range.deleteContents();
}

// Chips are atomic contentEditable="false" blocks and are removed as a unit with adjacent Backspace/Delete presses.
function deleteAdjacentReference(key: string) {
    const selection = window.getSelection();
    if (!selection?.rangeCount || !selection.isCollapsed) return false;
    const range = selection.getRangeAt(0);
    const target = adjacentReferenceNode(range, key);
    if (!target) return false;
    const nextCaretNode = document.createTextNode("");
    target.replaceWith(nextCaretNode);
    range.setStart(nextCaretNode, 0);
    range.collapse(true);
    selection.removeAllRanges();
    selection.addRange(range);
    return true;
}

function adjacentReferenceNode(range: Range, key: string) {
    const container = range.startContainer;
    const offset = range.startOffset;
    const previous = key === "Backspace";
    if (container.nodeType === Node.TEXT_NODE) {
        const text = container.textContent || "";
        if ((previous && offset > 0) || (!previous && offset < text.length)) return null;
        return findReferenceSibling(container, previous);
    }
    const children = Array.from(container.childNodes);
    return findReferenceSibling(children[previous ? offset - 1 : offset] || container, previous, true);
}

function findReferenceSibling(node: Node, previous: boolean, includeSelf = false): HTMLElement | null {
    let current: Node | null = includeSelf ? node : previous ? node.previousSibling : node.nextSibling;
    while (current && current.nodeType === Node.TEXT_NODE && !(current.textContent || "").trim()) current = previous ? current.previousSibling : current.nextSibling;
    return current instanceof HTMLElement && current.dataset.refLabel ? current : null;
}

function textBeforeCaret() {
    const selection = window.getSelection();
    if (!selection?.rangeCount) return "";
    const range = selection.getRangeAt(0).cloneRange();
    const editor = closestEditor(range.startContainer);
    if (!editor) return "";
    range.setStart(editor, 0);
    return range.toString();
}

function caretRect(): DOMRect | null {
    const selection = window.getSelection();
    if (!selection?.rangeCount) return null;
    const range = selection.getRangeAt(0).cloneRange();
    range.collapse(true);
    const rect = range.getBoundingClientRect();
    if (rect.width || rect.height || rect.left || rect.top) return rect;
    // Empty lines and editors produce a zero-sized range, so fall back to the editor bounds.
    const editor = closestEditor(range.startContainer);
    return editor ? editor.getBoundingClientRect() : null;
}

function closestEditor(node: Node) {
    const element = node instanceof Element ? node : node.parentElement;
    return element?.closest("[contenteditable='true']") || null;
}

function placeCaretAtEnd(element: HTMLElement) {
    const range = document.createRange();
    range.selectNodeContents(element);
    range.collapse(false);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
}

/**
 * 把正文拆成纯文本 + 引用 chip。
 *
 * `Picture 1` / `Image 1` / `图1` / `<Picture 1>` 与 `@图片1` 视为同一张图：
 * 命中别名时 token.label 用**规范 chip 标签**（`图片1`）去挂缩略图。
 *
 * `<Picture 1>` / `<Image 1>` 整段收成 chip（含尖括号，避免只吃掉中间留下空 `<>`），
 * 并用 serializeAs 把尖括号原文写回正文（H3 结构 token 不能丢）。
 */
function parseTokens(value: string, labels: string[], atPrefix = false): Token[] {
    if (!labels.length) return value ? [{ type: "text", value }] : [];
    const aliasToCanonical = new Map<string, string>();
    for (const label of labels) {
        aliasToCanonical.set(label, label);
        // 所有 kind 都认 `@标签`（对话窗口插入的就是这个形状；视频/音频没有
        // `imageReferenceAliases` 那套方言，只能在这里补）。
        aliasToCanonical.set(`@${label}`, label);
        for (const alias of imageReferenceAliases(label)) {
            if (!aliasToCanonical.has(alias)) aliasToCanonical.set(alias, label);
        }
    }
    // 再按序号兜底：正文写 Picture 3、当前连着的规范标签是「图片3」时也能对上。
    for (const label of labels) {
        const index = parsePictureReferenceIndex(label);
        if (index == null) continue;
        for (const alias of imageReferenceAliases(`图片${index}`)) {
            if (!aliasToCanonical.has(alias)) aliasToCanonical.set(alias, label);
        }
    }

    const aliases = Array.from(aliasToCanonical.keys()).sort((a, b) => b.length - a.length);
    const escaped = aliases.map(escapeRegExp).join("|");
    const pattern = new RegExp(`(${escaped})`, "g");
    const tokens: Token[] = [];
    let lastIndex = 0;
    for (const match of value.matchAll(pattern)) {
        if (match.index === undefined) continue;
        if (match.index > lastIndex) tokens.push({ type: "text", value: value.slice(lastIndex, match.index) });
        const raw = match[0];
        const label = aliasToCanonical.get(raw) || raw;
        // 尖括号形式写回原文；`@图片1` 这类**用户/对话窗口本来就这么写的**也要原样保留，
        // 否则 chip 一旦重建（`parseTokens` → `createReferenceChip`）那个 `@` 就被抹掉，
        // 正文又退回裸 `图片1`（2026-12-06 用户反馈的正是这个）。
        // `atPrefix`（对话窗口）下连裸标签也补成 `@图片1` —— 旧草稿里存的 `图片1`
        // 打开后同样会归一，不用让用户重新引用一遍。
        // H3 英文方言（`Picture 1` / `Image 1`）维持老口径「收成规范标签」，不吃 @。
        const englishDialect = /^\s*(?:Picture|Image)\s*[1-9]\d?\s*$/i.test(raw);
        const serializeAs = /^<\s*(?:Picture|Image)\s*[1-9]\d?\s*>$/i.test(raw) || raw.startsWith("@")
            ? raw
            : atPrefix && !englishDialect
              ? referenceSerializeText(label)
              : undefined;
        tokens.push(serializeAs ? { type: "reference", label, serializeAs } : { type: "reference", label });
        lastIndex = match.index + match[0].length;
    }
    if (lastIndex < value.length) tokens.push({ type: "text", value: value.slice(lastIndex) });
    return tokens;
}

function escapeRegExp(value: string) {
    return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function clamp(value: number, min: number, max: number) {
    if (max < min) return min;
    return Math.min(Math.max(value, min), max);
}
