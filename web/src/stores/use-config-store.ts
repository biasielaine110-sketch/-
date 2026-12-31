import { useMemo } from "react";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { nanoid } from "nanoid";

import i18n from "@/i18n";
import { normalizePinnedStyleTemplateIds, registerCustomStyleTemplates, type CanvasStyleTemplate } from "@/constant/style-templates";
import { DEFAULT_MOCHIANI_PREFERENCE, type MochianiPreference } from "@/constant/mochiani-video";
import { defaultTextPrompts, h3PromptOptimizerEntry, normalizeTextPrompts, type TextPromptEntry } from "@/constant/text-prompt-library";
import { normalizeSunoVersionValue } from "@/lib/audio-generation";
import { isNativeComfyUiBaseUrl, parseComfyApiWorkflow } from "@/lib/comfyui-native";
import { isMioraQueueBaseUrl } from "@/lib/miora-queue";
// model-family 对 store 只有 `import type`，运行时无环；标色清洗放在这里，导入配置也一起过一遍。
import { normalizeFamilyColors, normalizeRouteColors } from "@/lib/canvas/model-family";
import { canEditSystemConfig, isBillingCatalogReady } from "@/lib/billing-runtime";

export type { TextPromptEntry };

export type ApiCallFormat = "openai" | "gemini";
export type ApiTransport = "direct" | "proxy";
export type ModelCapability = "image" | "video" | "text" | "audio";
export type ReasoningEffort = "auto" | "low" | "medium" | "high" | "xhigh";

/** 计价单位：按次 / 按秒 / 按张 / 按百万 token。旧数据里的 per_1k_tokens 会在归一化时换成 M。 */
export type ModelPriceUnit = "per_call" | "per_second" | "per_image" | "per_1k_tokens" | "per_1m_tokens";

/**
 * 手工填的模型单价（用户 2026-12-07 要求）。
 *
 * 来源就是「渠道编辑器里手填一次」——不要试图从各门户 `/api/models` 自动同步：
 * 每个渠道的 `price_rule` 字段都不一样（apipath / 灰苗 / hfsy / aicost / 聚算各一套），
 * 而且自动同步会覆盖用户手动改过的值。只在 `amount > 0` 时持久化。
 */
export type ChannelModelPrice = {
    amount: number;
    unit: ModelPriceUnit;
    /** 默认人民币；个别渠道按「点」计价时可以写 `"灵点"` 这种自定义单位名。 */
    currency?: string;
    /** 分辨率价高于默认价时，选择器显示区间上限。 */
    amountMax?: number;
    /** 按分辨率覆盖的单价；缺省档位回落到 `amount`。 */
    byResolution?: Record<string, number>;
    /** 对话输出单价（积分 / 1M tokens）；缺省时与 `amount` 同价。 */
    outputAmount?: number;
};

/**
 * 生视频模型手填规格（选择器展示用；不参与上游提交）。
 * 空字段会回退到已适配目录的默认值（见 `resolveVideoModelInfo`）。
 */
export type ChannelModelVideoInfo = {
    /** 如 `720p` / `480p·720p·1080p` */
    resolution?: string;
    /** 如 `4–45s` */
    duration?: string;
    /** 各分辨率可生成的时长；缺省档位回落到 `duration`。 */
    durationByResolution?: Record<string, string>;
    /** 如 `16:9 · 9:16 · 1:1` */
    ratios?: string;
    /** 生成耗时备注，如 `约 3–8 分钟`（仅手填） */
    eta?: string;
    /** 其它备注 */
    note?: string;
};

export type BillingVideoInfo = {
    /** 管理员模型积分价界面配置的权威视频时长规格。 */
    resolution?: string;
    duration?: string;
    durationByResolution?: Record<string, string>;
};

export type BillingImageInfo = {
    /** 管理员模型积分价界面配置的权威图片分辨率，如 `1k·2k`。 */
    resolution?: string;
};

export type ChannelModel = {
    name: string;
    /** Name shown on the canvas. Empty means the external model name. Never sent as the API model. */
    canvasName?: string;
    /**
     * 手工归并键：把「不同渠道里的同一个模型、但叫法不同」并成一行。
     *
     * 默认归并走 `modelFamilyKey(name)`（只吃大小写与分隔符差异，不会把 wan-3 和 wan-3.0 合掉）。
     * 只有遇到真别名（如某渠道叫 `wan_3.0_v2`）时才需要填这个字段覆盖。
     */
    family?: string;
    capability: ModelCapability;
    /** Per-model protocol; falls back to the channel default when omitted. */
    apiFormat?: ApiCallFormat;
    /**
     * Independent API group for this single model ("模型独立 API").
     *
     * Every field is independently optional and falls back to the channel API, so a model only
     * overrides the parts it actually needs. Leaving all four empty is the default and means
     * "this model uses the unified channel API". As soon as one is set, that model's requests are
     * sent with its own endpoint / key / transport while its siblings in the same channel keep
     * using the channel values. Resolution order: model → channel → global Preferences.
     */
    baseUrl?: string;
    apiKey?: string;
    /** Ordered backup keys for the model's own API. Ignored while the model has no own key. */
    apiKeys?: string[];
    apiTransport?: ApiTransport;
    script?: string;
    /** 手工填的单价；只有 `amount > 0` 才持久化（见 `normalizeModelPrice`）。 */
    price?: ChannelModelPrice;
    /** 生视频规格摘要（选择器展示；不作为管理员积分时长约束）。 */
    videoInfo?: ChannelModelVideoInfo;
    /** 管理员模型积分价界面发布的权威视频规格，普通用户节点和请求校验只读此字段。 */
    billingVideoInfo?: BillingVideoInfo;
    /** 管理员模型积分价界面发布的权威图片分辨率，普通用户节点和请求校验只读此字段。 */
    billingImageInfo?: BillingImageInfo;
    /** When false the model stays in the channel but is hidden from pickers. Defaults to true. */
    enabled?: boolean;
};

export type ModelChannel = {
    id: string;
    name: string;
    baseUrl: string;
    apiKey: string;
    apiFormat: ApiCallFormat;
    models: ChannelModel[];
    /** When false the whole channel is hidden from model pickers. Defaults to true. */
    enabled?: boolean;
    /**
     * Per-channel API transport. When omitted, the global Preferences `apiTransport` applies.
     * Use `direct` for rented ComfyUI / seetacloud hosts that expose CORS so uploads skip the
     * Cloudflare Pages edge (HTTP 522 on :8443).
     */
    apiTransport?: ApiTransport;
    /**
     * Additional API keys for the same provider. When a key hits a "balance exhausted"
     * error the request automatically retries with the next key. `apiKey` is kept equal to
     * `apiKeys[0]` for backward compatibility with every `config.apiKey` reader downstream.
     */
    apiKeys?: string[];
};

export type ImageQuickToolsPreference = {
    ids: string[];
    showLabels: boolean;
};

