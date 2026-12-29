import type { ReferenceImage } from "@/types/image";

import i18n from "@/i18n";

export function imageReferenceLabel(index: number) {
    return i18n.t("imageReferences.label", { index: index + 1 });
}

export function buildImageReferencePromptText(prompt: string, references: ReferenceImage[]) {
    const text = prompt.trim();
    if (!references.length) return text;
    const labels = references.map((_, index) => imageReferenceLabel(index));
    return i18n.t("imageReferences.promptPrefix", { labels: labels.join(i18n.t("imageReferences.separator")), prompt: text });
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
