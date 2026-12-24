import { useEffect, useRef, useState } from "react";
import { Button, Modal } from "antd";
import { useTranslation } from "react-i18next";

import { acknowledgeBillingPush, fetchPendingBillingPushes, reportUpdateConfirmation, type BillingPushMessage } from "@/lib/billing-client";
import { useAccountStore } from "@/stores/use-account-store";

const POLL_INTERVAL_MS = 3000;

export function AdminPushGate() {
    const { t } = useTranslation();
    const user = useAccountStore((state) => state.user);
    const [message, setMessage] = useState<BillingPushMessage | null>(null);
    const [siteUpdateRequired, setSiteUpdateRequired] = useState(false);
    const [siteUpdateReason, setSiteUpdateReason] = useState<"outdated" | "check-failed">("outdated");
    const activeId = useRef("");

    useEffect(() => {
        const onSiteVersionBlocked = (event: Event) => {
            const detail = (event as CustomEvent<{ reason?: "outdated" | "check-failed" }>).detail;
            setSiteUpdateReason(detail?.reason === "check-failed" ? "check-failed" : "outdated");
            setSiteUpdateRequired(true);
        };
        window.addEventListener("nww-site-version-blocked", onSiteVersionBlocked);
        return () => window.removeEventListener("nww-site-version-blocked", onSiteVersionBlocked);
    }, []);

    useEffect(() => {
        const app = document.getElementById("nww-account-app");
        if (!app) return;
        if (siteUpdateRequired) {
            app.setAttribute("inert", "");
            app.setAttribute("aria-busy", "true");
        } else {
            app.removeAttribute("inert");
            app.removeAttribute("aria-busy");
        }
        return () => {
            app.removeAttribute("inert");
            app.removeAttribute("aria-busy");
        };
    }, [siteUpdateRequired]);

    useEffect(() => {
        if (user?.role !== "user") {
            setMessage(null);
            activeId.current = "";
            return;
        }
        let disposed = false;
        const poll = () => {
            if (disposed || document.visibilityState === "hidden" || activeId.current) return;
            void fetchPendingBillingPushes()
                .then((payload) => {
                    if (disposed || activeId.current) return;
                    const next = payload.items?.[0];
                    if (!next) return;
                    activeId.current = next.id;
                    setMessage(next);
                })
                .catch((error) => {
                    if (!disposed) console.warn("[admin-push] pending push poll failed", error);
                });
        };
        poll();
        const timer = window.setInterval(poll, POLL_INTERVAL_MS);
        const onVisible = () => {
            if (document.visibilityState === "visible") poll();
        };
        document.addEventListener("visibilitychange", onVisible);
        return () => {
            disposed = true;
            window.clearInterval(timer);
            document.removeEventListener("visibilitychange", onVisible);
        };
    }, [user?.id, user?.role]);

    const confirm = async () => {
        if (!message) return;
        const current = message;
        try {
            await acknowledgeBillingPush(current.id);
            setMessage(null);
            activeId.current = "";
            if (current.kind === "refresh") window.location.reload();
        } catch {
            // Keep the modal locked until the server confirms the acknowledgement.
        }
    };

    if (user?.role !== "user") return null;

    const acknowledgeSiteUpdate = () => {
        void reportUpdateConfirmation()
            .catch((error) => console.error("[generation-log] update confirmation was not recorded", error))
            .finally(() => window.location.reload());
    };

    return (
        <>
            <Modal
                open={siteUpdateRequired}
            title="网站版本需要更新"
            closable={false}
            maskClosable={false}
            keyboard={false}
            centered
            zIndex={2100}
            footer={<Button type="primary" block onClick={acknowledgeSiteUpdate}>确认并刷新</Button>}
        >
            <p className="text-sm leading-6 text-stone-700 dark:text-stone-200">{siteUpdateReason === "check-failed" ? "暂时无法确认当前网站版本。为避免使用旧版本生成，请确认刷新网站后再继续操作。" : "当前网站版本已过期。请确认刷新到最新版本后再继续操作；确认前画布操作和生成都会被阻止。"}</p>
        </Modal>
        <Modal
            open={!siteUpdateRequired && Boolean(message)}
            title={message?.title || t("adminPush.title")}
            closable={false}
            maskClosable={false}
            keyboard={false}
            centered
            footer={<Button type="primary" block onClick={() => void confirm()}>{t("adminPush.confirm")}</Button>}
        >
            <p className="whitespace-pre-wrap text-sm leading-6 text-stone-700 dark:text-stone-200">{message?.content}</p>
            {message?.kind === "refresh" ? <p className="mt-3 text-xs text-stone-500">{t("adminPush.refreshHint")}</p> : null}
        </Modal>
        </>
    );
}
