/**
 * 出片工作流-志怪的状态与分段解析。
 * 原出片工作流、HappyWan、船长都不读这份状态。
 */
import {
    extractJsonObject,
    produceWorkflowStageLabel,
    readProduceWorkflow,
    produceScriptDurationLine,
    PRODUCE_OPTIMIZED_SCRIPT_MARK,
    type CanvasProduceWorkflowState,
    type ProduceWorkflowStage,
} from "@/lib/canvas/produce-workflow";
import type { CanvasNodeMetadata } from "@/types/canvas";

export type ZhiguaiAspect = "9:16" | "16:9";

export type ZhiguaiSegment = {
    no: number;
    title: string;
    prompt: string;
    seconds: string;
    assetTitles: string[];
    episode?: number;
};

export type CanvasProduceWorkflowZhiguaiState = CanvasProduceWorkflowState & {
    zhiguaiAspect?: ZhiguaiAspect;
    segments?: ZhiguaiSegment[];
};

/** 志怪默认 15 秒一段，长段模式可到 30 秒。画布视频下限仍按 4 秒拦住。 */
export const ZHIGUAI_SEGMENT_MIN_SECONDS = 4;
export const ZHIGUAI_SEGMENT_MAX_SECONDS = 30;
export const ZHIGUAI_PROMPT_MAX_CHARS = 15000;

export function readProduceWorkflowZhiguai(metadata?: CanvasNodeMetadata | null): CanvasProduceWorkflowZhiguaiState {
    const raw = metadata?.produceWorkflowZhiguai;
    const base = readProduceWorkflow({ produceWorkflow: raw });
    const aspect = raw && typeof raw === "object" && (raw.zhiguaiAspect === "9:16" || raw.zhiguaiAspect === "16:9") ? raw.zhiguaiAspect : "16:9";
    const segments = raw && typeof raw === "object" && Array.isArray(raw.segments) ? raw.segments.filter(isSegment).map(normalizeSegment) : [];
    return { ...base, zhiguaiAspect: aspect, segments };
}

export function zhiguaiStageLabel(stage?: string) {
    if (stage === "planning_shots") return "正在写志怪分镜";
    if (stage === "shots_ready") return "志怪分镜已就绪，待铺视频链路";
    return produceWorkflowStageLabel(stage as ProduceWorkflowStage);
}

export function clampZhiguaiSegmentSeconds(value: unknown) {
    const raw = Math.round(Number(String(value ?? "").replace(/[^\d.]/g, "")));
    if (!Number.isFinite(raw) || raw <= 0) return 15;
    return Math.min(ZHIGUAI_SEGMENT_MAX_SECONDS, Math.max(ZHIGUAI_SEGMENT_MIN_SECONDS, raw));
}

