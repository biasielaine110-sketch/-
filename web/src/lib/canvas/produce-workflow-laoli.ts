/**
 * 出片工作流-漫剧老李的状态与提示词。
 * 原出片工作流和 HappyWan 工作流不读这份状态。
 */
import { extractJsonObject, groupProduceShotsForVideo, produceScriptDurationLine, produceWorkflowStageLabel, readProduceWorkflow, type CanvasProduceWorkflowState, type ProduceWorkflowAsset, type ProduceWorkflowInputs, type ProduceWorkflowShot, type ProduceWorkflowStage, type ProduceWorkflowVideoGroup } from "@/lib/canvas/produce-workflow";
import type { ProduceWorkflowAction } from "@/lib/canvas/produce-workflow-run";
import type { CanvasNodeMetadata } from "@/types/canvas";

export type ProduceWorkflowLaoliAction = ProduceWorkflowAction | "optimizeScript";

export type LaoliAspect = "9:16" | "16:9" | "21:9";
export type LaoliMarket = "domestic" | "overseas";
export type LaoliIntensity = "R1" | "R2" | "R3";

const LAOLI_INTENSITY_COPY: Record<LaoliIntensity, { title: string; writing: string }> = {
    R1: {
        title: "R1 写实克制",
        writing: "动作写短、幅度小。开局不强制硬撞，1.5秒内发生攻防接触即可。以真实受力反馈为主：身体被打偏、后退、脚步犁地，手里的东西还在不在。不强制气爆和特效。允许收势或悬念收尾。不套高燃套路，不写大招光效盖住人物。",
    },
    R2: {
        title: "R2 商业高燃",
        writing: "开局0.5秒内出现对立招式正面硬撞。至少一段近景连续对招。打击点明确，受击者身体被打偏、后退或倒地，并有气爆或环境反馈。8到12秒出现局势逆转。最后一帧停在终结技命中、重创失衡或冲击波炸开，不写平缓收势。蓄力在运动中完成，不写站桩对峙。",
    },
    R3: {
        title: "R3 玄幻大招",
        writing: "开局必有硬撞。用法宝、术法和能量对打，不硬套武侠拳脚。先写出手，再写命中和受击，特效服务动作，不让光效盖住人物。常规交锋能量色和大招能量色分开。终结技按破局、绽放、余震展开，最后一帧停在最高潮定格。",
    },
};

export function readLaoliIntensity(value: unknown): LaoliIntensity | "" {
    return value === "R1" || value === "R2" || value === "R3" ? value : "";
}

export function laoliIntensityTitle(intensity: LaoliIntensity) {
    return LAOLI_INTENSITY_COPY[intensity].title;
}

export function laoliIntensityWriting(intensity: LaoliIntensity) {
    return LAOLI_INTENSITY_COPY[intensity].writing;
}

export type CanvasProduceWorkflowLaoliState = CanvasProduceWorkflowState & {
    laoliAspect?: LaoliAspect;
    laoliMarket?: LaoliMarket;
    laoliIntensity?: LaoliIntensity | "";
};

export function readProduceWorkflowLaoli(metadata?: CanvasNodeMetadata | null): CanvasProduceWorkflowLaoliState {
    const raw = metadata?.produceWorkflowLaoli;
    const base = readProduceWorkflow({ produceWorkflow: raw });
    const shots = raw && typeof raw === "object" && Array.isArray(raw.shots) ? raw.shots.filter(isLaoliShot).map(normalizeLaoliShot) : [];
    const aspect = raw && typeof raw === "object" && (raw.laoliAspect === "16:9" || raw.laoliAspect === "21:9" || raw.laoliAspect === "9:16") ? raw.laoliAspect : "9:16";
    const market = raw && typeof raw === "object" && raw.laoliMarket === "overseas" ? "overseas" : "domestic";
    const intensity = raw && typeof raw === "object" ? readLaoliIntensity(raw.laoliIntensity) : "";
    return { ...base, shots, laoliAspect: aspect, laoliMarket: market, laoliIntensity: intensity };
}

