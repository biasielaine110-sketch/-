import { requestH3PromptOptimize, type H3OptimizeTarget } from "@/lib/canvas/h3-prompt-optimize";
import { extractOptimizedPromptSection } from "@/lib/canvas/optimize-prompt-output";
import type { AiConfig } from "@/stores/use-config-store";

/**
 * h3 提示词优化的**后台队列**（module 单例，不挂在任何组件上）。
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
 * 进度卡按任务列出每一条的状态。同一时间仍只允许一批（`running` 时再启动返回 `busy`）。
 *
 * 铁律：
 *  - **不 import React**（纯 TS），否则 lib 层会和 UI 生命周期纠缠；
 *  - 同一时间只允许一个批次，否则两批会互相覆盖同一批节点。
 */

/**
 * 这一次跑的是哪条优化。
 *
 * 五条优化（`h3` / `violation` / `edit` / `changan` / `scheme04` = 转方案04 格式）
 * **共用这一个队列**：同一时间只跑一批，天然互斥，不会两条流水同时写同一个节点。
 * 但编辑器里的按钮要能分辨「在跑的是我这条还是隔壁那条」（同一个节点多种按钮，
 * 只看 `currentId` 会几边一起显示「停止」），所以连同 kind 一起广播出去。
 */
export type H3OptimizeKind = "h3" | "violation" | "edit" | "changan" | "scheme04";

export type H3OptimizeJobStatus = "pending" | "running" | "done" | "failed";

export type H3OptimizeJobItem = {
    id: string;
    title: string;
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
    /** 正在跑的是哪条优化（idle 时为空串） */
    currentKind: H3OptimizeKind | "";
    /**
     * 兼容单节点弹窗：取「第一个 running，否则第一个 pending」的任务。
     * 多任务并发时请优先读 `items` 里对应 id。
     */
    currentId: string;
    currentTitle: string;
    currentText: string;
    currentError: string;
    /** 本批每个任务的实时状态（进度卡按此列表展示）。 */
    items: H3OptimizeJobItem[];
};

export type H3OptimizeQueueResult =
    | { started: false; reason: "busy" | "empty" }
    | { started: true; total: number; done: number; failed: number; cancelled: boolean };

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
const listeners = new Set<() => void>();

function emit() {
    listeners.forEach((listener) => listener());
}

function patch(next: Partial<H3OptimizeQueueState>) {
    state = { ...state, ...next };
    emit();
}

function focusFromItems(items: H3OptimizeJobItem[], kind: H3OptimizeKind | "") {
    const running = items.find((item) => item.status === "running");
    const pending = items.find((item) => item.status === "pending");
    const focus = running || pending;
    const failed = [...items].reverse().find((item) => item.status === "failed" && item.error);
    return {
        currentKind: kind,
        currentId: focus?.id || "",
        currentTitle: focus?.title || "",
        currentText: focus?.text || "",
        currentError: failed?.error || "",
    };
}

function patchItem(id: string, next: Partial<H3OptimizeJobItem>, kind: H3OptimizeKind) {
    const items = state.items.map((item) => (item.id === id ? { ...item, ...next } : item));
    const done = items.filter((item) => item.status === "done").length;
    const failed = items.filter((item) => item.status === "failed").length;
    patch({ items, done, failed, ...focusFromItems(items, kind) });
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
    if (state.running) return { started: false, reason: "busy" };
    const jobs = options.jobs.filter((job) => job.text.trim());
    if (!jobs.length) return { started: false, reason: "empty" };

    const jobController = new AbortController();
    controller = jobController;
    const kind: H3OptimizeKind = options.kind || "h3";
    const items: H3OptimizeJobItem[] = jobs.map((job) => ({
        id: job.id,
        title: job.title,
        status: "pending",
        text: "",
        error: "",
    }));
    patch({
        running: true,
        total: jobs.length,
        done: 0,
        failed: 0,
        items,
        ...focusFromItems(items, kind),
    });

    await Promise.all(
        jobs.map(async (job) => {
            if (jobController.signal.aborted) return;
            patchItem(job.id, { status: "running", text: "", error: "" }, kind);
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
                            patchItem(job.id, { text }, kind);
                            return;
                        }
                        // 流式阶段只有「已经出现『优化后完整提示词』那一节」才回写节点：
                        // 模型先输出风险分析、后给提示词时，中途停止不会把分析文字留在输入框里。
                        const picked = extractOptimizedPromptSection(text);
                        if (!picked.found) {
                            patchItem(job.id, { text }, kind);
                            return;
                        }
                        patchItem(job.id, { text: picked.text }, kind);
                        options.onApply(job, picked.text);
                    },
                });
                if (jobController.signal.aborted) return;
                options.onApply(job, answer);
                patchItem(job.id, { status: "done", text: answer, error: "" }, kind);
            } catch (error) {
                // 用户点停止：不记失败（与串行版一致），已完成的节点保留结果。
                if (jobController.signal.aborted) return;
                patchItem(job.id, { status: "failed", error: error instanceof Error ? error.message : String(error) }, kind);
            }
        }),
    );

    const cancelled = jobController.signal.aborted;
    const done = state.items.filter((item) => item.status === "done").length;
    const failed = state.items.filter((item) => item.status === "failed").length;
    controller = null;
    patch({ ...IDLE_STATE, total: jobs.length, done, failed, items: state.items });
    return { started: true, total: jobs.length, done, failed, cancelled };
}
