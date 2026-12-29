import axios from "axios";

declare const __NWW_BUILD_ID__: string;

import { getActiveBillingJob, setActiveBillingJob } from "@/lib/billing-runtime";
import { useAccountStore } from "@/stores/use-account-store";
import type { BillingPriceMap } from "@/lib/billing-price";
import { beginChatUsage, endChatUsage, estimateMessagesTokens, readChatUsage, CHAT_HOLD_OUTPUT_TOKENS } from "@/lib/billing-usage";

export type BillingRole = "admin" | "user";

export type BillingUser = {
    id: string;
    username: string;
    email?: string;
    role: BillingRole;
    credits: number;
    disabled: boolean;
    createdAt: number;
};

export type GenerationEventItem = {
    id: string;
    userId: string;
    username?: string;
    kind: "image" | "video" | "audio" | "text" | "update";
    model: string;
    channelId?: string;
    units: number;
    createdAt: number;
};

export type BillingLedgerItem = {
    id: string;
    userId?: string;
    type: "grant" | "charge" | "refund";
    amount: number;
    balanceAfter: number;
    model?: string;
    kind?: string;
    jobId?: string;
    note?: string;
    actorId?: string;
    createdAt: number;
};

type BillingResponse<T> = T & { ok: boolean; error?: string };

async function billingRequest<T>(path: string, init?: RequestInit): Promise<T> {
    const requestPath = /\/api\/billing\/(catalog|catalog-version)(?:\?|$)/.test(path)
        ? `${path}${path.includes("?") ? "&" : "?"}_=${Date.now()}`
        : path;
    const response = await fetch(requestPath, {
        credentials: "include",
        ...init,
        cache: "no-store",
        headers: {
            "Content-Type": "application/json",
            ...(init?.headers || {}),
        },
    });
    const payload = (await response.json().catch(() => ({}))) as BillingResponse<T>;
    if (!response.ok || payload.ok === false) {
        if (response.status === 409 && /网站版本已过期/.test(String(payload.error || "")) && typeof window !== "undefined") {
            window.dispatchEvent(new CustomEvent("nww-site-version-blocked", { detail: { reason: "outdated" } }));
        }
        throw new Error(payload.error || `请求失败 (${response.status})`);
    }
    return payload;
}

export function fetchBillingMe() {
    return billingRequest<{ user: BillingUser }>("/api/billing/me");
}

export function loginBilling(username: string, password: string) {
    return billingRequest<{ user: BillingUser }>("/api/billing/login", {
        method: "POST",
        body: JSON.stringify({ username, password }),
    });
}

export function sendRegisterCode(email: string) {
    return billingRequest<{ cooldownSec: number }>("/api/billing/register/code", {
        method: "POST",
        body: JSON.stringify({ email }),
    });
}

export function registerBilling(username: string, password: string, email: string, code: string) {
    return billingRequest<{ user: BillingUser }>("/api/billing/register", {
        method: "POST",
        body: JSON.stringify({ username, password, email, code }),
    });
}

export function logoutBilling() {
    return billingRequest<{ ok: true }>("/api/billing/logout", { method: "POST", body: "{}" });
}

export type BillingModelColors = { family: Record<string, string>; route: Record<string, string> };

export type BillingModelPreferences = {
    imageModel: string;
    videoModel: string;
    textModel: string;
    audioModel: string;
};

export function fetchBillingCatalog() {
    return billingRequest<{
        channels: unknown[];
        prices: BillingPriceMap;
        modelColors?: BillingModelColors;
        modelPreferences?: BillingModelPreferences | null;
        publishedModels: string[];
        hasServerKeys: boolean;
        catalogUpdatedAt?: number;
        catalogToken?: string;
    }>("/api/billing/catalog");
}

