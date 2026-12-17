/**
 * 「转为方案04格式」（第四套 · 影视分镜导演视频提示词）。
 *
 * 图片 / 视频 / 文本节点右键或文本编辑窗：把现有提示词正文转成方案04 多镜连拍模板。
 * 「【资产锁定】」块不参与转换（复用 `splitChanganAssetLockBlock`，转完原样接回最前）。
 * 末尾【禁止项】/【强制声明】与铺链路第四套同文（`STORY_SCRIPT_DIRECTOR_SOUND_NOTE`）。
 */

import { STORY_SCRIPT_DIRECTOR_SOUND_NOTE } from "@/constant/story-script";
import { splitChanganAssetLockBlock } from "@/lib/canvas/changan-prompt-format";
import { requestH3PromptOptimize } from "@/lib/canvas/h3-prompt-optimize";
import { parseAssetLockNameToImageLabel, rewriteInlineLocksToImageLabels } from "@/lib/canvas/script-asset-binding";
import type { AiConfig } from "@/stores/use-config-store";

const SCHEME04_TEMPLATE = `多镜头连续片段（共 N 镜）：

-------------

- **第1镜**
- **时长：**Xs，00:00—00:0X。
- **景别／机位：**景别，机位高度。
- **运镜：**运镜方式。
- **人物站位与构图：**谁在画面哪一侧、相对位置；角色名后跟（@图片N）。
- **主体与动作：**本镜关键动作。
- **光影与色调：**光线与色彩。
- **转场建议：**如何接到下一镜。
- **对白：**
角色名：“台词。”

---
人物站位，
场景名（@图片N）内景/外景，时间，空间陈设与光线；各角色站位与朝向；机位轴线与左右关系。

-------------

- **第2镜**
（字段同上，时间码接续上一镜）

---
人物站位，
（本镜站位原文）

---
【禁止项】
文字/UI/水印/Logo/角标/可读文字/真实UI
【强制声明】
无背景音乐,仅保留环境音与人声和音效;画面禁字幕/文字/水印/Logo;禁止可读文字(指画面字幕文字,不含人声台词)`;

/**
 * 发给模型的 system：只输出方案04 正文；资产锁定由程序另接。
 *
 * 第 0 条是硬约束：只改版式，**镜数必须与原文一致**（用户 2026-12-03：
 * 原 4 镜就 4 镜，禁止扩成 10 镜或压成 2 镜）。
 */
export const SCHEME04_FORMAT_SYSTEM = `你是视频提示词格式化器。把用户给出的视频提示词 / 分镜描述完整转换为下方「方案04 · 影视分镜导演」多镜头连续片段格式。

规则：
0. **镜数硬锁定（最高优先级）**：只做格式转换，禁止增删、拆分或合并镜头。原文有几镜，输出就必须几镜；标题「共 N 镜」的 N、以及「第1镜…第N镜」的个数三者必须一致。用户消息若写明「原文共 X 镜」，则 N 必须等于 X。不得为了节奏/时长/对白把一镜拆成多镜，也不得把多镜合成一镜，更不得凭空补戏。
1. 严格按模板结构输出：先写「多镜头连续片段（共 N 镜）：」，N = 原文镜数；各镜之间用一行仅含 ------------- 的分隔。
2. 每一镜以 \`- **第K镜**\` 开头，然后按顺序写这些字段（冒号后填内容，字段名一字不改）：
   - **时长：**（秒数 + 起止时间码，如 \`4秒，00:00—00:04。\`）
   - **景别／机位：**
   - **运镜：**
   - **人物站位与构图：**
   - **主体与动作：**
   - **光影与色调：**
   - **转场建议：**
   - **对白：**（多行对白按「角色名：“台词。”」；无对白写「无」）
3. 每一镜字段块之后写一行 \`---\`，下一行以 \`人物站位，\` 开头，接该镜完整站位段落（场景名、陈设、角色左右、机位轴线）。角色名 / 场景名 / 道具名后的内联锁定**必须**写成 \`（@图片N）\`，N 是用户消息「内联锁定对照」里该资产当时拾取的图片序号（例如女生→@图片2）。**禁止**写成 \`（@女生）\` / \`（锁定@女生）\` / \`（锁定@角色名）\` —— 锁的是图片编号，不是名字；也不要写「锁定」二字。
4. **资产锁定内容一概不进输出**：输入里若仍出现「【资产锁定】」标题、@图片N：… / @图片N锁定为… 等行，不要写进任何字段；程序会另行把锁定内容原样保留在最前面。
5. 全文末尾**只留一块**【禁止项】/【强制声明】四行（不要每镜重复），文案必须逐字如下：
${STORY_SCRIPT_DIRECTOR_SOUND_NOTE}
6. 只输出转换后的模板正文：不要解释、开场白、修改备注或代码围栏。
7. 正文第一行必须是「多镜头连续片段（共 N 镜）：」。单镜时 N=1，仍用同一套字段与站位结构。
8. 从用户文本提取时长、景别、运镜、动作、对白、站位；未提及的项按剧情合理补全，无法确定的写「无」。角色名、场景名尽量保留原文写法。字段可补全，**镜数不可变**。

模板示意：
${SCHEME04_TEMPLATE}`;

