import { getNodeSpec } from "@/constant/canvas";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

/**
 * In-place node type conversion.
 *
 * Image and video nodes are two flavours of the same "generation slot": same left/right handles, same
 * prompt, same incoming references. So the conversion rewrites the node instead of recreating it —
 * the id never changes, which is what keeps every connection, group membership, merge slot and
 * mention label pointing at the same node.
 *
 * A video node can also become a **MochiAni** node: that node is a generation panel too (prompt +
 * incoming references as material), it just delegates the work to MochiAni through the local bridge.
 * The same in-place rule applies — the connections a video node has are exactly the references the
 * MochiAni node needs, so recreating it would drop them.
 *
 * The payload the node renders cannot cross the boundary (a `<video>` pointed at an image is a broken
 * node, and vice versa), so it is *parked* under `metadata.convertedMedia[<type it belonged to>]`
 * rather than dropped: converting back restores it, and because the parked `storageKey` is still
 * referenced by the project JSON, the asset cleanup keeps the file on disk.
 */
const CONVERSION_TARGETS: Record<string, CanvasNodeType[]> = {
    [CanvasNodeType.Image]: [CanvasNodeType.Video],
    [CanvasNodeType.Video]: [CanvasNodeType.Image, CanvasNodeType.Mochiani],
    [CanvasNodeType.Mochiani]: [CanvasNodeType.Video],
};

/** The types this node can be converted into, in menu order. */
export function nodeConversionTargets(type: string): CanvasNodeType[] {
    return CONVERSION_TARGETS[type] || [];
}

/** Primary target (first of `nodeConversionTargets`) — kept for callers that only want one. */
export function nodeConversionTarget(type: string): CanvasNodeType | null {
    return nodeConversionTargets(type)[0] || null;
}

/** The media payload the node renders — parked wholesale on conversion. */
const MEDIA_FIELDS = [
    "content",
    "storageKey",
    "thumbnailContent",
    "thumbnailStorageKey",
    "mimeType",
    "bytes",
    "durationMs",
    "naturalWidth",
    "naturalHeight",
    "images",
    "primaryImageId",
    "midjourneyTaskId",
    "midjourneyIndex",
] as const;

/** Generation knobs that only ever applied to one of the two types. */
const IMAGE_ONLY_FIELDS = ["size", "quality", "count", "background", "mjVersion", "generationType", "freeResize"] as const;
const VIDEO_ONLY_FIELDS = ["seconds", "videoResolution", "vquality", "generateAudio", "watermark", "steps", "refImageSize", "samplerName", "scheduler", "seedMode", "seed", "audioMode"] as const;
/** MochiAni 节点自己的东西：模型/渠道/参数偏好、上一次任务快照、提示词镜像。 */
const MOCHIANI_ONLY_FIELDS = ["mochianiConfig", "mochianiRun", "mochianiPrompt"] as const;

/** Knobs are a real user choice even when falsy (`generateAudio: false`), so they always travel. */
const SOURCE_TYPE_KNOBS: Record<string, readonly string[]> = {
    [CanvasNodeType.Image]: IMAGE_ONLY_FIELDS,
    [CanvasNodeType.Video]: VIDEO_ONLY_FIELDS,
    [CanvasNodeType.Mochiani]: MOCHIANI_ONLY_FIELDS,
};

type MetadataBag = Record<string, unknown>;

/**
 * A placeholder — not a payload. An untouched node ships `content: ""`, and parking that would keep a
 * useless `convertedMedia` record on every empty node (growing the project JSON) for media that does
 * not exist. Absence is already lossless for a placeholder.
 */
function isPlaceholder(value: unknown) {
    if (value === undefined || value === null || value === "") return true;
    return Array.isArray(value) && value.length === 0;
}

function moveField(from: MetadataBag, to: MetadataBag, field: string, skipPlaceholders = false) {
    if (!(field in from)) return;
    const value = from[field];
    delete from[field];
    if (value === undefined) return;
    if (skipPlaceholders && isPlaceholder(value)) return;
    to[field] = value;
}

/** Does this payload still hold something the node could render? Decides the restored status. */
function hasRenderableMedia(snapshot: MetadataBag) {
    if (typeof snapshot.content === "string" && snapshot.content) return true;
    if (typeof snapshot.storageKey === "string" && snapshot.storageKey) return true;
    const images = snapshot.images;
    return Array.isArray(images) && images.some((image) => Boolean((image as { content?: string })?.content));
}

