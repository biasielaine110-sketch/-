import { Button, Input } from "antd";

import { canvasThemes } from "@/lib/canvas-theme";
import type { CanvasProduceWorkflowState } from "@/lib/canvas/produce-workflow";
import { PRODUCE_REVIEW_LAYER_LABEL, type ProduceReviewNotes } from "@/lib/canvas/produce-workflow-review";
import type { ProduceWorkflowAction } from "@/lib/canvas/produce-workflow-run";

type ReviewRow = { no: number; title?: string };

type CanvasProduceWorkflowReviewPanelProps = {
    nodeId: string;
    state: CanvasProduceWorkflowState;
    shots: ReviewRow[];
    running: boolean;
    theme: (typeof canvasThemes)[keyof typeof canvasThemes];
    onPatch: (patch: Record<string, unknown>) => void;
    onRun: (nodeId: string, action: ProduceWorkflowAction) => void;
    unit?: "镜头" | "段";
};

export function CanvasProduceWorkflowReviewPanel({ nodeId, state, shots, running, theme, onPatch, onRun, unit = "镜头" }: CanvasProduceWorkflowReviewPanelProps) {
    const notes = state.reviewNotes || {};
    const plan = state.reviewPlan;
    const softBorder = `1px solid ${theme.node.stroke}`;
    const canAnalyze = !running && shots.length > 0 && Boolean(state.videoNodeIds?.length);
    const canApply = !running && plan?.status === "listed";
    const patchNos = plan?.segmentPatches?.length ? plan.segmentPatches.map((segment) => segment.no) : plan?.shotPatches.map((shot) => shot.no) || [];

    const patchNotes = (next: ProduceReviewNotes) => {
        onPatch({ reviewNotes: next });
    };

    return (
        <div className="flex flex-col gap-1.5 rounded-md px-2.5 py-2" style={{ border: softBorder }}>
            <div className="flex items-center justify-between text-[11px]" style={{ color: theme.node.text }}>
                <span className="font-semibold opacity-80">审片批注</span>
                <span className="opacity-55">出片后按{unit}写问题</span>
            </div>
            <Input.TextArea
                value={notes.overall || ""}
                disabled={running}
                onChange={(event) => patchNotes({ ...notes, overall: event.target.value })}
                placeholder="整体意见，例如：第3场不要进仓库，改在走廊说完就走。"
                autoSize={{ minRows: 2, maxRows: 4 }}
            />
            <div className="flex max-h-44 flex-col gap-1 overflow-y-auto pr-0.5">
                {shots.map((shot) => (
                    <label key={shot.no} className="flex flex-col gap-0.5">
                        <span className="text-[11px] opacity-70">
                            {unit}
                            {shot.no}
                            {shot.title ? ` · ${shot.title}` : ""}
                        </span>
                        <Input.TextArea
                            value={notes.shots?.[String(shot.no)] || ""}
                            disabled={running}
                            onChange={(event) =>
                                patchNotes({
                                    ...notes,
                                    shots: { ...(notes.shots || {}), [String(shot.no)]: event.target.value },
                                })
                            }
                            placeholder={`这一${unit}有什么问题`}
                            autoSize={{ minRows: 1, maxRows: 3 }}
                        />
                    </label>
                ))}
            </div>
            <div className="flex flex-wrap items-center gap-1">
                <Button size="small" disabled={!canAnalyze} onClick={() => onRun(nodeId, "analyzeReview")}>
                    整理改动清单
                </Button>
                <Button size="small" type="primary" disabled={!canApply} onClick={() => onRun(nodeId, "applyReview")}>
                    确认并执行改动
                </Button>
            </div>
            {plan ? (
                <div className="flex flex-col gap-1 text-[11px] leading-relaxed" style={{ color: theme.node.text }}>
                    <div className="opacity-80">{plan.summary}</div>
                    {plan.items.map((item, index) => (
                        <div key={`${item.layer}-${index}`} className="rounded border px-1.5 py-1" style={{ borderColor: theme.node.stroke }}>
                            <div className="opacity-75">
                                {PRODUCE_REVIEW_LAYER_LABEL[item.layer]}
                                {item.shotNos.length ? ` · 第${item.shotNos.join("、")}${unit}` : ""}
                                {item.assetTitles.length ? ` · ${item.assetTitles.join("、")}` : ""}
                            </div>
                            <div>{item.reason}</div>
                        </div>
                    ))}
                    {patchNos.length ? <div className="opacity-70">将回写{unit}：{patchNos.join("、")}</div> : null}
                    {plan.needsAssetConfirm ? <div className="opacity-70">这次会先更新资产图。请检查后点「资产已确认」，再只重出受影响的视频段。</div> : <div className="opacity-70">确认后只改这些{unit}的提示词，并只重出对应视频段。</div>}
                    {plan.status === "awaiting_assets" ? <div>正在等你确认资产图。</div> : null}
                    {plan.status === "applied" ? <div>这份清单已经执行过。改完意见后可以重新整理。</div> : null}
                </div>
            ) : null}
        </div>
    );
}
