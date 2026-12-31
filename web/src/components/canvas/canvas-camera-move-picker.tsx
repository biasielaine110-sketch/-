import { useEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { Button } from "antd";
import { Move, X } from "lucide-react";
import { useTranslation } from "react-i18next";

import { CameraMoveSchematic } from "@/components/canvas/camera-move-schematic";
import { CANVAS_CAMERA_MOVES, getCanvasCameraMove, type CanvasCameraMove } from "@/constant/camera-moves";
import { canvasThemes } from "@/lib/canvas-theme";
import { useThemeStore } from "@/stores/use-theme-store";

type CanvasCameraMovePickerPlacement = "topLeft" | "top" | "topRight" | "bottomLeft" | "bottom" | "bottomRight";

type CanvasCameraMovePickerProps = {
    value?: string;
    onChange: (cameraMoveId: string | undefined) => void;
    buttonClassName?: string;
    placement?: CanvasCameraMovePickerPlacement;
};

type HoverPreview = {
    id: string;
    rect: DOMRect;
};

export function CanvasCameraMovePicker({ value, onChange, buttonClassName, placement = "topLeft" }: CanvasCameraMovePickerProps) {
    const { t } = useTranslation();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const buttonRef = useRef<HTMLSpanElement>(null);
    const panelRef = useRef<HTMLDivElement>(null);
    const [open, setOpen] = useState(false);
    const [buttonRect, setButtonRect] = useState<DOMRect | null>(null);
    const selected = getCanvasCameraMove(value);
    const selectedLabel = selected ? cameraMoveLabel(t, selected) : "";

    useEffect(() => {
        if (!open) return;
        const syncPosition = () => setButtonRect(buttonRef.current?.getBoundingClientRect() || null);
        const closeOnOutsidePointer = (event: PointerEvent) => {
            const target = event.target;
            if (!(target instanceof Node)) return;
            if (buttonRef.current?.contains(target) || panelRef.current?.contains(target)) return;
            setOpen(false);
        };
        const closeOnEscape = (event: KeyboardEvent) => {
            if (event.key !== "Escape") return;
            setOpen(false);
        };
        syncPosition();
        window.addEventListener("resize", syncPosition);
        window.addEventListener("scroll", syncPosition, true);
        window.addEventListener("pointerdown", closeOnOutsidePointer, true);
        window.addEventListener("keydown", closeOnEscape);
        return () => {
            window.removeEventListener("resize", syncPosition);
            window.removeEventListener("scroll", syncPosition, true);
            window.removeEventListener("pointerdown", closeOnOutsidePointer, true);
            window.removeEventListener("keydown", closeOnEscape);
        };
    }, [open]);

    const panel =
        open && buttonRect ? (
            <CameraMovePortal
                buttonRect={buttonRect}
                panelRef={panelRef}
                placement={placement}
                theme={theme}
                selectedId={selected?.id}
                onSelect={(cameraMoveId) => {
                    onChange(cameraMoveId);
                    setOpen(false);
                }}
                onClose={() => setOpen(false)}
            />
        ) : null;

    return (
        <>
            <span ref={buttonRef} className="inline-flex min-w-0 shrink-0">
                <Button
                    size="small"
                    type="text"
                    className={buttonClassName || "!h-8 !max-w-[140px] !justify-start !rounded-full !px-2.5"}
                    style={{ background: theme.node.fill, color: theme.node.text }}
                    icon={<Move className="size-3.5" />}
                    onClick={() => setOpen((current) => !current)}
                    onMouseDown={(event) => event.stopPropagation()}
                    onPointerDown={(event) => event.stopPropagation()}
                    title={selected ? selectedLabel : t("canvas.cameraMovePicker.title")}
                >
                    <span className="truncate">{selectedLabel || t("canvas.cameraMovePicker.short")}</span>
                </Button>
            </span>
            {panel}
        </>
    );
}

function CameraMovePortal({
    buttonRect,
    panelRef,
    placement,
    theme,
    selectedId,
    onSelect,
    onClose,
}: {
    buttonRect: DOMRect;
    panelRef: RefObject<HTMLDivElement | null>;
    placement: CanvasCameraMovePickerPlacement;
    theme: (typeof canvasThemes)[keyof typeof canvasThemes];
    selectedId?: string;
    onSelect: (cameraMoveId: string | undefined) => void;
    onClose: () => void;
}) {
    const { t } = useTranslation();
    const width = Math.min(560, window.innerWidth - 24);
    const gap = 8;
    const margin = 12;
    const alignRight = placement?.endsWith("Right");
    const alignCenter = placement === "top" || placement === "bottom";
    const left = alignCenter ? buttonRect.left + buttonRect.width / 2 - width / 2 : alignRight ? buttonRect.right - width : buttonRect.left;
    const topPlacement = placement?.startsWith("top");
    const accent = "#38bdf8";
    const maxHeight = Math.min(420, window.innerHeight - 48);
    const [hover, setHover] = useState<HoverPreview | null>(null);
    const hovered = hover ? getCanvasCameraMove(hover.id) : undefined;

    useEffect(() => {
        if (!hover) return;
        const clearHover = (event?: Event) => {
            const target = event?.target;
            if (target instanceof Node && panelRef.current?.contains(target)) return;
            setHover(null);
        };
        window.addEventListener("scroll", clearHover, true);
        window.addEventListener("resize", clearHover);
        return () => {
            window.removeEventListener("scroll", clearHover, true);
            window.removeEventListener("resize", clearHover);
        };
    }, [hover]);

    return createPortal(
        <>
            <div
                ref={panelRef}
                role="dialog"
                aria-label={t("canvas.cameraMovePicker.title")}
                style={{
                    position: "fixed",
                    zIndex: 1200,
                    width,
                    maxHeight,
                    display: "flex",
                    flexDirection: "column",
                    left: Math.max(margin, Math.min(window.innerWidth - width - margin, left)),
                    ...(topPlacement ? { bottom: window.innerHeight - buttonRect.top + gap } : { top: buttonRect.bottom + gap }),
                    background: theme.toolbar.panel,
                    border: `1px solid ${theme.toolbar.border}`,
                    borderRadius: 18,
                    boxShadow: "0 18px 54px rgba(0, 0, 0, 0.28)",
                    padding: 14,
                    color: theme.node.text,
                }}
                onMouseDown={(event) => event.stopPropagation()}
                onPointerDown={(event) => event.stopPropagation()}
                onMouseLeave={() => setHover(null)}
            >
                <div className="mb-3 flex items-center justify-between gap-3">
                    <div className="text-sm font-medium" style={{ color: accent }}>
                        {t("canvas.cameraMovePicker.title")} ({CANVAS_CAMERA_MOVES.length})
                    </div>
                    <button
                        type="button"
                        className="inline-flex size-7 items-center justify-center rounded-full"
                        style={{ color: theme.node.muted }}
                        aria-label={t("canvas.cameraMovePicker.close")}
                        onClick={onClose}
                    >
                        <X className="size-4" />
                    </button>
                </div>
                <div className="flex flex-wrap gap-2 overflow-y-auto pr-1" style={{ maxHeight: maxHeight - 52 }}>
                    {CANVAS_CAMERA_MOVES.map((item) => {
                        const active = item.id === selectedId;
                        return (
                            <button
                                key={item.id}
                                type="button"
                                className="rounded-full px-3 py-1 text-sm"
                                style={{
                                    border: `1px solid ${active ? accent : `${accent}99`}`,
                                    background: active ? `${accent}22` : "transparent",
                                    color: accent,
                                }}
                                onClick={() => onSelect(active ? undefined : item.id)}
                                onMouseEnter={(event) => setHover({ id: item.id, rect: event.currentTarget.getBoundingClientRect() })}
                                onMouseLeave={() => setHover((current) => (current?.id === item.id ? null : current))}
                                onFocus={(event) => setHover({ id: item.id, rect: event.currentTarget.getBoundingClientRect() })}
                                onBlur={() => setHover((current) => (current?.id === item.id ? null : current))}
                            >
                                {cameraMoveLabel(t, item)}
                            </button>
                        );
                    })}
                </div>
            </div>
            {hovered && hover ? <CameraMoveHoverCard item={hovered} anchor={hover.rect} panelRef={panelRef} theme={theme} accent={accent} /> : null}
        </>,
        document.body,
    );
}

function CameraMoveHoverCard({
    item,
    anchor,
    panelRef,
    theme,
    accent,
}: {
    item: CanvasCameraMove;
    anchor: DOMRect;
    panelRef: RefObject<HTMLDivElement | null>;
    theme: (typeof canvasThemes)[keyof typeof canvasThemes];
    accent: string;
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

    return (
        <div
            role="tooltip"
            style={{
                position: "fixed",
                zIndex: 1300,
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
            <div className="mb-1 text-sm font-medium" style={{ color: accent }}>
                {cameraMoveLabel(t, item)}
            </div>
            <CameraMoveSchematic kind={item.schematic} accent={accent} muted={theme.node.muted} />
            <div className="mt-2 text-xs leading-5" style={{ color: theme.node.muted }}>
                {cameraMoveHint(t, item)}
            </div>
        </div>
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
