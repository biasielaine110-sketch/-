import { useCallback, useEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ClipboardPaste, Copy } from "lucide-react";
import { useTranslation } from "react-i18next";
import { App } from "antd";

import { canvasThemes } from "@/lib/canvas-theme";
import { useThemeStore } from "@/stores/use-theme-store";

type TextClipboardMenuState = {
    x: number;
    y: number;
    selectedText: string;
    editable: HTMLElement | null;
};

const SELECTABLE_SELECTOR = "[data-canvas-selectable-text]";
const EDITABLE_SELECTOR = "textarea,input:not([type='button']):not([type='submit']):not([type='checkbox']):not([type='radio']),[contenteditable],[contenteditable='true'],[data-canvas-text-input],.ant-input,.ant-input-textarea";
const FOCUS_SAFE_SELECTOR = ".ant-select,.ant-select-dropdown,.ant-picker,.ant-picker-dropdown,.ant-dropdown,.ant-modal,.ant-popover,[role='listbox'],[role='option']";

export function isCanvasTextInteractionTarget(target: EventTarget | null) {
    if (!(target instanceof Element)) return false;
    return Boolean(target.closest(`${SELECTABLE_SELECTOR},${EDITABLE_SELECTOR},[data-canvas-shortcuts-ignore]`));
}

/**
 * 同步写剪贴板。
 *
 * 🔴 优先 `copy-to-clipboard`（内部走 `execCommand('copy')`）：它是**同步**的、不要求文档有焦点、
 * 也不要求安全上下文授权，所以在「焦点停在别的输入框」这类情况下依然能写成功。
 * `navigator.clipboard.writeText` 是异步 + 需要焦点/权限，只作为兜底。
 */
export function copyTextToClipboard(text: string): boolean {
    if (!text) return false;

    // 1) 先走同步 execCommand：它就在这次按键/点击的手势里执行，成功率最高；
    //    写完由 `writeWithExecCommand` 把用户的文字选区原样还回去，所以高亮不会消失。
    if (writeWithExecCommand(text)) return true;

    // 2) 同步通道被拒（个别环境禁 execCommand）才用异步剪贴板兜底。
    try {
        void navigator.clipboard?.writeText(text).catch(() => undefined);
        return true;
    } catch {
        return false;
    }
}

/** 用 execCommand 通道同步写剪贴板，并把用户的文字选区原样还回去（否则高亮会消失）。 */
function writeWithExecCommand(text: string): boolean {
    const selection = window.getSelection();
    const ranges: Range[] = [];
    if (selection) {
        for (let index = 0; index < selection.rangeCount; index += 1) {
            ranges.push(selection.getRangeAt(index).cloneRange());
        }
    }

    // 🔴 自己建隐藏 textarea + execCommand，不再用 `copy-to-clipboard`：
    // v4 的 `copy()` 返回 Promise（内部先 await navigator.clipboard），在 keydown 里已经丢了
    // 用户手势，异步那一步必然被拒；只有同步执行的 execCommand 才能吃到这次按键的授权。
    const textarea = document.createElement("textarea");
    textarea.value = text;
    textarea.setAttribute("readonly", "");
    textarea.setAttribute("aria-hidden", "true");
    textarea.style.position = "fixed";
    textarea.style.top = "-1000px";
    textarea.style.left = "-1000px";
    textarea.style.opacity = "0";
    document.body.appendChild(textarea);

    let written = false;
    try {
        textarea.focus({ preventScroll: true });
        textarea.select();
        textarea.setSelectionRange(0, text.length);
        written = document.execCommand("copy");
    } catch {
        written = false;
    } finally {
        textarea.remove();
    }

    if (selection && ranges.length) {
        try {
            selection.removeAllRanges();
            ranges.forEach((range) => selection.addRange(range));
        } catch {
            // 选区节点已被卸载，忽略
        }
    }
    return written;
}

