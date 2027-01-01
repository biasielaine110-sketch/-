/**
 * 出片工作流的审片批注：把「第几段视频有什么问题」收成分层改动清单，
 * 再只回写受影响镜头。换场 / 换道具 / 改剧情要先过资产确认闸门。
 * 段号对应铺出来的视频链路节点，不按原始单镜编号。
 */
import {
    extractJsonObject,
    groupProduceShotsForVideo,
    parseProduceAssets,
    parseProduceScriptRevision,
    parseProduceShots,
    produceAssetMatchKey,
    produceIncludesBlockingPrompt,
    produceShotsMissingBlocking,
    produceVideoGroupKey,
    produceWorkflowScript,
    type CanvasProduceWorkflowState,
    type ProduceWorkflowAsset,
    type ProduceWorkflowShot,
    type ProduceWorkflowVideoGroup,
} from "@/lib/canvas/produce-workflow";
import type { AiTextMessage } from "@/services/api/image";
import type { CanvasNodeData } from "@/types/canvas";

export type ProduceReviewLayer = "prompt" | "asset" | "scene" | "plot";

export type ProduceReviewNotes = {
    overall?: string;
    shots?: Record<string, string>;
};

export type ProduceReviewChangeItem = {
    layer: ProduceReviewLayer;
    shotNos: number[];
    assetTitles: string[];
    reason: string;
};

export type ProduceReviewPlanStatus = "listed" | "awaiting_assets" | "applied";

export type ProduceReviewPlan = {
    status: ProduceReviewPlanStatus;
    summary: string;
    items: ProduceReviewChangeItem[];
    needsAssetConfirm: boolean;
    scriptText?: string;
    assets?: ProduceWorkflowAsset[];
    regenAssetTitles: string[];
    shotPatches: ProduceWorkflowShot[];
    /** HappyWan 只回写被点名的分段，不改写成原出片镜头格式。 */
    segmentPatches?: Array<{ no: number; title: string; prompt: string; seconds: string; assetTitles: string[]; episode?: number }>;
    affectedShotNos: number[];
};

export const PRODUCE_REVIEW_LAYER_LABEL: Record<ProduceReviewLayer, string> = {
    prompt: "只改提示词",
    asset: "改资产图",
    scene: "换场或换道具",
    plot: "改剧情",
};

export function readProduceReviewNotes(value: unknown): ProduceReviewNotes {
    if (!value || typeof value !== "object") return {};
    const raw = value as ProduceReviewNotes;
    const shots: Record<string, string> = {};
    if (raw.shots && typeof raw.shots === "object") {
        for (const [key, text] of Object.entries(raw.shots)) {
            const note = String(text || "").trim();
            if (note) shots[String(key)] = note;
        }
    }
    const overall = String(raw.overall || "").trim();
    return {
        ...(overall ? { overall } : {}),
        ...(Object.keys(shots).length ? { shots } : {}),
    };
}

/** 审片按铺出来的视频链路节点计，不按原始单镜。 */
export function produceReviewVideoRows(state: Pick<CanvasProduceWorkflowState, "shots" | "videoMergeMode" | "shotsPerVideo" | "secondsPerVideo">) {
    return groupProduceShotsForVideo(state).map((group, index) => ({
        no: index + 1,
        title: group.title,
        shots: group.shots,
        prompt: group.prompt,
        seconds: group.seconds,
    }));
}

export function produceShotNosToVideoNos(groups: readonly ProduceWorkflowVideoGroup[], shotNos: readonly number[]) {
    const wanted = new Set(shotNos);
    return groups.flatMap((group, index) => (group.shots.some((shot) => wanted.has(shot.no)) ? [index + 1] : []));
}

function produceReviewSegmentPatches(groups: readonly ProduceWorkflowVideoGroup[], videoNos: readonly number[]) {
    return videoNos.map((no) => {
        const group = groups[no - 1];
        return {
            no,
            title: group?.title || `第${no}段`,
            prompt: group?.prompt || `第${no}段`,
            seconds: group?.seconds || "8",
            assetTitles: Array.from(new Set((group?.shots || []).flatMap((shot) => shot.assetTitles))),
        };
    });
}

export function produceReviewNotesFilled(notes: ProduceReviewNotes | undefined) {
    if (!notes) return false;
    if (String(notes.overall || "").trim()) return true;
    return Object.values(notes.shots || {}).some((text) => String(text || "").trim());
}

