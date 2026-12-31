/**
 * 模型族归并 —— 「先选模型，再选渠道」两级选择器的数据层（2026-12-07）。
 *
 * 背景：模型选择器一直是把 `channels[].models[]` 摊平成一维 `channelId::modelName` 列表，
 * 同一个模型挂在 3 条渠道上就变成 3 行，用户看不出「这是同一个模型、只是线路不同」。
 *
 * 这里只做纯数据：把渠道表按「模型族」分组，每个族内保留全部可用线路 + 各自价格。
 * **不碰 UI、不碰 store 的运行时**（只 import 类型），所以探针可以直接喂假渠道跑。
 *
 * 🔴 归并键的设计原则：**默认宁可少合，不可错合**。
 * 只吃掉「大小写 + 分隔符」这种纯书写差异（`wan-3.0-月牙` = `Wan 3.0 月牙`），
 * 默认**绝不**做相似度匹配 —— 那会把 `seedance-2.0` 和 `seedance-2.5` 合成一族，
 * 用户选错模型还看不出来（价格差一位、时长差十秒）。
 *
 * 🔴 但「同一个模型被各家起成不同后缀」这种情况（2026-12-07 用户反馈「分类太散」）必须收敛：
 * `minimax_h3_adl_int8` / `minimax_h3_zm_u30` / `minimax_h3_zm_nono` / `minimax-h3-comfyi-turb`
 * 在用户眼里就是**同一个 minimax h3**，拆成 5 行纯属噪音。
 * 这类收敛只走 `MODEL_FAMILY_ALIAS_RULES` 里**显式写死的 token 规则**：
 * 按分隔符切词后**整 token 命中**才算，不做相似度、不做子串包含
 * （子串包含会把 `h3` 吃掉 `h300` 之类，整 token 才安全）。
 *
 * 🔴 真正遇到别名（某渠道叫 `wan_3.0_v2`）且 token 规则不合适时，仍用 `ChannelModel.family`
 * 手工覆盖 —— 但注意 2026-12-07 第三次修正后**规则优先级高于手工值**（见 `groupModelFamilies`）：
 * 名字命中规则一定进规则族，手工值只在「名字和手工值都不命中规则」时才当隔离键。
 */
import type { ChannelModel, ChannelModelPrice, ModelCapability, ModelChannel } from "@/stores/use-config-store";

export type ModelFamilyRoute = {
    /** 仍然是对外的 `channelId::modelName`，选中后原样写回节点 metadata。 */
    value: string;
    channelId: string;
    channelName: string;
    modelName: string;
    /** 线路自己的显示名（`canvasName` 优先）。 */
    label: string;
    price?: ChannelModelPrice;
};

export type ModelFamily = {
    /** 族唯一键：`capability::familyKey`（同名模型在「图像」和「文本」下必须是两族）。 */
    key: string;
    /** 族内归一化键（不含 capability），手工 `family` / 规则 / 归一化模型名得来。 */
    familyKey: string;
    /** 左栏展示名：命中规则时用规则名，否则优先族内 `canvasName`，再退出现最多的原名。 */
    label: string;
    capability: ModelCapability;
    /** 至少一条；已按「渠道启用 + 模型启用」过滤。 */
    routes: ModelFamilyRoute[];
};

/**
 * 模型名归一化键。
 *
 * 只抹掉书写差异：大小写、空格、连字符、下划线、点、常见括号。
 * 版本号（`3.0` vs `3`）**保留**——它们是不同模型。
 *
 * 有手工 `family` 时优先用它（同样归一化，避免同族两个渠道因为大小写不一致又拆开）。
 */
export function modelFamilyKey(name: string, family?: string): string {
    const raw = String(family || "").trim() || String(name || "").trim();
    return raw
        .toLowerCase()
        // 全角括号与中文书名号也当分隔符；不删汉字本身（`月牙` 是模型名的一部分）。
        .replace(/[\s\-_.·•・（）()［］\[\]「」『』【】<>/\\|,:，:：]+/g, "");
}

// ---------------------------------------------------------------------------
// 「笼统归并」规则表
// ---------------------------------------------------------------------------

export type ModelFamilyAliasRule = {
    /** 命中的 token（按分隔符切词后**整词**比对，大小写不敏感）。 */
    tokens?: string[];
    /**
     * 命中任意一条正则（对**原始小写模型名**匹配）。
     *
     * 🔴 规则表里的正则一律**不要带 `g`**（`test()` 会带 `lastIndex` 状态，第二次就不命中了）。
     * 版本号这类「`2.5` 连写、切词切不出来」的情况只能靠正则，token 匹配无解
     * （`seedance2.5` 切词得到的是 `seedance` / `2` / `5`）。
     */
    patterns?: RegExp[];
    /**
     * 必须**全部**命中的正则（AND 语义），用作「额外闸门」。
     *
     * 🔴 2026-12-08 用户口径：「只要是模型名带 2.5 和 flash 的，这两个同时存在的就放在
     * `seedance2.5-flash`」。`patterns` 是 OR，写不出「同时存在」，所以另开一个字段：
     * 这里每条都必须命中，命中之后才继续看 `patterns` / `tokens`（那两个仍是 OR）。
     * 典型用法：`allPatterns: [VERSION_25, /flash/]` —— 只有两样都在才算这族。
     */
    allPatterns?: RegExp[];
    /**
     * 只在这些能力下生效；不写 = 全部能力。
     *
     * 🔴 必须按能力分开：`2.5` 在视频下指 seedance 2.5，在生图下可能是 seedream 的版本；
     * `muse` 视频与生图两边都有但语义不同。不分能力会把生图模型并进视频族。
     */
    capabilities?: ModelCapability[];
    /** 命中的模型都归到这一族（归一化键）。 */
    familyKey: string;
    /** 左栏展示名（规则族不再用各渠道的 canvasName，否则同一族会显示成某个渠道的怪名字）。 */
    label: string;
};

