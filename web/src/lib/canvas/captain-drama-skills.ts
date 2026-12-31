/**
 * 出片工作流-船长专用技能。原文来自 drama-skills，id 全部带 captain- 前缀，不和完整版短剧技能混用。
 * 出图出视频仍走画布节点，不运行 Python，不调用外部生成接口。
 */
import doc0 from "@/skills/captain-drama/short-drama/SKILL.md?raw";
import doc1 from "@/skills/captain-drama/short-drama/references/audience-reveal.md?raw";
import doc2 from "@/skills/captain-drama/short-drama/references/creator-documents.md?raw";
import doc3 from "@/skills/captain-drama/short-drama/references/form-cards/Q版表达.md?raw";
import doc4 from "@/skills/captain-drama/short-drama/references/form-cards/二维动态漫.md?raw";
import doc5 from "@/skills/captain-drama/short-drama/references/form-cards/国漫二次元.md?raw";
import doc6 from "@/skills/captain-drama/short-drama/references/form-cards/实拍.md?raw";
import doc7 from "@/skills/captain-drama/short-drama/references/form-cards/水墨笔触.md?raw";
import doc8 from "@/skills/captain-drama/short-drama/references/form-cards/风格化三维.md?raw";
import doc9 from "@/skills/captain-drama/short-drama/references/knowhow-index.md?raw";
import doc10 from "@/skills/captain-drama/short-drama/references/pickup-and-alternate.md?raw";
import doc11 from "@/skills/captain-drama/short-drama/references/production-form-profiles.md?raw";
import doc12 from "@/skills/captain-drama/short-drama/references/reference-roles.md?raw";
import doc13 from "@/skills/captain-drama/short-drama-assets/SKILL.md?raw";
import doc14 from "@/skills/captain-drama/short-drama-assets/references/asset-design-guide.md?raw";
import doc15 from "@/skills/captain-drama/short-drama-assets/references/continuity-and-locks.md?raw";
import doc16 from "@/skills/captain-drama/short-drama-assets/references/stage-contract.md?raw";
import doc17 from "@/skills/captain-drama/short-drama-assets/references/voice-direction.md?raw";
import doc18 from "@/skills/captain-drama/short-drama-breakdown/SKILL.md?raw";
import doc19 from "@/skills/captain-drama/short-drama-breakdown/references/breakdown-dimensions.md?raw";
import doc20 from "@/skills/captain-drama/short-drama-breakdown/references/gap-and-learning-loop.md?raw";
import doc21 from "@/skills/captain-drama/short-drama-breakdown/references/measure-and-read.md?raw";
import doc22 from "@/skills/captain-drama/short-drama-breakdown/references/reconstruct.md?raw";
import doc23 from "@/skills/captain-drama/short-drama-breakdown/references/stage-contract.md?raw";
import doc24 from "@/skills/captain-drama/short-drama-develop/SKILL.md?raw";
import doc25 from "@/skills/captain-drama/short-drama-develop/assets/creative-brief.md?raw";
import doc26 from "@/skills/captain-drama/short-drama-develop/assets/story-engine.md?raw";
import doc27 from "@/skills/captain-drama/short-drama-develop/references/adaptation-craft.md?raw";
import doc28 from "@/skills/captain-drama/short-drama-develop/references/director-brief-craft.md?raw";
import doc29 from "@/skills/captain-drama/short-drama-develop/references/episode-architecture.md?raw";
import doc30 from "@/skills/captain-drama/short-drama-develop/references/genre-and-hook-playbook.md?raw";
import doc31 from "@/skills/captain-drama/short-drama-develop/references/genre-cards.md?raw";
import doc32 from "@/skills/captain-drama/short-drama-develop/references/genre-cards/亲子隐秘.md?raw";
import doc33 from "@/skills/captain-drama/short-drama-develop/references/genre-cards/仙侠修真.md?raw";
import doc34 from "@/skills/captain-drama/short-drama-develop/references/genre-cards/动作任务.md?raw";
import doc35 from "@/skills/captain-drama/short-drama-develop/references/genre-cards/古装权谋.md?raw";
import doc36 from "@/skills/captain-drama/short-drama-develop/references/genre-cards/复仇打脸.md?raw";
import doc37 from "@/skills/captain-drama/short-drama-develop/references/genre-cards/家庭关系.md?raw";
import doc38 from "@/skills/captain-drama/short-drama-develop/references/genre-cards/悬疑规则.md?raw";
import doc39 from "@/skills/captain-drama/short-drama-develop/references/genre-cards/生活流.md?raw";
import doc40 from "@/skills/captain-drama/short-drama-develop/references/genre-cards/破镜重圆.md?raw";
import doc41 from "@/skills/captain-drama/short-drama-develop/references/genre-cards/系统流.md?raw";
import doc42 from "@/skills/captain-drama/short-drama-develop/references/genre-cards/职场喜剧.md?raw";
import doc43 from "@/skills/captain-drama/short-drama-develop/references/genre-cards/豪门婚恋.md?raw";
import doc44 from "@/skills/captain-drama/short-drama-develop/references/genre-cards/身份错位.md?raw";
import doc45 from "@/skills/captain-drama/short-drama-develop/references/genre-cards/逆袭.md?raw";
import doc46 from "@/skills/captain-drama/short-drama-develop/references/genre-cards/重生穿越.md?raw";
import doc47 from "@/skills/captain-drama/short-drama-develop/references/multi-episode-intake.md?raw";
import doc48 from "@/skills/captain-drama/short-drama-develop/references/stage-contract.md?raw";
import doc49 from "@/skills/captain-drama/short-drama-develop/references/story-and-character-craft.md?raw";
import doc50 from "@/skills/captain-drama/short-drama-edit/SKILL.md?raw";
import doc51 from "@/skills/captain-drama/short-drama-edit/assets/remotion/README.md?raw";
import doc52 from "@/skills/captain-drama/short-drama-edit/assets/剪辑单.md?raw";
import doc53 from "@/skills/captain-drama/short-drama-edit/references/editing-guide.md?raw";
import doc54 from "@/skills/captain-drama/short-drama-edit/references/format-spec.md?raw";
import doc55 from "@/skills/captain-drama/short-drama-edit/references/stage-contract.md?raw";
import doc56 from "@/skills/captain-drama/short-drama-image-prompts/SKILL.md?raw";
import doc57 from "@/skills/captain-drama/short-drama-image-prompts/references/format-spec.md?raw";
import doc58 from "@/skills/captain-drama/short-drama-image-prompts/references/sheet-prompt-guide.md?raw";
import doc59 from "@/skills/captain-drama/short-drama-image-prompts/references/stage-contract.md?raw";
import doc60 from "@/skills/captain-drama/short-drama-image-prompts/references/variants-and-edits.md?raw";
import doc61 from "@/skills/captain-drama/short-drama-novel-analyze/SKILL.md?raw";
import doc62 from "@/skills/captain-drama/short-drama-novel-analyze/references/adaptation-triage.md?raw";
import doc63 from "@/skills/captain-drama/short-drama-novel-analyze/references/adaptation-value.md?raw";
import doc64 from "@/skills/captain-drama/short-drama-novel-analyze/references/chapter-extraction.md?raw";
import doc65 from "@/skills/captain-drama/short-drama-novel-analyze/references/stage-contract.md?raw";
import doc66 from "@/skills/captain-drama/short-drama-produce/SKILL.md?raw";
import doc67 from "@/skills/captain-drama/short-drama-produce/references/adapter-contract.md?raw";
import doc68 from "@/skills/captain-drama/short-drama-produce/references/builtin-providers.md?raw";
import doc69 from "@/skills/captain-drama/short-drama-review/SKILL.md?raw";
import doc70 from "@/skills/captain-drama/short-drama-review/references/anti-template-repair.md?raw";
import doc71 from "@/skills/captain-drama/short-drama-review/references/generated-media.md?raw";
import doc72 from "@/skills/captain-drama/short-drama-review/references/rubric-assets-prompts.md?raw";
import doc73 from "@/skills/captain-drama/short-drama-review/references/rubric-source-analysis.md?raw";
import doc74 from "@/skills/captain-drama/short-drama-review/references/rubric-story-script.md?raw";
import doc75 from "@/skills/captain-drama/short-drama-review/references/rubric-visual-motion.md?raw";
import doc76 from "@/skills/captain-drama/short-drama-review/references/stage-contract.md?raw";
import doc77 from "@/skills/captain-drama/short-drama-storyboard/SKILL.md?raw";
import doc78 from "@/skills/captain-drama/short-drama-storyboard/references/blocking-playbooks.md?raw";
import doc79 from "@/skills/captain-drama/short-drama-storyboard/references/fight-craft.md?raw";
import doc80 from "@/skills/captain-drama/short-drama-storyboard/references/format-spec.md?raw";
import doc81 from "@/skills/captain-drama/short-drama-storyboard/references/keyframe-craft.md?raw";
import doc82 from "@/skills/captain-drama/short-drama-storyboard/references/screenplay-to-keyframe-example.md?raw";
import doc83 from "@/skills/captain-drama/short-drama-storyboard/references/shot-craft.md?raw";
import doc84 from "@/skills/captain-drama/short-drama-storyboard/references/stage-contract.md?raw";
import doc85 from "@/skills/captain-drama/short-drama-video-prompts/SKILL.md?raw";
import doc86 from "@/skills/captain-drama/short-drama-video-prompts/references/camera-audio-continuity.md?raw";
import doc87 from "@/skills/captain-drama/short-drama-video-prompts/references/format-spec.md?raw";
import doc88 from "@/skills/captain-drama/short-drama-video-prompts/references/happywan.md?raw";
import doc89 from "@/skills/captain-drama/short-drama-video-prompts/references/kling-4.0.md?raw";
import doc90 from "@/skills/captain-drama/short-drama-video-prompts/references/kling-4.5-preview.md?raw";
import doc91 from "@/skills/captain-drama/short-drama-video-prompts/references/magi-2.md?raw";
import doc92 from "@/skills/captain-drama/short-drama-video-prompts/references/minimax-h3.md?raw";
import doc93 from "@/skills/captain-drama/short-drama-video-prompts/references/model-and-delivery-profiles.md?raw";
import doc94 from "@/skills/captain-drama/short-drama-video-prompts/references/performance-action-timing.md?raw";
import doc95 from "@/skills/captain-drama/short-drama-video-prompts/references/seedance-2.0.md?raw";
import doc96 from "@/skills/captain-drama/short-drama-video-prompts/references/seedance-2.5.md?raw";
import doc97 from "@/skills/captain-drama/short-drama-video-prompts/references/stage-contract.md?raw";
import doc98 from "@/skills/captain-drama/short-drama-video-prompts/references/video-prompt-guide.md?raw";
import doc99 from "@/skills/captain-drama/short-drama-video-prompts/references/wan-3.0.md?raw";
import doc100 from "@/skills/captain-drama/short-drama-write/SKILL.md?raw";
import doc101 from "@/skills/captain-drama/short-drama-write/references/dialogue-craft.md?raw";
import doc102 from "@/skills/captain-drama/short-drama-write/references/production-format-dialect.md?raw";
import doc103 from "@/skills/captain-drama/short-drama-write/references/screenplay-format.md?raw";
import doc104 from "@/skills/captain-drama/short-drama-write/references/script-craft.md?raw";
import doc105 from "@/skills/captain-drama/short-drama-write/references/stage-contract.md?raw";
import type { LocalSkillPack } from "@/lib/chat-skill-pack";
import { useChatSkillPacksStore } from "@/stores/use-chat-skill-packs-store";

