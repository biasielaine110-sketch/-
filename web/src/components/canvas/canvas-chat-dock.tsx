import { PanelLeftClose } from "lucide-react";
import { useTranslation } from "react-i18next";

import { withAlpha, type CanvasTheme } from "@/lib/canvas-theme";

type Props = {
    theme: CanvasTheme;
    title?: string;
    children: React.ReactNode;
    onUndock: () => void;
};

/**
 * 对话节点吸附壳：占主工作区左侧约 1/3，置顶于画布之上；右侧留给 AtelierCanvas。
 */
export function CanvasChatDock({ theme, title, children, onUndock }: Props) {
    const { t } = useTranslation();
    return (
        <aside
            className="relative z-[70] flex h-full w-[33.333%] min-w-[300px] max-w-[560px] shrink-0 flex-col border-r pt-16 shadow-[8px_0_24px_rgba(0,0,0,0.12)]"
            style={{ background: theme.toolbar.panel, borderColor: theme.node.stroke, color: theme.node.text }}
            data-canvas-no-zoom
            data-canvas-chat-dock="true"
            onMouseDown={(event) => event.stopPropagation()}
            onPointerDown={(event) => event.stopPropagation()}
            onWheel={(event) => event.stopPropagation()}
        >
            <div className="flex h-12 shrink-0 items-center justify-between gap-2 border-b px-3" style={{ borderColor: theme.node.stroke, background: withAlpha(theme.toolbar.panel, 0.96) }}>
                <div className="min-w-0 truncate text-[18px] font-semibold">{title || t("canvas.chat.title")}</div>
                <button
                    type="button"
                    className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[14px] font-medium opacity-85 transition hover:opacity-100"
                    style={{ borderColor: theme.node.stroke, background: theme.node.fill }}
                    title={t("canvas.chat.undockHint")}
                    aria-label={t("canvas.chat.undock")}
                    onClick={onUndock}
                >
                    <PanelLeftClose className="size-3.5" />
                    {t("canvas.chat.undock")}
                </button>
            </div>
            <div className="min-h-0 min-w-0 flex-1 overflow-hidden">{children}</div>
        </aside>
    );
}