export type AiConfig = {
    /** Selected published channel for server-side billing proxy credential routing. */
    channelId?: string;
    /** Per-generation billing job; injected into upstream proxy requests, never persisted. */
    billingJobId?: string;
    channelMode: "remote" | "local";
    baseUrl: string;
    apiKey: string;
    /** Ordered backup keys for the active channel (random pick per call; auto-switch when a key is refused). */
    apiKeys?: string[];
    apiFormat: ApiCallFormat;
    channels: ModelChannel[];
    model: string;
    imageModel: string;
    videoModel: string;
    textModel: string;
    audioModel: string;
    audioVoice: string;
    audioFormat: string;
    audioSpeed: string;
    audioInstructions: string;
    sunoVersion: string;
    sunoCustom: string;
    sunoInstrumental: string;
    sunoTitle: string;
    sunoStyle: string;
    sunoVocalGender: string;
    videoSeconds: string;
    /** Megapixels for workflows exposing a ResolutionSelector (MiniMax H3 story); empty = workflow default. */
    videoResolution: string;
    vquality: string;
    videoGenerateAudio: string;
    videoWatermark: string;
    /** 生成后自动切掉画面底部字幕带（H3/Fisher 会把字幕烧进画面，图里无字幕节点可关）。 */
    videoCropSubtitles: string;
    /** ComfyUI video sampling steps (BasicScheduler.steps). */
    videoSteps: string;
    /** MiniMax H3 reference image sizing (match / max). */
    videoRefImageSize: string;
    /** ComfyUI sampler name (KSamplerSelect.sampler_name). */
    videoSamplerName: string;
    /** ComfyUI scheduler (BasicScheduler.scheduler). */
    videoScheduler: string;
    /** U30/U35 seed mode: `random` per run, or `fixed` with `videoSeed`. */
    videoSeedMode: string;
    /** Fixed seed when `videoSeedMode` is `fixed` (default matches U24 V927 authored seed). */
    videoSeed: string;
    /**
     * DualClock (H3-video / u24_v927) when canvas audio is connected:
     * DualClock: `lock_source` (default) or `reference_only`.
     */
    videoAudioMode: string;
    /**
     * Work-Fisher RH pipeline mode: `video` | `character` | `scene` | `multiview`.
     * Only honored for Fisher workflow ids（`isMinimaxH3FisherWorkflow`）。
     */
    videoFisherMode: string;
    /**
     * Work-Fisher 风格 LoRA（279 `MysticXXX_MMH3-V1`）权重：`"0"` = 关（默认）。
     * 这支 LoRA 带韩剧素材先验（韩语人声、硬字幕、自编台词），归零后才是干净的中文 H3。
     * Only Fisher workflow ids read it.
     */
    videoFisherLoraStrength: string;
    /**
     * Work-Fisher 是否把 `视觉风格：…` 那一行的**值**提交给模型：`"on"` = 提交，其余（默认 `"off"`）= 整行不发。
     *
     * 整行不发是 2026-10-25 第八次报障的修法（H3 会把那段中文当旁白念出来）。这个开关是给用户
     * 自己做 A/B 的口子：打开后风格文字重新影响画面，但「被念」的风险同时回来。
     * Only Fisher workflow ids read it（`isMinimaxH3FisherWorkflow`）。
     */
    videoFisherStyleFields: string;
    /**
     * RunningHub 机器档位（提交体 `instanceType`）：`default`(Standard/推荐) | `plus` | `ultra`。
     * Fisher / 轻量 AI App 面板可切换；其它模型忽略。
     */
    videoRhInstanceType: string;
    /**
     * MJ 风格工作流 V2.0 LoRA 味型：`strong` | `standard` | `light` | `off`.
     * Only the 2112477095216926722 / 2112477039575003138 id pair reads it (it scales the two
     * MJ LoRAs); every other model ignores the field.
     */
    mjFlavor: string;
    systemPrompt: string;
    /**
     * Cursor Agent API Key（Dashboard → API Keys）。仅用于画布选「Cursor Agent」时走本机 SDK 桥。
     */
    cursorApiKey: string;
    /** Cursor Agent 模型 id，默认 composer-2.5。 */
    cursorAgentModel: string;
    reasoningEffort: ReasoningEffort;
    /** direct = browser→API (no Vercel 60s cap); proxy = via /api/proxy for CORS. */
    apiTransport: ApiTransport;
    models: string[];
    quality: string;
    size: string;
    background: string;
    count: string;
    /** Midjourney Imagine version: 8.2 / 8.1 / 7 / 6.1 / 5.2 / 5.1 / niji7 / niji6. */
    mjVersion: string;
    canvasImageCount: string;
    textPrompts: TextPromptEntry[];
    /** Image node quick-toolbar visibility + order (also used by image context menu). */
    imageQuickTools: ImageQuickToolsPreference;
    /** Canvas blank create-menu button order. */
    nodeCreateMenuOrder: string[];
    /** Image node right-click menu button order. */
    imageContextMenuOrder: string[];
    /**
     * 用户自己加的**风格模板**（内置 45 条在 `constant/style-templates.ts` 里，不进配置）。
     *
     * 放在 `AiConfig` 里是为了「跟着导出配置一起走」：`exportAppConfig` 原样导出整个 config，
     * 导入时 `...imported` 自然覆盖，不用再给配置文件加字段（用户 2026-11-09 第 04 条）。
     * 内置模板**不可删改**，只能新增 / 编辑 / 删除这里的条目（判据 `isBuiltinStyleTemplate`）。
     */
    customStyleTemplates?: CanvasStyleTemplate[];
    /**
     * 风格模板的**置顶列表**（用户 2026-11-11 第 03 条：「同时也添加置顶功能，这样我可以把
     * 常用的风格模板置顶」）。存 id、按下标即展示顺序；内置与自定义都能置顶。
     *
     * 与 `customStyleTemplates` 一样放在 `AiConfig` 里 → 跟着导出配置一起走。
     */
    pinnedStyleTemplateIds?: string[];
    /**
     * **模型族标色**（用户 2026-12-07：「在生图和生视频节点选择模型时，能对某个模型的字体
     * 手动给颜色，好分辨哪个是标注过的」）。
     *
     * key = `ModelFamily.key`（`capability::familyKey`），value = `#rrggbb`；只影响模型选择器里
     * 的字色，**不参与路由 / 计费 / 健康检查**。放在 `AiConfig` 里是为了跟着导出配置一起走
     * （与 `customStyleTemplates` / `pinnedStyleTemplateIds` 同一口径）。
     */
    modelFamilyColors?: Record<string, string>;
    /**
     * **单条线路标色**（用户 2026-12-07 二次修正：「我不是要整组模型标色，我是要单独的分类或者
     * 单独的模型标色」）。
     *
     * key = `capability::channelId::modelName`（`modelRouteColorKey` 生成），value = `#rrggbb`。
     * 🔴 显示优先级 **线路色 > 族色**（`resolveModelColor`）：同一个模型在不同渠道价差很大时，
     * 用户常常只想标其中一家，族色必须能被线路色压住。
     */
    modelRouteColors?: Record<string, string>;
    /**
     * **MochiAni 生视频的偏好**（用户 2026-11-10 第 03 条）。
     *
     * 铺链路建 MochiAni 节点时，模型 / 渠道 / 生成模式 / 画幅 / 参数就取这里的值 ——
     * 否则用户每铺一段都要在节点窗口里重挑一遍模型与线路。
     * 结构见 `constant/mochiani-video.ts` 的 `MochianiPreference`；读的时候一律走
     * `resolveMochianiPreference()`（持久化是浅合并，老配置可能没有这个键 / 只有半个对象）。
     */
    mochiani?: MochianiPreference;
};

export type ConfigTabKey = "channels" | "preferences" | "skills" | "agents" | "backup";

export const CONFIG_STORE_KEY = "infinite-canvas:ai_config_store";
const CHANNEL_MODEL_SEPARATOR = "::";
const OPENAI_BASE_URL = "https://api.openai.com";
const GEMINI_BASE_URL = "https://generativelanguage.googleapis.com";

/** Local WorkBuddy ImageGen / VideoGen via Vite /api/miora file queue (no API key). */
export const WORKBUDDY_CHANNEL_ID = "workbuddy";

/** 画布 AI 对话里的 Cursor Agent 哨兵模型（经本机 `/api/cursor-agent` 桥接，扣 Cursor 额度）。 */
export const CURSOR_AGENT_CHANNEL_ID = "cursor";
export const CURSOR_AGENT_MODEL_NAME = "agent";
export const CURSOR_AGENT_MODEL_ID = `${CURSOR_AGENT_CHANNEL_ID}${CHANNEL_MODEL_SEPARATOR}${CURSOR_AGENT_MODEL_NAME}`;

export function isCursorAgentModel(value: string | undefined | null) {
    return String(value || "").trim() === CURSOR_AGENT_MODEL_ID;
}

export function createWorkbuddyChannel(): ModelChannel {
    return {
        id: WORKBUDDY_CHANNEL_ID,
        name: "WorkBuddy",
        baseUrl: "/api/miora",
        apiKey: "",
        apiFormat: "openai",
        apiTransport: "direct",
        models: [
            { name: "ImageGen", canvasName: "WorkBuddy 生图", capability: "image" },
            { name: "VideoGen", canvasName: "WorkBuddy 生视频", capability: "video" },
        ],
    };
}

