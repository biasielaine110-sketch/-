import type { BillingPriceMap } from "@/lib/billing-price";

/** 登录后的计费运行时开关。生成请求据此强制走代理并带上扣费任务。 */

let forceProxy = false;
let catalogReady = false;
let activeJobId = "";
const activeJobsByModel = new Map<string, string>();
let systemConfigEditable = true;
let catalogPrices: BillingPriceMap = {};
const catalogPriceListeners = new Set<() => void>();
/** 管理员标色（服务端下发，普通用户只读展示；2026-12-20 用户第 02 条）。 */
let catalogModelColors: { family: Record<string, string>; route: Record<string, string> } = { family: {}, route: {} };
const catalogModelColorListeners = new Set<() => void>();

export function setBillingRuntime(next: { forceProxy?: boolean; catalogReady?: boolean; systemConfigEditable?: boolean }) {
    if (typeof next.forceProxy === "boolean") forceProxy = next.forceProxy;
    if (typeof next.catalogReady === "boolean") catalogReady = next.catalogReady;
    if (typeof next.systemConfigEditable === "boolean") systemConfigEditable = next.systemConfigEditable;
}

export function setBillingCatalogPrices(next: BillingPriceMap | undefined) {
    catalogPrices = next && typeof next === "object" ? next : {};
    catalogPriceListeners.forEach((listener) => listener());
}

export function getBillingCatalogPrices() {
    return catalogPrices;
}

export function subscribeBillingCatalogPrices(listener: () => void) {
    catalogPriceListeners.add(listener);
    return () => {
        catalogPriceListeners.delete(listener);
    };
}

/** 服务端下发的管理员标色表写入（目录每次到达都覆盖）。 */
export function setBillingModelColors(next: { family?: Record<string, string>; route?: Record<string, string> } | undefined) {
    catalogModelColors = {
        family: next?.family && typeof next.family === "object" ? next.family : {},
        route: next?.route && typeof next.route === "object" ? next.route : {},
    };
    catalogModelColorListeners.forEach((listener) => listener());
}

export function getBillingModelColors() {
    return catalogModelColors;
}

export function subscribeBillingModelColors(listener: () => void) {
    catalogModelColorListeners.add(listener);
    return () => {
        catalogModelColorListeners.delete(listener);
    };
}

export function shouldForceBillingProxy() {
    return forceProxy;
}

export function isBillingCatalogReady() {
    return catalogReady;
}

export function canEditSystemConfig() {
    return systemConfigEditable;
}

function refreshActiveJobId() {
    const values = Array.from(activeJobsByModel.values());
    activeJobId = values.length ? values[values.length - 1] : "";
}

export function setActiveBillingJob(jobId: string, model?: string) {
    const key = String(model || "").trim();
    if (key) {
        if (jobId) activeJobsByModel.set(key, jobId);
        else activeJobsByModel.delete(key);
        refreshActiveJobId();
        return;
    }
    activeJobId = jobId;
}

export function getActiveBillingJob(model?: string) {
    const key = String(model || "").trim();
    return key ? activeJobsByModel.get(key) || "" : activeJobId;
}