/**
 * 粘贴时应交给输入框/弹窗，而不是画布落节点。
 * 只认真正的可编辑目标——不要用 data-canvas-shortcuts-ignore（按钮也有），
 * 否则焦点在面板按钮上时既拦画布粘贴、又写不进输入框。
 */
export function isCanvasTextPasteTarget(target: EventTarget | null) {
    if (
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement
    ) {
        return true;
    }
    if (!(target instanceof Element)) return false;
    if (target.closest("[data-canvas-text-input],[data-canvas-text-edit-dialog],.ant-input,.ant-input-textarea,.ant-modal textarea,.ant-modal input,.ant-modal-root,.ant-modal-wrap")) {
        return true;
    }
    const editable = target.closest("[contenteditable],[contenteditable='true']");
    return editable instanceof HTMLElement && editable.isContentEditable;
}

function isFocusSafeTarget(target: EventTarget | null | undefined) {
    return target instanceof Element && Boolean(target.closest(FOCUS_SAFE_SELECTOR));
}

/** Blur canvas text fields so shortcuts are not typed into a stale focused input. */
export function blurActiveCanvasTextInput(exceptTarget?: EventTarget | null) {
    // Blurring during mousedown on Select/option cancels the click and blocks model switching.
    if (isFocusSafeTarget(exceptTarget)) return;
    const active = document.activeElement;
    if (!(active instanceof HTMLElement)) return;
    if (!active.matches(EDITABLE_SELECTOR) && !active.isContentEditable) return;
    if (exceptTarget instanceof Node && (active === exceptTarget || active.contains(exceptTarget))) return;
    active.blur();
}

export function CanvasTextClipboardMenu() {
    const { t } = useTranslation();
    const { message } = App.useApp();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const [menu, setMenu] = useState<TextClipboardMenuState | null>(null);

    useEffect(() => {
        const handleContextMenu = (event: MouseEvent) => {
            const target = event.target;
            if (!(target instanceof Element)) return;
            if (target.closest(".ant-select-dropdown,.ant-picker-dropdown,[data-canvas-text-clipboard-menu],[data-canvas-image-preview-menu]")) return;

            const editable = target.closest(EDITABLE_SELECTOR) as HTMLElement | null;
            const selectable = target.closest(SELECTABLE_SELECTOR) as HTMLElement | null;
            // Also treat Ant Design textareas / modal inputs as editable hosts.
            const antEditable = target.closest(".ant-input,.ant-input-textarea,.ant-modal textarea,.ant-modal input") as HTMLElement | null;
            const resolvedEditable = editable || (antEditable instanceof HTMLTextAreaElement || antEditable instanceof HTMLInputElement ? antEditable : antEditable?.querySelector?.("textarea,input") || null);
            if (!resolvedEditable && !selectable) return;

            // Capture selection immediately — some browsers clear it during contextmenu.
            const selectedText = readSelectedText(resolvedEditable instanceof HTMLElement ? resolvedEditable : null, selectable);
            if (!selectedText && !resolvedEditable) return;

            event.preventDefault();
            event.stopPropagation();
            setMenu({
                x: event.clientX,
                y: event.clientY,
                selectedText,
                editable: resolvedEditable instanceof HTMLElement ? resolvedEditable : null,
            });
        };

        const close = (event: Event) => {
            const target = event.target;
            if (target instanceof Element && target.closest("[data-canvas-text-clipboard-menu]")) return;
            setMenu(null);
        };
        const closeNow = () => setMenu(null);

        document.addEventListener("contextmenu", handleContextMenu, true);
        window.addEventListener("pointerdown", close, true);
        window.addEventListener("blur", closeNow);
        window.addEventListener("resize", closeNow);
        return () => {
            document.removeEventListener("contextmenu", handleContextMenu, true);
            window.removeEventListener("pointerdown", close, true);
            window.removeEventListener("blur", closeNow);
            window.removeEventListener("resize", closeNow);
        };
    }, []);

    const handleCopy = useCallback(() => {
        if (!menu?.selectedText) return;
        if (!copyTextToClipboard(menu.selectedText)) message.warning(t("canvas.textClipboard.copyFailed"));
        else message.success(t("common.copied"));
        setMenu(null);
    }, [menu, message, t]);

    const handlePaste = useCallback(async () => {
        if (!menu?.editable) return;
        try {
            const text = await navigator.clipboard.readText();
            if (!text) {
                message.warning(t("canvas.textClipboard.emptyClipboard"));
                setMenu(null);
                return;
            }
            insertTextIntoEditable(menu.editable, text);
            setMenu(null);
        } catch {
            message.error(t("canvas.textClipboard.pasteFailed"));
            setMenu(null);
        }
    }, [menu, message, t]);

    if (!menu) return null;

    return createPortal(
        <div
            data-canvas-text-clipboard-menu
            className="fixed z-[5000] min-w-40 overflow-hidden rounded-xl border py-1 shadow-2xl"
            style={{ left: menu.x, top: menu.y, background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }}
            onPointerDown={(event) => event.stopPropagation()}
            onMouseDown={(event) => event.stopPropagation()}
            onContextMenu={(event) => event.preventDefault()}
        >
            {menu.selectedText ? <MenuButton icon={<Copy className="size-4" />} label={t("common.copy")} onClick={handleCopy} /> : null}
            {menu.editable ? <MenuButton icon={<ClipboardPaste className="size-4" />} label={t("common.paste")} onClick={() => void handlePaste()} /> : null}
        </div>,
        document.body,
    );
}

