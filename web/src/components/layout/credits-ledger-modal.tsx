import { useEffect, useState } from "react";
import { Button, Modal, Table } from "antd";
import { Sparkles } from "lucide-react";
import { useTranslation } from "react-i18next";

import { RedeemCodeModal } from "@/components/layout/redeem-code-modal";
import { fetchBillingLedger, type BillingLedgerItem } from "@/lib/billing-client";
import { useAccountStore } from "@/stores/use-account-store";

function formatCredits(value: number) {
    return Number(value).toLocaleString(undefined, { maximumFractionDigits: 8 });
}

function ledgerTypeKey(item: BillingLedgerItem) {
    if (item.type === "charge") return "account.ledgerCharge";
    if (item.type === "refund") return "account.ledgerRefund";
    return item.amount < 0 ? "account.ledgerDeduct" : "account.ledgerGrant";
}

export function CreditsLedgerModal({ open, onClose }: { open: boolean; onClose: () => void }) {
    const { i18n, t } = useTranslation();
    const user = useAccountStore((state) => state.user);
    const [items, setItems] = useState<BillingLedgerItem[]>([]);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState("");
    const [redeemOpen, setRedeemOpen] = useState(false);

    useEffect(() => {
        if (!open) return;
        let cancelled = false;
        setLoading(true);
        setError("");
        void fetchBillingLedger()
            .then((payload) => {
                if (!cancelled) setItems(payload.items || []);
            })
            .catch((err) => {
                if (!cancelled) setError(err instanceof Error ? err.message : t("account.ledgerFailed"));
            })
            .finally(() => {
                if (!cancelled) setLoading(false);
            });
        return () => {
            cancelled = true;
        };
    }, [open, t]);

    return (
        <Modal title={t("account.ledgerTitle")} open={open} onCancel={onClose} footer={null} centered destroyOnHidden width={720}>
            <div className="mb-3 flex items-center justify-between gap-3">
                <span className="text-xs text-stone-500">
                    {t("account.ledgerBalance", { credits: formatCredits(user?.credits || 0) })}
                </span>
                <Button size="small" type="primary" icon={<Sparkles className="size-3.5" />} onClick={() => setRedeemOpen(true)}>
                    {t("account.redeemTitle")}
                </Button>
            </div>
            <RedeemCodeModal open={redeemOpen} onClose={() => setRedeemOpen(false)} />
            {error ? <div className="mb-3 text-xs text-red-500">{error}</div> : null}
            <Table
                rowKey="id"
                size="small"
                loading={loading}
                pagination={false}
                locale={{ emptyText: t("account.ledgerEmpty") }}
                dataSource={items}
                scroll={{ y: 420 }}
                columns={[
                    {
                        title: t("account.ledgerTime"),
                        dataIndex: "createdAt",
                        width: 150,
                        render: (value: number) => new Date(value).toLocaleString(i18n.resolvedLanguage, { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }),
                    },
                    {
                        title: t("account.ledgerType"),
                        width: 80,
                        render: (_, record) => t(ledgerTypeKey(record)),
                    },
                    {
                        title: t("account.ledgerDetail"),
                        render: (_, record) => {
                            const detail = [record.model, record.note && record.note !== "admin-grant" && record.note !== "admin-deduct" ? record.note : ""].filter(Boolean).join(" · ");
                            return detail || "—";
                        },
                    },
                    {
                        title: t("account.ledgerAmount"),
                        dataIndex: "amount",
                        width: 100,
                        render: (value: number) => (
                            <span className={value < 0 ? "text-red-500" : "text-emerald-600"}>
                                {value > 0 ? "+" : ""}
                                {formatCredits(value)}
                            </span>
                        ),
                    },
                    {
                        title: t("account.ledgerBalanceAfter"),
                        dataIndex: "balanceAfter",
                        width: 100,
                        render: (value: number) => formatCredits(value),
                    },
                ]}
            />
        </Modal>
    );
}
