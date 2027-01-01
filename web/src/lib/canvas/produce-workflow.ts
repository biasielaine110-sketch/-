/**
 * 独立出片工作流 —— 只服务新建的「出片工作流」节点。
 *
 * 口径：
 *  - 不改反推视频、脚本生成器、AI 对话、普通生图/生视频的任何入口；
 *  - 写剧本 / 资产 / 分镜、出图、出视频默认跟随偏好，节点上可单独改选模型；
 *  - 人工确认闸门：资产图出来后必须用户点确认，才写分镜、才出视频。
 */
import { dialogueMentionsSpeakerName, isSameScriptVoiceByName, isScriptGlobalAudioTitle, parseScriptDialogueSpeakers, scriptVoiceBaseName } from "@/lib/canvas/script-voice-align";
import { readProduceReviewNotes, readProduceReviewPlan, type ProduceReviewNotes, type ProduceReviewPlan } from "@/lib/canvas/produce-workflow-review";
import { CanvasNodeType, type CanvasConnection, type CanvasNodeData, type CanvasNodeMetadata } from "@/types/canvas";

export const PRODUCE_WORKFLOW_NODE_TYPE = "produce-workflow";

export type ProduceWorkflowStage =
    | "idle"
    | "writing_script"
    | "script_ready"
    | "planning_assets"
    | "assets_planned"
    | "generating_assets"
    | "assets_ready"
    | "planning_shots"
    | "shots_ready"
    | "laying_out_videos"
    | "videos_planned"
    | "generating_videos"
    | "videos_ready"
    | "merged"
    | "error";

/** 视频镜头合并方式：按镜数合并 / 按目标秒数合并。 */
export type ProduceWorkflowVideoMergeMode = "shots" | "seconds";

export type ProduceWorkflowVideoGroup = {
    /** 该段包含哪些镜头（保序）。 */
    shots: ProduceWorkflowShot[];
    /** 合并后的提示词（单镜就是原提示词）。 */
    prompt: string;
    /** 合并后的目标时长（秒）；单镜沿用该镜秒数。 */
    seconds: string;
    /** 单镜 / 多镜合并的展示标题。 */
    title: string;
};

export type ProduceWorkflowAsset = {
    role: "character" | "scene" | "prop";
    title: string;
    prompt: string;
    size: string;
};

export type ProduceWorkflowShot = {
    no: number;
    title: string;
    prompt: string;
    seconds: string;
    assetTitles: string[];
    /** 这一镜的人物站位描述。铺视频时写成【人物站位】块。 */
    blocking?: string;
    /** 拆成多集后，这一镜属于第几集。 */
    episode?: number;
};

export type ProduceWorkflowEpisode = {
    no: number;
    title: string;
    script: string;
};

/** 单集最多 24 镜、每镜按上限 8 秒。超过 192 秒就再拆一集。 */
export const PRODUCE_SINGLE_EPISODE_SECONDS = 192;

export function estimateProduceScriptSeconds(script: string) {
    const chars = (String(script || "").match(/[\u4e00-\u9fff]/g) || []).length;
    return Math.max(0, Math.round(chars / 4));
}

export function produceEpisodeCount(script: string) {
    const seconds = estimateProduceScriptSeconds(script);
    if (seconds <= PRODUCE_SINGLE_EPISODE_SECONDS) return 1;
    return Math.ceil(seconds / PRODUCE_SINGLE_EPISODE_SECONDS);
}

export function produceScriptNeedsEpisodeSplit(script: string) {
    return produceEpisodeCount(script) > 1;
}

export function produceEpisodesCoverScript(episodes: ProduceWorkflowEpisode[], script: string) {
    const needed = produceEpisodeCount(script);
    if (needed <= 1) return episodes.length === 0;
    return episodes.length >= needed && episodes.every((episode) => estimateProduceScriptSeconds(episode.script) <= PRODUCE_SINGLE_EPISODE_SECONDS);
}

export function formatProduceEpisodeSplitStatus(episodes: ProduceWorkflowEpisode[]) {
    const parts = episodes.map((episode) => `第${episode.no}集约 ${estimateProduceScriptSeconds(episode.script)} 秒`);
    return `已拆成 ${episodes.length} 集。${parts.join("，")}。资产和音色各集共用。`;
}

export function renumberProduceEpisodes(episodes: ProduceWorkflowEpisode[]) {
    return episodes.map((episode, index) => ({
        no: index + 1,
        title: `第${index + 1}集`,
        script: episode.script,
    }));
}

export type CanvasProduceWorkflowState = {
    brief?: string;
    stage?: ProduceWorkflowStage;
    statusText?: string;
    error?: string;
    scriptNodeId?: string;
    /** 对话确认过的剧本正文。后续改剧本时以这份为准，避免半截回复把旧剧本冲掉。 */
    scriptText?: string;
    assetChatNodeId?: string;
    shotChatNodeId?: string;
    assetPlanNodeId?: string;
    shotPlanNodeId?: string;
    assetNodeIds?: string[];
    /** 从画布别处认领的资产图 id：这些图属于原位置，任何轮次都只连线、绝不搬动或改写。 */
    foreignAssetIds?: string[];
    videoNodeIds?: string[];
    mergeNodeId?: string;
    assets?: ProduceWorkflowAsset[];
    shots?: ProduceWorkflowShot[];
    /** 剧本超过单集可拍时长时拆出的分集。资产和音色各集共用。 */
    episodes?: ProduceWorkflowEpisode[];
    /** 拆集时所依据的剧本原文。剧本改过就重新拆。 */
    episodeSource?: string;
    episodeNodeId?: string;
    assetsConfirmed?: boolean;
    /** 第 6 步「铺视频链路」时每个视频节点合并几个镜头 / 凑多少秒。 */
    videoMergeMode?: ProduceWorkflowVideoMergeMode;
    shotsPerVideo?: number;
    secondsPerVideo?: number;
    /** 第 6 步「铺视频链路」时视频节点的画幅比例（落到 metadata.size，默认 9:16；不影响生资产图比例）。 */
    videoRatio?: string;
    /** 最近一次铺视频链路时的分组签名：改了合镜设置但还没重新铺链路时，阻止直接生成。 */
    videoLayoutKey?: string;
    /**
     * 方案二：勾选要更新的视频段稳定标识（见 produceVideoGroupKey）列表。
     * 空 = 全量重铺（向后兼容）；非空 = 只更新这些段，其余段的提示词、连线、视频完全不动。
     */
    selectedVideoGroupKeys?: string[];
    /**
     * 风格模板 id（用户 2026-12-20 第 02 条：出片工作流要能选风格）。
     *
     * 空 = 不指定；生图 / 生视频节点会自动落到各自的 `metadata.styleTemplateId`。
     */
    styleTemplateId?: string;
    /** 空 = 跟随偏好里的对应模型。 */
    textModel?: string;
    imageModel?: string;
    videoModel?: string;
    /** 铺视频提示词是否写入人物站位。缺省开；显式 `false` 才关。 */
    includeBlockingPrompt?: boolean;
    /** 写剧本时按原稿梳理逻辑并优化。缺省开；显式 `false` 才改回重写一集。 */
    optimizeScript?: boolean;
    /** 写剧本或优化剧本时的目标总时长，单位秒。空 = 不指定，沿用默认时长。 */
    scriptSeconds?: number;
    /** 出片后的审片批注。overall 是整集意见，shots 的 key 是镜号。 */
    reviewNotes?: ProduceReviewNotes;
    /** 审片分层改动清单。确认前只展示；资产未确认时停在 awaiting_assets。 */
    reviewPlan?: ProduceReviewPlan;
};

/** 出片工作流铺视频时是否带人物站位。没写过这个开关时默认带上。 */
export function produceIncludesBlockingPrompt(state: Pick<CanvasProduceWorkflowState, "includeBlockingPrompt">) {
    return state.includeBlockingPrompt !== false;
}

/** 写剧本时是否按原稿优化。没写过这个开关时默认优化。 */
export function produceOptimizesScript(state: Pick<CanvasProduceWorkflowState, "optimizeScript">) {
    return state.optimizeScript !== false;
}

/** 剧本目标总时长。空、0 或无效时返回空，表示沿用默认时长。 */
export function normalizeProduceScriptSeconds(value: unknown): number | undefined {
    if (value === "" || value === null || value === undefined) return undefined;
    const seconds = Math.round(Number(value));
    if (!Number.isFinite(seconds) || seconds <= 0) return undefined;
    return Math.min(3600, seconds);
}

export function produceScriptDurationLine(seconds?: number) {
    const target = normalizeProduceScriptSeconds(seconds);
    if (!target) return "";
    const splitHint = target > PRODUCE_SINGLE_EPISODE_SECONDS ? `这是整部要得到的总时长，不是单集时长。单集仍按最多 ${PRODUCE_SINGLE_EPISODE_SECONDS} 秒来写，超出部分留给后面拆集。` : "这是整部要得到的总时长，不是单集时长。";
    return `目标总时长约 ${target} 秒。${splitHint}按中文约 4 字每秒估算对白和动作，把整部剧本写成接近这个总时长。`;
}

/** 优化结果里，这段标记之后才是给后面资产和分镜用的剧本。 */
export const PRODUCE_OPTIMIZED_SCRIPT_MARK = "【优化后剧本】";

export function produceOptimizedScriptBody(text: string) {
    const source = String(text || "").trim();
    const index = source.lastIndexOf(PRODUCE_OPTIMIZED_SCRIPT_MARK);
    if (index < 0) return source;
    return source.slice(index + PRODUCE_OPTIMIZED_SCRIPT_MARK.length).trim();
}

export type ProduceWorkflowInputs = {
    texts: Array<{ id: string; title: string; content: string }>;
    images: Array<{ id: string; title: string; url: string }>;
    videos: Array<{ id: string; title: string; url: string }>;
    audios: Array<{ id: string; title: string }>;
};

/** 连到出片工作流上的角色音色。标题归一成角色名，配乐标题不进这一列。 */
export type ProduceWorkflowVoice = {
    id: string;
    title: string;
    owner: string;
};

const STAGE_LABEL: Record<ProduceWorkflowStage, string> = {
    idle: "待开始",
    writing_script: "正在写剧本",
    script_ready: "剧本已写出，待整理资产",
    planning_assets: "正在整理资产提示词",
    assets_planned: "资产提示词已就绪，待确认生图",
    generating_assets: "正在生成资产图",
    assets_ready: "资产图已出，待你确认",
    planning_shots: "正在写分镜",
    shots_ready: "分镜已就绪，待铺视频链路",
    laying_out_videos: "正在铺视频链路",
    videos_planned: "视频链路已铺好，待确认生成",
    generating_videos: "正在生成视频",
    videos_ready: "分段视频已出",
    merged: "已建视频合并",
    error: "出错",
};

export function produceWorkflowStageLabel(stage?: string) {
    return STAGE_LABEL[(stage as ProduceWorkflowStage) || "idle"] || STAGE_LABEL.idle;
}