export const defaultConfig: AiConfig = {
    channelMode: "local",
    baseUrl: OPENAI_BASE_URL,
    apiKey: "",
    apiFormat: "openai",
    channels: [
        {
            id: "default",
            name: i18n.t("config.channels.defaultName"),
            baseUrl: OPENAI_BASE_URL,
            apiKey: "",
            apiFormat: "openai",
            models: [
                { name: "gpt-image-2", capability: "image" },
                { name: "grok-imagine-video", capability: "video" },
                { name: "gpt-5.5", capability: "text" },
                { name: "gpt-4o-mini-tts", capability: "audio" },
            ],
        },
        createWorkbuddyChannel(),
    ],
    model: "default::gpt-image-2",
    imageModel: "default::gpt-image-2",
    videoModel: "default::grok-imagine-video",
    textModel: "default::gpt-5.5",
    audioModel: "default::gpt-4o-mini-tts",
    modelFamilyColors: {},
    modelRouteColors: {},
    audioVoice: "alloy",
    audioFormat: "mp3",
    audioSpeed: "1",
    audioInstructions: "",
    sunoVersion: "v6",
    sunoCustom: "false",
    sunoInstrumental: "false",
    sunoTitle: "",
    sunoStyle: "",
    sunoVocalGender: "",
    // Empty means use the selected model's maximum supported duration in the video panel.
    videoSeconds: "",
    videoResolution: "",
    vquality: "720",
    videoGenerateAudio: "true",
    videoWatermark: "false",
    // 2026-10-26 用户要求：去字幕默认**关**（原来 `"true"` = fill，等于所有人都被默认裁了一刀）。
    // 具体档位见 `normalizeSubtitleCropMode`：fill / crop / blur / false。
    videoCropSubtitles: "false",
    videoSteps: "40",
    videoRefImageSize: "max",
    videoSamplerName: "dpmpp_2m",
    videoScheduler: "karras",
    videoSeedMode: "fixed",
    videoSeed: "19960422",
    videoAudioMode: "lock_source",
    videoFisherMode: "video",
    videoFisherLoraStrength: "0",
    videoFisherStyleFields: "off",
    videoRhInstanceType: "default",
    mjFlavor: "standard",
    systemPrompt: "",
    cursorApiKey: "",
    cursorAgentModel: "composer-2.5",
    reasoningEffort: "auto",
    // Default via same-origin proxy — most relay APIs block browser CORS.
    apiTransport: "proxy",
    models: ["default::gpt-image-2", "default::grok-imagine-video", "default::gpt-5.5", "default::gpt-4o-mini-tts"],
    quality: "medium",
    size: "2048x1152",
    background: "",
    count: "1",
    mjVersion: "8.1",
    canvasImageCount: "1",
    textPrompts: defaultTextPrompts.map((item) => ({ ...item })),
    imageQuickTools: { ids: [], showLabels: false },
    nodeCreateMenuOrder: [],
    imageContextMenuOrder: [],
    // 默认没有置顶项（用户自己置顶后才写入）。
    pinnedStyleTemplateIds: [],
    // MochiAni 偏好默认全空（= 节点窗口里让用户自己挑模型）；画幅按 MochiAni 面板的默认 9:16。
    mochiani: { ...DEFAULT_MOCHIANI_PREFERENCE, params: {} },
};

type ConfigStore = {
    config: AiConfig;
    isConfigOpen: boolean;
    /** 普通用户的独立「个人偏好」弹窗开关（不依赖管理员配置权限）。 */
    isUserPreferencesOpen: boolean;
    configTab: ConfigTabKey;
    shouldPromptContinue: boolean;
    updateConfig: <K extends keyof AiConfig>(key: K, value: AiConfig[K]) => void;
    isAiConfigReady: (config: AiConfig, model: string) => boolean;
    openConfigDialog: (shouldPromptContinue?: boolean, tab?: ConfigTabKey) => void;
    /** 打开偏好设置：管理员走完整配置面板，普通用户走独立的个人偏好弹窗。 */
    openPreferencesDialog: () => void;
    setConfigDialogOpen: (isOpen: boolean) => void;
    setUserPreferencesOpen: (isOpen: boolean) => void;
    clearPromptContinue: () => void;
};

const VIDEO_KEYWORDS = ["video", "sora", "veo", "kling", "wan", "hailuo", "upscaler", "minimax", "h3", "lightx2v", "comfy"];
const AUDIO_KEYWORDS = ["audio", "tts", "speech", "voice", "music", "sound", "suno"];
const IMAGE_KEYWORDS = ["seedream", "gpt-image", "image", "dall-e", "dalle", "imagen", "flux", "sdxl", "stable-diffusion", "midjourney"];

export function boolConfig(value: string, fallback: boolean) {
    return value ? value === "true" : fallback;
}

/** Preferred chat/text model when present in any channel (e.g. deepseek-flash). */
const PREFERRED_TEXT_MODEL_NAMES = ["deepseek-flash"];
const LEGACY_IMAGE_QUICK_TOOLS_KEY = "canvas-image-quick-tools-v10";

function readLegacyStringArray(storageKey: string): string[] {
    try {
        const raw = window.localStorage.getItem(storageKey);
        if (!raw) return [];
        const parsed = JSON.parse(raw) as unknown;
        if (!Array.isArray(parsed)) return [];
        return parsed.filter((item): item is string => typeof item === "string" && Boolean(item.trim()));
    } catch {
        return [];
    }
}

function readLegacyImageQuickTools(): ImageQuickToolsPreference {
    try {
        const raw = window.localStorage.getItem(LEGACY_IMAGE_QUICK_TOOLS_KEY);
        if (!raw) return { ids: [], showLabels: false };
        const parsed = JSON.parse(raw) as unknown;
        if (Array.isArray(parsed)) return { ids: parsed.filter((item): item is string => typeof item === "string"), showLabels: false };
        if (!parsed || typeof parsed !== "object") return { ids: [], showLabels: false };
        const data = parsed as Partial<ImageQuickToolsPreference>;
        return {
            ids: Array.isArray(data.ids) ? data.ids.filter((item): item is string => typeof item === "string") : [],
            showLabels: data.showLabels === true,
        };
    } catch {
        return { ids: [], showLabels: false };
    }
}

function normalizeStringIdList(value: unknown): string[] {
    if (!Array.isArray(value)) return [];
    const seen = new Set<string>();
    const result: string[] = [];
    for (const item of value) {
        if (typeof item !== "string" || !item.trim() || seen.has(item)) continue;
        seen.add(item);
        result.push(item);
    }
    return result;
}

function normalizeImageQuickToolsPreference(value: unknown): ImageQuickToolsPreference {
    if (!value || typeof value !== "object") return { ids: [], showLabels: false };
    const data = value as Partial<ImageQuickToolsPreference>;
    return {
        ids: normalizeStringIdList(data.ids),
        showLabels: data.showLabels === true,
    };
}

/** Best-effort default capability for a freshly fetched model name; user can override in the channel editor. */
export function guessCapability(name: string): ModelCapability {
    const value = name.toLowerCase();
    if (VIDEO_KEYWORDS.some((keyword) => value.includes(keyword))) return "video";
    if (AUDIO_KEYWORDS.some((keyword) => value.includes(keyword))) return "audio";
    if (IMAGE_KEYWORDS.some((keyword) => value.includes(keyword))) return "image";
    return "text";
}

export function isChannelModelEnabled(model: Pick<ChannelModel, "enabled">) {
    return model.enabled !== false;
}

export function isChannelEnabled(channel: Pick<ModelChannel, "enabled">) {
    return channel.enabled !== false;
}

export function findPreferredModelOption(channels: ModelChannel[], capability: ModelCapability, preferredNames: string[]) {
    for (const preferred of preferredNames) {
        for (const channel of channels) {
            if (!isChannelEnabled(channel)) continue;
            const model = channel.models.find((item) => item.name === preferred && item.capability === capability && isChannelModelEnabled(item));
            if (model) return encodeChannelModel(channel.id, model.name);
        }
    }
    return "";
}

