/**
 * 首次手势自动授权（用户 2027-01-03：尽可能降低新人的配置成本）。
 *
 * Chrome 两类授权都必须在「用户激活」窗口内发起，无法静默完成：
 * - LNA（本地网络访问）：公网页面直连 127.0.0.1 本机网关的前提；
 * - 本地文件夹媒体库 readwrite：浏览器重启后授权失效，旧流程要用户去找「授权访问」按钮。
 *
 * 这里在页面第一次 pointerdown / keydown 时自动替用户发起请求——
 * Chrome 只弹一次系统气泡，用户点「允许」即完成；拒绝后本会话不再重复打扰。
 * 授权成功后顶部横幅与左下角「允许直连」按钮会随订阅自动消失
 * （见 canvas-local-network-notice.tsx / CanvasZoomControls）。
 */
import { requestLocalNetworkAccess, shouldOfferLocalNetworkGrant } from "@/lib/local-network-access";
import { isLocalMediaLibraryPermissionLost, requestLocalMediaLibraryAccess } from "@/services/local-media-library";

let installed = false;

export function installFirstGestureGrants() {
    if (installed || typeof window === "undefined") return;
    installed = true;

    // `denied` 也没关系：requestLocalNetworkAccess 自己会短路返回，不重复弹气泡。
    let lnaAttempted = !shouldOfferLocalNetworkGrant();
    let mediaAttempted = false;

    const maybeRun = () => {
        if (!lnaAttempted && shouldOfferLocalNetworkGrant()) {
            lnaAttempted = true;
            // 用户激活窗口内发起 loopback 请求，Chrome 会弹出「允许访问本地网络」气泡。
            void requestLocalNetworkAccess();
        }
        if (!mediaAttempted) {
            mediaAttempted = true;
            void isLocalMediaLibraryPermissionLost()
                .then((lost) => {
                    if (lost) return requestLocalMediaLibraryAccess();
                    return undefined;
                })
                .catch(() => undefined);
        }
        if (lnaAttempted && mediaAttempted) detach();
    };

    const detach = () => {
        window.removeEventListener("pointerdown", maybeRun, true);
        window.removeEventListener("keydown", maybeRun, true);
    };

    window.addEventListener("pointerdown", maybeRun, true);
    window.addEventListener("keydown", maybeRun, true);
}
