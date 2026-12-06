/**
 * AB 镜格式：铺视频链路时把分镜 + 参考图直接排成 Seedance / H3 六段式
 *（subject_definitions / summary / retention_analysis / detailed_description /
 * overall_soundscape / non_diegetic_music），中间夹【禁止项】【强制声明】。
 *
 * 与「转格式04提示词」同口径：确定性直出，不调模型。
 * `<Picture N>` 编号必须与连线顺序 / chip 标签「图片N」一致。
 */

import {
    storyScriptCellText,
    stripDirectorBlockingCompositionLines,
    type ScriptAssetRole,
    type StoryScriptRow,
} from "@/constant/story-script";
import { labelResourceNodeIds } from "@/lib/canvas/canvas-resource-references";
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
    const opening = buildAbShotOpeningStatic(kept[0], characterCount);
    const summary = buildAbShotSummary(kept);
    const retention = buildAbShotRetentionAnalysis(kept);
    const detailed = buildAbShotDetailedDescription(kept, { omitBlockingComposition });
    const bans = buildAbShotCompliance(characterCount, audios.length);
    const soundscape = buildAbShotSoundscape(kept);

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
    for (const reference of refs) {
        const pictureIndex = parsePictureReferenceIndex(reference.label);
        if (pictureIndex == null) continue;
        const node = nodeById.get(reference.nodeId);
        const name = String(assetNameOf(reference.nodeId) || node?.title || "").trim();
        if (!name) continue;
        const role = assetRoleOf(reference.nodeId);
        const kind: AbShotSubjectLine["kind"] = role === "character" ? "character" : role === "scene" ? "scene" : "other";
        // 资产锁定只写「这是谁的参考图 + 锁什么」，**不二次描述**图上长相 / 穿搭 / 画幅：
        // 那些已经长在 `<Picture N>` 那张参考图里，再抄一遍既啰嗦又容易和参考图打架。
        const description = defaultAbShotAssetDescription(name, kind, role);
        out.push({ pictureIndex, name, role, description, kind });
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
    const blocking = first.blocking.trim();
    const fromRow = storyScriptCellText(first.row?.blocking).trim();
    const opening = blocking || fromRow || firstLineOf(first.videoPrompt) || "开场人物与场景按参考图就位。";
    const castLine =
        characterCount <= 0
            ? "全片人物以参考图为准。"
            : characterCount === 1
              ? "全片仅此一人，严禁第三人物或重复人物。"
              : `全片仅此${characterCount}人，严禁第三人物或重复人物。`;
    return `开场静态：${trimSentence(opening)}\n${castLine}`;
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
    return trimSentence(parts.join("；"));
}

function buildAbShotRetentionAnalysis(
    shots: Array<{ startSeconds: number; endSeconds: number; row?: StoryScriptRow; videoPrompt: string }>,
): string {
    return shots
        .map((shot) => {
            const range = `${formatAbShotClock(shot.startSeconds)}–${formatAbShotClock(shot.endSeconds)}`;
            const emotion = storyScriptCellText(shot.row?.emotion);
            const key = storyScriptCellText(shot.row?.key_visual);
            const action = storyScriptCellText(shot.row?.character_action);
            const beat = emotion || key || action || firstLineOf(shot.videoPrompt) || "本段画面推进";
            return `${range} ${trimSentence(beat).slice(0, 60)}`;
        })
        .join("；");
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
    return shots
        .map((shot) => {
            const range = `[${formatAbShotClock(shot.startSeconds)}–${formatAbShotClock(shot.endSeconds)}]`;
            const head = buildAbShotCameraHead(shot.row, shot.videoPrompt);
            const body = buildAbShotShotBody(shot, options.omitBlockingComposition);
            const dialogue = formatAbShotDialogue(shot.row, shot.startSeconds);
            return [range, head, body, dialogue].filter(Boolean).join(" ").replace(/\s+/g, " ").trim();
        })
        .join("\n");
}

function buildAbShotCameraHead(row: StoryScriptRow | undefined, videoPrompt: string): string {
    const shotSize = storyScriptCellText(row?.shot).replace(/[。．.；;，,\s]+$/g, "");
    const move = storyScriptCellText(row?.camera_movement).replace(/[。．.；;，,\s]+$/g, "");
    const blob = `${videoPrompt}\n${storyScriptCellText(row?.visual_description)}`;
    const angle = (blob.match(/(微俯|微仰|平视|仰视|俯视|仰拍|俯拍|平拍|过肩|航拍|贴地|顶拍|侧拍)/) || [])[1] || "";
    const moveFallback = move || (blob.match(/(固定镜头|固定机位|缓慢推镜|推镜头|推镜|拉镜头|拉镜|摇镜|摇摄|横移|移镜|跟拍|跟镜|升降|手持|环绕|旋转|变焦|甩镜|静止)/) || [])[1] || "";
    const parts = [shotSize, angle, moveFallback].filter(Boolean);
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
        "文字/UI/水印/Logo/角标/可读文字/真实UI/字幕/帽子/僧帽/斗笠/头巾",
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