function findChannelModel(config: AiConfig, value: string): { channel: ModelChannel; model: ChannelModel } | null {
    const decoded = decodeChannelModel(value);
    const name = decoded?.model || value;
    const channel = decoded ? config.channels.find((item) => item.id === decoded.channelId) : config.channels.find((item) => item.models.some((model) => model.name === name));
    const model = channel?.models.find((item) => item.name === name);
    return channel && model ? { channel, model } : null;
}

export function modelCapabilityOf(config: AiConfig, value: string): ModelCapability | undefined {
    return findChannelModel(config, value)?.model.capability;
}

export function modelMatchesCapability(config: AiConfig, value: string, capability?: ModelCapability) {
    if (!capability) return true;
    return modelCapabilityOf(config, value) === capability;
}

export function resolveModelForCapability(config: AiConfig, currentModel: string | undefined, capability: ModelCapability) {
    const defaultModel = capability === "image" ? config.imageModel : capability === "video" ? config.videoModel : capability === "audio" ? config.audioModel : config.textModel;
    const fallbackModel = capability === "image" ? defaultConfig.imageModel : capability === "video" ? defaultConfig.videoModel : capability === "audio" ? defaultConfig.audioModel : defaultConfig.textModel;
    const selectable = selectableModelsByCapability(config, capability);
    // Cursor Agent 是 ModelPicker extraOptions 哨兵，不在渠道表里，必须原样保留。
    if (capability === "text" && currentModel && isCursorAgentModel(currentModel)) return currentModel;
    if (currentModel && selectable.includes(currentModel)) return currentModel;
    if (defaultModel && selectable.includes(defaultModel)) return defaultModel;
    /**
     * 偏好里**显式选过**的默认模型，即便 `capability` 靠名字猜错了，也要用它。
     *
     * 否则会出现一类极难自查的「不同步」：偏好面板直接绑 `config.imageModel` 显示，所以那边
     * 明明白白写着 A；但这里因为 A 的名字被 `guessCapability` 猜成文本 / 视频，不在 image 的
     * 候选里，就静默回落成 `selectable[0]` —— 于是脚本分镜表批量生图（以及所有生图入口）
     * 实际用的是 B。只要求「模型真实存在 + 渠道启用 + 模型启用」，能力判断不参与。
     */
    if (defaultModel) {
        const entry = findChannelModel(config, defaultModel);
        if (entry && isChannelEnabled(entry.channel) && isChannelModelEnabled(entry.model)) return defaultModel;
    }
    if (capability === "text") {
        const preferred = findPreferredModelOption(config.channels, "text", PREFERRED_TEXT_MODEL_NAMES);
        if (preferred && selectable.includes(preferred)) return preferred;
    }
    return selectable[0] || fallbackModel;
}

function resolvePersistedTextModel(config: Partial<AiConfig>, channels: ModelChannel[]) {
    const preferred = findPreferredModelOption(channels, "text", PREFERRED_TEXT_MODEL_NAMES);
    const current = normalizeModelOptionValue(config.textModel || config.model, channels);
    if (preferred && (!current || modelOptionName(current) === "gpt-5.5")) return preferred;
    return current || preferred || "";
}

export function selectableModelsByCapability(config: AiConfig, capability?: ModelCapability) {
    return config.channels.flatMap((channel) => {
        if (!isChannelEnabled(channel)) return [];
        return channel.models
            .filter((model) => isChannelModelEnabled(model) && (!capability || model.capability === capability))
            .map((model) => encodeChannelModel(channel.id, model.name));
    });
}

/** The user script (if any) attached to a model; empty string means use the system default call. */
export function resolveModelScript(config: AiConfig, value: string) {
    return findChannelModel(config, value)?.model.script?.trim() || "";
}

function isAiConfigReady(config: AiConfig, model: string) {
    if (!model.trim()) return false;
    // Cursor Agent：只认偏好里的 cursorApiKey（或服务端 CURSOR_API_KEY 兜底由桥处理；前端仍要求填 Key）。
    if (isCursorAgentModel(model)) return Boolean(String(config.cursorApiKey || "").trim());
    // Resolve through the model's own API group first: an independent-API model can be ready
    // (or not) independently of the channel's unified endpoint/key.
    const request = resolveModelRequestConfig(config, model);
    if (!request.baseUrl.trim()) return false;
    // Native ComfyUI often has no auth token (or key embedded in RunningHub proxy URL).
    const script = resolveModelScript(config, model);
    if (isNativeComfyUiBaseUrl(request.baseUrl) || parseComfyApiWorkflow(script)) return true;
    // WorkBuddy local queue uses built-in ImageGen / VideoGen — no API key.
    if (isMioraQueueBaseUrl(request.baseUrl)) return true;
    if (request.apiKey.trim()) return true;
    // 普通用户拿不到 Key：渠道和模型由服务端目录下发，真正调用时由代理注入管理员 Key。
    return isBillingCatalogReady() && Boolean(request.baseUrl.trim());
}

let billingChannelSnapshot: ModelChannel[] | null = null;

function modelDefaults(config: Partial<AiConfig>) {
    const value = (v: unknown) => typeof v === "string" ? v : "";
    return {
        imageModel: value(config.imageModel), videoModel: value(config.videoModel),
        textModel: value(config.textModel), audioModel: value(config.audioModel),
    };
}

let localDefaults: ReturnType<typeof modelDefaults> | null = null;
let preferenceOwner: string | null = null;
let stopSavingDefaults: (() => void) | undefined;

/** 旧版共享选择归本机配置。普通账户的默认模型改由管理员目录同步，不再各存一份。 */
export function switchModelPreferences(userId: string | null) {
    if (preferenceOwner === userId) return;
    stopSavingDefaults?.();
    stopSavingDefaults = undefined;
    preferenceOwner = userId;
    const original = localDefaults ?? modelDefaults(useConfigStore.getState().config);
    localDefaults = userId === null ? null : original;
    if (userId === null) {
        useConfigStore.setState(({ config }) => ({ config: { ...config, ...original } }));
    }
}

/** 普通账户应用管理员下发的默认模型；未播种（null）时保持现状。 */
export function applySyncedModelPreferences(prefs: Partial<AiConfig> | null | undefined) {
    if (!prefs || typeof prefs !== "object") return;
    const next = modelDefaults(prefs);
    useConfigStore.setState(({ config }) => ({ config: { ...config, ...next } }));
}

export function readModelPreferences(config: Partial<AiConfig> = useConfigStore.getState().config) {
    return modelDefaults(config);
}

export function snapshotChannelsForBilling() {
    if (!billingChannelSnapshot) billingChannelSnapshot = useConfigStore.getState().config.channels;
}

export function restoreChannelsFromBillingSnapshot() {
    if (!billingChannelSnapshot) return;
    useConfigStore.getState().updateConfig("channels", billingChannelSnapshot);
    billingChannelSnapshot = null;
}

