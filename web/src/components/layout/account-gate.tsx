import type { FormEvent, ReactNode } from "react";
import { useEffect, useRef, useState } from "react";
import { Button, Input } from "antd";
import { ArrowRight, KeyRound, Mail, ShieldCheck, UserRound } from "lucide-react";
import { useTranslation } from "react-i18next";

import { useBillingCatalogSync } from "@/hooks/use-billing-catalog-sync";
import { AuthLoading, AuthShell } from "@/components/layout/auth-shell";
import { AdminPushGate } from "@/components/layout/admin-push-gate";
import { loginBilling, registerBilling, sendRegisterCode } from "@/lib/billing-client";
import { applyBillingSession, bootstrapBillingSession, refreshBillingUser } from "@/lib/billing-session";
import { cn } from "@/lib/utils";
import { useAccountStore } from "@/stores/use-account-store";

export function AccountGate({ children }: { children: ReactNode }) {
    const { t } = useTranslation();
    const user = useAccountStore((state) => state.user);
    const ready = useAccountStore((state) => state.ready);
    useBillingCatalogSync(user?.role);
    const [mode, setMode] = useState<"login" | "register">("login");
    const [username, setUsername] = useState("");
    const [email, setEmail] = useState("");
    const [code, setCode] = useState("");
    const [password, setPassword] = useState("");
    const [confirmPassword, setConfirmPassword] = useState("");
    const [error, setError] = useState("");
    const [notice, setNotice] = useState("");
    const [submitting, setSubmitting] = useState(false);
    const [sendingCode, setSendingCode] = useState(false);
    const [cooldown, setCooldown] = useState(0);
    const wasLoggedIn = useRef(false);

    useEffect(() => {
        if (user) {
            wasLoggedIn.current = true;
            return;
        }
        if (!wasLoggedIn.current) return;
        wasLoggedIn.current = false;
        setMode("login");
        setError("");
        setNotice("");
        setPassword("");
        setConfirmPassword("");
        setCode("");
    }, [user]);

    useEffect(() => {
        void bootstrapBillingSession();
        // 另一处登录会删除这里的会话。页面重新可见或积分刷新时复核一次，确认被踢就回到登录页。
        const onRefresh = () => void refreshBillingUser();
        const onVisible = () => {
            if (document.visibilityState === "visible") onRefresh();
        };
        const timer = window.setInterval(onRefresh, 15000);
        window.addEventListener("nww-billing-refresh", onRefresh);
        document.addEventListener("visibilitychange", onVisible);
        return () => {
            window.clearInterval(timer);
            window.removeEventListener("nww-billing-refresh", onRefresh);
            document.removeEventListener("visibilitychange", onVisible);
        };
    }, []);

    useEffect(() => {
        if (cooldown <= 0) return;
        const timer = window.setTimeout(() => setCooldown((value) => Math.max(0, value - 1)), 1000);
        return () => window.clearTimeout(timer);
    }, [cooldown]);

    if (!ready) return <AuthLoading label={t("account.loading")} />;

    if (user) {
        return (
            <>
                <div id="nww-account-app">{children}</div>
                <AdminPushGate />
            </>
        );
    }

    const switchMode = (next: "login" | "register") => {
        setMode(next);
        setError("");
        setNotice("");
        setPassword("");
        setConfirmPassword("");
        setCode("");
    };

    const sendCode = async () => {
        if (!email.trim() || sendingCode || cooldown > 0) return;
        setSendingCode(true);
        setError("");
        setNotice("");
        try {
            const result = await sendRegisterCode(email.trim());
            setCooldown(result.cooldownSec || 60);
            setNotice(t("account.codeSent"));
        } catch (err) {
            setError(err instanceof Error ? err.message : t("account.failed"));
        } finally {
            setSendingCode(false);
        }
    };

    const submit = async (event?: FormEvent) => {
        event?.preventDefault();
        if (!username.trim() || !password) return;
        if (mode === "register") {
            if (!email.trim() || !code.trim()) return;
            if (password !== confirmPassword) {
                setError(t("account.passwordMismatch"));
                return;
            }
        }
        setSubmitting(true);
        setError("");
        try {
            const result =
                mode === "login"
                    ? await loginBilling(username.trim(), password)
                    : await registerBilling(username.trim(), password, email.trim(), code.trim());
            await applyBillingSession(result.user);
            setPassword("");
            setConfirmPassword("");
        } catch (err) {
            setError(err instanceof Error ? err.message : t("account.failed"));
        } finally {
            setSubmitting(false);
        }
    };

    const registerReady = Boolean(username.trim() && email.trim() && code.trim() && password && confirmPassword);
    const loginReady = Boolean(username.trim() && password);

    return (
        <AuthShell variant="account">
            <div key={mode} className="auth-card-body auth-mode-enter">
                <div className="auth-card-badge" aria-hidden="true">
                    {mode === "login" ? <UserRound className="size-5" /> : <ShieldCheck className="size-5" />}
                </div>
                <h2 className="auth-card-title">{mode === "login" ? t("account.loginTitle") : t("account.registerTitle")}</h2>
                <p className="auth-card-hint">{mode === "login" ? t("account.hint") : t("account.registerHint")}</p>

                <div className="auth-tabs" role="tablist" aria-label={t("account.authModeLabel")}>
                    <span className="auth-tab-indicator" data-mode={mode} aria-hidden="true" />
                    <button type="button" role="tab" aria-selected={mode === "login"} className={cn("auth-tab", mode === "login" && "is-active")} onClick={() => switchMode("login")}>
                        {t("account.login")}
                    </button>
                    <button type="button" role="tab" aria-selected={mode === "register"} className={cn("auth-tab", mode === "register" && "is-active")} onClick={() => switchMode("register")}>
                        {t("account.register")}
                    </button>
                </div>

                <form className="auth-form" onSubmit={(event) => void submit(event)}>
                    <label className="auth-field">
                        <span className="auth-field-icon" aria-hidden="true">
                            <UserRound className="size-4" />
                        </span>
                        <Input
                            variant="borderless"
                            size="large"
                            className="auth-input"
                            value={username}
                            placeholder={mode === "login" ? t("account.loginAccount") : t("account.username")}
                            autoComplete="username"
                            onChange={(event) => setUsername(event.target.value)}
                        />
                    </label>
                    {mode === "register" ? (
                        <>
                            <label className="auth-field">
                                <span className="auth-field-icon" aria-hidden="true">
                                    <Mail className="size-4" />
                                </span>
                                <Input
                                    variant="borderless"
                                    size="large"
                                    className="auth-input"
                                    value={email}
                                    placeholder={t("account.email")}
                                    autoComplete="email"
                                    onChange={(event) => setEmail(event.target.value)}
                                />
                            </label>
                            <div className="auth-code-row">
                                <label className="auth-field min-w-0 flex-1">
                                    <span className="auth-field-icon" aria-hidden="true">
                                        <KeyRound className="size-4" />
                                    </span>
                                    <Input
                                        variant="borderless"
                                        size="large"
                                        className="auth-input"
                                        value={code}
                                        placeholder={t("account.emailCode")}
                                        autoComplete="one-time-code"
                                        onChange={(event) => setCode(event.target.value)}
                                    />
                                </label>
                                <Button size="large" className="auth-code-btn" onClick={() => void sendCode()} loading={sendingCode} disabled={!email.trim() || cooldown > 0}>
                                    {cooldown > 0 ? t("account.codeCooldown", { seconds: cooldown }) : t("account.sendCode")}
                                </Button>
                            </div>
                        </>
                    ) : null}
                    <label className="auth-field">
                        <span className="auth-field-icon" aria-hidden="true">
                            <KeyRound className="size-4" />
                        </span>
                        <Input.Password
                            variant="borderless"
                            size="large"
                            className="auth-input"
                            value={password}
                            placeholder={t("account.password")}
                            autoComplete={mode === "login" ? "current-password" : "new-password"}
                            visibilityToggle={false}
                            onChange={(event) => setPassword(event.target.value)}
                        />
                    </label>
                    {mode === "register" ? (
                        <label className="auth-field">
                            <span className="auth-field-icon" aria-hidden="true">
                                <KeyRound className="size-4" />
                            </span>
                            <Input.Password
                                variant="borderless"
                                size="large"
                                className="auth-input"
                                value={confirmPassword}
                                placeholder={t("account.confirmPassword")}
                                autoComplete="new-password"
                                visibilityToggle={false}
                                onChange={(event) => setConfirmPassword(event.target.value)}
                            />
                        </label>
                    ) : null}
                    {error ? (
                        <div className="auth-error" role="alert">
                            {error}
                        </div>
                    ) : null}
                    {notice ? <div className="auth-notice">{notice}</div> : null}
                    <Button
                        type="primary"
                        size="large"
                        htmlType="submit"
                        block
                        loading={submitting}
                        disabled={mode === "login" ? !loginReady : !registerReady}
                        className="auth-submit"
                        icon={submitting ? undefined : <ArrowRight className="size-4" />}
                        iconPosition="end"
                    >
                        {mode === "login" ? t("account.login") : t("account.register")}
                    </Button>
                </form>
                <div className="auth-switch">
                    <button type="button" onClick={() => switchMode(mode === "login" ? "register" : "login")}>
                        {mode === "login" ? t("account.toRegister") : t("account.toLogin")}
                    </button>
                </div>
            </div>
        </AuthShell>
    );
}
