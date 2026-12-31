import { imageReferenceAliases, imageReferenceLabel, parsePictureReferenceIndex } from "@/lib/image-reference-prompt";
import i18n from "@/i18n";
import { getNodeDefinition } from "@/lib/canvas/node-registry";
import { getDataUrlByteSize, readImageMeta } from "@/lib/image-utils";
import { isUsableMediaUrl } from "@/lib/object-url";
import { imageToDataUrl } from "@/services/image-storage";
import { resolvePrimaryMediaSlot } from "@/lib/canvas/canvas-primary-media";
import { CanvasNodeType, type CanvasConnection, type CanvasNodeData } from "@/types/canvas";

export type CanvasResourceKind = "image" | "video" | "audio" | "text" | "camera";

export type CanvasResourceReference = {
    id: string;
    nodeId: string;
    kind: CanvasResourceKind;
    label: string;
    title: string;
    previewUrl?: string;
    /**
     * 打开跨机 / 刷新草稿后 previewUrl 常被 scrub 成空，引用 chip 靠这个 key 从本地库重建小图。
     * 优先 thumbnailStorageKey（更轻），没有再退主图 storageKey。
     */
    previewStorageKey?: string;
    text?: string;
    active: boolean;
};

export function buildNodeMentionReferences(node: CanvasNodeData, nodes: CanvasNodeData[], connections: CanvasConnection[]) {
    return labelResourceNodes(getMentionResourceNodes(node.id, nodes, connections), true);
}

/**
 * 从正文里精确收集被 @ / 点名的资源（与输入框 chip 同一套最长别名优先规则）。
 * 禁止用 `text.includes("图片1")`：会把 `@图片10` 误判成也点了 `图片1`。
 */
export function collectMentionedReferences(text: string, references: CanvasResourceReference[]): CanvasResourceReference[] {
    const value = String(text || "");
    if (!value.trim() || !references.length) return [];

    const byLabel = new Map(references.map((reference) => [reference.label, reference]));
    const aliasToLabel = new Map<string, string>();
    for (const reference of references) {
        aliasToLabel.set(reference.label, reference.label);
        aliasToLabel.set(`@${reference.label}`, reference.label);
        if (reference.kind === "image") {
            for (const alias of imageReferenceAliases(reference.label)) {
                if (!aliasToLabel.has(alias)) aliasToLabel.set(alias, reference.label);
            }
            const index = parsePictureReferenceIndex(reference.label);
            if (index != null) {
                for (const alias of imageReferenceAliases(`图片${index}`)) {
                    if (!aliasToLabel.has(alias)) aliasToLabel.set(alias, reference.label);
                }
            }
        }
    }

    const aliases = Array.from(aliasToLabel.keys()).sort((a, b) => b.length - a.length);
    if (!aliases.length) return [];
    const pattern = new RegExp(`(${aliases.map(escapeRegExp).join("|")})`, "g");
    const seen = new Set<string>();
    const matched: CanvasResourceReference[] = [];
    for (const match of value.matchAll(pattern)) {
        const raw = match[0];
        const label = aliasToLabel.get(raw);
        const reference = label ? byLabel.get(label) : undefined;
        if (!reference || seen.has(reference.nodeId)) continue;
        seen.add(reference.nodeId);
        matched.push(reference);
    }
    return matched;
}

