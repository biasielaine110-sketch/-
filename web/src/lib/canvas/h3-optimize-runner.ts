import { requestH3PromptOptimize, type H3OptimizeTarget } from "@/lib/canvas/h3-prompt-optimize";
import { extractOptimizedPromptSection } from "@/lib/canvas/optimize-prompt-output";
import type { AiConfig } from "@/stores/use-config-store";

/**
 * h3 / 编辑提示词 / 违规优化等的**后台队列**（module 单例，不挂在任何组件上）。
 *
 * 为什么要有它（用户 2026-11-07 报障）：
 * 「点击 h3 提示词优化按钮，选择模型执行后，即进行后台进行执行，不要一直挂着，我无法操作别的内容了。」
 *
 * 以前两条入口都把 `await requestH3PromptOptimize(...)` 写在弹窗组件里：
 *  - 弹窗是 antd Modal，跑着的时候整块画布被遮罩挡住，啥也点不了；
 *  - 关掉弹窗（或组件卸载）就 `abort()`，等于**必须干等**。
 * 把队列搬到这里以后：弹窗点「开始」→ 立刻关窗 → 队列自己跑、边跑边写回节点，
 * 右下角用 `CanvasH3OptimizeProgress` 显示进度并可随时停止。
 *
 * 2026-04-05：批量改为**并发**（`Promise.all`），不再等一个结束再跑下一个；
 * 进度卡按任务列出每一条的状态。
 *
 * 2026-12-18（用户）：编辑提示词等任务执行中仍可继续提交其它节点的任务 ——
 * 新任务**追加进同一队列并并行跑**（同一节点已在跑/排队则仍回 `busy`，避免互相覆盖）。
 *
 * 铁律：
 *  - **不 import React**（纯 TS），否则 lib 层会和 UI 生命周期纠缠；
 *  - 同一节点同一时间只允许一条进行中的任务（按 job.id 去重）。
 */

/**
 * 这一次跑的是哪条优化。
 *
 * 五条优化（`h3` / `violation` / `edit` / `changan` / `scheme04` = 转方案04 格式）
 * **共用这一个队列**：可并行多节点；编辑器里的按钮要能分辨「在跑的是我这条还是隔壁那条」，
 * 所以每条 item 自带 `kind`，并广播 `currentKind`（取焦点任务）。
 */
export type H3OptimizeKind = "h3" | "violation" | "edit" | "changan" | "scheme04";

export type H3OptimizeJobStatus = "pending" | "running" | "done" | "failed";

export type H3OptimizeJobItem = {
    id: string;
    title: string;
    /** 这条任务属于哪类优化（多类并行时用来分辨按钮状态）。 */
    kind: H3OptimizeKind;
    status: H3OptimizeJobStatus;
    /** 流式 / 最终预览正文（单节点弹窗可据此实时预览） */
    text: string;
    /** 失败时的错误文案 */
    error: string;
};

export type H3OptimizeQueueState = {
    running: boolean;
    total: number;
    done: number;
    failed: number;
    /** 焦点任务的 kind（idle 时为空串；多任务时取第一个 running/pending） */
    currentKind: H3OptimizeKind | "";
    /**
     * 兼容单节点弹窗：取「第一个 running，否则第一个 pending」的任务。
     * 多任务并发时请优先读 `items` 里对应 id。
     */
    currentId: string;
    currentTitle: string;
    currentText: string;
    currentError: string;
    /** 队列里每个任务的实时状态（进度卡按此列表展示；可跨多次 start 追加）。 */
    items: H3OptimizeJobItem[];
};

export type H3OptimizeQueueResult =
    | { started: false; reason: "busy" | "empty" }
    | { started: true; total: number; done: number; failed: number; cancelled: boolean; /** 是否在已有任务执行中追加进来的 */ queued: boolean };

export type H3OptimizeQueueOptions = {
    jobs: H3OptimizeTarget[];
    /** 已带好 `model` 的文本配置 */
    config: AiConfig;
    systemPrompt: string;
    /** 这一批是谁发起的（默认 h3）；只影响 UI 分辨与流式口径，不影响队列 */
    kind?: H3OptimizeKind;
    /**
     * 覆盖发给模型的 user 正文（默认 = `job.text`）。
     *
     * 只有「编辑提示词」会传：它要把「原提示词 + 修改意见」一起发过去。
     */
    buildUserMessage?: (job: H3OptimizeTarget) => string;
    /** 覆盖返回值清洗（默认只取「优化后完整提示词」那一节）；编辑提示词传 `finalizeEditedPrompt`。 */
    transform?: (raw: string, original: string) => string;
    /** 每转出一点（含流式中间态）就回写一次；由上层决定写节点哪个字段 */
    onApply: (target: H3OptimizeTarget, text: string) => void;
};

const IDLE_STATE: H3OptimizeQueueState = {
    running: false,
    total: 0,
    done: 0,
    failed: 0,
    currentKind: "",
    currentId: "",
    currentTitle: "",
    currentText: "",
    currentError: "",
    items: [],
};

let state: H3OptimizeQueueState = IDLE_STATE;
let controller: AbortController | null = null;
/** 仍在 await 中的 start() 批次数；为 0 且无 active item 时才真正 idle。 */
let inflightBatches = 0;
const listeners = new Set<() => void>();

function emit() {
    listeners.forEach((listener) => listener());
}

function patch(next: Partial<H3OptimizeQueueState>) {
    state = { ...state, ...next };
    emit();
}

