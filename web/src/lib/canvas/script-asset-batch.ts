import {
    collectScriptAssetCellTargets,
    collectScriptAssetPromptCandidates,
    formatScriptAssetDisplayName,
    getStoryScriptAssetColumns,
    isMultiNameAssetColumn,
    normalizeStoryScriptCellAssetMap,
    normalizeStoryScriptNameLockMap,
    reflowLongVideoScript,
    resolveScriptAssetRole,
    resolveStoryScriptImageSize,
    scriptAssetColumnRole,
    scriptCellAssetIds,
    scriptNameLockIds,
    scriptNameLockName,
    SCRIPT_ASSET_GENERATABLE_ROLE_IDS,
    setStoryScriptCellAssetIds,
    setStoryScriptNameLock,
    splitScriptAssetNames,
    splitScriptAssetVariant,
    storyScriptAssetNameSimilarity,
    storyScriptCellText,
    STORY_SCRIPT_ASSET_MATCH_THRESHOLD,
    type ScriptAssetRole,
    type StoryScriptExtraColumn,
    type StoryScriptNameLockMap,
    type StoryScriptPresetId,
    type StoryScriptRow,
} from "@/constant/story-script";
import { resolveScriptAssetExistingNodeIds } from "@/lib/canvas/script-asset-align";
import { applyScriptCharacterLook, type ScriptCharacterLookOptions } from "@/lib/canvas/script-character-look";
import { parseScriptDialogueSpeakers, parseScriptVoiceColumnSpeakers } from "@/lib/canvas/script-voice-align";
import type { CanvasNodeData } from "@/types/canvas";

/**
 * 脚本节点「资产图一键批量生成」的纯逻辑：**选哪些** + **摆哪儿**。
 *
 * 两件事都刻意放在 lib 里（不写进组件），因为它们在浏览器里看起来都对、错了只有用户能发现：
 *  - 选哪些：按分类从分镜表汇总去重（角色按名字、场景 / 道具按名字 + 描述），
 *    已经生成过的那条要标出来并默认不勾 —— 否则「再点一次批量」会把已有的图再出一遍；
 *  - 摆哪儿：批量出来的图贴在脚本节点**左侧**排成一片（距脚本左边缘 48px，竖向排在脚本窗口高度里，
 *    塞不下就往左开新的一列，最多 3 列），并且要避开已有的资产图 / 已经铺好的分镜链路，
 *    否则第二次生成会和第一批叠在一起。
 *
 * 资产阵里的节点依然带 `metadata.scriptAssetLane = 脚本节点 id`（字段名沿用旧版，见 types/canvas.ts）：
 * 它既是「这批是本节点生成的」标记，也是「铺链路让位」（存量画布右侧车道）的判据。
 */

export type ScriptAssetBatchItem = {
    /** 勾选状态的稳定键：`分类:标题`。 */
    key: string;
    role: ScriptAssetRole;
    /** 资产名（角色名 / 场景名 / 道具名…），同时作为建出来的图片节点标题。 */
    title: string;
    /** 喂给生图的提示词。 */
    prompt: string;
    /** 已经有同分类同名的素材节点 → 默认不勾（避免重复出图）。 */
    existingNodeIds: string[];
};

/**
 * 已连到脚本节点的素材（用来判断「这个资产已经有图了」）。
 *
 * `role` 可以缺省：用户刚拖进画布 / 刚连上来的图还没在画布上分类（`scriptAssetRoles` 里没有它），
 * 这时**只按名字认**（见 `resolveScriptAssetExistingNodeIds` 的分类守卫）—— 否则「先备好场景图、
 * 批量生图别再生一遍」这件事在场景上永远不成立（图默认分类是角色）。
 */
export type ScriptAssetExistingAsset = { nodeId: string; title: string; role?: ScriptAssetRole | string | null };

export function scriptAssetBatchKey(role: ScriptAssetRole, title: string) {
    return `${role}:${String(title || "").trim()}`;
}

/**
 * 从分镜表汇总「所有可以一键生成的资产」。
 *
 * - 分类顺序固定为 `SCRIPT_ASSET_GENERATABLE_ROLE_IDS`（角色 → 场景 → 道具 → 人物站位），
 *   同类内保留分镜表里首次出现的顺序：生成的网格顺序与表里读到的顺序一致，看图时好对。
 * - 去重口径 = `collectScriptAssetPromptCandidates`（角色按名字、场景道具按名字 + 描述），
 *   这里只再按「分类 + 标题」兜一层，避免两个分类恰好同名时被当成同一条。
 * - `existing` 先按「分类 + 标题」精确匹配（标题就是资产名，生成时我们还会把标题改回来），
 *   再按**名字相近**兜一层（`resolveScriptAssetExistingNodeIds`：`林晚 定妆（正面）` 也算 `林晚` 有图）。
 *   对不上就当作没生成过 —— 宁可多勾一条让用户手动取消，也不要静默漏掉一张该出的图。
 */
export function buildScriptAssetBatchItems(rows: readonly StoryScriptRow[] | null | undefined, existing: readonly ScriptAssetExistingAsset[] = []): ScriptAssetBatchItem[] {
    const existingMap = new Map<string, string[]>();
    for (const asset of existing) {
        if (!asset?.nodeId) continue;
        const key = scriptAssetBatchKey(resolveScriptAssetRole(asset.role), scriptNameLockName(asset.title));
        const list = existingMap.get(key) || [];
        if (!list.includes(asset.nodeId)) list.push(asset.nodeId);
        existingMap.set(key, list);
    }
    const seen = new Set<string>();
    const items: ScriptAssetBatchItem[] = [];
    for (const role of SCRIPT_ASSET_GENERATABLE_ROLE_IDS) {
        for (const candidate of collectScriptAssetPromptCandidates(role, rows)) {
            const key = scriptAssetBatchKey(role, candidate.title);
            if (seen.has(key)) continue;
            seen.add(key);
            /**
             * 已出图的两条来源：**精确同名**（老口径，键是 `分类:去空白标题`）+ **名字相近**（新口径）。
             * 相近那层必须带分类守卫（见 `resolveScriptAssetExistingNodeIds`），否则一张角色图会把
             * 名字里含它的场景也算成「已有图」。
             */
            const exact = existingMap.get(scriptAssetBatchKey(role, scriptNameLockName(candidate.title))) || [];
            const near = resolveScriptAssetExistingNodeIds(role, candidate.title, existing).filter((nodeId) => !exact.includes(nodeId));
            items.push({ key, role, title: candidate.title, prompt: candidate.prompt, existingNodeIds: [...exact, ...near] });
        }
    }
    return items;
}

/**
 * 把「已经按资产名锁好的图」并进 `existingNodeIds`（幂等）。
 *
 * 为什么批量生图还要看锁表：锁是「这个资产已经有指定图了」的**唯一权威**——
 * 它可能是上一集沿用过来的、也可能是用户在「按镜按资产」里逐格挑的，那张图未必连在本节点上游。
 * 不看锁表，就会出现「用户明明已经指定过这张图，批量生图还是照生一张、还把它顶掉」。
 *
 * @param aliveNodeIds 还在画布上的图片 id（**必须传**）：锁里可能有已删节点，照着跳过会漏生成。
 */
export function mergeScriptAssetBatchLockedIds(
    items: readonly ScriptAssetBatchItem[],
    locks: unknown,
    aliveNodeIds?: readonly string[] | null,
): ScriptAssetBatchItem[] {
    if (!items.length || !locks) return items.slice();
    const alive = aliveNodeIds ? new Set(aliveNodeIds) : null;
    return items.map((item) => {
        // 锁的键是表里那一格的**原文**，所以按 `item.title` 精确查（不做相近匹配：锁是权威，不能猜）。
        const ids = scriptNameLockIds(locks, item.title).filter((nodeId) => (alive ? alive.has(nodeId) : true) && !item.existingNodeIds.includes(nodeId));
        return ids.length ? { ...item, existingNodeIds: [...item.existingNodeIds, ...ids] } : item;
    });
}

/**
 * 「一键直接生图 / 一键视频」用：剔掉**名字锁已经指定了图**的那几条资产。
 *
 * 2026-12-08 起直接生图主路径改走 `mergeScriptAssetBatchLockedIds` + 跳过 `existingNodeIds`
 * （连线图 / 资产阵同名也算已有）；本函数仍留给只认锁表、要拆开 skipped 列表的调用方。
 *
 * @param aliveNodeIds 还在画布上的图片 id：锁里指到已删节点的名字**不算锁定**（否则会漏生成）。
 */
export function filterScriptAssetItemsLockedByName(
    items: readonly ScriptAssetBatchItem[],
    locks: unknown,
    aliveNodeIds?: readonly string[] | null,
): { items: ScriptAssetBatchItem[]; skipped: ScriptAssetBatchItem[] } {
    if (!items.length || !locks) return { items: items.slice(), skipped: [] };
    const alive = aliveNodeIds ? new Set(aliveNodeIds) : null;
    const kept: ScriptAssetBatchItem[] = [];
    const skipped: ScriptAssetBatchItem[] = [];
    for (const item of items) {
        const locked = scriptNameLockIds(locks, item.title).filter((nodeId) => (alive ? alive.has(nodeId) : true));
        if (locked.length) skipped.push({ ...item, existingNodeIds: locked });
        else kept.push(item);
    }
    return { items: kept, skipped };
}

/** 按分类分组（弹窗按组渲染）。空分类不返回。 */
export function groupScriptAssetBatchItems(items: readonly ScriptAssetBatchItem[]): Array<{ role: ScriptAssetRole; items: ScriptAssetBatchItem[] }> {
    const groups: Array<{ role: ScriptAssetRole; items: ScriptAssetBatchItem[] }> = [];
    for (const role of SCRIPT_ASSET_GENERATABLE_ROLE_IDS) {
        const list = items.filter((item) => item.role === role);
        if (list.length) groups.push({ role, items: list });
    }
    return groups;
}

/**
 * 默认勾选：**没有出过图的**那几条。用户点开弹窗先看到「还缺哪些」，再按类型筛或逐条取消。
 * （全部默认勾选会让「第二次点批量」把已有资产重复生成一遍，白白花钱。）
 */
export function defaultScriptAssetBatchSelection(items: readonly ScriptAssetBatchItem[]) {
    return items.filter((item) => !item.existingNodeIds.length).map((item) => item.key);
}

// ── 「一键直接生图」：不弹窗；跳过已有图；画幅按分类定 ────────────────────────────

/**
 * 「一键直接生图」会生成的分类 —— **只有角色 / 场景 / 道具**。
 *
 * 用户 2026-11-07：「站位图这一分类的图不要在一键直接生图时进行生成」。
 * 人物站位（`blocking`）是俯视走位示意图，天然不属于「分镜资产定妆图」那一批；
 * 把它混进来既浪费额度，又会让脚本左侧那片资产阵里夹进一堆画风完全不同的示意图。
 * ⚠️ 「一键批量生成」（弹窗）那条**仍然包含**站位图 —— 那边用户可以自己勾，不受这里影响。
 */
export const SCRIPT_ASSET_DIRECT_ROLE_IDS: ScriptAssetRole[] = ["character", "scene", "prop"];

/**
 * 「一键直接生图」**写死的**分类画幅（用户 2026-11-07 强化口径）：
 * **角色 9:16，场景 / 道具 16:9**。
 *
 * 🔴 这里**不接受任何外部覆盖**（曾经收过节点上的 `metadata.scriptImageSize`，结果那份「生图比例」
 * 一旦是 16:9，角色也被整批改成 16:9 —— 用户报障「角色没有按照 9x16 去生」就是它）。
 * 「生图比例」那颗选择器只作用于「添加资产 / 批量生成 / 铺链路」，与这颗「直接生图」按钮无关。
 */
export const SCRIPT_ASSET_DIRECT_SIZE_BY_ROLE: Partial<Record<ScriptAssetRole, string>> = {
    character: "9:16",
    scene: "16:9",
    prop: "16:9",
};

/** 这个分类归「一键直接生图」管吗（站位图 / 音频都不管）。 */
export function isScriptAssetDirectRole(role: unknown): boolean {
    return SCRIPT_ASSET_DIRECT_ROLE_IDS.includes(role as ScriptAssetRole);
}

/**
 * 脚本生成器所有生图的**画质保底 = 2K**（用户 2026-11-08 报障）。
 *
 * 现象：没在「生图画质」里选 1k / 2k 时，脚本生成器出来的资产图是 **1K**。
 * 根因：脚本资产生图只写了**比例**（`metadata.size = "9:16"` / `"16:9"`），画质一路回落到
 * 「配置偏好 → quality」。偏好若为空或 `auto`（面板里那颗「自动」），`services/api/image.ts`
 * 的 `resolveSize()` 拿不到基准像素，就走 `DEFAULT_IMAGE_SHORT_SIDE = 1024` = 1K。
 *
 * 所以这里只做一件事：**空 / auto → medium（`QUALITY_BASE.medium` = 2048 = 2K）**；
 * 用户显式选过的档位（low 1K / high 4K …）原样保留，不越权改用户的选择。
 * 返回 `null` = 不用写进节点（继续跟随全局偏好，用户以后调整偏好这批也跟得上）。
 */
export const SCRIPT_ASSET_DEFAULT_IMAGE_QUALITY = "medium";

export function resolveScriptImageQuality(quality: unknown): string | null {
    const value = String(quality ?? "").trim().toLowerCase();
    if (!value || value === "auto") return SCRIPT_ASSET_DEFAULT_IMAGE_QUALITY;
    return null;
}

/**
 * 某一类资产「一键直接生图」时用的画幅 —— 纯查表，没有 override 这条路。
 */
export function resolveScriptAssetDirectSize(role: ScriptAssetRole): string {
    return SCRIPT_ASSET_DIRECT_SIZE_BY_ROLE[role] || "16:9";
}

/**
 * 「一键批量生成 / 单格生成」该用多宽 —— **与「一键直接生图」同一口径**（2026-11-08 第 16 条）。
 *
 * 用户报障：「一键生图和一键批量生图，现在在执行角色生图时，角色出来的排版跟词库里的有差异……
 * 有的角色生图比例不对」。根因是两条路的画幅来源不同：
 *  - 直接生图：`resolveScriptAssetDirectSize()` —— 角色 9:16 硬规则；
 *  - 批量生图：把**同一个** `scriptImageSize` 套给整批，没设时连 `size` 字段都不写
 *    → 节点画成 340×240、请求回落上游默认比例（多半是 1:1 方图）。
 *
 * 现在收敛成：**角色永远是 9:16（任何选择器都改不动）**；场景 / 道具用用户在这颗选择器里选的比例，
 * 没选就是 16:9。这样两条路出来的角色图比例一致，用户也仍然能改场景宫格的比例。
 */
export function resolveScriptAssetSizeForRole(role: ScriptAssetRole, preferred?: unknown): string {
    if (role === "character") return resolveScriptAssetDirectSize("character");
    return resolveStoryScriptImageSize(preferred) || resolveScriptAssetDirectSize(role);
}

