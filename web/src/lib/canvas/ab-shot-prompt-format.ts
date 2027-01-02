/**
 * AB 镜格式：铺视频链路时把分镜 + 参考图直接排成 Seedance / H3 六段式
 *（subject_definitions / summary / retention_analysis / detailed_description /
 * overall_soundscape / non_diegetic_music），中间夹【禁止项】【强制声明】。
 *
 * 与「转格式04提示词」同口径：确定性直出，不调模型。
 * `<Picture N>` 编号必须与连线顺序 / chip 标签「图片N」一致。
 * 转成 AB 镜后：正文若仍写「女主 / 男主」等非资产名，先改成 subject_definitions 里的资产名，
 * 再锁成 `资产名（@图片N）`；不改六段式怎么拼，只做事后改名 + 锁定。
 */

import {
    formatScriptAssetDisplayName,
    scriptAssetIdentityKey,
    splitScriptAssetVariant,
    collapseImmediateRepeatedPhrases,
    collapseStandingFragmentRepeats,
    storyScriptCellText,
    stripDirectorBlockingCompositionLines,
    withScriptVariantNamesInVideoPrompt,
    type ScriptAssetRole,
    type StoryScriptRow,
} from "@/constant/story-script";
import { splitChanganAssetLockBlock } from "@/lib/canvas/changan-prompt-format";
import { labelResourceNodeIds } from "@/lib/canvas/canvas-resource-references";
import { collapseRepeatedScriptAssetVariantSuffix, inferScriptCharacterLeadKind } from "@/lib/canvas/script-asset-batch";
import { withScriptCharacterAssetLocks } from "@/lib/canvas/script-asset-binding";
import { stripScriptVoiceFileExtension } from "@/lib/canvas/script-voice-align";
import { parsePictureReferenceIndex } from "@/lib/image-reference-prompt";
import type { CanvasNodeData } from "@/types/canvas";

export type AbShotPipelineShot = {
    shotNo?: number;
    videoPrompt?: unknown;
    blocking?: unknown;
    row?: StoryScriptRow;
    startSeconds?: number;
    durationSeconds?: number;
};

export type AbShotAssetNameOf = (assetNodeId: string) => string | undefined;
export type AbShotAssetRoleOf = (assetNodeId: string) => ScriptAssetRole | null;
/** 角色音色描述查表（`张曼` → 「性别女，年龄四十上下，音色温和…」），与其余渲染器共用一份。 */
export type AbShotVoiceOf = (name: string) => string | undefined;

type AbShotSubjectLine = {
    pictureIndex: number;
    name: string;
    /** 图片节点标题：反推挂载时用来猜男主/女主倾向（资产名本身可能是「林晚」）。 */
    title: string;
    role: ScriptAssetRole | null;
    description: string;
    kind: "character" | "scene" | "other";
};

type AbShotAudioLine = {
    audioIndex: number;
    name: string;
    description: string;
};

/** AB 镜时间码：`0.00` / `05.00` / `11.00`（两位小数；个位秒补 0，与用户模版同口径）。 */
export function formatAbShotClock(totalSeconds: number): string {
    const safe = Math.max(0, Number(totalSeconds) || 0);
    const fixed = safe.toFixed(2);
    const dot = fixed.indexOf(".");
    const intPart = fixed.slice(0, dot);
    const frac = fixed.slice(dot + 1);
    if (intPart === "0") return `0.${frac}`;
    return `${intPart.padStart(2, "0")}.${frac}`;
}

/**
 * 脚本生成器勾选「AB镜格式」时：铺链路直接按六段式拼视频提示词。
 *
 * `orderedAssetNodeIds` 必须是写连线的顺序（= chip / `<Picture N>` 编号来源）。
 */
export function buildAbShotPipelineVideoPrompt(
    shots: AbShotPipelineShot[],
    orderedAssetNodeIds: ReadonlyArray<string | undefined | null>,
    allNodes: CanvasNodeData[],
    assetNameOf: AbShotAssetNameOf,
    assetRoleOf: AbShotAssetRoleOf,
    options?: { omitBlockingComposition?: boolean; voiceOf?: AbShotVoiceOf },
): string {
    const omitBlockingComposition = Boolean(options?.omitBlockingComposition);
    const kept = shots
        .map((shot, index) => {
            const durationSeconds = Math.max(1, Math.round(Number(shot.durationSeconds ?? shot.row?.duration) || 0) || 1);
            const startSeconds = Math.max(0, Math.round(Number(shot.startSeconds) || 0));
            return {
                no: shot.shotNo || index + 1,
                startSeconds,
                durationSeconds,
                endSeconds: startSeconds + durationSeconds,
                row: shot.row,
                blocking: storyScriptCellText(shot.blocking),
                videoPrompt: storyScriptCellText(shot.videoPrompt),
            };
        })
        .filter((item) => Boolean(item.videoPrompt || item.row));
    if (!kept.length) return "";

    const subjects = collectAbShotSubjects(orderedAssetNodeIds, allNodes, assetNameOf, assetRoleOf);
    const characterCount = subjects.filter((item) => item.kind === "character").length;
    /**
     * 音频锁定（用户 2026-12-06）：AB 镜以前只认 `<Picture N>`，连到脚本节点的音频被整个丢掉 ——
     * 铺出来的视频节点虽然挂着音轨，提示词里一句都没锁（模型只能瞎猜谁的声音、念哪句）。
     * 现在把音频也按连线顺序编号（`参考音频 N`，与输入框 chip 标签原文一致），
     * 在 subject_definitions 里声明成 `<Audio N>`（H3 / Seedance 认这个写法）。
     */
    const audios = collectAbShotAudios(orderedAssetNodeIds, allNodes, assetNameOf, options?.voiceOf);

    const subjectBlock = [buildAbShotSubjectDefinitions(subjects), buildAbShotAudioLock(audios)].filter(Boolean).join("\n");
    /**
     * 正文锁定（用户 2026-12-18）：六段式正文常仍写「女主 / 男主 / 主场景」，
     * 而 subject_definitions 已是资产名 —— 先改成资产名，再标 `（@图片N）`。
     * 生成骨架（summary / retention / detailed 怎么拼）不动，只做事后改名 + 锁定。
     */
    const inlineLocks = buildAbShotInlineAssetLocks(subjects, subjectBlock);
    /**
     * 六段式所有正文段共用同一收口：先改名 → 折叠短语级重复退化 → 再内联锁图。
     * 🔴 2026-12-30：以前只给 detailed 一段套 collapseImmediateRepeatedPhrases，
     * opening / summary / retention_analysis / overall_soundscape 直接把带 LLM 重复退化的
     * 源文本搬进去 → 「每个段落都会随机出现重复的文字」。
     * 折叠必须放在 withScriptCharacterAssetLocks **之前**：锁图会在名字后插 `（@图片N）`，
     * 把「林晚林晚林晚」这类连续重复单元打断成「林晚（@图片1）林晚林晚」，反而收不掉。
     * 与 728a9e6 铺视频末端同一套共享去重，幂等、不误伤合法叠词 / 合规短句。
     */
    const lockProse = (text: string) =>
        mapAbShotOutsideSpokenDialogue(text, (chunk) =>
            withScriptCharacterAssetLocks(
                collapseStandingFragmentRepeats(
                    collapseImmediateRepeatedPhrases(rewriteAbShotProseToAssetNames(chunk, subjects)),
                ),
                inlineLocks,
            ),
        );

    const opening = splitAbShotOpeningLines(lockProse(buildAbShotOpeningStatic(kept[0], characterCount)));
    const summary = lockProse(buildAbShotSummary(kept));
    const retention = lockProse(buildAbShotRetentionAnalysis(kept));
    const detailed = splitAbShotDetailedLines(lockProse(buildAbShotDetailedDescription(kept, { omitBlockingComposition })));
    const bans = buildAbShotCompliance(characterCount, audios.length);
    const soundscape = lockProse(buildAbShotSoundscape(kept));

    return [
        "subject_definitions:",
        subjectBlock,
        opening,
        "",
        "summary:",
        summary,
        "",
        "retention_analysis:",
        retention,
        "",
        "detailed_description:",
        detailed,
        "",
        bans,
        "",
        "overall_soundscape:",
        soundscape,
        "",
        "non_diegetic_music:",
        "无。全片无任何配乐。",
    ]
        .join("\n")
        .replace(/\n{3,}/g, "\n\n")
        .trim();
}

