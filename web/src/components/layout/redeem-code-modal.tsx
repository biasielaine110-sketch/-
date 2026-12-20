import { useEffect, useState } from "react";
import { Button, Input, Modal } from "antd";
import { ExternalLink, KeyRound, Sparkles } from "lucide-react";
import { useTranslation } from "react-i18next";

import { fetchRedeemInfo, redeemBillingCode, type BillingRedeemLink } from "@/lib/billing-client";
import { useAccountStore } from "@/stores/use-account-store";

function formatCredits(value: number) {
    return Number(value).toLocaleString(undefined, { maximumFractionDigits: 8 });
}

/**
 * 自助充值弹窗：上半部分是可配置的商品购买链接，下半部分是卡密兑换。
 * 普通用户输入卡密 -> 服务端校验一码一用 -> 积分立即到账并刷新顶栏余额。
 */
export function RedeemCodeModal({ open, onClose }: { open: boolean; onClose: () => void }) {
    const { t } = useTranslation();
    const user = useAccountStore((state) => state.user);
    const setUser = useAccountStore((state) => state.setUser);
    const [code, setCode] = useState("");
    const [submitting, setSubmitting] = useState(false);
    const [error, setError] = useState("");
    const [success, setSuccess] = useState("");
    const [links, setLinks] = useState<BillingRedeemLink[]>([]);
    const [amounts, setAmounts] = useState<number[]>([]);
    const [loading, setLoading] = useState(false);

    useEffect(() => {
        if (!open) return;
        setError("");
        setSuccess("");
        let cancelled = false;
        setLoading(true);
        void fetchRedeemInfo()
            .then((payload) => {
                if (cancelled) return;
                setLinks(payload.links || []);
                setAmounts(payload.amounts || []);
            })
            .catch(() => {
                // 入口信息拉取失败不阻断兑换
            })
            .finally(() => {
                if (!cancelled) setLoading(false);
            });
        return () => {
            cancelled = true;
        };
    }, [open]);

    useEffect(() => {
        if (!open) return;
        setCode("");
        setError("");
        setSuccess("");
    }, [open]);

    const submit = async () => {
        const value = code.trim();
        if (!value || submitting) return;
        setSubmitting(true);
        setError("");
        setSuccess("");
        try {
            const payload = await redeemBillingCode(value);
            setUser(payload.user);
            setCode("");
            setSuccess(t("account.redeemSuccess", { amount: formatCredits(payload.amount) }));
        } catch (err) {
            setError(err instanceof Error ? err.message : t("account.redeemFailed"));
        } finally {
            setSubmitting(false);
        }
    };

    return (
        <Modal
            title={
                <span className="inline-flex items-center gap-2">
                    <Sparkles className="size-4" />
                    {t("account.redeemTitle")}
                </span>
            }
            open={open}
            onCancel={onClose}
            footer={null}
            centered
            destroyOnHidden
            width={520}
        >
            <div className="space-y-4">
                <div className="rounded-lg border border-stone-200 p-3 text-xs text-stone-500 dark:border-stone-800">
                    <div className="flex items-center justify-between">
                        <span>{t("account.redeemBalance")}</span>
                        <span className="text-sm font-medium text-stone-800 dark:text-stone-100">{formatCredits(user?.credits || 0)} {t("account.credits")}</span>
                    </div>
                </div>

                {links.length ? (
                    <div className="space-y-2">
                        <div className="text-xs font-medium text-stone-500">{t("account.redeemBuyTitle")}</div>
                        <div className="flex flex-wrap gap-2">
                            {links.map((link) =>
                                /^https?:\/\//i.test(link.url) ? (
                                    <a
                                        key={link.id || link.url}
                                        href={link.url}
                                        target="_blank"
                                        rel="noreferrer noopener"
                                        className="inline-flex items-center gap-1.5 rounded-md border border-stone-200 px-2.5 py-1.5 text-xs text-stone-700 transition hover:border-stone-400 hover:text-stone-950 dark:border-stone-700 dark:text-stone-200 dark:hover:border-stone-500"
                                    >
                                        <ExternalLink className="size-3.5" />
                                        {link.label || t("account.redeemBuyLink")}
                                    </a>
                                ) : (
                                    <span key={link.id || link.url} className="inline-flex items-center gap-1.5 rounded-md border border-stone-200 px-2.5 py-1.5 text-xs text-stone-500 dark:border-stone-700">
                                        {link.label || link.url}
                                    </span>
                                ),
                            )}
                        </div>
                        {amounts.length ? (
                            <div className="text-[11px] text-stone-400">
                                {t("account.redeemAmountsHint", { amounts: amounts.map((amount) => formatCredits(amount)).join(" / ") })}
                            </div>
                        ) : null}
                    </div>
                ) : (
                    <div className="text-xs text-stone-400">{loading ? t("account.redeemLoading") : t("account.redeemNoLinks")}</div>
                )}

                <div className="space-y-2">
                    <div className="text-xs font-medium text-stone-500">{t("account.redeemInputTitle")}</div>
                    <div className="flex items-center gap-2">
                        <Input
                            className="min-w-0 flex-1"
                            prefix={<KeyRound className="size-4 text-stone-400" />}
                            value={code}
                            placeholder={t("account.redeemPlaceholder")}
                            onChange={(event) => setCode(event.target.value)}
                            onPressEnter={() => void submit()}
                            autoComplete="off"
                            spellCheck={false}
                        />
                        <Button type="primary" onClick={() => void submit()} loading={submitting} disabled={!code.trim()}>
                            {t("account.redeemSubmit")}
                        </Button>
                    </div>
                    {error ? <div className="text-xs text-red-500">{error}</div> : null}
                    {success ? <div className="text-xs text-emerald-600">{success}</div> : null}
                    <div className="text-[11px] text-stone-400">{t("account.redeemHint")}</div>
                </div>
            </div>
        </Modal>
    );
}
