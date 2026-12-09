import {
    scriptNameLockName,
    scriptRowAudioIds,
    scriptRowCharacterNames,
    setStoryScriptRowAudioIds,
    splitScriptAssetVariant,
    storyScriptAssetNameSimilarity,
    storyScriptCellText,
    STORY_SCRIPT_ASSET_MATCH_THRESHOLD,
    type StoryScriptExtraColumn,
    type StoryScriptRow,
    type StoryScriptRowAudioMap,
} from "@/constant/story-script";
import { isScriptAssetAlignSkipped } from "@/lib/canvas/script-asset-align";
import type { CanvasNodeData, CanvasNodeMetadata } from "@/types/canvas";

/** 对白格里这些不算「有人在说话」（空 / 静音 / 无台词）。 */
const DIALOGUE_SILENT_PATTERN = /^(无|空|无台词|没台词|无对白|没有对白|静音|无声|n\/a|na|none|null|-|—|\/)$/i;

/**
 * **台词音色对齐**：把「连到脚本节点的音频」按**这一镜有没有它的台词**挂进「声音」列
 * （`metadata.scriptRowAudios`），铺链路时那一段视频节点就只连这一段配音。
 *
 * 用户原话（2026-11-15）：「如果我链接了声音文件给脚本生成器，并按照资产图的提前锁定方式，
 * 即我把声音文件改名后链接到脚本生成器，他也需要根据该镜头是否有该角色的台词而把这个声音文件
 * 挂载进去，比如声音叫张曼的音色。那么如果脚本某个镜头张曼有说话的台词，那么就把这个挂载到
 * 那个声音的表格里。同时在铺视频节点的时候，也 @具体声音文件并描述为 张曼的音色参考。」
 *
 * 与「资产图对齐」（`script-asset-align.ts`）的分工与同构之处：
 *  - 同一个入口口径：连到脚本节点的素材 + 用户改过的标题；不联网、不建节点、幂等；
 *  - 差别在**命中判据**：图片看「表里哪个资产格写了这个名字」，音频看「哪一镜的台词是这个人说的」；
 *  - 落到不同字段：图片 → `scriptNameLocks`（名字锁，跨镜）；音频 → `scriptRowAudios`（逐镜，**只挂这一镜**）。
 *    音频不做名字锁：同一个人在不同镜头可能用不同音色（情绪 / 远近），锁死会抹掉这个选择。
 *
 * 三条边界（改这里之前先读）：
 *  ① **连线音色按对白校正**：候选音频（连在脚本上的）每一镜以对白为准可增可删；
 *     非候选 id（用户从别处塞进格子的）保留。解绑点 × 仍进 `scriptAssetAlignSkip`。
 *  ② **角色音色匹配不上 ≠ 每镜全挂**：标题像「张曼的音色」只按对白挂；BGM 才整表连。
 *  ③ **短名允许「标题带上说话人」**：`红月` ↔ `红月a` / `红月的音频`；仍挡 `张曼`↔`张曼丽`。
 *  ④ **硬规则（用户 2026-12-09）**：对白列写了人物名，且该人物有连线音色参考 → **这一镜必须挂上**；
 *     不能因为解析漏标点 / 造型后缀就空过。
 */

