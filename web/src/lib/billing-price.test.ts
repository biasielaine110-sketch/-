import { describe, expect, it } from "vitest";

import { billingPriceKey, findBillingPriceEntry, parseBillingPriceKey } from "@/lib/billing-price";

/**
 * 渠道级价格（2026-12-20 用户第 01 条）。
 *
 * 同一个模型名可以挂在多条渠道上（不同线路、不同成本），价格必须能分开设，
 * 否则后写的会覆盖先写的 —— 这就是「同名模型互相覆盖价格」的病根。
 */
describe("渠道级价格查找", () => {
    it("同名模型在不同渠道取到各自的价格", () => {
        const prices = {
            [billingPriceKey("channel-a", "gpt-image-1")]: 10,
            [billingPriceKey("channel-b", "gpt-image-1")]: 30,
        };
        expect(findBillingPriceEntry(prices, "channel-a", "gpt-image-1")).toBe(10);
        expect(findBillingPriceEntry(prices, "channel-b", "gpt-image-1")).toBe(30);
    });

    it("渠道级价格优先于裸模型名的旧价格", () => {
        const prices = {
            "gpt-image-1": 99,
            [billingPriceKey("channel-a", "gpt-image-1")]: 10,
        };
        expect(findBillingPriceEntry(prices, "channel-a", "gpt-image-1")).toBe(10);
        // 没有渠道级价格的渠道回退到旧格式，不会因为升级就查不到价。
        expect(findBillingPriceEntry(prices, "channel-b", "gpt-image-1")).toBe(99);
    });

    it("查不到就返回 undefined，不猜别的渠道的价格", () => {
        const prices = { [billingPriceKey("channel-a", "gpt-image-1")]: 10 };
        expect(findBillingPriceEntry(prices, "channel-b", "gpt-image-1")).toBeUndefined();
        expect(findBillingPriceEntry(prices, "channel-a", "gpt-image-2")).toBeUndefined();
    });

    it("空表与空模型名都安全", () => {
        expect(findBillingPriceEntry(undefined, "channel-a", "gpt-image-1")).toBeUndefined();
        expect(findBillingPriceEntry({}, "channel-a", "")).toBeUndefined();
    });

    it("key 解析：渠道级与裸名都能拆", () => {
        expect(parseBillingPriceKey("channel-a::gpt-image-1")).toEqual({ channelId: "channel-a", modelName: "gpt-image-1" });
        expect(parseBillingPriceKey("gpt-image-1")).toEqual({ channelId: "", modelName: "gpt-image-1" });
        expect(parseBillingPriceKey("")).toEqual({ channelId: "", modelName: "" });
    });

    it("模型名里带 :: 也不会拆错渠道段", () => {
        // 只按第一个 :: 拆：渠道 id 在前，模型名在后，剩下的都归模型名。
        expect(parseBillingPriceKey("channel-a::vendor::model-x")).toEqual({ channelId: "channel-a", modelName: "vendor::model-x" });
    });
});