/**
 * An export / draft round trip scrubs `blob:` URLs while the storage key survives, so a restored
 * payload can come back with a key and no URL. Seeding the URL with the key keeps the display layer
 * on its normal recovery path — a candidate that fails to load is what makes it rebuild a live URL
 * from the key — instead of rendering a blank node for media that is still on disk.
 */
function restoredUrl(content: unknown, storageKey: unknown) {
    if (typeof content === "string" && content) return content;
    return typeof storageKey === "string" ? storageKey : "";
}

function restoreMedia(target: MetadataBag, snapshot: MetadataBag) {
    Object.assign(target, snapshot);
    target.content = restoredUrl(snapshot.content, snapshot.storageKey);
    if (snapshot.thumbnailStorageKey || snapshot.thumbnailContent) target.thumbnailContent = restoredUrl(snapshot.thumbnailContent, snapshot.thumbnailStorageKey);
    if (Array.isArray(snapshot.images)) {
        target.images = snapshot.images.map((image) => {
            const entry = { ...(image as MetadataBag) };
            entry.content = restoredUrl(entry.content, entry.storageKey);
            if (entry.thumbnailStorageKey || entry.thumbnailContent) entry.thumbnailContent = restoredUrl(entry.thumbnailContent, entry.thumbnailStorageKey);
            return entry;
        });
    }
}

/**
 * MochiAni → 视频节点：把面板里那条成片变成节点的媒体。
 *
 * 以前只认「这个节点曾经是视频节点时留下的 payload」。但 MochiAni 节点上的片子往往是它自己生成的
 * （`createBridgeVideoNode` 只在用户点「放到画布」时才把 `content` 镜像回宿主节点），没点过就**没有 payload**
 * —— 转完是一个**空视频节点**（用户 2026-12-06 截图里那个「空视频节点」就是这么来的）。
 *
 * 兜底顺序：本机留档 `localKey`（不会过期）→ 面板里的远程 `videoUrl`（MochiAni 临时地址）。
 * `content` 故意留空、由 `restoredUrl` 用 `storageKey` 顶上 —— 远程地址可能早就失效，
 * 别让它抢了播放源（远程失效时再回退反而更糟）。
 */
function adoptMochianiRunVideo(target: MetadataBag, parked: MetadataBag) {
    if (hasRenderableMedia(target)) return;
    const run = parked.mochianiRun as MetadataBag | undefined;
    if (!run || typeof run !== "object") return;
    const localKey = typeof run.localKey === "string" ? run.localKey : "";
    const remote = typeof run.videoUrl === "string" ? run.videoUrl : "";
    if (!localKey && !remote) return;
    if (localKey) {
        target.storageKey = localKey;
        target.content = restoredUrl("", localKey);
        if (typeof run.localMime === "string" && run.localMime) target.mimeType = run.localMime;
        if (typeof run.localBytes === "number" && run.localBytes > 0) target.bytes = run.localBytes;
        if (typeof run.localDurationMs === "number" && run.localDurationMs > 0) target.durationMs = run.localDurationMs;
        return;
    }
    target.content = remote;
}

/**
 * 视频节点的尺寸：宽取 spec 的宽，高按媒体真实比例算。
 *
 * 从 MochiAni 面板（560×820）收回成视频节点时，以前**沿用面板尺寸** —— 一段 16:9 的片子被塞进
 * 一块巨大的竖框里居中，用户看到的就是「转完大小和效果都不对」。
 *
 * 比例来源，按可信度排：
 *  1. `naturalWidth / naturalHeight`（节点是真视频、且元数据已探过）；
 *  2. MochiAni 的画幅偏好 `mochianiConfig.aspectRatio`（默认 9:16）—— 成片就是按它出的，
 *     MochiAni 节点本身不存自然尺寸，不读这个就会把竖屏片子按 16:9 摆；
 *  3. spec 的默认比例。
 */
function videoNodeSizeFor(media: MetadataBag, parked: MetadataBag) {
    const spec = getNodeSpec(CanvasNodeType.Video);
    const width = spec.width;
    const w = Number(media.naturalWidth) || 0;
    const h = Number(media.naturalHeight) || 0;
    if (w > 0 && h > 0) {
        const height = Math.round((width * h) / w);
        return { width, height: Math.max(160, Math.min(1100, height)) };
    }
    const config = parked.mochianiConfig as MetadataBag | undefined;
    const ratio = parseAspectRatio(config?.aspectRatio);
    if (ratio > 0) {
        const height = Math.round(width * ratio);
        return { width, height: Math.max(160, Math.min(1100, height)) };
    }
    return { width, height: spec.height };
}