function escapeRegExp(value: string): string {
    return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** 一段连到脚本节点的音频（对齐的输入；标题就是用户改的那个「角色名 / 音色名」）。 */
export type ScriptVoiceCandidate = { nodeId: string; title: string };

export type ScriptVoiceAlignMatch = {
    nodeId: string;
    /** 画布上这段音频的标题（用户起的名字）。 */
    title: string;
    /** 挂到了第几镜。 */
    shotNo: number;
    /** 这一镜里被认出来的说话人原文（提示用得上）。 */
    speaker: string;
};

export type ScriptVoiceAlignPlan = {
    /** 真挂上去的（镜号 + 音频），同一段音频在多镜说话会有多条。 */
    matches: ScriptVoiceAlignMatch[];
    /** 一个镜头都没对上的音频（角色音色不会每段都连；BGM 才进整表桶）。 */
    unmatched: Array<{ nodeId: string; title: string }>;
    /** 要写进脚本节点 metadata 的补丁（整表替换 `scriptRowAudios`，可增可删）。 */
    metadata: Partial<CanvasNodeMetadata>;
    /** 这次新增的「镜 × 音频」挂载数。 */
    newMountCount: number;
    /** 这次从声音列摘掉的错误挂载数（对白对不上的连线音色）。 */
    removedCount: number;
};

/** 台词里这些「冒号前的东西」不是说话人（音效 / 字幕 / 无）—— 别给它们配音色。 */
const VOICE_SPEAKER_STOPWORDS = new Set(["无", "空", "无台词", "没台词", "音效", "配乐", "音乐", "字幕", "环境音", "静音", "无声", "n/a", "na", "none", "null", "-", "—", "/"]);

/** 音色标题的后缀：`红月的音色` / `红月的声音` / `红月的音频` / `红月音色` 都归一到 `红月`。 */
const VOICE_TITLE_SUFFIX = /(的)?(音色|配音|声音|语音|声线|音频|音轨|旁白)(参考)?$/u;

/**
 * 音频**文件名**后缀（`.mp3` / `.wav` / `.m4a`…）。
 *
 * 🔴 必须剥：拖进画布的音频节点标题就是文件名（`buildAssetItems` 里 `title: file.name`），
 * 于是标题是 `张曼的音色.mp3` —— 不剥后缀时「去掉的音色」那一步对不上（字符串结尾是 `.mp3`），
 * 逐字相等失败、`张曼` 又只有 2 个字走不了模糊匹配，结果是**连了音频却永远挂不到任何一镜**
 * （用户 2026-12-06：「给脚本生成器输入音频节点，没有到对应的角色音频身上」）。
 */
const AUDIO_FILE_EXTENSION = /\.(mp3|wav|wave|m4a|aac|flac|ogg|oga|opus|wma|aiff|aif|amr|silk|caf|m4b|mp4|webm)$/i;

/** 剥掉音频文件名后缀（`张曼的音色.mp3` → `张曼的音色`）；不是文件名的标题原样返回。 */
export function stripScriptVoiceFileExtension(value: unknown): string {
    return String(typeof value === "string" ? value : "").replace(AUDIO_FILE_EXTENSION, "").trim();
}

/**
 * 从一镜的台词文本里抽出**说话人**。
 *
 * 认得的形态（模型给的表就是这么几种，`momanContentParts` 造的也是第一种）：
 *  - `张曼：“你来了。”`
 *  - `张曼: 你来了`
 *  - `张曼（冷笑）：“…”`（括号注释先剥掉）
 *  - `张曼说：“…”` / `张曼道：…`（口语句式，先归一成冒号）
 *  - `【张曼】你好` / `「张曼」：…`
 *  - `张曼：“…” 李四：“…”`（一句里两个人 → 两条）
 *  - 纯台词没有说话人（`你来了。` / `无`）→ 空数组（这一镜谁的话都不知道，不挂）
 *
 * 为什么按「冒号前 1~12 个非标点字符」扫而不是只取第一个冒号：一镜里两个人对话是常态，
 * 只取第一个会让第二个人的音色永远挂不上。
 */
export function parseScriptDialogueSpeakers(text: unknown): string[] {
    const raw = storyScriptCellText(text);
    if (!raw) return [];
    // 括号注释（情绪 / 语气）先剥掉，否则「张曼（冷笑）：」的说话人会带上括号内容。
    let cleaned = raw.replace(/[（(][^）)]*[）)]/g, "");
    // `张曼说：` / `张曼道：` / `叶辰讲：` → 收成 `张曼：`，否则冒号前只会抠到「说」。
    cleaned = cleaned.replace(
        /([^\s：:，,。；;、！!？?“”"'‘’「」『』（）()\[\]【】《》<>~～]{1,12})\s*(?:说|道|讲)\s*[：:]/g,
        "$1：",
    );
    const out: string[] = [];
    const seen = new Set<string>();
    const pushSpeaker = (value: string) => {
        const speaker = scriptNameLockName(value);
        if (!speaker) return;
        if (VOICE_SPEAKER_STOPWORDS.has(speaker.toLowerCase())) return;
        // 「镜头 3：」「第 2 段：」这种是时间码 / 分段标题，不是人。
        if (/^(镜头|第|时间|时长|景别|画面|备注|音效|旁白提示|OS|VO|对白|台词)\d*$/i.test(speaker)) return;
        const key = speaker.toLowerCase();
        if (seen.has(key)) return;
        seen.add(key);
        out.push(speaker);
    };
    // 冒号前：不含空白与各类标点；冒号支持中英文。上限 24：造型后缀剥掉后仍可能偏长。
    const pattern = /([^\s：:，,。；;、！!？?“”"'‘’「」『』（）()\[\]【】《》<>~～]{1,24})\s*[：:]/g;
    for (const match of cleaned.matchAll(pattern)) pushSpeaker(match[1]);
    // `【张曼】…` / `「李四」…`：部分方案把说话人写在书名号 / 方括号里、后面直接跟台词。
    for (const match of cleaned.matchAll(/[【\[]([^】\]]{1,24})[】\]]/g)) pushSpeaker(match[1]);
    for (const match of cleaned.matchAll(/[「『]([^」』]{1,24})[」』]/g)) pushSpeaker(match[1]);
    return out;
}

/**
 * 对白正文是否把 `name` 当成说话人点名（`红月：` / `红月（冷笑）：` / `红月说：` / `【红月】`）。
 * 用已知角色名反查，补上「解析漏掉但名字明明写在对白里」的情况。
 */
export function dialogueMentionsSpeakerName(dialogue: unknown, name: unknown): boolean {
    const raw = storyScriptCellText(dialogue);
    const person = scriptNameLockName(name);
    if (!raw || !person) return false;
    const base = splitScriptAssetVariant(person).base || person;
    if (!base) return false;
    const escaped = escapeRegExp(base);
    // 更长名字优先由调用方排序；这里只判「是否作为说话人出现」。
    const patterns = [
        new RegExp(`${escaped}\\s*[（(][^）)]*[）)]\\s*[：:]`),
        new RegExp(`${escaped}\\s*[：:]`),
        new RegExp(`${escaped}\\s*(?:说|道|讲)\\s*[：:]`),
        new RegExp(`[【\\[]${escaped}[】\\]]`),
        new RegExp(`[「『]${escaped}[」』]`),
    ];
    return patterns.some((pattern) => pattern.test(raw));
}

/**
 * 从「角色音色描述」列抽出角色名。
 *
 * 表约定是 `角色名：音色五要素｜角色名：…`；不能复用对白解析——描述里常有 `语调：偏柔`
 * 这种冒号，会把「语调」误当成说话人。这里只取**每一段第一个冒号前**的名字。
 */
export function parseScriptVoiceColumnSpeakers(text: unknown): string[] {
    const raw = storyScriptCellText(text);
    if (!raw) return [];
    const out: string[] = [];
    const seen = new Set<string>();
    for (const segment of raw.split(/[｜|]/)) {
        const match = String(segment || "").match(/^\s*([^\s：:，,。；;、｜|]{1,24})\s*[：:]/);
        if (!match) continue;
        const speaker = scriptNameLockName(match[1]);
        if (!speaker) continue;
        if (VOICE_SPEAKER_STOPWORDS.has(speaker.toLowerCase())) continue;
        const key = speaker.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(speaker);
    }
    return out;
}

/**
 * 这一镜该认谁用来挂角色音色。
 *
 * 顺序（防「每镜全挂」与「有名有音色却挂不上」两边踩坑）：
 *  1. 解析对白列说话人（`红月：“…”`）；
 *  2. 代词 `他` / `她` → 换成角色列第一人；
 *  3. 用角色列 + 音色描述列里的**已知人名**反查对白：对白点了谁的名就收谁
 *     （硬规则：对白有人名 + 该人有音色参考 → 必须能挂上）；
 *  4. 对白有正文但仍无人名（裸 `“台词”`）→ **只**兜底角色列第一人，
 *     绝不把整列角色并进来。
 */
export function collectScriptShotVoiceSpeakers(
    row: StoryScriptRow | null | undefined,
    options?: {
        preset?: string | null;
        extras?: readonly StoryScriptExtraColumn[] | null;
        /** 额外已知人名（通常是连线音色参考的归一名），用于对白反查。 */
        knownVoiceNames?: readonly string[] | null;
    },
): string[] {
    if (!row) return [];
    const characterNames = scriptRowCharacterNames(row, options?.preset, options?.extras);
    const voiceColumnNames = parseScriptVoiceColumnSpeakers(row.character_voice);
    const primary = characterNames[0] || "";
    const parsed = parseScriptDialogueSpeakers(row.dialogue).map((speaker) => {
        if (/^(他|她)$/.test(speaker) && primary) return primary;
        return speaker;
    });
    const out: string[] = [];
    const seen = new Set<string>();
    const push = (value: unknown) => {
        const name = scriptNameLockName(value);
        if (!name) return;
        const key = name.toLowerCase();
        if (seen.has(key)) return;
        seen.add(key);
        out.push(name);
    };
    for (const speaker of parsed) push(speaker);

    // 已知人名反查对白：按名字长度降序，避免短名抢先吃掉长名的前缀。
    const known = Array.from(
        new Set(
            [...characterNames, ...voiceColumnNames, ...(options?.knownVoiceNames || [])]
                .map((name) => scriptNameLockName(name))
                .filter(Boolean),
        ),
    ).sort((a, b) => Array.from(b).length - Array.from(a).length);
    for (const name of known) {
        if (dialogueMentionsSpeakerName(row.dialogue, name)) push(name);
    }
    if (out.length) return out;

    const dialogue = storyScriptCellText(row.dialogue).trim();
    if (!dialogue || DIALOGUE_SILENT_PATTERN.test(dialogue)) return [];
    // 有台词、没标说话人：只挂主角一人，避免把场上配角音色全糊进来。
    if (!primary) return [];
    return [scriptNameLockName(primary)].filter(Boolean);
}

/** 音色标题归一：先剥文件名后缀（`.mp3`），再去掉「的音色 / 的配音 / 声音…」后缀，剩下的就是角色名。 */
export function scriptVoiceBaseName(value: unknown): string {
    const name = scriptNameLockName(stripScriptVoiceFileExtension(value));
    if (!name) return "";
    const stripped = name.replace(VOICE_TITLE_SUFFIX, "").trim();
    return stripped || name;
}

/**
 * 音频标题是否「带着」这个说话人（用户口径：对白 `红月` ↔ `红月` / `红月a` / `红月的音频` / `红月的声音`）。
 *
 * 标题里出现说话人即可；唯一硬挡：`张曼` ↔ `张曼丽`（命中后**直接**又接汉字 = 更长人名，不是修饰）。
 */
function scriptVoiceTitleCoversSpeaker(titleBase: string, speakerName: string): boolean {
    const compactBase = titleBase.replace(/\s+/g, "").toLowerCase();
    const compactSpeaker = speakerName.replace(/\s+/g, "").toLowerCase();
    if (!compactBase || !compactSpeaker) return false;
    if (compactBase === compactSpeaker) return true;
    // 单字说话人只认全等，避免「月」命中所有带「月」的标题。
    if (Array.from(speakerName).length < 2) return false;

    let from = 0;
    while (from < compactBase.length) {
        const index = compactBase.indexOf(compactSpeaker, from);
        if (index < 0) return false;
        const after = compactBase.slice(index + compactSpeaker.length);
        // 张曼丽：后面直接续汉字 → 跳过这一处，看还有没有别处带这个名
        if (after && /^[\u4e00-\u9fff]/u.test(after)) {
            from = index + 1;
            continue;
        }
        return true;
    }
    return false;
}

/**
 * 这段音频算不算这个说话人的音色。
 *
 * 判据顺序：
 *  ① 归一后逐字相等（`红月的声音` → `红月`）；
 *  ② 标题带着说话人（`红月a` / `红月的音频`）；仍挡 `张曼`↔`张曼丽`；
 *  ③ 更长名字才走相似度（`奶茶店老板` vs `奶茶店老板（中年男）`）。
 */
export function isSameScriptVoiceByName(title: unknown, speaker: unknown): boolean {
    const base = scriptVoiceBaseName(title);
    const name = scriptNameLockName(speaker);
    if (!base || !name) return false;
    if (base.toLowerCase() === name.toLowerCase()) return true;
    /**
     * **音色跟人走，不跟衣服走**：角色格写 `叶辰@校服`、音频标题只叫 `叶辰`，是同一个人。
     * 所以模糊匹配一律按**本体**（`@` 前面那截）算 —— 不剥的话造型闸门
     * （`storyScriptAssetNameSimilarity`）会把它们判成两个资产，换装那一整段台词就挂不上音色。
     */
    const baseName = splitScriptAssetVariant(base).base || base;
    const speakerName = splitScriptAssetVariant(name).base || name;
    if (baseName.toLowerCase() === speakerName.toLowerCase()) return true;
    if (scriptVoiceTitleCoversSpeaker(baseName, speakerName)) return true;
    // 标题侧也可能带着造型后缀，再按说话人去盖一次原始归一名。
    if (scriptVoiceTitleCoversSpeaker(base, speakerName)) return true;
    if (Array.from(speakerName).length <= 3) return false;
    return storyScriptAssetNameSimilarity(baseName, speakerName) >= STORY_SCRIPT_ASSET_MATCH_THRESHOLD;
}

/**
 * 算出「把连进来的音频按台词挂进声音列」的完整计划。纯函数：不读 store、不建节点。
 *
 * @param rows 当前分镜表（以**表里真实写了的台词**为准；表里没台词就不挂）。
 * @param skipNames 用户**亲手解绑过**的音频标题（与图片共用 `metadata.scriptAssetAlignSkip`）。
 */
export function planScriptVoiceAlignment(params: {
    scriptNode: CanvasNodeData;
    candidates: readonly ScriptVoiceCandidate[];
    rows: readonly StoryScriptRow[] | null | undefined;
    skipNames?: readonly string[] | null;
    /** @deprecated 对白-only 后不再使用；保留参数以免旧调用点报错。 */
    preset?: string | null;
    extras?: readonly StoryScriptExtraColumn[] | null;
}): ScriptVoiceAlignPlan {
    const { scriptNode, candidates, rows, skipNames, preset, extras } = params;
    const empty: ScriptVoiceAlignPlan = { matches: [], unmatched: [], metadata: {}, newMountCount: 0, removedCount: 0 };
    const alive = (candidates || []).filter((item) => item?.nodeId && scriptNameLockName(item.title));
    if (!alive.length || !rows?.length) return empty;

    const aliveIds = new Set(alive.map((item) => item.nodeId));
    const knownVoiceNames = alive.map((item) => scriptVoiceBaseName(item.title)).filter(Boolean);
    let nextAudios: StoryScriptRowAudioMap = { ...((scriptNode.metadata?.scriptRowAudios || {}) as StoryScriptRowAudioMap) };
    const matches: ScriptVoiceAlignMatch[] = [];
    const matchedIds = new Set<string>();
    let newMountCount = 0;
    let removedCount = 0;
    let changed = false;

    rows.forEach((row, index) => {
        const shotNo = Number(row?.shot_no) || index + 1;
        // 对白点名 + 已知音色人名反查；裸台词才兜底角色列第一人。
        const speakers = collectScriptShotVoiceSpeakers(row, { preset, extras, knownVoiceNames });
        const current = scriptRowAudioIds(nextAudios, shotNo);
        // 非候选（用户从别处塞进格子、或已不在连线上的 id）原样保留；候选音色按对白重算。
        const preserved = current.filter((id) => !aliveIds.has(id));
        const desired: string[] = [];
        const desiredSpeakers = new Map<string, string>();
        for (const candidate of alive) {
            if (isScriptAssetAlignSkipped(skipNames, candidate.title)) continue;
            // 硬规则：对白写了这个人的名，且候选就是 TA 的音色参考 → 本镜必须挂。
            let speaker = speakers.find((name) => isSameScriptVoiceByName(candidate.title, name)) || "";
            if (!speaker) {
                const base = scriptVoiceBaseName(candidate.title);
                const baseName = splitScriptAssetVariant(base).base || base;
                if (baseName && dialogueMentionsSpeakerName(row.dialogue, baseName)) speaker = baseName;
            }
            if (!speaker) continue;
            matchedIds.add(candidate.nodeId);
            if (desired.includes(candidate.nodeId)) continue;
            desired.push(candidate.nodeId);
            desiredSpeakers.set(candidate.nodeId, speaker);
        }
        const nextIds = [...preserved, ...desired];
        const currentKey = current.join("\0");
        const nextKey = nextIds.join("\0");
        if (currentKey === nextKey) {
            for (const id of desired) {
                const speaker = desiredSpeakers.get(id);
                const title = alive.find((item) => item.nodeId === id)?.title || "";
                if (speaker) matches.push({ nodeId: id, title, shotNo, speaker });
            }
            return;
        }
        for (const id of desired) {
            if (!current.includes(id)) newMountCount += 1;
            const speaker = desiredSpeakers.get(id);
            const title = alive.find((item) => item.nodeId === id)?.title || "";
            if (speaker) matches.push({ nodeId: id, title, shotNo, speaker });
        }
        for (const id of current) {
            if (aliveIds.has(id) && !desired.includes(id)) removedCount += 1;
        }
        nextAudios = setStoryScriptRowAudioIds(nextAudios, shotNo, nextIds);
        changed = true;
    });

    const unmatched = alive.filter((item) => !matchedIds.has(item.nodeId)).map((item) => ({ nodeId: item.nodeId, title: item.title }));
    const metadata: Partial<CanvasNodeMetadata> = changed ? { scriptRowAudios: nextAudios } : {};
    return { matches, unmatched, metadata, newMountCount, removedCount };
}

/** 要不要动手：有新增或摘掉错挂才写（保证幂等、不会自激）。 */
export function shouldApplyScriptVoiceAlignment(plan: ScriptVoiceAlignPlan): boolean {
    return plan.newMountCount > 0 || plan.removedCount > 0;
}

/**
 * 这条音频是不是「已经逐镜挂好了」= 它出现在任何一镜的声音列里。
 *
 * 铺链路用它把音频分成两拨（用户 2026-11-15 / 2026-12-08）：
 *  - 出现在声音列 → **音色参考**，只连它被挂到的那几镜的视频节点；
 *  - 没出现且标题像 BGM → 「整表音频」，每段都连；
 *  - 没出现且是角色音色 → **不**每段都连，改由 `resolveScriptGroupVoiceAudioIds` 按对白实时过滤。
 *
 * 判据只看 metadata、不看标题：用户手动把一条 BGM 挂到第 3 镜，它在这一镜就该只属于这一镜。
 */
export function isRowMountedAudio(metadata: CanvasNodeMetadata | undefined, audioNodeId: string): boolean {
    const map = metadata?.scriptRowAudios;
    if (!map || !audioNodeId) return false;
    for (const value of Object.values(map)) {
        if (Array.isArray(value) && value.includes(audioNodeId)) return true;
    }
    return false;
}

/**
 * 标题是否像「整表 BGM / 配乐」（可以每段视频都连）。
 * 角色音色（`张曼` / `张曼的音色.mp3`）返回 false —— 那些只能按对白挂。
 */
export function isScriptGlobalAudioTitle(title: unknown): boolean {
    const raw = stripScriptVoiceFileExtension(String(title || "")).trim();
    if (!raw) return false;
    return /bgm|背景音乐|背景乐|配乐|氛围音乐|环境音|soundtrack|(^|[\s_\-./])music([\s_\-./]|$)|(^|[\s_\-./])score([\s_\-./]|$)/i.test(raw)
        || /^(bgm|配乐|音乐|氛围|环境音|音效)$/i.test(scriptVoiceBaseName(raw) || scriptNameLockName(raw));
}

/**
 * 这一组镜头该挂哪些音色参考：声音列已有的 + 上游音频里标题对得上本段对白说话人的。
 * 铺链路 / 单镜铺视频共用，不依赖「对齐 effect 是否已经写进 metadata」。
 */
export function resolveScriptGroupVoiceAudioIds(params: {
    members: ReadonlyArray<{ row?: StoryScriptRow | null; index: number }>;
    upstreamAudios: ReadonlyArray<{ id: string; title: string }>;
    scriptRowAudios?: StoryScriptRowAudioMap | null;
    skipNames?: readonly string[] | null;
    existingNodeIds?: ReadonlySet<string> | null;
    preset?: string | null;
    extras?: readonly StoryScriptExtraColumn[] | null;
}): string[] {
    const { members, upstreamAudios, scriptRowAudios, skipNames, existingNodeIds, preset, extras } = params;
    const out: string[] = [];
    const seen = new Set<string>();
    const push = (id: string) => {
        if (!id || seen.has(id)) return;
        if (existingNodeIds && !existingNodeIds.has(id)) return;
        seen.add(id);
        out.push(id);
    };
    const knownVoiceNames = (upstreamAudios || []).map((audio) => scriptVoiceBaseName(audio.title)).filter(Boolean);
    for (const member of members || []) {
        const shotNo = Number(member.row?.shot_no) || member.index + 1;
        for (const audioId of scriptRowAudioIds(scriptRowAudios, shotNo)) push(audioId);
        const speakers = collectScriptShotVoiceSpeakers(member.row, { preset, extras, knownVoiceNames });
        for (const audio of upstreamAudios || []) {
            if (!audio?.id) continue;
            if (isScriptAssetAlignSkipped(skipNames, audio.title)) continue;
            const hitSpeaker = speakers.some((name) => isSameScriptVoiceByName(audio.title, name));
            if (hitSpeaker) {
                push(audio.id);
                continue;
            }
            // 硬规则兜底：对白点了这个音色对应的人名 → 即使说话人列表漏了也要挂。
            const base = scriptVoiceBaseName(audio.title);
            const baseName = splitScriptAssetVariant(base).base || base;
            if (baseName && dialogueMentionsSpeakerName(member.row?.dialogue, baseName)) push(audio.id);
        }
    }
    return out;
}