export function formatProduceReviewNotes(notes: ProduceReviewNotes | undefined, shots: Array<{ no: number; title?: string }>, unit = "镜头") {
    const lines: string[] = [];
    const overall = String(notes?.overall || "").trim();
    if (overall) lines.push(`整体：${overall}`);
    for (const shot of shots) {
        const note = String(notes?.shots?.[String(shot.no)] || "").trim();
        if (note) lines.push(`${unit}${shot.no}（${shot.title || `${unit}${shot.no}`}）：${note}`);
    }
    return lines.join("\n");
}

export function readProduceReviewPlan(value: unknown): ProduceReviewPlan | undefined {
    if (!value || typeof value !== "object") return undefined;
    const raw = value as Record<string, unknown>;
    const status = raw.status === "awaiting_assets" || raw.status === "applied" || raw.status === "listed" ? raw.status : "listed";
    const items = Array.isArray(raw.items) ? raw.items.map(readChangeItem).filter((item): item is ProduceReviewChangeItem => Boolean(item)) : [];
    const shotPatches = readStoredShotPatches(raw.shotPatches);
    const segmentPatches = readStoredSegmentPatches(raw.segmentPatches);
    const affectedShotNos = uniquePositiveInts([
        ...(Array.isArray(raw.affectedShotNos) ? raw.affectedShotNos : []),
        ...shotPatches.map((shot) => shot.no),
        ...segmentPatches.map((segment) => segment.no),
        ...items.flatMap((item) => item.shotNos),
    ]);
    const regenAssetTitles = uniqueTitles(Array.isArray(raw.regenAssetTitles) ? raw.regenAssetTitles : []);
    const assets = Array.isArray(raw.assets) ? parseProduceAssets(JSON.stringify({ assets: raw.assets })) : undefined;
    const scriptText = typeof raw.scriptText === "string" ? raw.scriptText.trim() : "";
    const summary = String(raw.summary || "").trim();
    if (!summary && !items.length && !shotPatches.length && !segmentPatches.length && !scriptText && !assets?.length) return undefined;
    return {
        status,
        summary: summary || "已整理审片改动。",
        items,
        needsAssetConfirm: raw.needsAssetConfirm === true || regenAssetTitles.length > 0,
        ...(scriptText ? { scriptText } : {}),
        ...(assets?.length ? { assets } : {}),
        regenAssetTitles,
        shotPatches,
        ...(segmentPatches.length ? { segmentPatches } : {}),
        affectedShotNos,
    };
}

export function buildProduceReviewMessages(input: {
    script: string;
    assets: ProduceWorkflowAsset[];
    videos: Array<{ no: number; title: string; prompt: string; seconds: string; shots: ProduceWorkflowShot[] }>;
    notes: ProduceReviewNotes;
    includeBlocking: boolean;
}): AiTextMessage[] {
    const noteText = formatProduceReviewNotes(input.notes, input.videos, "段");
    return [
        {
            role: "system",
            content: [
                "你是出片审片修改助手。用户已经看过成片，并按视频链路节点写下问题。",
                "第N段就是画布上铺出来的第N个视频节点，不是原始分镜里的第N镜。不要按原始单镜编号理解用户意见。",
                "你只输出一个 JSON 对象，不要解释，不要 Markdown。",
                "没被点名、也没被剧情牵连的视频段不要改。改某一段时，把该段包含的原始镜头全部放进 shotPatches。",
                "shotPatches 里每一镜必须是修改后的完整镜头，no 必须是原始分镜镜号，不是段号。",
                "affectedShotNos 和 items.shotNos 都写原始分镜镜号。",
                "分层只能是 prompt、asset、scene、plot。",
                "prompt：手、脸、运镜、站位、提示词没写清，只改这一镜视频提示词。",
                "asset：衣服、道具、角色外形画错，剧本没变，要改资产提示词并重出资产图。",
                "scene：这场戏地点错了，或道具不该出现，要改分镜绑定的场景或道具；缺资产就补资产。",
                "plot：剧情走向变了。scriptText 必须给出修改后的完整可拍摄剧本。",
                "只要有资产提示词改动、新增资产，或需要重出资产图，needsAssetConfirm 必须为 true，regenAssetTitles 写出要重出的资产名。",
                "只改提示词、或只把镜头改绑到已有资产时，needsAssetConfirm 为 false，assets 给空数组，scriptText 给空字符串。",
                "改了资产时，assets 必须输出修改后的全部资产，不要只输出改动的一条。",
                '格式：{"summary":"一句话","needsAssetConfirm":false,"scriptText":"","assets":[],"regenAssetTitles":[],"affectedShotNos":[1],"shotPatches":[{"no":1,"title":"镜头1","prompt":"视频提示词","blocking":"人物站位","seconds":"5","assetTitles":["资产名"],"episode":1}],"items":[{"layer":"prompt","shotNos":[1],"assetTitles":[],"reason":"为什么改"}]}',
                "每镜 prompt 必须保留「场景：」一行，场景名用资产表里的干净地点名。",
                input.includeBlocking ? "每镜都要有人物站位 blocking。" : "人物站位可以保留原文。",
            ].join("\n"),
        },
        {
            role: "user",
            content: [
                `审片意见：\n${noteText}`,
                input.script ? `当前剧本：\n${input.script}` : "",
                `当前资产：\n${JSON.stringify({ assets: input.assets })}`,
                `当前视频链路：\n${JSON.stringify({
                    videos: input.videos.map((video) => ({
                        no: video.no,
                        title: video.title,
                        seconds: video.seconds,
                        prompt: video.prompt,
                        shotNos: video.shots.map((shot) => shot.no),
                        shots: video.shots,
                    })),
                })}`,
            ]
                .filter(Boolean)
                .join("\n\n"),
        },
    ];
}