/**
 * AB 镜正文内联锁定表：`资产名 → 图片N`，与 `<Picture N>` 编号一致。
 *
 * - 站位图（`blocking`）不进正文名锁（正文里很少当角色名出现）。
 * - 额外从已生成的 subject 行解析 `（名字）＝<Picture N>`，防止名表与落盘文案不一致。
 */
function buildAbShotInlineAssetLocks(subjects: ReadonlyArray<AbShotSubjectLine>, subjectBlock: string): Map<string, string> {
    const locks = new Map<string, string>();
    const add = (rawName: string, pictureIndex: number) => {
        const name = String(rawName || "").trim();
        if (!name || pictureIndex < 1) return;
        const label = `图片${pictureIndex}`;
        if (!locks.has(name)) locks.set(name, label);
    };
    for (const item of subjects) {
        if (item.role === "blocking") continue;
        add(item.name, item.pictureIndex);
    }
    for (const match of String(subjectBlock || "").matchAll(/（([^）]+)）\s*＝\s*<\s*Picture\s*(\d+)\s*>/gi)) {
        add(match[1], Number(match[2]));
    }
    return locks;
}

/** 反推剧本常用的角色 / 场景兜底称呼 → 要换成 subject_definitions 里的资产名。 */
const AB_SHOT_FEMALE_ALIASES = ["女主人公", "女主角", "女一号", "女主", "女一"];
const AB_SHOT_MALE_ALIASES = ["男主人公", "男主角", "男一号", "男主", "男一"];
const AB_SHOT_SCENE_ALIASES = ["主场景"];
const AB_SHOT_PROP_ALIASES = ["主道具", "主要道具"];
const AB_SHOT_PLACEHOLDER_FROM = new Set([
    ...AB_SHOT_FEMALE_ALIASES,
    ...AB_SHOT_MALE_ALIASES,
    ...AB_SHOT_SCENE_ALIASES,
    ...AB_SHOT_PROP_ALIASES,
]);

/**
 * 把正文里的「女主 / 男主 / 主场景」等称呼改成资产名，并把裸名补成带造型的全名。
 * 不改句式，只替换名字；已经是资产名的不动。
 */
function rewriteAbShotProseToAssetNames(text: string, subjects: ReadonlyArray<AbShotSubjectLine>): string {
    const body = String(text || "");
    if (!body || !subjects.length) return body;
    const renamed = replaceAbShotNameAliases(body, buildAbShotRoleAliasPairs(subjects));
    return withScriptVariantNamesInVideoPrompt(
        renamed,
        subjects.filter((item) => item.role !== "blocking").map((item) => item.name),
    );
}

function abShotSubjectLeadKind(item: AbShotSubjectLine): "male" | "female" | null {
    return inferScriptCharacterLeadKind(item.name) || inferScriptCharacterLeadKind(item.title) || inferScriptCharacterLeadKind(item.description);
}

/** `女主 → 林晚` 这类替换对；长称呼优先。 */
function buildAbShotRoleAliasPairs(subjects: ReadonlyArray<AbShotSubjectLine>): Array<{ from: string; to: string }> {
    const pairs: Array<{ from: string; to: string }> = [];
    const add = (from: string, to: string) => {
        const src = String(from || "").trim();
        const dst = String(to || "").trim();
        if (!src || !dst || src === dst) return;
        pairs.push({ from: src, to: dst });
    };
    const chars = subjects.filter((item) => item.kind === "character" || item.role === "character").filter((item) => item.name);
    const scenes = subjects.filter((item) => item.kind === "scene" || item.role === "scene").filter((item) => item.name);
    const props = subjects.filter((item) => item.role === "prop").filter((item) => item.name);

    const females = chars.filter((item) => abShotSubjectLeadKind(item) === "female");
    const males = chars.filter((item) => abShotSubjectLeadKind(item) === "male");
    const unknown = chars.filter((item) => !abShotSubjectLeadKind(item));

    let femaleName =
        females.length === 1
            ? females[0].name
            : females.length === 0 && chars.length === 1
              ? chars[0].name
              : females.length === 0 && unknown.length === 1 && males.length === 0
                ? unknown[0].name
                : "";
    let maleName =
        males.length === 1
            ? males[0].name
            : males.length === 0 && chars.length === 1
              ? chars[0].name
              : males.length === 0 && unknown.length === 1 && females.length === 0
                ? unknown[0].name
                : "";
    // 两个未标性别的角色：按 Picture 序号兜底（反推稿常见「女主 / 男主」对戏）。
    if (!femaleName && !maleName && unknown.length === 2 && chars.length === 2) {
        const ordered = [...unknown].sort((a, b) => a.pictureIndex - b.pictureIndex);
        femaleName = ordered[0].name;
        maleName = ordered[1].name;
    } else if (!femaleName && males.length === 1 && unknown.length === 1) {
        femaleName = unknown[0].name;
    } else if (!maleName && females.length === 1 && unknown.length === 1) {
        maleName = unknown[0].name;
    }

    if (femaleName) {
        for (const alias of AB_SHOT_FEMALE_ALIASES) add(alias, formatScriptAssetDisplayName(femaleName) || femaleName);
    }
    if (maleName) {
        for (const alias of AB_SHOT_MALE_ALIASES) add(alias, formatScriptAssetDisplayName(maleName) || maleName);
    }
    if (scenes.length === 1) {
        for (const alias of AB_SHOT_SCENE_ALIASES) add(alias, formatScriptAssetDisplayName(scenes[0].name) || scenes[0].name);
    }
    if (props.length === 1) {
        for (const alias of AB_SHOT_PROP_ALIASES) add(alias, formatScriptAssetDisplayName(props[0].name) || props[0].name);
    }

    // 长词优先，避免「女主」先吃掉「女主角」。
    return pairs.sort((a, b) => Array.from(b.from).length - Array.from(a.from).length);
}

