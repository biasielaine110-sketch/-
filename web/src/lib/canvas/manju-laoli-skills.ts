/**
 * 漫剧老李 V9.5.25 原文打进画布文档技能。
 * 只挂「出片工作流-漫剧老李」。出图出视频仍走画布节点，不运行 Python，不打开迷你工作台。
 */
import type { LocalSkillPack } from "@/lib/chat-skill-pack";
import { useChatSkillPacksStore } from "@/stores/use-chat-skill-packs-store";

export const MANJU_LAOLI_SKILL_VERSION = "laoli-9.5.25";
export const LAOLI_DOC_HINT_CHARS = 200_000;
const PACK_CHAR_BUDGET = 180_000;

const RAW_MODULES = import.meta.glob("/src/skills/manju-laoli/**/*.md", {
    eager: true,
    query: "?raw",
    import: "default",
}) as Record<string, string>;

const CANVAS_DELIVERY = [
    "本次调用发生在开源画布的「出片工作流-漫剧老李」。",
    "下面是漫剧老李 V9.5.25 的 Markdown 原文，写作方法按原文执行。",
    "交付格式以本次工作流的提示为准：剧本写可拍摄中文分场；资产和分镜只输出工作流要求的 JSON。",
    "节点上已经选好的发行、画幅、动作强度直接使用，不要再停下来发开场锁确认卡。",
    "不要运行 Python、不要打开迷你工作台、不要调用外部生图生视频接口。",
    "真正出图出视频由画布节点完成，模型跟随当前画布偏好。",
    "参考图按画布连线写成 @图片N。",
].join("");

type SkillFile = { name: string; text: string };

function skillBody(raw: string) {
    const text = String(raw || "").replace(/^\uFEFF/, "");
    const match = /^---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
    return (match ? text.slice(match[0].length) : text).trim();
}

