/**
 * 外部导入的文档技能（suiyun-storyboard / oldx-3d）：随前端打包，启动时自动装进
 * useChatSkillPacksStore，用户在画布 AI 对话的技能列表里勾选即可用。
 * 与 standalone-director-skills.ts / zhiguai-drama-skills.ts 同口径：纯提示词方法论，
 * 只产出文本，不执行 Python 脚本、不调用外部接口；出图出视频由画布节点完成。
 */
import suiyunSkill from "@/skills/suiyun-storyboard/SKILL.md?raw";
import suiyunConstraints from "@/skills/suiyun-storyboard/references/constraints.md?raw";
import suiyunDashboard from "@/skills/suiyun-storyboard/references/dashboard.md?raw";
import suiyunExamples from "@/skills/suiyun-storyboard/references/examples.md?raw";
import suiyunNarrative from "@/skills/suiyun-storyboard/references/narrative.md?raw";
import oldxSkill from "@/skills/oldx-3d/SKILL.md?raw";
import oldxAesthetic from "@/skills/oldx-3d/references/aesthetic-playbook.md?raw";
import oldxBenchmark from "@/skills/oldx-3d/references/benchmark-guide.md?raw";
import oldxExamples from "@/skills/oldx-3d/references/examples.md?raw";
import oldxPromptRules from "@/skills/oldx-3d/references/prompt-rules.md?raw";
import oldxRunninghubNotes from "@/skills/oldx-3d/references/runninghub-notes.md?raw";
import oldxCharacter from "@/skills/oldx-3d/references/templates/character-design.md?raw";
import oldxProp from "@/skills/oldx-3d/references/templates/prop-design.md?raw";
import oldxScene from "@/skills/oldx-3d/references/templates/scene-design.md?raw";
import type { LocalSkillPack } from "@/lib/chat-skill-pack";
import { useChatSkillPacksStore } from "@/stores/use-chat-skill-packs-store";

export const EXTERNAL_DOC_SKILL_VERSION = "bundle-1";
export const EXTERNAL_DOC_HINT_CHARS = 200_000;

export const EXTERNAL_DOC_SKILL_IDS = ["suiyun-storyboard", "oldx-3d"] as const;

/** 画布内只产出文本；脚本/接口步骤不执行，由画布节点承接。 */
const CANVAS_DELIVERY_SUIYUN = [
    "本次调用发生在开源画布的 AI 对话中。",
    "按碎云的分镜规范直接输出连续编号的文字分镜脚本，不输出导演备注或 AI 提示词之外的附加字段。",
    "只产出文本，不生图、不生视频、不调用任何外部接口。",
].join("");

const CANVAS_DELIVERY_OLDX = [
    "本次调用发生在开源画布的 AI 对话中。",
    "按 OLDX 3D 的七层高密中文 TAG 方法论产出提示词（看图反推 / 简词扩写 / 角色四视图 / 大场景 / 道具单品）。",
    "只产出提示词文本，不执行 Python 脚本、不运行 check_setup.py / run_3d.py、不调用 RunningHub 接口、不需要 API Key。",
    "真正出图由画布生图节点完成，画幅跟随节点上已选设置；参考图按画布连线写成 @图片N。",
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
    delivery: string,
    parts: Array<{ name: string; text: string }>,
): LocalSkillPack {
    const blocks = parts
        .map((part) => {
            const body = skillBody(part.text);
            return body ? `## ${part.name}\n${body}` : "";
        })
        .filter(Boolean);
    const systemHint = `${delivery}\n\n${blocks.join("\n\n---\n\n")}`.trim();
    if (!blocks.length || !systemHint) throw new Error(`外部文档技能 ${id} 是空的`);
    if (systemHint.length > EXTERNAL_DOC_HINT_CHARS) throw new Error(`外部文档技能 ${id} 超过 ${EXTERNAL_DOC_HINT_CHARS} 字`);
    return {
        id,
        name: id,
        alias,
        description,
        version: EXTERNAL_DOC_SKILL_VERSION,
        kind: "doc",
        tools: [],
        systemHint,
    };
}

export const EXTERNAL_DOC_SKILL_PACKS: LocalSkillPack[] = [
    bundledDoc(
        "suiyun-storyboard",
        "碎云的分镜",
        "电影分镜导演 v7.0（短剧视感增强）：把小说/剧本原文转成连续编号的干净文字分镜脚本，含景别焦段机位运镜、光影色调、台词音效。",
        CANVAS_DELIVERY_SUIYUN,
        [
            { name: "SKILL.md", text: suiyunSkill },
            { name: "references/constraints.md", text: suiyunConstraints },
            { name: "references/narrative.md", text: suiyunNarrative },
            { name: "references/dashboard.md", text: suiyunDashboard },
            { name: "references/examples.md", text: suiyunExamples },
        ],
    ),
    bundledDoc(
        "oldx-3d",
        "OLDX 3D",
        "16MP 极繁 3D CG 提示词方法论：看图反推、简词美学扩写、角色四视图、大场景与道具单品，产出七层高密中文 TAG 提示词交由画布节点出图。",
        CANVAS_DELIVERY_OLDX,
        [
            { name: "SKILL.md", text: oldxSkill },
            { name: "references/benchmark-guide.md", text: oldxBenchmark },
            { name: "references/prompt-rules.md", text: oldxPromptRules },
            { name: "references/aesthetic-playbook.md", text: oldxAesthetic },
            { name: "references/examples.md", text: oldxExamples },
            { name: "references/runninghub-notes.md", text: oldxRunninghubNotes },
            { name: "references/templates/character-design.md", text: oldxCharacter },
            { name: "references/templates/scene-design.md", text: oldxScene },
            { name: "references/templates/prop-design.md", text: oldxProp },
        ],
    ),
];

export function ensureExternalDocSkillsInstalled() {
    const store = useChatSkillPacksStore.getState();
    const stale = EXTERNAL_DOC_SKILL_PACKS.filter((pack) => {
        const current = store.getPack(pack.id);
        return !current || current.version !== pack.version || current.systemHint !== pack.systemHint;
    });
    for (const pack of stale) store.upsert(pack);
    return stale.map((pack) => pack.id);
}

export function installExternalDocSkillsWhenReady() {
    const persistApi = useChatSkillPacksStore.persist;
    if (persistApi.hasHydrated()) {
        ensureExternalDocSkillsInstalled();
        return;
    }
    persistApi.onFinishHydration(() => {
        ensureExternalDocSkillsInstalled();
    });
}
