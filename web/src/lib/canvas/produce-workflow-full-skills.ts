/**
 * 出片工作流-完整版专用技能。
 * 原文整份打进前端包，技能 id 全部带 -full，和原版压缩技能分开。
 * 原版安装器只覆盖原版 id，这里也不会回写原版技能。
 */
import premiseSkill from "@/skills/produce-full/sw-premise-theme/SKILL.md?raw";
import premiseReference from "@/skills/produce-full/sw-premise-theme/reference.md?raw";
import characterSkill from "@/skills/produce-full/sw-character-conflict/SKILL.md?raw";
import characterReference from "@/skills/produce-full/sw-character-conflict/reference.md?raw";
import structureSkill from "@/skills/produce-full/sw-story-structure/SKILL.md?raw";
import structureReference from "@/skills/produce-full/sw-story-structure/reference.md?raw";
import sceneSkill from "@/skills/produce-full/sw-scene-craft/SKILL.md?raw";
import sceneReference from "@/skills/produce-full/sw-scene-craft/reference.md?raw";
import dialogueSkill from "@/skills/produce-full/sw-dialogue/SKILL.md?raw";
import dialogueReference from "@/skills/produce-full/sw-dialogue/reference.md?raw";
import termsMarkdown from "@/skills/produce-full/sw-workflow/terms.md?raw";
import shortDramaSkill from "@/skills/produce-full/short-drama-write/SKILL.md?raw";
import dialogueCraft from "@/skills/produce-full/short-drama-write/references/dialogue-craft.md?raw";
import productionFormat from "@/skills/produce-full/short-drama-write/references/production-format-dialect.md?raw";
import screenplayFormat from "@/skills/produce-full/short-drama-write/references/screenplay-format.md?raw";
import scriptCraft from "@/skills/produce-full/short-drama-write/references/script-craft.md?raw";
import stageContract from "@/skills/produce-full/short-drama-write/references/stage-contract.md?raw";
import higgsfieldPrompt from "@/skills/produce-full/higgsfield-prompt/SKILL.md?raw";
import higgsfieldShotlist from "@/skills/produce-full/higgsfield-shotlist-director/SKILL.md?raw";
import higgsfieldCamera from "@/skills/produce-full/higgsfield-camera/SKILL.md?raw";
import higgsfieldSeedance from "@/skills/produce-full/higgsfield-seedance-2-5/SKILL.md?raw";
import seedancePlaybooks from "@/skills/produce-full/higgsfield-seedance-2-5/MODE-PLAYBOOKS.md?raw";
import seedanceVfx from "@/skills/produce-full/higgsfield-seedance-2-5/VFX-PIPELINE.md?raw";
import houseRulings from "@/skills/produce-full/shared/house-rulings.md?raw";
import negativeConstraints from "@/skills/produce-full/shared/negative-constraints.md?raw";
import provenance from "@/skills/produce-full/shared/provenance.md?raw";
import type { LocalSkillPack } from "@/lib/chat-skill-pack";
import { useChatSkillPacksStore } from "@/stores/use-chat-skill-packs-store";

export const PRODUCE_WORKFLOW_FULL_SKILL_VERSION = "full-1";

/** 完整版文档技能允许超过原版 8000 字上限，但仍封在单文件 20 万字以内。 */
export const PRODUCE_FULL_DOC_HINT_CHARS = 200_000;

export const PRODUCE_FULL_SCRIPT_SKILL_IDS = [
    "sw-premise-theme-full",
    "sw-character-conflict-full",
    "sw-story-structure-full",
    "sw-scene-craft-full",
    "sw-dialogue-full",
    "sw-terms-full",
    "short-drama-write-full",
] as const;

export const PRODUCE_FULL_ASSET_SKILL_IDS = ["short-drama-write-full"] as const;

export const PRODUCE_FULL_SHOT_SKILL_IDS = [
    "higgsfield-prompt-full",
    "higgsfield-shotlist-director-full",
    "higgsfield-camera-full",
    "higgsfield-seedance-2-5-full",
    "higgsfield-shared-full",
] as const;

const CANVAS_DELIVERY = [
    "本次调用发生在开源画布的「出片工作流-完整版」。",
    "下面是该技能的完整原文，写作方法按原文执行。",
    "交付格式以本次工作流的提示为准：剧本仍是可拍摄中文分场；资产和分镜仍只输出工作流要求的 JSON。",
    "不要输出 HTML 分镜页，不要调用 Higgsfield / LibTV / Seedance 或其他外部生图生视频接口。",
    "真正出图出视频由画布节点完成，模型跟随当前画布偏好。",
].join("");

function skillBody(raw: string) {
    const text = String(raw || "").replace(/^\uFEFF/, "");
    const match = /^---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
    return (match ? text.slice(match[0].length) : text).trim();
}

