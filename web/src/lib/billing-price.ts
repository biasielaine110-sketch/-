import { resolveVideoModelInfo, splitVideoResolutions } from "@/lib/canvas/video-model-info";
import type { ChannelModel, ChannelModelPrice, ModelCapability } from "@/stores/use-config-store";

export type BillingPriceUnit = "per_call" | "per_second" | "per_1k_tokens" | "per_1m_tokens";

export type BillingPriceEntry =
    | number
    | {
          amount: number;
          unit?: BillingPriceUnit;
          byResolution?: Record<string, number>;
          /** 对话输出单价（积分 / 1M tokens）；缺省时与输入同价。 */
          outputAmount?: number;
      };

export type BillingPriceMap = Record<string, BillingPriceEntry>;

/**
 * 价格表 key 的解析：`渠道ID::模型名` → 拆成两段；裸模型名 → channelId 为空。
 *
 * 🔴 价格表为什么要带渠道（2026-12-20 用户第 01 条）：
 * 同一个模型名可以挂在多条渠道上（不同线路、不同成本），价格必须能分开设，
 * 否则同名模型会互相覆盖。裸模型名是**旧数据格式**，这里保留作回退。
 */
export function parseBillingPriceKey(key: string): { channelId: string; modelName: string } {
    const raw = String(key || "").trim();
    if (!raw) return { channelId: "", modelName: "" };
    const index = raw.indexOf("::");
    if (index < 0) return { channelId: "", modelName: raw };
    return { channelId: raw.slice(0, index).trim(), modelName: raw.slice(index + 2).trim() };
}

/** 渠道级价格 key：`渠道ID::模型名`（与「同步模型列表」用的是同一套 id）。 */
export function billingPriceKey(channelId: string, modelName: string) {
    return `${String(channelId || "").trim()}::${String(modelName || "").trim()}`;
}

/**
 * 取某个渠道某个模型的价格条目。
 *
 * 优先级：`渠道ID::模型名`（渠道级，最精确）→ 裸模型名（旧数据回退）。
 * **不猜**别的渠道的价格 —— 那正是「同名互相覆盖」的病根。
 */
export function findBillingPriceEntry(prices: BillingPriceMap | undefined, channelId: string, modelName: string): BillingPriceEntry | undefined {
    if (!prices) return undefined;
    const name = String(modelName || "").trim();
    if (!name) return undefined;
    const scoped = prices[billingPriceKey(channelId, name)];
    if (scoped !== undefined) return scoped;
    return prices[name];
}

export const TOKEN_PRICE_UNIT = "per_1m_tokens" as const;
export const TOKENS_PER_MILLION = 1_000_000;

export function roundCreditAmount(value: unknown) {
    const amount = Number(value);
    if (!Number.isFinite(amount)) return 0;
    return Math.max(0, Math.round(amount * 10000) / 10000);
}

export function roundChargeAmount(value: unknown) {
    const amount = Number(value);
    if (!Number.isFinite(amount)) return 0;
    return Math.max(0, Math.round(amount * 1e8) / 1e8);
}

export function normalizeResolutionKey(value: unknown) {
    const raw = String(value || "")
        .trim()
        .toLowerCase()
        .replace(/\s+/g, "");
    if (!raw) return "";
    if (raw === "1k" || raw === "2k" || raw === "3k" || raw === "4k") return raw;
    const pixel = raw.match(/^(\d{3,5})x(\d{3,5})$/);
    if (pixel) {
        const longest = Math.max(Number(pixel[1]), Number(pixel[2]));
        if (longest >= 3000) return "4k";
        if (longest >= 1800) return "2k";
        return "1k";
    }
    const numbered = raw.match(/^(\d{3,4})p?$/);
    if (numbered) return `${numbered[1]}p`;
    return raw;
}

export function imageChargeResolution(config: { quality?: string; size?: string }) {
    const quality = String(config.quality || "")
        .trim()
        .toLowerCase();
    if (quality === "low" || quality === "standard") return "1k";
    if (quality === "high" || quality === "hd") return "4k";
    if (quality === "medium") return "2k";
    return normalizeResolutionKey(config.size) || "2k";
}

