import type { ReferenceImage } from "@/types/image";

import i18n from "@/i18n";

export function imageReferenceLabel(index: number) {
    return i18n.t("imageReferences.label", { index: index + 1 });
}

/** 正文是否已显式点名这张参考图（如 `图片1` / `@图片1` / `<Picture 1>`），避免重复补绑定。 */
function hasExplicitImageReference(text: string, canonicalLabel: string): boolean {
    const aliases = imageReferenceAliases(canonicalLabel).sort((a, b) => b.length - a.length);
    if (!aliases.length) return false;
    const pattern = new RegExp(`(?<![0-9])(?:${aliases.map(escapeRegExp).join("|")})(?![0-9])`, "i");
    return pattern.test(text);
}

function escapeRegExp(value: string) {
    return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function buildImageReferencePromptText(prompt: string, references: ReferenceImage[]) {
    const text = prompt.trim();
    if (!references.length) return text;
    const labels = references.map((_, index) => imageReferenceLabel(index));
    // 只连入 1 张参考图、且正文没点名它时，自动在正文前补「图片1 」引用锚点。
    // 关键：真正让模型把正文主体锁定到这张图的是正文里的 `图片1` 标记，而不是前缀里的
    // 元信息说明（上次只改前缀所以画面仍乱）。这里补出的形态与用户手动 @图片1 插入 chip
    // 后的出站文本完全一致（chip 序列化为裸 `图片1` + 一个空格），复用同一条前缀。
    // 只在出站提示词生效，不改用户存储的提示词数据；多图或正文已点名则原样，不重复。
    const anchoredText = references.length === 1 && !hasExplicitImageReference(text, labels[0]) ? `${labels[0]} ${text}` : text;
    return i18n.t("imageReferences.promptPrefix", { labels: labels.join(i18n.t("imageReferences.separator")), prompt: anchoredText });
}

/**
 * 解析「图片1 / Picture 1 / <Picture 1> / Image 1 / 图1」这类引用，返回 1-based 序号。
 * 资产锁定与提示词 chip 共用：H3 方言与画布 `@图片N` 必须能对上同一张图。
 */
export function parsePictureReferenceIndex(raw: string): number | null {
    const value = String(raw || "").trim();
    if (!value) return null;
    const match = value.match(/^@?<?\s*(?:Picture|Image|图片|图)\s*([1-9]\d?)\s*>?$/i);
    if (!match) return null;
    const index = Number(match[1]);
    return Number.isFinite(index) && index > 0 ? index : null;
}

/** 规范成画布 chip 标签：`图片N`（中文 locale 下与 `imageReferenceLabel` 一致）。 */
export function canonicalImageReferenceLabelFromToken(raw: string): string | null {
    const index = parsePictureReferenceIndex(raw);
    if (index == null) return null;
    return imageReferenceLabel(index - 1);
}

/**
 * 同一张参考图在正文里可能出现的写法；chip 解析时全部映射回 `canonical`（通常是 `图片N`）。
 *
 * 含 `<Picture N>` / `<Image N>`：UI 收成缩略图 chip，序列化时由输入框把尖括号原文写回
 *（见 `CanvasPromptChipInput` 的 `serializeAs`），以免 H3 结构 token 丢 `<>`。
 */
export function imageReferenceAliases(canonicalLabel: string): string[] {
    const index = parsePictureReferenceIndex(canonicalLabel);
    if (index == null) return [canonicalLabel];
    const aliases = [
        canonicalLabel,
        `@${canonicalLabel}`,
        `图片${index}`,
        `@图片${index}`,
        `图${index}`,
        `@图${index}`,
        `Picture ${index}`,
        `Picture${index}`,
        `@Picture ${index}`,
        `@Picture${index}`,
        `<Picture ${index}>`,
        `<Picture${index}>`,
        `Image ${index}`,
        `Image${index}`,
        `@Image ${index}`,
        `<Image ${index}>`,
        `<Image${index}>`,
    ];
    return Array.from(new Set(aliases));
}