export const useConfigStore = create<ConfigStore>()(
    persist(
        (set, get) => ({
            config: defaultConfig,
            isConfigOpen: false,
            isUserPreferencesOpen: false,
            configTab: "channels",
            shouldPromptContinue: false,
            updateConfig: (key, value) =>
                set((state) => ({
                    config: {
                        ...state.config,
                        [key]: value,
                    },
                })),
            isAiConfigReady: (config, model) => isAiConfigReady(config, model),
            openConfigDialog: (shouldPromptContinue = false, configTab = "channels") => {
                if (!canEditSystemConfig()) {
                    // 普通用户不能改站点渠道，但「模型未就绪」这类提示应把他带到个人偏好去选默认模型。
                    if (shouldPromptContinue) set({ isUserPreferencesOpen: true });
                    return;
                }
                set({ isConfigOpen: true, shouldPromptContinue, configTab });
            },
            openPreferencesDialog: () => {
                if (canEditSystemConfig()) {
                    set({ isConfigOpen: true, shouldPromptContinue: false, configTab: "preferences" });
                    return;
                }
                set({ isUserPreferencesOpen: true });
            },
            setConfigDialogOpen: (isConfigOpen) => set({ isConfigOpen }),
            setUserPreferencesOpen: (isUserPreferencesOpen) => set({ isUserPreferencesOpen }),
            clearPromptContinue: () => set({ shouldPromptContinue: false }),
        }),
        {
            name: CONFIG_STORE_KEY,
            version: 8,
            partialize: (state) => ({
                // 🔴 持久化永远写「当前生效的 channels」。以前这里在普通用户登录期间写
                // billingChannelSnapshot（登录前的本地旧渠道），导致刷新后 rehydrate 出的
                // channels 里没有服务端目录模型 → merge 里 normalizeModelOptionValue 把用户
                // 偏好选的目录模型清成 "" → 「个人偏好一刷新就复原」。快照只留在内存里
                // （退出登录时 restoreChannelsFromBillingSnapshot 恢复），不进 localStorage。
                config: localDefaults ? { ...state.config, ...localDefaults } : state.config,
            }),
            migrate: (persisted, version) => {
                const state = (persisted || {}) as Partial<ConfigStore> & { config?: Partial<AiConfig> };
                // v1 briefly defaulted apiTransport to "direct", which broke CORS for most relays.
                if (version < 2 && state.config) {
                    state.config = { ...state.config, apiTransport: "proxy" };
                }
                // v3: prefer deepseek-flash as the default chat/text model when available.
                if (version < 3 && state.config) {
                    state.config = { ...state.config, textModel: "" };
                }
                // v4: seed text-node prompt library defaults when missing.
                if (version < 4 && state.config && !Array.isArray(state.config.textPrompts)) {
                    state.config = { ...state.config, textPrompts: defaultTextPrompts.map((item) => ({ ...item })) };
                }
                // v5: fold canvas menu / quick-tool order into exportable config (migrate from localStorage).
                if (version < 5 && state.config) {
                    state.config = {
                        ...state.config,
                        imageQuickTools: state.config.imageQuickTools || readLegacyImageQuickTools(),
                        nodeCreateMenuOrder: Array.isArray(state.config.nodeCreateMenuOrder) ? state.config.nodeCreateMenuOrder : readLegacyStringArray("canvas-node-create-menu-order-v1"),
                        imageContextMenuOrder: Array.isArray(state.config.imageContextMenuOrder) ? state.config.imageContextMenuOrder : readLegacyStringArray("canvas-image-context-menu-order-v1"),
                    };
                }
                // v6: Midjourney default version moved from 6.1 to 8.1. Keep any other explicit choice.
                if (version < 6 && state.config && (!state.config.mjVersion || state.config.mjVersion === "6.1")) {
                    state.config = { ...state.config, mjVersion: "8.1" };
                }
                // v7: seed the H3 prompt-optimizer entry into an existing text-node prompt library.
                if (version < 7 && state.config && Array.isArray(state.config.textPrompts) && !state.config.textPrompts.some((item) => item?.id === h3PromptOptimizerEntry.id || item?.title?.trim() === h3PromptOptimizerEntry.title)) {
                    state.config = { ...state.config, textPrompts: [...state.config.textPrompts, { ...h3PromptOptimizerEntry }] };
                }
                // v8: inject WorkBuddy local ImageGen / VideoGen channel when missing.
                if (version < 8 && state.config) {
                    const channels = Array.isArray(state.config.channels) ? [...state.config.channels] : [];
                    const hasWorkbuddy = channels.some(
                        (channel) =>
                            channel?.id === WORKBUDDY_CHANNEL_ID ||
                            isMioraQueueBaseUrl(String(channel?.baseUrl || "")),
                    );
                    if (!hasWorkbuddy) channels.push(createWorkbuddyChannel());
                    state.config = { ...state.config, channels };
                }
                return state as ConfigStore;
            },
            merge: (persisted, current) => {
                const persistedState = (persisted || {}) as Partial<ConfigStore>;
                const persistedConfig = (persistedState.config || {}) as Partial<AiConfig>;
                const config = { ...defaultConfig, ...persistedConfig };
                if (!Array.isArray(persistedConfig.channels)) config.channels = [];
                const channels = normalizeChannels(config);
                const models = modelOptionsFromChannels(channels);
                return {
                    ...current,
                    config: {
                        ...config,
                        channelMode: "local",
                        apiFormat: normalizeApiFormat(config.apiFormat),
                        channels,
                        models,
                        imageModel: normalizeModelOptionValue(config.imageModel || config.model, channels),
                        videoModel: normalizeModelOptionValue(config.videoModel, channels),
                        textModel: resolvePersistedTextModel(config, channels),
                        audioModel: normalizeModelOptionValue(config.audioModel || defaultConfig.audioModel, channels),
                        audioVoice: config.audioVoice || defaultConfig.audioVoice,
                        audioFormat: config.audioFormat || defaultConfig.audioFormat,
                        audioSpeed: config.audioSpeed || defaultConfig.audioSpeed,
                        audioInstructions: config.audioInstructions || "",
                        sunoVersion: normalizeSunoVersionValue(config.sunoVersion || defaultConfig.sunoVersion),
                        sunoCustom: config.sunoCustom || defaultConfig.sunoCustom,
                        sunoInstrumental: config.sunoInstrumental || defaultConfig.sunoInstrumental,
                        sunoTitle: config.sunoTitle || "",
                        sunoStyle: config.sunoStyle || "",
                        sunoVocalGender: config.sunoVocalGender || "",
                        reasoningEffort: config.reasoningEffort || "auto",
                        apiTransport: config.apiTransport === "direct" ? "direct" : "proxy",
                        // `6` was the former global default, not an explicit user choice. Clear it
                        // during hydration so each video model can default to its own maximum.
                        videoSeconds: config.videoSeconds === "6" ? "" : config.videoSeconds || "",
                        videoResolution: config.videoResolution || "",
                        vquality: config.vquality || "720",
                        videoGenerateAudio: config.videoGenerateAudio || "true",
                        videoWatermark: config.videoWatermark || "false",
                        // 2026-10-26 默认改「关」：面板写入的永远是 fill / crop / blur / false，
                        // 所以老存档里的 `"true"` **只可能**来自旧默认（不是用户的显式选择）→ 一次性降级成关。
                        // 想恢复自动去字幕：面板点「原尺寸 / 切掉 / 模糊」任意一档即可。
                        videoCropSubtitles:
                            config.videoCropSubtitles === "true"
                                ? "false"
                                : config.videoCropSubtitles || defaultConfig.videoCropSubtitles,
                        videoSteps: config.videoSteps || defaultConfig.videoSteps,
                        videoRefImageSize: config.videoRefImageSize || defaultConfig.videoRefImageSize,
                        videoSamplerName: config.videoSamplerName || defaultConfig.videoSamplerName,
                        videoScheduler: config.videoScheduler || defaultConfig.videoScheduler,
                        videoSeedMode:
                            config.videoSeedMode === "random"
                                ? "random"
                                : /^(fixedb|fixed_b|fixed-b)$/i.test(String(config.videoSeedMode || ""))
                                  ? "fixedB"
                                  : "fixed",
                        videoSeed: config.videoSeed || defaultConfig.videoSeed,
                        videoAudioMode: /^(reference_only|reference|timbre)$/i.test(String(config.videoAudioMode || ""))
                            ? "reference_only"
                            : "lock_source",
                        videoFisherMode: /^(character|scene|multiview|video)$/i.test(String(config.videoFisherMode || ""))
                            ? String(config.videoFisherMode).toLowerCase()
                            : "video",
                        // 只认四档；脏值/旧存档一律落回 0（关），别让旧数据把韩语 LoRA 又打开。
                        videoFisherLoraStrength: ["0", "0.2", "0.35", "0.5"].includes(String(config.videoFisherLoraStrength ?? ""))
                            ? String(config.videoFisherLoraStrength)
                            : "0",
                        // 只有显式 `on` 才算打开；旧存档/脏值一律 `off`（整行不发，最安全）。
                        videoFisherStyleFields: String(config.videoFisherStyleFields ?? "") === "on" ? "on" : "off",
                        videoRhInstanceType: /^(plus|ultra|default)$/i.test(String(config.videoRhInstanceType || ""))
                            ? String(config.videoRhInstanceType).toLowerCase()
                            : defaultConfig.videoRhInstanceType,
                        mjFlavor: /^(strong|standard|light|off)$/i.test(String(config.mjFlavor || ""))
                            ? String(config.mjFlavor).toLowerCase()
                            : "standard",
                        canvasImageCount: config.canvasImageCount || "1",
                        mjVersion: config.mjVersion || defaultConfig.mjVersion,
                        quality: config.quality || "medium",
                        size: config.size || "2048x1152",
                        textPrompts: normalizeTextPrompts(config.textPrompts),
                        imageQuickTools: (() => {
                            const normalized = normalizeImageQuickToolsPreference(config.imageQuickTools);
                            return normalized.ids.length ? normalized : readLegacyImageQuickTools();
                        })(),
                        nodeCreateMenuOrder: (() => {
                            const normalized = normalizeStringIdList(config.nodeCreateMenuOrder);
                            return normalized.length ? normalized : readLegacyStringArray("canvas-node-create-menu-order-v1");
                        })(),
                        imageContextMenuOrder: (() => {
                            const normalized = normalizeStringIdList(config.imageContextMenuOrder);
                            return normalized.length ? normalized : readLegacyStringArray("canvas-image-context-menu-order-v1");
                        })(),
                        // 模型族手动标色：key 是 `capability::familyKey`，脏值（非 #rrggbb）一律丢，
                        // 否则会把任意字符串塞进 style，既可能注入又可能低对比看不见。
                        modelFamilyColors: normalizeFamilyColors(config.modelFamilyColors),
                        // 单条线路标色：key 是 `capability::channelId::modelName`，同一套清洗口径。
                        modelRouteColors: normalizeRouteColors(config.modelRouteColors),
                        // 置顶列表：脏数据（非字符串 / 空串 / 重复）一律清掉，否则选择器里会出现
                        // 一个永远不显示的「幽灵置顶位」。
                        pinnedStyleTemplateIds: normalizePinnedStyleTemplateIds(config.pinnedStyleTemplateIds),
                    },
                };
            },
        },
    ),
);