export const CAPTAIN_DRAMA_SKILL_VERSION = "captain-0.14.2";
export const CAPTAIN_DOC_HINT_CHARS = 200_000;

export const CAPTAIN_SCRIPT_SKILL_IDS = [
    "captain-short-drama",
    "captain-short-drama-develop",
    "captain-short-drama-write",
    "captain-short-drama-novel-analyze",
] as const;

export const CAPTAIN_ASSET_SKILL_IDS = ["captain-short-drama-assets", "captain-short-drama-image-prompts"] as const;

export const CAPTAIN_SHOT_SKILL_IDS = ["captain-short-drama-storyboard", "captain-short-drama-video-prompts"] as const;

export const CAPTAIN_REVIEW_SKILL_IDS = ["captain-short-drama-review"] as const;

const CANVAS_DELIVERY = [
    "本次调用发生在开源画布的「出片工作流-船长」。",
    "下面是 drama-skills 的原文，写作方法按原文执行。",
    "交付格式以本次工作流的提示为准：剧本仍是可拍摄中文分场；资产和分镜仍只输出工作流要求的 JSON。",
    "不要运行 Python、不要打开本地创作台、不要调用外部生图生视频接口。",
    "真正出图出视频由画布节点完成，模型跟随当前画布偏好。",
    "提示词用中文。参考图按画布连线写成 @图片N。",
].join("");

