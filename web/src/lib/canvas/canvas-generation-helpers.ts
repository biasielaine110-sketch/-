import { defaultConfig, resolveModelForCapability, resolveModelScript, type AiConfig } from "@/stores/use-config-store";
import i18n from "@/i18n";
import { resolveNativeH3VideoSettingDefaults } from "@/lib/comfyui-native";
import { resolveAutodlH3VideoSettingDefaults } from "@/lib/autodl-h3-comfy";
import { resolveHuimiaoVideoSettingDefaults } from "@/services/api/huimiaovip-media";
import { videoSecondsDefaultForConfig } from "@/components/video-settings-panel";
import { ensureImageThumbnail, refreshImageUrl, resolveImageUrl, uploadImage } from "@/services/image-storage";
import { refreshMediaUrl, resolveMediaUrl } from "@/services/file-storage";
import { isLocalMediaLibraryPermissionLost } from "@/services/local-media-library";
import { imageMetadata, referenceUrl } from "@/lib/canvas/canvas-node-factory";
import { isDeadBlobUrl } from "@/lib/object-url";
import type { NodeGenerationInput } from "@/components/canvas/canvas-node-generation";
import type { CanvasNodeGenerationMode } from "@/components/canvas/canvas-node-prompt-panel";
import type { CanvasImageAngleParams } from "@/components/canvas/canvas-node-angle-dialog";
import type { ReferenceImage } from "@/types/image";
import { CanvasNodeType, type CanvasAssistantMessage, type CanvasAssistantSession, type CanvasConnection, type CanvasNodeData, type CanvasNodeImage, type CanvasNodeMetadata } from "@/types/canvas";

export function imageExtension(dataUrl: string) {
    return dataUrl.match(/^data:image[/]([^;]+)/)?.[1] || dataUrl.match(/image[/]([^;]+)/)?.[1] || "png";
}

export function audioExtension(mimeType?: string) {
    if (mimeType?.includes("wav")) return "wav";
    if (mimeType?.includes("opus")) return "opus";
    if (mimeType?.includes("aac")) return "aac";
    if (mimeType?.includes("flac")) return "flac";
    if (mimeType?.includes("pcm")) return "pcm";
    return "mp3";
}

/**
 * Container extension for a video mime. Naming a WebM payload ".mp4" is not a cosmetic problem:
 * save-blob rewrites the blob's type to match the extension, so the user gets a file that no
 * player opens. Fall back to mp4 (the format every provider emits by default) when the type is
 * unknown — ComfyUI /view and several proxies reply `application/octet-stream` for real MP4s.
 */
export function videoExtension(mimeType?: string) {
    if (mimeType?.includes("webm")) return "webm";
    if (mimeType?.includes("quicktime") || mimeType?.includes("mov")) return "mov";
    if (mimeType?.includes("matroska")) return "mkv";
    return "mp4";
}

export function generationReferenceUrls(context: { referenceImages: ReferenceImage[]; referenceVideos: Array<{ storageKey?: string; url?: string }>; referenceAudios?: Array<{ storageKey?: string; url?: string }> }) {
    return [
        ...context.referenceImages.map(referenceUrl).filter((url): url is string => Boolean(url)),
        ...context.referenceVideos.map((video) => video.storageKey || video.url).filter((url): url is string => Boolean(url)),
        ...(context.referenceAudios || []).map((audio) => audio.storageKey || audio.url).filter((url): url is string => Boolean(url)),
    ];
}

export async function resolveMetadataReferences(metadata: CanvasNodeMetadata) {
    if (metadata.generationType !== "edit") return [];
    if (!metadata.references?.length) return null;
    const references = await Promise.all(
        metadata.references.map(async (url, index) => {
            const dataUrl = url.startsWith("image:") ? await resolveImageUrl(url, "") : url;
            return dataUrl ? { id: `${index}`, name: `reference-${index}.png`, type: "image/png", dataUrl, storageKey: url.startsWith("image:") ? url : undefined } : null;
        }),
    );
    return references.every(Boolean) ? (references as ReferenceImage[]) : null;
}

export type HydrateCanvasMediaOptions = {
    /** `fast` (default): primary + thumbs only — keeps refresh snappy. `full`: every history version. */
    mode?: "fast" | "full";
    /**
     * 每恢复完一个节点就回调一次（渐进首屏用）。
     *
     * 大项目全量 hydrate 要十几秒甚至更久，整批 `await` 会让画布一直空着；项目页因此先画出
     * `markRestoringMedia()` 过的节点，再靠这个回调把媒体一个个贴回去。
     */
    onNode?: (node: CanvasNodeData) => void;
};

/** 远程图床 / 网关地址：本地字节丢了也能直接显示，刷新不应报「本地文件缺失」。 */
function isRemoteHttpUrl(url?: string) {
    return /^https?:\/\//i.test(String(url || "").trim());
}

/** 可展示地址：死 blob（刷新残留 / 已 revoke）视为空；本页登记过的活 blob 保留。 */
function usableDisplayUrl(url?: string) {
    const value = String(url || "").trim();
    if (!value || isDeadBlobUrl(value)) return "";
    return value;
}

/** Errors that only mean "the blob was not readable right now" — cleared once the media resolves again. */
function isRecoverableMediaError(details?: string) {
    if (!details) return true;
    return details === i18n.t("canvas.generation.mediaMissing") || details === i18n.t("canvas.generation.mediaPermissionRequired");
}

/** A lapsed local-folder permission is not data loss — the bytes are still on disk, so say so. */
function recoverableMediaDetail(permissionLost: boolean) {
    return i18n.t(permissionLost ? "canvas.generation.mediaPermissionRequired" : "canvas.generation.mediaMissing");
}

