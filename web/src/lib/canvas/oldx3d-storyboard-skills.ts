/**
 * 「出片工作流-oldx3d」组合技能：把「碎云的分镜」与「OLDX 3D」两份纯文本方法论
 * 合成一条两阶段接力规程——阶段一按碎云分镜拆镜头，阶段二把每镜画面内容/光影/色调
 * 当简词交给 OLDX 3D 扩写成 ≤400 字七层高密中文 TAG 出图提示词。
 *
 * 与 captain-drama-skills.ts / produce-workflow-full-skills.ts 同口径：只产出文本，
 * 不运行 Python 脚本、不调用 RunningHub 接口、不需要 API Key；真正出图出视频由画布节点完成。
 * 两份 SKILL.md 正文整篇保留（Vite ?raw 导入），不是摘要，用户改技能内容即改这里。
 */
import suiyunSkill from "@/skills/suiyun-storyboard/SKILL.md?raw";
import suiyunConstraints from "@/skills/suiyun-storyboard/references/constraints.md?raw";
import suiyunNarrative from "@/skills/suiyun-storyboard/references/narrative.md?raw";
import suiyunDashboard from "@/skills/suiyun-storyboard/references/dashboard.md?raw";
import suiyunExamples from "@/skills/suiyun-storyboard/references/examples.md?raw";
import oldxSkill from "@/skills/oldx-3d/SKILL.md?raw";
import oldxAesthetic from "@/skills/oldx-3d/references/aesthetic-playbook.md?raw";
import oldxBenchmark from "@/skills/oldx-3d/references/benchmark-guide.md?raw";
import oldxExamples from "@/skills/oldx-3d/references/examples.md?raw";
import oldxPromptRules from "@/skills/oldx-3d/references/prompt-rules.md?raw";
import oldxRunninghubNotes from "@/skills/oldx-3d/references/runninghub-notes.md?raw";
import oldxCharacter from "@/skills/oldx-3d/references/templates/character-design.md?raw";
import oldxProp from "@/skills/oldx-3d/references/templates/prop-design.md?raw";
import oldxScene from "@/skills/oldx-3d/references/templates/scene-design.md?raw";
import {
    CAPTAIN_ASSET_SKILL_IDS,
    CAPTAIN_REVIEW_SKILL_IDS,
    CAPTAIN_SCRIPT_SKILL_IDS,
    CAPTAIN_SHOT_SKILL_IDS,
} from "@/lib/canvas/captain-drama-skills";
import type { LocalSkillPack } from "@/lib/chat-skill-pack";
import { useChatSkillPacksStore } from "@/stores/use-chat-skill-packs-store";

export const OLDX3D_STORYBOARD_SKILL_VERSION = "oldx3d-bundle-2";
export const OLDX3D_STORYBOARD_DOC_HINT_CHARS = 200_000;

/** 组合技能 id：一次勾选即同时带上两阶段协议，避免两份互斥规程同轮注入打架。 */
export const OLDX3D_STORYBOARD_SKILL_ID = "oldx3d-storyboard-pipeline";

/**
 * 对话技能列表的联动分组：只含组合技能本身。
 * 不把船长技能 id 塞进 PRODUCE_SKILL_GROUPS，否则点船长技能会连带勾上组合技能，污染船长联动。
 */
export const OLDX3D_SKILL_GROUP_IDS = [OLDX3D_STORYBOARD_SKILL_ID] as const;

/**
 * 引擎三环技能：用船长的分环节专业技能补齐画布交付方法论，再叠 OLDX3D 组合技能提供
 * 碎云分镜 + OLDX 3D 七层高密中文 TAG 增益。只作用于本工作流，不改船长/完整版任何技能数组。
 * - 剧本：船长编剧 4 技能 + 组合技能
 * - 资产：船长资产 2 技能 + 组合技能
 * - 分镜：船长分镜 2 技能 + 组合技能
 */
export const OLDX3D_SCRIPT_SKILL_IDS = [...CAPTAIN_SCRIPT_SKILL_IDS, OLDX3D_STORYBOARD_SKILL_ID] as const;
export const OLDX3D_ASSET_SKILL_IDS = [...CAPTAIN_ASSET_SKILL_IDS, OLDX3D_STORYBOARD_SKILL_ID] as const;
export const OLDX3D_SHOT_SKILL_IDS = [...CAPTAIN_SHOT_SKILL_IDS, OLDX3D_STORYBOARD_SKILL_ID] as const;
export const OLDX3D_REVIEW_SKILL_IDS = [...CAPTAIN_REVIEW_SKILL_IDS] as const;

