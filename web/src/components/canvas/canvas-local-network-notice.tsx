import { useCallback, useEffect, useState } from "react";

import { App } from "antd";
import { Cable, X } from "lucide-react";
import { useTranslation } from "react-i18next";

import {
    primeLocalNetworkAccess,
    requestLocalNetworkAccess,
    shouldOfferLocalNetworkGrant,
    subscribeLocalNetworkAccess,
    subscribeLoopbackReachability,
} from "@/lib/local-network-access";

const DISMISS_KEY = "canvas-local-network-notice-dismissed";

/**
 * 公网页面直连本机被 Chrome 拦下时的顶部提示。
 *
 * 关掉后本会话不再弹横幅；左下角缩放栏仍会保留「允许直连」按钮
 * （见 `CanvasZoomControls`），避免用户关掉后找不到入口。
 */
export function CanvasLocalNetworkNotice() {
    const { t } = useTranslation();
    const { message } = App.useApp();
    const [offer, setOffer] = useState(() => shouldOfferLocalNetworkGrant());
    // 以前关掉后整会话不再出现；用户反馈找不到入口后，改为每次进画布都再提示一次。
    const [dismissed, setDismissed] = useState(false);
    const [checking, setChecking] = useState(false);

    useEffect(() => subscribeLocalNetworkAccess(() => setOffer(shouldOfferLocalNetworkGrant())), []);
    useEffect(() => subscribeLoopbackReachability(() => setOffer(shouldOfferLocalNetworkGrant())), []);

    useEffect(() => {
        void primeLocalNetworkAccess().then(() => setOffer(shouldOfferLocalNetworkGrant()));
    }, []);

    const handleRequest = useCallback(async () => {
        setChecking(true);
        try {
            const next = await requestLocalNetworkAccess();
            if (next === "granted") {
                setOffer(false);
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
                setOffer(false);
                message.info({ content: t("canvas.localNetworkUnsupportedBrowser"), duration: 12 });
                return;
            }
            setOffer(shouldOfferLocalNetworkGrant());
            message.warning({
                content: next === "denied" ? t("canvas.localNetworkDenied") : t("canvas.localNetworkStillBlocked"),
                duration: 20,
            });
        } finally {
            setChecking(false);
        }
    }, [message, t]);

    const handleDismiss = useCallback(() => {
        setDismissed(true);
        try {
            sessionStorage.removeItem(DISMISS_KEY);
        } catch {
            // ignore
        }
    }, []);

    if (!offer || dismissed) return null;

    return (
        <div className="pointer-events-auto absolute left-1/2 top-20 z-40 flex w-[min(620px,calc(100%-2rem))] -translate-x-1/2 items-start gap-3 rounded-xl border border-amber-300 bg-amber-50/95 px-3 py-2.5 text-amber-900 shadow-lg backdrop-blur dark:border-amber-500/40 dark:bg-amber-950/90 dark:text-amber-100">
            <Cable className="mt-0.5 size-4 shrink-0" />
            <div className="min-w-0 flex-1">
                <div className="text-sm font-semibold">{t("canvas.localNetworkTitle")}</div>
                <div className="mt-0.5 text-xs leading-relaxed opacity-90">{t("canvas.localNetworkDescription")}</div>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
                <button
                    type="button"
                    disabled={checking}
                    onClick={() => void handleRequest()}
                    className="rounded-md bg-amber-500 px-2.5 py-1 text-xs font-medium text-white transition-colors hover:bg-amber-600 disabled:opacity-60"
                >
                    {checking ? t("canvas.localNetworkGranting") : t("canvas.localNetworkGrant")}
                </button>
                <button type="button" title={t("canvas.localNetworkDismiss")} aria-label={t("canvas.localNetworkDismiss")} onClick={handleDismiss} className="rounded-md p-1 opacity-70 transition-opacity hover:opacity-100">
                    <X className="size-3.5" />
                </button>
            </div>
        </div>
    );
}