/** After refresh, dead blob: URLs + missing IndexedDB leave empty content — mark as error instead of fake "generating". */
function markMissingMedia<T extends { status?: CanvasNodeImage["status"]; mediaRestoring?: boolean; content?: string; thumbnailContent?: string; storageKey?: string; thumbnailStorageKey?: string; errorDetails?: string }>(image: T, detail: string): T {
    // 调用点都在 hydrate 读库之后：这里拿到的 `blob:` 是刚 createObjectURL 的活地址，不是落盘里的死 URL。
    // 🔴 以前用 usableDisplayUrl 把 blob: 一律剥掉 → 视频/大图恢复成功后又被打成「本地文件缺失」。
    // 远程 https / dataURL / 活 blob: 都算可见；空串才是真缺。
    const content = String(image.content || "").trim();
    const thumbnailContent = String(image.thumbnailContent || "").trim();
    const visible = Boolean(content || thumbnailContent);
    if (visible) {
        const staleError = image.status === "error" && isRecoverableMediaError(image.errorDetails);
        const wasRestoring = Boolean(image.mediaRestoring) || (image.status === "loading" && Boolean(image.storageKey || image.thumbnailStorageKey));
        if (staleError || wasRestoring || content !== image.content || thumbnailContent !== image.thumbnailContent) {
            return {
                ...image,
                content,
                thumbnailContent,
                status: "success" as const,
                mediaRestoring: undefined,
                errorDetails: undefined,
            };
        }
        return image;
    }
    // 刷新恢复链路：已经尝试读过本地/远程仍无字节 → 立刻 error，绝不能继续挂「正在读取本地文件」。
    // 以前对 `status === "loading"` 直接 return，结果 mediaRestoring 永不清，节点永久转圈。
    if (image.mediaRestoring) {
        return {
            ...image,
            content: "",
            thumbnailContent: "",
            status: "error" as const,
            mediaRestoring: undefined,
            errorDetails: image.errorDetails || detail,
        };
    }
    // 真在生成的任务槽（loading 且无 mediaRestoring）绝不能误伤。
    if (image.status === "loading" || image.status === "error") return image;
    if (!image.storageKey && !image.thumbnailStorageKey && image.status !== "success") return image;
    return {
        ...image,
        content: "",
        thumbnailContent: "",
        status: "error" as const,
        mediaRestoring: undefined,
        errorDetails: image.errorDetails || detail,
    };
}

export async function hydrateCanvasImages(nodes: CanvasNodeData[], options?: HydrateCanvasMediaOptions) {
    const mode = options?.mode || "fast";
    // Unreadable media has two very different causes: the local folder lost its write permission
    // (recoverable — the bytes are still on disk) or the blob is genuinely gone. Tell them apart.
    const missingDetail = recoverableMediaDetail(await isLocalMediaLibraryPermissionLost());

    /**
     * 先按常规方式解析，拿不到「活 URL」就强制重读一次。
     *
     * 🔴 `resolveMediaUrl / resolveImageUrl` 会命中模块内的 object URL 缓存 —— 那条 URL 一旦被
     * revoke（清理、切画布、配额回收、上一轮恢复 attempt 失败），之后每次「恢复」都会拿到同一张
     * 死 URL，节点就永远是空白 / 「缓存已失效」，用户只能点重试 → 重新生成（花钱）。
     * `refresh*Url` 不读缓存，直接从 IndexedDB 重建 —— 这才是「刷新后还能把视频读回来」的关键。
     */
    const resolveLiveMediaUrl = async (kind: "video" | "image", key?: string, current?: string): Promise<string> => {
        const remote = isRemoteHttpUrl(current) ? String(current).trim() : "";
        const dataUrl = /^data:(image|video|audio)\//i.test(String(current || "").trim()) ? String(current).trim() : "";
        const safeCurrent = usableDisplayUrl(current);
        const durable = remote || dataUrl || safeCurrent;
        if (!key) return durable;
        // 本地读取**不要**把 https 当 fallback 传进 resolve：否则空本地文件造出的假 blob: 会被当成成功，
        // https 回落永远走不到（刷新丢图的直接原因）。
        // 🔴 从 IDB/OPFS 读出后 createObjectURL 得到的也是 `blob:` —— 这是活的，绝不能当成
        // 「持久化里的死 blob:」丢掉。图片靠 dataURL 内联还能蒙混过关；视频没有内联，
        // 以前这里一刀切 `isDeadBlobUrl` 直接把刚读出来的片子判死 → 刷新必丢本地视频。
        const staleBlob = isDeadBlobUrl(current) ? String(current).trim() : "";
        for (let attempt = 0; attempt < 3; attempt += 1) {
            const first = await (kind === "video" ? resolveMediaUrl(key, "") : resolveImageUrl(key, "")).catch(() => "");
            if (first && (!isDeadBlobUrl(first) || first !== staleBlob)) return first;
            const refreshed =
                kind === "video"
                    ? await refreshMediaUrl(key, "").catch(() => "")
                    : await refreshImageUrl(key, "").catch(() => "");
            // refresh* 重建的 object URL 一律视为可读；空串才是真没字节。
            if (refreshed) return refreshed;
            if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, 120 * (attempt + 1)));
        }
        return durable;
    };

    const hydrateNode = async (node: CanvasNodeData) => {
            const content = node.metadata?.content;
            if (node.type === CanvasNodeType.Video || node.type === CanvasNodeType.Audio) {
                const list = node.metadata?.images || [];
                const primaryId = node.metadata?.primaryImageId || list[0]?.id;
                const images = await Promise.all(
                    list.map(async (image) => {
                        if (!image.content && !image.storageKey) return image;
                        const isPrimary = image.id === primaryId;
                        // Fast path: only materialize the playable primary; keep storageKey for later.
                        if (mode === "fast" && !isPrimary) {
                            return {
                                ...image,
                                content: isDeadBlobUrl(image.content) ? "" : image.content,
                            };
                        }
                        const nextContent = await resolveLiveMediaUrl("video", image.storageKey, image.content);
                        // 有 key 的才判「真缺字节」；没有 key 的老数据保持原状，别凭空造出 error。
                        return image.storageKey || image.thumbnailStorageKey ? markMissingMedia({ ...image, content: nextContent }, missingDetail) : { ...image, content: nextContent };
                    }),
                );
                const primary = images.find((image) => image.id === primaryId && image.content) || images.find((image) => image.content);
                const nextContent = await resolveLiveMediaUrl("video", node.metadata?.storageKey, content);
                const resolved = nextContent || primary?.content || "";
                const storageKey = node.metadata?.storageKey || primary?.storageKey;
                // 🔴 视频 / 音频分支以前只贴 `content`、完全不动状态：`markRestoringMedia` 打的
                // `loading` + `mediaRestoring` 会一路留到合并阶段，只要合并没认定「可见」，节点顶部
                // 就永久挂「正在读取本地文件」（2026-11-20 反馈，2/3 个版本的老视频最典型）。
                // 字节已经读出来了就必须当场翻 success；读不出则立刻 error，别继续转圈。
                // 再补一条：仍有 storageKey 时不要过早打 error —— 播放器还能按 key 自愈；
                // 过早 error 会被 NodeContent 截成 ErrorContent，用户只看到「本地文件缺失」。
                const wasRestoring = Boolean(node.metadata?.mediaRestoring);
                return {
                    ...node,
                    metadata: {
                        ...node.metadata,
                        content: resolved,
                        storageKey,
                        images,
                        ...(resolved
                            ? wasRestoring || node.metadata?.status === "loading" || node.metadata?.status === "error"
                                ? { status: "success" as const, mediaRestoring: undefined, errorDetails: undefined }
                                : {}
                            : wasRestoring && !storageKey
                              ? { status: "error" as const, mediaRestoring: undefined, errorDetails: node.metadata?.errorDetails || missingDetail }
                              : wasRestoring || node.metadata?.status === "loading"
                                ? { status: "loading" as const, mediaRestoring: true as const }
                                : {}),
                    },
                };
            }
            if (node.type !== CanvasNodeType.Image && node.type !== CanvasNodeType.Annotate) return node;
            // storageKey alone is enough after draft import (content may be scrubbed empty / dead blob).
            if (!content && !node.metadata?.storageKey && !(node.metadata?.images || []).some((image) => image.storageKey || image.content)) return node;
            const list = node.metadata?.images || [];
            const primaryId = node.metadata?.primaryImageId || list[0]?.id;
            const images = await Promise.all(
                list.map(async (image) => {
                    if (!image.content && !image.storageKey && !image.thumbnailStorageKey) return image;
                    const isPrimary = image.id === primaryId;
                    const thumbnailContent = image.thumbnailStorageKey
                        ? await resolveImageUrl(image.thumbnailStorageKey, image.thumbnailContent || "")
                        : isDeadBlobUrl(image.thumbnailContent)
                          ? ""
                          : image.thumbnailContent;
                    // Fast path: non-primary versions only need a thumb for the filmstrip.
                    if (mode === "fast" && !isPrimary) {
                        const content = isDeadBlobUrl(image.content) ? "" : image.content;
                        return markMissingMedia({ ...image, content, thumbnailContent }, missingDetail);
                    }
                    const nextContent = await resolveLiveMediaUrl("image", image.storageKey, image.content);
                    return markMissingMedia({ ...image, content: nextContent, thumbnailContent }, missingDetail);
                }),
            );
            if (node.metadata?.storageKey) {
                const thumbnailContent = node.metadata.thumbnailStorageKey
                    ? await resolveImageUrl(node.metadata.thumbnailStorageKey, node.metadata.thumbnailContent || "")
                    : isDeadBlobUrl(node.metadata.thumbnailContent)
                      ? ""
                      : node.metadata.thumbnailContent;
                // Prefer thumbnail for canvas chrome when available; still resolve full primary for crisp display.
                const fullContent = await resolveLiveMediaUrl("image", node.metadata.storageKey, content);
                const nextMeta = markMissingMedia(
                    {
                        status: node.metadata.status || "success",
                        mediaRestoring: node.metadata.mediaRestoring,
                        content: fullContent,
                        storageKey: node.metadata.storageKey,
                        thumbnailContent,
                        thumbnailStorageKey: node.metadata.thumbnailStorageKey,
                        errorDetails: node.metadata.errorDetails,
                    },
                    missingDetail,
                );
                return {
                    ...node,
                    metadata: {
                        ...node.metadata,
                        content: nextMeta.content,
                        thumbnailContent: nextMeta.thumbnailContent,
                        status: nextMeta.status,
                        mediaRestoring: nextMeta.mediaRestoring,
                        errorDetails: nextMeta.errorDetails,
                        images,
                    },
                };
            }
            if (!content || !content.startsWith("data:image/")) {
                const cleared = isDeadBlobUrl(content) ? "" : content;
                const primary = images.find((image) => image.id === primaryId) || images[0];
                const visible = cleared || primary?.content || primary?.thumbnailContent || "";
                // Re-authorized local folder: the media resolves again, so drop the stale missing-media error.
                const recovered = Boolean(visible) && node.metadata?.status === "error" && isRecoverableMediaError(node.metadata?.errorDetails);
                const nextStatus = recovered
                    ? ("success" as const)
                    : !visible && (node.metadata?.status === "success" || primary?.storageKey || node.metadata?.storageKey)
                      ? ("error" as const)
                      : node.metadata?.status;
                return {
                    ...node,
                    metadata: {
                        ...node.metadata,
                        content: cleared || primary?.content || "",
                        status: nextStatus,
                        errorDetails: nextStatus === "error" ? node.metadata?.errorDetails || missingDetail : recovered ? undefined : node.metadata?.errorDetails,
                        images,
                    },
                };
            }
            return { ...node, metadata: { ...node.metadata, ...imageMetadata(await uploadImage(content)), images } };
    };

    // 🔴 单个节点的媒体恢复失败（blob 读坏、IndexedDB 配额满、老 data: URL 解码失败…）
    // 只能让这一个节点先按原样渲染，绝不能连坐整批 —— 否则 `hydrateCanvasImages` 整体 reject，
    // 调用方（项目页 restore）就永远走不到 `setProjectLoaded(true)`，刷新后整块画布卡在骨架屏上。
    return Promise.all(
        nodes.map(async (node) => {
            const restored = await hydrateNode(node).catch((error) => {
                console.warn("[canvas] 节点媒体恢复失败，先按原样渲染", node.id, error);
                return node;
            });
            try {
                options?.onNode?.(restored);
            } catch {
                // 回调异常绝不能影响恢复流程。
            }
            return restored;
        }),
    );
}