/**
 * 版本号子串：「前面不是数字/点、后面不是数字」才算。
 *
 * 🔴 2026-12-07 第二次放宽（用户：「只要名字里带 2.5 就归 seedance 2.5」）：
 * 2 与 5 之间的分隔符允许 `.` / `-` / `_` 三种（以前只认 `.`），
 * 否则 `seedance-2-5` / `seedance_2_5` 这些写法掉不进规则族。
 *
 * 🔴 但**不允许完全没有分隔符**（`seedance25` / `u30` / `v20` 一律不认）：
 * 试过放开成可选，结果 `minimax_h3_zm_u30` 里的 `u30` 被当成 `3.0` 抢进 wan 3.0 族，
 * 用户的「u30-专用」手工分族也被它顶掉。真实模型名都写 `2.5`，没必要为连写冒这个险。
 * 前面仍然排除数字**和点**：`foo-1.2.5` 三段版本里的 `2.5` 不算。
 */
const VERSION_25 = /(?:^|[^0-9.])2[.\-_]5(?![0-9])/;
const VERSION_30 = /(?:^|[^0-9.])3[.\-_]0(?![0-9])/;
const VERSION_20 = /(?:^|[^0-9.])2[.\-_]0(?![0-9])/;

/**
 * 笼统归并规则表（用户 2026-12-07 口径）。
 *
 * 顺序 = 优先级：**先命中先返回**，所以更具体的规则要排在前面
 * （`火山-超分-720p` 必须先被「超分」认走，别掉进版本号规则）。
 *
 * | 带什么 | 归到 |
 * | --- | --- |
 * | 视频 `2.5` **且** `flash` | seedance2.5-flash |
 * | 视频 `2.5` | seedance 2.5 |
 * | 视频 `happywan` / `wan3.0` / `3.0` | wan 3.0 |
 * | 视频 `2.0` | seedance 2.0 fast |
 * | 视频 `超分` | 超分 |
 * | 视频 `muse` | muse |
 * | 文本名含 `6.3` | gpt-6.3-astra |
 * | 文本名含 `gem` | gemini |
 * | 文本名含 `deepseek` | deepseek |
 * | 生图 `gpt` | gpt |
 * | 生图 `gemini` | gemini |
 * | 生图 `muse` | muse |
 * | 生图 `mj` | midjourney |
 * | 生图 `seedream` | seedream |
 *
 * 加新规则时务必确认这个 token 在「本仓所有渠道的模型名」里只对应一个模型 ——
 * `h3` 用整 token 就是为了不吞 `h300` / `h3d`。
 */
