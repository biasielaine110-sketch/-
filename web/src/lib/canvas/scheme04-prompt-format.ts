/**
 * 「转为方案04格式」（第四套 · 影视分镜导演视频提示词）。
 *
 * 图片 / 视频 / 文本节点右键或文本编辑窗：把现有提示词正文转成方案04 多镜连拍模板。
 * 「【资产锁定】」块不参与转换（复用 `splitChanganAssetLockBlock`，转完原样接回最前）。
 * 末尾【禁止项】/【强制声明】与铺链路第四套同文（`STORY_SCRIPT_DIRECTOR_SOUND_NOTE`）。
 */

import { STORY_SCRIPT_DIRECTOR_SOUND_NOTE } from "@/constant/story-script";
import { splitChanganAssetLockBlock } from "@/lib/canvas/changan-prompt-format";

const SCHEME04_TEMPLATE = `多镜头连续片段（共 N 镜）：

-------------

- **第1镜**
- **时长：**Xs，00:00—00:0X。
- **景别／机位：**景别，机位高度。
- **运镜：**运镜方式。
- **人物站位与构图：**谁在画面哪一侧、相对位置；角色名后跟（锁定@图片N）。
- **主体与动作：**本镜关键动作。
- **光影与色调：**光线与色彩。
- **转场建议：**如何接到下一镜。
- **对白：**
角色名：“台词。”

---
人物站位，
场景名（锁定@图片N）内景/外景，时间，空间陈设与光线；各角色站位与朝向；机位轴线与左右关系。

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
 */
export const SCHEME04_FORMAT_SYSTEM = `你是视频提示词格式化器。把用户给出的视频提示词 / 分镜描述完整转换为下方「方案04 · 影视分镜导演」多镜头连续片段格式。

规则：
1. 严格按模板结构输出：先写「多镜头连续片段（共 N 镜）：」，N 按实际镜数填写；各镜之间用一行仅含 ------------- 的分隔。
2. 每一镜以 \`- **第K镜**\` 开头，然后按顺序写这些字段（冒号后填内容，字段名一字不改）：
   - **时长：**（秒数 + 起止时间码，如 \`4秒，00:00—00:04。\`）
   - **景别／机位：**
   - **运镜：**
   - **人物站位与构图：**
   - **主体与动作：**
   - **光影与色调：**
   - **转场建议：**
   - **对白：**（多行对白按「角色名：“台词。”」；无对白写「无」）
3. 每一镜字段块之后写一行 \`---\`，下一行以 \`人物站位，\` 开头，接该镜完整站位段落（场景名、陈设、角色左右、机位轴线）。有参考图编号时写成 \`（锁定@图片N）\`，编号须与原文资产锁定一致。
4. **资产锁定内容一概不进输出**：输入里若仍出现「【资产锁定】」标题、@图片N：… / @图片N锁定为… 等行，不要写进任何字段；程序会另行把锁定内容原样保留在最前面。
5. 全文末尾**只留一块**【禁止项】/【强制声明】四行（不要每镜重复），文案必须逐字如下：
${STORY_SCRIPT_DIRECTOR_SOUND_NOTE}
6. 只输出转换后的模板正文：不要解释、开场白、修改备注或代码围栏。
7. 正文第一行必须是「多镜头连续片段（共 N 镜）：」。单镜时 N=1，仍用同一套字段与站位结构。
8. 从用户文本提取时长、景别、运镜、动作、对白、站位；未提及的项按剧情合理补全，无法确定的写「无」。角色名、场景名尽量保留原文写法。

模板示意：
${SCHEME04_TEMPLATE}`;

/** 正文锚点：清洗时从这一行起截，丢掉模型开场白。 */
const SCHEME04_TITLE_NEEDLE = "多镜头连续片段";

/**
 * 清洗模型输出并接回资产锁定块；保证末尾有方案04 合规尾巴。
 *
 * 口径：剥围栏 → 删模型复述的锁定行 → 锚到「多镜头连续片段」→ 接回原文锁定 → 补合规尾巴。
 */
export function finalizeScheme04Prompt(raw: string, original: string): string {
    const { lock } = splitChanganAssetLockBlock(original);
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

    if (!/【禁止项】/.test(text) || !/【强制声明】/.test(text)) {
        text = `${text.replace(/\n+$/, "")}\n\n${STORY_SCRIPT_DIRECTOR_SOUND_NOTE}`;
    }

    return lock ? `${lock}\n\n${text.trim()}` : text.trim();
}