/**
 * 首屏放行前的「媒体待恢复」标记。
 *
 * 刷新后节点里存的 `blob:` URL 全部失效（`ERR_FILE_NOT_FOUND`），直接用原始数据渲染就是满屏破图 /
 * 「媒体丢失」。所以放行前先做两件事：
 *   ① 把失效的 `blob:` 内容清空，别让浏览器去请求一个已经死掉的 object URL；
 *   ② 有 storageKey / thumbnailStorageKey（= 字节还在本地库，只是还没读出来）的节点标成 `loading`，
 *      显示「恢复中」而不是「生成失败」。
 * 真正的「字节没了」由 hydrate 里的 `markMissingMedia` 判成 error，这里不越权。
 */
export function markRestoringMedia(nodes: CanvasNodeData[]): CanvasNodeData[] {
    return nodes.map((node) => {
        const meta = node.metadata;
        if (!meta) return node;
        const isMediaNode =
            node.type === CanvasNodeType.Image ||
            node.type === CanvasNodeType.Video ||
            node.type === CanvasNodeType.Audio ||
            node.type === CanvasNodeType.Annotate;
        if (!isMediaNode) return node;

        const images = meta.images || [];
        const hasLocalKeys = Boolean(meta.storageKey || meta.thumbnailStorageKey) || images.some((image) => Boolean(image.storageKey || image.thumbnailStorageKey));
        const contentDead = isDeadBlobUrl(meta.content);
        const thumbDead = isDeadBlobUrl(meta.thumbnailContent);
        const imagesDead = images.some((image) => isDeadBlobUrl(image.content) || isDeadBlobUrl(image.thumbnailContent));
        // 落盘 scrub 后 content 已是空串（不是 blob:），也必须进恢复态，否则视频节点会带着
        // success + 空 content 跳过标记，hydrate 稍慢时用户直接看到「丢了」。
        const contentMissing = !usableDisplayUrl(meta.content) && !isRemoteHttpUrl(meta.content);
        const thumbMissing = !usableDisplayUrl(meta.thumbnailContent) && !isRemoteHttpUrl(meta.thumbnailContent);
        if (!contentDead && !thumbDead && !imagesDead && !(hasLocalKeys && contentMissing && thumbMissing)) return node;

        const content = contentDead || (hasLocalKeys && contentMissing) ? "" : meta.content;
        const thumbnailContent = thumbDead || (hasLocalKeys && thumbMissing) ? "" : meta.thumbnailContent;
        // 已有远程 https 可显示时：只清死 blob，不要进入「正在读取本地文件」。
        // 生成结果兼容刷新靠的就是这条（2026-12-01 用户：生成完的图刷新又报缺失）。
        const hasRemoteDisplay =
            isRemoteHttpUrl(content) ||
            isRemoteHttpUrl(thumbnailContent) ||
            images.some((image) => isRemoteHttpUrl(image.content) || isRemoteHttpUrl(image.thumbnailContent));
        const nextImages = imagesDead
            ? images.map((image) => {
                  const dead = isDeadBlobUrl(image.content);
                  const deadThumb = isDeadBlobUrl(image.thumbnailContent);
                  if (!dead && !deadThumb) return image;
                  const nextContent = dead ? "" : image.content;
                  const nextThumb = deadThumb ? "" : image.thumbnailContent;
                  // 单槽没有远程地址时才进入本地恢复；节点级若已有 https，上面 hasRemoteDisplay 会短路。
                  return {
                      ...image,
                      content: nextContent,
                      thumbnailContent: nextThumb,
                      ...(dead && (image.storageKey || image.thumbnailStorageKey)
                          ? { status: "loading" as const, mediaRestoring: true as const }
                          : {}),
                  };
              })
            : images;

        if (hasRemoteDisplay) {
            return {
                ...node,
                metadata: {
                    ...meta,
                    ...(contentDead || (hasLocalKeys && contentMissing) ? { content } : {}),
                    ...(thumbDead || (hasLocalKeys && thumbMissing) ? { thumbnailContent } : {}),
                    ...(imagesDead ? { images: nextImages } : {}),
                    status: "success" as const,
                    mediaRestoring: undefined,
                    errorDetails: isRecoverableMediaError(meta.errorDetails) ? undefined : meta.errorDetails,
                },
            };
        }

        return {
            ...node,
            metadata: {
                ...meta,
                // scrub 后 content 已是 ""（不是 blob:），也要显式写回，避免带着脏字段进恢复。
                ...(contentDead || (hasLocalKeys && contentMissing) ? { content } : {}),
                ...(thumbDead || (hasLocalKeys && thumbMissing) ? { thumbnailContent } : {}),
                ...(imagesDead ? { images: nextImages } : {}),
                // 有 key 但读不出可见内容 = 正在恢复；没有 key 的老数据保持原状态。
                // 🔴 同时打 `mediaRestoring`：这是「从本地库读字节」，不是「在跑生成任务」，
                // UI 必须分开显示（否则用户看到「生成中 N 秒」会以为在花钱）。
                ...(hasLocalKeys && !content && !thumbnailContent ? { status: "loading" as const, mediaRestoring: true as const } : {}),
            },
        };
    });
}

