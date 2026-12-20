import type { FormEvent, ReactNode } from "react";
import { useEffect, useRef, useState } from "react";
import { Button, Input } from "antd";
import { ArrowRight, LockKeyhole, ShieldCheck } from "lucide-react";
import { useTranslation } from "react-i18next";

import { AuthShell } from "@/components/layout/auth-shell";
import {
    expiredAccessExpiry,
    formatAccessExpiry,
    grantAccess,
    isAccessGranted,
    isAccessPassword,
} from "@/lib/access-gate";

/**
 * 整站门禁：没过密码就只渲染这一屏，**画布与路由都不挂载**（数据 / 请求一个都不会发出去）。
 *
 * 三处细节容易漏：
 *  ① **免密 1 天**：判定只看 `localStorage` 里的到期时间戳，不靠「本次会话」——
 *    关掉标签页再打开仍然是免密的，到期才问；
 *  ② **页面开着也会过期**：光在挂载时判一次不够，标签页挂一整夜再点会一直放行 →
 *    定时器（60 秒）+ `visibilitychange` 各判一次，过期立刻退回锁屏；
 *  ③ **不要小眼睛**：`visibilityToggle={false}`（用户口径），输错就清空并重新聚焦。
 */
export function AccessGate({ children }: { children: ReactNode }) {
    const { t } = useTranslation();
    const [granted, setGranted] = useState(() => isAccessGranted());
    const [password, setPassword] = useState("");
    const [wrong, setWrong] = useState(false);
    const [unlocking, setUnlocking] = useState(false);
    const inputRef = useRef<HTMLInputElement>(null);
    const unlockTimer = useRef<number | null>(null);

    useEffect(() => {
        if (!granted) return;
        const check = () => {
            if (!isAccessGranted()) setGranted(false);
        };
        const timer = window.setInterval(check, 60_000);
        document.addEventListener("visibilitychange", check);
        return () => {
            window.clearInterval(timer);
            document.removeEventListener("visibilitychange", check);
        };
    }, [granted]);

    useEffect(() => {
        if (!granted) inputRef.current?.focus();
    }, [granted]);

    useEffect(() => {
        return () => {
            if (unlockTimer.current) window.clearTimeout(unlockTimer.current);
        };
    }, []);

    // 已经放行：不再渲染任何门禁 UI，直接把整棵树交出去。
    if (granted) return <>{children}</>;

    const submit = (event?: FormEvent) => {
        event?.preventDefault();
        if (!password.trim() || unlocking) return;
        if (isAccessPassword(password)) {
            setWrong(false);
            setUnlocking(true);
            // 留一点时间播放「解锁」微动效，再把整棵树交出去。
            unlockTimer.current = window.setTimeout(() => {
                grantAccess();
                setPassword("");
                setGranted(true);
            }, 420);
            return;
        }
        setWrong(true);
        setPassword("");
        inputRef.current?.focus();
    };

    const expiredAt = expiredAccessExpiry();

    return (
        <AuthShell variant="access">
            <div className={wrong ? "auth-card-body auth-shake" : "auth-card-body"}>
                <div className="auth-card-badge" aria-hidden="true">
                    <LockKeyhole className="size-5" />
                </div>
                <h2 className="auth-card-title">{t("accessGate.title")}</h2>
                <p className="auth-card-hint">{t("accessGate.hint")}</p>
                <form className="auth-form" onSubmit={submit}>
                    <label className="auth-field" data-state={wrong ? "error" : undefined}>
                        <span className="auth-field-icon" aria-hidden="true">
                            <ShieldCheck className="size-4" />
                        </span>
                        <Input.Password
                            ref={inputRef as never}
                            variant="borderless"
                            size="large"
                            className="auth-input"
                            value={password}
                            status={wrong ? "error" : undefined}
                            placeholder={t("accessGate.placeholder")}
                            autoComplete="current-password"
                            visibilityToggle={false}
                            onChange={(event) => {
                                setPassword(event.target.value);
                                if (wrong) setWrong(false);
                            }}
                        />
                    </label>
                    {wrong ? (
                        <div className="auth-error" role="alert">
                            {t("accessGate.wrong")}
                        </div>
                    ) : null}
                    <Button
                        type="primary"
                        size="large"
                        htmlType="submit"
                        block
                        loading={unlocking}
                        disabled={!password.trim()}
                        className="auth-submit"
                        icon={unlocking ? undefined : <ArrowRight className="size-4" />}
                        iconPosition="end"
                    >
                        {t("accessGate.submit")}
                    </Button>
                </form>
                <div className="auth-notes">
                    <div>{t("accessGate.remember")}</div>
                    {expiredAt > 0 ? <div>{t("accessGate.expiredAt", { expiry: formatAccessExpiry(expiredAt) })}</div> : null}
                </div>
            </div>
        </AuthShell>
    );
}
