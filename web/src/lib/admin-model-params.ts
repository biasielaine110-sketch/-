import { imageChargeResolution, normalizeResolutionKey, videoChargeResolution } from "@/lib/billing-price";
import { splitVideoResolutions } from "@/lib/canvas/video-model-info";
import { channelModelEntry, type AiConfig, type ChannelModel } from "@/stores/use-config-store";

type AdminVideoConfig = Pick<AiConfig, "channels" | "model" | "videoModel" | "vquality">;
type AdminImageConfig = Pick<AiConfig, "channels" | "model" | "imageModel" | "quality" | "size">;

function resolutionMatchKey(value: unknown) {
    const billed = videoChargeResolution(String(value || ""));
    if (billed) return billed;
    return normalizeResolutionKey(value);
}

export function adminVideoResolutions(config: AdminVideoConfig): string[] {
    const entry = channelModelEntry(config as AiConfig, config.model || config.videoModel || "");
    return splitVideoResolutions(entry?.billingVideoInfo?.resolution);
}

export function preferAdminVideoResolution(config: AdminVideoConfig, fallback: string): string {
    const allowed = adminVideoResolutions(config);
    if (!allowed.length) return fallback;
    const wanted = resolutionMatchKey(config.vquality || fallback);
    return allowed.find((item) => resolutionMatchKey(item) === wanted) || allowed[0];
}

export function submitVideoResolution(config: AdminVideoConfig, catalogResolution: string): string {
    if (!adminVideoResolutions(config).length) return catalogResolution;
    return preferAdminVideoResolution(config, catalogResolution);
}

export function applyAdminVideoParams(config: AiConfig): AiConfig {
    const nextQuality = preferAdminVideoResolution(config, config.vquality || "");
    if (!nextQuality || nextQuality === config.vquality) return config;
    return { ...config, vquality: nextQuality };
}

export function splitImageResolutions(raw: unknown): string[] {
    return Array.from(
        new Set(
            String(raw || "")
                .split(/[·,，/|]/)
                .map((item) => normalizeResolutionKey(item) || String(item || "").trim().toLowerCase())
                .filter(Boolean),
        ),
    );
}

export function adminImageResolutions(config: AdminImageConfig): string[] {
    const entry = channelModelEntry(config as AiConfig, config.model || config.imageModel || "");
    return splitImageResolutions(entry?.billingImageInfo?.resolution);
}

export function imageQualityForResolution(resolution: string): string {
    const key = normalizeResolutionKey(resolution);
    if (key === "1k" || key === "480p") return "low";
    if (key === "4k" || key === "1080p") return "high";
    return "medium";
}

export function preferAdminImageQuality(config: AdminImageConfig, fallback = config.quality): string {
    const allowed = adminImageResolutions(config);
    if (!allowed.length) return fallback;
    const current = imageChargeResolution({ quality: fallback, size: config.size });
    if (allowed.includes(current) && fallback !== "auto") return fallback;
    const matched = allowed.find((item) => item === current);
    return imageQualityForResolution(matched || allowed[0]);
}

export function applyAdminImageParams(config: AiConfig): AiConfig {
    const nextQuality = preferAdminImageQuality(config, config.quality);
    if (!nextQuality || nextQuality === config.quality) return config;
    return { ...config, quality: nextQuality };
}

export function imageQualityChoicesForAdmin(config: AdminImageConfig, choices: Array<{ value: string; label: string }>) {
    const allowed = adminImageResolutions(config);
    if (!allowed.length) return choices;
    const allowedSet = new Set(allowed);
    const matched = choices.filter((item) => item.value !== "auto" && allowedSet.has(imageChargeResolution({ quality: item.value, size: item.value })));
    if (matched.length) return matched;
    return allowed.map((resolution) => ({ value: imageQualityForResolution(resolution), label: resolution }));
}

export function adminImageResolutionDraft(model: ChannelModel | undefined) {
    return String(model?.billingImageInfo?.resolution || "").trim();
}
