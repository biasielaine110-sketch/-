import type { AiTextMessage } from "@/services/api/image";
import i18n from "@/i18n";
import { imageReferenceLabel } from "@/lib/image-reference-prompt";
import type { ReferenceImage } from "@/types/image";
import type { ReferenceAudio, ReferenceVideo } from "@/types/media";
import { CanvasNodeType, type CanvasConnection, type CanvasNodeData } from "@/types/canvas";
import { resolvePrimaryMediaSlot } from "@/lib/canvas/canvas-primary-media";
import { getGenerationResourceNodes } from "@/lib/canvas/canvas-resource-references";

export type NodeGenerationContext = {
    prompt: string;
    referenceImages: ReferenceImage[];
    referenceVideos: ReferenceVideo[];
    referenceAudios: ReferenceAudio[];
    textCount: number;
    imageCount: number;
    videoCount: number;
    audioCount: number;
};

export type NodeGenerationInput = {
    nodeId: string;
    type: "text" | "image" | "video" | "audio";
    title: string;
    text?: string;
    image?: ReferenceImage;
    video?: ReferenceVideo;
    audio?: ReferenceAudio;
};

export function buildNodeGenerationContext(nodeId: string, nodes: CanvasNodeData[], connections: CanvasConnection[], prompt: string): NodeGenerationContext {
    const inputs = buildNodeGenerationInputs(nodeId, nodes, connections);
    const sourceNode = nodes.find((node) => node.id === nodeId);
    if (sourceNode?.type === CanvasNodeType.Config && Boolean(sourceNode.metadata?.composerContent?.trim())) {
        return buildComposerGenerationContext(inputs, prompt);
    }

    const upstreamText = inputs
        .map((input) => input.text)
        .filter(Boolean)
        .join("\n\n");
    const referenceImages = inputs.map((input) => input.image).filter((image): image is ReferenceImage => Boolean(image));
    const referenceVideos = inputs.map((input) => input.video).filter((video): video is ReferenceVideo => Boolean(video));
    const referenceAudios = inputs.map((input) => input.audio).filter((audio): audio is ReferenceAudio => Boolean(audio));

    return {
        prompt: mergePromptWithUpstream(prompt, upstreamText),
        referenceImages,
        referenceVideos,
        referenceAudios,
        textCount: inputs.filter((input) => input.type === "text").length,
        imageCount: referenceImages.length,
        videoCount: referenceVideos.length,
        audioCount: referenceAudios.length,
    };
}

/** Join user prompt + connected text once; skip when the prompt already carries the same upstream body. */
function mergePromptWithUpstream(prompt: string, upstreamText: string) {
    const base = prompt.trim();
    const upstream = upstreamText.trim();
    if (!upstream) return base;
    if (!base) return upstream;
    if (base === upstream || base.endsWith(upstream)) return base;
    return `${base}\n\n${upstream}`;
}