export function readProduceWorkflow(metadata?: CanvasNodeMetadata | null): CanvasProduceWorkflowState {
    const raw = metadata?.produceWorkflow;
    if (!raw || typeof raw !== "object") {
        return { stage: "idle", brief: "", videoMergeMode: "seconds", shotsPerVideo: 1, secondsPerVideo: 45, videoRatio: DEFAULT_PRODUCE_VIDEO_RATIO };
    }
    return {
        brief: typeof raw.brief === "string" ? raw.brief : "",
        stage: (raw.stage as ProduceWorkflowStage) || "idle",
        statusText: typeof raw.statusText === "string" ? raw.statusText : "",
        error: typeof raw.error === "string" ? raw.error : "",
        scriptNodeId: typeof raw.scriptNodeId === "string" ? raw.scriptNodeId : "",
        scriptText: typeof raw.scriptText === "string" ? raw.scriptText : "",
        assetChatNodeId: typeof raw.assetChatNodeId === "string" ? raw.assetChatNodeId : "",
        shotChatNodeId: typeof raw.shotChatNodeId === "string" ? raw.shotChatNodeId : "",
        assetPlanNodeId: typeof raw.assetPlanNodeId === "string" ? raw.assetPlanNodeId : "",
        shotPlanNodeId: typeof raw.shotPlanNodeId === "string" ? raw.shotPlanNodeId : "",
        assetNodeIds: Array.isArray(raw.assetNodeIds) ? raw.assetNodeIds.filter((id): id is string => typeof id === "string") : [],
        foreignAssetIds: Array.isArray(raw.foreignAssetIds) ? raw.foreignAssetIds.filter((id): id is string => typeof id === "string") : [],
        videoNodeIds: Array.isArray(raw.videoNodeIds) ? raw.videoNodeIds.filter((id): id is string => typeof id === "string") : [],
        mergeNodeId: typeof raw.mergeNodeId === "string" ? raw.mergeNodeId : "",
        assets: Array.isArray(raw.assets) ? raw.assets.filter(isAsset) : [],
        shots: Array.isArray(raw.shots) ? raw.shots.filter(isShot).map(normalizeProduceShot) : [],
        episodes: Array.isArray(raw.episodes) ? raw.episodes.filter(isEpisode) : [],
        episodeSource: typeof raw.episodeSource === "string" ? raw.episodeSource : "",
        episodeNodeId: typeof raw.episodeNodeId === "string" ? raw.episodeNodeId : "",
        assetsConfirmed: raw.assetsConfirmed === true,
        videoMergeMode: raw.videoMergeMode === "shots" ? "shots" : "seconds",
        shotsPerVideo: normalizeProduceMergeShots(raw.shotsPerVideo),
        secondsPerVideo: normalizeProduceMergeSeconds(raw.secondsPerVideo),
        videoRatio: normalizeProduceVideoRatio(raw.videoRatio),
        videoLayoutKey: typeof raw.videoLayoutKey === "string" ? raw.videoLayoutKey : "",
        selectedVideoGroupKeys: Array.isArray(raw.selectedVideoGroupKeys) ? raw.selectedVideoGroupKeys.filter((key): key is string => typeof key === "string") : [],
        styleTemplateId: typeof raw.styleTemplateId === "string" ? raw.styleTemplateId : "",
        textModel: typeof raw.textModel === "string" ? raw.textModel : "",
        imageModel: typeof raw.imageModel === "string" ? raw.imageModel : "",
        videoModel: typeof raw.videoModel === "string" ? raw.videoModel : "",
        includeBlockingPrompt: raw.includeBlockingPrompt !== false,
        optimizeScript: raw.optimizeScript !== false,
        scriptSeconds: normalizeProduceScriptSeconds(raw.scriptSeconds),
        reviewNotes: readProduceReviewNotes(raw.reviewNotes),
        reviewPlan: readProduceReviewPlan(raw.reviewPlan),
    };
}

function isAsset(value: unknown): value is ProduceWorkflowAsset {
    if (!value || typeof value !== "object") return false;
    const item = value as ProduceWorkflowAsset;
    return (item.role === "character" || item.role === "scene" || item.role === "prop") && Boolean(String(item.title || "").trim()) && Boolean(String(item.prompt || "").trim());
}

function isShot(value: unknown): value is ProduceWorkflowShot {
    if (!value || typeof value !== "object") return false;
    const item = value as ProduceWorkflowShot;
    return Number(item.no) > 0 && Boolean(String(item.prompt || "").trim());
}

function isEpisode(value: unknown): value is ProduceWorkflowEpisode {
    if (!value || typeof value !== "object") return false;
    const item = value as ProduceWorkflowEpisode;
    return Number(item.no) > 0 && Boolean(String(item.script || "").trim());
}

/**
 * 分镜资产名只保留资产标题。
 * 写分镜时资产清单曾按「character / 胡景元」列出，模型会把这一整段写进 assetTitles；
 * 后面按标题比对时，这段前缀对不上已经生成的资产图。
 */
const PRODUCE_ASSET_IMAGE_EXT = /\.(?:png|jpe?g|webp|gif|bmp|svg)$/i;

export function normalizeProduceAssetTitle(value: string) {
    let text = String(value || "")
        .normalize("NFKC")
        .trim()
        .replace(/^[-*•]+\s*/, "")
        .replace(/^[「【“"]+/, "")
        .replace(/[」】”"]+$/, "")
        .trim()
        .replace(PRODUCE_ASSET_IMAGE_EXT, "")
        .trim();
    for (let index = 0; index < 2; index += 1) {
        const next = text.replace(/^(?:character|scene|prop|角色|人物|场景|道具)\s*(?:[/:：|｜]|[-—])\s*/i, "").trim();
        if (next === text) break;
        text = next;
    }
    return text.replace(/[（(](?:character|scene|prop|角色|人物|场景|道具)[）)]$/i, "").replace(PRODUCE_ASSET_IMAGE_EXT, "").trim();
}

/** 资产标题比对键：去掉角色前缀、图片后缀、空白和引号。 */
export function produceAssetMatchKey(value: string) {
    return normalizeProduceAssetTitle(value).replace(/[\s「」【】“”]/g, "").toLowerCase();
}

/** 角色名末尾的序号只表示同一角色的另一张图：角色2、角色3、角色453 都归到「角色」。 */
function stripProduceCharacterIndex(value: string) {
    const text = String(value || "").trim();
    const stripped = text.replace(/(?:[\s_\-—·・]*)\d+$/u, "").trim();
    return stripped || text;
}

function readProduceShotBlocking(row: Record<string, unknown> | ProduceWorkflowShot) {
    const record = row as Record<string, unknown>;
    return String(record.blocking || record.blocking_detail || record.blockingDetail || record["人物站位描述"] || record["人物站位"] || "").trim();
}

const PRODUCE_SHOT_FIELD_MARK = /(镜头|场景|主体|光线风格|光线|动作|时长|对白|角色音色|说话音色|旁白|现场环境声|现场音效|环境提示音|现场声|现场音|环境声|环境音|音效|切点)\s*[：:]/g;

function splitProduceShotSentences(text: string) {
    return String(text || "")
        .split(/(?<=[。！？\n])/)
        .map((item) => item.trim())
        .filter(Boolean);
}

function classifyProduceShotSentence(sentence: string) {
    const text = sentence.trim();
    if (/^(?:镜头|近景|中近景|中景|中远景|远景|大远景|全景|特写|大特写|机位)/.test(text) || /(?:机位|运镜|焦段|焦距|\d+\s*mm|推近|拉远|下摇|上摇|横移|跟拍|固定)/.test(text)) return "镜头";
    if (/(?:光线|光线风格|暖光|冷光|逆光|侧光|轮廓光|阴影|光源|罩灯|窗光)/.test(text)) return "光线风格";
    return "动作";
}

function readProduceShotFields(prompt: string) {
    const source = String(prompt || "").trim();
    PRODUCE_SHOT_FIELD_MARK.lastIndex = 0;
    const matches = [...source.matchAll(PRODUCE_SHOT_FIELD_MARK)];
    const fields = new Map<string, string>();
    const unlabeled: string[] = [];
    if (!matches.length) {
        if (source) unlabeled.push(source);
        return { fields, unlabeled: unlabeled.join("\n") };
    }
    const first = matches[0].index ?? 0;
    if (first > 0) unlabeled.push(source.slice(0, first).trim());
    for (let index = 0; index < matches.length; index += 1) {
        const match = matches[index];
        const start = (match.index ?? 0) + match[0].length;
        const end = index + 1 < matches.length ? (matches[index + 1].index ?? source.length) : source.length;
        const key = match[1] === "光线" ? "光线风格" : /^(?:现场|环境|音效)/.test(match[1]) ? "现场声" : match[1];
        const value = source.slice(start, end).trim();
        const previous = fields.get(key);
        fields.set(key, previous ? `${previous}\n${value}`.trim() : value);
    }
    return { fields, unlabeled: unlabeled.filter(Boolean).join("\n") };
}

function readProduceShotSeconds(prompt: string, seconds?: string) {
    const given = String(seconds || "").replace(/[^\d.]/g, "");
    if (given) return given;
    const labeled = String(prompt || "").match(/时长\s*[：:]?\s*(\d+(?:\.\d+)?)\s*秒/);
    return labeled?.[1] || "";
}

function stripProduceDurationClause(text: string) {
    return String(text || "")
        .replace(/时长\s*[：:]?\s*\d+(?:\.\d+)?\s*秒[。.]?/g, "")
        .replace(/[ \t]+\n/g, "\n")
        .trim();
}

/** 按分镜技能把镜头正文补成：镜头、时长、主体、光线风格、动作、对白、现场声、切点。不写视频模型行，也不编造原文没有的焦段。 */
export function completeProduceShotPrompt(prompt: string, assetTitles: readonly string[] = [], seconds?: string) {
    const source = stripProduceVideoModelLine(prompt);
    if (!source) return source;
    const { fields, unlabeled } = readProduceShotFields(source);
    const buckets = { 镜头: [] as string[], 光线风格: [] as string[], 动作: [] as string[] };
    for (const sentence of splitProduceShotSentences(unlabeled)) buckets[classifyProduceShotSentence(sentence)].push(sentence);
    const lens = stripProduceDurationClause([fields.get("镜头"), buckets.镜头.join("")].filter(Boolean).join(""));
    const light = stripProduceDurationClause([fields.get("光线风格"), buckets.光线风格.join("")].filter(Boolean).join(""));
    const action = stripProduceDurationClause([fields.get("动作"), buckets.动作.join("")].filter(Boolean).join(""));
    const mentioned = assetTitles.map((name) => String(name || "").trim()).filter((name) => name && source.includes(name));
    const subject = stripProduceDurationClause(fields.get("主体") || mentioned.join("、") || "这一镜画面中的人物");
    const dialogue = stripProduceDurationClause(fields.get("对白") || "无") || "无";
    const voice = stripProduceDurationClause(fields.get("角色音色") || fields.get("说话音色") || "");
    const sound = stripProduceDurationClause(fields.get("现场声") || "");
    const cut = stripProduceDurationClause(fields.get("切点") || "");
    const duration = readProduceShotSeconds(source, seconds);
    const scene = stripProduceDurationClause(fields.get("场景") || "");
    const lines = [
        `镜头：${lens || action || source}`,
        ...(scene ? [`场景：${scene}`] : []),
        ...(duration ? [`时长：${duration}秒`] : []),
        `主体：${subject}`,
        `光线风格：${light || "沿用本镜已写出的光线，不另加光源。"}`,
        `动作：${action || "人物保持当前姿态。"}`,
        `对白：${dialogue}`,
    ];
    if (voice) lines.push(`角色音色：${voice}`);
    if (fields.get("旁白")) lines.push(`旁白：${fields.get("旁白")}`);
    if (sound) lines.push(`现场声：${sound}`);
    if (cut) lines.push(`切点：${cut}`);
    return lines.join("\n");
}

/** 视频提示词只去掉镜头前面的视频模型说明，镜头段落留着。 */
export function stripProduceVideoModelLine(prompt: string) {
    return String(prompt || "")
        .replace(/(^|\n)\s*(?:现行|当前|默认)?\s*(?:画布)?\s*视频模型\s*[：:][^\n]*?(?=\s*镜头\s*[：:]|\n|$)/g, "$1")
        .replace(/[ \t]+\n/g, "\n")
        .replace(/\n{3,}/g, "\n\n")
        .trim();
}

function normalizeProduceShot(shot: ProduceWorkflowShot): ProduceWorkflowShot {
    const names = Array.isArray(shot.assetTitles) ? shot.assetTitles : [];
    const blocking = readProduceShotBlocking(shot);
    const episode = Number(shot.episode);
    return {
        ...shot,
        prompt: completeProduceShotPrompt(shot.prompt, names.map((name) => normalizeProduceAssetTitle(String(name || ""))).filter(Boolean), shot.seconds),
        assetTitles: names.map((name) => normalizeProduceAssetTitle(String(name || ""))).filter(Boolean),
        ...(blocking ? { blocking } : { blocking: undefined }),
        ...(episode > 0 ? { episode } : { episode: undefined }),
    };
}

/** 铺视频时把站位垫在镜头正文上面。没有站位的旧分镜保持原提示词。 */
export function withProduceShotBlocking(shot: ProduceWorkflowShot) {
    const blocking = String(shot.blocking || "").trim();
    const prompt = stripProduceVideoModelLine(String(shot.prompt || ""));
    if (!blocking) return prompt;
    if (prompt.includes(blocking) || prompt.includes("【人物站位】")) return prompt;
    return `【人物站位】\n${blocking}\n${prompt}`;
}

export function produceShotsMissingBlocking(shots: readonly ProduceWorkflowShot[]) {
    return shots.filter((shot) => !String(shot.blocking || "").trim()).map((shot) => shot.no);
}

/**
 * 铺视频时，把本段连上的角色、场景、道具图收成锁定表。
 * 对白说话人只收角色名，场景和道具不参与开口判断。
 */
export function collectProduceAssetImageLocks(
    assets: ReadonlyArray<{ id: string; role: ProduceWorkflowAsset["role"]; title: string }>,
    labels: ReadonlyMap<string, string>,
) {
    const locks: Array<{ name: string; label: string }> = [];
    const speakerNames: string[] = [];
    const locked = new Set<string>();
    for (const asset of assets) {
        const id = String(asset.id || "").trim();
        const label = id ? String(labels.get(id) || "").trim() : "";
        if (!id || !label || locked.has(id)) continue;
        locked.add(id);
        const names = new Set([asset.title, produceAssetOwnerKey(asset.title)].map((name) => String(name || "").trim()).filter(Boolean));
        for (const name of names) {
            locks.push({ name, label });
            if (asset.role === "character") speakerNames.push(name);
        }
    }
    return { locks, speakerNames };
}

/** 人物说的话用的引号对：遇到开引号就整段跳过，引号内不做资产锁定。 */
const PRODUCE_QUOTE_PAIRS: ReadonlyArray<readonly [string, string]> = [
    ["“", "”"],
    ["\"", "\""],
    ["「", "」"],
    ["『", "』"],
];
/** 引号内若残留旧资产锁定（`（锁定@图片2）` / `（@图片2）` / `（锁定@名字）` / `（锁定名字）`），一并清掉；不碰 `（小声）` 这类语气括号。 */
const PRODUCE_INLINE_ASSET_LOCK = /[（(](?:锁定@?[^）)]+|@[^）)]+)[）)]/g;
/** 名字后已有的锁定括号（含误写成 @名字 的旧式），统一纠正成 `（锁定@图片N）`。 */
const PRODUCE_EXISTING_ASSET_LOCK = /^[（(](?:锁定@[^）)]*|锁定[^）)]*|@[^）)]*)[）)]/;

