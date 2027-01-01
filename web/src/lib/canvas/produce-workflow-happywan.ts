/**
 * 出片工作流-happywan 的状态与分镜解析。
 * 原出片工作流不读这份状态，也不走这里的 HappyWan 分段格式。
 */
import {
    extractJsonObject,
    produceWorkflowStageLabel,
    readProduceWorkflow,
    type CanvasProduceWorkflowState,
    type ProduceWorkflowStage,
} from "@/lib/canvas/produce-workflow";
import type { CanvasNodeMetadata } from "@/types/canvas";

export type HappywanAspect = "9:16" | "16:9";

export type HappywanSegment = {
    no: number;
    title: string;
    prompt: string;
    seconds: string;
    assetTitles: string[];
    episode?: number;
};

export type CanvasProduceWorkflowHappywanState = CanvasProduceWorkflowState & {
    happywanAspect?: HappywanAspect;
    segments?: HappywanSegment[];
};

export const HAPPYWAN_CORE_SKILL_IDS = [
    "happywan-director",
    "happywan-director-decision",
    "happywan-blocking-spatial",
    "happywan-camera-blocking",
    "happywan-pacing-sound",
    "happywan-native-spec",
] as const;

export const HAPPYWAN_COMBAT_SKILL_IDS = ["happywan-combat-core", "happywan-combat-moves", "happywan-combat-scenes"] as const;

/** 当前画布 HappyWan 视频下限是 4 秒，技能上限是 45 秒。 */
export const HAPPYWAN_SEGMENT_MIN_SECONDS = 4;
export const HAPPYWAN_SEGMENT_MAX_SECONDS = 45;
/** Haoji HappyWan 提示词上限。其它模型也按这个长度先拦住，避免一段写爆。 */
export const HAPPYWAN_PROMPT_MAX_CHARS = 15000;

export function readProduceWorkflowHappywan(metadata?: CanvasNodeMetadata | null): CanvasProduceWorkflowHappywanState {
    const raw = metadata?.produceWorkflowHappywan;
    const base = readProduceWorkflow({ produceWorkflow: raw });
    const aspect = raw && typeof raw === "object" && (raw.happywanAspect === "16:9" || raw.happywanAspect === "9:16") ? raw.happywanAspect : "9:16";
    const segments = raw && typeof raw === "object" && Array.isArray(raw.segments) ? raw.segments.filter(isSegment).map(normalizeSegment) : [];
    return { ...base, happywanAspect: aspect, segments };
}

export function happywanStageLabel(stage?: string) {
    if (stage === "planning_shots") return "正在写 HappyWan 分镜";
    if (stage === "shots_ready") return "HappyWan 分镜已就绪，待铺视频链路";
    return produceWorkflowStageLabel(stage as ProduceWorkflowStage);
}

export function happywanNeedsCombat(script: string) {
    return /打斗|打架|交手|搏斗|厮杀|追杀|对打|拳|刀|剑|棍|枪战|武功|招式/.test(script);
}

export function happywanShotSkillIds(script: string) {
    return happywanNeedsCombat(script) ? [...HAPPYWAN_CORE_SKILL_IDS, ...HAPPYWAN_COMBAT_SKILL_IDS] : [...HAPPYWAN_CORE_SKILL_IDS];
}

export function clampHappywanSegmentSeconds(value: unknown) {
    const raw = Math.round(Number(String(value ?? "").replace(/[^\d.]/g, "")));
    if (!Number.isFinite(raw) || raw <= 0) return HAPPYWAN_SEGMENT_MIN_SECONDS;
    return Math.min(HAPPYWAN_SEGMENT_MAX_SECONDS, Math.max(HAPPYWAN_SEGMENT_MIN_SECONDS, raw));
}

export function parseHappywanSegments(raw: string): HappywanSegment[] {
    const data = extractJsonObject(raw) as { segments?: unknown } | null;
    const list = Array.isArray(data?.segments) ? data.segments : [];
    const parsed = list.filter(isSegment).map(normalizeSegment);
    if (parsed.length) return parsed.map((segment, index) => ({ ...segment, no: index + 1 }));
    const text = String(raw || "").trim();
    if (text.includes("【概要】") && text.includes("【分镜时间轴】")) {
        return [
            normalizeSegment({
                no: 1,
                title: "第1段",
                prompt: text,
                seconds: String(readSecondsFromPrompt(text)),
                assetTitles: [],
            }),
        ];
    }
    return [];
}