function buildComposerGenerationContext(inputs: NodeGenerationInput[], prompt: string): NodeGenerationContext {
    const inputByNodeId = new Map(inputs.map((input) => [input.nodeId, input]));
    const selectedInputs: NodeGenerationInput[] = [];
    const labelByNodeId = new Map<string, string>();
    const textBlocks: string[] = [];
    const counts = { image: 0, video: 0, audio: 0, text: 0 };
    let hasToken = false;
    let lastIndex = 0;
    let nextPrompt = "";

    for (const match of prompt.matchAll(/@\[node:([^\]]+)\]/g)) {
        if (match.index === undefined) continue;
        hasToken = true;
        nextPrompt += prompt.slice(lastIndex, match.index);
        const input = inputByNodeId.get(match[1]);
        if (input) {
            let label = labelByNodeId.get(input.nodeId);
            if (!label) {
                label = generationLabel(input.type, counts[input.type]++);
                labelByNodeId.set(input.nodeId, label);
                if (input.type === "text") textBlocks.push(`【${label}】\n${input.text || ""}`);
                else selectedInputs.push(input);
            }
            nextPrompt += input.type === "text" ? `【${label}】` : label;
        }
        lastIndex = match.index + match[0].length;
    }

    nextPrompt += prompt.slice(lastIndex);
    if (textBlocks.length) nextPrompt = `${nextPrompt.trim()}\n\n${textBlocks.join("\n\n")}`;

    // @mentions shape the prompt text; connected media always count as API references
    // (Config panel shows linked images even when the user did not @ them).
    const mentionedImages = selectedInputs.map((input) => input.image).filter((image): image is ReferenceImage => Boolean(image));
    const mentionedVideos = selectedInputs.map((input) => input.video).filter((video): video is ReferenceVideo => Boolean(video));
    const mentionedAudios = selectedInputs.map((input) => input.audio).filter((audio): audio is ReferenceAudio => Boolean(audio));
    const connectedImages = inputs.map((input) => input.image).filter((image): image is ReferenceImage => Boolean(image));
    const connectedVideos = inputs.map((input) => input.video).filter((video): video is ReferenceVideo => Boolean(video));
    const connectedAudios = inputs.map((input) => input.audio).filter((audio): audio is ReferenceAudio => Boolean(audio));
    const referenceImages = mentionedImages.length ? mentionedImages : connectedImages;
    const referenceVideos = mentionedVideos.length ? mentionedVideos : connectedVideos;
    const referenceAudios = mentionedAudios.length ? mentionedAudios : connectedAudios;

    return {
        prompt: hasToken ? nextPrompt : prompt,
        referenceImages,
        referenceVideos,
        referenceAudios,
        textCount: hasToken ? counts.text : inputs.filter((input) => input.type === "text").length,
        imageCount: referenceImages.length,
        videoCount: referenceVideos.length,
        audioCount: referenceAudios.length,
    };
}

export function buildNodeGenerationInputs(nodeId: string, nodes: CanvasNodeData[], connections: CanvasConnection[]): NodeGenerationInput[] {
    return getGenerationResourceNodes(nodeId, nodes, connections).flatMap((node): NodeGenerationInput[] => {
        const image = readReferenceImage(node);
        if (image) return [{ nodeId: node.id, type: "image" as const, title: node.title, image }];
        const video = readReferenceVideo(node);
        if (video) return [{ nodeId: node.id, type: "video" as const, title: node.title, video }];
        const audio = readReferenceAudio(node);
        if (audio) return [{ nodeId: node.id, type: "audio" as const, title: node.title, audio }];
        const text = readNodeTextInput(node);
        if (text) return [{ nodeId: node.id, type: "text" as const, title: node.title, text }];
        return [];
    });
}

export function buildNodeResponseMessages(context: NodeGenerationContext): AiTextMessage[] {
    if (!context.referenceImages.length) {
        return [{ role: "user", content: context.prompt }];
    }

    return [
        {
            role: "user",
            content: [{ type: "text" as const, text: context.prompt }, ...context.referenceImages.map((image) => ({ type: "image_url" as const, image_url: { url: image.dataUrl } }))],
        },
    ];
}

