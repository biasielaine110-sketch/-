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
    cozeMqnuoVideoSpec,
    manxueCatalogVideoSpec,
    scenoraCatalogVideoSpec,
    xingqiaoCatalogVideoSpec,
} from "@/services/api/video";
import { haojiCatalogVideoSpec, shouldUseHaojiVideoAdapter } from "@/services/api/haoji-media";
import { durationForVideoResolution, normalizeVideoDurationResolutionKey, parseVideoDurationSpec, type VideoDurationSpec } from "@/lib/canvas/video-duration-spec";
import { normalizeChannelModelVideoInfo, type ChannelModel, type ChannelModelVideoInfo } from "@/stores/use-config-store";

function normalizeVideoResolutionKey(value: unknown) {
    return normalizeVideoDurationResolutionKey(value);
}

export type { ChannelModelVideoInfo };

export type ResolvedVideoModelInfo = {
    resolution: string;
    duration: string;
    durationByResolution: Record<string, string>;
    ratios: string;
    eta: string;
    note: string;
    /** 至少有一项可展示。 */
    hasDisplay: boolean;
    /** 是否含手填覆盖（用于编辑器提示「已覆盖默认」）。 */
    hasOverride: boolean;
    /** 管理员发布了分辨率/时长规格时，该规格作为节点和请求校验的权威来源。 */
    hasAuthoritativeVideoSpec: boolean;
};

export type { VideoDurationSpec };

function joinResolutions(values: string[] | undefined, fallback = ""): string {
    const list = (values || []).map((item) => String(item || "").trim()).filter(Boolean);
    if (!list.length) return fallback;
    return Array.from(new Set(list)).join("·");
}

export function splitVideoResolutions(raw: unknown): string[] {
    return Array.from(
        new Set(
            String(raw || "")
                .split(/[·,，/|]/)
                .map((item) => normalizeVideoResolutionKey(item) || String(item || "").trim())
                .filter(Boolean),
        ),
    );
}

export { durationForVideoResolution, parseVideoDurationSpec };

export function defaultDurationByResolution(resolution: string, duration: string, existing?: Record<string, string>) {
    const next: Record<string, string> = {};
    for (const item of splitVideoResolutions(resolution)) {
        next[item] = String(existing?.[item] || duration || "").trim();
    }
    return next;
}


