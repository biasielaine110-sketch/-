/**
 * 「《长安异闻录》格式」/「转为方案04格式」的**确定性重排**（用户 2026-12-21）。
 *
 * 用户原话：右键转格式能不能类似 AB 镜，只是把提示词文本换个排布方式，不重新生成？
 * ——能。这两个此前走 LLM 队列（点一下等半天还得挑模型），本模块改成与
 * `ab-shot-prompt-format` 同款的纯函数直出：解析原文里的镜头块 / 标签字段 / 对白 /
 * 禁止项，按目标模板重排，**内容零生成、零改写**，点完立即生效。
 *
 * 口径：
 *  - 「【资产锁定】」块不参与转换（复用 `splitChanganAssetLockBlock`，转完原样接回最前）；
 *  - 认得的标签按同义词表落位，认不得的标签行与散行进「剧情节点 / 主体与动作」，
 *    **绝不丢内容**；没提到的模板字段一律填「无」；
 *  - 已经是目标格式的原文原样返回（幂等，防手滑连转两遍把骨架当正文再排一遍）；
 *  - 方案04 末尾合规尾巴与铺链路同文（`STORY_SCRIPT_DIRECTOR_SOUND_NOTE`）；
 *  - 内联锁定 `（@名字）` 统一改写成 `（@图片N）`（复用 `rewriteInlineLocksToImageLabels`）。
 */

import { STORY_SCRIPT_DIRECTOR_SOUND_NOTE, STORY_SCRIPT_DIRECTOR_SOUND_NOTE_LINES } from "@/constant/story-script";
import { splitChanganAssetLockBlock } from "@/lib/canvas/changan-prompt-format";
import { parseAssetLockNameToImageLabel, rewriteInlineLocksToImageLabels } from "@/lib/canvas/script-asset-binding";

/* ------------------------------------------------------------------ */
/* 解析：把任意提示词正文拆成 镜头块 / 对白 / 标签字段 / 散行           */
/* ------------------------------------------------------------------ */

type Dialogue = { speaker: string; text: string };

type ParsedShot = {
    /** 镜号（第1镜 / G01-S01 里的数字），从 1 起连续编号时忽略原文号 */
    no: number;
    fields: Map<string, string[]>;
    dialogues: Dialogue[];
    /** 镜内没有标签的散行（站位段落 / 画面描述兜底） */
    prose: string[];
};

type ParsedBody = {
    shots: ParsedShot[];
    /** 全部对白（镜内 + 镜外），按出现顺序 */
    dialogues: Dialogue[];
    globalFields: Map<string, string[]>;
    /** 镜外散行（含认不得的「标签：值」行原文） */
    prose: string[];
    /** 禁止项行（禁止 / 不得 / 不要 / 严禁 开头） */
    bans: string[];
};

/**
 * 标签同义词表：归一化 key → 语义槽。
 * 🔴 只收「排布需要」的槽位；认不得的 key 返回空，值原样留在散行里，不丢内容。
 */
const LABEL_CANON: Record<string, string> = {
    时长: "dur", duration: "dur", 秒数: "dur", 持续时长: "dur",
    景别: "shot", "景别／机位": "shotcam", "景别/机位": "shotcam",
    机位: "cam", 机位高度: "cam", 拍摄角度: "cam", 角度: "cam",
    焦段: "lens", 焦距: "lens",
    运镜: "move", 运镜方式: "move", 摄影运动: "move", 镜头运动: "move", 运动方式: "move", 摄影机运动: "move",
    画面内容: "visual", 画面: "visual", 画面描述: "visual", 主体与动作: "visual", 主体: "visual", 描述: "visual",
    人物动作: "action", 动作: "action",
    对白: "dialogue", 台词: "dialogue", 对白内容: "dialogue",
    对白编号: "dialogno",
    情绪: "emotion", 情绪变化: "emotion", 情绪起点: "emotion", 情绪落点: "emotion", 情绪状态: "emotion",
    转场: "transition", 转场建议: "transition", 衔接: "transition", 与下一镜衔接方式: "transition", 衔接方式: "transition", 切镜: "transition",
    站位: "blocking", 人物站位: "blocking", 人物站位与构图: "blocking", 构图: "blocking", 走位: "blocking", 人物位置: "blocking", 位置: "blocking",
    光影: "light", 光影与色调: "light", 光线: "light", 色调: "light", 灯光: "light", 照明: "light",
    场景: "scene", 场景名: "scene", 地点: "scene", 环境: "scene",
    环境音: "sound", 音效: "sound", 声音: "sound",
    音乐: "music", 音乐要求: "music", 背景音乐: "music", bgm: "music",
    时代与时间: "era", 时代: "era", 年代: "era", 时期: "era",
    服装: "costume", 服装与器物: "costume", 造型: "costume",
    剧情节点: "synopsis", 剧情: "synopsis", 梗概: "synopsis", 剧情描述: "synopsis", 故事: "synopsis", 简介: "synopsis",
    目标: "goal", 人物目标: "goal", 角色目标: "goal",
    阻碍: "obstacle", 策略: "strategy", 微表情: "microexpr", 身体动作: "bodyaction",
    摄影交流轴线: "axis", 轴线: "axis", "180度轴线": "axis",
    道具: "prop", 道具位置: "prop", 道具初始位置: "prop",
    主光源: "keylight", 光源: "keylight", 光源方向: "lightdir", 环境明暗: "lightlevel", 材质: "material", 材质要求: "material",
    人物声音绑定: "voicebind", 声音绑定: "voicebind",
};

