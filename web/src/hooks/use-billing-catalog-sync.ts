import { useEffect } from "react";

import { fetchBillingCatalogVersion } from "@/lib/billing-client";
import { getAppliedCatalogToken, isBillingCatalogApplied, refreshBillingCatalog } from "@/lib/billing-session";
import type { BillingRole } from "@/lib/billing-client";

// 版本探测已从服务端写请求队列中解耦；缩短轮询窗口，让跨设备发布更快到达。
const POLL_INTERVAL_MS = 5_000;

/**
 * 普通账户目录自动同步。
 *
 * 管理员在另一个会话（甚至另一台机器）改价 / 改发布列表，前端事件传不过来，
 * 所以这里轮询一个轻量版本接口：版本令牌变了才重拉完整目录（渠道 + 价格）。
 * 只给普通账户启用；管理员本地配置不会被覆盖。
 *
 * 🔴 比对的是「令牌」而不是单一时间戳：
 * 令牌 = catalogUpdatedAt + 目录内容指纹（发布列表 / 价格表 / 渠道表）。
 * 只比时间戳的话，任何一次没推进时间戳的保存（历史遗留路径、或直接改数据）都会让
 * 普通账户永远停在旧目录 —— 用户看到的就是「管理员明明改了、我这边还是旧的」。
 * 指纹由服务端算好，前端只做字符串比对，不关心内容细节。
 *
 * 🔴 基线必须取「页面实际已应用的目录令牌」（getAppliedCatalogToken），
 * 不能用第一次探测到的服务端令牌当基线：页面若在旧目录状态下打开（或 HMR 重挂 hook），
 * 拿服务端当前令牌当基线会让它永远认为"没变化"，再也不刷新 —— 这正是
 * 「明明保存了、普通账户还是只显示一个模型」的另一种成因。
 */
export function useBillingCatalogSync(role: BillingRole | undefined) {
    useEffect(() => {
        if (role !== "user") return;

        let disposed = false;
        let inFlight = false;

        const check = async () => {
            if (disposed || inFlight || document.visibilityState !== "visible") return;
            inFlight = true;
            try {
                const snapshot = await fetchBillingCatalogVersion();
                if (disposed) return;
                const next = String(snapshot.catalogToken || snapshot.catalogUpdatedAt || "");
                if (!next) return;
                const applied = getAppliedCatalogToken();
                // 目录还没成功应用过，或当前目录曾被清空后 token 仍残留，都必须重拉。
                if (!isBillingCatalogApplied() || !applied) {
                    await refreshBillingCatalog();
                    return;
                }
                if (next !== applied) {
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
        window.addEventListener("focus", onVisible);
        window.addEventListener("online", onVisible);

        return () => {
            disposed = true;
            window.removeEventListener("focus", onVisible);
            window.removeEventListener("online", onVisible);
            window.clearInterval(timer);
            document.removeEventListener("visibilitychange", onVisible);
            window.removeEventListener("nww-billing-refresh", onVisible);
        };
    }, [role]);
}
