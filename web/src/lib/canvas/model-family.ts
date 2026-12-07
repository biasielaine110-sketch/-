/**
 * 模型族归并 —— 「先选模型，再选渠道」两级选择器的数据层（2026-12-07）。
 *
 * 背景：模型选择器一直是把 `channels[].models[]` 摊平成一维 `channelId::modelName` 列表，
 * 同一个模型挂在 3 条渠道上就变成 3 行，用户看不出「这是同一个模型、只是线路不同」。
 *
 * 这里只做纯数据：把渠道表按「模型族」分组，每个族内保留全部可用线路 + 各自价格。
 * **不碰 UI、不碰 store 的运行时**（只 import 类型），所以探针可以直接喂假渠道跑。
 *
 * 🔴 归并键的设计原则：宁可少合，不可错合。
 * 只吃掉「大小写 + 分隔符」这种纯书写差异（`wan-3.0-月牙` = `Wan 3.0 月牙`），
 * **绝不**做相似度匹配 —— 那会把 `seedance-2.0` 和 `seedance-2.5` 合成一族，
 * 用户选错模型还看不出来（价格差一位、时长差十秒）。
 *
 * 🔴 真正遇到别名（某渠道叫 `wan_3.0_v2`）时，用 `ChannelModel.family` 手工覆盖，
 * 不要往这里塞模糊规则。
 */
import type { ChannelModel, ChannelModelPrice, ModelCapability, ModelChannel } from "@/stores/use-config-store";

export type ModelFamilyRoute = {
    /** 仍然是对外的 `channelId::modelName`，选中后原样写回节点 metadata。 */
    value: string;
    channelId: string;
    channelName: string;
    modelName: string;
    /** 线路自己的显示名（`canvasName` 优先）。 */
    label: string;
    price?: ChannelModelPrice;
};

export type ModelFamily = {
    /** 族唯一键：`capability::familyKey`（同名模型在「图像」和「文本」下必须是两族）。 */
    key: string;
    /** 族内归一化键（不含 capability），手工 `family` / 归一化模型名得来。 */
    familyKey: string;
    /** 左栏展示名：优先族内设过 `canvasName` 的那个，否则取出现次数最多的原名。 */
    label: string;
    capability: ModelCapability;
    /** 至少一条；已按「渠道启用 + 模型启用」过滤。 */
    routes: ModelFamilyRoute[];
};

/**
 * 模型名归一化键。
 *
 * 只抹掉书写差异：大小写、空格、连字符、下划线、点、常见括号。
 * 版本号（`3.0` vs `3`）**保留**——它们是不同模型。
 *
 * 有手工 `family` 时优先用它（同样归一化，避免同族两个渠道因为大小写不一致又拆开）。
 */
export function modelFamilyKey(name: string, family?: string): string {
    const raw = String(family || "").trim() || String(name || "").trim();
    return raw
        .toLowerCase()
        // 全角括号与中文书名号也当分隔符；不删汉字本身（`月牙` 是模型名的一部分）。
        .replace(/[\s\-_.·•・（）()［］\[\]「」『』【】<>/\\|,:，:：]+/g, "");
}

function isChannelOn(channel: Pick<ModelChannel, "enabled">) {
    return channel.enabled !== false;
}

function isModelOn(model: Pick<ChannelModel, "enabled">) {
    return model.enabled !== false;
}

function modelDisplayName(model: Pick<ChannelModel, "name" | "canvasName">) {
    return String(model.canvasName || "").trim() || model.name;
}

/** 族展示名：优先 `canvasName`（用户特意起的），否则取出现次数最多的原名，并列取最短。 */
function pickFamilyLabel(models: ChannelModel[], fallback: string) {
    const named = models.find((model) => String(model.canvasName || "").trim());
    if (named) return String(named.canvasName).trim();
    const counts = new Map<string, number>();
    for (const model of models) counts.set(model.name, (counts.get(model.name) || 0) + 1);
    let best = fallback;
    let bestCount = -1;
    for (const [name, count] of counts) {
        if (count > bestCount || (count === bestCount && name.length < best.length)) {
            best = name;
            bestCount = count;
        }
    }
    return best;
}

export type GroupModelFamiliesOptions = {
    /** 带上已停用的线路（渠道编辑器/面板里要显示「已停用」时用）；选择器默认 false。 */
    includeDisabled?: boolean;
};

/**
 * 渠道表 → 模型族列表。
 *
 * 与 `selectableModelsByCapability()` 同口径（只收启用的渠道 + 启用的模型），
 * 返回的 `value` 也仍是 `channelId::modelName`，所以老画布/老节点不需要迁移。
 */