export function useEffectiveConfig() {
    const config = useConfigStore((state) => state.config);
    return useMemo(() => ({ ...config, channelMode: "local" as const }), [config]);
}

/** Normalize a mixed list of raw model names or model objects into deduped ChannelModel entries. */
/**
 * 单价的持久化口径：`amount` 必须是正数，单位必须合法，否则整条丢掉。
 *
 * 🔴 单独抽出来是因为 `normalizeChannelModels` 是**白名单复制** —— 新字段不在这里显式带一次，
 * 渠道编辑器一保存就会被静默抹掉（价格没了还查不出原因）。
 */
export function normalizeModelPrice(price: Partial<ChannelModelPrice> | null | undefined): ChannelModelPrice | undefined {
    if (!price) return undefined;
    const rawUnit = price.unit;
    const unit: ModelPriceUnit =
        rawUnit === "per_second" || rawUnit === "per_image" ? rawUnit : rawUnit === "per_1k_tokens" || rawUnit === "per_1m_tokens" ? "per_1m_tokens" : "per_call";
    const scale = rawUnit === "per_1k_tokens" ? 1000 : 1;
    const amount = Number(price.amount) * scale;
    if (!Number.isFinite(amount) || amount <= 0) return undefined;
    const currency = String(price.currency || "").trim() || undefined;
    const byResolution: Record<string, number> = {};
    for (const [key, value] of Object.entries(price.byResolution || {})) {
        const resolution = String(key || "").trim();
        const nextAmount = Number(value);
        if (!resolution || !Number.isFinite(nextAmount) || nextAmount <= 0) continue;
        byResolution[resolution] = nextAmount;
    }
    const amountMax = Number(price.amountMax);
    const outputAmount = Number(price.outputAmount) * scale;
    return {
        amount,
        unit,
        ...(currency ? { currency } : {}),
        ...(Number.isFinite(amountMax) && amountMax > amount ? { amountMax } : {}),
        ...(unit === "per_1m_tokens" && Number.isFinite(outputAmount) && outputAmount > 0 ? { outputAmount } : {}),
        ...(Object.keys(byResolution).length ? { byResolution } : {}),
    };
}

export function normalizeChannelModelVideoInfo(info: Partial<ChannelModelVideoInfo> | null | undefined): ChannelModelVideoInfo | undefined {
    if (!info) return undefined;
    const next: ChannelModelVideoInfo = {};
    const resolution = String(info.resolution || "").trim();
    const duration = String(info.duration || "").trim();
    const ratios = String(info.ratios || "").trim();
    const eta = String(info.eta || "").trim();
    const note = String(info.note || "").trim();
    const durationByResolution: Record<string, string> = {};
    for (const [key, value] of Object.entries(info.durationByResolution || {})) {
        const resolutionKey = String(key || "").trim();
        const durationValue = String(value || "").trim();
        if (resolutionKey && durationValue) durationByResolution[resolutionKey] = durationValue;
    }
    if (resolution) next.resolution = resolution;
    if (duration) next.duration = duration;
    if (Object.keys(durationByResolution).length) next.durationByResolution = durationByResolution;
    if (ratios) next.ratios = ratios;
    if (eta) next.eta = eta;
    if (note) next.note = note;
    return Object.keys(next).length ? next : undefined;
}

export function normalizeBillingImageInfo(info: Partial<BillingImageInfo> | null | undefined): BillingImageInfo | undefined {
    const resolution = String(info?.resolution || "").trim();
    return resolution ? { resolution } : undefined;
}

export function normalizeBillingVideoInfo(info: Partial<BillingVideoInfo> | null | undefined): BillingVideoInfo | undefined {
    if (!info) return undefined;
    const resolution = String(info.resolution || "").trim();
    const duration = String(info.duration || "").trim();
    const durationByResolution: Record<string, string> = {};
    for (const [key, value] of Object.entries(info.durationByResolution || {})) {
        const resolutionKey = String(key || "").trim();
        const durationValue = String(value || "").trim();
        if (resolutionKey && durationValue) durationByResolution[resolutionKey] = durationValue;
    }
    if (!resolution && !duration && !Object.keys(durationByResolution).length) return undefined;
    return {
        ...(resolution ? { resolution } : {}),
        ...(duration ? { duration } : {}),
        ...(Object.keys(durationByResolution).length ? { durationByResolution } : {}),
    };
}

export function normalizeChannelModels(models: Array<string | ChannelModel> | undefined): ChannelModel[] {
    const seen = new Set<string>();
    const result: ChannelModel[] = [];
    for (const item of models || []) {
        const name = (typeof item === "string" ? item : item?.name || "").trim();
        if (!name || seen.has(name)) continue;
        seen.add(name);
        const capability = typeof item === "string" ? guessCapability(name) : item.capability || guessCapability(name);
        const script = typeof item === "string" ? undefined : item.script?.trim() || undefined;
        const canvasName = typeof item === "string" ? undefined : item.canvasName?.trim() || undefined;
        const family = typeof item === "string" ? undefined : item.family?.trim() || undefined;
        const price = typeof item === "string" ? undefined : normalizeModelPrice(item.price);
        const videoInfo = typeof item === "string" ? undefined : normalizeChannelModelVideoInfo(item.videoInfo);
        const billingVideoInfo = typeof item === "string" ? undefined : normalizeBillingVideoInfo(item.billingVideoInfo);
        const billingImageInfo = typeof item === "string" ? undefined : normalizeBillingImageInfo(item.billingImageInfo);
        const apiFormat = typeof item === "string" || item.apiFormat == null ? undefined : normalizeApiFormat(item.apiFormat);
        const enabled = typeof item === "string" || item.enabled == null ? undefined : Boolean(item.enabled);
        // Per-model independent API: only persisted when actually set, so models without an
        // override keep zero extra fields (and keep following the channel API).
        const modelBaseUrl = typeof item === "string" ? "" : item.baseUrl?.trim() || "";
        const modelKeys = typeof item === "string" ? [] : parseApiKeys([item.apiKey || "", ...(item.apiKeys || [])].join("\n"));
        const modelTransport = typeof item === "string" || (item.apiTransport !== "direct" && item.apiTransport !== "proxy") ? undefined : item.apiTransport;
        const entry: ChannelModel = { name, capability, script };
        if (canvasName && canvasName !== name) entry.canvasName = canvasName;
        if (family) entry.family = family;
        if (price) entry.price = price;
        if (videoInfo) entry.videoInfo = videoInfo;
        if (billingVideoInfo) entry.billingVideoInfo = billingVideoInfo;
        if (billingImageInfo) entry.billingImageInfo = billingImageInfo;
        if (apiFormat) entry.apiFormat = apiFormat;
        if (enabled === false) entry.enabled = false;
        if (modelBaseUrl) entry.baseUrl = normalizeProviderBaseUrl(modelBaseUrl);
        if (modelKeys.length) {
            entry.apiKey = modelKeys[0];
            if (modelKeys.length > 1) entry.apiKeys = modelKeys.slice(1);
        }
        if (modelTransport) entry.apiTransport = modelTransport;
        result.push(entry);
    }
    return result;
}