/** `"9:16"` / `"16/9"` → 高宽比（0.563… / 1.777…）。认不出来返回 0。 */
function parseAspectRatio(value: unknown) {
    if (typeof value !== "string") return 0;
    const match = value.match(/^\s*(\d+(?:\.\d+)?)\s*[:/]\s*(\d+(?:\.\d+)?)\s*$/);
    if (!match) return 0;
    const w = Number(match[1]);
    const h = Number(match[2]);
    if (!(w > 0) || !(h > 0)) return 0;
    return h / w;
}

export function convertNodeType(node: CanvasNodeData, targetType: CanvasNodeType): CanvasNodeData {
    const sourceType = node.type as CanvasNodeType;
    // Only the declared pairs convert, and only into a real target of that pair.
    if (!nodeConversionTargets(sourceType).includes(targetType)) return node;

    const metadata = { ...(node.metadata || {}) } as MetadataBag;
    const parkedByType = { ...((metadata.convertedMedia as Record<string, MetadataBag>) || {}) };
    // The counterpart's payload (if the node was once that type) is consumed by this conversion.
    const restored = parkedByType[targetType];

    // 1. Take off everything that belongs to the type we are leaving. Media travels only when it is
    //    actually there; the knobs and the model travel with it either way.
    const parked: MetadataBag = {};
    for (const field of MEDIA_FIELDS) moveField(metadata, parked, field, true);
    for (const field of SOURCE_TYPE_KNOBS[sourceType] || []) moveField(metadata, parked, field);
    // The model was picked for the source type's capability, so it leaves with the payload.
    moveField(metadata, parked, "model", true);

    // 2. Put the target type's parked payload back, so convert-back is lossless.
    delete parkedByType[targetType];
    if (Object.keys(parked).length) parkedByType[sourceType] = parked;
    if (Object.keys(parkedByType).length) metadata.convertedMedia = parkedByType;
    else delete metadata.convertedMedia;
    if (restored) restoreMedia(metadata, restored);

    // Status is recomputed rather than parked: a stale "error" must not follow the media around.
    delete metadata.errorDetails;
    // MochiAni → 视频：面板里的成片就是节点的媒体（没「放到画布」过的那些全靠这条兜底）。
    if (targetType === CanvasNodeType.Video) adoptMochianiRunVideo(metadata, parked);
    metadata.status = hasRenderableMedia(metadata) ? "success" : "idle";

    // Only a title the user never touched follows the node to its new type.
    const spec = getNodeSpec(targetType);
    const title = node.title === getNodeSpec(sourceType).title ? spec.title : node.title;
    /**
     * 目标尺寸：
     *  · 变 MochiAni（一整块生成面板，塞进视频节点那个框里什么都看不见）：只放大、不缩小；
     *  · 从 MochiAni 收回成视频节点：**缩回去**，按成片真实比例算高（见 `videoNodeSizeFor`）。
     *    沿用 560×820 面板尺寸就是用户报的「大小和效果有问题」。
     *  · 图片 ⇄ 视频：沿用原尺寸（老行为，非空节点之间尺寸本来就由用户定）。
     */
    let width = node.width;
    let height = node.height;
    if (targetType === CanvasNodeType.Mochiani) {
        width = Math.max(node.width, spec.width);
        height = Math.max(node.height, spec.height);
    } else if (sourceType === CanvasNodeType.Mochiani && targetType === CanvasNodeType.Video) {
        const fit = videoNodeSizeFor(metadata, parked);
        width = fit.width;
        height = fit.height;
    }

    return { ...node, type: targetType, title, width, height, metadata: metadata as CanvasNodeData["metadata"] };
}

/** The parked payload this conversion left behind, so the caller can tell the user it was kept. */
export function convertedNodeKeptMedia(converted: CanvasNodeData, sourceType: CanvasNodeType) {
    const parked = converted.metadata?.convertedMedia?.[sourceType];
    return Boolean(parked && (parked.content || parked.storageKey || parked.images?.length));
}