function modulePath(key: string) {
    return key.replace(/^\/src\/skills\/manju-laoli\//, "").replace(/\\/g, "/");
}

function filesUnder(prefix: string): SkillFile[] {
    return Object.entries(RAW_MODULES)
        .map(([key, text]) => ({ name: modulePath(key), text }))
        .filter((file) => file.name === prefix || file.name.startsWith(`${prefix}/`))
        .sort((left, right) => {
            if (left.name.endsWith("/SKILL.md") || left.name === `${prefix}/SKILL.md` || left.name === "SKILL.md") return -1;
            if (right.name.endsWith("/SKILL.md") || right.name === `${prefix}/SKILL.md` || right.name === "SKILL.md") return 1;
            return left.name.localeCompare(right.name, "zh");
        });
}

function bundledDoc(id: string, alias: string, description: string, parts: SkillFile[]): LocalSkillPack {
    const blocks = parts
        .map((part) => {
            const body = skillBody(part.text);
            return body ? `## ${part.name}\n${body}` : "";
        })
        .filter(Boolean);
    const systemHint = `${CANVAS_DELIVERY}\n\n${blocks.join("\n\n---\n\n")}`.trim();
    if (!blocks.length || !systemHint) throw new Error(`漫剧老李技能 ${id} 是空的`);
    if (systemHint.length > LAOLI_DOC_HINT_CHARS) throw new Error(`漫剧老李技能 ${id} 超过 ${LAOLI_DOC_HINT_CHARS} 字`);
    return {
        id,
        name: id,
        alias,
        description,
        version: MANJU_LAOLI_SKILL_VERSION,
        kind: "doc",
        tools: [],
        systemHint,
    };
}

function packFiles(baseId: string, alias: string, description: string, files: SkillFile[]): LocalSkillPack[] {
    if (!files.length) throw new Error(`漫剧老李技能 ${baseId} 没有读到 Markdown 原文`);
    const packs: LocalSkillPack[] = [];
    let bucket: SkillFile[] = [];
    let used = CANVAS_DELIVERY.length;
    const flush = () => {
        if (!bucket.length) return;
        const index = packs.length;
        const id = index === 0 ? baseId : `${baseId}-${index + 1}`;
        packs.push(bundledDoc(id, index === 0 ? alias : `${alias} ${index + 1}`, description, bucket));
        bucket = [];
        used = CANVAS_DELIVERY.length;
    };
    for (const file of files) {
        const body = skillBody(file.text);
        const cost = body.length + file.name.length + 8;
        if (bucket.length && used + cost > PACK_CHAR_BUDGET) flush();
        bucket.push(file);
        used += cost;
    }
    flush();
    return packs;
}

const DIRECTOR_FILES = filesUnder("short-drama-director");
const DIRECTOR_SKILL = DIRECTOR_FILES.filter((file) => file.name === "short-drama-director/SKILL.md");
const DIRECTOR_REFS = DIRECTOR_FILES.filter((file) => file.name !== "short-drama-director/SKILL.md");

export const MANJU_LAOLI_SKILL_PACKS: LocalSkillPack[] = [
    ...packFiles("laoli-director", "漫剧老李总控", "漫剧老李 V9.5.25 总控原文。", DIRECTOR_SKILL),
    ...packFiles("laoli-director-ref", "漫剧老李总控规则", "漫剧老李 V9.5.25 总控规则库原文。", DIRECTOR_REFS),
    ...packFiles("laoli-decision", "漫剧老李决策", "漫剧老李 V9.5.25 决策引擎原文。", filesUnder("sd-decision-engine")),
    ...packFiles("laoli-recon", "漫剧老李采风", "漫剧老李 V9.5.25 素材采风原文。", filesUnder("sd-recon-engine")),
    ...packFiles("laoli-script", "漫剧老李剧本", "漫剧老李 V9.5.25 剧本引擎原文。", filesUnder("sd-script-engine")),
    ...packFiles("laoli-asset", "漫剧老李资产", "漫剧老李 V9.5.25 资产引擎原文。", filesUnder("sd-asset-engine")),
    ...packFiles("laoli-storyboard", "漫剧老李分镜", "漫剧老李 V9.5.25 文戏分镜原文。", filesUnder("sd-storyboard-engine")),
    ...packFiles("laoli-combat", "漫剧老李打戏", "漫剧老李 V9.5.25 通用打戏原文。", filesUnder("sd-combat-engine")),
    ...packFiles("laoli-xuanhuan", "漫剧老李玄幻打戏", "漫剧老李 V9.5.25 玄幻仙侠打戏原文。", filesUnder("sd-xuanhuan-engine")),
    ...packFiles("laoli-real", "漫剧老李真人打戏", "漫剧老李 V9.5.25 真人写实打戏原文。", filesUnder("sd-real-engine")),
    ...packFiles("laoli-feed", "漫剧老李投喂", "漫剧老李 V9.5.25 投喂引擎原文。", filesUnder("sd-feed-engine")),
    ...packFiles("laoli-qc", "漫剧老李机检", "漫剧老李 V9.5.25 质检引擎原文。", filesUnder("sd-qc-engine")),
];

function idsForBase(baseId: string) {
    return MANJU_LAOLI_SKILL_PACKS.map((pack) => pack.id).filter((id) => id === baseId || new RegExp(`^${baseId}-\\d+$`).test(id));
}

const LAOLI_DIRECTOR_SKILL_IDS = [...idsForBase("laoli-director"), ...idsForBase("laoli-director-ref")];

export const LAOLI_SCRIPT_SKILL_IDS = [...LAOLI_DIRECTOR_SKILL_IDS, ...idsForBase("laoli-decision"), ...idsForBase("laoli-recon"), ...idsForBase("laoli-script")];
export const LAOLI_ASSET_SKILL_IDS = [...LAOLI_DIRECTOR_SKILL_IDS, ...idsForBase("laoli-asset")];
export const LAOLI_SHOT_SKILL_IDS = [...LAOLI_DIRECTOR_SKILL_IDS, ...idsForBase("laoli-storyboard"), ...idsForBase("laoli-feed"), ...idsForBase("laoli-qc")];
export const LAOLI_COMBAT_SKILL_IDS = [...idsForBase("laoli-combat"), ...idsForBase("laoli-xuanhuan"), ...idsForBase("laoli-real")];

export function laoliNeedsCombat(script: string) {
    return /打斗|打架|交手|搏斗|厮杀|追杀|对打|拳|刀|剑|棍|枪战|武功|招式|法术/.test(script);
}

export function laoliShotSkillIds(script: string) {
    return laoliNeedsCombat(script) ? [...LAOLI_SHOT_SKILL_IDS, ...LAOLI_COMBAT_SKILL_IDS] : [...LAOLI_SHOT_SKILL_IDS];
}

export function ensureManjuLaoliSkillsInstalled() {
    const store = useChatSkillPacksStore.getState();
    const stale = MANJU_LAOLI_SKILL_PACKS.filter((pack) => {
        const current = store.getPack(pack.id);
        return !current || current.version !== pack.version || current.systemHint !== pack.systemHint;
    });
    for (const pack of stale) store.upsert(pack);
    const live = new Set(MANJU_LAOLI_SKILL_PACKS.map((pack) => pack.id));
    for (const pack of store.packs) {
        if (pack.id.startsWith("laoli-") && !live.has(pack.id)) store.uninstall(pack.id);
    }
    return stale.map((pack) => pack.id);
}

export function missingManjuLaoliSkills(ids: readonly string[]) {
    const store = useChatSkillPacksStore.getState();
    return ids.filter((id) => !store.getPack(id));
}

export function installManjuLaoliSkillsWhenReady() {
    const persistApi = useChatSkillPacksStore.persist;
    if (persistApi.hasHydrated()) {
        ensureManjuLaoliSkillsInstalled();
        return;
    }
    persistApi.onFinishHydration(() => {
        ensureManjuLaoliSkillsInstalled();
    });
}