export function createModelChannel(channel?: Partial<ModelChannel>): ModelChannel {
    const apiFormat = normalizeApiFormat(channel?.apiFormat);
    const next: ModelChannel = {
        id: channel?.id?.trim() || nanoid(),
        name: channel?.name?.trim() || i18n.t("config.channels.newName"),
        baseUrl: normalizeProviderBaseUrl(channel?.baseUrl?.trim() || defaultBaseUrlForApiFormat(apiFormat)),
        apiKey: channel?.apiKey || "",
        apiFormat,
        models: normalizeChannelModels(channel?.models),
    };
    if (channel?.enabled === false) next.enabled = false;
    if (channel?.apiTransport === "direct" || channel?.apiTransport === "proxy") next.apiTransport = channel.apiTransport;
    const extraKeys = Array.isArray(channel?.apiKeys) ? channel.apiKeys.map((key) => sanitizeApiKey(key)).filter(Boolean) : [];
    if (extraKeys.length) next.apiKeys = Array.from(new Set(extraKeys));
    return next;
}

/** Effective transport for a channel: channel override, else global Preferences default. */
export function resolveChannelApiTransport(
    channel?: Pick<ModelChannel, "apiTransport"> | null,
    globalTransport?: ApiTransport | null,
): ApiTransport {
    if (channel?.apiTransport === "direct" || channel?.apiTransport === "proxy") return channel.apiTransport;
    return globalTransport === "direct" ? "direct" : "proxy";
}

export function encodeChannelModel(channelId: string, model: string) {
    return `${channelId}${CHANNEL_MODEL_SEPARATOR}${model.trim()}`;
}

export function isChannelModelValue(value: string) {
    return value.includes(CHANNEL_MODEL_SEPARATOR);
}

export function decodeChannelModel(value: string) {
    const index = value.indexOf(CHANNEL_MODEL_SEPARATOR);
    if (index < 0) return null;
    return { channelId: value.slice(0, index), model: value.slice(index + CHANNEL_MODEL_SEPARATOR.length) };
}

export function modelOptionName(value: string) {
    return decodeChannelModel(value)?.model || value;
}

export function channelModelEntry(config: AiConfig, value: string) {
    const decoded = decodeChannelModel(value);
    if (decoded) return config.channels.find((item) => item.id === decoded.channelId)?.models.find((item) => item.name === decoded.model);
    return config.channels.flatMap((channel) => channel.models).find((item) => item.name === value);
}

export function modelCanvasName(entry: Pick<ChannelModel, "name" | "canvasName"> | undefined, fallback: string) {
    return entry?.canvasName?.trim() || fallback;
}

/**
 * 选择入口显示用：渠道名第二个 Unicode 字符打码成半角 `*`（用户第 02 项）。
 * 只改展示串 —— 真实值 / 查找 / 管理配置一律走原值，不受影响。
 * 按 Unicode 码点切（`Array.from`），避免 emoji 等代理对被从中间截断；单字不改。
 */
export function maskChannelName(name: string) {
    const chars = Array.from(name);
    if (chars.length < 2) return name;
    chars[1] = "*";
    return chars.join("");
}

export function modelOptionLabel(config: AiConfig, value: string) {
    const decoded = decodeChannelModel(value);
    const raw = decoded?.model || value;
    const shown = modelCanvasName(channelModelEntry(config, value), raw);
    if (!decoded) return shown;
    const channel = config.channels.find((item) => item.id === decoded.channelId);
    return channel ? `${shown}（${maskChannelName(channel.name)}）` : shown;
}

export function modelOptionsFromChannels(channels: ModelChannel[]) {
    return uniqueModelOptions(channels.flatMap((channel) => channel.models.map((model) => encodeChannelModel(channel.id, model.name))));
}

export function normalizeModelOptionValue(value: string | undefined, channels: ModelChannel[]) {
    const model = (value || "").trim();
    if (!model) return "";
    const decoded = decodeChannelModel(model);
    if (decoded) {
        const channel = channels.find((item) => item.id === decoded.channelId);
        // 🔴 渠道暂时不在（普通用户目录异步到达的空档）→ 保留原值而不是清空：
        // 清空会把用户「个人偏好」里选好的模型在刷新瞬间抹掉（目录随后到达也救不回来）。
        // 只有「渠道在、但模型确实被管理员下架」这一种情况才清成 ""。
        if (!channel) return model;
        return channel.models.some((item) => item.name === decoded.model) ? model : "";
    }
    const channel = channels.find((item) => item.models.some((entry) => entry.name === model)) || channels[0];
    return channel && channel.models.some((item) => item.name === model) ? encodeChannelModel(channel.id, model) : model;
}

export function resolveModelChannel(config: AiConfig, value: string) {
    const decoded = decodeChannelModel(value);
    const model = decoded?.model || value;
    const matched = decoded ? config.channels.find((channel) => channel.id === decoded.channelId) : config.channels.find((channel) => channel.models.some((item) => item.name === model));
    return matched || config.channels[0] || createModelChannel({ id: "default", name: i18n.t("config.channels.defaultName"), baseUrl: config.baseUrl, apiKey: config.apiKey, apiFormat: config.apiFormat, models: config.models.map(modelOptionName).map((name) => ({ name, capability: guessCapability(name) })) });
}

export function resolveModelRequestConfig(config: AiConfig, value: string) {
    const channel = resolveModelChannel(config, value);
    const modelName = modelOptionName(value || config.model);
    const model = channel.models.find((item) => item.name === modelName);
    const api = resolveChannelModelApiGroup(channel, model, config.apiTransport);
    return {
        ...config,
        channelId: channel.id,
        model: modelName,
        baseUrl: api.baseUrl,
        apiKey: api.apiKey,
        apiKeys: api.apiKeys,
        apiFormat: api.apiFormat,
        apiTransport: api.apiTransport,
    };
}

/** True when this model carries its own API group (any override field set). */
export function channelModelHasApiOverride(model?: Pick<ChannelModel, "baseUrl" | "apiKey" | "apiKeys" | "apiTransport"> | null): boolean {
    if (!model) return false;
    if (model.baseUrl?.trim()) return true;
    if (sanitizeApiKey(model.apiKey || "")) return true;
    if ((model.apiKeys || []).some((key) => sanitizeApiKey(key))) return true;
    return model.apiTransport === "direct" || model.apiTransport === "proxy";
}

/**
 * Ordered API keys for one model: its own independent keys when set, otherwise the channel's
 * unified keys. Mirrors `channelApiKeys` so the multi-key failover behaves identically.
 */
export function resolveChannelModelApiKeys(
    channel: Pick<ModelChannel, "apiKey" | "apiKeys">,
    model?: Pick<ChannelModel, "apiKey" | "apiKeys"> | null,
): string[] {
    const own = channelApiKeys({ apiKey: model?.apiKey || "", apiKeys: model?.apiKeys || [] });
    return own.length ? own : channelApiKeys(channel);
}

export type ChannelModelApiGroup = {
    baseUrl: string;
    apiKey: string;
    apiKeys: string[];
    apiFormat: ApiCallFormat;
    apiTransport: ApiTransport;
    /** Where each part came from — the editor shows this so the fallback is never a mystery. */
    baseUrlSource: "model" | "channel";
    apiKeySource: "model" | "channel";
    apiTransportSource: "model" | "channel" | "global";
};

/**
 * Effective API group for a channel model — "模型独立 API 默认为统一的渠道 API".
 *
 * Each field resolves on its own: model override → channel value → global Preferences. So a model
 * that only sets `baseUrl` still authenticates with the channel key, and a model with nothing set
 * behaves exactly like before this feature existed.
 */