export function parseProduceReviewPlan(reply: string, state: CanvasProduceWorkflowState, scriptNode?: CanvasNodeData): ProduceReviewPlan | { error: string } {
    const data = extractJsonObject(reply) as Record<string, unknown> | null;
    if (!data) return { error: "审片结果不是完整 JSON，改动清单没有写入。" };
    const shots = state.shots || [];
    const shotNos = new Set(shots.map((shot) => shot.no));
    const shotPatches = parseProduceShots(JSON.stringify({ shots: Array.isArray(data.shotPatches) ? data.shotPatches : [] }), 240)
        .filter((shot) => shotNos.has(shot.no))
        .map((shot) => {
            const previous = shots.find((item) => item.no === shot.no);
            return {
                ...shot,
                title: shot.title || previous?.title || `镜头${shot.no}`,
                seconds: shot.seconds || previous?.seconds || "5",
                episode: shot.episode || previous?.episode,
                blocking: shot.blocking || previous?.blocking,
                assetTitles: shot.assetTitles.length ? shot.assetTitles : previous?.assetTitles || [],
            };
        });
    if (produceIncludesBlockingPrompt(state)) {
        const missing = produceShotsMissingBlocking(shotPatches);
        if (missing.length) return { error: `审片改动的第${missing.join("、")}镜没有人物站位，改动清单没有写入。` };
    }
    const items = Array.isArray(data.items) ? data.items.map(readChangeItem).filter((item): item is ProduceReviewChangeItem => Boolean(item)) : [];
    const previousScript = produceWorkflowScript(state, scriptNode);
    const scriptText = parseProduceScriptRevision(String(data.scriptText || ""), previousScript);
    const scriptChanged = Boolean(scriptText && scriptText !== previousScript);
    const parsedAssets = Array.isArray(data.assets) && data.assets.length ? parseProduceAssets(JSON.stringify({ assets: data.assets })) : [];
    const previousAssets = state.assets || [];
    const assetsChanged = parsedAssets.length > 0 && !sameAssetPlan(parsedAssets, previousAssets);
    const regenAssetTitles = uniqueTitles([
        ...(Array.isArray(data.regenAssetTitles) ? data.regenAssetTitles : []),
        ...inferredRegenTitles(parsedAssets, previousAssets),
    ]);
    const affectedShotNos = uniquePositiveInts([
        ...(Array.isArray(data.affectedShotNos) ? data.affectedShotNos : []),
        ...shotPatches.map((shot) => shot.no),
        ...items.flatMap((item) => item.shotNos),
    ]).filter((no) => shotNos.has(no));
    const needsAssetConfirm = data.needsAssetConfirm === true || regenAssetTitles.length > 0 || assetsChanged;
    if (!shotPatches.length && !scriptChanged && !assetsChanged && !regenAssetTitles.length) {
        return { error: "审片结果没有给出可执行的镜头或资产改动。" };
    }
    if (!shotPatches.length && !needsAssetConfirm) {
        return { error: "审片结果没有给出受影响视频段的新提示词。" };
    }
    const layers = new Set(items.map((item) => item.layer));
    if (scriptChanged) layers.add("plot");
    if (assetsChanged || regenAssetTitles.length) layers.add("asset");
    const summary = String(data.summary || "").trim() || defaultSummary(affectedShotNos, needsAssetConfirm, scriptChanged);
    const groups = groupProduceShotsForVideo(state);
    const toVideoNos = (nos: number[]) => {
        const mapped = produceShotNosToVideoNos(groups, nos);
        return mapped.length ? mapped : nos.filter((no) => no >= 1 && no <= groups.length);
    };
    const resolvedAffected = affectedShotNos.length ? affectedShotNos : shotPatches.map((shot) => shot.no);
    const videoNos = toVideoNos(resolvedAffected);
    const segmentPatches = produceReviewSegmentPatches(groups, videoNos);
    const draft: ProduceReviewPlan = {
        status: "listed",
        summary,
        items: (items.length
            ? items
            : [
                  {
                      layer: (scriptChanged ? "plot" : needsAssetConfirm ? "asset" : "prompt") as ProduceReviewLayer,
                      shotNos: resolvedAffected,
                      assetTitles: regenAssetTitles,
                      reason: summary,
                  },
              ]
        ).map((item) => ({ ...item, shotNos: toVideoNos(item.shotNos) })),
        needsAssetConfirm,
        ...(scriptChanged ? { scriptText } : {}),
        ...(assetsChanged ? { assets: parsedAssets } : {}),
        regenAssetTitles,
        shotPatches,
        segmentPatches,
        affectedShotNos: resolvedAffected,
    };
    return { ...draft, regenAssetTitles: needsAssetConfirm ? resolveReviewRegenAssetTitles(draft, state) : regenAssetTitles };
}