export function videoChargeResolution(vquality?: string) {
    return normalizeResolutionKey(vquality) || "720p";
}

export function videoChargeSeconds(videoSeconds?: string) {
    const seconds = Math.round(Number(videoSeconds) || 0);
    return Math.max(1, Math.min(180, seconds || 1));
}

export function imageChargeCount(count?: string | number) {
    const units = Math.round(Number(count) || 0);
    return Math.max(1, Math.min(15, units || 1));
}

/** 生成按钮显示用：按当前图片分辨率和生成张数估算本次扣费。 */
export function estimatedImageCharge(entry: BillingPriceEntry | undefined, count?: string | number, resolution?: string) {
    const unitPrice = priceAmountForResolution(catalogPriceFromEntry(entry), resolution);
    if (!(unitPrice > 0)) return 0;
    return roundChargeAmount(unitPrice * imageChargeCount(count));
}

/** 生成按钮显示用：按当前视频时长和分辨率估算本次扣费。 */
export function estimatedVideoCharge(entry: BillingPriceEntry | undefined, videoSeconds?: string, resolution?: string) {
    const parsed = readPriceEntry(entry);
    const unitPrice = priceAmountForResolution(catalogPriceFromEntry(entry), resolution);
    if (!(unitPrice > 0)) return 0;
    return roundChargeAmount(parsed.unit === "per_second" ? unitPrice * videoChargeSeconds(videoSeconds) : unitPrice);
}

export function formatEstimatedCharge(amount: number) {
    if (!(amount > 0)) return "";
    return `${amount % 1 === 0 ? amount.toFixed(0) : amount.toFixed(2).replace(/0+$/, "")}积分`;
}

export function formatEstimatedVideoCharge(amount: number) {
    return formatEstimatedCharge(amount);
}

export function isTokenPriceUnit(unit: unknown) {
    return unit === "per_1m_tokens" || unit === "per_1k_tokens";
}

function toMillionTokenAmount(amount: number, unit: unknown) {
    return unit === "per_1k_tokens" ? roundCreditAmount(amount * 1000) : roundCreditAmount(amount);
}

export function readPriceEntry(entry: BillingPriceEntry | undefined) {
    if (typeof entry === "number") {
        const amount = roundCreditAmount(entry);
        return { amount, unit: "per_call" as const, byResolution: {} as Record<string, number>, outputAmount: 0 };
    }
    const rawUnit = entry?.unit;
    const unit: BillingPriceUnit = rawUnit === "per_second" ? "per_second" : isTokenPriceUnit(rawUnit) ? TOKEN_PRICE_UNIT : "per_call";
    const amount = toMillionTokenAmount(roundCreditAmount(entry?.amount), rawUnit);
    const byResolution: Record<string, number> = {};
    for (const [key, value] of Object.entries(entry?.byResolution || {})) {
        const resolution = normalizeResolutionKey(key);
        const price = roundCreditAmount(value);
        if (resolution && price > 0) byResolution[resolution] = price;
    }
    const outputAmount = toMillionTokenAmount(roundCreditAmount(entry?.outputAmount), rawUnit);
    return { amount, unit, byResolution, outputAmount };
}

export function readTokenPrice(entry: BillingPriceEntry | undefined) {
    const parsed = readPriceEntry(entry);
    if (parsed.unit === TOKEN_PRICE_UNIT) {
        return {
            inputAmount: parsed.amount,
            outputAmount: parsed.outputAmount || parsed.amount,
        };
    }
    return { inputAmount: parsed.amount, outputAmount: parsed.amount };
}

export function tokenChargeAmount(inputAmount: number, outputAmount: number, inputTokens: number, outputTokens: number) {
    const input = roundCreditAmount(inputAmount) * (Math.max(0, inputTokens) / TOKENS_PER_MILLION);
    const output = roundCreditAmount(outputAmount) * (Math.max(0, outputTokens) / TOKENS_PER_MILLION);
    return roundChargeAmount(input + output);
}