/** 轻量目录版本探测：回版本令牌（时间戳 + 目录内容指纹）。带上次令牌仅作请求标识，服务端总是回当前令牌。 */
export function fetchBillingCatalogVersion(token?: string) {
    const suffix = token ? `?token=${encodeURIComponent(token)}` : "";
    return billingRequest<{ catalogUpdatedAt?: number; catalogToken?: string }>(`/api/billing/catalog-version${suffix}`);
}

export function fetchBillingLedger() {
    return billingRequest<{ items: BillingLedgerItem[] }>("/api/billing/ledger");
}

export function fetchAdminBillingLedger(userId: string) {
    return billingRequest<{ user: BillingUser; items: BillingLedgerItem[] }>(`/api/billing/admin/ledger?userId=${encodeURIComponent(userId)}`);
}

export async function fetchAdminGenerationEvents(userId: string) {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 8000);
    try {
        const response = await fetch(`/api/generation-log?userId=${encodeURIComponent(userId)}`, {
            credentials: "include",
            cache: "no-store",
            signal: controller.signal,
        });
        const payload = await response.json().catch(() => ({})) as { ok?: boolean; error?: string; items?: GenerationEventItem[] };
        if (!response.ok || payload.ok === false) throw new Error(payload.error || `请求失败 (${response.status})`);
        return { items: Array.isArray(payload.items) ? payload.items : [] };
    } finally {
        window.clearTimeout(timer);
    }
}

export type AdminPushKind = "refresh" | "notice";
export type BillingPushMessage = {
    id: string;
    targetUserId?: string;
    kind: AdminPushKind;
    title: string;
    content: string;
    createdAt: number;
    expiresAt: number;
};

export function sendAdminPush(input: { userId: string; kind: AdminPushKind; title?: string; content?: string }) {
    return billingRequest<{ message: BillingPushMessage; sentCount: number }>("/api/billing/admin/push", {
        method: "POST",
        body: JSON.stringify(input),
    });
}

export function fetchPendingBillingPushes() {
    return billingRequest<{ items: BillingPushMessage[] }>("/api/billing/push/pending");
}

export function acknowledgeBillingPush(id: string) {
    return billingRequest<{ acknowledged: boolean }>("/api/billing/push/ack", {
        method: "POST",
        body: JSON.stringify({ id }),
    });
}

export type BillingRedeemLink = { id: string; label: string; url: string };
export type BillingRedeemCode = {
    id: string;
    code: string;
    amount: number;
    batch: string;
    createdAt: number;
    usedBy: string;
    usedAt: number;
};

/** 普通用户：获取自助充值入口信息（商品链接 + 可兑换面额）。 */
export function fetchRedeemInfo() {
    return billingRequest<{ links: BillingRedeemLink[]; amounts: number[] }>("/api/billing/redeem/info");
}

/** 普通用户：用卡密给自己充值积分。 */
export function redeemBillingCode(code: string) {
    return billingRequest<{ credits: number; amount: number; user: BillingUser }>("/api/billing/redeem", {
        method: "POST",
        body: JSON.stringify({ code }),
    });
}

/** 管理员：查看卡密列表与商品链接。 */
export function fetchAdminRedeem() {
    return billingRequest<{ codes: BillingRedeemCode[]; links: BillingRedeemLink[] }>("/api/billing/admin/redeem");
}

/** 管理员：生成一批随机卡密（或导入外部卡密）。 */
export function createAdminRedeemCodes(payload: { amount: number; count?: number; prefix?: string; batch?: string; codes?: string[] }) {
    return billingRequest<{ added: BillingRedeemCode[]; total: number }>("/api/billing/admin/redeem", {
        method: "POST",
        body: JSON.stringify(payload),
    });
}

/** 管理员：作废未使用的卡密。 */
export function deleteAdminRedeemCodes(ids: string[]) {
    return billingRequest<{ removed: number; total: number }>("/api/billing/admin/redeem/delete", {
        method: "POST",
        body: JSON.stringify({ ids }),
    });
}