/**
 * 收口（正向）：媒体已经读出来了，就别再挂「恢复中」。
 *
 * `markRestoringMedia` 把待恢复节点标成 `loading`，但 hydrate 遇到「有内容 + status 还是 loading」
 * 的节点会原样返回（`markMissingMedia` 只有 error 才改状态）。不在这里翻回来，节点就会一边显示着图、
 * 一边永远转圈。
 */
export function clearRestoringMedia(nodes: CanvasNodeData[]): CanvasNodeData[] {
    return nodes.map((node) => {
        const meta = node.metadata;
        if (!meta) return node;
        const images = meta.images || [];
        // 🔴 收口的唯一判据是「这个槽位还带不带恢复标记 + 有没有可见字节」，**不看 status**。
        // 恢复链路上 status 会被好几个环节改写（hydrate 的 storageKey 分支把 status 翻成 success、
        // 视频分支原样带回 loading…），老实现拿 `status === "loading"` 当闸门，结果就是
        // 「图/视频都显示了，顶上还一直写着正在读取本地文件」（2026-11-20 反馈）。
        // 只看 `mediaRestoring`（只有刷新恢复才会打）也顺带保证了不会误伤真正在生成的任务槽。
        const imagesSettled = images.map((image) => {
            if (!image.mediaRestoring) return image;
            if (!image.content && !image.thumbnailContent) return image;
            return { ...image, status: "success" as const, mediaRestoring: undefined, errorDetails: undefined };
        });
        const imagesChanged = imagesSettled.some((image, index) => image !== images[index]);
        const withImages = (target: CanvasNodeData): CanvasNodeData =>
            imagesChanged ? { ...target, metadata: { ...target.metadata, images: imagesSettled } } : target;
        if (!meta.mediaRestoring) return withImages(node);
        const visible = Boolean(meta.content || meta.thumbnailContent) || imagesSettled.some((image) => Boolean(image.content || image.thumbnailContent));
        if (!visible) return withImages(node);
        return {
            ...node,
            metadata: {
                ...meta,
                status: "success" as const,
                errorDetails: undefined,
                // 读出来了就撤掉「恢复中」，别让节点一边显示着视频一边转圈。
                mediaRestoring: undefined,
                ...(imagesChanged ? { images: imagesSettled } : {}),
            },
        };
    });
}

/**
 * 收口：把「恢复中」却始终没恢复出内容的节点判成 error，避免永久转圈。
 *
 * 只在媒体恢复收尾 / 兜底计时器里调用；调用方负责把 detail 传成 mediaMissing 一类的文案。
 * 单图（历史版本）同样在这里判死 —— 否则一张死 blob 的老版本会让节点永远显示「正在读取本地文件」。
 */