/** 只替换补丁里的镜头，其余镜头原文保留，并按原顺序重排镜号以外的字段。 */
export function applyProduceReviewShotPatches(shots: ProduceWorkflowShot[], patches: ProduceWorkflowShot[]) {
    const byNo = new Map(patches.map((shot) => [shot.no, shot]));
    return shots.map((shot) => {
        const patch = byNo.get(shot.no);
        if (!patch) return shot;
        return {
            ...shot,
            title: patch.title || shot.title,
            prompt: patch.prompt || shot.prompt,
            seconds: patch.seconds || shot.seconds,
            assetTitles: patch.assetTitles.length ? patch.assetTitles : shot.assetTitles,
            blocking: patch.blocking || shot.blocking,
            episode: patch.episode || shot.episode,
        };
    });
}

export function produceReviewAffectedGroupKeys(state: CanvasProduceWorkflowState, shotNos: number[]) {
    const wanted = new Set(shotNos);
    return groupProduceShotsForVideo(state)
        .filter((group) => group.shots.some((shot) => wanted.has(shot.no)))
        .map((group) => produceVideoGroupKey(group));
}

type ReviewRegenState = {
    shots?: Array<{ no: number; assetTitles?: string[] }>;
    segments?: Array<{ no: number; assetTitles?: string[] }>;
};

/** 审片要重出的资产名：模型点名、改动项、受影响镜头/分段上的资产都会算进去。 */
export function resolveReviewRegenAssetTitles(plan: ProduceReviewPlan, state: ReviewRegenState = {}) {
    const explicit = uniqueTitles([...plan.regenAssetTitles, ...plan.items.flatMap((item) => item.assetTitles || [])]);
    if (explicit.length || !plan.needsAssetConfirm) return explicit;
    // items.shotNos 在原出片/老李里会被改写成视频段号，不能拿来对原始镜头。
    const wantedShots = new Set([...plan.affectedShotNos, ...plan.shotPatches.map((shot) => shot.no)]);
    const wantedSegments = new Set([...plan.affectedShotNos, ...(plan.segmentPatches || []).map((segment) => segment.no)]);
    const fromShots = (state.shots || []).filter((shot) => !wantedShots.size || wantedShots.has(shot.no)).flatMap((shot) => shot.assetTitles || []);
    const fromSegments = (state.segments || []).filter((segment) => !wantedSegments.size || wantedSegments.has(segment.no)).flatMap((segment) => segment.assetTitles || []);
    const fromPatches = [
        ...plan.shotPatches.flatMap((shot) => shot.assetTitles || []),
        ...(plan.segmentPatches || []).flatMap((segment) => segment.assetTitles || []),
    ];
    return uniqueTitles([...fromShots, ...fromSegments, ...fromPatches]);
}

export function produceReviewForceRegenKeys(state: CanvasProduceWorkflowState & ReviewRegenState) {
    const plan = state.reviewPlan;
    if (!plan || plan.status !== "awaiting_assets") return new Set<string>();
    return new Set(resolveReviewRegenAssetTitles(plan, state).map((title) => produceAssetMatchKey(title)).filter(Boolean));
}