export function formatHappywanSegmentPlan(segments: HappywanSegment[]) {
    return segments
        .map((segment) => {
            const episode = segment.episode ? `第${segment.episode}集 · ` : "";
            const assets = segment.assetTitles.length ? `\n资产：${segment.assetTitles.join("、")}` : "";
            return `${episode}${segment.no}. ${segment.title} · ${segment.seconds}秒\n${segment.prompt}${assets}`;
        })
        .join("\n\n");
}

/** HappyWan 原文用 @图N。画布参考图连线认 @图片N，铺视频前统一改过来。 */
export function withCanvasImageMentions(prompt: string) {
    return String(prompt || "").replace(/@(?:图|Image)\s*(\d+)/gi, "@图片$1");
}

const HAPPYWAN_SECTION_LINE = /^【.+】/;
const HAPPYWAN_SHOT_LINE = /^\[\d{2}:\d{2}/;
const HAPPYWAN_SPEECH_CUE = /(?:说|问|喊|念|答|叫|道)\s*[：:]?\s*$/;

/**
 * 铺视频时，把时间轴里的「」对白改成原出片工作流的分行格式。
 * 分镜文本节点仍保留 HappyWan 原文。
 */
export function formatHappywanLayoutPrompt(prompt: string, speakerNames: readonly string[] = []) {
    const source = withCanvasImageMentions(String(prompt || "").trim());
    if (!source) return source;
    const names = uniqueSpeakerNames(speakerNames);
    const lines = source.split("\n");
    const out: string[] = [];
    let inTimeline = false;
    let shotLines: string[] = [];
    const flushShot = () => {
        if (!shotLines.length) return;
        out.push(...formatHappywanShotDialogue(shotLines.join("\n"), names).split("\n"));
        shotLines = [];
    };
    for (const line of lines) {
        const trimmed = line.trim();
        if (HAPPYWAN_SECTION_LINE.test(trimmed)) {
            flushShot();
            inTimeline = trimmed.startsWith("【分镜时间轴】");
            out.push(line);
            continue;
        }
        if (inTimeline && HAPPYWAN_SHOT_LINE.test(trimmed)) {
            flushShot();
            shotLines.push(line);
            continue;
        }
        if (inTimeline && shotLines.length) {
            shotLines.push(line);
            continue;
        }
        out.push(line);
    }
    flushShot();
    return out.join("\n");
}

function uniqueSpeakerNames(names: readonly string[]) {
    return [...new Set(names.map((name) => String(name || "").trim()).filter(Boolean))].sort((a, b) => Array.from(b).length - Array.from(a).length);
}

function formatHappywanShotDialogue(shot: string, names: readonly string[]) {
    const spoken = findHappywanSpoken(shot, names);
    const visual = spoken.length ? stripHappywanSpokenClauses(shot, spoken) : shot.trim();
    const dialogue = spoken.filter((item) => item.kind === "对白");
    const narration = spoken.filter((item) => item.kind === "旁白");
    const blocks = [visual];
    if (dialogue.length) {
        blocks.push("对白：", ...dialogue.map((item) => formatHappywanSpeakerLine(item.speaker, item.text)));
    } else {
        blocks.push("对白：无。");
    }
    if (narration.length) {
        blocks.push("旁白：", ...narration.map((item) => (item.speaker ? formatHappywanSpeakerLine(item.speaker, item.text) : wrapHappywanSpokenText(item.text))));
    }
    return blocks.filter((line, index) => index === 0 || Boolean(line)).join("\n");
}

type HappywanSpoken = {
    kind: "对白" | "旁白";
    speaker: string;
    text: string;
    start: number;
    end: number;
};

function findHappywanSpoken(text: string, names: readonly string[]) {
    const found: HappywanSpoken[] = [];
    const quote = /「([^」]*)」|“([^”]*)”|"([^"]*)"/g;
    for (const match of text.matchAll(quote)) {
        const inner = String(match[1] ?? match[2] ?? match[3] ?? "").trim();
        const start = match.index ?? 0;
        if (!inner || inner.startsWith("<")) continue;
        const before = text.slice(0, start);
        if (!HAPPYWAN_SPEECH_CUE.test(before) && !/[：:]\s*$/.test(before)) continue;
        const window = before.slice(Math.max(0, before.length - 96));
        const speaker = findHappywanSpeaker(window, names);
        const narration = /旁白|画外声|内心独白|(?:^|[^A-Za-z])(?:VO|OS)(?:[^A-Za-z]|$)/.test(window.slice(-48));
        found.push({
            kind: narration ? "旁白" : "对白",
            speaker,
            text: inner,
            start: happywanSpeechClauseStart(text, start, speaker, names),
            end: start + match[0].length,
        });
    }
    return found;
}