export function settleRestoringMedia(nodes: CanvasNodeData[], detail?: string): CanvasNodeData[] {
    const fallback = detail || i18n.t("canvas.generation.mediaMissing");
    return nodes.map((node) => {
        const meta = node.metadata;
        if (!meta) return node;
        const images = meta.images || [];
        const imagesSettled = images.map((image) => {
            if (!image.mediaRestoring) return image;
            if (image.content || image.thumbnailContent) return image;
            // 到点还没字节一律判缺：这一步只改状态，不生成、不扣费，用户看到的是
            // 「缺失 + 找回本地文件」而不是永久转圈。不带 `mediaRestoring` 的槽位是真在生成，绝不碰。
            return { ...image, status: "error" as const, mediaRestoring: undefined, errorDetails: image.errorDetails || fallback };
        });
        const imagesChanged = imagesSettled.some((image, index) => image !== images[index]);
        // 🔴 节点级同样与 status 解耦：`mediaRestoring` 还在就算恢复中，不看 status 是否 loading。
        // （hydrate 的 storageKey 分支会把 status 翻成 success 却留着节点级标记，老实现因此永不收口。）
        if (!meta.mediaRestoring) {
            // 节点本身不在恢复态，但历史版本里可能还有单图恢复中：到点没内容就判成 error（不生成、不扣费）。
            return imagesChanged ? { ...node, metadata: { ...meta, images: imagesSettled } } : node;
        }
        const visible = Boolean(meta.content || meta.thumbnailContent) || imagesSettled.some((image) => Boolean(image.content || image.thumbnailContent));
        if (visible) {
            return {
                ...node,
                metadata: {
                    ...meta,
                    // 收尾这一步必须顺手把 status 从 loading 翻回来：只清标记不翻状态的话，
                    // 画面明明有了、节点却会显示「生成中 0 秒」并挂着一个取消按钮。
                    status: "success" as const,
                    mediaRestoring: undefined,
                    errorDetails: undefined,
                    ...(imagesChanged ? { images: imagesSettled } : {}),
                },
            };
        }
        return {
            ...node,
            metadata: {
                ...meta,
                status: "error" as const,
                errorDetails: meta.errorDetails || fallback,
                // 判成 error 就不再是「恢复中」，这个标记必须撤掉，否则错误态还会显示加载文案。
                mediaRestoring: undefined,
                ...(images.length ? { images: imagesSettled } : {}),
            },
        };
    });
}

/** Fill remaining history versions after first paint (video/audio/image batch). */
export async function hydrateCanvasMediaDeferred(nodes: CanvasNodeData[], signal?: AbortSignal) {
    const needsWork = nodes.some((node) => {
        const list = node.metadata?.images || [];
        if (list.length <= 1) return false;
        const primaryId = node.metadata?.primaryImageId || list[0]?.id;
        return list.some((image) => image.id !== primaryId && image.storageKey && (!image.content || isDeadBlobUrl(image.content)));
    });
    if (!needsWork) return nodes;
    if (signal?.aborted) return nodes;
    return hydrateCanvasImages(nodes, { mode: "full" });
}

/**
 * Merge re-hydrated media onto the live nodes, touching media fields only.
 *
 * Used when the local folder is re-authorized mid-session: the canvas must repaint the media that
 * failed while permission was missing, without resetting the viewport, undo history, or anything
 * the user changed in the meantime.
 */
/** 把 hydrate 回来的气泡成片 URL 贴回 live messages（只动媒体字段，不改文案）。 */
function mergeHydratedChatMessages(
    liveMessages: CanvasAssistantMessage[] | undefined,
    hydratedMessages: CanvasAssistantMessage[] | undefined,
): CanvasAssistantMessage[] | undefined {
    if (!hydratedMessages?.length) return liveMessages;
    if (!liveMessages?.length) return hydratedMessages;
    const byId = new Map(hydratedMessages.map((message) => [message.id, message]));
    return liveMessages.map((message) => {
        const match = byId.get(message.id);
        if (!match?.images?.length) return message;
        if (!message.images?.length) return { ...message, images: match.images };
        const images = message.images.map((image) => {
            const nextImage = match.images?.find((item) => item.id === image.id);
            if (!nextImage) return image;
            const nextDataUrl = String(nextImage.dataUrl || "").trim();
            const liveDataUrl = String(image.dataUrl || "").trim();
            // hydrate 重建的 blob: 是活的，必须优先采用；空串 / 死 blob 才回落 live。
            const dataUrl = nextDataUrl || liveDataUrl;
            const thumbnailUrl = String(nextImage.thumbnailUrl || "").trim() || image.thumbnailUrl;
            return {
                ...image,
                dataUrl,
                storageKey: image.storageKey || nextImage.storageKey,
                thumbnailUrl,
                sourceNodeId: image.sourceNodeId || nextImage.sourceNodeId,
            };
        });
        return { ...message, images };
    });
}

export function applyHydratedMedia(nodes: CanvasNodeData[], hydrated: CanvasNodeData[]) {
    const byId = new Map(hydrated.map((node) => [node.id, node]));
    return nodes.map((node) => {
        const nextMeta = byId.get(node.id)?.metadata;
        if (!nextMeta) return node;
        const images = nextMeta.images;
        const mergedImages =
            images?.length && node.metadata?.images?.length
                ? node.metadata.images.map((image) => {
                      const match = images.find((item) => item.id === image.id);
                      if (!match) return image;
                      const revived = Boolean(match.content || match.thumbnailContent);
                      return {
                          ...image,
                          content: match.content || image.content,
                          thumbnailContent: match.thumbnailContent || image.thumbnailContent,
                          // 单图读回字节后要一并撤掉恢复态，否则这张历史版本会永远转圈。
                          status: revived ? ("success" as const) : match.status || image.status,
                          mediaRestoring: revived ? undefined : match.mediaRestoring ?? image.mediaRestoring,
                          errorDetails: revived ? undefined : match.errorDetails,
                      };
                  })
                : node.metadata?.images;
        // hydrate 从 IDB/OPFS 重建的 object URL 也是 `blob:` —— 这是活的，必须原样贴回。
        // 🔴 以前这里用 usableDisplayUrl 把 next 的 blob: 一律判死，视频字节明明读出来了，
        // 合并阶段又被清成空串 → 刷新后「空视频节点 / success + content:""」（图片靠 dataURL 幸存）。
        // 持久化里的死 blob: 只清 prev；next 信任 hydrate 结果（失败时它自己会回 ""）。
        const liveNext = String(nextMeta.content || "").trim();
        const livePrev = usableDisplayUrl(node.metadata?.content) || (isRemoteHttpUrl(node.metadata?.content) ? String(node.metadata?.content).trim() : "");
        const mergedContent = liveNext || livePrev || "";
        const nextThumb = String(nextMeta.thumbnailContent || "").trim();
        const mergedThumb =
            nextThumb ||
            usableDisplayUrl(node.metadata?.thumbnailContent) ||
            (isRemoteHttpUrl(node.metadata?.thumbnailContent) ? String(node.metadata?.thumbnailContent).trim() : "") ||
            undefined;
        const mergedMessages = mergeHydratedChatMessages(node.metadata?.messages, nextMeta.messages);
        const visibleAfter =
            Boolean(mergedContent || mergedThumb) ||
            Boolean(mergedImages?.some((image) => Boolean(image.content || image.thumbnailContent)));
        const mergedStatus = nextMeta.status || node.metadata?.status;
        return {
            ...node,
            metadata: {
                ...node.metadata,
                content: mergedContent,
                thumbnailContent: mergedThumb,
                // Only adopt keys the live node is missing — never clobber a media the user swapped out.
                storageKey: node.metadata?.storageKey || nextMeta.storageKey,
                thumbnailStorageKey: node.metadata?.thumbnailStorageKey || nextMeta.thumbnailStorageKey,
                // 🔴 有内容了就不能还挂 loading：hydrate 的视频分支 / 图片分支都会把「恢复中」的
                // loading 原样带回来，直接用 nextMeta.status 会让节点一边显示媒体一边转圈。
                status: visibleAfter && mergedStatus === "loading" ? ("success" as const) : mergedStatus,
                errorDetails: visibleAfter ? undefined : nextMeta.errorDetails,
                // 媒体已经贴回来了，就撤掉「恢复中」标记（跟进 `clearRestoringMedia` 同一口径）。
                ...(visibleAfter ? { mediaRestoring: undefined } : {}),
                ...(mergedImages ? { images: mergedImages } : {}),
                // 🔴 对话气泡成片：hydrateChatNodeMessageMedia 写在 messages[].images.dataUrl，
                // 以前这里不合并 → 刷新后画布节点正常、气泡永远破图。
                ...(mergedMessages ? { messages: mergedMessages } : {}),
            },
        };
    });
}

