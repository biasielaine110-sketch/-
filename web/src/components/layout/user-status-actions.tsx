import { useState, type CSSProperties } from "react";
import { Tooltip } from "antd";
import { Keyboard, LogOut, Settings2, SlidersHorizontal, Sparkles } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";

import { CreditsLedgerModal } from "@/components/layout/credits-ledger-modal";
import { RedeemCodeModal } from "@/components/layout/redeem-code-modal";
import { UserPreferencesModal } from "@/components/layout/user-preferences-modal";
import { AnimatedThemeToggler } from "@/components/ui/animated-theme-toggler";
import { changeAppLocale, type AppLocale } from "@/i18n";
import { canvasThemes } from "@/lib/canvas-theme";
import { logoutBilling } from "@/lib/billing-client";
import { applyBillingSession } from "@/lib/billing-session";
import { useAccountStore } from "@/stores/use-account-store";
import { useConfigStore } from "@/stores/use-config-store";
import { useThemeStore } from "@/stores/use-theme-store";

type UserStatusActionsProps = {
    showConfig?: boolean;
    variant?: "default" | "canvas";
    onOpenShortcuts?: () => void;
};

export function UserStatusActions({ showConfig = true, variant = "default", onOpenShortcuts }: UserStatusActionsProps) {
    const { i18n, t } = useTranslation();
    const theme = useThemeStore((state) => state.theme);
    const setTheme = useThemeStore((state) => state.setTheme);
    const openConfigDialog = useConfigStore((state) => state.openConfigDialog);
    const openPreferencesDialog = useConfigStore((state) => state.openPreferencesDialog);
    const user = useAccountStore((state) => state.user);
    const [ledgerOpen, setLedgerOpen] = useState(false);
    const [redeemOpen, setRedeemOpen] = useState(false);
    const canvasTheme = canvasThemes[theme];
    const naturalIconClass = "inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-stone-600 transition-colors hover:bg-black/5 hover:text-stone-950 dark:text-stone-300 dark:hover:bg-white/10 dark:hover:text-white [&_svg]:size-4";
    const iconStyle: CSSProperties | undefined = variant === "canvas" ? { color: canvasTheme.node.text } : undefined;
    const locale = i18n.resolvedLanguage as AppLocale;
    const nextLocale = locale === "zh-CN" ? "en-US" : "zh-CN";
    const languageLabel = t("topNav.switchLanguage", { language: t(nextLocale === "zh-CN" ? "locale.zhCN" : "locale.enUS") });
    const isAdmin = user?.role === "admin";

    // 顶栏宽度有限：余额的小数部分按需截断（99.788398 -> 99.7884），完整值见 title。
    const formatCredits = (value: number) => {
        const rounded = value.toFixed(4).replace(/\.?0+$/, "");
        return rounded;
    };

    return (
        <div className="inline-flex shrink-0 items-center gap-1">
            {user ? (
                isAdmin ? (
                    <span className="mr-1 max-w-[9rem] truncate text-xs text-stone-500 dark:text-stone-400" title={user.username}>
                        {user.username}
                    </span>
                ) : (
                    <button
                        type="button"
                        className="mr-1 block max-w-[11rem] truncate text-xs text-stone-500 transition-colors hover:text-stone-950 dark:text-stone-400 dark:hover:text-stone-100"
                        title={`${user.username} · ${Number(user.credits).toLocaleString(undefined, { maximumFractionDigits: 8 })}${t("account.creditsUnit")}`}
                        onClick={() => setLedgerOpen(true)}
                    >
                        {user.username} · {formatCredits(Number(user.credits))}
                        {t("account.creditsUnit")}
                    </button>
                )
            ) : null}
            {isAdmin ? null : (
                <Tooltip title={t("account.redeemTitle")} mouseEnterDelay={0.2}>
                    <button
                        type="button"
                        className={naturalIconClass}
                        style={iconStyle}
                        onClick={() => setRedeemOpen(true)}
                        aria-label={t("account.redeemTitle")}
                    >
                        <Sparkles className="size-4" />
                    </button>
                </Tooltip>
            )}
            {isAdmin ? null : <CreditsLedgerModal open={ledgerOpen} onClose={() => setLedgerOpen(false)} />}
            {isAdmin ? null : <RedeemCodeModal open={redeemOpen} onClose={() => setRedeemOpen(false)} />}
            {isAdmin ? (
                <Link to="/admin" className="px-1 text-xs text-stone-500 hover:text-stone-950 dark:hover:text-stone-100">
                    {t("navigation.admin")}
                </Link>
            ) : null}
            {showConfig && isAdmin ? (
                <button type="button" className={naturalIconClass} style={iconStyle} onClick={() => openConfigDialog(false)} aria-label={t("navigation.config")} title={t("navigation.config")}>
                    <Settings2 className="size-4" />
                </button>
            ) : null}
            {showConfig && !isAdmin ? (
                <Tooltip title={t("topNav.preferences")} mouseEnterDelay={0.2}>
                    <button
                        type="button"
                        className={naturalIconClass}
                        style={iconStyle}
                        onClick={openPreferencesDialog}
                        aria-label={t("topNav.preferences")}
                    >
                        <SlidersHorizontal className="size-4" />
                    </button>
                </Tooltip>
            ) : null}
            {isAdmin ? null : <UserPreferencesModal />}
            <Tooltip title={languageLabel} mouseEnterDelay={0.2}>
                <button type="button" className={`${naturalIconClass} text-[11px] font-semibold tracking-tight`} style={iconStyle} onClick={() => void changeAppLocale(nextLocale)} aria-label={languageLabel}>
                    {locale === "zh-CN" ? "中" : "EN"}
                </button>
            </Tooltip>
            <AnimatedThemeToggler theme={theme} onThemeChange={setTheme} className={naturalIconClass} style={iconStyle} aria-label={t(theme === "dark" ? "topNav.lightTheme" : "topNav.darkTheme")} title={t(theme === "dark" ? "topNav.lightTheme" : "topNav.darkTheme")} />
            {onOpenShortcuts ? (
                <button type="button" className={naturalIconClass} style={iconStyle} onClick={onOpenShortcuts} aria-label={t("topNav.shortcuts")} title={t("topNav.shortcuts")}>
                    <Keyboard className="size-4" />
                </button>
            ) : null}
            {user ? (
                <button
                    type="button"
                    className={naturalIconClass}
                    style={iconStyle}
                    onClick={() => {
                        void logoutBilling()
                            .catch(() => {})
                            .then(() => applyBillingSession(null));
                    }}
                    aria-label={t("account.logout")}
                    title={t("account.logout")}
                >
                    <LogOut className="size-4" />
                </button>
            ) : null}
        </div>
    );
}