export function groupModelFamilies(
    channels: ModelChannel[],
    capability?: ModelCapability,
    options: GroupModelFamiliesOptions = {},
): ModelFamily[] {
    const includeDisabled = Boolean(options.includeDisabled);
    const buckets = new Map<string, { familyKey: string; capability: ModelCapability; models: ChannelModel[]; routes: ModelFamilyRoute[] }>();

    for (const channel of channels || []) {
        const channelOn = isChannelOn(channel);
        for (const model of channel.models || []) {
            const modelOn = isModelOn(model);
            if (!includeDisabled && (!channelOn || !modelOn)) continue;
            if (capability && model.capability !== capability) continue;
            const familyKey = modelFamilyKey(model.name, model.family);
            if (!familyKey) continue;
            // 🔴 capability 必须进 key：`gpt-4o` 在「文本」和「图像」下是两个不同的可选模型，
            // 合成一族会让用户选到另一条能力的线路。
            const bucketKey = `${model.capability}\u0000${familyKey}`;
            let bucket = buckets.get(bucketKey);
            if (!bucket) {
                bucket = { familyKey, capability: model.capability, models: [], routes: [] };
                buckets.set(bucketKey, bucket);
            }
            bucket.models.push(model);
            bucket.routes.push({
                value: `${channel.id}::${model.name}`,
                channelId: channel.id,
                channelName: channel.name,
                modelName: model.name,
                label: modelDisplayName(model),
                price: model.price && model.price.amount > 0 ? model.price : undefined,
            });
        }
    }

    const families: ModelFamily[] = [];
    for (const [bucketKey, bucket] of buckets) {
        if (!bucket.routes.length) continue;
        families.push({
            key: bucketKey.replace("\u0000", "::"),
            familyKey: bucket.familyKey,
            label: pickFamilyLabel(bucket.models, bucket.routes[0].modelName),
            capability: bucket.capability,
            routes: bucket.routes,
        });
    }

    // 多渠道的常用模型排前面，同数量按展示名排（中文按拼音，别用裸 `<` 比较）。
    return families.sort((a, b) => {
        if (b.routes.length !== a.routes.length) return b.routes.length - a.routes.length;
        return a.label.localeCompare(b.label, "zh-Hans-CN");
    });
}

/** 当前值落在哪个族 / 哪条线路上；找不到返回 null（例如 `extraOptions` 的引擎哨兵）。 */
export function locateModelFamily(families: ModelFamily[], value: string): { family: ModelFamily; route: ModelFamilyRoute } | null {
    if (!value) return null;
    for (const family of families) {
        const route = family.routes.find((item) => item.value === value);
        if (route) return { family, route };
    }
    return null;
}

/** 族内最便宜的一条线路（「有价格」的才参与比较）；都没有价格返回 null。 */
export function cheapestRoute(family: ModelFamily): ModelFamilyRoute | null {
    let best: ModelFamilyRoute | null = null;
    for (const route of family.routes) {
        if (!route.price) continue;
        if (!best || !best.price) {
            best = route;
            continue;
        }
        // 不同单位之间没法比大小（按秒 vs 按次），只在同单位里挑便宜的，别硬换算。
        if (route.price.unit === best.price.unit && route.price.amount < best.price.amount) best = route;
    }
    return best;
}

const PRICE_UNIT_SUFFIX: Record<string, string> = {
    per_call: "次",
    per_second: "秒",
    per_image: "张",
    per_1k_tokens: "1K tokens",
};

/** 金额格式化：小数位按量级给，整数不带 `.00`（`0.2` → `0.2`，`2.5` → `2.5`，`1350` → `1350`）。 */
export function formatPriceAmount(amount: number) {
    if (!Number.isFinite(amount)) return "";
    if (amount >= 100) return String(Math.round(amount));
    if (amount >= 1) return String(Number(amount.toFixed(2)));
    if (amount >= 0.01) return String(Number(amount.toFixed(3)));
    return String(Number(amount.toFixed(5)));
}

/** `¥2.5/次`、`2.5 灵点/次`、`¥0.2/秒`；没填返回空串（UI 自己显示「未填价格」）。 */
export function formatModelPrice(price?: ChannelModelPrice): string {
    if (!price || !Number.isFinite(price.amount) || price.amount <= 0) return "";
    const suffix = PRICE_UNIT_SUFFIX[price.unit] || "次";
    const currency = String(price.currency || "").trim() || "¥";
    // 自定义单位（如「灵点」）后面要空格，货币符号不用。
    const head = currency === "¥" || currency === "$" ? `${currency}${formatPriceAmount(price.amount)}` : `${formatPriceAmount(price.amount)} ${currency}`;
    return `${head}/${suffix}`;
}

/**
 * 搜索匹配：同时打模型名和渠道名。
 *
 * 🔴 只匹配模型名的话，用户搜「阿里云」会得到空列表 —— 而他明明记得那个模型在阿里云上。
 */
export function matchModelFamily(family: ModelFamily, query: string): boolean {
    const q = String(query || "").trim().toLowerCase();
    if (!q) return true;
    if (family.label.toLowerCase().includes(q)) return true;
    if (family.familyKey.includes(q.replace(/[\s\-_.·]+/g, ""))) return true;
    return family.routes.some((route) => route.channelName.toLowerCase().includes(q) || route.label.toLowerCase().includes(q));
}