function yieldToMain() {
    return new Promise<void>((resolve) => {
        const idle = (window as Window & { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number }).requestIdleCallback;
        if (typeof idle === "function") idle(() => resolve(), { timeout: 800 });
        else setTimeout(resolve, 24);
    });
}

async function ensureNodeImageThumb(image: Pick<CanvasNodeImage, "storageKey" | "content" | "thumbnailStorageKey" | "thumbnailContent" | "naturalWidth" | "naturalHeight">) {
    if (image.thumbnailStorageKey && image.thumbnailContent) return null;
    if (!image.storageKey) return null;
    return ensureImageThumbnail({
        storageKey: image.storageKey,
        contentUrl: image.content,
        thumbnailStorageKey: image.thumbnailStorageKey,
        width: image.naturalWidth,
        height: image.naturalHeight,
    });
}

/** Background-fill persisted thumbnails for legacy nodes missing them. Safe to interrupt. */
export async function backfillCanvasImageThumbnails(
    nodes: CanvasNodeData[],
    onNodePatched?: (nodeId: string, patch: { thumbnailContent?: string; thumbnailStorageKey?: string; images?: CanvasNodeImage[] }) => void,
    signal?: AbortSignal,
) {
    for (const node of nodes) {
        if (signal?.aborted) return;
        if (node.type !== CanvasNodeType.Image && node.type !== CanvasNodeType.Annotate) continue;

        let imagesChanged = false;
        const images = node.metadata?.images ? [...node.metadata.images] : undefined;
        if (images?.length) {
            for (let index = 0; index < images.length; index += 1) {
                if (signal?.aborted) return;
                const image = images[index];
                const thumb = await ensureNodeImageThumb(image);
                if (thumb) {
                    images[index] = { ...image, thumbnailContent: thumb.thumbnailUrl, thumbnailStorageKey: thumb.thumbnailStorageKey };
                    imagesChanged = true;
                }
                await yieldToMain();
            }
        }

        let primaryThumb: { thumbnailUrl: string; thumbnailStorageKey: string } | null = null;
        if (node.metadata?.storageKey && !(node.metadata.thumbnailStorageKey && node.metadata.thumbnailContent)) {
            primaryThumb = await ensureImageThumbnail({
                storageKey: node.metadata.storageKey,
                contentUrl: node.metadata.content,
                thumbnailStorageKey: node.metadata.thumbnailStorageKey,
                width: node.metadata.naturalWidth,
                height: node.metadata.naturalHeight,
            });
            await yieldToMain();
        }

        if (!primaryThumb && !imagesChanged) continue;
        onNodePatched?.(node.id, {
            ...(primaryThumb ? { thumbnailContent: primaryThumb.thumbnailUrl, thumbnailStorageKey: primaryThumb.thumbnailStorageKey } : {}),
            ...(imagesChanged ? { images } : {}),
        });
    }
}

async function resolveChatMediaDisplayUrl<T extends { dataUrl?: string; storageKey?: string; kind?: "image" | "video"; sourceNodeId?: string; thumbnailUrl?: string }>(
    item: T,
    sourceNodes?: Map<string, CanvasNodeData>,
): Promise<T> {
    const kind = item.kind === "video" ? "video" : "image";
    let dataUrl = String(item.dataUrl || "").trim();
    let storageKey = String(item.storageKey || "").trim() || undefined;
    let thumbnailUrl = String(item.thumbnailUrl || "").trim() || undefined;

    const source = item.sourceNodeId && sourceNodes ? sourceNodes.get(item.sourceNodeId) : undefined;
    if (!storageKey && source?.metadata?.storageKey) {
        storageKey = source.metadata.storageKey;
    }

    // 落盘后 dataUrl 已被 scrub 成空串；仍带着 blob: 的是旧数据（必失效）。远程 https / data: 可直接显示。
    if (storageKey && (!dataUrl || isDeadBlobUrl(dataUrl))) {
        const resolved =
            kind === "video"
                ? await resolveMediaUrl(storageKey, "").catch(() => "")
                : await resolveImageUrl(storageKey, "").catch(() => "");
        if (resolved) dataUrl = resolved;
        else {
            const refreshed =
                kind === "video"
                    ? await refreshMediaUrl(storageKey, "").catch(() => "")
                    : await refreshImageUrl(storageKey, "").catch(() => "");
            if (refreshed) dataUrl = refreshed;
        }
    } else if ((!dataUrl || isDeadBlobUrl(dataUrl)) && source) {
        const sourceContent = String(source.metadata?.content || "").trim();
        const sourceKey = String(source.metadata?.storageKey || "").trim();
        // 源节点刚被 hydrate 后 content 常是活 blob:；usableDisplayUrl 会误判，这里直接信任。
        if (sourceKey) {
            const resolved =
                kind === "video"
                    ? await resolveMediaUrl(sourceKey, "").catch(() => "")
                    : await resolveImageUrl(sourceKey, "").catch(() => "");
            if (resolved) {
                dataUrl = resolved;
                storageKey = sourceKey;
            } else if (sourceContent) {
                dataUrl = sourceContent;
                storageKey = sourceKey;
            }
        } else if (sourceContent) {
            dataUrl = sourceContent;
        }
    } else if (dataUrl.startsWith("data:image/") && !storageKey) {
        try {
            const uploaded = await uploadImage(dataUrl);
            dataUrl = uploaded.url;
            storageKey = uploaded.storageKey;
        } catch {
            // keep inline data URL
        }
    }

    if ((!thumbnailUrl || isDeadBlobUrl(thumbnailUrl)) && source) {
        const thumb = String(source.metadata?.thumbnailContent || "").trim();
        const thumbKey = source.metadata?.thumbnailStorageKey;
        if (usableDisplayUrl(thumb) && !isDeadBlobUrl(thumb)) {
            thumbnailUrl = thumb;
        } else if (thumbKey) {
            const resolvedThumb = await resolveImageUrl(thumbKey, "").catch(() => "");
            if (resolvedThumb) thumbnailUrl = resolvedThumb;
        }
    } else if (thumbnailUrl && isDeadBlobUrl(thumbnailUrl)) {
        thumbnailUrl = undefined;
    }

    if (dataUrl === item.dataUrl && storageKey === item.storageKey && thumbnailUrl === item.thumbnailUrl) {
        return item;
    }
    return { ...item, dataUrl, storageKey, thumbnailUrl };
}