export const MODEL_FAMILY_ALIAS_RULES: ModelFamilyAliasRule[] = [
    // 星桥 WF 的公开目录标注为 Flash，但按次线路的模型 ID 省略了 flash。
    { capabilities: ["video"], patterns: [/^seedance2\.6-wf-720p$/], familyKey: "seedance26flash", label: "seedance2.6-flash" },
    { capabilities: ["video"], allPatterns: [/(?:^|[^0-9.])2[.\-_]6(?![0-9])/, /flash/], familyKey: "seedance26flash", label: "seedance2.6-flash" },
    // 同时识别 kling4.5 和历史拼写 keling4.5（含 kling-4.5）。
    { capabilities: ["video"], patterns: [/ke?ling[-_\s]*4[.\-_]5(?![0-9])/], familyKey: "kling", label: "kling" },
    { tokens: ["h3"], familyKey: "minimaxh3", label: "minimax h3" },

    // ---------------------------------- 视频 ----------------------------------
    // 🔴 超分两种写法都要认：中文「火山-超分-720p」、英文「video-upscale」。
    // 只写「超分」时 `video-upscale`（hfsyapi 那个）会单独成一族，用户看着就是「超分没归组」。
    // 不加 capabilities 限制：超分是跨能力的（视频超分、图片放大都可能挂），
    // 加了反而在某个能力下不生效 —— 用户口径是「带超分的都是超分」。
    { patterns: [/超分/, /upscal/i], familyKey: "upscale", label: "超分" },
    /**
     * 视频 `2.5` **且** `flash`（2026-12-08 用户要求单开一族）。
     *
     * 🔴 必须排在通用 `VERSION_25` 之前：`patterns` 是 OR、先命中先返回，
     * 通用 2.5 规则会把 `Seedance2.5-flash-雪花` / `sd-2.5-flash-720-fixed` 直接截走，
     * 新族永远进不去。命中条件用 `allPatterns`（AND），只有两样同时出现才归这族。
     */
    { capabilities: ["video"], allPatterns: [VERSION_25, /flash/], familyKey: "seedance25flash", label: "seedance2.5-flash" },
    { capabilities: ["video"], patterns: [VERSION_25], familyKey: "seedance25", label: "seedance 2.5" },
    /**
     * 视频 wan 3.0 族（2026-12-14 用户：名字带 `happywan` 或 `wan3.0` 都进这组）。
     *
     * 🔴 `happywan`（HappyWan Prime / th / hh / gz…）名字里**没有** `3.0`，靠 VERSION_30 吃不到，
     * 必须单独认；`wan3.0` / `wan-3.0` / `wan_3_0` 显式写上，避免只剩裸 `3.0` 时漏掉连写。
     * VERSION_30 仍保留：中文展示名「1毛3一秒720的wan3.0」等靠它进组。
     */
    {
        capabilities: ["video"],
        patterns: [/happywan/, /wan[\s._-]*3[.\-_]?0(?![0-9])/, VERSION_30],
        familyKey: "wan30",
        label: "wan 3.0",
    },
    { capabilities: ["video"], patterns: [VERSION_20], familyKey: "seedance20fast", label: "seedance 2.0 fast" },
    { capabilities: ["video"], patterns: [/muse/], familyKey: "muse", label: "muse" },

    // ---------------------------------- 文本 ----------------------------------
    // 窗口里选对话模型时：名字里带 `6.3` 的都进 gpt-6.3-astra 组（含 `zhenzhen/g6.3-astra-lowprice` 这类别名）。
    // 🔴 必须排在 `gem` 之前：名字同时含 `6.3` 和 `gem` 时走更具体的 6.3 规则。
    { capabilities: ["text"], patterns: [/6\.3/], familyKey: "gpt63astra", label: "gpt-6.3-astra" },
    // 名字里带 `gem` 的都进 gemini 组（gemini / Gemma / gem…，大小写不敏感）；只限文本，
    // 视频里的 `aim-gemini-omni` 不会被拉进文本族。带 deepseek 的进 deepseek 组。
    { capabilities: ["text"], patterns: [/gem/i], familyKey: "gemini", label: "gemini" },
    { capabilities: ["text"], patterns: [/deepseek/], familyKey: "deepseek", label: "deepseek" },

    // ---------------------------------- 生图 ----------------------------------
    { capabilities: ["image"], patterns: [/gpt/], familyKey: "gpt", label: "gpt" },
    // 用户口述写作「gmini」，实际模型名拼写是 `gemini`（Google 那家），按真实拼写匹配。
    { capabilities: ["image"], patterns: [/gemini/], familyKey: "gemini", label: "gemini" },
    { capabilities: ["image"], patterns: [/muse/], familyKey: "muse", label: "muse" },
    // `mj` 单靠子串太危险（`amj`/`mju` 都会中），只认「整 token」或「名字以 mj 起头」；
    // 但 `midjourney-imagine` 这种全拼写法里**根本没有 `mj` 这两个字母相邻**（m-i-d-j），
    // 只写 mj 会让它单独成族 —— 所以全拼另给一条 pattern + token。
    {
        capabilities: ["image"],
        tokens: ["mj", "midjourney"],
        patterns: [/^mj(?![a-z])/, /(?:^|[^a-z0-9])mj(?:$|[^a-z0-9])/, /midjourney/],
        familyKey: "midjourney",
        label: "midjourney",
    },
    { capabilities: ["image"], patterns: [/seedream/], familyKey: "seedream", label: "seedream" },
];

/**
 * 模型名/显示名的**匹配用**归一化：只处理会挡住规则命中的书写差异。
 *
 * 🔴 用户手填的中文显示名里经常是全角（`ｗａｎ３．０`、`图生－seedream２.５`），
 * 正则里的 `[0-9]` / `\.` 一律不认这些，结果就是「看着明明带 3.0，却没进 wan 3.0 组」。
 * 这里把全角数字、全角点、各种横线统一成 ASCII 再匹配（只用于匹配，不改展示名）。
 */