/**
 * 铺视频时，人物站位和镜头正文里的角色名、场景名、道具名后面补上具体资产图。
 * 写成 `胡景元（锁定@图片1）`，编号与当前视频节点连着的参考图一致。已有锁定的名字不再叠一次。
 *
 * 🔴 人物说的话（引号内）**不做任何资产锁定**（用户 2026-12-31）：
 * 说话人 `**小静（锁定@图片3）**：“汪姐，这话我记着了。”` 里，说话人本身锁 @图片3，
 * 但引号里提到的「汪姐」不再补 `（锁定@图片2）`；旧文本里若已带锁定也一并剥掉。
 * 编号一律用 `@图片N`（引用的第几张图），不锁 `@名字`。
 */
export function lockProduceCharacterMentions(text: string, locks: ReadonlyArray<{ name: string; label: string }>) {
    const source = String(text || "");
    if (!source || !locks.length) return source;
    const labelByName = new Map<string, string | null>();
    for (const item of locks) {
        const name = String(item.name || "").trim();
        const label = String(item.label || "").trim().replace(/^@/, "");
        if (!name || !label) continue;
        const existing = labelByName.get(name);
        if (existing === undefined) labelByName.set(name, label);
        else if (existing !== label) labelByName.set(name, null);
    }
    const ordered = [...labelByName.entries()]
        .filter((entry): entry is [string, string] => Boolean(entry[0]) && typeof entry[1] === "string")
        .map(([name, label]) => ({ name, label }))
        .sort((a, b) => Array.from(b.name).length - Array.from(a.name).length);
    if (!ordered.length) return source;
    let out = "";
    let index = 0;
    while (index < source.length) {
        const open = source.charAt(index);
        // 人物说的话：整段引号原样输出（只清掉残留的资产锁定），不锁里面提到的任何人名 / 资产名。
        const quote = PRODUCE_QUOTE_PAIRS.find(([start]) => start === open);
        if (quote) {
            const [start, endMark] = quote;
            const end = source.indexOf(endMark, index + 1);
            if (end >= 0) {
                const inner = source.slice(index + 1, end).replace(PRODUCE_INLINE_ASSET_LOCK, "");
                out += `${start}${inner}${endMark}`;
                index = end + 1;
                continue;
            }
        }
        if (open === "（" || open === "(") {
            const close = open === "（" ? "）" : ")";
            const end = source.indexOf(close, index + 1);
            if (end >= 0) {
                out += source.slice(index, end + 1);
                index = end + 1;
                continue;
            }
        }
        const hit = ordered.find((candidate) => source.startsWith(candidate.name, index));
        if (!hit) {
            out += source.charAt(index);
            index += 1;
            continue;
        }
        const afterName = index + hit.name.length;
        const existingLock = source.slice(afterName).match(PRODUCE_EXISTING_ASSET_LOCK);
        if (existingLock) {
            out += `${hit.name}（锁定@${hit.label}）`;
            index = afterName + existingLock[0].length;
            continue;
        }
        const next = source.charAt(afterName);
        if (next === "（" || next === "(") {
            out += hit.name;
            index = afterName;
            continue;
        }
        out += `${hit.name}（锁定@${hit.label}）`;
        index = afterName;
    }
    return out;
}