export async function hydrateAssistantImages(sessions: CanvasAssistantSession[]) {
    const hydrateReference = async <T extends { dataUrl?: string; storageKey?: string }>(item: T) => {
        if (item.storageKey) return { ...item, dataUrl: await resolveImageUrl(item.storageKey, item.dataUrl) };
        if (item.dataUrl?.startsWith("data:image/")) {
            const image = await uploadImage(item.dataUrl);
            return { ...item, dataUrl: image.url, storageKey: image.storageKey };
        }
        return item;
    };
    return Promise.all(
        sessions.map(async (session) => ({
            ...session,
            messages: await Promise.all(
                session.messages.map(async (message) => ({
                    ...message,
                    references: await Promise.all((message.references || []).map(hydrateReference)),
                    images: message.images?.length
                        ? await Promise.all(message.images.map((image) => resolveChatMediaDisplayUrl(image)))
                        : message.images,
                })),
            ),
        })),
    );
}

/**
 * 对话节点气泡里的成片：落盘时 dataUrl/blob 会被 scrub 掉，只留 storageKey / sourceNodeId。
 * 画布节点走 hydrateCanvasImages，气泡必须单独从本地库（或源节点）把可显示 URL 贴回来。
 */
export async function hydrateChatNodeMessageMedia(nodes: CanvasNodeData[]): Promise<CanvasNodeData[]> {
    const byId = new Map(nodes.map((node) => [node.id, node]));
    return Promise.all(
        nodes.map(async (node) => {
            if (node.type !== CanvasNodeType.Chat) return node;
            const messages = node.metadata?.messages;
            if (!messages?.length) return node;
            let changed = false;
            const nextMessages = await Promise.all(
                messages.map(async (message) => {
                    if (!message.images?.length) return message;
                    let messageChanged = false;
                    const images = await Promise.all(
                        message.images.map(async (image) => {
                            const next = await resolveChatMediaDisplayUrl(image, byId);
                            if (next !== image) messageChanged = true;
                            return next;
                        }),
                    );
                    if (messageChanged) changed = true;
                    return messageChanged ? { ...message, images } : message;
                }),
            );
            if (!changed) return node;
            return { ...node, metadata: { ...node.metadata, messages: nextMessages } };
        }),
    );
}

export function getGenerationCount(count: string) {
    return Math.max(1, Math.min(15, Math.floor(Math.abs(Number(count)) || 1)));
}

export function getInputSummary(inputs: NodeGenerationInput[]) {
    return {
        textCount: inputs.filter((input) => input.type === "text").length,
        imageCount: inputs.filter((input) => input.type === "image").length,
        videoCount: inputs.filter((input) => input.type === "video").length,
        audioCount: inputs.filter((input) => input.type === "audio").length,
    };
}

export function buildGenerationConfig(config: AiConfig, node: CanvasNodeData | undefined, mode: CanvasNodeGenerationMode): AiConfig {
    const model = resolveModelForCapability(config, node?.metadata?.model, mode);
    const nativeVideoDefaults =
        mode === "video" ? resolveNativeH3VideoSettingDefaults(model, resolveModelScript(config, model)) : {};
    const autodlVideoDefaults = mode === "video" ? resolveAutodlH3VideoSettingDefaults(model) : {};
    const huimiaoVideoDefaults = mode === "video" ? resolveHuimiaoVideoSettingDefaults(model) : {};
    return {
        ...config,
        model,
        reasoningEffort: node?.metadata?.reasoningEffort || config.reasoningEffort || defaultConfig.reasoningEffort,
        quality: node?.metadata?.quality || config.quality || defaultConfig.quality,
        size: node?.metadata?.size || huimiaoVideoDefaults.size || config.size || defaultConfig.size,
        background: node?.metadata?.background ?? config.background ?? defaultConfig.background,
        videoSeconds: (() => {
            const seconds = node?.metadata?.seconds || huimiaoVideoDefaults.videoSeconds || autodlVideoDefaults.videoSeconds || config.videoSeconds || defaultConfig.videoSeconds;
            if (mode !== "video") return seconds;
            const vquality = node?.metadata?.vquality || huimiaoVideoDefaults.vquality || autodlVideoDefaults.vquality || nativeVideoDefaults.vquality || config.vquality || defaultConfig.vquality;
            const nextConfig = { ...config, model, videoModel: model, vquality, videoSeconds: String(seconds) };
            const raw = String(seconds || "").trim();
            // 空值落到该模型最高档；越界值原样留下，提交时再拒绝，避免把 6 秒悄悄改成 30/45。
            if (!raw) return String(videoSecondsDefaultForConfig(nextConfig));
            return raw;
        })(),
        videoResolution: node?.metadata?.videoResolution || config.videoResolution || "",
        vquality: node?.metadata?.vquality || huimiaoVideoDefaults.vquality || autodlVideoDefaults.vquality || nativeVideoDefaults.vquality || config.vquality || defaultConfig.vquality,
        videoGenerateAudio: node?.metadata?.generateAudio || config.videoGenerateAudio || defaultConfig.videoGenerateAudio,
        videoWatermark: node?.metadata?.watermark || config.videoWatermark || defaultConfig.videoWatermark,
        videoCropSubtitles: node?.metadata?.cropSubtitles || config.videoCropSubtitles || defaultConfig.videoCropSubtitles,
        videoSteps: node?.metadata?.steps || config.videoSteps || defaultConfig.videoSteps,
        videoRefImageSize: node?.metadata?.refImageSize || config.videoRefImageSize || defaultConfig.videoRefImageSize,
        videoSamplerName: node?.metadata?.samplerName || config.videoSamplerName || defaultConfig.videoSamplerName,
        videoScheduler: node?.metadata?.scheduler || config.videoScheduler || defaultConfig.videoScheduler,
        videoSeedMode: node?.metadata?.seedMode || config.videoSeedMode || defaultConfig.videoSeedMode,
        videoSeed: node?.metadata?.seed || config.videoSeed || defaultConfig.videoSeed,
        videoAudioMode:
            node?.metadata?.audioMode || nativeVideoDefaults.videoAudioMode || config.videoAudioMode || defaultConfig.videoAudioMode,
        videoFisherMode: node?.metadata?.fisherMode || config.videoFisherMode || defaultConfig.videoFisherMode,
        videoFisherLoraStrength:
            node?.metadata?.fisherLoraStrength || config.videoFisherLoraStrength || defaultConfig.videoFisherLoraStrength,
        videoFisherStyleFields:
            node?.metadata?.fisherStyleFields || config.videoFisherStyleFields || defaultConfig.videoFisherStyleFields,
        videoRhInstanceType: node?.metadata?.rhInstanceType || config.videoRhInstanceType || defaultConfig.videoRhInstanceType,
        mjFlavor: node?.metadata?.mjFlavor || config.mjFlavor || defaultConfig.mjFlavor,
        audioVoice: node?.metadata?.audioVoice || config.audioVoice || defaultConfig.audioVoice,
        audioFormat: node?.metadata?.audioFormat || config.audioFormat || defaultConfig.audioFormat,
        audioSpeed: node?.metadata?.audioSpeed || config.audioSpeed || defaultConfig.audioSpeed,
        audioInstructions: node?.metadata?.audioInstructions || config.audioInstructions || defaultConfig.audioInstructions,
        sunoVersion: node?.metadata?.sunoVersion || config.sunoVersion || defaultConfig.sunoVersion,
        sunoCustom: node?.metadata?.sunoCustom || config.sunoCustom || defaultConfig.sunoCustom,
        sunoInstrumental: node?.metadata?.sunoInstrumental || config.sunoInstrumental || defaultConfig.sunoInstrumental,
        sunoTitle: node?.metadata?.sunoTitle || config.sunoTitle || defaultConfig.sunoTitle,
        sunoStyle: node?.metadata?.sunoStyle || config.sunoStyle || defaultConfig.sunoStyle,
        sunoVocalGender: node?.metadata?.sunoVocalGender || config.sunoVocalGender || defaultConfig.sunoVocalGender,
        count: String(node?.metadata?.count || (mode === "image" ? config.canvasImageCount || config.count : config.count) || defaultConfig.count),
        mjVersion: node?.metadata?.mjVersion || config.mjVersion || defaultConfig.mjVersion,
    };
}