function findHappywanSpeaker(window: string, names: readonly string[]) {
    const source = window.replace(/@图片\d+\s*/g, "");
    for (const name of names) {
        const at = source.lastIndexOf(name);
        if (at < 0) continue;
        const tail = source.slice(at + name.length);
        if (/^(?:（[^）]*）|\([^)]*\))?\s*(?:\([^)]{0,48}\)\s*)?(?:说|问|喊|念|答|叫|道)?\s*[：:]?\s*$/.test(tail)) return name;
    }
    const generic = source.match(/([^\s，,。！？；;：:@（）()]{1,16})\s*(?:（[^）]*）|\([^)]*\))?\s*(?:\([^)]{0,48}\)\s*)?(?:说|问|喊|念|答|叫|道)?\s*[：:]?\s*$/);
    const name = generic?.[1] || "";
    return /^(?:旁白|画外|画外声|内心独白|VO|OS)$/i.test(name) ? "" : name;
}

function happywanSpeechClauseStart(text: string, quoteStart: number, speaker: string, names: readonly string[]) {
    const before = text.slice(0, quoteStart);
    const cue = before.match(/(?:\s*\([^)]{0,48}\)\s*)?(?:说|问|喊|念|答|叫|道)\s*[：:]?\s*$/);
    if (cue && cue.index != null) return cue.index;
    if (!speaker) {
        const colon = before.match(/[：:]\s*$/);
        return colon && colon.index != null ? colon.index : quoteStart;
    }
    const named = [...names, speaker].filter((name) => name && !/^(?:旁白|画外|画外声|内心独白|VO|OS)$/i.test(name)).sort((a, b) => Array.from(b).length - Array.from(a).length);
    for (const name of named) {
        const at = before.lastIndexOf(name);
        if (at < 0) continue;
        const tail = before.slice(at + name.length);
        if (/^\s*(?:（[^）]*）|\([^)]*\))?\s*(?:\([^)]{0,48}\)\s*)?[：:]?\s*$/.test(tail)) return at;
    }
    const colon = before.match(/[：:]\s*$/);
    return colon && colon.index != null ? colon.index : quoteStart;
}

function stripHappywanSpokenClauses(text: string, spoken: HappywanSpoken[]) {
    let next = text;
    for (const item of [...spoken].sort((a, b) => b.start - a.start)) {
        const head = next.slice(0, item.start).replace(/[，,、\s]+$/g, "");
        const tail = next.slice(item.end).replace(/^[，,、\s]+/g, "");
        next = `${head}${tail}`;
    }
    const cleaned = next
        .replace(/[，,、]\s*([。！？])/g, "$1")
        .replace(/[，,、\s]+$/g, "")
        .replace(/。{2,}/g, "。")
        .trim();
    if (cleaned && !/[。！？.]$/.test(cleaned)) return `${cleaned}。`;
    return cleaned;
}

function formatHappywanSpeakerLine(speaker: string, text: string) {
    const name = String(speaker || "")
        .replace(/（[^）]*）/g, "")
        .replace(/\([^)]*\)/g, "")
        .trim();
    const quoted = wrapHappywanSpokenText(text);
    if (!name) return quoted;
    // 资产锁定只认 `@图片N`（引用的第几张图）且不进人物说的话；这里不写 `（锁定名字）`，
    // 由后续 lockProduceCharacterMentions 统一给说话人补 `（锁定@图片N）`。
    return `**${name}**：${quoted}`;
}

