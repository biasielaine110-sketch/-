/**
 * 生视频模型规格摘要：选择器展示 + 渠道手填。
 *
 * 手填字段存在 `ChannelModel.videoInfo`；空字段回退到各站静态目录（aicost / aimasker / 灰苗…）。
 * 「生成时间」目录没有权威值，只认手填。
 */
import { aimaskerVideoSpec, isAimaskerModelName } from "@/services/api/aimasker-media";
import { huimiaoVideoSpec, isHuimiaoModelName } from "@/services/api/huimiaovip-media";
import {
    aicostSeedance25VideoSpec,
    manxueCatalogVideoSpec,
    scenoraCatalogVideoSpec,
    xingqiaoCatalogVideoSpec,
} from "@/services/api/video";
import { normalizeChannelModelVideoInfo, type ChannelModel, type ChannelModelVideoInfo } from "@/stores/use-config-store";

export type { ChannelModelVideoInfo };

export type ResolvedVideoModelInfo = {
    resolution: string;
    duration: string;
    ratios: string;
    eta: string;
    note: string;
    /** 至少有一项可展示。 */
    hasDisplay: boolean;
    /** 是否含手填覆盖（用于编辑器提示「已覆盖默认」）。 */
    hasOverride: boolean;
};

function joinResolutions(values: string[] | undefined, fallback = ""): string {
    const list = (values || []).map((item) => String(item || "").trim()).filter(Boolean);
    if (!list.length) return fallback;
    return Array.from(new Set(list)).join("·");
}

function formatDurationRange(min: number, max: number): string {
    if (!Number.isFinite(min) || !Number.isFinite(max) || max < min) return "";
    if (min === max) return `${min}s`;
    return `${min}–${max}s`;
}

function formatRatios(values: string[] | undefined): string {
    const list = (values || [])
        .map((item) => String(item || "").trim())
        .filter((item) => item && item !== "auto" && item !== "adaptive");
    return list.length ? list.join(" · ") : "";
}

function fromCatalogSpec(spec: {
    resolutions?: string[];
    resolution?: string;
    durationMin?: number;
    durationMax?: number;
    ratios?: string[];
}): ChannelModelVideoInfo {
    const resolution = joinResolutions(spec.resolutions, String(spec.resolution || "").trim());
    const duration = formatDurationRange(Number(spec.durationMin), Number(spec.durationMax));
    const ratios = formatRatios(spec.ratios);
    const info: ChannelModelVideoInfo = {};
    if (resolution) info.resolution = resolution;
    if (duration) info.duration = duration;
    if (ratios) info.ratios = ratios;
    return info;
}

/** 从模型名后缀猜分辨率（目录没命中时的软兜底）。 */
function resolutionFromModelName(name: string): string {
    const matched = String(name || "").match(/(?:^|[^0-9])(480|720|768|1080|1440)\s*p(?:[^a-z0-9]|$)/i);
    return matched ? `${matched[1]}p` : "";
}

/**
 * 按模型名查已适配目录，给出默认规格（不含 eta / note）。
 * 顺序：精确目录（返回 null 表示非本族）→ aimasker / 灰苗 id 前缀 → 名字后缀猜分辨率。
 */
export function inferVideoModelInfo(modelName: string): ChannelModelVideoInfo {
    const name = String(modelName || "").trim();
    if (!name) return {};

    const aicost = aicostSeedance25VideoSpec(name);
    if (aicost) return fromCatalogSpec(aicost);

    const xingqiao = xingqiaoCatalogVideoSpec(name);
    if (xingqiao) return fromCatalogSpec(xingqiao);

    const manxue = manxueCatalogVideoSpec(name);
    if (manxue) return fromCatalogSpec(manxue);

    const scenora = scenoraCatalogVideoSpec(name);
    if (scenora) return fromCatalogSpec(scenora);

    if (isAimaskerModelName(name)) return fromCatalogSpec(aimaskerVideoSpec(name));
    if (isHuimiaoModelName(name)) return fromCatalogSpec(huimiaoVideoSpec(name));

    const resolution = resolutionFromModelName(name);
    return resolution ? { resolution } : {};
}

/** 手填优先，空字段吃目录默认。 */
export function resolveVideoModelInfo(model: Pick<ChannelModel, "name" | "capability" | "videoInfo"> | string): ResolvedVideoModelInfo {
    const entry = typeof model === "string" ? { name: model, capability: "video" as const, videoInfo: undefined } : model;
    const inferred = entry.capability === "video" || entry.capability == null ? inferVideoModelInfo(entry.name) : {};
    const manual = normalizeChannelModelVideoInfo(entry.videoInfo) || {};
    const resolution = manual.resolution || inferred.resolution || "";
    const duration = manual.duration || inferred.duration || "";
    const ratios = manual.ratios || inferred.ratios || "";
    const eta = manual.eta || "";
    const note = manual.note || "";
    return {
        resolution,
        duration,
        ratios,
        eta,
        note,
        hasDisplay: Boolean(resolution || duration || ratios || eta || note),
        hasOverride: Boolean(manual.resolution || manual.duration || manual.ratios || manual.eta || manual.note),
    };
}

/** 选择器一行摘要：`720p · 4–45s · 约3–8分钟`（画幅放进 title，避免挤爆）。 */
export function formatVideoModelInfoLine(info: Pick<ResolvedVideoModelInfo, "resolution" | "duration" | "eta">): string {
    return [info.resolution, info.duration, info.eta].map((item) => String(item || "").trim()).filter(Boolean).join(" · ");
}

/** Tooltip / 详情：分辨率、时长、画幅、生成时间、备注。 */
export function formatVideoModelInfoDetail(info: ResolvedVideoModelInfo): string {
    const parts: string[] = [];
    if (info.resolution) parts.push(info.resolution);
    if (info.duration) parts.push(info.duration);
    if (info.ratios) parts.push(info.ratios);
    if (info.eta) parts.push(info.eta);
    if (info.note) parts.push(info.note);
    return parts.join(" · ");
}
