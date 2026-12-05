import { isAutodlH3ComfyVideoModel, normalizeAutodlH3Resolution, resolveAutodlH3VideoSettingDefaults } from "@/lib/autodl-h3-comfy";
import type { CanvasResourceReference } from "@/lib/canvas/canvas-resource-references";
import type { CanvasNodeMetadata } from "@/types/canvas";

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