function wrapHappywanSpokenText(value: string) {
    const inner = String(value || "")
        .trim()
        .replace(/^[“"「『]+/, "")
        .replace(/[”"」』]+$/, "")
        .trim();
    return inner ? `“${inner}”` : "";
}

export function happywanLayoutSignature(
    segments: readonly HappywanSegment[],
    aspect: HappywanAspect,
    merge?: Pick<CanvasProduceWorkflowState, "videoMergeMode" | "shotsPerVideo" | "secondsPerVideo">,
) {
    return JSON.stringify({
        aspect,
        videoMergeMode: merge?.videoMergeMode === "shots" ? "shots" : merge ? "seconds" : undefined,
        shotsPerVideo: merge?.shotsPerVideo,
        secondsPerVideo: merge?.secondsPerVideo,
        segments: segments.map((segment) => [segment.no, segment.title, segment.seconds, segment.prompt, segment.assetTitles, segment.episode || 0]),
    });
}

export function buildHappywanShotMessages(input: {
    brief: string;
    script: string;
    aspect: HappywanAspect;
    assets: Array<{ role: string; title: string }>;
    episodeLabel?: string;
}) {
    const assetLines = input.assets
        .map((asset, index) => {
            const role = asset.role === "scene" ? "场景" : asset.role === "prop" ? "道具" : "角色";
            return `@图片${index + 1} ${asset.title}（${role}）`;
        })
        .join("\n");
    return [
        {
            role: "system" as const,
            content: [
                "你是画布「出片工作流-happywan」的分镜导演。只输出 JSON，不要解释。",
                '格式：{"segments":[{"title":"第1段","seconds":"15","prompt":"HappyWan 提示词全文","assetTitles":["资产名"]}]}',
                "每段 prompt 必须是可直接投喂的 HappyWan 骨架，包含：【概要】【参考素材绑定】【整体设定】【站位声明 (00:00)】【分镜时间轴】【负向与全局约束】。",
                `全片画幅锁定为 ${input.aspect === "16:9" ? "16:9 横屏" : "9:16 竖屏"}。`,
                `每段时长 ${HAPPYWAN_SEGMENT_MIN_SECONDS} 到 ${HAPPYWAN_SEGMENT_MAX_SECONDS} 秒。超过 ${HAPPYWAN_SEGMENT_MAX_SECONDS} 秒必须拆成下一段。`,
                "参考图编号按下表固定，prompt 里只用这些 @图片N，并按这个编号连上对应资产图。不要写成 @图N，也不要发明表外编号。",
                "对白写在分镜时间轴里，用「」。动作拟音用 {}。默认无BGM，只保留对白和现场声。",
                "若某角色开口说话，必须在 prompt 里另写一行「角色音色：角色名：年纪与音色描述」（如「胡景元：四十多岁男声，音色低沉温厚，语速偏慢」），多个说话角色用「｜」分隔；没有说话就不写这行。",
                "assetTitles 只写本段实际用到的资产名，不要加角色/场景/道具前缀。",
                "不要输出注释，不要提 Higgsfield、LibTV、Seedance。",
                input.episodeLabel ? `现在只写${input.episodeLabel}，不要把另一集的情节写进来。` : "",
            ]
                .filter(Boolean)
                .join("\n"),
        },
        {
            role: "user" as const,
            content: [
                `创作需求：\n${input.brief.trim() || "（未填写）"}`,
                `剧本：\n${input.script}`,
                assetLines ? `已确认资产，编号固定：\n${assetLines}` : "还没有资产图。",
            ].join("\n\n"),
        },
    ];
}

function isSegment(value: unknown): value is HappywanSegment {
    if (!value || typeof value !== "object") return false;
    const item = value as HappywanSegment;
    return Boolean(String(item.prompt || "").trim());
}

function normalizeSegment(segment: HappywanSegment): HappywanSegment {
    const prompt = withCanvasImageMentions(String(segment.prompt || "").trim());
    const seconds = String(clampHappywanSegmentSeconds(segment.seconds || readSecondsFromPrompt(prompt)));
    const assetTitles = Array.isArray(segment.assetTitles) ? segment.assetTitles.map((name) => String(name || "").trim()).filter(Boolean) : [];
    const episode = Number(segment.episode) || 0;
    return {
        no: Number(segment.no) > 0 ? Number(segment.no) : 1,
        title: String(segment.title || "").trim() || `第${Number(segment.no) > 0 ? Number(segment.no) : 1}段`,
        prompt,
        seconds,
        assetTitles,
        ...(episode > 0 ? { episode } : {}),
    };
}

function readSecondsFromPrompt(prompt: string) {
    const match = String(prompt || "").match(/(\d+)\s*秒/);
    return match ? Number(match[1]) : HAPPYWAN_SEGMENT_MIN_SECONDS;
}