/**
 * 「一键直接生图」要生成的那一批：表里全部角色 / 场景 / 道具（按分类顺序、按名字去重）。
 *
 * `existing`：已连到脚本 / 画布上的同名图。传进来后 `existingNodeIds` 会填上，调用方应跳过这些
 * （2026-12-08：跨机草稿打开后若只认名字锁、不认已有连线图，会把整表再狂生一遍，动辄几十张）。
 * 「不筛选」是指**不弹勾选窗**，不是「无视已有图强制重生」。
 * 同时把人物站位 / 音频剔掉（见 `SCRIPT_ASSET_DIRECT_ROLE_IDS`）。
 */
export function buildScriptAssetDirectItems(
    rows?: readonly StoryScriptRow[] | null,
    existing: readonly ScriptAssetExistingAsset[] = [],
): ScriptAssetBatchItem[] {
    return buildScriptAssetBatchItems(rows, existing).filter((item) => isScriptAssetDirectRole(item.role));
}

// ── 「一键直接生图」的视图版式：从**词库**里按标题捞一段拼到提示词后面 ──────────────────

/**
 * 「一键直接生图」默认要拼上的视图版式（用户 2026-11-08 口径）：
 *  - 角色 → 词库里的「角色视图-------无头9x16竖版排版」
 *  - 场景 → 词库里的「场景视图-----------2x2场景宫格图」
 *
 * 为什么按「标题关键词」匹配、而不是按 id 或标题全等：
 * ① 这两条是**用户自建**的词库条目，id 是随机值，代码里写不出来；
 * ② 用户写标题时横线数量随手打（截图上是 7 个 / 11 个 `-`），全等匹配今天能用、改天就失效。
 * 所以判据是「归一化标题里必须出现哪些词」：角色视图 + 无头 / 场景视图 + 2x2 或宫格。
 * 匹配不到就**不拼**（不报错、不阻塞）—— 用户删了这条词库条目，生图该照常跑。
 */
export const SCRIPT_ASSET_VIEW_TEMPLATE_RULES: Array<{ role: ScriptAssetRole; label: string; canonical: string; groups: string[][] }> = [
    // 第一组放宽到「角色视图 / 角色三视图 / 角色正面视图 / 人物视图」：用户改标题时最容易在这里走样
    // （「角色三视图」不含「角色视图」三个连续字，只按原样匹配就会静默不套版式）。
    // 第二组必须是「无头」——它是这条版式的判据，只写「角色视图不加无头」的条目不算。
    // `canonical` = 用户原话的标题（横线数量随手打，比对前会归一化）：词库里同时留着好几版时，
    // 标题**正好是这一条**的优先（见 `scoreScriptViewTemplateTitle`）。
    {
        role: "character",
        label: "角色视图 · 无头 9:16 竖版排版",
        canonical: "角色视图-------无头9x16竖版排版",
        groups: [["角色视图", "角色三视图", "角色正面视图", "人物视图"], ["无头"]],
    },
    {
        role: "scene",
        label: "场景视图 · 2x2 场景宫格图",
        canonical: "场景视图-----------2x2场景宫格图",
        groups: [["场景视图", "场景三视图", "场景宫格"], ["2x2", "宫格"]],
    },
];

