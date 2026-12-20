import type { ReactNode } from "react";
import { LoaderCircle, Sparkles } from "lucide-react";
import { useTranslation } from "react-i18next";

import { AnimatedThemeToggler } from "@/components/ui/animated-theme-toggler";
import { changeAppLocale, type AppLocale } from "@/i18n";
import { cn } from "@/lib/utils";
import { useThemeStore } from "@/stores/use-theme-store";

type AuthVariant = "access" | "account";
const FEATURE_KEYS = ["one", "two", "three"] as const;

/**
 * 登录 / 访问门禁共用的动态舞台。
 *
 * 设计口径：
 *  - 与首页（home-editorial-hero）同一套 Garnet 视觉：星云光晕、网格、扫光、品牌水印、跑马灯；
 *  - 左边是叙事 + 创作链路示意，右边是玻璃拟态表单卡，小屏自动收成单列；
 *  - 所有动效纯 CSS，遵守 `prefers-reduced-motion`。
 */
export function AuthShell({ variant, children }: { variant: AuthVariant; children: ReactNode }) {
    const { i18n, t } = useTranslation();
    const theme = useThemeStore((state) => state.theme);
    const setTheme = useThemeStore((state) => state.setTheme);
    const locale = i18n.resolvedLanguage as AppLocale;
    const nextLocale = locale === "zh-CN" ? "en-US" : "zh-CN";
    const languageLabel = t("auth.langSwitch", { language: t(nextLocale === "zh-CN" ? "locale.zhCN" : "locale.enUS") });
    const base = `auth.${variant}`;
    const ticker = t(`${base}.ticker`);

    return (
        <div className="auth-shell h-dvh w-full overflow-y-auto overflow-x-hidden">
            <AuthBackdrop />
            <div className="auth-ticker" aria-hidden="true">
                <div className="auth-ticker-track">
                    <span>{ticker.repeat(4)}</span>
                    <span>{ticker.repeat(4)}</span>
                </div>
            </div>

            <header className="auth-topbar">
                <div className="auth-brand">
                    <span className="auth-brand-mark" aria-hidden="true" />
                    <span className="auth-brand-name">{t("auth.brand")}</span>
                    <span className="auth-brand-divider" aria-hidden="true" />
                    <span className="auth-brand-studio">{t("auth.studio")}</span>
                </div>
                <div className="auth-actions">
                    <button type="button" className="auth-icon-btn text-[11px] font-semibold tracking-tight" onClick={() => void changeAppLocale(nextLocale)} aria-label={languageLabel} title={languageLabel}>
                        {locale === "zh-CN" ? "中" : "EN"}
                    </button>
                    <AnimatedThemeToggler
                        theme={theme}
                        onThemeChange={setTheme}
                        className="auth-icon-btn"
                        aria-label={t(theme === "dark" ? "topNav.lightTheme" : "topNav.darkTheme")}
                        title={t(theme === "dark" ? "topNav.lightTheme" : "topNav.darkTheme")}
                    />
                </div>
            </header>

            <main className="auth-layout">
                <section className="auth-story">
                    <div className="auth-eyebrow">
                        <span className="auth-eyebrow-dot" aria-hidden="true" />
                        <span>{t(`${base}.eyebrow`)}</span>
                        <span className="auth-eyebrow-line" aria-hidden="true" />
                    </div>
                    <h1 className="auth-headline">{t(`${base}.headline`)}</h1>
                    <p className="auth-description">{t(`${base}.description`)}</p>
                    <ul className="auth-features">
                        {FEATURE_KEYS.map((key, index) => (
                            <li key={key} className="auth-feature" style={{ animationDelay: `${260 + index * 110}ms` }}>
                                <span className="auth-feature-icon" aria-hidden="true">
                                    <Sparkles className="size-3.5" />
                                </span>
                                <span>{t(`${base}.features.${key}`)}</span>
                            </li>
                        ))}
                    </ul>

                    <div className="auth-pipeline" aria-hidden="true">
                        <div className="auth-pipe-chip auth-pipe-chip-one">
                            <span className="auth-pipe-label">{t("auth.stage.promptLabel")}</span>
                            <span className="auth-pipe-prompt">
                                <span className="auth-pipe-prompt-text">{t("auth.stage.promptText")}</span>
                                <span className="auth-pipe-caret" />
                            </span>
                        </div>
                        <div className="auth-pipe-link" />
                        <div className="auth-pipe-chip auth-pipe-chip-two">
                            <span className="auth-pipe-label">{t("auth.stage.frameLabel")}</span>
                            <span className="auth-pipe-frames">
                                <span className="auth-pipe-frame" />
                                <span className="auth-pipe-frame" />
                                <span className="auth-pipe-frame" />
                            </span>
                        </div>
                        <div className="auth-pipe-link" />
                        <div className="auth-pipe-chip auth-pipe-chip-three">
                            <span className="auth-pipe-label">{t("auth.stage.shotLabel")}</span>
                            <span className="auth-pipe-shot">
                                <span className="auth-pipe-play" />
                                <span>{t("auth.stage.shotMeta")}</span>
                            </span>
                        </div>
                    </div>
                </section>

                <section className="auth-panel">
                    <div className="auth-card">{children}</div>
                    <div className="auth-trust">
                        <span className="auth-trust-dot" aria-hidden="true" />
                        {t("auth.secureNote")}
                    </div>
                </section>
            </main>
        </div>
    );
}

/** 检查登录态时的整屏加载，与登录页保持同一套背景，避免白屏闪烁。 */
export function AuthLoading({ label }: { label: string }) {
    return (
        <div className="auth-shell flex h-dvh w-full items-center justify-center overflow-hidden">
            <AuthBackdrop />
            <div className="auth-loading">
                <span className="auth-loading-mark" aria-hidden="true" />
                <div className="auth-loading-row">
                    <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
                    <span>{label}</span>
                </div>
            </div>
        </div>
    );
}

function AuthBackdrop() {
    return (
        <div className={cn("auth-backdrop")} aria-hidden="true">
            <div className="auth-noise" />
            <div className="auth-orb auth-orb-one" />
            <div className="auth-orb auth-orb-two" />
            <div className="auth-orb auth-orb-three" />
            <div className="auth-grid" />
            <div className="auth-beam" />
            <div className="auth-watermark" />
        </div>
    );
}