function MenuButton({ icon, label, onClick }: { icon: ReactNode; label: string; onClick: () => void }) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    return (
        <button type="button" className="flex w-full items-center gap-2 px-3 py-2 text-left text-xs transition-colors hover:opacity-80" style={{ color: theme.node.text }} onClick={onClick}>
            {icon}
            <span>{label}</span>
        </button>
    );
}

function readSelectedText(editable: HTMLElement | null, selectable?: HTMLElement | null) {
    if (editable instanceof HTMLInputElement || editable instanceof HTMLTextAreaElement) {
        const start = editable.selectionStart ?? 0;
        const end = editable.selectionEnd ?? 0;
        if (end > start) return editable.value.slice(start, end);
    }

    const selection = window.getSelection();
    const selected = selection?.toString() || "";
    if (!selected || !selection || selection.rangeCount === 0) return "";

    const anchor = selection.anchorNode;
    const focus = selection.focusNode;
    const scope = editable || selectable;
    if (!scope) return selected;
    if ((anchor && scope.contains(anchor)) || (focus && scope.contains(focus))) return selected;
    return "";
}

function insertTextIntoEditable(editable: HTMLElement, text: string) {
    if (editable instanceof HTMLInputElement || editable instanceof HTMLTextAreaElement) {
        const start = editable.selectionStart ?? editable.value.length;
        const end = editable.selectionEnd ?? editable.value.length;
        const next = `${editable.value.slice(0, start)}${text}${editable.value.slice(end)}`;
        const prototype = editable instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        const descriptor = Object.getOwnPropertyDescriptor(prototype, "value");
        descriptor?.set?.call(editable, next);
        editable.dispatchEvent(new Event("input", { bubbles: true }));
        const caret = start + text.length;
        editable.focus();
        editable.setSelectionRange(caret, caret);
        return;
    }

    editable.focus();
    if (document.execCommand("insertText", false, text)) {
        editable.dispatchEvent(new Event("input", { bubbles: true }));
        return;
    }

    const selection = window.getSelection();
    if (selection && selection.rangeCount > 0 && editable.contains(selection.anchorNode)) {
        const range = selection.getRangeAt(0);
        range.deleteContents();
        range.insertNode(document.createTextNode(text));
        range.collapse(false);
        selection.removeAllRanges();
        selection.addRange(range);
    } else {
        editable.append(document.createTextNode(text));
    }
    editable.dispatchEvent(new Event("input", { bubbles: true }));
}
