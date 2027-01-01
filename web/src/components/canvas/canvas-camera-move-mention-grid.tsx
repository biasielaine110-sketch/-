import { useEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import { useTranslation } from "react-i18next";

import { CameraMoveSchematic } from "@/components/canvas/camera-move-schematic";
import { getCanvasCameraMove, type CanvasCameraMove } from "@/constant/camera-moves";
import { cameraMoveIdFromMention } from "@/lib/canvas/camera-move-mentions";
import type { CanvasResourceReference } from "@/lib/canvas/canvas-resource-references";
import { canvasThemes } from "@/lib/canvas-theme";

const ACCENT = "#38bdf8";

type Theme = (typeof canvasThemes)[keyof typeof canvasThemes];

type HoverPreview = {
    id: string;
    rect: DOMRect;
};

export function CameraMoveMentionGrid({
    references,
    activeId,
    theme,
    onSelect,
    onClose,
}: {
    references: CanvasResourceReference[];
    activeId?: string;
    theme: Theme;
    onSelect: (reference: CanvasResourceReference) => void;
    onClose?: () => void;
}) {
    const { t } = useTranslation();
    const panelRef = useRef<HTMLDivElement>(null);
    const activeChipRef = useRef<HTMLButtonElement | null>(null);
    const [hover, setHover] = useState<HoverPreview | null>(null);
    const items = references
        .map((reference) => {
            const move = getCanvasCameraMove(cameraMoveIdFromMention(reference));
            return move ? { reference, move } : null;
        })
        .filter((item): item is { reference: CanvasResourceReference; move: CanvasCameraMove } => Boolean(item));
    const hovered = hover ? items.find((item) => item.move.id === hover.id) : undefined;

    useEffect(() => {
        activeChipRef.current?.scrollIntoView({ block: "nearest" });
    }, [activeId, references]);

    useEffect(() => {
        if (!hover) return;
        const clearHover = () => setHover(null);
        window.addEventListener("scroll", clearHover, true);
        window.addEventListener("resize", clearHover);
        return () => {
            window.removeEventListener("scroll", clearHover, true);
            window.removeEventListener("resize", clearHover);
        };
    }, [hover]);

    if (!items.length) return null;

    return (
        <div ref={panelRef} className="flex min-h-0 flex-col" onMouseLeave={() => setHover(null)}>
            <div className="mb-2 flex items-center justify-between gap-3 px-1">
                <div className="text-sm font-medium" style={{ color: ACCENT }}>
                    {t("canvas.cameraMovePicker.title")} ({items.length})
                </div>
                {onClose ? (
                    <button
                        type="button"
                        className="inline-flex size-7 items-center justify-center rounded-full"
                        style={{ color: theme.node.muted }}
                        aria-label={t("canvas.cameraMovePicker.close")}
                        onPointerDown={(event) => {
                            event.preventDefault();
                            event.stopPropagation();
                            onClose();
                        }}
                    >
                        <X className="size-4" />
                    </button>
                ) : null}
            </div>
            <div className="flex flex-wrap gap-2 overflow-y-auto pr-1">
                {items.map(({ reference, move }) => {
                    const active = move.id === activeId;
                    return (
                        <button
                            key={reference.id}
                            ref={active ? activeChipRef : undefined}
                            type="button"
                            className="rounded-full px-3 py-1 text-sm"
                            style={{
                                border: `1px solid ${active ? ACCENT : `${ACCENT}99`}`,
                                background: active ? `${ACCENT}22` : "transparent",
                                color: ACCENT,
                            }}
                            onPointerDown={(event) => {
                                event.preventDefault();
                                event.stopPropagation();
                                onSelect(reference);
                            }}
                            onClick={(event) => {
                                event.preventDefault();
                                event.stopPropagation();
                                onSelect(reference);
                            }}
                            onMouseEnter={(event) => setHover({ id: move.id, rect: event.currentTarget.getBoundingClientRect() })}
                            onMouseLeave={() => setHover((current) => (current?.id === move.id ? null : current))}
                            onFocus={(event) => setHover({ id: move.id, rect: event.currentTarget.getBoundingClientRect() })}
                            onBlur={() => setHover((current) => (current?.id === move.id ? null : current))}
                        >
                            {cameraMoveLabel(t, move)}
                        </button>
                    );
                })}
            </div>
            {hovered && hover ? <CameraMoveMentionHoverCard item={hovered.move} anchor={hover.rect} panelRef={panelRef} theme={theme} /> : null}
        </div>
    );
}

function CameraMoveMentionHoverCard({
    item,
    anchor,
    panelRef,
    theme,
}: {
    item: CanvasCameraMove;
    anchor: DOMRect;
    panelRef: RefObject<HTMLDivElement | null>;
    theme: Theme;
}) {
    const { t } = useTranslation();
    const width = 228;
    const height = 176;
    const margin = 12;
    const panelRect = panelRef.current?.getBoundingClientRect();
    const preferRight = panelRect ? panelRect.right + 10 : anchor.right + 10;
    const preferLeft = panelRect ? panelRect.left - width - 10 : anchor.left - width - 10;
    let left = preferRight;
    if (left + width > window.innerWidth - margin) left = preferLeft;
    if (left < margin) left = Math.max(margin, Math.min(window.innerWidth - width - margin, anchor.left));
    let top = anchor.top - 8;
    if (top + height > window.innerHeight - margin) top = window.innerHeight - height - margin;
    if (top < margin) top = margin;

    return createPortal(
        <div
            role="tooltip"
            style={{
                position: "fixed",
                zIndex: 4200,
                width,
                left,
                top,
                pointerEvents: "none",
                background: theme.toolbar.panel,
                border: `1px solid ${theme.toolbar.border}`,
                borderRadius: 14,
                boxShadow: "0 12px 36px rgba(0, 0, 0, 0.28)",
                padding: 10,
                color: theme.node.text,
            }}
        >
            <div className="mb-1 text-sm font-medium" style={{ color: ACCENT }}>
                {cameraMoveLabel(t, item)}
            </div>
            <CameraMoveSchematic kind={item.schematic} accent={ACCENT} muted={theme.node.muted} />
            <div className="mt-2 text-xs leading-5" style={{ color: theme.node.muted }}>
                {cameraMoveHint(t, item)}
            </div>
        </div>,
        document.body,
    );
}

function cameraMoveLabel(t: (key: string) => string, item: CanvasCameraMove) {
    const key = `canvas.cameraMovePicker.items.${item.id}.label`;
    const translated = t(key);
    return translated === key ? item.label : translated;
}

function cameraMoveHint(t: (key: string) => string, item: CanvasCameraMove) {
    const key = `canvas.cameraMovePicker.items.${item.id}.hint`;
    const translated = t(key);
    return translated === key ? item.prompt.replace(/^运镜：[^。]+。/, "") : translated;
}