function fullDoc(id: string, alias: string, description: string, parts: Array<{ name: string; text: string }>): LocalSkillPack {
    const blocks = parts
        .map((part) => {
            const body = skillBody(part.text);
            return body ? `## ${part.name}\n${body}` : "";
        })
        .filter(Boolean);
    const systemHint = `${CANVAS_DELIVERY}\n\n${blocks.join("\n\n---\n\n")}`.trim();
    if (!blocks.length || !systemHint) throw new Error(`完整版技能 ${id} 是空的`);
    if (systemHint.length > PRODUCE_FULL_DOC_HINT_CHARS) throw new Error(`完整版技能 ${id} 超过 ${PRODUCE_FULL_DOC_HINT_CHARS} 字`);
    return {
        id,
        name: id,
        alias,
        description,
        version: PRODUCE_WORKFLOW_FULL_SKILL_VERSION,
        kind: "doc",
        tools: [],
        systemHint,
    };
}

export const PRODUCE_WORKFLOW_FULL_SKILL_PACKS: LocalSkillPack[] = [
    fullDoc("sw-premise-theme-full", "完整版 · 前提主题", "screenwriting-skills 原文：前提、主题、立意与一句话故事。", [
        { name: "SKILL.md", text: premiseSkill },
        { name: "reference.md", text: premiseReference },
    ]),
    fullDoc("sw-character-conflict-full", "完整版 · 人物冲突", "screenwriting-skills 原文：人物、对手与戏剧冲突。", [
        { name: "SKILL.md", text: characterSkill },
        { name: "reference.md", text: characterReference },
    ]),
    fullDoc("sw-story-structure-full", "完整版 · 故事结构", "screenwriting-skills 原文：故事结构与情节点。", [
        { name: "SKILL.md", text: structureSkill },
        { name: "reference.md", text: structureReference },
    ]),
    fullDoc("sw-scene-craft-full", "完整版 · 分场", "screenwriting-skills 原文：分场写法。", [
        { name: "SKILL.md", text: sceneSkill },
        { name: "reference.md", text: sceneReference },
    ]),
    fullDoc("sw-dialogue-full", "完整版 · 对白", "screenwriting-skills 原文：对白写法。", [
        { name: "SKILL.md", text: dialogueSkill },
        { name: "reference.md", text: dialogueReference },
    ]),
    fullDoc("sw-terms-full", "完整版 · 编剧术语", "screenwriting-skills 原文术语表，供完整版编剧技能对照。", [{ name: "terms.md", text: termsMarkdown }]),
    fullDoc("short-drama-write-full", "完整版 · 短剧写作", "drama-skills 原文：短剧剧本写作与参考规程。", [
        { name: "SKILL.md", text: shortDramaSkill },
        { name: "references/script-craft.md", text: scriptCraft },
        { name: "references/dialogue-craft.md", text: dialogueCraft },
        { name: "references/screenplay-format.md", text: screenplayFormat },
        { name: "references/production-format-dialect.md", text: productionFormat },
        { name: "references/stage-contract.md", text: stageContract },
    ]),
    fullDoc("higgsfield-prompt-full", "完整版 · 镜头提示词", "Higgsfield 原文：镜头提示词写法。", [{ name: "SKILL.md", text: higgsfieldPrompt }]),
    fullDoc("higgsfield-shotlist-director-full", "完整版 · 分镜导演", "Higgsfield 原文：分镜导演规程。", [{ name: "SKILL.md", text: higgsfieldShotlist }]),
    fullDoc("higgsfield-camera-full", "完整版 · 运镜", "Higgsfield 原文：运镜规程。", [{ name: "SKILL.md", text: higgsfieldCamera }]),
    fullDoc("higgsfield-seedance-2-5-full", "完整版 · 多参考视频提示词", "Higgsfield 原文：多参考视频提示词规程。画布仍按当前偏好模型出片。", [
        { name: "SKILL.md", text: higgsfieldSeedance },
        { name: "MODE-PLAYBOOKS.md", text: seedancePlaybooks },
        { name: "VFX-PIPELINE.md", text: seedanceVfx },
    ]),
    fullDoc("higgsfield-shared-full", "完整版 · 镜头共用规程", "Higgsfield 原文共用的 house rulings、负面约束与来源说明。", [
        { name: "shared/house-rulings.md", text: houseRulings },
        { name: "shared/negative-constraints.md", text: negativeConstraints },
        { name: "shared/provenance.md", text: provenance },
    ]),
];

export function ensureProduceWorkflowFullSkillsInstalled() {
    const store = useChatSkillPacksStore.getState();
    const stale = PRODUCE_WORKFLOW_FULL_SKILL_PACKS.filter((pack) => {
        const current = store.getPack(pack.id);
        return !current || current.version !== pack.version || current.systemHint !== pack.systemHint;
    });
    for (const pack of stale) store.upsert(pack);
    return stale.map((pack) => pack.id);
}

export function missingProduceWorkflowFullSkills(ids: readonly string[]) {
    const store = useChatSkillPacksStore.getState();
    return ids.filter((id) => !store.getPack(id));
}

export function installProduceWorkflowFullSkillsWhenReady() {
    const persistApi = useChatSkillPacksStore.persist;
    if (persistApi.hasHydrated()) {
        ensureProduceWorkflowFullSkillsInstalled();
        return;
    }
    persistApi.onFinishHydration(() => {
        ensureProduceWorkflowFullSkillsInstalled();
    });
}
