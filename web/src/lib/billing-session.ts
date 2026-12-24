import { fetchAdminChannels, fetchBillingCatalog, fetchBillingMe, saveAdminModelPreferences, syncAdminChannels, type BillingUser } from "@/lib/billing-client";
import { setBillingCatalogPrices, setBillingModelColors, setBillingRuntime } from "@/lib/billing-runtime";
import { catalogPriceFromEntry, findBillingPriceEntry, type BillingPriceMap } from "@/lib/billing-price";
import { applySyncedModelPreferences, readModelPreferences, switchModelPreferences, modelOptionsFromChannels, restoreChannelsFromBillingSnapshot, snapshotChannelsForBilling, useConfigStore, type ModelChannel } from "@/stores/use-config-store";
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
    // 空目录只有在服务端返回完整且合法的目录响应后才会到这里。
    useConfigStore.setState(({ config }) => ({
        config: { ...config, channels, models: channels.length ? modelOptionsFromChannels(channels) : [] },
    }));
}

/** 最近一次成功应用到页面的目录令牌（服务端 catalogToken）。轮询 hook 用它当基线，避免用「当前服务端令牌」当基线导致旧页面永远不刷新。 */
let appliedCatalogToken: string | null = null;
/** 即使旧版服务端没有返回 token，也要记住目录响应已经成功应用过。 */
let catalogApplied = false;
/** 目录拉取进行中时复用同一个 Promise，避免登录瞬间 hook 与 applyBillingSession 并发双拉。 */
let catalogRefreshInFlight: Promise<string | undefined> | null = null;

export function getAppliedCatalogToken(): string | null {
    return appliedCatalogToken;
}

export function isBillingCatalogApplied(): boolean {
    return catalogApplied;
}

let sessionGeneration = 0;
let stopAdminPreferenceSync: (() => void) | undefined;
let adminPreferenceSaveQueue = Promise.resolve();

function watchAdminModelPreferences(enabled: boolean) {
    stopAdminPreferenceSync?.();
    stopAdminPreferenceSync = undefined;
    if (!enabled) return;
    stopAdminPreferenceSync = useConfigStore.subscribe((state, previous) => {
        if (useAccountStore.getState().user?.role !== "admin") return;
        const next = readModelPreferences(state.config);
        const before = readModelPreferences(previous.config);
        if (JSON.stringify(next) === JSON.stringify(before)) return;
        adminPreferenceSaveQueue = adminPreferenceSaveQueue.then(() => saveAdminModelPreferences(next)).then(() => undefined).catch(() => undefined);
    });
}

export async function applyBillingSession(user: BillingUser | null) {
    const session = ++sessionGeneration;
    appliedCatalogToken = null;
    catalogApplied = false;
    catalogRefreshInFlight = null;
    const previous = useAccountStore.getState().user;
    const changed = previous?.id !== user?.id || previous?.role !== user?.role;
    if (changed) {
        useConfigStore.setState({ isConfigOpen: false, isUserPreferencesOpen: false });
        setBillingModelColors(undefined);
    }
    switchModelPreferences(user?.role === "user" ? user.id : null);
    useAccountStore.getState().setUser(user);
    watchAdminModelPreferences(user?.role === "admin");
    if (!user) {
        restoreChannelsFromBillingSnapshot();
        setBillingCatalogPrices({});
        setBillingModelColors({ family: {}, route: {} });
        setBillingRuntime({ forceProxy: false, catalogReady: false, systemConfigEditable: true });
        return;
    }

    if (user.role === "admin") {
        restoreChannelsFromBillingSnapshot();
        setBillingRuntime({ forceProxy: false, catalogReady: true, systemConfigEditable: true });
        const localChannels = useConfigStore.getState().config.channels;
        const remote = await fetchAdminChannels().catch(() => null);
        if (session !== sessionGeneration) return;
        setBillingCatalogPrices(remote?.prices);
        if (remote?.modelColors) setBillingModelColors(remote.modelColors);
        if (remote) {
            if (remote.modelPreferences) applySyncedModelPreferences(remote.modelPreferences);
            else void saveAdminModelPreferences(readModelPreferences()).catch(() => {});
        }
        const remoteChannels = asChannels(remote?.channels);

        if (remoteChannels.length) {
            // 服务端有配置 → 以服务端为准合并进本地（保留本地未同步的渠道/模型 Key）。
            // 🔴 绝不在登录时把本地渠道 PUT 回服务端：换浏览器打开时旧 localStorage 会把
            // 在别的机器上添加并发布的模型整个回滚（PUT admin/channels 还会
            // prunePublishedModels 删掉对不上的已发布条目）——这正是
            // 「管理员明明添加了生图模型、普通用户还是看不到」的服务端成因。
            // 本地要上传改动走配置面板 / 管理页的显式保存，不在登录时偷跑。
            const keyOf = new Map(localChannels.map((channel) => [channel.id, channel]));
            const merged = remoteChannels.map((channel) => {
                const local = keyOf.get(channel.id);
                if (!local) return channel;
                const hasLocalKeys = Boolean(local.apiKey?.trim() || local.apiKeys?.length);
                const localModelKeys = new Map(local.models.map((model) => [model.name, model]));
                return {
                    ...channel,
                    ...(hasLocalKeys ? { apiKey: local.apiKey, apiKeys: local.apiKeys } : {}),
                    models: (channel.models || []).map((model) => {
                        const localModel = localModelKeys.get(model.name);
                        const hasModelKey = Boolean(localModel?.apiKey?.trim() || localModel?.apiKeys?.length);
                        return hasModelKey ? { ...model, apiKey: localModel!.apiKey, apiKeys: localModel!.apiKeys } : model;
                    }),
                };
            });
            // 本地有、服务端没有的渠道（可能是刚在别处填了 Key 还没保存）追加在后，
            // 不丢任何本地新渠道；它们要上服务端走配置面板的显式保存。
            const remoteIds = new Set(remoteChannels.map((channel) => channel.id));
            const extra = localChannels.filter((channel) => !remoteIds.has(channel.id));
            applyCatalogChannels([...merged, ...extra]);
        } else if (localChannels.some((channel) => Boolean(channel.apiKey?.trim() || channel.apiKeys?.length || channel.models.some((model) => model.apiKey?.trim() || model.apiKeys?.length))) && localChannels.length) {
            // 只在服务端还没有任何渠道时才用本地配置做「首次播种」。
            await syncAdminChannels(localChannels).catch(() => {});
        }
        return;
    }

    snapshotChannelsForBilling();
    // 目录刷新成功前保留当前有效目录，避免登录、充值或网络抖动造成模型瞬间被清空。
    // 服务端返回完整目录后由 refreshBillingCatalog 原子替换；合法空目录仍会被应用。
    setBillingRuntime({ forceProxy: true, catalogReady: false, systemConfigEditable: false });
    await refreshBillingCatalog();
}

