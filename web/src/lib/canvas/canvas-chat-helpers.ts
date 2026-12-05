import { isAutodlH3ComfyVideoModel, normalizeAutodlH3Resolution, resolveAutodlH3VideoSettingDefaults } from "@/lib/autodl-h3-comfy";
import type { CanvasResourceReference } from "@/lib/canvas/canvas-resource-references";
import { resolveScriptAssetDirectSize } from "@/lib/canvas/script-asset-batch";
import type { ScriptAssetRole } from "@/constant/story-script";
import type { CanvasNodeMetadata } from "@/types/canvas";

/** 对话生图时的资产分类：决定角色 / 场景 / 道具画幅硬规则。 */
export type ChatCanvasImageAssetKind = "character" | "scene" | "prop" | "other";

const CHAT_CANVAS_ASSET_KIND_ALIASES: Record<string, ChatCanvasImageAssetKind> = {
    character: "character",
    role: "character",
    char: "character",
    角色: "character",
    人物: "character",
    scene: "scene",
    场景: "scene",
    prop: "prop",
    props: "prop",
    道具: "prop",
};

/**
 * 从工具参数 / 标题 / 提示词推断资产分类。
 * 显式 `asset_role` 优先；否则看标题与提示词里的「角色/人物/场景/道具」等关键词。
 */
export function resolveChatCanvasImageAssetKind(input: {
    assetRole?: string | null;
    title?: string | null;
    prompt?: string | null;
}): ChatCanvasImageAssetKind {
    const explicit = String(input.assetRole || "").trim().toLowerCase();
    if (explicit && CHAT_CANVAS_ASSET_KIND_ALIASES[explicit]) return CHAT_CANVAS_ASSET_KIND_ALIASES[explicit];
    const blob = `${String(input.title || "")}\n${String(input.prompt || "")}`;
    if (/(角色|人物|character|主角|配角|女主|男主)/i.test(blob)) return "character";
    if (/(场景|环境|scene|室内|室外|背景板)/i.test(blob)) return "scene";
    if (/(道具|物品|prop|物件)/i.test(blob)) return "prop";
    return "other";
}

/**
 * 对话生图画幅：
 *  - 角色 → 固定 9:16（与脚本资产生图同款硬规则）；
 *  - 场景 / 道具 → 固定 16:9；
 *  - 其它 → 齿轮配置 / 传入 size / 默认。
 */
export function resolveChatCanvasImageSizeForAsset(
    kind: ChatCanvasImageAssetKind,
    metadata?: Pick<CanvasNodeMetadata, "chatCanvasImageSize"> | null,
    argSize = "",
): string {
    if (kind === "character" || kind === "scene" || kind === "prop") {
        return resolveScriptAssetDirectSize(kind as ScriptAssetRole);
    }
    const gear = String(metadata?.chatCanvasImageSize || "").trim();
    const arg = String(argSize || "").trim();
    return gear || arg || resolveChatCanvasImageSize(metadata);
}

export type ChatSendOptions = {
    text: boolean;
    image: boolean;
    /** Activated media (image/video) references pinned in the composer, passed through to image generation. */
    linkedMedia?: CanvasResourceReference[];
};

/** 画布技能默认生图画幅：16:9(2k)。 */
export const CHAT_CANVAS_DEFAULT_IMAGE_SIZE = "2048x1152";
/** 画布技能默认视频画幅：横屏 16:9。 */
export const CHAT_CANVAS_DEFAULT_VIDEO_SIZE = "16:9";
/** 画布技能默认视频分辨率（非 H3）。 */
export const CHAT_CANVAS_DEFAULT_VIDEO_VQUALITY = "720";
/** H3 族画布技能默认视频分辨率：768 横。 */
export const CHAT_CANVAS_H3_VIDEO_VQUALITY = "768p横";

export function resolveChatCanvasImageSize(metadata?: Pick<CanvasNodeMetadata, "chatCanvasImageSize"> | null): string {
    return String(metadata?.chatCanvasImageSize || "").trim() || CHAT_CANVAS_DEFAULT_IMAGE_SIZE;
}