function focusFromItems(items: H3OptimizeJobItem[]) {
    const running = items.find((item) => item.status === "running");
    const pending = items.find((item) => item.status === "pending");
    const focus = running || pending;
    const failed = [...items].reverse().find((item) => item.status === "failed" && item.error);
    return {
        currentKind: (focus?.kind || "") as H3OptimizeKind | "",
        currentId: focus?.id || "",
        currentTitle: focus?.title || "",
        currentText: focus?.text || "",
        currentError: failed?.error || "",
    };
}

function patchItem(id: string, next: Partial<H3OptimizeJobItem>) {
    const items = state.items.map((item) => (item.id === id ? { ...item, ...next } : item));
    const done = items.filter((item) => item.status === "done").length;
    const failed = items.filter((item) => item.status === "failed").length;
    patch({ items, done, failed, ...focusFromItems(items) });
}

function hasActiveItems(items: readonly H3OptimizeJobItem[] = state.items) {
    return items.some((item) => item.status === "pending" || item.status === "running");
}

function activeJobIds() {
    return new Set(state.items.filter((item) => item.status === "pending" || item.status === "running").map((item) => item.id));
}

export function subscribeH3OptimizeQueue(listener: () => void) {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
}

/** `useSyncExternalStore` 的 getSnapshot：state 只在变化时换引用，所以可以直接返回。 */
export function getH3OptimizeQueueState(): H3OptimizeQueueState {
    return state;
}

export function isH3OptimizeQueueRunning() {
    return state.running;
}

/** 停止：所有进行中的请求会中断，未开始的也不再跑（已转完的节点保持已写入的内容）。 */
export function stopH3OptimizeQueue() {
    controller?.abort();
}

export async function startH3OptimizeQueue(options: H3OptimizeQueueOptions): Promise<H3OptimizeQueueResult> {
    const kind: H3OptimizeKind = options.kind || "h3";
    const occupied = activeJobIds();
    const requested = options.jobs.filter((job) => job.text.trim());
    const jobs = requested.filter((job) => !occupied.has(job.id));
    if (!jobs.length) {
        if (requested.some((job) => occupied.has(job.id))) return { started: false, reason: "busy" };
        return { started: false, reason: "empty" };
    }

    const queued = state.running;
    // 复用未 abort 的 controller，好让「停止」一次掐掉整队；已 abort 则新开一把。
    if (!controller || controller.signal.aborted) {
        controller = new AbortController();
    }
    const jobController = controller;
    const newItems: H3OptimizeJobItem[] = jobs.map((job) => ({
        id: job.id,
        title: job.title,
        kind,
        status: "pending",
        text: "",
        error: "",
    }));
    const items = queued ? [...state.items, ...newItems] : newItems;
    inflightBatches += 1;
    patch({
        running: true,
        total: queued ? state.total + jobs.length : jobs.length,
        done: queued ? state.done : 0,
        failed: queued ? state.failed : 0,
        items,
        ...focusFromItems(items),
    });

    try {
        await Promise.all(
            jobs.map(async (job) => {
                if (jobController.signal.aborted) return;
                patchItem(job.id, { status: "running", text: "", error: "" });
                try {
                    const answer = await requestH3PromptOptimize(options.config, job.text, {
                        systemPrompt: options.systemPrompt,
                        userText: options.buildUserMessage ? options.buildUserMessage(job) : undefined,
                        transform: options.transform,
                        signal: jobController.signal,
                        onStream: (text) => {
                            if (jobController.signal.aborted) return;
                            /**
                             * 编辑提示词 / 长安异闻录 / 方案04 格式：流式阶段**只进预览、不写节点**。
                             *
                             * edit 要求「保持原架构、不要多余注解」，changan / scheme04 是整模板转换 ——
                             * 流式过程中模型都常先吐一句「好的，以下是…：」——边流边写会把
                             * 这类文字留在输入框里，中途点停止更是直接留下半截。
                             * 所以同口径：等最终结果（已清洗）再落盘。
                             */
                            if (kind === "edit" || kind === "changan" || kind === "scheme04") {
                                patchItem(job.id, { text });
                                return;
                            }
                            // 流式阶段只有「已经出现『优化后完整提示词』那一节」才回写节点：
                            // 模型先输出风险分析、后给提示词时，中途停止不会把分析文字留在输入框里。
                            const picked = extractOptimizedPromptSection(text);
                            if (!picked.found) {
                                patchItem(job.id, { text });
                                return;
                            }
                            patchItem(job.id, { text: picked.text });
                            options.onApply(job, picked.text);
                        },
                    });
                    if (jobController.signal.aborted) return;
                    options.onApply(job, answer);
                    patchItem(job.id, { status: "done", text: answer, error: "" });
                } catch (error) {
                    // 用户点停止：不记失败（与串行版一致），已完成的节点保留结果。
                    if (jobController.signal.aborted) return;
                    patchItem(job.id, { status: "failed", error: error instanceof Error ? error.message : String(error) });
                }
            }),
        );
    } finally {
        inflightBatches = Math.max(0, inflightBatches - 1);
    }

    const cancelled = jobController.signal.aborted;
    const batchIds = new Set(jobs.map((job) => job.id));
    const done = state.items.filter((item) => batchIds.has(item.id) && item.status === "done").length;
    const failed = state.items.filter((item) => batchIds.has(item.id) && item.status === "failed").length;

    // 还有别的批次 / 任务在跑 → 保持 running，别把别人的进度卡拆掉。
    if (inflightBatches === 0 && !hasActiveItems()) {
        controller = null;
        patch({
            ...IDLE_STATE,
            total: state.total,
            done: state.items.filter((item) => item.status === "done").length,
            failed: state.items.filter((item) => item.status === "failed").length,
            items: state.items,
        });
    }

    return { started: true, total: jobs.length, done, failed, cancelled, queued };
}