/** 管理员：保存商品链接列表。 */
export function saveAdminRedeemLinks(links: BillingRedeemLink[]) {
    return billingRequest<{ links: BillingRedeemLink[] }>("/api/billing/admin/redeem/links", {
        method: "PUT",
        body: JSON.stringify({ links }),
    });
}

export function fetchAdminUsers() {
    return billingRequest<{ users: BillingUser[] }>("/api/billing/admin/users");
}

export function createAdminUser(username: string, password: string, email?: string) {
    return billingRequest<{ user: BillingUser }>("/api/billing/admin/create-user", {
        method: "POST",
        body: JSON.stringify({ username, password, email }),
    });
}

export function requestAdminGrantCode() {
    return billingRequest<{ cooldownSec: number }>("/api/billing/admin/grant/code", {
        method: "POST",
        body: "{}",
    });
}

export function grantAdminCredits(userId: string, amount: number, code: string, note?: string) {
    return billingRequest<{
        user: BillingUser;
        amount: number;
        balanceBefore: number;
        balanceAfter: number;
    }>("/api/billing/admin/grant", {
        method: "POST",
        body: JSON.stringify({ userId, amount, code, note }),
    });
}

export function setAdminUserDisabled(userId: string, disabled: boolean) {
    return billingRequest<{ user: BillingUser }>("/api/billing/admin/disable", {
        method: "POST",
        body: JSON.stringify({ userId, disabled }),
    });
}

export function deleteAdminUser(userId: string) {
    return billingRequest<{ ok: true }>("/api/billing/admin/delete", {
        method: "POST",
        body: JSON.stringify({ userId }),
    });
}

export function setAdminUserPassword(userId: string, password: string, currentPassword?: string) {
    return billingRequest<{ user: BillingUser }>("/api/billing/admin/password", {
        method: "POST",
        body: JSON.stringify({ userId, password, currentPassword }),
    });
}

export function saveAdminPrices(prices: BillingPriceMap) {
    return billingRequest<{ prices: BillingPriceMap }>("/api/billing/admin/prices", {
        method: "PUT",
        body: JSON.stringify({ prices }),
    });
}

export function fetchAdminChannels() {
    return billingRequest<{ channels: unknown[]; prices: BillingPriceMap; publishedModels: string[]; modelColors?: BillingModelColors; modelPreferences?: BillingModelPreferences | null }>("/api/billing/admin/channels");
}

export function syncAdminChannels(channels: unknown[], prices?: BillingPriceMap, modelColors?: BillingModelColors) {
    return billingRequest<{ prices: BillingPriceMap }>("/api/billing/admin/channels", {
        method: "PUT",
        body: JSON.stringify({ channels, prices, modelColors }),
    });
}

/** 管理员：单独保存模型标色（点色板即上传，不随渠道全量保存）。 */
export function saveAdminModelColor(change: { scope: keyof BillingModelColors; key: string; color: string }) {
    return billingRequest<{ modelColors: BillingModelColors }>("/api/billing/admin/model-colors", {
        method: "PUT",
        body: JSON.stringify({ change }),
    });
}

/** 管理员：保存默认模型偏好，普通账户随目录同步。 */
export function saveAdminModelPreferences(modelPreferences: BillingModelPreferences) {
    return billingRequest<{ modelPreferences: BillingModelPreferences }>("/api/billing/admin/model-preferences", {
        method: "PUT",
        body: JSON.stringify({ modelPreferences }),
    });
}

export function saveAdminPublishedModels(publishedModels: string[], prices?: BillingPriceMap, channels?: unknown[]) {
    return billingRequest<{ publishedModels: string[]; prices: BillingPriceMap; channels?: unknown[]; catalogUpdatedAt?: number }>("/api/billing/admin/published", {
        method: "PUT",
        body: JSON.stringify({ publishedModels, prices, channels }),
    });
}

export function publishedModelId(channelId: string, modelName: string) {
    return `${channelId.trim()}::${modelName.trim()}`;
}

