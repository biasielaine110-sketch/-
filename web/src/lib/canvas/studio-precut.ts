/**
 * 老李漫剧工作台桥接：画布「视频合并 → 初剪辑」把片段发到工作台「预剪辑」页。
 *
 * 工作台是本机 Python 服务（127.0.0.1:8765，见 web/tools/manju-laoli-workbench）。
 * 片段字节在本机画布 IndexedDB/OPFS 里，Python 进程读不到，所以由画布取出 Blob 后
 * 逐段 POST 到 `/api/import_merge_clips`（原始 body + query 元信息），工作台落盘进
 * `studio_dir/videos/` 并追加到 `state["clips"]` 时间线末尾。
 */
export const STUDIO_BASE = "http://127.0.0.1:8765";

export type PrecutClipUpload = {
    /** 片段显示名（工作台时间线上的段名）。 */
    name: string;
    /** 上传文件名（决定扩展名，如 xxx.mp4）。 */
    filename: string;
    blob: Blob;
    /** 画布时间线上的入点/出点（秒，相对原片）；outSec<=0 表示保留到片尾。 */
    inSec: number;
    outSec: number;
    /** 原片总时长（秒），无 ffprobe 时工作台用它兜底。 */
    durationSec: number;
};

export type PrecutImportResult = {
    imported: number;
    failed: number;
    lastError?: string;
};

export async function uploadPrecutClips(clips: PrecutClipUpload[], onProgress?: (done: number, total: number) => void): Promise<PrecutImportResult> {
    let imported = 0;
    let failed = 0;
    let lastError: string | undefined;
    for (let index = 0; index < clips.length; index += 1) {
        const clip = clips[index];
        const params = new URLSearchParams({
            name: clip.name,
            filename: clip.filename,
            in_sec: String(clip.inSec || 0),
            out_sec: String(clip.outSec || 0),
            duration: String(clip.durationSec || 0),
        });
        try {
            const res = await fetch(`${STUDIO_BASE}/api/import_merge_clips?${params.toString()}`, {
                method: "POST",
                headers: { "Content-Type": "application/octet-stream" },
                body: clip.blob,
            });
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            const data = (await res.json()) as { ok?: boolean; error?: string };
            if (!data.ok) throw new Error(data.error || "import failed");
            imported += 1;
        } catch (error) {
            failed += 1;
            lastError = error instanceof Error ? error.message : String(error);
        }
        onProgress?.(index + 1, clips.length);
    }
    return { imported, failed, lastError };
}