export function resolveChannelModelApiGroup(
    channel: ModelChannel,
    model?: Pick<ChannelModel, "baseUrl" | "apiKey" | "apiKeys" | "apiFormat" | "apiTransport"> | null,
    globalTransport?: ApiTransport | null,
): ChannelModelApiGroup {
    const ownBaseUrl = model?.baseUrl?.trim() || "";
    const ownKeys = channelApiKeys({ apiKey: model?.apiKey || "", apiKeys: model?.apiKeys || [] });
    const ownTransport = model?.apiTransport === "direct" || model?.apiTransport === "proxy" ? model.apiTransport : undefined;
    const keys = ownKeys.length ? ownKeys : channelApiKeys(channel);
    return {
        baseUrl: normalizeProviderBaseUrl(ownBaseUrl || channel.baseUrl),
        apiKey: keys[0] || "",
        apiKeys: keys,
        apiFormat: resolveChannelModelApiFormat(channel, model),
        apiTransport: ownTransport || resolveChannelApiTransport(channel, globalTransport),
        baseUrlSource: ownBaseUrl ? "model" : "channel",
        apiKeySource: ownKeys.length ? "model" : "channel",
        apiTransportSource: ownTransport ? "model" : channel.apiTransport ? "channel" : "global",
    };
}

/** Effective protocol for a channel model: model override, else channel default. */
export function resolveChannelModelApiFormat(channel: Pick<ModelChannel, "apiFormat">, model?: Pick<ChannelModel, "apiFormat"> | null): ApiCallFormat {
    return model?.apiFormat ? normalizeApiFormat(model.apiFormat) : normalizeApiFormat(channel.apiFormat);
}

export function channelProtocolSummary(channel: ModelChannel): ApiCallFormat | "mixed" {
    const formats = new Set(channel.models.map((model) => resolveChannelModelApiFormat(channel, model)));
    if (formats.size > 1) return "mixed";
    return formats.values().next().value || channel.apiFormat;
}

function normalizeChannels(config: AiConfig) {
    const persistedChannels = Array.isArray(config.channels) ? config.channels : [];
    const channels = persistedChannels.map((channel, index) =>
        createModelChannel({
            ...channel,
            id: channel.id || (index === 0 ? "default" : `channel-${index + 1}`),
            name: channel.name || (index === 0 ? i18n.t("config.channels.defaultName") : i18n.t("config.channels.indexedName", { index: index + 1 })),
            models: normalizeChannelModels(channel.models),
        }),
    );
    if (!channels.length) {
        channels.push(
            createModelChannel({
                id: "default",
                name: i18n.t("config.channels.defaultName"),
                baseUrl: config.baseUrl || defaultConfig.baseUrl,
                apiKey: config.apiKey || "",
                apiFormat: config.apiFormat || defaultConfig.apiFormat,
                models: normalizeChannelModels([config.model, config.imageModel, config.videoModel, config.textModel, config.audioModel].map(modelOptionName)),
            }),
        );
    }
    return channels;
}

export function defaultBaseUrlForApiFormat(apiFormat: ApiCallFormat) {
    if (apiFormat === "gemini") return GEMINI_BASE_URL;
    return OPENAI_BASE_URL;
}

export function normalizeApiFormat(apiFormat: unknown): ApiCallFormat {
    return apiFormat === "gemini" ? apiFormat : "openai";
}

function uniqueModelOptions(models: string[]) {
    return Array.from(new Set((models || []).map((model) => model.trim()).filter(Boolean)));
}

export function sanitizeApiKey(apiKey: string) {
    return apiKey.trim().replace(/^Bearer\s+/i, "").replace(/^["']|["']$/g, "").trim();
}

/**
 * Split a multi-line API-key string into a de-duplicated list of cleaned keys.
 * A single input line of "key1, key2" is also treated as two keys. Keeps the first
 * non-empty key as the primary (backward-compatible) `apiKey`.
 */
export function parseApiKeys(raw: string): string[] {
    const keys: string[] = [];
    const seen = new Set<string>();
    for (const line of String(raw || "").split(/[\n\r,，]+/)) {
        const key = sanitizeApiKey(line);
        if (!key || seen.has(key)) continue;
        seen.add(key);
        keys.push(key);
    }
    return keys;
}

/** The full ordered key list for a channel (primary `apiKey` first, then any `apiKeys`). */
export function channelApiKeys(channel: Pick<ModelChannel, "apiKey" | "apiKeys">): string[] {
    const primary = sanitizeApiKey(channel.apiKey || "");
    const extras = (channel.apiKeys || []).map((key) => sanitizeApiKey(key)).filter(Boolean);
    const merged = [primary, ...extras].filter(Boolean);
    return Array.from(new Set(merged));
}

export function normalizeProviderBaseUrl(baseUrl: string) {
    let value = baseUrl.trim().replace(/\/+$/, "");
    if (!value) return value;
    // Users often paste a full endpoint; strip back to the API root.
    value = value.replace(/\/(chat\/completions|responses|images\/generations|images\/edits|audio\/speech|models)(\/.*)?$/i, "");
    value = value.replace(/\/+$/, "");
    try {
        const parsed = new URL(value);
        const host = parsed.hostname.toLowerCase();
        const isArkHost = /^ark\.[a-z0-9-]+\.(volces|bytepluses)\.com$/i.test(host);
        if (isArkHost) {
            const path = parsed.pathname.replace(/\/+$/, "") || "/";
            if (path === "/") return `${parsed.origin}/api/plan/v3`;
            if (/^\/api\/plan$/i.test(path)) return `${parsed.origin}/api/plan/v3`;
            if (/^\/api\/coding$/i.test(path)) return `${parsed.origin}/api/coding/v3`;
            if (/^\/api$/i.test(path)) return `${parsed.origin}/api/v3`;
            // Drop a mistaken trailing /v1 on versioned Ark roots.
            if (/^\/api\/(plan|coding)\/v\d+\/v1$/i.test(path) || /^\/api\/v\d+\/v1$/i.test(path)) {
                return `${parsed.origin}${path.replace(/\/v1$/i, "")}`;
            }
        }
    } catch {
        // keep original when not a valid absolute URL
    }
    return value;
}

/**
 * 自定义风格模板 → `constant/style-templates` 的运行时注册表。
 *
 * 那些查询函数（`getStyleTemplate` / `getStyleTemplateLabel` / `buildStylePromptText`）被铺链路、生图、
 * 生视频、节点面板等十几处**同步**调用，不能变成 async、也不该认识 zustand；所以由这里在启动时
 * 把配置里的自定义模板推进去，并在每次配置变化（本地持久化 rehydrate 完成 / 用户在设置里改了）
 * 时保持同步。导入配置走的是 `useConfigStore.setState`，同样会触发这条订阅。
 */
registerCustomStyleTemplates(useConfigStore.getState().config.customStyleTemplates);
useConfigStore.subscribe((state, prev) => {
    if (state.config.customStyleTemplates === prev.config.customStyleTemplates) return;
    registerCustomStyleTemplates(state.config.customStyleTemplates);
});

export function buildApiUrl(baseUrl: string, path: string) {
    const normalizedBaseUrl = normalizeProviderBaseUrl(baseUrl);
    const lowerBaseUrl = normalizedBaseUrl.toLowerCase();
    // Keep provider versioned roots as-is (OpenAI /v1, Gemini /v1beta, Volcengine Ark /api/v3|/api/plan/v3|/api/coding/v3, etc.).
    const hasVersionSuffix =
        /\/(v\d+[a-z0-9._-]*)$/i.test(lowerBaseUrl) ||
        /\/api\/v\d+[a-z0-9._-]*$/i.test(lowerBaseUrl) ||
        /\/api\/(plan|coding)\/v\d+[a-z0-9._-]*$/i.test(lowerBaseUrl);
    const apiBaseUrl = hasVersionSuffix ? normalizedBaseUrl : `${normalizedBaseUrl}/v1`;
    const normalizedPath = path.startsWith("/") ? path : `/${path}`;
    return `${apiBaseUrl}${normalizedPath}`;
}