/** 正文锚点：清洗时从这一行起截，丢掉模型开场白。 */
const SCHEME04_TITLE_NEEDLE = "多镜头连续片段";

/**
 * 从原文正文识别镜数（供 user 硬约束与 finalize 标题校正）。
 *
 * 优先认「共 N 镜」声明，再认「第N镜」/ 长安 `Gxx-Syy` 等镜号；认不出返回 `null`
 *（此时仍靠 system 规则约束，但不写死数字）。
 */
export function countScheme04SourceShots(text: string): number | null {
    const raw = String(text ?? "").trim();
    if (!raw) return null;

    const titleMatch = raw.match(/多镜头连续片段[（(]\s*共\s*(\d+)\s*镜\s*[）)]/);
    if (titleMatch) {
        const n = Number(titleMatch[1]);
        if (Number.isFinite(n) && n >= 1) return Math.floor(n);
    }

    const declaredMatch = raw.match(/(?:^|[^\d])(?:共|合计|总计)\s*(\d+)\s*(?:镜|个镜头|个分镜)/);
    if (declaredMatch) {
        const n = Number(declaredMatch[1]);
        if (Number.isFinite(n) && n >= 1) return Math.floor(n);
    }

    const shotNos = new Set<number>();
    for (const match of raw.matchAll(/(?:^|\n)\s*(?:-\s*)?\*\*第\s*(\d+)\s*镜\*\*/g)) {
        const n = Number(match[1]);
        if (Number.isFinite(n) && n >= 1) shotNos.add(Math.floor(n));
    }
    for (const match of raw.matchAll(/(?:^|\n)\s*第\s*(\d+)\s*镜(?:\s*[:：]|\s*$)/gm)) {
        const n = Number(match[1]);
        if (Number.isFinite(n) && n >= 1) shotNos.add(Math.floor(n));
    }
    for (const match of raw.matchAll(/\bG\d+-S(\d+)\b/gi)) {
        const n = Number(match[1]);
        if (Number.isFinite(n) && n >= 1) shotNos.add(Math.floor(n));
    }
    if (shotNos.size) return Math.max(...shotNos);

    return null;
}

/**
 * 单条提示词转方案04（铺视频链路勾选「转格式04提示词」时用）。
 *
 * 与右键 / 文本编辑窗同一套 system + finalize；不走后台队列，便于铺链路串行 await。
 * 只有资产锁定、没有正文时原样返回。
 */
export async function convertPromptToScheme04Format(config: AiConfig, prompt: string, options?: { signal?: AbortSignal }): Promise<string> {
    const original = String(prompt ?? "");
    const { lock, rest } = splitChanganAssetLockBlock(original);
    if (!rest.trim()) return original;
    return requestH3PromptOptimize(config, original, {
        systemPrompt: SCHEME04_FORMAT_SYSTEM,
        userText: buildScheme04FormatUserMessage(rest, lock),
        transform: finalizeScheme04Prompt,
        signal: options?.signal,
    });
}

