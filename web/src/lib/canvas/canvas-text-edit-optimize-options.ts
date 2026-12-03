import type { TextPromptEntry } from "@/constant/text-prompt-library";
import type { ScriptSchemeSkillSource } from "@/constant/script-scheme";
import type {
    CanvasTextEditDialogChanganFormat,
    CanvasTextEditDialogH3Optimize,
    CanvasTextEditDialogPromptEdit,
    CanvasTextEditDialogScheme04Format,
    CanvasTextEditDialogViolationOptimize,
} from "@/components/canvas/canvas-text-edit-dialog";
import { buildGenerationConfig } from "@/lib/canvas/canvas-generation-helpers";
import { resolveH3OptimizeSystemPrompt, resolveNodePromptField } from "@/lib/canvas/h3-prompt-optimize";
import { resolveViolationOptimizeSystemPrompt } from "@/lib/canvas/violation-prompt-optimize";
import type { AiConfig } from "@/stores/use-config-store";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

export type CanvasTextEditOptimizeOptions = {
    h3Optimize: CanvasTextEditDialogH3Optimize | null;
    violationOptimize: CanvasTextEditDialogViolationOptimize | null;
    promptEdit: CanvasTextEditDialogPromptEdit | null;
    changanFormat: CanvasTextEditDialogChanganFormat | null;
    scheme04Format: CanvasTextEditDialogScheme04Format | null;
};

const EMPTY_OPTIONS: CanvasTextEditOptimizeOptions = {
    h3Optimize: null,
    violationOptimize: null,
    promptEdit: null,
    changanFormat: null,
    scheme04Format: null,
};

/**
 * Shared AI command strip for CanvasTextEditDialog.
 * Used by image/video prompt maximize and text-node double-click edit.
 */
export function buildCanvasTextEditOptimizeOptions(args: {
    node: CanvasNodeData;
    globalConfig: AiConfig;
    skillPacks: readonly ScriptSchemeSkillSource[] | null | undefined;
    textPrompts: readonly TextPromptEntry[] | null | undefined;
    applyOptimized: (text: string) => void;
}): CanvasTextEditOptimizeOptions {
    const { node, globalConfig, skillPacks, textPrompts, applyOptimized } = args;
    const enabled = node.type === CanvasNodeType.Image || node.type === CanvasNodeType.Video || node.type === CanvasNodeType.Text;
    if (!enabled) return EMPTY_OPTIONS;

    const h3PromptSource = resolveH3OptimizeSystemPrompt(skillPacks, textPrompts);
    const violationPromptSource = resolveViolationOptimizeSystemPrompt(textPrompts);
    const h3TextConfig = buildGenerationConfig(globalConfig, node, "text");
    const job = { id: node.id, title: String(node.title || node.id), field: resolveNodePromptField(node) };
    const promptEditModel = String(h3TextConfig.textModel || h3TextConfig.model || "").trim();
    const textModelConfig = { ...h3TextConfig, model: promptEditModel || h3TextConfig.model };

    return {
        h3Optimize: {
            config: h3TextConfig,
            systemPrompt: h3PromptSource.text,
            sourceTitle: h3PromptSource.title,
            fromSkill: h3PromptSource.source === "skill",
            job,
            applyOptimized,
        },
        violationOptimize: {
            config: h3TextConfig,
            systemPrompt: violationPromptSource.text,
            sourceTitle: violationPromptSource.title,
            fromLibrary: violationPromptSource.fromLibrary,
            job,
            applyOptimized,
        },
        promptEdit: {
            config: textModelConfig,
            modelName: promptEditModel,
            job,
            applyOptimized,
        },
        changanFormat: {
            config: textModelConfig,
            modelName: promptEditModel,
            job,
            applyOptimized,
        },
        // 方案04 只对视频节点提示词有意义（多镜连拍 + 人物站位模板）。
        scheme04Format:
            node.type === CanvasNodeType.Video
                ? {
                      config: textModelConfig,
                      modelName: promptEditModel,
                      job,
                      applyOptimized,
                  }
                : null,
    };
}

/** Keep text-node body + composer fields in lockstep (panel + double-click dialog). */
export function buildTextNodeBodyPatch(text: string) {
    const next = String(text ?? "");
    return {
        content: next,
        prompt: next,
        composerContent: next,
        promptSyncAt: Date.now(),
    };
}
