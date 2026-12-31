import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const webDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const skillsDir = join(webDir, "src", "skills");

function walkFiles(dir) {
    const out = [];
    for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) out.push(...walkFiles(path));
        else if (/\.(md|txt)$/i.test(name)) out.push(path);
    }
    return out.sort();
}

function importPath(abs) {
    return `@/${relative(join(webDir, "src"), abs).replaceAll("\\", "/")}`;
}

function varName(index) {
    return `doc${index}`;
}

function writeCaptain() {
    const root = join(skillsDir, "captain-drama");
    const folders = readdirSync(root).filter((name) => statSync(join(root, name)).isDirectory()).sort();
    const imports = [];
    const packs = [];
    let index = 0;
    for (const folder of folders) {
        const files = walkFiles(join(root, folder));
        if (!files.some((file) => file.endsWith("SKILL.md"))) continue;
        const parts = [];
        for (const file of files) {
            const name = varName(index++);
            imports.push(`import ${name} from "${importPath(file)}?raw";`);
            parts.push(`{ name: ${JSON.stringify(relative(join(root, folder), file).replaceAll("\\", "/"))}, text: ${name} }`);
        }
        const id = `captain-${folder}`;
        packs.push(`    bundledDoc(${JSON.stringify(id)}, ${JSON.stringify(folder)}, ${JSON.stringify(`drama-skills · ${folder}`)}, [\n        ${parts.join(",\n        ")},\n    ]),`);
    }
    const source = `/**
 * 出片工作流-船长专用技能。原文来自 drama-skills，id 全部带 captain- 前缀，不和完整版短剧技能混用。
 * 出图出视频仍走画布节点，不运行 Python，不调用外部生成接口。
 */
${imports.join("\n")}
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
    const text = String(raw || "").replace(/^\\uFEFF/, "");
    const match = /^---[ \\t]*\\r?\\n[\\s\\S]*?\\r?\\n---[ \\t]*(?:\\r?\\n|$)/.exec(text);
    return (match ? text.slice(match[0].length) : text).trim();
}

function bundledDoc(id: string, alias: string, description: string, parts: Array<{ name: string; text: string }>): LocalSkillPack {
    const blocks = parts
        .map((part) => {
            const body = skillBody(part.text);
            return body ? \`## \${part.name}\\n\${body}\` : "";
        })
        .filter(Boolean);
    const systemHint = \`\${CANVAS_DELIVERY}\\n\\n\${blocks.join("\\n\\n---\\n\\n")}\`.trim();
    if (!blocks.length || !systemHint) throw new Error(\`船长技能 \${id} 是空的\`);
    if (systemHint.length > CAPTAIN_DOC_HINT_CHARS) throw new Error(\`船长技能 \${id} 超过 \${CAPTAIN_DOC_HINT_CHARS} 字\`);
    return {
        id,
        name: id,
        alias: \`船长 · \${alias}\`,
        description,
        version: CAPTAIN_DRAMA_SKILL_VERSION,
        kind: "doc",
        tools: [],
        systemHint,
    };
}

export const CAPTAIN_DRAMA_SKILL_PACKS: LocalSkillPack[] = [
${packs.join("\n")}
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
`;
    writeFileSync(join(webDir, "src", "lib", "canvas", "captain-drama-skills.ts"), source);
}

writeCaptain();
console.log("wrote captain-drama-skills.ts");