export function priceHasResolutionSplit(entry: BillingPriceEntry | undefined) {
    return Object.keys(readPriceEntry(entry).byResolution).length > 0;
}

export function catalogPriceFromEntry(entry: BillingPriceEntry | undefined): ChannelModelPrice | undefined {
    const parsed = readPriceEntry(entry);
    if (parsed.unit === TOKEN_PRICE_UNIT) {
        const inputAmount = parsed.amount;
        const outputAmount = parsed.outputAmount || parsed.amount;
        if (!(inputAmount > 0) && !(outputAmount > 0)) return undefined;
        return {
            amount: inputAmount > 0 ? inputAmount : outputAmount,
            unit: parsed.unit,
            currency: "积分",
            ...(outputAmount > 0 ? { outputAmount } : {}),
        };
    }
    const amounts = [parsed.amount, ...Object.values(parsed.byResolution)].filter((value) => value > 0);
    if (!amounts.length) return undefined;
    const min = Math.min(...amounts);
    const max = Math.max(...amounts);
    return {
        // 默认档留给没单独标价的分辨率；区间展示由 formatModelPrice 按 byResolution 计算。
        amount: parsed.amount > 0 ? parsed.amount : min,
        unit: parsed.unit,
        currency: "积分",
        ...(max > min ? { amountMax: max } : {}),
        ...(Object.keys(parsed.byResolution).length ? { byResolution: parsed.byResolution } : {}),
    };
}

/** 与后台扣费同一口径：先取该分辨率单价，没有再回落到默认价。 */
export function priceAmountForResolution(price: ChannelModelPrice | undefined, resolution?: string) {
    if (!price) return 0;
    const key = normalizeResolutionKey(resolution);
    if (key && price.byResolution) {
        const direct = roundCreditAmount(price.byResolution[key]);
        if (direct > 0) return direct;
        for (const [raw, value] of Object.entries(price.byResolution)) {
            if (normalizeResolutionKey(raw) === key) {
                const amount = roundCreditAmount(value);
                if (amount > 0) return amount;
            }
        }
    }
    const fallback = roundCreditAmount(price.amount);
    if (fallback > 0) return fallback;
    const extras = Object.values(price.byResolution || {})
        .map((value) => roundCreditAmount(value))
        .filter((value) => value > 0);
    return extras.length ? Math.min(...extras) : 0;
}

/** 选中某个分辨率后，把区间价收成这一档的单价，选择器才能单独显示。 */
export function priceForResolution(price: ChannelModelPrice | undefined, resolution?: string): ChannelModelPrice | undefined {
    if (!price) return undefined;
    if (!resolution || !price.byResolution || !Object.keys(price.byResolution).length) return price;
    const amount = priceAmountForResolution(price, resolution);
    if (!(amount > 0)) return price;
    const next: ChannelModelPrice = { ...price, amount };
    delete next.amountMax;
    delete next.byResolution;
    return next;
}

export function adminPriceResolutions(model: Pick<ChannelModel, "name" | "capability" | "videoInfo" | "baseUrl" | "billingVideoInfo" | "billingImageInfo">, baseUrl = "") {
    if (model.capability === "image") {
        const imageList = String(model.billingImageInfo?.resolution || "")
            .split(/[·,，/|]/)
            .map((item) => normalizeResolutionKey(item) || String(item || "").trim().toLowerCase())
            .filter(Boolean);
        return imageList.length ? Array.from(new Set(imageList)) : ["1k", "2k", "4k"];
    }
    if (model.capability !== "video") return [];
    const adminList = splitVideoResolutions(model.billingVideoInfo?.resolution);
    if (adminList.length) return adminList;
    const list = splitVideoResolutions(resolveVideoModelInfo(model, baseUrl).resolution);
    return list.length ? list : ["480p", "720p", "1080p", "2k", "4k"];
}

export function capabilitySupportsResolutionPrice(capability: ModelCapability) {
    return capability === "image" || capability === "video";
}
