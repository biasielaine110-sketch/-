import { useEffect, useRef, useState } from "react";
import { Button, Modal } from "antd";
import { useTranslation } from "react-i18next";

import { acknowledgeBillingPush, fetchPendingBillingPushes, type BillingPushMessage } from "@/lib/billing-client";
import { useAccountStore } from "@/stores/use-account-store";

const POLL_INTERVAL_MS = 3000;

export function AdminPushGate() {
    const { t } = useTranslation();
    const user = useAccountStore((state) => state.user);
    const [message, setMessage] = useState<BillingPushMessage | null>(null);
    const activeId = useRef("");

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

    return (
        <Modal
            open={Boolean(message)}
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
    );
}