/** 审片回写提示词时，旧成片留在原视频节点叠压里，等用户自己重出。 */
export function produceReviewKeepsVideoMedia(plan: ProduceReviewPlan | undefined) {
    return Boolean(plan && plan.status !== "applied");
}

export function applyHappywanReviewSegmentPatches<T extends { no: number; title: string; prompt: string; seconds: string; assetTitles: string[]; episode?: number }>(segments: T[], patches: T[]) {
    const byNo = new Map(patches.map((segment) => [segment.no, segment]));
    return segments.map((segment) => {
        const patch = byNo.get(segment.no);
        if (!patch) return segment;
        return {
            ...segment,
            title: patch.title || segment.title,
            prompt: patch.prompt || segment.prompt,
            seconds: patch.seconds || segment.seconds,
            assetTitles: patch.assetTitles.length ? patch.assetTitles : segment.assetTitles,
            episode: patch.episode || segment.episode,
        };
    });
}

export function buildHappywanReviewMessages(input: {
    script: string;
    assets: ProduceWorkflowAsset[];
    segments: Array<{ no: number; title: string; prompt: string; seconds: string; assetTitles: string[]; episode?: number }>;
    notes: ProduceReviewNotes;
}): AiTextMessage[] {
    return [
        {
            role: "system",
            content: [
                "你是 HappyWan 出片审片修改助手。用户已经看过成片，并按段写下问题。",
                "你只输出一个 JSON 对象，不要解释，不要 Markdown。",
                "没被点名、也没被剧情牵连的分段不要改，不要放进 segmentPatches。",
                "segmentPatches 里每一段必须是修改后的完整 HappyWan 分段，no 必须是现有段号，prompt 保持 HappyWan 原文格式。",
                "分层只能是 prompt、asset、scene、plot。",
                "只要有资产提示词改动、新增资产，或需要重出资产图，needsAssetConfirm 必须为 true，regenAssetTitles 写出要重出的资产名。",
                "只改提示词、或只把分段改绑到已有资产时，needsAssetConfirm 为 false，assets 给空数组，scriptText 给空字符串。",
                "改了资产时，assets 必须输出修改后的全部资产。plot 时 scriptText 必须是完整可拍摄剧本。",
                '格式：{"summary":"一句话","needsAssetConfirm":false,"scriptText":"","assets":[],"regenAssetTitles":[],"affectedShotNos":[1],"segmentPatches":[{"no":1,"title":"第1段","prompt":"HappyWan 提示词全文","seconds":"15","assetTitles":["资产名"],"episode":1}],"items":[{"layer":"prompt","shotNos":[1],"assetTitles":[],"reason":"为什么改"}]}',
            ].join("\n"),
        },
        {
            role: "user",
            content: [
                `审片意见：\n${formatProduceReviewNotes(input.notes, input.segments, "段")}`,
                input.script ? `当前剧本：\n${input.script}` : "",
                `当前资产：\n${JSON.stringify({ assets: input.assets })}`,
                `当前分段：\n${JSON.stringify({ segments: input.segments })}`,
            ]
                .filter(Boolean)
                .join("\n\n"),
        },
    ];
}

export function parseHappywanReviewPlan(
    reply: string,
    state: CanvasProduceWorkflowState & { segments?: Array<{ no: number; title: string; prompt: string; seconds: string; assetTitles: string[]; episode?: number }> },
    scriptNode?: CanvasNodeData,
): ProduceReviewPlan | { error: string } {
    const data = extractJsonObject(reply) as Record<string, unknown> | null;
    if (!data) return { error: "审片结果不是完整 JSON，改动清单没有写入。" };
    const segments = state.segments || [];
    const segmentNos = new Set(segments.map((segment) => segment.no));
    const rawPatches = Array.isArray(data.segmentPatches) ? data.segmentPatches : Array.isArray(data.shotPatches) ? data.shotPatches : [];
    const segmentPatches = readStoredSegmentPatches(rawPatches)
        .filter((segment) => segmentNos.has(segment.no))
        .map((segment) => {
            const previous = segments.find((item) => item.no === segment.no);
            return {
                ...segment,
                title: segment.title || previous?.title || `第${segment.no}段`,
                seconds: segment.seconds || previous?.seconds || "8",
                episode: segment.episode || previous?.episode,
                assetTitles: segment.assetTitles.length ? segment.assetTitles : previous?.assetTitles || [],
            };
        });
    return finishReviewPlan(data, state, scriptNode, {
        patchesEmpty: !segmentPatches.length,
        affectedNos: segmentPatches.map((segment) => segment.no),
        knownNos: segmentNos,
        segmentPatches,
        shotPatches: [],
        unit: "段",
    });
}

