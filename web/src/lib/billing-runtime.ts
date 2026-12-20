import type { BillingPriceMap } from "@/lib/billing-price";

/** 登录后的计费运行时开关。生成请求据此强制走代理并带上扣费任务。 */

let forceProxy = false;
let catalogReady = false;
let activeJobId = "";
let systemConfigEditable = true;
let catalogPrices: BillingPriceMap = {};
const catalogPriceListeners = new Set<() => void>();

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

export function shouldForceBillingProxy() {
    return forceProxy;
}

export function isBillingCatalogReady() {
    return catalogReady;
}

export function canEditSystemConfig() {
    return systemConfigEditable;
}

export function setActiveBillingJob(jobId: string) {
    activeJobId = jobId;
}

export function getActiveBillingJob() {
    return activeJobId;
}