function wrapProduceSpokenText(value: string) {
    const trimmed = String(value || "")
        .trim()
        .replace(/^\*+/, "")
        .replace(/\*+$/, "")
        .trim();
    if (!trimmed || /^(?:无|无对白|无台词|无旁白)[。.]?$/.test(trimmed)) return trimmed;
    const inner = trimmed
        .replace(/^[“"「『]+/, "")
        .replace(/[”"」』]+$/, "")
        .replace(/^\*+/, "")
        .replace(/\*+$/, "")
        .trim();
    if (!inner || /^(?:无|无对白|无台词|无旁白)[。.]?$/.test(inner)) return inner || trimmed;
    return `“${inner}”`;
}

function isProduceShotParagraph(line: string) {
    const text = String(line || "")
        .trim()
        .replace(/^\*+/, "")
        .trim();
    return /^(?:镜头|主体|光线风格|光线|动作|焦距|焦段|运镜|景别|表演)\s*[：:]/.test(text) || /^(?:近景|中近景|中景|中远景|远景|大远景|全景|特写|大特写|机位|\d+\s*mm)(?:[，,。\s]|$)/.test(text);
}

const PRODUCE_SPOKEN_IN_BLOCKING = /(对白|旁白|现场环境声|现场音效|环境提示音|现场声|现场音|环境声|环境音|音效|切点)\s*[：:]/;

/** 站位里如果夹了对白或镜头句，拆回镜头正文，避免人物站位带着台词。 */
export function peelProduceBlockingSpeech(blocking: string, prompt: string) {
    const source = String(blocking || "").trim();
    const body = String(prompt || "").trim();
    const match = PRODUCE_SPOKEN_IN_BLOCKING.exec(source);
    if (!match || match.index == null) return { blocking: source, prompt: body };
    const head = source.slice(0, match.index).trim();
    const tail = source.slice(match.index).trim();
    const promptHasDialogue = /对白\s*[：:]/.test(body);
    const promptHasShot = /(?:镜头|焦距|焦段|主体|光线风格|动作)\s*[：:]|近景|中景|特写|\d+\s*mm/.test(body);
    let extra = "";
    if (!promptHasDialogue) extra = tail;
    else if (!promptHasShot) {
        const shotAt = tail.search(/(?:镜头|焦距|焦段|主体|光线风格|动作)\s*[：:]|近景|中景|特写|\d+\s*mm/);
        extra = shotAt >= 0 ? tail.slice(shotAt).trim() : "";
    }
    if (extra && body.includes(extra)) extra = "";
    return { blocking: head, prompt: extra ? `${body}\n${extra}`.trim() : body };
}

function splitProduceSpokenTail(value: string) {
    const text = String(value || "").trim();
    const matched = text.match(/^([\s\S]*?[。！？…])\s*([\s\S]+)$/);
    if (!matched) return { spoken: text.replace(/\*+$/, "").trim(), rest: "" };
    const rest = matched[2].trim();
    if (!isProduceShotParagraph(rest)) return { spoken: text.replace(/\*+$/, "").trim(), rest: "" };
    return { spoken: matched[1].replace(/\*+$/, "").trim(), rest };
}

function takeProduceSpokenBody(source: string, bodyStart: number, sectionEnd: number, names: readonly string[], dialogue: boolean) {
    const slice = source.slice(bodyStart, sectionEnd);
    const lines = slice.split("\n");
    const kept: string[] = [];
    let consumed = 0;
    let rest = "";
    for (let index = 0; index < lines.length; index += 1) {
        const line = lines[index];
        const trimmed = line.trim().replace(/^\*+|\*+$/g, "").trim();
        const lineLength = line.length + (index < lines.length - 1 ? 1 : 0);
        if (!trimmed) {
            if (kept.length) break;
            consumed += lineLength;
            continue;
        }
        const speaker = dialogue ? matchProduceSpeakerAt(trimmed, 0, names) : null;
        if (kept.length && (isProduceShotParagraph(trimmed) || (dialogue && !speaker && !/^[“"「『]/.test(trimmed)))) break;
        if (!kept.length && dialogue && !speaker && isProduceShotParagraph(trimmed)) break;
        const split = splitProduceSpokenTail(speaker ? trimmed.slice(speaker.length) : trimmed);
        kept.push(speaker ? `${trimmed.slice(0, speaker.length)}${split.spoken}` : split.spoken || trimmed);
        consumed += lineLength;
        if (split.rest) {
            rest = split.rest;
            break;
        }
    }
    return { body: kept.join("\n"), end: bodyStart + consumed, rest };
}

function matchProduceSpeakerAt(text: string, index: number, names: readonly string[]) {
    const slice = text.slice(index);
    const wrapped = slice.match(/^\*+/);
    const star = wrapped?.[0].length || 0;
    const body = slice.slice(star);
    const ordered = [...names].filter(Boolean).sort((a, b) => Array.from(b).length - Array.from(a).length);
    for (const name of ordered) {
        if (!body.startsWith(name)) continue;
        const tail = body.slice(name.length).match(/^(?:（[^）]*）|\([^)]*\))?\s*\**\s*[：:]/);
        if (!tail) continue;
        const lock = body.slice(name.length).match(/^(?:（[^）]*）|\([^)]*\))/)?.[0] || "";
        return { label: `${name}${lock}`, length: star + name.length + tail[0].length };
    }
    const generic = body.match(/^([^\s：:，,。！？；;“”"「」『』*]{1,16}(?:（[^）]*）|\([^)]*\))?)\s*\**\s*[：:]/);
    if (!generic) return null;
    const bare = generic[1].replace(/（.*$/, "").replace(/\(.*$/, "");
    if (/^(?:现场环境声|现场声|现场音效|现场音|环境提示音|环境声|环境音|时长|切点|音效|镜头|主体|光线风格|光线|动作|对白|旁白)$/.test(bare)) return null;
    return { label: generic[1], length: star + generic[0].length };
}

function formatProduceSpeakerLine(label: string) {
    const bare = String(label || "").replace(/^\*+|\*+$/g, "").trim();
    const name = bare.replace(/（[^）]*）/g, "").replace(/\([^)]*\)/g, "").trim() || bare;
    if (!name) return "";
    // 资产锁定只认 `@图片N`（引用的第几张图），绝不写 `（锁定名字）` / `@名字`；
    // 已有的 `@图片N` 锁保留，没有则不加锁定括号（后续 lockProduceCharacterMentions 会补 @图片N）。
    const lock = bare.match(/[（(](?:锁定)?@[^）)]+[）)]/)?.[0] || "";
    return `**${name}${lock}**`;
}

function findNextProduceSpeaker(text: string, from: number, names: readonly string[]) {
    for (let index = from + 1; index < text.length; index += 1) {
        const hit = matchProduceSpeakerAt(text, index, names);
        if (!hit) continue;
        const prev = text.charAt(index - 1);
        const known = names.some((name) => {
            if (!name) return false;
            const stars = text.slice(index).match(/^\*+/)?.[0].length || 0;
            return text.startsWith(name, index + stars);
        });
        if (known || /[。！？…\s”"」』]/.test(prev)) return index;
    }
    return text.length;
}

function quoteProduceDialogueBody(body: string, names: readonly string[]) {
    const leading = body.match(/^\s*/)?.[0] || "";
    const trailing = body.match(/\s*$/)?.[0] || "";
    const core = body.trim();
    if (!core || /^(?:无|无对白|无台词)[。.]?$/.test(core)) return body;
    let index = 0;
    let out = "";
    let matched = false;
    while (index < core.length) {
        while (/\s/.test(core.charAt(index))) index += 1;
        const speaker = matchProduceSpeakerAt(core, index, names);
        if (!speaker) break;
        matched = true;
        const line = `${formatProduceSpeakerLine(speaker.label)}：${wrapProduceSpokenText(core.slice(index + speaker.length, findNextProduceSpeaker(core, index + speaker.length, names)))}`;
        out += out ? `\n${line}` : line;
        index = findNextProduceSpeaker(core, index + speaker.length, names);
    }
    if (!matched) return `${leading}${wrapProduceSpokenText(core)}${trailing}`;
    if (index < core.length) out += core.slice(index);
    return `${leading}${out}${trailing}`;
}

function quoteProduceNarrationBody(body: string) {
    const core = body.trim();
    if (!core || /^(?:无|无旁白)[。.]?$/.test(core)) return core;
    const speaker = matchProduceSpeakerAt(core, 0, []);
    if (speaker) return `${formatProduceSpeakerLine(speaker.label)}：${wrapProduceSpokenText(core.slice(speaker.length))}`;
    return wrapProduceSpokenText(core);
}

function formatProduceDialogueBlock(body: string, names: readonly string[]) {
    const core = body.trim();
    if (!core || /^(?:无|无对白|无台词)[。.]?$/.test(core)) return core.replace(/[。.]$/, "") || "无";
    return quoteProduceDialogueBody(core, names).trim();
}

const PRODUCE_AMBIENCE_LABEL = "现场环境声|现场音效|环境提示音|现场声|现场音|环境声|环境音|音效";
const PRODUCE_SPOKEN_MARK = new RegExp(`(对白|旁白|${PRODUCE_AMBIENCE_LABEL}|切点)\\s*[：:]`, "g");
const PRODUCE_SECTION_MARK = new RegExp(`(对白|角色音色|说话音色|旁白|${PRODUCE_AMBIENCE_LABEL}|切点|镜头|主体|光线风格|光线|动作|时长)\\s*[：:]|时长\\s*\\d+(?:\\.\\d+)?\\s*秒`, "g");

function nextProduceSectionIndex(source: string, from: number) {
    PRODUCE_SECTION_MARK.lastIndex = from;
    const match = PRODUCE_SECTION_MARK.exec(source);
    return match ? match.index : source.length;
}

/** 铺视频时，对白、旁白和环境声各自单独起行，说话内容用 “” 隔开。 */
export function quoteProduceSpokenLines(text: string, speakerNames: readonly string[] = []) {
    const source = String(text || "");
    if (!source.trim()) return source;
    const names = [...new Set(speakerNames.map((name) => String(name || "").trim()).filter(Boolean))];
    const matches = [...source.matchAll(PRODUCE_SPOKEN_MARK)];
    if (!matches.length) return source;
    const chunks: string[] = [];
    let cursor = 0;
    for (const match of matches) {
        const start = match.index ?? 0;
        if (start < cursor) continue;
        const kept = source.slice(cursor, start).trim();
        if (kept) chunks.push(kept);
        const kind = match[1];
        const bodyStart = start + match[0].length;
        const sectionEnd = nextProduceSectionIndex(source, bodyStart);
        const spokenTake = kind === "切点" ? null : takeProduceSpokenBody(source, bodyStart, sectionEnd, names, kind === "对白");
        const cutEnd = kind === "切点" ? source.indexOf("\n", bodyStart) : -1;
        const bodyEnd = spokenTake ? spokenTake.end : cutEnd >= 0 ? Math.min(sectionEnd, cutEnd) : sectionEnd;
        const body = spokenTake ? spokenTake.body : source.slice(bodyStart, bodyEnd);
        if (kind === "对白") {
            const core = body.trim();
            if (!core || /^(?:无|无对白|无台词)[。.]?$/.test(core)) {
                chunks.push("对白：无。");
            } else {
                const dialogue = formatProduceDialogueBlock(body, names);
                chunks.push(dialogue ? `对白：\n${dialogue}` : "对白：");
            }
        } else if (kind === "旁白") {
            const narration = quoteProduceNarrationBody(body);
            chunks.push(narration ? `旁白：\n${narration}` : "旁白：");
        } else if (kind === "切点") {
            const cut = body.trim();
            chunks.push(cut ? `切点：${cut}` : "切点：");
        } else {
            const sound = body.trim();
            chunks.push(sound ? `现场环境声：${sound}` : "现场环境声：");
        }
        if (spokenTake?.rest) chunks.push(spokenTake.rest);
        cursor = bodyEnd;
    }
    const tail = source.slice(cursor).trim();
    if (tail) chunks.push(tail);
    return chunks.join("\n");
}

export function collectProduceWorkflowInputs(nodeId: string, nodes: CanvasNodeData[], connections: CanvasConnection[]): ProduceWorkflowInputs {
    const byId = new Map(nodes.map((node) => [node.id, node]));
    const texts: ProduceWorkflowInputs["texts"] = [];
    const images: ProduceWorkflowInputs["images"] = [];
    const videos: ProduceWorkflowInputs["videos"] = [];
    const audios: ProduceWorkflowInputs["audios"] = [];
    for (const connection of connections) {
        if (connection.toNodeId !== nodeId) continue;
        const source = byId.get(connection.fromNodeId);
        if (!source) continue;
        if (source.type === CanvasNodeType.Text) {
            const content = String(source.metadata?.content || source.metadata?.prompt || "").trim();
            if (content) texts.push({ id: source.id, title: source.title || "文本", content });
        } else if (source.type === CanvasNodeType.Chat) {
            const content = lastAssistantText(source);
            if (content) texts.push({ id: source.id, title: source.title || "对话", content });
        } else if (source.type === CanvasNodeType.Image || source.type === CanvasNodeType.Annotate) {
            const url = String(source.metadata?.content || "").trim();
            if (url) images.push({ id: source.id, title: source.title || "图片", url });
        } else if (source.type === CanvasNodeType.Video) {
            const url = String(source.metadata?.content || "").trim();
            if (url) videos.push({ id: source.id, title: source.title || "视频", url });
        } else if (source.type === CanvasNodeType.Audio) {
            const ready = String(source.metadata?.content || source.metadata?.storageKey || "").trim();
            if (ready) audios.push({ id: source.id, title: source.title || "音频" });
        }
    }
    return { texts, images, videos, audios };
}

/** 音频标题归一成角色名：认音频后缀、裸名、「角色的音色」，以及角色23 这类同一角色的序号。 */
export function produceVoiceOwner(title: string) {
    const base = scriptVoiceBaseName(title);
    if (!base) return "";
    return produceAssetOwnerKey(base) || base;
}

function sameProduceVoiceOwner(voiceOwner: string, speaker: string) {
    const left = produceAssetMatchKey(voiceOwner);
    const right = produceAssetMatchKey(produceVoiceOwner(speaker) || produceAssetOwnerKey(speaker) || speaker);
    return Boolean(left && right && left === right);
}

/** 角色音色：音频节点按标题认人。配乐不按人物音色挂。同一角色只允许一条。 */
export function collectProduceVoices(audios: ProduceWorkflowInputs["audios"]): ProduceWorkflowVoice[] {
    const voices: ProduceWorkflowVoice[] = [];
    const seen = new Map<string, string>();
    for (const audio of audios) {
        if (isScriptGlobalAudioTitle(audio.title)) continue;
        const owner = produceVoiceOwner(audio.title);
        if (!owner) continue;
        const key = produceAssetMatchKey(owner) || owner.toLowerCase();
        const previous = seen.get(key);
        if (previous) throw new Error(`角色「${owner}」连了多条音色（${previous}、${audio.title}），请只保留一条。`);
        seen.set(key, audio.title);
        voices.push({ id: audio.id, title: audio.title, owner });
    }
    return voices;
}

/**
 * 铺视频链路的角色音色候选：从**整张画布**收集有内容的音频节点，按标题认角色名，
 * 而不只限直接连进出片工作流节点的那一批（角色音频常散落在画布上、连在资产图或角色旁）。
 * 连进工作流的音频优先；同一角色只保留一条（不抛错，避免画布上多条同名音频打断整条铺链路）；
 * 配乐标题不进音色列。
 */
export function collectCanvasProduceVoices(
    nodes: CanvasNodeData[],
    connectedAudios: ProduceWorkflowInputs["audios"] = [],
): ProduceWorkflowVoice[] {
    const candidates: ProduceWorkflowInputs["audios"] = [];
    const seenIds = new Set<string>();
    const add = (id: string, title: string) => {
        if (seenIds.has(id)) return;
        seenIds.add(id);
        candidates.push({ id, title });
    };
    for (const audio of connectedAudios) add(audio.id, audio.title);
    for (const node of nodes) {
        if (node.type !== CanvasNodeType.Audio) continue;
        const ready = String(node.metadata?.content || node.metadata?.storageKey || "").trim();
        if (!ready) continue;
        add(node.id, node.title || "音频");
    }
    const voices: ProduceWorkflowVoice[] = [];
    const byOwner = new Map<string, ProduceWorkflowVoice>();
    for (const audio of candidates) {
        if (isScriptGlobalAudioTitle(audio.title)) continue;
        const owner = produceVoiceOwner(audio.title);
        if (!owner) continue;
        const key = produceAssetMatchKey(owner) || owner.toLowerCase();
        if (byOwner.has(key)) continue;
        const voice: ProduceWorkflowVoice = { id: audio.id, title: audio.title, owner };
        byOwner.set(key, voice);
        voices.push(voice);
    }
    return voices;
}

/**
 * 这一段该挂哪些音色：只认本段分镜里开口的角色。
 * 说话人写成「角色名：」或「角色名说：」即可。音频标题可以是角色名、「角色名的音色」，或角色23 这类同一角色的序号。
 */
export function planProduceGroupVoices(shots: ProduceWorkflowShot[], assets: ProduceWorkflowAsset[], voices: ProduceWorkflowVoice[]): ProduceWorkflowVoice[] {
    if (!voices.length) return [];
    const speakers = new Set<string>();
    const characterNames = assets.filter((asset) => asset.role === "character").map((asset) => produceAssetOwnerKey(asset.title) || asset.title);
    for (const shot of shots) {
        const text = `${shot.title}\n${shot.prompt}`;
        for (const speaker of parseScriptDialogueSpeakers(text)) speakers.add(speaker);
        for (const name of characterNames) {
            if (dialogueMentionsSpeakerName(text, name)) speakers.add(name);
        }
        for (const voice of voices) {
            if (dialogueMentionsSpeakerName(text, voice.owner)) speakers.add(voice.owner);
        }
    }
    return voices.filter((voice) =>
        [...speakers].some(
            (speaker) =>
                sameProduceVoiceOwner(voice.owner, speaker) ||
                isSameScriptVoiceByName(voice.title, speaker) ||
                isSameScriptVoiceByName(voice.owner, speaker),
        ),
    );
}

export function formatProduceVoiceBinding(label: string, owner: string) {
    return `${label}（${owner}的音色参考），锁定音色、语气与语速，口型与台词同步。`;
}

const PRODUCE_VOICE_LINE = /^(\s*(?:角色音色|说话音色)\s*[：:]\s*)(.*)$/;

/**
 * 铺视频节点时按「该角色有没有连声音节点」处理提示词里的「角色音色：」文字描述：
 * - 连了声音节点的说话角色：删掉其音色描述（音色已由「参考音色：」里的音色锁定信息给出，
 *   再留一段文字描述反而会和参考音频打架）；
 * - 没连声音节点的说话角色：保留其年纪与音色描述，让模型按描述发声。
 * 所有说话角色都没连声音节点时原行保留；全都连了则整行删掉。
 */
export function filterProduceVoiceDescriptions(prompt: string, voices: ReadonlyArray<{ owner: string }>) {
    const source = String(prompt || "");
    if (!source || !voices.length) return source;
    const linkedKeys = new Set<string>();
    for (const voice of voices) {
        const owner = String(voice.owner || "").trim();
        if (!owner) continue;
        for (const key of [produceAssetMatchKey(owner), produceAssetMatchKey(produceAssetOwnerKey(owner))]) {
            if (key) linkedKeys.add(key);
        }
    }
    if (!linkedKeys.size) return source;
    const out: string[] = [];
    for (const line of source.split("\n")) {
        const match = PRODUCE_VOICE_LINE.exec(line);
        if (!match) {
            out.push(line);
            continue;
        }
        const kept = match[2]
            .split(/[｜|;；\n]+/)
            .map((entry) => entry.trim())
            .filter(Boolean)
            .filter((entry) => {
                const name = entry.split(/[：:]/)[0]?.replace(/[（(][^）)]*[）)]/g, "").trim() || "";
                const keys = [produceAssetMatchKey(name), produceAssetMatchKey(produceAssetOwnerKey(name))].filter(Boolean);
                return !keys.some((key) => linkedKeys.has(key));
            });
        if (kept.length) out.push(`角色音色：${kept.join("｜")}`);
    }
    return out.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

/** 从镜头正文的「角色音色：」行收集每个说话角色的年纪与音色文字描述，按角色去重。 */
export function collectProduceVoiceDescriptions(prompt: string): Array<{ owner: string; description: string }> {
    const source = String(prompt || "");
    const collected = new Map<string, { owner: string; description: string }>();
    for (const line of source.split("\n")) {
        const match = PRODUCE_VOICE_LINE.exec(line);
        if (!match) continue;
        for (const entry of match[2].split(/[｜|;；\n]+/).map((item) => item.trim()).filter(Boolean)) {
            const colon = entry.search(/[：:]/);
            if (colon <= 0) continue;
            const owner = entry.slice(0, colon).replace(/[（(][^）)]*[）)]/g, "").trim();
            const description = entry.slice(colon + 1).replace(/[。.\s]+$/u, "").trim();
            if (!owner || !description) continue;
            const key = produceAssetMatchKey(produceAssetOwnerKey(owner)) || owner.toLowerCase();
            if (!collected.has(key)) collected.set(key, { owner, description });
        }
    }
    return [...collected.values()];
}

/** 剥离正文里所有「角色音色：」行：音色已统一提到首段「参考音色：」，不再散落在每镜对话里。 */
export function stripProduceVoiceDescriptions(prompt: string) {
    const source = String(prompt || "");
    if (!source) return source;
    const out = source.split("\n").filter((line) => !PRODUCE_VOICE_LINE.test(line));
    return out.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

/**
 * 首段「参考音色：」的所有音色行：
 * - 有音色音频的角色：参考音频的音色锁定；
 * - 没有音频参考的说话角色：摘出分镜里的年纪与音色文字描述，写成「角色音色：<角色>（锁定@图片N）：<描述>」。
 */
export function buildProduceVoiceReferenceLines(input: {
    prompt: string;
    voices: ReadonlyArray<{ owner: string; id: string }>;
    audioLabels: ReadonlyMap<string, string>;
    assetLocks: ReadonlyArray<{ name: string; label: string }>;
}) {
    const audioLines: string[] = [];
    const linkedKeys = new Set<string>();
    for (const voice of input.voices) {
        const label = input.audioLabels.get(voice.id);
        if (!label) throw new Error(`角色「${voice.owner}」的音色缺少有效音频或连线，请检查后重新铺视频链路。`);
        audioLines.push(formatProduceVoiceBinding(label, voice.owner));
        const owner = String(voice.owner || "").trim();
        if (!owner) continue;
        for (const key of [produceAssetMatchKey(produceAssetOwnerKey(owner)), produceAssetMatchKey(owner)]) {
            if (key) linkedKeys.add(key);
        }
    }
    const lockByOwner = new Map<string, string>();
    for (const item of input.assetLocks) {
        const label = String(item.label || "").replace(/^@/, "").trim();
        if (!label) continue;
        for (const name of [item.name, produceAssetOwnerKey(item.name)]) {
            const key = produceAssetMatchKey(name);
            if (key) lockByOwner.set(key, label);
        }
    }
    const textLines = collectProduceVoiceDescriptions(input.prompt)
        .filter(({ owner }) => {
            const keys = [produceAssetMatchKey(produceAssetOwnerKey(owner)), produceAssetMatchKey(owner)].filter(Boolean);
            return !keys.some((key) => linkedKeys.has(key));
        })
        .map(({ owner, description }) => {
            const key = produceAssetMatchKey(produceAssetOwnerKey(owner)) || produceAssetMatchKey(owner);
            const label = key ? lockByOwner.get(key) : undefined;
            return `角色音色：${label ? `${owner}（锁定@${label}）` : owner}：${description}。`;
        });
    return [...audioLines, ...textLines];
}

export function extractJsonObject(raw: string): unknown {
    const text = String(raw || "").trim();
    if (!text) return null;
    const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
    const body = (fenced?.[1] || text).trim();
    const start = body.indexOf("{");
    const end = body.lastIndexOf("}");
    if (start < 0 || end <= start) return null;
    try {
        return JSON.parse(body.slice(start, end + 1));
    } catch {
        return null;
    }
}

export function parseProduceAssets(raw: string): ProduceWorkflowAsset[] {
    const data = extractJsonObject(raw) as { assets?: unknown } | null;
    const list = Array.isArray(data?.assets) ? data.assets : [];
    const parsed = list
        .map((item) => {
            const row = item as Record<string, unknown>;
            const role = row.role === "scene" || row.role === "prop" ? row.role : "character";
            const title = String(row.title || "").trim();
            const prompt = String(row.prompt || "").trim();
            const fallbackSize = role === "scene" ? "16:9" : "9:16";
            const size = String(row.size || fallbackSize).trim() || fallbackSize;
            return { role, title, prompt, size } satisfies ProduceWorkflowAsset;
        })
        .filter((item) => item.title && item.prompt);
    return collapseProduceAssets(parsed);
}

export function parseProduceShots(raw: string, limit = 24): ProduceWorkflowShot[] {
    const data = extractJsonObject(raw) as { shots?: unknown } | null;
    const list = Array.isArray(data?.shots) ? data.shots : [];
    return list
        .map((item, index) => {
            const row = item as Record<string, unknown>;
            const no = Number(row.no) > 0 ? Number(row.no) : index + 1;
            const title = String(row.title || `镜头${no}`).trim();
            const seconds = String(row.seconds || "5").trim() || "5";
            const names = Array.isArray(row.assetTitles) ? row.assetTitles : typeof row.assetTitles === "string" ? row.assetTitles.split(/[,，、;；\n]/) : [];
            const assetTitles = names.map((name) => normalizeProduceAssetTitle(String(name || ""))).filter(Boolean);
            const prompt = completeProduceShotPrompt(String(row.prompt || ""), assetTitles, seconds);
            const blocking = readProduceShotBlocking(row);
            const episode = Number(row.episode) > 0 ? Number(row.episode) : undefined;
            return { no, title, prompt, seconds, assetTitles, ...(blocking ? { blocking } : {}), ...(episode ? { episode } : {}) } satisfies ProduceWorkflowShot;
        })
        .filter((item) => item.prompt)
        .slice(0, Math.max(1, limit));
}

export function parseProduceEpisodes(raw: string): ProduceWorkflowEpisode[] {
    const data = extractJsonObject(raw) as { episodes?: unknown } | null;
    const list = Array.isArray(data?.episodes) ? data.episodes : [];
    return list
        .map((item, index) => {
            const row = item as Record<string, unknown>;
            const no = Number(row.no) > 0 ? Number(row.no) : index + 1;
            const title = String(row.title || `第${no}集`).trim() || `第${no}集`;
            const script = String(row.script || "").trim();
            return { no, title, script } satisfies ProduceWorkflowEpisode;
        })
        .filter((item) => item.script);
}

export function formatProduceEpisodePlan(episodes: ProduceWorkflowEpisode[]) {
    return episodes.map((episode) => `${episode.title}\n${episode.script}`).join("\n\n");
}

export function buildProduceEpisodeSplitMessages(script: string, episodeCount: number) {
    const count = Math.max(2, Math.round(episodeCount) || 2);
    return [
        {
            role: "system" as const,
            content: [
                "你是画布出片工作流的分集编辑。只输出 JSON，不要解释。",
                '格式：{"episodes":[{"no":1,"title":"第1集","script":"这一集完整剧本"}]}',
                `把剧本拆成 ${count} 集。在剧情转折或剪辑点切开，不要从一句对白中间切断。`,
                `每集按正文对白和动作估算，不超过 ${PRODUCE_SINGLE_EPISODE_SECONDS} 秒，也就是最多 24 镜。`,
                "各集都要能单独拍摄，人物、场景和前后因果要接得上。",
                "每集保留可拍的分场、动作和对白，不要改写成梗概。",
            ].join("\n"),
        },
        {
            role: "user" as const,
            content: `请拆成 ${count} 集。\n\n剧本：\n${script}`,
        },
    ];
}

export function buildProduceOptimizeScriptMessages(input: {
    brief: string;
    script: string;
    imageCount: number;
    videoTitles: string[];
    textModelLabel: string;
    scriptSeconds?: number;
}) {
    return [
        {
            role: "system" as const,
            content: [
                "你是画布出片工作流的剧本审稿。只根据用户给的原稿梳理逻辑并优化，不生图、不生视频。",
                "同时遵守本次已选的编剧与短剧技能。技能只用来把逻辑和可拍性改到位，不另起新故事，不改原稿结局。",
                "先找出原稿里不合理、前后对不上的地方：动机说不通、因果接不上、时间线冲突、人物行为前后不一致、场景或道具前后对不上、对白和已经交代的事实矛盾。",
                "然后只改这些逻辑问题。保留主要人物、题材、主线和原稿要的结局。不另起一条新故事，不改成另一集。",
                "改动只为让因果和人物行为成立。原稿已经合理的场次、事件和对白保持原样。",
                produceScriptDurationLine(input.scriptSeconds) ? `${produceScriptDurationLine(input.scriptSeconds)}为贴近这个总时长，可以收束或补足对白和动作，但不另起新故事，不改结局。` : "",
                "不要写人物站位。谁站在画面哪一侧、脸朝哪、机位轴线，留给后面的分镜。",
                "场景标题用「内/外 · 地点 · 时间」。对白写「角色：台词」。动作必须看得见、拍得出来。",
                "先输出「【逻辑梳理】」，逐条写不合理处和你怎么改。没有问题时写明原稿逻辑成立。",
                `再单独一行输出「${PRODUCE_OPTIMIZED_SCRIPT_MARK}」，这一行之后只写优化后的完整分场剧本。`,
                "不要输出注释，不要解释流程，不要提 LibTV / Higgsfield / Codex。",
            ]
                .filter(Boolean)
                .join("\n"),
        },
        {
            role: "user" as const,
            content: [
                input.brief.trim() ? `创作需求，只作语气参考，不得据此改成新故事：\n${input.brief.trim()}` : "",
                `原稿：\n${input.script.trim()}`,
                input.videoTitles.length ? `已接入参考视频：${input.videoTitles.join("、")}。参考片只帮助理解表演和场面，不得据此改情节。` : "",
                input.imageCount ? `已接入参考图 ${input.imageCount} 张，只作人物或场景参考，不得据此改情节。` : "",
                produceScriptDurationLine(input.scriptSeconds),
                `本步只用文本模型「${input.textModelLabel}」梳理并优化这份原稿。`,
            ]
                .filter(Boolean)
                .join("\n\n"),
        },
    ];
}

export function buildProduceScriptMessages(input: {
    brief: string;
    texts: ProduceWorkflowInputs["texts"];
    imageCount: number;
    videoTitles: string[];
    textModelLabel: string;
    scriptSeconds?: number;
}) {
    const linked = input.texts.map((item) => `【${item.title}】\n${item.content}`).join("\n\n");
    const totalSeconds = normalizeProduceScriptSeconds(input.scriptSeconds);
    const spansEpisodes = Boolean(totalSeconds && totalSeconds > PRODUCE_SINGLE_EPISODE_SECONDS);
    return [
        {
            role: "system" as const,
            content: [
                "你是画布出片工作流的编剧。只写可拍摄的中文分场剧本，不生图、不生视频。",
                spansEpisodes ? "写法同时遵守：主题立意、人物冲突、故事结构、分场、对白，以及短剧可拍格式。先按目标总时长写完整剧本，不要压成单集。" : "写法同时遵守：主题立意、人物冲突、故事结构、分场、对白，以及短剧单集可拍格式。",
                "场景标题用「内/外 · 地点 · 时间」。对白写「角色：台词」。动作必须看得见、拍得出来。",
                "有参考片时，先吸收光影、构图、表演、服化道节奏，再写新剧本，不要复述成片解说。",
                produceScriptDurationLine(input.scriptSeconds),
                "不要输出注释、不要解释流程、不要提 LibTV / Higgsfield / Codex。",
            ]
                .filter(Boolean)
                .join("\n"),
        },
        {
            role: "user" as const,
            content: [
                `创作需求：\n${input.brief.trim() || (spansEpisodes ? "（未填写，请根据连线材料按目标总时长写剧本）" : "（未填写，请根据连线材料写一集短剧）")}`,
                linked ? `连线文本：\n${linked}` : "",
                input.videoTitles.length ? `已接入参考视频：${input.videoTitles.join("、")}。附图是参考片抽帧，请据此把握光影、构图、表演和服化道。` : "",
                input.imageCount ? `已接入参考图 ${input.imageCount} 张，请当作人物/场景参考。` : "",
                produceScriptDurationLine(input.scriptSeconds),
                `本步只用文本模型「${input.textModelLabel}」写剧本。`,
            ]
                .filter(Boolean)
                .join("\n\n"),
        },
    ];
}

const PRODUCE_ASSET_FORMAT_RULES = [
    "每个角色只出一条资产，title 只用角色名。禁止把同一个角色拆成定妆、半身、全身、三视图等多条。",
    "角色必须覆盖剧本里所有会露脸、开口或有动作的人物，不要只列主角和关键人物：凡是有名字、有台词、有互动、反复出场或推动情节的重要配角（亲属、搭档、对手、反派、长辈、手下等）都要各出一条角色资产。宁可多列一条有戏份的配角，也不要漏掉；只有无姓名、无台词、一闪而过的背景群演才不单列。",
    "角色 prompt 必须写成一张 9:16 角色设定图：上半部分是左右并排的两个半身视图，左边是正面半身定妆（胸部以上，脸大且清楚），右边是同一人的半身剧照（带电影感构图、光影和情绪氛围）；下半部分是同一人的全身三视图，从左到右依次为正面全身、侧面全身、背面全身，均从头到脚完整入画。同一人、同一套服装、浅灰背景，无文字无边框。",
    "场景按主要处所各出一条，size 用 16:9。title 只用干净的地点名（如「现代地下室」「老宅」「仓库」），不要加「内·」「外·」前缀，不要带任何时间段或天气词（如「日」「夜」「白天」「深夜」「日间」「雨夜」「黄昏」「·日」「·夜」），也不要带「场次 28-29」「第3场」这类场次编号。时间段和天气写进 prompt 的光线描述里，不要写进 title。",
    "场景不要拆得太细：同一处所的不同区域/角落（如正厅、卧室、走廊、门口、院子、楼梯、厨房）全部合在同一条场景里描述，不要每个区域各出一条；只列剧情实际发生的主要处所、宁少勿多，一般不超过 6~8 个。场景图必须写成一张 2x2 四拼图：左上正面，右上反打角度，左下俯视图，右下侧面。四格是同一个场景，同一处所只出一条，不要拆成多条资产。",
    "道具各出一条，size 用 9:16。道具图是一张竖版上下两视图：上半是纯正视图，平视看清正面外形；下半是透视图，看清体积和纵深。上下是同一件道具，材质、颜色、比例一致。不要四拼、不要四宫格、不要侧面俯视反打，不要三视图。画面中不要出现人物、人手或人脸。",
    "每条资产只写这一条自己的画面。不同角色必须分开写，禁止把多个角色写进同一条 prompt。",
    "提示词按当前画布默认生图模型来写，不要写死 Midjourney / Seedream / LibTV。",
].join("\n");

export function buildProduceAssetMessages(input: { brief: string; script: string; imageModelLabel: string }) {
    return [
        {
            role: "system" as const,
            content: [
                "你是画布出片工作流的资产提示词整理员。只输出 JSON，不要解释。",
                '格式：{"assets":[{"role":"character|scene|prop","title":"资产名","prompt":"生图提示词","size":"9:16或16:9"}]}',
                PRODUCE_ASSET_FORMAT_RULES,
            ].join("\n"),
        },
        {
            role: "user" as const,
            content: `需求：\n${input.brief}\n\n剧本：\n${input.script}\n\n默认生图模型：${input.imageModelLabel}`,
        },
    ];
}

/** 补充资产提示词：对照剧本与现有资产，筛查遗漏的重要/稍重要角色和道具，输出「原有 + 新增」的完整 JSON。 */
export function buildProduceSupplementAssetMessages(input: { brief: string; script: string; assets: ProduceWorkflowAsset[]; imageModelLabel: string }) {
    return [
        {
            role: "system" as const,
            content: [
                "你是画布出片工作流的资产补全员，只做筛查和补充，不改写已有资产。只输出 JSON，不要解释。",
                '格式：{"assets":[{"role":"character|scene|prop","title":"资产名","prompt":"生图提示词","size":"9:16或16:9"}]}',
                "把「现有资产」里的每一条原样保留在输出中，title、prompt、size、role 都不要改；在此基础上有遗漏才追加新条目。",
                "逐句核对剧本，筛查现有资产里是否缺失重要或稍微重要的角色、场景与道具：凡是有名字、有台词、有互动、反复出场、推动情节或剧情里明确需要出现的关键道具都要补上；只有无姓名、无台词、一闪而过的背景群演与纯装饰物件才不单列。宁可多补一条有戏份的，也不要漏。",
                "场景按主要处所核对：剧本里实际发生的主要处所（不是每个区域/角落），凡现有资产里没有对应场景（role 为 scene）的才补一条，标题只用干净地点名（如「现代地下室」「仓库」，不加「内·」「外·」前缀、不带任何时间段或天气词如「日」「夜」「白天」「深夜」「日间」「雨夜」「黄昏」、不带场次编号），size 用 16:9、2x2 四拼；同一处所的不同区域全合在一条里，只列主要处所、宁少勿多，一般不超过 6~8 个场景资产。",
                "已存在的资产不要重复输出，同一角色/场景/道具只保留一条。",
                PRODUCE_ASSET_FORMAT_RULES,
            ].join("\n"),
        },
        {
            role: "user" as const,
            content: `需求：\n${input.brief}\n\n剧本：\n${input.script}\n\n现有资产：\n${JSON.stringify({ assets: input.assets })}\n\n默认生图模型：${input.imageModelLabel}`,
        },
    ];
}

export function buildProduceShotMessages(input: { brief: string; script: string; assets: ProduceWorkflowAsset[]; videoModelLabel: string; episodeLabel?: string; episodeTotal?: number; episodeNo?: number }) {
    const assetLines = input.assets
        .map((item) => {
            const role = item.role === "scene" ? "场景" : item.role === "prop" ? "道具" : "角色";
            return `- ${item.title}（${role}）`;
        })
        .join("\n");
    return [
        {
            role: "system" as const,
            content: [
                "你是画布出片工作流的分镜导演。只输出 JSON，不要解释。",
                '格式：{"shots":[{"no":1,"title":"镜头1","prompt":"视频提示词","blocking":"人物站位描述","seconds":"5","assetTitles":["资产名"]}]}',
                "每镜写清表演、走位、场景、焦段、光影、运镜、时长和切点。",
                "每镜 prompt 必须按行写全这些标签，缺一不可：镜头、场景、时长、主体、光线风格、动作、对白、现场声、切点。",
                "场景一行写本镜所在处所，必须从已确认资产的场景名里原样挑一个干净地点名（如「现代地下室」「仓库」），不要自行加「内·」「外·」前缀、不要带任何时间段或天气词（如「日」「夜」「白天」「深夜」「黄昏」），也不要带场次编号。",
                "每镜 blocking 开头的第一句也写明这个干净地点名（与「场景：」行一致），让场景图能准确对上本镜并连进视频链路。",
                "每镜若有人开口说话，必须另写一行「角色音色：」，逐个写清每个说话角色说话时的年纪与音色，写成「角色名：年纪与音色描述」（如「胡景元：四十多岁男声，音色低沉温厚，语速偏慢」）；多个说话角色用「｜」分隔。没有人说话就不写这一行。",
                "时长单独一行，放在主体上面，写成「时长：6秒」，秒数与这一镜的 seconds 一致。",
                "镜头一行写景别、焦段和机位运镜，例如「镜头：近景，85mm，机位在案侧，固定」。焦段要写出具体毫米数。",
                "主体写这一镜画面里的人和关键物件。光线风格写光源和落光。动作写看得见的表演节拍。",
                "没有人说话时写「对白：无」。没有现场声时写「现场声：无」。切点写这一镜结束时停在哪。",
                "prompt 示例：\n镜头：近景，85mm，机位在案侧，固定。\n时长：6秒。\n主体：胡景元。\n光线风格：窗光切在半边脸上。\n动作：胡景元抬眼看向画面右侧。\n对白：胡景元：明夜子时交割。\n角色音色：胡景元：四十多岁男声，音色低沉温厚，语速偏慢。\n现场声：纸页轻响。\n切点：抬眼停住。",
                "每镜必须另写 blocking，内容是这一镜的人物站位描述。prompt 里不要再重复整段站位。",
                "blocking 写成一整段连贯文字，不要拆成清单。写法：场景类型，日或夜，主要家具与朝向、贴哪面墙；光源从哪来、落在哪。然后逐个写人物：画面左或右或中、前中后景、身体朝向、脸朝哪、手里的东西或正在做的动作。再写机位轴线，始终谁在画面左、谁在画面右；越肩或反打方向；门窗在哪面墙。",
                "同场景第一镜写全空间底子、人物位置和轴线，约 150 到 260 字。后续镜段首写「承接上一镜，轴线仍为…」，未移动的人写「仍在…」，移动的人写「从…移到…」。左右归属不要对调。只有剧情明确换边时才改轴线，并写明原因。",
                "blocking 不写长相与穿着。角色长相和这套衣服已由资产图锁定。",
                "对白写成「角色名：台词」。没有人说话时写「对白：无」。",
                "提示词只保留剧本对白和现场声，禁止配乐、BGM、歌曲、哼唱、旁白和额外台词。",
                "assetTitles 只能写已确认资产名本身，例如「胡景元」，不要写 character / 角色 / 场景 / 道具前缀。",
                "视频提示词里不要写视频模型名称，也不要写「现行画布视频模型」「当前画布视频模型」这类行。",
                "单镜建议 4 到 8 秒，总镜数按这一集剧本需要，最多 24 镜。",
                input.episodeLabel
                    ? [
                          `本剧共拆成 ${Math.max(1, Number(input.episodeTotal) || 1)} 集，现在只写${input.episodeLabel}（第 ${Math.max(1, Number(input.episodeNo) || 1)} 集）的分镜。`,
                          `必须把这一集剧本从头到尾全部剧情都写成镜头，覆盖每一场、每一段对白和动作，不得只写其中一集、一幕或开头几镜，也不要把另一集的情节写进来。`,
                          `这个 JSON 里每一镜都要带 "episode": ${Math.max(1, Number(input.episodeNo) || 1)} 字段。`,
                      ].join("\n")
                    : "必须把剧本从头到尾全部剧情都写成镜头，覆盖每一场、每一段对白和动作，不得只写开头或其中一段。",
            ]
                .filter(Boolean)
                .join("\n"),
        },
        {
            role: "user" as const,
            content: `需求：\n${input.brief}\n\n${input.episodeLabel ? `${input.episodeLabel}剧本（共 ${Math.max(1, Number(input.episodeTotal) || 1)} 集，本轮只写这一集，务必写全这一集的全部镜头）` : "剧本（务必写全全部镜头）"}：\n${input.script}\n\n已确认资产：\n${assetLines}\n\n当前视频模型可接受的时长按画布默认来选。视频提示词里不要写模型名称。`,
        },
    ];
}

const CHARACTER_VIEW_TAIL =
    /(?:[\s·・\-—|/｜]*)(?:半身剧照|特写定妆|近景三视图|全身三视图|角色设定图?|定妆照?|半身照?|全身照?|三视图|剧照|特写|近景|半身|全身)$/u;

export function produceAssetOwnerKey(title: string) {
    const raw = normalizeProduceAssetTitle(title) || String(title || "").trim();
    const head = raw.split(/[·・\-—|/｜]/)[0]?.trim() || raw;
    const viewed = head.replace(CHARACTER_VIEW_TAIL, "").trim() || head || raw;
    return stripProduceCharacterIndex(viewed);
}

export function buildProduceCharacterSheetPrompt(name: string, appearance: string) {
    const detail = String(appearance || "").trim();
    return [
        `角色「${name}」设定图，竖版9:16构图，浅灰纯色背景。`,
        "画面上半部分左右并排两个半身视图：左边是正面半身定妆，胸部以上，脸要大且清楚，五官完整，发型清楚；右边是同一人的半身剧照，带电影感构图、戏剧化光影和情绪氛围。",
        "画面下半部分是同一人的全身三视图，从左到右依次为正面全身、侧面全身、背面全身，三个视图都从头到脚完整入画，双脚可见。",
        "所有视图必须是同一个人、同一套服装、同一发型、同一体型，禁止换脸，禁止多人。",
        detail ? `外形与服装：${detail}。` : "",
        "无文字，无边框，无水印。",
    ]
        .filter(Boolean)
        .join("");
}

function isCharacterSheetPrompt(prompt: string) {
    return /上半/.test(prompt) && /下半|全身/.test(prompt) && /侧面/.test(prompt) && /背面/.test(prompt) && /剧照/.test(prompt) && /设定图|角色设定/.test(prompt);
}

/** 旧版角色设定图提示词：上半只有正面半身、下半只有正面全身。 */
function isLegacyCharacterSheetPrompt(prompt: string) {
    return /上半/.test(prompt) && /下半|全身/.test(prompt) && /设定图|角色设定/.test(prompt);
}

/** 把旧版设定图提示词原地补成「上半加半身剧照、下半加侧/背全身」的新版，保留原有外形与服装描写。 */
function upgradeProduceCharacterSheetPrompt(prompt: string) {
    let next = prompt.replace(/[，,]?\s*禁止把正侧背横排成三视图[，,。；;]?/gu, "。");
    // 旧版「下半部分只有一个正面全身」与新版「正/侧/背三视图」冲突，先改掉这一句再补新增视图。
    if (!/正侧背|三视图/.test(next)) {
        next = next.replace(/画面下半部分(?:是)?同一人全身站立/gu, "画面下半部分是三视图");
    }
    next = next.replace(/[，,]+\s*。/gu, "。").replace(/。。+/gu, "。").trim();
    const additions = [
        /剧照/.test(next) ? "" : "画面上半部分除正面半身外，再增加一个同一人的半身剧照，带电影感构图、戏剧化光影和情绪氛围。",
        /侧面/.test(next) && /背面/.test(next) ? "" : "画面下半部分除正面全身外，再增加侧面全身和背面全身，均从头到脚完整入画、双脚可见。",
    ].filter(Boolean);
    if (!additions.length) return next;
    return `${next.replace(/[。\s]*$/u, "。")}${additions.join("")}`;
}

/** 资产总数上限：场景优先保底，再按角色、道具填充（2026-12-30 从 16 提到 30）。 */
export const PRODUCE_ASSET_MAX_COUNT = 30;

/** 场景标题里的时间/天气/内外修饰词（独立段时整段丢弃）。 */
const PRODUCE_SCENE_TIME_WORDS = "白天|白昼|日间|日里|夜里|夜晚|晚间|深夜|半夜|午夜|子夜|凌晨|拂晓|破晓|黎明|清晨|早晨|早上|上午|中午|正午|午后|下午|傍晚|黄昏|日落|日出|夜色|雨夜|雨天|雪夜|雪天|晴天|阴天|日景|夜景|夜|日|晨|昏";
const PRODUCE_SCENE_TITLE_MODIFIER = new RegExp(`^(?:内|外|内外|室内|室外|内景|外景|${PRODUCE_SCENE_TIME_WORDS})(?:光线|光|时分|时刻|照明)?$`);
/** 段内粘连的时间词（如「日间地下室」「仓库深夜时分」）：只在剥完仍留 ≥2 字地点时剥。 */
const PRODUCE_SCENE_TIME_AFFIX = PRODUCE_SCENE_TIME_WORDS.split("|")
    .filter((word) => word.length >= 2)
    .sort((a, b) => b.length - a.length)
    .join("|");
const PRODUCE_SCENE_TIME_HEAD = new RegExp(`^(?:${PRODUCE_SCENE_TIME_AFFIX})`);
const PRODUCE_SCENE_TIME_TAIL = new RegExp(`(?:${PRODUCE_SCENE_TIME_AFFIX})(?:时分|光线|时刻)?$`);
/** 剧本场次编号前缀：「场次 28-29」「第3场」「3 」等，不算地点。 */
const PRODUCE_SCENE_TITLE_EPISODE = /^(?:第?\s*\d+(?:\s*[-—~至]\s*\d+)?\s*场(?:次)?|场次\s*\d+(?:\s*[-—~至]\s*\d+)?|\d+\s*)\s*/;
/** 场次编号后缀（如「仓库·场次28」）。 */
const PRODUCE_SCENE_TITLE_EPISODE_TAIL = /[·・\s]*(?:第?\s*\d+(?:\s*[-—~至]\s*\d+)?\s*场(?:次)?|场次\s*\d+(?:\s*[-—~至]\s*\d+)?)\s*$/;

/** 把「内·现代地下室·日」「场次 28-29 内外·仓库内外·深夜」「日间地下室」「仓库白天」规整成干净地点名。 */
export function normalizeProduceSceneTitle(value: string) {
    const cleaned = String(value || "")
        .normalize("NFKC")
        .trim()
        .replace(/^[「【“"']+|[」】”"']+$/g, "")
        .trim()
        .replace(PRODUCE_SCENE_TITLE_EPISODE, "")
        .replace(PRODUCE_SCENE_TITLE_EPISODE_TAIL, "")
        .trim();
    const parts = cleaned
        .split(/[·・./|｜\-—\s,，、]+/)
        .map((item) => item.trim())
        .filter(Boolean);
    const places: string[] = [];
    for (const part of parts) {
        if (PRODUCE_SCENE_TITLE_MODIFIER.test(part)) continue;
        // 剥掉粘在地点词前/后的时间词，只在还剩 ≥2 字地点时生效（避免把「日」单字误伤）。
        let word = part;
        const headless = word.replace(PRODUCE_SCENE_TIME_HEAD, "");
        if (headless.length >= 2) word = headless;
        const tailless = word.replace(PRODUCE_SCENE_TIME_TAIL, "");
        if (tailless.length >= 2) word = tailless;
        if (word && !PRODUCE_SCENE_TITLE_MODIFIER.test(word)) places.push(word);
    }
    return places.length ? places.join("·") : cleaned;
}

/** 同一处所的不同区域/角落尾词，剥掉后用于处所聚类（「仓库正厅」→「仓库」）。 */
const PRODUCE_SCENE_AREA_SUFFIX = /(?:正厅|大厅|客厅|卧室|房间|内室|走廊|过道|门口|门厅|入口|出口|院子|庭院|楼梯间|楼梯|厨房|餐厅|浴室|卫生间|阳台|天台|书房|储藏室|杂物间|通道|拐角|角落|前台|后厨|窗边|床边|正门|后门|侧门|大堂)$/;
/** 泛方位词不能单独当处所根（避免「地下车库」被剥成「地下」后与「地下室」误并）。 */
const PRODUCE_SCENE_VAGUE_ROOT = /^(?:地下|地上|室内|室外|内|外|里面|外面|楼上|楼下)$/;

export function produceSceneRoot(title: string) {
    const stripped = title.replace(PRODUCE_SCENE_AREA_SUFFIX, "").trim();
    if (stripped.length >= 2 && !PRODUCE_SCENE_VAGUE_ROOT.test(stripped)) return stripped;
    return title;
}

/** 场景上限：只保留剧情主要处所，避免一个场景拆成过多区域图。 */
export const PRODUCE_SCENE_MAX_COUNT = 8;

/**
 * 合并同处所的区域场景：先按干净地点名归一（去时间段/内外/场次），再按「处所根」主动聚类，
 * 把「仓库正厅」「仓库走廊」这类同一处所的区域并成一条（即使没有单独的「仓库」根），prompt 逐行去重。
 * 不同处所（如「地下室」vs「地下车库」）根不同，独立保留。
 */
export function mergeProduceSceneAssets(scenes: ProduceWorkflowAsset[]): ProduceWorkflowAsset[] {
    const normalized = scenes
        .map((scene) => ({ ...scene, title: normalizeProduceSceneTitle(scene.title) || scene.title.trim() }))
        .filter((scene) => scene.title)
        .sort((a, b) => a.title.length - b.title.length);
    const groups: Array<{ root: string; items: ProduceWorkflowAsset[] }> = [];
    for (const scene of normalized) {
        const root = produceSceneRoot(scene.title);
        const group = groups.find(
            (entry) =>
                entry.root === root ||
                (root.length >= 2 && (scene.title.startsWith(entry.root) || entry.root.startsWith(scene.title))),
        );
        if (group) {
            group.items.push(scene);
        } else {
            groups.push({ root, items: [scene] });
        }
    }
    const merged: ProduceWorkflowAsset[] = groups.map((group) => {
        // 代表名取最短的处所根/标题（如「仓库」「老宅」），比区域名更概括、也更贴分镜的泛地点写法。
        const title = group.items.reduce((best, item) => (item.title.length < best.length ? item.title : best), group.root);
        const lines: string[] = [];
        for (const item of group.items) {
            for (const line of item.prompt.split(/\n+/).filter(Boolean)) {
                if (!lines.includes(line)) lines.push(line);
            }
        }
        return { ...group.items[0], title, prompt: lines.join("\n") };
    });
    return merged.slice(0, PRODUCE_SCENE_MAX_COUNT);
}

export function collapseProduceAssets(assets: ProduceWorkflowAsset[]): ProduceWorkflowAsset[] {
    const rawScenes: ProduceWorkflowAsset[] = [];
    const props: ProduceWorkflowAsset[] = [];
    const characters: Array<{ key: string; prompts: string[] }> = [];
    const characterAt = new Map<string, number>();

    for (const asset of assets) {
        if (asset.role === "scene") {
            rawScenes.push({ ...asset, size: "16:9" });
            continue;
        }
        if (asset.role === "prop") {
            props.push(withProducePropTwoViewPrompt(asset));
            continue;
        }
        const key = produceAssetOwnerKey(asset.title) || asset.title.trim();
        const existing = characterAt.get(key);
        if (existing == null) {
            characterAt.set(key, characters.length);
            characters.push({ key, prompts: [asset.prompt] });
            continue;
        }
        if (!characters[existing].prompts.includes(asset.prompt)) characters[existing].prompts.push(asset.prompt);
    }

    const collapsedCharacters = characters.map((item) => {
        const single = item.prompts.length === 1 ? item.prompts[0] : "";
        const upgraded = single && isLegacyCharacterSheetPrompt(single) ? upgradeProduceCharacterSheetPrompt(single) : "";
        const keepSheet = Boolean(single && isCharacterSheetPrompt(single));
        const keepUpgraded = !keepSheet && Boolean(upgraded && isCharacterSheetPrompt(upgraded));
        const appearance = item.prompts.join("；");
        return {
            role: "character" as const,
            title: item.key,
            size: "9:16",
            prompt: keepSheet ? single : keepUpgraded ? upgraded : buildProduceCharacterSheetPrompt(item.key, appearance),
        };
    });

    // 场景按干净地点名归一、同处所区域合并（避免「内·现代地下室·日」这类怪名，也避免一处拆成多条），
    // 再固定成 2x2 四拼；场景优先保底，再按角色、道具依次填充到上限。
    const scenes = mergeProduceSceneAssets(rawScenes).map((item) => withProduceAssetGridPrompt({ ...item, size: "16:9" }));
    return [...scenes, ...collapsedCharacters, ...props].slice(0, PRODUCE_ASSET_MAX_COUNT);
}

/**
 * 场景资产图固定成一张 2x2 四拼。
 * 用户点名要正面、俯视图、反打角度；第四格补侧面，四格仍是同一空间。
 */
export function buildProduceAssetGridPrompt(asset: Pick<ProduceWorkflowAsset, "role" | "title" | "prompt">) {
    return [
        `场景「${asset.title}」四拼参考图，2x2 四宫格，横版16:9。四格必须是同一个场景，陈设、材质、光线保持一致。`,
        "左上：正面视角，平视看清主体正面和空间结构。",
        "右上：反打角度，从正面的对面往回看，左右关系与正面相反。",
        "左下：俯视图，从上方垂直向下看清平面布局、位置关系和通道。",
        "右下：侧面视角，看清纵深和两侧轮廓。",
        "四格之间可以有细分隔，不要文字、标签、水印、边框标题。",
        "画面中不要出现任何人物、人脸、背影或剪影，只表现建筑、陈设、环境与光线。",
        `画面内容：${String(asset.prompt || "").trim()}`,
    ].join("");
}

function withProduceAssetGridPrompt(asset: ProduceWorkflowAsset): ProduceWorkflowAsset {
    const prompt = String(asset.prompt || "").trim();
    if (/四拼|四宫格|2x2/.test(prompt) && /正面/.test(prompt) && /俯视/.test(prompt) && /反打/.test(prompt)) {
        return { ...asset, size: "16:9", prompt };
    }
    return { ...asset, size: "16:9", prompt: buildProduceAssetGridPrompt(asset) };
}

function producePropAppearance(prompt: string) {
    const text = String(prompt || "").trim();
    const perspective = /道具外形与材质：([\s\S]*)$/.exec(text);
    if (perspective) return perspective[1].trim();
    const marker = /画面内容：([\s\S]*)$/.exec(text);
    if (marker) return marker[1].replace(/画面中不要出现人物、人手或人脸，只表现这件道具本身。?/g, "").trim();
    if (/四拼参考图|四宫格|2x2|纯透视图|上下两视图/.test(text)) return "";
    return text;
}

/** 道具资产图固定成 9:16 上下两视图：上纯正视，下透视。 */
export function buildProducePropTwoViewPrompt(asset: Pick<ProduceWorkflowAsset, "title" | "prompt">) {
    const detail = producePropAppearance(asset.prompt).replace(/[。.\s]+$/u, "");
    return [
        `道具「${asset.title}」上下两视图，竖版9:16构图。`,
        "上半：纯正视图，镜头正对道具正面，平视，看清正面外形、比例和表面细节。",
        "下半：透视图，用一个能看清体积和纵深的透视角度画同一件道具。",
        "上下必须是同一件道具，材质、颜色、磨损和比例保持一致。",
        "不要四拼、不要四宫格、不要侧面俯视反打，不要三视图。",
        "画面中不要出现人物、人手或人脸，只表现这件道具本身。",
        "干净背景，上下可以留细分隔，无文字，无边框标题，无水印。",
        detail ? `道具外形与材质：${detail}。` : "",
    ].join("");
}

function withProducePropTwoViewPrompt(asset: ProduceWorkflowAsset): ProduceWorkflowAsset {
    return { ...asset, role: "prop", size: "9:16", prompt: buildProducePropTwoViewPrompt(asset) };
}

/** 出片工作流铺视频时，提示词末尾固定追加的禁止项与强制声明。逐字使用用户原文。 */
export const PRODUCE_VIDEO_COMPLIANCE_SUFFIX = [
    "【禁止项】",
    "文字/UI/水印/Logo/角标/可读文字/真实UI/字幕.",
    "【强制声明】",
    "无背景音乐，仅保留环境音与人声与音效；画面禁字幕、文字、水印、Logo；",
].join("\n");

/** 上一版禁止项多写了帽子/僧帽/斗笠/头巾。重铺或再次追加时先去掉，避免两块尾巴叠在一起。 */
const PRODUCE_VIDEO_COMPLIANCE_SUFFIX_PREVIOUS = [
    "【禁止项】",
    "文字/UI/水印/Logo/角标/可读文字/真实UI/字幕/帽子/僧帽/斗笠/头巾",
    "【强制声明】",
    "无背景音乐，仅保留环境音与人声与音效；画面禁字幕、文字、水印、Logo；",
].join("\n");

function stripTrailingProduceCompliance(text: string) {
    for (const suffix of [PRODUCE_VIDEO_COMPLIANCE_SUFFIX, PRODUCE_VIDEO_COMPLIANCE_SUFFIX_PREVIOUS]) {
        if (text === suffix) return "";
        if (text.endsWith(suffix)) return text.slice(0, -suffix.length).trim();
    }
    return text;
}

/** 已经带过同一块就不再叠。空提示词保持为空。上一版尾巴会换成当前这一块。 */
export function withProduceVideoComplianceSuffix(prompt: string | null | undefined) {
    const text = stripTrailingProduceCompliance(String(prompt ?? "").trim());
    if (!text) return "";
    return `${text}\n\n${PRODUCE_VIDEO_COMPLIANCE_SUFFIX}`;
}

export function formatProduceAssetPlan(assets: ProduceWorkflowAsset[]) {
    return assets
        .map((asset, index) => {
            const role = asset.role === "scene" ? "场景" : asset.role === "prop" ? "道具" : "角色";
            return `${index + 1}. ${asset.title}\n${role} · ${asset.size}\n${asset.prompt}`;
        })
        .join("\n\n");
}

export function formatProduceShotPlan(shots: ProduceWorkflowShot[]) {
    return shots
        .map((shot) => {
            const blocking = shot.blocking ? `\n人物站位：${shot.blocking}` : "";
            const assets = shot.assetTitles.length ? `\n资产：${shot.assetTitles.join("、")}` : "";
            const episode = shot.episode ? `第${shot.episode}集 · ` : "";
            return `${episode}${shot.no}. ${shot.title} · ${shot.seconds}秒\n${shot.prompt}${blocking}${assets}`;
        })
        .join("\n\n");
}

export const PRODUCE_MERGE_SHOTS_OPTIONS = [1, 2, 3, 4, 6] as const;
export const PRODUCE_MERGE_SECONDS_OPTIONS = [15, 30, 45, 60] as const;

/**
 * 出片工作流「铺视频链路」的视频画幅档位（用户 2026-12-29：默认 9:16）。
 * 只落到视频节点的 `metadata.size`（`buildGenerationConfig` 读它），**不影响生资产图比例**。
 */
export const PRODUCE_VIDEO_RATIOS = ["9:16", "16:9", "21:9", "1:1", "4:3", "3:4"] as const;
export type ProduceVideoRatio = (typeof PRODUCE_VIDEO_RATIOS)[number];
export const DEFAULT_PRODUCE_VIDEO_RATIO: ProduceVideoRatio = "9:16";

/** 归一化视频画幅：认 `9:16` / `9x16` / `9×16` / 全角冒号 / 带空格，非法或空一律回落默认 9:16。 */
export function normalizeProduceVideoRatio(value: unknown): ProduceVideoRatio {
    const normalized = String(value ?? "")
        .trim()
        .replace(/[xX×：]/gi, ":")
        .replace(/\s+/g, "");
    return (PRODUCE_VIDEO_RATIOS as readonly string[]).includes(normalized) ? (normalized as ProduceVideoRatio) : DEFAULT_PRODUCE_VIDEO_RATIO;
}

/** 铺视频链路签名：在分组签名后附画幅，改画幅后需重新铺链路才允许生成视频。 */
export function produceVideoLayoutKey(groups: readonly ProduceWorkflowVideoGroup[], videoRatio: string) {
    return `${produceVideoLayoutSignature(groups)}::${normalizeProduceVideoRatio(videoRatio)}`;
}

export function normalizeProduceMergeShots(value: unknown) {
    const raw = Math.round(Number(value) || 0);
    return raw >= 1 && raw <= 24 ? raw : 1;
}

export function normalizeProduceMergeSeconds(value: unknown) {
    const raw = Math.round(Number(value) || 0);
    return raw >= 1 && raw <= 120 ? raw : 45;
}

function shotSeconds(shot: ProduceWorkflowShot) {
    const raw = Number(String(shot.seconds || "").replace(/[^\d.]/g, ""));
    return Number.isFinite(raw) && raw > 0 ? raw : 5;
}

export function buildMergedProducePrompt(shots: ProduceWorkflowShot[]) {
    if (shots.length === 1) return shots[0].prompt;
    return [`多镜头连续片段（共 ${shots.length} 镜）：`, ...shots.map((shot) => `- **第${shot.no}镜**\n${shot.prompt}`)].join("\n\n");
}

export function mergeProduceShotsShots(shots: ProduceWorkflowShot[], perVideo: number): ProduceWorkflowVideoGroup[] {
    const size = Math.max(1, Math.round(Number(perVideo) || 1));
    const groups: ProduceWorkflowVideoGroup[] = [];
    for (let index = 0; index < shots.length; index += size) {
        const members = shots.slice(index, index + size);
        const seconds = Math.max(1, Math.round(members.reduce((sum, shot) => sum + shotSeconds(shot), 0)));
        const title = members.length > 1 ? `第${members[0].no}–${members[members.length - 1].no}镜 · 视频（${members.length} 镜合并）` : members[0].title || `镜头${members[0].no}`;
        groups.push({ shots: members, prompt: buildMergedProducePrompt(members), seconds: String(seconds), title });
    }
    return groups;
}

export function mergeProduceShotsBySeconds(shots: ProduceWorkflowShot[], targetSeconds: number): ProduceWorkflowVideoGroup[] {
    const target = Math.max(1, Math.round(Number(targetSeconds) || 45));
    const groups: ProduceWorkflowVideoGroup[] = [];
    let current: ProduceWorkflowShot[] = [];
    let acc = 0;
    const flush = () => {
        if (!current.length) return;
        const members = current;
        const seconds = Math.max(1, Math.round(acc));
        const title = members.length > 1 ? `第${members[0].no}–${members[members.length - 1].no}镜 · 视频（${members.length} 镜 / ${seconds}秒）` : members[0].title || `镜头${members[0].no}`;
        groups.push({ shots: members, prompt: buildMergedProducePrompt(members), seconds: String(seconds), title });
        current = [];
        acc = 0;
    };
    for (const shot of shots) {
        current.push(shot);
        acc += shotSeconds(shot);
        if (acc >= target) flush();
    }
    flush();
    return groups;
}

function groupProduceShotList(shots: ProduceWorkflowShot[], state: Pick<CanvasProduceWorkflowState, "videoMergeMode" | "shotsPerVideo" | "secondsPerVideo">) {
    if (state.videoMergeMode === "seconds") return mergeProduceShotsBySeconds(shots, normalizeProduceMergeSeconds(state.secondsPerVideo));
    return mergeProduceShotsShots(shots, normalizeProduceMergeShots(state.shotsPerVideo));
}

export function groupProduceShotsForVideo(state: Pick<CanvasProduceWorkflowState, "shots" | "videoMergeMode" | "shotsPerVideo" | "secondsPerVideo">): ProduceWorkflowVideoGroup[] {
    const shots = state.shots || [];
    if (!shots.length) return [];
    // 分集只用于写剧本和分镜。铺视频时整段按合镜规则连续往下铺，不在集与集之间断开。
    return groupProduceShotList(shots, state);
}

export function produceVideoLayoutSignature(groups: readonly ProduceWorkflowVideoGroup[]) {
    return JSON.stringify(groups.map((group) => [group.title, group.seconds, group.prompt]));
}

/**
 * 视频段稳定标识：取该段首镜镜号（同一合镜设置下每段首镜镜号唯一且稳定）。
 * 勾选「只更新某几段」时用它锚定段落，避免用下标因分镜增删而错位。
 */
export function produceVideoGroupKey(group: ProduceWorkflowVideoGroup) {
    return String(group.shots[0]?.no ?? "");
}

export function lastAssistantText(node: CanvasNodeData | undefined) {
    const messages = node?.metadata?.messages || [];
    for (let index = messages.length - 1; index >= 0; index -= 1) {
        const message = messages[index];
        if (message.role === "assistant" && String(message.text || "").trim()) return String(message.text).trim();
    }
    return "";
}

export function textNodeBody(node: CanvasNodeData | undefined) {
    if (node?.type === CanvasNodeType.Chat) return lastAssistantText(node);
    return String(node?.metadata?.content || node?.metadata?.prompt || "").trim();
}

/** 出片剧本节点：优化结果去掉前面的逻辑梳理，只把剧本交给后面步骤。 */
export function produceScriptBody(node: CanvasNodeData | undefined) {
    return produceOptimizedScriptBody(textNodeBody(node));
}

/** 工作流已确认的剧本。没有单独存过时，才回退到对话节点的最后一条回复。 */
export function produceWorkflowScript(state: Pick<CanvasProduceWorkflowState, "scriptText">, node: CanvasNodeData | undefined) {
    const saved = String(state.scriptText || "").trim();
    return saved || produceScriptBody(node);
}

/** 对话里改剧本时，只接受完整可拍剧本。半截说明或只改一场的回复不算。 */
export function parseProduceScriptRevision(reply: string, previous = "") {
    const raw = String(reply || "").trim();
    if (!raw) return "";
    const body = produceOptimizedScriptBody(raw);
    if (!body) return "";
    if (/^\s*\{[\s\S]*"(assets|shots|segments)"\s*:/.test(body)) return "";
    const chinese = (body.match(/[\u4e00-\u9fff]/g) || []).length;
    const marked = raw.includes(PRODUCE_OPTIMIZED_SCRIPT_MARK);
    const hasScene = /(?:内|外)\s*[·・.]/.test(body) || /第\s*\d+\s*场/.test(body) || /场景/.test(body);
    const hasDialogue = /[\u4e00-\u9fffA-Za-z0-9·]{1,16}\s*[：:][^\n]{1,}/.test(body);
    if ((marked || hasScene) && chinese >= 20) return body;
    if (hasDialogue && chinese >= 40 && (!previous || body.length >= Math.min(80, previous.length) || body.length >= previous.length * 0.35)) return body;
    if (previous && body.length >= previous.length * 0.6 && chinese >= 40) return body;
    return "";
}
