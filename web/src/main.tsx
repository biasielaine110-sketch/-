import React from "react";
import { createRoot } from "react-dom/client";
import "antd/dist/reset.css";
import "streamdown/styles.css";
import "./styles/globals.css";
import { RouterProvider } from "react-router-dom";

import { AccessGate } from "@/components/layout/access-gate";
import { AccountGate } from "@/components/layout/account-gate";
import { AppProviders } from "@/components/layout/app-providers";
import { installBillingRequestPatches } from "@/lib/billing-client";
import "@/i18n";
import { installLoopbackNetworkPatches } from "@/lib/install-loopback-network-patches";
import { installFirstGestureGrants } from "@/lib/install-first-gesture-grants";
import { primeLocalNetworkAccess } from "@/lib/local-network-access";
import { router } from "@/router";
import { installHappyWanDirectorSkillsWhenReady } from "@/lib/canvas/happywan-director-skills";
import { installCaptainDramaSkillsWhenReady } from "@/lib/canvas/captain-drama-skills";
import { installOldx3dStoryboardSkillsWhenReady } from "@/lib/canvas/oldx3d-storyboard-skills";
import { installManjuLaoliSkillsWhenReady } from "@/lib/canvas/manju-laoli-skills";
import { installProduceWorkflowFullSkillsWhenReady } from "@/lib/canvas/produce-workflow-full-skills";
import { installProduceWorkflowSkillsWhenReady } from "@/lib/canvas/produce-workflow-skills";
import { installStandaloneDirectorSkillsWhenReady } from "@/lib/canvas/standalone-director-skills";
import { installZhiguaiDramaSkillsWhenReady } from "@/lib/canvas/zhiguai-drama-skills";
import { installExternalDocSkillsWhenReady } from "@/lib/canvas/external-doc-skills";
import { ensurePersistentStorage } from "@/services/storage-persistence";
import { ensureDefaultLocalMediaCache } from "@/services/local-media-library";

// Chrome LNA：给所有打向 127.0.0.1 的 fetch/axios 自动带上 targetAddressSpace。
// 必须在任何业务请求之前安装，否则授权成功后生图仍会静默挂起。
installLoopbackNetworkPatches();
installBillingRequestPatches();
// 首次手势自动授权：LNA「允许直连」+ 本地文件夹媒体库的 readwrite，
// 用户第一次点击/按键时自动发起请求，免去找「允许直连」「授权访问」按钮。
installFirstGestureGrants();

// Chrome 142+ 的本地网络授权：启动时预热一次。
// `prompt` 状态下会主动打一条 loopback 请求，把「允许访问本地网络」的气泡顶出来 ——
// 否则请求会静默挂起，画布上就是「一直读秒」（见 lib/local-network-access.ts）。
void primeLocalNetworkAccess();

// 媒体字节（图片/视频/音频）存在 IndexedDB / OPFS：默认是 best-effort，磁盘紧张时浏览器会
// **整站清掉**（用户看到的就是「一批视频变黑、图片全坏、找回 0 个」）。启动即申请持久化，
// 并打一条 usage/quota 日志，下次再丢能直接判断是配额被清还是写盘失败。
void ensurePersistentStorage();
// 本机默认媒体库目录：没手动指定时建好 D:\Nww画布\画布媒体库（缺 D 盘落 E 盘），新建画布之前就能落盘。
void ensureDefaultLocalMediaCache();
installProduceWorkflowSkillsWhenReady();
installProduceWorkflowFullSkillsWhenReady();
installHappyWanDirectorSkillsWhenReady();
installManjuLaoliSkillsWhenReady();
installZhiguaiDramaSkillsWhenReady();
installCaptainDramaSkillsWhenReady();
installOldx3dStoryboardSkillsWhenReady();
installStandaloneDirectorSkillsWhenReady();
installExternalDocSkillsWhenReady();

document.body.style.fontFamily = '"SF Pro Display","SF Pro Text","PingFang SC","Microsoft YaHei","Helvetica Neue",sans-serif';

// 发版后懒加载 chunk 已换哈希：Vite 抛 vite:preloadError，硬刷一次拉新 index.html。
// 与 index.html 内联自愈脚本同口径：60 秒时间窗防重入，避免长期标签页跨多次发版后无法自愈。
window.addEventListener("vite:preloadError", (event) => {
    event.preventDefault();
    try {
        const key = "nww-stale-asset-reload";
        const last = Number(sessionStorage.getItem(key) || "0");
        const now = Date.now();
        if (last && now - last < 60 * 1000) return;
        sessionStorage.setItem(key, String(now));
        location.reload();
    } catch {
        location.reload();
    }
});

createRoot(document.getElementById("root")!).render(
    <React.StrictMode>
        <AppProviders>
            {/* 整站门禁：没过密码连 router 都不挂载（1 天免密，见 lib/access-gate.ts）。 */}
            <AccessGate>
                <AccountGate>
                    <RouterProvider router={router} />
                </AccountGate>
            </AccessGate>
        </AppProviders>
    </React.StrictMode>,
);
