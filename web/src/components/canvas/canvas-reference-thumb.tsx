import { useEffect, useState } from "react";

import { isUsableMediaUrl } from "@/lib/object-url";
import { refreshImageUrl } from "@/services/image-storage";

type CanvasReferenceThumbProps = {
    /** 已有的可见预览地址（blob / https / 小 data:）。 */
    url?: string;
    /** 打开跨机草稿后 content 常被 scrub：有 key 就从本地库重建小图。 */
    storageKey?: string;
    className?: string;
    alt?: string;
};

/**
 * 引用区缩略图：优先用现成 URL；没有可用 URL 时按 storageKey 从 IndexedDB 自愈。
 * 解决「画布上图能显示（DisplayImage 会重建），引用 chip 却空白」（2026-12-08）。
 */
export function CanvasReferenceThumb({ url, storageKey, className, alt = "" }: CanvasReferenceThumbProps) {
    const usable = url && isUsableMediaUrl(url) ? url : "";
    const [src, setSrc] = useState(usable);

    useEffect(() => {
        if (usable) {
            setSrc(usable);
            return;
        }
        const key = String(storageKey || "").trim();
        if (!key) {
            setSrc("");
            return;
        }
        let cancelled = false;
        void refreshImageUrl(key)
            .then((next) => {
                if (!cancelled) setSrc(next && isUsableMediaUrl(next) ? next : "");
            })
            .catch(() => {
                if (!cancelled) setSrc("");
            });
        return () => {
            cancelled = true;
        };
    }, [usable, storageKey]);

    if (!src) return null;
    return <img src={src} alt={alt} draggable={false} loading="lazy" decoding="async" className={className} />;
}

/** 有没有机会画出缩略图（现成 URL 或本地 key）。 */
export function canShowReferenceThumb(url?: string, storageKey?: string) {
    if (url && isUsableMediaUrl(url)) return true;
    return Boolean(String(storageKey || "").trim());
}
