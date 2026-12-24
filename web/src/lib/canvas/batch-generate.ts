import { buildNodeGenerationInputs } from "@/components/canvas/canvas-node-generation";
import { CanvasNodeType, type CanvasConnection, type CanvasGenerationMode, type CanvasNodeData } from "@/types/canvas";

/**
 * 多选节点右键「一键生成」的纯逻辑。
 *
 * 判据刻意与两条既有链路对齐，避免「右键批量跑」和「单点跑」结果不一致：
 *  - 生成模式：沿用定时调度器的口径（`metadata.generationMode` 优先，否则按节点类型推断）。
 *  - 可跑性：沿用提示词面板的提交守卫（本地提示词为空时，只要连了上游文本节点仍可跑）。
 *
 * 只覆盖图片 / 视频两类生成槽位 —— 这正是用户说的「多个视频窗口 / 多个图片窗口」。
 * 文本、配置、分组等节点不会被批量生成顶掉（文本节点往往是别的节点的提示词来源，跑一次就被覆盖）。
 */
const BATCH_GENERATE_TYPES: ReadonlySet<string> = new Set<string>([CanvasNodeType.Image, CanvasNodeType.Video]);

export type BatchGeneratePlanItem = {
    nodeId: string;
    mode: CanvasGenerationMode;
    /** 只带用户自己写的提示词；上游文本由 `buildNodeGenerationContext` 在生成时合并一次。 */
    prompt: string;
};

export type BatchGeneratePlan = {
    items: BatchGeneratePlanItem[];
    /** 已经在生成中的（不排队，避免重复扣费）。 */
    skippedRunning: number;
    /** 既没写提示词、也没连上游文本 —— 单点也不会跑，批量里直接跳过。 */
    skippedNoPrompt: number;
    /** 选中的节点类型不参与批量生成（文本 / 配置 / 分组 / 合并 …）。 */
    skippedType: number;
};

export function isBatchGeneratableNode(node: CanvasNodeData | null | undefined): boolean {
    return Boolean(node && BATCH_GENERATE_TYPES.has(node.type));
}

/** 与 `project.tsx` 里定时调度器完全同口径。 */
export function resolveBatchGenerateMode(node: CanvasNodeData): CanvasGenerationMode {
    return node.metadata?.generationMode || (node.type === CanvasNodeType.Video ? "video" : "image");
}

/** 用户手写的提示词（画布上的提示词输入框写的是 `composerContent`，老数据只有 `prompt`）。 */
export function batchGeneratePromptOf(node: CanvasNodeData): string {
    return String(node.metadata?.composerContent ?? node.metadata?.prompt ?? "").trim();
}

export function buildBatchGeneratePlan({
    nodes,
    nodeIds,
    connections,
    isGenerating,
}: {
    nodes: readonly CanvasNodeData[];
    nodeIds: ReadonlyArray<string>;
    connections: readonly CanvasConnection[];
    isGenerating?: (nodeId: string) => boolean;
}): BatchGeneratePlan {
    const plan: BatchGeneratePlan = { items: [], skippedRunning: 0, skippedNoPrompt: 0, skippedType: 0 };
    const nodeList = [...nodes];
    const connectionList = [...connections];
    const byId = new Map(nodeList.map((node) => [node.id, node]));
    const seen = new Set<string>();

    for (const nodeId of nodeIds) {
        if (!nodeId || seen.has(nodeId)) continue;
        seen.add(nodeId);
        const node = byId.get(nodeId);
        // 节点已经不在了（选区里残留了已删 id）：不算「跳过」，静默忽略。
        if (!node) continue;
        if (!isBatchGeneratableNode(node)) {
            plan.skippedType += 1;
            continue;
        }
        if (isGenerating?.(nodeId)) {
            plan.skippedRunning += 1;
            continue;
        }
        const prompt = batchGeneratePromptOf(node);
        const hasUpstreamText = buildNodeGenerationInputs(node.id, nodeList, connectionList).some((input) => input.type === "text" && Boolean(String(input.text || "").trim()));
        if (!prompt && !hasUpstreamText) {
            plan.skippedNoPrompt += 1;
            continue;
        }
        plan.items.push({ nodeId: node.id, mode: resolveBatchGenerateMode(node), prompt });
    }

    return plan;
}

/**
 * 批量一键生成里，两个**视频**节点之间至少隔多久（2026-11-13 21:41 定 2 秒，2026-11-14 14:00 提到 15 秒）。
 *
 * 用户原话：「批量执行的一键视频生成，还是采取每个视频的生成按钮在执行时，间隔 15 秒进行。
 * 不然一次性发送太多，容易出现卡顿」——尤其 `*.jusuanhub.com` 的 minimax-h3：一次把 5 个全发出去，
 * 等于同时排 5 条大任务，画布卡顿、上游也更容易 504 / 取片被 reset。
 *
 * 🔴 2 秒只够「别落在同一瞬间」，15 秒才是「上一条真的开始跑了再发下一条」：这家渠道光提交就要排
 * 几十秒的队，2 秒错峰对上游几乎等于同时。
 * 🔴 不做「按渠道分级」（聚算 15s / 其它 2s）：批量生成时用户看到的是一串节点，间隔忽长忽短更难理解；
 * 统一 15 秒也是唯一能保证「不再卡」的口径。要调就只改这一个数。
 */
export const BATCH_VIDEO_GENERATE_GAP_MS = 15_000;

/**
 * 批量一键生成里，两个**图片**节点之间的启动间隔。
 *
 * 10 张图就是 0、4、8……秒逐张点「生成」。间隔只管点击时机，不等上一张出图。
 */
export const BATCH_IMAGE_GENERATE_GAP_MS = 4_000;

export type BatchGenerateScheduleEntry = BatchGeneratePlanItem & { delayMs: number };

/**
 * 给每个节点算「相对点击那一刻」的启动延迟。
 *
 * 图片和视频各自推进自己的时钟：图片每张隔 4 秒，视频每个隔 15 秒。
 * 两种节点排在一起时，后一个要等前一种已经让出的时间，不能抢同一个瞬间。
 *  - `[video, video, video]` → 0 / 15000 / 30000
 *  - `[image, image, image]` → 0 / 4000 / 8000
 *  - `[video, image, video]` → 0 / 15000 / 19000
 */
export function planBatchGenerateSchedule(
    items: readonly BatchGeneratePlanItem[],
    videoGapMs: number = BATCH_VIDEO_GENERATE_GAP_MS,
    imageGapMs: number = BATCH_IMAGE_GENERATE_GAP_MS,
): BatchGenerateScheduleEntry[] {
    const videoGap = Number.isFinite(videoGapMs) && videoGapMs > 0 ? videoGapMs : 0;
    const imageGap = Number.isFinite(imageGapMs) && imageGapMs > 0 ? imageGapMs : 0;
    const entries: BatchGenerateScheduleEntry[] = [];
    let elapsed = 0;
    for (const item of items) {
        entries.push({ ...item, delayMs: elapsed });
        elapsed += item.mode === "video" ? videoGap : imageGap;
    }
    return entries;
}