export function parseZhiguaiSegments(raw: string): ZhiguaiSegment[] {
    const data = extractJsonObject(raw) as { segments?: unknown } | null;
    const list = Array.isArray(data?.segments) ? data.segments : [];
    const parsed = list.filter(isSegment).map(normalizeSegment);
    if (parsed.length) return parsed.map((segment, index) => ({ ...segment, no: index + 1 }));
    const text = String(raw || "").trim();
    if (text.includes("【参考职责】") || text.includes("【全局光影画风】")) {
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

export function formatZhiguaiSegmentPlan(segments: ZhiguaiSegment[]) {
    return segments
        .map((segment) => {
            const episode = segment.episode ? `第${segment.episode}集 · ` : "";
            const assets = segment.assetTitles.length ? `\n资产：${segment.assetTitles.join("、")}` : "";
            return `${episode}${segment.no}. ${segment.title} · ${segment.seconds}秒\n${segment.prompt}${assets}`;
        })
        .join("\n\n");
}

export function withCanvasImageMentions(prompt: string) {
    return String(prompt || "").replace(/@(?:图|Image)\s*(\d+)/gi, "@图片$1");
}

export function zhiguaiLayoutSignature(
    segments: readonly ZhiguaiSegment[],
    aspect: ZhiguaiAspect,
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

export function buildZhiguaiScriptMessages(input: {
    brief: string;
    linked: string;
    imageCount: number;
    videoTitles: string[];
    aspect: ZhiguaiAspect;
    textModelLabel: string;
    scriptSeconds?: number;
    optimizeScript?: string;
}) {
    const optimizing = Boolean(input.optimizeScript?.trim());
    return [
        {
            role: "system" as const,
            content: [
                "你是画布「出片工作流-志怪」的编剧。只写可拍摄的中文分场剧本，不生图、不生视频。",
                optimizing
                    ? `先列出原稿里不合理、接不上或拍不出来的地方，再输出「${PRODUCE_OPTIMIZED_SCRIPT_MARK}」，后面只放优化后的完整剧本。不另起新故事，不改结局。`
                    : "先立情绪支点、一句点题台词和开场黄金三镜，再写成完整分场。",
                "场景标题用「内/外 · 地点 · 时间」。对白写「角色：台词」。动作必须看得见。",
                `全片画幅锁定为 ${input.aspect === "16:9" ? "16:9 横屏" : "9:16 竖屏"}。不要再发确认卡。`,
                produceScriptDurationLine(input.scriptSeconds),
                "不要输出注释，不要解释流程。",
            ]
                .filter(Boolean)
                .join("\n"),
        },
        {
            role: "user" as const,
            content: [
                `创作需求：\n${input.brief.trim() || "（未填写，请根据连线材料写一集志怪短剧）"}`,
                optimizing ? `待优化剧本：\n${input.optimizeScript}` : "",
                input.linked && !optimizing ? `连线文本：\n${input.linked}` : "",
                input.videoTitles.length ? `已接入参考视频：${input.videoTitles.join("、")}。` : "",
                input.imageCount ? `已接入参考图 ${input.imageCount} 张。` : "",
                produceScriptDurationLine(input.scriptSeconds),
                `本步只用文本模型「${input.textModelLabel}」写剧本。`,
            ]
                .filter(Boolean)
                .join("\n\n"),
        },
    ];
}

export function buildZhiguaiAssetMessages(input: { brief: string; script: string; aspect: ZhiguaiAspect; imageModelLabel: string }) {
    return [
        {
            role: "system" as const,
            content: [
                "你是画布「出片工作流-志怪」的资产导演。只输出 JSON，不要解释。",
                '格式：{"assets":[{"role":"character|scene|prop","title":"资产名","prompt":"生图提示词","size":"9:16或16:9"}]}',
                "按志怪资产规程写角色双图、场景空镜和关键道具。场景空镜要把光写进图里。角色图不要纯白底。",
                "每个角色、每个主要场景、每件关键道具各出一条。title 只用干净名字。",
                `角色图默认 16:9。场景图跟随全片画幅 ${input.aspect}。`,
                "不要输出注释，不要调用外部生图接口。",
            ].join("\n"),
        },
        {
            role: "user" as const,
            content: [`创作需求：\n${input.brief.trim() || "（未填写）"}`, `剧本：\n${input.script}`, `本步按当前生图模型「${input.imageModelLabel}」写提示词。`].join("\n\n"),
        },
    ];
}

export function buildZhiguaiShotMessages(input: {
    brief: string;
    script: string;
    aspect: ZhiguaiAspect;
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
                "你是画布「出片工作流-志怪」的分镜导演。只输出 JSON，不要解释。",
                '格式：{"segments":[{"title":"第1段","seconds":"15","prompt":"志怪视频提示词全文","assetTitles":["资产名"]}]}',
                "每段 prompt 必须是可直接投喂的 JAC 骨架，包含：【参考职责】【全局光影画风】【场景布局】【注意事项】【角色声音】，再按镜头写画面。",
                `全片画幅锁定为 ${input.aspect === "16:9" ? "16:9 横屏" : "9:16 竖屏"}。`,
                `每段时长 ${ZHIGUAI_SEGMENT_MIN_SECONDS} 到 ${ZHIGUAI_SEGMENT_MAX_SECONDS} 秒。默认贴近 13 到 15 秒，不要留碎尾。超过 ${ZHIGUAI_SEGMENT_MAX_SECONDS} 秒必须拆成下一段。`,
                "参考图编号按下表固定，prompt 里只用这些 @图片N。全局光影只在段头写一次。",
                "台词逐字写全。默认无BGM，只保留对白和现场声。负面约束写进【注意事项】。",
                "assetTitles 只写本段实际用到的资产名。",
                "不要输出注释，不要提外部生成平台。",
                input.episodeLabel ? `现在只写${input.episodeLabel}，不要把另一集的情节写进来。` : "",
            ]
                .filter(Boolean)
                .join("\n"),
        },
        {
            role: "user" as const,
            content: [`创作需求：\n${input.brief.trim() || "（未填写）"}`, `剧本：\n${input.script}`, assetLines ? `已确认资产，编号固定：\n${assetLines}` : "还没有资产图。"].join("\n\n"),
        },
    ];
}

function isSegment(value: unknown): value is ZhiguaiSegment {
    if (!value || typeof value !== "object") return false;
    const item = value as ZhiguaiSegment;
    return Boolean(String(item.prompt || "").trim());
}

function normalizeSegment(segment: ZhiguaiSegment): ZhiguaiSegment {
    const prompt = withCanvasImageMentions(String(segment.prompt || "").trim());
    const seconds = String(clampZhiguaiSegmentSeconds(segment.seconds || readSecondsFromPrompt(prompt)));
    const assetTitles = Array.isArray(segment.assetTitles) ? segment.assetTitles.map((name) => String(name || "").trim()).filter(Boolean) : [];
    const episode = Number(segment.episode) || 0;
    return {
        no: Number(segment.no) > 0 ? Number(segment.no) : 1,
        title: String(segment.title || "").trim() || `第${Number(segment.no) > 0 ? Number(segment.no) : 1}段`,
        prompt,
        seconds,
        assetTitles,
        ...(episode ? { episode } : {}),
    };
}

function readSecondsFromPrompt(prompt: string) {
    const match = String(prompt || "").match(/(\d+(?:\.\d+)?)\s*秒/);
    return match ? match[1] : "15";
}
