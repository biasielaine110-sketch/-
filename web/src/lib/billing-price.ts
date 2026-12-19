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
    const tokenOutput = parsed.unit === TOKEN_PRICE_UNIT ? parsed.outputAmount || parsed.amount : 0;
    const amounts = [parsed.amount, tokenOutput, ...Object.values(parsed.byResolution)].filter((value) => value > 0);
    if (!amounts.length) return undefined;
    const min = Math.min(...amounts);
    const max = Math.max(...amounts);
    return {
        amount: min,
        unit: parsed.unit,
        currency: "积分",
        ...(max > min ? { amountMax: max } : {}),
        ...(parsed.unit === TOKEN_PRICE_UNIT && parsed.outputAmount > 0 ? { outputAmount: parsed.outputAmount } : {}),
        ...(Object.keys(parsed.byResolution).length ? { byResolution: parsed.byResolution } : {}),
    };
}

export function adminPriceResolutions(model: Pick<ChannelModel, "name" | "capability" | "videoInfo">) {
    if (model.capability === "image") return ["1k", "2k", "4k"];
    if (model.capability !== "video") return [];
    const list = splitVideoResolutions(resolveVideoModelInfo(model).resolution);
    return list.length ? list : ["480p", "720p", "1080p", "2k", "4k"];
}

export function capabilitySupportsResolutionPrice(capability: ModelCapability) {
    return capability === "image" || capability === "video";
}