let verifiedSiteBuildId = "";

async function chargeGeneration(model: string, kind: "image" | "video" | "text" | "audio", units: number, charge?: { resolution?: string; seconds?: number; inputTokens?: number; maxOutputTokens?: number; channelId?: string }) {
    return billingRequest<{ jobId: string; amount: number; credits: number }>("/api/billing/charge", {
        method: "POST",
        body: JSON.stringify({
            model,
            kind,
            units,
            siteBuildId: verifiedSiteBuildId || __NWW_BUILD_ID__,
            // 渠道 id：同名模型在不同渠道是两条独立线路，计费必须按线路精确命中（用户 2026-12-20 第 01 条）。
            channelId: charge?.channelId,
            resolution: charge?.resolution,
            seconds: charge?.seconds,
            inputTokens: charge?.inputTokens,
            maxOutputTokens: charge?.maxOutputTokens,
        }),
    });
}

async function finishGeneration(jobId: string) {
    return billingRequest<{ credits: number }>("/api/billing/finish", {
        method: "POST",
        body: JSON.stringify({ jobId }),
    });
}

export async function recoverChargedVideoTask(input: {
    recoveryKey: string;
    model: string;
    channelId?: string;
    resolution?: string;
    seconds?: number;
    units?: number;
}) {
    if (isAdminAccount()) return { jobId: "", amount: 0, credits: 0, reused: true };
    return billingRequest<{ jobId: string; amount: number; credits: number; reused?: boolean }>("/api/billing/recover", {
        method: "POST",
        body: JSON.stringify({ kind: "video", ...input }),
    });
}

async function refundGeneration(jobId: string, reason: string) {
    return billingRequest<{ credits: number }>("/api/billing/refund", {
        method: "POST",
        body: JSON.stringify({ jobId, reason }),
    });
}

async function settleGeneration(jobId: string, usage: { inputTokens: number; outputTokens: number; estimated?: boolean }) {
    return billingRequest<{ credits: number; amount: number }>("/api/billing/settle", {
        method: "POST",
        body: JSON.stringify({ jobId, ...usage }),
    });
}

/**
 * 内容审核拦下的图片/视频失败必须退预扣。
 * 上游原文、聚算 `moderation_blocked`、灰苗 `prompt_content_rejected` 都会落到这里；
 * 超时、网络中断和其它上游失败仍然保留预扣，不能靠这一个条件扩大退分范围。
 */
export function isContentReviewRejection(error: unknown) {
    const message = error instanceof Error ? error.message : typeof error === "string" ? error : "";
    return /提示词未通过内容审核|内容审核未通过|内容审核失败|未通过内容审核|内容审核|内容拦截|审核未通过|prompt[_\s-]*content[_\s-]*rejected|moderation[_\s-]*blocked|content[_\s-]*policy/i.test(message);
}

function isBillingCancellation(error: unknown) {
    if (typeof DOMException !== "undefined" && error instanceof DOMException && error.name === "AbortError") return true;
    if (!error || typeof error !== "object") return false;
    const record = error as { name?: unknown; code?: unknown; message?: unknown };
    return record.name === "AbortError" || record.name === "CanceledError" || record.code === "ERR_CANCELED";
}

function isAdminAccount() {
    return useAccountStore.getState().user?.role === "admin";
}

/** 普通会员执行一次生成就记一条。统计失败不能挡住生成，管理员不记。 */
function reportGenerationEvent(kind: "image" | "video" | "audio" | "text" | "update", model: string, units: number, channelId?: string) {
    if (typeof window === "undefined" || isAdminAccount() || !model) return;
    void fetch("/api/generation-log", {
        method: "POST",
        credentials: "include",
        cache: "no-store",
        keepalive: true,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind, model, units, channelId: channelId || "" }),
    }).catch((error) => {
        console.error("[billing] generation event report failed", error);
    });
}

