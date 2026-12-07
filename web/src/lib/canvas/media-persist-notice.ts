/**
 * 「成片没落进本地库」的通知通道（2026-12-07 用户：「怎么又丢我生成的视频了」）。
 *
 * 背景：`storeGeneratedVideo` 在**落库失败**时不会让生成失败 —— 它会退回「只留一条远程 URL、
 * storageKey 为空」。这个兜底本身是对的（钱已经花了，不能把成片整个丢掉），但代价是：
 * 页面刷新后只要那条 URL 失效（本机网关重启、TOS 签名过期、跨域被拦），节点就变成黑屏 +
 * 「本地文件缺失」，而本地库里**从来没有过副本** —— 找回必然是 0 个。
 *
 * 所以这里补一条**用户可见**的告警：一旦发生「只留 URL」，立刻提示用户下载保存。
 * 服务层只负责发事件（不能直接弹 UI），画布层订阅一次并节流，避免批量生成时刷屏。
 */

export type MediaNotPersistedReason = "local-gateway" | "remote-url";

export type MediaNotPersistedDetail = {
    reason: MediaNotPersistedReason;
    /** 保留下来的那条地址（可能已失效）。 */
    url?: string;
    /** 落库失败的原因，打日志 / 排障用。 */
    cause?: string;
};

export const MEDIA_NOT_PERSISTED_EVENT = "canvas:media-not-persisted";

/** 服务层调用：只发事件，不碰 UI。 */
export function notifyMediaNotPersisted(detail: MediaNotPersistedDetail) {
    try {
        window.dispatchEvent(new CustomEvent<MediaNotPersistedDetail>(MEDIA_NOT_PERSISTED_EVENT, { detail }));
    } catch {
        // 非浏览器环境（探针 / SSR）直接忽略。
    }
}

/** 画布层订阅：返回取消订阅函数。 */
export function onMediaNotPersisted(listener: (detail: MediaNotPersistedDetail) => void) {
    const handler = (event: Event) => {
        const detail = (event as CustomEvent<MediaNotPersistedDetail>).detail;
        if (!detail) return;
        listener(detail);
    };
    window.addEventListener(MEDIA_NOT_PERSISTED_EVENT, handler);
    return () => window.removeEventListener(MEDIA_NOT_PERSISTED_EVENT, handler);
}