function normalizeForMatch(raw: string): string {
    return String(raw || "")
        .replace(/[\uFF10-\uFF19]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
        // 全角拉丁字母（`Ｓｅｅｄｒｅａｍ`）：输入法中文态下敲英文最容易全角
        .replace(/[\uFF21-\uFF3A\uFF41-\uFF5A]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
        .replace(/[\uFF0E\u3002\uFF61]/g, ".")
        .replace(/[\uFF0D\u2010-\u2015\u2212\uFE63]/g, "-")
        .replace(/\uFF3F/g, "_")
        .toLowerCase();
}

function modelNameTokens(name: string): string[] {
    return normalizeForMatch(name)
        .split(/[^a-z0-9]+/)
        .filter(Boolean);
}

/** `test()` 前先清 `lastIndex`：规则表若有人手滑加了 `g`，不清就会隔一次不命中。 */
function testPattern(pattern: RegExp, value: string): boolean {
    pattern.lastIndex = 0;
    const hit = pattern.test(value);
    pattern.lastIndex = 0;
    return hit;
}

/**
 * 模型名命中哪条笼统规则；没命中返回 null（走归一化键）。
 *
 * `capability` 必须传：带能力限定的规则在「调用方没说能力」时**不参与**，
 * 宁可少合，也不要把视频的 `2.5` 规则套到生图模型上。
 */
export function matchModelFamilyAlias(name: string, capability?: ModelCapability): ModelFamilyAliasRule | null {
    const raw = String(name || "").trim();
    if (!raw) return null;
    const lower = normalizeForMatch(raw);
    const tokens = modelNameTokens(raw);
    for (const rule of MODEL_FAMILY_ALIAS_RULES) {
        if (rule.capabilities && (!capability || !rule.capabilities.includes(capability))) continue;
        // AND 闸门：`allPatterns` 每条都要命中，缺一条直接跳过（OR 写不出「同时存在」）。
        if (rule.allPatterns?.length) {
            if (!rule.allPatterns.every((pattern) => testPattern(pattern, lower))) continue;
            // 只要闸门过了、又没有 additional 的 OR 条件，本条就是答案 —— 不能继续往下落到
            // 更宽的规则（否则 `2.5 且 flash` 会一路滑到通用 `seedance 2.5`）。
            if (!rule.patterns?.length && !rule.tokens?.length) return rule;
        }
        if (rule.patterns?.some((pattern) => testPattern(pattern, lower))) return rule;
        if (rule.tokens?.length && tokens.some((token) => rule.tokens!.includes(token))) return rule;
    }
    return null;
}

function isChannelOn(channel: Pick<ModelChannel, "enabled">) {
    return channel.enabled !== false;
}

function isModelOn(model: Pick<ChannelModel, "enabled">) {
    return model.enabled !== false;
}

function modelDisplayName(model: Pick<ChannelModel, "name" | "canvasName">) {
    return String(model.canvasName || "").trim() || model.name;
}

/** 族展示名：优先 `canvasName`（用户特意起的），否则取出现次数最多的原名，并列取最短。 */
function pickFamilyLabel(models: ChannelModel[], fallback: string) {
    const named = models.find((model) => String(model.canvasName || "").trim());
    if (named) return String(named.canvasName).trim();
    const counts = new Map<string, number>();
    for (const model of models) counts.set(model.name, (counts.get(model.name) || 0) + 1);
    let best = fallback;
    let bestCount = -1;
    for (const [name, count] of counts) {
        if (count > bestCount || (count === bestCount && name.length < best.length)) {
            best = name;
            bestCount = count;
        }
    }
    return best;
}

export type GroupModelFamiliesOptions = {
    /** 带上已停用的线路（渠道编辑器/面板里要显示「已停用」时用）；选择器默认 false。 */
    includeDisabled?: boolean;
};

/**
 * 渠道表 → 模型族列表。
 *
 * 与 `selectableModelsByCapability()` 同口径（只收启用的渠道 + 启用的模型），
 * 返回的 `value` 也仍是 `channelId::modelName`，所以老画布/老节点不需要迁移。
 *
 * 族键优先级：模型名 / 显示名命中规则 > 规则 > 手工 `family` 隔离 > 归一化模型名。
 */
export function groupModelFamilies(
    channels: ModelChannel[],
    capability?: ModelCapability,
    options: GroupModelFamiliesOptions = {},
): ModelFamily[] {
    const includeDisabled = Boolean(options.includeDisabled);
    const buckets = new Map<string, { familyKey: string; capability: ModelCapability; models: ChannelModel[]; routes: ModelFamilyRoute[]; aliasLabel: string }>();

    for (const channel of channels || []) {
        const channelOn = isChannelOn(channel);
        for (const model of channel.models || []) {
            const modelOn = isModelOn(model);
            if (!includeDisabled && (!channelOn || !modelOn)) continue;
            if (capability && model.capability !== capability) continue;
            const manualFamily = String(model.family || "").trim();
            /**
             * 🔴 名字优先，手工 family 只在「谁都不命中规则」时才有隔离权（2026-12-07 第三次修正）。
             *
             * 用户口径：「只要名字里带我说的内容，就都分到那个组里」。
             *
             * 上一版把「填了规则外的手工 family」直接当成强制隔离（`forcedIsolation = 手工 family && !命中`），
             * 于是这些模型**在名字匹配之前就被短路了** —— 实测线上分裂出的正是这一批：
             * `1毛3一秒720的wan3.0` / `wan3.0-2块一条` / `wan3.0-3.5一条720`（视频），
             * `图生-seedream-2.5pro` / `文生-seedream-2.5pro` / `midjourney-imagine`（生图）——
             * 名字里明明带着 3.0 / seedream，只因为早年填过 `family: "图生"`、`family: "2块一条"` 之类
             * 就被拆成了独立族。用户看到的就是「分类还是没统一」。
             *
             * 现在的顺序（从强到弱，命中即返回）：
             *   ① 模型原始名 → ② 显示名 `canvasName`（左栏显示的就是它，用户判断靠它）
             *   → ③ 手工 family。三者都不命中，才把手工 family 当作隔离键。
             *
             * 这样 `u30专用` 这类**纯粹的自定义隔离**仍然有效（`u30` 不带分隔符，规则不命中），
             * 而任何「名字带关键词」的模型不可能再被手工 family 挡在规则族之外。
             */
            const nameAlias = matchModelFamilyAlias(model.name, model.capability);
            const displayAlias = nameAlias ? null : matchModelFamilyAlias(String(model.canvasName || ""), model.capability);
            const manualAlias = manualFamily ? matchModelFamilyAlias(manualFamily, model.capability) : null;
            const alias = nameAlias || displayAlias || manualAlias;
            const forcedIsolation = !alias && Boolean(manualFamily);
            const familyKey = alias
                ? alias.familyKey
                : forcedIsolation
                  ? modelFamilyKey(manualFamily)
                  : modelFamilyKey(model.name, manualFamily);
            if (!familyKey) continue;
            // 🔴 capability 必须进 key：`gpt-4o` 在「文本」和「图像」下是两个不同的可选模型，
            // 合成一族会让用户选到另一条能力的线路。
            const bucketKey = `${model.capability}\u0000${familyKey}`;
            let bucket = buckets.get(bucketKey);
            if (!bucket) {
                bucket = { familyKey, capability: model.capability, models: [], routes: [], aliasLabel: "" };
                buckets.set(bucketKey, bucket);
            }
            if (alias?.label && !bucket.aliasLabel) bucket.aliasLabel = alias.label;
            bucket.models.push(model);
            bucket.routes.push({
                value: `${channel.id}::${model.name}`,
                channelId: channel.id,
                channelName: channel.name,
                modelName: model.name,
                label: modelDisplayName(model),
                price: model.price && (model.price.amount > 0 || Number(model.price.outputAmount) > 0) ? model.price : undefined,
            });
        }
    }

    const families: ModelFamily[] = [];
    for (const [bucketKey, bucket] of buckets) {
        if (!bucket.routes.length) continue;
        families.push({
            key: bucketKey.replace("\u0000", "::"),
            familyKey: bucket.familyKey,
            // 规则族用规则名（否则同一族会显示成某个渠道的 canvasName，看着像「只选到了那一条」）。
            label: bucket.aliasLabel || pickFamilyLabel(bucket.models, bucket.routes[0].modelName),
            capability: bucket.capability,
            routes: bucket.routes,
        });
    }

    /**
     * 🔴 同名族合并（2026-12-08 用户：「模型的分类下拉中，怎么那么多乱掉的分类」）。
     *
     * 成因：`pickFamilyLabel()` 对**未命中规则的族**是「族里有人填了 `canvasName` 就用它当族名」。
     * 用户把几个不相关模型都改名成「视频」（或「AI短剧制作全流程-xx」）时，就会产生
     * **key 不同、label 相同**的好几个族 —— 左栏和「模型族」下拉里就是三四行一模一样的文字。
     *
     * 为什么不只在下拉里 dedupe：渠道编辑器那条注释写得很清楚，下拉列的就是左栏此刻真实存在的分类。
     * 只去重下拉，两者立刻对不上（下拉 1 行「视频」，左栏 4 行「视频」），又是另一处不一致。
     * 所以合并在**数据层**收口，两个界面看到的永远是同一份。
     *
     * 合并口径：同一 `capability` 下、label 去空格忽略大小写相同 → 并成一族，
     * 保留**先出现**的那个族（线路多为序，即线路最多、最常用的那条做主族），
     * 其余族的线路追加进来（按 `route.value` 去重）。
     * 被并掉的 `familyKey` 不再出现在列表里，但它的线路还在（选得到、价格也还在）。
     */
    const mergedFamilies: ModelFamily[] = [];
    const labelIndex = new Map<string, number>();
    for (const family of families) {
        const labelKey = `${family.capability}\u0000${family.label.trim().toLowerCase()}`;
        const at = labelIndex.get(labelKey);
        if (at === undefined) {
            labelIndex.set(labelKey, mergedFamilies.length);
            mergedFamilies.push(family);
            continue;
        }
        const target = mergedFamilies[at];
        for (const route of family.routes) {
            if (target.routes.some((item) => item.value === route.value)) continue;
            target.routes.push(route);
        }
    }

    // 多渠道的常用模型排前面，同数量按展示名排（中文按拼音，别用裸 `<` 比较）。
    return mergedFamilies.sort((a, b) => {
        if (b.routes.length !== a.routes.length) return b.routes.length - a.routes.length;
        return a.label.localeCompare(b.label, "zh-Hans-CN");
    });
}

// ---------------------------------------------------------------------------
// 「模型族」下拉选项（渠道编辑器里每行的 family 输入框）
// ---------------------------------------------------------------------------

/**
 * 族列表 → 「模型族」下拉选项，**按 label 去重**。
 *
 * 同名族已在 `groupModelFamilies()` 末尾合并过了，这里只是**最后一道保险**：
 * 下拉是用户直接看见并写回 `model.family` 的地方，一条重复行都不能漏
 * （写回的是 label，重复行语义完全等价，纯噪音）。
 *
 * 去重口径：`trim + toLowerCase`（用户手打容易多空格、大小写飘）。
 * **保留首个**出现的那条 —— 族列表已按「线路多者优先」排过序，常用族留在上面。
 * 🔴 千万别拿 `familyKey` 当 value（见 `groupModelFamilies` 的注释：它不命中任何规则，
 *   写进 `family` 会被当成强制隔离）。
 */
export function familyLabelOptions(families: ModelFamily[]): Array<{ value: string; label: string }> {
    const seen = new Set<string>();
    const options: Array<{ value: string; label: string }> = [];
    for (const family of families || []) {
        const label = String(family?.label ?? "").trim();
        if (!label) continue;
        const dedupeKey = label.toLowerCase();
        if (seen.has(dedupeKey)) continue;
        seen.add(dedupeKey);
        options.push({ value: label, label });
    }
    return options;
}

// ---------------------------------------------------------------------------
// 手动标色（用户 2026-12-07：「在生图和生视频节点选择模型时，能对某个模型的字体手动给颜色，
// 好分辨哪个是标注过的」）
// ---------------------------------------------------------------------------

/**
 * 模型族标色表：key = `ModelFamily.key`（`capability::familyKey`），value = `#rrggbb`。
 *
 * 🔴 存 `AiConfig` 而不是 localStorage：用户要跨设备看同一套标色，且「导出配置」得能带走
 * （与 `customStyleTemplates` / `pinnedStyleTemplateIds` 同一口径）。
 * 🔴 键按「族」而不是按模型名：同一个模型挂在 3 家渠道上只有一个族，标一次三条线路都变色，
 * 不会出现「标了 A 家、B 家还是原色」。
 * 🔴 只影响显示：不参与路由、不参与计费、不影响健康检查。
 *
 * ⚠️ 2026-12-07 二次修正（用户：「我不是要整组模型标色，我是要单独的分类或者单独的模型标色」）：
 * 族级标色只解决「整组」，用户还要能**只标某一条具体线路**（同一模型不同渠道价不同，得分开认）。
 * 于是拆成两张表：`ModelFamilyColors`（整个分类）+ `ModelRouteColors`（单条线路）。
 * 显示优先级 = 线路色 > 族色（见 `resolveModelColor`）。
 */
export type ModelFamilyColors = Record<string, string>;

/** 单条线路标色表：key = `capability::channelId::modelName`（见 `modelRouteColorKey`）。 */
export type ModelRouteColors = Record<string, string>;

/**
 * 可选色板。
 *
 * 🔴 不给自由取色器：面板底色是浅色也被深色主题复用（`canvasThemes`），自由选很容易选到
 * 与背景同色／低对比的色号，用户会以为「标了但没生效」。这批色号都是中间调，两种主题都能读。
 */
export const MODEL_FAMILY_COLOR_PALETTE: string[] = [
    "#e11d48", // 红
    "#f97316", // 橙
    "#eab308", // 黄
    "#22c55e", // 绿
    "#06b6d4", // 青
    "#3b82f6", // 蓝
    "#8b5cf6", // 紫
    "#ec4899", // 粉
    "#78716c", // 灰
];

/** 是不是一个合法的 `#rrggbb`（三位缩写、rgb()、颜色名一律不收，避免样式注入与肉眼难辨）。 */
export function isFamilyColorValue(value: unknown): boolean {
    return /^#[0-9a-f]{6}$/i.test(String(value ?? "").trim());
}

/** 取某族的手动颜色；未设置或脏值返回空串（空串 = 用主题默认色，调用方直接 `|| undefined`）。 */
export function readFamilyColor(colors: ModelFamilyColors | undefined | null, key: string): string {
    if (!key) return "";
    const raw = String(colors?.[key] ?? "").trim();
    return isFamilyColorValue(raw) ? raw.toLowerCase() : "";
}

/**
 * 单条线路的标色 key：`capability::channelId::modelName`。
 *
 * 🔴 为什么不直接用 `route.value`（`channelId::modelName`）：同一个渠道可以把同名模型同时挂在
 * 生图和视频两个能力下（`gpt-4o` 就是这样），只按 `route.value` 存会导致「给视频那条标了色，
 * 生图那条跟着变」。能力前缀必须带上。
 */
export function modelRouteColorKey(capability: string, routeValue: string): string {
    const route = String(routeValue || "").trim();
    if (!route) return "";
    return `${String(capability || "").trim()}::${route}`;
}

/** 取某条具体线路的手动颜色；未设置或脏值返回空串。 */
export function readRouteColor(colors: ModelRouteColors | undefined | null, capability: string, routeValue: string): string {
    return readFamilyColor(colors as ModelFamilyColors | undefined | null, modelRouteColorKey(capability, routeValue));
}

/**
 * 最终生效色：**线路色优先，其次族色**。
 *
 * 🔴 这是「单独模型标色」能不能压住「整组标色」的唯一收口，UI 各处显示都必须走它，
 * 别各写一段 `routeColor || familyColor`（写漏一处就是「明明标了还是老颜色」）。
 */
export function resolveModelColor(
    routeColors: ModelRouteColors | undefined | null,
    familyColors: ModelFamilyColors | undefined | null,
    capability: string,
    routeValue: string,
    familyKey: string,
): string {
    return readRouteColor(routeColors, capability, routeValue) || readFamilyColor(familyColors, familyKey);
}

/**
 * 清洗标色表（导入配置 / 手改 localStorage 都可能塞进脏键值）。
 * 只保留「键非空 + 值是 #rrggbb」，颜色统一小写便于比较。
 */
export function normalizeFamilyColors(input: unknown): ModelFamilyColors {
    if (!input || typeof input !== "object") return {};
    const result: ModelFamilyColors = {};
    for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
        const trimmedKey = String(key || "").trim();
        if (!trimmedKey) continue;
        if (!isFamilyColorValue(value)) continue;
        result[trimmedKey] = String(value).trim().toLowerCase();
    }
    return result;
}

/** 线路标色表清洗（同口径，只是类型不同，方便调用处一眼看出是线路表）。 */
export function normalizeRouteColors(input: unknown): ModelRouteColors {
    return normalizeFamilyColors(input) as ModelRouteColors;
}

// ---------------------------------------------------------------------------
// 手动排序（拖拽）—— 顺序存 localStorage，按 capability 分开存
// ---------------------------------------------------------------------------

/** 族顺序存储键前缀；真正读的时候拼 `:${capability}`，避免「生图拖一下把视频顺序冲掉」。 */
export const MODEL_FAMILY_ORDER_KEY = "canvas-model-family-order-v1";

/**
 * 按用户拖出来的顺序重排。
 *
 * 🔴 用户没拖过的族保持原有默认顺序（默认顺位 = 线路多者优先），
 * 所以这里只对「在 order 里出现过」的族生效，其余整体垫底而不是被打乱。
 * `Array#sort` 在现代引擎是稳定排序，垫底那批仍保留入参顺序。
 */
export function applyFamilyOrder(families: ModelFamily[], order: string[]): ModelFamily[] {
    if (!order.length) return families;
    const index = new Map<string, number>();
    order.forEach((key, i) => index.set(key, i));
    return [...families].sort((a, b) => (index.get(a.key) ?? Number.MAX_SAFE_INTEGER) - (index.get(b.key) ?? Number.MAX_SAFE_INTEGER));
}

/** 把 `fromKey` 挪到 `toKey` 的位置（其余顺延），用于拖拽落点。 */
export function reorderFamilyKeys(keys: string[], fromKey: string, toKey: string): string[] {
    const from = keys.indexOf(fromKey);
    const to = keys.indexOf(toKey);
    if (from < 0 || to < 0 || from === to) return keys;
    const next = [...keys];
    const [moved] = next.splice(from, 1);
    next.splice(to, 0, moved);
    return next;
}

/** 合并已存顺序与当前族列表：丢掉已不存在的，新族按默认顺序补在末尾。 */
export function mergeFamilyOrder(stored: string[], current: string[]): string[] {
    const allowed = new Set(current);
    const seen = new Set<string>();
    const ordered: string[] = [];
    for (const key of stored) {
        if (!allowed.has(key) || seen.has(key)) continue;
        seen.add(key);
        ordered.push(key);
    }
    for (const key of current) {
        if (seen.has(key)) continue;
        seen.add(key);
        ordered.push(key);
    }
    return ordered;
}

/** 读取某能力的族顺序；存储坏了就当没存过（不抛、不让选择器打不开）。 */
export function readFamilyOrder(capability: ModelCapability): string[] {
    try {
        const raw = window.localStorage.getItem(`${MODEL_FAMILY_ORDER_KEY}:${capability}`);
        if (!raw) return [];
        const parsed = JSON.parse(raw) as unknown;
        if (!Array.isArray(parsed)) return [];
        return parsed.filter((key): key is string => typeof key === "string");
    } catch {
        return [];
    }
}

export function writeFamilyOrder(capability: ModelCapability, keys: string[]) {
    try {
        window.localStorage.setItem(`${MODEL_FAMILY_ORDER_KEY}:${capability}`, JSON.stringify(keys));
    } catch {
        // 隐私模式 / 配额满：顺序记不住就算了，不影响选模型
    }
}

// ---------------------------------------------------------------------------
// 右栏线路排序（价格 / 渠道）—— 默认价格从低到高，按 capability 分开记
// ---------------------------------------------------------------------------

/** 右栏线路排序：价格升序（默认）/ 价格降序 / 按渠道分组（组内仍价格升序）。 */
export type ModelRouteSortMode = "price_asc" | "price_desc" | "channel";

export const MODEL_ROUTE_SORT_KEY = "canvas-model-route-sort-v1";

export const MODEL_ROUTE_SORT_MODES: readonly ModelRouteSortMode[] = ["price_asc", "price_desc", "channel"];

export function isModelRouteSortMode(value: unknown): value is ModelRouteSortMode {
    return value === "price_asc" || value === "price_desc" || value === "channel";
}

/** 没价格的垫底；同单位比金额，跨单位先比单位名再比金额（避免 ¥/次 与 ¥/秒 硬换算）。 */
function compareRoutePriceAsc(a: ModelFamilyRoute, b: ModelFamilyRoute): number {
    const ap = a.price && a.price.amount > 0 ? a.price : null;
    const bp = b.price && b.price.amount > 0 ? b.price : null;
    if (!ap && !bp) return a.label.localeCompare(b.label, "zh");
    if (!ap) return 1;
    if (!bp) return -1;
    const unit = String(ap.unit || "").localeCompare(String(bp.unit || ""), "en");
    if (unit !== 0) return unit;
    if (ap.amount !== bp.amount) return ap.amount - bp.amount;
    return a.label.localeCompare(b.label, "zh");
}

function compareRoutePriceDesc(a: ModelFamilyRoute, b: ModelFamilyRoute): number {
    const ap = a.price && a.price.amount > 0 ? a.price : null;
    const bp = b.price && b.price.amount > 0 ? b.price : null;
    if (!ap && !bp) return a.label.localeCompare(b.label, "zh");
    // 没价格的仍垫底（降序也不该把「未填」顶到最前）。
    if (!ap) return 1;
    if (!bp) return -1;
    const unit = String(ap.unit || "").localeCompare(String(bp.unit || ""), "en");
    if (unit !== 0) return unit;
    if (ap.amount !== bp.amount) return bp.amount - ap.amount;
    return a.label.localeCompare(b.label, "zh");
}

/** 右栏线路排序；默认价格从低到高（用户 2026-12-09）。 */
export function sortModelRoutes(routes: readonly ModelFamilyRoute[], mode: ModelRouteSortMode = "price_asc"): ModelFamilyRoute[] {
    const copy = [...routes];
    if (mode === "channel") {
        copy.sort((a, b) => {
            const channel = a.channelName.localeCompare(b.channelName, "zh");
            if (channel !== 0) return channel;
            return compareRoutePriceAsc(a, b);
        });
        return copy;
    }
    copy.sort((a, b) => (mode === "price_desc" ? compareRoutePriceDesc(a, b) : compareRoutePriceAsc(a, b)));
    return copy;
}

export function readRouteSortMode(capability: ModelCapability): ModelRouteSortMode {
    try {
        const raw = window.localStorage.getItem(`${MODEL_ROUTE_SORT_KEY}:${capability}`);
        return isModelRouteSortMode(raw) ? raw : "price_asc";
    } catch {
        return "price_asc";
    }
}

export function writeRouteSortMode(capability: ModelCapability, mode: ModelRouteSortMode) {
    try {
        window.localStorage.setItem(`${MODEL_ROUTE_SORT_KEY}:${capability}`, mode);
    } catch {
        // 隐私模式：记不住就算了，下次仍回默认价格升序
    }
}

/** 当前值落在哪个族 / 哪条线路上；找不到返回 null（例如 `extraOptions` 的引擎哨兵）。 */
export function locateModelFamily(families: ModelFamily[], value: string): { family: ModelFamily; route: ModelFamilyRoute } | null {
    if (!value) return null;
    for (const family of families) {
        const route = family.routes.find((item) => item.value === value);
        if (route) return { family, route };
    }
    return null;
}

/** 族内最便宜的一条线路（「有价格」的才参与比较）；都没有价格返回 null。 */
export function cheapestRoute(family: ModelFamily): ModelFamilyRoute | null {
    let best: ModelFamilyRoute | null = null;
    for (const route of family.routes) {
        if (!route.price) continue;
        if (!best || !best.price) {
            best = route;
            continue;
        }
        // 不同单位之间没法比大小（按秒 vs 按次），只在同单位里挑便宜的，别硬换算。
        if (route.price.unit === best.price.unit && route.price.amount < best.price.amount) best = route;
    }
    return best;
}

const PRICE_UNIT_SUFFIX: Record<string, string> = {
    per_call: "次",
    per_second: "秒",
    per_image: "张",
    per_1k_tokens: "M tokens",
    per_1m_tokens: "M tokens",
};

/** 金额格式化：小数位按量级给，整数不带 `.00`（`0.2` → `0.2`，`2.5` → `2.5`，`1350` → `1350`）。 */
export function formatPriceAmount(amount: number) {
    if (!Number.isFinite(amount)) return "";
    if (amount >= 100) return String(Math.round(amount));
    if (amount >= 1) return String(Number(amount.toFixed(2)));
    if (amount >= 0.01) return String(Number(amount.toFixed(3)));
    return String(Number(amount.toFixed(5)));
}

/** `¥2.5/次`、`2.5 灵点/次`、`¥0.2/秒`；没填返回空串（UI 自己显示「未填价格」）。 */
export function formatModelPrice(price?: ChannelModelPrice): string {
    if (!price) return "";
    const tokenUnit = price.unit === "per_1m_tokens" || price.unit === "per_1k_tokens";
    const outputAmount = Number(price.outputAmount);
    const hasTokenPrice = tokenUnit && ((Number.isFinite(price.amount) && price.amount > 0) || (Number.isFinite(outputAmount) && outputAmount > 0));
    if (!hasTokenPrice && (!Number.isFinite(price.amount) || price.amount <= 0)) return "";
    const suffix = PRICE_UNIT_SUFFIX[price.unit] || "次";
    const currency = String(price.currency || "").trim() || "¥";
    const max = Number(price.amountMax);
    const formatAmount = (amount: number) => (tokenUnit ? String(Number(amount.toFixed(4))) : formatPriceAmount(amount));
    const inputAmount = Number.isFinite(price.amount) && price.amount > 0 ? price.amount : outputAmount;
    const splitAmounts = Object.values(price.byResolution || {})
        .map((value) => Number(value))
        .filter((value) => Number.isFinite(value) && value > 0);
    const rangeMin = splitAmounts.length ? Math.min(inputAmount, ...splitAmounts) : inputAmount;
    const rangeMax = splitAmounts.length ? Math.max(Number.isFinite(max) ? max : inputAmount, inputAmount, ...splitAmounts) : max;
    const amountText =
        tokenUnit && Number.isFinite(outputAmount) && outputAmount > 0 && outputAmount !== inputAmount
            ? `${formatAmount(inputAmount)}/${formatAmount(outputAmount)}`
            : Number.isFinite(rangeMax) && rangeMax > rangeMin
              ? `${formatAmount(rangeMin)}–${formatAmount(rangeMax)}`
              : formatAmount(inputAmount);
    const head = currency === "¥" || currency === "$" ? `${currency}${amountText}` : `${amountText} ${currency}`;
    return `${head}/${suffix}`;
}

/**
 * 搜索匹配：同时打模型名和渠道名。
 *
 * 🔴 只匹配模型名的话，用户搜「阿里云」会得到空列表 —— 而他明明记得那个模型在阿里云上。
 */
export function matchModelFamily(family: ModelFamily, query: string): boolean {
    const q = String(query || "").trim().toLowerCase();
    if (!q) return true;
    if (family.label.toLowerCase().includes(q)) return true;
    if (family.familyKey.includes(q.replace(/[\s\-_.·]+/g, ""))) return true;
    return family.routes.some((route) => route.channelName.toLowerCase().includes(q) || route.label.toLowerCase().includes(q));
}