export function resetInterruptedGeneration(nodes: CanvasNodeData[]) {
    return nodes.map((node) => {
        const images = node.metadata?.images;
        const hasLoadingSlot = images?.some((image) => image.status === "loading");
        const nodeLoading = node.metadata?.status === "loading";
        // 上一轮会话留下的「恢复中」标记也一并丢掉：它不是持久状态，新一轮恢复由
        // `markRestoringMedia` 重新判。留着会让节点一打开就挂着「正在读取本地文件」。
        const staleRestoring = Boolean(node.metadata?.mediaRestoring) || Boolean(images?.some((image) => image.mediaRestoring));
        if (!nodeLoading && !hasLoadingSlot && !staleRestoring) return node;
        // 有上游 task 时文案引导点「重新取回成片」，别只写「请重新生成」（那会让人误点扣费）。
        const canResumeTask = Boolean(node.metadata?.videoTask?.id || node.metadata?.imageTask?.id);
        const interruptedDetail = i18n.t(canResumeTask ? "canvas.generation.interruptedWithTask" : "canvas.generation.interrupted");
        return {
            ...node,
            metadata: {
                ...node.metadata,
                status: nodeLoading ? ("error" as const) : node.metadata?.status,
                errorDetails: nodeLoading ? interruptedDetail : node.metadata?.errorDetails,
                mediaRestoring: undefined,
                // videoTask / imageTask 必须保留：刷新后靠它们「重新取回成片」。
                images: images?.map((image) =>
                    image.status === "loading"
                        ? { ...image, status: "error" as const, mediaRestoring: undefined, errorDetails: interruptedDetail }
                        : image.mediaRestoring
                          ? { ...image, mediaRestoring: undefined }
                          : image,
                ),
            },
        };
    });
}

export function isGenerationCanceled(error: unknown) {
    return error instanceof Error && (error.message === i18n.t("common.requestCanceled") || error.name === "AbortError");
}

export function findRetrySourceNode(nodeId: string, nodes: CanvasNodeData[], connections: CanvasConnection[]) {
    const queue = connections.filter((connection) => connection.toNodeId === nodeId).map((connection) => connection.fromNodeId);
    const visited = new Set<string>();
    while (queue.length) {
        const id = queue.shift()!;
        if (visited.has(id)) continue;
        visited.add(id);
        const node = nodes.find((item) => item.id === id);
        if (node?.type === CanvasNodeType.Config) return node;
        connections.filter((connection) => connection.toNodeId === id).forEach((connection) => queue.push(connection.fromNodeId));
    }
    return null;
}

export function sourceNodeReferenceImages(node: CanvasNodeData | null) {
    if (!node || node.type !== CanvasNodeType.Image || !node.metadata?.content) return [];
    return [
        {
            id: node.id,
            name: `${node.title || node.id}.png`,
            type: node.metadata.mimeType || "image/png",
            dataUrl: node.metadata.content,
            storageKey: node.metadata.storageKey,
        },
    ];
}

/**
 * 音频文件判定（上传 / 拖拽 / 粘贴三条路共用一套口径）。
 *
 * ⚠️ 扩展名兜底**不能只写 mp3/wav**：配音素材常是 m4a / aac / flac / ogg / opus，
 * 而 Windows 资源管理器拖进来的文件 `file.type` 经常是空串 —— 只认 MIME 会把它们静默丢掉，
 * 表现就是「一次选了三个音频，只进去一个」。MIME 命中就不再看扩展名。
 */
export function isAudioFile(file: File) {
    const type = (file.type || "").toLowerCase();
    // video/*（含 video/webm）绝不是音频；.webm 也可能是视频，交给视频分流。
    if (type.startsWith("video/")) return false;
    if (type.startsWith("audio/")) return true;
    // .weba 才是音频 WebM；.webm 默认按视频，避免拖入视频被建成音频节点后刷新「丢失」。
    return /\.(mp3|wav|m4a|m4b|aac|flac|ogg|oga|opus|weba|wma|aif|aiff|amr)$/i.test(file.name || "");
}

export function buildAngleLabel(params: CanvasImageAngleParams) {
    const horizontal = params.horizontalAngle === 0 ? i18n.t("canvas.generation.front") : params.horizontalAngle > 0 ? i18n.t("canvas.generation.rotateRight", { angle: params.horizontalAngle }) : i18n.t("canvas.generation.rotateLeft", { angle: Math.abs(params.horizontalAngle) });
    const pitch = params.pitchAngle === 0 ? i18n.t("canvas.generation.level") : params.pitchAngle > 0 ? i18n.t("canvas.generation.topDown", { angle: params.pitchAngle }) : i18n.t("canvas.generation.lowAngle", { angle: Math.abs(params.pitchAngle) });
    return i18n.t("canvas.generation.angleLabel", { horizontal, pitch, distance: params.cameraDistance.toFixed(1), lens: i18n.t(params.wideAngle ? "canvas.editors.wide" : "canvas.editors.standard") });
}

export function buildAnglePrompt(params: CanvasImageAngleParams) {
    return i18n.t("canvas.generation.anglePrompt", { angle: buildAngleLabel(params) });
}
