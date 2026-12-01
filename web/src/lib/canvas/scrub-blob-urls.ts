/**
 * 持久化前清掉 `blob:` —— 刷新后一定失效，留在项目 JSON 里只会骗 hydrate / 误导排错。
 * 保留 https / data / 空串 + storageKey；字节靠 IndexedDB / 本地媒体库。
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

export function scrubProjectsBlobUrls<T>(projects: T): T {
    try {
        const cloned = JSON.parse(JSON.stringify(projects)) as unknown;
        const walk = (value: unknown): void => {
            if (!value || typeof value !== "object") return;
            if (Array.isArray(value)) {
                value.forEach(walk);
                return;
            }
            scrubRecord(value as Record<string, unknown>);
            Object.values(value as Record<string, unknown>).forEach(walk);
        };
        walk(cloned);
        return cloned as T;
    } catch {
        return projects;
    }
}
