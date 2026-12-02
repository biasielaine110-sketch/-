/**
 * 持久化前清掉 `blob:` —— 刷新后一定失效，留在项目 JSON 里只会骗 hydrate / 误导排错。
 * 保留 https / data / 空串 + storageKey；字节靠独立媒体库 / OPFS。
 */

function scrubUrl(value: unknown) {
    if (typeof value !== "string") return value;
    return value.startsWith("blob:") ? "" : value;
}

function scrubRecord(record: Record<string, unknown>) {
    if ("content" in record) record.content = scrubUrl(record.content);
    if ("thumbnailContent" in record) record.thumbnailContent = scrubUrl(record.thumbnailContent);
    if ("dataUrl" in record) record.dataUrl = scrubUrl(record.dataUrl);
    if ("url" in record) record.url = scrubUrl(record.url);
    if ("coverUrl" in record) record.coverUrl = scrubUrl(record.coverUrl);
    if (Array.isArray(record.images)) {
        record.images = record.images.map((image) => {
            if (!image || typeof image !== "object") return image;
            const next = { ...(image as Record<string, unknown>) };
            scrubRecord(next);
            return next;
        });
    }
    if (record.metadata && typeof record.metadata === "object") {
        const meta = { ...(record.metadata as Record<string, unknown>) };
        scrubRecord(meta);
        record.metadata = meta;
    }
}

/** Prefer this for persist — one JSON pass, no stringify→parse→stringify tax on multi-MB libraries. */
export function stringifyScrubbingBlobUrls(value: unknown): string {
    return JSON.stringify(value, (_key, next) => {
        if (typeof next === "string" && next.startsWith("blob:")) return "";
        return next;
    });
}

export function scrubProjectsBlobUrls<T>(projects: T): T {
    try {
        // Keep structural scrub for non-persist callers; still avoid a second manual walk when possible.
        return JSON.parse(stringifyScrubbingBlobUrls(projects)) as T;
    } catch {
        return projects;
    }
}
