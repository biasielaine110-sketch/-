import { fetchAdminChannels, fetchBillingCatalog, fetchBillingMe, syncAdminChannels, type BillingUser } from "@/lib/billing-client";
import { setBillingCatalogPrices, setBillingRuntime } from "@/lib/billing-runtime";
import { catalogPriceFromEntry, findBillingPriceEntry, type BillingPriceMap } from "@/lib/billing-price";
import { modelOptionsFromChannels, restoreChannelsFromBillingSnapshot, snapshotChannelsForBilling, useConfigStore, type ModelChannel } from "@/stores/use-config-store";
import { useAccountStore } from "@/stores/use-account-store";

function asChannels(value: unknown): ModelChannel[] {
    return Array.isArray(value) ? (value as ModelChannel[]) : [];
}

function applyCreditPrices(channels: ModelChannel[], prices: BillingPriceMap | undefined): ModelChannel[] {
    return channels.map((channel) => ({
        ...channel,
        models: (channel.models || []).map((model) => {
            // 按渠道取价：同名模型在不同渠道是不同的 SKU，价格必须分开（用户 2026-12-20 第 01 条）。
            const price = catalogPriceFromEntry(findBillingPriceEntry(prices, channel.id, model.name));
            const next = { ...model };
            if (price) next.price = price;
            else delete next.price;
            return next;
        }),
    }));
}

function applyCatalogChannels(channels: ModelChannel[]) {
    if (!channels.length) return;
    const store = useConfigStore.getState();
    store.updateConfig("channels", channels);
    store.updateConfig("models", modelOptionsFromChannels(channels));
}

export async function applyBillingSession(user: BillingUser | null) {
    useAccountStore.getState().setUser(user);
    if (!user) {
        restoreChannelsFromBillingSnapshot();
        setBillingCatalogPrices({});
        setBillingRuntime({ forceProxy: false, catalogReady: false, systemConfigEditable: true });
        return;
    }

    if (user.role === "admin") {
        restoreChannelsFromBillingSnapshot();
        setBillingRuntime({ forceProxy: false, catalogReady: true, systemConfigEditable: true });
        const localChannels = useConfigStore.getState().config.channels;
        const localHasKeys = localChannels.some((channel) => Boolean(channel.apiKey?.trim() || channel.apiKeys?.length || channel.models.some((model) => model.apiKey?.trim() || model.apiKeys?.length)));
        const remote = await fetchAdminChannels().catch(() => null);
        setBillingCatalogPrices(remote?.prices);
        const remoteChannels = asChannels(remote?.channels);
        const remoteHasKeys = remoteChannels.some((channel) => Boolean(channel.apiKey?.trim() || channel.apiKeys?.length || channel.models?.some((model) => model.apiKey?.trim() || model.apiKeys?.length)));
        if (!localHasKeys && remoteHasKeys) {
            applyCatalogChannels(remoteChannels);
        } else if (localChannels.length) {
            await syncAdminChannels(localChannels).catch(() => {});
        }
        return;
    }

    snapshotChannelsForBilling();
    setBillingRuntime({ forceProxy: true, catalogReady: false, systemConfigEditable: false });
    await refreshBillingCatalog();
}

/**
 * 只重拉目录（渠道 + 价格）并应用，不动账户快照、不改 forceProxy。
 * 供已登录的普通账户在管理员改价 / 改发布列表后自动同步；管理员本地配置不受影响。
 */
export async function refreshBillingCatalog(): Promise<number | undefined> {
    const catalog = await fetchBillingCatalog();
    setBillingCatalogPrices(catalog.prices as BillingPriceMap);
    applyCatalogChannels(applyCreditPrices(asChannels(catalog.channels), catalog.prices as BillingPriceMap));
    setBillingRuntime({ catalogReady: Boolean(catalog.channels?.length) });
    return catalog.catalogUpdatedAt;
}

export async function refreshBillingUser() {
    try {
        const { user } = await fetchBillingMe();
        useAccountStore.getState().setUser(user);
        return user;
    } catch {
        return null;
    }
}

export async function bootstrapBillingSession() {
    try {
        const { user } = await fetchBillingMe();
        await applyBillingSession(user);
        return user;
    } catch {
        await applyBillingSession(null);
        return null;
    } finally {
        useAccountStore.getState().setReady(true);
    }
}
