import { useSyncExternalStore } from "react";
import { Button } from "antd";
import { Check, Loader2, Square, WandSparkles, X } from "lucide-react";
import { useTranslation } from "react-i18next";

import { getH3OptimizeQueueState, stopH3OptimizeQueue, subscribeH3OptimizeQueue, type H3OptimizeJobItem, type H3OptimizeKind } from "@/lib/canvas/h3-optimize-runner";

/**
 * h3 提示词优化的**后台进度卡**（右下角浮层，只在队列跑着的时候出现）。
 *
 * 队列本体在 `lib/canvas/h3-optimize-runner.ts`，不依赖任何组件 —— 所以弹窗关掉、
 * 甚至点在别的节点上，这一批照样往下跑；这里只是给用户一个「还剩多少 / 每条任务 / 能停」的入口。
 *
 * 2026-04-05：批量改为并发后，这里**按任务逐条列出**状态，不再只显示当前一条标题。
 * 2026-12-18：执行中仍可追加其它节点的任务，列表会一起变长。
 *
 * 类名 `canvas-h3-optimize-progress` 已进 `isOverlayEventTarget()` 白名单，
 * 否则点「停止」会先被画布吞掉（当成取消选中 / 开始框选）。
 */
export function CanvasH3OptimizeProgress() {
    const { t } = useTranslation();
    const state = useSyncExternalStore(subscribeH3OptimizeQueue, getH3OptimizeQueueState);
    if (!state.running) return null;
    const items = state.items.length
        ? state.items
        : state.currentId
          ? [{ id: state.currentId, title: state.currentTitle, kind: (state.currentKind || "h3") as H3OptimizeKind, status: "running" as const, text: state.currentText, error: state.currentError }]
          : [];
    return (
        <div
            className="canvas-h3-optimize-progress pointer-events-auto fixed bottom-6 right-6 z-[4200] flex w-[min(92vw,24rem)] flex-col gap-2 rounded-2xl border border-stone-200 bg-white/95 p-3 text-xs shadow-lg backdrop-blur dark:border-stone-700 dark:bg-stone-900/95"
            data-canvas-shortcuts-ignore
            data-canvas-no-zoom
        >
            <div className="flex items-center gap-2">
                <WandSparkles className="size-3.5 shrink-0 animate-pulse text-amber-500" />
                <span className="min-w-0 flex-1 font-medium tabular-nums">{t("canvas.h3Optimize.progress", { done: state.done, total: state.total })}</span>
                <Button size="small" type="text" className="!h-6 shrink-0 !px-1.5" icon={<Square className="size-2.5" />} onClick={stopH3OptimizeQueue}>
                    {t("canvas.h3Optimize.stop")}
                </Button>
            </div>
            {items.length ? (
                <ul className="max-h-48 space-y-1 overflow-y-auto overscroll-contain pr-0.5">
                    {items.map((item) => (
                        <JobRow key={item.id} item={item} />
                    ))}
                </ul>
            ) : null}
        </div>
    );
}

function JobRow({ item }: { item: H3OptimizeJobItem }) {
    const { t } = useTranslation();
    const statusKey =
        item.status === "pending"
            ? "canvas.h3Optimize.statusPending"
            : item.status === "running"
              ? "canvas.h3Optimize.statusRunning"
              : item.status === "done"
                ? "canvas.h3Optimize.statusDone"
                : "canvas.h3Optimize.statusFailed";
    return (
        <li className="flex items-start gap-2 rounded-lg bg-stone-50/80 px-2 py-1.5 dark:bg-stone-800/60" title={item.error || item.title}>
            <StatusIcon status={item.status} />
            <div className="min-w-0 flex-1">
                <div className="truncate font-medium">{item.title || item.id}</div>
                <div className="truncate opacity-55">
                    {t(statusKey)}
                    {item.error ? ` · ${item.error}` : ""}
                </div>
            </div>
        </li>
    );
}

function StatusIcon({ status }: { status: H3OptimizeJobItem["status"] }) {
    if (status === "running") return <Loader2 className="mt-0.5 size-3.5 shrink-0 animate-spin text-amber-500" />;
    if (status === "done") return <Check className="mt-0.5 size-3.5 shrink-0 text-emerald-500" />;
    if (status === "failed") return <X className="mt-0.5 size-3.5 shrink-0 text-rose-500" />;
    return <span className="mt-0.5 size-3.5 shrink-0 rounded-full border border-stone-300 dark:border-stone-600" />;
}
