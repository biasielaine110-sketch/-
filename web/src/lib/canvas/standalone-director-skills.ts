/**
 * 番茄爆款小说、电影级视频导演：只作为画布对话里的独立技能。
 * 不挂到任何出片工作流，也不和志怪 / 船长技能联动。
 */
import fanqieSkill from "@/skills/fanqie-bestseller/SKILL.md?raw";
import cinematicSkill from "@/skills/cinematic-prompt-director/SKILL.md?raw";
import type { LocalSkillPack } from "@/lib/chat-skill-pack";
import { useChatSkillPacksStore } from "@/stores/use-chat-skill-packs-store";

export const STANDALONE_DIRECTOR_SKILL_VERSION = "standalone-1";
export const STANDALONE_DOC_HINT_CHARS = 200_000;

export const STANDALONE_DIRECTOR_SKILL_IDS = ["fanqie-bestseller", "cinematic-director"] as const;

function skillBody(raw: string) {
    const text = String(raw || "").replace(/^\uFEFF/, "");
    const match = /^---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
    return (match ? text.slice(match[0].length) : text).trim();
}

function bundledDoc(id: string, alias: string, description: string, raw: string): LocalSkillPack {
    const systemHint = skillBody(raw);
    if (!systemHint) throw new Error(`独立技能 ${id} 是空的`);
    if (systemHint.length > STANDALONE_DOC_HINT_CHARS) throw new Error(`独立技能 ${id} 超过 ${STANDALONE_DOC_HINT_CHARS} 字`);
    return {
        id,
        name: id,
        alias,
        description,
        version: STANDALONE_DIRECTOR_SKILL_VERSION,
        kind: "doc",
        tools: [],
        systemHint,
    };
}

export const STANDALONE_DIRECTOR_SKILL_PACKS: LocalSkillPack[] = [
    bundledDoc("fanqie-bestseller", "番茄爆款小说", "番茄免费阅读长篇：选品、黄金三章、连载正文与状态账本。不挂出片工作流。", fanqieSkill),
    bundledDoc("cinematic-director", "电影级视频导演", "把粗想法改成角色设定图、关键帧和分镜视频提示词。不挂出片工作流。", cinematicSkill),
];

export function ensureStandaloneDirectorSkillsInstalled() {
    const store = useChatSkillPacksStore.getState();
    const stale = STANDALONE_DIRECTOR_SKILL_PACKS.filter((pack) => {
        const current = store.getPack(pack.id);
        return !current || current.version !== pack.version || current.systemHint !== pack.systemHint;
    });
    for (const pack of stale) store.upsert(pack);
    return stale.map((pack) => pack.id);
}

export function installStandaloneDirectorSkillsWhenReady() {
    const persistApi = useChatSkillPacksStore.persist;
    if (persistApi.hasHydrated()) {
        ensureStandaloneDirectorSkillsInstalled();
        return;
    }
    persistApi.onFinishHydration(() => {
        ensureStandaloneDirectorSkillsInstalled();
    });
}