export function laoliStageLabel(stage?: string) {
    if (stage === "planning_shots") return "正在写漫剧老李分镜";
    if (stage === "shots_ready") return "漫剧老李分镜已就绪，待铺视频链路";
    return produceWorkflowStageLabel(stage as ProduceWorkflowStage);
}

export function laoliLockLine(state: Pick<CanvasProduceWorkflowLaoliState, "laoliAspect" | "laoliMarket" | "laoliIntensity">) {
    const aspect = state.laoliAspect === "16:9" || state.laoliAspect === "21:9" ? state.laoliAspect : "9:16";
    const market = state.laoliMarket === "overseas" ? "海外发行" : "国内精品";
    const intensity = readLaoliIntensity(state.laoliIntensity);
    const intensityLine = intensity ? `动作强度：${laoliIntensityTitle(intensity)}。${laoliIntensityWriting(intensity)}` : "";
    return [`发行：${market}。画幅：${aspect}。`, intensityLine].filter(Boolean).join("");
}

export function buildLaoliScriptMessages(input: {
    brief: string;
    texts: ProduceWorkflowInputs["texts"];
    imageCount: number;
    videoTitles: string[];
    textModelLabel: string;
    locks: string;
    scriptSeconds?: number;
}) {
    const linked = input.texts.map((item) => `【${item.title}】\n${item.content}`).join("\n\n");
    return [
        {
            role: "system" as const,
            content: [
                "你是画布「出片工作流-漫剧老李」的编剧。只写可拍摄的中文分场剧本，不生图、不生视频。",
                "遵守漫剧老李的剧本规程。场景标题用「内/外 · 地点 · 时间」。对白写「角色：台词」。",
                input.locks,
                produceScriptDurationLine(input.scriptSeconds),
                "不要输出注释，不要解释流程。",
            ]
                .filter(Boolean)
                .join("\n"),
        },
        {
            role: "user" as const,
            content: [
                `创作需求：\n${input.brief.trim() || "（未填写，请根据连线材料写一集短剧）"}`,
                linked ? `连线文本：\n${linked}` : "",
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

export function buildLaoliOptimizeScriptMessages(input: { script: string; brief: string; locks: string; textModelLabel: string }) {
    return [
        {
            role: "system" as const,
            content: [
                "你是画布「出片工作流-漫剧老李」的剧本优化员。只输出优化后的完整剧本，不生图、不生视频。",
                "原稿里的事件、人物、场次顺序和结局保持不动。不新增人物，不删场，不改情节结果。",
                "只补看得见的神态、动作和站位：谁在画面哪一侧，脸和身体朝哪，手在做什么，表情怎么变。",
                "台词意思保持原句。可以把书面说法改成这个角色会说出口的口语，不改谁在说，不删关键信息，不另写新对白。",
                "场景标题用「内/外 · 地点 · 时间」。对白写「角色：台词」。",
                input.locks,
                "不要输出注释，不要解释改了什么，不要写创作说明。",
            ].join("\n"),
        },
        {
            role: "user" as const,
            content: [
                input.brief.trim() ? `创作需求，只作语气参考，不得据此改事件：\n${input.brief.trim()}` : "",
                `原稿：\n${input.script.trim()}`,
                `本步只用文本模型「${input.textModelLabel}」优化这份剧本。`,
            ]
                .filter(Boolean)
                .join("\n\n"),
        },
    ];
}

export function buildLaoliAssetMessages(input: { brief: string; script: string; imageModelLabel: string; locks: string; aspect: LaoliAspect }) {
    return [
        {
            role: "system" as const,
            content: [
                "你是画布「出片工作流-漫剧老李」的资产提示词整理员。只输出 JSON，不要解释。",
                '格式：{"assets":[{"role":"character|scene|prop","title":"资产名","prompt":"生图提示词","size":"比例"}]}',
                "每个角色、每个场景、每件关键道具各出一条。角色 title 只用角色名。",
                "角色要覆盖剧本里所有会露脸、开口或有动作的人物，不要只列主角和关键人物：有名字、有台词、有互动、反复出场或推动情节的重要配角也要各出一条；只有无姓名、无台词、一闪而过的背景群演才不单列。",
                "角色 prompt 写成一张 16:9 四格横排设定板：正面半身、侧面半身、正面全身、背面全身。同一人同一套服装，无文字无边框。不要写成 2×2。size 用 16:9。",
                `场景 size：室外大场景、街景、大远景或竖屏用 16:9；当前成片画幅是 ${input.aspect}。横屏大中型室内可用 21:9。场景图里不出现人物。`,
                "道具 size 用 16:9，画面里只有这一件道具，不出现人手和人脸。",
                "提示词按当前画布生图模型来写。",
                input.locks,
            ].join("\n"),
        },
        {
            role: "user" as const,
            content: `需求：\n${input.brief}\n\n剧本：\n${input.script}\n\n默认生图模型：${input.imageModelLabel}`,
        },
    ];
}

export function buildLaoliShotMessages(input: {
    brief: string;
    script: string;
    assets: ProduceWorkflowAsset[];
    locks: string;
    episodeLabel?: string;
}) {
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
                "你是画布「出片工作流-漫剧老李」的分镜导演。只输出 JSON，不要解释。",
                '格式：{"shots":[{"no":1,"title":"镜头1","prompt":"投喂提示词","blocking":"人物站位","seconds":"6","assetTitles":["资产名"]}]}',
                "每镜 prompt 按漫剧老李投喂顺序写：【画幅】【站位】【画面】【对白】【声音】【结束】。",
                "blocking 单独写这一镜 00:00 的人物站位。同场后续镜承接上一镜，左右不要对调。",
                "全景、远景逐个点名在场角色和方位。动作写成看得见的部位变化。换机位硬切时演满到最后一帧，不写末尾定格。",
                "对白写成「角色：台词」。没有人说话写「对白：无」。台词不要再套【】。超过 1.2 秒的镜头，台词不超过每秒 6 个字。声音只留现场声，禁止配乐、BGM、旁白。",
                "若某角色开口说话，必须在 prompt 里另写一行「角色音色：角色名：年纪与音色描述」（如「胡景元：四十多岁男声，音色低沉温厚，语速偏慢」），多个说话角色用「｜」分隔；没有说话就不写这行。",
                "assetTitles 只写已确认资产名。单镜 4 到 8 秒，最多 24 镜。",
                "不要写视频模型名，不要写字幕。",
                input.locks,
                input.episodeLabel ? `现在只写${input.episodeLabel}的分镜。` : "",
            ]
                .filter(Boolean)
                .join("\n"),
        },
        {
            role: "user" as const,
            content: `需求：\n${input.brief}\n\n${input.episodeLabel ? `${input.episodeLabel}剧本` : "剧本"}：\n${input.script}\n\n已确认资产：\n${assetLines}`,
        },
    ];
}

export function parseLaoliAssets(raw: string): ProduceWorkflowAsset[] {
    const data = extractJsonObject(raw) as { assets?: unknown } | null;
    const list = Array.isArray(data?.assets) ? data.assets : [];
    const parsed = list
        .map((item) => {
            const row = item as Record<string, unknown>;
            const role = row.role === "scene" || row.role === "prop" ? row.role : "character";
            const title = String(row.title || "").trim();
            const prompt = String(row.prompt || "").trim();
            const fallbackSize = role === "character" ? "16:9" : "16:9";
            const size = String(row.size || fallbackSize).trim() || fallbackSize;
            return { role, title, prompt, size } satisfies ProduceWorkflowAsset;
        })
        .filter((item) => item.title && item.prompt);
    const seen = new Set<string>();
    return parsed.filter((item) => {
        const key = `${item.role}:${item.title}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
    });
}

export function parseLaoliShots(raw: string): ProduceWorkflowShot[] {
    const data = extractJsonObject(raw) as { shots?: unknown } | null;
    const list = Array.isArray(data?.shots) ? data.shots : [];
    return list
        .map((item, index) => normalizeLaoliShot(item, index))
        .filter((item) => item.prompt)
        .slice(0, 24);
}

export function laoliShotIssues(shots: readonly ProduceWorkflowShot[]) {
    const issues: string[] = [];
    shots.forEach((shot) => {
        const text = `${shot.prompt}\n${shot.blocking || ""}`;
        if (!String(shot.blocking || "").trim()) issues.push(`第${shot.no}镜没有人物站位`);
        if (/BGM|配乐|背景音乐|歌曲|哼唱/.test(text)) issues.push(`第${shot.no}镜写了配乐`);
        if (/字幕/.test(shot.prompt) && !/禁字幕|不要字幕|无字幕/.test(shot.prompt)) issues.push(`第${shot.no}镜写了字幕`);
    });
    return issues;
}

export function formatLaoliShotPlan(shots: readonly ProduceWorkflowShot[]) {
    return shots
        .map((shot) => {
            const blocking = shot.blocking ? `\n人物站位：${shot.blocking}` : "";
            const assets = shot.assetTitles.length ? `\n资产：${shot.assetTitles.join("、")}` : "";
            const episode = shot.episode ? `第${shot.episode}集 · ` : "";
            return `${episode}${shot.no}. ${shot.title} · ${shot.seconds}秒\n${shot.prompt}${blocking}${assets}`;
        })
        .join("\n\n");
}

export function laoliLayoutSignature(state: Pick<CanvasProduceWorkflowLaoliState, "shots" | "videoMergeMode" | "shotsPerVideo" | "secondsPerVideo" | "laoliAspect" | "laoliIntensity">, groupKey: string) {
    return [state.laoliAspect || "9:16", readLaoliIntensity(state.laoliIntensity) || "none", groupKey].join("|");
}

/** 审片按铺出来的视频链路节点计，不按原始单镜。 */
export function laoliReviewVideoRows(state: Pick<CanvasProduceWorkflowLaoliState, "shots" | "videoMergeMode" | "shotsPerVideo" | "secondsPerVideo">) {
    return groupProduceShotsForVideo(state).map((group, index) => ({
        no: index + 1,
        title: group.title,
        shots: group.shots,
        prompt: group.prompt,
        seconds: group.seconds,
    }));
}

export function laoliShotNosToVideoNos(groups: readonly ProduceWorkflowVideoGroup[], shotNos: readonly number[]) {
    const wanted = new Set(shotNos);
    return groups.flatMap((group, index) => (group.shots.some((shot) => wanted.has(shot.no)) ? [index + 1] : []));
}

function isLaoliShot(value: unknown): value is ProduceWorkflowShot {
    if (!value || typeof value !== "object") return false;
    const item = value as ProduceWorkflowShot;
    return Boolean(String(item.prompt || "").trim());
}

function normalizeLaoliShot(value: unknown, index = 0): ProduceWorkflowShot {
    const row = (value || {}) as Record<string, unknown>;
    const no = Number(row.no) > 0 ? Number(row.no) : index + 1;
    const names = Array.isArray(row.assetTitles) ? row.assetTitles : typeof row.assetTitles === "string" ? String(row.assetTitles).split(/[,，、;；\n]/) : [];
    const episode = Number(row.episode);
    const blocking = String(row.blocking || "").trim();
    return {
        no,
        title: String(row.title || `镜头${no}`).trim() || `镜头${no}`,
        prompt: String(row.prompt || "").trim(),
        seconds: String(row.seconds || "5").trim() || "5",
        assetTitles: names.map((name) => String(name || "").trim()).filter(Boolean),
        ...(blocking ? { blocking } : {}),
        ...(episode > 0 ? { episode } : {}),
    };
}
