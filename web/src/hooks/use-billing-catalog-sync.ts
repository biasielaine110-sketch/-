import { useEffect } from "react";

import { fetchBillingCatalogVersion } from "@/lib/billing-client";
import { refreshBillingCatalog } from "@/lib/billing-session";
import type { BillingRole } from "@/lib/billing-client";

const POLL_INTERVAL_MS = 15_000;

/**
 * 普通账户目录自动同步。
 *
 * 管理员在另一个会话（甚至另一台机器）改价 / 改发布列表，前端事件传不过来，
 * 所以这里轮询一个轻量版本接口：catalogUpdatedAt 变化了才重拉完整目录（渠道 + 价格）。
 * 只给普通账户启用；管理员本地配置不会被覆盖。
 */
export function useBillingCatalogSync(role: BillingRole | undefined) {
    useEffect(() => {
        if (role !== "user") return;

        let disposed = false;
        let inFlight = false;
        let version: number | null = null;

        const check = async () => {
            if (disposed || inFlight || document.visibilityState !== "visible") return;
            inFlight = true;
            try {
                const snapshot = await fetchBillingCatalogVersion();
                if (disposed) return;
                const next = Number(snapshot.catalogUpdatedAt) || 0;
                if (version === null) {
                    version = next;
                    return;
                }
                if (next !== version) {
                    version = next;
                    await refreshBillingCatalog();
                }
            } catch {
                // 单次失败忽略，下一轮自动重试
            } finally {
                inFlight = false;
            }
        };

        void check();
        const timer = window.setInterval(() => void check(), POLL_INTERVAL_MS);
        const onVisible = () => {
            if (document.visibilityState === "visible") void check();
        };
        document.addEventListener("visibilitychange", onVisible);
        window.addEventListener("nww-billing-refresh", onVisible);

        return () => {
            disposed = true;
            window.clearInterval(timer);
            document.removeEventListener("visibilitychange", onVisible);
            window.removeEventListener("nww-billing-refresh", onVisible);
        };
    }, [role]);
}
