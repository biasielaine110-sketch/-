/**
 * 分段出片工作流（HappyWan / 志怪）与原出片工作流共用的合镜、审片批注映射。
 * 分段本身当作镜头参与合镜，资产连线仍走原出片工作流的 planShotAssets。
 */
import {
    groupProduceShotsForVideo,
    produceVideoLayoutSignature,
    type CanvasProduceWorkflowState,
    type ProduceWorkflowShot,
    type ProduceWorkflowVideoGroup,
} from "@/lib/canvas/produce-workflow";
import type { ProduceReviewNotes } from "@/lib/canvas/produce-workflow-review";

export type ProduceSegmentLike = {
    no: number;
    title: string;
    prompt: string;
    seconds: string;
    assetTitles: string[];
    episode?: number;
};

export function produceSegmentsAsShots(segments: readonly ProduceSegmentLike[]): ProduceWorkflowShot[] {
    return segments.map((segment) => ({
        no: segment.no,
        title: segment.title,
        prompt: segment.prompt,
        seconds: segment.seconds,
        assetTitles: segment.assetTitles,
        ...(segment.episode ? { episode: segment.episode } : {}),
    }));
}

export function groupProduceSegmentsForVideo(
    state: Pick<CanvasProduceWorkflowState, "videoMergeMode" | "shotsPerVideo" | "secondsPerVideo"> & { segments?: readonly ProduceSegmentLike[] },
): ProduceWorkflowVideoGroup[] {
    return groupProduceShotsForVideo({
        shots: produceSegmentsAsShots(state.segments || []),
        videoMergeMode: state.videoMergeMode,
        shotsPerVideo: state.shotsPerVideo,
        secondsPerVideo: state.secondsPerVideo,
    });
}

export function produceSegmentLayoutSignature(aspect: string, groups: readonly ProduceWorkflowVideoGroup[]) {
    return `${aspect}|${produceVideoLayoutSignature(groups)}`;
}

export function produceSegmentReviewVideoRows(
    state: Pick<CanvasProduceWorkflowState, "videoMergeMode" | "shotsPerVideo" | "secondsPerVideo"> & { segments?: readonly ProduceSegmentLike[] },
) {
    return groupProduceSegmentsForVideo(state).map((group, index) => ({
        no: index + 1,
        title: group.title,
        shots: group.shots,
        prompt: group.prompt,
        seconds: group.seconds,
    }));
}

/** 审片批注按视频段写；分析时把视频段意见展开到段内原始分镜号。 */
export function expandProduceSegmentReviewNotes(notes: ProduceReviewNotes | undefined, groups: readonly ProduceWorkflowVideoGroup[]): ProduceReviewNotes {
    const shots: Record<string, string> = {};
    groups.forEach((group, index) => {
        const text = String(notes?.shots?.[String(index + 1)] || notes?.shots?.[String(group.shots[0]?.no || "")] || "").trim();
        if (!text) return;
        for (const shot of group.shots) {
            const key = String(shot.no);
            shots[key] = shots[key] ? `${shots[key]}\n${text}` : text;
        }
    });
    const overall = String(notes?.overall || "").trim();
    return {
        ...(overall ? { overall } : {}),
        ...(Object.keys(shots).length ? { shots } : {}),
    };
}

/** 分段提示词里的人物站位跟原出片工作流一样：默认写入，取消勾选后从视频提示词里拿掉。 */
export function applyProduceSegmentBlocking(prompt: string, includeBlocking: boolean) {
    const text = String(prompt || "");
    if (includeBlocking) return text;
    return text
        .replace(/【人物站位】[：:]?\s*[\s\S]*?(?=\n【[^】]+】|$)/g, "")
        .replace(/(?:^|\n)人物站位[：:][^\n]*/g, "")
        .replace(/\n{3,}/g, "\n\n")
        .trim();
}

export function flattenPlanShotAssetRefs<T extends { id: string }>(plan: Array<{ refs: T[] }>) {
    const seen = new Set<string>();
    const refs: T[] = [];
    for (const entry of plan) {
        for (const ref of entry.refs) {
            if (!ref.id || seen.has(ref.id)) continue;
            seen.add(ref.id);
            refs.push(ref);
        }
    }
    return refs;
}