export function buildLaoliReviewMessages(input: {
    script: string;
    assets: ProduceWorkflowAsset[];
    videos: Array<{ no: number; title: string; prompt: string; seconds: string; shots: ProduceWorkflowShot[] }>;
    notes: ProduceReviewNotes;
}): AiTextMessage[] {
    return [
        {
            role: "system",
            content: [
                "你是漫剧老李出片审片修改助手。用户已经看过成片，并按视频链路节点写下问题。",
                "第N段就是画布上铺出来的第N个视频节点，不是原始分镜里的第N镜。不要按原始单镜编号理解用户意见。",
                "你只输出一个 JSON 对象，不要解释，不要 Markdown。",
                "没被点名、也没被剧情牵连的视频段不要改。改某一段时，把该段包含的原始镜头全部放进 shotPatches。",
                "shotPatches 里每一镜必须是修改后的完整镜头，no 必须是原始分镜镜号，不是段号。",
                "affectedShotNos 和 items.shotNos 都写原始分镜镜号。",
                "每镜 prompt 按漫剧老李投喂顺序写：【画幅】【站位】【画面】【对白】【声音】【结束】。blocking 单独写人物站位。",
                "对白写成「角色：台词」。没有人说话写「对白：无」。台词不要再套【】。声音只留现场声，禁止配乐、BGM、旁白。不要写字幕。换机位硬切时演满到最后一帧，不写末尾定格。",
                "分层只能是 prompt、asset、scene、plot。",
                "只要有资产提示词改动、新增资产，或需要重出资产图，needsAssetConfirm 必须为 true，regenAssetTitles 写出要重出的资产名。",
                "只改提示词时 needsAssetConfirm 为 false，assets 给空数组，scriptText 给空字符串。改了资产时 assets 必须输出全部资产。plot 时 scriptText 必须是完整剧本。",
                '格式：{"summary":"一句话","needsAssetConfirm":false,"scriptText":"","assets":[],"regenAssetTitles":[],"affectedShotNos":[1],"shotPatches":[{"no":1,"title":"镜头1","prompt":"投喂提示词","blocking":"人物站位","seconds":"6","assetTitles":["资产名"]}],"items":[{"layer":"prompt","shotNos":[1],"assetTitles":[],"reason":"为什么改"}]}',
            ].join("\n"),
        },
        {
            role: "user",
            content: [
                `审片意见：\n${formatProduceReviewNotes(input.notes, input.videos, "段")}`,
                input.script ? `当前剧本：\n${input.script}` : "",
                `当前资产：\n${JSON.stringify({ assets: input.assets })}`,
                `当前视频链路：\n${JSON.stringify({
                    videos: input.videos.map((video) => ({
                        no: video.no,
                        title: video.title,
                        seconds: video.seconds,
                        prompt: video.prompt,
                        shotNos: video.shots.map((shot) => shot.no),
                        shots: video.shots,
                    })),
                })}`,
            ]
                .filter(Boolean)
                .join("\n\n"),
        },
    ];
}

export function parseLaoliReviewPlan(reply: string, state: CanvasProduceWorkflowState, scriptNode: CanvasNodeData | undefined, parseShots: (raw: string) => ProduceWorkflowShot[], parseAssets: (raw: string) => ProduceWorkflowAsset[]): ProduceReviewPlan | { error: string } {
    const data = extractJsonObject(reply) as Record<string, unknown> | null;
    if (!data) return { error: "审片结果不是完整 JSON，改动清单没有写入。" };
    const shots = state.shots || [];
    const shotNos = new Set(shots.map((shot) => shot.no));
    const shotPatches = parseShots(JSON.stringify({ shots: Array.isArray(data.shotPatches) ? data.shotPatches : [] }))
        .filter((shot) => shotNos.has(shot.no))
        .map((shot) => {
            const previous = shots.find((item) => item.no === shot.no);
            return {
                ...shot,
                title: shot.title || previous?.title || `镜头${shot.no}`,
                seconds: shot.seconds || previous?.seconds || "5",
                episode: shot.episode || previous?.episode,
                blocking: shot.blocking || previous?.blocking,
                assetTitles: shot.assetTitles.length ? shot.assetTitles : previous?.assetTitles || [],
            };
        });
    const missing = shotPatches.filter((shot) => !String(shot.blocking || "").trim()).map((shot) => shot.no);
    if (missing.length) return { error: `审片改动的第${missing.join("、")}镜没有人物站位，改动清单没有写入。` };
    const plan = finishReviewPlan(data, state, scriptNode, {
        patchesEmpty: !shotPatches.length,
        affectedNos: shotPatches.map((shot) => shot.no),
        knownNos: shotNos,
        shotPatches,
        segmentPatches: [],
        unit: "段",
        parseAssets,
    });
    if ("error" in plan) return plan;
    const groups = groupProduceShotsForVideo(state);
    const toVideoNos = (nos: number[]) => {
        const mapped = produceShotNosToVideoNos(groups, nos);
        return mapped.length ? mapped : nos.filter((no) => no >= 1 && no <= groups.length);
    };
    const videoNos = toVideoNos(plan.affectedShotNos.length ? plan.affectedShotNos : shotPatches.map((shot) => shot.no));
    return {
        ...plan,
        items: plan.items.map((item) => ({ ...item, shotNos: toVideoNos(item.shotNos) })),
        segmentPatches: produceReviewSegmentPatches(groups, videoNos),
    };
}

