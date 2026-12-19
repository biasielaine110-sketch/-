import type { FormEvent, ReactNode } from "react";
import { useEffect, useRef, useState } from "react";
import { Button, Input } from "antd";
import { useTranslation } from "react-i18next";

import { loginBilling, registerBilling, sendRegisterCode } from "@/lib/billing-client";
import { applyBillingSession, bootstrapBillingSession } from "@/lib/billing-session";
import { useAccountStore } from "@/stores/use-account-store";

export function AccountGate({ children }: { children: ReactNode }) {
    const { t } = useTranslation();
    const user = useAccountStore((state) => state.user);
    const ready = useAccountStore((state) => state.ready);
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
        const onRefresh = () => {
            void fetch("/api/billing/me", { credentials: "include" })
                .then((response) => response.json())
                .then((payload) => {
                    if (payload?.user) useAccountStore.getState().setUser(payload.user);
                })
                .catch(() => {});
        };
        window.addEventListener("nww-billing-refresh", onRefresh);
        return () => window.removeEventListener("nww-billing-refresh", onRefresh);
    }, []);

    useEffect(() => {
        if (cooldown <= 0) return;
        const timer = window.setTimeout(() => setCooldown((value) => Math.max(0, value - 1)), 1000);
        return () => window.clearTimeout(timer);
    }, [cooldown]);

    if (!ready) {
        return <div className="flex min-h-screen items-center justify-center bg-stone-100 text-sm text-stone-500 dark:bg-stone-950">{t("account.loading")}</div>;
    }

    if (user) return <>{children}</>;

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
        <div className="flex min-h-screen w-full items-center justify-center bg-stone-100 px-6 dark:bg-stone-950">
            <div className="w-full max-w-sm rounded-2xl border border-stone-200 bg-white p-7 shadow-sm dark:border-stone-800 dark:bg-stone-900">
                <div className="text-lg font-semibold text-stone-900 dark:text-stone-100">{mode === "login" ? t("account.loginTitle") : t("account.registerTitle")}</div>
                <div className="mt-1 text-xs leading-5 text-stone-500 dark:text-stone-400">{mode === "login" ? t("account.hint") : t("account.registerHint")}</div>
                <form className="mt-5 space-y-3" onSubmit={(event) => void submit(event)}>
                    <Input
                        size="large"
                        value={username}
                        placeholder={mode === "login" ? t("account.loginAccount") : t("account.username")}
                        autoComplete="username"
                        onChange={(event) => setUsername(event.target.value)}
                    />
                    {mode === "register" ? (
                        <>
                            <Input size="large" value={email} placeholder={t("account.email")} autoComplete="email" onChange={(event) => setEmail(event.target.value)} />
                            <div className="flex gap-2">
                                <Input size="large" value={code} placeholder={t("account.emailCode")} autoComplete="one-time-code" onChange={(event) => setCode(event.target.value)} />
                                <Button size="large" onClick={() => void sendCode()} loading={sendingCode} disabled={!email.trim() || cooldown > 0}>
                                    {cooldown > 0 ? t("account.codeCooldown", { seconds: cooldown }) : t("account.sendCode")}
                                </Button>
                            </div>
                        </>
                    ) : null}
                    <Input.Password size="large" value={password} placeholder={t("account.password")} autoComplete={mode === "login" ? "current-password" : "new-password"} visibilityToggle={false} onChange={(event) => setPassword(event.target.value)} />
                    {mode === "register" ? (
                        <Input.Password size="large" value={confirmPassword} placeholder={t("account.confirmPassword")} autoComplete="new-password" visibilityToggle={false} onChange={(event) => setConfirmPassword(event.target.value)} />
                    ) : null}
                    {error ? <div className="text-xs text-red-500">{error}</div> : null}
                    {notice ? <div className="text-xs text-emerald-600">{notice}</div> : null}
                    <Button type="primary" size="large" htmlType="submit" block loading={submitting} disabled={mode === "login" ? !loginReady : !registerReady}>
                        {mode === "login" ? t("account.login") : t("account.register")}
                    </Button>
                </form>
                <button type="button" className="mt-4 text-xs text-stone-500 underline-offset-2 hover:underline" onClick={() => switchMode(mode === "login" ? "register" : "login")}>
                    {mode === "login" ? t("account.toRegister") : t("account.toLogin")}
                </button>
            </div>
        </div>
    );
}