function escapeRegExp(value: string) {
    return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function buildCanvasResourceReferences(nodes: CanvasNodeData[]) {
    return labelResourceNodes(nodes, true);
}

/**
 * 给一组**按连线到达顺序排好的节点 id** 就地编号（与渲染时用的 `labelResourceNodes` 同实现、同口径：
 * 同类型各自计数，图片 → `图片1` / `图片2`…）。
 *
 * 为什么需要它：一键铺链时节点与连线都还在内存里、没落库，走不了 `buildNodeMentionReferences`；
 * 但写进「图片 / 视频节点提示词」的资产绑定文字必须与提示词输入框里渲染出的 chip 标签**逐字一致**
 * —— 标签对不上，那段文字就只会退化成纯文本、不会被识别成参考图引用。所以复用同一个计数器。
 *
 * 注意：判定「是不是资源」用的是同一个 `resourceKind` —— 空壳图片节点（既没有可见 content、
 * 也没有 storageKey）不算资源、不占编号；这正是「刚铺完链时资产图从 `图片1` 起编号」的原因。
 * 🔴 只有 content、本地字节丢了但还留着 storageKey 的节点**仍然算资源**（引用栏不能消失，
 * 生成侧靠 `imageToDataUrl(storageKey)` 再读盘；真读不到再报错）。
 */
export function labelResourceNodeIds(nodeIds: ReadonlyArray<string | undefined | null>, nodes: CanvasNodeData[]) {
    const byId = new Map(nodes.map((node) => [node.id, node]));
    return labelResourceNodes(nodeIds.map((id) => (id ? byId.get(id) : undefined)).filter((node): node is CanvasNodeData => Boolean(node)), true);
}

export async function resolveCanvasReferenceImages(references: CanvasResourceReference[], nodes: CanvasNodeData[]) {
    const nodesById = new Map(nodes.map((node) => [node.id, node]));
    return Promise.all(references.filter((reference) => reference.kind === "image").map(async (reference) => {
        const node = nodesById.get(reference.nodeId);
        if (!node) throw new Error(i18n.t("agent.composer.mentions.resourceMissing", { title: reference.title }));
        // 只读折叠外最上层主图；不要把 images[] 历史版本塞进 imageToDataUrl 候选。
        const slot = resolvePrimaryMediaSlot(node);
        const metadata = node.metadata;
        const useLegacyTop = !slot?.fromImagesList;
        const dataUrl = await imageToDataUrl({
            storageKey: slot?.storageKey || (useLegacyTop ? metadata?.storageKey : undefined),
            thumbnailStorageKey: slot?.thumbnailStorageKey || (useLegacyTop ? metadata?.thumbnailStorageKey : undefined),
            storageKeys: [
                slot?.storageKey,
                slot?.thumbnailStorageKey,
                ...(useLegacyTop ? [metadata?.storageKey, metadata?.thumbnailStorageKey] : []),
            ],
            url: reference.previewUrl,
            urls: [
                reference.previewUrl,
                slot?.content,
                slot?.thumbnailContent,
                ...(useLegacyTop ? [metadata?.content, metadata?.thumbnailContent] : []),
            ],
            nodeId: node.id,
        });
        if (!dataUrl.startsWith("data:image/")) throw new Error(i18n.t("agent.composer.mentions.imageReadFailed", { title: reference.title }));
        const width = slot?.naturalWidth || (useLegacyTop ? metadata?.naturalWidth : undefined);
        const height = slot?.naturalHeight || (useLegacyTop ? metadata?.naturalHeight : undefined);
        const meta = width && height
            ? { width, height, mimeType: slot?.mimeType || metadata?.mimeType || dataUrl.match(/^data:([^;]+)/)?.[1] || "image/png" }
            : await readImageMeta(dataUrl);
        return {
            id: `canvas:${node.id}`,
            name: reference.title,
            type: slot?.mimeType || metadata?.mimeType || meta.mimeType,
            size: slot?.bytes || metadata?.bytes || getDataUrlByteSize(dataUrl),
            width: meta.width,
            height: meta.height,
            url: reference.previewUrl || dataUrl,
            dataUrl,
        };
    }));
}

export function getMentionResourceNodes(nodeId: string, nodes: CanvasNodeData[], connections: CanvasConnection[]) {
    const self = nodes.find((node) => node.id === nodeId);
    const ownInputs = self?.type === CanvasNodeType.Script
        ? getScriptDirectResourceNodes(nodeId, nodes, connections)
        : getContextResourceNodes(nodeId, nodes, connections);
    const hubInputs = getConnectedConfigResourceNodes(nodeId, nodes, connections);
    // 脚本生成器：直连（双向）+ Config 枢纽并集；有直连时也不能丢掉 Config 上的音色。
    if (self?.type === CanvasNodeType.Script) {
        if (!ownInputs.length) return hubInputs;
        if (!hubInputs.length) return ownInputs;
        const seen = new Set(ownInputs.map((node) => node.id));
        return [...ownInputs, ...hubInputs.filter((node) => !seen.has(node.id))];
    }
    if (ownInputs.length) return ownInputs;
    // Only fall back to a shared Config hub when nothing is wired directly to this node.
    return hubInputs;
}

export function getGenerationResourceNodes(nodeId: string, nodes: CanvasNodeData[], connections: CanvasConnection[]) {
    const generating = nodes.find((node) => node.id === nodeId);
    const ownInputs = getContextResourceNodes(nodeId, nodes, connections);

    // Config / Merge panels are hubs: every resource wired into them is intentional input.
    if (generating?.type === CanvasNodeType.Config || generating?.type === CanvasNodeType.Merge) {
        return ownInputs;
    }

    // Image / video / audio / chat: prefer only what the user wired into THIS node.
    // Pulling sibling images from a shared Config hub made it look like "related images
    // all got connected" when the user only linked one picture.
    if (ownInputs.length) return ownInputs;

    // Legacy layouts: generator → Config with resources only on the Config.
    return getConnectedConfigResourceNodes(nodeId, nodes, connections);
}

function getContextResourceNodes(nodeId: string, nodes: CanvasNodeData[], connections: CanvasConnection[]) {
    return connections
        .filter((connection) => connection.toNodeId === nodeId)
        .map((connection) => nodes.find((node) => node.id === connection.fromNodeId))
        .filter((node): node is CanvasNodeData => Boolean(node && isResourceNode(node)));
}

/** 脚本生成器：音频/图双向直连都算上游（用户从脚本拖到音频或反过来都要能挂音色）。 */
function getScriptDirectResourceNodes(nodeId: string, nodes: CanvasNodeData[], connections: CanvasConnection[]) {
    const incoming = getContextResourceNodes(nodeId, nodes, connections);
    const outgoing = connections
        .filter((connection) => connection.fromNodeId === nodeId)
        .map((connection) => nodes.find((node) => node.id === connection.toNodeId))
        .filter((node): node is CanvasNodeData => Boolean(node && isResourceNode(node)));
    if (!outgoing.length) return incoming;
    const seen = new Set(incoming.map((node) => node.id));
    return [...incoming, ...outgoing.filter((node) => !seen.has(node.id))];
}

function getConnectedConfigResourceNodes(nodeId: string, nodes: CanvasNodeData[], connections: CanvasConnection[]) {
    // Script → Config 或 Config → Script 都认：用户连线方向不统一。
    const configConnection =
        connections.find((connection) => connection.fromNodeId === nodeId && nodes.find((node) => node.id === connection.toNodeId)?.type === CanvasNodeType.Config) ||
        connections.find((connection) => connection.toNodeId === nodeId && nodes.find((node) => node.id === connection.fromNodeId)?.type === CanvasNodeType.Config);
    if (!configConnection) return [];
    const configId = configConnection.fromNodeId === nodeId ? configConnection.toNodeId : configConnection.fromNodeId;
    return getContextResourceNodes(configId, nodes, connections).filter((node) => node.id !== nodeId);
}

function pickResourcePreviewStorageKey(node: CanvasNodeData): string | undefined {
    const slot = resolvePrimaryMediaSlot(node);
    const meta = node.metadata;
    // 只认主槽；不要扫 images[] 历史版本当 chip 预览源。
    for (const candidate of [slot?.thumbnailStorageKey, meta?.thumbnailStorageKey, slot?.storageKey, meta?.storageKey]) {
        const value = String(candidate || "").trim();
        if (value) return value;
    }
    return undefined;
}

function labelResourceNodes(nodes: CanvasNodeData[], active: boolean) {
    const counts: Record<CanvasResourceKind, number> = { image: 0, video: 0, audio: 0, text: 0, camera: 0 };
    return nodes.flatMap((node): CanvasResourceReference[] => {
        const kind = resourceKind(node);
        if (!kind) return [];
        const index = counts[kind]++;
        const label = labelForKind(kind, index);
        return [
            {
                id: node.id,
                nodeId: node.id,
                kind,
                label,
                title: node.title || label,
                // 芯片 / 提示词内嵌缩略图专用：绝不能塞整图 data URL 或成片视频，
                // 否则选中「连了很多资产的视频节点」时一次解码几十张全尺寸图会明显卡顿。
                previewUrl: pickResourcePreviewUrl(node),
                previewStorageKey: kind === "image" ? pickResourcePreviewStorageKey(node) : undefined,
                text: resourceText(node),
                active,
            },
        ];
    });
}

/**
 * 参考图 chip / @提及菜单的预览地址。
 * 优先 thumbnail；没有缩略图时才用小体积 https 原图；超大 data: / 视频本体一律不挂预览（退回图标）。
 */
function pickResourcePreviewUrl(node: CanvasNodeData): string | undefined {
    const slot = resolvePrimaryMediaSlot(node);
    const meta = node.metadata;
    // 只认主槽缩略图 / 内容；折叠历史不参与 chip 预览。
    for (const candidate of [slot?.thumbnailContent, meta?.thumbnailContent, slot?.content]) {
        const value = String(candidate || "").trim();
        // 跳过刷新残留 / 已 revoke 的 blob，避免 chip <img> 刷 ERR_FILE_NOT_FOUND。
        if (value && isUsableMediaUrl(value)) {
            if (/^data:video\//i.test(value)) continue;
            if (/^data:image\//i.test(value) && value.length > 48_000) continue;
            return value;
        }
    }

    // 视频成片不能当 chip 的 <video src>：选中节点时会同时拉多段片头解码。
    if (node.type === CanvasNodeType.Video) return undefined;

    const content = String(meta?.content || "").trim();
    if (content && isUsableMediaUrl(content)) {
        if (/^data:video\//i.test(content)) return undefined;
        // ~36KB base64 ≈ 很小的缩略图；更大的 data: 原图放进几十个 chip 会卡死打开面板。
        if (/^data:image\//i.test(content) && content.length > 48_000) return undefined;
        return content;
    }

    const resource = getNodeDefinition(node.type)?.resource?.(node);
    const url = String(resource?.url || "").trim();
    if (!url || !isUsableMediaUrl(url) || /^data:video\//i.test(url)) return undefined;
    if (/^data:image\//i.test(url) && url.length > 48_000) return undefined;
    return url || undefined;
}

function labelForKind(kind: CanvasResourceKind, index: number) {
    if (kind === "image") return imageReferenceLabel(index);
    if (kind === "video") return i18n.t("canvas.configNode.videoReferences") + ` ${index + 1}`;
    if (kind === "audio") return i18n.t("canvas.configNode.audioReferences") + ` ${index + 1}`;
    return i18n.t("canvas.composer.resources.text", { index: index + 1 });
}

function isResourceNode(node: CanvasNodeData) {
    return Boolean(resourceKind(node));
}

function resourceText(node: CanvasNodeData): string | undefined {
    if (node.type === CanvasNodeType.Text) return node.metadata?.content || node.metadata?.prompt;
    const resource = getNodeDefinition(node.type)?.resource?.(node);
    return resource?.kind === "text" ? resource.text : undefined;
}

/** 可见 URL（活 blob / https / data）或本地库线索（storageKey）—— 缺 content 不等于没资产。 */
function hasMediaAssetHint(node: CanvasNodeData): boolean {
    const meta = node.metadata;
    if (!meta) return false;
    if (meta.storageKey || meta.thumbnailStorageKey) return true;
    if ((meta.images || []).some((image) => image.storageKey || image.thumbnailStorageKey || isUsableMediaUrl(image.content) || isUsableMediaUrl(image.thumbnailContent))) {
        return true;
    }
    return isUsableMediaUrl(meta.content) || isUsableMediaUrl(meta.thumbnailContent);
}

function resourceKind(node: CanvasNodeData): CanvasResourceKind | null {
    // 图 / 标注 / 视频：跟音频一样认 storageKey。否则「本地文件缺失」只清掉了 object URL，
    // 引用栏整条蒸发，看起来像「识别不到图」——其实连线还在，只是判定过严。
    if (node.type === CanvasNodeType.Image || node.type === CanvasNodeType.Annotate) {
        return hasMediaAssetHint(node) ? "image" : null;
    }
    if (node.type === CanvasNodeType.Video) {
        return hasMediaAssetHint(node) ? "video" : null;
    }
    if (node.type === CanvasNodeType.Audio && (node.metadata?.content || node.metadata?.storageKey)) return "audio";
    if (node.type === CanvasNodeType.Text && (node.metadata?.content || node.metadata?.prompt)) return "text";
    // Plugin nodes declare their input eligibility through definition.resource.
    return getNodeDefinition(node.type)?.resource?.(node)?.kind || null;
}