function skillBody(raw: string) {
    const text = String(raw || "").replace(/^\uFEFF/, "");
    const match = /^---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
    return (match ? text.slice(match[0].length) : text).trim();
}

function bundledDoc(id: string, alias: string, description: string, parts: Array<{ name: string; text: string }>): LocalSkillPack {
    const blocks = parts
        .map((part) => {
            const body = skillBody(part.text);
            return body ? `## ${part.name}\n${body}` : "";
        })
        .filter(Boolean);
    const systemHint = `${CANVAS_DELIVERY}\n\n${blocks.join("\n\n---\n\n")}`.trim();
    if (!blocks.length || !systemHint) throw new Error(`船长技能 ${id} 是空的`);
    if (systemHint.length > CAPTAIN_DOC_HINT_CHARS) throw new Error(`船长技能 ${id} 超过 ${CAPTAIN_DOC_HINT_CHARS} 字`);
    return {
        id,
        name: id,
        alias: `船长 · ${alias}`,
        description,
        version: CAPTAIN_DRAMA_SKILL_VERSION,
        kind: "doc",
        tools: [],
        systemHint,
    };
}

export const CAPTAIN_DRAMA_SKILL_PACKS: LocalSkillPack[] = [
    bundledDoc("captain-short-drama", "short-drama", "drama-skills · short-drama", [
        { name: "SKILL.md", text: doc0 },
        { name: "references/audience-reveal.md", text: doc1 },
        { name: "references/creator-documents.md", text: doc2 },
        { name: "references/form-cards/Q版表达.md", text: doc3 },
        { name: "references/form-cards/二维动态漫.md", text: doc4 },
        { name: "references/form-cards/国漫二次元.md", text: doc5 },
        { name: "references/form-cards/实拍.md", text: doc6 },
        { name: "references/form-cards/水墨笔触.md", text: doc7 },
        { name: "references/form-cards/风格化三维.md", text: doc8 },
        { name: "references/knowhow-index.md", text: doc9 },
        { name: "references/pickup-and-alternate.md", text: doc10 },
        { name: "references/production-form-profiles.md", text: doc11 },
        { name: "references/reference-roles.md", text: doc12 },
    ]),
    bundledDoc("captain-short-drama-assets", "short-drama-assets", "drama-skills · short-drama-assets", [
        { name: "SKILL.md", text: doc13 },
        { name: "references/asset-design-guide.md", text: doc14 },
        { name: "references/continuity-and-locks.md", text: doc15 },
        { name: "references/stage-contract.md", text: doc16 },
        { name: "references/voice-direction.md", text: doc17 },
    ]),
    bundledDoc("captain-short-drama-breakdown", "short-drama-breakdown", "drama-skills · short-drama-breakdown", [
        { name: "SKILL.md", text: doc18 },
        { name: "references/breakdown-dimensions.md", text: doc19 },
        { name: "references/gap-and-learning-loop.md", text: doc20 },
        { name: "references/measure-and-read.md", text: doc21 },
        { name: "references/reconstruct.md", text: doc22 },
        { name: "references/stage-contract.md", text: doc23 },
    ]),
    bundledDoc("captain-short-drama-develop", "short-drama-develop", "drama-skills · short-drama-develop", [
        { name: "SKILL.md", text: doc24 },
        { name: "assets/creative-brief.md", text: doc25 },
        { name: "assets/story-engine.md", text: doc26 },
        { name: "references/adaptation-craft.md", text: doc27 },
        { name: "references/director-brief-craft.md", text: doc28 },
        { name: "references/episode-architecture.md", text: doc29 },
        { name: "references/genre-and-hook-playbook.md", text: doc30 },
        { name: "references/genre-cards.md", text: doc31 },
        { name: "references/genre-cards/亲子隐秘.md", text: doc32 },
        { name: "references/genre-cards/仙侠修真.md", text: doc33 },
        { name: "references/genre-cards/动作任务.md", text: doc34 },
        { name: "references/genre-cards/古装权谋.md", text: doc35 },
        { name: "references/genre-cards/复仇打脸.md", text: doc36 },
        { name: "references/genre-cards/家庭关系.md", text: doc37 },
        { name: "references/genre-cards/悬疑规则.md", text: doc38 },
        { name: "references/genre-cards/生活流.md", text: doc39 },
        { name: "references/genre-cards/破镜重圆.md", text: doc40 },
        { name: "references/genre-cards/系统流.md", text: doc41 },
        { name: "references/genre-cards/职场喜剧.md", text: doc42 },
        { name: "references/genre-cards/豪门婚恋.md", text: doc43 },
        { name: "references/genre-cards/身份错位.md", text: doc44 },
        { name: "references/genre-cards/逆袭.md", text: doc45 },
        { name: "references/genre-cards/重生穿越.md", text: doc46 },
        { name: "references/multi-episode-intake.md", text: doc47 },
        { name: "references/stage-contract.md", text: doc48 },
        { name: "references/story-and-character-craft.md", text: doc49 },
    ]),
    bundledDoc("captain-short-drama-edit", "short-drama-edit", "drama-skills · short-drama-edit", [
        { name: "SKILL.md", text: doc50 },
        { name: "assets/remotion/README.md", text: doc51 },
        { name: "assets/剪辑单.md", text: doc52 },
        { name: "references/editing-guide.md", text: doc53 },
        { name: "references/format-spec.md", text: doc54 },
        { name: "references/stage-contract.md", text: doc55 },
    ]),
    bundledDoc("captain-short-drama-image-prompts", "short-drama-image-prompts", "drama-skills · short-drama-image-prompts", [
        { name: "SKILL.md", text: doc56 },
        { name: "references/format-spec.md", text: doc57 },
        { name: "references/sheet-prompt-guide.md", text: doc58 },
        { name: "references/stage-contract.md", text: doc59 },
        { name: "references/variants-and-edits.md", text: doc60 },
    ]),
    bundledDoc("captain-short-drama-novel-analyze", "short-drama-novel-analyze", "drama-skills · short-drama-novel-analyze", [
        { name: "SKILL.md", text: doc61 },
        { name: "references/adaptation-triage.md", text: doc62 },
        { name: "references/adaptation-value.md", text: doc63 },
        { name: "references/chapter-extraction.md", text: doc64 },
        { name: "references/stage-contract.md", text: doc65 },
    ]),
    bundledDoc("captain-short-drama-produce", "short-drama-produce", "drama-skills · short-drama-produce", [
        { name: "SKILL.md", text: doc66 },
        { name: "references/adapter-contract.md", text: doc67 },
        { name: "references/builtin-providers.md", text: doc68 },
    ]),
    bundledDoc("captain-short-drama-review", "short-drama-review", "drama-skills · short-drama-review", [
        { name: "SKILL.md", text: doc69 },
        { name: "references/anti-template-repair.md", text: doc70 },
        { name: "references/generated-media.md", text: doc71 },
        { name: "references/rubric-assets-prompts.md", text: doc72 },
        { name: "references/rubric-source-analysis.md", text: doc73 },
        { name: "references/rubric-story-script.md", text: doc74 },
        { name: "references/rubric-visual-motion.md", text: doc75 },
        { name: "references/stage-contract.md", text: doc76 },
    ]),
    bundledDoc("captain-short-drama-storyboard", "short-drama-storyboard", "drama-skills · short-drama-storyboard", [
        { name: "SKILL.md", text: doc77 },
        { name: "references/blocking-playbooks.md", text: doc78 },
        { name: "references/fight-craft.md", text: doc79 },
        { name: "references/format-spec.md", text: doc80 },
        { name: "references/keyframe-craft.md", text: doc81 },
        { name: "references/screenplay-to-keyframe-example.md", text: doc82 },
        { name: "references/shot-craft.md", text: doc83 },
        { name: "references/stage-contract.md", text: doc84 },
    ]),
    bundledDoc("captain-short-drama-video-prompts", "short-drama-video-prompts", "drama-skills · short-drama-video-prompts", [
        { name: "SKILL.md", text: doc85 },
        { name: "references/camera-audio-continuity.md", text: doc86 },
        { name: "references/format-spec.md", text: doc87 },
        { name: "references/happywan.md", text: doc88 },
        { name: "references/kling-4.0.md", text: doc89 },
        { name: "references/kling-4.5-preview.md", text: doc90 },
        { name: "references/magi-2.md", text: doc91 },
        { name: "references/minimax-h3.md", text: doc92 },
        { name: "references/model-and-delivery-profiles.md", text: doc93 },
        { name: "references/performance-action-timing.md", text: doc94 },
        { name: "references/seedance-2.0.md", text: doc95 },
        { name: "references/seedance-2.5.md", text: doc96 },
        { name: "references/stage-contract.md", text: doc97 },
        { name: "references/video-prompt-guide.md", text: doc98 },
        { name: "references/wan-3.0.md", text: doc99 },
    ]),
    bundledDoc("captain-short-drama-write", "short-drama-write", "drama-skills · short-drama-write", [
        { name: "SKILL.md", text: doc100 },
        { name: "references/dialogue-craft.md", text: doc101 },
        { name: "references/production-format-dialect.md", text: doc102 },
        { name: "references/screenplay-format.md", text: doc103 },
        { name: "references/script-craft.md", text: doc104 },
        { name: "references/stage-contract.md", text: doc105 },
    ]),
];

export function ensureCaptainDramaSkillsInstalled() {
    const store = useChatSkillPacksStore.getState();
    const stale = CAPTAIN_DRAMA_SKILL_PACKS.filter((pack) => {
        const current = store.getPack(pack.id);
        return !current || current.version !== pack.version || current.systemHint !== pack.systemHint;
    });
    for (const pack of stale) store.upsert(pack);
    return stale.map((pack) => pack.id);
}

export function missingCaptainDramaSkills(ids: readonly string[]) {
    const store = useChatSkillPacksStore.getState();
    return ids.filter((id) => !store.getPack(id));
}

export function installCaptainDramaSkillsWhenReady() {
    const persistApi = useChatSkillPacksStore.persist;
    if (persistApi.hasHydrated()) {
        ensureCaptainDramaSkillsInstalled();
        return;
    }
    persistApi.onFinishHydration(() => {
        ensureCaptainDramaSkillsInstalled();
    });
}