function finishReviewPlan(
    data: Record<string, unknown>,
    state: CanvasProduceWorkflowState,
    scriptNode: CanvasNodeData | undefined,
    input: {
        patchesEmpty: boolean;
        affectedNos: number[];
        knownNos: Set<number>;
        shotPatches: ProduceWorkflowShot[];
        segmentPatches: NonNullable<ProduceReviewPlan["segmentPatches"]>;
        unit: string;
        parseAssets?: (raw: string) => ProduceWorkflowAsset[];
    },
): ProduceReviewPlan | { error: string } {
    const items = Array.isArray(data.items) ? data.items.map(readChangeItem).filter((item): item is ProduceReviewChangeItem => Boolean(item)) : [];
    const previousScript = produceWorkflowScript(state, scriptNode);
    const scriptText = parseProduceScriptRevision(String(data.scriptText || ""), previousScript);
    const scriptChanged = Boolean(scriptText && scriptText !== previousScript);
    const parseAssets = input.parseAssets || ((raw: string) => parseProduceAssets(raw));
    const parsedAssets = Array.isArray(data.assets) && data.assets.length ? parseAssets(JSON.stringify({ assets: data.assets })) : [];
    const previousAssets = state.assets || [];
    const assetsChanged = parsedAssets.length > 0 && !sameAssetPlan(parsedAssets, previousAssets);
    const regenAssetTitles = uniqueTitles([...(Array.isArray(data.regenAssetTitles) ? data.regenAssetTitles : []), ...inferredRegenTitles(parsedAssets, previousAssets)]);
    const affectedShotNos = uniquePositiveInts([...(Array.isArray(data.affectedShotNos) ? data.affectedShotNos : []), ...input.affectedNos, ...items.flatMap((item) => item.shotNos)]).filter((no) => input.knownNos.has(no));
    const needsAssetConfirm = data.needsAssetConfirm === true || regenAssetTitles.length > 0 || assetsChanged;
    if (input.patchesEmpty && !scriptChanged && !assetsChanged && !regenAssetTitles.length) return { error: "审片结果没有给出可执行的改动。" };
    if (input.patchesEmpty && !needsAssetConfirm) return { error: `审片结果没有给出受影响${input.unit}的新提示词。` };
    const summary = String(data.summary || "").trim() || defaultSummary(affectedShotNos, needsAssetConfirm, scriptChanged);
    const draft: ProduceReviewPlan = {
        status: "listed",
        summary,
        items: items.length ? items : [{ layer: scriptChanged ? "plot" : needsAssetConfirm ? "asset" : "prompt", shotNos: affectedShotNos, assetTitles: regenAssetTitles, reason: summary }],
        needsAssetConfirm,
        ...(scriptChanged ? { scriptText } : {}),
        ...(assetsChanged ? { assets: parsedAssets } : {}),
        regenAssetTitles,
        shotPatches: input.shotPatches,
        ...(input.segmentPatches.length ? { segmentPatches: input.segmentPatches } : {}),
        affectedShotNos: affectedShotNos.length ? affectedShotNos : input.affectedNos,
    };
    return {
        ...draft,
        regenAssetTitles: needsAssetConfirm ? resolveReviewRegenAssetTitles(draft, { shots: state.shots, segments: (state as ReviewRegenState).segments || input.segmentPatches }) : regenAssetTitles,
    };
}