/**
 * 按别名表整词替换（CJK 无词界，用扫描）。
 *
 * 🔴 2026-12-18：`to` 若以 `from` 开头（`女主` → `女主（便服）` / `女主 (便服)`），
 * 正文里已经是全名或名字后已有括号/空格+括号时必须跳过 —— 否则每次铺链路都会再叠一层
 * `（便服）（便服）…`（用户截图：subject_definitions / 角色列炸成无数造型后缀）。
 */
function replaceAbShotNameAliases(text: string, pairs: ReadonlyArray<{ from: string; to: string }>): string {
    const body = String(text || "");
    if (!body || !pairs.length) return body;
    const ordered = [...pairs]
        .filter((pair) => pair.from && pair.to && pair.from !== pair.to)
        .sort((a, b) => Array.from(b.from).length - Array.from(a.from).length);
    let out = "";
    let index = 0;
    while (index < body.length) {
        const hit = ordered.find((pair) => body.startsWith(pair.from, index));
        if (!hit) {
            out += body.charAt(index);
            index += 1;
            continue;
        }
        const afterText = body.slice(index + hit.from.length);
        // 已经是目标全名（含 `女主` → `女主 (便服)` 这种空格写法）。
        if (hit.to.startsWith(hit.from) && afterText.startsWith(hit.to.slice(hit.from.length))) {
            out += hit.from;
            index += hit.from.length;
            continue;
        }
        // 正文已写完整目标。
        if (body.startsWith(hit.to, index)) {
            out += hit.to;
            index += hit.to.length;
            continue;
        }
        const next = afterText.charAt(0);
        const parenAfter = afterText.match(/^(?:\s*)([（(]([^（()）\n\r]{1,4})[）)])/);
        // 名字后已是括号：普通情况不动；占位名 `女主（便服）` → 资产全名见下。
        if (next === "（" || next === "(" || (/\s/.test(next) && /^\s+[（(]/.test(afterText))) {
            if (parenAfter && AB_SHOT_PLACEHOLDER_FROM.has(hit.from)) {
                const cellVariant = parenAfter[2];
                const toVariant = splitScriptAssetVariant(hit.to);
                if (toVariant.explicit && toVariant.variant === cellVariant) {
                    out += hit.to;
                    index += hit.from.length + parenAfter[0].length;
                    continue;
                }
                if (!toVariant.explicit) {
                    out += `${hit.to}（${cellVariant}）`;
                    index += hit.from.length + parenAfter[0].length;
                    continue;
                }
                out += toVariant.base || hit.to;
                index += hit.from.length;
                continue;
            }
            out += hit.from;
            index += hit.from.length;
            continue;
        }
        out += hit.to;
        index += hit.from.length;
    }
    return out;
}

function collectAbShotSubjects(
    orderedAssetNodeIds: ReadonlyArray<string | undefined | null>,
    allNodes: CanvasNodeData[],
    assetNameOf: AbShotAssetNameOf,
    assetRoleOf: AbShotAssetRoleOf,
): AbShotSubjectLine[] {
    const seen = new Set<string>();
    const uniqueIds = orderedAssetNodeIds.filter((id): id is string => {
        if (typeof id !== "string" || !id || seen.has(id)) return false;
        seen.add(id);
        return true;
    });
    const refs = labelResourceNodeIds(uniqueIds, allNodes).filter((reference) => reference.kind === "image");
    const nodeById = new Map(allNodes.map((node) => [node.id, node]));
    const out: AbShotSubjectLine[] = [];
    /**
     * 同名资产只留一个 `<Subject>`（用户 2026-12-31 报障：画布上重复导入 / 重复生成的两张同名图
     * 都被连进来 → `subject_definitions` 出现 `<Subject 3>（老李）` + `<Subject 4>（老李）` 重复人名，
     * 第二个还锁到错图）。按身份键去重、取最先连进来的那张 `<Picture N>`；
     * 不同造型（叶辰@便服 / 叶辰@校服）身份键不同，照常各占一行。
     */
    const seenNames = new Set<string>();
    for (const reference of refs) {
        const pictureIndex = parsePictureReferenceIndex(reference.label);
        if (pictureIndex == null) continue;
        const node = nodeById.get(reference.nodeId);
        const title = String(node?.title || "").trim();
        const rawName = String(assetNameOf(reference.nodeId) || title || "").trim();
        // 压掉历史叠层 `女主（便服）（便服）…`，并统一成全角括号写法。
        const name = collapseRepeatedScriptAssetVariantSuffix(formatScriptAssetDisplayName(rawName) || rawName);
        if (!name) continue;
        const identity = scriptAssetIdentityKey(name);
        if (identity && seenNames.has(identity)) continue;
        if (identity) seenNames.add(identity);
        const role = assetRoleOf(reference.nodeId);
        const kind: AbShotSubjectLine["kind"] = role === "character" ? "character" : role === "scene" ? "scene" : "other";
        // 资产锁定只写「这是谁的参考图 + 锁什么」，**不二次描述**图上长相 / 穿搭 / 画幅：
        // 那些已经长在 `<Picture N>` 那张参考图里，再抄一遍既啰嗦又容易和参考图打架。
        const description = defaultAbShotAssetDescription(name, kind, role);
        out.push({ pictureIndex, name, title, role, description, kind });
    }
    return out;
}

/**
 * 收集音频参考（`kind === "audio"`）：编号取 chip 标签原文里的数字（`参考音频 3` → 3），
 * 保证提示词里的 `<参考音频 N>` 与输入框里那张 chip 对得上。
 *
 * 名字为空直接跳过 —— 一条没名字的音轨写进提示词只会让模型亂猜。
 */
function collectAbShotAudios(
    orderedAssetNodeIds: ReadonlyArray<string | undefined | null>,
    allNodes: CanvasNodeData[],
    assetNameOf: AbShotAssetNameOf,
    voiceOf?: AbShotVoiceOf,
): AbShotAudioLine[] {
    const seen = new Set<string>();
    const uniqueIds = orderedAssetNodeIds.filter((id): id is string => {
        if (typeof id !== "string" || !id || seen.has(id)) return false;
        seen.add(id);
        return true;
    });
    const refs = labelResourceNodeIds(uniqueIds, allNodes).filter((reference) => reference.kind === "audio");
    const nodeById = new Map(allNodes.map((node) => [node.id, node]));
    const out: AbShotAudioLine[] = [];
    for (const reference of refs) {
        const audioIndex = parseAudioReferenceIndex(reference.label);
        if (audioIndex == null) continue;
        const node = nodeById.get(reference.nodeId);
        const name = String(assetNameOf(reference.nodeId) || node?.title || "").trim();
        if (!name) continue;
        out.push({ audioIndex, name, description: defaultAbShotAudioDescription(name, voiceOf) });
    }
    return out;
}

/** 标签尾部的编号（`参考音频 1` / `Reference audio 2`）。 */
function parseAudioReferenceIndex(label: string): number | null {
    const match = String(label || "").match(/(\d+)\s*$/);
    if (!match) return null;
    const index = Number(match[1]);
    return Number.isFinite(index) && index > 0 ? index : null;
}

/**
 * 音频锁定短句：`张曼的音色参考，锁定音色、语气与语速，口型与台词同步。`
 *
 * 与图片锁定同口径：只说「这段音轨是谁的音色 + 锁什么」，不描述音色本身
 * （音色长在音频里，再抄一遍反而是二次描述）。表里「角色音色描述」格有值时才补 `声音设定：…`。
 *
 * 「台词只念 `<d>` 标记里的原文」不写在这里 —— 那是全片一条的规矩，统一由
 * `buildAbShotCompliance()` 的【强制声明】说一次；每轨都重复一遍会把锁定块撑成流水账。
 */
function defaultAbShotAudioDescription(name: string, voiceOf?: AbShotVoiceOf): string {
    // 音频节点标题就是文件名（`张曼的音色.mp3`）：先剥后缀，否则会拼出「张曼的音色.mp3 的音色参考」。
    const raw = stripScriptVoiceFileExtension(name);
    const base = raw.replace(/(的)?(音色|配音|声音|语音|声线)(参考)?$/u, "").trim() || raw;
    const label = /参考$/.test(raw) ? raw : /音色$/.test(raw) ? `${raw}参考` : `${base}的音色参考`;
    const voice = String(voiceOf?.(raw) || voiceOf?.(base) || "")
        .replace(/[。.；;]+$/, "")
        .trim();
    const voicePart = voice ? `，声音设定：${voice}` : "";
    return `${label}，锁定音色、语气与语速${voicePart}，口型与台词同步。`;
}

/** `<Audio N>（名字）＝<参考音频 N>：…` 一轨一行。 */
function buildAbShotAudioLock(audios: AbShotAudioLine[]): string {
    if (!audios.length) return "";
    return audios
        .map((item) => `<Audio ${item.audioIndex}>（${item.name}）＝<参考音频 ${item.audioIndex}>：${item.description}`)
        .join("\n");
}

function buildAbShotSubjectDefinitions(subjects: AbShotSubjectLine[]): string {
    if (!subjects.length) return "（无参考图资产）";
    let subjectOrdinal = 0;
    let sceneUsed = false;
    const lines: string[] = [];
    for (const item of subjects) {
        const picture = `<Picture ${item.pictureIndex}>`;
        if (item.kind === "character") {
            subjectOrdinal += 1;
            lines.push(`<Subject ${subjectOrdinal}>（${item.name}）＝${picture}：${item.description}`);
            continue;
        }
        if (item.kind === "scene" && !sceneUsed) {
            sceneUsed = true;
            lines.push(`<环境>＝${picture}：${item.description}`);
            continue;
        }
        // 多场景 / 道具 / 站位图：继续占 Subject 序号，避免丢掉 Picture 绑定。
        subjectOrdinal += 1;
        lines.push(`<Subject ${subjectOrdinal}>（${item.name}）＝${picture}：${item.description || defaultAbShotAssetDescription(item.name, item.kind, item.role)}`);
    }
    return lines.join("\n");
}

function buildAbShotOpeningStatic(
    first: { blocking: string; videoPrompt: string; row?: StoryScriptRow },
    characterCount: number,
): string {
    // 🔴 2027-01-02（用户「全都拥挤到一起 + 多余重复段落」）：
    // `first.blocking` 在铺链路里是 `resolveStoryScriptBlockingDetail` 把**同场景前面所有镜**
    // 的 blocking_detail 递归拼起来的整场站位（实测可涨到 4687 字），把整场戏的走位全塞进
    // 「开场静态」一段 → 又挤又重复。开场静态只需要**本段第一镜自身**的开场静态站位：
    // 优先本镜 `blocking_detail`（完整空间底子 + 初始站位），再本镜短 `blocking`；
    // 只有右键转已有视频节点那条没有 `row` 的路径，才回退到切出来的 `first.blocking`。
    const ownDetail = storyScriptCellText(first.row?.blocking_detail).trim();
    const ownShort = storyScriptCellText(first.row?.blocking).trim();
    const opening = ownDetail || ownShort || (first.row ? "" : first.blocking.trim()) || firstLineOf(first.videoPrompt) || "开场人物与场景按参考图就位。";
    const castLine =
        characterCount <= 0
            ? "全片人物以参考图为准。"
            : characterCount === 1
              ? "全片仅此一人，严禁第三人物或重复人物。"
              : `全片仅此${characterCount}人，严禁第三人物或重复人物。`;
    return `开场静态：${trimSentence(opening)}\n${castLine}`;
}

/**
 * 开场静态正文按句拆成可读的多行（标点留句尾，不丢字、不改叙事顺序）。
 * 🔴 必须在 `lockProse` 折叠 / 去重**之后**调用：折叠与长锚点收口都按行处理，
 * 先拆行会把跨句残片切到不同行、漏掉去重；去重完再拆行只为可读性。
 */
function splitAbShotOpeningLines(opening: string): string {
    const marker = /^(开场静态：)/;
    const lines = String(opening || "").split("\n");
    return lines
        .map((line) => {
            const head = line.match(marker);
            if (!head) return line;
            const body = line.slice(head[0].length).trim();
            if (!body) return line;
            const sentences = body.match(/[^。！？]+[。！？]?/g)?.map((s) => s.trim()).filter(Boolean) || [body];
            return sentences.map((sentence, index) => (index === 0 ? `${head[1]}${sentence}` : sentence)).join("\n");
        })
        .join("\n");
}

/**
 * detailed_description 分行归一化（2027-01-02，用户「还是要再分行分细致一些，只是分开了一部分」）。
 *
 * 🔴 必须在 `lockProse` 折叠 / 去重**之后**调用：`lockProse` 会吃掉 `</d>` 紧跟着的 `\n`，
 * 导致「有台词的镜头」其 `[起止]` 时间段贴在上一句 `</d>` 后面，只剩无台词的镜头才另起一行
 * （用户截图正是「只分开了一部分」）。这里做纯排版换行，不改一个字、不改叙事顺序、不碰 `<d>` 内台词：
 *  1. 每个 `[MM.SS–MM.SS]` 时间段强制另起一行；
 *  2. 每个镜头内的台词（`第X秒起 …说：<d>…</d>`，及并列的 `某某说：<d>…</d>`）按条单独成行；
 *  3. 画面正文按句读（。！？）拆行，标点留句尾，读起来更清楚。
 */
function splitAbShotDetailedLines(detailed: string): string {
    const source = String(detailed || "");
    if (!source) return source;
    const rangeRe = /\[\d+(?:\.\d+)?\s*[–-]\s*\d+(?:\.\d+)?\]/g;
    const starts: number[] = [];
    for (const match of source.matchAll(rangeRe)) starts.push(match.index ?? 0);
    if (!starts.length) return source;
    const out: string[] = [];
    for (let i = 0; i < starts.length; i += 1) {
        const from = starts[i];
        const to = i + 1 < starts.length ? starts[i + 1] : source.length;
        const block = source.slice(from, to).trim();
        const rangeMatch = block.match(rangeRe);
        if (!rangeMatch) continue;
        const range = rangeMatch[0];
        const rest = block.slice((rangeMatch.index ?? 0) + range.length).trim();
        // 台词一律在镜头末尾，从第一个「第X秒起」切开；正文里不会有这个时间标记。
        const dialogueAt = rest.search(/第\d+(?:\.\d+)?秒起\s/);
        const prose = (dialogueAt >= 0 ? rest.slice(0, dialogueAt) : rest).trim();
        const dialogue = dialogueAt >= 0 ? rest.slice(dialogueAt).trim() : "";
        const sentences = prose.match(/[^。！？]+[。！？]?/g)?.map((s) => s.trim()).filter(Boolean) || [prose];
        sentences.forEach((sentence, index) => {
            out.push(index === 0 ? `${range} ${sentence}` : sentence);
        });
        // 台词按每条 `</d>` 边界拆开，各占一行（不拆 `<d>` 内部台词）。
        if (dialogue) {
            const dialogueMatches = dialogue.match(/[\s\S]*?<\/d>/g);
            out.push(...(dialogueMatches ? dialogueMatches.map((line) => line.trim()).filter(Boolean) : [dialogue]));
        }
    }
    return out.join("\n");
}

function buildAbShotSummary(shots: Array<{ row?: StoryScriptRow; videoPrompt: string }>): string {
    const parts = shots
        .map((shot) => {
            const action = storyScriptCellText(shot.row?.character_action);
            const emotion = storyScriptCellText(shot.row?.emotion);
            const visual = storyScriptCellText(shot.row?.visual_description);
            const bit = action || emotion || visual || firstLineOf(shot.videoPrompt);
            return trimSentence(bit).slice(0, 80);
        })
        .filter(Boolean);
    if (!parts.length) return "按 detailed_description 时间轴完成这一段成片。";
    return joinAbShotSentences(parts) || "按 detailed_description 时间轴完成这一段成片。";
}

function buildAbShotRetentionAnalysis(
    shots: Array<{ startSeconds: number; endSeconds: number; row?: StoryScriptRow; videoPrompt: string }>,
): string {
    const lines = shots.map((shot) => {
        const range = `${formatAbShotClock(shot.startSeconds)}–${formatAbShotClock(shot.endSeconds)}`;
        const emotion = storyScriptCellText(shot.row?.emotion);
        const key = storyScriptCellText(shot.row?.key_visual);
        const action = storyScriptCellText(shot.row?.character_action);
        const beat = emotion || key || action || firstLineOf(shot.videoPrompt) || "本段画面推进";
        return `${range} ${trimSentence(beat).slice(0, 60)}`;
    });
    return joinAbShotSentences(lines);
}

function buildAbShotDetailedDescription(
    shots: Array<{
        startSeconds: number;
        endSeconds: number;
        durationSeconds: number;
        blocking: string;
        videoPrompt: string;
        row?: StoryScriptRow;
    }>,
    options: { omitBlockingComposition: boolean },
): string {
    const seenClauses = new Set<string>();
    return shots
        .map((shot) => {
            const range = `[${formatAbShotClock(shot.startSeconds)}–${formatAbShotClock(shot.endSeconds)}]`;
            const head = buildAbShotCameraHead(shot.row, shot.videoPrompt);
            const body = dropAbShotTrailingClausesSeenEarlier(
                collapseImmediateRepeatedPhrases(buildAbShotShotBody(shot, options.omitBlockingComposition)),
                seenClauses,
            );
            const dialogue = formatAbShotDialogue(shot.row, shot.startSeconds);
            return [range, head, body, dialogue].filter(Boolean).join(" ").replace(/\s+/g, " ").trim();
        })
        .join("\n");
}

/**
 * 后一镜如果只是把上一镜已经写过的收尾分句再贴一次，去掉这一分句。
 * 只动句尾，避免把「手停在……处」这种嵌在句中的位置描写拆坏。
 */
function dropAbShotTrailingClausesSeenEarlier(body: string, seen: Set<string>): string {
    const text = String(body || "").trim();
    if (!text) return text;
    const sentences = text.match(/[^。！？]+[。！？]?/g) || [text];
    const kept: string[] = [];
    const fresh: string[] = [];
    for (const sentence of sentences) {
        const ending = sentence.match(/[。！？]$/)?.[0] || "";
        const core = ending ? sentence.slice(0, -1) : sentence;
        const clauses = core.split("，").map((item) => item.trim()).filter(Boolean);
        if (!clauses.length) continue;
        const tail = clauses[clauses.length - 1] || "";
        const tailKey = tail.replace(/\s+/g, "");
        if (clauses.length > 1 && tailKey.length >= 8 && seen.has(tailKey)) clauses.pop();
        for (const clause of clauses) {
            const key = clause.replace(/\s+/g, "");
            if (key.length >= 8) fresh.push(key);
        }
        if (clauses.length) kept.push(`${clauses.join("，")}${ending}`);
    }
    for (const key of fresh) seen.add(key);
    return kept.join("") || text;
}

function buildAbShotCameraHead(row: StoryScriptRow | undefined, videoPrompt: string): string {
    const shotSize = storyScriptCellText(row?.shot).replace(/[。．.；;，,\s]+$/g, "");
    const move = storyScriptCellText(row?.camera_movement).replace(/[。．.；;，,\s]+$/g, "");
    const blob = `${videoPrompt}\n${storyScriptCellText(row?.visual_description)}`;
    const angle = (blob.match(/(微俯|微仰|平视|仰视|俯视|仰拍|俯拍|平拍|过肩|航拍|贴地|顶拍|侧拍)/) || [])[1] || "";
    const moveFallback = move || (blob.match(/(固定镜头|固定机位|缓慢推镜|推镜头|推镜|拉镜头|拉镜|摇镜|摇摄|横移|移镜|跟拍|跟镜|升降|手持|环绕|旋转|变焦|甩镜|静止)/) || [])[1] || "";
    const parts: string[] = [];
    const pushUnique = (part: string) => {
        const value = part.trim();
        if (!value) return;
        if (parts.some((item) => item === value || item.includes(value))) return;
        parts.push(value);
    };
    pushUnique(shotSize);
    pushUnique(angle);
    pushUnique(moveFallback);
    return parts.length ? `${parts.join("，")}。` : "";
}

function buildAbShotShotBody(
    shot: { videoPrompt: string; blocking: string; row?: StoryScriptRow },
    omitBlockingComposition: boolean,
): string {
    const fromRow =
        storyScriptCellText(shot.row?.character_action) ||
        storyScriptCellText(shot.row?.visual_description) ||
        "";
    let prose = fromRow || proseFromLabeledVideoPrompt(shot.videoPrompt) || trimSentence(shot.videoPrompt);
    if (omitBlockingComposition) prose = stripDirectorBlockingCompositionLines(prose);
    // 站位：AB 模版常写在开场静态；镜内若还有独立站位且与正文不同，轻量补一句。
    const blocking = shot.blocking.trim();
    if (blocking && !omitBlockingComposition && !prose.includes(blocking.slice(0, 12))) {
        prose = `${trimSentence(prose)} ${trimSentence(blocking)}`;
    }
    return trimSentence(prose);
}

/**
 * 说话人约束：人物台词必须落在 `<d>[Chinese] … </d>` 内（口型同步用）。
 * 例：第0.50秒游僧说：<d>[Chinese] 你快要好起来了，才刷到我。</d>
 * 铺链路事后锁定会把说话人收成 `游僧（@图片1）说`（用户 2026-12-19）。
 */
function formatAbShotDialogue(row: StoryScriptRow | undefined, startSeconds: number): string {
    const raw = storyScriptCellText(row?.dialogue).trim();
    if (!raw || raw === "无") return "";
    const clock = formatAbShotClock(startSeconds);
    const wrapped = wrapAbShotDialogueLines(raw);
    if (!wrapped) return "";
    return `第${clock}秒起 ${wrapped}`;
}

/** 把对白行规范成「(说话人)说：<d>[Chinese] 台词</d>」；已有 `<d>` 的保留。 */
function wrapAbShotDialogueLines(raw: string): string {
    const lines = String(raw || "")
        .split(/\n+/)
        .map((line) => line.trim())
        .filter((line) => line && line !== "无");
    if (!lines.length) return "";
    return lines
        .map((line) => {
            if (/<d\b/i.test(line)) return line.replace(/\s+/g, " ").trim();
            // 「游僧：台词」/「游僧说：台词」/「游僧 says: 台词」
            const spoken = line.match(/^(.+?)\s*(?:说|says)\s*[：:]\s*(.+)$/i) || line.match(/^([^：:]{1,24})\s*[：:]\s*(.+)$/);
            if (spoken) {
                const speaker = spoken[1].replace(/^对白\s*/u, "").trim();
                const speech = stripAbShotDialogueWrappers(spoken[2]);
                if (!speech) return "";
                if (speaker && !/^(对白|dialogue)$/i.test(speaker)) {
                    return `${speaker}说：<d>[Chinese] ${speech}</d>`;
                }
                return `<d>[Chinese] ${speech}</d>`;
            }
            const speech = stripAbShotDialogueWrappers(line);
            return speech ? `<d>[Chinese] ${speech}</d>` : "";
        })
        .filter(Boolean)
        .join(" ");
}

/** 对白原文留在 `<d>` 里，改名和锁图只动标记外面的画面描述。 */
function mapAbShotOutsideSpokenDialogue(text: string, map: (chunk: string) => string): string {
    const source = String(text || "");
    if (!source) return source;
    const pattern = /<d\b[^>]*>[\s\S]*?<\/d>/gi;
    let out = "";
    let cursor = 0;
    for (const match of source.matchAll(pattern)) {
        const start = match.index ?? 0;
        out += map(source.slice(cursor, start));
        out += match[0];
        cursor = start + match[0].length;
    }
    return out + map(source.slice(cursor));
}

function stripAbShotDialogueWrappers(value: string): string {
    // 只剥外壳标签 / 引号，保留台词末尾标点（口型同步需要完整句子）。
    return String(value || "")
        .replace(/<\/?d\b[^>]*>/gi, "")
        .replace(/\[Chinese\]/gi, "")
        .replace(/\s+/g, " ")
        .trim()
        .replace(/^[「『“"']+|[」』”"']+$/g, "")
        .trim();
}

function buildAbShotCompliance(characterCount: number, audioCount = 0): string {
    const cast =
        characterCount > 0
            ? characterCount === 1
                ? "仅一个人物，禁止出现额外人物或重复身影。"
                : `仅${characterCount}个人物，禁止出现额外人物或重复身影。`
            : "禁止出现未定义的额外人物或重复身影。";
    /**
     * 音频锁定（用户 2026-12-06）：挂了参考音频就必须声明「人声来自它、只念标记里的台词」。
     * 不写这句时参考音轨里的人声会被模型顺着念下去（H3 / Seedance 上反复出现过），
     * 也就等于没锁。
     */
    // 只有一轨时不能写成 `<Audio 1>…<Audio 1>`，那是「有两条」的视觉信号。
    const audioRange = audioCount === 1 ? "<Audio 1>" : `<Audio 1>…<Audio ${audioCount}>`;
    const voiceLine = audioCount
        ? `人声音色必须与 ${audioRange} 参考音频一致，台词只念 <d> 标记内的原文，不得复述参考音频里的其他内容。`
        : "";
    return [
        "【禁止项】",
        "文字/UI/水印/Logo/角标/可读文字/真实UI/字幕/",
        "【强制声明】",
        `无背景音乐，仅保留环境音与人声与音效；画面禁字幕、文字、水印、Logo；禁止可读文字（指画面字幕文字，不含人声台词）；${cast}人物说的话必须放在 <d>[Chinese] … </d> 里，口型与台词同步。`,
        voiceLine,
    ]
        .filter(Boolean)
        .join("\n");
}

function buildAbShotSoundscape(shots: Array<{ row?: StoryScriptRow; videoPrompt: string }>): string {
    const sounds = Array.from(
        new Set(
            shots
                .map((shot) => storyScriptCellText(shot.row?.sound).trim())
                .filter((value) => value && value !== "无"),
        ),
    );
    if (sounds.length) return trimSentence(sounds.join("；"));
    return "环境音与人声、必要音效；无额外配乐。";
}

/**
 * 资产锁定短句：只声明「这是谁的参考图 + 锁什么」，不复制原图提示词（避免二次描述）。
 *
 * 人物用**资产名**起头（「小黄人物参考」），不要写「设计师」这种身份前缀 ——
 * 用户 2026-12-06：「不要带着这个设计师这三个字」。场景 / 站位 / 道具不带名字，
 * 因为 `<Subject N>（名字）＝` 里已经有名字了，再写一遍是重复。
 */
function defaultAbShotAssetDescription(
    name: string,
    kind: AbShotSubjectLine["kind"],
    role: ScriptAssetRole | null,
): string {
    if (kind === "character") {
        const label = name.trim();
        if (!label) return "人物参考，锁定面容、发型、服装、体型。";
        // 名字本身已带「人物 / 角色」（如「李曼人物」）→ 不再叠一层，否则「李曼人物人物参考」。
        return /(人物|角色)$/.test(label)
            ? `${label}参考，锁定面容、发型、服装、体型。`
            : `${label}人物参考，锁定面容、发型、服装、体型。`;
    }
    if (kind === "scene") return "场景参考，锁定场景布局、空间结构、光影氛围。";
    if (role === "blocking") return "站位参考，锁定机位、构图与人物相对位置。";
    if (role === "prop") return "道具参考，锁定外形、材质与配色。";
    return "参考图，锁定主体外形与配色。";
}

/** 方案04 八段标签块 → 连贯散文（去掉 `- **标签：**`）。 */
function proseFromLabeledVideoPrompt(videoPrompt: string): string {
    const text = String(videoPrompt || "").trim();
    if (!text) return "";
    if (!/^\s*[-*•]?\s*\*\*/m.test(text) && !/时长：|景别|运镜|主体与动作/.test(text)) return "";
    const values: string[] = [];
    for (const rawLine of text.split("\n")) {
        const line = rawLine.trim();
        if (!line || /禁止项|强制声明|人物站位与构图/.test(line)) continue;
        const labeled = line.match(/^(?:[-*•]\s*)?(?:\*\*)?([^:*：*]+)(?:\*\*)?\s*[：:]\s*(.*)$/);
        if (!labeled) {
            if (!/^---+$/.test(line)) values.push(line.replace(/^[-*•]\s*/, ""));
            continue;
        }
        const label = labeled[1].replace(/\s+/g, "");
        const value = labeled[2].trim().replace(/[。．.；;]+$/g, "");
        if (!value || value === "无") continue;
        if (/^(时长|转场建议)$/.test(label)) continue;
        if (/^(景别|景别／机位|景别\/机位|运镜)$/.test(label)) {
            values.push(value);
            continue;
        }
        if (/对白/.test(label)) continue;
        values.push(value);
    }
    return trimSentence(values.join("，"));
}

function firstLineOf(text: string): string {
    return String(text || "")
        .split(/\n+/)
        .map((line) => line.replace(/^[-*•]\s*/, "").trim())
        .find((line) => line && !/^(subject_definitions|summary|retention_analysis|detailed_description|overall_soundscape|non_diegetic_music)\s*:/i.test(line) && !/禁止项|强制声明|资产锁定|人物站位/.test(line)) || "";
}

function trimSentence(value: string): string {
    const text = String(value || "")
        .replace(/\s+/g, " ")
        .trim()
        .replace(/^[。．.；;，,\s]+|[。．.；;，,\s]+$/g, "");
    if (!text) return "";
    return /[。！？!?]$/.test(text) ? text : `${text}。`;
}

/**
 * 多句串成一段：先把每句尾部的句读剥掉，再用「；」连接，最后统一补一个句号。
 *
 * 🔴 别再写 `parts.join("；")` —— `trimSentence()` 已经给每句补过「。」，
 * 直接 join 会拼出「…桌上的。；金铭抬头…」这种脏字符（2026-12-07 实测）。
 */
function joinAbShotSentences(parts: ReadonlyArray<string>): string {
    const cleaned = parts
        .map((part) =>
            String(part || "")
                .trim()
                .replace(/[。．.；;，,\s]+$/g, ""),
        )
        .filter(Boolean);
    return cleaned.length ? trimSentence(cleaned.join("；")) : "";
}

// ---------------------------------------------------------------------------
// 右键「AB镜格式转换」：把**已有视频节点**的提示词改写成同一套六段式（2026-12-07）
// ---------------------------------------------------------------------------

/**
 * 判断提示词是否**已经是** AB 镜六段式。
 *
 * 用它拦住「对已经转过的节点再点一次」——再转一遍只会把 subject_definitions 当正文塞进
 * detailed_description，越转越乱。
 */
export function isAbShotFormattedPrompt(text: string): boolean {
    return /^\s*subject_definitions\s*:/im.test(String(text || ""));
}

export type AbShotNodeConvertInput = {
    /** 视频节点现有提示词全文（可能带旧【资产锁定】块 / 方案04 八段块 / 多镜合并抬头）。 */
    text: string;
    /** 节点自身秒数；不传按 10 秒算（多镜时平均分）。 */
    durationSeconds?: number;
    /** 该节点**连线顺序**的资产 id（图片 + 音频，与输入框 chip 编号同源）。 */
    orderedAssetNodeIds: ReadonlyArray<string | undefined | null>;
    allNodes: CanvasNodeData[];
    assetNameOf: AbShotAssetNameOf;
    assetRoleOf: AbShotAssetRoleOf;
    voiceOf?: AbShotVoiceOf;
    omitBlockingComposition?: boolean;
};

/**
 * 把视频节点提示词确定性改写成 AB 镜六段式（与脚本生成器勾选「AB镜格式」完全同一套拼装）。
 *
 * 🔴 资产锁定**一定重新生成**：旧提示词里的【资产锁定】块整段丢掉，改由 `subject_definitions`
 * 输出「`<Subject N>（名字）＝<Picture N>`：X人物参考，锁定面容、发型、服装、体型。」这种
 * 不描述长相 / 穿搭的短句（用户 2026-12-06 / 2026-12-07 反复要求「不要二次描述」）。
 * 转格式后正文里出现的角色 / 场景 / 道具名再统一补 `（@图片N）`（与 Picture 编号同源）。
 * 旧尾巴【禁止项】【强制声明】也一并丢掉，由 AB 自己的合规段重写。
 *
 * 返回空串 = 无可转换内容（空提示词）或已经是 AB 镜（`isAbShotFormattedPrompt`）。
 */
export function buildAbShotPromptFromVideoNode(input: AbShotNodeConvertInput): string {
    const source = String(input.text || "");
    if (!source.trim()) return "";
    if (isAbShotFormattedPrompt(source)) return "";

    const body = extractAbShotBodyText(source);
    if (!body) return "";

    const shots = splitAbShotBodyShots(body, input.durationSeconds);
    if (!shots.length) return "";

    return buildAbShotPipelineVideoPrompt(shots, input.orderedAssetNodeIds, input.allNodes, input.assetNameOf, input.assetRoleOf, {
        omitBlockingComposition: input.omitBlockingComposition,
        voiceOf: input.voiceOf,
    });
}

/**
 * 剥掉正文里被上游反复堆叠的「参考资产：图片N（名字）」资产枚举块（2026-12-30）。
 *
 * AB 镜自己用 `subject_definitions` 声明全部资产，正文里再列一遍纯属冗余；
 * 且这段常被 LLM / 合并节点叠成一行、顺序打乱（如用户截图里
 * `[原提示词]: 参考资产：图片1…；参考资产：图片2…` 反复 5~6 遍），一旦落进 prose，
 * 就会被 `firstLineOf` / `buildAbShotSummary` / `buildAbShotDetailedDescription` 搬进
 * 开场静态 / summary / retention_analysis / detailed_description 四段 → 「每个段落大量重复」。
 *
 * 只吃「参考资产：」引导的枚举串里的 `图片N（...）` 引用（含 `（@图片N）` 嵌套），
 * 不碰正文里的「资产名（@图片N）」内联锁，也不碰真正的镜头描述。
 */
function stripAbShotReferenceAssetEnumeration(text: string): string {
    const refToken = String(text ?? "").replace(/^\s*\[原提示词\][：:]\s*/i, "");
    const assetRef = /图片\s*\d+\s*(?:（[^（）]*(?:（[^（）]*）)?[^（）]*）|\([^()]*\))?/;
    const sep = /[\s、；;,，]*/;
    const enumeration = new RegExp(
        `(?:参考资产\\s*[：:]\\s*(?:${assetRef.source}${sep.source}(?:${assetRef.source}${sep.source})*))+`,
        "gi",
    );
    return refToken.replace(enumeration, "").replace(/^[\s、；;,，]+|[\s、；;,，]+$/g, "").trim();
}

/** 剥掉旧提示词里「不属于 AB 镜正文」的壳：资产锁定块、合规尾巴、分隔线、合并抬头。 */
function extractAbShotBodyText(text: string): string {
    // 1) 旧【资产锁定】块整段摘掉（`splitChanganAssetLockBlock` 已能认出标题 + 条目行）。
    const { rest } = splitChanganAssetLockBlock(String(text || ""));
    let value = stripAbShotReferenceAssetEnumeration(rest);
    // 2) 砍尾巴：禁止项 / 强制声明 / 人物站位与构图 —— AB 镜会自己重写前两者，站位由镜头块承载。
    const tail = value.search(/^\s*【\s*(?:禁止项|强制声明|人物站位与构图)\s*】/m);
    if (tail >= 0) value = value.slice(0, tail);
    // 3) 去掉纯分隔线与「多镜头连续片段（共 N 镜）」抬头、`资产绑定：` 单行。
    const lines = value
        .split("\n")
        .filter((line) => {
            const trimmed = line.trim();
            if (!trimmed) return true;
            if (/^-{3,}$/.test(trimmed) || /^-{5,}$/.test(trimmed)) return false;
            if (/^多镜头连续片段/.test(trimmed)) return false;
            if (/^资产绑定[：:]/.test(trimmed)) return false;
            return true;
        });
    return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

/**
 * 正文 → 多个镜头。三种输入都吃得下：
 * - 合并视频节点：`- **第2镜**` 抬头分段（站位行 `人物站位，` 后面的文字当 blocking）；
 * - 方案04 单镜：整段就是一镜（自带 `[00.00–05.00]` 时间码时按它取时长）；
 * - 任意自由正文：整段一镜。
 */
function splitAbShotBodyShots(body: string, durationSeconds?: number): AbShotPipelineShot[] {
    const blocks = splitAbShotBlocks(body);
    if (!blocks.length) return [];

    const total = Math.max(1, Math.round(Number(durationSeconds) || 0) || 10);
    const count = blocks.length;
    // 均分总时长，余数甩给最后一镜 —— 保证各镜时间码加起来正好等于节点秒数。
    const even = Math.max(1, Math.floor(total / count));
    let cursor = 0;

    return blocks.map((block, index) => {
        const { prompt, blocking } = splitAbShotBlocking(block.text);
        const range = block.text.match(/\[\s*(\d{1,3}(?:\.\d{1,2})?)\s*[–\-~至]\s*(\d{1,3}(?:\.\d{1,2})?)\s*\]/);
        const fromRange = range ? Math.round(Number(range[2]) - Number(range[1])) : 0;
        const duration = fromRange > 0 ? fromRange : index === count - 1 ? Math.max(1, total - even * (count - 1)) : even;
        const start = fromRange > 0 ? Math.round(Number(range![1])) : cursor;
        cursor = start + duration;
        return { shotNo: block.no || index + 1, videoPrompt: prompt, blocking, startSeconds: start, durationSeconds: duration };
    });
}

/** 按 `- **第N镜**` 抬头切块；没有抬头就整段一镜。 */
function splitAbShotBlocks(body: string): Array<{ no?: number; text: string }> {
    const lines = String(body || "").split("\n");
    const blocks: Array<{ no?: number; text: string }> = [];
    let current: { no?: number; lines: string[] } | null = null;
    for (const line of lines) {
        const head = line.trim().match(/^[-*•]?\s*\*\*\s*第\s*(\d+)\s*镜\s*\*\*\s*$/);
        if (head) {
            if (current) blocks.push({ no: current.no, text: current.lines.join("\n").trim() });
            current = { no: Number(head[1]), lines: [] };
            continue;
        }
        if (!current) current = { lines: [] };
        current.lines.push(line);
    }
    if (current) blocks.push({ no: current.no, text: current.lines.join("\n").trim() });
    return blocks.filter((block) => Boolean(block.text.trim()));
}

/** `人物站位，` 整行之后的内容当 blocking；行前的内容是镜头正文。 */
function splitAbShotBlocking(text: string): { prompt: string; blocking: string } {
    const source = String(text || "");
    const match = source.match(/^([\s\S]*?)^\s*人物站位[，,]\s*$([\s\S]*)$/m);
    if (!match) return { prompt: source.trim(), blocking: "" };
    return { prompt: match[1].trim(), blocking: match[2].replace(/^-{3,}$/gm, "").trim() };
}