/** 普通会员点击「确认并刷新」时记一条。必须等请求落地再刷新，管理员不记。 */
export async function reportUpdateConfirmation() {
    if (typeof window === "undefined" || isAdminAccount()) return;
    const response = await fetch("/api/generation-log", {
        method: "POST",
        credentials: "include",
        cache: "no-store",
        keepalive: true,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind: "update", model: "确认更新", units: 1 }),
    });
    if (!response.ok) throw new Error(`确认更新记录失败 (${response.status})`);
}

function modelFromRequestBody(body: unknown) {
    if (typeof body === "string") {
        try {
            const parsed = JSON.parse(body) as { model?: unknown; model_name?: unknown };
            return String(parsed?.model || parsed?.model_name || "").trim();
        } catch {
            return "";
        }
    }
    if (typeof URLSearchParams !== "undefined" && body instanceof URLSearchParams) {
        return String(body.get("model") || body.get("model_name") || "").trim();
    }
    if (body && typeof body === "object" && !Array.isArray(body)) {
        const record = body as { model?: unknown; model_name?: unknown };
        return String(record.model || record.model_name || "").trim();
    }
    return "";
}

function activeJobForRequest(model: string) {
    const requestModel = String(model || "").trim();
    return requestModel ? getActiveBillingJob(requestModel) : getActiveBillingJob();
}

/**
 * 计费用的模型标识。
 *
 * 🔴 为什么要带渠道（2026-12-20 用户第 01 条）：同一模型名可能挂在多条渠道上，
 * 它们的单价不同。计费时必须带上渠道（`channelId::model`），否则服务端只能按模型名找价，
 * 就又回到「同名互相覆盖」的老问题。`channelId` 为空时退回旧的裸模型名（向后兼容）。
 */
export type BillingChargeModel = {
    /** 渠道 id（`channelId::model` 形式时才有）。 */
    channelId?: string;
    /** 裸模型名。 */
    model: string;
};

/** 从 `channelId::model` 或裸模型名解析出计费用的模型标识。 */
export function resolveBillingChargeModel(value: string): BillingChargeModel {
    const raw = String(value || "").trim();
    const index = raw.indexOf("::");
    if (index < 0) return { model: raw };
    const channelId = raw.slice(0, index).trim();
    const model = raw.slice(index + 2).trim();
    return { model, ...(channelId ? { channelId } : {}) };
}

export async function withChargedChat<T>(model: string, messages: unknown, run: () => Promise<T>, outputText?: () => string): Promise<T> {
    if (isAdminAccount()) return run();
    const target = resolveBillingChargeModel(model);
    reportGenerationEvent("text", target.model, 1, target.channelId);
    await ensureLatestSiteBeforeGeneration();
    if (getActiveBillingJob(target.model)) return run();
    const inputTokens = estimateMessagesTokens(messages);
    const charged = await chargeGeneration(target.model, "text", 1, { channelId: target.channelId, inputTokens, maxOutputTokens: CHAT_HOLD_OUTPUT_TOKENS });
    const previousJobId = getActiveBillingJob(target.model);
    setActiveBillingJob(charged.jobId, target.model);
    beginChatUsage();
    window.dispatchEvent(new Event("nww-billing-refresh"));
    try {
        const result = await run();
        const usage = readChatUsage({ messages, outputText: outputText?.() ?? (typeof result === "string" ? result : "") });
        await settleGeneration(charged.jobId, usage).catch(() => {});
        return result;
    } catch (error) {
        // 用户点「取消」只是中止本地等待；请求可能已经到达文本模型，不能按失败退预扣。
        if (!isBillingCancellation(error)) {
            await refundGeneration(charged.jobId, error instanceof Error ? error.message : "failed").catch(() => {});
        }
        throw error;
    } finally {
        endChatUsage();
        setActiveBillingJob(previousJobId, target.model);
        window.dispatchEvent(new Event("nww-billing-refresh"));
    }
}