function normalizeLabelKey(label: string) {
    return label.trim().toLowerCase().replace(/\s+/g, "");
}

/** 镜头块头：`第1镜` / `- **第2镜**` / `镜头3` / `G01-S04｜…`。 */
const SHOT_HEAD = /^\s*(?:[-*]\s*)?(?:\*\*)?\s*(?:第\s*(\d+)\s*镜|镜头\s*(\d+)|G\d+-S(\d+))(?:\*\*)?\s*(?:[：:｜].*)?$/;

/** 对白行：`角色名：“台词。”` / `角色A："台词"`（带引号才算，裸 `名：内容` 是普通标签）。 */
const DIALOGUE_LINE = /^\s*(?:[-*]\s*)?([^\s：:*｜“”"]{1,16})\s*[：:]\s*[“"]\s*([^”"]*?)[”"]\s*。?\s*$/;

/** 对白总账头（长安 04 节）：`L1｜人物A｜音频资产：`，台词在下一行引号里。 */
const LEDGER_HEAD = /^\s*L\d+\s*[｜]\s*([^｜：:]+)[｜]/;

/** 标签行：`- **时长：**4秒` / `景别：中景` / `**运镜：**推镜。`。 */
const LABEL_LINE = /^\s*(?:[-*]\s*)?(?:\*\*)?\s*([^：:*｜]{1,20}?)\s*(?:\*\*)?\s*[：:]\s*(?:\*\*)?\s*(.*)$/;

/** 结构性行：分隔线 / markdown 标题 / 章节头 / 模板固定句，一律不进正文。 */
function isStructuralLine(line: string) {
    if (/^#{1,6}\s/.test(line) || /^[*={~-]{3,}$/.test(line) || /^-{3,}\s*$/.test(line)) return true;
    if (/^【\d{2}｜/.test(line) || line === "【资产锁定】" || line === "【禁止项】" || line === "【强制声明】") return true;
    if (/^多镜头连续片段/.test(line)) return true;
    if (/^人物站位，?\s*$/.test(line)) return true;
    if (/^(每句执行一次|无对白的镜头明确填写)/.test(line)) return true;
    if (/^《长安异闻录》/.test(line)) return true;
    // 方案04 合规尾巴四行（原文里已有时不再收，结尾由程序统一补）
    if (STORY_SCRIPT_DIRECTOR_SOUND_NOTE_LINES.some((note) => line === note)) return true;
    return false;
}

function isBanLine(line: string) {
    return /^(?:[-*]\s*)?(?:\*\*)?\s*(?:禁止|不得|不要|严禁)/.test(line) && !LABEL_LINE.test(line);
}

function parsePromptBody(body: string): ParsedBody {
    const result: ParsedBody = { shots: [], dialogues: [], globalFields: new Map(), prose: [], bans: [] };
    const lines = String(body ?? "").replace(/\r\n?/g, "\n").split("\n");
    let current: ParsedShot | null = null;

    const pushDialogue = (dialogue: Dialogue) => {
        result.dialogues.push(dialogue);
        if (current) current.dialogues.push(dialogue);
    };
    const assign = (canon: string, value: string) => {
        const clean = value.trim();
        if (!clean || clean === "无" || clean === "无。") return;
        const target = current ? current.fields : result.globalFields;
        const list = target.get(canon) || [];
        list.push(clean);
        target.set(canon, list);
    };

    for (let index = 0; index < lines.length; index += 1) {
        const line = lines[index].trim();
        if (!line || isStructuralLine(line)) continue;
        if (isBanLine(line)) {
            result.bans.push(line.replace(/^\s*(?:[-*]\s*)?(?:\*\*)?\s*/, "").replace(/[。：:]$/, ""));
            continue;
        }

        const head = line.match(SHOT_HEAD);
        if (head) {
            const no = Number(head[1] || head[2] || head[3]) || result.shots.length + 1;
            current = { no, fields: new Map(), dialogues: [], prose: [] };
            result.shots.push(current);
            continue;
        }

        // 长安对白总账头：台词多半在下一行的引号里
        const ledger = line.match(LEDGER_HEAD);
        if (ledger) {
            const speaker = ledger[1].trim();
            const inline = line.match(/[“"]\s*([^”"]*?)\s*[”"]/);
            if (inline) {
                pushDialogue({ speaker, text: inline[1] });
            } else {
                for (let look = index + 1; look < lines.length; look += 1) {
                    const next = lines[look].trim();
                    if (!next) continue;
                    const quoted = next.match(/^[“"]\s*([^”"]*?)\s*[”"]/);
                    if (quoted) {
                        pushDialogue({ speaker, text: quoted[1] });
                        index = look;
                    }
                    break;
                }
            }
            continue;
        }

        const dialogue = line.match(DIALOGUE_LINE);
        if (dialogue && dialogue[2].trim()) {
            pushDialogue({ speaker: dialogue[1].trim(), text: dialogue[2].trim() });
            continue;
        }

        const label = line.match(LABEL_LINE);
        if (label) {
            const canon = LABEL_CANON[normalizeLabelKey(label[1])];
            if (canon) {
                assign(canon, label[2]);
                continue;
            }
        }

        // 散行（含认不得的「标签：值」原文）：镜内归镜，镜外归全局
        if (current) current.prose.push(line);
        else result.prose.push(line);
    }
    return result;
}

/* ------------------------------------------------------------------ */
/* 公共小工具                                                          */
/* ------------------------------------------------------------------ */

function firstField(fields: Map<string, string[]>, ...canons: string[]) {
    for (const canon of canons) {
        const value = fields.get(canon)?.join("；");
        if (value) return value;
    }
    return "";
}

function parseSeconds(raw: string | undefined) {
    const match = String(raw ?? "").match(/(\d+(?:\.\d+)?)\s*(?:秒|s|S)/) || String(raw ?? "").match(/^\s*(\d+(?:\.\d+)?)\s*$/);
    const value = match ? Number(match[1]) : 0;
    return Number.isFinite(value) && value > 0 ? value : 4;
}

function formatTimecode(seconds: number) {
    const total = Math.max(0, Math.round(seconds));
    const mm = String(Math.floor(total / 60)).padStart(2, "0");
    const ss = String(total % 60).padStart(2, "0");
    return `${mm}:${ss}`;
}

function withPeriod(value: string) {
    const clean = value.trim().replace(/[。]+$/, "");
    return clean ? `${clean}。` : "";
}

function shotBodyText(shot: ParsedShot) {
    return (
        firstField(shot.fields, "visual") ||
        firstField(shot.fields, "action") ||
        shot.prose.join(" ") ||
        ""
    );
}

/* ------------------------------------------------------------------ */
/* 方案04：确定性重排                                                   */
/* ------------------------------------------------------------------ */

/**
 * 把提示词正文确定性重排成「方案04 · 影视分镜导演」多镜头连续片段。
 * 不调模型：原文几镜输出就几镜（认不出镜号时整段算一镜），字段按同义词表落位，
 * 没提到的填「无」。已经是方案04 格式的原文原样返回。
 */
export function convertPromptToScheme04FormatDeterministic(prompt: string): string {
    const original = String(prompt ?? "");
    const { lock, rest } = splitChanganAssetLockBlock(original);
    if (!rest.trim()) return original;
    // 幂等：已是方案04（或长安 13 章节结构里的多镜片段声明）就不再重排
    if (/多镜头连续片段[（(]\s*共\s*\d+\s*镜\s*[）)]/.test(rest)) return original;

    const parsed = parsePromptBody(rest);
    const nameToLabel = parseAssetLockNameToImageLabel(lock);

    // 认不出任何镜号 → 整段正文算一镜（转场/时长取全局字段）
    const shots: ParsedShot[] = parsed.shots.length
        ? parsed.shots
        : [{ no: 1, fields: parsed.globalFields, dialogues: parsed.dialogues, prose: parsed.prose }];

    let cursor = 0;
    const blocks = shots.map((shot, index) => {
        const seconds = parseSeconds(firstField(shot.fields, "dur"));
        const start = cursor;
        cursor += seconds;
        const shotProse = shot.prose.join("");
        const subject = withPeriod(firstField(shot.fields, "visual", "action") || shotProse || "无");
        // 只有原文真的给了站位字段才在块尾补「人物站位，」段；否则不再把散行/画面描述抄一遍。
        // 口径与 `buildScheme04PipelineVideoPrompt` 一致：无站位内容时该段整块省略。
        const blocking = withPeriod(firstField(shot.fields, "blocking"));
        const dialogueLines = shot.dialogues.map((item) => `${item.speaker}：“${item.text}。”`);
        const lines = [
            `- **第${index + 1}镜**`,
            `- **时长：**${Math.round(seconds)}秒，${formatTimecode(start)}—${formatTimecode(cursor)}。`,
            `- **景别／机位：**${withPeriod(firstField(shot.fields, "shotcam", "shot", "cam") || "无")}`,
            `- **运镜：**${withPeriod(firstField(shot.fields, "move") || "无")}`,
            `- **人物站位与构图：**${blocking || "无。"}`,
            `- **主体与动作：**${subject}`,
            `- **光影与色调：**${withPeriod(firstField(shot.fields, "light") || "无")}`,
            `- **转场建议：**${withPeriod(firstField(shot.fields, "transition") || (index < shots.length - 1 ? "直切至下一镜" : "收尾"))}`,
            `- **对白：**`,
            dialogueLines.length ? dialogueLines.join("\n") : "无",
        ];
        if (blocking) lines.push("", "---", "人物站位，", blocking);
        return lines.join("\n");
    });

    let text = ["多镜头连续片段（共 " + shots.length + " 镜）：", "", "-------------", "", blocks.join("\n\n-------------\n\n"), "", "-------------", "", STORY_SCRIPT_DIRECTOR_SOUND_NOTE].join("\n");

    // 内联锁定统一成（@图片N），与铺链路同口径
    if (nameToLabel.size) text = rewriteInlineLocksToImageLabels(text, nameToLabel);

    return lock ? `${lock}\n\n${text}` : text;
}

/* ------------------------------------------------------------------ */
/* 长安异闻录：确定性重排                                               */
/* ------------------------------------------------------------------ */

const CHANGAN_POLICY_FILL = "全程强制执行。";

/**
 * 把提示词正文确定性重排成《长安异闻录》13 章节模板。
 * 不调模型：认得的标签按同义词表落位（对白进【04】、镜头进【06】、光线进【09】…），
 * 散行进【01】剧情节点，没提到的字段填「无」。已经是长安格式的原文原样返回。
 */
export function convertPromptToChanganFormatDeterministic(prompt: string): string {
    const original = String(prompt ?? "");
    const { lock, rest } = splitChanganAssetLockBlock(original);
    if (!rest.trim()) return original;
    // 幂等：已是长安模板就不再重排
    if (rest.includes("《长安异闻录》视频提示词标准模板") || /【0\d｜/.test(rest)) return original;

    const parsed = parsePromptBody(rest);
    const g = parsed.globalFields;
    const hasShots = parsed.shots.length > 0;
    const synopsis = parsed.prose.join("\n").trim();
    const era = firstField(g, "era");
    const scene = firstField(g, "scene");
    const blocking = firstField(g, "blocking");
    const axis = firstField(g, "axis");
    const move = firstField(g, "move");
    const light = firstField(g, "light", "keylight");
    const action = firstField(g, "action");
    const emotion = firstField(g, "emotion");
    const sound = firstField(g, "sound");
    const music = firstField(g, "music");
    const costume = firstField(g, "costume");
    const goal = firstField(g, "goal");
    const obstacle = firstField(g, "obstacle");
    const strategy = firstField(g, "strategy");
    const microExpr = firstField(g, "microexpr");
    const bodyAction = firstField(g, "bodyaction");

    // 镜头时间轴：时间码由各镜时长累加（认不出时长按 4 秒）
    let cursor = 0;
    let dialogueCursor = 0;
    const timelineBlocks = (hasShots ? parsed.shots : [{ no: 1, fields: g, dialogues: parsed.dialogues, prose: parsed.prose } as ParsedShot]).map((shot, index) => {
        const seconds = parseSeconds(firstField(shot.fields, "dur"));
        const start = cursor;
        cursor += seconds;
        const shotDialogueFrom = dialogueCursor;
        dialogueCursor += shot.dialogues.length;
        const dialogueNo = shot.dialogues.length
            ? dialogueCursor - shot.dialogues.length === dialogueCursor - 1
                ? `L${shotDialogueFrom + 1}`
                : `L${shotDialogueFrom + 1}–L${dialogueCursor}`
            : "无";
        const shotProse = shot.prose.join(" ");
        const lines = [
            `G01-S${String(index + 1).padStart(2, "0")}｜${formatTimecode(start)}–${formatTimecode(cursor)}`,
            `景别：${firstField(shot.fields, "shotcam", "shot") || "无"}`,
            `焦段：${firstField(shot.fields, "lens") || "无"}`,
            `机位：${firstField(shot.fields, "cam") || "无"}`,
            `摄影运动：${firstField(shot.fields, "move") || "无"}`,
            `画面内容：${firstField(shot.fields, "visual") || shotProse || "无"}`,
            `人物动作：${firstField(shot.fields, "action") || "无"}`,
            `对白编号：${dialogueNo}`,
            `情绪变化：${firstField(shot.fields, "emotion") || "无"}`,
            `与下一镜衔接方式：${firstField(shot.fields, "transition") || (index < (hasShots ? parsed.shots.length : 1) - 1 ? "直切" : "收尾")}`,
        ];
        return lines.join("\n");
    });

    // 对白总账：全量对白按 L1…Ln 编号
    const ledgerLines: string[] = [];
    if (parsed.dialogues.length) {
        parsed.dialogues.forEach((item, index) => {
            ledgerLines.push(`L${index + 1}｜${item.speaker}｜音频资产：`, `“${item.text}。”`);
        });
    } else {
        ledgerLines.push("无对白。");
    }

    // 表演引擎：说话人当人物 A / B；全局表演字段落在人物 A 上，其余填无
    const speakers = [...new Set(parsed.dialogues.map((item) => item.speaker).filter(Boolean))];
    const perfLines: string[] = [];
    for (let index = 0; index < 2; index += 1) {
        const slot = index === 0 ? "人物A" : "人物B";
        const speaker = speakers[index];
        perfLines.push(speaker ? `${slot}（${speaker}）：` : `${slot}：`);
        const firstOnly = index === 0;
        perfLines.push(
            `目标：${firstOnly ? goal || "无" : "无"}`,
            `阻碍：${firstOnly ? obstacle || "无" : "无"}`,
            `策略：${firstOnly ? strategy || "无" : "无"}`,
            `情绪起点：${firstOnly ? emotion || "无" : "无"}`,
            `微表情：${firstOnly ? microExpr || "无" : "无"}`,
            `身体动作：${firstOnly ? bodyAction || action || "无" : "无"}`,
            `情绪落点：${firstOnly ? emotion || "无" : "无"}`,
        );
    }

    // 最终目标：有镜时按镜串一遍画面内容（确定性拼接），再把镜外散行接上
    const finalTargetParts: string[] = [];
    if (hasShots) {
        parsed.shots.forEach((shot, index) => {
            const body = shotBodyText(shot) || "无";
            finalTargetParts.push(`第${index + 1}镜${body}。`.replace(/。。$/, "。"));
        });
    }
    if (synopsis) finalTargetParts.push(synopsis);
    const finalTarget = finalTargetParts.join("") || "无";

    const L: string[] = [];
    const field = (name: string, value: string) => L.push(`${name}${value || "无"}`);

    L.push("# 《长安异闻录》视频提示词标准模板 /sd25-pe");
    L.push("【01｜PROJECT / MODE】");
    field("剧情节点：", synopsis || (hasShots ? "见【06】镜头时间轴。" : "无"));
    field("时长：", hasShots ? `${Math.round(cursor)} 秒（共 ${parsed.shots.length} 镜）。` : firstField(g, "dur") || "无");
    field("时代与时间：", era);
    field("场景：", scene);
    L.push(`生成模式：多镜头连续片段（共 ${hasShots ? parsed.shots.length : 1} 镜）。`);
    L.push("【02｜DIRECTOR'S INTENT｜导演意图】");
    field("这一镜讲什么：", synopsis ? synopsis.split("\n")[0] : "见【06】镜头时间轴。");
    field("人物当前的目标是什么：", goal);
    field("观众应该获得什么信息：", "见【06】镜头时间轴的画面内容。");
    field("主要情绪变化：", emotion);
    field("镜头结束时必须落在哪个状态：", "见【06】镜头时间轴末镜。");
    L.push("【03｜BLOCKING FIRST｜空间与走位】");
    field("场景中固定建筑布局：", scene || blocking);
    field("人物A初始位置：", blocking || "无");
    field("人物B初始位置：", "无");
    field("人物面对方向：", "无");
    field("人物移动路线：", blocking || "无");
    field("道具初始位置：", firstField(g, "prop"));
    field("摄影交流轴线：", axis);
    field("不得改变的空间关系：", blocking || "无");
    L.push("【04｜DIALOGUE LEDGER｜对白总账】");
    L.push(...ledgerLines);
    L.push("每句执行一次。");
    L.push("无对白的镜头明确填写“无对白”。");
    L.push("【05｜PERFORMANCE ENGINE｜表演引擎】");
    L.push(...perfLines);
    L.push("【06｜SHOT TIMELINE｜镜头时间轴】");
    L.push(...timelineBlocks);
    L.push("【07｜CAMERA / EDIT LANGUAGE｜摄影与剪辑】");
    field("镜头主视觉：", hasShots ? "见【06】镜头时间轴。" : "无");
    field("景别变化逻辑：", "见【06】镜头时间轴。");
    field("运动方式：", move);
    field("正反打关系：", "无");
    field("180度轴线：", axis);
    field("前景、中景、后景关系：", blocking || "无");
    field("切镜动机：", "按【06】各镜衔接方式执行。");
    field("结尾剪辑落点：", "见【06】镜头时间轴末镜。");
    L.push("【08｜ACTION CAUSALITY｜动作因果】");
    field("动作前的状态：", "无");
    field("动作执行顺序：", action);
    field("道具移动过程：", firstField(g, "prop"));
    field("人物身体重心：", bodyAction || "无");
    field("动作完成后的状态：", "无");
    field("不得省略的物理过程：", action || "无");
    L.push("【09｜LIGHTING / ART DIRECTION｜光线美术】");
    field("时代建筑：", era || scene);
    field("服装与器物：", costume);
    field("主光源：", light || firstField(g, "keylight"));
    field("光源方向：", firstField(g, "lightdir"));
    field("环境明暗：", firstField(g, "lightlevel"));
    field("材质要求：", firstField(g, "material"));
    field("禁止出现的现代元素：", "无");
    L.push("【10｜SOUND COMPILER｜声音设计】");
    field("人物声音绑定：", firstField(g, "voicebind") || (speakers.length ? speakers.map((name) => `${name}＝参考音频`).join("；") : "无"));
    field("对白执行规则：", parsed.dialogues.length ? "按【04】对白总账每句执行一次。" : "无对白。");
    field("环境音：", sound);
    field("动作音：", action || "无");
    field("声音空间位置：", "无");
    field("声音桥：", "无");
    field("音乐要求：", music || "无背景音乐，仅保留环境音与人声和音效。");
    field("禁止出现的声音：", "无");
    L.push("【11｜EMOTIONAL CONTINUITY｜情绪连续】");
    field("承接上一镜的人物状态：", "无");
    field("当前情绪变化：", emotion);
    field("关键心理转折：", "无");
    field("结束时的人物状态：", "无");
    field("下一镜应当继承的情绪：", emotion || "无");
    L.push("【12｜NEGATIVE / RISK LOCK｜负面约束】");
    field("禁止换脸：", CHANGAN_POLICY_FILL);
    field("禁止人物位置错误：", CHANGAN_POLICY_FILL);
    field("禁止镜像翻转：", CHANGAN_POLICY_FILL);
    field("禁止人物倒走：", CHANGAN_POLICY_FILL);
    field("禁止道具瞬移：", CHANGAN_POLICY_FILL);
    field("禁止对白重复：", CHANGAN_POLICY_FILL);
    field("禁止情绪夸张：", CHANGAN_POLICY_FILL);
    field("禁止现代元素：", CHANGAN_POLICY_FILL);
    field("其他高风险问题：", parsed.bans.length ? `${parsed.bans.join("；")}。` : "无");
    L.push("【13｜FINAL QA / FINAL TARGET】");
    field("检查人物身份：", "已按【04】对白总账与【05】表演引擎核对。");
    field("检查空间关系：", "已按【03】空间与走位核对。");
    field("检查动作连续：", "已按【06】镜头时间轴核对。");
    field("检查对白与声音：", "已按【04】【10】核对。");
    field("检查摄影轴线：", "已按【03】【07】核对。");
    field("检查真实光线：", "已按【09】核对。");
    field("检查情绪递进：", "已按【05】【11】核对。");
    field("检查最终剪辑落点：", "已按【06】末镜核对。");
    field("最终目标：", finalTarget);

    let text = L.join("\n");
    const nameToLabel = parseAssetLockNameToImageLabel(lock);
    if (nameToLabel.size) text = rewriteInlineLocksToImageLabels(text, nameToLabel);

    return lock ? `${lock}\n\n${text}` : text;
}

/* ------------------------------------------------------------------ */
/* muse 长视频脚本：确定性重排（第五套，右键「转为 muse 格式」）         */
/* ------------------------------------------------------------------ */

/** 中文镜号：`1 → 一`、`12 → 十二`，与第五套用户实样 `### 视频一（10秒）` 同口径。 */
function museShotNoLabel(no: number): string {
    const digits = ["零", "一", "二", "三", "四", "五", "六", "七", "八", "九"];
    const n = Math.max(1, Math.round(Number(no) || 1));
    if (n < 10) return digits[n] || String(n);
    if (n < 20) return `十${n === 10 ? "" : digits[n - 10]}`;
    if (n < 100) return `${digits[Math.floor(n / 10)]}十${n % 10 ? digits[n % 10] : ""}`;
    return String(n);
}

/** 剥掉字段尾部标点，避免多个字段拼在一起出现 `。，` / `。。`。 */
function cleanClause(value: string) {
    return String(value ?? "").trim().replace(/[。．.；;，,、\s]+$/, "");
}

/** muse 缺省时长按 10 秒（第五套示例是 10 秒整段），不复用方案04 的 4 秒缺省。 */
function parseMuseSeconds(raw: string | undefined) {
    const match = String(raw ?? "").match(/(\d+(?:\.\d+)?)\s*(?:秒|s|S)/) || String(raw ?? "").match(/^\s*(\d+(?:\.\d+)?)\s*$/);
    const value = match ? Number(match[1]) : 0;
    return Number.isFinite(value) && value > 0 ? Math.max(1, Math.round(value)) : 10;
}

/** 判断提示词是否已是第五套 muse 长视频脚本（幂等，防连转两遍把骨架当正文再排一遍）。 */
export function isMuseFormattedPrompt(text: string): boolean {
    const s = String(text || "");
    return /###\s*视频[一二三四五六七八九十\d]+[（(]\s*\d+\s*秒\s*[）)]/.test(s)
        && /共享环境与光线\s*[：:]/.test(s)
        && /时间轴\s*[：:]/.test(s)
        && /Negative\s*prompt\s*[：:]/i.test(s);
}

/**
 * 把提示词正文确定性重排成第五套「muse 长视频」脚本（右键「转为 muse 格式」）。
 *
 * 与 AB 镜 / 方案04 同口径：纯函数直出、不调模型、点完立即生效；【资产锁定】块不参与转换、
 * 转完原样接回最前；原文几镜输出就几镜（认不出镜号整段算一镜）；认得的标签按同义词表落位，
 * 认不得的散行进时间轴，绝不丢内容；已经是 muse 格式的原文原样返回。
 *
 * 每镜固定四段：`参考生视频…` / `共享环境与光线：` / `时间轴：` / `Negative prompt：`，
 * 按 `STORY_SCRIPT_MUSE_VIDEO_FORMAT` 的硬约束拼装：不写 `角色设定：`、不写标签行，
 * 景别/机位/光线/动作都写进首尾相接覆盖 0..X 秒的时间轴条目，台词标说话人。
 *
 * 🔴 2026-12-30：AB 镜六段式的 `subject_definitions:` 资产定义块单独摘出、按每个
 * `<Subject N>` 拆行并前置成段，绝不粘进「参考生视频」行或时间轴（用户截图「全堆在一起」）。
 */

/** 已知段落头：收集 subject_definitions 块时遇到这些即止。 */
const MUSE_KNOWN_SECTION_HEAD =
    /^(?:subject_definitions|summary|retention_analysis|detailed_description|overall_soundscape|non_diegetic_music|opening|开场静态)\s*[：:]|^(?:【(?:资产锁定|禁止项|强制声明)】|第\s*\d+\s*镜|镜头\s*\d+|G\d+-S\d+)/;

/** 一条资产定义行：`<Subject N>` / `<环境>` / `<Audio N>` 开头。 */
const MUSE_SUBJECT_ENTRY = /^\s*<(?:Subject\s*\d+|环境|Audio\s*\d+)\b/i;

/**
 * 把 `subject_definitions:` 资产定义块从正文摘出，规范化成「每个 `<Subject N>` 一行」，
 * 作为前置块单独成段，绝不粘进「参考生视频」行或时间轴。
 *
 * AB 镜六段式的 `subject_definitions` 常被压成单行
 * `<Subject 1>…; <Subject 2>…; …`（`; ` 连成一条），此前整行落进 prose →
 * 粘在「参考生视频…为准。」后面又进时间轴，正是「全堆在一起」的根因。
 */
function extractMuseSubjectDefinitions(text: string): { subjectBlock: string; body: string } {
    const lines = String(text ?? "").replace(/\r\n?/g, "\n").split("\n");
    const headerIdx = lines.findIndex((line) => /^\s*subject_definitions\s*[：:]/i.test(line));
    if (headerIdx < 0) return { subjectBlock: "", body: text };

    const inline = lines[headerIdx].replace(/^\s*subject_definitions\s*[：:]\s*/i, "").trim();
    const collected: string[] = inline ? [inline] : [];

    let i = headerIdx + 1;
    while (i < lines.length) {
        const line = lines[i].trim();
        if (!line) {
            let look = i + 1;
            while (look < lines.length && !lines[look].trim()) look += 1;
            const next = look < lines.length ? lines[look].trim() : "";
            if (next && MUSE_SUBJECT_ENTRY.test(next) && !MUSE_KNOWN_SECTION_HEAD.test(next)) {
                i = look;
                continue;
            }
            break;
        }
        if (MUSE_KNOWN_SECTION_HEAD.test(line) || !MUSE_SUBJECT_ENTRY.test(line)) break;
        collected.push(line);
        i += 1;
    }

    const entries = collected
        .join("\n")
        // 🔴 2026-12-30：既收半角 `;` 也收全角 `；`——AB 镜/粘贴过来的 subject_definitions
        // 常被全角分号压成一行（`<Subject 1>…。；<Subject 2>…`），只认半角会整坨拆不开。
        .split(/[；;]\s*(?=<(?:Subject\s*\d+|环境|Audio\s*\d+)\b)/i)
        .map((s) => s.trim().replace(/[;；\s]+$/, ""))
        .filter(Boolean);
    if (!entries.length) return { subjectBlock: "", body: text };

    const subjectBlock = ["subject_definitions:", ...entries].join("\n");
    const body = [...lines.slice(0, headerIdx), ...lines.slice(i)].join("\n");
    return { subjectBlock, body };
}

export function convertPromptToMuseFormatDeterministic(prompt: string): string {
    const original = String(prompt ?? "");
    const { lock, rest } = splitChanganAssetLockBlock(original);
    if (!rest.trim()) return original;
    if (isMuseFormattedPrompt(rest)) return original;

    // 🔴 2026-12-30：先把 AB 镜 `subject_definitions:` 资产定义块摘出并逐 `<Subject N>` 拆行，
    // 不让它落进 prose → 粘在「参考生视频」行或重复进时间轴。
    const { subjectBlock, body } = extractMuseSubjectDefinitions(rest);
    const parsed = parsePromptBody(body);
    const nameToLabel = parseAssetLockNameToImageLabel(lock);
    const shots: ParsedShot[] = parsed.shots.length
        ? parsed.shots
        : [{ no: 1, fields: parsed.globalFields, dialogues: parsed.dialogues, prose: parsed.prose }];

    const blocks = shots.map((shot, index) => {
        const dur = parseMuseSeconds(firstField(shot.fields, "dur"));
        const shotSize = firstField(shot.fields, "shotcam", "shot");
        const cam = firstField(shot.fields, "cam", "lens");
        const move = firstField(shot.fields, "move");
        const scene = firstField(shot.fields, "scene");
        const era = firstField(shot.fields, "era");
        const light = firstField(shot.fields, "light", "keylight", "lightlevel");
        const lightDir = firstField(shot.fields, "lightdir");
        const material = firstField(shot.fields, "material");
        const visual = firstField(shot.fields, "visual");
        const action = firstField(shot.fields, "action");
        const emotion = firstField(shot.fields, "emotion");
        const sound = firstField(shot.fields, "sound");
        const prop = firstField(shot.fields, "prop");
        const costume = firstField(shot.fields, "costume");
        const blocking = firstField(shot.fields, "blocking");
        // 🔴 2026-12-30：散行逐行保留，不再用 `；` 连成一条长龙；开场行只借首行氛围，
        // 其余逐行铺进时间轴，避免同一坨正文既粘在「参考生视频」行又重复进时间轴。
        // 纯 AB 镜段落标签行（如 `detailed_description:` 后无内容）只是标题，不进正文。
        const proseLines = shot.prose
            .map(cleanClause)
            .filter((line) => line && !/^(?:subject_definitions|summary|retention_analysis|detailed_description|overall_soundscape|non_diegetic_music|开场静态)\s*[：:]\s*$/i.test(line));
        const prose = proseLines.join("；");

        // 画幅优先取原文自己写的，缺省 16:9 横屏（与 buildMuseScriptFromSlots 同口径）。
        const ratioBlob = [cam, move, visual, shotSize, prose].join(" ");
        const ratio = ratioBlob.match(/\b(16:9|9:16|4:3|3:4|21:9|1:1|2\.39:1)\b/)?.[1] || "16:9";
        const orientation = /^(9:16|3:4|1:1)$/.test(ratio) ? "竖屏" : "横屏";

        // 开场氛围句：时代 + 场景 + 画面首句 / 散行首行（不吞整坨散行）
        const setting = [era, scene].map(cleanClause).filter(Boolean).join("，");
        const openingDetail = withPeriod(setting || cleanClause(visual) || (proseLines[0] || "") || cleanClause(blocking) || "按设定图呈现场景与氛围");

        // 共享环境与光线：光线 / 光源方向 / 环境明暗 / 材质，缺省用第五套默认句
        const lightParts = [light, lightDir, material].map(cleanClause).filter(Boolean);
        const lightLine = lightParts.length
            ? `${lightParts.join("；")}，环境光方向保持稳定，背景不出现光线突变`
            : "环境光方向保持不变，人物面部与手部细节清楚，背景不出现光线突变";

        // 时间轴条目：把景别机位运镜 + 画面 / 动作 / 情绪 / 音效 / 对白 / 散行拼成 2~3 段，
        // 按秒数均分（余数给末段），首尾相接覆盖 0..dur；对白写进对应秒数并标说话人。
        const dialogueText = shot.dialogues
            .map((item) => `${item.speaker}：“${item.text}”`)
            .join(" ");
        const cameraHead = [shotSize, cam, move].map(cleanClause).filter(Boolean).join("，");
        const beats = [
            cameraHead ? withPeriod(cameraHead) : "",
            withPeriod([visual, action, prop].map(cleanClause).filter(Boolean).join("，")),
            withPeriod([emotion, costume].map(cleanClause).filter(Boolean).join("，")),
            ...proseLines.map(withPeriod),
            dialogueText ? `台词：${dialogueText}` : "",
            sound ? `环境音：${withPeriod(cleanClause(sound))}` : "",
        ].filter(Boolean);
        // 匀成 2~3 条，避免只写一条概括（第五套硬约束要求时间轴首尾相接多条）
        const segmentCount = beats.length >= 3 ? 3 : 2;
        const groups: string[] = Array.from({ length: segmentCount }, () => "");
        beats.forEach((beat, i) => {
            groups[i % segmentCount] = [groups[i % segmentCount], beat].filter(Boolean).join(" ");
        });
        const timeline = groups.map((group, i) => {
            const start = Math.round((dur * i) / segmentCount);
            const end = i === segmentCount - 1 ? dur : Math.round((dur * (i + 1)) / segmentCount);
            const clean = cleanClause(group);
            // 台词以引号收尾时不补句号，避免 `台词：“…”。`
            const body = clean ? (/[”"]$/.test(clean) ? clean : `${clean}。`) : "按本镜设定延续动作与表演";
            return `- ${start}—${end} 秒：${body}`;
        });

        // Negative prompt：原文禁止项合并；缺省用第五套常见负面
        const negative = parsed.bans.length ? parsed.bans.join("，") : "文字/UI/水印/Logo/字幕，多余人物，画面突变，角色换脸";

        // 2026-12-30：用户报「转 muse 格式提示词全堆在一起」，段间加空行分段（标题 /
        // 参考生视频 / 共享环境与光线 / 时间轴列表 / 收尾句 / Negative prompt 各成一段），
        // 时间轴标题与条目仍紧挨成一块。空行不影响 isMuseFormattedPrompt 幂等判据与下游 reflow。
        return [
            `### 视频${museShotNoLabel(index + 1)}（${dur}秒）`,
            "",
            `参考生视频，${ratio} ${orientation}，时长 ${dur} 秒，人物与场景以已给的设定图 / 首帧参考图为准。${openingDetail}`,
            "",
            `共享环境与光线：${lightLine}。`,
            "",
            ["时间轴：", ...timeline].join("\n"),
            "",
            `镜头以固定机位为主，动作真实连贯，不快速跳切，不把多个动作压缩成夸张表演；人物身份、服装、道具数量与位置与参考图保持一致。`,
            "",
            `Negative prompt：${negative}`,
        ].join("\n");
    });

    let text = blocks.join("\n\n");
    if (nameToLabel.size) text = rewriteInlineLocksToImageLabels(text, nameToLabel);

    return [lock, subjectBlock, text].filter(Boolean).join("\n\n");
}