export async function hydrateNodeGenerationContext(context: NodeGenerationContext) {
    const { imageToDataUrl } = await import("@/services/image-storage");
    const referenceImages = (
        await Promise.all(
            context.referenceImages.map(async (image) => {
                try {
                    const dataUrl = await imageToDataUrl({ ...image, nodeId: image.id, urls: image.fallbackUrls, storageKeys: image.storageKeys });
                    if (!dataUrl?.startsWith("data:image/") && !/^https?:\/\//i.test(dataUrl || "")) return null;
                    return { ...image, dataUrl };
                } catch {
                    return null;
                }
            }),
        )
    ).filter((image): image is NonNullable<typeof image> => Boolean(image));
    if (context.referenceImages.length && !referenceImages.length) {
        throw new Error(i18n.t("apiErrors.metasoH3ImageUnreadable"));
    }
    return { ...context, referenceImages, imageCount: referenceImages.length };
}

function readNodeTextInput(node: CanvasNodeData) {
    if (node.type === CanvasNodeType.Text) return node.metadata?.content || node.metadata?.prompt || "";
    return node.metadata?.prompt || "";
}

function generationLabel(type: NodeGenerationInput["type"], index: number) {
    if (type === "image") return imageReferenceLabel(index);
    if (type === "video") return i18n.t("canvas.configNode.videoReferences") + ` ${index + 1}`;
    if (type === "audio") return i18n.t("canvas.configNode.audioReferences") + ` ${index + 1}`;
    return i18n.t("canvas.composer.resources.text", { index: index + 1 });
}

function readReferenceImage(node: CanvasNodeData): ReferenceImage | null {
    if (node.type !== CanvasNodeType.Image && node.type !== CanvasNodeType.Annotate) return null;
    // 只认折叠外最上层主图；历史版本（images 里非主槽）一律不进对话识别。
    const slot = resolvePrimaryMediaSlot(node);
    if (!slot) return null;
    const storageKeys: string[] = [];
    const urls: string[] = [];
    const pushKey = (value?: string) => {
        const text = String(value || "").trim();
        if (text && !storageKeys.includes(text)) storageKeys.push(text);
    };
    const pushUrl = (value?: string) => {
        const text = String(value || "").trim();
        if (!text) return;
        if (/^(image|media):/i.test(text)) {
            pushKey(text);
            return;
        }
        if (!urls.includes(text)) urls.push(text);
    };
    pushKey(slot.storageKey);
    pushKey(slot.thumbnailStorageKey);
    pushUrl(slot.content);
    pushUrl(slot.thumbnailContent);
    if (!storageKeys.length && !urls.length) return null;
    const preview = urls.find((url) => url.startsWith("data:image/") || /^https?:\/\//i.test(url)) || urls[0] || "";
    return {
        id: node.id,
        name: `${node.title || node.id}.png`,
        type: slot.mimeType || node.metadata?.mimeType || "image/png",
        dataUrl: preview,
        url: /^https?:\/\//i.test(preview) ? preview : undefined,
        storageKey: storageKeys[0],
        thumbnailStorageKey: storageKeys.find((key) => key.includes(":thumb")) || storageKeys[1],
        storageKeys,
        fallbackUrls: urls,
    };
}

function readReferenceVideo(node: CanvasNodeData): ReferenceVideo | null {
    if (node.type !== CanvasNodeType.Video) return null;
    // 多版本视频与图片同结构：只取最上层主片，折叠历史不进对话。
    // 有 images[] 主槽时禁止回落顶层 metadata.content（同窗重生时空主槽会误读成片）。
    const slot = resolvePrimaryMediaSlot(node);
    const url = String((slot?.fromImagesList ? slot.content : slot?.content || node.metadata?.content) || "").trim();
    const storageKey = String((slot?.fromImagesList ? slot.storageKey : slot?.storageKey || node.metadata?.storageKey) || "").trim();
    // 远程成片签名常会过期；只要本地库还有 storageKey，对话侧仍应能抽帧 / 内联。
    if (!url && !storageKey) return null;
    return {
        id: node.id,
        name: `${node.title || node.id}.mp4`,
        type: slot?.mimeType || node.metadata?.mimeType || "video/mp4",
        url: url || storageKey,
        storageKey: storageKey || undefined,
        bytes: slot?.bytes || node.metadata?.bytes,
        width: slot?.naturalWidth || node.metadata?.naturalWidth,
        height: slot?.naturalHeight || node.metadata?.naturalHeight,
        durationMs: node.metadata?.durationMs,
    };
}

function readReferenceAudio(node: CanvasNodeData): ReferenceAudio | null {
    if (node.type !== CanvasNodeType.Audio) return null;
    const url = node.metadata?.content || node.metadata?.storageKey || "";
    if (!url) return null;
    return {
        id: node.id,
        name: `${node.title || node.id}.mp3`,
        type: node.metadata?.mimeType || "audio/mpeg",
        url,
        storageKey: node.metadata?.storageKey,
        durationMs: node.metadata?.durationMs,
    };
}
