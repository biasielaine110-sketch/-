import { useEffect, useMemo, useRef, useState } from "react";
import { App, Button, Checkbox, Input, InputNumber, Modal, Segmented, Select, Switch, Table } from "antd";
import { GripVertical } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Navigate } from "react-router-dom";

import { CapabilityGroupHeader } from "@/components/layout/capability-group-header";
import { useOrderDrag } from "@/hooks/use-order-drag";
import { createAdminUser, deleteAdminUser, fetchAdminBillingLedger, fetchAdminChannels, fetchAdminUsers, grantAdminCredits, requestAdminGrantCode, publishedModelId, saveAdminPublishedModels, sendAdminPush, setAdminUserDisabled, setAdminUserPassword, syncAdminChannels, type AdminPushKind, type BillingLedgerItem, type BillingUser, type GenerationEventItem } from "@/lib/billing-client";
import { copyTextToClipboard } from "@/components/canvas/canvas-text-clipboard-menu";
import { adminPriceResolutions, capabilitySupportsResolutionPrice, priceHasResolutionSplit, readPriceEntry, readTokenPrice, roundCreditAmount, type BillingPriceEntry, type BillingPriceMap, type BillingPriceUnit } from "@/lib/billing-price";
import { setBillingCatalogPrices } from "@/lib/billing-runtime";
import { createAdminRedeemCodes, deleteAdminRedeemCodes, fetchAdminRedeem, saveAdminRedeemLinks, type BillingRedeemCode, type BillingRedeemLink } from "@/lib/billing-client";
import { defaultDurationByResolution, resolveVideoModelInfo, splitVideoResolutions } from "@/lib/canvas/video-model-info";
import { groupByCapability, readCollapsedGroups, reorderIds, writeCollapsedGroups } from "@/lib/model-capability-groups";
import { useAccountStore } from "@/stores/use-account-store";
import { adminImageResolutionDraft } from "@/lib/admin-model-params";
import { isChannelEnabled, isChannelModelEnabled, modelOptionsFromChannels, normalizeBillingImageInfo, normalizeBillingVideoInfo, useConfigStore, type ChannelModel, type ModelCapability, type ModelChannel } from "@/stores/use-config-store";

type AdminVideoSpecDraft = {
    resolution: string;
    duration: string;
    durationByResolution: Record<string, string>;
};

type AdminModelRow = {
    id: string;
    channelId: string;
    channelName: string;
    name: string;
    capability: ModelCapability;
    channelEnabled: boolean;
    modelEnabled: boolean;
};

function videoSpecDraftFromModel(model: ChannelModel, baseUrl = ""): AdminVideoSpecDraft {
    const info = model.billingVideoInfo || {};
    const display = resolveVideoModelInfo(model, model.baseUrl || baseUrl);
    const resolution = info.resolution || display.resolution;
    const duration = info.duration || "";
    return {
        resolution,
        duration,
        durationByResolution: { ...(info.durationByResolution || {}) },
    };
}

function buildVideoSpecDrafts(channels: ModelChannel[]) {
    const next: Record<string, AdminVideoSpecDraft> = {};
    for (const channel of channels) {
        for (const model of channel.models) {
            if (model.capability !== "video" || !model.name.trim()) continue;
            next[`${channel.id}::${model.name.trim()}`] = videoSpecDraftFromModel(model, channel.baseUrl);
        }
    }
    return next;
}

function buildImageSpecDrafts(channels: ModelChannel[]) {
    const next: Record<string, string> = {};
    for (const channel of channels) {
        for (const model of channel.models) {
            if (model.capability !== "image" || !model.name.trim()) continue;
            next[`${channel.id}::${model.name.trim()}`] = adminImageResolutionDraft(model);
        }
    }
    return next;
}

