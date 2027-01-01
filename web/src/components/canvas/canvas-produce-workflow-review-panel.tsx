import { Button, Input } from "antd";
import { useTranslation } from "react-i18next";

import { canvasThemes } from "@/lib/canvas-theme";
import type { CanvasProduceWorkflowState } from "@/lib/canvas/produce-workflow";
import { PRODUCE_REVIEW_LAYER_LABEL, type ProduceReviewNotes } from "@/lib/canvas/produce-workflow-review";
import type { ProduceWorkflowAction } from "@/lib/canvas/produce-workflow-run";
import { useCanvasTextEditDialog } from "./use-canvas-text-edit-dialog";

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

function ReviewNoteTextArea({
    value,
    disabled,
    placeholder,
    title,
    minRows,
    maxRows,
    onChange,
}: {
    value: string;
    disabled: boolean;
    placeholder: string;
    title: string;
    minRows: number;
    maxRows: number;
    onChange: (value: string) => void;
}) {
    const { t } = useTranslation();
    const textEdit = useCanvasTextEditDialog({
        value,
        onChange: disabled ? undefined : onChange,
        title: title || t("canvas.nodeToolbar.editTextTitle"),
        placeholder,
        readOnly: disabled,
    });

    return (
        <div
            onMouseDown={(event) => event.stopPropagation()}
            onDoubleClick={textEdit.handleDoubleClick}
        >
            <Input.TextArea
                value={value}
                disabled={disabled}
                placeholder={placeholder}
                autoSize={{ minRows, maxRows }}
                title={t("canvas.chat.doubleClickMaximize")}
                data-canvas-text-input
                data-canvas-shortcuts-ignore
                onChange={(event) => onChange(event.target.value)}
                onDoubleClick={textEdit.handleDoubleClick}
            />
            {textEdit.dialog}
        </div>
    );
}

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
        <div className="flex min-h-0 flex-1 flex-col gap-1.5 rounded-md px-2.5 py-2" style={{ border: softBorder }}>
            <div className="flex items-center justify-between text-[11px]" style={{ color: theme.node.text }}>
                <span className="font-semibold opacity-80">审片批注</span>
                <span className="opacity-55">出片后按{unit}写问题</span>
            </div>
            <ReviewNoteTextArea
                value={notes.overall || ""}
                disabled={running}
                placeholder="整体意见，例如：第3场不要进仓库，改在走廊说完就走。"
                title="审片整体意见"
                minRows={2}
                maxRows={4}
                onChange={(overall) => patchNotes({ ...notes, overall })}
            />
            <div className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto pr-0.5">
                {shots.map((shot) => {
                    const label = `${unit}${shot.no}${shot.title ? ` · ${shot.title}` : ""}`;
                    return (
                        <label key={shot.no} className="flex flex-col gap-0.5">
                            <span className="text-[11px] opacity-70">{label}</span>
                            <ReviewNoteTextArea
                                value={notes.shots?.[String(shot.no)] || ""}
                                disabled={running}
                                placeholder={`这一${unit}有什么问题`}
                                title={`审片批注 · ${label}`}
                                minRows={1}
                                maxRows={3}
                                onChange={(text) =>
                                    patchNotes({
                                        ...notes,
                                        shots: { ...(notes.shots || {}), [String(shot.no)]: text },
                                    })
                                }
                            />
                        </label>
                    );
                })}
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
                    {plan.needsAssetConfirm ? <div className="opacity-70">这次会直接重新生成相关资产图，原图留在节点叠压里。请检查后点「资产已确认」，再核对受影响{unit}的提示词。原视频也会留在节点叠压里，视频请你自己点生成。</div> : <div className="opacity-70">确认后只改这些{unit}的提示词，原视频留在节点叠压里，视频请你自己点生成。</div>}
                    {plan.status === "awaiting_assets" ? <div>正在等你确认资产图。</div> : null}
                    {plan.status === "applied" ? <div>这份清单已经执行过。改完意见后可以重新整理。</div> : null}
                </div>
            ) : null}
        </div>
    );
}
