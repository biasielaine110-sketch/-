/**
 * 跟踪本页生命周期内 `URL.createObjectURL` 产出的地址。
 *
 * 刷新 / 落盘里残留的 `blob:`、以及已被 `revokeObjectURL` 的地址，在 Chrome 里一旦赋给
 * `<img>` / `<video>` / `fetch` 就会打出 `net::ERR_FILE_NOT_FOUND`。有了这张表，展示层可以
 * **先判死再跳过**，不必真的去加载一次。
 */

const liveObjectUrls = new Set<string>();

/** 创建并登记；业务侧请尽量走这里，而不是裸 `URL.createObjectURL`。 */
export function createTrackedObjectURL(blob: Blob): string {
    const url = URL.createObjectURL(blob);
    liveObjectUrls.add(url);
    return url;
}

/** 撤销并从表里拿掉；对未登记地址也安全（仍会 revoke）。 */
export function revokeTrackedObjectURL(url: string | null | undefined) {
    const value = String(url || "").trim();
    if (!value) return;
    liveObjectUrls.delete(value);
    try {
        URL.revokeObjectURL(value);
    } catch {
        // revoke 对已死地址是 no-op；个别环境可能抛，忽略即可。
    }
}

/** 延迟撤销：给还挂着旧 src 的 `<img>` / `<video>` 一帧换源时间，避免 cleanup 竞态刷屏。 */
export function revokeTrackedObjectURLLater(url: string | null | undefined, delayMs = 1_500) {
    const value = String(url || "").trim();
    if (!value) return;
    liveObjectUrls.delete(value);
    window.setTimeout(() => {
        try {
            URL.revokeObjectURL(value);
        } catch {
            // ignore
        }
    }, Math.max(0, delayMs));
}

/**
 * 非空且（非 blob，或仍在本页登记表里）才可展示 / fetch。
 * 空串、上一会话残留 blob、已 revoke 的 blob → false。
 */
export function isUsableMediaUrl(url?: string | null) {
    const value = String(url || "").trim();
    if (!value) return false;
    if (!value.startsWith("blob:")) return true;
    return liveObjectUrls.has(value);
}

/** 字符串是 blob: 且本页未登记（刷新残留或已 revoke）。 */
export function isDeadBlobUrl(url?: string | null) {
    const value = String(url || "").trim();
    return value.startsWith("blob:") && !liveObjectUrls.has(value);
}