export type ChargedGenerationOptions = { resolution?: string; seconds?: number; onCharged?: (jobId: string) => void | Promise<void>; refundOnError?: (error: unknown) => boolean };

async function fetchLatestSiteBuildId() {
    const url = new URL("/api/site-version", window.location.origin);
    url.searchParams.set("_", `${Date.now()}-${Math.random().toString(36).slice(2)}`);
    const response = await fetch(url.toString(), { cache: "no-store", credentials: "same-origin" });
    if (!response.ok) throw new Error(`无法检查网站版本 (${response.status})`);
    const payload = (await response.json()) as { buildId?: unknown };
    const buildId = String(payload.buildId || "").trim();
    if (!buildId) throw new Error("服务器没有返回网站版本");
    return buildId;
}

/**
 * 生成前版本闸门：先比较静态网站入口 hash，再检查已应用的计费目录。
 * 纯前端发版由 index.html 的 Vite 入口 hash 识别，目录令牌则继续识别价格/模型变化。
 */
async function blockForSiteRefresh(reason: "outdated" | "check-failed"): Promise<never> {
    window.dispatchEvent(new CustomEvent("nww-site-version-blocked", { detail: { reason } }));
    // 全局门禁确认并刷新前不允许生成流程继续。
    return new Promise<never>(() => {});
}

async function ensureLatestSiteBeforeGeneration() {
    if (typeof window === "undefined") return;

    try {
        const currentBuildId = String(__NWW_BUILD_ID__ || "").trim();
        const latestBuildId = await fetchLatestSiteBuildId();
        if (!currentBuildId) await blockForSiteRefresh("check-failed");
        if (latestBuildId !== currentBuildId) await blockForSiteRefresh("outdated");
        verifiedSiteBuildId = latestBuildId;
    } catch (error) {
        console.error("[billing] site version check failed; generation is blocked", error);
        await blockForSiteRefresh("check-failed");
    }

    const { getAppliedCatalogToken, isBillingCatalogApplied } = await import("@/lib/billing-session");
    if (!isBillingCatalogApplied()) return;
    const applied = getAppliedCatalogToken();
    if (!applied) return;
    try {
        const snapshot = await fetchBillingCatalogVersion(applied);
        const latest = String(snapshot.catalogToken || snapshot.catalogUpdatedAt || "");
        if (latest && latest !== applied) await blockForSiteRefresh("outdated");
    } catch (error) {
        console.error("[billing] catalog version check failed; generation is blocked", error);
        await blockForSiteRefresh("check-failed");
    }
}

export async function finishChargedGeneration(jobId: string) {
    if (!jobId || isAdminAccount()) return;
    try {
        await finishGeneration(jobId);
    } catch (error) {
        console.error("[billing] generation finished but job status update failed", { jobId, error });
    }
}

function newKeyAffinityId() {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
    return `key-${Date.now().toString(16)}-${Math.random().toString(16).slice(2, 10)}`;
}

export async function withChargedGeneration<T>(model: string, kind: "image" | "video" | "audio", units: number, run: (jobId?: string) => Promise<T>, charge?: ChargedGenerationOptions): Promise<T> {
    // 管理员不扣积分，但仍要带任务号：同渠道多 Key 并发时，提交和轮询必须锁在同一把 Key 上。
    if (isAdminAccount()) {
        const jobId = newKeyAffinityId();
        await charge?.onCharged?.(jobId);
        return run(jobId);
    }
    const target = resolveBillingChargeModel(model);
    reportGenerationEvent(kind, target.model, units, target.channelId);
    await ensureLatestSiteBeforeGeneration();
    const charged = await chargeGeneration(target.model, kind, units, { ...charge, channelId: target.channelId });
    const previousJobId = getActiveBillingJob(target.model);
    setActiveBillingJob(charged.jobId, target.model);
    await charge?.onCharged?.(charged.jobId);
    window.dispatchEvent(new Event("nww-billing-refresh"));
    try {
        const result = await run(charged.jobId);
        await finishChargedGeneration(charged.jobId);
        return result;
    } catch (error) {
        if (charge?.refundOnError?.(error) || isContentReviewRejection(error)) {
            try {
                await refundGeneration(charged.jobId, error instanceof Error ? error.message : "upstream_rejected");
            } catch (refundError) {
                console.error("[billing] rejected generation refund request failed", { jobId: charged.jobId, refundError });
            }
        } else {
            console.warn("[billing] generation failed after precharge; charge retained for recovery or review", { jobId: charged.jobId, error });
        }
        throw error;
    } finally {
        setActiveBillingJob(previousJobId, target.model);
        window.dispatchEvent(new Event("nww-billing-refresh"));
    }
}

