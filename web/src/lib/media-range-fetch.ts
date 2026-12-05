import { forceProxyMediaUrl, proxyMediaUrl } from "@/lib/api-proxy";

/**
 * 大文件经 Cloudflare `/api/proxy` 整段搬时，常出现「响应头先到、body 中途 reset」——
 * 浏览器只剩 `net::ERR_FAILED` / `Failed to fetch`（火山 TOS / 聚算成片都踩过）。
 * 按 2MB Range 切片后单条几秒结束，短了就重试这一片，不会拼出缺 moov 的坏 mp4。
 */
const RANGE_CHUNK_BYTES = 2 * 1024 * 1024;
const RANGE_MAX_CHUNKS = 40;
const RANGE_TIMEOUT_MS = 60_000;
const RANGE_CHUNK_ATTEMPTS = 3;

export function planMediaRangeChunks(total: number, chunkBytes = RANGE_CHUNK_BYTES): Array<{ start: number; end: number }> {
    const size = Math.floor(Number(total));
    const step = Math.floor(Number(chunkBytes));
    if (!Number.isFinite(size) || size <= 0 || !Number.isFinite(step) || step <= 0) return [];
    const chunks: Array<{ start: number; end: number }> = [];
    for (let start = 0; start < size; start += step) {
        chunks.push({ start, end: Math.min(size, start + step) - 1 });
    }
    return chunks;
}

export function readContentRangeTotal(header: unknown): number {
    const match = /\/(\d+)\s*$/.exec(String(header ?? "").trim());
    const total = match ? Number(match[1]) : 0;
    return Number.isFinite(total) && total > 0 ? total : 0;
}

function resolveRangeTarget(url: string): string {
    const input = String(url || "").trim();
    if (!input || input.startsWith("blob:") || input.startsWith("data:")) return "";
    if (input.includes("/api/proxy?") && /(?:\?|&)target=/i.test(input)) return input;
    const forced = forceProxyMediaUrl(input);
    if (forced) return forced;
    const proxied = proxyMediaUrl(input);
    return proxied && proxied !== input ? proxied : "";
}

function timeoutSignal(ms: number, outer?: AbortSignal): AbortSignal | undefined {
    if (outer?.aborted) throw new DOMException("Aborted", "AbortError");
    try {
        if (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") {
            const local = AbortSignal.timeout(ms);
            if (!outer) return local;
            if (typeof AbortSignal.any === "function") return AbortSignal.any([outer, local]);
            return local;
        }
    } catch {
        // ignore
    }
    return outer;
}

async function fetchRangePart(
    target: string,
    start: number,
    end: number,
    signal?: AbortSignal,
): Promise<{ status: number; blob: Blob; contentRange: string | null; contentLength: number }> {
    const response = await fetch(target, {
        headers: { Range: `bytes=${start}-${end}` },
        signal: timeoutSignal(RANGE_TIMEOUT_MS, signal),
    });
    const blob = await response.blob();
    const contentLength = Number(response.headers.get("content-length") || 0);
    return {
        status: response.status,
        blob,
        contentRange: response.headers.get("content-range"),
        contentLength: Number.isFinite(contentLength) && contentLength > 0 ? contentLength : 0,
    };
}

export type MediaRangeFetchOptions = {
    signal?: AbortSignal;
    onProgress?: (percent: number | null) => void;
};

/**
 * 通过同源代理按 Range 分片拉取。
 * @returns blob；上游不支持 Range / 片数超限 / 无法走代理时返回 `null`（调用方退回整段 GET）。
 */
export async function fetchMediaBlobByRange(url: string, options?: MediaRangeFetchOptions): Promise<Blob | null> {
    const target = resolveRangeTarget(url);
    if (!target) return null;

    const head = await fetchRangePart(target, 0, RANGE_CHUNK_BYTES - 1, options?.signal);
    // 200 = 忽略 Range。CF→TOS 常中途 reset 仍回 200 + 残缺字节；只有 Content-Length
    // 对得上实收时才信「这就是全片」，否则交给整段 GET / 上层回退 TOS 直链播放。
    if (head.status === 200) {
        const declared = head.contentLength;
        if (head.blob.size > 0 && declared > 0 && head.blob.size + 1024 >= declared) {
            options?.onProgress?.(100);
            return head.blob;
        }
        return null;
    }
    if (head.status !== 206) return null;

    const total = readContentRangeTotal(head.contentRange);
    if (!total) return null;
    const chunks = planMediaRangeChunks(total);
    if (!chunks.length || chunks.length > RANGE_MAX_CHUNKS) return null;
    if (head.blob.size !== chunks[0].end - chunks[0].start + 1) return null;

    const parts: Blob[] = [head.blob];
    let loaded = head.blob.size;
    options?.onProgress?.(Math.min(99, Math.floor((loaded / total) * 100)));

    for (const chunk of chunks.slice(1)) {
        const expected = chunk.end - chunk.start + 1;
        let lastError: unknown = null;
        for (let attempt = 0; attempt < RANGE_CHUNK_ATTEMPTS; attempt += 1) {
            if (options?.signal?.aborted) throw new DOMException("Aborted", "AbortError");
            try {
                const part = await fetchRangePart(target, chunk.start, chunk.end, options?.signal);
                if (part.status !== 206 || part.blob.size !== expected) {
                    throw new Error(`range chunk ${chunk.start}-${chunk.end} got ${part.status}/${part.blob.size}`);
                }
                parts.push(part.blob);
                loaded += part.blob.size;
                options?.onProgress?.(Math.min(99, Math.floor((loaded / total) * 100)));
                lastError = null;
                break;
            } catch (error) {
                if (options?.signal?.aborted || (error instanceof DOMException && error.name === "AbortError")) throw error;
                lastError = error;
                if (attempt < RANGE_CHUNK_ATTEMPTS - 1) {
                    await new Promise((resolve) => setTimeout(resolve, 400 * (attempt + 1)));
                }
            }
        }
        if (lastError) throw lastError instanceof Error ? lastError : new Error(String(lastError));
    }

    options?.onProgress?.(100);
    return new Blob(parts, { type: head.blob.type || "application/octet-stream" });
}