/** 把资产锁定块收成一行对照表，供模型写 `（@图片N）` 时对齐拾取顺序。 */
function buildScheme04InlineLockHint(lockBlock: string): string {
    const map = parseAssetLockNameToImageLabel(lockBlock);
    if (!map.size) return "";
    const items = [...map.entries()].map(([name, label]) => `${name}=@${label}`);
    return `【内联锁定对照】${items.join("，")}。正文里凡「（@…）」或旧式「（锁定@…）」必须写成「（@图片N）」；禁止写成（@角色名）或（锁定@场景名）。`;
}

/** 发给模型的 user：正文前写死原文镜数，避免扩镜 / 并镜；附带资产名→图片N 对照。 */
export function buildScheme04FormatUserMessage(body: string, lockBlock = ""): string {
    const rest = String(body ?? "").trim();
    const shotCount = countScheme04SourceShots(rest);
    const lockHint = buildScheme04InlineLockHint(lockBlock);
    const hard = shotCount
        ? `【硬约束】原文共 ${shotCount} 镜。转换后必须写「多镜头连续片段（共 ${shotCount} 镜）：」，并恰好输出第1镜到第${shotCount}镜共 ${shotCount} 个镜头块。禁止拆成更多镜，禁止合并成更少镜，禁止补戏或删戏。`
        : "【硬约束】只做格式转换，禁止增删或合并镜头：原文有几镜输出就几镜；标题「共 N 镜」的 N 必须等于输出的「第K镜」个数。";
    return [hard, lockHint, rest].filter(Boolean).join("\n\n");
}

/**
 * 清洗模型输出并接回资产锁定块；保证末尾有方案04 合规尾巴。
 *
 * 口径：剥围栏 → 删模型复述的锁定行 → 锚到「多镜头连续片段」→ 标题镜数按原文校正 → 接回原文锁定 → 补合规尾巴。
 */
export function finalizeScheme04Prompt(raw: string, original: string): string {
    const { lock, rest: originalBody } = splitChanganAssetLockBlock(original);
    let text = String(raw ?? "");
    const fenced = text.match(/^\s*```[^\n]*\n([\s\S]*?)\n?\s*```\s*$/);
    if (fenced) text = fenced[1];
    text = text.trim();
    if (!text) return lock;

    // 模型若把锁定块复述进正文，先删干净（锁定只认原文那一份）。
    text = splitChanganAssetLockBlock(text).rest;
    if (!text) return lock;

    const titleIndex = text.indexOf(SCHEME04_TITLE_NEEDLE);
    if (titleIndex > 0) {
        const lineStart = text.lastIndexOf("\n", titleIndex);
        text = lineStart === -1 ? text.slice(titleIndex) : text.slice(lineStart + 1);
    }

    text = text.trim();
    if (!text) return lock;

    const expectedShots = countScheme04SourceShots(originalBody);
    if (expectedShots) {
        text = text.replace(/多镜头连续片段[（(]\s*共\s*\d+\s*镜\s*[）)]\s*：?/, `多镜头连续片段（共 ${expectedShots} 镜）：`);
    }

    // 模型常把「女生（@图片2）」误写成「女生（@女生）」或旧式「（锁定@女生）」—— 按原文资产锁定块改回（@图片N）。
    const nameToLabel = parseAssetLockNameToImageLabel(lock);
    if (nameToLabel.size) text = rewriteInlineLocksToImageLabels(text, nameToLabel);

    if (!/【禁止项】/.test(text) || !/【强制声明】/.test(text)) {
        text = `${text.replace(/\n+$/, "")}\n\n${STORY_SCRIPT_DIRECTOR_SOUND_NOTE}`;
    }

    return lock ? `${lock}\n\n${text.trim()}` : text.trim();
}