const CANVAS_DELIVERY = [
    "本次调用发生在开源画布的「出片工作流-oldx3d」。",
    "本工作流把「碎云的分镜」与「OLDX 3D」串成一条两阶段文本接力：",
    "阶段一（分镜）按碎云的分镜规范，把小说/剧本原文拆成连续编号的文字分镜，每镜给出画面内容、光影、色调、景别焦段机位运镜、台词与人声音效；",
    "阶段二（出图提示词）取每镜的「画面内容 + 光影 + 色调」作简词，按 OLDX 3D 模式 B（简词美学扩写）的「基准词先行 + 七层高密中文 TAG 流」扩写成 ≤400 字高密中文出图提示词；角色四视图 / 大场景 / 道具单品分别套 OLDX 3D 对应模板。",
    "同一轮里两个阶段分明输出，不要把文字分镜与七层 TAG 混成一段；两份规程各自的输出禁令在各自阶段内生效。",
    "本工作流在剧本、资产、分镜三环同时挂载船长对应专业技能，并叠加本组合技能作方法论增益；画布各步提示与工作流要求的结构（JSON）为最高优先级，本组合技能与船长技能冲突时一律服从画布交付结构。",
    "OLDX 3D 的 9:16 上下 4:6 角色四视图、21:9 大场景、道具单品等专属模板，仅在用户明确要 3D 概念设定图时作风格参考，不覆盖画布资产图规格（角色双半身＋三视图、场景 2x2 四拼、道具上下两视图）。",
    "交付格式以本次工作流各步提示为准：剧本、资产、分镜仍按工作流要求的结构输出；碎云与 OLDX 3D 只提供分镜与提示词方法论，不覆盖工作流交付结构。",
    "只产出文本，不执行 Python 脚本、不运行 check_setup.py / run_3d.py、不调用 RunningHub 接口、不需要 API Key。",
    "真正出图出视频由画布节点完成，画幅/模型跟随当前画布偏好；参考图按画布连线写成 @图片N。提示词用中文。",
].join("");

function skillBody(raw: string) {
    const text = String(raw || "").replace(/^\uFEFF/, "");
    const match = /^---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
    return (match ? text.slice(match[0].length) : text).trim();
}

function bundledDoc(
    id: string,
    alias: string,
    description: string,
    parts: Array<{ name: string; text: string }>,
): LocalSkillPack {
    const blocks = parts
        .map((part) => {
            const body = skillBody(part.text);
            return body ? `## ${part.name}\n${body}` : "";
        })
        .filter(Boolean);
    const systemHint = `${CANVAS_DELIVERY}\n\n${blocks.join("\n\n---\n\n")}`.trim();
    if (!blocks.length || !systemHint) throw new Error(`OLDX3D 组合技能 ${id} 是空的`);
    if (systemHint.length > OLDX3D_STORYBOARD_DOC_HINT_CHARS) throw new Error(`OLDX3D 组合技能 ${id} 超过 ${OLDX3D_STORYBOARD_DOC_HINT_CHARS} 字`);
    return {
        id,
        name: id,
        alias,
        description,
        version: OLDX3D_STORYBOARD_SKILL_VERSION,
        kind: "doc",
        tools: [],
        systemHint,
    };
}

export const OLDX3D_STORYBOARD_SKILL_PACKS: LocalSkillPack[] = [
    bundledDoc(
        OLDX3D_STORYBOARD_SKILL_ID,
        "OLDX3D · 碎云分镜×3D提示词",
        "把「碎云的分镜」与「OLDX 3D」合成一条两阶段链路：先出连续编号文字分镜，再把每镜画面内容/光影/色调扩写成 ≤400 字七层高密中文 3D 出图提示词，交画布节点出图。",
        [
            { name: "碎云的分镜 · SKILL.md", text: suiyunSkill },
            { name: "碎云的分镜 · references/constraints.md", text: suiyunConstraints },
            { name: "碎云的分镜 · references/narrative.md", text: suiyunNarrative },
            { name: "碎云的分镜 · references/dashboard.md", text: suiyunDashboard },
            { name: "碎云的分镜 · references/examples.md", text: suiyunExamples },
            { name: "OLDX 3D · SKILL.md", text: oldxSkill },
            { name: "OLDX 3D · references/benchmark-guide.md", text: oldxBenchmark },
            { name: "OLDX 3D · references/prompt-rules.md", text: oldxPromptRules },
            { name: "OLDX 3D · references/aesthetic-playbook.md", text: oldxAesthetic },
            { name: "OLDX 3D · references/examples.md", text: oldxExamples },
            { name: "OLDX 3D · references/runninghub-notes.md", text: oldxRunninghubNotes },
            { name: "OLDX 3D · references/templates/character-design.md", text: oldxCharacter },
            { name: "OLDX 3D · references/templates/scene-design.md", text: oldxScene },
            { name: "OLDX 3D · references/templates/prop-design.md", text: oldxProp },
        ],
    ),
];

export function ensureOldx3dStoryboardSkillsInstalled() {
    const store = useChatSkillPacksStore.getState();
    const stale = OLDX3D_STORYBOARD_SKILL_PACKS.filter((pack) => {
        const current = store.getPack(pack.id);
        return !current || current.version !== pack.version || current.systemHint !== pack.systemHint;
    });
    for (const pack of stale) store.upsert(pack);
    return stale.map((pack) => pack.id);
}

export function missingOldx3dStoryboardSkills(ids: readonly string[]) {
    const store = useChatSkillPacksStore.getState();
    return ids.filter((id) => !store.getPack(id));
}

export function installOldx3dStoryboardSkillsWhenReady() {
    const persistApi = useChatSkillPacksStore.persist;
    if (persistApi.hasHydrated()) {
        ensureOldx3dStoryboardSkillsInstalled();
        return;
    }
    persistApi.onFinishHydration(() => {
        ensureOldx3dStoryboardSkillsInstalled();
    });
}