export function formatDurationByResolution(info: Pick<ResolvedVideoModelInfo, "resolution" | "duration" | "durationByResolution">) {
    const resolutions = splitVideoResolutions(info.resolution);
    const values = resolutions.map((item) => durationForVideoResolution(info, item)).filter(Boolean);
    if (!values.length) return info.duration;
    const unique = Array.from(new Set(values));
    if (unique.length <= 1) return unique[0] || info.duration;
    return resolutions
        .map((item) => {
            const duration = durationForVideoResolution(info, item);
            return duration ? `${item} ${duration}` : item;
        })
        .join(" · ");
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
export function inferVideoModelInfo(modelName: string, baseUrl = ""): ChannelModelVideoInfo {
    const name = String(modelName || "").trim();
    if (!name) return {};

    // Haoji 的 seedance-2.5 与映流同名但规格不同：按主机认；没主机时只认不会撞名的型号。
    if (shouldUseHaojiVideoAdapter(baseUrl, name)) {
        const haoji = haojiCatalogVideoSpec(name);
        if (haoji) return fromCatalogSpec(haoji);
    }

    // coze.mqnuo.com 的 happywan-prime-720-3.0 / happywan-prime-chao720-2.5（720P · 5–45s · 6 画幅）
    const cozeMqnuo = cozeMqnuoVideoSpec(name);
    if (cozeMqnuo) return fromCatalogSpec(cozeMqnuo);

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
export function resolveVideoModelInfo(model: Pick<ChannelModel, "name" | "capability" | "videoInfo" | "baseUrl"> | string, baseUrl = ""): ResolvedVideoModelInfo {
    const entry = typeof model === "string" ? { name: model, capability: "video" as const, videoInfo: undefined, baseUrl: "" } : model;
    const host = String(baseUrl || entry.baseUrl || "").trim();
    const inferred = entry.capability === "video" || entry.capability == null ? inferVideoModelInfo(entry.name, host) : {};
    const manual = normalizeChannelModelVideoInfo(entry.videoInfo) || {};
    const resolution = manual.resolution || inferred.resolution || "";
    const duration = manual.duration || inferred.duration || "";
    // The editor historically mirrored the overall duration into durationByResolution.
    // When the overall value is later changed, those old mirrored values look like explicit
    // per-resolution overrides and mask the new range. Drop only entries that still equal
    // the inferred catalog default; preserve entries that differ as deliberate overrides.
    const hasManualResolution = Boolean(manual.resolution);
    const hasManualDuration = Boolean(manual.duration || Object.keys(manual.durationByResolution || {}).length);
    const manualDurationByResolution = manual.duration && manual.duration !== inferred.duration
        ? Object.fromEntries(
              Object.entries(manual.durationByResolution || {}).filter(([, value]) => String(value || "").trim() !== inferred.duration),
          )
        : manual.durationByResolution;
    const durationByResolution = defaultDurationByResolution(resolution, duration, manualDurationByResolution || inferred.durationByResolution);
    const ratios = manual.ratios || inferred.ratios || "";
    const eta = manual.eta || "";
    const note = manual.note || "";
    return {
        resolution,
        duration,
        durationByResolution,
        ratios,
        eta,
        note,
        hasDisplay: Boolean(resolution || duration || Object.keys(durationByResolution).length || ratios || eta || note),
        hasOverride: Boolean(manual.resolution || manual.duration || (manual.durationByResolution && Object.keys(manual.durationByResolution).length) || manual.ratios || manual.eta || manual.note),
        hasAuthoritativeVideoSpec: hasManualResolution || hasManualDuration,
    };
}

export function videoDurationSpecForModel(model: Pick<ChannelModel, "name" | "capability" | "videoInfo"> | string, resolution?: string) {
    return parseVideoDurationSpec(durationForVideoResolution(resolveVideoModelInfo(model), resolution));
}

export function clampVideoSecondsByModelInfo(desired: unknown, model: Pick<ChannelModel, "name" | "capability" | "videoInfo"> | string, resolution?: string) {
    const seconds = Math.round(Number(desired) || 0);
    const spec = parseVideoDurationSpec(durationForVideoResolution(resolveVideoModelInfo(model), resolution));
    const fallback = seconds > 0 ? seconds : spec.min || 6;
    if (spec.choices.length) {
        if (spec.choices.includes(fallback)) return fallback;
        return spec.choices.reduce((best, item) => (Math.abs(item - fallback) < Math.abs(best - fallback) ? item : best), spec.choices[0]);
    }
    if (spec.min && spec.max) return Math.max(spec.min, Math.min(spec.max, fallback));
    return Math.max(1, fallback);
}

/** 选择器一行摘要：`720p · 4–45s · 约3–8分钟`（画幅放进 title，避免挤爆）。 */
export function formatVideoModelInfoLine(info: Pick<ResolvedVideoModelInfo, "resolution" | "duration" | "durationByResolution" | "eta">): string {
    return [info.resolution, formatDurationByResolution(info), info.eta].map((item) => String(item || "").trim()).filter(Boolean).join(" · ");
}

/** Tooltip / 详情：分辨率、时长、画幅、生成时间、备注。 */
export function formatVideoModelInfoDetail(info: ResolvedVideoModelInfo): string {
    const parts: string[] = [];
    if (info.resolution) parts.push(info.resolution);
    const durationText = formatDurationByResolution(info);
    if (durationText) parts.push(durationText);
    if (info.ratios) parts.push(info.ratios);
    if (info.eta) parts.push(info.eta);
    if (info.note) parts.push(info.note);
    return parts.join(" · ");
}