/** 标题归一化：去空格 / 各种横线 / 括号 / 标点，`×` 统一成 `x`，全角数字与字母转半角，再转小写。 */
export function normalizeScriptViewTemplateTitle(value: unknown): string {
    return String(value ?? "")
        .toLowerCase()
        .replace(/[×✕✖]/g, "x")
        // 全角 `９ｘ１６` / `２×２` 很常见（中文输入法下打出来的），不转半角就永远匹配不上。
        .replace(/[０-９ａ-ｚ]/g, (char) => String.fromCharCode(char.charCodeAt(0) - 0xfee0))
        .replace(/[～〜]/g, "~")
        .replace(/[\s\-—–－_·•.。~:：,，、;；/\\|()（）\[\]【】{}"'“”‘’]+/g, "");
}

type ViewTemplatePromptEntry = { title?: string; content?: string; enabled?: boolean };

/**
 * 一个标题对某条规则的「像不像」打分：`-1` = 不命中，分越高越该被选中。
 *
 * 为什么不再「命中即返回第一条」（用户 2026-11-09 报障：「感觉现在是乱的」）：
 * 这两条版式是用户自建的，词库里很容易同时留着好几版（草稿 / 正式 / 改过标题的旧版），
 * 而它们的标题**全都**满足判据。老实现按词库顺序取第一条 —— 于是「用的是哪一条」取决于
 * 列表排序（拖动一下顺序、复制一条再改，出图版式就换了），表现上就是「时好时坏、乱」。
 *
 * 打分口径（都可测、且单一命中时结果与老实现完全一致）：
 *  ① 归一化标题**正好等于**规则里的 `canonical`（用户原话那条）→ +100，稳赢；
 *  ② 每组取第一个命中的关键词，越靠前越具体（`角色视图` 比 `人物视图` 更贴），分越高；
 *  ③ 仍并列 → 保持词库顺序（先来的赢），不引入随机性。
 */
export function scoreScriptViewTemplateTitle(rule: { canonical: string; groups: string[][] }, title: unknown): number {
    const normalized = normalizeScriptViewTemplateTitle(title);
    if (!normalized) return -1;
    let score = 0;
    for (const group of rule.groups) {
        const index = group.findIndex((keyword) => {
            const key = normalizeScriptViewTemplateTitle(keyword);
            return Boolean(key) && normalized.includes(key);
        });
        if (index < 0) return -1;
        score += group.length - index;
    }
    if (normalized === normalizeScriptViewTemplateTitle(rule.canonical)) score += 100;
    return score;
}

/**
 * 从词库里捞出这一分类要追加的版式正文；没有 → 空串。
 * 命中的多条里取**分数最高**的那条（见 `scoreScriptViewTemplateTitle`），并列取词库顺序第一条。
 * 关掉的条目直接跳过（不能让一条停用的好标题把后面的顶掉）。
 */
export function resolveScriptAssetViewTemplate(role: ScriptAssetRole, textPrompts?: readonly ViewTemplatePromptEntry[] | null): string {
    const rule = SCRIPT_ASSET_VIEW_TEMPLATE_RULES.find((item) => item.role === role);
    if (!rule) return "";
    let best = "";
    let bestScore = 0;
    for (const entry of textPrompts || []) {
        if (entry?.enabled === false) continue;
        const content = String(entry?.content ?? "").trim();
        if (!content) continue;
        const score = scoreScriptViewTemplateTitle(rule, entry?.title);
        // 严格大于：同分保留先出现的那条（词库顺序就是用户排序）。
        if (score > bestScore) {
            bestScore = score;
            best = content;
        }
    }
    return best;
}

/**
 * 这一批里**该套版式却没套上**的分类（返回规则标签，如「角色视图 · 无头 9:16 竖版排版」）。
 *
 * 为什么要有它：词库匹配不上时按设计是**静默不拼**（不阻塞生图），可用户看到的就是
 * 「这张角色图怎么没按版式排」—— 而且没有任何线索。用户 2026-11-09 直接问
 * 「一键生图到底有没有调用词库里那条角色视图」，所以把「没命中」变成一句能在界面上看到的提示：
 * 调不调用、命中没命中，一眼就知道，不用再猜。
 *
 * 只在**这一批真有这个分类**时才算（表里没角色就不必提醒角色版式）。
 */
export function resolveMissingScriptAssetViewTemplates(items: readonly ScriptAssetBatchItem[], textPrompts?: readonly ViewTemplatePromptEntry[] | null): string[] {
    const missing: string[] = [];
    const roles = new Set(items.map((item) => item.role));
    for (const rule of SCRIPT_ASSET_VIEW_TEMPLATE_RULES) {
        if (!roles.has(rule.role)) continue;
        if (resolveScriptAssetViewTemplate(rule.role, textPrompts)) continue;
        missing.push(rule.label);
    }
    return missing;
}

/**
 * 把一段后缀追加到资产提示词后面。
 * ⚠️ 幂等：正文里已经含这段（用户自己粘过、或同一批被重算一次）就不再拼第二遍。
 */
export function appendScriptAssetPromptSuffix(prompt: string, suffix: string): string {
    const body = String(prompt ?? "").trim();
    const tail = String(suffix ?? "").trim();
    if (!tail) return body;
    if (!body) return tail;
    if (body.includes(tail)) return body;
    return `${body}\n\n${tail}`;
}

/**
 * 往前缀位置插一段（画幅声明那种「必须最先被读到」的句子）。
 *
 * 不能拿 `appendScriptAssetPromptSuffix` 反着传：那函数判幂等的是「正文是否已含尾缀」，
 * 反过来传就变成「前缀是否含整段提示词」，永远不成立 → 重复点击会叠两份前缀。
 */
export function prependScriptAssetPromptPrefix(prompt: string, prefix: string): string {
    const body = String(prompt ?? "").trim();
    const head = String(prefix ?? "").trim();
    if (!head) return body;
    if (!body) return head;
    if (body.includes(head)) return body;
    return `${head}\n\n${body}`;
}

/** 词库视图版式的追加（等价于 `appendScriptAssetPromptSuffix`，名字保留旧口径）。 */
export function appendScriptAssetViewTemplate(prompt: string, template: string): string {
    return appendScriptAssetPromptSuffix(prompt, template);
}

/**
 * 给这一批的提示词按分类补上词库版式（只补版式，不带画幅声明 / 空景）。
 *
 * ⚠️ 2026-11-08 第 16 条之后**两条生图路都走它**：以前只有「一键直接生图」套版式、「一键批量生成」
 * 不套，同一批角色图就会一半有版式一半没有（用户报障「有的有头有的无头、有的排版不对」）。
 * 真实入口是 `applyScriptAssetDirectDecorations`（版式 + 空景 + 画幅首尾），这个函数只单独用得上
 * 在「只想追加版式、不要画幅句」的场景。
 */
export function applyScriptAssetViewTemplates(items: readonly ScriptAssetBatchItem[], textPrompts?: readonly ViewTemplatePromptEntry[] | null): ScriptAssetBatchItem[] {
    if (!items.length || !textPrompts?.length) return items.slice();
    return items.map((item) => {
        const template = resolveScriptAssetViewTemplate(item.role, textPrompts);
        if (!template) return item;
        const prompt = appendScriptAssetPromptSuffix(item.prompt, template);
        return prompt === item.prompt ? item : { ...item, prompt };
    });
}

// ── 「一键直接生图」的固定尾缀：空景 + 画幅收口 ────────────────────────────────────

/**
 * 空景尾缀作用在**哪些分类**（用户 2026-11-08 两条口径合并）：
 *  - 场景：「场景出图时，添加一个后缀，即图片中不要出现人物角色，为场景的空景展示」；
 *  - 道具：「道具出图时，需要添加一个后缀，即图片中不要出现人物角色，为道具的空景展示」。
 *
 * 角色不加（角色图当然要有人）；站位图 / 音频不在「一键直接生图」这一批里。
 */
export const SCRIPT_ASSET_EMPTY_PLATE_ROLES: ScriptAssetRole[] = ["scene", "prop"];

/**
 * 场景 / 道具资产图的**空景**尾缀：
 * 「图片中不要出现人物角色，为空景展示」。
 *
 * 为什么要写进提示词，而不是只靠 `size`：
 *  - 这两类是拿来当**背景 / 陈设参考**的，混进人物会污染后面所有分镜（视频里「场景里多个人」的根源）；
 *  - 生图模型对「否定词」不敏感，所以不只写「不要人物」，还把「要什么」写全（建筑 / 陈设 / 道具 / 环境 / 光线）。
 *
 * 场景与道具**各写一份**：场景要的是「看得见空间」，道具要的是「这一件东西的完整形态与材质」，
 * 合成一句会两头都不准（道具图里写「建筑、陈设」会把画面拉去拍环境）。
 */
export const SCRIPT_ASSET_EMPTY_SCENE_SUFFIX =
    "空景要求：画面中不要出现任何人物角色——没有人物、没有人脸、没有背影或剪影、没有人群、没有手部特写，只表现建筑、陈设、环境与光线本身，作为后续分镜的空景素材。";

export const SCRIPT_ASSET_EMPTY_PROP_SUFFIX =
    "空景要求：画面中不要出现任何人物角色——没有人物、没有人手、没有人脸、没有背影或剪影，只表现这件道具本身的完整形态、材质细节与它所处的陈设、环境光线，作为后续分镜的道具空景素材。";

/** 这个分类要不要加空景尾缀。 */
export function usesScriptAssetEmptyPlate(role: ScriptAssetRole): boolean {
    return SCRIPT_ASSET_EMPTY_PLATE_ROLES.includes(role);
}

/** 按分类取那一句空景尾缀（角色 = 空串，不加）。 */
export function resolveScriptAssetEmptyPlateSuffix(role: ScriptAssetRole): string {
    if (role === "scene") return SCRIPT_ASSET_EMPTY_SCENE_SUFFIX;
    if (role === "prop") return SCRIPT_ASSET_EMPTY_PROP_SUFFIX;
    return "";
}

/** 各种比例对应的「版式说明」（只用于**提示词里的文字**，不影响请求参数）。 */
const SCRIPT_ASSET_FRAME_WORDING: Record<string, { orientation: string; pixels: string; wrong: string }> = {
    "9:16": { orientation: "竖版", pixels: "如 1080×1920", wrong: "1:1 方图或横图" },
    "3:4": { orientation: "竖版", pixels: "如 1200×1600", wrong: "1:1 方图或横图" },
    "2:3": { orientation: "竖版", pixels: "如 1024×1536", wrong: "1:1 方图或横图" },
    "16:9": { orientation: "横版", pixels: "如 1920×1080", wrong: "1:1 方图或竖图" },
    "4:3": { orientation: "横版", pixels: "如 1600×1200", wrong: "1:1 方图或竖图" },
    "3:2": { orientation: "横版", pixels: "如 1536×1024", wrong: "1:1 方图或竖图" },
    "1:1": { orientation: "方形", pixels: "如 1024×1024", wrong: "横图或竖图" },
};

/**
 * 画幅收口：把「9:16 / 16:9」**写在提示词的最前面和最末尾各一次**。
 *
 * 为什么需要它：`size` 参数只对「认这个字段的模型」有效 —— 有的中转 / 有的模型家族会收下
 * `size` 却按提示词排版（尤其当词库版式里写了别的画幅时，模型会跟着版式走，出方图）。
 * 用户 2026-11-08 连续两次报障「角色出图现在出来的是 1x1 的，应该是 9x16」就是这一路。
 *
 * 首尾各一次不是「啰嗦」：模型对长提示词的注意力集中在**开头和结尾**，用户自建的词库版式
 * （「无头9x16竖版排版」）恰好落在中间；只压末尾时有版式会赢。
 *
 * ⚠️ 两个口径必须**同源**：文字里的比例和请求里的 `size` 是**同一个** `size` 参数（两条生图路都从
 * `resolveScriptAssetSizeForRole` / `resolveScriptAssetDirectSize` 取，别处不许再拼一份比例常量），
 * 否则「画幅硬规则」与「提示词里写的画幅」会漂。
 */
function scriptAssetFrameSpec(role: ScriptAssetRole, size?: string): { ratio: string; orientation: string; pixels: string; wrong: string } {
    const ratio = String(size || resolveScriptAssetDirectSize(role)).trim() || resolveScriptAssetDirectSize(role);
    const wording = SCRIPT_ASSET_FRAME_WORDING[ratio];
    if (wording) return { ratio, ...wording };
    return { ratio, orientation: "", pixels: "", wrong: "别的比例" };
}

/** 提示词**最前面**的画幅声明（短一行，先立规矩）。`size` 不传 = 按分类的硬规则画幅。 */
export function buildScriptAssetFramePrefix(role: ScriptAssetRole, size?: string): string {
    const spec = scriptAssetFrameSpec(role, size);
    return spec.pixels
        ? `【画幅】${spec.ratio} ${spec.orientation}（${spec.pixels}），整张图是${spec.orientation === "竖版" ? "竖的长图" : spec.orientation === "方形" ? "方形图" : "横的长图"}，不要做成 ${spec.wrong}。`
        : `【画幅】${spec.ratio}，整张图按这个比例排版，不要做成 ${spec.wrong}。`;
}

/** 提示词**最后一行**的画幅收口（上面的版式 / 空景可能把画幅说岔了，这里再钉一次）。 */
export function buildScriptAssetFrameSuffix(role: ScriptAssetRole, size?: string): string {
    const spec = scriptAssetFrameSpec(role, size);
    return spec.pixels
        ? `画面比例：${spec.ratio} ${spec.orientation}（宽:高 = ${spec.ratio}），整张图按${spec.orientation === "竖版" ? "竖" : spec.orientation === "方形" ? "方" : "横"}构图排版，不要做成 ${spec.wrong}。`
        : `画面比例：${spec.ratio}，整张图按这个比例排版。`;
}

/**
 * 资产图提示词的**最终整形**（顺序即语义，不能乱）：
 *
 *  1. 画幅声明（短前缀，先把画幅立在最前面）；
 *  2. 资产描述（分镜表里那一格）；
 *  3. **角色外貌锚点**（只有 `character`，见 `script-character-look.ts`）——
 *     夹在「描述」与「版式」之间：它补的是描述里没写的五官参数，不能落到版式后面
 *     （版式里那段长文会把注意力吃掉，模型就不看锚点了）；
 *  4. 词库视图版式（角色 / 场景各一条，见 `SCRIPT_ASSET_VIEW_TEMPLATE_RULES`）；
 *  5. 场景 / 道具 → 空景尾缀（`SCRIPT_ASSET_EMPTY_PLATE_ROLES`）；
 *  6. 画幅收口 —— **永远最后一行**，压过前面版式里可能写死的画幅。
 *
 * 每一步都幂等：同一批重算、或用户手动把尾缀粘进提示词后再点，都不会出现两份。
 *
 * @param resolveSize 这一批怎么定画幅；默认 =「一键直接生图」的硬规则（角色 9:16、场景/道具 16:9）。
 *                    「一键批量生成」传 `resolveScriptAssetSizeForRole` 的柯里化版本 —— 两条路**必须**共用
 *                    这一份整形逻辑，否则用户看到的还是「一键生图有版式、批量生图没版式」（2026-11-08 第 16 条）。
 * @param lookOptions 角色外貌差异化（2026-11-24）：`lookLevel` 档位（空 = 轻度）、`lookSalt` 稳定盐。
 *                    ⚠️ 盐必须由**所有入口共用同一个值**（传脚本节点 id），否则同一个角色在
 *                    「一键直接生图」和「一键批量生成」里会抽到两组锚点 = 同一张脸变了两次。
 */
export function applyScriptAssetDirectDecorations(
    items: readonly ScriptAssetBatchItem[],
    textPrompts?: readonly ViewTemplatePromptEntry[] | null,
    resolveSize: (role: ScriptAssetRole) => string = resolveScriptAssetDirectSize,
    lookOptions?: ScriptCharacterLookOptions,
): ScriptAssetBatchItem[] {
    if (!items.length) return [];
    return applyScriptAssetViewTemplates(applyScriptCharacterLook(items, lookOptions), textPrompts).map((item) => {
        const size = resolveSize(item.role);
        let prompt = prependScriptAssetPromptPrefix(item.prompt, buildScriptAssetFramePrefix(item.role, size));
        const plate = resolveScriptAssetEmptyPlateSuffix(item.role);
        if (plate) prompt = appendScriptAssetPromptSuffix(prompt, plate);
        prompt = appendScriptAssetPromptSuffix(prompt, buildScriptAssetFrameSuffix(item.role, size));
        return prompt === item.prompt ? item : { ...item, prompt };
    });
}

/**
 * 出图之后的自检：这一张有没有按要求的画幅出来？
 *
 * 为什么要它：`size` 是否被上游听见，**只有出图后的像素能证明**。用户 2026-11-08 连续两次报
 * 「角色出图是 1x1」，而我们这边请求里确实带着 9:16 —— 没有这条提示，用户只看到一张方图、
 * 我们也拿不到「是哪家模型没听 size」。所以：只要偏差超过 12%，就在画布上提示一次
 * （**只提示，不重跑**：重跑要花钱，而且换不换模型是用户的判断）。
 *
 * @returns 实际比例文案（如 "1:1"）；比例吻合 / 参数不全 → 空串。
 */
export function describeScriptAssetAspectMismatch(requestedSize: unknown, naturalWidth: unknown, naturalHeight: unknown): string {
    const wanted = String(requestedSize ?? "").trim();
    const width = Number(naturalWidth);
    const height = Number(naturalHeight);
    if (!wanted || !Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return "";
    const match = wanted.match(/^(\d+)\s*[:x×]\s*(\d+)$/i);
    if (!match) return "";
    const target = Number(match[1]) / Math.max(1, Number(match[2]));
    const actual = width / height;
    if (!Number.isFinite(target) || target <= 0) return "";
    if (Math.abs(actual - target) / target <= 0.12) return "";
    return `${Math.round(actual * 100) / 100}:1（${Math.round(width)}×${Math.round(height)}）`;
}


// ── 挂载：批量生成的图要落到「具体的资产」上 ──────────────────────────────────────

/**
 * 一条资产在表里的落点（哪一镜、哪一列）。
 *
 * 批量生成出来的一批图，如果只连到脚本节点，它们只是「一堆上游素材」——
 * 表里的资产格还是空的、铺链路时也认不出「这张图就是张三」。用户要的是
 * **直接挂到具体的资产上**（2026-11-07 第 4 条），所以每个名字都要落回它出现过的每一格。
 */
export type ScriptAssetBatchMount = { shotNo: number; columnKey: string; name: string };

/**
 * 按「分类 + 标题」排出这一批资产各自要挂到哪些格位。
 *
 * 键与 `buildScriptAssetBatchItems` 的 `item.key` 完全一致（`分类:标题`），
 * 标题口径也一致（`collectScriptAssetCellTargets` 与 `collectScriptAssetPromptCandidates` 同源），
 * 所以「弹窗里勾了哪一条」就能精确映射到「这张图要挂哪几格」。
 */
export function buildScriptAssetBatchMounts(
    rows?: readonly StoryScriptRow[] | null,
    options: { allProps?: boolean } = {},
): Record<string, ScriptAssetBatchMount[]> {
    const out: Record<string, ScriptAssetBatchMount[]> = {};
    for (const role of SCRIPT_ASSET_GENERATABLE_ROLE_IDS) {
        for (const target of collectScriptAssetCellTargets(role, rows, options)) {
            const key = scriptAssetBatchKey(role, target.title);
            const list = out[key] || (out[key] = []);
            // 同一镜同一列只挂一次（同名列在 extras 里重复声明之类的脏数据）。
            if (list.some((slot) => slot.shotNo === target.shotNo && slot.columnKey === target.columnKey)) continue;
            list.push({ shotNo: target.shotNo, columnKey: target.columnKey, name: target.name });
        }
    }
    return out;
}

/**
 * 把一张刚生成的图挂到若干格位，返回**新的** `scriptCellAssets` / `scriptNameLocks`。
 *
 * 与单格生成（`appendCellAssets`）同一口径，两处都写：
 *  - `scriptCellAssets` 按「镜号:资产列」**追加**（保留这一格原本挂着的图，不覆盖）——
 *    表里这一格立刻显示新图，铺链路时按「精准指定」连到该镜；
 *  - `scriptNameLocks` 按**资产名**并集 —— 同名在多镜出现时，整张表所有同名格都认同一张图。
 *    ⚠️ `name` 为空（人物站位 / 自建列没有名字列）时不写锁：锁的键是「资产名」，
 *    拿描述前 24 字当名字去锁，永远不会命中任何一格，只会让锁表变脏。
 */
export function mountScriptAssetToCells(input: {
    cells: unknown;
    locks: unknown;
    mounts: readonly ScriptAssetBatchMount[];
    nodeId: string;
    extras?: readonly StoryScriptExtraColumn[] | null;
}): { cells: ReturnType<typeof setStoryScriptCellAssetIds>; locks: ReturnType<typeof normalizeStoryScriptNameLockMap> } {
    const { nodeId, mounts, extras } = input;
    // 先归一化：入参来自 metadata（`unknown`），而且脏键 / 空数组要顺手清掉，否则后面的追加会跟脏数据混在一起。
    let cells = normalizeStoryScriptCellAssetMap(input.cells, extras);
    const lockAdds = new Map<string, string[]>();
    for (const mount of mounts) {
        cells = setStoryScriptCellAssetIds(cells, mount.shotNo, mount.columnKey, [...scriptCellAssetIds(cells, mount.shotNo, mount.columnKey, extras), nodeId], extras);
        if (!mount.name) continue;
        lockAdds.set(mount.name, [...(lockAdds.get(mount.name) || []), nodeId]);
    }
    let locks = normalizeStoryScriptNameLockMap(input.locks);
    for (const [name, ids] of lockAdds) locks = setStoryScriptNameLock(locks, name, [...scriptNameLockIds(locks, name), ...ids]);
    return { cells, locks };
}

// ── 参考图直接挂载：反推 / 脚本节点上连进来的角色·场景·道具图，按相近名挂进相近资产表 ────────

/**
 * 参与「参考图直接挂载」的分类（用户 2026-12-04 口径）：
 *  - **角色**：资产名相近 → 挂到该角色；对不上且标题带男主/女主倾向 → 挂对应侧；
 *  - **道具**：相近名优先；对不上 → 挂出现最多的主要道具，并作为剧本「主要产品展示主题」；
 *  - **场景**：相近名 → 挂；对不上且**只链了一张场景图** → 挂出现最多的主场景
 *    （用户 2026-12-10：名字差再大也直接用；多张场景图则只按相似名，不再主场景兜底）。
 *
 * 以前只认道具（2026-11-09 产品图口径）；现在三类一起认，匹配 / 挂载 / 跳过生成三条路共用这份名单。
 */
export const SCRIPT_ASSET_REFERENCE_ROLE_IDS: ScriptAssetRole[] = ["character", "scene", "prop"];

/** 反推 / 脚本节点上连进来的参考图（`title` 用来和分镜表资产名对齐；`role` 是用户在引用条上点的分类）。 */
export type ScriptAssetReference = { nodeId: string; title: string; prompt?: string; role?: ScriptAssetRole | null };

/** 一条命中的参考图 → 分镜表里的具体资产。 */
export type ScriptAssetReferenceMatch = {
    reference: ScriptAssetReference;
    role: ScriptAssetRole;
    /** 命中的资产名（= 分镜表那一格的名字 / 标题，也就是 `item.title`）。 */
    title: string;
    /** `分类:标题`，与 `buildScriptAssetBatchItems` / `buildScriptAssetBatchMounts` 同一个键。 */
    key: string;
    mounts: ScriptAssetBatchMount[];
    /**
     * 这条是怎么认上的：
     *  - `name`：相近名命中（`口红产品图` → `口红` / `林晚定妆` → `林晚`）；
     *  - `hero`：名字对不上，按「表里出现镜数最多」兜底（道具 / 场景的主资产）；
     *  - `lead`：角色名字对不上，按男主 / 女主兜底挂上。
     */
    via?: "name" | "hero" | "lead";
};

/**
 * 名字归一化（**只用于匹配参考图**）：小写 → 去掉图片扩展名 → 去掉空白 / 标点 / 括号 / 连接符。
 *
 * 与 `normalizeScriptViewTemplateTitle` 分开写：那边要把 `×` 转成 `x`（为了认「无头9x16」这种标题），
 * 这边不转，否则 `口红×2` 会变成 `口红x2` 反而更匹配不上 `口红`。
 */
export function normalizeScriptAssetReferenceName(value: unknown): string {
    return String(value ?? "")
        .trim()
        .toLowerCase()
        .replace(/\.(png|jpe?g|webp|gif|bmp|avif)$/i, "")
        .replace(/[\s\-—–－_·•.。:：,，、;；/\\|()（）\[\]【】{}"'“”‘’]+/g, "");
}

/** 一个参考图能被拿去匹配的文本：标题优先，标题太泛（`图片` / 空）时再看提示词。 */
function scriptAssetReferenceTexts(reference: ScriptAssetReference): string[] {
    const title = normalizeScriptAssetReferenceName(reference.title);
    // 标题就是资产名的情况（脚本资产生成出来的图 / 用户手动改名）—— 最可靠，只看标题。
    if (title && title !== "图片" && title !== "image" && title.length >= 2) return [title];
    const prompt = normalizeScriptAssetReferenceName(reference.prompt);
    // 提示词只在「短」的时候才当名字用：资产描述是短句，场景 / 镜头提示词是长段落，
    // 长文里顺带提到某个道具名不算「这就是那张产品图」。
    return prompt && prompt.length <= 120 ? [title, prompt].filter(Boolean) : [title].filter(Boolean);
}

/** 从标题 / 提示词里猜男女主倾向（只用于角色兜底，猜不出就返回 null）。 */
export function inferScriptCharacterLeadKind(value: unknown): "male" | "female" | null {
    const text = String(value ?? "");
    if (/女主|女一号|女主角|女主人公|女一/.test(text)) return "female";
    if (/男主|男一号|男主角|男主人公|男一/.test(text)) return "male";
    return null;
}

/**
 * 标题里暗示的资产分类（反推节点上没点过胶囊时用）。
 * 明确写了「角色 / 定妆 / 场景 / 产品」才认；认不出就交给名字匹配 + 道具兜底。
 */
export function inferScriptAssetReferenceRole(reference: Pick<ScriptAssetReference, "title" | "prompt" | "role">): ScriptAssetRole | null {
    if (reference.role) return resolveScriptAssetRole(reference.role);
    const text = `${reference.title || ""} ${reference.prompt || ""}`;
    if (/定妆|角色卡|人物参考|角色参考|男主|女主|男一|女一/.test(text)) return "character";
    if (/空景|场景参考|背景板|环境参考|主场景/.test(text)) return "scene";
    if (/产品|道具|商品|主推|卖点|实物/.test(text)) return "prop";
    return null;
}

export type ScriptAssetReferenceMatchOptions = {
    /**
     * 名字对不上时，是否按分类做「主资产」兜底（默认 **开**）：
     *  - 道具 → 出现镜数最多的主要道具（兼剧本产品主题）；
     *  - 角色 → 男主 / 女主（标题带性别倾向时对上对应侧，否则按出现频次）；
     *  - 场景 → 仅当整批只链了一张场景图时，挂出现镜数最多的主场景（多张场景图只按相似名）。
     * 关掉 = 回到「名字对不上就什么都不做」（探针用）。
     */
    heroPropFallback?: boolean;
    /** 与 `heroPropFallback` 同义的总开关；缺省跟 `heroPropFallback`。 */
    heroFallback?: boolean;
};

type ReferenceCandidate = {
    role: ScriptAssetRole;
    title: string;
    key: string;
    norm: string;
    matchable: boolean;
    lead: "male" | "female" | null;
};

function rankReferenceCandidates(
    candidates: readonly ReferenceCandidate[],
    mountsByKey: Record<string, ScriptAssetBatchMount[]>,
    role: ScriptAssetRole,
    claimed: ReadonlySet<string>,
) {
    return candidates
        .filter((candidate) => candidate.role === role && !claimed.has(candidate.key))
        .map((candidate) => ({ ...candidate, shots: mountsByKey[candidate.key]?.length || 0 }))
        .filter((candidate) => candidate.shots > 0)
        .sort((left, right) => right.shots - left.shots || right.norm.length - left.norm.length);
}

function isDuplicateOfClaimedReference(reference: ScriptAssetReference, claimedNorms: readonly string[]) {
    const texts = scriptAssetReferenceTexts(reference);
    return texts.some((text) => claimedNorms.some((norm) => text === norm || text.includes(norm) || norm.includes(text)));
}

/**
 * 把「反推 / 脚本节点上连进来的参考图」对齐到分镜表里的资产，并算出每张图要挂到哪些格。
 *
 * 两段判定（用户 2026-12-04：**优先相近名**，对不上再按分类兜底）：
 *  ① **相近名**（主路）：与铺链路同一个 `storyScriptAssetNameSimilarity`（≥ 0.5），
 *     并保留旧的「包含 / 被包含」三档，避免 `口红产品图` 这种后缀写法掉出相似门槛。
 *     用户声明过分类时只跟同类格比；一张资产只认第一张参考图（先连的优先）。
 *  ② **主资产兜底**（默认开）：名字完全对不上时 ——
 *     角色 → **仅当标题带男主/女主倾向**才挂对应侧（不再按「出现最多」乱塞，避免老板图挂进男主）；
 *     道具 → 出现最多的主要道具；
 *     场景 → **仅当整批只链了一张场景图**时挂出现最多的主场景（多张场景图只按相似名，用户 2026-12-10）。
 *     未声明分类的图：先从标题推断；仍猜不出 → 只走道具兜底（兼容 2026-11-09 产品图口径）。
 *
 * @returns `matches`：带 `mounts` 与 `via`（`name` / `hero` / `lead`）；
 *          `unmatched`：没对上、也没兜底成的参考图（**不阻塞**流程）。
 */
export function matchScriptAssetReferences(
    rows: readonly StoryScriptRow[] | null | undefined,
    references: readonly ScriptAssetReference[] | null | undefined,
    roles: readonly ScriptAssetRole[] = SCRIPT_ASSET_REFERENCE_ROLE_IDS,
    options: ScriptAssetReferenceMatchOptions = {},
): { matches: ScriptAssetReferenceMatch[]; unmatched: ScriptAssetReference[] } {
    const refs = (references || []).filter((item) => Boolean(item?.nodeId));
    if (!refs.length || !rows?.length) return { matches: [], unmatched: refs };
    const roleSet = new Set(roles.map((role) => resolveScriptAssetRole(role)));
    const candidates: ReferenceCandidate[] = [];
    for (const role of roleSet) {
        /**
         * 🔴 `allProps: true` —— **参考图挂载必须看到表里写过的每一件道具**。
         * 道具资产「只给跨 2 镜的单独出图」的收口（`planScriptPropAssets`）是**生成侧**口径；
         * 这里要的是「用户连进来的这张图对应表里哪件道具」，与是否值得生成无关。
         */
        for (const item of collectScriptAssetPromptCandidates(role, rows, { allProps: true })) {
            const norm = normalizeScriptAssetReferenceName(item.title);
            if (!norm) continue;
            // 单字名不参与名字匹配（误命中高），但仍留在候选里给主资产兜底用。
            candidates.push({
                role,
                title: item.title,
                key: scriptAssetBatchKey(role, item.title),
                norm,
                matchable: norm.length >= 2,
                lead: role === "character" ? inferScriptCharacterLeadKind(item.title) : null,
            });
        }
    }
    if (!candidates.length) return { matches: [], unmatched: refs };
    const mountsByKey = buildScriptAssetBatchMounts(rows, { allProps: true });
    const claimed = new Set<string>();
    const claimedNorms: string[] = [];
    const matches: ScriptAssetReferenceMatch[] = [];
    const unmatched: ScriptAssetReference[] = [];
    /** 整批链接里有几张「场景图」：>1 时场景不做主场景兜底，只走相似名（用户 2026-12-10）。 */
    const linkedSceneRefCount = refs.reduce((count, reference) => count + (inferScriptAssetReferenceRole(reference) === "scene" ? 1 : 0), 0);

    for (const reference of refs) {
        const texts = scriptAssetReferenceTexts(reference);
        const rawTitle = scriptNameLockName(reference.title) || String(reference.title || "").trim();
        const declared = inferScriptAssetReferenceRole(reference);
        /**
         * 分档：完全同名(3) > 包含(2) > 被包含(1) > 相似门槛内的模糊分(0.5~0.99)。
         * 同档取名字更长 / 分更高的；声明过分类时只跟同类比。
         */
        let best: ReferenceCandidate | null = null;
        let bestTier = 0;
        let bestScore = 0;
        for (const candidate of candidates) {
            if (!candidate.matchable) continue;
            if (claimed.has(candidate.key)) continue;
            if (declared && candidate.role !== declared) continue;
            let tier = 0;
            let score = 0;
            for (const text of texts) {
                if (text === candidate.norm) {
                    tier = Math.max(tier, 3);
                    score = Math.max(score, 1);
                } else if (text.includes(candidate.norm)) {
                    tier = Math.max(tier, 2);
                    score = Math.max(score, 0.9);
                } else if (candidate.norm.includes(text) && text.length >= 2) {
                    tier = Math.max(tier, 1);
                    score = Math.max(score, 0.85);
                }
            }
            if (rawTitle) {
                const soft = storyScriptAssetNameSimilarity(rawTitle, candidate.title);
                if (soft >= STORY_SCRIPT_ASSET_MATCH_THRESHOLD) {
                    // 模糊相似落在「不足包含」的档；分数本身用来同档决胜。
                    if (tier < 1) tier = soft;
                    score = Math.max(score, soft);
                }
            }
            if (!tier) continue;
            if (
                !best ||
                tier > bestTier ||
                (tier === bestTier && (score > bestScore || (score === bestScore && candidate.norm.length > best.norm.length)))
            ) {
                best = candidate;
                bestTier = tier;
                bestScore = score;
            }
        }
        if (!best) {
            unmatched.push(reference);
            continue;
        }
        claimed.add(best.key);
        claimedNorms.push(best.norm);
        matches.push({ reference, role: best.role, title: best.title, key: best.key, mounts: mountsByKey[best.key] || [], via: "name" });
    }

    const heroFallback = options.heroFallback ?? options.heroPropFallback !== false;
    if (!heroFallback || !unmatched.length) return { matches, unmatched };

    const leftovers = unmatched.slice();
    unmatched.length = 0;
    for (const reference of leftovers) {
        if (isDuplicateOfClaimedReference(reference, claimedNorms)) {
            unmatched.push(reference);
            continue;
        }
        const declared = inferScriptAssetReferenceRole(reference);
        const fallbackRole: ScriptAssetRole = declared || "prop";
        /**
         * 多张场景图 → 只按相似名；名字对不上也不做「主场景」兜底，避免 A 图误挂到 B 场景
         *（用户 2026-12-10）。只链一张场景图时，名字差再大也直接挂主场景。
         */
        if (fallbackRole === "scene" && linkedSceneRefCount > 1) {
            unmatched.push(reference);
            continue;
        }
        const ranked = rankReferenceCandidates(candidates, mountsByKey, fallbackRole, claimed);
        if (!ranked.length) {
            unmatched.push(reference);
            continue;
        }

        let next = ranked.find((candidate) => !claimed.has(candidate.key)) || null;
        let via: "hero" | "lead" = "hero";
        if (fallbackRole === "character") {
            /**
             * 角色兜底必须「标题里带男主/女主倾向」才挂 —— 否则「老板」图会按出现频次
             * 被塞进「男主」，同一名字在不同镜下又被名字匹配挂上另一张图（用户 2026-12-04）。
             * 没性别提示的角色图对不上名字就保持 unmatched，交给用户改名或手动挂。
             */
            const hint = inferScriptCharacterLeadKind(reference.title) || inferScriptCharacterLeadKind(reference.prompt);
            const male = ranked.find((candidate) => candidate.lead === "male" && !claimed.has(candidate.key));
            const female = ranked.find((candidate) => candidate.lead === "female" && !claimed.has(candidate.key));
            if (hint === "male" && male) next = male;
            else if (hint === "female" && female) next = female;
            else next = null;
            via = "lead";
        }
        if (!next) {
            unmatched.push(reference);
            continue;
        }
        claimed.add(next.key);
        claimedNorms.push(next.norm);
        matches.push({ reference, role: next.role, title: next.title, key: next.key, mounts: mountsByKey[next.key] || [], via });
    }
    return { matches, unmatched };
}

/** 已挂上的参考图里，作为「主要产品展示主题」写进剧本任务书的道具名（相近名命中 + 主道具兜底都算）。 */
export function collectScriptProductThemeTitles(matches: readonly ScriptAssetReferenceMatch[]): string[] {
    const titles: string[] = [];
    const seen = new Set<string>();
    for (const match of matches) {
        if (match.role !== "prop") continue;
        const title = scriptNameLockName(match.title) || match.title;
        if (!title) continue;
        const key = title.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        titles.push(title);
    }
    return titles;
}

// ── 分镜表占位名 → 资产名（用户 2026-12-18：对白 / 音色 / 音效 / 站位等改成资产名）────

/** 反推挂图名字对不上时写进表的占位称呼。 */
const SCRIPT_ASSET_PLACEHOLDER_NAMES = [
    "女主人公",
    "女主角",
    "女一号",
    "女主",
    "女一",
    "男主人公",
    "男主角",
    "男一号",
    "男主",
    "男一",
    "主场景",
    "主要道具",
    "主道具",
] as const;

export type ScriptAssetNameRename = { from: string; to: string };

/** 表内是否仍是「女主 / 男主 / 主场景」这类占位名（含 `女主（便服）` 这种占位+造型）。 */
export function isScriptAssetPlaceholderName(name: unknown): boolean {
    const label = scriptNameLockName(name);
    if (!label) return false;
    const placeholders = SCRIPT_ASSET_PLACEHOLDER_NAMES as readonly string[];
    if (placeholders.includes(label)) return true;
    // 🔴 `女主（便服）` 整串不在名单里，但本体仍是占位 —— 若不认，权威列会当成正经资产名，
    // 铺链路时名字锁（苏晚晴（便服））对不上，个别镜就既不锁 @图片N、也不改资产名。
    const base = scriptNameLockName(splitScriptAssetVariant(label).base || label);
    return Boolean(base) && placeholders.includes(base);
}

/**
 * 参考图 / 图片节点标题 → 可写入分镜表的资产名。
 * 空、纯「图片N」、过长（像整段提示词）一律丢弃，避免把表改脏。
 */
export function resolveMountedAssetDisplayName(title: unknown, prompt?: unknown): string {
    const raw = scriptNameLockName(title) || String(title ?? "").trim();
    if (!raw) return "";
    if (/^(?:图片|image)\s*\d*$/i.test(raw)) return "";
    if (Array.from(raw).length > 32) return "";
    const fromPrompt = !raw && prompt != null ? scriptNameLockName(String(prompt).slice(0, 32)) : "";
    return formatScriptAssetDisplayName(raw || fromPrompt);
}

/**
 * 同一 from 对上两个 to：
 *  - 优先保留更短的（角色列「林晚」优于图标题「林晚定妆正面」）；
 *  - 一样长才整条丢掉，不猜。
 */
/**
 * 判定一段文本是不是「站位/构图描述句」而非资产名。
 * 🔴 2027-01-02：分镜表站位列里常整段写「汪姐蹲在画面右侧三分之一处的门槛内侧」，
 * 当用户把这类列映射进资产池时，`collectCellAssetNames` 会把整段当成资产名，
 * 近名错字链路再拿正文里任意 2~3 字窗口（「面右」「面左」）去匹配它（相似度过 0.5），
 * 生成 `{ from: "面右", to: "汪姐蹲在画面右侧三分之一处的门槛内侧" }` 之类的改名，
 * 全表替换后就在正文里粘出「画汪姐蹲在画面右侧…」的重复字。
 * 真资产名（角色/场景/道具）最长不过 7~8 字且不含构图短语，用这两条即可安全分开。
 */
function isStoryScriptStandingDescription(value: string): boolean {
    const text = String(value || "");
    if (Array.from(text).length > 8) return true;
    if (/[。！？；;!?]/.test(text)) return true;
    return /(在画面|三分之一|前景|后景|虚焦|蹲在|站在|门槛内|门槛外|柜台里|柜台外|视线|侧身|落笔|伸手|偏右|偏左|偏下|抱箱|抬头)/.test(text);
}

function dedupeScriptAssetRenames(pairs: readonly ScriptAssetNameRename[]): ScriptAssetNameRename[] {
    const toByFrom = new Map<string, string | null>();
    for (const pair of pairs) {
        const from = scriptNameLockName(pair.from);
        // 目标名统一成 `本体（造型）`，避免 `女主 (便服)` 空格半角写法在替换时叠层。
        const rawTo = scriptNameLockName(pair.to) || String(pair.to || "").trim();
        const to = collapseRepeatedScriptAssetVariantSuffix(formatScriptAssetDisplayName(rawTo) || rawTo);
        if (!from || !to || from === to) continue;
        // 兜底：禁止把整段站位/摄影描述当成改名目标（近名错字链路曾把「面右」
        // 映射到「汪姐蹲在画面右侧三分之一处的门槛内侧」，全表替换后粘出重复字）。
        if (Array.from(to).length > 14 || /[。！？；;!?]/.test(to) || isStoryScriptStandingDescription(to)) continue;
        // 禁止「女主 → 女主（便服）（便服）」这种已经叠坏的目标。
        if (to.startsWith(from) && /（([^（）]{1,4})）（\1）/.test(to.slice(from.length))) continue;
        const existing = toByFrom.get(from);
        if (existing === undefined) {
            toByFrom.set(from, to);
            continue;
        }
        if (existing === null || existing === to) continue;
        const existingLen = Array.from(existing).length;
        const toLen = Array.from(to).length;
        if (toLen < existingLen) toByFrom.set(from, to);
        else if (toLen > existingLen) continue;
        else toByFrom.set(from, null);
    }
    return [...toByFrom.entries()]
        .filter((entry): entry is [string, string] => typeof entry[1] === "string" && Boolean(entry[1]))
        .map(([from, to]) => ({ from, to }))
        .sort((a, b) => Array.from(b.from).length - Array.from(a.from).length);
}

/**
 * 把 `女主（便服）（便服）（便服）` / `女主 (便服) (便服)` 收成 `女主（便服）`。
 * 铺链路叠层炸名后的自愈；幂等。
 *
 * 🔴 绝不能走 `scriptNameLockName`：它会把所有空白（含换行）压成空格，
 * 视频运动提示词八段标签块会被挤成一行（用户 2026-12-18）。
 * 长文案只压「连续相同短括号」；短资产名才做全角规范化。
 */
export function collapseRepeatedScriptAssetVariantSuffix(value: unknown): string {
    const raw = typeof value === "string" ? value : storyScriptCellText(value);
    if (!raw) return "";
    const multiline = /[\r\n]/.test(raw);
    let text = raw;
    // 仅在「名字紧贴括号」处收空格：`女主 (便服)` → `女主（便服）`；不动换行与列表缩进。
    // 用「非空白 + 空白 + 短括号」限定，避免把 `\n- **光影**` 这类行首空白吃掉。
    text = text.replace(/(\S)\s+[（(]([^（()）\n\r]{1,4})[）)]/g, "$1（$2）");
    // 连续相同短括号只留一个：`（便服）（便服）` → `（便服）`。
    let guard = 0;
    while (guard++ < 64) {
        const next = text.replace(/（([^（）\n\r]{1,4})）（\1）/g, "（$1）");
        if (next === text) break;
        text = next;
    }
    // 短资产名才走显示规范化；长文案 / 多行提示词原样返回（否则 format 会按「末尾括号」拆坏整段）。
    if (!multiline && Array.from(text.trim()).length <= 32) {
        return formatScriptAssetDisplayName(text.trim()) || text.trim();
    }
    return text;
}

/**
 * 参考图挂载结果 → 改名表：表内占位名 / lead·hero 兜底名换成图片资产名。
 * `via === "name"` 且表名已是正经资产名 → 不改（相近名命中时表名就是权威）。
 */
export function buildScriptAssetRenamesFromReferenceMatches(matches: readonly ScriptAssetReferenceMatch[]): ScriptAssetNameRename[] {
    const pairs: ScriptAssetNameRename[] = [];
    for (const match of matches) {
        const from = scriptNameLockName(match.title);
        const to = resolveMountedAssetDisplayName(match.reference.title, match.reference.prompt);
        if (!from || !to || from === to) continue;
        const via = match.via || "name";
        if (via === "name" && !isScriptAssetPlaceholderName(from)) continue;
        pairs.push({ from, to });
    }
    return dedupeScriptAssetRenames(pairs);
}

/**
 * 已有名字锁 + 图片节点标题 → 改名表（给「表早就挂上了、但还写着女主」的旧项目在铺链路时补一刀）。
 * 只动占位名，避免把用户手写的正经角色名改成图标题。
 */
export function buildScriptAssetRenamesFromNameLocks(
    locks: unknown,
    allNodes: ReadonlyArray<{ id: string; title?: string | null }>,
): ScriptAssetNameRename[] {
    const normalized = normalizeStoryScriptNameLockMap(locks);
    const nodeById = new Map(allNodes.map((node) => [node.id, node]));
    const pairs: ScriptAssetNameRename[] = [];
    for (const [name, ids] of Object.entries(normalized)) {
        if (!isScriptAssetPlaceholderName(name) || !ids?.length) continue;
        const node = nodeById.get(ids[0]);
        const to = resolveMountedAssetDisplayName(node?.title);
        if (!to || to === name) continue;
        pairs.push({ from: name, to });
    }
    return dedupeScriptAssetRenames(pairs);
}

const SCRIPT_ASSET_FEMALE_ALIASES = ["女主人公", "女主角", "女一号", "女主", "女一"] as const;
const SCRIPT_ASSET_MALE_ALIASES = ["男主人公", "男主角", "男一号", "男主", "男一"] as const;

/** 一格里第一个正经资产名（跳过女主/男主占位）。 */
function firstNonPlaceholderAssetName(cell: unknown, multi = true): string {
    const text = typeof cell === "string" ? cell.trim() : storyScriptCellText(cell);
    if (!text) return "";
    const parts = multi ? splitScriptAssetNames(text) : [text];
    for (const part of parts) {
        const name = scriptNameLockName(part);
        if (name && !isScriptAssetPlaceholderName(name)) return name;
    }
    return "";
}

/** 角色格里全部正经资产名（含 `陈烽（村装）` 这种造型全名）。 */
function collectCellAssetNames(cell: unknown): string[] {
    const text = typeof cell === "string" ? cell.trim() : storyScriptCellText(cell);
    if (!text) return [];
    const out: string[] = [];
    const seen = new Set<string>();
    for (const part of splitScriptAssetNames(text)) {
        const name = scriptNameLockName(part);
        if (!name || isScriptAssetPlaceholderName(name) || seen.has(name)) continue;
        seen.add(name);
        out.push(name);
    }
    return out;
}

/** 中文字符编辑距离（短名错字：陈峰 / 陈烽）。 */
function scriptAssetCharEditDistance(left: string, right: string): number {
    const a = Array.from(String(left || ""));
    const b = Array.from(String(right || ""));
    if (!a.length) return b.length;
    if (!b.length) return a.length;
    const rows = a.length + 1;
    const cols = b.length + 1;
    const dp: number[] = new Array(cols);
    for (let j = 0; j < cols; j += 1) dp[j] = j;
    for (let i = 1; i < rows; i += 1) {
        let prev = dp[0];
        dp[0] = i;
        for (let j = 1; j < cols; j += 1) {
            const cur = prev;
            prev = dp[j];
            dp[j] = a[i - 1] === b[j - 1] ? cur : 1 + Math.min(cur, dp[j], dp[j - 1]);
        }
    }
    return dp[cols - 1];
}

/** 资产名写进对白/音色/音效时用的规范写法（造型统一成全角括号）。 */
function displayCharacterAssetName(name: string): string {
    return formatScriptAssetDisplayName(name) || name;
}

/**
 * 文案里提到的名字 → **本镜资产列**里的权威资产名。
 *  - 已是资产全名 → 不改；
 *  - 裸本体且本镜只有一套造型（`陈烽` → `陈烽（村装）`）→ 升成全名；
 *  - 相似度 ≥ 门槛，或短名编辑距离 1（`陈峰` → `陈烽（村装）`）→ 改成最近资产名。
 */
export function resolveMentionToCharacterAssetName(mention: unknown, assets: readonly string[]): string | null {
    const name = scriptNameLockName(mention);
    if (!name || isScriptAssetPlaceholderName(name) || !assets.length) return null;
    if (assets.some((asset) => scriptNameLockName(asset) === name)) return null;

    const mentionBase = scriptNameLockName(splitScriptAssetVariant(name).base || name) || name;

    // 裸名升造型：本镜资产列里这个本体只对应一套带造型的资产。
    const sameBase = assets.filter((asset) => {
        const base = scriptNameLockName(splitScriptAssetVariant(asset).base || asset);
        return base === mentionBase || scriptNameLockName(asset) === mentionBase;
    });
    if (sameBase.length === 1 && scriptNameLockName(sameBase[0]) !== name) {
        return displayCharacterAssetName(sameBase[0]);
    }

    let best: string | null = null;
    let bestScore = 0;
    for (const asset of assets) {
        const score = storyScriptAssetNameSimilarity(name, asset);
        if (score > bestScore) {
            bestScore = score;
            best = asset;
        }
    }
    if (best && bestScore >= STORY_SCRIPT_ASSET_MATCH_THRESHOLD) {
        return displayCharacterAssetName(best);
    }

    // 短名错字：陈峰 / 陈烽 —— 标准相似度常 < 0.5，用编辑距离 1 兜住。
    // 🔴 2027-01-02：必须共享首字（中文人名错字几乎都是同姓不同名）。
    // 否则 2 字角色「丫头」会把正文里所有「镜头 / 闷头 / 里头 / 外头 / 抬头 / 低头」
    // 这类编辑距离 1 的普通词全改写成「丫头」（实测全表 139 处「35毫米丫头」）。
    const mentionLen = Array.from(mentionBase).length;
    if (mentionLen >= 2 && mentionLen <= 4) {
        const mentionFirst = Array.from(mentionBase)[0];
        const typoHits: string[] = [];
        for (const asset of assets) {
            const assetBase = scriptNameLockName(splitScriptAssetVariant(asset).base || asset);
            if (!assetBase || Array.from(assetBase).length !== mentionLen) continue;
            if (Array.from(assetBase)[0] !== mentionFirst) continue;
            if (scriptAssetCharEditDistance(mentionBase, assetBase) === 1) typoHits.push(asset);
        }
        if (typoHits.length) {
            const bases = new Set(typoHits.map((asset) => scriptNameLockName(splitScriptAssetVariant(asset).base || asset)));
            // 同一人多条（裸名 + 造型全名）→ 优先带造型的那条；两套造型并存则不猜。
            if (bases.size === 1) {
                const explicit = typoHits.filter((asset) => splitScriptAssetVariant(asset).explicit);
                if (explicit.length === 1) return displayCharacterAssetName(explicit[0]);
                if (explicit.length > 1) return null;
                return displayCharacterAssetName(typoHits[0]);
            }
            const unique = [...new Set(typoHits.map((asset) => displayCharacterAssetName(asset)))];
            if (unique.length === 1) return unique[0];
        }
    }
    return null;
}

/**
 * 本镜资产列（角色 / 场景 / 道具 / 站位…）里的权威资产名。
 * 用户 2026-12-18：每镜最前面的资产列已经是资产名，其它列跟它们对齐即可。
 */
export function collectRowAuthorityAssetNames(
    row: StoryScriptRow | null | undefined,
    preset?: StoryScriptPresetId | string | null,
    extras?: readonly StoryScriptExtraColumn[] | null,
): { all: string[]; characters: string[]; scenes: string[]; props: string[] } {
    const empty = { all: [] as string[], characters: [] as string[], scenes: [] as string[], props: [] as string[] };
    if (!row) return empty;
    const columns = getStoryScriptAssetColumns(preset, extras);
    const characters: string[] = [];
    const scenes: string[] = [];
    const props: string[] = [];
    const seen = new Set<string>();
    const push = (list: string[], name: string) => {
        if (seen.has(name)) return;
        seen.add(name);
        list.push(name);
    };
    for (const column of columns) {
        const role = scriptAssetColumnRole(column.key, extras);
        if (!role) continue;
        for (const name of collectCellAssetNames(row[column.key])) {
            if (role === "character") push(characters, name);
            else if (role === "scene") push(scenes, name);
            else if (role === "prop") push(props, name);
            else push(characters, name); // 站位等其它资产列也并进权威池，方便近名对齐
        }
    }
    // 预设没列出资产列时，至少认 classic 的角色/场景/道具键。
    if (!columns.length) {
        for (const name of collectCellAssetNames(row.character_1)) push(characters, name);
        for (const name of collectCellAssetNames(row.character_2)) push(characters, name);
        for (const name of collectCellAssetNames(row.scene)) push(scenes, name);
        for (const name of collectCellAssetNames(row.prop)) push(props, name);
    }
    return { all: [...characters, ...scenes, ...props], characters, scenes, props };
}

/**
 * 从文案里捞「可能是角色名」的片段：说话人 + 与角色列同长度的汉字窗（用于音效里的「陈峰脚步」）。
 */
function collectNearNameCandidatesFromText(text: unknown, assets: readonly string[]): string[] {
    const raw = storyScriptCellText(text);
    if (!raw || !assets.length) return [];
    const out: string[] = [];
    const seen = new Set<string>();
    const push = (value: string) => {
        const name = scriptNameLockName(value);
        if (!name || seen.has(name)) return;
        seen.add(name);
        out.push(name);
    };
    for (const speaker of parseScriptDialogueSpeakers(raw)) push(speaker);
    for (const speaker of parseScriptVoiceColumnSpeakers(raw)) push(speaker);

    const chars = Array.from(raw);
    for (const asset of assets) {
        const base = scriptNameLockName(splitScriptAssetVariant(asset).base || asset);
        const n = Array.from(base).length;
        if (n < 2 || n > 4) continue;
        if (raw.includes(base)) push(base);
        // 编辑距离 1 的滑窗捞近名错字同样要求共享首字（见 resolveMentionToCharacterAssetName）：
        // 否则 2 字角色「丫头」会把正文里所有「X头」窗口捞成候选，进而全表误改。
        const first = Array.from(base)[0];
        for (let index = 0; index <= chars.length - n; index += 1) {
            const slice = chars.slice(index, index + n).join("");
            if (!/^[\u4e00-\u9fff]+$/.test(slice)) continue;
            if (slice.charAt(0) !== first) continue;
            if (scriptAssetCharEditDistance(slice, base) <= 1) push(slice);
        }
    }
    return out;
}

/** 一组角色资产名 + 一组提及 → 改名表。 */
function buildNearNameRenames(mentions: readonly string[], assets: readonly string[]): ScriptAssetNameRename[] {
    if (!mentions.length || !assets.length) return [];
    const pairs: ScriptAssetNameRename[] = [];
    for (const mention of mentions) {
        const to = resolveMentionToCharacterAssetName(mention, assets);
        if (!to || to === mention) continue;
        pairs.push({ from: mention, to });
    }
    return dedupeScriptAssetRenames(pairs);
}

/** 角色格仍是「女主」时，用名字锁上的图片标题兜出资产名。 */
function resolveAssetNameFromPlaceholderLock(
    placeholder: string,
    locks: unknown,
    allNodes: ReadonlyArray<{ id: string; title?: string | null }> | null | undefined,
): string {
    if (!allNodes?.length) return "";
    const ids = scriptNameLockIds(locks, placeholder);
    if (!ids.length) return "";
    const nodeById = new Map(allNodes.map((node) => [node.id, node]));
    const to = resolveMountedAssetDisplayName(nodeById.get(ids[0])?.title);
    if (!to || isScriptAssetPlaceholderName(to)) return "";
    return to;
}

/** 角色列正文还是占位时，用该列逐格挂图的标题兜出资产名。 */
function resolveColumnAssetNameFromCellMounts(
    rows: readonly StoryScriptRow[],
    cells: unknown,
    columnKey: string,
    allNodes: ReadonlyArray<{ id: string; title?: string | null }> | null | undefined,
    extras?: readonly StoryScriptExtraColumn[] | null,
): string {
    if (!rows.length || !allNodes?.length) return "";
    const nodeById = new Map(allNodes.map((node) => [node.id, node]));
    for (let index = 0; index < rows.length; index += 1) {
        const shotNo = Number(rows[index]?.shot_no) || index + 1;
        const ids = scriptCellAssetIds(cells, shotNo, columnKey, extras);
        for (const id of ids) {
            const to = resolveMountedAssetDisplayName(nodeById.get(id)?.title);
            if (to && !isScriptAssetPlaceholderName(to)) return to;
        }
    }
    return "";
}

/**
 * 从名字锁里捞角色资产名（锁键已是「林晚」而角色列还写「女主」时用）。
 * 优先 `scriptAssetRoles === character`；没有角色分类时，排除明显场景/道具词，避免把客厅锁成女主。
 */
function collectCharacterAssetNamesFromLocks(
    locks: unknown,
    allNodes: ReadonlyArray<{ id: string; title?: string | null }> | null | undefined,
    roles?: Record<string, string | null | undefined> | null,
): string[] {
    const normalized = normalizeStoryScriptNameLockMap(locks);
    const nodeById = new Map((allNodes || []).map((node) => [node.id, node]));
    const out: string[] = [];
    const seen = new Set<string>();
    const sceneLike = /场景|客厅|卧室|街道|公路|田野|山谷|教室|办公室|厨房|卫生间|阳台|天台|走廊|公园|商店|餐厅|咖啡|酒吧|医院|车站|机场|海边|山顶|洞|屋|房|店|馆|路|桥/;
    const propLike = /道具|手机|枪|刀|书|包|车|伞|花|信|戒指|项链|眼镜/;
    for (const [rawName, ids] of Object.entries(normalized)) {
        if (!ids?.length || isScriptAssetPlaceholderName(rawName)) continue;
        const name = scriptNameLockName(rawName);
        if (!name || seen.has(name)) continue;
        const roleHit = ids.some((id) => resolveScriptAssetRole(roles?.[id]) === "character");
        const roleBlocked = ids.some((id) => {
            const role = resolveScriptAssetRole(roles?.[id]);
            return role === "scene" || role === "prop" || role === "blocking" || role === "audio";
        });
        if (roleBlocked && !roleHit) continue;
        if (!roleHit) {
            // 无角色分类：锁键/标题带女主男主倾向才收；或短名且不像场景道具。
            const title = String(nodeById.get(ids[0])?.title || "");
            const lead = inferScriptCharacterLeadKind(name) || inferScriptCharacterLeadKind(title);
            if (!lead) {
                if (sceneLike.test(name) || propLike.test(name)) continue;
                if (Array.from(splitScriptAssetVariant(name).base || name).length > 6) continue;
            }
        }
        // 锁键是占位时用图标题；正经资产名优先用锁键（与表内写法一致）。
        const fromTitle = resolveMountedAssetDisplayName(nodeById.get(ids[0])?.title);
        const picked =
            !isScriptAssetPlaceholderName(name)
                ? name
                : fromTitle && !isScriptAssetPlaceholderName(fromTitle)
                  ? fromTitle
                  : "";
        if (!picked || seen.has(picked)) continue;
        seen.add(picked);
        out.push(picked);
    }
    return out;
}

/** 女主/男主资产名：列 → 挂图 → 占位锁 → 角色锁（含无性别时两人按序兜底）。 */
function resolveFemaleMaleAssetNames(input: {
    rows?: readonly StoryScriptRow[] | null;
    locks?: unknown;
    allNodes?: ReadonlyArray<{ id: string; title?: string | null }> | null;
    roles?: Record<string, string | null | undefined> | null;
    cells?: unknown;
    extras?: readonly StoryScriptExtraColumn[] | null;
    row?: StoryScriptRow | null;
}): { femaleName: string; maleName: string } {
    const list = Array.isArray(input.rows) ? input.rows : [];
    const row = input.row;
    let femaleName = row
        ? firstNonPlaceholderAssetName(row.character_1) || ""
        : "";
    let maleName = row
        ? firstNonPlaceholderAssetName(row.character_2) || ""
        : "";
    if (!femaleName) {
        for (const item of list) {
            femaleName = firstNonPlaceholderAssetName(item.character_1);
            if (femaleName) break;
        }
    }
    if (!maleName) {
        for (const item of list) {
            maleName = firstNonPlaceholderAssetName(item.character_2);
            if (maleName) break;
        }
    }
    if (maleName && maleName === femaleName) maleName = "";

    const nodes = input.allNodes || [];
    if (!femaleName && list.length) {
        femaleName = resolveColumnAssetNameFromCellMounts(list, input.cells, "character_1", nodes, input.extras);
    }
    if (!maleName && list.length) {
        const fromCells = resolveColumnAssetNameFromCellMounts(list, input.cells, "character_2", nodes, input.extras);
        if (fromCells && fromCells !== femaleName) maleName = fromCells;
    }
    if (!femaleName) {
        for (const placeholder of SCRIPT_ASSET_FEMALE_ALIASES) {
            femaleName = resolveAssetNameFromPlaceholderLock(placeholder, input.locks, nodes);
            if (femaleName) break;
        }
    }
    if (!maleName) {
        for (const placeholder of SCRIPT_ASSET_MALE_ALIASES) {
            const name = resolveAssetNameFromPlaceholderLock(placeholder, input.locks, nodes);
            if (name && name !== femaleName) {
                maleName = name;
                break;
            }
        }
    }

    const lockChars = collectCharacterAssetNamesFromLocks(input.locks, nodes, input.roles);
    const nodeById = new Map(nodes.map((node) => [node.id, node]));
    const leadOf = (name: string) =>
        inferScriptCharacterLeadKind(name) ||
        inferScriptCharacterLeadKind(String(nodeById.get(scriptNameLockIds(input.locks, name)[0])?.title || ""));
    const females = lockChars.filter((name) => leadOf(name) === "female");
    const males = lockChars.filter((name) => leadOf(name) === "male");
    const unknown = lockChars.filter((name) => !leadOf(name));
    if (!femaleName && females.length === 1) femaleName = females[0];
    if (!maleName && males.length === 1) maleName = males[0];
    if (!femaleName && lockChars.length === 1) femaleName = lockChars[0];
    if (!maleName && lockChars.length === 1 && lockChars[0] !== femaleName) maleName = lockChars[0];
    if (!femaleName && !maleName && unknown.length === 2 && lockChars.length === 2) {
        femaleName = unknown[0];
        maleName = unknown[1];
    } else if (!femaleName && males.length === 1 && unknown.length === 1) {
        femaleName = unknown[0];
    } else if (!maleName && females.length === 1 && unknown.length === 1) {
        maleName = unknown[0];
    }
    // 仍缺一侧：两个角色锁里「另一个」顶上（短剧双人戏常见，锁键已是资产名却无性别标记）。
    if (femaleName && !maleName) {
        maleName = lockChars.find((name) => name !== femaleName) || "";
    } else if (maleName && !femaleName) {
        femaleName = lockChars.find((name) => name !== maleName) || "";
    }
    if (!femaleName && !maleName && lockChars.length >= 2) {
        femaleName = lockChars[0];
        maleName = lockChars[1];
    }
    if (maleName && maleName === femaleName) maleName = "";
    return { femaleName, maleName };
}

/**
 * 重生成后模型常把角色列打回「女主」：若上一版同镜已是正经资产名则保留。
 * 只动资产列，对白 / 音效等文案列仍交给后面的改名表。
 */
export function preserveStoryScriptAssetColumnNames(
    nextRows: readonly StoryScriptRow[] | null | undefined,
    previousRows: readonly StoryScriptRow[] | null | undefined,
    preset?: StoryScriptPresetId | string | null,
    extras?: readonly StoryScriptExtraColumn[] | null,
): StoryScriptRow[] {
    const next = Array.isArray(nextRows) ? nextRows : [];
    const previous = Array.isArray(previousRows) ? previousRows : [];
    if (!next.length || !previous.length) return next.map((row) => ({ ...row }));
    const assetKeys = new Set(getStoryScriptAssetColumns(preset, extras).map((column) => column.key));
    for (const key of ["character_1", "character_2", "scene", "prop", "blocking"] as const) assetKeys.add(key);
    return next.map((row, index) => {
        const shotNo = Number(row.shot_no) || index + 1;
        const prev =
            previous.find((item, position) => (Number(item.shot_no) || position + 1) === shotNo) || previous[index];
        if (!prev) return { ...row };
        let changed = false;
        const out: StoryScriptRow = { ...row };
        for (const key of assetKeys) {
            if (!(key in row) && !(key in prev)) continue;
            const newText = typeof row[key] === "string" ? String(row[key]).trim() : storyScriptCellText(row[key]);
            const oldText = typeof prev[key] === "string" ? String(prev[key]).trim() : storyScriptCellText(prev[key]);
            if (!oldText) continue;
            const oldReal = firstNonPlaceholderAssetName(prev[key]);
            if (!oldReal) continue;
            // 新格空 / 整格占位 → 用上一版资产名。
            if (!newText || isScriptAssetPlaceholderName(scriptNameLockName(newText))) {
                out[key] = prev[key];
                changed = true;
                continue;
            }
            // 新格仍夹杂女主男主（「女主、陈烽」）→ 把占位词换成旧资产名。
            if (SCRIPT_ASSET_PLACEHOLDER_NAMES.some((name) => newText.includes(name))) {
                const femaleTo = firstNonPlaceholderAssetName(prev.character_1);
                const maleTo = firstNonPlaceholderAssetName(prev.character_2);
                const pairs: ScriptAssetNameRename[] = [];
                if (femaleTo) for (const from of SCRIPT_ASSET_FEMALE_ALIASES) pairs.push({ from, to: femaleTo });
                if (maleTo) for (const from of SCRIPT_ASSET_MALE_ALIASES) pairs.push({ from, to: maleTo });
                if (!pairs.length) pairs.push({ from: scriptNameLockName(newText), to: oldReal });
                const replaced = replaceScriptAssetNamesInText(newText, pairs);
                if (replaced !== newText) {
                    out[key] = replaced;
                    changed = true;
                }
            }
        }
        return changed ? out : { ...row };
    });
}

/**
 * **单镜改名表（权威来源 = 本镜资产列）**。
 *
 * 用户 2026-12-18：每个镜头最前面的角色 / 道具 / 场景列已经是资产名，
 * 同一镜对白 / 音色 / 音效 / 站位描述等文案列跟这些名字对齐即可。
 *  - `character_1` → 女主系，`character_2` → 男主系；
 *  - 本镜唯一场景 / 道具 → 主场景 / 主道具；
 *  - 错字 / 裸名（`陈峰` / `陈烽`）→ 本镜角色列资产全名（`陈烽（村装）`）；
 *  - 角色格仍写女主但已挂图 → 用名字锁图片标题。
 */
export function buildRowLocalScriptAssetRenames(
    row: StoryScriptRow | null | undefined,
    preset?: StoryScriptPresetId | string | null,
    extras?: readonly StoryScriptExtraColumn[] | null,
    locks?: unknown,
    allNodes?: ReadonlyArray<{ id: string; title?: string | null }> | null,
    cells?: unknown,
    roles?: Record<string, string | null | undefined> | null,
    allRows?: readonly StoryScriptRow[] | null,
): ScriptAssetNameRename[] {
    if (!row) return [];
    const authority = collectRowAuthorityAssetNames(row, preset, extras);
    const resolved = resolveFemaleMaleAssetNames({
        row,
        rows: allRows?.length ? allRows : [row],
        locks,
        allNodes,
        roles,
        cells,
        extras,
    });
    let femaleName = firstNonPlaceholderAssetName(row.character_1) || authority.characters[0] || resolved.femaleName;
    let maleName = firstNonPlaceholderAssetName(row.character_2) || authority.characters[1] || resolved.maleName;
    if (maleName && maleName === femaleName) maleName = "";
    const pairs: ScriptAssetNameRename[] = [];
    if (femaleName) {
        for (const from of SCRIPT_ASSET_FEMALE_ALIASES) pairs.push({ from, to: femaleName });
    }
    if (maleName) {
        for (const from of SCRIPT_ASSET_MALE_ALIASES) pairs.push({ from, to: maleName });
    }
    if (authority.scenes.length === 1) pairs.push({ from: "主场景", to: authority.scenes[0] });
    if (authority.props.length === 1) {
        pairs.push({ from: "主道具", to: authority.props[0] });
        pairs.push({ from: "主要道具", to: authority.props[0] });
    }
    const assets = [
        ...authority.all,
        ...(femaleName ? [femaleName] : []),
        ...(maleName ? [maleName] : []),
    ].filter((name, index, list) => list.indexOf(name) === index);
    if (!assets.length) return dedupeScriptAssetRenames(pairs);

    const proseKeys = [
        "dialogue",
        "character_voice",
        "sound",
        "blocking_detail",
        "character_action",
        "visual_description",
        "key_visual",
        "emotion",
        "lighting_mood",
        "scene_tags",
        "style_prompt",
        "shot_prompt",
        "video_motion_prompt",
        "camera_movement",
        "character_description_1",
        "character_description_2",
        "scene_description",
        "prop_description",
        "transition",
    ] as const;
    const mentions: string[] = [];
    const seenMention = new Set<string>();
    const pushMention = (name: string) => {
        if (!name || seenMention.has(name)) return;
        seenMention.add(name);
        mentions.push(name);
    };
    for (const speaker of parseScriptDialogueSpeakers(row.dialogue)) pushMention(speaker);
    for (const speaker of parseScriptVoiceColumnSpeakers(row.character_voice)) pushMention(speaker);
    for (const key of proseKeys) {
        for (const name of collectNearNameCandidatesFromText(row[key], assets)) pushMention(name);
    }
    // 音效/对白里直接扫占位词（「女主轻喘」不一定被说话人解析捞到）。
    for (const key of proseKeys) {
        const blob = typeof row[key] === "string" ? String(row[key]) : storyScriptCellText(row[key]);
        if (!blob) continue;
        for (const placeholder of SCRIPT_ASSET_PLACEHOLDER_NAMES) {
            if (blob.includes(placeholder)) pushMention(placeholder);
        }
    }
    pairs.push(...buildNearNameRenames(mentions, assets));
    return dedupeScriptAssetRenames(pairs);
}

/**
 * 全表兜底：把各镜资产列并成池，扫对白/音色/音效近名
 *（单镜权威不够时用；优先仍以 `buildRowLocalScriptAssetRenames` 为准）。
 */
export function buildScriptAssetRenamesFromNearNames(
    rows: readonly StoryScriptRow[] | null | undefined,
    preset?: StoryScriptPresetId | string | null,
    extras?: readonly StoryScriptExtraColumn[] | null,
): ScriptAssetNameRename[] {
    const list = Array.isArray(rows) ? rows : [];
    if (!list.length) return [];
    const assets: string[] = [];
    const seenAsset = new Set<string>();
    for (const row of list) {
        // 这条链路只纠正「人名错字」（陈峰→陈烽），资产池应只取角色名：
        // 混进道具（「欠条」）会把对白里「没欠过一回现款」的「欠过」误改成「欠条」。
        for (const name of collectRowAuthorityAssetNames(row, preset, extras).characters) {
            if (seenAsset.has(name)) continue;
            seenAsset.add(name);
            // 站位列/构图描述句不是资产名，进池会让「面右」等片段靠相似度高命中整段站位。
            if (isStoryScriptStandingDescription(name)) continue;
            assets.push(name);
        }
    }
    if (!assets.length) return [];
    const mentions: string[] = [];
    const seenMention = new Set<string>();
    const pushMention = (name: string) => {
        if (!name || seenMention.has(name)) return;
        seenMention.add(name);
        mentions.push(name);
    };
    for (const row of list) {
        for (const speaker of parseScriptDialogueSpeakers(row.dialogue)) pushMention(speaker);
        for (const speaker of parseScriptVoiceColumnSpeakers(row.character_voice)) pushMention(speaker);
        // 🔴 2027-01-02：滑窗捞近名错字只限「人名语境」列（对白 / 音色 / 音效）。
        // 站位 / 动作 / 画面描述列里全是「身体朝右」「面朝左」「面右」这类构图方位短语，
        // 拿它们做编辑距离 1 模糊匹配会生成「身体朝右→身体朝左」「面左→面箱」等方向颠倒的误改。
        for (const key of ["dialogue", "character_voice", "sound"] as const) {
            for (const name of collectNearNameCandidatesFromText(row[key], assets)) pushMention(name);
        }
    }
    return buildNearNameRenames(mentions, assets);
}

/**
 * 角色列已是资产名、但对白 / 音色 / 音效仍写「女主」时：
 * 按表内残留占位名 → 角色/场景/道具列资产名补改名表。
 * 铁律：`character_1` 首位 → 女主，`character_2` 首位 → 男主（哪怕全表有 3+ 个角色名）。
 */
export function buildScriptAssetRenamesFromRowPlaceholders(
    rows: readonly StoryScriptRow[] | null | undefined,
    locks: unknown,
    allNodes: ReadonlyArray<{ id: string; title?: string | null }>,
    preset?: StoryScriptPresetId | string | null,
    extras?: readonly StoryScriptExtraColumn[] | null,
    cells?: unknown,
    roles?: Record<string, string | null | undefined> | null,
): ScriptAssetNameRename[] {
    const list = Array.isArray(rows) ? rows : [];
    if (!list.length) return [];
    // 整表扫：对白 / 角色音色 / 音效 / 站位 / 提示词里残留的女主男主都算。
    const blob = list
        .map((row) =>
            Object.entries(row)
                .filter(([key]) => key !== "shot_no" && key !== "duration")
                .map(([, value]) => (typeof value === "string" ? value : storyScriptCellText(value)))
                .filter(Boolean)
                .join("\n"),
        )
        .join("\n");
    const placeholdersInText = (SCRIPT_ASSET_PLACEHOLDER_NAMES as readonly string[]).filter((name) => blob.includes(name));
    if (!placeholdersInText.length) return [];

    const columns = getStoryScriptAssetColumns(preset, extras);
    const namesByRole = (role: ScriptAssetRole) => {
        const names: string[] = [];
        const seen = new Set<string>();
        for (const column of columns) {
            if (scriptAssetColumnRole(column.key, extras) !== role) continue;
            for (const row of list) {
                const cell = storyScriptCellText(row?.[column.key]);
                if (!cell) continue;
                const parts = isMultiNameAssetColumn(column.key, extras) ? splitScriptAssetNames(cell) : [cell];
                for (const part of parts) {
                    const name = scriptNameLockName(part);
                    if (!name || isScriptAssetPlaceholderName(name) || seen.has(name)) continue;
                    seen.add(name);
                    names.push(name);
                }
            }
        }
        return names;
    };
    const scenes = namesByRole("scene");
    const props = namesByRole("prop");
    const { femaleName, maleName } = resolveFemaleMaleAssetNames({
        rows: list,
        locks,
        allNodes,
        roles,
        cells,
        extras,
    });

    const pairs: ScriptAssetNameRename[] = [];
    const femaleAliases = new Set<string>(SCRIPT_ASSET_FEMALE_ALIASES);
    const maleAliases = new Set<string>(SCRIPT_ASSET_MALE_ALIASES);
    for (const placeholder of placeholdersInText) {
        if (femaleAliases.has(placeholder) && femaleName) pairs.push({ from: placeholder, to: femaleName });
        if (maleAliases.has(placeholder) && maleName) pairs.push({ from: placeholder, to: maleName });
        if (placeholder === "主场景" && scenes.length === 1) pairs.push({ from: placeholder, to: scenes[0] });
        if ((placeholder === "主道具" || placeholder === "主要道具") && props.length === 1) pairs.push({ from: placeholder, to: props[0] });
    }
    return dedupeScriptAssetRenames(pairs);
}

/** 挂载 / 铺链路共用：合并参考图命中、名字锁、表内残留占位、近名/错字四类改名。 */
export function buildScriptAssetRenamesForTable(input: {
    rows?: readonly StoryScriptRow[] | null;
    locks?: unknown;
    allNodes: ReadonlyArray<{ id: string; title?: string | null }>;
    matches?: readonly ScriptAssetReferenceMatch[];
    preset?: StoryScriptPresetId | string | null;
    extras?: readonly StoryScriptExtraColumn[] | null;
    cells?: unknown;
    roles?: Record<string, string | null | undefined> | null;
}): ScriptAssetNameRename[] {
    const pairs: ScriptAssetNameRename[] = [];
    if (input.matches?.length) pairs.push(...buildScriptAssetRenamesFromReferenceMatches(input.matches));
    pairs.push(...buildScriptAssetRenamesFromNameLocks(input.locks, input.allNodes));
    pairs.push(
        ...buildScriptAssetRenamesFromRowPlaceholders(
            input.rows,
            input.locks,
            input.allNodes,
            input.preset,
            input.extras,
            input.cells,
            input.roles,
        ),
    );
    // 角色列资产名 ← 对白/音色/音效里的近名错字（陈峰 → 陈烽（村装））。
    pairs.push(...buildScriptAssetRenamesFromNearNames(input.rows, input.preset, input.extras));
    return dedupeScriptAssetRenames(pairs);
}

/** 名字锁键改名：旧键解锁，id 并进新键。 */
export function renameStoryScriptNameLockKeys(map: unknown, renames: readonly ScriptAssetNameRename[]): StoryScriptNameLockMap {
    let locks = normalizeStoryScriptNameLockMap(map);
    const ordered = dedupeScriptAssetRenames(renames);
    for (const { from, to } of ordered) {
        const ids = scriptNameLockIds(locks, from);
        if (!ids.length) continue;
        locks = setStoryScriptNameLock(locks, from, []);
        locks = setStoryScriptNameLock(locks, to, [...scriptNameLockIds(locks, to), ...ids]);
    }
    return locks;
}

/**
 * 要跟着本镜资产列改名的**文案列**（用户 2026-12-18）。
 * 🔴 不含角色 / 场景 / 道具等资产列本身——那些是权威来源，不许改回去。
 */
const SCRIPT_ASSET_NAME_REWRITE_KEYS = [
    "dialogue",
    "character_voice",
    "sound",
    "blocking_detail",
    "character_action",
    "visual_description",
    "key_visual",
    "scene_description",
    "prop_description",
    "emotion",
    "lighting_mood",
    "scene_tags",
    "style_prompt",
    "shot_prompt",
    "video_motion_prompt",
    "camera_movement",
    "character_description_1",
    "character_description_2",
    "transition",
] as const;

/** 单段文案里按改名表替换占位名（长词优先，避免「女主」拆坏「女主角」）。 */
export function replaceScriptAssetNamesInText(text: string, renames: readonly ScriptAssetNameRename[]): string {
    const ordered = dedupeScriptAssetRenames(renames);
    const body = String(text || "");
    if (!body || !ordered.length) return body;
    const placeholdersLongest = [...SCRIPT_ASSET_PLACEHOLDER_NAMES].sort((a, b) => Array.from(b).length - Array.from(a).length);
    // 其它 from 也按长度挡一下，避免短名撕坏长名。
    const fromLongest = ordered.map((item) => item.from).sort((a, b) => Array.from(b).length - Array.from(a).length);
    let out = body;
    for (const { from, to } of ordered) {
        let next = "";
        let index = 0;
        while (index < out.length) {
            if (!out.startsWith(from, index)) {
                next += out.charAt(index);
                index += 1;
                continue;
            }
            const after = out.slice(index + from.length);
            // 正文已是完整目标名。
            if (out.startsWith(to, index)) {
                next += to;
                index += to.length;
                continue;
            }
            // 已经是目标全名（`陈烽` → `陈烽（村装）` 时正文已是 `陈烽（村装）`）→ 别叠成双括号。
            if (to.startsWith(from) && after.startsWith(to.slice(from.length))) {
                next += from;
                index += from.length;
                continue;
            }
            // 裸名后面已有括号：普通情况不动（`妈妈（小声）`）；占位名例外见下。
            const parenAfter = after.match(/^(?:\s*)([（(]([^（()）\n\r]{1,4})[）)])/);
            if (after.startsWith("（") || after.startsWith("(") || (/^\s/.test(after) && /^\s+[（(]/.test(after))) {
                // 🔴 `女主（便服）` + to=`苏晚晴（便服）`：必须整词换成资产全名，否则铺链路
                // 正文仍写占位+造型，锁表按资产名对不上 → 个别镜漏 @图片N。
                if (parenAfter && isScriptAssetPlaceholderName(from)) {
                    const cellVariant = parenAfter[2];
                    const toVariant = splitScriptAssetVariant(to);
                    if (toVariant.explicit && toVariant.variant === cellVariant) {
                        next += to;
                        index += from.length + parenAfter[0].length;
                        continue;
                    }
                    if (!toVariant.explicit) {
                        next += `${to}（${cellVariant}）`;
                        index += from.length + parenAfter[0].length;
                        continue;
                    }
                    // `女主（小声）` + to=`苏晚晴（便服）`：只换本体，留下情绪括号。
                    next += toVariant.base || to;
                    index += from.length;
                    continue;
                }
                next += from;
                index += from.length;
                continue;
            }
            const fromLen = Array.from(from).length;
            const blocked = placeholdersLongest.some(
                (placeholder) => Array.from(placeholder).length > fromLen && out.startsWith(placeholder, index),
            ) || fromLongest.some((other) => other !== from && Array.from(other).length > fromLen && out.startsWith(other, index));
            if (blocked) {
                next += out.charAt(index);
                index += 1;
                continue;
            }
            next += to;
            index += from.length;
        }
        out = next;
    }
    return out;
}

/**
 * 分镜表文案列按**本镜资产列**改成资产名。
 *
 * 权威 = 本镜角色 / 场景 / 道具列（已是资产名）；只改对白 / 音色 / 音效等文案列。
 * 资产列本身若仍写「女主」占位，允许改成资产名；已是正经资产名的不动。
 */
export function rewriteStoryScriptRowsAssetNames(
    rows: readonly StoryScriptRow[] | null | undefined,
    renames: readonly ScriptAssetNameRename[],
    preset?: StoryScriptPresetId | string | null,
    extras?: readonly StoryScriptExtraColumn[] | null,
    locks?: unknown,
    allNodes?: ReadonlyArray<{ id: string; title?: string | null }> | null,
    cells?: unknown,
    roles?: Record<string, string | null | undefined> | null,
): StoryScriptRow[] {
    const source = Array.isArray(rows) ? rows : [];
    const global = dedupeScriptAssetRenames(renames);
    if (!source.length) return [];
    const authorityKeys = new Set(getStoryScriptAssetColumns(preset, extras).map((column) => column.key));
    // classic 兜底：即便预设列清单空，也别改角色/场景/道具权威列（除非格内仍是占位）。
    for (const key of ["character_1", "character_2", "scene", "prop", "blocking"] as const) authorityKeys.add(key);
    return source.map((row) => {
        // 本镜资产列优先；全局表只作补充（短资产名优先的 dedupe 会收冲突）。
        const ordered = dedupeScriptAssetRenames([
            ...buildRowLocalScriptAssetRenames(row, preset, extras, locks, allNodes, cells, roles, source),
            ...global,
        ]);
        const next: StoryScriptRow = { ...row, shot_no: row.shot_no, duration: row.duration };
        let changed = false;
        // 无改名表时仍要跑视频列 reflow / 叠层括号自愈（历史压扁不能因为「没什么可改名」就跳过）。
        const keys = new Set<string>(
            ordered.length
                ? [...SCRIPT_ASSET_NAME_REWRITE_KEYS, ...Object.keys(row)]
                : ["video_motion_prompt", "shot_prompt", "character_1", "character_2", "scene", "prop", "blocking"],
        );
        for (const key of keys) {
            if (key === "shot_no" || key === "duration") continue;
            if (!(key in row)) continue;
            const value = row[key];
            // 字符串原样改（保留「无」）；非 string 走 cellText，避免音效/对白落盘形态漏改。
            const original = typeof value === "string" ? value : storyScriptCellText(value);
            if (!original) continue;
            const isAuthority = authorityKeys.has(key) || Boolean(scriptAssetColumnRole(key, extras));
            if (isAuthority) {
                // 权威列：只改「整段/分段仍是纯占位」的格子。
                // 🔴 不能用 includes(女主)——`女主（便服）` 也会命中，叠层改写会炸成无数（便服）。
                const parts = splitScriptAssetNames(original);
                const hasPurePlaceholder = parts.some((part) => isScriptAssetPlaceholderName(scriptNameLockName(part)));
                if (!hasPurePlaceholder || !ordered.length) {
                    const collapsed = collapseRepeatedScriptAssetVariantSuffix(original);
                    if (collapsed !== original) {
                        next[key] = collapsed;
                        changed = true;
                    }
                    continue;
                }
            }
            // 文案列：先改名；叠层括号只在确实出现时再压，避免无谓地碰八段换行结构。
            let text = ordered.length ? replaceScriptAssetNamesInText(original, ordered) : original;
            if (/（([^（）\n\r]{1,4})）（\1）/.test(text) || /\S\s+[（(][^（()）\n\r]{1,4}[）)]/.test(text)) {
                text = collapseRepeatedScriptAssetVariantSuffix(text);
            }
            // 视频运动提示词若已被压成一行（历史 bug），按第四套八段标签补回换行。
            if (key === "video_motion_prompt" || key === "shot_prompt") {
                text = reflowLongVideoScript(text, "director");
            }
            if (text !== original) {
                next[key] = text;
                changed = true;
            }
        }
        return changed ? next : { ...row };
    });
}

/** 同时改 rows + 名字锁；`changed=false` 时 rows/locks 仍是安全副本 / 归一化结果。 */
export function applyScriptAssetNameRenames(input: {
    rows?: readonly StoryScriptRow[] | null;
    locks?: unknown;
    renames?: readonly ScriptAssetNameRename[] | null;
    preset?: StoryScriptPresetId | string | null;
    extras?: readonly StoryScriptExtraColumn[] | null;
    allNodes?: ReadonlyArray<{ id: string; title?: string | null }> | null;
    cells?: unknown;
    roles?: Record<string, string | null | undefined> | null;
}): { rows: StoryScriptRow[]; locks: StoryScriptNameLockMap; changed: boolean } {
    const renames = dedupeScriptAssetRenames(input.renames || []);
    const locksIn = normalizeStoryScriptNameLockMap(input.locks);
    // 即便全局改名表为空，也要跑一遍：每镜资产列 → 对白/音色/音效 的行内对齐。
    const rows = rewriteStoryScriptRowsAssetNames(
        input.rows,
        renames,
        input.preset,
        input.extras,
        locksIn,
        input.allNodes,
        input.cells,
        input.roles,
    );
    const locks = renames.length ? renameStoryScriptNameLockKeys(locksIn, renames) : locksIn;
    const rowsChanged = JSON.stringify(input.rows || []) !== JSON.stringify(rows);
    const locksChanged = JSON.stringify(locksIn) !== JSON.stringify(locks);
    return { rows, locks, changed: rowsChanged || locksChanged };
}

/**
 * 出表 / 单镜重写 / 表内自愈共用：保留上一版资产列名 → 按锁/挂图/本镜列改写对白音效。
 */
export function finalizeStoryScriptAssetNameAlignment(input: {
    rows?: readonly StoryScriptRow[] | null;
    previousRows?: readonly StoryScriptRow[] | null;
    locks?: unknown;
    allNodes: ReadonlyArray<{ id: string; title?: string | null }>;
    preset?: StoryScriptPresetId | string | null;
    extras?: readonly StoryScriptExtraColumn[] | null;
    cells?: unknown;
    roles?: Record<string, string | null | undefined> | null;
}): { rows: StoryScriptRow[]; locks: StoryScriptNameLockMap; changed: boolean } {
    const preserved = preserveStoryScriptAssetColumnNames(
        input.rows,
        input.previousRows,
        input.preset,
        input.extras,
    );
    const renames = buildScriptAssetRenamesForTable({
        rows: preserved,
        locks: input.locks,
        allNodes: input.allNodes,
        preset: input.preset,
        extras: input.extras,
        cells: input.cells,
        roles: input.roles,
    });
    return applyScriptAssetNameRenames({
        rows: preserved,
        locks: input.locks,
        renames,
        preset: input.preset,
        extras: input.extras,
        allNodes: input.allNodes,
        cells: input.cells,
        roles: input.roles,
    });
}

// ── 排布：脚本节点**左侧**的「资产图阵」─────────────────────────────────────────────

/**
 * 资产图**右边缘** ↔ 脚本节点**左边缘**的水平间距（用户 2026-11-08 改口径）。
 *
 * 旧口径是 300px。问题在于资产图本身很小：`nodeSizeFromRatio("9:16", 340, 240)` 出来的竖版角色图只有
 * **135×240**，300px 的空档比节点还宽一倍多 —— 画面上就是「图飘在左边一条街以外」。
 * 现在收成 48，与单张「添加资产」（`attachScriptAssets` 里那颗 48）同源：贴边、只留一口气。
 */
export const SCRIPT_ASSET_COLUMN_GAP_X = 48;
/** 资产阵里两张图之间的最小间距（同列上下 / 相邻两列左右）。 */
export const SCRIPT_ASSET_COLUMN_MIN_GAP = 24;
/** 行间距自适应时允许的最大间距 —— 再大就散成两截，看着像没排。 */
export const SCRIPT_ASSET_COLUMN_MAX_GAP = 240;
/** 整块被别的节点占住时，往左让开后再留的间距。 */
export const SCRIPT_ASSET_COLUMN_SHIFT_GAP = 48;
/**
 * 资产阵最多排几列（用户 2026-11-08：「紧挨着脚本左侧、不要往下方拖」）。
 *
 * 排法：**竖向先塞满脚本窗口高度，塞不下就往左开新列**，列数封顶 3。
 * 于是三五张资产全部落在脚本窗口左边那一片里，不会有节点被甩到下方几百像素外；
 * 批次再大也只是往下多排一行，不会把画布横向拉到天边。
 */
export const SCRIPT_ASSET_GRID_MAX_COLUMNS = 3;
/**
 * 一键生图不再按「一批 N 张、等这批出完再发下一批」。
 * 每张图的启动时刻隔 4 秒：第 1 张立刻发，第 2 张 4 秒后发，此时第 1 张仍在生成。
 *
 * `SCRIPT_ASSET_LAUNCH_BATCH` 留作兼容旧注释；真正的启动节奏看 `launchScriptAssetJobs`。
 */
export const SCRIPT_ASSET_LAUNCH_BATCH = 1;
export const SCRIPT_ASSET_LAUNCH_GAP_MS = 4_000;

let lastScriptAssetLaunchAt = 0;

/** 一键生图的全局槽位：多集同时跑时也共用，保证任意两张图的启动至少隔 4 秒。 */
export async function waitScriptAssetLaunchSlot(intervalMs: number = SCRIPT_ASSET_LAUNCH_GAP_MS): Promise<void> {
    const gap = Math.max(0, Math.round(Number(intervalMs) || 0));
    if (lastScriptAssetLaunchAt > 0 && gap > 0) {
        const wait = lastScriptAssetLaunchAt + gap - Date.now();
        if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
    }
    lastScriptAssetLaunchAt = Date.now();
}

/** 探针用：恢复成「还没发过第一张」。 */
export function resetScriptAssetLaunchSlot() {
    lastScriptAssetLaunchAt = 0;
}

/**
 * 按 4 秒间隔逐张启动。间隔只约束「点生成」的时刻，不等上一张出图。
 * `waitForCompletion` 为 true 时，全部启动后再等它们各自落定。
 */
export async function launchScriptAssetJobs<T>(
    items: readonly T[],
    launch: (item: T, index: number) => Promise<unknown> | unknown,
    options?: { shouldStop?: () => boolean; waitForCompletion?: boolean },
): Promise<"done" | "paused"> {
    const runs: Promise<unknown>[] = [];
    for (let index = 0; index < items.length; index += 1) {
        if (options?.shouldStop?.()) {
            if (options.waitForCompletion !== false) await Promise.all(runs);
            return "paused";
        }
        await waitScriptAssetLaunchSlot();
        runs.push(Promise.resolve(launch(items[index], index)).catch(() => undefined));
    }
    if (options?.waitForCompletion !== false) await Promise.all(runs);
    return "done";
}

export type ScriptAssetRect = { x: number; y: number; width: number; height: number };

export type ScriptAssetLaneSource = { id: string; position: { x: number; y: number }; width: number; height: number };

/** 两张矩形是否真的重叠（留 1px 容差，避免「刚好贴边」被判成打架）。 */
function rectsOverlap(a: ScriptAssetRect, b: ScriptAssetRect) {
    return a.x < b.x + b.width - 1 && b.x < a.x + a.width - 1 && a.y < b.y + b.height - 1 && b.y < a.y + a.height - 1;
}

/** 除脚本节点本身之外，所有节点在画布上的占位（资产阵排布的 `occupied`）。 */
export function collectScriptAssetOccupied(nodes: readonly CanvasNodeData[], sourceId: string): ScriptAssetRect[] {
    return nodes.filter((node) => node.id !== sourceId && node.width > 0 && node.height > 0).map((node) => ({ x: node.position.x, y: node.position.y, width: node.width, height: node.height }));
}

export type ScriptAssetGridSlot = { x: number; y: number; width: number; height: number };

export type ScriptAssetGridLayout = {
    /** 与入参 `sizes` **一一对应**（同下标 = 同一张图），顺序 = 资产顺序。 */
    slots: ScriptAssetGridSlot[];
    columns: number;
    rows: number;
    cellWidth: number;
    cellHeight: number;
    gapX: number;
    gapY: number;
    /** 整块的外接矩形（让位判断、探针都看它）。 */
    block: ScriptAssetRect;
};

/**
 * 脚本节点**左侧**的资产图阵：贴边、竖向排、塞不下往左开新列。
 *
 * 用户 2026-11-08 报障两条，这里的每一行都是为它们服务的：
 *  ① 「离得太远」→ 右边缘距脚本左边缘只有 `gapX`（48），不是旧的 300；
 *  ② 「有节点被创建到下方」→ 旧实现从脚本**顶边**开始一直往下摞，一列十几张就拖出一条几百像素的长尾。
 *     现在先按脚本窗口高度算「一列能站几行」（`fitRows`），站不下的往**左**开新列（封顶
 *     `SCRIPT_ASSET_GRID_MAX_COLUMNS`），整块再以脚本窗口**垂直中线**为中心摆好 ——
 *     于是所有资产都落在脚本左边那一片，而不是甩到它下面去。
 *
 * 排布方向：第 0 列在最**右**（贴着脚本），往下走完再往左一列。资产顺序是「角色 → 场景 → 道具」，
 * 把第一张放最近，用户一眼就能对上「这张是主角」。
 *
 * 让位：整块（含间距）与已有节点重叠时**整块往左挪** `gapX`（不是逐格往下推）。
 * 逐格往下推是旧实现「第二次生成又往下一截」的根源 —— 块级让位才能保证「再来一批 = 旁边再来一片」。
 * ⚠️ 这里**不再排除**本节点自己的资产图（`scriptAssetLane === 本节点 id`）：新的一批就该让到左边去，
 * 与上一批并列，而不是把上一批当空气、直接盖上去。
 */
export function planScriptAssetGrid(input: {
    source: ScriptAssetLaneSource;
    sizes: ReadonlyArray<{ width: number; height: number }>;
    occupied?: readonly ScriptAssetRect[];
    options?: { maxColumns?: number; gapX?: number; gapY?: number };
}): ScriptAssetGridLayout {
    const sizes = input.sizes;
    const gapX = Math.max(0, input.options?.gapX ?? SCRIPT_ASSET_COLUMN_GAP_X);
    const minGapY = Math.max(0, input.options?.gapY ?? SCRIPT_ASSET_COLUMN_MIN_GAP);
    const occupied = input.occupied || [];
    const originX = input.source.position.x;
    const originY = input.source.position.y;
    const span = Math.max(0, Number(input.source.height) || 0);
    if (!sizes.length) {
        return { slots: [], columns: 0, rows: 0, cellWidth: 0, cellHeight: 0, gapX, gapY: minGapY, block: { x: originX, y: originY, width: 0, height: 0 } };
    }
    const cellWidth = Math.max(1, ...sizes.map((size) => Math.max(1, Number(size.width) || 1)));
    const cellHeight = Math.max(1, ...sizes.map((size) => Math.max(1, Number(size.height) || 1)));
    const maxColumns = Math.min(sizes.length, Math.max(1, Math.round(input.options?.maxColumns ?? SCRIPT_ASSET_GRID_MAX_COLUMNS)));
    // 一列能站几行：脚本窗口越高站得越多（不知道高度时按 1 行算 → 一行一张，横向摊开）。
    const fitRows = span > 0 ? Math.max(1, Math.floor((span + minGapY) / (cellHeight + minGapY))) : 1;
    // 先按「塞满脚本高度」定列数，再被 `maxColumns` 封顶；封顶后只能往下多排几行。
    const columns = Math.min(maxColumns, Math.max(1, Math.ceil(sizes.length / fitRows)));
    const rows = Math.ceil(sizes.length / columns);
    // 行间距：整块比脚本窗口矮时按比例摊开（夹在 [MIN, MAX]）；塞不下就退回最小间距。
    const gapY = rows > 1 && span > 0 ? Math.min(SCRIPT_ASSET_COLUMN_MAX_GAP, Math.max(minGapY, Math.round((span - rows * cellHeight) / (rows - 1)))) : minGapY;
    // 每列按自己最宽的那张算宽（混合画幅时，135 宽的竖版图不该被 340 的横版撑出一大片空白）。
    const columnWidths = Array.from({ length: columns }, (_, column) => {
        const slice = sizes.slice(column * rows, (column + 1) * rows);
        return Math.max(1, ...slice.map((size) => Math.max(1, Number(size.width) || 1)));
    });
    const blockWidth = columnWidths.reduce((sum, width) => sum + width, 0) + (columns - 1) * gapX;
    const blockHeight = rows * cellHeight + (rows - 1) * gapY;
    // 竖向以脚本窗口中线为中心（块比窗口高时上下对称溢出，不会全甩到下方）。
    const top = span > 0 ? originY + (span - blockHeight) / 2 : originY;
    let right = originX - gapX;
    let block: ScriptAssetRect = { x: right - blockWidth, y: top, width: blockWidth, height: blockHeight };
    for (let guard = 0; guard < 32; guard += 1) {
        const hits = occupied.filter((other) => rectsOverlap(other, block));
        if (!hits.length) break;
        right = Math.min(...hits.map((other) => other.x)) - SCRIPT_ASSET_COLUMN_SHIFT_GAP;
        block = { ...block, x: right - blockWidth };
    }
    const slots: ScriptAssetGridSlot[] = [];
    let columnRight = right;
    for (let column = 0; column < columns; column += 1) {
        const columnWidth = columnWidths[column];
        const columnLeft = columnRight - columnWidth;
        sizes.slice(column * rows, (column + 1) * rows).forEach((size, rowIndex) => {
            const width = Math.max(1, Number(size.width) || 1);
            const height = Math.max(1, Number(size.height) || 1);
            slots.push({
                x: columnLeft + (columnWidth - width) / 2,
                y: top + rowIndex * (cellHeight + gapY) + (cellHeight - height) / 2,
                width,
                height,
            });
        });
        columnRight = columnLeft - gapX;
    }
    return { slots, columns, rows, cellWidth, cellHeight, gapX, gapY, block };
}

/**
 * 老版「右侧车道」的右边界 —— **只为已铺好的老画布保留**。
 *
 * 2026-11-07 起资产图改摆**左侧竖列**，新生成的节点不会出现在右边；但存量画布上还躺着
 * 按老规则排在右边的资产图，一键铺链路仍要让开它们，否则分镜链会正好盖在图上。
 * 没有右侧资产图时返回 `null`，调用方据此保持原来的三列起点（与改造前逐像素一致）。
 */
export function scriptAssetLaneRight(nodes: readonly CanvasNodeData[], scriptNodeId: string) {
    const lane = nodes.filter((node) => node.metadata?.scriptAssetLane === scriptNodeId);
    if (!lane.length) return null;
    return Math.max(...lane.map((node) => node.position.x + node.width));
}