function readStoredShotPatches(value: unknown): ProduceWorkflowShot[] {
    if (!Array.isArray(value)) return [];
    return value
        .map((item, index) => {
            const row = (item || {}) as Record<string, unknown>;
            const no = Number(row.no) > 0 ? Number(row.no) : index + 1;
            const names = Array.isArray(row.assetTitles) ? row.assetTitles : [];
            const blocking = String(row.blocking || "").trim();
            const episode = Number(row.episode);
            return {
                no,
                title: String(row.title || `镜头${no}`).trim() || `镜头${no}`,
                prompt: String(row.prompt || "").trim(),
                seconds: String(row.seconds || "5").trim() || "5",
                assetTitles: names.map((name) => String(name || "").trim()).filter(Boolean),
                ...(blocking ? { blocking } : {}),
                ...(episode > 0 ? { episode } : {}),
            } satisfies ProduceWorkflowShot;
        })
        .filter((shot) => shot.prompt);
}

function readStoredSegmentPatches(value: unknown): NonNullable<ProduceReviewPlan["segmentPatches"]> {
    if (!Array.isArray(value)) return [];
    return value
        .map((item, index) => {
            const row = (item || {}) as Record<string, unknown>;
            const no = Number(row.no) > 0 ? Number(row.no) : index + 1;
            const names = Array.isArray(row.assetTitles) ? row.assetTitles : [];
            const episode = Number(row.episode);
            return {
                no,
                title: String(row.title || `第${no}段`).trim() || `第${no}段`,
                prompt: String(row.prompt || "").trim(),
                seconds: String(row.seconds || "8").trim() || "8",
                assetTitles: names.map((name) => String(name || "").trim()).filter(Boolean),
                ...(episode > 0 ? { episode } : {}),
            };
        })
        .filter((segment) => segment.prompt);
}

function readChangeItem(value: unknown): ProduceReviewChangeItem | null {
    if (!value || typeof value !== "object") return null;
    const raw = value as Record<string, unknown>;
    const layer = raw.layer === "asset" || raw.layer === "scene" || raw.layer === "plot" || raw.layer === "prompt" ? raw.layer : "prompt";
    const reason = String(raw.reason || "").trim();
    if (!reason) return null;
    return {
        layer,
        shotNos: uniquePositiveInts(Array.isArray(raw.shotNos) ? raw.shotNos : []),
        assetTitles: uniqueTitles(Array.isArray(raw.assetTitles) ? raw.assetTitles : []),
        reason,
    };
}

function inferredRegenTitles(next: ProduceWorkflowAsset[], previous: ProduceWorkflowAsset[]) {
    if (!next.length) return [];
    const before = new Map(previous.map((asset) => [produceAssetMatchKey(asset.title), asset]));
    return next
        .filter((asset) => {
            const old = before.get(produceAssetMatchKey(asset.title));
            return !old || old.prompt.trim() !== asset.prompt.trim() || old.role !== asset.role;
        })
        .map((asset) => asset.title);
}

function sameAssetPlan(next: ProduceWorkflowAsset[], previous: ProduceWorkflowAsset[]) {
    if (next.length !== previous.length) return false;
    return next.every((asset, index) => {
        const old = previous[index];
        return old && produceAssetMatchKey(old.title) === produceAssetMatchKey(asset.title) && old.prompt.trim() === asset.prompt.trim() && old.role === asset.role && old.size === asset.size;
    });
}

function uniquePositiveInts(values: unknown[]) {
    const seen = new Set<number>();
    const result: number[] = [];
    for (const value of values) {
        const no = Math.round(Number(value));
        if (!Number.isFinite(no) || no <= 0 || seen.has(no)) continue;
        seen.add(no);
        result.push(no);
    }
    return result;
}

function uniqueTitles(values: unknown[]) {
    const seen = new Set<string>();
    const result: string[] = [];
    for (const value of values) {
        const title = String(value || "").trim();
        const key = produceAssetMatchKey(title);
        if (!title || !key || seen.has(key)) continue;
        seen.add(key);
        result.push(title);
    }
    return result;
}

function defaultSummary(shotNos: number[], needsAssetConfirm: boolean, scriptChanged: boolean) {
    const shots = shotNos.length ? `第${shotNos.join("、")}镜` : "相关镜头";
    if (scriptChanged) return `剧情有改动，确认资产后只改${shots}的提示词，视频请手动生成。`;
    if (needsAssetConfirm) return `资产需要更新，会先重出相关资产图，确认资产后只改${shots}的提示词，视频请手动生成。`;
    return `只改${shots}的提示词，视频请手动生成。`;
}
