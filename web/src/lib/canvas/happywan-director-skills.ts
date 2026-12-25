/**
 * HappyWan Director 打进前端包。启动后写入画布技能库，AI 对话的 Skills 列表直接能看到。
 * 出片工作流仍只调用原来的剧本 / 分镜技能 id，这里不改那份名单。
 */
import blockingMarkdown from "@/skills/happywan-director/references/blocking-and-spatial.md?raw";
import cameraMarkdown from "@/skills/happywan-director/references/camera-and-blocking.md?raw";
import combatCoreMarkdown from "@/skills/happywan-director/references/combat-core-and-physics.md?raw";
import combatMovesMarkdown from "@/skills/happywan-director/references/combat-moves-library.md?raw";
import combatScenesMarkdown from "@/skills/happywan-director/references/combat-scenes-and-multi.md?raw";
import directorDecisionMarkdown from "@/skills/happywan-director/references/director-decision.md?raw";
import nativeSpecMarkdown from "@/skills/happywan-director/references/happywan-native-spec.md?raw";
import pacingMarkdown from "@/skills/happywan-director/references/pacing-dialogue-sound.md?raw";
import skillMarkdown from "@/skills/happywan-director/SKILL.md?raw";
import { parseSkillMarkdown, type LocalSkillPack } from "@/lib/chat-skill-pack";
import { useChatSkillPacksStore } from "@/stores/use-chat-skill-packs-store";

export const HAPPYWAN_DIRECTOR_SKILL_VERSION = "happywan-3.6";

export const HAPPYWAN_DIRECTOR_SKILL_IDS = [
    "happywan-director",
    "happywan-director-decision",
    "happywan-blocking-spatial",
    "happywan-camera-blocking",
    "happywan-pacing-sound",
    "happywan-native-spec",
    "happywan-combat-core",
    "happywan-combat-moves",
    "happywan-combat-scenes",
] as const;

function bundledDoc(id: string, alias: string, description: string, raw: string): LocalSkillPack {
    const parsed = parseSkillMarkdown(raw, `${id}.md`);
    const systemHint = String(parsed.systemHint || "").trim();
    if (!systemHint) throw new Error(`HappyWan skill ${id} is empty`);
    if (systemHint.includes("内容超长已截断")) throw new Error(`HappyWan skill ${id} exceeds the canvas doc limit`);
    return {
        id,
        name: id,
        alias,
        description,
        version: HAPPYWAN_DIRECTOR_SKILL_VERSION,
        kind: "doc",
        tools: [],
        systemHint,
    };
}

export const HAPPYWAN_DIRECTOR_SKILL_PACKS: LocalSkillPack[] = [
    bundledDoc(
        "happywan-director",
        "HappyWan 分镜导演",
        "HappyWan 纯分镜与视频提示词导演。支持 9:16 与 16:9，单段 2–45 秒。",
        skillMarkdown,
    ),
    bundledDoc(
        "happywan-director-decision",
        "HappyWan 表演转译",
        "HappyWan 表演引擎与 AI 可视语言转译。",
        directorDecisionMarkdown,
    ),
    bundledDoc(
        "happywan-blocking-spatial",
        "HappyWan 站位防穿帮",
        "HappyWan Blocking First 空间调度与防穿帮。",
        blockingMarkdown,
    ),
    bundledDoc(
        "happywan-camera-blocking",
        "HappyWan 景别运镜",
        "HappyWan 景别、构图、运镜与光源锁。",
        cameraMarkdown,
    ),
    bundledDoc(
        "happywan-pacing-sound",
        "HappyWan 节奏声音",
        "HappyWan 节奏、对白与声音透视。",
        pacingMarkdown,
    ),
    bundledDoc(
        "happywan-native-spec",
        "HappyWan 原生规格",
        "HappyWan 原生规格、引用与台词音效符号。",
        nativeSpecMarkdown,
    ),
    bundledDoc(
        "happywan-combat-core",
        "HappyWan 打斗核心",
        "HappyWan 打斗核心、1x 常速与受击反应。",
        combatCoreMarkdown,
    ),
    bundledDoc(
        "happywan-combat-moves",
        "HappyWan 招式库",
        "HappyWan 招式库 R1/R2/R3。",
        combatMovesMarkdown,
    ),
    bundledDoc(
        "happywan-combat-scenes",
        "HappyWan 打戏调度",
        "HappyWan 打戏场景与多人调度。",
        combatScenesMarkdown,
    ),
];

export function ensureHappyWanDirectorSkillsInstalled() {
    const store = useChatSkillPacksStore.getState();
    const stale = HAPPYWAN_DIRECTOR_SKILL_PACKS.filter((pack) => {
        const current = store.getPack(pack.id);
        return !current || current.version !== pack.version || current.systemHint !== pack.systemHint;
    });
    for (const pack of stale) store.upsert(pack);
    return stale.map((pack) => pack.id);
}

export function installHappyWanDirectorSkillsWhenReady() {
    const persistApi = useChatSkillPacksStore.persist;
    if (persistApi.hasHydrated()) {
        ensureHappyWanDirectorSkillsInstalled();
        return;
    }
    persistApi.onFinishHydration(() => {
        ensureHappyWanDirectorSkillsInstalled();
    });
}
