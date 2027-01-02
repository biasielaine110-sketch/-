import type { ReactNode } from "react";
import { Cable, Compass, Focus, HelpCircle } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { App, Button, Modal, Tooltip } from "antd";
import { useTranslation } from "react-i18next";

import { canvasThemes } from "@/lib/canvas-theme";
import {
    primeLocalNetworkAccess,
    requestLocalNetworkAccess,
    shouldOfferLocalNetworkGrant,
    subscribeLocalNetworkAccess,
    subscribeLoopbackReachability,
} from "@/lib/local-network-access";
import { useThemeStore } from "@/stores/use-theme-store";

type CanvasZoomControlsProps = {
    scale: number;
    onScaleChange: (scale: number) => void;
    onReset: () => void;
    isMiniMapOpen: boolean;
    onToggleMiniMap: () => void;
};

export function CanvasZoomControls({ scale, onScaleChange, onReset, isMiniMapOpen, onToggleMiniMap }: CanvasZoomControlsProps) {
    const [shortcutsOpen, setShortcutsOpen] = useState(false);
    const [offerDirect, setOfferDirect] = useState(() => shouldOfferLocalNetworkGrant());
    const [granting, setGranting] = useState(false);
    const { t } = useTranslation();
    const { message } = App.useApp();
    const colorTheme = useThemeStore((state) => state.theme);
    const theme = canvasThemes[colorTheme];
    const dockStyle = { background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.toolbar.item, boxShadow: colorTheme === "dark" ? "0 18px 45px rgba(0,0,0,.32)" : "0 16px 40px rgba(28,25,23,.12)" };
    const activeStyle = { background: theme.toolbar.activeBg, color: theme.toolbar.activeText };

    useEffect(() => subscribeLocalNetworkAccess(() => setOfferDirect(shouldOfferLocalNetworkGrant())), []);
    useEffect(() => subscribeLoopbackReachability(() => setOfferDirect(shouldOfferLocalNetworkGrant())), []);
    useEffect(() => {
        void primeLocalNetworkAccess().then(() => setOfferDirect(shouldOfferLocalNetworkGrant()));
    }, []);

    const handleAllowDirect = useCallback(async () => {
        setGranting(true);
        try {
            const next = await requestLocalNetworkAccess();
            if (next === "granted") {
                setOfferDirect(false);
                message.success({
                    content: (
                        <span className="flex items-center gap-2">
                            {t("canvas.localNetworkGrantedReload")}
                            <button
                                type="button"
                                onClick={() => window.location.reload()}
                                className="rounded-md bg-emerald-500 px-2 py-0.5 text-xs font-medium text-white transition-colors hover:bg-emerald-600"
                            >
                                {t("canvas.localNetworkReload")}
                            </button>
                        </span>
                    ),
                    duration: 30,
                });
                return;
            }
            if (next === "unsupported") {
                setOfferDirect(false);
                message.info({ content: t("canvas.localNetworkUnsupportedBrowser"), duration: 12 });
                return;
            }
            setOfferDirect(shouldOfferLocalNetworkGrant());
            message.warning({
                content: next === "denied" ? t("canvas.localNetworkDenied") : t("canvas.localNetworkStillBlocked"),
                duration: 20,
            });
        } finally {
            setGranting(false);
        }
    }, [message, t]);

    return (
        <div className="absolute bottom-5 left-5 z-50" onMouseDown={(event) => event.stopPropagation()} onPointerDown={(event) => event.stopPropagation()}>
            {offerDirect ? (
                <div className="mb-2 flex max-w-[360px] items-center gap-2 rounded-xl border border-amber-300 bg-amber-50 px-2.5 py-2 text-amber-950 shadow-lg dark:border-amber-500/40 dark:bg-amber-950 dark:text-amber-100">
                    <Cable className="size-4 shrink-0" />
                    <div className="min-w-0 flex-1 text-[11px] leading-snug">{t("canvas.localNetworkDockHint")}</div>
                    <button
                        type="button"
                        disabled={granting}
                        onClick={() => void handleAllowDirect()}
                        className="shrink-0 rounded-md bg-amber-500 px-2.5 py-1 text-xs font-semibold text-white transition-colors hover:bg-amber-600 disabled:opacity-60"
                    >
                        {granting ? t("canvas.localNetworkGranting") : t("canvas.localNetworkGrant")}
                    </button>
                </div>
            ) : null}
            <div className="flex h-14 items-center gap-1 rounded-xl border px-2 shadow-lg backdrop-blur" style={dockStyle}>
                {offerDirect ? (
                    <Tooltip title={t("canvas.localNetworkGrant")}>
                        <Button
                            type="text"
                            className="!h-8 !min-w-0 !px-2"
                            style={{ background: "#f59e0b", color: "#fff" }}
                            icon={<Cable className="size-4" />}
                            disabled={granting}
                            onClick={() => void handleAllowDirect()}
                            aria-label={t("canvas.localNetworkGrant")}
                        >
                            <span className="text-xs font-semibold">{t("canvas.localNetworkGrant")}</span>
                        </Button>
                    </Tooltip>
                ) : null}
                <Tooltip title={isMiniMapOpen ? t("canvas.miniMapClose") : t("canvas.miniMapOpen")}>
                    <Button
                        type="text"
                        className="!h-8 !w-8 !min-w-8 !p-0"
                        style={isMiniMapOpen ? activeStyle : { color: theme.toolbar.item }}
                        icon={<Compass className="size-4" />}
                        onClick={onToggleMiniMap}
                        aria-label={isMiniMapOpen ? t("canvas.miniMapClose") : t("canvas.miniMapOpen")}
                    />
                </Tooltip>
                <Tooltip title={t("canvas.resetView")}>
                    <Button type="text" className="!h-8 !w-8 !min-w-8 !p-0" style={{ color: theme.toolbar.item }} icon={<Focus className="size-4" />} onClick={onReset} aria-label={t("canvas.resetView")} />
                </Tooltip>
                <Tooltip title={t("canvas.zoom")}>
                    <input
                        type="range"
                        min="5"
                        max="500"
                        step="1"
                        value={Math.round(scale * 100)}
                        className="w-24"
                        style={{ accentColor: theme.node.activeStroke }}
                        onChange={(event) => onScaleChange(Number(event.target.value) / 100)}
                        aria-label={t("canvas.zoom")}
                    />
                </Tooltip>
                <span className="w-10 text-right text-xs tabular-nums" style={{ color: theme.node.muted }}>
                    {Math.round(scale * 100)}%
                </span>
                <Tooltip title={t("canvas.shortcuts")}>
                    <Button type="text" className="!h-8 !w-8 !min-w-8 !p-0" style={shortcutsOpen ? activeStyle : { color: theme.toolbar.item }} icon={<HelpCircle className="size-4" />} onClick={() => setShortcutsOpen(true)} aria-label={t("canvas.shortcuts")} />
                </Tooltip>
            </div>
            <Modal title={t("canvas.shortcuts")} open={shortcutsOpen} onCancel={() => setShortcutsOpen(false)} footer={null} centered>
                <div className="space-y-3 border-t pt-4 text-sm" style={{ borderColor: theme.node.stroke }}>
                    <Shortcut label={`Ctrl / Space + ${t("canvas.shortcut.drag")}`} value={t("canvas.shortcut.toggleTool")} />
                    <Shortcut label={t("canvas.shortcut.wheel")} value={t("canvas.shortcut.zoom")} />
                    <Shortcut label={t("canvas.shortcut.drag")} value={t("canvas.shortcut.boxSelect")} />
                    <Shortcut label={`Shift / Cmd + ${t("canvas.shortcut.click")}`} value={t("canvas.shortcut.addSelection")} />
                    <Shortcut label="Ctrl / Cmd + C / V" value={t("canvas.shortcut.copyPasteNodes")} />
                    <Shortcut label={`Alt + ${t("canvas.shortcut.drag")}`} value={t("canvas.shortcut.altDragCopy")} />
                    <Shortcut label="C" value={t("canvas.shortcut.copyImage")} />
                    <Shortcut label="Ctrl / Cmd + S" value={t("canvas.shortcut.saveDraft")} />
                    <Shortcut label="Q" value={t("canvas.shortcut.createChat")} />
                    <Shortcut label="E" value={t("canvas.shortcut.createText")} />
                    <Shortcut label="W" value={t("canvas.shortcut.createImage")} />
                    <Shortcut label="R" value={t("canvas.shortcut.createVideo")} />
                    <Shortcut label="T" value={t("canvas.shortcut.createAudio")} />
                    <Shortcut label="Z" value={t("canvas.shortcut.createScript")} />
                    <Shortcut label="V" value={t("canvas.shortcut.createReverseVideo")} />
                    <Shortcut label="B" value={t("canvas.shortcut.createVideoMerge")} />
                    <Shortcut label="D" value={t("canvas.shortcut.createProduceWorkflow")} />
                    <Shortcut label="Shift + D" value={t("canvas.shortcut.createProduceWorkflowHappywan")} />
                    <Shortcut label="Shift + L" value={t("canvas.shortcut.createProduceWorkflowLaoli")} />
                    <Shortcut label="S" value={t("canvas.shortcut.createProduceWorkflowFull")} />
                    <Shortcut label="Shift + Z" value={t("canvas.shortcut.createProduceWorkflowZhiguai")} />
                    <Shortcut label="Shift + C" value={t("canvas.shortcut.createProduceWorkflowCaptain")} />
                    <Shortcut label="Shift + O" value={t("canvas.shortcut.createProduceWorkflowOldx3d")} />
                    <Shortcut label="F" value={t("canvas.shortcut.focusNode")} />
                    <Shortcut label="G" value={t("canvas.shortcut.resetNodeSize")} />
                    <Shortcut label="`" value={t("canvas.shortcut.resetNodeWindow")} />
                    <Shortcut label="X" value={t("canvas.shortcut.connect")} />
                    <Shortcut label="Shift + B" value={t("canvas.shortcut.pickVideoMerge")} />
                    <Shortcut label="Alt + Q" value={t("canvas.shortcut.deleteSelected")} />
                    <Shortcut label="Delete / Backspace" value={t("canvas.shortcut.delete")} />
                </div>
            </Modal>
        </div>
    );
}

function Shortcut({ label, value }: { label: ReactNode; value: string }) {
    return (
        <div className="flex items-center justify-between gap-4">
            <span className="text-base font-medium">{label}</span>
            <span className="opacity-60">{value}</span>
        </div>
    );
}
