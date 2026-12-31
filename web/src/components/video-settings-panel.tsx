import { type FocusEvent, type KeyboardEvent, type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import i18n from "@/i18n";
import { ImageSettingsTheme } from "@/components/image-settings-panel";
import {
    autodlH3DurationMax,
    autodlH3DurationOptions,
    autodlH3ResolutionDisplay,
    autodlH3ResolutionLabel,
    autodlH3ResolutionOptions,
    isAutodlH3ComfyVideoModel,
    normalizeAutodlH3Duration,
    normalizeAutodlH3Resolution,
} from "@/lib/autodl-h3-comfy";
import { type CanvasTheme } from "@/lib/canvas-theme";
import { isZhenzhenMuseVideoModel } from "@/services/api/video";
import { channelModelEntry, modelOptionName, resolveModelRequestConfig, resolveModelScript, type AiConfig } from "@/stores/use-config-store";
import { adaptVideoSecondsToSpec, durationPillsFromRange, reconcileVideoSeconds, typedVideoSecondsAllowed, videoDurationSpecHasBounds, videoSecondsInSpec } from "@/lib/canvas/video-duration-spec";
import { durationForVideoResolution, parseVideoDurationSpec, resolveVideoModelInfo, splitVideoResolutions } from "@/lib/canvas/video-model-info";
import {
    FISHER_LORA_STRENGTH_OPTIONS,
    isMinimaxH3FisherWorkflowId,
    isMinimaxH3HdDynamicWorkflowId,
    isMinimaxH3SingularityWorkflowId,
    isMinimaxH3WenxiLowWorkflowId,
    isMinimaxH3WenxiWorkflowId,
    isMinimaxH3YzjinyuWorkflowId,
    isWorkFisherLightAiAppId,
    isMinimaxH3SingularityLightAiAppId,
    normalizeRunningHubInstanceType,
    type RunningHubInstanceType,
    normalizeFisherLoraStrength,
    normalizeFisherPipelineMode,
    type FisherPipelineMode,
} from "@/lib/runninghub-workflow";
import {
    aicostSeedance25DurationValue,
    aicostSeedance25RatioValue,
    aicostSeedance25ResolutionValue,
    aicostSeedance25SecondOptions,
    aicostSeedance25SecondsMax,
    aicostSeedance25VideoSpec,
    isManxueCatalogVideoModel,
    isManxueVideoHost,
    isXingqiaoCatalogVideoModel,
    isXingqiaoVideoHost,
    manxueCatalogDurationValue,
    manxueCatalogRatioValue,
    manxueCatalogResolutionValue,
    manxueCatalogSecondOptions,
    manxueCatalogSecondsMax,
    manxueCatalogVideoSpec,
    xingqiaoCatalogDurationValue,
    xingqiaoCatalogRatioValue,
    xingqiaoCatalogResolutionValue,
    xingqiaoCatalogSecondOptions,
    xingqiaoCatalogSecondsMax,
    xingqiaoCatalogVideoSpec,
    apipathCatalogDurationValue,
    apipathCatalogRatioValue,
    apipathCatalogResolutionForSeconds,
    apipathCatalogResolutionValue,
    apipathCatalogSecondOptions,
    apipathCatalogSecondsMax,
    apipathCatalogVideoSpec,
    apipathH3DurationValue,
    apipathH3RatioValue,
    apipathH3Resolution,
    apipathH3SecondOptions,
    apipathH3SecondsMax,
    isAicostJsonVideoHost,
    isAicostSeedance25VideoModel,
    isApipathCatalogVideoModel,
    isApipathH3VideoModel,
    isApipathVideoHost,
    isRelayMiniMaxH3Video,
    isScenoraCatalogVideoModel,
    isScenoraVideoHost,
    prefetchAimaskerLiveModels,
    prefetchHuimiaoLiveModels,
    scenoraCatalogDurationValue,
    scenoraCatalogRatioValue,
    scenoraCatalogResolutionValue,
    scenoraCatalogSecondOptions,
    scenoraCatalogSecondsMax,
    scenoraVideoSpec,
} from "@/services/api/video";
import {
    haojiCatalogDurationValue,
    haojiCatalogRatioValue,
    haojiCatalogResolutionValue,
    haojiCatalogSecondOptions,
    haojiCatalogSecondsMax,
    haojiCatalogVideoSpec,
    shouldUseHaojiVideoAdapter,
} from "@/services/api/haoji-media";
import { WORK_FISHER_H3_COMFYUI_RESOLUTIONS, isSeedanceVideoHost, isWorkFisherH3ComfyuiModel, isWorkFisherVideoHost, normalizeWorkFisherH3ComfyuiRatio, normalizeWorkFisherResolution } from "@/services/api/video";
import { JUSUANHUB_VIDEO_RESOLUTION_OPTIONS, isJusuanhubMediaBaseUrl, normalizeJusuanhubVideoQuality } from "@/services/api/jusuanhub-media";
import {
    huimiaoDurationValue,
    huimiaoRatioValue,
    huimiaoResolutionValue,
    huimiaoSecondOptions,
    huimiaoSecondsMax,
    huimiaoVideoSpec,
    isHuimiaovipVideoHost,
} from "@/services/api/huimiaovip-media";
import { hfsyVideoSpec, isHfsyapiHost, isHfsyUpscaleModel, isHfsyVideoCreateModel, snapHfsyDuration, snapHfsyRatio } from "@/services/api/hfsyapi-media";
import {
    aimaskerDurationValue,
    aimaskerRatioValue,
    aimaskerResolutionValue,
    aimaskerSecondOptions,
    aimaskerSecondsMax,
    aimaskerVideoSpec,
    isAimaskerVideoHost,
} from "@/services/api/aimasker-media";
import { isVideoUpscalerModel, resolveUpscaleResolutionForRequest, upscaleResolutionOptionsFor } from "@/lib/canvas/canvas-video-tools";
import { isApimartMuseVideoModel } from "@/services/api/video";
import {
    COMFY_H3_STABLE_SEED,
    COMFY_H3_STABLE_SEED_B,
    isComfyH3MultiReferenceVideoWorkflow,
    isComfyH3ResolutionSelectorVideoWorkflow,
    isComfyH3SelfLiftWorkflow,
    isComfyH3SingularityUpscaleWorkflow,
    isComfyH3TwoPassReferenceWorkflow,
    normalizeComfyH3AudioMode,
    parseComfyApiWorkflow,
    shouldUseNativeComfyUi,
} from "@/lib/comfyui-native";

const resolutionOptions = [
    { value: "720", label: "720p" },
    { value: "480", label: "480p" },
];

/** MiniMax-H3 OpenAI relays (wb2api / miora-minimax-h3…): 768P vs 2K delivery tiers. */
const relayH3ResolutionOptions = [
    { value: "720", label: "720p" },
    { value: "1080", label: "1080p" },
    { value: "2k", label: "2K" },
];

/** U24 / H3-video two-pass: 900p mid tier between 720 and full 1080 (VRAM-friendly). */
const twoPassResolutionOptions = [
    { value: "720", label: "720p" },
    { value: "900", label: "900p" },
    { value: "1080", label: "1080p" },
    { value: "2k", label: "2K" },
];

/** Work-Fisher / 轻量 AI App：单采无放大，高于约 0.8MP 也会被压回，面板只给真实档位。 */
const fisherResolutionOptions = [
    { value: "480", label: "480p" },
    { value: "720", label: "720p ≈0.8MP" },
];

/** RunningHub AI App 机器档位（对应提交体 instanceType）。 */
const rhInstanceOptions: Array<{ value: RunningHubInstanceType; labelKey: string; recommended?: boolean }> = [
    { value: "default", labelKey: "standard", recommended: true },
    { value: "plus", labelKey: "plus" },
    { value: "ultra", labelKey: "ultra" },
];

/** U35 官流: lift author 1MP up to ~1080-tier delivery; 900p mid tier for VRAM. */
const u35ResolutionOptions = [
    { value: "720", label: "720p" },
    { value: "900", label: "900p" },
    { value: "1080", label: "1080p" },
    { value: "2k", label: "2K" },
];

/** U06 multi-ref: author long-edge tier (WJILatentPreset 1376); 900p mid tier for VRAM. */
const u06ResolutionOptions = [
    { value: "720", label: "720p" },
    { value: "900", label: "900p" },
    { value: "1376", label: "1376" },
    { value: "480", label: "480p" },
];

const sizeOptions = [
    { value: "16:9", labelKey: "landscape", width: 1280, height: 720 },
    { value: "9:16", labelKey: "portrait", width: 720, height: 1280 },
    { value: "1:1", labelKey: "square", width: 1024, height: 1024 },
    { value: "21:9", labelKey: "widescreen", width: 1792, height: 768 },
    { value: "3:4", labelKey: "tall", width: 768, height: 1024 },
    { value: "auto", labelKey: "auto", width: 0, height: 0 },
];

/** work-fisher H3 ComfyUI 系只收横 / 竖两档：摆出 1:1、4:3 这些只会被价格预览 400 掉。 */
const fisherComfySizeOptions = [
    { value: "16:9", labelKey: "landscape", width: 1280, height: 720 },
    { value: "9:16", labelKey: "portrait", width: 720, height: 1280 },
];

/** U37 SelfLift: landscape/portrait first so orientation is one click. */
const selfLiftSizeOptions = [
    { value: "16:9", labelKey: "landscape", width: 1280, height: 720 },
    { value: "9:16", labelKey: "portrait", width: 720, height: 1280 },
    { value: "1:1", labelKey: "square", width: 1024, height: 1024 },
    { value: "auto", labelKey: "auto", width: 0, height: 0 },
];

type NativeVideoFamily = "twoPass" | "u35" | "u06" | "selfLift" | "other";

function detectNativeVideoFamily(config: AiConfig): NativeVideoFamily {
    const model = config.model || config.videoModel || "";
    const script = resolveModelScript(config, model);
    const workflow = parseComfyApiWorkflow(script);
    if (workflow) {
        if (isComfyH3SelfLiftWorkflow(workflow)) return "selfLift";
        // U30 Singularity shares draft×upscale math with DualClock two-pass — offer 1080/2K.
        if (isComfyH3SingularityUpscaleWorkflow(workflow) || isComfyH3TwoPassReferenceWorkflow(workflow)) return "twoPass";
        if (isComfyH3ResolutionSelectorVideoWorkflow(workflow)) return "u35";
        if (isComfyH3MultiReferenceVideoWorkflow(workflow)) return "u06";
    }
    const name = String(model)
        .split("::")
        .pop()
        ?.trim()
        .toLowerCase() || "";
    if (/u32|1080p.?高动态不糊|bunny-selflift|u37|selflift|无缝无色差/.test(name)) return "selfLift";
    // U17 shares Singularity draft×upscale math with U30 (LatentUpscaler3D).
    if (/u17|去油腻|修音频-全能|latent放大模型双采加速|u30|singularity|超双采放大/.test(name)) return "twoPass";
    if (/u35|官流|神棍/.test(name)) return "u35";
    if (/u24|v927|文武|h3-video|h3_video|双采参考/.test(name)) return "twoPass";
    // U01 基础版 shares the U06 WJILatentPreset multi-ref UI (long-edge pills); match before the
    // broader `多图参考` pattern so the family is explicit.
    if (/u01(?:[-_]|$)|多图参考生视频基础|u06|多图参考/.test(name)) return "u06";
    return "other";
}

function resolutionOptionsForFamily(family: NativeVideoFamily) {
    if (family === "twoPass") return twoPassResolutionOptions;
    if (family === "u35") return u35ResolutionOptions;
    if (family === "u06") return u06ResolutionOptions;
    if (family === "selfLift") return twoPassResolutionOptions;
    return resolutionOptions;
}

function sizeOptionsForFamily(family: NativeVideoFamily) {
    if (family === "selfLift") return selfLiftSizeOptions;
    return sizeOptions;
}

/** Seed controls are for U30 Singularity + U35 only (not U24 DualClock / U06). */
function supportsVideoSeedControls(config: AiConfig, family: NativeVideoFamily) {
    if (family === "u35") return true;
    if (family !== "twoPass") return false;
    const model = config.model || config.videoModel || "";
    const script = resolveModelScript(config, model);
    const workflow = parseComfyApiWorkflow(script);
    if (workflow && isComfyH3SingularityUpscaleWorkflow(workflow)) return true;
    const name = String(model)
        .split("::")
        .pop()
        ?.trim()
        .toLowerCase() || "";
    return /u17|去油腻|修音频-全能|latent放大模型双采加速|u30|singularity|超双采放大/.test(name);
}

/** DualClock H3-video / u24_v927: canvas audio → reference_only or lock_source. */
function supportsDualClockAudioControls(config: AiConfig, family: NativeVideoFamily) {
    if (family !== "twoPass") return false;
    const model = config.model || config.videoModel || "";
    const script = resolveModelScript(config, model);
    const workflow = parseComfyApiWorkflow(script);
    if (workflow) {
        if (isComfyH3SingularityUpscaleWorkflow(workflow)) return false;
        if (isComfyH3TwoPassReferenceWorkflow(workflow)) return true;
    }
    const name = String(model)
        .split("::")
        .pop()
        ?.trim()
        .toLowerCase() || "";
    if (/u17|去油腻|修音频-全能|latent放大模型双采加速|u30|singularity|超双采放大/.test(name)) return false;
    return /u24|v927|文武|h3-video|h3_video|双采参考/.test(name);
}

/** U30 / U35 / U06: informational tip for ref_audios timbre injection. */
function supportsTimbreAudioHint(config: AiConfig, family: NativeVideoFamily) {
    if (family === "u35" || family === "u06") return true;
    if (family !== "twoPass") return false;
    return supportsVideoSeedControls(config, family);
}

/**
 * 默认时长档位（秒）。
 *
 * 2026-11-14 用户要求：「16 秒换成 15 秒，添加 20 秒选项和 30 秒选项」——
 * 16 这个值几乎没有任何通道认（聚算 Hub 只收 5–15 整数、Fisher 上限 12、Wenxi 上限 15），
 * 点它基本等于「提交了但被静默收掉」；15 是这些族里唯一普适的高档位。
 */
const secondOptions = [6, 10, 12, 15, 20, 30];
/** Work-Fisher single-pass multi-ref: keep duration near Export bake (10s) to avoid RH VRAM OOM. */
const fisherSecondOptions = [6, 8, 10, 12];
/** 【MINIMAX-H3】八月最强文戏：图里写死 `official_2_to_15s`，两端都夹住。 */
const wenxiSecondOptions = [6, 8, 10, 12, 15];
/** Singularity 轻量 AI App：时长上限 30s。 */
const singularitySecondOptions = [6, 10, 15, 20, 30];

const stepOptions = [20, 25, 30, 40, 50];

// High-quality sampler names (subset of KSamplerSelect.sampler_name options).
const samplerNameOptions = ["dpmpp_2m", "euler", "res_multistep", "dpmpp_2m_sde", "uni_pc", "ddim"];

// Scheduler options (subset of BasicScheduler.scheduler options).
const schedulerOptions = ["karras", "simple", "sgm_uniform", "normal"];

export const videoResolutionOptions = resolutionOptions.map((item) => ({ value: item.value, label: item.label }));
export const videoSizeOptions = sizeOptions.map((item) => ({ value: item.value, get label() { return i18n.t(`settingsPanels.video.sizes.${item.labelKey}`); } }));

/**
 * 一个视频配置「属于哪一族」—— 族决定可选的分辨率 / 比例档位。
 *
 * 🔴 抽成纯函数是为了**单一来源**：节点自己的设置面板和右键「批量设置视频参数」必须给出同一套档位，
 * 否则会出现在面板里选得到、批量里选不到（或反过来把某族不支持的档位写进节点）。
 */
export type VideoSettingFlags = {
    h3Comfy: boolean;
    jusuanhubH3: boolean;
    relayH3: boolean;
    /** 通联平台（*.apipath.top）本次适配的三个 MiniMax-H3：ratio/duration 白名单口径。 */
    apipathH3: boolean;
    /** 通联目录视频（Seedance 2.5-全分辨率 / Magi-2-九尾狐 / Muse-Video-720-60S / Seedance2.0-fast-火影 等）。 */
    apipathCatalog: boolean;
    /** 映流 scenora.ink（wan3-a-720p / magi-2.0-1080p）：报价 → generations → 鉴权下载。 */
    scenoraCatalog: boolean;
    /** 灰苗 www.huimiaovip.com（hm-wan3.0-deal-480-n / hm-video-wan3-pro-deal-d 等 28 款）。 */
    huimiaoCatalog: boolean;
    /** AiMasker vip.aimasker.com（wan / sd2.5-flash / sd2.0-fast / magi2 / kling4 / minimax-h3-id 等）。 */
    aimaskerCatalog: boolean;
    /** hfsyapi（www.hfsyapi.cn）`sd-*` 族：/v1/video/create，4–30s、5 种画幅、分辨率由型号锁死。 */
    hfsyCatalog: boolean;
    /** aicost.me Seedance2.5（seedance2.5-af-720p / seedance2.5-mm-720p）：JSON /v1/videos + 多模态参考。 */
    aicostSeedance25: boolean;
    /** 星桥目录视频（KL-magi-2-1080p-2 / seedance2.0-fast-oy-720p / seedance2.5-ip-720p）。 */
    xingqiaoCatalog: boolean;
    /** 满血 manxueapi.com 目录（1ren-dance-2.5-2）：duration/ratio/mode + HTTPS 参考。 */
    manxueCatalog: boolean;
    /** Haoji haoji.io 目录（happywan / happywan-seconds / seedance-2.5 / pixverse-v7 / muse2）。 */
    haojiCatalog: boolean;
    singularityRh: boolean;
    singularityLightRh: boolean;
    hdDynamicRh: boolean;
    fisherRh: boolean;
    fisherLightRh: boolean;
    /** work-fisher 上的 MiniMax H3 ComfyUI 系（`minimax-h3-comfyui-max`）：16:9/9:16 + 七档分辨率。 */
    fisherComfyH3: boolean;
    yzjinyuRh: boolean;
    wenxiRh: boolean;
    wenxiLoraRh: boolean;
    nativeComfy: boolean;
    nativeFamily: NativeVideoFamily;
};

export function resolveVideoSettingFlags(config: AiConfig): VideoSettingFlags {
    const model = config.model || config.videoModel || "";
    const requestConfig = resolveModelRequestConfig(config, model);
    const h3Comfy = isAutodlH3ComfyVideoModel(model, requestConfig.baseUrl);
    /**
     * 聚算 Hub（`*.jusuanhub.com`）：`minimax-h3` 名字也命中 relay H3 的正则，
     * 但它只有 **544p / 768p** 两档、并且是异步 job 契约（`/media/generations`）。
     * 所以它必须比 relayH3 先认出来 —— 否则面板会摆出 720/1080/2K 三个值，
     * 而这三个值在提交时全被收成 768p（用户点 1080p 拿到的还是 768p）。
     */
    const jusuanhubH3 = !h3Comfy && isJusuanhubMediaBaseUrl(requestConfig.baseUrl);
    /**
     * 通联平台（*.apipath.top）的三个 MiniMax-H3（武庚纪 2K / 15S / 30S）：平台异步任务契约，
     * 时长 / 画幅是各模型自己的白名单，不认 relay H3 那套 WxH 尺寸表，必须先认出来。
     */
    const apipathH3 = !h3Comfy && !jusuanhubH3 && isApipathVideoHost(requestConfig.baseUrl) && isApipathH3VideoModel(model);
    /** 通联目录视频：与 H3 同契约，但模型白名单独立（全分辨率 / 九尾狐 / Muse / 火影 等）。 */
    const apipathCatalog =
        !h3Comfy && !jusuanhubH3 && !apipathH3 && isApipathVideoHost(requestConfig.baseUrl) && isApipathCatalogVideoModel(model);
    /**
     * 映流目录视频（scenora.ink）：独立 quote → generations 契约，必须先认出来。
     * 🔴 目录是 `GET /v1/models` 实时给的（seedance / magi / wan3 几十款），不能再靠静态白名单；
     * 这里只按 host 认，配置了模型级脚本时让位给脚本（与 video.ts 路由同一口径）。
     */
    const scenoraCatalog =
        !h3Comfy &&
        !jusuanhubH3 &&
        !apipathH3 &&
        !apipathCatalog &&
        isScenoraVideoHost(requestConfig.baseUrl) &&
        !resolveModelScript(config, model);
    const huimiaoCatalog =
        !h3Comfy &&
        !jusuanhubH3 &&
        !apipathH3 &&
        !apipathCatalog &&
        !scenoraCatalog &&
        isHuimiaovipVideoHost(requestConfig.baseUrl || "") &&
        !resolveModelScript(config, model);
    /**
     * AiMasker（vip.aimasker.com）：目录 `GET /v1/models?intake=open` 给全量规格
     * （durations / resolutions / ratios / 素材上限），提交走 `POST /v1/videos` +
     * `metadata.references[assetId]`。站上只有视频模型，按 host 全量认。
     */
    const aimaskerCatalog =
        !h3Comfy &&
        !jusuanhubH3 &&
        !apipathH3 &&
        !apipathCatalog &&
        !scenoraCatalog &&
        !huimiaoCatalog &&
        isAimaskerVideoHost(requestConfig.baseUrl || "") &&
        !resolveModelScript(config, model);
    /**
     * hfsyapi（www.hfsyapi.cn）`sd-*` 族：走自建 `/v1/video/create`，
     * 时长 4–30 整数、画幅 5 选 1、分辨率由型号名锁死。`video-upscale` 走超分面板，这里排除。
     */
    const hfsyCatalog =
        !h3Comfy &&
        !jusuanhubH3 &&
        !apipathH3 &&
        !apipathCatalog &&
        !scenoraCatalog &&
        !huimiaoCatalog &&
        !aimaskerCatalog &&
        isHfsyapiHost(requestConfig.baseUrl || "") &&
        isHfsyVideoCreateModel(model) &&
        !isHfsyUpscaleModel(model) &&
        !resolveModelScript(config, model);
    /** aicost.me Seedance2.5：时长 / 画幅 / 分辨率按型号白名单，别落到通用 4–15。 */
    const aicostSeedance25 =
        !h3Comfy &&
        !jusuanhubH3 &&
        !apipathH3 &&
        !apipathCatalog &&
        !scenoraCatalog &&
        !huimiaoCatalog &&
        !hfsyCatalog &&
        isAicostJsonVideoHost(requestConfig.baseUrl) &&
        isAicostSeedance25VideoModel(model);
    /** 星桥目录：KL-magi / seedance2.0-oy / seedance2.5-ip，时长与参考上限按型号白名单。 */
    const xingqiaoCatalog =
        !h3Comfy &&
        !jusuanhubH3 &&
        !apipathH3 &&
        !apipathCatalog &&
        !scenoraCatalog &&
        !huimiaoCatalog &&
        !hfsyCatalog &&
        !aicostSeedance25 &&
        isXingqiaoVideoHost(requestConfig.baseUrl || "") &&
        isXingqiaoCatalogVideoModel(model);
    /** 满血目录：duration/ratio/mode，分辨率含 4K，别落到通用 4–15。 */
    const manxueCatalog =
        !h3Comfy &&
        !jusuanhubH3 &&
        !apipathH3 &&
        !apipathCatalog &&
        !scenoraCatalog &&
        !huimiaoCatalog &&
        !hfsyCatalog &&
        !aicostSeedance25 &&
        !xingqiaoCatalog &&
        isManxueVideoHost(requestConfig.baseUrl || "") &&
        isManxueCatalogVideoModel(model);
    /** Haoji：时长 / 画幅 / 清晰度按目录白名单，别落到通用 4–15 或映流 seedance-2.5。 */
    const haojiCatalog =
        !h3Comfy &&
        !jusuanhubH3 &&
        !apipathH3 &&
        !apipathCatalog &&
        !scenoraCatalog &&
        !huimiaoCatalog &&
        !hfsyCatalog &&
        !aicostSeedance25 &&
        !xingqiaoCatalog &&
        !manxueCatalog &&
        shouldUseHaojiVideoAdapter(requestConfig.baseUrl || "", model) &&
        !resolveModelScript(config, model);
    const relayH3 =
        !h3Comfy &&
        !jusuanhubH3 &&
        !apipathH3 &&
        !apipathCatalog &&
        !scenoraCatalog &&
        !huimiaoCatalog &&
        !aimaskerCatalog &&
        !hfsyCatalog &&
        !aicostSeedance25 &&
        !xingqiaoCatalog &&
        !manxueCatalog &&
        !haojiCatalog &&
        isRelayMiniMaxH3Video(requestConfig, model);
    const singularityRh = !h3Comfy && isMinimaxH3SingularityWorkflowId(model);
    /** Singularity 形轻量 AI App（211575… MiniMax H3生成视频）。 */
    const singularityLightRh = !h3Comfy && isMinimaxH3SingularityLightAiAppId(model);
    const hdDynamicRh = !h3Comfy && isMinimaxH3HdDynamicWorkflowId(model);
    const fisherRh = !h3Comfy && isMinimaxH3FisherWorkflowId(model);
    /** Work-Fisher 轻量 AI App（211550…）：只露风格 LoRA，不露 Fisher 模式/风格字段全套。 */
    const fisherLightRh = !h3Comfy && isWorkFisherLightAiAppId(model);
    /**
     * MiniMax H3 ComfyUI 系（`minimax-h3-comfyui-max` 等）挂在 work-fisher / seedance.nz 上：
     * 上游只收 16:9 / 9:16 + 七档分辨率（480p / 608p / 768p / 896p / 1088p / 1280p / 1440p），
     * 且是**价格预览阶段**就校验，面板摆 720p 或 1:1 会直接 400。必须单独认出来，别落到通用档位。
     */
    const fisherComfyH3 =
        !h3Comfy && (isWorkFisherVideoHost(requestConfig.baseUrl || "") || isSeedanceVideoHost(requestConfig.baseUrl || "")) && isWorkFisherH3ComfyuiModel(model);
    const yzjinyuRh = !h3Comfy && isMinimaxH3YzjinyuWorkflowId(model);
    const wenxiRh = !h3Comfy && isMinimaxH3WenxiWorkflowId(model);
    /** 只有低配图挂着 `MysticXXX_MMH3-V1`，风格 LoRA 档位只对它显示。 */
    const wenxiLoraRh = !h3Comfy && isMinimaxH3WenxiLowWorkflowId(model);
    const nativeComfy = shouldUseNativeComfyUi(requestConfig.baseUrl, model, resolveModelScript(config, model));
    const nativeFamily: NativeVideoFamily = nativeComfy && !h3Comfy ? detectNativeVideoFamily(config) : "other";
    return { h3Comfy, jusuanhubH3, relayH3, apipathH3, apipathCatalog, scenoraCatalog, huimiaoCatalog, aimaskerCatalog, hfsyCatalog, aicostSeedance25, xingqiaoCatalog, manxueCatalog, haojiCatalog, singularityRh, singularityLightRh, hdDynamicRh, fisherRh, fisherLightRh, fisherComfyH3, yzjinyuRh, wenxiRh, wenxiLoraRh, nativeComfy, nativeFamily };
}

/** 某一族的可选清晰度档位（AutoDL H3 单列，它的值是 workflow 自己的枚举）。 */
export function resolutionChoicesForFlags(flags: VideoSettingFlags, model = ""): Array<{ value: string; label: string }> {
    if (flags.h3Comfy) return autodlH3ResolutionOptions(model).map((value) => ({ value, label: autodlH3ResolutionDisplay(value) }));
    if (flags.nativeComfy) return resolutionOptionsForFamily(flags.nativeFamily);
    if (flags.jusuanhubH3) return JUSUANHUB_VIDEO_RESOLUTION_OPTIONS.map((item) => ({ value: item.value, label: item.label }));
    // 通联 apipath H3：分辨率由模型写死（武庚纪固定 2K；15S / 30S 不收 resolution）——
    // 面板只露实际会提交的那一档，别让用户点一个会被忽略的值。
    if (flags.apipathH3) return [{ value: apipathH3Resolution(model), label: apipathH3Resolution(model) === "2k" ? "2K" : "720p" }];
    // 通联目录视频：按模型白名单；冲锋号不发 resolution → 空数组（面板隐藏清晰度组）。
    if (flags.apipathCatalog) {
        const resolutions = apipathCatalogVideoSpec(model)?.resolutions;
        if (!resolutions?.length) return [];
        return resolutions.map((value) => ({
            value,
            label: /^4k$/i.test(value) ? "4K" : /^1080p$/i.test(value) ? "1080p" : /^720p$/i.test(value) ? "720p" : /^480p$/i.test(value) ? "480p" : value,
        }));
    }
    // 映流：多数分档 SKU 分辨率写死在模型名；`seedance-2.5-max` 等可多档（720p / 1080p）。
    if (flags.scenoraCatalog) {
        const spec = scenoraVideoSpec(model);
        const list = spec.resolutions?.length ? spec.resolutions : [spec.resolution];
        return list.map((value) => ({
            value,
            label: /^1080p$/i.test(value) ? "1080p" : /^720p$/i.test(value) ? "720p" : /^480p$/i.test(value) ? "480p" : value,
        }));
    }
    // 灰苗：分辨率按模型目录（480p / 720p / 1080p / 768p / 2k），面板只露实际提交档。
    if (flags.huimiaoCatalog) {
        const resolutions = huimiaoVideoSpec(model).resolutions;
        const list = resolutions.length ? resolutions : [huimiaoVideoSpec(model).resolution];
        return list.map((value) => ({ value, label: /^4k$/i.test(value) ? "4K" : /^2k$/i.test(value) ? "2K" : value }));
    }
    // AiMasker：分辨率按 `GET /v1/models?intake=open` 的 capabilities.resolutions
    //（含 480p / 720p / 768p / 1080p / 1440p 等模型白名单档）。
    if (flags.aimaskerCatalog) {
        const spec = aimaskerVideoSpec(model);
        const list = spec.resolutions.length ? spec.resolutions : [spec.resolution];
        return list.map((value) => ({
            value,
            label: /^4k$/i.test(value)
                ? "4K"
                : /^2k$/i.test(value)
                  ? "2K"
                  : /^1440p$/i.test(value)
                    ? "1440p"
                    : /^1080p$/i.test(value)
                      ? "1080p"
                      : /^768p$/i.test(value)
                        ? "768p"
                        : /^720p$/i.test(value)
                          ? "720p"
                          : /^480p$/i.test(value)
                            ? "480p"
                            : value,
        }));
    }
    // hfsyapi `sd-*`：型号名带档位就锁死（sd-2.5-flash-720-fixed → 720p），面板别让用户误以为能换。
    if (flags.hfsyCatalog) {
        const spec = hfsyVideoSpec(model);
        return spec.resolutions.map((value) => ({ value, label: /^4k$/i.test(value) ? "4K" : /^2k$/i.test(value) ? "2K" : value }));
    }
    // aicost Seedance2.5：AF/MM 固定 720p，面板只露会提交的那一档。
    if (flags.aicostSeedance25) {
        const resolutions = aicostSeedance25VideoSpec(model)?.resolutions || ["720p"];
        return resolutions.map((value) => ({
            value,
            label: /^1080p$/i.test(value) ? "1080p" : /^720p$/i.test(value) ? "720p" : /^480p$/i.test(value) ? "480p" : value,
        }));
    }
    // 星桥目录：分辨率写死在型号名（720p / 1080p）。
    if (flags.xingqiaoCatalog) {
        const resolutions = xingqiaoCatalogVideoSpec(model)?.resolutions || ["720p"];
        return resolutions.map((value) => ({
            value,
            label: /^1080p$/i.test(value) ? "1080p" : /^720p$/i.test(value) ? "720p" : /^480p$/i.test(value) ? "480p" : value,
        }));
    }
    // 满血目录：480p / 720p / 1080p / 4K。
    if (flags.manxueCatalog) {
        const resolutions = manxueCatalogVideoSpec(model)?.resolutions || ["480p"];
        return resolutions.map((value) => ({
            value,
            label: /^4k$/i.test(value) ? "4K" : /^1080p$/i.test(value) ? "1080p" : /^720p$/i.test(value) ? "720p" : /^480p$/i.test(value) ? "480p" : value,
        }));
    }
    // Haoji：480p / 720p / 1080p（pixverse-v7 本次不开放文档里的 2K）。
    if (flags.haojiCatalog) {
        const resolutions = haojiCatalogVideoSpec(model)?.resolutions || ["720p"];
        return resolutions.map((value) => ({
            value,
            label: /^1080p$/i.test(value) ? "1080p" : /^720p$/i.test(value) ? "720p" : /^480p$/i.test(value) ? "480p" : value,
        }));
    }
    // H3 ComfyUI 系：值就是提交字符串（带 p），面板 / 提交 / 摘要共用这一套。
    if (flags.fisherComfyH3) return WORK_FISHER_H3_COMFYUI_RESOLUTIONS.map((value) => ({ value, label: value }));
    if (flags.fisherRh || flags.fisherLightRh) return fisherResolutionOptions;
    if (flags.singularityRh || flags.singularityLightRh || flags.hdDynamicRh || flags.yzjinyuRh || flags.wenxiRh) return twoPassResolutionOptions;
    if (flags.relayH3) return relayH3ResolutionOptions;
    return resolutionOptions;
}

/** 比例档位（带宽高，面板用它画那个小比例图示）。 */
export type VideoSizeChoice = { value: string; labelKey: string; width: number; height: number };

/** 某一族的画面比例档位。 */
/** 通联 apipath H3 的画幅白名单：武庚纪 9:16 / 16:9 / 1:1；15S / 30S 只有 16:9。 */
const apipathH3SizeOptionsFull = [
    { value: "16:9", labelKey: "landscape", width: 1280, height: 720 },
    { value: "9:16", labelKey: "portrait", width: 720, height: 1280 },
    { value: "1:1", labelKey: "square", width: 1024, height: 1024 },
];

const APIPATH_CATALOG_SIZE_META: Record<string, { labelKey: string; width: number; height: number }> = {
    "16:9": { labelKey: "landscape", width: 1280, height: 720 },
    "9:16": { labelKey: "portrait", width: 720, height: 1280 },
    "1:1": { labelKey: "square", width: 1024, height: 1024 },
    "21:9": { labelKey: "widescreen", width: 1792, height: 768 },
    "4:3": { labelKey: "landscape", width: 1024, height: 768 },
    "3:4": { labelKey: "tall", width: 768, height: 1024 },
    adaptive: { labelKey: "auto", width: 0, height: 0 },
    // Seedance 2.5-全分辨率等收 `auto`（不是 adaptive）。
    auto: { labelKey: "auto", width: 0, height: 0 },
};

export function sizeChoicesForFlags(flags: VideoSettingFlags, model = "", resolution = ""): VideoSizeChoice[] {
    if (flags.fisherComfyH3) return fisherComfySizeOptions;
    // 通联 apipath H3：摆出白名单外的档位只会被参数校验 400（素材被静默丢弃还照常扣费）。
    if (flags.apipathH3) return /武庚纪/i.test(model) ? apipathH3SizeOptionsFull : [apipathH3SizeOptionsFull[0]];
    // 通联目录视频：蓝精灵不发 ratio → 空数组（面板隐藏画幅组）。
    if (flags.apipathCatalog) {
        const spec = apipathCatalogVideoSpec(model);
        const ratios = spec?.ratios;
        if (!ratios?.length) return [];
        // 全分辨率这类「auto 仅限某分辨率」的模型：非 720p 时不摆 auto，
        // 否则用户点了 auto 实际会被收敛成 16:9，看着像没生效。
        const autoOnlyOn = spec?.autoRatioResolutions;
        const current = String(resolution || "").trim().toLowerCase();
        const list = autoOnlyOn?.length && current && !autoOnlyOn.includes(current)
            ? ratios.filter((value) => !["auto", "adaptive"].includes(value))
            : ratios;
        return list.map((value) => {
            const meta = APIPATH_CATALOG_SIZE_META[value] || { labelKey: "landscape", width: 1280, height: 720 };
            return { value, labelKey: meta.labelKey, width: meta.width, height: meta.height };
        });
    }
    if (flags.scenoraCatalog) {
        // 🔴 用 `scenoraVideoSpec()`（静态表命中 → 名字推导兜底，永不返回 null），
        // 不要用 `scenoraCatalogVideoSpec()?.ratios || []` —— 后者只认静态表，
        // 目录里新上、静态表没登记的模型（wan3-b-720p / seedance-2.5-flash-a-720p）
        // 会拿到空数组 → 画幅整组被隐藏（2026-12-07 用户报 wan3-b-720p 没有画幅档）。
        // 真正提交前 `createScenoraVideoTask()` 还会用 `GET /v1/models` 实时校正一次。
        const ratios = scenoraVideoSpec(model).ratios || [];
        return ratios.map((value) => {
            const meta = APIPATH_CATALOG_SIZE_META[value] || { labelKey: "landscape", width: 1280, height: 720 };
            return { value, labelKey: meta.labelKey, width: meta.width, height: meta.height };
        });
    }
    if (flags.aicostSeedance25) {
        const ratios = aicostSeedance25VideoSpec(model)?.ratios || [];
        return ratios.map((value) => {
            const meta = APIPATH_CATALOG_SIZE_META[value] || { labelKey: "landscape", width: 1280, height: 720 };
            return { value, labelKey: meta.labelKey, width: meta.width, height: meta.height };
        });
    }
    // 灰苗：画幅按模型 supported_ratios（16:9 / 9:16 / 4:3 / 3:4 / 1:1）。
    if (flags.huimiaoCatalog) {
        const ratios = huimiaoVideoSpec(model).ratios || [];
        return ratios.map((value) => {
            const meta = APIPATH_CATALOG_SIZE_META[value] || { labelKey: "landscape", width: 1280, height: 720 };
            return { value, labelKey: meta.labelKey, width: meta.width, height: meta.height };
        });
    }
    // AiMasker：画幅按 capabilities.ratios（目录没预取到时用静态兜底的那一组）。
    if (flags.aimaskerCatalog) {
        const ratios = aimaskerVideoSpec(model).ratios || [];
        return ratios.map((value) => {
            const meta = APIPATH_CATALOG_SIZE_META[value] || { labelKey: "landscape", width: 1280, height: 720 };
            return { value, labelKey: meta.labelKey, width: meta.width, height: meta.height };
        });
    }
    // hfsyapi `sd-*`：文档给 5 个比值（16:9 / 9:16 / 4:3 / 3:4 / 1:1）。
    if (flags.hfsyCatalog) {
        return (hfsyVideoSpec(model).ratios || []).map((value) => {
            const meta = APIPATH_CATALOG_SIZE_META[value] || { labelKey: "landscape", width: 1280, height: 720 };
            return { value, labelKey: meta.labelKey, width: meta.width, height: meta.height };
        });
    }
    if (flags.xingqiaoCatalog) {
        const ratios = xingqiaoCatalogVideoSpec(model)?.ratios || [];
        return ratios.map((value) => {
            const meta = APIPATH_CATALOG_SIZE_META[value] || { labelKey: "landscape", width: 1280, height: 720 };
            return { value, labelKey: meta.labelKey, width: meta.width, height: meta.height };
        });
    }
    if (flags.haojiCatalog) {
        const ratios = haojiCatalogVideoSpec(model)?.ratios || [];
        return ratios.map((value) => {
            const meta = APIPATH_CATALOG_SIZE_META[value] || { labelKey: "landscape", width: 1280, height: 720 };
            return { value, labelKey: meta.labelKey, width: meta.width, height: meta.height };
        });
    }
    if (flags.manxueCatalog) {
        const ratios = manxueCatalogVideoSpec(model)?.ratios || [];
        return ratios.map((value) => {
            const meta = APIPATH_CATALOG_SIZE_META[value] || { labelKey: "landscape", width: 1280, height: 720 };
            return { value, labelKey: meta.labelKey, width: meta.width, height: meta.height };
        });
    }
    if (flags.nativeComfy && !flags.h3Comfy) return sizeOptionsForFamily(flags.nativeFamily);
    return sizeOptions;
}

function videoInfoForConfig(config: AiConfig) {
    const value = config.model || config.videoModel || "";
    const entry = channelModelEntry(config, value);
    const displayInfo = resolveVideoModelInfo(entry || modelOptionName(value), resolveModelRequestConfig(config, value).baseUrl || "");
    const billingInfo = entry?.billingVideoInfo;
    const billingResolution = String(billingInfo?.resolution || "").trim();
    const duration = String(billingInfo?.duration || "").trim();
    const durationByResolution = billingInfo?.durationByResolution || {};
    const hasBillingDuration = Boolean(duration || Object.keys(durationByResolution).length);
    return {
        ...displayInfo,
        resolution: billingResolution || displayInfo.resolution,
        duration: hasBillingDuration ? duration : "",
        durationByResolution: hasBillingDuration ? durationByResolution : {},
        hasAuthoritativeVideoSpec: Boolean(billingResolution || hasBillingDuration),
        billingResolutionConfigured: Boolean(billingResolution),
        billingDurationConfigured: hasBillingDuration,
    };
}

function resolutionKey(value: string) {
    const raw = String(value || "")
        .trim()
        .toLowerCase()
        .replace(/\s+/g, "");
    const numbered = raw.match(/^(\d{3,4})p?/);
    if (numbered) return `${numbered[1]}p`;
    if (raw === "1k" || raw === "2k" || raw === "3k" || raw === "4k") return raw;
    return raw;
}

function constrainResolutionChoices(config: AiConfig, choices: Array<{ value: string; label: string }>) {
    const info = videoInfoForConfig(config);
    const allowed = splitVideoResolutions(info.resolution);
    if (info.billingResolutionConfigured && allowed.length) {
        return allowed.map((value) => {
            const match = choices.find((item) => resolutionKey(item.value) === resolutionKey(value) || resolutionKey(item.label) === resolutionKey(value));
            return match || { value, label: value };
        });
    }
    if (info.hasAuthoritativeVideoSpec && allowed.length) {
        return allowed.map((value) => {
            const match = choices.find((item) => resolutionKey(item.value) === resolutionKey(value) || resolutionKey(item.label) === resolutionKey(value));
            return match || { value, label: value };
        });
    }
    if (!allowed.length || !choices.length) return choices;
    const allowedSet = new Set(allowed.map((item) => resolutionKey(item)));
    const matched = choices.filter((item) => allowedSet.has(resolutionKey(item.value)) || allowedSet.has(resolutionKey(item.label)));
    if (matched.length) return matched;
    return allowed.map((value) => ({ value, label: value }));
}

function durationSpecForConfig(config: AiConfig) {
    const info = videoInfoForConfig(config);
    // 管理员在积分价里写了时长，就只认那份；没写时才用模型展示规格。
    // 以前没读到 billingVideoInfo 就直接返回空规格，连续区间（4–45s）的固定秒数按钮会被整组藏掉。
    const source = info.billingDurationConfigured ? info : { duration: info.duration, durationByResolution: info.durationByResolution };
    return parseVideoDurationSpec(durationForVideoResolution(source, config.vquality));
}

/** 铺链路写秒数时认模型真实区间：积分价有时长用积分价，否则用目录 / 手填展示规格。 */
function durationSpecForModelRange(config: AiConfig) {
    const billed = durationSpecForConfig(config);
    if (videoDurationSpecHasBounds(billed)) return billed;
    const value = config.model || config.videoModel || "";
    const entry = channelModelEntry(config, value);
    const displayInfo = resolveVideoModelInfo(entry || modelOptionName(value), resolveModelRequestConfig(config, value).baseUrl || "");
    return parseVideoDurationSpec(durationForVideoResolution(displayInfo, config.vquality));
}

function constrainSecondChoices(config: AiConfig, fallbackChoices: number[]) {
    const spec = durationSpecForConfig(config);
    if (spec.choices.length) return spec.choices;
    if (spec.min > 0 && spec.max >= spec.min) return durationPillsFromRange(spec.min, spec.max);
    // 规格还没同步到节点时，保留一组固定秒数，不能只剩手动输入框。
    return fallbackChoices.filter((value) => Number.isFinite(value) && value > 0);
}

/** 当前分辨率在积分价里配置的最长秒数。没配时长时返回 0，调用方不要改秒数。 */
export function videoSecondsDefaultForResolution(config: AiConfig) {
    const spec = durationSpecForConfig(config);
    if (spec.choices.length) return spec.choices[spec.choices.length - 1];
    if (spec.max > 0) return spec.max;
    return 0;
}

function constrainSecondsMax(config: AiConfig, max: number) {
    const spec = durationSpecForConfig(config);
    // 管理员写了时长就用该范围上限；没写时不借用渠道静态上限。
    if (spec.max > 0) return spec.max;
    return videoInfoForConfig(config).billingDurationConfigured ? 0 : max;
}

export function videoSecondsMinForConfig(config: AiConfig) {
    const spec = durationSpecForConfig(config);
    if (spec.min > 0) return spec.min;
    const choices = videoSecondsChoicesFor(config);
    return choices.length ? Math.min(...choices) : 1;
}

export function videoSecondsDefaultForConfig(config: AiConfig) {
    const info = videoInfoForConfig(config);
    // 先看当前分辨率自己的最长秒数。选了 480p 就用 480p 的上限，
    // 不能因为别的分辨率更长，就把当前分辨率也抬到那个值。
    const current = videoSecondsDefaultForResolution(config);
    if (current > 0) return current;
    // 还没选分辨率时，才在管理员配置的各分辨率里取最长秒数。
    const mappedDurations = Object.values(info.durationByResolution || {}).filter((value) => String(value || "").trim());
    const durationValues = info.billingDurationConfigured && mappedDurations.length ? mappedDurations : [info.duration];
    const allSpecs = durationValues
        .map((value) => parseVideoDurationSpec(value))
        .filter((item) => videoDurationSpecHasBounds(item));
    const allMax = Math.max(0, ...allSpecs.flatMap((item) => [item.max, ...item.choices]));
    if (allMax > 0) return allMax;
    const choices = videoSecondsChoicesFor(config);
    if (choices.length) return Math.max(...choices);
    return 30;
}

export function reconcileVideoSecondsForConfig(config: AiConfig, raw: unknown = config.videoSeconds) {
    const spec = durationSpecForConfig(config);
    if (!videoDurationSpecHasBounds(spec)) {
        const text = String(raw ?? "").trim();
        return text || String(videoSecondsDefaultForConfig(config));
    }
    return reconcileVideoSeconds(raw, spec, videoSecondsDefaultForConfig(config));
}

/**
 * 输入框确认时使用严格归一：合法的完整秒数保留，前缀、空值和越界值都回到当前规格的最大值。
 * 不能复用 reconcileVideoSecondsForConfig，因为它需要在输入过程中保留例如 "3" 这样的前缀，才能继续输入 "33"。
 */
export function commitVideoSecondsForConfig(config: AiConfig, raw: unknown = config.videoSeconds) {
    const text = String(raw ?? "").trim();
    if (videoSecondsInRangeForConfig(config, text)) return text;
    // 越界时回到当前分辨率的最长秒数。没有分辨率规格时，再用模型整体最长秒数。
    const resolutionMax = videoSecondsDefaultForResolution(config);
    return String(resolutionMax > 0 ? resolutionMax : videoSecondsDefaultForConfig(config));
}

export function typedVideoSecondsAllowedForConfig(config: AiConfig, raw: unknown) {
    const spec = durationSpecForConfig(config);
    if (!videoDurationSpecHasBounds(spec)) {
        const text = String(raw ?? "").trim();
        return !text || /^\d+$/.test(text);
    }
    return typedVideoSecondsAllowed(raw, spec, videoSecondsMinForConfig(config), videoSecondsMaxFor(config) || videoSecondsDefaultForConfig(config));
}

export function videoSecondsInRangeForConfig(config: AiConfig, raw: unknown = config.videoSeconds) {
    const spec = durationSpecForConfig(config);
    if (!videoDurationSpecHasBounds(spec)) return /^\d+$/.test(String(raw ?? "").trim()) && Number(raw) > 0;
    return videoSecondsInSpec(raw, spec);
}

/** 给外部（批量设置）用：某个视频配置下可选的分辨率档位。 */
export function videoResolutionChoicesFor(config: AiConfig): Array<{ value: string; label: string }> {
    return constrainResolutionChoices(config, resolutionChoicesForFlags(resolveVideoSettingFlags(config), config.model || config.videoModel || ""));
}

/** 给外部（批量设置）用：某个视频配置下可选的画面比例。 */
export function videoSizeChoicesFor(config: AiConfig): VideoSizeChoice[] {
    const model = config.model || config.videoModel || "";
    return sizeChoicesForFlags(resolveVideoSettingFlags(config), model, apipathCatalogResolutionValue(model, config.vquality || ""));
}

/**
 * 某一族的可选时长档位（秒）。
 *
 * 🔴 抽成纯函数是为了**单一来源**：节点自己的设置面板和右键「批量设置视频参数」必须给出同一套秒数，
 * 否则面板里能点 15s、批量里只有 6/10/12，用户会以为两家规则不一样。
 * Muse 系（固定 10s）不在这里处理 —— 由 `videoSecondsChoicesFor` 返回空数组表示「不可改」。
 */
export function secondsChoicesForFlags(flags: VideoSettingFlags, model = "", resolution = ""): number[] {
    if (flags.h3Comfy) return autodlH3DurationOptions(model);
    // 通联 apipath H3：武庚纪 5–28 全区间（给常用六档），15S 只认 [4,6,8,12,15]，30S 固定 30。
    if (flags.apipathH3) return apipathH3SecondOptions(model);
    if (flags.apipathCatalog) return apipathCatalogSecondOptions(model, resolution);
    if (flags.scenoraCatalog) return scenoraCatalogSecondOptions(model);
    if (flags.huimiaoCatalog) return huimiaoSecondOptions(model);
    if (flags.aimaskerCatalog) return aimaskerSecondOptions(model);
    if (flags.hfsyCatalog) return hfsyVideoSpec(model).durationPills;
    if (flags.aicostSeedance25) return aicostSeedance25SecondOptions(model);
    if (flags.xingqiaoCatalog) return xingqiaoCatalogSecondOptions(model);
    if (flags.manxueCatalog) return manxueCatalogSecondOptions(model);
    if (flags.haojiCatalog) return haojiCatalogSecondOptions(model);
    if (flags.fisherRh || flags.fisherLightRh) return fisherSecondOptions;
    if (flags.singularityLightRh) return singularitySecondOptions;
    if (flags.wenxiRh) return wenxiSecondOptions;
    return secondOptions;
}

/** 某一族自定义时长输入框的上限（面板 `NumberInput` 的 max 用这份，别在两处各写一串三元）。 */
export function secondsMaxForFlags(flags: VideoSettingFlags, model = "", resolution = ""): number {
    if (flags.fisherRh || flags.fisherLightRh) return 12;
    if (flags.singularityLightRh) return 30;
    if (flags.wenxiRh) return 15;
    // 通联 apipath H3：武庚纪 28；15S / 30S 用白名单末档。
    if (flags.apipathH3) return apipathH3SecondsMax(model);
    if (flags.apipathCatalog) return apipathCatalogSecondsMax(model, resolution);
    if (flags.scenoraCatalog) return scenoraCatalogSecondsMax(model);
    if (flags.huimiaoCatalog) return huimiaoSecondsMax(model);
    if (flags.aimaskerCatalog) return aimaskerSecondsMax(model);
    if (flags.hfsyCatalog) return hfsyVideoSpec(model).durationMax;
    if (flags.aicostSeedance25) return aicostSeedance25SecondsMax(model);
    if (flags.xingqiaoCatalog) return xingqiaoCatalogSecondsMax(model);
    if (flags.manxueCatalog) return manxueCatalogSecondsMax(model);
    if (flags.haojiCatalog) return haojiCatalogSecondsMax(model);
    // 默认档位现在顶到 30s（2026-11-14），自定义输入的上限必须跟着放开，否则点得了 30s 却填不了 30。
    return 30;
}

/**
 * 给外部（批量设置）用：某个视频配置下可选的时长；**空数组 = 这个模型时长固定、不可改**。
 *
 * Muse 系（Seedance.nz muse / APIMart muse-video-ext）写死 10s / 720p / 有声，传别的值 API 直接拒，
 * 所以批量里遇到它们要跳过（见 `planVideoBatchPatches`）而不是硬写一个会被后端静默收掉的秒数。
 */
export function videoSecondsChoicesFor(config: AiConfig): number[] {
    const model = config.model || config.videoModel || "";
    if (isZhenzhenMuseVideoModel(model) || isApimartMuseVideoModel(model)) return [];
    return constrainSecondChoices(config, secondsChoicesForFlags(resolveVideoSettingFlags(config), model, apipathCatalogResolutionValue(model, config.vquality || "")));
}

/**
 * 给外部（批量设置）用：**自定义秒数的上限**，`0` = 这个模型时长固定、不许填。
 *
 * 与 `videoSecondsChoicesFor` 配对使用：档位胶囊负责「常用值」，这个上限负责「自行填写」——
 * 两处必须是同一套口径，否则会出现「面板能填 17s、批量填 17s 被整批跳过」。
 * 复用节点面板 `NumberInput` 的 max（h3Comfy 走 workflow 自己的上限），别在批量里另写一套。
 */
export function videoSecondsMaxFor(config: AiConfig): number {
    const model = config.model || config.videoModel || "";
    if (isZhenzhenMuseVideoModel(model) || isApimartMuseVideoModel(model)) return 0;
    if (!videoInfoForConfig(config).billingDurationConfigured) return 0;
    const flags = resolveVideoSettingFlags(config);
    if (flags.h3Comfy) return constrainSecondsMax(config, autodlH3DurationMax(model));
    return constrainSecondsMax(config, secondsMaxForFlags(flags, model, apipathCatalogResolutionValue(model, config.vquality || "")));
}

/**
 * 把「想要的成片秒数」适配到所选模型的时长区间。
 *
 * 区间内按原秒数保留（33 秒就写 33）；超过上限收到模型最长时长；低于下限抬到最短时长。
 * 只有离散档位的模型才收到最近的合法档。无效输入回落到模型 / 偏好默认时长。
 * Muse 系时长固定 10s。
 */
export function clampVideoSecondsForModel(desired: unknown, config: AiConfig, fallbackSeconds?: unknown): number {
    const model = config.model || config.videoModel || "";
    if (isZhenzhenMuseVideoModel(model) || isApimartMuseVideoModel(model)) return 10;

    const parsePositive = (value: unknown): number => {
        const n = Math.round(Number(value));
        return Number.isFinite(n) && n > 0 ? n : 0;
    };

    let seconds = parsePositive(desired);
    if (!seconds) seconds = parsePositive(fallbackSeconds);
    if (!seconds) seconds = parsePositive(config.videoSeconds);

    const spec = durationSpecForModelRange(config);
    if (videoDurationSpecHasBounds(spec)) return adaptVideoSecondsToSpec(seconds, spec, videoSecondsDefaultForConfig(config) || 30);

    const flags = resolveVideoSettingFlags(config);
    const resolution = apipathCatalogResolutionValue(model, config.vquality || "");
    const choices = secondsChoicesForFlags(flags, model, resolution);
    const max = secondsMaxForFlags(flags, model, resolution) || (choices.length ? Math.max(...choices) : 0) || 30;
    const min = choices.length ? Math.min(...choices) : 1;
    if (!seconds) seconds = max;
    return Math.max(min, Math.min(max, seconds));
}

export const videoSecondOptions = secondOptions.map((value) => String(value));

type VideoSettingsPanelProps = {
    config: AiConfig;
    onConfigChange: (
        key:
            | "vquality"
            | "size"
            | "videoSeconds"
            | "videoGenerateAudio"
            | "videoWatermark"
            | "videoCropSubtitles"
            | "videoSteps"
            | "videoRefImageSize"
            | "videoSamplerName"
            | "videoScheduler"
            | "videoSeedMode"
            | "videoSeed"
            | "videoAudioMode"
            | "videoFisherMode"
            | "videoFisherLoraStrength"
            | "videoFisherStyleFields"
            | "videoRhInstanceType",
        value: string,
        extra?: { videoSeconds?: string },
    ) => void;
    theme: CanvasTheme;
    showTitle?: boolean;
    className?: string;
};

export function VideoSettingsPanel({ config, onConfigChange, theme, showTitle = true, className = "w-[320px] space-y-4 rounded-2xl px-1 py-0.5" }: VideoSettingsPanelProps) {
    const { t } = useTranslation();
    const model = config.model || config.videoModel || "";
    // 族判定统一走 `resolveVideoSettingFlags`（与右键批量设置共用，见文件上半部分）。
    const flags = useMemo(() => resolveVideoSettingFlags(config), [config]);
    const { h3Comfy, jusuanhubH3, relayH3, apipathH3, apipathCatalog, scenoraCatalog, huimiaoCatalog, aimaskerCatalog, hfsyCatalog, aicostSeedance25, xingqiaoCatalog, manxueCatalog, haojiCatalog, singularityRh, singularityLightRh, hdDynamicRh, fisherRh, fisherLightRh, fisherComfyH3, yzjinyuRh, wenxiRh, wenxiLoraRh, nativeComfy, nativeFamily } = flags;
    const catalogStylePanel = apipathCatalog || scenoraCatalog || huimiaoCatalog || aimaskerCatalog || hfsyCatalog || aicostSeedance25 || xingqiaoCatalog || manxueCatalog || haojiCatalog;
    const fisherMode = normalizeFisherPipelineMode(config.videoFisherMode);
    const fisherLoraStrength = normalizeFisherLoraStrength(config.videoFisherLoraStrength);
    /** 「提交视觉风格字段」：只有显式 `on` 才算打开（默认 off = 整行不发，见 `H3_SCAFFOLD_STYLE_LABELS`）。 */
    const fisherStyleFieldsOn = String(config.videoFisherStyleFields || "off") === "on";
    const rhInstanceType = normalizeRunningHubInstanceType(config.videoRhInstanceType);
    /** Seedance.nz muse / APIMart muse-video-ext：固定 10s / 720p / 有声，时长与清晰度都不可调（传别的值 API 直接拒）。 */
    const museVideo = isZhenzhenMuseVideoModel(model) || isApimartMuseVideoModel(model);
    /**
     * 通联目录视频的「当前分辨率」：时长与画幅都得按它收敛 ——
     * `wan-3.0-月牙` 720p 只收 4–10s（超了直接被拒且不扣费）；`Seedance 2.5-全分辨率` 的 auto 仅限 720p。
     * 先算它，后面的秒数胶囊 / 画幅候选 / 摘要才能同源。
     */
    const apipathResolution = apipathCatalog ? apipathCatalogResolutionValue(model, config.vquality || "") : "";
    /**
     * 灰苗目录预取（2026-12-07）。
     *
     * 面板拿档位是同步的，而权威规格只有 `GET /v1/models` 给 —— 新上架模型
     * （`hm-video-wan3.0-deal-mm` 这类）在静态表里没有条目，只能先按名字猜。
     * 这里在面板挂载 / 换模型时拉一次目录（每个「渠道 + Key」只拉一次），
     * 回填到 `huimiaovip-media` 的缓存后 bump 一跳，让下面的档位用真实值重算。
     */
    const [huimiaoCatalogTick, setHuimiaoCatalogTick] = useState(0);
    const huimiaoPrefetchKeyRef = useRef("");
    const huimiaoRequestConfig = huimiaoCatalog ? resolveModelRequestConfig(config, model) : null;
    useEffect(() => {
        if (!huimiaoRequestConfig) return;
        const key = `${huimiaoRequestConfig.baseUrl}|${String(huimiaoRequestConfig.apiKey || "").slice(-8)}`;
        if (!key.trim() || huimiaoPrefetchKeyRef.current === key) return;
        huimiaoPrefetchKeyRef.current = key;
        let alive = true;
        void prefetchHuimiaoLiveModels(huimiaoRequestConfig)
            .then((count) => {
                if (alive && count > 0) setHuimiaoCatalogTick((tick) => tick + 1);
            })
            .catch(() => undefined);
        return () => {
            alive = false;
        };
    }, [huimiaoRequestConfig]);
    /**
     * AiMasker 目录预取（2026-12-08）。
     *
     * 同一套思路：面板拿档位是同步的，而 `capabilities`（durations / resolutions / ratios /
     * 素材上限）只有 `GET /v1/models?intake=open` 给 —— 静态表里这三款是用户口述的兜底值，
     * 真值靠这一次预取。拉不到就继续用静态兜底，绝不阻塞界面。
     */
    const [aimaskerCatalogTick, setAimaskerCatalogTick] = useState(0);
    const aimaskerPrefetchKeyRef = useRef("");
    const aimaskerRequestConfig = aimaskerCatalog ? resolveModelRequestConfig(config, model) : null;
    useEffect(() => {
        if (!aimaskerRequestConfig) return;
        const key = `${aimaskerRequestConfig.baseUrl}|${String(aimaskerRequestConfig.apiKey || "").slice(-8)}`;
        if (!key.trim() || aimaskerPrefetchKeyRef.current === key) return;
        aimaskerPrefetchKeyRef.current = key;
        let alive = true;
        void prefetchAimaskerLiveModels(aimaskerRequestConfig)
            .then((count) => {
                if (alive && count > 0) setAimaskerCatalogTick((tick) => tick + 1);
            })
            .catch(() => undefined);
        return () => {
            alive = false;
        };
    }, [aimaskerRequestConfig]);
    const qualityChoices = useMemo(() => constrainResolutionChoices(config, resolutionChoicesForFlags(flags, model)), [config, flags, model, huimiaoCatalogTick, aimaskerCatalogTick]);
    const selectedQuality = qualityChoices.length === 1 ? qualityChoices[0].value : "";
    useEffect(() => {
        if (!qualityChoices.length) return;
        const current = resolutionKey(config.vquality);
        const matched = qualityChoices.find((item) => resolutionKey(item.value) === current || resolutionKey(item.label) === current);
        if (matched) return;
        onConfigChange("vquality", qualityChoices[0].value);
    }, [config.vquality, onConfigChange, qualityChoices]);
    useEffect(() => {
        if (museVideo) return;
        const raw = String(config.videoSeconds || "").trim();
        const specHasBounds = videoDurationSpecHasBounds(durationSpecForConfig(config));
        if (!specHasBounds) return;
        // 输入过程中的前缀（例如准备写成 33 时的 3）先留着，失焦或提交再收口。
        if (raw && typedVideoSecondsAllowedForConfig(config, raw) && !videoSecondsInRangeForConfig(config, raw)) return;
        const next = reconcileVideoSecondsForConfig(config, raw);
        if (next !== raw) onConfigChange("videoSeconds", next);
    }, [config, museVideo, onConfigChange]);
    /**
     * 超分模型：清晰度改成超分档位（720p/1080p/…），点「生成」走超分 API（接入参考视频或本节点成片）。
     * 同时也能在「视频工具 → 超分」里跑同一套模型。
     */
    const upscalerModel = isVideoUpscalerModel(model);
    const upscalerBaseUrl = useMemo(() => (upscalerModel ? resolveModelRequestConfig({ ...config, model }, model).baseUrl || "" : ""), [config, model, upscalerModel]);
    const upscalerResolutionChoices = useMemo(() => (upscalerModel ? upscaleResolutionOptionsFor(model, upscalerBaseUrl) : []), [model, upscalerBaseUrl, upscalerModel]);
    const upscalerResolution = upscalerModel ? resolveUpscaleResolutionForRequest(model, config.vquality) : "1080p";
    const fisherModeChoices: Array<{ value: FisherPipelineMode; labelKey: string }> = [
        { value: "video", labelKey: "video" },
        { value: "character", labelKey: "character" },
        { value: "scene", labelKey: "scene" },
        { value: "multiview", labelKey: "multiview" },
    ];
    const aspectChoices = useMemo(() => sizeChoicesForFlags(flags, model, apipathResolution), [flags, model, apipathResolution]);
    const showSeedControls = useMemo(
        () => nativeComfy && !h3Comfy && supportsVideoSeedControls(config, nativeFamily),
        [config, nativeComfy, h3Comfy, nativeFamily],
    );
    const showAudioModeControls = useMemo(
        () => nativeComfy && !h3Comfy && supportsDualClockAudioControls(config, nativeFamily),
        [config, nativeComfy, h3Comfy, nativeFamily],
    );
    const showTimbreHint = useMemo(
        () => nativeComfy && !h3Comfy && supportsTimbreAudioHint(config, nativeFamily),
        [config, nativeComfy, h3Comfy, nativeFamily],
    );

    if (h3Comfy) {
        const resolutionChoices = constrainResolutionChoices(config, autodlH3ResolutionOptions(model).map((value) => ({ value, label: autodlH3ResolutionDisplay(value) }))).map((item) => item.value);
        const resolution = normalizeAutodlH3Resolution(config.vquality, model);
        const durationMax = constrainSecondsMax(config, autodlH3DurationMax(model));
        const seconds = reconcileVideoSecondsForConfig(config, normalizeAutodlH3Duration(config.videoSeconds, model));
        const durationChoices = constrainSecondChoices(config, autodlH3DurationOptions(model));
        return (
            <ImageSettingsTheme theme={theme}>
                <div className={className} style={{ color: theme.node.text }} onMouseDown={(event) => event.stopPropagation()}>
                    {showTitle ? <div className="text-lg font-semibold">{t("settingsPanels.video.h3ComfyTitle")}</div> : null}
                    <div className="rounded-xl border px-3 py-2 text-[11px] leading-5 opacity-70" style={{ borderColor: theme.node.stroke, color: theme.node.muted }}>
                        {t("settingsPanels.video.h3ComfyHint", { max: durationMax })}
                    </div>
                    <SettingGroup title={t("settingsPanels.video.resolution")} color={theme.node.muted}>
                        <div className={`grid gap-2 ${resolutionChoices.some((value) => value.includes("(")) ? "grid-cols-2" : "grid-cols-3"}`}>
                            {resolutionChoices.map((value) => (
                                <OptionPill
                                    key={value}
                                    selected={resolution === value}
                                    theme={theme}
                                    onClick={() => {
                                        const nextConfig = { ...config, vquality: value };
                                        const resolutionMax = videoSecondsDefaultForResolution(nextConfig);
                                        onConfigChange("vquality", value, resolutionMax > 0 ? { videoSeconds: String(resolutionMax) } : undefined);
                                    }}
                                >
                                    {autodlH3ResolutionDisplay(value, model)}
                                </OptionPill>
                            ))}
                        </div>
                    </SettingGroup>
                    <SettingGroup title={`${t("settingsPanels.video.duration")} (duration)`} color={theme.node.muted}>
                        <div className="grid grid-cols-5 gap-2">
                            {durationChoices.map((value) => (
                                <OptionPill key={value} selected={seconds === String(value)} theme={theme} onClick={() => onConfigChange("videoSeconds", String(value))}>
                                    {value}s
                                </OptionPill>
                            ))}
                        </div>
                        <NumberInput
                            value={seconds}
                            min={videoSecondsMinForConfig(config)}
                            max={durationMax}
                            theme={theme}
                            onChange={(value) => {
                                if (!typedVideoSecondsAllowedForConfig(config, value)) return;
                                onConfigChange("videoSeconds", value);
                            }}
                            onCommit={(value) => {
                                onConfigChange("videoSeconds", commitVideoSecondsForConfig(config, value));
                            }}
                        />
                    </SettingGroup>
                </div>
            </ImageSettingsTheme>
        );
    }

    // 输入框必须显示原始字符串，而不是在每次按键后先归一化。30–45 秒范围里输入 33 时，
    // 第一键会暂时形成 "3"；若这里立刻夹到最小值 30，第二键永远无法组成 33。
    // 旧节点常残留全局默认 6 秒；超出当前模型区间时改显示最高档，例如 45。
    const seconds = reconcileVideoSecondsForConfig(config, config.videoSeconds);
    // H3 ComfyUI 系只收横/竖：`auto` 与 1:1 之类也在提交时被收敛，面板就按收敛后的值显示，
    // 免得出现「一个 pill 都不亮、实际却按 16:9 出片」。
    // 通联 apipath H3 同理：老配置里的 9:16 / 1:1 在 15S / 30S 上会被收成 16:9，按收敛值显示。
    const size = apipathH3
        ? apipathH3RatioValue(model, config.size)
        : scenoraCatalog
          ? scenoraCatalogRatioValue(model, config.size)
          : huimiaoCatalog
            ? huimiaoRatioValue(model, config.size)
            : aimaskerCatalog
              ? aimaskerRatioValue(model, config.size)
              : hfsyCatalog
                ? snapHfsyRatio(hfsyVideoSpec(model), config.size) || normalizeVideoSizeValue(config.size)
              : apipathCatalog
                ? apipathCatalogRatioValue(model, config.size, apipathResolution) || normalizeVideoSizeValue(config.size)
                : aicostSeedance25
                  ? aicostSeedance25RatioValue(model, config.size) || normalizeVideoSizeValue(config.size)
                  : xingqiaoCatalog
                    ? xingqiaoCatalogRatioValue(model, config.size) || normalizeVideoSizeValue(config.size)
                    : manxueCatalog
                      ? manxueCatalogRatioValue(model, config.size) || normalizeVideoSizeValue(config.size)
                      : haojiCatalog
                        ? haojiCatalogRatioValue(model, config.size) || normalizeVideoSizeValue(config.size)
                      : fisherComfyH3
                        ? normalizeWorkFisherH3ComfyuiRatio(config.size)
                        : normalizeVideoSizeValue(config.size);
    const dimensions = readSizeDimensions(size);
    // 聚算 Hub 只有 544p / 768p：老配置里的 480/720/1080/2k 都要收敛，否则两个 pill 都不亮。
    // H3 ComfyUI 系同理：老配置里的 720/1080 要收敛到七档白名单，否则一个 pill 都不亮、提交还会 400。
    // 通联 apipath H3：分辨率由模型写死（武庚纪 2k；15S / 30S 不收 resolution）。
    const resolution = apipathH3
        ? apipathH3Resolution(model)
        : scenoraCatalog
          ? scenoraCatalogResolutionValue(model, config.vquality)
          : huimiaoCatalog
            ? huimiaoResolutionValue(model, config.vquality)
            : aimaskerCatalog
              ? aimaskerResolutionValue(model, config.vquality)
              : hfsyCatalog
                ? hfsyVideoSpec(model).resolution || normalizeVideoResolutionValue(config.vquality)
              : apipathCatalog
              ? apipathResolution || normalizeVideoResolutionValue(config.vquality)
              : aicostSeedance25
                ? aicostSeedance25ResolutionValue(model, config.vquality) || normalizeVideoResolutionValue(config.vquality)
                : xingqiaoCatalog
                  ? xingqiaoCatalogResolutionValue(model, config.vquality) || normalizeVideoResolutionValue(config.vquality)
                  : manxueCatalog
                    ? manxueCatalogResolutionValue(model, config.vquality)
                    : haojiCatalog
                      ? haojiCatalogResolutionValue(model, config.vquality)
                    : jusuanhubH3
                      ? normalizeJusuanhubVideoQuality(config.vquality)
                      : fisherComfyH3
                        ? normalizeWorkFisherResolution(config.vquality, model)
                        : normalizeVideoResolutionValue(config.vquality);
    const effectiveResolution = selectedQuality || resolution;
    const steps = config.videoSteps || "40";
    const refImageSize = (config.videoRefImageSize || "max") === "max" ? "max" : "match";
    const samplerName = config.videoSamplerName || "dpmpp_2m";
    const scheduler = config.videoScheduler || "karras";
    const seedPreset = /^(fixedb|fixed_b|fixed-b)$/i.test(String(config.videoSeedMode || ""))
        ? "fixedB"
        : config.videoSeedMode === "random"
          ? "random"
          : config.videoSeed === String(COMFY_H3_STABLE_SEED_B)
            ? "fixedB"
            : "fixedA";
    const applySeedPreset = (preset: "random" | "fixedA" | "fixedB") => {
        // Single metadata write; native job maps fixed → 19960422, fixedB → 683072603085674.
        onConfigChange(
            "videoSeedMode",
            preset === "random" ? "random" : preset === "fixedB" ? "fixedB" : "fixed",
        );
    };
    const audioMode = normalizeComfyH3AudioMode(config.videoAudioMode);
    const updateDimension = (key: "width" | "height", value: number | null) => {
        const next = Math.max(1, Math.floor(value || dimensions[key] || 720));
        onConfigChange("size", `${key === "width" ? next : dimensions.width}x${key === "height" ? next : dimensions.height}`);
    };

    return (
        <ImageSettingsTheme theme={theme}>
            <div className={className} style={{ color: theme.node.text }} onMouseDown={(event) => event.stopPropagation()}>
                {showTitle ? <div className="text-lg font-semibold">{t("settingsPanels.video.title")}</div> : null}
                {fisherRh ? (
                    <SettingGroup title={t("settingsPanels.video.fisherMode")} color={theme.node.muted}>
                        <div className="rounded-xl border px-3 py-2 text-[11px] leading-5 opacity-70" style={{ borderColor: theme.node.stroke, color: theme.node.muted }}>
                            {t("settingsPanels.video.fisherModeHint")}
                        </div>
                        <div className="grid grid-cols-2 gap-2.5">
                            {fisherModeChoices.map((item) => (
                                <OptionPill
                                    key={item.value}
                                    selected={fisherMode === item.value}
                                    theme={theme}
                                    onClick={() => onConfigChange("videoFisherMode", item.value)}
                                >
                                    {t(`settingsPanels.video.fisherModes.${item.labelKey}`)}
                                </OptionPill>
                            ))}
                        </div>
                        {/* 音色参考的口径：3 条上限、必须配图、台词写在提示词里（音频只给音色）。 */}
                        <div className="rounded-xl border px-3 py-2 text-[11px] leading-5 opacity-70" style={{ borderColor: theme.node.stroke, color: theme.node.muted }}>
                            {t("settingsPanels.video.fisherAudioHint")}
                        </div>
                        {/* 风格 LoRA（279 `MysticXXX_MMH3-V1`）：韩语人声 / 硬字幕 / 自编台词的共同源头。
                            默认 0 = 关，纯官方 H3；想保留韩剧质感再往上拖。 */}
                        <div className="flex items-center justify-between gap-2 rounded-xl border px-3 py-2 text-[11px]" style={{ borderColor: theme.node.stroke, color: theme.node.muted }}>
                            <span>{t("settingsPanels.video.fisherLora")}</span>
                            <div className="flex shrink-0 gap-1.5">
                                {FISHER_LORA_STRENGTH_OPTIONS.map((option) => (
                                    <OptionPill
                                        key={option}
                                        selected={fisherLoraStrength === option}
                                        theme={theme}
                                        onClick={() => onConfigChange("videoFisherLoraStrength", String(option))}
                                    >
                                        {option === 0 ? t("settingsPanels.video.fisherLoraOff") : String(option)}
                                    </OptionPill>
                                ))}
                            </div>
                        </div>
                        <div className="rounded-xl border px-3 py-2 text-[11px] leading-5 opacity-70" style={{ borderColor: theme.node.stroke, color: theme.node.muted }}>
                            {t("settingsPanels.video.fisherLoraHint")}
                        </div>
                        {/* 「提交视觉风格字段」：默认不提交 —— `视觉风格：…` 那一行整行不进提示词，
                            因为 H3 会把那段中文当旁白念出来（2026-10-25 第八次报障）。打开只用于 A/B。 */}
                        <div
                            className="flex items-center justify-between gap-2 rounded-xl border px-3 py-2 text-[11px]"
                            style={{ borderColor: theme.node.stroke, color: theme.node.muted }}
                        >
                            <span>{t("settingsPanels.video.fisherStyleFields")}</span>
                            <div className="flex shrink-0 gap-2">
                                <OptionPill selected={!fisherStyleFieldsOn} theme={theme} onClick={() => onConfigChange("videoFisherStyleFields", "off")}>
                                    {t("settingsPanels.video.fisherStyleFieldsOff")}
                                </OptionPill>
                                <OptionPill selected={fisherStyleFieldsOn} theme={theme} onClick={() => onConfigChange("videoFisherStyleFields", "on")}>
                                    {t("settingsPanels.video.fisherStyleFieldsOn")}
                                </OptionPill>
                            </div>
                        </div>
                        <div className="rounded-xl border px-3 py-2 text-[11px] leading-5 opacity-70" style={{ borderColor: theme.node.stroke, color: theme.node.muted }}>
                            {t("settingsPanels.video.fisherStyleFieldsHint")}
                        </div>
                    </SettingGroup>
                ) : null}
                {wenxiLoraRh || fisherLightRh || singularityLightRh ? (
                    <SettingGroup title={t("settingsPanels.video.fisherLora")} color={theme.node.muted}>
                        {/* 八月文戏低配 / Work-Fisher / Singularity 轻量 AI App：
                            暴露 `MysticXXX` 一类 strength 时默认关；211575 若未暴露则需作者重发。 */}
                        <div className="flex items-center justify-between gap-2 rounded-xl border px-3 py-2 text-[11px]" style={{ borderColor: theme.node.stroke, color: theme.node.muted }}>
                            <span>{t("settingsPanels.video.fisherLora")}</span>
                            <div className="flex shrink-0 gap-1.5">
                                {FISHER_LORA_STRENGTH_OPTIONS.map((option) => (
                                    <OptionPill
                                        key={option}
                                        selected={fisherLoraStrength === option}
                                        theme={theme}
                                        onClick={() => onConfigChange("videoFisherLoraStrength", String(option))}
                                    >
                                        {option === 0 ? t("settingsPanels.video.fisherLoraOff") : String(option)}
                                    </OptionPill>
                                ))}
                            </div>
                        </div>
                        <div className="rounded-xl border px-3 py-2 text-[11px] leading-5 opacity-70" style={{ borderColor: theme.node.stroke, color: theme.node.muted }}>
                            {t("settingsPanels.video.fisherLoraHint")}
                        </div>
                    </SettingGroup>
                ) : null}
                {fisherRh || fisherLightRh || singularityLightRh ? (
                    <SettingGroup title={t("settingsPanels.video.rhInstance")} color={theme.node.muted}>
                        <div className="rounded-xl border px-3 py-2 text-[11px] leading-5 opacity-70" style={{ borderColor: theme.node.stroke, color: theme.node.muted }}>
                            {t("settingsPanels.video.rhInstanceHint")}
                        </div>
                        <div className="grid grid-cols-3 gap-2.5">
                            {rhInstanceOptions.map((item) => (
                                <OptionPill
                                    key={item.value}
                                    selected={rhInstanceType === item.value}
                                    theme={theme}
                                    onClick={() => onConfigChange("videoRhInstanceType", item.value)}
                                >
                                    <span className="inline-flex items-center gap-1">
                                        {t(`settingsPanels.video.rhInstances.${item.labelKey}`)}
                                        {item.recommended ? (
                                            <span className="rounded px-1 text-[9px] leading-4" style={{ background: theme.node.text, color: theme.node.panel || "#111" }}>
                                                {t("settingsPanels.video.rhInstanceRecommended")}
                                            </span>
                                        ) : null}
                                    </span>
                                </OptionPill>
                            ))}
                        </div>
                    </SettingGroup>
                ) : null}
                {/* 通联冲锋号不发 resolution → qualityChoices 空，整组隐藏，别露出可手填的清晰度框。 */}
                {!catalogStylePanel || qualityChoices.length > 0 ? (
                <SettingGroup title={t("settingsPanels.video.quality")} color={theme.node.muted}>
                    {nativeFamily === "u06" ? (
                        <div className="rounded-xl border px-3 py-2 text-[11px] leading-5 opacity-70" style={{ borderColor: theme.node.stroke, color: theme.node.muted }}>
                            {t("settingsPanels.video.u06QualityHint")}
                        </div>
                    ) : null}
                    {(nativeFamily === "twoPass" || nativeFamily === "u35") && (
                        <div className="rounded-xl border px-3 py-2 text-[11px] leading-5 opacity-70" style={{ borderColor: theme.node.stroke, color: theme.node.muted }}>
                            {nativeFamily === "twoPass" ? t("settingsPanels.video.twoPassQualityHint") : t("settingsPanels.video.u35QualityHint")}
                        </div>
                    )}
                    {fisherRh || fisherLightRh ? (
                        <div className="rounded-xl border px-3 py-2 text-[11px] leading-5 opacity-70" style={{ borderColor: theme.node.stroke, color: theme.node.muted }}>
                            {t("settingsPanels.video.fisherQualityHint")}
                        </div>
                    ) : null}
                    {fisherComfyH3 ? (
                        <div className="rounded-xl border px-3 py-2 text-[11px] leading-5 opacity-70" style={{ borderColor: theme.node.stroke, color: theme.node.muted }}>
                            {t("settingsPanels.video.fisherComfyQualityHint")}
                        </div>
                    ) : null}
                    {museVideo ? (
                        <div className="rounded-xl border px-3 py-2 text-[11px] leading-5 opacity-70" style={{ borderColor: theme.node.stroke, color: theme.node.muted }}>
                            {t("settingsPanels.video.museQualityHint", { model: modelOptionName(model) })}
                        </div>
                    ) : null}
                    {jusuanhubH3 ? (
                        <div className="rounded-xl border px-3 py-2 text-[11px] leading-5 opacity-70" style={{ borderColor: theme.node.stroke, color: theme.node.muted }}>
                            {t("settingsPanels.video.jusuanhubQualityHint")}
                        </div>
                    ) : null}
                    {upscalerModel ? (
                        <div className="space-y-2.5">
                            <div className="rounded-xl border px-3 py-2 text-[11px] leading-5 opacity-80" style={{ borderColor: theme.node.stroke, color: theme.node.muted }}>
                                {t("settingsPanels.video.upscalerQualityHint")}
                            </div>
                            <div className={`grid gap-2.5 ${upscalerResolutionChoices.length >= 4 ? "grid-cols-4" : "grid-cols-3"}`}>
                                {upscalerResolutionChoices.map((item) => (
                                    <OptionPill key={item.value} selected={upscalerResolution === item.value} theme={theme} onClick={() => onConfigChange("vquality", item.value)}>
                                        {item.label}
                                    </OptionPill>
                                ))}
                            </div>
                        </div>
                    ) : (
                    <div className={`grid gap-2.5 ${qualityChoices.length >= 3 ? "grid-cols-4" : "grid-cols-3"}`}>
                        {qualityChoices.map((item) => (
                            <OptionPill
                                key={item.value}
                                selected={effectiveResolution === item.value}
                                theme={theme}
                                onClick={() => {
                                    // 选分辨率后，手动秒数改成该分辨率在积分价里配置的最长秒数。
                                    // 必须和分辨率同一次提交：两次 onConfigChange 会各自读旧节点，后一次把前一次盖掉。
                                    const nextConfig = { ...config, vquality: item.value };
                                    const resolutionMax = videoSecondsDefaultForResolution(nextConfig);
                                    let nextSeconds = "";
                                    if (resolutionMax > 0) {
                                        nextSeconds = String(resolutionMax);
                                    } else if (apipathCatalog) {
                                        nextSeconds = String(apipathCatalogDurationValue(model, seconds, item.value));
                                    }
                                    onConfigChange("vquality", item.value, nextSeconds ? { videoSeconds: nextSeconds } : undefined);
                                }}
                            >
                                {item.label}
                            </OptionPill>
                        ))}
                        {/* 视频分辨率统一使用模型支持的档位选择，避免手写出上游不支持的分辨率。 */}
                    </div>
                    )}
                </SettingGroup>
                ) : null}
                {/* 通联蓝精灵不发 ratio → aspectChoices 空，整组隐藏。 */}
                {!catalogStylePanel || aspectChoices.length > 0 ? (
                <SettingGroup title={t("settingsPanels.video.size")} color={theme.node.muted}>
                    {nativeFamily === "selfLift" ? (
                        <div className="rounded-xl border px-3 py-2 text-[11px] leading-5 opacity-70" style={{ borderColor: theme.node.stroke, color: theme.node.muted }}>
                            {t("settingsPanels.video.selfLiftOrientationHint")}
                        </div>
                    ) : null}
                    {catalogStylePanel ? null : (
                    <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-2.5">
                        <DimensionInput prefix="W" value={dimensions.width} disabled={size === "auto" || size.includes(":")} theme={theme} onChange={(value) => updateDimension("width", value)} />
                        <span className="text-lg opacity-45">↔</span>
                        <DimensionInput prefix="H" value={dimensions.height} disabled={size === "auto" || size.includes(":")} theme={theme} onChange={(value) => updateDimension("height", value)} />
                    </div>
                    )}
                    <div className="grid grid-cols-3 gap-2.5">
                        {aspectChoices.map((item) => (
                            <button
                                key={item.value}
                                type="button"
                                className="flex h-[78px] cursor-pointer flex-col items-center justify-center gap-1 rounded-xl border bg-transparent text-sm transition hover:opacity-80"
                                style={{ borderColor: size === item.value ? theme.node.text : theme.node.stroke, color: theme.node.text }}
                                onMouseDown={(event) => event.stopPropagation()}
                                onClick={() => onConfigChange("size", item.value)}
                            >
                                <SizePreview width={item.width} height={item.height} color={theme.node.text} />
                                <span>{t(`settingsPanels.video.sizes.${item.labelKey}`)}</span>
                                {item.value === "auto" || item.value === "adaptive" ? null : (
                                    <span className="text-[11px] leading-none opacity-55">
                                        {item.value}
                                    </span>
                                )}
                            </button>
                        ))}
                    </div>
                </SettingGroup>
                ) : null}
                <SettingGroup title={t("settingsPanels.video.seconds")} color={theme.node.muted}>
                    {museVideo ? (
                        <div className="rounded-xl border px-3 py-2 text-[11px] leading-5 opacity-70" style={{ borderColor: theme.node.stroke, color: theme.node.muted }}>
                            {t("settingsPanels.video.museSecondsHint", { model: modelOptionName(model) })}
                        </div>
                    ) : (
                    <>
                    <div className="grid grid-cols-3 gap-2.5">
                        {constrainSecondChoices(config, secondsChoicesForFlags(flags, model, apipathResolution)).map((value) => (
                            <OptionPill
                                key={value}
                                selected={seconds === String(value)}
                                theme={theme}
                                onClick={() => {
                                    // 🔴 通联分级时长（月牙 480p 4–20 / 720p 4–10）：选到当前档收不了的长度时，
                                    //    画质档跟着走（选 20s → 落到 480p），而不是把用户的选择砍掉。
                                    if (apipathCatalog) {
                                        const followed = apipathCatalogResolutionForSeconds(model, value, apipathResolution);
                                        if (followed && followed !== apipathResolution) onConfigChange("vquality", followed);
                                    }
                                    onConfigChange("videoSeconds", String(value));
                                }}
                            >
                                {value}s
                            </OptionPill>
                        ))}
                        <NumberInput
                            value={seconds}
                            min={videoSecondsMinForConfig(config)}
                            max={constrainSecondsMax(config, secondsMaxForFlags(flags, model, apipathResolution))}
                            theme={theme}
                            // 输入阶段只保存原始数字。若每次 keydown 都按模型范围归一化，用户输入 33 时，
                            // 第一个字符 3 会先被夹到最小值 30，第二个字符就无法再组成 33。
                            onChange={(value) => {
                                const raw = String(value ?? "").trim();
                                if (!typedVideoSecondsAllowedForConfig(config, raw)) return;
                                onConfigChange("videoSeconds", raw);
                            }}
                            onCommit={(value) => {
                                const requestedSeconds = commitVideoSecondsForConfig(config, value);
                                const apipathTarget = "";
                                const normalized = Number(requestedSeconds);
                                const nextConfig = apipathTarget ? { ...config, vquality: apipathTarget } : config;
                                const normalizedText = String(normalized);
                                onConfigChange(
                                    "videoSeconds",
                                    videoSecondsInRangeForConfig(nextConfig, normalizedText) ? normalizedText : String(videoSecondsDefaultForConfig(nextConfig)),
                                );
                            }}
                        />
                    </div>
                    {apipathCatalog && apipathCatalogVideoSpec(model)?.durationByResolution ? (
                        <div className="mt-2 rounded-lg border px-2.5 py-1.5 text-[11px] leading-4 opacity-65" style={{ borderColor: theme.node.stroke }}>
                            {t("settingsPanels.video.apipathGradedDurationHint", { resolution: apipathResolution })}
                        </div>
                    ) : null}
                    </>
                    )}
                </SettingGroup>
                {nativeComfy && !h3Comfy ? (
                    <>
                        <SettingGroup title={t("settingsPanels.video.steps")} color={theme.node.muted}>
                            <div className="grid grid-cols-4 gap-2.5">
                                {stepOptions.map((value) => (
                                    <OptionPill key={value} selected={steps === String(value)} theme={theme} onClick={() => onConfigChange("videoSteps", String(value))}>
                                        {value}
                                    </OptionPill>
                                ))}
                                <NumberInput value={steps} min={1} max={100} theme={theme} onChange={(value) => onConfigChange("videoSteps", value)} />
                            </div>
                        </SettingGroup>
                        <SettingGroup title={t("settingsPanels.video.refImageSize")} color={theme.node.muted}>
                            <div className="grid grid-cols-2 gap-2.5">
                                <OptionPill selected={refImageSize === "max"} theme={theme} onClick={() => onConfigChange("videoRefImageSize", "max")}>
                                    {t("settingsPanels.video.refImageMax")}
                                </OptionPill>
                                <OptionPill selected={refImageSize === "match"} theme={theme} onClick={() => onConfigChange("videoRefImageSize", "match")}>
                                    {t("settingsPanels.video.refImageMatch")}
                                </OptionPill>
                            </div>
                        </SettingGroup>
                        <SettingGroup title={t("settingsPanels.video.samplerName")} color={theme.node.muted}>
                            <div className="grid grid-cols-3 gap-2.5">
                                {samplerNameOptions.map((value) => (
                                    <OptionPill key={value} selected={samplerName === value} theme={theme} onClick={() => onConfigChange("videoSamplerName", value)}>
                                        {value}
                                    </OptionPill>
                                ))}
                            </div>
                        </SettingGroup>
                        <SettingGroup title={t("settingsPanels.video.scheduler")} color={theme.node.muted}>
                            <div className="grid grid-cols-4 gap-2.5">
                                {schedulerOptions.map((value) => (
                                    <OptionPill key={value} selected={scheduler === value} theme={theme} onClick={() => onConfigChange("videoScheduler", value)}>
                                        {value}
                                    </OptionPill>
                                ))}
                            </div>
                        </SettingGroup>
                        {showSeedControls ? (
                            <SettingGroup title={t("settingsPanels.video.seed")} color={theme.node.muted}>
                                <div className="rounded-xl border px-3 py-2 text-[11px] leading-5 opacity-70" style={{ borderColor: theme.node.stroke, color: theme.node.muted }}>
                                    {t("settingsPanels.video.seedHint")}
                                </div>
                                <div className="grid grid-cols-3 gap-2.5">
                                    <OptionPill selected={seedPreset === "random"} theme={theme} onClick={() => applySeedPreset("random")}>
                                        {t("settingsPanels.video.seedRandom")}
                                    </OptionPill>
                                    <OptionPill selected={seedPreset === "fixedA"} theme={theme} onClick={() => applySeedPreset("fixedA")}>
                                        {t("settingsPanels.video.seedFixedA")}
                                    </OptionPill>
                                    <OptionPill selected={seedPreset === "fixedB"} theme={theme} onClick={() => applySeedPreset("fixedB")}>
                                        {t("settingsPanels.video.seedFixedB")}
                                    </OptionPill>
                                </div>
                                {seedPreset === "fixedA" || seedPreset === "fixedB" ? (
                                    <div className="rounded-full border px-3 py-2 text-center text-[11px] tabular-nums opacity-80" style={{ borderColor: theme.node.stroke, color: theme.node.muted }}>
                                        {seedPreset === "fixedB" ? String(COMFY_H3_STABLE_SEED_B) : String(COMFY_H3_STABLE_SEED)}
                                    </div>
                                ) : null}
                            </SettingGroup>
                        ) : null}
                        {showAudioModeControls ? (
                            <SettingGroup title={t("settingsPanels.video.audioMode")} color={theme.node.muted}>
                                <div className="rounded-xl border px-3 py-2 text-[11px] leading-5 opacity-70" style={{ borderColor: theme.node.stroke, color: theme.node.muted }}>
                                    {t("settingsPanels.video.audioModeHint")}
                                </div>
                                <div className="grid grid-cols-2 gap-2.5">
                                    <OptionPill selected={audioMode === "reference_only"} theme={theme} onClick={() => onConfigChange("videoAudioMode", "reference_only")}>
                                        {t("settingsPanels.video.audioModeReference")}
                                    </OptionPill>
                                    <OptionPill selected={audioMode === "lock_source"} theme={theme} onClick={() => onConfigChange("videoAudioMode", "lock_source")}>
                                        {t("settingsPanels.video.audioModeLock")}
                                    </OptionPill>
                                </div>
                            </SettingGroup>
                        ) : null}
                        {showTimbreHint ? (
                            <SettingGroup title={t("settingsPanels.video.audioMode")} color={theme.node.muted}>
                                <div className="rounded-xl border px-3 py-2 text-[11px] leading-5 opacity-70" style={{ borderColor: theme.node.stroke, color: theme.node.muted }}>
                                    {t("settingsPanels.video.timbreHint")}
                                </div>
                            </SettingGroup>
                        ) : null}
                    </>
                ) : null}
            </div>
        </ImageSettingsTheme>
    );
}

export function videoSettingsSummary(config: AiConfig) {
    // 摘要只读当前配置，不在渲染阶段回写/重算手写秒数；真正提交前再按模型规则校验。
    const model = config.model || config.videoModel || "";
    if (isAutodlH3ComfyVideoModel(model, resolveModelRequestConfig(config, model).baseUrl)) {
        const duration = videoInfoForConfig(config).billingDurationConfigured ? Number(config.videoSeconds) : normalizeAutodlH3Duration(config.videoSeconds, model);
        return `${autodlH3ResolutionLabel(config.vquality, model)} · ${duration}s`;
    }
    // muse 的时长 / 清晰度是服务端写死的，别把画布上的旋钮值写进摘要（会骗人）。
    if (isZhenzhenMuseVideoModel(model) || isApimartMuseVideoModel(model)) return `720p · 10s`;
    // 通联 apipath H3：摘要按「实际提交值」写（分辨率由模型写死、画幅/时长按白名单收敛）。
    if (isApipathVideoHost(resolveModelRequestConfig(config, model).baseUrl) && isApipathH3VideoModel(model)) {
        const resolution = apipathH3Resolution(model);
        return `${resolution === "2k" ? "2K" : "720p"} · ${videoSizeLabel(apipathH3RatioValue(model, config.size))} · ${apipathH3DurationValue(model, config.videoSeconds)}s`;
    }
    // 映流 scenora：按分档 SKU 实际提交值。
    if (isScenoraVideoHost(resolveModelRequestConfig(config, model).baseUrl) && isScenoraCatalogVideoModel(model)) {
        const choices = videoResolutionChoicesFor(config);
        const resolution = choices.length === 1 ? choices[0].value : scenoraCatalogResolutionValue(model, config.vquality);
        const duration = videoInfoForConfig(config).billingDurationConfigured ? Number(config.videoSeconds) : scenoraCatalogDurationValue(model, config.videoSeconds);
        return `${resolution} · ${videoSizeLabel(scenoraCatalogRatioValue(model, config.size))} · ${duration}s`;
    }
    // 灰苗 huimiao：按模型目录实际提交值（分辨率由型号定，画幅/时长按白名单收敛）。
    if (isHuimiaovipVideoHost(resolveModelRequestConfig(config, model).baseUrl || "")) {
        const choices = videoResolutionChoicesFor(config);
        const resolution = choices.length === 1 ? choices[0].value : huimiaoResolutionValue(model, config.vquality);
        const duration = videoInfoForConfig(config).billingDurationConfigured ? Number(config.videoSeconds) : huimiaoDurationValue(model, config.videoSeconds);
        return `${resolution} · ${videoSizeLabel(huimiaoRatioValue(model, config.size))} · ${duration}s`;
    }
    // AiMasker：按 `capabilities` 实际提交值（分辨率档位受限、时长吸附到 durations）。
    if (isAimaskerVideoHost(resolveModelRequestConfig(config, model).baseUrl || "")) {
        const choices = videoResolutionChoicesFor(config);
        const resolution = choices.length === 1 ? choices[0].value : aimaskerResolutionValue(model, config.vquality);
        const duration = videoInfoForConfig(config).billingDurationConfigured ? Number(config.videoSeconds) : aimaskerDurationValue(model, config.videoSeconds);
        return `${resolution} · ${videoSizeLabel(aimaskerRatioValue(model, config.size))} · ${duration}s`;
    }
    // hfsyapi `sd-*`：分辨率由型号锁死（sd-2.5-flash-720-fixed → 720p），画幅/时长按白名单收敛。
    if (isHfsyapiHost(resolveModelRequestConfig(config, model).baseUrl || "") && isHfsyVideoCreateModel(model) && !isHfsyUpscaleModel(model)) {
        const spec = hfsyVideoSpec(model);
        const resolution = spec.resolution || normalizeVideoResolutionValue(config.vquality);
        const duration = videoInfoForConfig(config).billingDurationConfigured ? Number(config.videoSeconds) : snapHfsyDuration(spec, config.videoSeconds);
        return `${resolution} · ${videoSizeLabel(snapHfsyRatio(spec, config.size))} · ${duration}s`;
    }
    // 通联目录视频：同样按实际提交值（蓝精灵无画幅、冲锋号无分辨率）。
    if (isApipathVideoHost(resolveModelRequestConfig(config, model).baseUrl) && isApipathCatalogVideoModel(model)) {
        const parts: string[] = [];
        // 🔴 摘要必须和提交体同序同源：先定分辨率，再按它收敛画幅与时长
        // （月牙 720p 只到 10s；全分辨率 auto 只在 720p）。
        const choices = videoResolutionChoicesFor(config);
        const resolution = choices.length === 1 ? choices[0].value : apipathCatalogResolutionValue(model, config.vquality);
        if (resolution) parts.push(resolution);
        const ratio = apipathCatalogRatioValue(model, config.size, resolution);
        if (ratio) parts.push(videoSizeLabel(ratio));
        const duration = videoInfoForConfig(config).billingDurationConfigured ? Number(config.videoSeconds) : apipathCatalogDurationValue(model, config.videoSeconds, resolution);
        parts.push(`${duration}s`);
        return parts.join(" · ");
    }
    // aicost.me Seedance2.5：按型号白名单写摘要（AF/MM 固定 720p、时长夹到 4–30 / 5–30）。
    if (isAicostJsonVideoHost(resolveModelRequestConfig(config, model).baseUrl) && isAicostSeedance25VideoModel(model)) {
        const choices = videoResolutionChoicesFor(config);
        const resolution = choices.length === 1 ? choices[0].value : aicostSeedance25ResolutionValue(model, config.vquality);
        const duration = videoInfoForConfig(config).billingDurationConfigured ? Number(config.videoSeconds) : aicostSeedance25DurationValue(model, config.videoSeconds);
        return `${resolution} · ${videoSizeLabel(aicostSeedance25RatioValue(model, config.size))} · ${duration}s`;
    }
    // 星桥目录：按型号白名单写摘要（oy 4–15、ip/magi 4–30）。
    if (isXingqiaoVideoHost(resolveModelRequestConfig(config, model).baseUrl || "") && isXingqiaoCatalogVideoModel(model)) {
        const choices = videoResolutionChoicesFor(config);
        const resolution = choices.length === 1 ? choices[0].value : xingqiaoCatalogResolutionValue(model, config.vquality);
        const duration = videoInfoForConfig(config).billingDurationConfigured ? Number(config.videoSeconds) : xingqiaoCatalogDurationValue(model, config.videoSeconds);
        return `${resolution} · ${videoSizeLabel(xingqiaoCatalogRatioValue(model, config.size))} · ${duration}s`;
    }
    // 满血目录：duration/ratio/resolution 按 docs 白名单。
    if (isManxueVideoHost(resolveModelRequestConfig(config, model).baseUrl || "") && isManxueCatalogVideoModel(model)) {
        const choices = videoResolutionChoicesFor(config);
        const resolution = choices.length === 1 ? choices[0].value : manxueCatalogResolutionValue(model, config.vquality);
        const duration = videoInfoForConfig(config).billingDurationConfigured ? Number(config.videoSeconds) : manxueCatalogDurationValue(model, config.videoSeconds);
        return `${resolution} · ${videoSizeLabel(manxueCatalogRatioValue(model, config.size))} · ${duration}s`;
    }
    // Haoji：按目录白名单写摘要（快乐万 4–45、seedance-2.5 4–30、pixverse-v7 4–60）。
    if (shouldUseHaojiVideoAdapter(resolveModelRequestConfig(config, model).baseUrl || "", model)) {
        const choices = videoResolutionChoicesFor(config);
        const resolution = choices.length === 1 ? choices[0].value : haojiCatalogResolutionValue(model, config.vquality);
        const duration = videoInfoForConfig(config).billingDurationConfigured ? Number(config.videoSeconds) : haojiCatalogDurationValue(model, config.videoSeconds);
        return `${resolution} · ${videoSizeLabel(haojiCatalogRatioValue(model, config.size))} · ${duration}s`;
    }
    // 聚算 Hub 只有 544p / 768p 两档，摘要必须按「实际会被提交的档位」写。
    if (isJusuanhubMediaBaseUrl(resolveModelRequestConfig(config, model).baseUrl)) {
        return `${normalizeJusuanhubVideoQuality(config.vquality)}p · ${videoSizeLabel(config.size)} · ${videoSecondsLabel(config.videoSeconds)}`;
    }
    // H3 ComfyUI 系（work-fisher / seedance.nz）：摘要同样写「实际提交值」（720 → 768p / 1080 → 1088p）。
    const requestBaseUrl = resolveModelRequestConfig(config, model).baseUrl || "";
    if ((isWorkFisherVideoHost(requestBaseUrl) || isSeedanceVideoHost(requestBaseUrl)) && isWorkFisherH3ComfyuiModel(model)) {
        return `${normalizeWorkFisherResolution(config.vquality, model)} · ${videoSizeLabel(normalizeWorkFisherH3ComfyuiRatio(config.size))} · ${videoSecondsLabel(config.videoSeconds)}`;
    }
    const genericResolutionChoices = videoResolutionChoicesFor(config);
    const effectiveGenericResolution = genericResolutionChoices.length === 1 ? genericResolutionChoices[0].value : config.vquality;
    const base = `${videoResolutionLabel(effectiveGenericResolution)} · ${videoSizeLabel(config.size)} · ${videoSecondsLabel(config.videoSeconds)}`;
    if (isMinimaxH3FisherWorkflowId(model) || isWorkFisherLightAiAppId(model) || isMinimaxH3SingularityLightAiAppId(model)) {
        const instance = normalizeRunningHubInstanceType(config.videoRhInstanceType);
        const label = instance === "plus" ? "Plus" : instance === "ultra" ? "Ultra" : "Standard";
        return `${base} · ${label}`;
    }
    return base;
}

export function videoResolutionLabel(value: string) {
    if (/[竖横]|\(1:1\)/i.test(value || "")) return autodlH3ResolutionLabel(value);
    const normalized = normalizeVideoResolutionValue(value);
    if (/^2k$/i.test(normalized)) return "2K";
    if (/^1376$/i.test(normalized)) return "1376";
    if (/^4k$/i.test(normalized)) return "4K";
    return `${normalized}p`;
}

export function videoSizeLabel(value: string) {
    if (value === "adaptive" || value === "auto") return i18n.t("settingsPanels.video.adaptive");
    const size = normalizeVideoSizeValue(value);
    const option = sizeOptions.find((item) => item.value === size);
    return option ? i18n.t(`settingsPanels.video.sizes.${option.labelKey}`) : size;
}

export function videoSecondsLabel(value: string) {
    if (String(value).trim() === "-1") return i18n.t("settingsPanels.video.smart");
    return `${value || ""}s`.replace(/^s$/, "");
}

export function normalizeVideoSizeValue(value: string) {
    if (value === "auto" || value === "adaptive") return "auto";
    if (/^\d+:\d+$/.test(value || "")) return value;
    if (/^\d+x\d+$/i.test(value || "")) {
        const match = value.match(/^(\d+)x(\d+)$/i);
        if (!match) return "16:9";
        const width = Number(match[1]);
        const height = Number(match[2]);
        const ratio = width / Math.max(1, height);
        const presets = [
            { value: "21:9", ratio: 21 / 9 },
            { value: "16:9", ratio: 16 / 9 },
            { value: "4:3", ratio: 4 / 3 },
            { value: "1:1", ratio: 1 },
            { value: "3:4", ratio: 3 / 4 },
            { value: "9:16", ratio: 9 / 16 },
        ];
        return presets.reduce((best, item) => (Math.abs(Math.log(ratio) - Math.log(item.ratio)) < Math.abs(Math.log(ratio) - Math.log(best.ratio)) ? item : best)).value;
    }
    if (value === "1:1") return "1:1";
    if (["9:16", "2:3", "3:4"].includes(value)) return value === "2:3" ? "3:4" : value;
    if (["16:9", "3:2", "4:3", "21:9"].includes(value)) return value === "3:2" ? "16:9" : value;
    return "16:9";
}

export function normalizeVideoResolutionValue(value: string) {
    if (/[竖横]|\(1:1\)/i.test(value || "")) return normalizeAutodlH3Resolution(value).replace(/p.*$/, "") || "768";
    const raw = String(value || "").trim().toLowerCase();
    if (raw === "480p" || raw === "low") return "480";
    if (raw === "720p" || raw === "auto" || raw === "medium") return "720";
    if (raw === "900p" || raw === "900" || raw === "准高清" || raw === "mid") return "900";
    if (raw === "1080p" || raw === "hd") return "1080";
    if (raw === "2k" || raw === "1440" || raw === "1440p" || raw === "high") return "2k";
    if (raw === "1376" || raw === "1376p") return "1376";
    if (raw === "4k" || raw === "2160" || raw === "2160p") return "4k";
    return raw.replace(/p$/i, "") || "720";
}

function OptionPill({ selected, disabled = false, theme, onClick, children }: { selected: boolean; disabled?: boolean; theme: CanvasTheme; onClick: () => void; children: ReactNode }) {
    return (
        <button type="button" disabled={disabled} className="h-9 cursor-pointer rounded-full border px-1.5 text-[12px] transition hover:opacity-80 disabled:cursor-not-allowed disabled:opacity-35" style={{ background: "transparent", borderColor: selected ? theme.node.text : theme.node.stroke, color: theme.node.text }} onMouseDown={(event) => event.stopPropagation()} onClick={onClick}>
            {children}
        </button>
    );
}

function SettingGroup({ title, color, children }: { title: string; color: string; children: ReactNode }) {
    return (
        <div className="space-y-2.5">
            <div className="text-xs font-medium" style={{ color }}>
                {title}
            </div>
            {children}
        </div>
    );
}

function DimensionInput({ prefix, value, disabled, theme, onChange }: { prefix: string; value: number; disabled: boolean; theme: CanvasTheme; onChange: (value: number | null) => void }) {
    return (
        <label className="flex h-9 overflow-hidden rounded-xl text-sm" style={{ background: theme.node.fill, color: theme.node.text, opacity: disabled ? 0.55 : 1 }}>
            <span className="grid w-9 place-items-center" style={{ color: theme.node.muted }}>
                {prefix}
            </span>
            <input type="number" min={1} disabled={disabled} className="min-w-0 flex-1 bg-transparent px-2 outline-none [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none" value={value || ""} onChange={(event) => onChange(Number(event.target.value) || null)} onMouseDown={(event) => event.stopPropagation()} />
        </label>
    );
}

function NumberInput({ value, min, max, theme, onChange, onCommit }: { value: string; min: number; max: number; theme: CanvasTheme; onChange: (value: string) => void; onCommit?: (value: string) => void }) {
    const commit = (event: FocusEvent<HTMLInputElement> | KeyboardEvent<HTMLInputElement>) => {
        onCommit?.(event.currentTarget.value);
    };

    return (
        <input
            type="number"
            min={min}
            max={max}
            className="h-9 rounded-full border bg-transparent px-3 text-center text-sm outline-none [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
            style={{ borderColor: theme.node.stroke, color: theme.node.text, WebkitTextFillColor: theme.node.text }}
            value={value}
            onChange={(event) => onChange(event.target.value)}
            onBlur={commit}
            onKeyDown={(event) => {
                if (event.key === "Enter") {
                    event.preventDefault();
                    commit(event);
                    event.currentTarget.blur();
                }
            }}
            onMouseDown={(event) => event.stopPropagation()}
        />
    );
}

function SizePreview({ width, height, color }: { width: number; height: number; color: string }) {
    if (!width || !height) return null;
    const longSide = Math.max(width, height);
    const previewWidth = Math.max(10, Math.round((width / longSide) * 26));
    const previewHeight = Math.max(10, Math.round((height / longSide) * 26));
    return <span className="rounded-[3px] border-2" style={{ width: previewWidth, height: previewHeight, borderColor: color }} />;
}

function readSizeDimensions(size: string) {
    if (size === "auto") return { width: 0, height: 0 };
    const ratioMatch = size.match(/^(\d+):(\d+)$/);
    if (ratioMatch) {
        const widthRatio = Number(ratioMatch[1]);
        const heightRatio = Number(ratioMatch[2]);
        if (widthRatio >= heightRatio) return { width: 1280, height: Math.max(1, Math.round((1280 * heightRatio) / widthRatio)) };
        return { width: Math.max(1, Math.round((1280 * widthRatio) / heightRatio)), height: 1280 };
    }
    const match = size.match(/^(\d+)x(\d+)$/i);
    return { width: Number(match?.[1]) || 1280, height: Number(match?.[2]) || 720 };
}