export function installBillingRequestPatches() {
    if (typeof window === "undefined") return;
    const marker = window as Window & { __nwwBillingPatched?: boolean };
    if (marker.__nwwBillingPatched) return;
    marker.__nwwBillingPatched = true;

    // 🔴 只对同源请求（本站 /api/proxy、/api/billing 等计费链路）注入 X-Nww-Job 与
    // credentials:include。对 DIRECT_CORS_HOSTS（haoji.io / aicost.me / manju.my 等）这类
    // 浏览器直连上游，一旦带 credentials:include，preflight 会要求 ACAO 为精确 Origin，
    // 而这些站点回的是 ACAO:*，被浏览器判「must not be wildcard '*' when credentials mode
    // is 'include'」→ net::ERR_FAILED（2026-12-29 haoji.io 视频提交/轮询/取模型全部中招）。
    // 直连上游靠 Authorization Bearer 鉴权，不需要本站 cookie，也不认识 X-Nww-Job。
    const isSameOriginRequest = (url: string): boolean => {
        const raw = String(url || "").trim();
        if (!raw) return false;
        if (raw.startsWith("/") && !raw.startsWith("//")) return true;
        try {
            return new URL(raw, window.location.origin).origin === window.location.origin;
        } catch {
            return false;
        }
    };

    const nativeFetch = window.fetch.bind(window);
    window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
        const requestUrl = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        // 计费接口本身不需要也不应携带上游生成 job，避免旧 job 污染下一次 charge。
        if (/\/api\/billing\//i.test(requestUrl)) return nativeFetch(input, init);
        // 跨域直连上游绝不带本站 cookie / job，保持 CORS 简单请求能通过 ACAO:* 校验。
        if (!isSameOriginRequest(requestUrl)) return nativeFetch(input, init);
        const requestBody = init?.body ?? (input instanceof Request ? input.body : undefined);
        const headers = new Headers(init?.headers || (input instanceof Request ? input.headers : undefined));
        const jobId = headers.get("X-Nww-Job") || activeJobForRequest(modelFromRequestBody(requestBody));
        if (!jobId) return nativeFetch(input, init);
        if (!headers.has("X-Nww-Job")) headers.set("X-Nww-Job", jobId);
        if (input instanceof Request) return nativeFetch(new Request(input, { ...init, headers, credentials: init?.credentials ?? input.credentials }));
        return nativeFetch(input, { ...init, headers, credentials: init?.credentials ?? "include" });
    };

    axios.interceptors.request.use((config) => {
        const requestUrl = String(config.url || "");
        if (/\/api\/billing\//i.test(requestUrl)) {
            config.withCredentials = true;
            return config;
        }
        if (!isSameOriginRequest(requestUrl)) {
            config.withCredentials = false;
            return config;
        }
        config.headers = config.headers || {};
        const existingJobId = String(config.headers["X-Nww-Job"] || config.headers["x-nww-job"] || "").trim();
        const jobId = existingJobId || activeJobForRequest(modelFromRequestBody(config.data));
        if (jobId && !existingJobId) config.headers["X-Nww-Job"] = jobId;
        config.withCredentials = true;
        return config;
    });
}