export function resolveChatCanvasVideoSize(metadata?: Pick<CanvasNodeMetadata, "chatCanvasVideoSize"> | null): string {
    return String(metadata?.chatCanvasVideoSize || "").trim() || CHAT_CANVAS_DEFAULT_VIDEO_SIZE;
}

/** 生效的画布技能视频模型（空 = 调用方再回落偏好）。 */
export function resolveChatCanvasVideoModel(
    metadata?: Pick<CanvasNodeMetadata, "chatCanvasVideoModel"> | null,
    preferenceModel = "",
): string {
    return String(metadata?.chatCanvasVideoModel || "").trim() || String(preferenceModel || "").trim();
}

/**
 * 画布技能视频分辨率：
 *  - 已手选 → 原样（H3 时再按画幅归一，避免 720 进 H3）；
 *  - 未选 + H3 → `768p横`（或该工作流族默认）；
 *  - 未选 + 其它 → `720`。
 */
export function resolveChatCanvasVideoVquality(
    metadata?: Pick<CanvasNodeMetadata, "chatCanvasVideoVquality" | "chatCanvasVideoSize"> | null,
    videoModel = "",
): string {
    const size = resolveChatCanvasVideoSize(metadata);
    const stored = String(metadata?.chatCanvasVideoVquality || "").trim();
    const h3 = Boolean(videoModel) && isAutodlH3ComfyVideoModel(videoModel, "");
    if (stored) {
        if (!h3) return stored;
        // 通用 720 进 H3 要收成 768p横；其它档位交给归一化（顺带按 16:9 纠正横竖）。
        return normalizeAutodlH3Resolution(stored, videoModel, size) || CHAT_CANVAS_H3_VIDEO_VQUALITY;
    }
    if (h3) {
        return (
            resolveAutodlH3VideoSettingDefaults(videoModel).vquality ||
            normalizeAutodlH3Resolution(CHAT_CANVAS_DEFAULT_VIDEO_VQUALITY, videoModel, size) ||
            CHAT_CANVAS_H3_VIDEO_VQUALITY
        );
    }
    return CHAT_CANVAS_DEFAULT_VIDEO_VQUALITY;
}

/** 回复里常带 ``` 围栏或「提示词：」前缀 —— 出图前把这些包装剥掉，只留正文。 */
const PROMPT_FENCE_RE = /```[a-zA-Z0-9_-]*\r?\n([\s\S]*?)```/;
const PROMPT_PREFIX_RE = /^\s*(最终|出图)?\s*(提示词|prompt)\s*[:：]\s*/i;
/** 回复太长基本可以判定不是一段提示词（多半是长报告），此时宁可用用户原话。 */
const MAX_REPLY_PROMPT_CHARS = 2000;

/**
 * 「Agent 写词 + 出图」开关：agent 没往节点里写东西时，用它的回复正文当生图提示词。
 * 拿不到像样的一段词就返回空串，调用方会回落到用户原话 —— 绝不能拿半截汇报去出图。
 */
export function extractPromptFromReply(reply: string | null | undefined): string {
    let text = (reply || "").trim();
    if (!text || text.length > MAX_REPLY_PROMPT_CHARS) return "";
    const fenced = text.match(PROMPT_FENCE_RE);
    if (fenced) text = fenced[1].trim();
    text = text.replace(PROMPT_PREFIX_RE, "").trim();
    return text.length > MAX_REPLY_PROMPT_CHARS ? "" : text;
}

export function resolveChatSendOptions(metadata?: CanvasNodeMetadata): ChatSendOptions {
    if (metadata?.chatTextEnabled !== undefined || metadata?.chatImageEnabled !== undefined) {
        return {
            text: metadata.chatTextEnabled !== false,
            image: Boolean(metadata.chatImageEnabled),
        };
    }
    if (metadata?.generationMode === "image") return { text: false, image: true };
    return { text: true, image: false };
}