/**
 * 只重拉目录（渠道 + 价格）并应用，不动账户快照、不改 forceProxy。
 * 供已登录的普通账户在管理员改价 / 改发布列表后自动同步；管理员本地配置不受影响。
 */
export async function refreshBillingCatalog(): Promise<string | undefined> {
    if (catalogRefreshInFlight) return catalogRefreshInFlight;
    const session = sessionGeneration;
    const currentUser = useAccountStore.getState().user;
    if (currentUser?.role !== "user") return;
    catalogRefreshInFlight = (async () => {
        try {
            const catalog = await fetchBillingCatalog();
            const active = useAccountStore.getState().user;
            if (session !== sessionGeneration || active?.role !== "user" || active.id !== currentUser.id) return;
            if (!Array.isArray(catalog.channels) || !catalog.prices) throw new Error("模型目录响应不完整");
            // catalogToken 已含内容指纹；目录内容改变时即使时间戳未推进也必须应用新快照。
            setBillingCatalogPrices(catalog.prices as BillingPriceMap);
            // 管理员标色随目录下发（普通用户只读展示；2026-12-20 用户第 02 条）。
            setBillingModelColors(catalog.modelColors);
            applyCatalogChannels(applyCreditPrices(asChannels(catalog.channels), catalog.prices as BillingPriceMap));
            applySyncedModelPreferences(catalog.modelPreferences);
            setBillingRuntime({ catalogReady: Boolean(catalog.channels?.length) });
            // 基线：优先用服务端令牌；旧版服务端只回 catalogUpdatedAt 时用它兜底，
            // 否则 appliedCatalogToken 恒为 null，轮询会每轮都全量重拉。
            appliedCatalogToken = catalog.catalogToken || (catalog.catalogUpdatedAt ? String(catalog.catalogUpdatedAt) : null);
            catalogApplied = true;
            return appliedCatalogToken || undefined;
        } finally {
            if (session === sessionGeneration) catalogRefreshInFlight = null;
        }
    })();
    return catalogRefreshInFlight;
}

export async function refreshBillingUser() {
    try {
        const { user } = await fetchBillingMe();
        const current = useAccountStore.getState().user;
        if (current?.id !== user.id || current.role !== user.role) await applyBillingSession(user);
        else useAccountStore.getState().setUser(user);
        return user;
    } catch (error) {
        // 账户在另一台机器或浏览器重新登录后，这里的旧会话会被服务端删除。
        // 只有明确的未登录响应才清本地状态，网络失败不能把正在使用的页面踢出去。
        const message = error instanceof Error ? error.message : "";
        if (/未登录|请先登录/.test(message)) await applyBillingSession(null);
        return null;
    }
}

export async function bootstrapBillingSession() {
    let readyTimer: ReturnType<typeof setTimeout> | undefined;
    try {
        const bootstrap = (async () => {
            const { user } = await fetchBillingMe();
            await applyBillingSession(user);
            return user;
        })();
        // 登录态/目录接口可能在网络异常时一直 pending。不要因此永久挡住整张画布；
        // 登录态请求完成后即使目录较慢，用户界面也先解锁，目录响应稍后仍会正常应用。
        await Promise.race([
            bootstrap,
            new Promise<null>((resolve) => {
                readyTimer = setTimeout(() => resolve(null), 10000);
            }),
        ]);
        return useAccountStore.getState().user;
    } catch {
        await applyBillingSession(null);
        return null;
    } finally {
        if (readyTimer) clearTimeout(readyTimer);
        useAccountStore.getState().setReady(true);
    }
}
