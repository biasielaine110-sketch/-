/**
 * 出片工作流-志怪专用技能。原文打进前端包，不挂到其他出片工作流。
 * 出图出视频仍走画布节点，不调用外部接口。
 */
import skillMarkdown from "@/skills/zhiguai-drama-studio/SKILL.md?raw";
import styleBible from "@/skills/zhiguai-drama-studio/references/style-bible.md?raw";
import assetPrompts from "@/skills/zhiguai-drama-studio/references/asset-prompts.md?raw";
import videoStoryboard from "@/skills/zhiguai-drama-studio/references/video-storyboard.md?raw";
import genericTemplates from "@/skills/zhiguai-drama-studio/references/generic-templates.md?raw";
import examplesMarkdown from "@/skills/zhiguai-drama-studio/references/examples.md?raw";
import type { LocalSkillPack } from "@/lib/chat-skill-pack";
import { useChatSkillPacksStore } from "@/stores/use-chat-skill-packs-store";

export const ZHIGUAI_DRAMA_SKILL_VERSION = "zhiguai-4.0";
export const ZHIGUAI_DOC_HINT_CHARS = 200_000;

export const ZHIGUAI_SCRIPT_SKILL_IDS = ["zhiguai-drama-studio"] as const;
export const ZHIGUAI_ASSET_SKILL_IDS = ["zhiguai-drama-studio", "zhiguai-style-bible", "zhiguai-asset-prompts", "zhiguai-generic"] as const;
export const ZHIGUAI_SHOT_SKILL_IDS = ["zhiguai-drama-studio", "zhiguai-style-bible", "zhiguai-video-storyboard", "zhiguai-examples"] as const;
export const ZHIGUAI_REVIEW_SKILL_IDS = ["zhiguai-drama-studio", "zhiguai-video-storyboard"] as const;

const CANVAS_DELIVERY = [
    "本次调用发生在开源画布的「出片工作流-志怪」。",
    "下面是志怪短剧制片厂原文。节点上已经选好的画幅直接使用，不要再停下来发六项确认卡。",
    "交付格式以本次工作流的提示为准：剧本写可拍摄中文分场；资产和分镜只输出工作流要求的 JSON。",
    "只产出文本，不生图、不生视频、不调用即梦 / Midjourney / Seedance 接口。",
    "真正出图出视频由画布节点完成，模型跟随当前画布偏好。",
    "参考图按画布连线写成 @图片N。",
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
    if (!blocks.length || !systemHint) throw new Error(`志怪技能 ${id} 是空的`);
    if (systemHint.length > ZHIGUAI_DOC_HINT_CHARS) throw new Error(`志怪技能 ${id} 超过 ${ZHIGUAI_DOC_HINT_CHARS} 字`);
    return {
        id,
        name: id,
        alias,
        description,
        version: ZHIGUAI_DRAMA_SKILL_VERSION,
        kind: "doc",
        tools: [],
        systemHint,
    };
}

export const ZHIGUAI_DRAMA_SKILL_PACKS: LocalSkillPack[] = [
    bundledDoc("zhiguai-drama-studio", "志怪制片厂", "志怪短剧七阶段制片：内核、资产、分镜与视频提示词。", [{ name: "SKILL.md", text: skillMarkdown }]),
    bundledDoc("zhiguai-style-bible", "志怪风格圣经", "志怪风格定调、角色骨相、色板与听觉分层。", [{ name: "style-bible.md", text: styleBible }]),
    bundledDoc("zhiguai-asset-prompts", "志怪资产提示词", "角色双图、场景空镜、道具与首帧提示词。", [{ name: "asset-prompts.md", text: assetPrompts }]),
    bundledDoc("zhiguai-video-storyboard", "志怪分镜视频词", "四列分镜、JAC 视频提示词与声音复刻。", [{ name: "video-storyboard.md", text: videoStoryboard }]),
    bundledDoc("zhiguai-generic", "志怪通用模板", "不走 3D 怪诞时的通用胶片短剧模板。", [{ name: "generic-templates.md", text: genericTemplates }]),
    bundledDoc("zhiguai-examples", "志怪出稿示例", "志怪资产与分镜的出稿颗粒度示例。", [{ name: "examples.md", text: examplesMarkdown }]),
];

export function ensureZhiguaiDramaSkillsInstalled() {
    const store = useChatSkillPacksStore.getState();
    const stale = ZHIGUAI_DRAMA_SKILL_PACKS.filter((pack) => {
        const current = store.getPack(pack.id);
        return !current || current.version !== pack.version || current.systemHint !== pack.systemHint;
    });
    for (const pack of stale) store.upsert(pack);
    return stale.map((pack) => pack.id);
}

export function missingZhiguaiDramaSkills(ids: readonly string[]) {
    const store = useChatSkillPacksStore.getState();
    return ids.filter((id) => !store.getPack(id));
}

export function installZhiguaiDramaSkillsWhenReady() {
    const persistApi = useChatSkillPacksStore.persist;
    if (persistApi.hasHydrated()) {
        ensureZhiguaiDramaSkillsInstalled();
        return;
    }
    persistApi.onFinishHydration(() => {
        ensureZhiguaiDramaSkillsInstalled();
    });
}