export default function AdminPage() {
    const { t } = useTranslation();
    const { message } = App.useApp();
    const user = useAccountStore((state) => state.user);
    const configChannels = useConfigStore((state) => state.config.channels);
    const [users, setUsers] = useState<BillingUser[]>([]);
    const [prices, setPrices] = useState<BillingPriceMap>({});
    const pricesRef = useRef<BillingPriceMap>({});
    const [splitPriceIds, setSplitPriceIds] = useState<Record<string, boolean>>({});
    const [videoSpecs, setVideoSpecs] = useState<Record<string, AdminVideoSpecDraft>>({});
    const [imageSpecs, setImageSpecs] = useState<Record<string, string>>({});
    const [published, setPublished] = useState<string[]>([]);
    const [grantUserId, setGrantUserId] = useState("");
    const [grantAmount, setGrantAmount] = useState<number>(100);
    const [grantCode, setGrantCode] = useState("");
    const [grantCodeSending, setGrantCodeSending] = useState(false);
    const [grantCodeReady, setGrantCodeReady] = useState(false);
    const [priceQuery, setPriceQuery] = useState("");
    const [priceChannelId, setPriceChannelId] = useState("");
    const [query, setQuery] = useState("");
    const [capability, setCapability] = useState<"all" | ModelCapability>("all");
    const [channelId, setChannelId] = useState("");
    const [showHidden, setShowHidden] = useState(false);
    const [currentPassword, setCurrentPassword] = useState("");
    const [adminPassword, setAdminPassword] = useState("");
    const [passwordUser, setPasswordUser] = useState<BillingUser | null>(null);
    const [userPassword, setUserPassword] = useState("");
    const [createUserOpen, setCreateUserOpen] = useState(false);
    const [createUsername, setCreateUsername] = useState("");
    const [createPassword, setCreatePassword] = useState("");
    const [createEmail, setCreateEmail] = useState("");
    const [createSubmitting, setCreateSubmitting] = useState(false);
    const [deleteUser, setDeleteUser] = useState<BillingUser | null>(null);
    const [ledgerUser, setLedgerUser] = useState<BillingUser | null>(null);
    const [ledgerItems, setLedgerItems] = useState<BillingLedgerItem[]>([]);
    const [ledgerLoading, setLedgerLoading] = useState(false);
    const [generationUser, setGenerationUser] = useState<BillingUser | null>(null);
    const [generationItems, setGenerationItems] = useState<GenerationEventItem[]>([]);
    const [generationLoading, setGenerationLoading] = useState(false);
    const ledgerUserRef = useRef<BillingUser | null>(null);
    const generationUserRef = useRef<BillingUser | null>(null);
    ledgerUserRef.current = ledgerUser;
    generationUserRef.current = generationUser;
    const [pushOpen, setPushOpen] = useState(false);
    const [pushUser, setPushUser] = useState<BillingUser | null>(null);
    const [pushTarget, setPushTarget] = useState<"single" | "all">("single");
    const [pushKind, setPushKind] = useState<AdminPushKind>("refresh");
    const [pushTitle, setPushTitle] = useState("");
    const [pushContent, setPushContent] = useState("");
    const [pushSending, setPushSending] = useState(false);
    const [syncCollapsed, setSyncCollapsed] = useState<Record<string, boolean>>(() => readCollapsedGroups("infinite-canvas:admin-sync-cap-collapsed"));
    const [priceCollapsed, setPriceCollapsed] = useState<Record<string, boolean>>(() => readCollapsedGroups("infinite-canvas:admin-price-cap-collapsed"));
    const [redeemCodes, setRedeemCodes] = useState<BillingRedeemCode[]>([]);
    const [redeemLinks, setRedeemLinks] = useState<BillingRedeemLink[]>([]);
    const [redeemAmount, setRedeemAmount] = useState<number>(100);
    const [redeemCount, setRedeemCount] = useState<number>(10);
    const [redeemBatch, setRedeemBatch] = useState("");
    const [redeemPrefix, setRedeemPrefix] = useState("NWW");
    const [redeemImportText, setRedeemImportText] = useState("");
    const [redeemLinkDraft, setRedeemLinkDraft] = useState<BillingRedeemLink[]>([]);

    const rows = useMemo(() => {
        const list: AdminModelRow[] = [];
        for (const channel of configChannels) {
            for (const model of channel.models) {
                const name = model.name.trim();
                if (!name) continue;
                list.push({
                    id: publishedModelId(channel.id, name),
                    channelId: channel.id,
                    channelName: channel.name || channel.id,
                    name,
                    capability: model.capability,
                    channelEnabled: isChannelEnabled(channel),
                    modelEnabled: isChannelModelEnabled(model),
                });
            }
        }
        return list;
    }, [configChannels]);

    const visibleRows = useMemo(() => {
        const keyword = query.trim().toLowerCase();
        return rows.filter((row) => {
            if (channelId && row.channelId !== channelId) return false;
            if (capability !== "all" && row.capability !== capability) return false;
            if (!showHidden) {
                if (!row.channelEnabled && row.channelId !== channelId) return false;
                if (!row.modelEnabled) return false;
            }
            if (!keyword) return true;
            return `${row.channelName} ${row.name}`.toLowerCase().includes(keyword);
        });
    }, [capability, channelId, query, rows, showHidden]);

    const visibleGroups = useMemo(() => {
        const groups: Array<{ channelId: string; channelName: string; channelEnabled: boolean; rows: AdminModelRow[] }> = [];
        for (const channel of configChannels) {
            const channelRows = visibleRows.filter((row) => row.channelId === channel.id);
            if (!channelRows.length) continue;
            groups.push({
                channelId: channel.id,
                channelName: channel.name || channel.id,
                channelEnabled: isChannelEnabled(channel),
                rows: channelRows,
            });
        }
        return groups;
    }, [configChannels, visibleRows]);

    const publishedSet = useMemo(() => new Set(published), [published]);
    const publishedRows = useMemo(() => {
        const rowById = new Map(rows.map((row) => [row.id, row]));
        return published.map((id) => rowById.get(id)).filter((row): row is AdminModelRow => Boolean(row));
    }, [published, rows]);
    const filteredPublishedRows = useMemo(() => {
        const keyword = priceQuery.trim().toLowerCase();
        return publishedRows.filter((row) => {
            if (priceChannelId && row.channelId !== priceChannelId) return false;
            return !keyword || `${row.channelName} ${row.name}`.toLowerCase().includes(keyword);
        });
    }, [priceChannelId, priceQuery, publishedRows]);
    const publishedGroups = useMemo(() => groupByCapability(filteredPublishedRows, (row) => row.capability), [filteredPublishedRows]);
    const syncCapabilityGroups = useMemo(
        () =>
            groupByCapability(visibleRows, (row) => row.capability).map((group) => ({
                capability: group.capability,
                channels: visibleGroups
                    .map((channel) => ({ ...channel, rows: channel.rows.filter((row) => row.capability === group.capability) }))
                    .filter((channel) => channel.rows.length > 0),
            })),
        [visibleGroups, visibleRows],
    );
    const subAccounts = users.filter((item) => item.role !== "admin");
    const channelOptions = useMemo(
        () => [
            { value: "", label: t("admin.syncChannelAll") },
            ...configChannels.map((channel) => ({
                value: channel.id,
                label: isChannelEnabled(channel) ? channel.name || channel.id : `${channel.name || channel.id}（${t("config.channels.disabled")}）`,
            })),
        ],
        [configChannels, t],
    );

    const reloadCredits = async () => {
        const [userPayload, redeemPayload] = await Promise.all([fetchAdminUsers(), fetchAdminRedeem().catch(() => null)]);
        setUsers(userPayload.users);
        const nextSubAccounts = userPayload.users.filter((item) => item.role !== "admin");
        setGrantUserId((current) => (nextSubAccounts.some((item) => item.id === current) ? current : nextSubAccounts[0]?.id || ""));
        if (redeemPayload) {
            setRedeemCodes(redeemPayload.codes || []);
            setRedeemLinks(redeemPayload.links || []);
        }
    };

    const reload = async () => {
        const [userPayload, channelPayload] = await Promise.all([fetchAdminUsers(), fetchAdminChannels()]);
        setUsers(userPayload.users);
        // 旧数据是裸模型名做 key → 迁移成渠道级 key（同名模型不同渠道才能分开定价）。
        const loaded = migrateLegacyPrices(channelPayload.prices || {});
        pricesRef.current = loaded;
        setBillingCatalogPrices(loaded);
        setPrices(loaded);
        // 🔴 管理页的行数据必须以「服务端渠道」为准：把服务端返回的渠道写回本地 store，
        // 否则同步列表画在本浏览器的旧 localStorage 上 —— 换浏览器打开时，你以为在编辑
        // 线上配置，实际一保存就把别的机器添加的模型整个覆盖掉（用户 2026-12-20 实测）。
        // 本地若有渠道/模型级 Key（可能还没同步过），保留本地的 Key 字段再采纳远端结构，
        // 避免刚在渠道编辑器里填的 Key 被服务端返回的空值冲掉。
        const remoteChannels = (channelPayload.channels || []) as ModelChannel[];
        if (remoteChannels.length) {
            const store = useConfigStore.getState();
            const localChannels = store.config.channels;
            const keyOf = new Map(localChannels.map((channel) => [channel.id, channel]));
            const merged = remoteChannels.map((channel) => {
                const local = keyOf.get(channel.id);
                if (!local) return channel;
                // 只有本地确实持有 Key 才保留，否则照抄远端（远端是权威数据源）。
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
            store.updateConfig("channels", merged);
            store.updateConfig("models", modelOptionsFromChannels(merged));
        }
        setSplitPriceIds(Object.fromEntries(rows.map((row) => [row.id, priceHasResolutionSplit(readRowPrice(row))])));
        setVideoSpecs(buildVideoSpecDrafts(useConfigStore.getState().config.channels));
        setImageSpecs(buildImageSpecDrafts(useConfigStore.getState().config.channels));
        setPublished(channelPayload.publishedModels || []);
        const nextSubAccounts = userPayload.users.filter((item) => item.role !== "admin");
        setGrantUserId((current) => (nextSubAccounts.some((item) => item.id === current) ? current : nextSubAccounts[0]?.id || ""));
        const redeemPayload = await fetchAdminRedeem().catch(() => null);
        if (redeemPayload) {
            setRedeemCodes(redeemPayload.codes || []);
            setRedeemLinks(redeemPayload.links || []);
            setRedeemLinkDraft(redeemPayload.links || []);
        }
    };

    useEffect(() => {
        if (user?.role !== "admin") return;
        let disposed = false;
        void reload()
            .catch((error) => {
                if (!disposed) message.error(error instanceof Error ? error.message : t("admin.loadFailed"));
            });
        return () => {
            disposed = true;
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [user?.role]);

    useEffect(() => {
        if (user?.role !== "admin") return;
        let disposed = false;
        const refresh = () => {
            if (disposed || document.visibilityState === "hidden") return;
            void reloadCredits().catch((error) => {
                if (!disposed) message.error(error instanceof Error ? error.message : t("admin.loadFailed"));
            });
            // 流水和生成记录弹窗打开期间跟着列表一起刷。静默失败，避免轮询把错误弹层刷满。
            const ledgerTarget = ledgerUserRef.current;
            if (ledgerTarget) refreshUserLedger(ledgerTarget, false);
            const generationTarget = generationUserRef.current;
            if (generationTarget) refreshGenerationEvents(generationTarget, false);
        };
        refresh();
        // 普通用户可能随时用卡密充值。管理页不能只在首次打开时拉一次，否则余额会停在旧值。
        const timer = window.setInterval(refresh, 5000);
        window.addEventListener("focus", refresh);
        document.addEventListener("visibilitychange", refresh);
        return () => {
            disposed = true;
            window.clearInterval(timer);
            window.removeEventListener("focus", refresh);
            document.removeEventListener("visibilitychange", refresh);
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [user?.role]);

    const persistChannels = (updater: (channels: ModelChannel[]) => ModelChannel[]) => {
        const store = useConfigStore.getState();
        const next = updater(store.config.channels);
        store.updateConfig("channels", next);
        store.updateConfig("models", modelOptionsFromChannels(next));
        void syncAdminChannels(next).catch((error) => message.error(error instanceof Error ? error.message : t("admin.syncFailed")));
    };

    const syncDrag = useOrderDrag((fromId, toId) => {
        const from = rows.find((row) => row.id === fromId);
        const to = rows.find((row) => row.id === toId);
        if (!from || !to || from.channelId !== to.channelId || from.capability !== to.capability) return;
        persistChannels((channels) =>
            channels.map((channel) => {
                if (channel.id !== from.channelId) return channel;
                const names = channel.models.map((model) => model.name);
                const nextNames = reorderIds(names, from.name, to.name);
                const byName = new Map(channel.models.map((model) => [model.name, model]));
                return { ...channel, models: nextNames.map((name) => byName.get(name)).filter((model): model is ChannelModel => Boolean(model)) };
            }),
        );
    });
    const priceDrag = useOrderDrag((fromId, toId) => {
        const from = publishedRows.find((row) => row.id === fromId);
        const to = publishedRows.find((row) => row.id === toId);
        if (!from || !to || from.capability !== to.capability) return;
        setPublished((current) => {
            const next = reorderIds(current, fromId, toId);
            void saveAdminPublishedModels(next, pricesRef.current)
                .then((payload) => {
                    pricesRef.current = payload.prices || pricesRef.current;
                    setBillingCatalogPrices(pricesRef.current);
                    setPrices(pricesRef.current);
                })
                .catch((error) => message.error(error instanceof Error ? error.message : t("admin.priceFailed")));
            return next;
        });
    });

    if (user?.role !== "admin") return <Navigate to="/" replace />;

    const togglePublished = (id: string, checked: boolean) => {
        setPublished((current) => (checked ? [...new Set([...current, id])] : current.filter((item) => item !== id)));
    };

    const togglePublishedIds = (ids: string[], checked: boolean) => {
        setPublished((current) => (checked ? [...new Set([...current, ...ids])] : current.filter((item) => !ids.includes(item))));
    };

    const setChannelVisible = (id: string, enabled: boolean) => {
        persistChannels((channels) => channels.map((channel) => (channel.id === id ? { ...channel, enabled: enabled ? undefined : false } : channel)));
    };

    const setModelVisible = (id: string, name: string, enabled: boolean) => {
        persistChannels((channels) =>
            channels.map((channel) =>
                channel.id === id
                    ? {
                          ...channel,
                          models: channel.models.map((model) => (model.name === name ? { ...model, enabled: enabled ? undefined : false } : model)),
                      }
                    : channel,
            ),
        );
    };

    const toggleCollapsed = (scope: "sync" | "price", capability: ModelCapability) => {
        const setter = scope === "sync" ? setSyncCollapsed : setPriceCollapsed;
        const storageKey = scope === "sync" ? "infinite-canvas:admin-sync-cap-collapsed" : "infinite-canvas:admin-price-cap-collapsed";
        setter((current) => {
            const next = { ...current, [capability]: !current[capability] };
            writeCollapsedGroups(storageKey, next);
            return next;
        });
    };

    const writePrice = (name: string, entry: BillingPriceEntry) => {
        pricesRef.current = { ...pricesRef.current, [name]: entry };
        setBillingCatalogPrices(pricesRef.current);
        setPrices(pricesRef.current);
    };

    /**
     * 把旧数据（裸模型名做 key）迁移成渠道级 key（`渠道ID::模型名`）。
     *
     * 🔴 为什么必须迁移（2026-12-20 用户第 01 条）：价格表原本只按模型名做 key，
     * 同一模型挂在多条渠道上时后写的会覆盖先写的。渠道级 key 才能给每条线路单独定价。
     *
     * 迁移只在「该渠道还没自己的价、但存在同名裸价」时才搬 —— 渠道级价优先级更高，不会被覆盖。
     */
    const migrateLegacyPrices = (source: BillingPriceMap): BillingPriceMap => {
        const next = { ...source };
        let changed = false;
        for (const row of rows) {
            const scopedKey = row.id;
            if (next[scopedKey] !== undefined) continue;
            const legacy = next[row.name];
            if (legacy === undefined) continue;
            next[scopedKey] = legacy;
            changed = true;
        }
        return changed ? next : source;
    };

    /** 取某行（渠道+模型）的价格条目：优先渠道级，旧数据回退到裸模型名。 */
    const readRowPrice = (row: AdminModelRow): BillingPriceEntry | undefined => {
        const scoped = pricesRef.current[row.id];
        if (scoped !== undefined) return scoped;
        return pricesRef.current[row.name];
    };

    const updatePriceAmount = (name: string, value: number | string | null) => {
        const current = readPriceEntry(pricesRef.current[name]);
        const amount = roundCreditAmount(value);
        writePrice(name, current.unit === "per_second" || Object.keys(current.byResolution).length ? { amount, unit: current.unit, byResolution: current.byResolution } : amount);
    };

    const updatePriceUnit = (name: string, unit: BillingPriceUnit) => {
        const current = readPriceEntry(pricesRef.current[name]);
        writePrice(name, unit === "per_second" || Object.keys(current.byResolution).length ? { amount: current.amount, unit, byResolution: current.byResolution } : current.amount);
    };

    const updateResolutionPrice = (name: string, resolution: string, value: number | string | null) => {
        const current = readPriceEntry(pricesRef.current[name]);
        const byResolution = { ...current.byResolution, [resolution]: roundCreditAmount(value) };
        const amount = Math.max(0, ...Object.values(byResolution));
        writePrice(name, { amount, unit: current.unit, byResolution });
    };

    const updateVideoSpec = (id: string, patch: Partial<AdminVideoSpecDraft>) => {
        setVideoSpecs((current) => {
            const prev = current[id] || { resolution: "", duration: "", durationByResolution: {} };
            const next = { ...prev, ...patch };
            if (patch.resolution != null) {
                next.durationByResolution = defaultDurationByResolution(next.resolution, next.duration, next.durationByResolution);
            }
            return { ...current, [id]: next };
        });
    };

    const updateVideoSpecDuration = (id: string, resolution: string, duration: string) => {
        setVideoSpecs((current) => {
            const prev = current[id] || { resolution: "", duration: "", durationByResolution: {} };
            return {
                ...current,
                [id]: {
                    ...prev,
                    durationByResolution: { ...prev.durationByResolution, [resolution]: duration },
                },
            };
        });
    };

    const setResolutionSplit = (name: string, resolutions: string[], enabled: boolean) => {
        const current = readPriceEntry(pricesRef.current[name]);
        setSplitPriceIds((prev) => ({ ...prev, [name]: enabled }));
        if (!enabled) {
            writePrice(name, current.unit === "per_second" ? { amount: current.amount, unit: current.unit } : current.amount);
            return;
        }
        const byResolution = Object.fromEntries(resolutions.map((resolution) => [resolution, current.byResolution[resolution] || current.amount]));
        const amount = Math.max(0, ...Object.values(byResolution));
        writePrice(name, { amount, unit: current.unit, byResolution });
    };
    const applyVideoSpecsToChannels = (channels: ModelChannel[]) =>
        channels.map((channel) => ({
            ...channel,
            models: channel.models.map((model) => {
                if (model.capability === "image") {
                    const resolution = imageSpecs[`${channel.id}::${model.name}`];
                    if (resolution == null) return model;
                    const billingImageInfo = normalizeBillingImageInfo({ resolution });
                    const next = { ...model };
                    if (billingImageInfo) next.billingImageInfo = billingImageInfo;
                    else delete next.billingImageInfo;
                    return next;
                }
                if (model.capability !== "video") return model;
                const draft = videoSpecs[`${channel.id}::${model.name}`];
                if (!draft) return model;
                const billingVideoInfo = normalizeBillingVideoInfo({
                    resolution: draft.resolution,
                    duration: draft.duration,
                    durationByResolution: draft.durationByResolution,
                });
                const next = { ...model };
                if (billingVideoInfo) next.billingVideoInfo = billingVideoInfo;
                else delete next.billingVideoInfo;
                return next;
            }),
        }));

    const savePublished = async () => {
        if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
        const nextChannels = applyVideoSpecsToChannels(configChannels);
        const store = useConfigStore.getState();
        store.updateConfig("channels", nextChannels);
        store.updateConfig("models", modelOptionsFromChannels(nextChannels));
        const nextPrices = { ...pricesRef.current };
        for (const row of rows) {
            if (row.capability !== "text" || !published.includes(row.id)) continue;
            // 文本模型价归一成 token 价：按渠道级 key 存（`渠道ID::模型名`）。
            const token = readTokenPrice(nextPrices[row.id] ?? nextPrices[row.name]);
            if (token.inputAmount > 0 || token.outputAmount > 0) {
                nextPrices[row.id] = { amount: token.inputAmount || token.outputAmount, unit: "per_1m_tokens", outputAmount: token.outputAmount || token.inputAmount };
            }
        }
        pricesRef.current = nextPrices;
        const payload = await saveAdminPublishedModels(published, pricesRef.current, nextChannels);
        setPublished(payload.publishedModels);
        pricesRef.current = payload.prices || {};
        setBillingCatalogPrices(pricesRef.current);
        setPrices(pricesRef.current);
        setSplitPriceIds(Object.fromEntries(rows.map((row) => [row.id, priceHasResolutionSplit(readRowPrice(row))])));
        setVideoSpecs(buildVideoSpecDrafts(nextChannels));
        setImageSpecs(buildImageSpecDrafts(nextChannels));
    };

    const saveAndSyncPublished = () => {
        void savePublished()
            .then(() => {
                // 同一浏览器的普通用户标签页立即探测；跨设备仍由 5 秒轮询兜底。
                window.dispatchEvent(new Event("nww-billing-refresh"));
                message.success(`${t("admin.publishOk")}（普通用户通常在 5 秒内自动同步）`);
            })
            .catch((error) => message.error(error instanceof Error ? error.message : t("admin.publishFailed")));
    };

    const sendGrantCode = async () => {
        setGrantCodeSending(true);
        try {
            await requestAdminGrantCode();
            setGrantCode("");
            setGrantCodeReady(true);
            message.success("验证码已发送到管理员邮箱");
        } catch (error) {
            message.error(error instanceof Error ? error.message : "验证码发送失败");
        } finally {
            setGrantCodeSending(false);
        }
    };

    const adjustCredits = (sign: 1 | -1) => {
        const amount = Math.round((Number(grantAmount) || 0) * 10000) / 10000;
        if (!grantUserId || amount <= 0) return;
        if (!grantCodeReady) {
            void sendGrantCode();
            return;
        }
        if (!/^\d{6}$/.test(grantCode.trim())) {
            message.error("请输入 6 位邮箱验证码");
            return;
        }
        const delta = sign * amount;
        void grantAdminCredits(grantUserId, delta, grantCode.trim())
            .then((payload) => {
                setGrantCode("");
                setGrantCodeReady(false);
                setUsers((current) => current.map((item) => (item.id === payload.user.id ? payload.user : item)));
                message.success(`${t("admin.grantOk")}：${payload.balanceBefore} ${delta >= 0 ? "+" : "-"} ${Math.abs(delta)} = ${payload.balanceAfter}`);
            })
            .catch((error) => message.error(error instanceof Error ? error.message : t("admin.grantFailed")));
    };

    const saveAdminPassword = () => {
        if (adminPassword.length < 6) {
            message.error(t("admin.passwordMin"));
            return;
        }
        if (!user?.id) return;
        void setAdminUserPassword(user.id, adminPassword, currentPassword)
            .then(() => {
                setCurrentPassword("");
                setAdminPassword("");
                message.success(t("admin.passwordOk"));
            })
            .catch((error) => message.error(error instanceof Error ? error.message : t("admin.passwordFailed")));
    };

    const saveSubAccountPassword = () => {
        if (!passwordUser) return;
        if (userPassword.length < 6) {
            message.error(t("admin.passwordMin"));
            return;
        }
        void setAdminUserPassword(passwordUser.id, userPassword)
            .then(() => {
                setPasswordUser(null);
                setUserPassword("");
                message.success(t("admin.passwordOk"));
            })
            .catch((error) => message.error(error instanceof Error ? error.message : t("admin.passwordFailed")));
    };

    const submitCreateUser = () => {
        const username = createUsername.trim();
        if (username.length < 3 || username.length > 32 || !/^[a-zA-Z0-9_]+$/.test(username)) {
            message.error(t("admin.createUserInvalidName"));
            return;
        }
        if (createPassword.length < 6) {
            message.error(t("admin.passwordMin"));
            return;
        }
        setCreateSubmitting(true);
        void createAdminUser(username, createPassword, createEmail.trim() || undefined)
            .then((payload) => {
                setCreateUserOpen(false);
                setCreateUsername("");
                setCreatePassword("");
                setCreateEmail("");
                message.success(t("admin.createUserOk", { name: payload.user.username }));
                return reloadCredits();
            })
            .catch((error) => message.error(error instanceof Error ? error.message : t("admin.createUserFailed")))
            .finally(() => setCreateSubmitting(false));
    };

    const refreshUserLedger = (target: BillingUser, announceError = true) => {
        void fetchAdminBillingLedger(target.id)
            .then((payload) => {
                if (ledgerUserRef.current?.id !== target.id) return;
                setLedgerItems(payload.items || []);
            })
            .catch((error) => {
                if (announceError) message.error(error instanceof Error ? error.message : t("admin.ledgerLoadFailed"));
            })
            .finally(() => {
                if (ledgerUserRef.current?.id === target.id) setLedgerLoading(false);
            });
    };

    const refreshGenerationEvents = (target: BillingUser, announceError = true) => {
        const controller = new AbortController();
        const timer = window.setTimeout(() => controller.abort(), 8000);
        void fetch(`/api/generation-log?userId=${encodeURIComponent(target.id)}`, { credentials: "include", cache: "no-store", signal: controller.signal })
            .then(async (response) => {
                const payload = await response.json().catch(() => ({})) as { ok?: boolean; error?: string; items?: GenerationEventItem[] };
                if (!response.ok || payload.ok === false) throw new Error(payload.error || t("admin.generationLoadFailed"));
                if (generationUserRef.current?.id !== target.id) return;
                setGenerationItems(Array.isArray(payload.items) ? payload.items : []);
            })
            .catch((error) => {
                if (announceError && error instanceof Error && error.name !== "AbortError") message.error(error.message || t("admin.generationLoadFailed"));
                else if (announceError && !(error instanceof Error)) message.error(t("admin.generationLoadFailed"));
            })
            .finally(() => {
                window.clearTimeout(timer);
                if (generationUserRef.current?.id === target.id) setGenerationLoading(false);
            });
    };

    const openUserLedger = (target: BillingUser) => {
        setLedgerUser(target);
        setLedgerItems([]);
        setLedgerLoading(true);
        refreshUserLedger(target);
    };

    const openGenerationEvents = (target: BillingUser) => {
        setGenerationUser(target);
        setGenerationItems([]);
        setGenerationLoading(true);
        refreshGenerationEvents(target);
    };

    const openPush = (target: BillingUser) => {
        setPushOpen(true);
        setPushTarget("single");
        setPushUser(target);
        setPushKind("refresh");
        setPushTitle("");
        setPushContent("");
    };

    const openAllPush = () => {
        setPushOpen(true);
        setPushTarget("all");
        setPushUser(null);
        setPushKind("refresh");
        setPushTitle("");
        setPushContent("");
    };

    const sendPush = () => {
        if (pushTarget === "single" && !pushUser) return;
        if ((pushKind === "notice" && !pushContent.trim()) || pushSending) return;
        setPushSending(true);
        void sendAdminPush({ userId: pushTarget === "all" ? "__all__" : pushUser!.id, kind: pushKind, title: pushTitle.trim(), content: pushContent.trim() })
            .then((payload) => {
                setPushOpen(false);
                setPushUser(null);
                message.success(t("adminPush.sentCount", { count: payload.sentCount }));
            })
            .catch((error) => message.error(error instanceof Error ? error.message : t("adminPush.sendFailed")))
            .finally(() => setPushSending(false));
    };

    const confirmDeleteUser = () => {
        if (!deleteUser) return;
        void deleteAdminUser(deleteUser.id)
            .then(() => reload())
            .then(() => {
                setDeleteUser(null);
                message.success(t("admin.deleteUserOk"));
            })
            .catch((error) => message.error(error instanceof Error ? error.message : t("admin.deleteUserFailed")));
    };

    // ---- 卡密自助充值 ----

    const reloadRedeem = async () => {
        const payload = await fetchAdminRedeem();
        setRedeemCodes(payload.codes || []);
        setRedeemLinks(payload.links || []);
        setRedeemLinkDraft(payload.links || []);
    };

    const generateRedeemCodes = () => {
        void createAdminRedeemCodes({ amount: redeemAmount, count: redeemCount, prefix: redeemPrefix, batch: redeemBatch.trim() })
            .then((payload) => {
                message.success(t("admin.redeemGenerated", { count: payload.added.length, amount: redeemAmount }));
                return reloadRedeem();
            })
            .catch((error) => message.error(error instanceof Error ? error.message : t("admin.redeemGenerateFailed")));
    };

    const importRedeemCodes = () => {
        const codes = redeemImportText
            .split(/[\n,，;；\s]+/)
            .map((item) => item.trim())
            .filter(Boolean);
        if (!codes.length) {
            message.error(t("admin.redeemImportEmpty"));
            return;
        }
        void createAdminRedeemCodes({ amount: redeemAmount, codes, batch: redeemBatch.trim() })
            .then((payload) => {
                message.success(t("admin.redeemImported", { count: payload.added.length, amount: redeemAmount }));
                setRedeemImportText("");
                return reloadRedeem();
            })
            .catch((error) => message.error(error instanceof Error ? error.message : t("admin.redeemGenerateFailed")));
    };

    const revokeRedeemCode = (item: BillingRedeemCode) => {
        void deleteAdminRedeemCodes([item.id])
            .then(() => {
                message.success(t("admin.redeemRevoked"));
                return reloadRedeem();
            })
            .catch((error) => message.error(error instanceof Error ? error.message : t("admin.redeemRevokeFailed")));
    };

    const copyRedeemCodes = () => {
        const unused = redeemCodes.filter((item) => !item.usedBy).map((item) => item.code);
        const text = unused.join("\n");
        if (!text) {
            message.info(t("admin.redeemCopyEmpty"));
            return;
        }
        if (copyTextToClipboard(text)) message.success(t("admin.redeemCopied", { count: unused.length }));
        else message.error(t("admin.redeemCopyFailed"));
    };

    const saveRedeemLinks = () => {
        const cleaned = redeemLinkDraft
            .map((item) => ({ id: item.id || "", label: (item.label || "").trim(), url: (item.url || "").trim() }))
            .filter((item) => item.url);
        void saveAdminRedeemLinks(cleaned)
            .then((payload) => {
                setRedeemLinks(payload.links || []);
                setRedeemLinkDraft(payload.links || []);
                message.success(t("admin.redeemLinksSaved"));
            })
            .catch((error) => message.error(error instanceof Error ? error.message : t("admin.redeemLinksFailed")));
    };

    const addRedeemLinkDraft = () => {
        setRedeemLinkDraft((current) => [...current, { id: "", label: "", url: "" }]);
    };

    const updateRedeemLinkDraft = (index: number, patch: Partial<BillingRedeemLink>) => {
        setRedeemLinkDraft((current) => current.map((item, i) => (i === index ? { ...item, ...patch } : item)));
    };

    const removeRedeemLinkDraft = (index: number) => {
        setRedeemLinkDraft((current) => current.filter((_, i) => i !== index));
    };

    return (
        <main className="h-full overflow-y-auto bg-background">
            <div className="mx-auto flex max-w-6xl flex-col gap-8 px-6 py-6">
                <div>
                    <h1 className="text-xl font-semibold text-stone-950 dark:text-stone-100">{t("admin.title")}</h1>
                    <p className="mt-1 text-sm text-stone-500">{t("admin.description")}</p>
                </div>

                <section className="rounded-xl border border-stone-200 p-4 dark:border-stone-800">
                    <h2 className="text-sm font-medium">{t("admin.passwordTitle")}</h2>
                    <p className="mt-1 text-xs text-stone-500">{t("admin.passwordHint")}</p>
                    <div className="mt-3 flex flex-wrap items-center gap-2">
                        <Input.Password className="max-w-xs" value={currentPassword} placeholder={t("admin.currentPassword")} autoComplete="current-password" onChange={(event) => setCurrentPassword(event.target.value)} />
                        <Input.Password className="max-w-xs" value={adminPassword} placeholder={t("admin.newPassword")} autoComplete="new-password" onChange={(event) => setAdminPassword(event.target.value)} />
                        <Button type="primary" onClick={saveAdminPassword}>
                            {t("admin.savePassword")}
                        </Button>
                    </div>
                </section>

                <section className="rounded-xl border border-stone-200 p-4 dark:border-stone-800">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                            <h2 className="text-sm font-medium">{t("admin.grantTitle")}</h2>
                            <p className="mt-1 text-xs text-stone-500">{t("admin.grantHint")}</p>
                        </div>
                        <Button type="primary" onClick={() => setCreateUserOpen(true)}>
                            {t("admin.createUser")}
                        </Button>
                    </div>
                    <div className="mt-3 flex flex-wrap items-center gap-2">
                        <select className="h-8 rounded-md border border-stone-300 bg-transparent px-2 text-sm dark:border-stone-700" value={grantUserId} onChange={(event) => setGrantUserId(event.target.value)}>
                            {subAccounts.map((item) => (
                                <option key={item.id} value={item.id}>
                                    {item.username} ({Number(item.credits).toLocaleString(undefined, { maximumFractionDigits: 4 })})
                                </option>
                            ))}
                        </select>
                        <InputNumber min={0.01} step={0.01} value={grantAmount} onChange={(value) => setGrantAmount(Math.round((Number(value) || 0) * 10000) / 10000)} />
                        {grantCodeReady ? <Input className="max-w-40" value={grantCode} maxLength={6} inputMode="numeric" placeholder="邮箱验证码" onChange={(event) => setGrantCode(event.target.value.replace(/\D/g, ""))} /> : null}
                        <Button loading={grantCodeSending} disabled={!grantUserId} onClick={() => void sendGrantCode()}>
                            {grantCodeReady ? "重新发送验证码" : "发送验证码"}
                        </Button>
                        <Button type="primary" disabled={!grantUserId} onClick={() => adjustCredits(1)}>
                            {t("admin.grant")}
                        </Button>
                        <Button disabled={!grantUserId} onClick={() => adjustCredits(-1)}>
                            {t("admin.deduct")}
                        </Button>
                        <Button
                            type="primary"
                            disabled={!grantUserId}
                            onClick={() => {
                                const target = subAccounts.find((item) => item.id === grantUserId);
                                if (target) openPush(target);
                            }}
                        >
                            {t("adminPush.open")}
                        </Button>
                        <Button onClick={openAllPush} disabled={!subAccounts.some((item) => !item.disabled)}>
                            {t("adminPush.allOpen")}
                        </Button>
                    </div>
                    <Table
                        className="mt-4"
                        rowKey="id"
                        size="small"
                        pagination={false}
                        dataSource={users}
                        columns={[
                            { title: t("account.username"), dataIndex: "username" },
                            { title: t("account.email"), dataIndex: "email", render: (value: string) => value || "—" },
                            { title: t("admin.role"), dataIndex: "role" },
                            {
                                title: t("account.credits"),
                                dataIndex: "credits",
                                render: (value: number, record: BillingUser) => (record.role === "admin" ? t("account.adminNoCredits") : Number(value).toLocaleString(undefined, { maximumFractionDigits: 4 })),
                            },
                            {
                                title: t("admin.status"),
                                render: (_, record) => (record.disabled ? t("admin.disabled") : t("admin.active")),
                            },
                            {
                                title: t("admin.actions"),
                                render: (_, record) =>
                                    record.role === "admin" ? null : (
                                        <div className="flex flex-wrap gap-2">
                                            <Button size="small" onClick={() => openUserLedger(record)}>
                                                {t("admin.viewLedger")}
                                            </Button>
                                            <Button size="small" onClick={() => openGenerationEvents(record)}>
                                                {t("admin.viewGenerations")}
                                            </Button>
                                            <Button size="small" type="primary" onClick={() => openPush(record)}>
                                                {t("adminPush.open")}
                                            </Button>
                                            <Button
                                                size="small"
                                                onClick={() => {
                                                    setPasswordUser(record);
                                                    setUserPassword("");
                                                }}
                                            >
                                                {t("admin.setPassword")}
                                            </Button>
                                            <Button
                                                size="small"
                                                onClick={() => {
                                                    void setAdminUserDisabled(record.id, !record.disabled)
                                                        .then(() => reload())
                                                        .catch((error) => message.error(error instanceof Error ? error.message : t("admin.loadFailed")));
                                                }}
                                            >
                                                {record.disabled ? t("admin.enable") : t("admin.disable")}
                                            </Button>
                                            <Button size="small" danger onClick={() => setDeleteUser(record)}>
                                                {t("admin.deleteUser")}
                                            </Button>
                                        </div>
                                    ),
                            },
                        ]}
                    />
                </section>

                <section className="rounded-xl border border-stone-200 p-4 dark:border-stone-800">
                    <h2 className="text-sm font-medium">{t("admin.redeemTitle")}</h2>
                    <p className="mt-1 text-xs text-stone-500">{t("admin.redeemHint")}</p>

                    <div className="mt-3 flex flex-wrap items-end gap-2">
                        <label className="flex flex-col gap-1 text-[11px] text-stone-500">
                            {t("admin.redeemAmount")}
                            <InputNumber min={1} step={10} value={redeemAmount} onChange={(value) => setRedeemAmount(Number(value) || 0)} className="w-28" />
                        </label>
                        <label className="flex flex-col gap-1 text-[11px] text-stone-500">
                            {t("admin.redeemCount")}
                            <InputNumber min={1} max={2000} step={1} value={redeemCount} onChange={(value) => setRedeemCount(Number(value) || 0)} className="w-28" />
                        </label>
                        <label className="flex flex-col gap-1 text-[11px] text-stone-500">
                            {t("admin.redeemPrefix")}
                            <Input className="w-24" value={redeemPrefix} onChange={(event) => setRedeemPrefix(event.target.value)} />
                        </label>
                        <label className="flex flex-col gap-1 text-[11px] text-stone-500">
                            {t("admin.redeemBatch")}
                            <Input className="w-32" value={redeemBatch} placeholder={t("admin.redeemBatchHint")} onChange={(event) => setRedeemBatch(event.target.value)} />
                        </label>
                        <Button type="primary" onClick={generateRedeemCodes}>
                            {t("admin.redeemGenerate")}
                        </Button>
                        <Button onClick={copyRedeemCodes}>{t("admin.redeemCopyAll")}</Button>
                    </div>

                    <div className="mt-3 space-y-1">
                        <div className="text-xs font-medium text-stone-500">{t("admin.redeemImportTitle")}</div>
                        <div className="flex flex-wrap items-start gap-2">
                            <Input.TextArea
                                className="min-w-[240px] flex-1"
                                rows={3}
                                value={redeemImportText}
                                placeholder={t("admin.redeemImportPlaceholder")}
                                onChange={(event) => setRedeemImportText(event.target.value)}
                            />
                            <Button onClick={importRedeemCodes}>{t("admin.redeemImport")}</Button>
                        </div>
                        <div className="text-[11px] text-stone-400">{t("admin.redeemImportHint")}</div>
                    </div>

                    <div className="mt-4 space-y-1">
                        <div className="text-xs font-medium text-stone-500">{t("admin.redeemLinksTitle")}</div>
                        {redeemLinkDraft.map((link, index) => (
                            <div key={index} className="flex flex-wrap items-center gap-2">
                                <Input className="max-w-[11rem]" value={link.label} placeholder={t("admin.redeemLinkLabel")} onChange={(event) => updateRedeemLinkDraft(index, { label: event.target.value })} />
                                <Input className="min-w-[220px] flex-1" value={link.url} placeholder={t("admin.redeemLinkUrl")} onChange={(event) => updateRedeemLinkDraft(index, { url: event.target.value })} />
                                <Button size="small" danger onClick={() => removeRedeemLinkDraft(index)}>
                                    {t("admin.redeemLinkRemove")}
                                </Button>
                            </div>
                        ))}
                        <div className="flex flex-wrap items-center gap-2">
                            <Button size="small" onClick={addRedeemLinkDraft}>
                                {t("admin.redeemLinkAdd")}
                            </Button>
                            <Button size="small" type="primary" onClick={saveRedeemLinks}>
                                {t("admin.redeemLinkSave")}
                            </Button>
                        </div>
                        <div className="text-[11px] text-stone-400">{t("admin.redeemLinksHint")}</div>
                    </div>

                    <Table
                        className="mt-4"
                        rowKey="id"
                        size="small"
                        pagination={{ pageSize: 8, showSizeChanger: false }}
                        dataSource={redeemCodes}
                        locale={{ emptyText: t("admin.redeemEmpty") }}
                        columns={[
                            { title: t("admin.redeemColCode"), dataIndex: "code", render: (value: string) => <span className="font-mono text-xs">{value}</span> },
                            { title: t("admin.redeemColAmount"), dataIndex: "amount", width: 90, render: (value: number) => Number(value).toLocaleString(undefined, { maximumFractionDigits: 4 }) },
                            { title: t("admin.redeemColBatch"), dataIndex: "batch", width: 110, render: (value: string) => value || "—" },
                            {
                                title: t("admin.redeemColStatus"),
                                width: 220,
                                render: (_, record) => {
                                    if (!record.usedBy) return <span className="text-emerald-600">{t("admin.redeemUnused")}</span>;
                                    const redeemer = users.find((item) => item.id === record.usedBy);
                                    const name = redeemer?.username || record.usedBy;
                                    return <span className="text-stone-500">{name} 充值 {Number(record.amount).toLocaleString(undefined, { maximumFractionDigits: 4 })} 积分</span>;
                                },
                            },
                            {
                                title: t("admin.actions"),
                                width: 80,
                                render: (_, record) =>
                                    record.usedBy ? null : (
                                        <Button size="small" danger onClick={() => revokeRedeemCode(record)}>
                                            {t("admin.redeemRevoke")}
                                        </Button>
                                    ),
                            },
                        ]}
                    />
                </section>

                <section className="rounded-xl border border-stone-200 p-4 dark:border-stone-800">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                        <h2 className="text-sm font-medium">{t("admin.syncTitle")}</h2>
                        <Button type="primary" onClick={saveAndSyncPublished}>
                            {t("admin.publishAll")}
                        </Button>
                    </div>
                    <p className="mt-1 text-xs text-stone-500">{t("admin.syncHint")}</p>
                    <p className="mt-1 text-xs text-sky-600 dark:text-sky-400">{t("admin.publishHint")}</p>
                    <p className="mt-1 text-xs text-stone-500">{t("admin.groupCollapseHint")}</p>
                    <div className="mt-3 flex flex-wrap items-center gap-2">
                        <Input allowClear className="max-w-xs" value={query} placeholder={t("admin.syncSearch")} onChange={(event) => setQuery(event.target.value)} />
                        <Select className="min-w-44" value={channelId} options={channelOptions} onChange={(value) => setChannelId(value)} showSearch optionFilterProp="label" />
                        <Segmented
                            value={capability}
                            onChange={(value) => setCapability(value as "all" | ModelCapability)}
                            options={[
                                { label: t("admin.syncAll"), value: "all" },
                                { label: t("admin.syncImage"), value: "image" },
                                { label: t("admin.syncVideo"), value: "video" },
                                { label: t("admin.syncText"), value: "text" },
                                { label: t("admin.syncAudio"), value: "audio" },
                            ]}
                        />
                        <Checkbox checked={showHidden} onChange={(event) => setShowHidden(event.target.checked)}>
                            {t("admin.syncShowHidden")}
                        </Checkbox>
                        <Button
                            size="small"
                            onClick={() => setPublished((current) => [...new Set([...current, ...visibleRows.map((row) => row.id)])])}
                        >
                            {t("admin.syncSelectVisible")}
                        </Button>
                        <Button size="small" onClick={() => setPublished((current) => current.filter((id) => !visibleRows.some((row) => row.id === id)))}>
                            {t("admin.syncClearVisible")}
                        </Button>
                        <span className="text-xs text-stone-500">{t("admin.syncCount", { selected: published.length, visible: visibleRows.length, total: rows.length })}</span>
                    </div>
                    <div className="mt-3 max-h-[32rem] space-y-2 overflow-y-auto rounded-lg border border-stone-200 p-2 dark:border-stone-800">
                        {syncCapabilityGroups.length ? (
                            syncCapabilityGroups.map((capabilityGroup) => {
                                const collapsed = Boolean(syncCollapsed[capabilityGroup.capability]);
                                const capabilityCount = capabilityGroup.channels.reduce((sum, channel) => sum + channel.rows.length, 0);
                                return (
                                    <div key={capabilityGroup.capability} className="rounded-md border border-stone-200 dark:border-stone-800">
                                        <CapabilityGroupHeader
                                            title={t(`admin.sync${capabilityGroup.capability[0].toUpperCase()}${capabilityGroup.capability.slice(1)}`)}
                                            count={capabilityCount}
                                            collapsed={collapsed}
                                            onToggle={() => toggleCollapsed("sync", capabilityGroup.capability)}
                                        />
                                        {collapsed
                                            ? null
                                            : capabilityGroup.channels.map((group) => {
                                                  const ids = group.rows.map((row) => row.id);
                                                  const selectedCount = ids.filter((id) => publishedSet.has(id)).length;
                                                  return (
                                                      <div key={`${capabilityGroup.capability}-${group.channelId}`} className={`mx-2 mb-2 rounded-md border border-stone-200 dark:border-stone-800 ${group.channelEnabled ? "" : "opacity-70"}`}>
                                                          <div className="flex items-center gap-2 border-b border-stone-200 px-2 py-1.5 dark:border-stone-800">
                                                              <Checkbox
                                                                  checked={selectedCount === ids.length}
                                                                  indeterminate={selectedCount > 0 && selectedCount < ids.length}
                                                                  onChange={(event) => togglePublishedIds(ids, event.target.checked)}
                                                              />
                                                              <span className={`min-w-0 flex-1 truncate text-sm font-medium ${group.channelEnabled ? "" : "line-through text-stone-400"}`}>{group.channelName}</span>
                                                              <span className="shrink-0 text-xs text-stone-400">{t("config.channels.modelCount", { count: group.rows.length })}</span>
                                                              <Switch
                                                                  size="small"
                                                                  checked={group.channelEnabled}
                                                                  onChange={(checked) => setChannelVisible(group.channelId, checked)}
                                                                  checkedChildren={t("config.channels.enabled")}
                                                                  unCheckedChildren={t("config.channels.disabled")}
                                                                  title={group.channelEnabled ? t("config.channels.disableTitle") : t("config.channels.enableTitle")}
                                                              />
                                                          </div>
                                                          <div className="space-y-0.5 p-1">
                                                              {group.rows.map((row) => {
                                                                  const dragging = syncDrag.draggingId === row.id;
                                                                  const isDropTarget = syncDrag.dragOverId === row.id && Boolean(syncDrag.draggingId);
                                                                  return (
                                                                      <div
                                                                          key={row.id}
                                                                          {...syncDrag.rowProps(row.id)}
                                                                          className={`flex items-center gap-3 rounded-md px-2 py-1.5 hover:bg-stone-50 dark:hover:bg-stone-900 ${row.modelEnabled ? "" : "opacity-60"} ${dragging ? "opacity-50" : ""} ${isDropTarget ? "bg-sky-50 ring-1 ring-sky-400 dark:bg-sky-950/40 dark:ring-sky-500" : ""}`}
                                                                      >
                                                                          <button
                                                                              type="button"
                                                                              className="inline-flex cursor-grab touch-none items-center text-stone-400 active:cursor-grabbing"
                                                                              title={t("config.channelEditor.dragHandle")}
                                                                              aria-label={t("config.channelEditor.dragHandle")}
                                                                              {...syncDrag.handleProps(row.id)}
                                                                          >
                                                                              <GripVertical className="size-4" />
                                                                          </button>
                                                                          <Checkbox checked={publishedSet.has(row.id)} onChange={(event) => togglePublished(row.id, event.target.checked)} />
                                                                          <span className={`min-w-0 flex-1 truncate text-sm ${row.modelEnabled ? "" : "line-through text-stone-400"}`}>{row.name}</span>
                                                                          <Switch
                                                                              size="small"
                                                                              checked={row.modelEnabled}
                                                                              onChange={(checked) => setModelVisible(row.channelId, row.name, checked)}
                                                                              checkedChildren={t("config.channelEditor.enabled")}
                                                                              unCheckedChildren={t("config.channelEditor.disabled")}
                                                                              title={row.modelEnabled ? t("config.channelEditor.disableTitle") : t("config.channelEditor.enableTitle")}
                                                                          />
                                                                      </div>
                                                                  );
                                                              })}
                                                          </div>
                                                      </div>
                                                  );
                                              })}
                                    </div>
                                );
                            })
                        ) : (
                            <div className="px-2 py-6 text-center text-xs text-stone-500">{t("admin.syncEmpty")}</div>
                        )}
                    </div>
                </section>

                <section className="rounded-xl border border-stone-200 p-4 dark:border-stone-800">
                    <div className="flex items-center justify-between gap-3">
                        <h2 className="text-sm font-medium">{t("admin.priceTitle")}</h2>
                    </div>
                    <p className="mt-1 text-xs text-stone-500">{t("admin.priceHint")}</p>
                    <p className="mt-1 text-xs text-stone-500">{t("admin.groupCollapseHint")}</p>
                    <div className="mt-3 flex flex-wrap items-center gap-2">
                        <Input allowClear className="max-w-xs" value={priceQuery} placeholder="搜索模型或渠道" onChange={(event) => setPriceQuery(event.target.value)} />
                        <Select className="min-w-44" value={priceChannelId} options={channelOptions} onChange={setPriceChannelId} showSearch optionFilterProp="label" />
                        <span className="text-xs text-stone-500">{filteredPublishedRows.length} / {publishedRows.length}</span>
                    </div>
                    <div className="mt-3 space-y-3">
                        {publishedGroups.length ? (
                            publishedGroups.map((group) => {
                                const collapsed = Boolean(priceCollapsed[group.capability]);
                                return (
                                    <div key={group.capability} className="rounded-lg border border-stone-200 dark:border-stone-800">
                                        <CapabilityGroupHeader
                                            title={t(`admin.sync${group.capability[0].toUpperCase()}${group.capability.slice(1)}`)}
                                            count={group.items.length}
                                            collapsed={collapsed}
                                            onToggle={() => toggleCollapsed("price", group.capability)}
                                        />
                                        {collapsed ? null : (
                                            <div className="space-y-3 p-2">
                                                {group.items.map((row) => {
                                const channel = configChannels.find((item) => item.id === row.channelId);
                                const model = channel?.models.find((item) => item.name === row.name) as ChannelModel | undefined;
const parsed = readPriceEntry(readRowPrice(row));
                                                const tokenPrice = readTokenPrice(readRowPrice(row));
                                                const spec = videoSpecs[row.id] || (model ? videoSpecDraftFromModel(model, channel?.baseUrl || "") : undefined);
                                                const imageResolution = row.capability === "image" ? imageSpecs[row.id] ?? adminImageResolutionDraft(model) : "";
                                                const resolutions = spec ? splitVideoResolutions(spec.resolution) : row.capability === "image" && imageResolution ? splitVideoResolutions(imageResolution) : model ? adminPriceResolutions(model, channel?.baseUrl || "") : [];
                                                const split = Boolean(splitPriceIds[row.id]);
                                const unitLabel = parsed.unit === "per_second" ? t("admin.creditsPerSecond") : t("admin.creditsPerCall");
                                const dragging = priceDrag.draggingId === row.id;
                                const isDropTarget = priceDrag.dragOverId === row.id && Boolean(priceDrag.draggingId);
                                return (
                                    <div
                                        key={row.id}
                                        {...priceDrag.rowProps(row.id)}
                                        className={`rounded-lg border border-stone-200 p-3 dark:border-stone-800 ${dragging ? "opacity-50" : ""} ${isDropTarget ? "bg-sky-50 ring-1 ring-sky-400 dark:bg-sky-950/40 dark:ring-sky-500" : ""}`}
                                    >
                                        <div className="flex flex-wrap items-center gap-3">
                                            <button
                                                type="button"
                                                className="inline-flex cursor-grab touch-none items-center text-stone-400 active:cursor-grabbing"
                                                title={t("config.channelEditor.dragHandle")}
                                                aria-label={t("config.channelEditor.dragHandle")}
                                                {...priceDrag.handleProps(row.id)}
                                            >
                                                <GripVertical className="size-4" />
                                            </button>
                                            <div className="min-w-0 flex-1 truncate text-sm">
                                                {row.name}
                                                <span className="ml-2 text-xs text-stone-400">{row.channelName}</span>
                                            </div>
                                            {row.capability === "text" ? (
                                                <>
                                                    <InputNumber
                                                        min={0}
                                                        step={0.0001}
                                                        precision={4}
                                                        value={tokenPrice.inputAmount || 0}
                                                        onChange={(value) =>
                                                            writePrice(row.id, {
                                                                amount: roundCreditAmount(value),
                                                                unit: "per_1m_tokens",
                                                                outputAmount: tokenPrice.outputAmount,
                                                            })
                                                        }
                                                    />
                                                    <span className="text-xs text-stone-500">{t("admin.creditsPer1kInput")}</span>
                                                    <InputNumber
                                                        min={0}
                                                        step={0.0001}
                                                        precision={4}
                                                        value={tokenPrice.outputAmount || 0}
                                                        onChange={(value) =>
                                                            writePrice(row.id, {
                                                                amount: tokenPrice.inputAmount,
                                                                unit: "per_1m_tokens",
                                                                outputAmount: roundCreditAmount(value),
                                                            })
                                                        }
                                                    />
                                                    <span className="text-xs text-stone-500">{t("admin.creditsPer1kOutput")}</span>
                                                </>
                                            ) : (
                                                <>
                                                    {row.capability === "video" ? (
                                                        <Segmented
                                                            size="small"
                                                            value={parsed.unit === "per_second" ? "per_second" : "per_call"}
                                                            onChange={(value) => updatePriceUnit(row.id, value as BillingPriceUnit)}
                                                            options={[
                                                                { label: t("admin.pricePerCall"), value: "per_call" },
                                                                { label: t("admin.pricePerSecond"), value: "per_second" },
                                                            ]}
                                                        />
                                                    ) : null}
                                                    <InputNumber min={0} step={0.01} value={parsed.amount || 0} onChange={(value) => updatePriceAmount(row.id, value)} />
                                                    <span className="text-xs text-stone-500">{unitLabel}</span>
                                                </>
                                            )}
                                        </div>
                                        {row.capability === "image" ? (
                                            <div className="mt-2 space-y-2">
                                                <div className="text-xs text-stone-500">{t("admin.priceImageSpecs")}</div>
                                                <p className="text-[11px] text-stone-400">{t("admin.priceImageSpecsHint")}</p>
                                                <div className="flex flex-wrap items-center gap-2">
                                                    <span className="w-16 shrink-0 text-xs text-stone-500">{t("admin.priceVideoResolution")}</span>
                                                    <Input
                                                        className="max-w-md"
                                                        value={imageResolution}
                                                        placeholder="1k·2k·4k"
                                                        onChange={(event) => setImageSpecs((current) => ({ ...current, [row.id]: event.target.value }))}
                                                    />
                                                </div>
                                            </div>
                                        ) : null}
                                        {row.capability === "video" && spec ? (
                                            <div className="mt-2 space-y-2">
                                                <div className="text-xs text-stone-500">{t("admin.priceVideoSpecs")}</div>
                                                <p className="text-[11px] text-stone-400">{t("admin.priceVideoSpecsHint")}</p>
                                                <div className="flex flex-wrap items-center gap-2">
                                                    <span className="w-16 shrink-0 text-xs text-stone-500">{t("admin.priceVideoResolution")}</span>
                                                    <Input
                                                        className="max-w-md"
                                                        value={spec.resolution}
                                                        placeholder="480p·720p·1080p"
                                                        onChange={(event) => updateVideoSpec(row.id, { resolution: event.target.value })}
                                                    />
                                                </div>
                                                {resolutions.map((resolution) => (
                                                    <div key={`${row.id}-${resolution}-duration`} className="flex items-center gap-3 pl-0">
                                                        <span className="w-16 shrink-0 text-xs text-stone-500">{resolution}</span>
                                                        <Input
                                                            className="max-w-xs"
                                                            value={spec.durationByResolution[resolution] || spec.duration}
                                                            placeholder={t("admin.priceVideoDuration")}
                                                            onChange={(event) => updateVideoSpecDuration(row.id, resolution, event.target.value)}
                                                        />
                                                        <span className="text-xs text-stone-500">{t("admin.priceVideoDuration")}</span>
                                                    </div>
                                                ))}
                                            </div>
                                        ) : null}
                                        {capabilitySupportsResolutionPrice(row.capability) && resolutions.length ? (
                                            <div className="mt-2 space-y-2">
                                                <Checkbox checked={split} onChange={(event) => setResolutionSplit(row.id, resolutions, event.target.checked)}>
                                                    {split ? t("admin.priceSplitResolution") : t("admin.priceSameResolution")}
                                                </Checkbox>
                                                {split
                                                    ? resolutions.map((resolution) => (
                                                          <div key={resolution} className="flex items-center gap-3 pl-6">
                                                              <span className="w-16 shrink-0 text-xs text-stone-500">{resolution}</span>
                                                              <InputNumber min={0} step={0.01} value={parsed.byResolution[resolution] || parsed.amount || 0} onChange={(value) => updateResolutionPrice(row.id, resolution, value)} />
                                                              <span className="text-xs text-stone-500">{unitLabel}</span>
                                                          </div>
                                                      ))
                                                    : null}
                                            </div>
                                        ) : null}
                                    </div>
                                );
                                                })}
                                            </div>
                                        )}
                                    </div>
                                );
                            })
                        ) : (
                            <div className="text-xs text-stone-500">{t("admin.priceNeedSync")}</div>
                        )}
                    </div>
                </section>
            </div>
            <Modal
                title={ledgerUser ? t("admin.ledgerTitle", { name: ledgerUser.username }) : t("admin.ledgerTitle", { name: "" })}
                open={Boolean(ledgerUser)}
                onCancel={() => setLedgerUser(null)}
                footer={<Button onClick={() => setLedgerUser(null)}>{t("common.close")}</Button>}
                width={900}
                destroyOnHidden
            >
                <Table
                    className="mt-3"
                    rowKey="id"
                    size="small"
                    loading={ledgerLoading}
                    pagination={{ pageSize: 10, showSizeChanger: false }}
                    dataSource={ledgerItems}
                    locale={{ emptyText: t("admin.ledgerEmpty") }}
                    scroll={{ x: 760 }}
                    columns={[
                        { title: t("admin.ledgerTime"), dataIndex: "createdAt", width: 170, render: (value: number) => value ? new Date(value).toLocaleString() : "—" },
                        { title: t("admin.ledgerType"), dataIndex: "type", width: 100, render: (value: BillingLedgerItem["type"]) => t(`admin.ledgerType_${value}`) },
                        { title: t("admin.ledgerModel"), dataIndex: "model", render: (value: string, record: BillingLedgerItem) => value ? `${value}${record.kind ? ` · ${record.kind}` : ""}` : record.kind || "—" },
                        { title: t("admin.ledgerChange"), dataIndex: "amount", width: 110, render: (value: number) => <span className={value < 0 ? "text-red-500" : "text-emerald-500"}>{value > 0 ? "+" : ""}{Number(value).toLocaleString(undefined, { maximumFractionDigits: 4 })}</span> },
                        { title: t("admin.ledgerBalance"), dataIndex: "balanceAfter", width: 110, render: (value: number) => Number(value).toLocaleString(undefined, { maximumFractionDigits: 4 }) },
                        { title: t("admin.ledgerNote"), dataIndex: "note", render: (value: string, record: BillingLedgerItem) => [value, record.jobId ? `job ${record.jobId}` : ""].filter(Boolean).join(" · ") || "—" },
                    ]}
                />
            </Modal>
            <Modal
                title={generationUser ? t("admin.generationTitle", { name: generationUser.username }) : t("admin.generationTitle", { name: "" })}
                open={Boolean(generationUser)}
                onCancel={() => setGenerationUser(null)}
                footer={<Button onClick={() => setGenerationUser(null)}>{t("common.close")}</Button>}
                width={820}
                destroyOnHidden
            >
                <Table
                    className="mt-3"
                    rowKey="id"
                    size="small"
                    loading={generationLoading}
                    pagination={{ pageSize: 10, showSizeChanger: false }}
                    dataSource={generationItems}
                    locale={{ emptyText: t("admin.generationEmpty") }}
                    scroll={{ x: 680 }}
                    columns={[
                        { title: t("admin.ledgerTime"), dataIndex: "createdAt", width: 170, render: (value: number) => value ? new Date(value).toLocaleString() : "—" },
                        { title: t("admin.generationKind"), dataIndex: "kind", width: 90, render: (value: GenerationEventItem["kind"]) => t(`admin.generationKind_${value}`) },
                        { title: t("admin.ledgerModel"), dataIndex: "model", render: (value: string) => value || "—" },
                        { title: t("admin.generationChannel"), dataIndex: "channelId", width: 160, render: (value: string) => value || "—" },
                        { title: t("admin.generationUnits"), dataIndex: "units", width: 80 },
                    ]}
                />
            </Modal>
            <Modal
                title={pushTarget === "all" ? t("adminPush.allModalTitle") : t("adminPush.modalTitle", { name: pushUser?.username || "" })}
                open={pushOpen}
                onCancel={() => {
                    setPushOpen(false);
                    setPushUser(null);
                }}
                onOk={sendPush}
                okText={t("adminPush.send")}
                confirmLoading={pushSending}
                destroyOnHidden
            >
                <div className="space-y-3">
                    <Segmented
                        block
                        value={pushTarget}
                        onChange={(value) => setPushTarget(value as "single" | "all")}
                        options={[
                            { label: t("adminPush.single"), value: "single" },
                            { label: t("adminPush.all"), value: "all" },
                        ]}
                    />
                    {pushTarget === "all" ? <p className="text-xs text-stone-500">{t("adminPush.allHint", { count: subAccounts.filter((item) => !item.disabled).length })}</p> : null}
                    <Segmented
                        block
                        value={pushKind}
                        onChange={(value) => setPushKind(value as AdminPushKind)}
                        options={[
                            { label: t("adminPush.refresh"), value: "refresh" },
                            { label: t("adminPush.notice"), value: "notice" },
                        ]}
                    />
                    <Input value={pushTitle} maxLength={120} placeholder={t("adminPush.titlePlaceholder")} onChange={(event) => setPushTitle(event.target.value)} />
                    <Input.TextArea
                        rows={5}
                        maxLength={4000}
                        value={pushContent}
                        placeholder={pushKind === "refresh" ? t("adminPush.refreshPlaceholder") : t("adminPush.noticePlaceholder")}
                        onChange={(event) => setPushContent(event.target.value)}
                    />
                    <p className="text-xs text-stone-500">{t("adminPush.hint")}</p>
                </div>
            </Modal>
            <Modal
                title={t("admin.setPasswordTitle")}
                open={Boolean(passwordUser)}
                onCancel={() => {
                    setPasswordUser(null);
                    setUserPassword("");
                }}
                onOk={saveSubAccountPassword}
                okText={t("admin.savePassword")}
                destroyOnHidden
            >
                <p className="mb-3 text-xs text-stone-500">
                    {passwordUser?.username} · {t("admin.setPasswordHint")}
                </p>
                <Input.Password value={userPassword} placeholder={t("admin.newPassword")} autoComplete="new-password" onChange={(event) => setUserPassword(event.target.value)} />
            </Modal>
            <Modal
                title={t("admin.deleteUserTitle")}
                open={Boolean(deleteUser)}
                onCancel={() => setDeleteUser(null)}
                onOk={confirmDeleteUser}
                okText={t("admin.deleteUser")}
                okButtonProps={{ danger: true }}
                destroyOnHidden
            >
                <p className="text-sm text-stone-600 dark:text-stone-300">{t("admin.deleteUserConfirm", { name: deleteUser?.username || "" })}</p>
            </Modal>
            <Modal
                title={t("admin.createUser")}
                open={createUserOpen}
                onCancel={() => setCreateUserOpen(false)}
                onOk={submitCreateUser}
                okText={t("admin.createUser")}
                confirmLoading={createSubmitting}
                destroyOnHidden
            >
                <div className="flex flex-col gap-3">
                    <p className="text-xs text-stone-500">{t("admin.createUserHint")}</p>
                    <Input value={createUsername} maxLength={32} placeholder={t("admin.createUserUsername")} autoComplete="off" onChange={(event) => setCreateUsername(event.target.value)} />
                    <Input.Password value={createPassword} placeholder={t("admin.newPassword")} autoComplete="new-password" onChange={(event) => setCreatePassword(event.target.value)} />
                    <Input value={createEmail} placeholder={t("admin.createUserEmail")} autoComplete="off" onChange={(event) => setCreateEmail(event.target.value)} />
                </div>
            </Modal>
        </main>
    );
}
