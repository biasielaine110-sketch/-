/**
 * 脚本生成器（分镜脚本表）常量层。**预设驱动**：同一套解析 / 导出 / 表格渲染，
 * 换预设即换「系统提示词 + 输出列 + 行操作」。
 *
 * - `classic`（经典分镜表）：移植自剧集画布（dramaclaw）`src/novelvideo/freezone/text_node.py`
 *   的 `FREEZONE_STORY_SCRIPT_SYSTEM_PROMPT` 与 `build_freezone_story_script_task`。
 *   剧集画布那张表有 19 列，其中 `character_image_1` / `character_image_2` / `reference`
 *   三个素材 URL 槽位由后端按角色名回填、`keyframe_index` 只在「视频参考」模式使用。开源
 *   画布没有这套后端回填机制、也没有视频抽帧入口，因此只保留真正由模型产出、且对本仓生图 /
 *   生视频链路有用的列；**并在其上补齐「资产组」**——场景 / 场景描述、道具 / 道具描述、
 *   人物站位（见 `STORY_SCRIPT_CLASSIC_COLUMNS` 注释）。
 *
 * - `storyboard`（视频分镜脚本）：移植自剧集画布 `agent_catalog/builtins/recipes/
 *   video-storyboard-script.json` 的 `system_prompt`（原文照搬），同样补了资产组列。
 *
 * ⚠️ **只搬了「卡面」**：该 recipe 的 `planning_prompt` / `must_have_items` /
 * `requires_source_media` / `allowed_recipe_ids`，以及剧集画布那套 planner 运行时
 * （agent_workflows/catalog.py + graph.py + workflow_plan.py，约 6500 行）**都没有搬**。
 * 所以这个预设拿不到「自动规划阶段 → 自动建节点 → 自动连边」的能力，它只是换一套
 * 提示词与输出格式。若要那套能力，得单独做方案 C（见项目备忘）。
 *
 * 已知的有意偏离（recipe 原文 → 本仓实现）：
 *  1. recipe 要求镜号从 `S01` 起；本仓该列是数值列（排序 / 求和 / 行号重排都依赖它），
 *     所以提示词里明确要求输出 `1、2、3` 这样的整数。
 *  2. recipe 只要求 Markdown 表格；本仓解析器 JSON 优先、Markdown 兜底，故额外补了一段
 *     「也可输出 JSON」的约定，并把列名钉死以保证表头能被解析器匹配上。
 */

import { resolveScriptSchemeId } from "@/constant/script-scheme";

export type StoryScriptCellValue = string | number;

/**
 * 一行分镜。表结构是**列驱动**的（不同预设列不同），所以这里是带索引签名的松散记录；
 * `shot_no` / `duration` 被所有预设共用，固化为必填以支撑行号重排与总时长统计。
 */
export type StoryScriptRow = {
    [key: string]: StoryScriptCellValue;
    /** 镜号，从 1 连续递增 */
    shot_no: number;
    /** 时长（秒） */
    duration: number;
};

export type StoryScriptColumn = {
    key: string;
    label: string;
    width: number;
    /** 数值列：右对齐、解析时取整数 */
    numeric?: boolean;
};

/** 行操作列上的「复制 X」按钮：取值列 + i18n 文案 key（位于 canvas.scriptNode.*）。 */
export type StoryScriptRowAction = {
    key: string;
    labelKey: string;
};

export type StoryScriptPresetId = "classic" | "storyboard";

/** 一行分镜能铺出的一条链路需要的两个提示词。 */
export type StoryScriptShotPrompts = {
    /** 生图提示词（落进链路里的文本节点 / 图片节点） */
    imagePrompt: string;
    /** 生视频提示词（落进链路末尾的视频节点） */
    videoPrompt: string;
};

/** 单镜重生成（「重生成本镜」）的输入：这一镜 + 它的上一镜 / 下一镜上下文。 */
export type StoryScriptRowTaskInput = {
    sourceText: string;
    prompt?: string;
    row: StoryScriptRow;
    /** 上一镜：用来保持人物站位 / 场景的连续性 */
    prev?: StoryScriptRow;
    /** 下一镜：避免重写后的这一镜与后一镜接不上 */
    next?: StoryScriptRow;
    characterRefs?: string;
    segmentSeconds?: unknown;
    /**
     * 与「每镜时长」配套的分段方式：`shot` = 这一镜自己就是成片（10/15 锁死 duration = N，5 秒是上限）；
     * 其余 = 与相邻镜合并成 N 秒（只要求别超过 N）。不传 = 不加时长说明，输出与改造前逐字一致。
     */
    mergeMode?: StoryScriptMergeMode | string | null;
    /**
     * **这一镜单独追加的剧情 / 修改要求**（用户在行上「加剧情重生成」时写的）。
     * 与 `prompt`（整表级别的补充要求）分开传，任务书里会写成独立一段，语义清楚得多。
     * 留空 = 不加这段，输出与改造前逐字一致。
     */
    extraPlot?: string;
    /**
     * **是否保持与上下镜头的「人物站位」一致性**。
     * 不传 / `true` = 沿用旧行为（要求 prev 的站位必须衔接）；传 `false` = 明确告诉模型
     * 站位可以重新安排（只要求剧情别冲突），用于「这一镜就是要换个机位 / 换边站」的场景。
     * 不传时输出与改造前逐字一致。
     */
    keepBlocking?: boolean | null;
    /**
     * **资产列的自定义要求**（角色 / 场景 / 道具 / 人物站位怎么写）。
     * 不传 / 空 = 只按预设说明写，任务书与改造前逐字一致。
     */
    assetPrompt?: unknown;
    /**
     * **分镜提示词的自定义要求**（分镜提示词 / 视频运动提示词 / 风格提示词怎么写）。
     * 不传 / 空 = 只按预设说明写，任务书与改造前逐字一致。
     */
    shotPrompt?: unknown;
    /**
     * **资产精简**（`metadata.scriptAssetMountMode = strict` 时传 true）：
     * 追加 `STORY_SCRIPT_ASSET_LEAN_HINT`，让模型别把群演 / 背景小物 / 备选场景写进资产列。
     * 不传 = 任务书与改造前逐字一致。
     */
    assetLean?: boolean;
};

export type StoryScriptPreset = {
    id: StoryScriptPresetId;
    columns: StoryScriptColumn[];
    systemPrompt: string;
    /** 行操作列上的复制按钮 */
    rowActions: StoryScriptRowAction[];
    /** 「发送到画布」优先取这一列的内容 */
    insertKey: string;
    /** 任务书构建器（`mergeMode` 决定「每段时长」按「每镜 N 秒」还是「多镜合计 N 秒」写） */
    buildTask: (input: { sourceText: string; prompt?: string; characterRefs?: string; segmentSeconds?: unknown; mergeMode?: StoryScriptMergeMode | string | null; assetPrompt?: unknown; shotPrompt?: unknown; assetDedupe?: boolean; assetLean?: boolean }) => string;
    /**
     * 单镜重生成任务书（「重生成本镜」用）：带上上一镜 / 下一镜上下文，要求模型只重写这一镜，
     * 进而保住「人物站位 / 场景 / 道具与上一镜一致」的连续性。
     */
    buildRowTask: (input: StoryScriptRowTaskInput) => string;
    /**
     * 「一键铺链路」用来从一行分镜里抽出图片/视频提示词。不同预设的列语义不同，所以下沉到预设。
     * 缺列时允许兜底拼接，但**不允许返回空串**（调用方靠空串判断这一行铺不出来）。
     *
     * `extras` 是「新建列」：风格提示词也可以活在自建列里（列名带「风格」），
     * 所以铺链必须把它一路传进来，否则那条列填了也白填。
     *
     * `options.directorScheme`：第四套铺链路时，末尾追加的风格行写成 `- **视觉风格：**…`
     *（与同套其它字段同一口径）；其它套仍是 `视觉风格：…`。
     *
     * `options.dropVideoStyle`：**视频提示词不追加风格行**（用户 2026-11-08 第 06 条）。
     * 脚本节点上选了风格模板时，风格由 `composeStyledPrompt` 在生成时拼到提示词尾部；
     * 视频节点里再抄一遍 `视觉风格：…` 就是两份，而且 H3 会把那段中文当旁白念出来。
     * 图片提示词**不受影响**（图片那边保留这一行，风格文字对出图有用）。
     */
    buildShotPrompts: (
        row: StoryScriptRow,
        extras?: readonly StoryScriptExtraColumn[] | null,
        options?: { directorScheme?: boolean; dropVideoStyle?: boolean },
    ) => StoryScriptShotPrompts;
    /**
     * 行内哪几列是「角色 / 资产名」：铺链路时拿这些值去和上游图片节点的标题匹配，只把命中的
     * 资产图连到该镜的图片节点上。留空表示「这一行不区分角色」，把全部素材图都连上。
     */
    assetKeys?: string[];
};

/**
 * 经典预设列（与剧集画布 text_node.py 同源，**并在其上补齐资产组**）。
 *
 * 剧集画布那张表只有角色卡两列（角色1 / 角色描述1、角色2 / 角色描述2）。本仓按同一「名 + 描述」
 * 两列一组的写法补出 **场景组**（场景 / 场景描述）与 **道具组**（道具 / 道具描述），再加一列
 * **人物站位**（`blocking`），让「场景图 / 道具图 / 站位图」也像角色图一样有据可依、可以按描述生成。
 * 顺序上把 角色组 → 场景组 → 道具组 排在一起（都是「资产组」），人物站位紧跟在角色动作之后。
 */
export const STORY_SCRIPT_CLASSIC_COLUMNS: StoryScriptColumn[] = [
    { key: "shot_no", label: "镜号", width: 56, numeric: true },
    { key: "duration", label: "时长", width: 60, numeric: true },
    { key: "visual_description", label: "画面描述", width: 210 },
    // 资产列（角色1 / 角色2 / 场景 / 道具）留宽一点：格子里除了文字还要放「按镜按资产」的图片缩略图 + 「+」。
    { key: "character_1", label: "角色1", width: 140 },
    { key: "character_description_1", label: "角色描述1", width: 260 },
    { key: "character_2", label: "角色2", width: 140 },
    { key: "character_description_2", label: "角色描述2", width: 260 },
    // 角色音色描述（用户 2026-11-23 第 04 条 / 2026-12-04 补五要素）：这一镜**每个角色**的声音长什么样，
    // 必须写全「性别、年龄、音色、语调、语速」，写成 `角色名：…`（多个用 `｜` / 换行分隔）。
    // 铺视频链路时按角色名查这一格，把描述追加进「【资产锁定】」的人物行与音色参考行。
    // ⚠️ 它**不是资产列**（不在 `SCRIPT_ASSET_COLUMN_SPECS` 里）：不出图、不挂图位、不进提示词正文。
    { key: "character_voice", label: "角色音色描述", width: 300 },
    { key: "scene", label: "场景", width: 150 },
    { key: "scene_description", label: "场景描述", width: 220 },
    { key: "prop", label: "道具", width: 150 },
    { key: "prop_description", label: "道具描述", width: 200 },
    { key: "shot", label: "景别", width: 120 },
    { key: "character_action", label: "角色动作", width: 190 },
    { key: "blocking", label: "人物站位", width: 230 },
    // 人物站位描述（用户 2026-11-23 第 06 条）：`blocking` 是「谁在画面哪侧」的短句（还要拿去匹配站位图资产），
    // 这一列是同一件事的**完整展开**：空间底子 → 每个人在哪、朝哪、手里拿什么 → 机位轴线 → 门窗方位。
    // 铺视频链路时整段写进视频节点提示词的「【人物站位】」块（在镜头内容上面，合并镜头会先整合去重）。
    // ⚠️ `blocking` 会生成「站位图」资产；这一列**不是资产列**（不在 `SCRIPT_ASSET_COLUMN_SPECS` 里）：
    // 它只当文本用，不出图、不挂图位、不参与按名匹配。
    { key: "blocking_detail", label: "人物站位描述", width: 330 },
    { key: "emotion", label: "情绪", width: 150 },
    { key: "scene_tags", label: "场景标签", width: 150 },
    { key: "lighting_mood", label: "光影氛围", width: 170 },
    { key: "sound", label: "音效", width: 160 },
    { key: "dialogue", label: "对白", width: 170 },
    // 风格提示词：这一镜的影像风格（影调 / 质感 / 参考片种）。铺链路时会拼在图片 / 视频提示词末尾。
    // 位置放在两列提示词**之前**：它是「写提示词时要用到的东西」，跟在 440px 的长列后面没人找得到。
    { key: "style_prompt", label: "风格提示词", width: 230 },
    { key: "shot_prompt", label: "分镜提示词", width: 440 },
    { key: "video_motion_prompt", label: "视频运动提示词", width: 440 },
];

/** 兼容旧引用：默认预设（classic）的列。 */
export const STORY_SCRIPT_COLUMNS = STORY_SCRIPT_CLASSIC_COLUMNS;

export const STORY_SCRIPT_ROW_KEYS = STORY_SCRIPT_CLASSIC_COLUMNS.map((column) => column.key);

/**
 * 「视频分镜脚本」列（列名与顺序在 recipe 的【输出格式要求】基础上，按本仓需要补了资产组：
 * 场景 / 场景描述、道具 / 道具描述、人物站位——这三处是本仓有意偏离 recipe 的地方，见文件头）。
 */
export const STORY_SCRIPT_STORYBOARD_COLUMNS: StoryScriptColumn[] = [
    { key: "shot_no", label: "镜号", width: 56, numeric: true },
    { key: "duration", label: "时长", width: 60, numeric: true },
    { key: "shot", label: "景别", width: 110 },
    { key: "visual_description", label: "画面描述", width: 300 },
    { key: "key_visual", label: "关键视觉", width: 220 },
    // 与 classic 同义：这一镜的影像风格。storyboard 没有独立的分镜提示词列，风格直接落在画面描述上，
    // 所以紧跟在「关键视觉」后面（画面 → 关键视觉 → 风格，读起来是一句话）。
    { key: "style_prompt", label: "风格提示词", width: 230 },
    // 资产列同样留宽，理由见 classic 列表（要装下缩略图 + 「+」）。
    { key: "scene", label: "场景", width: 150 },
    { key: "scene_description", label: "场景描述", width: 220 },
    { key: "prop", label: "道具", width: 150 },
    { key: "prop_description", label: "道具描述", width: 200 },
    { key: "character_action", label: "主体动作", width: 200 },
    { key: "blocking", label: "人物站位", width: 210 },
    // 与 classic 同义：人物站位的完整展开（空间底子 + 每个人位置朝向 + 机位轴线）。
    { key: "blocking_detail", label: "人物站位描述", width: 330 },
    // 与 classic 同义：这一镜每个角色的音色（五要素齐全的 `角色名：…`）。storyboard 没有角色列，
    // 所以这一格**必须带名字**，铺视频链路才查得到是谁的声音。
    { key: "character_voice", label: "角色音色描述", width: 300 },
    { key: "camera_movement", label: "镜头运动", width: 260 },
    { key: "dialogue", label: "台词/旁白", width: 180 },
    { key: "sound", label: "音效/配乐", width: 170 },
    { key: "transition", label: "转场方式", width: 140 },
    { key: "emotion", label: "情绪关键词", width: 150 },
];

export const DEFAULT_STORY_SCRIPT_PROMPT = "根据我上传的剧本生成一个完整的故事脚本";

/**
 * 「角色音色描述」的**写法骨架**（用户 2026-11-23 第 05 条；2026-12-04 钉死五要素）。
 *
 * 🔴 这是**格式**，不是文案：三段范例只示范「怎么写」，描述文字必须按该角色在这部戏里的
 * 年龄 / 性别 / 身份 / 健康状况 / 口音现写，**禁止照抄范例原句**。照抄的结果是全剧所有角色
 * 共用同一把嗓子 —— 比不写还糟（用户 2026-11-23 晚点名：「仅参考其模板格式，别照抄文字内容」）。
 *
 * 分号前必须写全五要素：性别 → 年龄 → 音色 → 语调 → 语速；分号后写情绪 / 情境变化。
 * 缺「语调」或只写一句「温和中年女声」= 不合格。
 */
export const STORY_SCRIPT_VOICE_FORMAT_SKELETON =
    "`性别<男/女/…>，年龄<年龄段>，音色<质感/共鸣>，语调<抑扬/轻重/尾音走向>，语速<快慢节奏>；<情境A>时<声音具体怎么变>，<情境B>时<声音具体怎么变>`（一句话；前半段五要素必写齐全，后半段写情绪层）";

/** 三段**写法**范例。🔴 只示范五要素齐全的颗粒度与结构，禁止原句照抄。 */
export const STORY_SCRIPT_VOICE_REFERENCE_EXAMPLES = [
    "性别男，年龄二十多岁，音色清亮温润带一点唱歌式共鸣，语调哄人时尾音上扬带笑意、认真时下压，语速中等偏快；哄人时尾音上扬带笑意，认真时会把声音压低、放慢半拍。",
    "性别女，年龄二十出头，音色干净偏薄、中低音区略带气声，语调句尾轻而略上扬，语速病中偏慢；力气不足时气息会断在字与字之间，压住情绪时声音发紧、接近气音。",
    "性别男，年龄四十岁上下，音色温厚低沉，语调重音落在句首、句尾自然下沉，语速偏慢；传达坏消息时会先停顿半拍再放轻音量，说中文带轻微美式英语口音。",
];

/** 上面三段范例的缩进列表形态（多套提示词共用，避免各自 map 一遍）。 */
export const STORY_SCRIPT_VOICE_REFERENCE_BULLETS = STORY_SCRIPT_VOICE_REFERENCE_EXAMPLES.map((line) => `  - ${line}`).join("\n");

/**
 * 范例块的**统一说明行**：先说清「这是格式」，再贴三条范例，末尾再钉一遍禁令。
 *
 * 🔴 两处「禁止照抄」不能省：只在开头提一句，模型很容易把范例当候选文案挑一条填进去
 * （实测复现）；前后各钉一次才稳。所有插入点都用这一份，别各写各的。
 */
export const STORY_SCRIPT_VOICE_REFERENCE_BLOCK = `格式骨架：${STORY_SCRIPT_VOICE_FORMAT_SKELETON}。下面三条是**写法范例**（🔴 只示范结构与颗粒度，**禁止照抄原句**；每个角色必须按他/她自己的年龄、性别、身份、身体状况、口音重新写；**性别、年龄、音色、语调、语速五要素缺一不可**）：
${STORY_SCRIPT_VOICE_REFERENCE_BULLETS}
🔴 严禁把上面任何一条范例的整句或半句原样搬进表格；所有角色都用同一段范例文字 = 不合格。同一个角色的写法可以在全表复用，但不同角色之间必须听得出差别。只写「温和中年女声，语速偏慢」而漏掉语调 / 音色质感 = 不合格。`;

/**
 * 「人物站位描述」的**写法骨架**（用户 2026-11-23 第 06 条）。
 *
 * 这一列是 `blocking`（人物站位，短句，还要拿去匹配站位图资产）的**完整展开**：
 * 空间底子 → 固定物件 → 每个角色在哪朝哪拿什么 → 机位轴线 → 门窗方位。
 * 🔴 与音色那份同理：骨架管「怎么写」，范例只示范「写到多细」，**禁止照抄范例里的人和场地**。
 */
export const STORY_SCRIPT_BLOCKING_FORMAT_SKELETON =
    "`<场景类型>，<日/夜>，<主要家具与朝向、贴哪面墙>；<光源从哪来、落在哪>。<人物A>：画面<左/右/中>、<前/中/后景>，<身体朝向>，<脸朝哪>，<手里的东西或正在做的动作>。<人物B>：同上。<机位轴线方向>，始终 <谁在画面左 / 谁在画面右>；<越肩/反打方向>；<门、窗在哪面墙>。`（写成一整段连贯文字，不要拆成 5 行清单。同场景承接上一镜时：段首写「承接上一镜，轴线仍为…」；未移动的人写「仍在…」；移动的人写「从…移到…」。🔴 全程不写长相与穿着 —— 角色长相和这套衣服已由资产图锁定）";

/** 一条**写法**范例（用户 2026-11-23 原话）。🔴 只示范颗粒度，禁止照抄其中的人名 / 场地。 */
export const STORY_SCRIPT_BLOCKING_REFERENCE_EXAMPLES = [
    "病房内景，日，病床横置，床头在画面左、紧靠窗，窗外厚密的树冠把碎金阳光漏在被面和床尾地板上；床头柜贴着床头左侧，柜面放着水杯、抽纸和台灯。姜稚雅半靠在枕头上，头在画面左，上身朝右，脸转向画面左，薄被盖到胸口，右手垂在床沿。约翰医生站在床头柜与床之间的画面左侧，右手攥着检查报告，面朝她，视线向下。机位轴线沿病床横轴，始终医生在画面左、姜稚雅在画面右；越她右肩拍医生，反打从医生身后拍她；门在画面左后方的墙上。",
];

export const STORY_SCRIPT_BLOCKING_REFERENCE_BULLETS = STORY_SCRIPT_BLOCKING_REFERENCE_EXAMPLES.map((line) => `  - ${line}`).join("\n");

/**
 * 范例块的统一说明（先骨架、再范例、末尾再钉一次禁令）。
 *
 * 🔴 结尾那句同样不能省：只写开头时模型会把范例当候选文案整段搬走（音色那份踩过同一个坑）。
 */
/**
 * 同场景「轴线锁定 + 站位差分」硬规则（中文）。
 *
 * 🔴 只用于**整段剧情 / 分镜表站位列**的生成与重写（整表、加剧情、风格要点），
 * **不要**塞进单段视频提示词——每组成片提示词独立，模型看不到其它视频节点的「上一镜」。
 */
export const STORY_SCRIPT_BLOCKING_AXIS_DIFF_RULES_ZH = `🔴 **同场景轴线锁定 + 站位差分（强制；输出整段剧情站位时遵守）**：
1. **轴线锁定**：同一 \`scene\`（场景名）下的连续镜头，第一镜必须写死机位轴线「始终 谁在画面左 / 谁在画面右」；后续镜只用一句短话点明「轴线仍为…」，**不要把第一镜的左右归属整段再抄一遍**。景别、越肩、反打可以变，**左右归属禁止悄悄对调**。
2. **空间底子只写一次**：家具朝向、光源方向、门窗所在墙面只在本场**第一镜**写全；同场景后续镜不要复述家具、光源、门窗，只写人物相对上一镜的位置与动作变化。
3. **\`blocking\` 差分写法**：这一列只写一句短的。无人移动则写「仍：…（左右归属与上一镜相同）」；有人移动则写「从…移到… / 起身走向…」，禁止只丢一个全新坐标却不交代怎么过去。人物移动必须写清起点→终点。**禁止把「人物站位描述」整段抄进「人物站位」，同一句不要在一格里出现两次。**
4. **\`blocking_detail\` 差分写法**：本场第一镜写完整段（约 150～260 字）。后续镜段首只写「承接上一镜」，然后只写这一镜变化了的站位；没有人移动就写「人物站位与上一镜相同」。不要把上一镜的空间底子、人物位置再完整复述一遍。同场景相邻镜禁止人物左右对调或瞬移。
5. **换边例外**：只有剧情明确要求换边 / 换机位轴线时才改轴线，且必须在站位里写明换边原因；否则一律锁轴。`;
/** 同场景轴线锁定 + 站位差分（英文，嵌进 classic system prompt）。 */
export const STORY_SCRIPT_BLOCKING_AXIS_DIFF_RULES_EN = `🔴 **Same-scene axis lock + differential blocking (mandatory)**:
1. **Axis lock**: For consecutive shots sharing the same \`scene\` name, shot 1 of that scene must declare the camera axis as "always who is screen-left / who is screen-right"; later shots only add a short "轴线仍为…" and **must not copy the first shot's left/right sentence again**. Shot size, OTS and reverse angles may change; **do not silently flip sides**.
2. **Spatial base once**: Furniture orientation, light direction, and which wall holds doors/windows are written in full only on the **first shot of that scene**. Later shots in the same scene must not restate furniture, light or doors; only character changes versus the previous shot.
3. **Differential \`blocking\`**: This column stays one short sentence. If nobody moves, write "仍：…" keeping the same left/right ownership; if someone moves, write "从…移到… / 起身走向…". Never drop a brand-new coordinate without saying how they got there. **Do not paste the full blocking_detail into blocking, and do not write the same sentence twice inside one cell.**
4. **Differential \`blocking_detail\`**: The first shot of a scene writes the full paragraph (~150-260 Chinese characters). Later shots open with "承接上一镜" and only describe what changed; if nobody moved, write "人物站位与上一镜相同". Do not reprint the previous shot's room and positions. No silent side-swaps or teleports between adjacent same-scene shots.
5. **Axis-change exception**: Only change the axis when the plot explicitly requires a side switch / new camera axis, and state the reason in the blocking text; otherwise keep the lock.`;

export const STORY_SCRIPT_BLOCKING_REFERENCE_BLOCK = `格式骨架：${STORY_SCRIPT_BLOCKING_FORMAT_SKELETON}
下面是一条**写法范例**（🔴 只示范颗粒度与信息量，**禁止照抄原句**；场景、家具、人物一律换成本镜自己的）：
${STORY_SCRIPT_BLOCKING_REFERENCE_BULLETS}
🔴 严禁把范例里的「病房 / 病床 / 姜稚雅 / 约翰医生」等具体内容搬进无关镜头；范例只用来看「要写到多细」。同一个场景里，空间底子（家具朝向、光源、门窗、机位轴线）只在本场第一镜写全；后续镜只写承接和人物变化，不要把上一镜的站位原文再抄一遍。一格里同一句话只写一次。
${STORY_SCRIPT_BLOCKING_AXIS_DIFF_RULES_ZH}`;

/**
 * 表格横向宽度的放大倍数（用户 2026-10-19 要求「分镜表的横向宽度增宽 1 倍」）。
 *
 * 为什么是「放大每一列」而不是「把节点拉宽」：节点的自动适配有 2200px 封顶
 * （`AUTO_SIZE_MAX_WIDTH`），拉宽节点只会让它更早顶到上限、屏幕外溢出；而列宽翻倍是
 * 每一格真的变宽 —— 一句话不再被挤成三行窄条，读一镜不用来回横滚找列。
 *
 * ⚠️ 这是**显示**口径，只作用于 `resolveStoryScriptDisplayColumns`：解析 / 导出 / 任务书
 * 都不看 `width`，所以别把它挪进 `STORY_SCRIPT_CLASSIC_COLUMNS` 的声明里（会变成数据口径）。
 */
export const STORY_SCRIPT_COLUMN_WIDTH_SCALE = 2;

/**
 * 「简洁版」隐藏的列。按 key 判、不按列名 —— 两个预设对同一列的叫法不同
 * （如 `character_action` 在 classic 叫「角色动作」、storyboard 叫「主体动作」），
 * 而 storyboard 压根没有 `scene_tags` / `lighting_mood`，过滤时自然就滤不到，不用分支。
 *
 * 留下扫表要用的短列：镜号、时长、角色、场景、道具、景别、对白，以及分镜 / 视频提示词。
 * 描述、站位展开、音色、音效、风格这些长列只藏显示，行数据仍在。
 */
export const STORY_SCRIPT_COMPACT_HIDDEN_KEYS: readonly string[] = [
    "visual_description",
    "character_description_1",
    "character_description_2",
    "character_voice",
    "scene_description",
    "prop_description",
    "character_action",
    "blocking",
    "blocking_detail",
    "emotion",
    "scene_tags",
    "lighting_mood",
    "sound",
    "style_prompt",
    "key_visual",
    "camera_movement",
    "transition",
];

export function isStoryScriptCompactHiddenColumn(key: string): boolean {
    return STORY_SCRIPT_COMPACT_HIDDEN_KEYS.includes(String(key || ""));
}

/**
 * 表格**实际渲染**的列：简洁版先滤掉描述类长列，再把列宽放大 `STORY_SCRIPT_COLUMN_WIDTH_SCALE` 倍。
 *
 * 只用在渲染 / 算表宽 / 自动适配签名上；行数据、编辑、导出、铺链仍走完整的 `columns`
 * （隐藏只是「不显示」，不是「删掉」）。
 */
export function resolveStoryScriptDisplayColumns(columns: readonly StoryScriptColumn[], compact?: boolean): StoryScriptColumn[] {
    const list = columns || [];
    const keys = new Set(list.map((column) => column.key));
    const visible = compact
        ? list.filter((column) => {
              // 没有独立提示词列的预设，画面描述和镜头运动就是这一镜的正文，简洁版仍要留着。
              if (column.key === "visual_description" && !keys.has("shot_prompt")) return true;
              if (column.key === "camera_movement" && !keys.has("video_motion_prompt")) return true;
              return !isStoryScriptCompactHiddenColumn(column.key);
          })
        : list;
    return visible.map((column) => ({ ...column, width: Math.round(column.width * STORY_SCRIPT_COLUMN_WIDTH_SCALE) }));
}

/** 经典预设的 system prompt（与剧集画布同源，保留其表风格、时长、括号分段等全部约束）。 */
export const STORY_SCRIPT_SYSTEM_PROMPT = `# Freezone Story Script Generator

You generate a structured story-script table from an uploaded script excerpt.

## Goal
- Turn the source script into a complete, production-oriented story script.
- Output rows that are directly usable by downstream image and video nodes.
- Keep the result cinematic, concrete, and structured.

## Requirements
1. Break the story into clear numbered shots with sequential \`shot_no\`, starting from 1.
2. Each row must include all schema fields. Do not omit fields.
3. Prefer concrete visual language over vague abstraction. Every shot should feel filmable.
4. Dialogue must be copied verbatim from the source when the source already contains dialogue. Do not rewrite, polish, correct, synonym-replace, add, or remove any word. If a line must span shots, split only at punctuation. If the remainder is only 4 or 5 characters, keep the whole line on the previous shot. Output \`无\` only when the source has no dialogue for that shot.
5. If a field has no meaningful content, prefer \`无\` instead of vague placeholders.
6. Keep all fields in Simplified Chinese except technical tokens when naturally needed.
7. Fill \`scene\` (场景) / \`scene_description\` (场景描述) / \`prop\` (道具) / \`prop_description\` (道具描述) / \`blocking\` (人物站位) with concrete, filmable content; use \`无\` only when the shot genuinely has no such object.
8. Reuse the exact same \`scene\` name across rows filmed in the same location, and the same \`prop\` name for the same object, so downstream assets can be matched by name.
9. \`blocking\` must describe where each character is in frame and their relation to each other, the environment and the props; keep it consistent with the previous row.
10. Output only structured data matching the schema. Do not wrap with markdown.

## Table style target
- The result should resemble a production storyboard table, not a prose summary.
- \`visual_description\` should describe one clear beat of action or state, usually in one concise sentence.
- \`shot\` should use concise combinations like \`近景 / 特写\`, \`中景 / 仰视\`, \`全景 / 俯视远景\`.
- \`emotion\` should be compact and specific, often 2-3 short phrases joined by \`、\`.
- \`scene_tags\`, \`lighting_mood\`, \`sound\` should all be concrete and film-facing.
- \`character_1\` should prefer a stable role identifier if inferable, such as \`沈昭昭_现代\` or \`沈昭昭_古装\`.
- \`character_description_1\` should prefer bracketed character-card format, e.g. \`[沈昭昭_现代: 28岁女性，面色苍白，神情疲惫，身穿现代简约职业装……]\`.
- \`character_voice\` (角色音色描述) describes **how each character in this shot sounds**. Every entry **must** spell out all five: **gender / age / timbre / intonation / pace**, then how the voice shifts with emotion — written as \`角色名：音色描述\`, several characters joined by \`｜\` (format only: \`角色名：<voice description>｜角色名：<voice description>\`). Keep one character's voice words **identical across rows**; write \`无\` when nobody speaks in this shot.
- Match the depth of a professional voice brief. Format skeleton: \`gender <…>, age <…>, timbre <texture>, intonation <rise/fall/tail>, pace <rhythm>; when <situation A> the voice <how it changes>, when <situation B> …\`. Missing any of the five (especially intonation) is a failure. The three lines below are **style samples**: 🔴 learn only their structure and granularity, **never copy their wording** — write every character's description from scratch from that character's own age, gender, role, health and accent:
${STORY_SCRIPT_VOICE_REFERENCE_BULLETS}
🔴 Copying any sample sentence (or half of one) into the table is a failure; two different characters must never end up with the same voice wording; a one-liner like "温和中年女声，语速偏慢" without intonation/timbre detail is also a failure.
- \`scene\` should be a short, stable location name (e.g. \`深夜办公室\`, \`盛唐宫殿·内\`), reused verbatim wherever the same place appears.
- \`scene_description\` should describe the location concretely enough to be used directly as an image-generation prompt.
- \`prop\` should name **only the key object(s) this shot really depends on**, at most **3 per shot**, joined by \`、\` when several; \`prop_description\` describes their look, material and state.
- 🔴 Every prop you list becomes **its own generated asset image**. One-off tableware, ornaments, tissues, packaging and background clutter must **not** go into \`prop\` — describe them in one clause inside \`visual_description\` instead (that column feeds the shot prompt, so the frame still shows them); \`prop_description\` only adds their material / state detail. Write \`无\` when the shot has no key prop.
- 🔴 Name **whole objects, not their parts**: one object together with its parts / accessories / contents counts as **one** prop (\`手机、手机壳、屏幕\` → just \`手机\`; \`自行车、车把、车座、车轮\` → just \`自行车\`). Never split one physical object into several prop entries.
- 🔴 **One prop = one identical name across the whole table.** If the same bowl appears in shot 2 and shot 7, write the exact same string in both — never \`面碗\` in one row and \`青花瓷面碗\` in another, and never put quantities in the name (\`两杯茶\` → \`茶\`). Each distinct spelling becomes a **separate generated image**.
- 🔴 **Only props that recur across shots are worth generating**: a prop that appears in a single shot and carries no story weight belongs in \`visual_description\`, not \`prop\`.
- \`blocking\` should read like a floor plan in words: left / right / centre, foreground / midground / background, facing direction, and how far apart the characters are.
- \`style_prompt\` describes the image style for this shot — film stock / colour grade / texture / grain / reference genre or director. Keep it identical across shots in the same scene, and write \`无\` when no particular style is needed.

## Duration guidance
- Split the source into shots at a fixed density of **4 shots per 15 seconds** (15s = 4 shots, 30s = 8 shots, 60s = 16 shots).
- Most rows should fall in the 3-5 second range; never write 1-2 second fragments just to hit a count.
- Keep the pacing readable and dramatic rather than mechanically uniform.

## Prompt formatting rules
\`shot_prompt\` must be image-generation friendly and must be written as a chained bracket structure using \` + \` separators.

Preferred order for \`shot_prompt\`:
1. \`[画面构图：景别、机位、视角、构图关系]\`
2. \`[角色卡/主体描述：如果存在角色1，尽量直接复用或轻改 character_description_1 的角色卡格式；如果没有角色，则写主体/核心对象描述]\`
3. \`[主体/人物空间与互动关系：谁在前景、谁在中景、谁与什么环境或道具发生关系]\`
4. \`[极具体的微表情、主体状态或关键视觉信息：必须具体到眼神、嘴角、肢体紧张度、服饰状态、伤痕、汗水、血迹、视线方向等可见细节]\`
5. \`[明确的场景环境元素与前景/背景道具：办公室、宫殿、屏风、龙椅、电脑蓝光、飞尘、门缝光等]\`
6. \`[光影几何与大气效果：主光方向、冷暖色温、边缘光、雾气、逆光、顶光、体积光等]\`
7. \`[视觉风格/质感：写实电影感、纪实感、压抑冷感、盛唐史诗感等]\`
8. \`[技术参数：镜头焦段、光圈、景深、快门感、颗粒或解析度特征；这一段尽量不要省略]\`

Example style for \`shot_prompt\`:
- \`[画面构图：近景特写，平视机位] + [角色卡/主体描述：[沈昭昭_现代: 28岁女性，面色苍白，神情疲惫，身穿现代简约职业装]] + [主体/人物空间与互动关系：她独坐在办公桌前，电脑屏幕蓝光从侧前方打亮面部] + [极具体的微表情、主体状态或关键视觉信息：眼下发青，手指微颤，视线涣散，嘴唇微张] + [明确的场景环境元素与前景/背景道具：深夜办公室、电脑蓝光、散乱文件、冷掉的咖啡杯] + [光影几何与大气效果：冷蓝主调，屏幕侧光压住面部阴影，背景轻微灰雾感] + [视觉风格/质感：都市悬疑写实电影感] + [技术参数：85mm镜头，f/1.8，浅景深]\`

\`video_motion_prompt\` must focus on motion and should also use a chained bracket structure.

Preferred order for \`video_motion_prompt\`:
1. \`[明确的摄影机运镜轨迹与速度：必须写清推/拉/摇/移/跟/升/降/手持，以及快慢、力度和稳定性]\`
2. \`[主体极其具体的物理动作细节或状态变化：必须写清人物或主体具体怎么动，不要只写"情绪变化"]\`
3. \`[环境物理动态：风、雨、衣角、尘土、门帘、屏幕闪烁、火光、飞雪等]\`
4. \`[音效与氛围描述：环境声、器物声、呼吸声、脚步声、雷声等]\`
5. \`[对话台词与语气：有对白写具体台词与语气，没有就写无]\`
6. \`[时长：4.0s]\`

Example style for \`video_motion_prompt\`:
- \`[明确的摄影机运镜轨迹与速度：极慢速推进，镜头几乎贴着人物面部向前压近，稳定中带轻微呼吸感] + [主体极其具体的物理动作细节或状态变化：沈昭昭先是眼神失焦，随后瞳孔微缩，指尖在桌面轻轻抽动，喉结压抑地滚动一下] + [环境物理动态：屏幕冷光轻微闪烁，纸张边缘被空调风吹起，咖啡表面微微晃动] + [音效与氛围描述：急促的键盘声、连续的手机提示音、室内低频电流声] + [对话台词与语气：无] + [时长：4.0s]\`

## Quality bar
- Avoid generic outputs like \`人物站着\`, \`镜头推进\`, \`情绪复杂\`.
- Prefer highly specific physical action, facial detail, scene detail, and camera-language wording.
- Preserve story logic and character-state progression across rows.

## Character consistency
- Cast **every character who is visibly in frame**, including the ones who never speak in this shot.
  A silent character standing in the shot still belongs in the row — never drop them just because the
  dialogue belongs to someone else.
- When two distinct characters appear in one shot, fill \`character_2\` /
  \`character_description_2\` the same way as \`character_1\` / \`character_description_1\`.
- \`character_1\` is the character the shot is built around; \`character_2\` is the other key presence.
  If more than two appear, **put several names in one cell separated by \`、\`**
  (e.g. \`苏晚、阿杰、小雨\`) — every person in frame must be named in exactly one of the two cells.
- When a cell holds several names, write the matching description column as one entry per name:
  \`苏晚：28岁女性，黑色短发……｜阿杰：30岁男性，灰色卫衣……\` (names joined by \`｜\`, each a compact
  character card). Never write a single paragraph that only describes the first name.
- If the source declares a segment's assets as headers — \`【场景】…\` / \`【人物】…\` / \`【道具】…\` — that
  header is the author's cast list, not a suggestion: **every shot of that segment** must carry all of its
  characters (in \`character_1\` / \`character_2\`), the same \`scene\` name and all of its \`prop\` names.
  Splitting the segment into 3 shots only changes framing and action, never the cast list.
- Reuse the exact same character identifier across rows so the same person keeps one name.
- The same character must never switch names or appearance between consecutive shots.

## Scene & prop consistency
- Reuse the exact same \`scene\` name and \`prop\` name across rows whenever the location or the object is the same.
- \`scene_description\` / \`prop_description\` should stay stable across rows for the same place or object; only change the parts this shot actually changes (light, wear, damage).

## Blocking continuity (人物站位)
- Keep the previous row's \`blocking\` (人物站位) unless this shot's action explicitly moves a character.
- When a character moves, describe the change from the previous position, e.g. \`从右侧沙发起身，走向画面左侧窗边\`.
- Never silently teleport a character to a new position between two consecutive shots of the same scene.
- \`blocking_detail\` (人物站位描述) is the long-form version of \`blocking\`, used as the video prompt's staging block. On the **first shot of a scene** write: room type + day/night + main furniture and which wall it hugs + where the light falls; then **each character**: frame side / depth (foreground-midground-background) / body facing / face direction / what they hold or are doing; then the **camera axis** (who always stays screen-left vs screen-right), over-the-shoulder and reverse angles, and where the doors and windows are. One flowing paragraph of ~150-260 Chinese characters, **not** a bullet list. Later shots in the same scene only write the continuation and what changed; do not reprint that full paragraph. 🔴 Never describe face, hair, skin, build or clothing here: the character assets already lock the look and the outfit, and repeating them makes the model fight its own reference images. Skeleton: ${STORY_SCRIPT_BLOCKING_FORMAT_SKELETON}
  The line below is a **style sample**: 🔴 learn only its granularity, **never copy its room, furniture or names** — write this shot's own staging at the same level of detail:
${STORY_SCRIPT_BLOCKING_REFERENCE_BULLETS}
  🔴 Write the spatial base (furniture, light, doors/windows, camera axis) in full only on the first shot of a scene. Later shots only note continuity and character changes; do not copy the previous blocking paragraph again. Do not repeat the same sentence inside one cell.
${STORY_SCRIPT_BLOCKING_AXIS_DIFF_RULES_EN}`;

/** JSON 输出契约（本仓无 pydantic 结构化输出，改用显式 JSON 约定 + 客户端解析）。 */
export const STORY_SCRIPT_JSON_CONTRACT = `## Output format (strict)
Output one JSON object and nothing else — no markdown fence, no explanation:
{
  "title": "故事脚本标题",
  "rows": [
    {
      "shot_no": 1,
      "duration": 3,
      "visual_description": "…",
      "character_1": "…",
      "character_description_1": "…",
      "character_2": "…",
      "character_description_2": "…",
      "character_voice": "…",
      "scene": "…",
      "scene_description": "…",
      "prop": "…",
      "prop_description": "…",
      "shot": "…",
      "character_action": "…",
      "blocking": "…",
      "blocking_detail": "…",
      "emotion": "…",
      "scene_tags": "…",
      "lighting_mood": "…",
      "sound": "…",
      "dialogue": "…",
      "style_prompt": "…",
      "shot_prompt": "…",
      "video_motion_prompt": "…"
    }
  ]
}
\`shot_no\` 和 \`duration\` 必须是整数（不要写 "2-5"、"3秒"）；其余字段一律字符串，缺失时写 \`无\`。
如果源稿与要求不完全一致（镜数 / 镜号对不上、缺少某些字段）：**不要反问、不要返回空 \`rows\`** —— 按源稿实际镜数生成完整表格，\`shot_no\` 从 1 起连续递增，把这一句疑问写进 \`title\` 尾部（例如 \`（按源稿 31 镜生成）\`）。`;

const STORY_SCRIPT_COMMON_RULES = [
    "输出字段必须覆盖：镜号、时长、画面描述、角色1、角色描述1、角色2、角色描述2、角色音色描述、场景、场景描述、道具、道具描述、景别、角色动作、人物站位、人物站位描述、情绪、场景标签、光影氛围、音效、对白、风格提示词、分镜提示词、视频运动提示词。",
    "如果用户给了额外要求，也必须一起遵守。",
    "请严格按照影视制片表格思路输出，不要输出散文摘要。",
    "请让分镜提示词和视频运动提示词都采用括号分段 + 号连接的格式。",
    "缺失对白时写 `无`。",
    "🔴 对白保真：源剧本中已经出现的对白 / 台词必须逐字复制到 `dialogue`（或 `台词/旁白`）列，保留原有汉字、数字、否定词、数量词和关键名词；不得润色、改写、纠错、同义替换、补写或删减。拆镜头时只在标点处切开原句，每个字词必须与原句一致、顺序不变。一句拆完后若只剩 4～5 个字，整句留在前一镜，不要拆到下一镜，也不要补写新台词。无法确定归属时原句仍要保留。只有源文没有对应对白时才可写 `无`。",
    "分镜提示词必须像高质量图像生成提示词，视频运动提示词必须像高质量视频运动提示词，而不是简单一句概括。",
];

/**
 * 「参考风格要点」分三段：公共 / 分镜提示词 / 资产。
 *
 * 分段不是为了排版，而是为了让「自定义提示词」能**整段替换**其中一路：
 * 用户设了「分镜提示词」自定义要求 → 省掉 SHOT 段；设了「资产」→ 省掉 ASSET 段。
 * ⚠️ 拼回去（`["参考风格要点：", ...COMMON, ...SHOT, ...ASSET].join("\n")`）必须与改造前**逐字一致**，
 * 否则所有「不传自定义 = 与老版本相同」的探针都会红。
 */
const STORY_SCRIPT_STYLE_HINT_COMMON = [
    "- 镜号连续递增",
    "- 单镜时长以任务里的「时长要求」为准；没特别指定时按「每 15 秒 4 个镜头」（每镜 3~4 秒），绝不写 1~2 秒的碎镜",
    "- 景别写法类似 `近景 / 特写`、`中景 / 仰视`",
    "- 角色描述尽量写成 `[角色ID: ...]` 形式",
    "- 「角色音色描述」写这一镜每个角色**听起来是什么声音**，**必须写全五要素：性别、年龄、音色、语调、语速**（再加口音 / 情绪色彩），写成 `角色名：音色描述`（多个用 `｜` 分隔，格式即 `角色名：<音色描述>｜角色名：<音色描述>`）；同一个角色的音色用词在多镜里保持一致；这一镜没人说话就写 `无`",
    `- 🔴 「角色音色描述」前半段五要素（性别 / 年龄 / 音色 / 语调 / 语速）缺一不可，后半段写到「**情绪变化时声音怎么变**」；不要只写一句「温和中年女声，语速偏慢」。${STORY_SCRIPT_VOICE_REFERENCE_BLOCK}`,
    `- 🔴 「人物站位描述」是「人物站位」那一格的**完整展开**（「人物站位」仍要写一句短的，它还要拿去匹配站位图资产）：本场第一镜写场景类型 + 日/夜 + 主要家具与朝向 + 光源 → 每个角色的画面位置 / 前后景 / 身体朝向 / 脸朝哪 / 手里的东西或正在做的动作 → 机位轴线与越肩、反打方向 → 门窗在哪面墙。写成一整段连贯文字（约 150～260 字），不要拆成清单。同场景后续镜只写承接和变化，不要把上一镜站位再抄一遍。🔴 **禁止写长相与穿着**（发型、脸型、五官、肤色、身材、服装、配饰、妆容都不要写）—— 角色长相和这套衣服已经由分镜提示词开头的资产图锁定，站位里再写一遍会和资产图打架。${STORY_SCRIPT_BLOCKING_REFERENCE_BLOCK}`,
    "- 🔴 **同一个造型必须用完全一致的角色名；同一个人换了衣服 / 造型，就写成 `角色名（造型）`**（`叶辰（便服）` 家里、`叶辰（校服）` 学校、`叶辰（西服）` 正式场合）。角色名就是资产键 —— 同名不同造型不加括号区分，后面所有镜头都会被套成同一套衣服。括号里只写造型词本身（两三个字：`便服` / `校服` / `西服` / `睡衣` / `礼服`），同一套造型在全表用同一个词，不要带描述",
    "- `（造型）` 只用来区分资产：台词的说话人只写本体名（`叶辰`）；**视频运动提示词里提到这个人时写全名 `叶辰（校服）`**，让每一镜的画面明确用哪套服装的资产；分镜提示词里可写本体名，服装交给角色描述列与参考图",
    "- 一镜里出现两个角色时，第二个填进角色2 / 角色描述2",
];

const STORY_SCRIPT_STYLE_HINT_SHOT = [
    "- 分镜提示词最好严格按 8 段写：构图、角色卡/主体描述、空间关系、微表情/状态、环境与道具、光影几何、视觉风格、技术参数",
    "- 如果存在角色1，分镜提示词第二段尽量直接使用或轻改角色描述1，不要换成模糊代称",
    "- 分镜提示词中的技术参数段尽量保留，不要省略",
    "- 视频运动提示词最好严格按 6 段写：运镜轨迹、主体动作、环境动态、音效氛围、对白语气、时长",
    "- 视频运动提示词里的主体动作必须是可见物理动作，不要只写情绪变化",
    "- 风格提示词写这一镜的影像风格（影调、质感、颗粒、参考片种/导演），同一场戏保持一致；不需要时写 `无`",
];

const STORY_SCRIPT_STYLE_HINT_ASSET = [
    "- 每一镜都要填「场景 / 场景描述 / 道具 / 道具描述 / 人物站位」，同一场景或同一道具在多镜里必须复用完全一致的名字",
    "- 🔴 道具列**只写这一镜真正依赖、且需要跨镜保持一致的关键道具**，**一镜最多 3 件**（多件用 `、` 分隔）；这一镜没有关键道具就写 `无`",
    "- 🔴 **道具列里每写一件，就会单独生成一张资产图**。餐具、摆件、纸巾、包装、背景小物这类用过就不再出现的次要道具**不要**写进道具列，改成在「画面描述」里一句话带过（这一列会进分镜提示词，画面才带得出来；道具描述只补材质与状态）—— 它们跟着画面一起生，不单独出图",
    "- 🔴 道具要写**完整器物**：一个物体连同它的零件、配件、内部小件算**一件**（`手机、手机壳、屏幕` → 只写 `手机`；`自行车、车把、车座、车轮` → 只写 `自行车`；`剑、剑鞘、剑穗` → 只写 `剑`）。是同一个整体的零件就不要拆成多件，更不要给零件单独起名",
    "- 🔴 **场景列按「地点」写，不按「房间 / 区域」拆**：同一栋房子、同一间公寓、同一家店里的客厅、餐厅、卧室、厨房、玄关、门口、走廊、阳台、楼梯口，**都属于同一个场景**，场景名统一写这处空间的名字（`林家老宅`、`苏晚的出租屋`、`老周面馆`），不要分别写成 `林家客厅` / `林家餐厅` / `林家玄关`。",
    "- 🔴 **场景列每多一个名字，就多生成一张场景图**。一处不大的空间（住宅、小店、办公室）用**一张**空镜图就够交代，拆成多张只会拿到几张长得差不多的图。",
    "- 这一镜拍的是这处空间里的哪一块（沙发区 / 餐桌旁 / 玄关柜前）写进「分镜提示词」「画面描述」，**不要**写进场景名；场景名只回答「这是哪儿」。",
    "- 只有**真的换了地点**（换住宅、换街区、室内转室外、换城市）才另起场景名。例外：同一地点里空间尺度明显不同的两处（一层大堂 vs 顶层天台、庄园室内 vs 花园），一张图交代不清时才分开命名。",
    "- 人物站位要写清谁在画面左侧 / 右侧 / 前景 / 后景、朝向、彼此的远近；除非这一镜人物确实移动，否则保持与上一镜一致",
    "- 人物移动时写清从上一位置到新位置的移动过程，不要让角色在两镜之间凭空换位",
    "- 🔴 同场景强制「轴线锁定 + 站位差分」：左右归属与上一镜一致；移动必须写「从…到…」；细则见上文「人物站位描述」硬规则",
];

const STORY_SCRIPT_STYLE_HINT = ["参考风格要点：", ...STORY_SCRIPT_STYLE_HINT_COMMON, ...STORY_SCRIPT_STYLE_HINT_SHOT, ...STORY_SCRIPT_STYLE_HINT_ASSET].join("\n");

/**
 * 「视频分镜脚本」system prompt。
 * 前段**原文照搬** recipe 的 `system_prompt`；后段是本仓补的输出约定（见文件头「已知的有意偏离」）。
 */
export const STORY_SCRIPT_STORYBOARD_SYSTEM_PROMPT = `你是一名资深分镜编剧兼导演，请基于创意大纲直接生成完整的分镜脚本。

你的输出就是最终分镜脚本，不要返回给另一个模型的提示词或操作说明。

最终输出必须包含以下结构化要素：
-【角色设定】你是一名资深分镜编剧兼导演，精通镜头语言、叙事节奏与视觉表达
-【任务目标】基于以下创意大纲，生成结构化的分镜脚本表格：[从上游创意大纲中提取的核心内容摘要]
-【输出格式要求】最终输出包含 Markdown 表格，每个镜头一行，列包含：镜号（S01起）、时长（精确到秒）、景别（远景/全景/中景/近景/特写/大特写）、画面描述（精确到可直接作为图片生成 prompt）、关键视觉、风格提示词、主体动作、镜头运动（推/拉/摇/移/跟/升/降/固定/手持+速度）、台词/旁白、音效/配乐、转场方式、情绪关键词
-【专业约束】总时长须与创意大纲一致；景别遵循"远→近→远"呼吸节奏，避免连续 3 个以上相同景别；镜头运动静动交替；画面连贯衔接无割裂感
-【质量标准】画面描述必须精确具体，包含主体/背景/道具/光线方向/色调氛围，禁止模糊笼统；完整参照创意大纲的核心信息和情绪弧线

## 本仓输出约定（必须遵守）
- 表头必须使用下列中文列名，且顺序一致：镜号、时长、景别、画面描述、关键视觉、风格提示词、场景、场景描述、道具、道具描述、主体动作、人物站位、人物站位描述、角色音色描述、镜头运动、台词/旁白、音效/配乐、转场方式、情绪关键词
- 输出 Markdown 表格；也可以改输出一个 JSON 对象：{"title":"标题","rows":[{…}]}，键名用上表列名对应的英文（shot_no / duration / shot / visual_description / key_visual / style_prompt / scene / scene_description / prop / prop_description / character_action / blocking / blocking_detail / character_voice / camera_movement / dialogue / sound / transition / emotion）
- 镜号用 1、2、3 这样的整数（不要写 S01）；时长用整数秒（不要写 3.5秒）
- 同一场景 / 同一道具在多镜里复用完全一致的名字；人物站位（blocking）只写一句短的：谁在画面左 / 右 / 前 / 后景、朝向与彼此远近，并保持与上一镜一致（人物确实移动时才改）。不要把人物站位描述整段抄进这一列，同一句不要写两遍
- 🔴 **人物站位描述**（blocking_detail）是「人物站位」的完整展开（那一格仍写一句短的，它还要匹配站位图资产）：本场第一镜写场景类型 + 日/夜 + 主要家具与朝向 + 光源 → 每个角色的画面位置 / 前后景 / 身体朝向 / 脸朝哪 / 手里的东西或正在做的动作 → 机位轴线与越肩、反打方向 → 门窗在哪面墙，写成一整段连贯文字（约 150～260 字），不要拆成清单。同场景后续镜不要再写满 150～260 字，只写「承接上一镜」和这一镜的站位变化。🔴 **禁止写长相与穿着**（发型、脸型、五官、肤色、身材、服装、配饰、妆容一律不写）：角色长相和这套衣服已由分镜提示词开头的资产图锁定，站位里重复描述会和资产图冲突。${STORY_SCRIPT_BLOCKING_REFERENCE_BLOCK}
- 🔴 **角色音色描述**（character_voice）写这一镜每个角色「听起来是什么声音」，**必须写全五要素：性别、年龄、音色、语调、语速**（再加口音 / 情绪色彩），必须写成 \`角色名：音色描述\`（多个用 \`｜\` 分隔，格式即 \`角色名：<音色描述>｜角色名：<音色描述>\`）；同一个角色的音色用词在全表保持一致；这一镜没人说话写 \`无\`
- 🔴 **角色音色描述**前半段五要素（性别 / 年龄 / 音色 / 语调 / 语速）缺一不可，后半段写到「情绪变化时声音怎么变」；不要只写一句「温和中年女声，语速偏慢」。${STORY_SCRIPT_VOICE_REFERENCE_BLOCK}
- 🔴 道具列**只写这一镜真正依赖、且需要跨镜保持一致的关键道具**，**一镜最多 3 件**（多件用 \`、\` 分隔），没有就写 \`无\`；**每写一件就会单独生成一张资产图** —— 餐具、摆件、纸巾、包装、背景小物这类次要道具不写进道具列，改用一句话写进「画面描述」（这一列会进分镜提示词，画面才带得出来），「道具描述」只补材质与状态
- 🔴 道具写**完整器物**：一个物体连同它的零件、配件、内部小件算**一件**（\`手机、手机壳、屏幕\` → 只写 \`手机\`；\`自行车、车把、车座、车轮\` → 只写 \`自行车\`），不要把同一个整体的零件拆成多件、也不要给零件单独起名
- 🔴 场景列**按地点写、不按房间拆**：同一栋房子 / 同一间公寓 / 同一家店里的客厅、餐厅、卧室、厨房、玄关、门口、走廊、阳台，都属于同一个场景，统一写这处空间的名字（\`林家老宅\`），不要写成 \`林家客厅\` / \`林家餐厅\` / \`林家玄关\`。**场景列每多一个名字就多生成一张场景图**，不大的空间一张空镜就够用；具体拍这个空间的哪一块写在「画面描述 / 分镜提示词」里。只有真的换了地点（换住宅、换街区、室内转室外）才另起场景名
- 某一格没有内容时写 \`无\``;

const STORY_SCRIPT_STORYBOARD_COMMON_RULES = [
    "输出必须是一张表格，一镜一行，列名与顺序严格按：镜号、时长、景别、画面描述、关键视觉、风格提示词、场景、场景描述、道具、道具描述、主体动作、人物站位、人物站位描述、角色音色描述、镜头运动、台词/旁白、音效/配乐、转场方式、情绪关键词。",
    "如果用户给了额外要求，也必须一起遵守。",
    "总时长须与创意大纲一致；景别遵循「远→近→远」呼吸节奏，避免连续 3 个以上相同景别。",
    "镜头运动要静动交替，并写清推/拉/摇/移/跟/升/降/固定/手持以及速度。",
    "画面连贯衔接，无割裂感。",
    "画面描述必须精确具体，包含主体/背景/道具/光线方向/色调氛围，且要精确到可直接作为图片生成 prompt。",
    "同一场景 / 同一道具在多镜里复用完全一致的名字；人物站位只写一句短的：谁在画面左 / 右 / 前 / 后景、朝向与彼此远近，并保持与上一镜一致（人物确实移动时才改）。不要把人物站位描述整段抄进这一列，同一句不要写两遍。",
    `人物站位描述（blocking_detail）本场第一镜写到「整个空间能照着摆出来」这一层：场景类型 + 日/夜 + 主要家具与朝向 + 光源 → 每个角色的画面位置 / 前后景 / 身体朝向 / 脸朝哪 / 手里的东西或正在做的动作 → 机位轴线与越肩、反打方向 → 门窗在哪面墙；写成一整段（约 150～260 字），不要拆成清单。同场景后续镜不要再写满这么长，只写「承接上一镜」和这一镜的站位变化。🔴 站位里**不写长相、不写穿着**（发型 / 五官 / 肤色 / 身材 / 服装 / 配饰 / 妆容）：这些已由资产图锁定，重复写会与资产图冲突。${STORY_SCRIPT_BLOCKING_REFERENCE_BLOCK}`,
    "道具写完整器物：一个物体连同它的零件 / 配件算一件（`手机、手机壳、屏幕` 只写 `手机`），不要把同一个整体的零件拆成多件。",
    "场景列按地点写、不按房间拆：同一栋房子 / 同一间公寓 / 同一家店里的客厅、餐厅、卧室、玄关、门口、走廊都算同一个场景，统一写这处空间的名字；场景列每多一个名字就多生成一张场景图，不大的空间一张空镜就够用，具体拍哪一块写进「画面描述」。只有真的换了地点才另起场景名。",
    "风格提示词写这一镜的影像风格（影调、质感、颗粒、参考片种/导演），同一场戏保持一致；不需要时写 `无`。",
    `角色音色描述必须写全性别、年龄、音色、语调、语速五要素，并写到「情绪变化时声音怎么变」；不要只写一句「温和中年女声，语速偏慢」。${STORY_SCRIPT_VOICE_REFERENCE_BLOCK}`,
    "缺失内容写 `无`。",
    "🔴 对白保真：源剧本已有的台词必须逐字写入「台词/旁白」列。拆镜头时只在标点处切开；剩下不超过 5 个字时整句留在前一镜，不要补写新台词。",
];

/**
 * 单镜模式下一镜的成片秒数（铺链 / 单镜建视频都走这里）。
 * - `10` / `15` = **锁定**：用户选了就生效，不管表格里 `duration` 写了几秒；
 * - `5` = **上限**：表里更短就按表里，超过 5 秒压到 5 秒（默认档的语义是「不超过」）；
 * - `none` = 完全按表里（1 ~ maxSeconds 秒）。
 *
 * `maxSeconds` 默认 20（老口径）；铺链路时传入所选模型的 `videoSecondsMaxFor`，
 * 避免模型能到 30/45 时仍被脚本域硬顶到 20。
 */
export function resolveStoryScriptShotSeconds(duration: unknown, segmentSeconds?: unknown, maxSeconds = 20): number {
    const cap = Math.max(1, Math.round(Number(maxSeconds) || 20));
    const target = storyScriptSegmentSecondsValue(segmentSeconds);
    const own = Math.max(1, Math.round(Number(duration) || 0));
    if (target >= 10) return Math.min(cap, target);
    if (target > 0) return Math.min(target, Math.max(1, Math.min(cap, own)));
    return Math.min(cap, own);
}

/**
 * 「这次该按几秒一段、几个镜头拆」——**拆镜密度的唯一换算入口**，三处任务书都读它。
 *
 * 为什么要单独收敛：密度以前是两个数算出来的（「每镜时长」÷「合并镜数」），
 * 默认 5 秒 + 每 4 镜就是 1.25 秒/镜 → 30 秒剧本被拆成十几个碎镜（2026-11-07 报障）。
 * 现在只有两种来源：
 * - 合并档（每 2/3/4/5 镜）→ 段长由 `resolveStoryScriptSegmentTargetSeconds` 定（会被节律抬回 15 秒）；
 * - 其余（单镜 5 秒档 / 按每段时长）→ 直接用固定节律「15 秒 4 镜」。
 * 返回 `null` = 这次不该谈密度（没设时长 / 单镜锁 10~15 秒 / 老调用不传 mergeMode）。
 */
function resolveShotDensity(
    segmentSeconds?: unknown,
    mergeMode?: StoryScriptMergeMode | string | null,
): { segmentTarget: number; perSegment: number } | null {
    const value = storyScriptSegmentSecondsValue(segmentSeconds);
    if (!value) return null;
    const mode = mergeMode === undefined || mergeMode === null ? null : resolveStoryScriptMergeMode(mergeMode);
    // 老调用（不传 mergeMode）：任务书必须与改造前逐字一致，不能凭空多出一段密度要求。
    if (mode === null) return null;
    // 单镜模式锁 10/15 时，一镜本身就是一整段成片，密度节律不适用（用户明确要「每镜 15 秒」）。
    if (mode === "shot" && value >= 10) return null;
    const perSegment = storyScriptMergeGroupSize(mode);
    if (perSegment > 1) {
        return { segmentTarget: resolveStoryScriptSegmentTargetSeconds(segmentSeconds, mode), perSegment };
    }
    // 单镜 5 秒档 / 按每段时长：段长由内容定，镜头按「15 秒 4 镜」的节律拆。
    return { segmentTarget: STORY_SCRIPT_SEGMENT_TARGET_SECONDS, perSegment: STORY_SCRIPT_SHOTS_PER_15S };
}

/** 密度事实句：`每 15 秒 4 个镜头（约每镜 3~4 秒）`。 */
function buildDensityFact(segmentTarget: number, perSegment: number): string {
    const perShot = segmentTarget / perSegment;
    return `每 ${segmentTarget} 秒 ${perSegment} 个镜头（约每镜 ${storyScriptShotSecondsLabel(perShot)} 秒）`;
}

/** 密度换算出来的镜数：`30 秒约 8 镜、60 秒约 16 镜`。 */
function buildDensityCounts(segmentTarget: number, perSegment: number): string {
    const perShot = segmentTarget / perSegment;
    const shotsFor = (seconds: number) => Math.max(1, Math.round(seconds / perShot));
    return `30 秒约 ${shotsFor(30)} 镜、60 秒约 ${shotsFor(60)} 镜`;
}

/** 密度那一行（带 `- ` 与「拆镜密度：」前缀），用在「分段时长要求」块里。 */
function buildDensityLine(segmentTarget: number, perSegment: number): string {
    return `- 拆镜密度：${buildDensityFact(segmentTarget, perSegment)} —— ${buildDensityCounts(segmentTarget, perSegment)}。**不要按每秒一个镜头拆**。`;
}

/**
 * 「成片总时长」硬要求块（用户 2026-11-09：反推节点上选了 30 秒，整张分镜表就得是一条 30 秒的片子）。
 *
 * 为什么单独成块、追加在任务书**末尾**：预设 system prompt 里只有「总时长须与创意大纲一致」这类限定语，
 * 而大纲（用户贴进来的文案）往往没写多少秒 —— 模型于是默认按「一条完整短片」铺 1~2 分钟。
 * 末尾这一段给的是**确定性数字**，而且镜数直接复用「每 15 秒 4 镜」的节律算，
 * 与 `buildSegmentDurationGuidance` 里的密度口径天然一致，不会出现「一处说 8 镜、一处说 16 镜」。
 *
 * 不传 / 非法值 → 返回空串（任务书与改造前逐字一致）。
 */
export function buildStoryScriptTotalSecondsBlock(
    totalSeconds?: unknown,
    options?: { scheme?: unknown; segmentSeconds?: unknown; mergeMode?: unknown },
): string {
    const raw = Number(totalSeconds);
    if (!Number.isFinite(raw) || raw <= 0) return "";
    const total = Math.round(raw);
    const scheme = resolveScriptSchemeId(options?.scheme);
    const low = Math.max(2, Math.round(total * 0.9));
    const high = Math.round(total * 1.1);
    // 中文口播约 4~5 字/秒；给区间而不是精确字数，模型才不会为了凑字数硬掰台词。
    const wordsLow = Math.round(total * 3.5);
    const wordsHigh = Math.round(total * 5);
    const wordsLine = `- 台词总量按 ${total} 秒能念完算：大约 ${wordsLow}~${wordsHigh} 字，宁可少说也不要赶。`;
    /**
     * 🔴 第八套（麻薯）的「行」不等于「镜头」：**一行 = 一个 15 秒分镜组**，组内再分 2~5 个镜头。
     *
     * 2026-11-11 第 02 条报障：「执行第八套方案的时候，有几个镜头的视频运动提示词是空的，或者内容很少。」
     * 真因是两段任务书**算的不是同一个单位**：
     *   ①「每镜时长要求」写着「每一镜 duration 必须填 15」→ 8 行 = 120 秒；
     *   ②这一块按「每 15 秒 4 镜」算镜数 → 30 秒要 8 行。
     * 两条同时成立只有一种解：120 秒的片子塞进 30 秒预算。模型只能牺牲一头 —— 它选的是
     * 「凑够 8 行、每行随便写点」，于是后几行的分镜组只写了个开头，甚至干脆空着。
     * 所以这一套必须按「组」算：行数 = total ÷ 15，镜头数只落在**组内**。
     */
    if (scheme === "mashu") {
        const groups = Math.max(1, Math.round(total / STORY_SCRIPT_SEGMENT_TARGET_SECONDS));
        const shots = resolveStoryScriptShotCount(total);
        return [
            "## 成片总时长要求（硬要求）",
            `- 本次成片总时长 **${total} 秒**：整张表所有 \`duration\` 加起来必须落在 ${low}~${high} 秒（目标 ${total} 秒），**不要**按 1 分钟以上的量去铺。`,
            `- 🔴 第八套的一「行」= 一个 ${STORY_SCRIPT_SEGMENT_TARGET_SECONDS} 秒分镜组（\`### 【分镜组N】（起—止秒）\`），所以 ${total} 秒 = **${groups} 行**，每行 \`duration\` 都填 ${STORY_SCRIPT_SEGMENT_TARGET_SECONDS}。**不要**把镜头数当成行数去铺（那就变成 ${shots} 行 × 15 秒 = ${shots * STORY_SCRIPT_SEGMENT_TARGET_SECONDS} 秒了）。`,
            `- 镜头数落在**组内**：每个分镜组里用 \`镜头 1:\` / \`镜头 2:\` … 切成 2~5 个镜头，组内各镜「持续时间」相加必须正好等于 ${STORY_SCRIPT_SEGMENT_TARGET_SECONDS} 秒；${total} 秒全片组内合计约 ${shots} 个镜头（每组约 ${STORY_SCRIPT_SHOTS_PER_15S} 个）。`,
            `- 每一行都必须写**完整**的分镜组（组级四块 + 组内每镜四行标题 + 十个【】块 + SFX）—— 行数少不等于内容可以省，缺块会被判成没写完。`,
            `- 这一列**不写** \`[时长：Xs]\`：时长由组标题的（起—止秒）与组内各镜「持续时间」表达。`,
            wordsLine,
        ].join("\n");
    }
    /**
     * 🔴 第五 / 第七套同一个病，只是单位换成「条视频」：
     * 这两套一「行」= **一份完整的长视频脚本**，而「每镜时长要求」在单镜 10/15 秒档写的是
     * 「每一镜就是一整段成片，`duration` 必须填 15」——一镜一视频时 30 秒只有 2 行，
     * 但这一块按「每 15 秒 4 镜」算成 8 镜，两处口径差 4 倍。模型只能二选一：
     *   - 凑够 8 行 → 每行 4 秒，时间码只写得出一两段（用户看到的「内容很少」）；
     *   - 老老实实写 15 秒 → 行数不够，被自己的「约 8 个镜头」判成没铺满。
     * 2026-11-11 报障「第五套和第七套有几个镜头的视频运动提示词是空的，或者内容很少」就是这里。
     * 所以「一行即一条视频」（不合并）时按**行**算；合并档（每 2/3/4/5 镜一段）一行仍是一镜，照旧按镜头数。
     */
    if ((scheme === "muse" || scheme === "moman") && storyScriptMergeGroupSize(resolveStoryScriptMergeMode(options?.mergeMode)) <= 1) {
        const segment = Math.max(
            1,
            Math.round(
                resolveStoryScriptSegmentTargetSeconds(options?.segmentSeconds, options?.mergeMode as StoryScriptMergeMode | string | null | undefined) ||
                    STORY_SCRIPT_SEGMENT_TARGET_SECONDS,
            ),
        );
        const rowsCount = Math.max(1, Math.round(total / segment));
        const shotRows = resolveStoryScriptShotCount(total);
        const completeHint =
            scheme === "muse"
                ? "`### 视频N（X秒）` + 参考生视频 / 共享环境与光线 / 时间轴 / Negative prompt 四段齐全"
                : "时间码从 `0.00` 起、首尾相接连续覆盖到最后一秒，至少两段，每段都带【景别，运镜】";
        return [
            "## 成片总时长要求（硬要求）",
            `- 本次成片总时长 **${total} 秒**：整张表所有 \`duration\` 加起来必须落在 ${low}~${high} 秒（目标 ${total} 秒），**不要**按 1 分钟以上的量去铺。`,
            `- 🔴 ${scheme === "muse" ? "第五套" : "第七套"}一「行」= **一条独立视频**（一行一份完整脚本），所以 ${total} 秒 = **${rowsCount} 行**，每行 \`duration\` 都填 ${segment}。**不要**把镜头数当成行数去铺（那就变成 ${shotRows} 行 × ${segment} 秒 = ${shotRows * segment} 秒了）。`,
            `- 每一行都必须写**完整**的脚本：${completeHint} —— 行数少不等于内容可以省，只写个标题加一句话会被判成没写完。`,
            wordsLine,
        ].join("\n");
    }
    const shots = resolveStoryScriptShotCount(total);
    return [
        "## 成片总时长要求（硬要求）",
        `- 本次成片总时长 **${total} 秒**：整张表所有 \`duration\` 加起来必须落在 ${low}~${high} 秒（目标 ${total} 秒），**不要**按 1 分钟以上的量去铺。`,
        `- 镜头数量按「每 ${STORY_SCRIPT_SEGMENT_TARGET_SECONDS} 秒 ${STORY_SCRIPT_SHOTS_PER_15S} 个镜头」的节律 → ${total} 秒约 **${shots} 个镜头**（${Math.max(1, shots - 1)}~${shots + 1} 个都可以），不要拆成二三十个 1~2 秒的碎镜。`,
        wordsLine,
    ].join("\n");
}

/**
 * 「每镜 / 每段时长」要求。三种口径，取决于「视频分段」怎么设：
 * - `shot`：**一镜就是一段成片** → 10/15 锁死 `duration` = N；5 秒是上限（≤N）；
 * - `duration` / `2` / `3` / `4` / `5`：若干镜合并成一段 → 连续几镜的秒数之和凑到 N；
 * - 不传 `mergeMode`（老调用 / 探针）：保持「合计约 N 秒」的老文案。
 * 不指定（none）时不加任何约束，保持原行为。
 *
 * ⚠️ **拆镜密度一律由「每 15 秒 4 镜」这条节律决定，不能由「段长 ÷ 镜数」反推**
 * （2026-11-07 报障：默认 5 秒 + 每 4 镜 → 5÷4≈1 秒/镜，30 秒剧本拆出 16 个碎镜）。
 * 所以合并分支里先判 `value / N < 3`，一旦会碎就把段长按节律抬回 15 秒。
 */
function buildSegmentDurationGuidance(segmentSeconds?: unknown, mergeMode?: StoryScriptMergeMode | string | null): string {
    const value = storyScriptSegmentSecondsValue(segmentSeconds);
    if (!value) return "";
    const mode = mergeMode === undefined || mergeMode === null ? null : resolveStoryScriptMergeMode(mergeMode);
    // 拆镜密度的统一说法：三档分支都要带，模型才知道「15 秒该出几个镜头」。
    const fixedDensityLine = buildDensityLine(STORY_SCRIPT_SEGMENT_TARGET_SECONDS, STORY_SCRIPT_SHOTS_PER_15S);
    if (mode === "shot") {
        // 10 / 15 是「锁定」，5 是「上限」——用户对 5 秒的原话是「每镜头不超过 5 秒」。
        if (value < 10) {
            return [
                "## 每镜时长要求",
                `- 每一镜就是一整段成片，单镜 \`duration\` 写 ${storyScriptShotSecondsRange(value)} 秒的整数 —— **不要超过 ${value} 秒**，也不要有 1 秒 / 2 秒的碎镜。`,
                fixedDensityLine,
                `- 铺链时每一镜直接按它自己的 \`duration\` 出片，所以**不要写超过 ${value} 秒的长镜头**。`,
                `- \`video_motion_prompt\` 里的 \`[时长：Xs]\` 不要超过 ${value} 秒。`,
            ].join("\n");
        }
        return [
            "## 每镜时长要求",
            `- 本次成片按每段 ${value} 秒：**每一镜就是一整段成片**，所以 \`duration\` 必须填 ${value}（每镜都是 ${value} 秒）。`,
            `- 一镜之内要有一个连续的运镜 / 动作把 ${value} 秒填满（起幅 → 过程 → 落幅），不要拆成一堆 2~3 秒的短镜，也不要靠重复动作凑时长。`,
            `- \`video_motion_prompt\` 里的 \`[时长：Xs]\` 写 ${value} 秒。`,
            `- 镜头内部时间线要写清（例如 0-${Math.round(value / 3)}s / ${Math.round(value / 3)}-${Math.round((value * 2) / 3)}s / 尾段），方便视频模型一次成片。`,
        ].join("\n");
    }
    // 「每 N 镜合并」这一族（2~5）：数字直接来自档位本身，加档位不用改这里。
    const perSegment = mode === null ? 1 : storyScriptMergeGroupSize(mode);
    if (perSegment > 1) {
        const rawPerShot = value / perSegment;
        // 会碎（每镜不足 3 秒）→ 由节律把段长抬回去（换算式唯一入口在 resolveStoryScriptSegmentTargetSeconds）。
        const segmentTarget = resolveStoryScriptSegmentTargetSeconds(segmentSeconds, mode);
        const tooFragmented = segmentTarget !== value;
        const perShot = segmentTarget / perSegment;
        const lines = [
            "## 分段时长要求",
            `- 每 ${perSegment} 镜会合并成一段，一段的成片目标是 ${segmentTarget} 秒（视频模型基本只能按这个长度出片）。`,
            `- 因此请让**连续 ${perSegment} 镜的秒数相加正好等于 ${segmentTarget} 秒**（约每镜 ${storyScriptShotSecondsLabel(perShot)} 秒）。`,
            buildDensityLine(segmentTarget, perSegment),
            `- \`duration\` 填该镜的实际秒数（整数，单镜不少于 ${STORY_SCRIPT_MIN_SHOT_SECONDS} 秒），不要写成一个大超长镜头。`,
            `- \`video_motion_prompt\` 里的 \`[时长：Xs]\` 不要超过 ${value} 秒。`,
        ];
        if (tooFragmented) {
            lines.splice(
                2,
                0,
                `- ⚠️ 不要拿「${value} ÷ ${perSegment}」当每镜秒数：那只有 ${Number(rawPerShot.toFixed(2))} 秒，会把镜头拆成「一秒一个」的碎片，不是要的东西。`,
            );
        }
        return lines.join("\n");
    }
    // 老调用（不传 mergeMode）：文案保持与改造前一致，只把写死的示例换成本次 value 的真实拆分
    // （原来写的是「3+3+4、4+6、5+5」，加起来只有 10 秒，15 秒档照着抄就会拆成 10 秒的碎镜）。
    const sample = value >= 12 ? `4+4+4+${value - 12}` : value >= 8 ? `4+${value - 4}` : `${value}`;
    if (mode === null) {
        return [
            "## 分段时长要求",
            `- 本次目标成片长度约为每段 ${value} 秒（视频模型基本只能按 ${value} 秒出片，长短都算废片）。`,
            `- \`duration\` 仍填该镜的实际秒数（整数），但请让**连续若干镜的秒数相加正好等于 ${value} 秒**：例如 ${value} 秒可以写成 ${sample}，或一镜到底直接 ${value} 秒。`,
            `- 单镜尽量落在 ${storyScriptShotSecondsRange(Math.max(STORY_SCRIPT_MAX_SHOT_SECONDS, Math.round(value / 2)))} 秒之间，不要写成一个大超长镜头，也不要让某一段凑不满 ${value} 秒。`,
            `- \`video_motion_prompt\` 里的 \`[时长：Xs]\` 不要超过 ${value} 秒。`,
        ].join("\n");
    }
    // 「按每段时长」（duration）：段长由内容定，但单镜仍按 3~5 秒的密度写（别为凑段塞一个 8 秒长镜头）。
    return [
        "## 分段时长要求",
        `- 本次目标成片长度约为每段 ${value} 秒（视频模型基本只能按 ${value} 秒出片，长短都算废片）。`,
        `- \`duration\` 填该镜的实际秒数（整数），请让**连续若干镜的秒数相加正好等于 ${value} 秒**：例如 ${value} 秒可以写成 ${sample}，或一镜到底直接 ${value} 秒。`,
        fixedDensityLine,
        `- 单镜 \`duration\` 只写 ${STORY_SCRIPT_MIN_SHOT_SECONDS}~${STORY_SCRIPT_MAX_SHOT_SECONDS} 秒的整数，不要写成一个大超长镜头，也不要让某一段凑不满 ${value} 秒。`,
        `- \`video_motion_prompt\` 里的 \`[时长：Xs]\` 不要超过 ${value} 秒。`,
    ].join("\n");
}

/**
 * **拆镜密度硬约束**（整表任务书里塞在 JSON 契约**之前**——模型对越靠后的指令越服从）。
 *
 * 与 `buildSegmentDurationGuidance` 里那句的分工：那边解释「怎么凑段」，这边只钉死
 * 「N 秒几镜、单镜几秒、禁止碎镜」这一条，避免段长 / 镜数两套算法互相打架。
 */
function buildShotDensityRule(segmentSeconds?: unknown, mergeMode?: StoryScriptMergeMode | string | null): string {
    const density = resolveShotDensity(segmentSeconds, mergeMode);
    if (!density) return "";
    const { segmentTarget, perSegment } = density;
    const lines = [
        "## 拆镜密度（硬约束，压过上文任何暗示）",
        `- 按「每 ${segmentTarget} 秒 ${perSegment} 个镜头」拆：${buildDensityCounts(segmentTarget, perSegment)}（约每镜 ${storyScriptShotSecondsLabel(segmentTarget / perSegment)} 秒）。`,
        `- 单镜 \`duration\` 只写 ${STORY_SCRIPT_MIN_SHOT_SECONDS}~${STORY_SCRIPT_MAX_SHOT_SECONDS} 秒的整数，**禁止 1 秒 / 2 秒的碎镜** —— 把时间码按秒切成镜头是错的。`,
    ];
    if (perSegment > 1) {
        lines.push(
            `- 「每 ${perSegment} 镜合并成一段」的意思是：这 ${perSegment} 镜本来就是按上面的密度拆好的，合起来正好一段（约 ${segmentTarget} 秒）；**不要**为了凑段再把 ${perSegment} 镜拆成十几个更小的镜头。`,
        );
    }
    return lines.join("\n");
}

/**
 * 单镜重生成时的时长约束（一行说明，挂在行任务书里）。
 * `shot` 模式下 10/15 必须锁死 N 秒（这一镜自己就是成片）、5 秒是上限；其余模式只要求「别超过 N 秒」。
 *
 * ⚠️ 合并档必须用 `resolveStoryScriptSegmentTargetSeconds` 算出的**实际**段长：
 * 默认 5 秒 + 每 4 镜会被节律抬到 15 秒，这里若还写「这一段目标 5 秒」，
 * 单镜重生成会跟整表任务书（15 秒）打架，重写出来又是一秒一个的碎镜。
 */
function buildRowDurationHint(segmentSeconds?: unknown, mergeMode?: StoryScriptMergeMode | string | null): string {
    const value = storyScriptSegmentSecondsValue(segmentSeconds);
    if (!value) return "";
    const mode = mergeMode === undefined || mergeMode === null ? null : resolveStoryScriptMergeMode(mergeMode);
    if (mode === "shot") {
        if (value < 10) {
            return `本镜时长要求：这一镜就是一整段成片，\`duration\` 写 ${storyScriptShotSecondsRange(value)} 秒的整数 —— **不要超过 ${value} 秒**，也不要有 1 秒 / 2 秒的碎镜。`;
        }
        return `本镜时长要求：\`duration\` 必须填 ${value} —— 这一镜就是一整段 ${value} 秒的成片，镜头内部要有完整的起幅 / 过程 / 落幅，不要写成 2~3 秒的碎片。`;
    }
    if (mode === null) return "";
    const segmentTarget = resolveStoryScriptSegmentTargetSeconds(segmentSeconds, mode);
    const perSegment = storyScriptMergeGroupSize(mode);
    if (perSegment > 1) {
        const perShot = segmentTarget / perSegment;
        return `本镜时长要求：这一段目标成片 ${segmentTarget} 秒，这一镜的 \`duration\` 写 ${storyScriptShotSecondsLabel(perShot)} 秒（每 ${perSegment} 镜合计 ${segmentTarget} 秒），不要写成 1~2 秒的碎镜，也不要一个镜头吃掉整段。`;
    }
    const perShot = STORY_SCRIPT_SHOT_TARGET_SECONDS;
    return `本镜时长要求：这一段目标成片 ${segmentTarget} 秒，这一镜的 \`duration\` 控制在 ${segmentTarget} 秒以内、写 ${storyScriptShotSecondsLabel(perShot)} 秒（按每 ${STORY_SCRIPT_SEGMENT_TARGET_SECONDS} 秒 ${STORY_SCRIPT_SHOTS_PER_15S} 镜的密度），给相邻镜留出合并空间。`;
}

/**
 * 源内容本身就是「逐镜标签块」模版时的额外要求：**三列原文搬运**，不许模型改写 / 压缩。
 *
 * ⚠️ 这段的**作用域必须收窄到三列**（`shot_prompt` / `video_motion_prompt` / `style_prompt`）。
 * 第一版写成了「必须原文搬运、不要重写、源内容没给的列按原规则自己补」且**排在资产 / 分镜两段
 * 自定义要求之后**，结果模型把「照搬」当成最高指令：模版里没有的资产列（角色描述 / 场景描述 /
 * 道具描述 / 人物站位）直接留空，连用户填在「资产部分自定义要求」里的写法也一起失效
 * （用户反馈：「现在连资产的提示词都识别不到了，生出的完全是默认提示词模版」）。
 * 现在拆成两层：
 *  1. 本段只交代「这三列从模版照搬」，并明说**其余列（尤其资产列）照常按规则生成、必须填满**；
 *  2. 本段在任务书里**排在两段自定义要求之前**，那两段仍然最后说话。
 * 只有在 `hasStoryScriptShotTemplate(sourceText)` 为真时才拼进去 —— 否则任务书与改造前逐字一致。
 */
const STORY_SCRIPT_TEMPLATE_HINT = [
    "## 源内容已经是逐镜提示词模版（照模版填表，不要重新创作）",
    "源内容每一镜都是 `- **字段名**：内容` 的标签块。",
    "`shot_no` 取 `镜头编号` 末尾数字（`场次01—镜头009` 就是 9），`duration` 取 `镜头时长` 的秒数（`3 秒` → `3`）。",
    "下面这些列的内容模版里**已经写好了**，照搬即可：",
    "- `shot_prompt` ← `首帧图片提示词` / `主体与动作提示词`：整段原文（含末尾的负面句），**不要**改写成 `[…] + […]` 的 8 段式，也不要压缩 / 合并 / 重排。",
    "- `video_motion_prompt` ← 这一镜里**除** `镜头编号 / 镜头时长 / 所属场景 / 出场人物 / 风格 / 首帧图片提示词 / 主体与动作提示词 / 独立风格提示词 / 镜头叙事作用 / 出场人物资产 / 调用场景资产 / 调用道具资产` 之外的**每一行原样抄进去**（景别、景别／机位、摄影机参数、构图方式、画面内容、人物站位与构图、人物动作与表演、主体与动作、运镜方式、光影与色调、转场建议、台词与声音、声音、负面 …），一行一个「标签：内容」，保持模版里的原顺序；**不要**合并，**不要**改写成 `[…] + […]` 或 6 段式。",
    "- `style_prompt` ← `风格提示词` / `独立风格提示词` / `视觉风格` 之类的字段；源内容没有这类字段时写 `无`，不要自己编。",
    "- 模版里的 `>` 引用标记、`####` 标题、`---` 分隔线都不是正文，落列时去掉；只保留提示词文字本身。",
    "- `character_1` ← `出场人物资产`、`scene` ← `调用场景资产`、`prop` ← `调用道具资产`：**去掉 `P-01` / `S-01` / `D-01` 这类编号，只留资产名**",
    "  （`P-01 苏晚（同镜头 001 造型；中近景）` → `苏晚`）；括号内与括号后的文字写进对应的**描述列**",
    "  （`character_description_1` / `scene_description` / `prop_description`）。资产名要与画布素材标题尽量一致，但**不必逐字相同**（意思相近即可），",
    "  绝对不要换成一个模版里没出现的资产。",
    "⚠️ 上面这些列以外的列必须照常生成、每一镜都要填满",
    "（角色2 / 角色描述2 / 人物站位 / 景别 / 画面描述 / 角色动作 / 情绪 / 场景标签 / 光影氛围 / 音效 / 对白 等），",
    "模版里没有这些字段**不代表可以留空**，也不要因为要「照搬」就跳过它们。",
    "- 资产**描述**列（角色描述 / 场景描述 / 道具描述 / 人物站位）的写法以「资产部分自定义要求」为准；",
    "  但**镜数 / 镜号 / 时长 / 资产名**（谁出场、哪个场景、哪个道具）一律以模版为准，自定义要求不能改这几样。",
    "- 本情形下，「分镜提示词按 8 段写 / 视频运动提示词按 6 段写」「括号分段 + 号连接」这类通用写法要求**一律不适用**（照模版原文即可）。",
    "- 输出仍然只给契约 JSON（`rows` 数组），不要把标签块原样贴回来",
].join("\n");

/**
 * 模版的「镜数 + 镜号 + 时长」清单（动态生成，逐个镜号写死）。
 *
 * 用户 2026-10-19 第 03 条：「我使用分镜提示词后，镜头数量请识别这个内容下的，即为 9 个镜头。」
 * 只写「行数必须一致」不够 —— 模型不知道模版到底几镜。这里把 9 个镜号逐个列出来，
 * 让「输出 9 行、镜号 1..9」变成可核对的事实而不是模型的自觉。没有模版时返回空串。
 */
function buildTemplateShotPlanHint(sourceText: string, onlyShotNo?: number): string {
    /**
     * ⚠️ 必须与 `hasStoryScriptShotTemplate` / `countStoryScriptTemplateShots` 同一判据：
     * 只数「像模版」的块。以前用全部 `splitStoryScriptTemplateBlocks` 结果 —— 普通分场剧本里
     * 零星 `景别：/画面内容：` 也会进清单，任务书硬写「必须正好 N 行」→ 模型反问、生成失败。
     */
    const blocks = splitStoryScriptTemplateBlocks(String(sourceText || "")).filter(isTemplateLikeBlock);
    if (!blocks.length) return "";
    const shotNos = blocks.map((block, index) => {
        const shotField = block.fields.find((field) => /^(镜头编号|镜号)$/.test(normalizeTemplateLabel(field.label)));
        const no = trailingNumber(shotField?.value || block.heading || "");
        return no || index + 1;
    });
    if (onlyShotNo) {
        return [
            "## 本次只重生成一镜（模版共 N 镜）",
            `源模版共 **${blocks.length} 个镜头**，本次只重写第 **${onlyShotNo}** 镜：`,
            `\`rows\` 里只放 1 个元素，\`shot_no\` 必须是 ${onlyShotNo}；不要输出其它镜头。`,
        ].join("\n");
    }
    /**
     * ⚠️ 镜号必须在源稿里唯一，否则这条提示会**自相矛盾**（2026-11-05 用户实样）：
     * 源稿把几段分镜拼在一起，块镜号是 2、3、4、3、4、4、3…，任务书照写「依次为 2、3、4、3…」，
     * 而别处又要求「镜号连续递增」→ 模型判定「要求无法同时满足」，直接返回 `rows: []` 反问。
     * 现在有重复就按块的出现顺序重编 1…N，并明说这不是冲突。
     */
    const uniqueNos = new Set(shotNos);
    if (uniqueNos.size !== shotNos.length) {
        return [
            "## 本次镜数 / 镜号（以块的出现顺序为准）",
            `源模版共 **${blocks.length} 个块**，所以 \`rows\` 必须正好 ${blocks.length} 个元素，一块一镜。`,
            `源稿里这些块的镜号有重复（${shotNos.join("、")}）—— 这是源稿分段拼接留下的，**不是冲突**：`,
            `按块的出现顺序把 \`shot_no\` 写成 1…${blocks.length} 即可，不要合并镜头、不要补镜头、**不要反问**。`,
            "每一镜的 `duration` 照该块 `镜头时长` 的秒数填写。",
        ].join("\n");
    }
    /**
     * 块数少于正文镜数（用户只给部分镜头写了提示词模版）时，把这层关系**说明白**：
     * 不说明的话，模型会拿「正文 31 镜」去反驳「必须 19 行」，同样是反问而不是出表。
     */
    const sourceShots = countStoryScriptSourceShots(String(sourceText || ""));
    const countNote =
        sourceShots > blocks.length
            ? `源稿正文共 **${sourceShots} 个镜头**，其中只有 ${blocks.length} 块带逐镜提示词 —— 本次**以这 ${blocks.length} 块为准**，只输出 ${blocks.length} 行，这是有意为之，不要补齐其它镜头、不要反问。`
            : "";
    return [
        "## 本次镜数 / 镜号（照源模版，不许增删）",
        `源模版共 **${blocks.length} 个镜头**，所以 \`rows\` 必须正好 ${blocks.length} 个元素，`,
        `\`shot_no\` 依次为：${shotNos.join("、")}（不要重新编号、不要合并镜头、不要补镜头）。`,
        countNote,
        "每一镜的 `duration` 照该镜 `镜头时长` 的秒数填写。",
    ]
        .filter(Boolean)
        .join("\n");
}

/**
 * 系统提示词侧的「本次输入覆盖」段：源内容自带逐镜模版时**追加**在 system prompt 末尾。
 *
 * 为什么任务书里写了还不够：预设 system prompt 的「Prompt formatting rules」把 `shot_prompt` 的
 * **8 段链式结构**、`video_motion_prompt` 的 **6 段链式结构**、以及 `[a] + [b] + …` 的连接方式
 * 写成了硬约束，还配了两条完整示例；`STORY_SCRIPT_COMMON_RULES` 里也有一句「采用括号分段 + 号连接的格式」。
 * 模型对 system prompt 的服从度远高于任务书末段的嘱咐，于是照样吐 `（…）+（…）`（用户反馈的原话：
 * 「不要拆解成下面这样」）。所以模版在场时必须**显式作废**这几条，而不是只靠任务书里一句「不适用」。
 * 不拼时会话内容与改造前逐字一致。
 */
function buildTemplateSystemOverride(singleShot?: boolean, longVideoScheme?: boolean): string {
    /**
     * 第五套（muse）/ 第六套（ghost）时这一条必须换掉：原文要求「`video_motion_prompt` 逐行抄标签块」，
     * 与长视频方案「整段脚本、禁止标签行」正面冲突 —— 两个 override 都自称优先，模型会
     * 挑先读到的那条照抄，于是用户看到的还是 `景别: … / 摄影机参数: …` 八行。
     * `shot_prompt` 逐字复制、资产路由、镜号时长等其余条款照样要用，所以只换这一行。
     */
    const videoMotionRule = longVideoScheme
        ? "- `video_motion_prompt`: **do not copy the label block**. This run uses the long-video script format defined in the final section (Scheme 5: `### 视频N（X秒）` + 参考生视频 (image-to-video, no character-sheet line) / 共享环境与光线 / 时间轴 / Negative prompt; Scheme 6: `————————————` + `镜头N｜起—止秒` + timestamped beats + 【全片光影与空气】/【声音】/【结束连续性】). Never emit `label: value` lines in this column; fold those facts into the script's timeline entries instead."
        : "- `video_motion_prompt`: copy **every other line of that shot's block verbatim**, one `label: value` per line, keeping the block's original order (景别 / 景别／机位 / 摄影机参数 / 构图方式 / 画面内容 / 人物站位与构图 / 人物动作与表演 / 主体与动作 / 运镜方式 / 光影与色调 / 转场建议 / 台词与声音 / 声音 / 负面 …). Do not merge lines and do not chain them with `+`.";
    return [
        "## Override for this input: the source already contains a per-shot prompt template",
        "",
        "The uploaded source is already written shot by shot as `- **field**: value` blocks.",
        "For this run the formatting rules above are **void**: ignore the chained bracket structure (`[a] + [b] + …`),",
        "the 8-part order for `shot_prompt`, the 6-part order for `video_motion_prompt`, and their examples.",
        "",
        "- `shot_prompt`: copy the `首帧图片提示词` (or `主体与动作提示词`) value **verbatim** — every sentence, including the trailing negative list. No rewriting, no shortening, no re-ordering, no bracket chaining.",
        videoMotionRule,
        "- Drop the markdown decoration (`>`, `####`, `---`) — copy the prompt text itself.",
        "- `style_prompt`: use the block's style field if present (`风格提示词` / `独立风格提示词` / `视觉风格`), otherwise `无`. Never invent one.",
        "- Asset routing: `character_1` ← `出场人物资产`, `scene` ← `调用场景资产`, `prop` ← `调用道具资产`.",
        "  Strip the `P-01` / `S-01` / `D-01` style code and keep only the asset name (`P-01 苏晚（…）` → `苏晚`);",
        "  put the parenthetical / trailing text into the matching description column (`character_description_1` /",
        "  `scene_description` / `prop_description`). Asset names only have to be close to the canvas asset titles —",
        "  never swap in an asset the template does not mention.",
        "- `shot_no` ← the trailing number of `镜头编号`; `duration` ← the seconds in `镜头时长` (`3 秒` → `3`).",
        // 整表生成要「一模版一块」，单镜重生成只要那一镜 —— 两个模式不能共用同一句。
        singleShot
            ? "- The task asks for **one shot only**: emit exactly 1 row, and its `shot_no` must be that shot's number."
            : "- Emit **exactly one row per template block** — same count, same shot numbers, no merging, no extra shots.",
        "- Every other column (blocking, emotion, sound …) is generated normally per the rules above and must not be left empty.",
        "",
        "Output must still be the schema JSON object.",
    ].join("\n");
}

/**
 * 系统提示词侧的「用户自定义提示词格式」覆盖段：节点里填了「分镜提示词自定义要求」时追加。
 *
 * 用户原话：「当使用了我的分镜提示词的提示词模版后……完全提取复制该段模版内容……不要拆解成下面这样，
 * （固定机位，全景平视，35mm）+（苏晚右手将奶茶杯抬至胸前……）」。他们贴进自定义框的往往就是一整套
 * 字段清单（景别 / 摄影机参数 / 构图方式 / 画面内容 / 人物动作与表演 / 运镜方式 / 台词与声音 / 负面）
 * 或一整段长范文（「最高画质，杰作，超精细，16:9 电影画幅……」），要的是**照着这段写**；
 * 而预设 system prompt 里的「8 段 / 6 段 / `[a] + [b]` 链式」会把它压成括号链。
 * 自定义要求虽然声明了「优先于上文」，但模型对 system prompt 的服从度更高，所以必须在这里**显式作废**。
 * 不拼时会话内容与改造前逐字一致。
 */
const STORY_SCRIPT_CUSTOM_SHOT_SYSTEM_OVERRIDE = [
    "## Override for this input: the user supplied a custom prompt specification",
    "",
    "The task below contains a `分镜提示词自定义要求` section written by the user. That section defines the",
    "required structure and wording of `shot_prompt` / `video_motion_prompt` / `style_prompt`.",
    "For this run the formatting rules above are **void**: ignore the chained bracket structure (`[a] + [b] + …`),",
    "the 8-part order for `shot_prompt`, the 6-part order for `video_motion_prompt`, and all of their examples.",
    "",
    "- If the specification enumerates fields (e.g. 景别 / 摄影机参数 / 构图方式 / 画面内容 / 人物动作与表演 /",
    "  运镜方式 / 台词与声音 / 负面), emit **one `label: value` line per field, in the user's order** —",
    "  never merge two fields into one `(...) + (...)` chain.",
    "- If it gives a long sample paragraph (e.g. a fixed quality string followed by a scene description), keep that",
    "  paragraph's **fixed wording verbatim** (质量串 / 画幅串 / 负面串 / 标点照抄) and only replace the",
    "  shot-specific parts with this shot's content. Do not compress it into brackets.",
    "- Never shorten, summarise, re-order or re-bracket the specification.",
    "- Routing: if the section gives two separate specifications (one for 分镜提示词, one for 视频运动提示词), fill each into",
    "  its own column. If it gives only one unlabeled one: a field list (景别 / 摄影机参数 / 构图方式 / 画面内容 /",
    "  人物动作与表演 / 运镜方式 / 台词与声音 / 负面) belongs to `video_motion_prompt`; a long prose paragraph",
    "  (quality string + scene + negatives) belongs to `shot_prompt`.",
    "- Every other column is still generated normally per the rules above.",
    "",
    "Output must still be the schema JSON object.",
].join("\n");

/** 构建分镜脚本生成任务（classic 对应 dramaclaw 的 build_freezone_story_script_task）。 */
function buildClassicStoryScriptTask({ sourceText, prompt, characterRefs, segmentSeconds, mergeMode, assetPrompt, shotPrompt, assetDedupe, assetLean }: { sourceText: string; prompt?: string; characterRefs?: string; segmentSeconds?: unknown; mergeMode?: StoryScriptMergeMode | string | null; assetPrompt?: unknown; shotPrompt?: unknown; assetDedupe?: boolean; assetLean?: boolean }): string {
    /**
     * 源内容自带逐镜模版 → 把公共规则里「分镜提示词和视频运动提示词都采用括号分段 + 号连接的格式」
     * 这一条**整条摘掉**。留着它，模型会照样吐 `（…）+（…）`（用户原话「不要拆解成下面这样」）——
     * 这句在规则清单里，比任务书后段的嘱咐更靠前也更强硬。没模版时规则逐字不变。
     */
    const templateSource = hasStoryScriptShotTemplate(sourceText);
    // 「分镜提示词自定义要求」在场时同理：用户给的是一套自己的格式，公共规则里那句「括号分段 + 号连接」
    // 与它直接冲突，留着就还是会被模型当成硬要求执行（见 STORY_SCRIPT_CUSTOM_SHOT_SYSTEM_OVERRIDE）。
    const customShotPrompt = hasScriptGenerationPrompt(shotPrompt);
    const commonRules = templateSource || customShotPrompt ? STORY_SCRIPT_COMMON_RULES.filter((rule) => !rule.includes("括号分段")) : STORY_SCRIPT_COMMON_RULES;
    const parts = ["根据以下上传剧本内容生成一个完整的故事脚本表。", ...commonRules];
    if (prompt && prompt.trim()) parts.push(`用户要求：\n${prompt.trim()}`);
    if (characterRefs && characterRefs.trim()) {
        parts.push(`已提供的角色参考（请在角色1 / 角色2 字段里使用完全一致的角色名）：\n${characterRefs.trim()}`);
    }
    const segmentGuidance = buildSegmentDurationGuidance(segmentSeconds, mergeMode);
    if (segmentGuidance) parts.push(segmentGuidance);
    // 设了专项自定义要求 → 把预设里对应的那几行**整段省掉**，免得两套说法互相打架。
    // 没设时直接用常量，保证与改造前逐字节一致。
    const hasAssetCustom = hasScriptGenerationPrompt(assetPrompt);
    const hasShotCustom = hasScriptGenerationPrompt(shotPrompt);
    parts.push(
        hasAssetCustom || hasShotCustom
            ? ["参考风格要点：", ...STORY_SCRIPT_STYLE_HINT_COMMON, ...(hasShotCustom ? [] : STORY_SCRIPT_STYLE_HINT_SHOT), ...(hasAssetCustom ? [] : STORY_SCRIPT_STYLE_HINT_ASSET)].join("\n")
            : STORY_SCRIPT_STYLE_HINT,
    );
    // 源内容自带逐镜模版 → 交代「三列照搬」。位置刻意夹在「参考风格要点」之后、两段自定义要求之前：
    // ① 通用 8 段/6 段写法不能压过模版原文；② 资产 / 分镜两段自定义要求本身声明了「优先于上文」，
    //    而模型对越靠后的指令越服从 —— 上一版把它放在最末，结果「照搬」压过了用户的资产要求，资产列全空。
    // 没有模版时这段逐字不出现，老任务书不变。
    if (templateSource) parts.push(STORY_SCRIPT_TEMPLATE_HINT, buildTemplateShotPlanHint(sourceText));
    parts.push(...buildScriptGenerationPromptSections({ assetPrompt, shotPrompt }));
    // 资产描述去重：紧贴 JSON 契约之前（模型对越靠后的指令越服从），与 system 里那段是同一份文本。
    if (assetDedupe) parts.push(STORY_SCRIPT_ASSET_DEDUPE_SYSTEM_OVERRIDE, STORY_SCRIPT_BLOCKING_DEDUPE_SYSTEM_OVERRIDE);
    // 源内容自己标的段头（【场景】【人物】【道具】）逐段列清：这一段拆几镜都得把这些资产写全。
    // 放在「不许漏」硬规则**之前** —— 先给名单，再给硬要求，模型照着抄就行。
    const segmentSection = buildStoryScriptSegmentAssetSection(sourceText);
    if (segmentSection) parts.push(segmentSection);
    // 出场角色 / 场景不许漏：同样紧贴契约 —— 这一段是「群体镜头只认说话的人」报障的最后一道拦截。
    parts.push(STORY_SCRIPT_CAST_COMPLETENESS_HINT);
    // 资产精简：必须排在「不许漏」**之后**（模型对越靠后的指令越服从），否则压不住上面那句「人在画框里就写」。
    if (assetLean) parts.push(STORY_SCRIPT_ASSET_LEAN_HINT);
    // 拆镜密度：同样紧贴契约（2026-11-07「30 秒拆 16 镜」报障，密度必须最后再说一遍）。
    const densityRule = buildShotDensityRule(segmentSeconds, mergeMode);
    if (densityRule) parts.push(densityRule);
    parts.push(STORY_SCRIPT_JSON_CONTRACT);
    parts.push(`源剧本内容：\n${sourceText.trim()}`);
    return parts.join("\n\n");
}

/** 构建「视频分镜脚本」任务。首句即 recipe 的 `planning_prompt` 原文（说明这一节点要产出什么）。 */
function buildStoryboardTask({ sourceText, prompt, characterRefs, segmentSeconds, mergeMode, assetPrompt, shotPrompt, assetDedupe, assetLean }: { sourceText: string; prompt?: string; characterRefs?: string; segmentSeconds?: unknown; mergeMode?: StoryScriptMergeMode | string | null; assetPrompt?: unknown; shotPrompt?: unknown; assetDedupe?: boolean; assetLean?: boolean }): string {
    const parts = ["根据创意大纲直接生成含镜号、画面、运镜和转场的分镜脚本表格。", ...STORY_SCRIPT_STORYBOARD_COMMON_RULES];
    if (prompt && prompt.trim()) parts.push(`用户要求：\n${prompt.trim()}`);
    if (characterRefs && characterRefs.trim()) {
        parts.push(`已提供的角色参考（请在画面描述 / 关键视觉 / 主体动作里使用完全一致的角色名）：\n${characterRefs.trim()}`);
    }
    const segmentGuidance = buildSegmentDurationGuidance(segmentSeconds, mergeMode);
    if (segmentGuidance) parts.push(segmentGuidance);
    // 逐镜模版同样夹在专项要求之前（理由同 classic）。
    if (hasStoryScriptShotTemplate(sourceText)) parts.push(STORY_SCRIPT_TEMPLATE_HINT, buildTemplateShotPlanHint(sourceText));
    // storyboard 的规则全在 system prompt 里，没有可整段替换的「参考风格要点」，所以只追加专项要求。
    parts.push(...buildScriptGenerationPromptSections({ assetPrompt, shotPrompt }));
    if (assetDedupe) parts.push(STORY_SCRIPT_ASSET_DEDUPE_SYSTEM_OVERRIDE, STORY_SCRIPT_BLOCKING_DEDUPE_SYSTEM_OVERRIDE);
    // 源内容自己标的段头（同 classic）：storyboard 没有角色列，但「画面描述里写全人、场景道具照段头写」
    // 照样需要这份名单，否则群像会被写成「两人」。
    const segmentSection = buildStoryScriptSegmentAssetSection(sourceText);
    if (segmentSection) parts.push(segmentSection);
    // 出场角色 / 场景不许漏（与 classic 同口径；storyboard 没有角色列，这条的实际作用是「画面里出现的
    // 人物在画面描述里也要写全」，同一句不影响，反而防它把群像写成「两人」）。
    parts.push(STORY_SCRIPT_CAST_COMPLETENESS_HINT);
    // 资产精简（同 classic：必须排在「不许漏」之后才压得住）。
    if (assetLean) parts.push(STORY_SCRIPT_ASSET_LEAN_HINT);
    // 拆镜密度（同 classic：最后再说一遍，压过前面所有暗示）。
    const densityRule = buildShotDensityRule(segmentSeconds, mergeMode);
    if (densityRule) parts.push(densityRule);
    parts.push(`创意大纲 / 源内容：\n${sourceText.trim()}`);
    return parts.join("\n\n");
}

/**
 * 把一镜压成「中文列名：值」的多行文本，作为单镜重生成时的上下文。
 * 只取文字列、空值写「无」，避免把整张表原样塞回任务书。
 */
function describeRowForContext(row: StoryScriptRow | undefined, columns: StoryScriptColumn[]): string {
    if (!row) return "";
    return columns
        .filter((column) => !column.numeric)
        .map((column) => `${column.label}：${storyScriptCellText(row[column.key]) || "无"}`)
        .join("\n");
}

/**
 * 「只重写某一镜」的任务书（经典预设）。带上上一镜 / 下一镜上下文，重点要求：
 * 人物站位、场景、道具与前后镜保持一致——这正是「重生成本镜」追回资产描述的关键。
 */
function buildClassicRowTask({ sourceText, prompt, row, prev, next, characterRefs, extraPlot, keepBlocking, segmentSeconds, mergeMode, assetPrompt, shotPrompt, assetLean }: StoryScriptRowTaskInput): string {
    const columns = STORY_SCRIPT_CLASSIC_COLUMNS;
    const templateSource = hasStoryScriptShotTemplate(sourceText);
    // 同整表任务书：模版或自定义分镜提示词在场 → 摘掉「括号分段 + 号连接」这条。
    const commonRules = templateSource || hasScriptGenerationPrompt(shotPrompt) ? STORY_SCRIPT_COMMON_RULES.filter((rule) => !rule.includes("括号分段")) : STORY_SCRIPT_COMMON_RULES;
    const parts = [`下面是一张分镜表的第 ${row.shot_no} 镜。请**只重新生成这一镜**（镜号保持 ${row.shot_no} 不变），其余镜头不要输出。`, ...commonRules];
    // 时长是硬约束，放前面：单镜模式下这一镜自己就是成片，模型最容易在这里写成 2~3 秒碎片。
    const durationHint = buildRowDurationHint(segmentSeconds, mergeMode);
    if (durationHint) parts.push(durationHint);
    if (prompt && prompt.trim()) parts.push(`用户要求：\n${prompt.trim()}`);
    if (extraPlot && extraPlot.trim()) parts.push(`这一镜要追加 / 修改的剧情（只改这一镜，其余镜头不要跟着改）：\n${extraPlot.trim()}`);
    const prevText = describeRowForContext(prev, columns);
    if (prevText) {
        parts.push(
            keepBlocking === false
                ? `上一镜（第 ${prev?.shot_no} 镜，剧情要能接上，但**人物站位可以重新安排**，不必与它保持一致）：\n${prevText}`
                : `上一镜（第 ${prev?.shot_no} 镜，人物站位 / 场景 / 道具必须与它衔接；同场景时强制轴线锁定 + 站位差分）：\n${prevText}`,
        );
        parts.push(
            keepBlocking === false
                ? "站位说明：允许重新安排人物站位与机位轴线，但必须在「人物站位描述」里写清**新的轴线**（始终谁在画面左 / 谁在画面右）以及换边原因；剧情仍要能接上上一镜。"
                : `${STORY_SCRIPT_BLOCKING_AXIS_DIFF_RULES_ZH}\n若这一镜与上一镜场景名相同：直接锁定上一镜的左右归属，\`blocking\` / \`blocking_detail\` 用相对上一镜的差分写法。`,
        );
    }
    const nextText = describeRowForContext(next, columns);
    if (nextText) parts.push(`下一镜（第 ${next?.shot_no} 镜，这一镜不要和它冲突）：\n${nextText}`);
    const currentText = describeRowForContext(row, columns);
    if (currentText) parts.push(`这一镜当前的内容（可以全部重写，也可以只修掉不合理或缺失的字段）：\n${currentText}`);
    if (characterRefs && characterRefs.trim()) parts.push(`已提供的角色参考（请在角色1 / 角色2 字段里使用完全一致的角色名）：\n${characterRefs.trim()}`);
    // 逐镜模版同样夹在专项要求之前（理由同整表任务书）。
    if (hasStoryScriptShotTemplate(sourceText)) parts.push(STORY_SCRIPT_TEMPLATE_HINT, buildTemplateShotPlanHint(sourceText, row.shot_no));
    /**
     * 「参考风格要点」必须排在专项要求**之前**（老版本排在其后，是个坑）：
     * 它里面写着「分镜提示词按 8 段写 / 视频运动提示词按 6 段写」，与用户自定义格式直接冲突；
     * 排在自定义要求后面，模型会把它当成更晚、更强的一条，于是照样吐 `（…）+（…）`。
     * 与整表任务书同一口径：设了自定义要求 → 对应那几行整段省掉。
     */
    const hasAssetCustom = hasScriptGenerationPrompt(assetPrompt);
    const hasShotCustom = hasScriptGenerationPrompt(shotPrompt);
    parts.push(
        hasAssetCustom || hasShotCustom
            ? ["参考风格要点：", ...STORY_SCRIPT_STYLE_HINT_COMMON, ...(hasShotCustom ? [] : STORY_SCRIPT_STYLE_HINT_SHOT), ...(hasAssetCustom ? [] : STORY_SCRIPT_STYLE_HINT_ASSET)].join("\n")
            : STORY_SCRIPT_STYLE_HINT,
    );
    // 专项要求比「参考风格要点」更具体，放在它后面（越靠后越优先）。
    parts.push(...buildScriptGenerationPromptSections({ assetPrompt, shotPrompt }));
    // 资产精简：紧贴 JSON 契约之前（整表单镜同口径，压过上面所有「写全资产」的暗示）。
    if (assetLean) parts.push(STORY_SCRIPT_ASSET_LEAN_HINT);
    parts.push(STORY_SCRIPT_JSON_CONTRACT);
    parts.push(`只输出这一镜：JSON 的 rows 数组里只放 1 个元素，\`shot_no\` 必须是 ${row.shot_no}。`);
    if (sourceText.trim()) parts.push(`源剧本内容：\n${sourceText.trim()}`);
    return parts.join("\n\n");
}

/** 「只重写某一镜」的任务书（视频分镜脚本预设）。 */
function buildStoryboardRowTask({ sourceText, prompt, row, prev, next, characterRefs, extraPlot, keepBlocking, segmentSeconds, mergeMode, assetPrompt, shotPrompt, assetLean }: StoryScriptRowTaskInput): string {
    const columns = STORY_SCRIPT_STORYBOARD_COLUMNS;
    const parts = [`下面是一张分镜表的第 ${row.shot_no} 镜。请只重新生成这一镜（镜号保持 ${row.shot_no} 不变），其余镜头不要输出。`, ...STORY_SCRIPT_STORYBOARD_COMMON_RULES];
    // 同 classic：单镜模式下「这一镜 = 一整段成片」，时长必须在重写时就锁死。
    const durationHint = buildRowDurationHint(segmentSeconds, mergeMode);
    if (durationHint) parts.push(durationHint);
    if (prompt && prompt.trim()) parts.push(`用户要求：\n${prompt.trim()}`);
    if (extraPlot && extraPlot.trim()) parts.push(`这一镜要追加 / 修改的剧情（只改这一镜，其余镜头不要跟着改）：\n${extraPlot.trim()}`);
    const prevText = describeRowForContext(prev, columns);
    if (prevText) {
        parts.push(
            keepBlocking === false
                ? `上一镜（第 ${prev?.shot_no} 镜，剧情要能接上，但**人物站位可以重新安排**，不必与它保持一致）：\n${prevText}`
                : `上一镜（第 ${prev?.shot_no} 镜，场景 / 道具 / 人物站位必须与它衔接；同场景时强制轴线锁定 + 站位差分）：\n${prevText}`,
        );
        parts.push(
            keepBlocking === false
                ? "站位说明：允许重新安排人物站位与机位轴线，但必须在「人物站位描述」里写清**新的轴线**（始终谁在画面左 / 谁在画面右）以及换边原因；剧情仍要能接上上一镜。"
                : `${STORY_SCRIPT_BLOCKING_AXIS_DIFF_RULES_ZH}\n若这一镜与上一镜场景名相同：直接锁定上一镜的左右归属，\`blocking\` / \`blocking_detail\` 用相对上一镜的差分写法。`,
        );
    }
    const nextText = describeRowForContext(next, columns);
    if (nextText) parts.push(`下一镜（第 ${next?.shot_no} 镜，这一镜不要和它冲突）：\n${nextText}`);
    const currentText = describeRowForContext(row, columns);
    if (currentText) parts.push(`这一镜当前的内容（可以全部重写，也可以只修掉不合理或缺失的字段）：\n${currentText}`);
    if (characterRefs && characterRefs.trim()) parts.push(`已提供的角色参考（请在画面描述 / 关键视觉 / 主体动作里使用完全一致的角色名）：\n${characterRefs.trim()}`);
    // 与整表生成同口径：两路专项要求各管一摊（资产 / 画面与提示词写法）。
    parts.push(...buildScriptGenerationPromptSections({ assetPrompt, shotPrompt }));
    // 资产精简（同 classic：紧贴输出契约之前）。
    if (assetLean) parts.push(STORY_SCRIPT_ASSET_LEAN_HINT);
    parts.push(`只输出这一镜：Markdown 表格只保留表头 + 这 1 行；若用 JSON，rows 里只放 1 个元素，\`shot_no\` 必须是 ${row.shot_no}。`);
    if (sourceText.trim()) parts.push(`创意大纲 / 源内容：\n${sourceText.trim()}`);
    return parts.join("\n\n");
}

/** 第四套铺链路追加风格时的行首（冒号在加粗里面，与同套其它字段一致）。 */
export const STORY_SCRIPT_DIRECTOR_STYLE_LINE_PREFIX = "- **视觉风格：**";

/** 这一行是不是「视觉风格」字段（含老写法 `视觉风格：` 与第四套 `- **视觉风格：**`）。 */
export function isStoryScriptStyleLine(line: unknown): boolean {
    return /^\s*(?:-\s*)?\*{0,2}\s*视觉风格\s*\*{0,2}\s*[：:]/.test(String(line ?? "").trim());
}

/**
 * 「风格类字段行」的宽口径：`视觉风格 / 画面风格 / 影像风格 / 风格提示词 / 独立风格提示词 / 风格`，
 * 兼容 `- **视觉风格：**…`（第四套）与裸写 `视觉风格：…`（其余套）。
 * 与 H3 那份 `H3_SCAFFOLD_STYLE_LABELS` 同一份名单，但这里是**铺链路**用的，别混。
 */
export function isStoryScriptStyleFieldLine(line: unknown): boolean {
    return /^\s*(?:[-*]\s*)?\*{0,2}\s*(?:独立风格提示词|风格提示词|视觉风格|画面风格|影像风格|风格)\s*\*{0,2}\s*[：:]/.test(String(line ?? "").trim());
}

/**
 * 剥掉提示词里的风格类字段行（用户 2026-11-08 第 06 条）。
 *
 * 用在**视频节点**提示词上：脚本节点选了风格模板后，风格由生成时的 `composeStyledPrompt` 拼到尾部，
 * 视频窗口里再带一行 `视觉风格：…` 就是两份 —— 而且 H3 会把那段裸中文当旁白念出来
 * （`keepStyleFields` 默认关就是为这个）。图片节点不吃这一刀：风格文字对出图还是有用的。
 *
 * 只按「整行是风格字段」删，行内混着别的字段（对白 + 风格挤一行）不在这里处理 —— 那是 H3 那层的活。
 * 删完把连续空行收成一段，免得每镜末尾留个空洞。
 */
export function stripStoryScriptStyleLines(prompt: unknown): string {
    const text = storyScriptCellText(prompt);
    if (!text) return "";
    const lines = text.split("\n");
    if (!lines.some((line) => isStoryScriptStyleFieldLine(line))) return text;
    return lines
        .filter((line) => !isStoryScriptStyleFieldLine(line))
        .join("\n")
        .replace(/\n{3,}/g, "\n\n")
        .trim();
}

/**
 * 把这一镜的「风格提示词」拼进图片 / 视频提示词。
 *
 * 为什么是「追加在末尾」而不是塞进分镜提示词的第 7 段：分镜提示词由模型生成、用户可能手改，
 * 去改它的内部结构风险太大；追加一行最直观，用户在图片节点的输入框里一眼能看到风格是什么。
 * 三个不写的情况：风格为空 / 风格是 `无` / 提示词里本来就含这段文字（避免重复两遍）。
 * 只认字符串：这一列是自由文本，数字 / 对象出现在这里只能是模型的脏数据，拼成「视觉风格：123」纯属污染。
 *
 * `options.directorFormat`（第四套）：写成 `- **视觉风格：**…`（用户 2026-10-27）。
 */
export function withStoryScriptStyle(prompt: string, style?: unknown, options?: { directorFormat?: boolean }): string {
    const base = (prompt || "").trim();
    const styleText = typeof style === "string" ? storyScriptCellText(style) : "";
    if (!styleText) return base;
    const line = options?.directorFormat ? `${STORY_SCRIPT_DIRECTOR_STYLE_LINE_PREFIX}${styleText}` : `视觉风格：${styleText}`;
    if (!base) return line;
    if (base.includes(styleText)) return base;
    return `${base}\n${line}`;
}

/**
 * 这一镜该用的风格提示词。
 *
 * 预设自带的 `style_prompt` 列优先；用户用「新建列」把风格单独拎出去时（列名如「场景风格」「风格提示词」），
 * 自建列里第一个非空值兜底 —— 否则一键铺链明明看得到那一列，却不会把它带进图片 / 视频节点。
 */
function normalizeDialogueForMatch(value: unknown): string {
    return String(value ?? "")
        .replace(/[“”"「」『』【】\[\]（）()：:，,。！？!?、；;…—–\-]/gu, "")
        .replace(/\s+/gu, "");
}

/** 对白修复只拿汉字比较；人名、编号、标点和空白都不参与。 */
function dialogueHanText(value: unknown): string {
    return String(value ?? "").match(/[\p{Script=Han}]/gu)?.join("") || "";
}

/**
 * 源文里所有足够长的汉字片段。
 * 人物说话行是优先候选，但普通叙述里的原句也要保留：
 * 「只有两条活路」不一定带引号或人名，分镜表仍必须逐字照搬。
 */
function extractSourceHanSegments(sourceText: string): string[] {
    const segments: string[] = [];
    for (const match of String(sourceText || "").matchAll(/[\p{Script=Han}]{4,160}/gu)) {
        const segment = match[0];
        if (segment) segments.push(segment);
    }
    return Array.from(new Set(segments));
}

type SourceDialogueLine = { speaker: string; text: string };

const NON_DIALOGUE_SPEAKERS = new Set([
    "场景",
    "地点",
    "时间",
    "人物",
    "角色",
    "道具",
    "内景",
    "外景",
    "字幕",
    "标题",
    "集数",
    "场次",
    "镜号",
    "时长",
    "画面",
    "动作",
    "音效",
    "备注",
    "说明",
    "大纲",
    "梗概",
    "故事",
    "剧情",
    "出场",
    "服装",
    "造型",
    "天气",
    "光线",
    "镜头",
    "转场",
    "配乐",
    "类型",
    "编号",
    "对白",
    "台词",
    "台词旁白",
    "原文台词",
    "对话",
    "旁白",
]);

/** 说话人：角色名后可带「（低声）」或写成「【角色】」。 */
const SOURCE_DIALOGUE_SPEAKER = String.raw`(?:【\s*)?([\p{Script=Han}A-Za-z0-9][\p{Script=Han}A-Za-z0-9·]{0,23})(?:\s*】)?(?:\s*[（(][^）)\n]{1,16}[）)])?`;

function isSourceDialogueSpeaker(speaker: string): boolean {
    return Boolean(speaker) && !NON_DIALOGUE_SPEAKERS.has(speaker);
}

/** 剧本换行和 `<br>` 先归一，后面按行或按说话人抽台词都用这一份。 */
function normalizeDialogueSourceText(sourceText: string): string {
    return String(sourceText || "")
        .replace(/\r\n?/g, "\n")
        .replace(/<br\s*\/?>/giu, "\n");
}

function isLikelyDialogueSpeaker(speaker: string): boolean {
    const name = speaker.trim();
    if (!isSourceDialogueSpeaker(name) || Array.from(name).length < 2) return false;
    return !/^(他说|她说|你说|我说|他说道|她说道)$/u.test(name);
}

/**
 * 抽出 `角色：台词`。
 * 默认只认行首；剧本被收成一段、行首抽不全时，再允许句号后的说话人，并截到下一位说话人之前。
 */
/** 剧本被收成一段时，台词后面常跟着叙述。句号后若已不像接着说，就截在上一句。 */
function trimFlatDialogueNarration(text: string, speakers: readonly string[]): string {
    const names = Array.from(new Set(speakers.filter(Boolean))).sort((left, right) => right.length - left.length);
    const parts = text
        .split(/(?<=[。！？!?])/u)
        .map((part) => part.trim())
        .filter(Boolean);
    if (parts.length <= 1) return text.trim();
    const kept = [parts[0]];
    for (const part of parts.slice(1)) {
        if (names.some((name) => part.startsWith(name))) break;
        if (!/[我你您吗呢吧？?]/.test(part)) break;
        kept.push(part);
    }
    return kept.join("");
}

function collectSpokenSourceDialogue(sourceText: string, allowInline: boolean): Array<SourceDialogueLine & { index: number }> {
    const found: Array<SourceDialogueLine & { index: number }> = [];
    const lead = allowInline ? String.raw`(?:^|\n|[。！？!?；;」”"'』])` : String.raw`(?:^|\n)`;
    const spoken = new RegExp(String.raw`${lead}\s*(?:\*\*)?\s*${SOURCE_DIALOGUE_SPEAKER}\s*(?:\*\*)?\s*(?:说|道|讲)?\s*[：:]\s*`, "gu");
    const matches = Array.from(sourceText.matchAll(spoken));
    const speakers = matches.map((match) => match[1]?.trim() || "").filter((speaker) => isLikelyDialogueSpeaker(speaker));
    matches.forEach((match, matchIndex) => {
        const speaker = match[1]?.trim() || "";
        if (!isLikelyDialogueSpeaker(speaker)) return;
        const start = (match.index ?? 0) + match[0].length;
        const nextMatch = matchIndex + 1 < matches.length ? matches[matchIndex + 1] : null;
        // 行内匹配会把上一句末尾的句号当成下一句的开头。句末标点要留在上一句里。
        let nextStart = nextMatch ? (nextMatch.index ?? sourceText.length) : sourceText.length;
        if (nextMatch && /^[。！？!?；;」”"'』]/.test(nextMatch[0])) nextStart += 1;
        const newlineAt = sourceText.indexOf("\n", start);
        let end = nextStart;
        if (newlineAt >= 0) end = Math.min(end, newlineAt);
        let text = sourceText
            .slice(start, end)
            .trim()
            .replace(/^[“"「]|[”"」]$/gu, "")
            .trim();
        if (allowInline && (newlineAt < 0 || newlineAt >= nextStart)) text = trimFlatDialogueNarration(text, speakers);
        if (!text || normalizeDialogueForMatch(text).length < 1) return;
        found.push({ speaker, text, index: match.index ?? 0 });
    });
    return found;
}

/** 剧本里写明的出场人名。有名单时，叙述句里的「她在扉页写下：」不能当成台词。 */
function extractSourceCastNames(sourceText: string): Set<string> {
    const names = new Set<string>();
    for (const match of String(sourceText || "").matchAll(/(?:出场人物|出场|人物|角色)\s*[：:]\s*([^\n]+)/gu)) {
        const body = match[1].split(/[｜|]/)[0] || "";
        for (const raw of body.split(/[、，,;；]/)) {
            const name = raw
                .replace(/[（(][^）)]*[）)]/g, "")
                .replace(/[^\p{Script=Han}A-Za-z0-9·]/gu, "")
                .trim();
            if (isLikelyDialogueSpeaker(name)) names.add(name);
        }
    }
    return names;
}

function dialogueSpeakerAllowed(speaker: string, cast: ReadonlySet<string>): boolean {
    if (!speaker) return true;
    if (!isLikelyDialogueSpeaker(speaker)) return false;
    if (cast.size) return cast.has(speaker);
    if (speaker.length > 4 && /^(?:他|她|我|这|那)|(?:写下|说道|问道|看着|拿着)/u.test(speaker)) return false;
    return Array.from(speaker).length <= 6;
}

/** 源稿里的一句人物台词：保留说话人和原文顺序，供分镜表补漏、纠序。 */
function extractOrderedSourceDialogue(sourceText: string): SourceDialogueLine[] {
    const text = normalizeDialogueSourceText(sourceText);
    const cast = extractSourceCastNames(text);
    const lineSpoken = collectSpokenSourceDialogue(text, false);
    const inlineSpoken = collectSpokenSourceDialogue(text, true);
    // 剧本已经分行时，按行抽才能保住句末标点。行内抽只在整段没有换行、按行抽不到台词时使用。
    const picked = lineSpoken.length > 0 && (text.includes("\n") || lineSpoken.length >= inlineSpoken.length) ? lineSpoken : inlineSpoken.length > lineSpoken.length ? inlineSpoken : lineSpoken;
    const found = picked.filter((item) => dialogueSpeakerAllowed(item.speaker, cast));
    const quoted = new RegExp(String.raw`(?:^|\n)\s*${SOURCE_DIALOGUE_SPEAKER}?\s*[「“"]([^」”"\n]{1,240})[」”"]`, "gu");
    for (const match of text.matchAll(quoted)) {
        const speaker = match[1]?.trim() || "";
        const line = match[2]?.trim() || "";
        if (speaker && !dialogueSpeakerAllowed(speaker, cast)) continue;
        if (!line || normalizeDialogueForMatch(line).length < 1) continue;
        const index = match.index ?? 0;
        if (found.some((item) => Math.abs(item.index - index) < 2 || (item.text === line && item.speaker === speaker))) continue;
        found.push({ speaker, text: line, index });
    }
    return found.sort((left, right) => left.index - right.index).map(({ speaker, text: line }) => ({ speaker, text: line }));
}

/**
 * 对白修复用的剧本原文。
 * 手填来源如果只是一句生成要求、真正剧本在连线文本里，仍能拿到带「角色：台词」的那一份。
 * 同一份剧本既在来源框又在连线里时只留一份，避免同一句被重排两次。
 */
export function resolveStoryScriptDialogueSource(...parts: Array<string | undefined | null>): string {
    const texts = Array.from(new Set(parts.map((part) => String(part || "").trim()).filter(Boolean)));
    const withDialogue = texts.filter((text) => extractOrderedSourceDialogue(text).length > 0);
    const pool = withDialogue.length ? withDialogue : texts;
    const distinct = pool.filter((text, index) => !pool.some((other, otherIndex) => otherIndex !== index && other.length > text.length && other.includes(text)));
    return distinct.join("\n\n");
}

function extractSourceDialogueLines(sourceText: string): string[] {
    const lines: string[] = [];
    const quoted = /(?:^|\n)\s*(?:\*\*)?[^\n：:]{1,24}(?:\*\*)?\s*[：:]\s*[“"「]([^”"」]{2,120})[”"」]/gu;
    for (const match of sourceText.matchAll(quoted)) {
        const line = match[1]?.trim();
        if (line) lines.push(line);
    }
    // 人物说话有两种常见写法：
    // ① `张三：“明天吃什么？”`，引号内是台词；
    // ② `**娄把头**：脚行不吃军阀的粮`，加粗人名后的整段是台词，不要求再加引号。
    // 冒号可能位于 `**` 外侧，所以先整行识别，再只保留冒号后的说话内容。
    const spoken = new RegExp(String.raw`(?:^|\n)\s*(?:\*\*)?\s*${SOURCE_DIALOGUE_SPEAKER}\s*(?:\*\*)?\s*[：:]\s*([^\n]{2,160})`, "gu");
    for (const match of String(sourceText || "").matchAll(spoken)) {
        const speaker = match[1]?.trim() || "";
        const line = match[2]?.trim().replace(/^[“"「]|[”"」]$/gu, "").trim();
        if (!isSourceDialogueSpeaker(speaker) || !line) continue;
        const normalized = normalizeDialogueForMatch(line);
        if (normalized.length >= 4 && normalized.length <= 120) lines.push(line);
    }
    return Array.from(new Set(lines));
}

function dialogueEditDistance(left: string, right: string): number {
    const rows = Array.from({ length: left.length + 1 }, (_, index) => index);
    for (let rightIndex = 1; rightIndex <= right.length; rightIndex += 1) {
        let previous = rows[0];
        rows[0] = rightIndex;
        for (let leftIndex = 1; leftIndex <= left.length; leftIndex += 1) {
            const current = rows[leftIndex];
            rows[leftIndex] = left[leftIndex - 1] === right[rightIndex - 1]
                ? previous
                : Math.min(previous, rows[leftIndex], rows[leftIndex - 1]) + 1;
            previous = current;
        }
    }
    return rows[left.length];
}

function repairDialogueWindow(han: string, sourceLines: readonly string[]): string {
    if (han.length < 4 || han.length > 24) return han;
    // 原文里已经有这段字，就不要再滑到旁边同长度的窗口，否则半句会被改成下一截。
    if (sourceLines.some((line) => dialogueHanText(line).includes(han))) return han;
    const windows: string[] = [];
    for (const line of sourceLines) {
        const candidate = dialogueHanText(line);
        if (candidate.length < han.length || candidate.length > han.length + 160) continue;
        for (let index = 0; index <= candidate.length - han.length; index += 1) {
            windows.push(candidate.slice(index, index + han.length));
        }
    }
    let best = "";
    let bestDistance = Number.POSITIVE_INFINITY;
    let ties = 0;
    for (const candidate of windows) {
        const distance = dialogueEditDistance(han, candidate);
        if (distance === 0 || distance > 2) continue;
        if (distance < bestDistance) {
            best = candidate;
            bestDistance = distance;
            ties = 1;
        } else if (distance === bestDistance && best !== candidate) {
            ties += 1;
        }
    }
    return best && ties === 1 ? best : han;
}

function repairDialogueFragment(fragment: string, sourceLines: readonly string[]): string {
    const normalized = normalizeDialogueForMatch(fragment);
    if (normalized.length < 4 || normalized.length > 160) return fragment;
    const exact = sourceLines.find((line) => normalizeDialogueForMatch(line) === normalized);
    if (exact) return exact;
    // 标签和台词可能连成一个汉字串，例如「原文台词脚行不吃字阀的粮」。
    // 先修最长的连续片段，修完后再看更短的片段，避免被前面的标签拖过长度上限。
    const runs = fragment.match(/[\p{Script=Han}]{4,24}/gu) || [];
    if (runs.length !== 1) {
        let changed = fragment;
        for (const run of [...runs].sort((left, right) => right.length - left.length)) {
            const repairedRun = repairDialogueWindow(run, sourceLines);
            if (repairedRun !== run) changed = changed.replace(run, repairedRun);
        }
        if (changed !== fragment) return changed;
    }
    const han = runs.length === 1 ? runs[0] : "";
    if (han.length < 4 || han.length > 24) return fragment;
    // 分镜表经常只放原句的前半段。长度差超过两个字时不能整句替换，
    // 但可以在唯一的原句内部寻找同长度窗口，把“字条”这种一两个错字拉回原文。
    // 只替换这一段汉字，不能把修正窗口按顺序铺回人名，否则「姜稚雅：别再找我」会被切成「过别再：找」。
    const best = repairDialogueWindow(han, sourceLines);
    if (!best || best === han) return fragment;
    return fragment.replace(han, best);
}

function dialogueSpeechHan(value: string): string {
    const candidate = splitDialogueCandidate(value);
    return dialogueHanText(candidate.text || value);
}

function isHanSubsequence(shortText: string, longText: string): boolean {
    let index = 0;
    for (const char of longText) {
        if (char === shortText[index]) index += 1;
        if (index >= shortText.length) return true;
    }
    return index >= shortText.length;
}

/** 按汉字位置切回剧本原句，标点和原句里的字都留着。 */
function sliceSourceDialogueByHan(sourceText: string, speechHan: string): string {
    if (!speechHan) return "";
    const chars = Array.from(sourceText);
    const hanAt: number[] = [];
    chars.forEach((char, index) => {
        if (/\p{Script=Han}/u.test(char)) hanAt.push(index);
    });
    const sourceHan = hanAt.map((index) => chars[index]).join("");
    const startHan = sourceHan.indexOf(speechHan);
    if (startHan < 0) return "";
    const from = hanAt[startHan];
    let to = hanAt[startHan + speechHan.length - 1] + 1;
    while (to < chars.length && !/\p{Script=Han}/u.test(chars[to])) to += 1;
    return chars.slice(from, to).join("").trim();
}

function findSourceDialogueIndex(part: string, sourceLines: readonly SourceDialogueLine[], used: ReadonlySet<number>): number {
    const speechHan = dialogueSpeechHan(part);
    if (speechHan.length < 1) return -1;
    const speaker = splitDialogueCandidate(part).speaker;
    let best = -1;
    let bestScore = 0;
    let ties = 0;
    sourceLines.forEach((line, index) => {
        if (used.has(index)) return;
        const sourceHan = dialogueHanText(line.text);
        if (!sourceHan) return;
        const speakerPenalty = speaker && line.speaker && speaker !== line.speaker && !speaker.includes(line.speaker) && !line.speaker.includes(speaker) ? 8 : 0;
        let score = 0;
        if (sourceHan === speechHan) score = 100;
        else if (sourceHan.includes(speechHan)) score = 80 + Math.min(speechHan.length, 20);
        else if (speechHan.includes(sourceHan) && sourceHan.length >= 4) score = 70;
        else if (speechHan.length >= 4 && sourceHan.length >= 4) {
            const distance = dialogueEditDistance(speechHan, sourceHan);
            if (distance > 0 && distance <= 2) score = 64 - distance;
            else if (sourceHan.length - speechHan.length > 0 && sourceHan.length - speechHan.length <= 2 && isHanSubsequence(speechHan, sourceHan)) score = 62;
            else if (splitDialogueClauses(line.text).some((clause) => {
                const clauseHan = dialogueHanText(clause);
                return clauseHan.length >= 2 && (clauseHan.includes(speechHan) || speechHan.includes(clauseHan) || (clauseHan.length >= 4 && dialogueEditDistance(speechHan, clauseHan) <= 2));
            })) score = 60;
        }
        score -= speakerPenalty;
        if (score <= 0) return;
        if (score > bestScore) {
            best = index;
            bestScore = score;
            ties = 1;
        } else if (score === bestScore) {
            ties += 1;
        }
    });
    return best >= 0 && ties === 1 ? best : -1;
}

function bestMatchingDialogueClause(speechHan: string, line: SourceDialogueLine): string {
    let best = "";
    let bestScore = 0;
    for (const clause of splitDialogueClauses(line.text)) {
        const clauseHan = dialogueHanText(clause);
        if (!clauseHan || !speechHan) continue;
        let score = 0;
        if (clauseHan === speechHan) score = 100;
        else if (clauseHan.includes(speechHan) || speechHan.includes(clauseHan)) score = 80 + Math.min(speechHan.length, clauseHan.length);
        else if (speechHan.length >= 4 && clauseHan.length >= 4) {
            const distance = dialogueEditDistance(speechHan, clauseHan);
            const limit = Math.max(2, Math.ceil(Math.max(speechHan.length, clauseHan.length) * 0.5));
            if (distance <= limit) score = 60 - distance;
        }
        if (score > bestScore) {
            best = clause;
            bestScore = score;
        }
    }
    return bestScore > 0 ? best : "";
}

function copyMatchedDialogue(part: string, line: SourceDialogueLine): string {
    const speechHan = dialogueSpeechHan(part);
    const sourceHan = dialogueHanText(line.text);
    const missing = sourceHan.length - speechHan.length;
    const closeToWholeLine = speechHan !== sourceHan && missing >= 0 && missing <= 2 && speechHan.length >= 4 && (isHanSubsequence(speechHan, sourceHan) || dialogueEditDistance(speechHan, sourceHan) <= 2);
    let copied = line.text;
    if (speechHan && speechHan !== sourceHan && !closeToWholeLine) {
        if (sourceHan.includes(speechHan)) copied = sliceSourceDialogueByHan(line.text, speechHan) || line.text;
        else copied = bestMatchingDialogueClause(speechHan, line) || part;
    }
    const speaker = splitDialogueCandidate(part).speaker || line.speaker;
    return speaker ? `${speaker}：${copied}` : copied;
}

/** 模型对白里的一句：拆开说话人，只拿台词本体做匹配。 */
function splitDialogueCandidate(value: string): { speaker: string; text: string } {
    const line = value.trim();
    const match = line.match(/^([^：:\n]{1,24})\s*[：:]\s*([\s\S]+)$/);
    if (!match) return { speaker: "", text: line };
    return { speaker: match[1].trim(), text: match[2].trim() };
}

/**
 * 对白列按源稿顺序重建。
 * 模型漏句时补回，顺序颠倒时重排；完全对不上源稿时保留原值，不凭空改写。
 */
function restoreOrderedDialogue(value: unknown, sourceLines: readonly SourceDialogueLine[]): string {
    const text = storyScriptCellText(value);
    if (!sourceLines.length || !text || text === "无" || text === "无。") return text;
    const parts = text.split(/\n+/).map((part) => part.trim()).filter(Boolean);
    const used = new Set<number>();
    const restored = parts.map((part) => {
        const index = findSourceDialogueIndex(part, sourceLines, used);
        if (index < 0) return part;
        const line = sourceLines[index];
        const speechHan = dialogueSpeechHan(part);
        const sourceHan = dialogueHanText(line.text);
        // 整句对上才占用这一句。半句只抄剧本里对应的那一段，避免同一句被后一行再抄一遍时对不上。
        if (speechHan === sourceHan || (sourceHan.includes(speechHan) && sourceHan.length - speechHan.length <= 2)) used.add(index);
        return copyMatchedDialogue(part, line);
    });
    return restored.join("\n");
}

/** 长文本里的台词按句修复，保留句读、引号和人名等非汉字结构。 */
function repairDialogueText(value: unknown, sourceLines: readonly string[]): string {
    const text = storyScriptCellText(value);
    if (!text || text === "无" || text === "无。") return text;
    return text
        .split(/(?<=[。！？!?，,])/u)
        .map((part) => repairDialogueFragment(part, sourceLines))
        .join("");
}

const DIALOGUE_KEEP_TAIL_HAN = 5;

function dialogueHanCount(value: string): number {
    return dialogueHanText(value).length;
}

/** 对白只在标点后切开，标点留在前半句。 */
function splitDialogueClauses(text: string): string[] {
    const parts = String(text || "")
        .split(/(?<=[。！？!?；;，,])/u)
        .map((part) => part.trim())
        .filter(Boolean);
    return parts.length ? parts : String(text || "").trim() ? [String(text).trim()] : [];
}

function formatSourceDialogueLine(speaker: string, text: string): string {
    const body = String(text || "").trim();
    if (!body) return "";
    return speaker ? `${speaker}：${body}` : body;
}

function rowDialogueParts(value: unknown): string[] {
    const text = storyScriptCellText(value);
    if (!text) return [];
    return text
        .split(/\n+/)
        .map((part) => part.trim())
        .filter(Boolean);
}

function dialoguePartOverlapsLine(part: string, line: SourceDialogueLine): boolean {
    const han = dialogueSpeechHan(part);
    const sourceHan = dialogueHanText(line.text);
    if (!han || !sourceHan) return false;
    if (han === sourceHan) return true;
    if (han.length >= 2 && (sourceHan.includes(han) || han.includes(sourceHan))) return true;
    if (han.length < 4 || sourceHan.length < 4) return false;
    if (dialogueEditDistance(han, sourceHan) <= 2) return true;
    const speaker = splitDialogueCandidate(part).speaker;
    if (speaker && line.speaker && (speaker === line.speaker || speaker.includes(line.speaker) || line.speaker.includes(speaker))) {
        const limit = Math.max(2, Math.ceil(Math.max(han.length, sourceHan.length) * 0.5));
        if (dialogueEditDistance(han, sourceHan) <= limit) return true;
    }
    return splitDialogueClauses(line.text).some((clause) => {
        const clauseHan = dialogueHanText(clause);
        if (clauseHan.length >= 2 && (clauseHan.includes(han) || han.includes(clauseHan))) return true;
        if (clauseHan.length >= 4 && dialogueEditDistance(han, clauseHan) <= 2) return true;
        const speaker = splitDialogueCandidate(part).speaker;
        if (speaker && line.speaker && (speaker === line.speaker || speaker.includes(line.speaker) || line.speaker.includes(speaker))) {
            const limit = Math.max(2, Math.ceil(Math.max(han.length, clauseHan.length) * 0.5));
            if (clauseHan.length >= 4 && han.length >= 4 && dialogueEditDistance(han, clauseHan) <= limit) return true;
        }
        return false;
    });
}

function matchingDialogueRowIndexes(rows: readonly StoryScriptRow[], line: SourceDialogueLine): number[] {
    const indexes: number[] = [];
    rows.forEach((row, index) => {
        if (rowDialogueParts(row.dialogue).some((part) => dialoguePartOverlapsLine(part, line))) indexes.push(index);
    });
    return indexes;
}

function rowSpeechHanForLine(row: StoryScriptRow, line: SourceDialogueLine): string {
    return rowDialogueParts(row.dialogue)
        .filter((part) => dialoguePartOverlapsLine(part, line))
        .map((part) => dialogueSpeechHan(part))
        .join("");
}

function lineCoveredHanCount(rows: readonly StoryScriptRow[], slots: readonly number[], line: SourceDialogueLine): number {
    const sourceHan = dialogueHanText(line.text);
    let cursor = 0;
    for (const index of slots) {
        const han = rowSpeechHanForLine(rows[index], line);
        if (!han) continue;
        const at = sourceHan.indexOf(han, cursor);
        if (at >= 0) cursor = at + han.length;
        else if (sourceHan.includes(han)) cursor = Math.max(cursor, sourceHan.indexOf(han) + han.length);
    }
    return cursor;
}

function rowOwnsLaterDialogue(row: StoryScriptRow, laterLines: readonly SourceDialogueLine[]): boolean {
    return laterLines.some((line) => rowDialogueParts(row.dialogue).some((part) => dialoguePartOverlapsLine(part, line)));
}

/**
 * 模型把一句拆到下一镜、但后半句被改写时，仍把后一镜算进这一句的拆镜范围。
 * 后一镜已经是别人的台词，或这一句只剩不超过 5 个字，就不再往后拆。
 */
function extendSplitDialogueSlots(
    rows: readonly StoryScriptRow[],
    slots: readonly number[],
    line: SourceDialogueLine,
    laterLines: readonly SourceDialogueLine[],
): number[] {
    if (!slots.length) return [];
    const next = [...slots];
    const sourceHan = dialogueHanText(line.text);
    const remaining = sourceHan.length - lineCoveredHanCount(rows, next, line);
    if (remaining <= DIALOGUE_KEEP_TAIL_HAN) return next;
    const limit = rows.length;
    for (let index = next[next.length - 1] + 1; index < limit; index += 1) {
        if (next.includes(index)) continue;
        if (!storyScriptCellText(rows[index]?.dialogue)) break;
        if (rowOwnsLaterDialogue(rows[index], laterLines)) break;
        const overlaps = rowDialogueParts(rows[index].dialogue).some((part) => dialoguePartOverlapsLine(part, line));
        const nextSpeaker = splitDialogueCandidate(rowDialogueParts(rows[index].dialogue)[0] || "").speaker;
        const sameSpeaker = Boolean(line.speaker && nextSpeaker && (nextSpeaker === line.speaker || nextSpeaker.includes(line.speaker) || line.speaker.includes(nextSpeaker)));
        // 后一镜已经写了别人的台词，不能把上一句继续吞进去。同一人被改写的后半句仍算拆镜。
        if (!overlaps && !sameSpeaker) break;
        next.push(index);
        if (sourceHan.length - lineCoveredHanCount(rows, next, line) <= DIALOGUE_KEEP_TAIL_HAN) break;
    }
    return next;
}

/**
 * 把一句拆到多镜：只按标点分段，并尽量顺着模型原来的断点。
 * 没有第二处标点时整句留在第一镜；末镜只剩不超过 5 个字时并回前一镜。
 */
function distributeDialogueClauses(clauses: readonly string[], rows: readonly StoryScriptRow[], slots: readonly number[], line: SourceDialogueLine): string[] {
    const shotCount = slots.length;
    if (shotCount <= 0) return [];
    if (shotCount === 1 || clauses.length <= 1) {
        return [clauses.join(""), ...Array.from({ length: Math.max(0, shotCount - 1) }, () => "")];
    }
    // 拆镜只按剧本原句的标点顺序往下切。模型漏掉的半句补回原位，不能按模型改过的先后重排。
    const groups = Array.from({ length: shotCount }, () => [] as string[]);
    let clauseIndex = 0;
    for (let slot = 0; slot < shotCount; slot += 1) {
        const remainingSlots = shotCount - slot;
        const remainingClauses = clauses.length - clauseIndex;
        if (remainingClauses <= 0) break;
        if (slot === shotCount - 1) {
            groups[slot].push(...clauses.slice(clauseIndex));
            clauseIndex = clauses.length;
            break;
        }
        const modelHan = dialogueHanText(rowSpeechHanForLine(rows[slots[slot]], line)).length;
        const reserve = Math.min(remainingSlots - 1, remainingClauses - 1);
        let takenHan = 0;
        while (clauseIndex < clauses.length - reserve) {
            const clause = clauses[clauseIndex];
            if (groups[slot].length && modelHan > 0 && takenHan >= modelHan) break;
            groups[slot].push(clause);
            takenHan += dialogueHanCount(clause);
            clauseIndex += 1;
            if (modelHan > 0 && takenHan >= modelHan) break;
            if (modelHan <= 0) break;
        }
        if (!groups[slot].length && clauseIndex < clauses.length - reserve) {
            groups[slot].push(clauses[clauseIndex]);
            clauseIndex += 1;
        }
    }
    if (clauseIndex < clauses.length) groups[shotCount - 1].push(...clauses.slice(clauseIndex));
    for (let index = groups.length - 1; index > 0; index -= 1) {
        const text = groups[index].join("");
        if (text && dialogueHanCount(text) <= DIALOGUE_KEEP_TAIL_HAN) {
            groups[index - 1].push(...groups[index]);
            groups[index] = [];
        }
    }
    return groups.map((group) => group.join(""));
}

function rowDialogueSpeaker(row: StoryScriptRow | undefined): string {
    return splitDialogueCandidate(rowDialogueParts(row?.dialogue)[0] || "").speaker;
}

function missingDialogueRowIndex(pieces: ReadonlyArray<readonly SourceDialogueLine[]>, rows: readonly StoryScriptRow[], afterIndex: number, beforeIndex: number, speaker: string): number {
    const start = Math.max(0, afterIndex + 1);
    const end = Math.min(pieces.length, Math.max(start, beforeIndex));
    for (let index = start; index < end; index += 1) {
        const current = storyScriptCellText(rows[index]?.dialogue);
        if (!pieces[index].length && (!current || current === "无")) return index;
    }
    for (let index = start; index < end; index += 1) {
        if (pieces[index].length) continue;
        const currentSpeaker = rowDialogueSpeaker(rows[index]);
        if (speaker && currentSpeaker && (currentSpeaker === speaker || currentSpeaker.includes(speaker) || speaker.includes(currentSpeaker))) return index;
    }
    return -1;
}

function composeRebalancedDialogue(pieces: readonly SourceDialogueLine[]): string {
    if (!pieces.length) return "无";
    const merged: SourceDialogueLine[] = [];
    for (const piece of pieces) {
        const last = merged[merged.length - 1];
        if (last && last.speaker === piece.speaker) last.text = `${last.text}${piece.text}`;
        else merged.push({ speaker: piece.speaker, text: piece.text });
    }
    return merged.map((piece) => formatSourceDialogueLine(piece.speaker, piece.text)).filter(Boolean).join("\n") || "无";
}

/**
 * 拆镜后的对白按剧本重排。
 * 模型改写或补写的半句丢掉，改抄原句；跨镜只在标点处切开。
 */
function rebalanceStoryScriptDialogue(rows: readonly StoryScriptRow[], sourceLines: readonly SourceDialogueLine[]): StoryScriptRow[] {
    if (!rows.length || !sourceLines.length) return [...rows];
    const pieces: SourceDialogueLine[][] = rows.map(() => []);
    const matched = sourceLines.map((line) => matchingDialogueRowIndexes(rows, line));
    let cursor = -1;
    sourceLines.forEach((line, lineIndex) => {
        let slots = matched[lineIndex];
        if (!slots.length) {
            const nextMatched = matched.slice(lineIndex + 1).find((item) => item.length)?.[0] ?? rows.length;
            const placed = missingDialogueRowIndex(pieces, rows, cursor, nextMatched, line.speaker);
            if (placed >= 0) slots = [placed];
            else return;
        } else {
            slots = extendSplitDialogueSlots(rows, slots, line, sourceLines.slice(lineIndex + 1));
        }
        const clauses = splitDialogueClauses(line.text);
        const parts = distributeDialogueClauses(clauses, rows, slots, line);
        slots.forEach((rowIndex, slot) => {
            const text = parts[slot];
            if (!text) return;
            pieces[rowIndex].push({ speaker: line.speaker, text });
        });
        cursor = Math.max(cursor, ...slots);
    });
    return rows.map((row, index) => {
        const dialogue = composeRebalancedDialogue(pieces[index]);
        return dialogue === String(row.dialogue ?? "") ? row : { ...row, dialogue };
    });
}

function dialogueSpeechBody(value: unknown): string {
    const text = storyScriptCellText(value).trim();
    if (!text || text === "无") return "";
    return text
        .split(/\n+/)
        .map((line) => splitDialogueCandidate(line).text.replace(/^[“"「『]|[”"」』]$/gu, "").trim())
        .filter(Boolean)
        .join("\n");
}

function videoPromptDialogueSlot(dialogue: unknown): string {
    const text = storyScriptCellText(dialogue).trim();
    if (!text || text === "无") return "无";
    return text.replace(/\n+/g, " ");
}

function isVideoDialogueLabel(label: string): boolean {
    return /^(对白|台词与声音|台词旁白|原文台词|对话台词与语气|台词)$/.test(label.replace(/\s+/g, ""));
}

function isVideoPromptFieldLabel(label: string): boolean {
    return /^(时长|转场建议|景别|景别／机位|景别\/机位|运镜|运镜方式|声音|音效|负面|主体与动作|人物动作与表演|人物站位与构图|光影与色调|画面内容|构图方式|摄影机参数|表演要求|台词与声音|对白)$/.test(label.replace(/\s+/g, ""));
}

function syncDialogueIntoVideoPrompt(prompt: unknown, dialogue: unknown, previousDialogue?: unknown): string {
    let text = String(prompt ?? "");
    if (!text.trim()) return text;
    const slot = videoPromptDialogueSlot(dialogue);
    const previousSpeech = dialogueSpeechBody(previousDialogue);
    const nextSpeech = dialogueSpeechBody(dialogue);
    if (previousSpeech && nextSpeech && previousSpeech !== nextSpeech && text.includes(previousSpeech)) {
        text = text.split(previousSpeech).join(nextSpeech);
    }
    const lines = text.split("\n");
    const out: string[] = [];
    for (let index = 0; index < lines.length; ) {
        const line = lines[index];
        const labeled = line.match(/^(\s*(?:[-*•]\s*)?(?:\*\*)?\s*([^*\n：:]{1,16}?)\s*(?:\*\*)?\s*[：:]\s*(?:\*\*)?\s*)([\s\S]*)$/);
        if (labeled && isVideoDialogueLabel(labeled[2])) {
            out.push(`${labeled[1]}${slot}`);
            index += 1;
            while (index < lines.length) {
                const next = lines[index];
                if (!next.trim()) break;
                if (/^\s*-\s*\*\*/.test(next) || /^\s*#{1,6}\s/.test(next)) break;
                const nextLabel = next.match(/^\s*(?:[-*•]\s*)?(?:\*\*)?\s*([^*\n：:]{1,16}?)\s*(?:\*\*)?\s*[：:]/);
                if (nextLabel && isVideoPromptFieldLabel(nextLabel[1])) break;
                index += 1;
            }
            continue;
        }
        out.push(line.replace(/\[对话台词与语气[：:][^\]]*\]/g, `[对话台词与语气：${slot}]`));
        index += 1;
    }
    return out.join("\n");
}

/** 分镜表对白改完后，视频运动提示词里的对白槽改抄同一句，避免铺到视频节点时仍是模型改过的字。 */
export function syncStoryScriptDialogueToVideoPrompts(rows: readonly StoryScriptRow[], previousRows?: readonly StoryScriptRow[]): StoryScriptRow[] {
    return rows.map((row, index) => {
        const previous = previousRows?.[index]?.dialogue ?? row.dialogue;
        const video = syncDialogueIntoVideoPrompt(row.video_motion_prompt, row.dialogue, previous);
        const shot = row.shot_prompt === undefined ? undefined : syncDialogueIntoVideoPrompt(row.shot_prompt, row.dialogue, previous);
        if (video === String(row.video_motion_prompt ?? "") && (shot === undefined || shot === String(row.shot_prompt ?? ""))) return row;
        return {
            ...row,
            ...(video === String(row.video_motion_prompt ?? "") ? {} : { video_motion_prompt: video }),
            ...(shot === undefined || shot === String(row.shot_prompt ?? "") ? {} : { shot_prompt: shot }),
        };
    });
}

/**
 * 源文已有明确对白时，纠正模型的近似错字（例如“两条”→“字条”）。
 * 带引号和直接输出的无引号原句都处理；近邻原句不唯一时保留模型输出，避免擅自改写。
 */
export function repairStoryScriptDialogue(rows: readonly StoryScriptRow[], sourceText: string): StoryScriptRow[] {
    // 人物说话行优先，普通叙述里的原句补在后面。窗口匹配要求唯一，
    // 所以多出来的叙述片段不会把另一句不相关的台词改掉。
    const orderedDialogue = extractOrderedSourceDialogue(sourceText);
    const sourceLines = Array.from(new Set([...extractSourceDialogueLines(sourceText), ...extractSourceHanSegments(sourceText)]));
    if (!sourceLines.length && !orderedDialogue.length) return [...rows];
    const previous = rows.map((row) => row);
    const repaired = rows.map((row) => {
        // 对白列只按剧本原句回填。错字窗口不能再改对白，否则半句会被切掉人名和汉字。
        const dialogue = orderedDialogue.length ? restoreOrderedDialogue(row.dialogue, orderedDialogue) : storyScriptCellText(row.dialogue) || String(row.dialogue ?? "");
        // 已能按剧本对白整句回填时，不再用滑窗改视频提示词，避免把半句改成旁边另一句。
        const video = orderedDialogue.length ? storyScriptCellText(row.video_motion_prompt) || String(row.video_motion_prompt ?? "") : repairDialogueText(row.video_motion_prompt, sourceLines);
        if (dialogue === storyScriptCellText(row.dialogue) && video === storyScriptCellText(row.video_motion_prompt)) return row;
        return {
            ...row,
            ...(dialogue === storyScriptCellText(row.dialogue) ? {} : { dialogue }),
            ...(video === storyScriptCellText(row.video_motion_prompt) ? {} : { video_motion_prompt: video }),
        };
    });
    const balanced = orderedDialogue.length ? rebalanceStoryScriptDialogue(repaired, orderedDialogue) : repaired;
    return orderedDialogue.length ? syncStoryScriptDialogueToVideoPrompts(balanced, previous) : balanced;
}

/** 视频提示词里的对白不带资产锁，锁只留在说话人名字后面。 */
function stripDialogueAssetLocks(value: string): string {
    return String(value || "")
        .replace(/（@[^）]+）/g, "")
        .replace(/\(@[^)]+\)/g, "")
        .replace(/[ \t]+/g, " ")
        .trim();
}

/** 已铺视频里的半句只改回剧本同一段，不收成另一截，也不补上下一镜的字。 */
function restoreLaidDialogueSlice(speechHan: string, lineText: string): string {
    const sourceHan = dialogueHanText(lineText);
    if (!speechHan || !sourceHan) return "";
    if (speechHan === sourceHan) return lineText.trim();
    const missing = sourceHan.length - speechHan.length;
    if (missing >= 0 && missing <= 2 && speechHan.length >= 4 && (isHanSubsequence(speechHan, sourceHan) || dialogueEditDistance(speechHan, sourceHan) <= 2)) {
        return lineText.trim();
    }
    let bestHan = "";
    let bestDistance = Number.POSITIVE_INFINITY;
    let ties = 0;
    const minLen = Math.max(2, speechHan.length - 2);
    const maxLen = Math.min(sourceHan.length, speechHan.length + 2);
    const limit = Math.max(2, Math.ceil(speechHan.length * 0.25));
    for (let length = minLen; length <= maxLen; length += 1) {
        for (let start = 0; start <= sourceHan.length - length; start += 1) {
            const candidate = sourceHan.slice(start, start + length);
            const distance = dialogueEditDistance(speechHan, candidate);
            if (distance > limit) continue;
            if (distance < bestDistance || (distance === bestDistance && Math.abs(length - speechHan.length) < Math.abs(bestHan.length - speechHan.length))) {
                bestHan = candidate;
                bestDistance = distance;
                ties = 1;
            } else if (distance === bestDistance && candidate !== bestHan && Math.abs(length - speechHan.length) === Math.abs(bestHan.length - speechHan.length)) {
                ties += 1;
            }
        }
    }
    if (!bestHan || ties !== 1 || bestDistance > limit) return "";
    return sliceSourceDialogueByHan(lineText, bestHan);
}

function restoreSpokenDialogueText(speech: string, sourceLines: readonly SourceDialogueLine[], used: Set<number>): string {
    const cleaned = stripDialogueAssetLocks(speech);
    if (!cleaned || /^(?:无|无对白|无台词)[。.]?$/.test(cleaned)) return cleaned;
    const speechHan = dialogueHanText(cleaned);
    if (speechHan.length < 2) return cleaned;
    let bestIndex = -1;
    let bestText = "";
    let bestDistance = Number.POSITIVE_INFINITY;
    let ties = 0;
    sourceLines.forEach((line, index) => {
        if (used.has(index)) return;
        const restored = restoreLaidDialogueSlice(speechHan, line.text);
        if (!restored) return;
        const distance = dialogueEditDistance(speechHan, dialogueHanText(restored));
        if (distance < bestDistance) {
            bestIndex = index;
            bestText = restored;
            bestDistance = distance;
            ties = 1;
        } else if (distance === bestDistance && restored !== bestText) {
            ties += 1;
        }
    });
    if (bestIndex < 0 || ties !== 1 || !bestText) return cleaned;
    const sourceHan = dialogueHanText(sourceLines[bestIndex].text);
    const restoredHan = dialogueHanText(bestText);
    if (restoredHan === sourceHan) used.add(bestIndex);
    return bestText;
}

function restoreDialogueBody(body: string, sourceLines: readonly SourceDialogueLine[], used: Set<number>): string {
    const speakers = Array.from(new Set(sourceLines.map((line) => line.speaker).filter(Boolean))).sort((left, right) => right.length - left.length);
    if (!speakers.length) return restoreSpokenDialogueText(body, sourceLines, used);
    const marks: Array<{ at: number; speaker: string }> = [];
    for (const speaker of speakers) {
        let from = 0;
        while (from < body.length) {
            const at = body.indexOf(speaker, from);
            if (at < 0) break;
            const tail = body.slice(at + speaker.length);
            if (/^\s*(?:（[^）]*）|\([^)]*\))?\s*[：:]/.test(tail)) marks.push({ at, speaker });
            from = at + speaker.length;
        }
    }
    marks.sort((left, right) => left.at - right.at);
    const unique = marks.filter((mark, index) => index === 0 || mark.at !== marks[index - 1].at);
    if (!unique.length) return restoreSpokenDialogueText(body, sourceLines, used);
    return unique
        .map((mark, index) => {
            const end = unique[index + 1]?.at ?? body.length;
            const slice = body.slice(mark.at, end);
            const spoken = slice.replace(new RegExp(`^${mark.speaker}\\s*(?:（[^）]*）|\\([^)]*\\))?\\s*[：:]\\s*`), "");
            const restored = restoreSpokenDialogueText(spoken, sourceLines, used);
            return `${mark.speaker}：${restored}`;
        })
        .join("\n");
}

/** 脚本生成器铺出的视频提示词。出片工作流的「现场环境声 / 参考资产」正文不走这里。 */
export function isScriptLaidVideoDialoguePrompt(prompt: unknown): boolean {
    const text = String(prompt || "");
    if (/^\s*subject_definitions\s*:/im.test(text) && /<d\b/i.test(text)) return true;
    if (/现场环境声|参考资产：/.test(text)) return false;
    return /(?:^|\n)\s*(?:[-*•]\s*)?(?:\*\*)?对白(?:\*\*)?\s*[：:]/.test(text) || /\[对话台词与语气[：:]/.test(text);
}

/**
 * 已铺到视频节点的提示词，对白改回剧本原句。
 * 分镜表修好后，早先铺出的节点不会自己更新；这里只改对白槽，画面描述不动。
 */
export function restoreLaidVideoPromptDialogue(prompt: unknown, sourceText: string): string {
    const text = String(prompt ?? "");
    if (!text.trim()) return text;
    const sourceLines = extractOrderedSourceDialogue(sourceText);
    if (!sourceLines.length) return text;
    const used = new Set<number>();
    let next = text.replace(/<d(\b[^>]*)>([\s\S]*?)<\/d>/gi, (all, attrs: string, inner: string) => {
        const chinese = /^\s*\[Chinese\]/i.test(inner);
        const body = inner.replace(/^\s*\[Chinese\]\s*/i, "");
        const restored = restoreSpokenDialogueText(body, sourceLines, used);
        if (restored === stripDialogueAssetLocks(body) && !/（@|\(@/.test(body)) return all;
        return `<d${attrs}>${chinese ? "[Chinese] " : ""}${restored}</d>`;
    });
    next = next.replace(/\[对话台词与语气[：:]([^\]]*)\]/g, (_all, body: string) => `[对话台词与语气：${restoreSpokenDialogueText(body, sourceLines, used)}]`);
    return next
        .split("\n")
        .map((line) => {
            const labeled = line.match(/^(\s*(?:[-*•]\s*)?(?:\*\*)?\s*对白\s*(?:\*\*)?\s*[：:]\s*(?:\*\*)?\s*)([\s\S]*)$/);
            if (!labeled) return line;
            const body = labeled[2].trim();
            if (!body || /^(?:无|无。)$/.test(body)) return line;
            return `${labeled[1]}${restoreDialogueBody(labeled[2], sourceLines, used)}`;
        })
        .join("\n");
}

export function resolveStoryScriptStyleText(row: StoryScriptRow, extras?: readonly StoryScriptExtraColumn[] | null): string {
    const own = typeof row.style_prompt === "string" ? storyScriptCellText(row.style_prompt) : "";
    if (own) return own;
    for (const column of extras || []) {
        if (!/风格/.test(String(column.label || ""))) continue;
        const value = storyScriptCellText(row[column.key]);
        if (value) return value;
    }
    return "";
}

/**
 * 经典预设：`shot_prompt` / `video_motion_prompt` 本身已是成段的完整提示词（8 段 / 6 段），
 * 有就直接用；模型偶尔漏列，此时用可见描述兜底拼一条，避免这一行铺不出链路。
 * 两条提示词最后都拼上「风格提示词」列（见 `withStoryScriptStyle`）；唯一例外是
 * `options.dropVideoStyle` —— 视频段不拼（脚本节点选了风格模板时，风格由生成时合成）。
 */
function buildClassicShotPrompts(
    row: StoryScriptRow,
    extras?: readonly StoryScriptExtraColumn[] | null,
    options?: { directorScheme?: boolean; dropVideoStyle?: boolean },
): StoryScriptShotPrompts {
    const imagePrompt =
        storyScriptCellText(row.shot_prompt) ||
        joinStoryScriptPromptParts([row.visual_description, row.shot, row.emotion, row.scene_tags, row.lighting_mood]);
    const videoPrompt =
        storyScriptCellText(row.video_motion_prompt) ||
        joinStoryScriptPromptParts([row.character_action, row.visual_description, row.shot, row.emotion]);
    const style = resolveStoryScriptStyleText(row, extras);
    const styleOpts = options?.directorScheme ? { directorFormat: true } : undefined;
    return {
        imagePrompt: withStoryScriptStyle(imagePrompt, style, styleOpts),
        // 视频段：选了风格模板时不追风格行（风格由生成时 `composeStyledPrompt` 拼），见类型注释。
        videoPrompt: options?.dropVideoStyle ? stripStoryScriptStyleLines(videoPrompt) : withStoryScriptStyle(videoPrompt, style, styleOpts),
    };
}

/** 视频分镜脚本预设：没有独立的「生成提示词」列，按 recipe 对该列的语义（可直接当 prompt）现拼。 */
function buildStoryboardShotPrompts(
    row: StoryScriptRow,
    extras?: readonly StoryScriptExtraColumn[] | null,
    options?: { directorScheme?: boolean; dropVideoStyle?: boolean },
): StoryScriptShotPrompts {
    const style = resolveStoryScriptStyleText(row, extras);
    const styleOpts = options?.directorScheme ? { directorFormat: true } : undefined;
    const videoPrompt = joinStoryScriptPromptParts([row.camera_movement, row.character_action, row.visual_description, row.emotion]);
    return {
        imagePrompt: withStoryScriptStyle(joinStoryScriptPromptParts([row.visual_description, row.key_visual]), style, styleOpts),
        videoPrompt: options?.dropVideoStyle ? stripStoryScriptStyleLines(videoPrompt) : withStoryScriptStyle(videoPrompt, style, styleOpts),
    };
}

export const STORY_SCRIPT_PRESETS: Record<StoryScriptPresetId, StoryScriptPreset> = {
    classic: {
        id: "classic",
        columns: STORY_SCRIPT_CLASSIC_COLUMNS,
        systemPrompt: STORY_SCRIPT_SYSTEM_PROMPT,
        rowActions: [
            { key: "shot_prompt", labelKey: "copyShotPrompt" },
            { key: "video_motion_prompt", labelKey: "copyMotionPrompt" },
        ],
        insertKey: "shot_prompt",
        buildTask: buildClassicStoryScriptTask,
        buildRowTask: buildClassicRowTask,
        buildShotPrompts: buildClassicShotPrompts,
        assetKeys: ["character_1", "character_2"],
    },
    storyboard: {
        id: "storyboard",
        columns: STORY_SCRIPT_STORYBOARD_COLUMNS,
        systemPrompt: STORY_SCRIPT_STORYBOARD_SYSTEM_PROMPT,
        rowActions: [
            { key: "visual_description", labelKey: "copyVisualPrompt" },
            { key: "camera_movement", labelKey: "copyCameraMovement" },
        ],
        insertKey: "visual_description",
        buildTask: buildStoryboardTask,
        buildRowTask: buildStoryboardRowTask,
        buildShotPrompts: buildStoryboardShotPrompts,
        // storyboard 没有角色列（recipe 把它放在「主体动作」里），所以不做名字匹配 → 全部素材图都连。
    },
};

export const STORY_SCRIPT_PRESET_IDS: StoryScriptPresetId[] = ["classic", "storyboard"];

/** 归一化预设 id：未知值一律回落到 classic。 */
export function resolveStoryScriptPresetId(value: unknown): StoryScriptPresetId {
    return value === "storyboard" ? "storyboard" : "classic";
}

export function getStoryScriptPreset(preset?: StoryScriptPresetId | string | null): StoryScriptPreset {
    return STORY_SCRIPT_PRESETS[resolveStoryScriptPresetId(preset)];
}

export function getStoryScriptColumns(preset?: StoryScriptPresetId | string | null): StoryScriptColumn[] {
    return getStoryScriptPreset(preset).columns;
}

export function getStoryScriptSystemPrompt(preset?: StoryScriptPresetId | string | null): string {
    return getStoryScriptPreset(preset).systemPrompt;
}

/**
 * 实际发给模型的系统提示词：**节点级自定义覆盖优先**，为空（或纯空白）时回落到预设自带的那段。
 *
 * 这就是「换一个生成器」的挂点——用户在脚本节点的「自定义提示词」里粘一段别的提示词，
 * 不改代码就能换掉生成策略；列定义 / 解析 / 导出仍按预设走，所以覆盖不会破坏表格结构。
 * 返回值一定是非空字符串（预设本身保证非空），调用方无需再判空。
 */
export function resolveScriptSystemPrompt(
    preset?: StoryScriptPresetId | string | null,
    override?: unknown,
    options?: {
        /** 源内容自带逐镜标签模版 → 作废「8 段 / 6 段 / 括号+号链式」。 */
        verbatimTemplate?: boolean;
        /** 节点里填了「分镜提示词自定义要求」→ 以用户那套格式为准，同样作废链式写法。 */
        customShotFormat?: boolean;
        /** 本次只重生成一镜（单镜任务书）→ 覆盖段改成「只要这一镜」，不能说「一模版一块」。 */
        singleShot?: boolean;
        /**
         * 资产描述去重（同名资产只在首现镜写全，后面几镜留空）→ 追加 `STORY_SCRIPT_ASSET_DEDUPE_SYSTEM_OVERRIDE`。
         * 单独一个开关，是因为第二 / 第三套的 system 是用户词库里的文本，没法改原文，只能往后追加。
         */
        assetDedupe?: boolean;
        /**
         * 方案 = 第四套（影视分镜导演）→ 追加「`video_motion_prompt` 只能是八段标签块」的覆盖段。
         * 第四套的 system 是用户词库文本，一个字都改不了，只能往后追加（见 `STORY_SCRIPT_DIRECTOR_VIDEO_FORMAT`）。
         */
        directorScheme?: boolean;
        /**
         * 方案 = 第五套（muse 长视频）→ 追加「`video_motion_prompt` 只能是一整段 10 秒视频脚本」的覆盖段。
         * 同第四套：system 是用户词库文本，只能往后追加（见 `STORY_SCRIPT_MUSE_VIDEO_FORMAT`）。
         */
        museScheme?: boolean;
        /**
         * 方案 = 第六套（鬼怪光影全流程）→ 追加「`video_motion_prompt` 只能是 `———— 镜头N｜起—止秒` 整段脚本」的覆盖段。
         * 这一套的 system 来自**画布技能库**那条 doc 技能正文，同样只能在后面追加（见 `STORY_SCRIPT_GHOST_VIDEO_FORMAT`）。
         */
        ghostScheme?: boolean;
        /**
         * 方案 = 第七套（魔漫 15 秒分镜）→ 追加「`video_motion_prompt` 只能按 `0.00—1.50：【景别，运镜】…`
         * 时间码分段写」的覆盖段。同前几套：system 是用户词库 / 技能正文，只能往后追加
         * （见 `STORY_SCRIPT_MOMAN_VIDEO_FORMAT`）。
         */
        momanScheme?: boolean;
        /**
         * 方案 = 第八套（麻薯 15 秒分镜组）→ 追加「`video_motion_prompt` 只能是
         * `### 【分镜组N】（起—止秒）` + 组级四块 + 组内逐镜块」的覆盖段。
         * 同前几套：system 是用户词库 / 技能正文，只能往后追加（见 `STORY_SCRIPT_MASHU_VIDEO_FORMAT`）。
         */
        mashuScheme?: boolean;
    },
): string {
    const custom = typeof override === "string" ? override.trim() : "";
    const base = custom || getStoryScriptSystemPrompt(preset);
    // 这两种情形都必须显式作废预设里的链式写法（见两个 *_SYSTEM_OVERRIDE 的注释）：
    // 模型对 system prompt 的服从度高于任务书末段的「以上不适用」，只改任务书压不住。
    const extra: string[] = [];
    /**
     * 第五 / 第六 / 七 / 八套都是「整段长视频脚本」，共用同一套冲突规避：
     * 模板 override 里「逐行抄标签块」那一条要换掉（见 buildTemplateSystemOverride 注释）。
     */
    const longVideoScheme = Boolean(options?.museScheme || options?.ghostScheme || options?.momanScheme || options?.mashuScheme);
    if (options?.verbatimTemplate) extra.push(buildTemplateSystemOverride(options?.singleShot, longVideoScheme));
    /**
     * ⚠️ 第四套 + 长视频方案（第五～八套）**不挂** `STORY_SCRIPT_CUSTOM_SHOT_SYSTEM_OVERRIDE`。
     * 那段的 routing 规则写着「未标注的字段清单（景别 / 摄影机参数 / 构图方式 / 画面内容 /
     * 人物动作与表演 / 运镜方式 / 台词与声音 / 负面）属于 `video_motion_prompt`，一行一个
     * `label: value`」—— 这些方案的「分镜提示词」非空（词库 / 技能正文）→ 这段 override 必挂
     * → 模型照着 routing 把视频列写成 `景别: …` 字段清单或与本套合法形态打架的混合体
     * （第四套要的是 `- **景别／机位：**…` 八段块；长视频套要整段脚本；用户 2026-11-05 / 2026-12-09 实样）。
     * 合法形态由各自的 `*_VIDEO_FORMAT` 一家说了算，不能再挂这段互相顶的 routing。
     * 第四套词库正文本身已规定图像段标签；括号链式在 `buildClassicStoryScriptTask` 里已按
     * `customShotPrompt` 从任务书 COMMON_RULES 剔除，不必再靠 CUSTOM_SHOT 作废。
     */
    if (options?.customShotFormat && !longVideoScheme && !options?.directorScheme) extra.push(STORY_SCRIPT_CUSTOM_SHOT_SYSTEM_OVERRIDE);
    // 第四套的八段格式排在自定义分镜要求之后：用户词库那段只说「图像段用什么标签」，
    // 没说 video_motion_prompt 放什么，这句要最后压上。
    if (options?.directorScheme) extra.push(STORY_SCRIPT_DIRECTOR_VIDEO_SYSTEM_OVERRIDE);
    // 第五 / 第六套同理：任务书里还带着 6 段 + `[时长：Xs]`，只有这句能把它们一起作废。
    // 两套互斥（方案 id 唯一），格式段绝不能同时挂。
    if (options?.museScheme) extra.push(STORY_SCRIPT_MUSE_VIDEO_SYSTEM_OVERRIDE);
    if (options?.ghostScheme) extra.push(STORY_SCRIPT_GHOST_VIDEO_SYSTEM_OVERRIDE);
    if (options?.momanScheme) extra.push(STORY_SCRIPT_MOMAN_VIDEO_SYSTEM_OVERRIDE);
    if (options?.mashuScheme) extra.push(STORY_SCRIPT_MASHU_VIDEO_SYSTEM_OVERRIDE);
    // 去重段放最后：它要压过前面（含用户词库 / 技能正文）关于「每镜都写全资产描述」的说明。
    if (options?.assetDedupe) extra.push(STORY_SCRIPT_ASSET_DEDUPE_SYSTEM_OVERRIDE, STORY_SCRIPT_BLOCKING_DEDUPE_SYSTEM_OVERRIDE);
    // 都没有时返回字符串与改造前逐字一致（探针守着老调用点）。
    return extra.length ? `${base}\n\n${extra.join("\n\n")}` : base;
}

/** 该节点是否用的是自定义系统提示词（供 UI 打「已自定义」角标）。 */
export function hasScriptSystemPromptOverride(override?: unknown): boolean {
    return typeof override === "string" && override.trim().length > 0;
}

/**
 * 「资产提示词」/「分镜提示词」两路节点级自定义要求。
 *
 * 用户原话：「需要能够将资产的生成和分镜提示词的生成使用不同的提示词来控制，进行分镜表中资产和
 * 分镜提示词的生成」。与 `scriptSystemPrompt`（**整段替换** system prompt，换一个生成器）不同，
 * 这两个是**任务书里的两段专项要求**，各自只作用于自己那一组列：
 *   - 资产：角色1 / 角色描述1 / 角色2 / 角色描述2 / 场景 / 场景描述 / 道具 / 道具描述 / 人物站位；
 *   - 分镜提示词：分镜提示词 / 视频运动提示词 / 风格提示词（storyboard 预设则是画面描述 / 关键视觉 /
 *     主体动作 / 镜头运动这类可见描述）。
 *
 * 都为空时任务书与改造前**逐字一致**（探针守着）——所以老节点、老调用点零行为变化。
 */
export function hasScriptGenerationPrompt(value?: unknown): boolean {
    return typeof value === "string" && value.trim().length > 0;
}

/** 「资产」专项要求块；空 → 空串（由调用方 filter 掉）。 */
export function buildScriptAssetPromptSection(override?: unknown): string {
    const text = typeof override === "string" ? override.trim() : "";
    if (!text) return "";
    return [
        "## 资产部分自定义要求（角色 / 场景 / 道具 / 人物站位）",
        "- 以下要求**优先于**上文所有与资产相关的说明（字段内容、命名、写法格式都算）；有冲突时以本段为准。",
        "- 本段只影响资产类列（角色与角色描述、场景与场景描述、道具与道具描述、人物站位）；当前预设里没有的列直接忽略，其余列仍按上文要求输出。",
        text,
    ].join("\n");
}

/** 「分镜提示词」专项要求块；空 → 空串。 */
export function buildScriptShotPromptSection(override?: unknown): string {
    const text = typeof override === "string" ? override.trim() : "";
    if (!text) return "";
    return [
        "## 分镜提示词自定义要求（分镜提示词 / 视频运动提示词 / 风格提示词）",
        "- 以下要求**优先于**上文所有与提示词写法相关的说明（段落结构、括号分段、技术参数等）；有冲突时以本段为准。",
        "- 本段只影响与画面 / 运镜 / 提示词写法相关的列（分镜提示词、视频运动提示词、风格提示词，以及画面描述、关键视觉、主体动作、镜头运动这类可见描述）；其余列仍按上文要求输出。",
        // 用户贴进来的常常就是「模版」本身（字段清单或长段范文），要的是照抄结构而不是归纳成括号链。
        "- 如果本段给的是**模版**（字段清单、固定句式、长段范文），就按它**逐行原样照写**：字段名、字段顺序、固定文字（质量串 / 画幅串 / 负面串 / 标点）一律保留，只把与该镜有关的占位内容换成本镜内容；**不要**合并字段，**不要**改写成 `（…）+（…）` 或 8 段 / 6 段链式，**不要**压缩、概括、调序。",
        "- 落列口径：本段若分别给了「分镜提示词」和「视频运动提示词」两套写法，就各自填进对应列，不要混在一起；只给一套且没点名列时 —— `景别 / 摄影机参数 / 构图方式 / 画面内容 / 人物动作与表演 / 运镜方式 / 台词与声音 / 负面` 这一组字段清单归**视频运动提示词**，整段「画质 + 场景 + 负面」式的长范文归**分镜提示词**。",
        text,
    ].join("\n");
}

/**
 * 内置「角色外貌差异化」段的标题。**恒出现**（不依赖词库），探针靠它断言 8 套方案都带上了。
 *
 * 用户原话：「生成分镜表中的资产提示词，出来的角色总是千篇一律……多个剧本出来的角色基本上都长一个样」。
 * 根因在**生成分镜表这一步**：模型拿到的只有「角色描述：外貌 + 服装」这种写法说明，没有任何
 * 「角色之间必须拉开」的约束，于是每个角色都退回同一套平均脸（大眼、高鼻、薄唇、白皙）。
 *
 * 这一段是**任务书级**的底线要求（不读也不改用户词库），与词库里的资产模板同时生效：
 * 格式按用户那套，五官按这里的分化要求。配合 `script-character-look.ts`（生图期的确定性外貌锚点）
 * 形成两层：模型先写出不同的脸 → 生图再按角色名钉死，不让模型临场改写。
 */
export const SCRIPT_CHARACTER_DIVERSITY_MARKER = "## 角色外貌差异化（内置硬约束）";

/** 自定义要求里已经自带外貌分配规则时（用户把建议的段落贴进词库了），只补两条底线，别再叠一遍长文。 */
function hasCharacterDiversityRule(text: string): boolean {
    return /外貌分配表|外貌差异化|五官不重复|角色外貌/.test(text);
}

/**
 * 内置「角色外貌差异化」硬约束段；**永远返回非空字符串**。
 *
 * 位置：紧跟「资产部分自定义要求」之后、分镜提示词要求之前 —— 资产类列的两段要求贴在一起读，
 * 模型才不会把它当成「和资产无关的额外说明」。
 */
export function buildScriptCharacterDiversitySection(assetPrompt?: unknown): string {
    const custom = typeof assetPrompt === "string" ? assetPrompt : "";
    if (hasCharacterDiversityRule(custom)) {
        return [
            SCRIPT_CHARACTER_DIVERSITY_MARKER,
            "- 上文的自定义要求已经给了外貌分配规则，**按它执行**；本段只补两条底线：任意两个角色的八项特征（脸型 / 眼型 / 眉型 / 鼻型 / 嘴型 / 发型 / 体型 / 辨识特征）里至少五项不同；同一角色跨造型（校服 / 便服 / 礼服）不换脸。",
        ].join("\n");
    }
    return [
        SCRIPT_CHARACTER_DIVERSITY_MARKER,
        "- 这一段是**角色类列的底线要求**，与词库 / 模板 / 其他自定义要求同时生效：**格式按上文的，五官按这里的**。上文若已给外貌写法示例，只保留它的字段顺序与句式，把示例里的具体五官换掉；两组要求冲突时，以「角色之间不许撞脸」为先。",
        "- 落笔前先在内部列一张**外貌分配表**：每个出场角色一行，固定 8 项 —— ①脸型轮廓 ②眼型（形状 + 眼距） ③眉型（粗细 / 眉峰 / 眉尾） ④鼻型（鼻梁 / 鼻头 / 鼻翼） ⑤嘴型（唇厚薄 / 嘴角 / 唇峰） ⑥发型（长度 + 发质 + 发量 + 分缝） ⑦体型（身高 + 肩宽 + 胖瘦） ⑧一个辨识特征（痣 / 疤 / 断眉 / 眼镜 / 单眼皮 / 虎牙……）。",
        "- **任意两个角色在这 8 项里至少 5 项不同**；不许出现「人人都是大眼、高鼻、薄唇、锥子脸」这种集体重合。年龄、骨相、肤色冷暖、胖瘦、气质（憨厚 / 精明 / 阴鸷 / 温润）也要跟着拉开。",
        "- 8 项必须写成**能画出来的形状**，不许只堆形容词：写「窄长脸、颧骨偏高、内双细长眼、粗平眉、鼻梁细直、薄唇、短发偏硬、一米八偏瘦」；不要写「五官精致、长相俊美、眉目清朗、气质出众、皮肤白皙」—— 这类词写了等于没写，生图会退回平均脸。",
        "- 同一角色（按名字认：`叶辰`、`叶辰（校服）`、`叶辰（便服）` 是同一个人）**永远同一张脸**：括号里的造型只改服装、妆面与打理方式（扎起 / 披散），发质、发量、发际线、分缝方向不变，脸型、眼型、眉型、鼻型、嘴型更不许改；年龄跨度不同（少年 / 中年）才算另一个人，另起一行。",
        "- 一个角色的 8 项**只写一次**：按上文的资产去重规则，只在它第一次出现的那一镜写全，后面该留空就留空；再次出现时一个字都不改，不要换一套五官复述。",
        "- 配角、反派、群像同样要有五官：不许用「普通长相 / 大众脸」糊过去，写「圆脸、塌鼻、细长眯眼、嘴角下垂」这种能直接画的。",
        "- 角色描述里**不要出现**这些词（写进去生图就会照着画）：网感网红脸、锥子脸、韩式半永久眉、过度磨皮、AI 平均脸、整容模板脸。",
        "- 这张外貌分配表**只在内部推演**：不要输出、不要新增列或 JSON 键，输出严格按本任务里的 JSON 契约。",
        "- 上文若限定了角色描述字数，以 8 项写全优先，可略超几个字；宁可多写两个形状词，也不要退回形容词。",
    ].join("\n");
}

/**
 * 任务书里的三段要求按「资产自定义 → 外貌差异化（内置，恒有）→ 分镜提示词自定义」顺序拼成数组。
 *
 * ⚠️ 外貌段**不受 assetPrompt 是否为空影响**（以前「都没设 → 空数组」，现在最后一项恒存在）：
 * 这是 8 套方案共同的任务书入口，放在这里才能保证一套都不漏。
 */
export function buildScriptGenerationPromptSections({ assetPrompt, shotPrompt }: { assetPrompt?: unknown; shotPrompt?: unknown }): string[] {
    return [buildScriptAssetPromptSection(assetPrompt), buildScriptCharacterDiversitySection(assetPrompt), buildScriptShotPromptSection(shotPrompt)].filter((section) => section.length > 0);
}

/** 铺链路时可挂到某一镜上的素材（只需要 id + 标题）。 */
export type StoryScriptAssetRef = { id: string; title: string };

/**
 * 脚本节点上游「资产」的分类。分类决定铺链路时这张素材会连到哪些节点、以及连线的先后：
 *  - character 角色：按分镜里的角色名逐镜匹配（`matchScriptRowAssetsByRole`），连到图片节点；
 *  - scene / prop / blocking 场景 / 道具 / 站位图：**也按各自的列名逐镜匹配**（2026-11-08 第 13 条：
 *    以前是「每镜全连」，一张表十几个资产就会给每个视频节点挂十几张图），只有这一镜写到它们时才连；
 *  - audio 音频：不是画面素材，铺链路时**只直连视频节点**（音频是成片的一部分，塞给图片节点没意义）。
 *
 * 连线顺序（视频节点参考图 / chip / `@图片N` 编号）：角色 → 场景 → 道具 → 站位图 → 镜头图 → 音频，
 * 见 `SCRIPT_REF_LINK_ORDER` / `orderScriptRefIds`。
 */
export type ScriptAssetRole = "character" | "scene" | "prop" | "blocking" | "audio";

export const SCRIPT_ASSET_ROLE_IDS: ScriptAssetRole[] = ["character", "scene", "prop", "blocking", "audio"];

/**
 * 「AI 生成」tab 能生成的分类：那个 tab 走的是**生图**链路（`handleGenerateScriptAsset` → 图片节点），
 * 生成不了音频，所以把 audio 排除——音频只能走「从画布链接」或「上传文件」。
 */
export const SCRIPT_ASSET_GENERATABLE_ROLE_IDS: ScriptAssetRole[] = ["character", "scene", "prop", "blocking"];

/** 音频素材铺链路时只直连视频节点（画面素材才连图片节点）。 */
export function isAudioScriptAssetRole(role: unknown): boolean {
    return resolveScriptAssetRole(role) === "audio";
}

/** 分类 id 归一化：未知值一律回落到 character（等同旧行为——没分类的素材按角色处理）。 */
export function resolveScriptAssetRole(value: unknown): ScriptAssetRole {
    return SCRIPT_ASSET_ROLE_IDS.includes(value as ScriptAssetRole) ? (value as ScriptAssetRole) : "character";
}

/**
 * **资产挂载口径**（节点级 `metadata.scriptAssetMountMode`）。用户 2026-11-19 报障：
 * 「分镜表现在每个镜头挂载的资产有点多，很多这个镜头用不上的资产也进行了识别和挂载」，
 * 并确认**生成侧（表格里写进来的资产）与铺链路侧（图片 / 视频节点挂的参考图）两处都有**。
 *
 *  - `strict`（默认）：**只挂这一镜文字里真的写到的资产**。
 *      ① 某一类在预设里没有对应列时，不再「这一类全挂」，改为拿整行文字扫资产名，扫不到就不挂；
 *      ② 名字 / 描述都对不上时，角色 / 道具 / 站位**不再**「只有一张候选就兜底挂上」；
 *         **场景例外**：上游只链了一张场景图时仍兜底挂上（名字差再大也直接用；多张场景图仍只按名匹配）；
 *      ③ 每一类最多挂 `SCRIPT_ASSET_MOUNT_LIMITS` 张（场景 2 / 角色 6 / 道具 3 / 站位 1）。
 *  - `auto`：老口径（信息不足时宁可多挂），给「就是想让整类素材全连」的老表用。
 *
 * 为什么要有 `auto`：早期分镜表（尤其 storyboard 预设没有角色列）靠「全连」保证不漏图；
 * 想让老节点维持原样时切回它就够了，不需要改表。
 */
export type ScriptAssetMountMode = "auto" | "strict";

export const SCRIPT_ASSET_MOUNT_MODES: readonly ScriptAssetMountMode[] = ["strict", "auto"];

/** 缺省口径 = 严格（用户要的就是「别乱挂」）。 */
export const DEFAULT_SCRIPT_ASSET_MOUNT_MODE: ScriptAssetMountMode = "strict";

/** 归一化：只认 `auto`，其余（含空 / 脏值）一律 `strict`。 */
export function resolveScriptAssetMountMode(value: unknown): ScriptAssetMountMode {
    return value === "auto" ? "auto" : "strict";
}

/** `strict` 口径下每一类资产的单镜上限（`audio` 不是图片资产，恒 0）。 */
export const SCRIPT_ASSET_MOUNT_LIMITS: Record<ScriptAssetRole, number> = {
    character: 6,
    scene: 2,
    prop: 3,
    blocking: 1,
    audio: 0,
};

/**
 * 这一类资产的「名字格」是不是可以一格写多个名字（`、` 分隔）→ 逐名拆开处理。
 *
 * - `character`：表里只有两个角色格，群像必须一格写多人（2026-11-08 第 15 条）；
 * - `prop`：🔴 也必须是多值 —— 用户 2026-11-08 第 19 条报障「资产表里通过顿号分开的资产，他是多个资产，
 *   需要识别链接具体的资产图，不要当成一个资产去单独生成」（截图：`宁宁的智能手机、佳佳的智能手机、
 *   川晓遥的浅棕色单肩挎包、川晓遥的智能手机` 四件道具挤在一格，最后只出了一张图、锁成了一条假资产名）；
 * - `scene`：🔴 2026-11-17 起**也拆**（以前是「不拆：场景就是『一个』」）。用户报障：「电竞房和办公室，
 *   这是两个场景，单独存在时是对的，挂在同一镜里（`电竞房,办公室`）却重新生成了一张两个场景合在一起的图，
 *   应该把之前生成的那两张单图同时挂在这一镜上」。不拆的后果是一整串被当成一个新场景名：
 *   资产批量生图认不出「这两张图已经有了」→ 照生一张合并图；名字匹配拿整串去算相似度 → 两张单图全落空；
 *   名字锁按整串写 → 逐格挑图那把锁也永远命中不了。
 *   ⚠️ 提示词侧已收口「场景列按地点写、一格只写一个地名」（见 `STORY_SCRIPT_STYLE_HINT_ASSET` 第 1 条），
 *   所以出现分隔符基本等于「这一镜真有两个地点」。极少数场景名自带顿号（`海边、栈道`）会被拆成两个场景，
 *   代价是多一张图（用户可删），远小于「两张已有的单图都挂不上 + 白出一张合并图」。
 * - `blocking` / `audio`：没有名字列，无所谓。
 *
 * ⚠️ 拆与不拆是**同一个口径**贯穿六处：名字匹配（`scriptRowAssetRoleTexts`）、格位（`collectScriptAssetCellTargets`）、
 * 候选（`collectScriptAssetPromptCandidates`）、锁表（`scriptCellNameLockIds` / `addScriptNameLockForCell`）、
 * 精准格位（`scriptShotPreciseAssetRefs`）、表格显示（`canvas-script-node-content.tsx`）+ 两条资产链路
 * （`script-asset-align.ts` / `script-asset-inherit.ts`）。只改一处 = 「生成出来了但挂不回去」或反过来。
 */
export function isMultiNameAssetRole(role: unknown): boolean {
    const id = resolveScriptAssetRole(role);
    return id === "character" || id === "prop" || id === "scene";
}

/** 按**列 key** 判这件事（表格渲染 / 锁表只有列 key，没有 role）。自建列按它自己的 role 算。 */
export function isMultiNameAssetColumn(columnKey: unknown, extras?: readonly StoryScriptExtraColumn[] | null): boolean {
    const role = scriptAssetColumnRole(columnKey, extras);
    return Boolean(role) && isMultiNameAssetRole(role);
}

/**
 * 🔴 单镜「道具」最多算几件资产（默认 3）。
 *
 * 用户 2026-11-09 报障：「分镜表的道具拆的太碎了，直接一个镜头给我拆了 10 个道具资产出来
 * （青花瓷面碗、竹筷、汤勺、长筷、鸡蛋、小碟、半颗卤蛋、花生碟、酒杯、门帘）」，
 * 要求「使用频率不高、不重要的道具直接用文字描述生成，不用单独生成」。
 *
 * 提示词侧已经写明「只写关键道具、一镜最多 3 件、其余写进画面描述」，但模型不保证照做；
 * 而**道具列里每多一件 = 多一张资产图**（真金白银），所以生成侧必须再兜一层：
 * 超出的按原文顺序丢弃 —— 文字仍留在格子里，画面照样按提示词生成，只是不再单独出图 / 单独上锁。
 *
 * 想放开就改这一个常量（角色**不**受它影响：一格多角色是刚需，道具才是被拆碎的那一头）。
 */
export const SCRIPT_PROP_ASSET_LIMIT = 3;

/**
 * 「零件 / 配件」尾字表：`手机壳`、`剑鞘`、`车把`、`刀柄`…… 这类「主体 + 零件」式命名的尾巴。
 *
 * 用在 `scriptPropPartTail`：只有「剩下的那截**正好是这个表里的词**」才算零件，
 * 见 `mergeScriptPropPartNames` / `planScriptPropAssets`。刻意只收「明显是零件」的字，
 * `帘` / `杯` / `钥匙` / `包` 这类是独立器物的词不进表 —— 宁可少并，也不能把真道具吃掉。
 *
 * 2026-11-11 扩表（用户第 01 条：「同一个道具的组件分别生出来」）：补 `托` / `垫` / `沿` / `口` /
 * `身` / `底` / `足` / `环` / `钩` / `夹` / `片` / `条` / `层` / `面` / `罩` ——
 * `碗托`、`杯垫`、`碗沿`、`瓶口`、`机身`、`鞋底`、`桌脚`、`耳环`、`挂钩`、`发夹`、`刀片`、`书页条`、
 * `涂层`、`桌面`、`灯罩` 全是「某件东西的一部分」，以前一个都不认。
 */
const SCRIPT_PROP_PART_TAILS = [
    "壳", "套", "盖", "帽", "塞", "柄", "把手", "鞘", "穗", "刃", "锋", "刀身", "机身",
    "底座", "座", "轮", "胎", "链条", "链", "扣", "拉链", "带", "绳", "线", "管", "嘴", "脚", "腿",
    "支架", "屏", "屏幕", "膜", "贴膜", "内胆", "芯", "页", "框", "边", "角",
    "托", "垫", "沿", "口", "身", "底", "足", "环", "钩", "夹", "片", "条", "层", "面", "罩",
];

/**
 * `name` 是不是 `body` 的一件零件 —— 是就返回那截「零件尾巴」，否则 `null`。
 *
 * 两种写法都认（用户 2026-11-11 第 01 条的两种现场形态）：
 *  ① **主体在前**：`手机` + `手机壳` → `壳`；`剑` + `剑鞘` → `鞘`；
 *  ② **主体带修饰**：`青花瓷碗` + `碗盖` → `盖`（`碗盖` 以 `青花瓷碗` 的**尾巴 `碗`** 开头）。
 *     以前只认 ①，所以 `碗盖` / `碗托` 永远并不到 `青花瓷碗` 上，各生一张图。
 *
 * ⚠️ 只在「剩下那截 ≤4 字且正好是 `SCRIPT_PROP_PART_TAILS` 里的词」时才认：
 * `门帘` + `门把手` 不算（`帘` 不在表里）——`门帘` 是独立道具，不能被 `门` 吃掉。
 */
export function scriptPropPartTail(name: string, body: string): string | null {
    if (!name || !body || name === body) return null;
    const accept = (tail: string) => Boolean(tail) && tail.length <= 4 && SCRIPT_PROP_PART_TAILS.includes(tail);
    // ① 主体在前：`手机壳` = `手机` + `壳`
    if (name.startsWith(body) && accept(name.slice(body.length).trim())) return name.slice(body.length).trim();
    // ② 主体带修饰：拿 `body` 的**结尾**（最多 4 字）去比 `name` 的开头，`青花瓷碗` 的 `碗` → `碗盖` 的 `盖`
    for (let len = Math.min(body.length, 4); len >= 1; len -= 1) {
        const head = body.slice(body.length - len);
        if (!head || !name.startsWith(head)) continue;
        const tail = name.slice(head.length).trim();
        if (accept(tail)) return tail;
    }
    return null;
}

/**
 * 两个名字是不是「同一件东西的两件零件」（`碗盖` / `碗托`、`手机壳` / `手机屏幕`）。
 * 判据：共同前缀 + 各自的尾巴**都在**零件尾字表里。命中返回那个共同前缀（供并簇时做展示名）。
 *
 * 为什么需要它：主体名字没被写进表里时（只写了 `碗盖、碗托`），上面那条「相对主体」的规则
 * 一条都命中不了 → 两件零件各生一张图。有共同前缀就说明它们是同一件东西的两块。
 */
export function scriptPropSiblingHead(a: string, b: string): string | null {
    if (!a || !b || a === b) return null;
    let index = 0;
    while (index < a.length && index < b.length && a[index] === b[index]) index += 1;
    if (!index) return null;
    const head = a.slice(0, index);
    const tailA = a.slice(index).trim();
    const tailB = b.slice(index).trim();
    if (!tailA || !tailB || tailA.length > 4 || tailB.length > 4) return null;
    return SCRIPT_PROP_PART_TAILS.includes(tailA) && SCRIPT_PROP_PART_TAILS.includes(tailB) ? head : null;
}

/** 两个道具名之间的关系（**相对第一个参数**看的）：`body` = 前者是本体、后者是它的零件 / 简写。 */
export type ScriptPropRelation = "same" | "body" | "part" | "sibling" | "none";

/**
 * 判两个道具名是不是「同一件东西」，并说明**谁是谁的本体**。
 *
 * 五种关系（顺序即判定优先级，越靠前越可信）：
 *  - `same`：归一化后完全一样（`两杯蜜桃乌龙茶` ↔ `蜜桃乌龙茶（两杯）`）；
 *  - `body`：**前者是本体**，后者只是它的零件（`青花瓷碗` ← `碗盖`）或简写（`青花瓷面碗` ← `面碗`）；
 *  - `part`：反过来了，前者是零件；
 *  - `sibling`：同一件东西的两块零件（`碗盖` / `碗托`），谁是本体说不清，并簇时按出现先后挑一个；
 *  - `none`：两件不同的东西（`口红` / `口红膏`、`门帘` / `酒杯`）。
 *
 * 🔴 方向必须分清楚：以前「并进哪一簇」只看「谁更长就当代表名」，于是 `手机` + `手机壳` 并完之后
 * 代表名变成了 `手机壳`，后面的 `手机屏幕` / `手机支架` 再也匹配不上（`手机壳` 既不是它们的前缀
 * 也不是后缀）→ **同一部手机被拆成 3 张图**。这就是用户 2026-11-11 第 01 条的根因。
 */
export function scriptPropRelation(left: string, right: string): ScriptPropRelation {
    const a = String(left ?? "").trim();
    const b = String(right ?? "").trim();
    if (!a || !b) return "none";
    if (a === b) return "same";
    if (normalizeScriptPropAssetKey(a) === normalizeScriptPropAssetKey(b)) return "same";
    if (scriptPropPartTail(b, a)) return "body";
    if (b.length >= 2 && a.length > b.length && a.endsWith(b)) return "body";
    if (scriptPropPartTail(a, b)) return "part";
    if (a.length >= 2 && b.length > a.length && b.endsWith(a)) return "part";
    if (scriptPropSiblingHead(a, b)) return "sibling";
    return "none";
}

/**
 * 把同一格里「某个物体 + 它的零件」并回那个物体（用户 2026-11-09 第 2 条 / 2026-11-11 第 01 条：
 * 「一个物体上的零件也拆出来了」「同一个道具的组件分别生出来」）。
 *
 * 命中三条，都很保守（判据见 `scriptPropRelation`）：
 *  1. **后缀包含**：`青花瓷面碗` 与 `面碗`、`苏晚的手机` 与 `手机` —— 短的只是长的简写，留长的；
 *  2. **零件**：`手机` 与 `手机壳` / `手机屏幕`、`剑` 与 `剑鞘`、`青花瓷碗` 与 `碗盖`；
 *  3. **兄弟零件**：`碗盖` 与 `碗托`（表里没写主体）—— 留先出现的那件，别一块一块出图。
 *
 * 只跟**同一格里的其它名字**比，不查全表：单独一格的 `门把手` 照旧是它自己。
 * 顺序保持首次出现的位置（并掉的零件直接消失，整体留在原位）。
 */
export function mergeScriptPropPartNames(names: readonly string[]): string[] {
    const list = names.filter(Boolean);
    if (list.length < 2) return list;
    const kept: string[] = [];
    for (let index = 0; index < list.length; index += 1) {
        const name = list[index];
        let drop = false;
        for (let other = 0; other < list.length; other += 1) {
            if (other === index) continue;
            const relation = scriptPropRelation(name, list[other]);
            // 它是别人的零件 / 简写 → 并掉（本体自己会留下）
            if (relation === "part") {
                drop = true;
                break;
            }
            // 兄弟零件：只留先出现的那件
            if (relation === "sibling" && other < index) {
                drop = true;
                break;
            }
        }
        if (!drop) kept.push(name);
    }
    return kept.length ? kept : list;
}

/**
 * 道具名按上限取前 N 件；**超限时**先按「全表出现镜数」降序排（同频次保持表里原顺序）。
 *
 * 为什么不是简单取前 N：用户要的是「**使用频率不高**、不重要的道具不单独生成」——
 * 一格里写了 6 件，其中两件在别的镜头也出现（需要跨镜一致），它们才是该留下出图的；
 * 按顿号顺序一刀切很可能把这两件切掉、留下三只一次性碗。未超限时原样返回（顺序不动）。
 *
 * ⚠️ 先 `mergeScriptPropPartNames` 再截断：`手机、手机壳、屏幕` 先并成 `手机`，
 * 空出来的名额才能让位给真正不同的道具，而不是拿 3 张图去画同一部手机的三个零件。
 */
export function pickScriptPropAssetNames(names: readonly string[], frequency?: ReadonlyMap<string, number> | null, limit = SCRIPT_PROP_ASSET_LIMIT): string[] {
    const list = mergeScriptPropPartNames(names.filter(Boolean));
    if (list.length <= limit) return list;
    if (!frequency) return list.slice(0, limit);
    return list
        .map((name, index) => ({ name, index, hits: frequency.get(name) || 0 }))
        .sort((left, right) => right.hits - left.hits || left.index - right.index)
        .slice(0, limit)
        .map((entry) => entry.name);
}

/**
 * 全表每个道具名出现在几镜 —— 已并入 `planScriptPropAssets(...).shotsByRaw`
 * （那份计划同时做「跨镜写法收敛」，单看原始写法的频次会低估同一件道具的出现次数）。
 */


/**
 * 「这件道具**跨镜出现几镜**才值得单独出一张资产图」（用户 2026-11-11 报障：
 * 「一键生成的时候，减少道具的生成，现在道具还是生出了一堆重复的道具…同样的道具生成了 2 次、3 次」）。
 *
 * 一镜里写到的次要道具（餐具 / 摆件 / 纸巾 / 包装）本来就不该单独出图 —— 它们留在格子里当文字，
 * 画面照样生得出来。真正需要单独出图的只有「跨镜要长得一模一样」的那几件。
 * 2 = 至少在两个镜头里出现。想更严格就改成 3；想恢复「每件都出图」就改成 1。
 */
export const SCRIPT_PROP_ASSET_MIN_SHOTS = 2;
/**
 * 全表道具资产图**总数上限**（不管表多长）。防的是「每条都出现在 2 镜、于是 20 件都出图」。
 * 排序口径 = 出现镜数降序，同频次按表里首次出现顺序。
 *
 * 2026-11-11 从 6 收到 **4**（用户第 01 条：「一次十来个道具，用得上嘛？」）：
 * 一条 30 秒片子真正要「跨镜长得一模一样」的道具就 2~4 件，再多的都是浪费钱。
 */
export const SCRIPT_PROP_ASSET_TOTAL_LIMIT = 4;
/**
 * 保底件数：**只有「一件都不满足」时**才兜底（整张表没有一件道具跨 2 镜 → 按频次留这么几件出图）。
 * 不写成「不足 N 件就补齐」：那会让「只有 1 件跨镜道具」的表又冒出 1 件一次性道具的图。
 */
export const SCRIPT_PROP_ASSET_MIN_KEEP = 2;

/** 量词表 —— 只用于剥掉「两杯 / 3 个 / 半颗」这类**数量前缀**（见 `normalizeScriptPropAssetKey`）。 */
const SCRIPT_PROP_MEASURE_WORDS = "个只双对份杯碗碟盘瓶罐盒包袋桶壶支根条块片串把张件台部架辆艘扇门束朵颗粒枚摞沓组套堆口";

/**
 * 道具名归一化键（**只用于判断「两处写的是不是同一件」**，绝不写回表格、也不改用户能看到的名字）。
 *
 * 同一件道具在分镜表里被写成好几种样子是常态，而**每一种写法都会各生一张资产图**（真金白银）：
 *  - 数量前缀：`两杯蜜桃乌龙茶` / `3 个鸡蛋` / `半颗卤蛋`；
 *  - 括号注释：`口红（正装）` / `酒杯（左）`；
 *  - 数量后缀：`筷子 ×2` / `椅子x4`。
 * 以上三种剥掉之后再只去标点空白，得到「同一件」的判定键。
 *
 * ⚠️ **不做同义词替换**（`面碗` ≠ `瓷碗`、`手机` ≠ `电话`）：猜错会把两件不同的道具并成一张图，
 * 比漏并更糟。跨镜的「简写 vs 全称」（`面碗` ⊂ `青花瓷面碗`）由 `isSameScriptPropName` 的后缀包含兜住。
 */
export function normalizeScriptPropAssetKey(value: unknown): string {
    let text = String(value ?? "").trim();
    if (!text) return "";
    // ① 末尾括号注释 / 数量后缀（最多剥三层，`口红（正装）（左）` 这种也能清干净）
    for (let guard = 0; guard < 3; guard += 1) {
        const next = text
            .replace(/[（(][^（()）]*[）)]\s*$/u, "")
            .replace(/[×xX*]\s*\d+\s*$/u, "")
            .trim();
        if (next === text || !next) break;
        text = next;
    }
    // ② 数量前缀：**必须带量词**才剥（否则「三体」「一个都不能少」这种名字会被吃头）
    const quantity = new RegExp(`^(?:[0-9]+|[一二两三四五六七八九十几半整满]{1,2})\\s*[${SCRIPT_PROP_MEASURE_WORDS}]\\s*`, "u");
    const stripped = text.replace(quantity, "").trim();
    if (stripped.length >= 2) text = stripped;
    // ③ 只去标点 / 空白，汉字原样保留
    return text
        .toLowerCase()
        .replace(/[\s\-—–－_·•.。:：,，、;；/\\|()（）\[\]【】{}"'“”‘’]+/gu, "");
}

/**
 * 两处写法是不是同一件道具 —— `scriptPropRelation` 的无方向版（判据全在那边，这里只做收口，
 * 免得两处各写一套必然漂）。真正「谁是谁的本体」用 `scriptPropRelation`。
 */
export function isSameScriptPropName(left: unknown, right: unknown): boolean {
    const relation = scriptPropRelation(String(left ?? ""), String(right ?? ""));
    return relation === "same" || relation === "body" || relation === "part";
}

export type ScriptPropAssetPlan = {
    /** 表里写的那串名字 → **代表名**（同一件道具的多写法收敛成一个，建节点 / 上锁都用它） */
    titleByRaw: Map<string, string>;
    /** 表里写的那串名字 → 这件道具**跨镜出现几镜**（同镜写两次只算一镜） */
    shotsByRaw: Map<string, number>;
    /** 需要单独出图的**代表名**集合 */
    keep: Set<string>;
    /** 按「出现镜数降序、首次出现顺序」排好的代表名（提示 / 调试用） */
    ranked: string[];
};

/**
 * 道具资产的**跨镜整合 + 重要性收口**（用户 2026-11-11 第 03 条）：
 * 「同样的道具生成了 2 次、3 次…另外不重要的道具就别生了，该整合整合」。
 *
 * 三件事，都在这一处算，两条生成入口（`collectScriptAssetCellTargets` /
 * `collectScriptAssetPromptCandidates`）必须共用同一份计划（各算一份必然漂移）：
 *  ① **同一件只留一个代表名**：`蜜桃乌龙茶` / `两杯蜜桃乌龙茶` / `蜜桃乌龙茶（两杯）` → `蜜桃乌龙茶`；
 *     `面碗` / `青花瓷面碗` → `青花瓷面碗`（取更具体的那个当代表名，图才画得准）；
 *  ② **跨镜频次**：同一件道具出现在几镜（`shotsByRaw`），一格内限件时按它排序；
 *  ③ **只留值得出图的**：出现 ≥ `SCRIPT_PROP_ASSET_MIN_SHOTS` 镜的才出图，
 *     总数不超过 `SCRIPT_PROP_ASSET_TOTAL_LIMIT`，一件都不满足时按频次保底留
 *     `SCRIPT_PROP_ASSET_MIN_KEEP` 件。
 *
 * ⚠️ 只压「出图清单」，**绝不改格子文字**：被砍掉的道具仍写在道具列 / 道具描述 / 画面描述里，
 * 画面照生（与 `pickScriptPropAssetNames` 的口径一致）。
 */
export function planScriptPropAssets(rows: readonly StoryScriptRow[] | null | undefined, specs: ReadonlyArray<{ nameKey?: string }>): ScriptPropAssetPlan {
    const titleByRaw = new Map<string, string>();
    const shotsByRaw = new Map<string, number>();
    const empty: ScriptPropAssetPlan = { titleByRaw, shotsByRaw, keep: new Set(), ranked: [] };
    if (!rows?.length || !specs.length) return empty;

    // ① 先按表里顺序收集**所有写法** + 每种写法出现在哪几镜
    const rawOrder: string[] = [];
    const rawShots = new Map<string, Set<number>>();
    rows.forEach((row, index) => {
        const shotNo = Math.round(Number(row.shot_no)) || index + 1;
        for (const spec of specs) {
            if (!spec.nameKey) continue;
            for (const raw of splitScriptAssetNames(row[spec.nameKey])) {
                const name = raw.trim();
                if (!name) continue;
                let shots = rawShots.get(name);
                if (!shots) {
                    shots = new Set<number>();
                    rawShots.set(name, shots);
                    rawOrder.push(name);
                }
                shots.add(shotNo);
            }
        }
    });
    if (!rawOrder.length) return empty;

    /**
     * ② 并查集：把「同一件东西」的所有写法并成一簇。
     *
     * 以前是「按顺序找第一个代表名相同的簇」—— 代表名还会随着合并被换成更长的名字，
     * 于是 `手机` 被 `手机壳` 顶掉之后，`手机屏幕` / `手机支架` 就再也匹配不上（各成一簇 = 各生一张图）。
     * 现在**先把所有写法一次性两两判定、并成簇，再在簇内挑代表名**，与顺序无关。
     *
     * 复杂度 O(n²)：道具名在几十件量级（1225 次字符串比较），一次生成只算一遍，可以接受。
     */
    const parent = rawOrder.map((_, index) => index);
    const find = (index: number): number => {
        let root = index;
        while (parent[root] !== root) root = parent[root];
        while (parent[index] !== root) {
            const next = parent[index];
            parent[index] = root;
            index = next;
        }
        return root;
    };
    const union = (left: number, right: number) => {
        const a = find(left);
        const b = find(right);
        if (a !== b) parent[b] = a;
    };
    for (let i = 0; i < rawOrder.length; i += 1) {
        for (let j = i + 1; j < rawOrder.length; j += 1) {
            if (scriptPropRelation(rawOrder[i], rawOrder[j]) !== "none") union(i, j);
        }
    }

    /** 簇根 → 成员下标（保持表里首次出现顺序）。 */
    const groups = new Map<number, number[]>();
    rawOrder.forEach((_, index) => {
        const root = find(index);
        const members = groups.get(root);
        if (members) members.push(index);
        else groups.set(root, [index]);
    });

    type Cluster = { rep: string; shots: Set<number>; order: number; members: number[] };
    const clusters: Cluster[] = [];
    for (const members of groups.values()) {
        /**
         * ③ 簇内挑代表名 —— 三档打分，**分高者当代表名**（这才是「本体」该赢的地方）：
         *  - `body`（+2）：对方是它的零件 / 简写 → 它更像「整件东西」（`青花瓷碗` 赢 `碗盖`、`青花瓷面碗` 赢 `面碗`）；
         *  - `same`（+1）：只是写法噪声不同 → 打平后按**字数少的**赢（`蜜桃乌龙茶` 赢 `两杯蜜桃乌龙茶`）；
         *  - `part`（0）：它是别人的零件 → 基本不可能赢。
         * 最后打平按表里出现先后。**绝不按「谁更长」**——那正是 `手机壳` 顶掉 `手机` 的元凶。
         */
        let rep = rawOrder[members[0]];
        let bestScore = -1;
        for (const index of members) {
            const name = rawOrder[index];
            let score = 0;
            for (const other of members) {
                if (other === index) continue;
                const relation = scriptPropRelation(name, rawOrder[other]);
                if (relation === "body") score += 2;
                else if (relation === "same") score += 1;
            }
            const better = score > bestScore || (score === bestScore && name.length < rep.length);
            if (better) {
                bestScore = score;
                rep = name;
            }
        }
        const shots = new Set<number>();
        for (const index of members) for (const shotNo of rawShots.get(rawOrder[index]) || []) shots.add(shotNo);
        clusters.push({ rep, shots, order: members[0], members });
    }

    for (const cluster of clusters) {
        for (const index of cluster.members) {
            const raw = rawOrder[index];
            titleByRaw.set(raw, cluster.rep);
            shotsByRaw.set(raw, cluster.shots.size);
        }
    }

    const ranked = clusters
        .slice()
        .sort((left, right) => right.shots.size - left.shots.size || left.order - right.order)
        .map((cluster) => cluster.rep);

    const shotsOf = new Map(clusters.map((cluster) => [cluster.rep, cluster.shots.size]));
    const keep = new Set(ranked.filter((title) => (shotsOf.get(title) || 0) >= SCRIPT_PROP_ASSET_MIN_SHOTS).slice(0, SCRIPT_PROP_ASSET_TOTAL_LIMIT));
    /**
     * 保底**只在「一件都不满足」时**生效：整张表没有一件道具跨 2 镜（典型的短剧：每镜一件不同小物），
     * 就按频次取前几件出图，否则会出现「一件道具资产都没有」—— 铺链路时主角道具连图都没得连。
     * ⚠️ 不要写成「不足 N 件就补齐」：那会让「只有 1 件跨镜道具」的表又冒出 1 件一次性道具的图，
     * 正好把这次收口白做（用户要的就是「不重要的别生」）。
     */
    if (!keep.size && ranked.length) {
        for (const title of ranked) {
            if (keep.size >= Math.min(SCRIPT_PROP_ASSET_MIN_KEEP, SCRIPT_PROP_ASSET_TOTAL_LIMIT)) break;
            keep.add(title);
        }
    }
    return { titleByRaw, shotsByRaw, keep, ranked };
}

/**
 * 把一个格子里的道具名收敛成**代表名**，并丢掉不重要的那几件。
 * 返回顺序 = 入参顺序（格子里作者写的先后），只去重、不重排。
 */
export function resolveScriptPropAssetTitles(plan: ScriptPropAssetPlan, names: readonly string[]): string[] {
    const out: string[] = [];
    for (const name of names) {
        const title = plan.titleByRaw.get(name) || name;
        if (!plan.keep.has(title)) continue;
        if (!out.includes(title)) out.push(title);
    }
    return out;
}


/** 点击分类胶囊时的轮转顺序：角色 → 场景 → 道具 → 站位图 → 音频 → 角色。 */
export function nextScriptAssetRole(current: unknown): ScriptAssetRole {
    const index = SCRIPT_ASSET_ROLE_IDS.indexOf(resolveScriptAssetRole(current));
    return SCRIPT_ASSET_ROLE_IDS[(index + 1) % SCRIPT_ASSET_ROLE_IDS.length];
}

/** 角色分类之外的素材（场景 / 道具 / 站位图 / 音频）铺链路时对每一镜都成立（音频只连视频节点）。 */
export function isGlobalScriptAssetRole(role: ScriptAssetRole): boolean {
    return role !== "character";
}

/**
 * 「每镜时长」档位（5 / 10 / 15 / 不限制）：同时决定生成时的时长要求与铺链路的成片秒数。
 * 5 是**上限**（默认）、10 / 15 是**锁定**，口径见 `resolveStoryScriptShotSeconds`。
 */
export type StoryScriptSegmentSeconds = "none" | "5" | "10" | "15";
/**
 * 「每镜时长」档位。**默认 5 秒**（用户拍板：「默认状态是每镜头不超过 5 秒，也可以选 10 / 15」）。
 * - `5`：**上限**——每镜写 3~5 秒都行（不要 1~2 秒的碎镜），不许超；
 * - `10` / `15`：**锁定**——每镜就是 10 / 15 秒（用户明确要「每个镜头 10 秒」）；
 * - `none`：不限制，完全按表格 `duration`（逃生口，别再塞回默认）。
 */
export const STORY_SCRIPT_SEGMENT_SECONDS: StoryScriptSegmentSeconds[] = ["5", "10", "15", "none"];
export const DEFAULT_STORY_SCRIPT_SEGMENT_SECONDS: StoryScriptSegmentSeconds = "5";

export function resolveStoryScriptSegmentSeconds(value: unknown): StoryScriptSegmentSeconds {
    return STORY_SCRIPT_SEGMENT_SECONDS.includes(value as StoryScriptSegmentSeconds) ? (value as StoryScriptSegmentSeconds) : DEFAULT_STORY_SCRIPT_SEGMENT_SECONDS;
}

/** 取「每镜时长」的数值；`none`（不限制）返回 0。 */
export function storyScriptSegmentSecondsValue(value: unknown): number {
    const id = resolveStoryScriptSegmentSeconds(value);
    return id === "none" ? 0 : Number(id);
}

/**
 * **拆镜节律：每 15 秒 4 个镜头**（用户 2026-11-07 拍板）。
 *
 * 报障原话：「15 秒镜头固定拆 4 个镜头出来，不要每个镜头 1 秒这样，至于我最后每 4 个镜头合成一个镜头
 * 也是想 4 个镜头满足 15 左右的内容，现在拆出来的 30 秒给我拆 16 个镜头是什么意思？」
 *
 * 根因有两条，都出在「拆镜密度由别的东西算出来」：
 * ① 「每镜时长」的 `5` 秒默认值本来是**单镜上限**语义；一旦把「视频分段」改成「每 4 镜合并」，
 *    5 ÷ 4 = 1.25 秒，任务书就变成「约每镜 1 秒」→ 模型照做，30 秒拆成十几个碎镜；
 * ② 「按每段时长」分支里给了「单镜尽量落在 2~8 秒」，模型一律取 2 秒 → 30 秒也是 15~16 镜。
 *
 * 所以密度**只由这条节律决定**：15 秒 = 4 镜（每镜 3~4 秒），30 秒 = 8 镜，60 秒 = 16 镜。
 * 合并段只是「把已经按这个密度拆好的 N 镜凑成一段」，不该反过来把镜头压碎。
 */
export const STORY_SCRIPT_SHOTS_PER_15S = 4;
/** 一段成片的目标秒数（正好 = 4 镜 × 3.75 秒，也是视频模型最常见的出片长度）。 */
export const STORY_SCRIPT_SEGMENT_TARGET_SECONDS = 15;
/** 单镜目标秒数（15 / 4 = 3.75；写进表格时取 3~4 的整数）。 */
export const STORY_SCRIPT_SHOT_TARGET_SECONDS = STORY_SCRIPT_SEGMENT_TARGET_SECONDS / STORY_SCRIPT_SHOTS_PER_15S;
/** 单镜下限定：1~2 秒的碎镜就是本次报障的主体，模型不许再写。 */
export const STORY_SCRIPT_MIN_SHOT_SECONDS = 3;
/** 单镜秒数上限（写进表格时的上界；超过就是「一个镜头干完了四镜的事」）。 */
export const STORY_SCRIPT_MAX_SHOT_SECONDS = 5;

/**
 * 脚本节点的「成片总时长」（用户 2026-11-11 第 01 条）：
 * 「脚本生成器需要设定时长的输入区域，默认 30 秒，根据输入的时长，拆成对应的总时长镜头内容」。
 *
 * 🔴 2026-11-18：反推窗口的默认秒数改成 **90**（用户要求），这里跟着改成 90 —— 两个默认值必须
 * 相同。03 把反推窗口上的秒数搬进 `scriptTotalSeconds`，而反推窗口「没动过输入框」时 metadata 里
 * 是空的，这条搬运的兜底就是本常量；两处不一致，用户会看到「反推写 90、脚本节点变 30」。
 * 90 也正好是 6 个 15 秒片段，与 04 的分段口径同源。
 * 🔴 2026-11-22：反推窗口默认秒数改成 **135**（用户要求「时间默认填135秒」），这里跟着改 135 ——
 * 同步约束不变（9 个 15 秒片段）。
 */
export const DEFAULT_SCRIPT_TOTAL_SECONDS = 135;
export const SCRIPT_TOTAL_SECONDS_MIN = 5;
/** 成片总时长上限（2026-12-14 用户：从 300 放到 500；更长请用「不限制」）。 */
export const SCRIPT_TOTAL_SECONDS_MAX = 500;

/**
 * 读「成片总时长」：**没设 / 脏值一律当默认值（现为 135 秒）**。
 *
 * 为什么不是「没设就不限制」：用户要的是「默认 N 秒，按这个时长拆镜」。留一个「空 = 想写多长写多长」
 * 的隐性状态，模型就会按自己的「一条短片」惯性铺 1~2 分钟，而界面上明明写着默认值 —— 又是一次
 * 「设置没生效」的报障。范围卡在 5~500 秒，与反推窗口的输入框一致。
 */
export function resolveScriptTotalSeconds(metadata?: { scriptTotalSeconds?: unknown } | null): number {
    const raw = Number(metadata?.scriptTotalSeconds);
    if (!Number.isFinite(raw) || raw <= 0) return DEFAULT_SCRIPT_TOTAL_SECONDS;
    return Math.min(SCRIPT_TOTAL_SECONDS_MAX, Math.max(SCRIPT_TOTAL_SECONDS_MIN, Math.round(raw)));
}

/**
 * 按「每 15 秒 4 镜」节律算「这个总时长大约几个镜头」。
 * UI 提示与任务书（`buildStoryScriptTotalSecondsBlock`）共用这一份，避免两处数字对不上。
 */
export function resolveStoryScriptShotCount(totalSeconds?: unknown): number {
    const raw = Number(totalSeconds);
    const total = Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_SCRIPT_TOTAL_SECONDS;
    return Math.max(1, Math.round(total / STORY_SCRIPT_SHOT_TARGET_SECONDS));
}

/**
 * 是否「不限制成片总时长」。
 *
 * 2026-12-14 起：单独新建的脚本节点在 NODE_SPECS 里默认 `scriptTotalSecondsUnlimited: true`。
 * 反推 / 分集写入明确秒数时会写成 `false`。老节点没这个键 → 仍按数字秒数走（见 `resolveScriptTotalSeconds`）。
 */
export function isScriptTotalSecondsUnlimited(metadata?: { scriptTotalSecondsUnlimited?: unknown } | null): boolean {
    return Boolean(metadata?.scriptTotalSecondsUnlimited);
}

/** 不限制路径估参考总秒时的上限（可长于限时 500；再长按字数/标注截住，避免误解析炸掉任务书）。 */
const UNLIMITED_PLANNING_TOTAL_SECONDS_MAX = 3600;

/** 把「3 分钟 / 5 分半 / 一百八十秒」这类量词压成秒；失败返回 0。 */
function scriptDurationTokenToSeconds(amountRaw: string, unitRaw: string): number {
    const unit = String(unitRaw || "").trim();
    let amount = Number(String(amountRaw || "").trim());
    if (!Number.isFinite(amount) || amount <= 0) {
        amount = chineseNumeralToNumber(String(amountRaw || "").trim());
    }
    if (!Number.isFinite(amount) || amount <= 0) return 0;
    if (/分半/.test(unit)) return Math.round((amount + 0.5) * 60);
    if (/分钟|^分$/.test(unit)) return Math.round(amount * 60);
    if (/小时|^时$/.test(unit)) return Math.round(amount * 3600);
    // 秒 / s
    return Math.round(amount);
}

/**
 * ① 从剧本正文读「成片总时长」声明。
 * 例：`这集是3分钟` / `本集约 5 分半` / `成片总时长：180秒` / `全片共计 4 分钟`。
 * 必须带「这集 / 成片 / 总时长…」一类词，避免把对白里的「3分钟后」当成片长。
 */
export function parseScriptDeclaredTotalSeconds(sourceText: string): number {
    const text = String(sourceText || "");
    if (!text.trim()) return 0;
    // 片长声明多在文首；也扫全文但要求关键词，降低误伤。
    // ⚠️ 中文后不能用 `\b`：JS 里汉字不算 `\w`，`分钟\n` 两侧都是非单词字符，边界永远匹配失败。
    const afterUnit = "(?=$|[\\s，,。.!！？?；;：:\\n\\r]|成片|全集|本集|全片|时长)";
    const patterns: RegExp[] = [
        new RegExp(
            `(?:这集|本集|全集|全片|成片|本片|总时长|片长|本集时长|成片时长)\\s*(?:是|为|约|大概|大约|共|共计|合计)?\\s*(?:大约|约)?\\s*(\\d+(?:\\.\\d+)?|[一二三四五六七八九十]+)\\s*(分半|分钟|小时|分|秒|s)${afterUnit}`,
            "gi",
        ),
        new RegExp(
            `(?:约|共计|合计|总共|共)\\s*(\\d+(?:\\.\\d+)?|[一二三四五六七八九十]+)\\s*(分半|分钟|小时)${afterUnit}`,
            "gi",
        ),
        new RegExp(`(?:总时长|成片|片长)\\s*[:：]?\\s*(\\d+(?:\\.\\d+)?)\\s*(秒|s)${afterUnit}`, "gi"),
    ];
    for (const pattern of patterns) {
        pattern.lastIndex = 0;
        let matched: RegExpExecArray | null;
        while ((matched = pattern.exec(text))) {
            const seconds = scriptDurationTokenToSeconds(matched[1], matched[2] || "秒");
            if (seconds >= SCRIPT_TOTAL_SECONDS_MIN && seconds <= UNLIMITED_PLANNING_TOTAL_SECONDS_MAX) return seconds;
        }
    }
    return 0;
}

/**
 * ② 把剧本里「每镜标注的秒数」加总。
 * 优先逐镜模版的 `镜头时长` / `时长` 字段；否则扫 `镜头时长：15秒` 这类行。
 * 单镜离谱值（>120s）丢弃，避免把时间码 `00:15—01:20` 误加成整段。
 */
export function sumScriptAnnotatedShotSeconds(sourceText: string): number {
    const text = String(sourceText || "");
    if (!text.trim()) return 0;

    let sum = 0;
    let counted = 0;
    const blocks = splitStoryScriptTemplateBlocks(text).filter(isTemplateLikeBlock);
    for (const block of blocks) {
        const field = block.fields.find((item) => /^(镜头时长|时长|持续时间)$/.test(normalizeTemplateLabel(item.label)));
        if (!field) continue;
        const seconds =
            momanRowDurationSeconds(field.value) ||
            trailingChineseDurationSeconds(field.value) ||
            Number(/^\d+/.exec(String(field.value || "").trim())?.[0] || 0);
        if (seconds > 0 && seconds <= 120) {
            sum += Math.round(seconds);
            counted += 1;
        }
    }
    if (counted >= 1 && sum > 0) return Math.min(sum, UNLIMITED_PLANNING_TOTAL_SECONDS_MAX);

    // 非模版：按行认 `镜头时长：` / `时长：` / 镜号旁 `（15秒）`
    const fieldLine = /(?:^|\n)\s*(?:[-*•]\s*)?(?:\*{0,2})?(?:镜头时长|持续时间|时长)(?:\*{0,2})\s*[:：]\s*([^\n]+)/gi;
    let lineMatch: RegExpExecArray | null;
    sum = 0;
    counted = 0;
    while ((lineMatch = fieldLine.exec(text))) {
        const seconds =
            momanRowDurationSeconds(lineMatch[1]) ||
            trailingChineseDurationSeconds(lineMatch[1]) ||
            Number(/(\d+(?:\.\d+)?)/.exec(lineMatch[1] || "")?.[1] || 0);
        if (seconds > 0 && seconds <= 120) {
            sum += Math.round(seconds);
            counted += 1;
        }
    }
    if (counted >= 2 && sum > 0) return Math.min(sum, UNLIMITED_PLANNING_TOTAL_SECONDS_MAX);

    const shotSide = /(?:^|\n)\s*(?:#{1,6}\s*)?(?:\*{0,2})?(?:镜头|镜号|第)\s*\d+[^\n]{0,40}?[（(【\[]\s*(\d+(?:\.\d+)?|[一二三四五六七八九十]+)\s*(秒|s)\s*[）)】\]]/gi;
    sum = 0;
    counted = 0;
    while ((lineMatch = shotSide.exec(text))) {
        const seconds = scriptDurationTokenToSeconds(lineMatch[1], lineMatch[2] || "秒");
        if (seconds > 0 && seconds <= 120) {
            sum += seconds;
            counted += 1;
        }
    }
    if (counted >= 2 && sum > 0) return Math.min(sum, UNLIMITED_PLANNING_TOTAL_SECONDS_MAX);
    return 0;
}

/**
 * ③ 按正文字数估参考时长（口播约 3.5~5 字/秒，取 4 字/秒中位；与限时任务书台词字数口径同源）。
 */
export function estimateSecondsFromScriptCharCount(sourceText: string): number {
    const cleaned = String(sourceText || "")
        .replace(/```[\s\S]*?```/g, " ")
        .replace(/https?:\/\/\S+/gi, " ")
        .replace(/\s+/g, "");
    const chars = (cleaned.match(/[\u4e00-\u9fffA-Za-z0-9]/g) || []).length;
    if (chars < 40) return 0;
    const seconds = Math.round(chars / 4);
    return Math.min(Math.max(seconds, SCRIPT_TOTAL_SECONDS_MIN), UNLIMITED_PLANNING_TOTAL_SECONDS_MAX);
}

/**
 * 「不限制总时长」时的**参考拆镜总秒**（只喂拆镜公式，不设硬上限）。
 *
 * 优先级（2026-12-16 用户）：
 *  ① 剧本里声明的总时长（「这集是3分钟」）
 *  ② 各镜标注秒数相加（`镜头时长：15秒` 等）
 *  ③ 按输入文字字数估算
 *  ④ 源稿节拍 × 每镜档（旧兜底）
 *  ⑤ `DEFAULT_SCRIPT_TOTAL_SECONDS`
 *
 * 🔴 不碰 `buildStoryScriptTotalSecondsBlock` 本身：限时路径继续只走 `resolveScriptTotalSeconds`。
 */
export function resolveUnlimitedPlanningTotalSeconds(
    metadata?: {
        scriptTotalSeconds?: unknown;
        scriptSegmentSeconds?: unknown;
        scriptMergeMode?: unknown;
    } | null,
    sourceText = "",
): number {
    const fromDeclared = parseScriptDeclaredTotalSeconds(sourceText);
    if (fromDeclared > 0) return fromDeclared;

    const fromShots = sumScriptAnnotatedShotSeconds(sourceText);
    if (fromShots > 0) return fromShots;

    const fromChars = estimateSecondsFromScriptCharCount(sourceText);
    if (fromChars > 0) return fromChars;

    const sourceShots = Math.max(countStoryScriptTemplateShots(sourceText), countStoryScriptSourceShots(sourceText));
    if (sourceShots > 0) {
        const segmentValue = storyScriptSegmentSecondsValue(metadata?.scriptSegmentSeconds);
        const mergeMode = resolveStoryScriptMergeMode(metadata?.scriptMergeMode);
        if (mergeMode === "shot" && segmentValue >= 10) return sourceShots * segmentValue;
        if (mergeMode === "shot" && segmentValue > 0) return sourceShots * STORY_SCRIPT_SEGMENT_TARGET_SECONDS;
        const segmentTarget = resolveStoryScriptSegmentTargetSeconds(metadata?.scriptSegmentSeconds, mergeMode);
        return sourceShots * Math.max(segmentTarget, STORY_SCRIPT_SEGMENT_TARGET_SECONDS);
    }

    const explicitRaw = Number(metadata?.scriptTotalSeconds);
    if (Number.isFinite(explicitRaw) && explicitRaw > 0) return resolveScriptTotalSeconds(metadata);
    return DEFAULT_SCRIPT_TOTAL_SECONDS;
}

/**
 * 不限制总时长：目标秒从剧本核算后，直接复用**同一份**限时硬块
 * （含累计 duration 必须落在约 90%~110%）。
 *
 * `buildStoryScriptTotalSecondsBlock` 零改动；仅追加「目标秒来源」说明与禁止源稿镜数 1:1。
 */
function buildStoryScriptUnlimitedSplitBlock(
    totalSeconds: number,
    options?: { scheme?: unknown; segmentSeconds?: unknown; mergeMode?: unknown },
): string {
    const hard = buildStoryScriptTotalSecondsBlock(totalSeconds, options);
    if (!hard) return "";
    return [
        hard,
        `- 🔴 「不限制」模式下的目标 **${Math.round(totalSeconds)} 秒**由剧本核算（声明总时长 → 各镜标注秒相加 → 字数估算）；硬卡口径与限时相同（约 90%~110%），时长不够会自动续写。`,
        "- 🔴 **禁止「源稿几镜就出几行」**：按本节与上文「每镜时长要求 / 拆镜密度」重拆，不要 1:1 抄源稿镜数并把单镜压短。",
    ].join("\n");
}

/**
 * 任务书末尾那段「成片总时长」块的**唯一入口**（脚本节点 + 反推链路都走这里）。
 *
 * - **限时**：原口径，走 `buildStoryScriptTotalSecondsBlock(resolveScriptTotalSeconds)`（零改动）。
 * - **不限制**：目标秒从剧本核算后，仍走同一硬块（90%~110%）+ 禁止源稿镜数 1:1；
 *   续写目标由调用方传入同一核算秒数。
 *
 * `sourceText` 仅不限制路径用来核算目标秒；限时路径忽略。
 */
export function buildScriptTotalSecondsBlockFromMetadata(
    metadata?: {
        scriptTotalSeconds?: unknown;
        scriptTotalSecondsUnlimited?: unknown;
        scriptScheme?: unknown;
        scriptSegmentSeconds?: unknown;
        scriptMergeMode?: unknown;
    } | null,
    sourceText = "",
): string {
    const options = {
        scheme: metadata?.scriptScheme,
        segmentSeconds: metadata?.scriptSegmentSeconds,
        mergeMode: metadata?.scriptMergeMode,
    };
    if (isScriptTotalSecondsUnlimited(metadata)) {
        return buildStoryScriptUnlimitedSplitBlock(resolveUnlimitedPlanningTotalSeconds(metadata, sourceText), options);
    }
    // 方案 + 分段要一起传：第八套一「行」是 15 秒分镜组、第五 / 七套一「行」是一条独立视频，
    // 镜数按「每 15 秒 4 镜」算会与「每镜 15 秒」直接打架（见 `buildStoryScriptTotalSecondsBlock` 里的分支注释）。
    return buildStoryScriptTotalSecondsBlock(resolveScriptTotalSeconds(metadata), options);
}

/** 单镜可取区间的文本，例如 `3~5`。 */
export function storyScriptShotSecondsRange(max: number): string {
    return `${Math.min(STORY_SCRIPT_MIN_SHOT_SECONDS, max)}~${max}`;
}

/**
 * 把「每镜平均秒数」写成表格里能用的整数区间：`3.75 → 3~4`、`5 → 5`、`3.33 → 3~4`。
 * 任务书里的「约每镜 X 秒」一律走这里，别在半路各写一套（写 `3.75` 会让模型四舍五入成 3 或 4 都行，写 `3~4` 才稳）。
 */
export function storyScriptShotSecondsLabel(perShot: number): string {
    if (!Number.isFinite(perShot) || perShot <= 0) return `${STORY_SCRIPT_MIN_SHOT_SECONDS}~${STORY_SCRIPT_MAX_SHOT_SECONDS}`;
    if (Number.isInteger(perShot)) return `${perShot}`;
    const low = Math.max(STORY_SCRIPT_MIN_SHOT_SECONDS, Math.floor(perShot));
    return `${low}~${Math.max(low + 1, Math.ceil(perShot))}`;
}

/**
 * 按拆镜节律把「总秒数」换算成镜数（`15 秒 → 4 镜`）。给任务书写硬事实用：
 * 用户贴 30 秒剧本时，任务书里直接写「这一段应该拆 8 镜」，比只说「每镜 3~4 秒」管用得多。
 */
export function storyScriptShotsForSeconds(seconds: unknown): number {
    const total = Number(seconds);
    if (!Number.isFinite(total) || total <= 0) return 0;
    return Math.max(1, Math.round((total * STORY_SCRIPT_SHOTS_PER_15S) / STORY_SCRIPT_SEGMENT_TARGET_SECONDS));
}

/**
 * **合并模式下「一段实际多少秒」**（唯一的换算入口，任务书与 UI 都读它）。
 *
 * 「每镜时长」那个档位在合并模式下被当成「每段合计」用，可它的默认值 5 秒本来是**单镜上限**语义：
 * 5 秒 ÷ 4 镜 = 1.25 秒/镜 → 任务书变成「约每镜 1 秒」→ 30 秒剧本拆出十几个碎镜（2026-11-07 报障）。
 * 所以一旦算出每镜不足 `STORY_SCRIPT_MIN_SHOT_SECONDS`，就按「每 15 秒 4 镜」的密度把段长抬回去
 * （N 镜 × 3.75 秒，对齐到 5 的倍数、不超过 15 秒）。抬不抬都用这个函数，UI 才敢如实显示。
 */
export function resolveStoryScriptSegmentTargetSeconds(segmentSeconds?: unknown, mergeMode?: StoryScriptMergeMode | string | null): number {
    const value = storyScriptSegmentSecondsValue(segmentSeconds);
    if (!value) return 0;
    const perSegment = storyScriptMergeGroupSize(mergeMode ?? null);
    if (perSegment <= 1) return value;
    if (value / perSegment >= STORY_SCRIPT_MIN_SHOT_SECONDS) return value;
    return Math.min(STORY_SCRIPT_SEGMENT_TARGET_SECONDS, Math.max(value, Math.round((perSegment * STORY_SCRIPT_SHOT_TARGET_SECONDS) / 5) * 5));
}

/** 单镜 / 每段的目标秒数是否被节律抬过（UI 据此提示「实际按 N 秒出片」）。 */
export function isStoryScriptSegmentTargetAdjusted(segmentSeconds?: unknown, mergeMode?: StoryScriptMergeMode | string | null): boolean {
    const value = storyScriptSegmentSecondsValue(segmentSeconds);
    if (!value) return false;
    return resolveStoryScriptSegmentTargetSeconds(segmentSeconds, mergeMode) !== value;
}


/**
 * 脚本节点「AI 生图」的比例档位。
 *
 * `""` = 跟随全局配置（不写 metadata.size，`buildGenerationConfig` 会回落到偏好里的 `size`）；
 * 其余都是**比例字符串**（`9:16` / `16:9` / `1:1` …）——生图链路与网关都直接认这种写法，
 * 不要在这里换算成像素（miora 那套白名单由 `resolveRequestSize` 在请求前收口）。
 */
export const STORY_SCRIPT_IMAGE_SIZES = ["", "1:1", "3:4", "4:3", "9:16", "16:9"] as const;

/** 归一化生图比例：认 `16:9` / `16x9` / 带空格，`auto` / 空 / 认不出的写法一律回落「跟随全局」。 */
export function resolveStoryScriptImageSize(value: unknown): string {
    const text = String(value ?? "")
        .trim()
        .toLowerCase();
    if (!text || text === "auto") return "";
    const matched = /^(\d{1,2})\s*[:x×]\s*(\d{1,2})$/.exec(text);
    if (!matched) return "";
    const width = Number(matched[1]);
    const height = Number(matched[2]);
    if (!(width > 0) || !(height > 0)) return "";
    return `${width}:${height}`;
}

/**
 * 脚本节点「视频画幅」档位 —— **只约束铺视频链路**（一键铺链路 / 单镜铺视频建出来的视频节点）。
 *
 * 与「AI 生图比例」（`scriptImageSize`，仍走弹窗里那套 + 角色 9:16 硬规则）是两回事：
 * 这里只管视频节点落地的 `metadata.size`（`buildGenerationConfig` 读它）与
 * MochiAni 引擎的 `aspectRatio`。档位含 `16:9 / 9:16 / 1:1 / 4:3 / 3:4`。
 */
export const STORY_SCRIPT_VIDEO_RATIOS = ["16:9", "9:16", "1:1", "4:3", "3:4"] as const;
export type StoryScriptVideoRatio = (typeof STORY_SCRIPT_VIDEO_RATIOS)[number];
export const DEFAULT_STORY_SCRIPT_VIDEO_RATIO: StoryScriptVideoRatio = "16:9";

/**
 * 归一化视频画幅：认 `16:9` / `16x9` / 全角 × / 带空格。
 * **未设置 / `auto` / 认不出的写法一律回落默认 16:9**（不是「跟随全局」——
 * 用户 2026-11-16 拍板：这个选项默认就是 16:9，铺出来的视频节点都带上这个约束）。
 */
export function resolveStoryScriptVideoRatio(value: unknown): StoryScriptVideoRatio {
    const normalized = resolveStoryScriptImageSize(value);
    return (STORY_SCRIPT_VIDEO_RATIOS as readonly string[]).includes(normalized) ? (normalized as StoryScriptVideoRatio) : DEFAULT_STORY_SCRIPT_VIDEO_RATIO;
}

/** 下一档视频画幅（循环）—— 给节点上「点击切换」的 chip 用。 */
export function nextStoryScriptVideoRatio(value: unknown): StoryScriptVideoRatio {
    const current = resolveStoryScriptVideoRatio(value);
    const index = STORY_SCRIPT_VIDEO_RATIOS.indexOf(current);
    return STORY_SCRIPT_VIDEO_RATIOS[(index + 1) % STORY_SCRIPT_VIDEO_RATIOS.length];
}

/** 铺链路时的视频分段方式：单镜 / 每 N 镜合并（2~5）/ 按每段时长自动合并。 */
export type StoryScriptMergeMode = "shot" | "2" | "3" | "4" | "5" | "6" | "duration";
export const STORY_SCRIPT_MERGE_MODES: StoryScriptMergeMode[] = ["shot", "2", "3", "4", "5", "6", "duration"];

/**
 * 「每 N 镜合一个视频」**显式关闭**时的哨兵值 = `1`（2026-11-22 起）。
 *
 * 历史：2026-11-09 用户要求「一键铺视频链路」固定每 4 镜合并成 1 段；2026-11-14 两颗开关默认
 * 「每 3 镜」开启，于是「关闭」需要一个显式存下来的值，当时借用了 `4`；2026-11-22 用户要求
 * **默认档改成「每 4 镜」**，`4` 升级成正式档位，关闭哨兵挪到 `1`（`normalizeScriptShotsPerClip`
 * 的白名单里，脏值依旧当「没写过」）。
 *
 * 现在的口径：`1` 写进 `scriptShotsPerClip` = 用户主动关掉开关 → 交回「视频分段」档位 /
 * 调用方写死的值（见 `resolveScriptPipelineMergeEvery`）。
 *
 * ⚠️ 迁移：老数据里存的 `4`（旧「关闭」哨兵）现在读作「每 4 镜」——「一键铺视频链路」行为
 * 逐字节不变（关闭回退也是 4）；只有「一键视频」那条路从「视频分段档位」变成固定 4 镜，
 * 与新默认一致，不算回归。
 */
export const SCRIPT_VIDEO_CHAIN_SHOTS_PER_CLIP_OFF = 1;

/**
 * 「全镜合一个视频」哨兵 = `-1`（2026-04-05）：铺链路时把整表全部镜头提示词合成**一个**视频节点。
 *
 * 与镜数档 / 秒数档同级互斥，都写进同一个 `scriptShotsPerClip`；`resolveScriptPipelineMergeEvery`
 * 把它展开成 `SCRIPT_PIPELINE_MERGE_ALL`（远大于任何实际镜数），切片逻辑自然得到一段。
 */
export const SCRIPT_VIDEO_CHAIN_SHOTS_PER_CLIP_ALL = -1;

/**
 * 「按每 N 秒合一个视频」哨兵 = `-2`（2026-01-01）：铺链路时按每镜 `duration` 累加，
 * 凑够目标秒数就切一段（与 `groupStoryScriptRows` 的 `duration` 模式同源）。
 *
 * 与镜数档（2~99）、全镜（`-1`）、关闭（`1`）完全同级互斥，都写进同一个
 * `scriptShotsPerClip` / `reverseVideoTarget.shotsPerClip` 键；目标秒数另存
 * `scriptClipSeconds`（脚本节点）/ `clipSeconds`（反推 target），默认 45 秒、可手填。
 * `resolveScriptPipelineMergeEvery` 遇到 `-2` 返回 `0`，由铺链路走 `duration` 切段。
 */
export const SCRIPT_VIDEO_CHAIN_SHOTS_PER_CLIP_SECONDS = -2;

/**
 * `resolveScriptPipelineMergeEvery` 在「全镜合一个」时返回的 `mergeEvery`：
 * 大于任何合理镜数，`Math.ceil(n / MERGE_ALL) === 1`，整表合成一段。
 */
export const SCRIPT_PIPELINE_MERGE_ALL = 1_000_000;

/**
 * 「每 4 镜合一个视频」档位（快捷钮之一；不再是脚本 / 反推默认）。
 */
export const SCRIPT_VIDEO_CHAIN_SHOTS_PER_CLIP = 4;

/**
 * 「每 3 镜合一个视频」档位（快捷钮之一；不再是脚本默认）。
 */
export const SCRIPT_VIDEO_CHAIN_SHOTS_PER_CLIP_COMPACT = 3;

/**
 * 「每 6 镜合一个视频」档位（用户 2026-12-07；曾作脚本 / 反推默认，现仅快捷档）。
 *
 * 与 2 / 3 / 4 / 12 **完全同级**：同一个 `scriptShotsPerClip` / `reverseVideoTarget.shotsPerClip` 键，
 * 点了哪颗就是那颗。6 镜一段是给「一句台词跨好几镜、想少建几个视频节点」的长镜头表用的
 * （镜头数多、每镜又短的表，2~4 镜一段会铺出一大堆节点）。
 *
 * 快捷按钮清单见 `SCRIPT_VIDEO_CHAIN_SHOTS_PER_CLIP_OPTIONS`；任意 `2~MAX` 也可手填
 * （2026-12-09：用户要求「几」可手动写），不必再改白名单。
 */
export const SCRIPT_VIDEO_CHAIN_SHOTS_PER_CLIP_SIX = 6;

/**
 * 「每 12 镜合一个视频」档位（2026-12-16 起为脚本生成器默认）。
 */
export const SCRIPT_VIDEO_CHAIN_SHOTS_PER_CLIP_TWELVE = 12;

/**
 * 脚本生成器开关**默认档**（单独新建 / 没写过 `scriptShotsPerClip`）：每 12 镜。
 *
 * 反推侧 `REVERSE_VIDEO_SHOTS_PER_CLIP_DEFAULT` 也已是 12（2026-12-30 起与脚本默认对齐）；
 * 从反推创建脚本时仍应**显式写入**反推侧生效档（用户在反推窗改过别的档时不能被默认盖回去）。
 */
export const SCRIPT_VIDEO_CHAIN_SHOTS_PER_CLIP_DEFAULT = SCRIPT_VIDEO_CHAIN_SHOTS_PER_CLIP_TWELVE;

/**
 * 反推视频节点「每几镜合一个视频」默认档：每 12 镜（2026-12-30 从 6 提到 12，与脚本生成器默认对齐）。
 * 没写过 `reverseVideoTarget.shotsPerClip` = 按这一档亮灯 / 手填框默认填 12 / 创建脚本时带过去。
 */
export const REVERSE_VIDEO_SHOTS_PER_CLIP_DEFAULT = SCRIPT_VIDEO_CHAIN_SHOTS_PER_CLIP_TWELVE;

/**
 * 「每 2 镜合一个视频」开关打开时的镜数（用户 2026-11-14）。
 *
 * 与 `..._COMPACT`（3）、`..._SHOTS_PER_CLIP`（4）、`..._SIX`（6）、`..._TWELVE`（12）**完全同级**：同一个
 * `scriptShotsPerClip` / `reverseVideoTarget.shotsPerClip` 键，点了哪颗就是那颗；
 * 都没点 = 脚本默认 12 / 反推默认 12；显式关闭存 `..._OFF`（1）。
 */
export const SCRIPT_VIDEO_CHAIN_SHOTS_PER_CLIP_PAIR = 2;

/**
 * 手填「每 N 镜」的上限（含）。低于 2 非法（1 是关闭哨兵）；超过就钳回这个值。
 * 给「一句台词跨十几镜、只想少铺几个视频节点」留余量，又挡住误填成 1000。
 */
export const SCRIPT_VIDEO_CHAIN_SHOTS_PER_CLIP_MAX = 99;

/**
 * 「按每 N 秒合一个视频」默认秒数 / 手填范围（2026-01-01）。
 * 默认 45 秒，可手填 5~600；铺链路按每镜 `duration` 累加凑够秒数切段。
 */
export const SCRIPT_VIDEO_CHAIN_CLIP_SECONDS_DEFAULT = 45;
export const SCRIPT_VIDEO_CHAIN_CLIP_SECONDS_MIN = 5;
export const SCRIPT_VIDEO_CHAIN_CLIP_SECONDS_MAX = 600;

/** 把「按每 N 秒合一个视频」的目标秒数收敛成合法值；非法返回默认 45。 */
export function normalizeScriptClipSeconds(value: unknown): number {
    const seconds = Math.round(Number(value));
    if (!Number.isFinite(seconds) || seconds < SCRIPT_VIDEO_CHAIN_CLIP_SECONDS_MIN || seconds > SCRIPT_VIDEO_CHAIN_CLIP_SECONDS_MAX) {
        return SCRIPT_VIDEO_CHAIN_CLIP_SECONDS_DEFAULT;
    }
    return seconds;
}

/** 读脚本节点「按每 N 秒合」的秒数（没写过 / 脏值 = 默认 45）。 */
export function readScriptClipSeconds(metadata: { scriptClipSeconds?: unknown } | null | undefined): number {
    return normalizeScriptClipSeconds(metadata?.scriptClipSeconds);
}

/**
 * 开关的**快捷档**（从小到大，升序）：`[12]`（2026-01-01 收拢）。
 *
 * 现 UI 不再摆 2 / 3 / 4 / 6 快捷按钮，改为「每 [12] 镜合一个视频」手填框
 * （默认 12，可改任意 2~MAX）+「每 [45] 秒合一个视频」手填框 +「全镜合一个视频」互斥单选。
 * 保留本数组（升序、含默认档）以钉住 `isScriptShotsPerClipCustom` 的口径；UI 遍历它渲染即可。
 */
export const SCRIPT_VIDEO_CHAIN_SHOTS_PER_CLIP_OPTIONS: readonly number[] = [
    SCRIPT_VIDEO_CHAIN_SHOTS_PER_CLIP_TWELVE,
];

/**
 * 把「每几镜合一个视频」收敛成合法档位：
 * `-2`（按每 N 秒合一个）/ `-1`（全镜合一个）/ `1`（显式关闭）/ `2~MAX`（含手填）；`0` = 没写过、脏值。
 *
 * 2026-12-09 起不再只认 2/3/4/6：用户可手填任意 N（如 5、8、12）。
 * 2026-01-01 起新增 `-2` 秒数档。反推节点的 `reverseVideoTarget.shotsPerClip` 与脚本节点的
 * `metadata.scriptShotsPerClip` 走**同一个**函数归一，别在两处各写一份判断。
 */
export function normalizeScriptShotsPerClip(value: unknown): number {
    const shots = Math.round(Number(value));
    if (!Number.isFinite(shots)) return 0;
    if (shots === SCRIPT_VIDEO_CHAIN_SHOTS_PER_CLIP_ALL) return SCRIPT_VIDEO_CHAIN_SHOTS_PER_CLIP_ALL;
    if (shots === SCRIPT_VIDEO_CHAIN_SHOTS_PER_CLIP_SECONDS) return SCRIPT_VIDEO_CHAIN_SHOTS_PER_CLIP_SECONDS;
    if (shots === SCRIPT_VIDEO_CHAIN_SHOTS_PER_CLIP_OFF) return SCRIPT_VIDEO_CHAIN_SHOTS_PER_CLIP_OFF;
    if (shots >= 2 && shots <= SCRIPT_VIDEO_CHAIN_SHOTS_PER_CLIP_MAX) return shots;
    return 0;
}

/** 当前档是不是「手填 / 非快捷按钮」的每 N 镜（≥2 且不在 OPTIONS 里）。 */
export function isScriptShotsPerClipCustom(value: unknown): boolean {
    const shots = normalizeScriptShotsPerClip(value);
    return shots >= 2 && !SCRIPT_VIDEO_CHAIN_SHOTS_PER_CLIP_OPTIONS.includes(shots);
}

/** 是否选了「按每 N 秒合一个视频」（哨兵 `-2`）。 */
export function isScriptShotsPerClipSeconds(metadata: { scriptShotsPerClip?: unknown } | null | undefined): boolean {
    return normalizeScriptShotsPerClip(metadata?.scriptShotsPerClip) === SCRIPT_VIDEO_CHAIN_SHOTS_PER_CLIP_SECONDS;
}

/**
 * 读脚本节点「每几镜合一个视频」的**原始档位**（含关闭哨兵 `1`、全镜哨兵 `-1`，铺链路别直接用它）。
 *
 * 没写过 = 默认 12 镜（单独新建脚本生成器）；显式关闭 = `1`（铺链路走
 * `resolveScriptPipelineMergeEvery` 交回视频分段档位；UI 用它点亮「关闭」态）。
 * 反推创建出来的脚本必须在建节点时写死反推侧档位，不能依赖这里的默认兜底。
 *
 * ⚠️ `-1`（全镜）是 truthy，不能写成 `normalize(...) || DEFAULT` 之外再二次兜底成正数。
 */
export function readScriptShotsPerClip(metadata: { scriptShotsPerClip?: unknown } | null | undefined): number {
    return normalizeScriptShotsPerClip(metadata?.scriptShotsPerClip) || SCRIPT_VIDEO_CHAIN_SHOTS_PER_CLIP_DEFAULT;
}

/**
 * 开关是否被**显式关掉**（= 存了关闭哨兵 `1`）。
 *
 * 只给 UI 用：默认 12 镜是「开启」，所以不能拿「键存不存在」当开关状态 —— 用户在已选档上再点一次
 * 想关闭时，必须写进去一个 `1` 才能和默认态区分开。
 */
export function isScriptShotsPerClipOff(metadata: { scriptShotsPerClip?: unknown } | null | undefined): boolean {
    return normalizeScriptShotsPerClip(metadata?.scriptShotsPerClip) === SCRIPT_VIDEO_CHAIN_SHOTS_PER_CLIP_OFF;
}

/** 是否选了「全镜合一个视频」（哨兵 `-1`）。 */
export function isScriptShotsPerClipAll(metadata: { scriptShotsPerClip?: unknown } | null | undefined): boolean {
    return normalizeScriptShotsPerClip(metadata?.scriptShotsPerClip) === SCRIPT_VIDEO_CHAIN_SHOTS_PER_CLIP_ALL;
}

/**
 * 铺链路时真正用的 `mergeEvery`（0 = 交给「视频分段」档位）。
 *
 * 优先级：**第八套 `mashu` 的 1** > 全镜合一个（`-1` → `SCRIPT_PIPELINE_MERGE_ALL`）>
 * 开关的每 N 镜（`2~MAX`，含手填）> 开关显式关闭（哨兵 1）时交回调用方写死的 N > 默认 12。
 *
 * 🔴 第八套必须单独先判（用户 2026-11-11 第 02 条：「第八套因为是每个镜头直出的 15 秒，
 * 铺链路的时候直接一镜一视频，只针对第八套，其他方案仍按每 N 镜合」）：
 * 它一「行」就是一个 15 秒分镜组、本来就是按镜头直出的，再几张并进一个视频节点会让
 * 15 秒 × N 的脚本塞进一个节点里，时长和提示词两头对不上。所以这里直接返回 1，
 * **优先级高于用户的「每 N 镜合」开关**（那些开关是给别的方案用的）。
 * 单独抽成纯函数是为了让探针能直接钉住这条优先级 —— 铺链路那条函数太大、跑不起来。
 */
export function resolveScriptPipelineMergeEvery(
    metadata: { scriptShotsPerClip?: unknown; scriptScheme?: unknown } | null | undefined,
    requested?: unknown,
): number {
    if (metadata?.scriptScheme === "mashu") return 1;
    const explicit = normalizeScriptShotsPerClip(metadata?.scriptShotsPerClip);
    // 按每 N 秒合一个 → 返回 0，铺链路据此走 `groupStoryScriptRows` 的 duration 累加切段
    // （目标秒数取 `readScriptClipSeconds(metadata)`，见 project.tsx 的 handleBuildPipeline）。
    if (explicit === SCRIPT_VIDEO_CHAIN_SHOTS_PER_CLIP_SECONDS) return 0;
    // 全镜合一个 → 远大于镜数的 mergeEvery，切片自然得到一段。
    if (explicit === SCRIPT_VIDEO_CHAIN_SHOTS_PER_CLIP_ALL) return SCRIPT_PIPELINE_MERGE_ALL;
    // 显式关闭（哨兵 1）→ 不强制切片：交回调用方写死的值（「一键铺视频链路」传默认档）或「视频分段」档位。
    if (explicit === SCRIPT_VIDEO_CHAIN_SHOTS_PER_CLIP_OFF) {
        const rawRequested = Math.round(Number(requested) || 0);
        // 调用方也可能直接传「全镜」哨兵 / MERGE_ALL（例如按钮把 ALL 当 mergeEvery 传进来）。
        // 🔴 必须在钳到 0 **之前**判：`Math.max(0, -1)` 会先把 -1 抹平成 0，这一支就永远进不来。
        if (rawRequested === SCRIPT_VIDEO_CHAIN_SHOTS_PER_CLIP_ALL || rawRequested >= SCRIPT_PIPELINE_MERGE_ALL) {
            return SCRIPT_PIPELINE_MERGE_ALL;
        }
        return Math.max(0, rawRequested);
    }
    // 其余（含「没写过」）都是「每 N 镜」开启：脚本默认 12。
    return explicit || SCRIPT_VIDEO_CHAIN_SHOTS_PER_CLIP_DEFAULT;
}

export function resolveStoryScriptMergeMode(value: unknown): StoryScriptMergeMode {
    return STORY_SCRIPT_MERGE_MODES.includes(value as StoryScriptMergeMode) ? (value as StoryScriptMergeMode) : "shot";
}

/**
 * 「每 N 镜一段」的 N（`shot` / `duration` 返回 1）。
 *
 * 为什么不写成 `=== "2" ? 2 : === "3" ? 3 : 1`：用户 2026-10-24 要求补 4 / 5 镜一档，
 * 这种三元链每加一档要走改三处（类型、数组、这行），一不小心就漏。改成把档位本身当数字用。
 */
export function storyScriptMergeGroupSize(mode?: StoryScriptMergeMode | string | null): number {
    const size = Number(resolveStoryScriptMergeMode(mode));
    return Number.isFinite(size) && size > 1 ? size : 1;
}

/**
 * 脚本节点内容的基准字号（px）：分镜表是十几列的宽表，小屏/大屏、远看/近看的诉求差很多，
 * 所以给一个可调档位（步进式，避免出现 13.5px 这种糊字）。
 *
 * 组件里除基准字号外**全部用 `em`**，所以改这一个值即可整体缩放；
 * 各 `em` 值是按 13px 那套像素值定的比例（12px → 0.923em 等），所以任何档位都只是等比缩放。
 *
 * 默认档 **18px**（用户三轮要求：先「默认可读」定 20，再「整体太占地方」降到 15，
 * 2026-11-08 又要求「字体大小默认使用 18」→ 改 18）。
 * 觉得大/小可以点顶部 `A-` / `A+`，档位会存进 `metadata.scriptFontSize`，只影响这一个脚本节点。
 */
export const STORY_SCRIPT_FONT_SIZES: number[] = [11, 12, 13, 14, 15, 16, 18, 20];
export const DEFAULT_STORY_SCRIPT_FONT_SIZE = 18;

export function resolveStoryScriptFontSize(value: unknown): number {
    const size = Math.round(Number(value));
    if (!Number.isFinite(size) || size <= 0) return DEFAULT_STORY_SCRIPT_FONT_SIZE;
    /**
     * 落到最近的档位：手写 15 之类的值时也能收敛到合法档，避免 em 基准漂移。
     *
     * ⚠️ 起点必须是**最小档**，不能再用 `DEFAULT_STORY_SCRIPT_FONT_SIZE` 当种子：
     * 17 落在 16 / 18 正中间，平局必须取小（16）。以前种子是 15、正好排在 16 前面，碰巧对；
     * 默认档改成 18 之后种子就比 16 先占位，同一个 17 会变成 18 —— 默认档一改、
     * 归一化结果跟着漂，这是最难查的那类 bug。
     */
    return STORY_SCRIPT_FONT_SIZES.reduce((best, current) => {
        const gap = Math.abs(current - size);
        const bestGap = Math.abs(best - size);
        if (gap < bestGap) return current;
        if (gap === bestGap && current < best) return current;
        return best;
    }, STORY_SCRIPT_FONT_SIZES[0]);
}

/** 上一档 / 下一档（到头返回 null，调用方据此置灰按钮）。 */
export function stepStoryScriptFontSize(value: unknown, delta: number): number | null {
    const current = resolveStoryScriptFontSize(value);
    const index = STORY_SCRIPT_FONT_SIZES.indexOf(current);
    const next = index + (delta > 0 ? 1 : -1);
    if (next < 0 || next >= STORY_SCRIPT_FONT_SIZES.length) return null;
    return STORY_SCRIPT_FONT_SIZES[next];
}

/** 一段连续镜头 = 铺链路时的一个视频节点。 */
export type StoryScriptRowGroup = { rows: StoryScriptRow[] };

/**
 * **手动合并组**（`metadata.scriptMergeGroups`）：每组是一串**连续的行下标**，组内多镜合成一个
 * 视频节点铺链路。用户原话：「需要能够选择几个镜头铺链路，即将这几个镜头合并成一个镜头」。
 *
 * 归一化口径（`normalizeStoryScriptMergeGroups`）：
 * - 组内不连续时**补齐中间行**（勾了第 2、4 镜 = 2–4 合一）——「合并成一个镜头」本来就要求连续，
 *   中间留一镜在外面会变成「前半段 / 后半段」两条互不相连的视频，比补齐更违反意图；
 * - 每组至少 2 行（1 行等于没合并，直接丢掉，免得表里显示一个假的合并标）；
 * - 组与组**不许重叠**：先出现的（起点更靠前的）赢，后来的整组丢弃；
 * - 越界下标（删过行）直接丢，不报错。
 */
export function normalizeStoryScriptMergeGroups(groups: unknown, rowCount: number): number[][] {
    if (!Array.isArray(groups) || rowCount <= 0) return [];
    const inRange = (value: unknown): value is number => Number.isInteger(value) && (value as number) >= 0 && (value as number) < rowCount;
    const candidates = (groups as unknown[])
        .map((group) => (Array.isArray(group) ? Array.from(new Set((group as unknown[]).filter(inRange))).sort((a, b) => a - b) : []))
        .filter((group) => group.length >= 2)
        .sort((a, b) => a[0] - b[0]);
    const used = new Set<number>();
    const normalized: number[][] = [];
    for (const group of candidates) {
        const span: number[] = [];
        for (let index = group[0]; index <= group[group.length - 1]; index += 1) span.push(index);
        if (span.some((index) => used.has(index))) continue;
        span.forEach((index) => used.add(index));
        normalized.push(span);
    }
    return normalized;
}

/**
 * 删掉一行之后重排手动合并组：被删的那一行从组里摘掉，后面的行下标整体前移一位。
 * 组里剩下不到 2 行就作废（一镜谈不上「合并」），与 `normalizeStoryScriptMergeGroups` 同口径。
 */
export function shiftStoryScriptMergeGroupsAfterDelete(groups: unknown, deletedRowIndex: number): number[][] {
    if (!Array.isArray(groups) || !Number.isInteger(deletedRowIndex) || deletedRowIndex < 0) return normalizeStoryScriptMergeGroups(groups, Number.MAX_SAFE_INTEGER);
    return (groups as unknown[])
        .map((span) =>
            Array.isArray(span)
                ? span
                      .filter((index): index is number => Number.isInteger(index) && index >= 0 && index !== deletedRowIndex)
                      .map((index) => (index > deletedRowIndex ? index - 1 : index))
                : [],
        )
        .filter((span) => span.length >= 2);
}

/**
 * 把分镜行切成一段一段，**每个分组铺出一个视频节点**。
 * - `shot`：一镜一段；
 * - `2` / `3` / `4` / `5`：连续 N 镜一段；
 * - `duration`：按每段目标时长累加，凑够目标就切段（第一镜就超长时也单独成段；没设时长则退回单镜）。
 *
 * `manualGroups`（手动勾选合并的那几组）**优先于上面的档位**：手动组一定自成一队，其余没被勾中的行
 * 仍按档位切 —— 于是「1–3 镜合一 + 后面每 2 镜一段」这种混着用也能成立。手动组两侧的自动段
 * 重新起算（`duration` 的秒数不会跨越手动组累加）。
 */
export function groupStoryScriptRows(
    rows: StoryScriptRow[],
    mode?: StoryScriptMergeMode | string | null,
    segmentSeconds?: unknown,
    manualGroups?: unknown,
    /** 「按每 N 秒合一个视频」的显式目标秒数（正数时直接按 duration 累加切段，优先于 mode / segmentSeconds）。 */
    durationTargetSeconds?: number,
): StoryScriptRowGroup[] {
    const resolved = resolveStoryScriptMergeMode(mode);
    const override = Number(durationTargetSeconds);
    const hasOverride = Number.isFinite(override) && override > 0;
    const target = hasOverride ? override : storyScriptSegmentSecondsValue(segmentSeconds);
    const manual = normalizeStoryScriptMergeGroups(manualGroups, rows.length);
    const manualStart = new Map<number, number[]>();
    manual.forEach((span) => manualStart.set(span[0], span));

    const groups: StoryScriptRowGroup[] = [];
    let current: StoryScriptRow[] = [];
    let acc = 0;
    const flush = () => {
        if (!current.length) return;
        groups.push({ rows: current });
        current = [];
        acc = 0;
    };
    const size = storyScriptMergeGroupSize(resolved);
    const byDuration = hasOverride || (resolved === "duration" && target > 0);

    for (let index = 0; index < rows.length; index += 1) {
        const span = manualStart.get(index);
        if (span) {
            flush();
            groups.push({ rows: span.filter((slot) => slot < rows.length).map((slot) => rows[slot]) });
            index = span[span.length - 1];
            continue;
        }
        current.push(rows[index]);
        acc += Math.max(1, Math.round(Number(rows[index].duration) || 0));
        if (byDuration ? acc >= target : current.length >= size) flush();
    }
    flush();
    return groups;
}

/**
 * 「按每 N 秒合一个视频」的切段：按每镜 `duration` 累加，凑够 `seconds` 就切一段。
 * 复用 `groupStoryScriptRows` 的 `duration` 累加逻辑与手动合并组优先级，目标秒数直接传数值
 * （不受「每镜时长」5/10/15 枚举限制，默认 45 秒、可手填 5~600）。
 */
export function groupStoryScriptRowsBySeconds(rows: StoryScriptRow[], seconds?: unknown, manualGroups?: unknown): StoryScriptRowGroup[] {
    return groupStoryScriptRows(rows, "duration", undefined, manualGroups, normalizeScriptClipSeconds(seconds));
}

/** 一段里的总时长（秒）：各镜 duration 之和，至少 1 秒。 */
export function storyScriptGroupDuration(group: StoryScriptRowGroup): number {
    return Math.max(1, Math.round(group.rows.reduce((sum, row) => sum + Math.max(1, Math.round(Number(row.duration) || 0)), 0)));
}

/**
 * 把多个镜头合并成一个视频节点的提示词：逐镜列出**视频段**（视频运动提示词 / 镜头运动 …）。
 *
 * 这个函数与「单镜」走的是同一条来源（`buildShotPrompts().videoPrompt`），差别只在排版：
 * 多镜时按「第N镜」分块列出，且**镜与镜之间不做去重**——不同镜头合法地复用同一句动作描述时，
 * 去重会丢掉先后顺序。只剩一个镜有内容时等价于 `buildVideoNodePrompt`（不加抬头，也不挂镜号）。
 *
 * 2026-11-24 第 02 条：带「人物站位描述」（`blocking`）的合并段，站位**回到各自镜头里**——
 * 不再抽成顶上一组（整段去重后依旧拥挤），每镜块尾接 `人物站位，` + 该镜自己的站位原文
 * （原样、不合并），镜与镜之间用 `-------------` 分隔（用户给的版式）；没有站位的镜不接。
 * 整段一个站位都没写 → 排版与老版逐字节一致。
 *
 * ⚠️ 这里**不再收 `imagePrompt`**（2026-10-19 用户要求：铺链路出的视频节点里不要塞分镜表中的
 * 「分镜提示词」）。分镜提示词已经在本镜的文本节点 / 图片节点上，关键帧就是按它生成的；视频节点
 * 再抄一遍，只会让长段画面描述把运镜指令淹掉，模型反而抓不到「怎么动」。
 */
export function buildMergedVideoNodePrompt(shots: Array<{ shotNo?: number; videoPrompt?: unknown; blocking?: unknown }>): string {
    const kept = shots
        .map((shot, index) => ({ no: shot.shotNo || index + 1, body: buildVideoNodePrompt(shot.videoPrompt), blocking: storyScriptCellText(shot.blocking) }))
        .filter((item) => Boolean(item.body));
    if (!kept.length) return "";
    if (kept.length === 1) return kept[0].body;
    // 每镜的抬头也走同一种排版：`- **第N镜**`（用户 2026-10-27：`第一镜` 这类行也要带 `- **`）。
    const blocks = kept.map((item) => (item.blocking ? `- **第${item.no}镜**\n${item.body}\n人物站位，\n${item.blocking}` : `- **第${item.no}镜**\n${item.body}`));
    const merged = [`多镜头连续片段（共 ${kept.length} 镜）：`, ...blocks].join(kept.some((item) => item.blocking) ? "\n\n-------------\n\n" : "\n\n");
    // 第四套每镜的提示词末尾都带一块尾巴（【禁止项】/【强制声明】四行）：4 镜合并会重复 4 遍。
    // 它是**整段**的总要求，所以只留一条、放到最末（没有这句时原样返回，其它套不受影响）。
    const collapsed = collapseDirectorSoundNotes(merged);
    // 同一场戏各镜的风格提示词通常一模一样：逐镜重复 N 遍只会把提示词撑长、稀释画面描述。同文只留一条。
    return dedupeStoryScriptStyleLines(collapsed);
}

/**
 * 脚本生成器勾选「转格式04提示词」时：铺链路**直接**按方案04排版拼视频提示词（不调模型转换）。
 *
 * 版式与右键「转为方案04格式」目标一致：
 * `多镜头连续片段（共 N 镜）` → 各镜 `- **第K镜**` + **八段字段正文** → `---` → `人物站位，`；
 * 镜间用 `-------------` 分隔。单镜也走同一套（共 1 镜）。
 *
 * 镜内八段优先用 `row` 确定性组装（与 `normalizeStoryScriptDirectorRows` 路径②同口径）；
 * 若 `videoPrompt` / `video_motion_prompt` 已是八段块则只做标签归一，不再重拼。
 */
/**
 * 是否为方案04「- **人物站位与构图：**…」描述行（含无 markdown 粗体的变体）。
 * 铺链路「移除人物站位与构图」开关用它过滤，避免该行进视频提示词。
 */
export function isDirectorBlockingCompositionLine(line: string): boolean {
    const trimmed = String(line || "").trim();
    if (!trimmed) return false;
    return /^(?:[-*•]\s*)?(?:\*\*)?人物站位与构图(?:\*\*)?\s*[：:]/.test(trimmed);
}

/** 从提示词正文去掉所有「人物站位与构图」标签行。 */
export function stripDirectorBlockingCompositionLines(text: string): string {
    const value = String(text || "");
    if (!value.trim()) return value;
    return value
        .split("\n")
        .filter((line) => !isDirectorBlockingCompositionLine(line))
        .join("\n")
        .replace(/\n{3,}/g, "\n\n")
        .replace(/^\n+|\n+$/g, "");
}

export function buildScheme04PipelineVideoPrompt(
    shots: Array<{
        shotNo?: number;
        videoPrompt?: unknown;
        blocking?: unknown;
        row?: StoryScriptRow;
        startSeconds?: number;
        durationSeconds?: number;
        /** 本镜连上的造型资产标题；组装完再跑一遍裸名 → `角色（造型）`。 */
        variantTitles?: Iterable<unknown>;
    }>,
    options?: { omitBlockingComposition?: boolean },
): string {
    const omitBlockingComposition = Boolean(options?.omitBlockingComposition);
    const kept = shots
        .map((shot, index) => {
            const assembled = shot.row
                ? assembleScheme04ShotBodyFromRow(shot.row, {
                      startSeconds: shot.startSeconds,
                      durationSeconds: shot.durationSeconds,
                      videoPromptHint: shot.videoPrompt,
                      omitBlockingComposition,
                  })
                : buildVideoNodePrompt(shot.videoPrompt);
            const rawBody = withScriptVariantNamesInVideoPrompt(assembled, shot.variantTitles || []);
            const body = omitBlockingComposition ? stripDirectorBlockingCompositionLines(rawBody) : rawBody;
            return {
                no: shot.shotNo || index + 1,
                body,
                blocking: storyScriptCellText(shot.blocking),
            };
        })
        .filter((item) => Boolean(item.body));
    if (!kept.length) return "";

    const blocks = kept.map((item) => {
        const head = `- **第${item.no}镜**\n${item.body}`.replace(/\n+$/, "");
        if (!item.blocking) return head;
        return `${head}\n\n---\n人物站位，\n${item.blocking}`;
    });
    const merged = [`多镜头连续片段（共 ${kept.length} 镜）：`, ...blocks].join("\n\n-------------\n\n");
    const cleaned = dedupeStoryScriptStyleLines(collapseDirectorSoundNotes(merged));
    return omitBlockingComposition ? stripDirectorBlockingCompositionLines(cleaned) : cleaned;
}

/**
 * 多镜合并时把尾巴块（【禁止项】/【强制声明】四行）收敛成一块（放最末）。
 * 一句都没有时**原样返回**，所以第一/二/三套的合并结果一个字节都不变。
 */
function collapseDirectorSoundNotes(text: string): string {
    const value = String(text || "");
    if (!value.split("\n").some((line) => isStoryScriptDirectorSoundNoteLine(line))) return value;
    const lines = value.split("\n").filter((line) => !isStoryScriptDirectorSoundNoteLine(line));
    return withDirectorSoundNote(lines.join("\n").replace(/\n{3,}/g, "\n\n"));
}

/** 合并后的视频提示词里，重复的「视觉风格」行（含 `- **视觉风格：**`）只保留第一次出现的那条。 */
function dedupeStoryScriptStyleLines(text: string): string {
    const seen = new Set<string>();
    return text
        .split("\n")
        .filter((line) => {
            const trimmed = line.trim();
            if (!isStoryScriptStyleLine(trimmed)) return true;
            if (seen.has(trimmed)) return false;
            seen.add(trimmed);
            return true;
        })
        .join("\n");
}

/** 资产编号前缀：`P-01` / `S-01` / `D-01`（与模版解析共用同一套写法）。 */
const STORY_SCRIPT_ASSET_CODE_PREFIX = /^[A-Za-z]{1,3}\s*[-_－]?\s*\d{1,4}\s*[:：.、]?\s*/;

/**
 * 资产名归一化：去 `P-01` 编号、去括号注释、去空白与标点。
 *
 * 用户原话：「可以进行相近识别，资产命名类似的就可以，不用把资产名锁太死」。
 * 模版里写 `S-01 奶茶店门外人行道（阴天午后，主光上方偏左…）`，画布素材标题可能只叫
 * 「奶茶店门口」——归一化之后再算相似度，才不会因为多了编号 / 注释 / 几个字就掉链。
 */
function normalizeScriptAssetMatchText(value: string): string {
    return String(value || "")
        .replace(STORY_SCRIPT_ASSET_CODE_PREFIX, "")
        .replace(/[（(][^）)]*[）)]/g, "")
        // 🔴 书名号也剥（2026-11-23 用户报障）：模型写道具爱带 `《五年高考三年模拟》`，
        // 资产条 / 资产图标题却是裸名 `五年高考三年模拟` —— 书名号不剥就被判成两个资产，
        // 同一件日历道具出两条锁定、两张参考图。与「」『』【】同层处理。
        .replace(/[\s_\-－·、,，。.：:；;/\\|"'“”‘’「」『』【】《》〈〉\[\]（）()]/g, "")
        .toLowerCase();
}

/**
 * **造型变体签名**分隔符：`叶辰@校服`（全角 `＠` 也认）。
 *
 * 2026-11-22 起新增第二种写法：**`角色名（造型）`**（用户要求「小满@园服 改成 小满（园服）」，
 * 不同服饰改为括号结尾）。两种写法拆出来的结果完全一致，`@` 写法继续兼容历史项目。
 *
 * ⚠️ `@` 之外不要随意扩分隔符 —— `-` / `｜` / `·` 在普通资产名里本来就会出现
 * （`奶茶店-门口`、`苏晚｜阿杰`），扩过去等于把正常名字劈成两半。括号写法也**只认结尾
 * 的括号**（闭合或缺右括号都认，护栏见 `splitScriptTrailingParenVariant`）：普通括号注释
 * （`叶辰（20岁，短发）`、`S-01 奶茶店门外人行道（阴天午后，主光上方偏左…）`）不是造型。
 */
const SCRIPT_ASSET_VARIANT_SEPARATOR = /[@＠]/;

/** 一个资产名拆出来的「本体 + 造型签名」。 */
export type ScriptAssetVariantName = {
    /** 角色 / 资产本体（`叶辰@校服` → `叶辰`；没写造型 → 原名）。 */
    base: string;
    /** 造型签名（`叶辰@校服` → `校服`；没写 → 空串）。 */
    variant: string;
    /** 原文里到底有没有真的写 `@造型` / `（造型）`。 */
    explicit: boolean;
    /** 造型签名是不是来自**结尾括号**写法（`叶辰（校服）`）。括号是双义的（造型 / 普通注释），闸门对它更宽容。 */
    viaParen: boolean;
};

/** 括号造型词的长度上限：造型词只用两三个字（`园服` / `校服` / `外出`），超过就是普通括号注释。 */
const SCRIPT_ASSET_VARIANT_PAREN_MAX = 4;
/** 括号里出现这些就不是造型词：描述性注释（`20岁` / `20岁，短发` / `阴天午后，主光…`）。 */
const SCRIPT_ASSET_VARIANT_PAREN_NOISE = /[0-9０-９、，,。：:；;！!？?\s]/;
/** 结尾括号（**闭合**）：`妈妈（外出）` / `妈妈(外出)`，只取**最后一对**且里面不再嵌套。 */
const SCRIPT_ASSET_TRAILING_PAREN = /[（(]([^（()）]*)[）)]$/;
/**
 * 结尾括号（**缺右括号**容错）：`叶辰（校服`。
 *
 * 用户 2026-11-23：`叶辰（校服）` 和 `叶辰（校服` 被判成两个资产——手滑少打半个括号太常见
 * （输入法全角/半角切换、复制粘贴截断都会丢右括号），不能因为缺半个括号就拆成另一个身份。
 * 护栏与闭合版**完全一致**（≤4 字、无数字标点空白），长注释 / 描述性内容照旧不算造型。
 */
const SCRIPT_ASSET_TRAILING_PAREN_UNCLOSED = /[（(]([^（()）]*)$/;

/**
 * 「角色名（造型）」拆分（仅在没有 `@` 时走到这里）。护栏（用户 2026-11-22 第 01 条「检查是否会有问题」）：
 *  - 括号里超过 4 个字 → 当普通注释（模板场景名 `奶茶店门外人行道（阴天午后，主光上方偏左）` 不能被拆坏）；
 *  - 括号里有数字 / 标点 / 空白 → 当注释（`叶辰（20岁，短发）` 不是换装）；
 *  - 括号前没名字 / 括号里是空 → 当裸名；
 *  - 缺右括号（`叶辰（校服`）→ 按同一条护栏判造型，与闭合写法 `叶辰（校服）` 同一身份
 *    （用户 2026-11-23「这明明是一个资产」；半角右括号 `叶辰（家居服)` 之前就能对上，这次补齐缺括号）。
 */
function splitScriptTrailingParenVariant(text: string): { base: string; variant: string } | null {
    // 优先按「闭合括号」拆（只取最后一对）；没有闭合对再按「缺右括号」兜底。
    const match = text.match(SCRIPT_ASSET_TRAILING_PAREN) ?? text.match(SCRIPT_ASSET_TRAILING_PAREN_UNCLOSED);
    if (!match || match.index === undefined) return null;
    const variant = match[1].trim();
    const base = text.slice(0, match.index).trim();
    if (!base || !variant) return null;
    if (Array.from(variant).length > SCRIPT_ASSET_VARIANT_PAREN_MAX) return null;
    if (SCRIPT_ASSET_VARIANT_PAREN_NOISE.test(variant)) return null;
    return { base, variant };
}

/**
 * 把资产名拆成「本体 + 造型签名」：`叶辰@校服` → `{ base: "叶辰", variant: "校服" }`。
 *
 * 为什么需要：同一个角色在不同场合穿不同衣服（家里的便服 / 学校校服 / 正式场合西服），名字都叫
 * `叶辰`。资产池是**按名字**共享的（`scriptNameLocks` 精确键 + `storyScriptAssetNameSimilarity`
 * 模糊键），不区分的话第二集学校戏会直接复用第一集家里那套衣服 —— 用户原话「后面就都是同一套衣服」。
 * 约定写法 2026-11-22 起为 `角色名（造型）`，旧写法 `角色名@造型` 继续兼容；两者拆法一致。
 *
 * 容错：
 *  - `@` 前面没名字（`@图片1` 这类误写）→ 去掉 `@` 整个当裸名，不让一个孤零零的 `@` 拆坏名字；
 *  - `@` 后面是空（`叶辰@`）→ 当裸名；
 *  - 结尾括号里是长注释 / 带数字标点（`叶辰（20岁，短发）`）→ 当裸名（括号注释语义，历史行为不变）；
 *  - **缺右括号**（`叶辰（校服`）→ 按同一条护栏判造型，与 `叶辰（校服）` 同一身份（用户 2026-11-23）。
 */
export function splitScriptAssetVariant(value: unknown): ScriptAssetVariantName {
    const text = storyScriptCellText(value);
    if (!text) return { base: "", variant: "", explicit: false, viaParen: false };
    const at = text.search(SCRIPT_ASSET_VARIANT_SEPARATOR);
    if (at < 0) {
        const paren = splitScriptTrailingParenVariant(text);
        if (paren) return { base: paren.base, variant: paren.variant, explicit: true, viaParen: true };
        return { base: text, variant: "", explicit: false, viaParen: false };
    }
    const base = text.slice(0, at).trim();
    const variant = text.slice(at + 1).trim();
    if (!base) return { base: text.replace(/^[@＠]+/, "").trim(), variant: "", explicit: false, viaParen: false };
    if (!variant) return { base, variant: "", explicit: false, viaParen: false };
    return { base, variant, explicit: true, viaParen: false };
}

/**
 * 资产名**写进提示词时的显示写法**：有造型签名就一律写成 `本体（造型）`。
 *
 * 为什么需要（用户 2026-11-22 第 03 条）：分镜表 / 资产池里可能还留着旧写法 `小满@园服`，
 * 而铺链路时左侧 chip 显示的是**图片节点标题**（`小满（园服）`）、右侧却写 `小满@园服`，
 * 两个写法不一致，模型会当成两个人 / 两套衣服。这里统一成 `小满（园服）`：
 *  - `小满@园服`（旧写法）/ `小满(园服)`（半角）→ `小满（园服）`；
 *  - 裸名（`小满`）、长注释括号（`叶辰（20岁，短发）`）→ 原文不动。
 *
 * ⚠️ 只用于**显示**。资产键（`scriptNameLocks` / 匹配）必须继续用原文，否则历史项目全部断链。
 */
export function formatScriptAssetDisplayName(value: unknown): string {
    const text = storyScriptCellText(value);
    if (!text) return "";
    const variant = splitScriptAssetVariant(text);
    if (!variant.explicit || !variant.variant) return text;
    return `${variant.base}（${variant.variant}）`;
}

/**
 * 造型签名闸门：`叶辰@校服` vs `叶辰@便服` 必须判成**两个资产**。
 *
 * 返回 `null` = 这一层没有意见（交给后面的字符相似度）；返回 `0` = 明确不是同一个资产。
 *
 * 三条判定（顺序不能动）：
 *  ① 本体对不上（`叶辰` vs `苏晚`）→ 没意见，走老逻辑（`苏晚` vs `苏小晚` 那种仍然要能命中）；
 *  ② 本体相同、两边都**没写** `@` → 没意见 —— 老行为逐字不变，历史项目一个判据都不变；
 *  ③ 本体相同但造型签名不同 → `0`。**`@` 写法对裸名同样给 `0`**：裸名说不清是哪一套衣服，
 *     宁可多生一张图。**括号写法是双义的**（造型 / 普通注释：`苏晚(主角)` 是角色定位注释、
 *     `小满（园服）` 是换装），所以括号签名对裸名**不下结论**（返回 null 走老相似度）——
 *     老模板 `P-01 苏晚（同镜头 001 造型）` vs 素材 `苏晚(主角)` 必须仍能连上；
 *     只有**两侧都是签名**（如 `小满（园服）` vs `小满（外出）`）才硬分池。
 */
function scriptAssetVariantGate(left: unknown, right: unknown): 0 | null {
    const l = splitScriptAssetVariant(left);
    const r = splitScriptAssetVariant(right);
    const leftBase = normalizeScriptAssetMatchText(l.base);
    const rightBase = normalizeScriptAssetMatchText(r.base);
    if (!leftBase || !rightBase || leftBase !== rightBase) return null;
    if (!l.explicit && !r.explicit) return null;
    if (l.explicit && r.explicit) {
        // 造型词本身允许带括号注释（`叶辰@校服（蓝白短袖）` 与 `叶辰@校服` 是同一套）。
        return normalizeScriptAssetMatchText(l.variant) === normalizeScriptAssetMatchText(r.variant) ? null : 0;
    }
    const explicitSide = l.explicit ? l : r;
    const bareSide = l.explicit ? r : l;
    const variantText = explicitSide.variant.trim();
    if (!variantText) return null;
    // 括号签名（`苏晚(主角)` / `小满（园服）`）对裸名 / 注释名**不下死手**：可能只是普通注释，
    // 历史项目里这类名字靠「去括号归一 → 双向包含 0.9」连着，掐断会破坏老项目资产匹配。
    if (explicitSide.viaParen) return null;
    return storyScriptCellText(bareSide.base).includes(variantText) ? null : 0;
}

/** 字符二元组（中文按字切，英文数字按字切都够用）。 */
function scriptAssetBigrams(text: string): string[] {
    const chars = Array.from(text);
    if (chars.length <= 2) return [text];
    const out: string[] = [];
    for (let index = 0; index < chars.length - 1; index += 1) out.push(chars[index] + chars[index + 1]);
    return out;
}

/**
 * 纯文本相似度（0~1）：完全相同 1、双向包含 0.9、其余取「二元组 Dice」与「字符集合 Jaccard」的较大值。
 *
 * 为什么两个指标都要：`奶茶店门外人行道` vs `奶茶店门口` 靠 Dice 命中（0.55），
 * `苏晚` vs `苏小晚` 靠 Jaccard 命中（0.67）—— 单用任何一个都会漏一类「明显是同一个资产」的名字。
 */
function scriptAssetTextSimilarity(left: string, right: string): number {
    const a = normalizeScriptAssetMatchText(left);
    const b = normalizeScriptAssetMatchText(right);
    if (!a || !b) return 0;
    if (a === b) return 1;
    if (a.includes(b) || b.includes(a)) return 0.9;
    const leftBigrams = scriptAssetBigrams(a);
    const rightBigrams = scriptAssetBigrams(b);
    const rightCount = new Map<string, number>();
    for (const item of rightBigrams) rightCount.set(item, (rightCount.get(item) || 0) + 1);
    let overlap = 0;
    for (const item of leftBigrams) {
        const count = rightCount.get(item) || 0;
        if (count > 0) {
            overlap += 1;
            rightCount.set(item, count - 1);
        }
    }
    const dice = (2 * overlap) / (leftBigrams.length + rightBigrams.length);
    const leftSet = new Set(Array.from(a));
    const rightSet = new Set(Array.from(b));
    let shared = 0;
    for (const char of leftSet) if (rightSet.has(char)) shared += 1;
    const jaccard = shared / (leftSet.size + rightSet.size - shared);
    return Math.max(dice, jaccard);
}

/**
 * 资产名相似度（0~1）：完全相同 1、双向包含 0.9、其余取「二元组 Dice」与「字符集合 Jaccard」的较大值。
 *
 * 🔴 **造型闸门必须排在最前面**（`scriptAssetVariantGate`）：`叶辰@校服` 是包含 `叶辰` 的，
 * 闸门排在「双向包含 = 0.9」后面就会先被判成同一个资产，换装区分当场失效。
 *
 * 闸门放行之后**只拿本体去比**（`@造型` 那一截整段摘掉）：否则造型词会白白贡献相似度，
 * `苏晚@校服` vs `苏晴@校服` 会因为共用 `@校服` 三个字拿到 0.67 直接合并 —— 换了两个人
 * 反而因为穿了同样校服被认成同一个。两边都没写造型时逐字走老逻辑，历史判据一个都不变。
 */
export function storyScriptAssetNameSimilarity(left: string, right: string): number {
    if (scriptAssetVariantGate(left, right) === 0) return 0;
    const l = splitScriptAssetVariant(left);
    const r = splitScriptAssetVariant(right);
    return scriptAssetTextSimilarity(l.explicit ? l.base : String(left ?? ""), r.explicit ? r.base : String(right ?? ""));
}

/**
 * 铺视频链路时把提示词里的**裸角色名**改写成带造型的全名（用户 2026-11-22 第 02 条）。
 *
 * 分镜表里同一角色有多套穿搭（`妈妈（外出）` / `妈妈（居家）`）时，视频运动提示词往往只写
 * 裸名 `妈妈` —— 模型看到「妈妈走过来」 + 一堆参考图，跨镜就会把衣服串了。这里把这一镜
 * **真的连上的**变体资产找出来，提示词里凡提到 `妈妈` 的地方都改成 `妈妈（外出）`：
 * 每一镜的提示词自己指明用哪套服装，配合「@图片N锁定为妈妈（外出）。」双保险。
 *
 * 规则：
 *  - 只改**有造型签名**的资产（`妈妈（外出）` / 旧写法 `妈妈@外出` 都算），裸名 / 长注释不动；
 *  - 同一镜连了同一个人的**两套**衣服（`妈妈（外出）` + `妈妈（居家）`）→ 这个名字**不替**
 *    （说不清该锁哪套，替了反而误导）；
 *  - 名字后面已经跟着一对括号（本造型的全名、或 `妈妈（小声）：` 这种语气注释）→ **不动**，
 *    替进去只会拼出 `妈妈（外出）（小声）` 这种坏文本；
 *  - 最长名优先：`苏晚晴` 先于 `苏晚` 参与匹配，两个名字各替各的、互不撕坏。
 */
export function withScriptVariantNamesInVideoPrompt(prompt: string, assetTitles: Iterable<unknown>): string {
    const body = storyScriptCellText(prompt);
    if (!body) return body;
    const displayByBase = new Map<string, string>();
    for (const title of assetTitles) {
        const text = storyScriptCellText(title);
        if (!text) continue;
        const variant = splitScriptAssetVariant(text);
        if (!variant.explicit || !variant.variant) continue;
        // 只用拆出来的本体做键：避免标题已是 `女主（便服）（便服）` 时把整串当 base 再叠一层。
        const base = scriptNameLockName(variant.base);
        if (!base || /[（(]/.test(base)) continue;
        const full = `${base}（${variant.variant}）`;
        const existing = displayByBase.get(base);
        if (existing === undefined) displayByBase.set(base, full);
        else if (existing !== full) displayByBase.set(base, "");
    }
    // 最长名优先：`苏晚晴` 要先于 `苏晚` 参与匹配，否则长名会被短名撕坏。
    const ordered = [...displayByBase.entries()]
        .filter(([base, full]) => base && full)
        .map(([base]) => base)
        .sort((a, b) => Array.from(b).length - Array.from(a).length);
    if (!ordered.length) return body;
    let out = "";
    let index = 0;
    while (index < body.length) {
        let consumed = 0;
        for (const base of ordered) {
            if (!body.startsWith(base, index)) continue;
            const rest = body.slice(index + base.length);
            const open = rest.charAt(0);
            const full = displayByBase.get(base) || base;
            // 已经是目标全名。
            if (full.startsWith(base) && rest.startsWith(full.slice(base.length))) {
                out += base;
                consumed = base.length;
                break;
            }
            // 名字后面已经跟着一对括号（本造型 / `妈妈（小声）`），或空格后再跟括号
            // → 不叠层；若空格括号正好是本造型，收成规范全角写法。
            if (open === "（" || open === "(") {
                out += base;
                consumed = base.length;
                break;
            }
            const spacedVariant = rest.match(/^\s*[（(]([^（()）]{1,4})[）)]/);
            if (spacedVariant) {
                const normalized = `${base}（${spacedVariant[1]}）`;
                if (normalized === full) {
                    out += full;
                    consumed = base.length + spacedVariant[0].length;
                } else {
                    out += base;
                    consumed = base.length;
                }
                break;
            }
            out += full;
            consumed = base.length;
            break;
        }
        if (!consumed) {
            out += body.charAt(index);
            consumed = 1;
        }
        index += consumed;
    }
    return out;
}

/** 判定「算同一个资产」的相似度门槛。0.5 = 一半字符二元组重合，够宽松又不会把苏晚对上苏晴。 */
export const STORY_SCRIPT_ASSET_MATCH_THRESHOLD = 0.5;

/**
 * 一行分镜该连哪些上游素材图。
 * - 预设没有 `assetKeys`（如 storyboard）→ 不区分角色，全部素材图都连；
 * - 有 `assetKeys` → 用这些列的值与素材标题做**相近匹配**（编号 / 括号注释 / 标点先归一，
 *   再按 `storyScriptAssetNameSimilarity` 算相似度，≥ 0.5 就算同一个资产）；
 * - 这一镜的资产列全是「无」→ 不连（纯环境镜头不该被塞进角色图）；
 * - 有名字但一个都没对上（模型可能改写了角色名）→ 退回全部连，宁可多连也不要漏角色。
 *
 * ⚠️ 铺链路已改用 `matchScriptRowAssetsByRole`（按分类逐镜匹配，不再整类全连）。
 * 这个函数保留给「只关心角色名」的老调用方 / 探针，别再往铺链路里加回来。
 */
export function matchStoryScriptRowAssets(
    preset: StoryScriptPresetId | string | null | undefined,
    row: StoryScriptRow,
    assets: StoryScriptAssetRef[],
): StoryScriptAssetRef[] {
    if (!assets.length) return [];
    const keys = getStoryScriptPreset(preset).assetKeys;
    if (!keys?.length) return assets;
    const names = keys.map((key) => storyScriptCellText(row[key])).filter(Boolean);
    if (!names.length) return [];
    const matched = assets.filter((asset) => {
        const title = normalizeScriptAssetMatchText(asset.title);
        if (!title) return false;
        return names.some((name) => storyScriptAssetNameSimilarity(name, asset.title) >= STORY_SCRIPT_ASSET_MATCH_THRESHOLD);
    });
    return matched.length ? matched : assets;
}

/**
 * **逐镜图片**：镜号 → 画布上图片节点 id 的列表。存在脚本节点的 `metadata.scriptRowAssets`。
 *
 * 与 `metadata.scriptAssetRoles`（脚本节点级：这张素材属于哪一类，供铺链路时按类分派）刻意分开：
 *  - 「资产」是**整表共享**的参考图（角色卡 / 场景 / 道具 / 站位图），铺链路时按分类逐镜匹配
 *    （只连这一镜真的写到的那几个）；
 *  - 「镜头图」是**按镜指定**的成片关键帧 —— 用户在分镜表某一行的「镜头图」列里直接导入 / 链接 /
 *    生成，铺链路时只连到**这一镜**的图片节点（并随该分组合并进视频节点）。
 *
 * 用镜号（而不是数组下标）做键：镜号是表里对用户可见、且能跨会话稳定复现的标识。删行会让镜号
 * 整体前移，所以另配 `shiftStoryScriptRowAssetsAfterDelete` 在删行时把键一起挪。
 */
export type StoryScriptRowAssetMap = Record<string, string[]>;

/** 镜号归一化成 map 的键；非法值返回空串（调用方按「没有关联」处理）。 */
function rowAssetMapKey(shotNo: unknown): string {
    const no = Number(shotNo);
    return Number.isFinite(no) && no > 0 ? String(Math.round(no)) : "";
}

/** 读某一镜关联的图片节点 id（容错：值不是数组、或夹了非字符串项，都就地过滤掉）。 */
export function scriptRowAssetIds(map: unknown, shotNo: unknown): string[] {
    const key = rowAssetMapKey(shotNo);
    if (!key) return [];
    const value = map && typeof map === "object" ? (map as Record<string, unknown>)[key] : undefined;
    if (!Array.isArray(value)) return [];
    return value.filter((item): item is string => typeof item === "string" && Boolean(item));
}

/**
 * 写某一镜关联的图片节点 id，返回**新的 map**（纯函数，便于探针直接校验）。
 * 传空数组等价于删掉这一镜的键 —— 免得 metadata 里堆一堆空数组，也便于「全部取消关联」后归一化。
 */
export function setStoryScriptRowAssetIds(map: unknown, shotNo: unknown, ids: readonly unknown[]): StoryScriptRowAssetMap {
    const next: StoryScriptRowAssetMap = { ...(map && typeof map === "object" ? (map as StoryScriptRowAssetMap) : {}) };
    const key = rowAssetMapKey(shotNo);
    if (!key) return next;
    const cleaned = Array.from(new Set(ids.filter((item): item is string => typeof item === "string" && Boolean(item))));
    if (cleaned.length) next[key] = cleaned;
    else delete next[key];
    return next;
}

/** 统一把 map 收成「键是正整数字符串、值是去重后的非空 id 数组」，顺带丢掉空条目与非法键。 */
export function normalizeStoryScriptRowAssetMap(map: unknown): StoryScriptRowAssetMap {
    const source = map && typeof map === "object" ? (map as Record<string, unknown>) : {};
    const next: StoryScriptRowAssetMap = {};
    for (const [key, value] of Object.entries(source)) {
        if (!rowAssetMapKey(key) || !Array.isArray(value)) continue;
        const cleaned = Array.from(new Set(value.filter((item): item is string => typeof item === "string" && Boolean(item))));
        if (cleaned.length) next[String(Math.round(Number(key)))] = cleaned;
    }
    return next;
}

/**
 * 删掉第 `deletedShotNo` 镜（表里会被重排镜号）之后，把关联整体前移一位，
 * 否则「第 5 镜」的图会留在键 5 上、而键 5 现在已经变成了原来的第 6 镜。
 */
export function shiftStoryScriptRowAssetsAfterDelete(map: unknown, deletedShotNo: unknown): StoryScriptRowAssetMap {
    const normalized = normalizeStoryScriptRowAssetMap(map);
    const deleted = Number(deletedShotNo);
    if (!Number.isFinite(deleted) || deleted <= 0) return normalized;
    const next: StoryScriptRowAssetMap = {};
    for (const [key, ids] of Object.entries(normalized)) {
        const no = Number(key);
        if (no === deleted) continue;
        next[String(no > deleted ? no - 1 : no)] = ids;
    }
    return next;
}

/**
 * **逐镜声音**：镜号 → 画布上音频节点 id 的列表。存在脚本节点的 `metadata.scriptRowAudios`。
 *
 * 与「整表音频资产」(`scriptAssetRoles` 里分类为 `audio` 的那些) 互补：
 *  - 整表音频：每段视频都连同一条音轨（BGM / 全局旁白）；
 *  - 逐镜声音：只连**这一镜**所在的视频节点（这一镜的台词配音 / 音效），分段合并时同段各镜的声音都会连上。
 *
 * 结构与 `StoryScriptRowAssetMap` 完全一致（键 = 镜号、值 = 有序去重的节点 id），所以直接复用它的
 * 归一化 / 删行位移 / 调序 remap 实现；下面四个薄封装只是给「声音」一个说得出意图的入口名。
 */
export type StoryScriptRowAudioMap = StoryScriptRowAssetMap;

/** 读某一镜关联的音频节点 id（与 `scriptRowAssetIds` 同口径，容错过滤非法项）。 */
export function scriptRowAudioIds(map: unknown, shotNo: unknown): string[] {
    return scriptRowAssetIds(map, shotNo);
}

/** 写某一镜关联的音频节点 id（纯函数；传空数组 = 删掉这一镜的键）。 */
export function setStoryScriptRowAudioIds(map: unknown, shotNo: unknown, ids: readonly unknown[]): StoryScriptRowAudioMap {
    return setStoryScriptRowAssetIds(map, shotNo, ids);
}

/** 删掉第 N 镜后把声音关联整体前移一位（否则「第 5 镜的配音」会留在旧的第 5 镜上）。 */
export function shiftStoryScriptRowAudiosAfterDelete(map: unknown, deletedShotNo: unknown): StoryScriptRowAudioMap {
    return shiftStoryScriptRowAssetsAfterDelete(map, deletedShotNo);
}

/** 调序后按旧镜号 → 新镜号的映射重排声音关联。 */
export function remapStoryScriptRowAudios(map: unknown, mapping: Map<number, number>): StoryScriptRowAudioMap {
    return remapStoryScriptRowAssets(map, mapping);
}

/**
 * **按镜按资产挂图**：`"镜号:资产列key"`（如 `"3:scene"`）→ 画布上图片节点 id 的列表。
 * 存在脚本节点的 `metadata.scriptCellAssets`。
 *
 * 与另外两张表的分工（三者互不覆盖，各管一段）：
 *  - `metadata.scriptAssetRoles`：**整表共享**的素材（角色卡 / 场景 / 道具 / 站位图 / 音频），铺链路时按分类逐镜分派；
 *  - `metadata.scriptRowAssets`：**这一镜**的成片关键帧（「镜头图」列），不区分资产；
 *  - `metadata.scriptCellAssets`：**这一镜 + 这一个资产列**的图 —— 用户在「第 3 镜的场景格」里加的图，
 *    就只连到第 3 镜的图片 / 视频节点，并且**顶掉**资产条对「第 3 镜的场景」的分派（精准优先）。
 *
 * 键里带列名（而不是只带镜号），所以「同一镜的角色图和场景图」能各归各位；镜号同理用可见、可复现的数字。
 * 删行会把镜号整体前移，配 `shiftStoryScriptCellAssetsAfterDelete` 把键一起挪。
 */
export type StoryScriptCellAssetMap = Record<string, string[]>;

/**
 * `"镜号:列key"` 解回两部分；键非法（镜号不合法 / 列不是资产列）返回 `null`。
 *
 * ⚠️ `extras` **必须由调用方一路传下来**：自建资产列（`extra_1`…）只有在「这张表确实声明了这一列」
 * 时才算合法列。少传一处，这一列的图位就会被当成野键丢掉 —— 表现为「格子里的图看着在、铺链路却拿不到」。
 */
export function parseScriptCellAssetKey(
    key: unknown,
    extras?: readonly StoryScriptExtraColumn[] | null,
): { shotNo: number; columnKey: string } | null {
    if (typeof key !== "string") return null;
    const index = key.indexOf(":");
    if (index <= 0) return null;
    const no = Number(key.slice(0, index));
    const columnKey = key.slice(index + 1);
    if (!Number.isFinite(no) || no <= 0 || !isScriptAssetColumn(columnKey, extras)) return null;
    return { shotNo: Math.round(no), columnKey };
}

/** 归一化成 map 的键；非法值返回空串（调用方按「没有关联」处理）。 */
function cellAssetMapKey(shotNo: unknown, columnKey: unknown, extras?: readonly StoryScriptExtraColumn[] | null): string {
    const no = Number(shotNo);
    if (!Number.isFinite(no) || no <= 0) return "";
    if (!isScriptAssetColumn(columnKey, extras)) return "";
    return `${Math.round(no)}:${String(columnKey)}`;
}

/** 读某镜某资产列绑定的图片节点 id（容错：值不是数组、或夹了非字符串项，都就地过滤掉）。 */
export function scriptCellAssetIds(
    map: unknown,
    shotNo: unknown,
    columnKey: unknown,
    extras?: readonly StoryScriptExtraColumn[] | null,
): string[] {
    const key = cellAssetMapKey(shotNo, columnKey, extras);
    if (!key) return [];
    const value = map && typeof map === "object" ? (map as Record<string, unknown>)[key] : undefined;
    if (!Array.isArray(value)) return [];
    return value.filter((item): item is string => typeof item === "string" && Boolean(item));
}

/**
 * **资产身份键**：`妈妈@外出`（旧写法）与 `妈妈（外出）`（新写法）归一成同一个身份；
 * 裸名 `妈妈` 是**另一个**身份（说不清是哪套衣服，不与任何带造型的名字互通 —— 与
 * `scriptAssetVariantGate` 的口径一致）。长注释括号（`叶辰（20岁，短发）`）不算造型，
 * 身份就是剥掉括号后的本体。供跨格找「同一资产」用（挂图联动 / 探针）。
 *
 * 缺右括号同样归一：`叶辰（校服` ≡ `叶辰（校服）`（护栏与闭合版一致，见
 * `splitScriptTrailingParenVariant`）；半角右括号 `叶辰（家居服)` 本来就归一。
 */
export function scriptAssetIdentityKey(value: unknown): string {
    const text = scriptNameLockName(value);
    if (!text) return "";
    const variant = splitScriptAssetVariant(text);
    if (variant.explicit && variant.variant) {
        return `${normalizeScriptAssetMatchText(variant.base)}|${normalizeScriptAssetMatchText(variant.variant)}`;
    }
    return normalizeScriptAssetMatchText(variant.base || text);
}

/**
 * 铺链路连线去重：按资产身份键只保留**最先连进来的那一个画布节点**。
 *
 * 画布上重复导入 / 重复生成的两张同名图（如两个「汪姐」），自动链接若都连进视频节点，
 * 会让 `subject_definitions` 出现重复人名、第二个同名锁到错图（用户 2026-12-31 报障）。
 * `identityOf` 返回空串的条目（如音频）不参与去重、原样保留；不同造型的身份键不同，照常各留一张。
 */
export function dedupeScriptAssetIdsByIdentity(orderedIds: ReadonlyArray<string>, identityOf: (id: string) => string): string[] {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const id of orderedIds) {
        const key = identityOf(id);
        if (key) {
            if (seen.has(key)) continue;
            seen.add(key);
        }
        out.push(id);
    }
    return out;
}

/** 分镜表里「角色音色描述」这一列的 key（两个预设共用；不是资产列）。 */
export const STORY_SCRIPT_VOICE_COLUMN_KEY = "character_voice";

/** 音色格解析出来的一条：`name` 为空 = 这一格只写了一段描述、没写是谁的声音。 */
export type StoryScriptVoiceEntry = { name: string; text: string };

/**
 * 音色格里的「名字标签」：行首 / 换行 / `｜` / `；` / `，` 之后的 `名字：`。
 *
 * 为什么要求**前面有分隔**才认名字：音色描述本身常带冒号（`音色：低沉`），
 * 只要行内出现「X：」就当名字会把描述切成碎片。
 */
const STORY_SCRIPT_VOICE_LABEL = /(?:^|[\n；;，,｜|])[ \t]*([^\s：:；;，,｜|\n]{1,24})[ \t]*[：:][ \t]*/g;

const STORY_SCRIPT_VOICE_EMPTY = /^(无|没有|none|null|n\/a)[。.！!]?$/i;

/**
 * 把「角色音色描述」一格拆成 `名字 → 音色描述`（用户 2026-11-23 第 04 条）。
 *
 * 认这些写法（模型怎么排都行，分隔符混用也认）：
 *  - `张园长：性别女，年龄四十上下，音色温和，语调平稳，语速偏慢｜宁宁：性别女，年龄五六岁，音色清亮，语调上扬，语速快`
 *  - `张园长：性别女，年龄四十上下，音色温和，语调平稳，语速偏慢\n宁宁：…`
 *  - `性别女，年龄四十上下，音色温和，语调平稳，语速偏慢`（本镜只有一个人时可省名字 → `name` 为空，由调用方落到角色1）
 *  - `无` → 空数组
 */
export function parseStoryScriptVoiceCell(value: unknown): StoryScriptVoiceEntry[] {
    if (typeof value !== "string" || !value.trim()) return [];
    const text = value.replace(/\r\n?/g, "\n").trim();
    if (STORY_SCRIPT_VOICE_EMPTY.test(text)) return [];
    const hits = Array.from(text.matchAll(STORY_SCRIPT_VOICE_LABEL));
    if (!hits.length) {
        const plain = text.replace(/\n+/g, "；").replace(/[。.；;]+$/, "").trim();
        return plain ? [{ name: "", text: plain }] : [];
    }
    const entries: StoryScriptVoiceEntry[] = [];
    for (let index = 0; index < hits.length; index += 1) {
        const hit = hits[index];
        const start = (hit.index ?? 0) + hit[0].length;
        const end = index + 1 < hits.length ? (hits[index + 1].index ?? text.length) : text.length;
        const body = text
            .slice(start, end)
            .replace(/^[\s；;，,｜|]+/, "")
            .replace(/[\s；;，,。.｜|]+$/, "")
            .replace(/\n+/g, "；")
            .trim();
        if (!body || STORY_SCRIPT_VOICE_EMPTY.test(body)) continue;
        entries.push({ name: hit[1].trim(), text: body });
    }
    return entries;
}

/**
 * 造一个「角色名 → 音色描述」的查表函数，铺视频链路拼「【资产锁定】」时用。
 *
 * 三条口径：
 *  1. **按资产身份键查**（`scriptAssetIdentityKey`）：`张园长` / `张园长人物` 两种写法都能查到；
 *     查不到再退到**本体名**（`叶辰（校服）` 的锁行也能吃到 `叶辰：…` 那条音色 —— 换了衣服声音不变）。
 *  2. 一格多角色 → 必须写名字；只写一段、没写名字时，落到**这一镜角色列的第一个名字**（角色1 = 主角）。
 *  3. 同一个身份在多镜里给了不同描述 → **以先出现的为准**（合并分段时按成员顺序扫）。
 *
 * 表里没有这一列 / 一个名字都查不到 → 返回空串，调用方据此不追加任何文字（老表逐字不变）。
 */
export function createStoryScriptVoiceLookup(
    rows: readonly StoryScriptRow[] | null | undefined,
    preset?: StoryScriptPresetId | string | null,
    extras?: readonly StoryScriptExtraColumn[] | null,
): (name: unknown) => string {
    const byIdentity = new Map<string, string>();
    const register = (name: string, text: string) => {
        const identity = scriptAssetIdentityKey(name);
        if (identity && !byIdentity.has(identity)) byIdentity.set(identity, text);
        const base = scriptAssetIdentityKey(splitScriptAssetVariant(name).base);
        if (base && !byIdentity.has(base)) byIdentity.set(base, text);
    };
    const characterColumns = getStoryScriptAssetColumns(preset, extras).filter((column) => scriptAssetColumnRole(column.key, extras) === "character");
    for (const row of rows || []) {
        const entries = parseStoryScriptVoiceCell(row?.[STORY_SCRIPT_VOICE_COLUMN_KEY]);
        if (!entries.length) continue;
        // 没写名字的那条落到「这一镜角色列里的第一个名字」。
        let fallbackName = "";
        for (const column of characterColumns) {
            const cell = row?.[column.key];
            if (typeof cell !== "string") continue;
            const parts = isMultiNameAssetColumn(column.key, extras) ? splitScriptAssetNames(cell) : [cell];
            for (const part of parts) {
                const name = scriptNameLockName(part);
                if (name) {
                    fallbackName = name;
                    break;
                }
            }
            if (fallbackName) break;
        }
        for (const entry of entries) {
            const name = entry.name || fallbackName;
            if (name) register(name, entry.text);
        }
    }
    return (name: unknown) => {
        const text = typeof name === "string" ? name.trim() : "";
        if (!text || !byIdentity.size) return "";
        return byIdentity.get(scriptAssetIdentityKey(text)) || byIdentity.get(scriptAssetIdentityKey(splitScriptAssetVariant(text).base)) || "";
    };
}

/**
 * **手动挂图进某一格时，同名资产的其它镜格子一起追加**（用户 2026-11-23：
 * 「我挂了一个镜头，应该其他相关挂载了该资产的格子应该添加进去」）。
 *
 * 背景：格子显示图 = `这一格挂的图 ∪ 名字锁落下来的图`，而名字锁只对**自己没挂图的格子**兜底
 * （`scriptShotPreciseAssetRefs` / 表格渲染都是「格子图优先」）。逐镜生成 / 之前挂过图的格子
 * 都各自存着 `scriptCellAssets`，于是往一格挂一张资产图，其它镜纹丝不动 —— 用户要的联动没发生。
 *
 * 口径：
 *  - 只**追加** `ids`（调用方传「这次新增的那几张」），不动各格已有的图；本格（`shotNo`）不碰 ——
 *    调用方自己用 `setStoryScriptCellAssetIds` 写（替换语义）；
 *  - 「同一资产」按 `scriptAssetIdentityKey` 判：`妈妈@外出` ≡ `妈妈（外出）`；`妈妈（外出）` 与
 *    `妈妈（居家）`、裸名 `妈妈` 互不相同 —— 别把 A 造型的图串进 B 造型的格子；
 *  - 一格多值（`苏晚、阿杰`）沿用名字锁的「广播」语义：共享**任意**一个名字身份的格子都追加
 *    （与 `addScriptNameLockForCell` 不传 `name` 时的行为一致）；
 *  - 目标格子的名字为空 / 只有不相关的资产 → 不动。
 */
export function appendScriptCellAssetToSameNameRows(
    map: unknown,
    rows: readonly StoryScriptRow[] | null | undefined,
    shotNo: unknown,
    columnKey: unknown,
    ids: readonly unknown[],
    extras?: readonly StoryScriptExtraColumn[] | null,
): StoryScriptCellAssetMap {
    const passthrough = (): StoryScriptCellAssetMap => ({ ...(map && typeof map === "object" ? (map as StoryScriptCellAssetMap) : {}) });
    const sourceNo = Math.round(Number(shotNo));
    const cleaned = Array.from(new Set(ids.filter((item): item is string => typeof item === "string" && Boolean(item))));
    if (!rows?.length || !Number.isFinite(sourceNo) || sourceNo <= 0 || !cleaned.length || !isScriptAssetColumn(columnKey, extras)) return passthrough();
    const byShot = new Map<number, StoryScriptRow>();
    rows.forEach((row, index) => {
        const no = Math.round(Number(row.shot_no)) || index + 1;
        if (!byShot.has(no)) byShot.set(no, row);
    });
    const sourceRow = byShot.get(sourceNo);
    if (!sourceRow) return passthrough();
    const identityOf = (row: StoryScriptRow): string[] => {
        const cellKey = String(columnKey);
        const names = isMultiNameAssetColumn(cellKey, extras) ? splitScriptAssetNames(row[cellKey]) : [row[cellKey]];
        const keys: string[] = [];
        for (const name of names) {
            const key = scriptAssetIdentityKey(name);
            if (key && !keys.includes(key)) keys.push(key);
        }
        return keys;
    };
    const sourceIds = identityOf(sourceRow);
    if (!sourceIds.length) return passthrough();
    const next = passthrough();
    for (const [no, row] of byShot) {
        if (no === sourceNo) continue;
        if (!identityOf(row).some((key) => sourceIds.includes(key))) continue;
        const merged = Array.from(new Set([...scriptCellAssetIds(next, no, columnKey, extras), ...cleaned]));
        if (merged.length) next[`${no}:${String(columnKey)}`] = merged;
    }
    return next;
}

/**
 * 写某镜某资产列绑定的图片节点 id，返回**新的 map**（纯函数，便于探针直接校验）。
 * 传空数组等价于删掉这个键——免得 metadata 里堆一堆空数组。
 */
export function setStoryScriptCellAssetIds(
    map: unknown,
    shotNo: unknown,
    columnKey: unknown,
    ids: readonly unknown[],
    extras?: readonly StoryScriptExtraColumn[] | null,
): StoryScriptCellAssetMap {
    const next: StoryScriptCellAssetMap = { ...(map && typeof map === "object" ? (map as StoryScriptCellAssetMap) : {}) };
    const key = cellAssetMapKey(shotNo, columnKey, extras);
    if (!key) return next;
    const cleaned = Array.from(new Set(ids.filter((item): item is string => typeof item === "string" && Boolean(item))));
    if (cleaned.length) next[key] = cleaned;
    else delete next[key];
    return next;
}

/** 统一把 map 收成「键是 `镜号:资产列`、值是去重后的非空 id 数组」，顺带丢掉空条目与非法键。 */
export function normalizeStoryScriptCellAssetMap(
    map: unknown,
    extras?: readonly StoryScriptExtraColumn[] | null,
): StoryScriptCellAssetMap {
    const source = map && typeof map === "object" ? (map as Record<string, unknown>) : {};
    const next: StoryScriptCellAssetMap = {};
    for (const [key, value] of Object.entries(source)) {
        const parsed = parseScriptCellAssetKey(key, extras);
        if (!parsed || !Array.isArray(value)) continue;
        const cleaned = Array.from(new Set(value.filter((item): item is string => typeof item === "string" && Boolean(item))));
        if (cleaned.length) next[`${parsed.shotNo}:${parsed.columnKey}`] = cleaned;
    }
    return next;
}

/**
 * 清掉「格子名字已是空 / 无，却还挂着图」的脏 `scriptCellAssets`。
 *
 * 参考图挂载曾用描述冒充空名格的标题，会留下 `4:character_2 → [女主图]` 这类键；
 * 表上就显示「无 + 缩略图」。格子正文（名字 / 站位描述）空了就不该再认这些图。
 */
export function pruneEmptyNameScriptCellAssets(
    map: unknown,
    rows: readonly StoryScriptRow[] | null | undefined,
    extras?: readonly StoryScriptExtraColumn[] | null,
): StoryScriptCellAssetMap {
    const normalized = normalizeStoryScriptCellAssetMap(map, extras);
    if (!rows?.length) return normalized;
    const byShot = new Map<number, StoryScriptRow>();
    rows.forEach((row, index) => {
        const no = Math.round(Number(row.shot_no)) || index + 1;
        if (!byShot.has(no)) byShot.set(no, row);
    });
    const next: StoryScriptCellAssetMap = {};
    for (const [key, ids] of Object.entries(normalized)) {
        const parsed = parseScriptCellAssetKey(key, extras);
        if (!parsed) continue;
        const row = byShot.get(parsed.shotNo);
        if (!row) {
            next[key] = ids;
            continue;
        }
        if (!isScriptAssetColumn(parsed.columnKey, extras)) {
            next[key] = ids;
            continue;
        }
        // 角色 / 道具 / 场景：看名字；站位等无独立名字列：看格子正文。空 /「无」都算没资产。
        const hasAssetLabel = isMultiNameAssetColumn(parsed.columnKey, extras)
            ? splitScriptAssetNames(row[parsed.columnKey]).length > 0
            : Boolean(scriptNameLockName(row[parsed.columnKey]) || storyScriptCellText(row[parsed.columnKey]));
        if (!hasAssetLabel) continue;
        next[key] = ids;
    }
    return next;
}

/**
 * 单名字格：若该名字已有唯一锁图，把这一格的 `scriptCellAssets` 收成那一张。
 *
 * 解决「同名跨镜挂不同图」：格子图优先于名字锁时，错误兜底写进某一镜的 cell 图会盖住锁，
 * 其它镜仍显示锁图 —— 看起来就像同一个「男主」挂了两张脸。收口后同名只认锁上的那一张。
 * 一格多名不动（本来就该挂多张）。
 */
export function syncSingletonNameCellAssetsToLocks(
    map: unknown,
    locks: unknown,
    rows: readonly StoryScriptRow[] | null | undefined,
    extras?: readonly StoryScriptExtraColumn[] | null,
    preset?: StoryScriptPresetId | string | null,
): StoryScriptCellAssetMap {
    let next = pruneEmptyNameScriptCellAssets(map, rows, extras);
    if (!rows?.length) return next;
    rows.forEach((row, index) => {
        const shotNo = Math.round(Number(row.shot_no)) || index + 1;
        for (const column of getStoryScriptAssetColumns(preset, extras)) {
            if (!isScriptAssetColumn(column.key, extras)) continue;
            const names = isMultiNameAssetColumn(column.key, extras) ? splitScriptAssetNames(row[column.key]) : [scriptNameLockName(row[column.key])].filter(Boolean);
            if (names.length !== 1) continue;
            const locked = scriptNameLockIds(locks, names[0]).slice(0, 1);
            if (!locked.length) continue;
            const current = scriptCellAssetIds(next, shotNo, column.key, extras);
            if (current.length === 1 && current[0] === locked[0]) continue;
            next = setStoryScriptCellAssetIds(next, shotNo, column.key, locked, extras);
        }
    });
    return next;
}

/** 删掉第 `deletedShotNo` 镜之后把键里的镜号整体前移一位（理由同 `shiftStoryScriptRowAssetsAfterDelete`）。 */
export function shiftStoryScriptCellAssetsAfterDelete(
    map: unknown,
    deletedShotNo: unknown,
    extras?: readonly StoryScriptExtraColumn[] | null,
): StoryScriptCellAssetMap {
    const normalized = normalizeStoryScriptCellAssetMap(map, extras);
    const deleted = Number(deletedShotNo);
    if (!Number.isFinite(deleted) || deleted <= 0) return normalized;
    const next: StoryScriptCellAssetMap = {};
    for (const [key, ids] of Object.entries(normalized)) {
        const parsed = parseScriptCellAssetKey(key, extras);
        if (!parsed || parsed.shotNo === deleted) continue;
        next[`${parsed.shotNo > deleted ? parsed.shotNo - 1 : parsed.shotNo}:${parsed.columnKey}`] = ids;
    }
    return next;
}

/**
 * 删掉某一列之后：把图位表里 `镜号:该列` 的条目全部丢弃（**自建资产列被移除时用**）。
 * 不清理的话，这一列的图位会以野键形式永久留在 metadata 里，以后新建同号列还会「继承」旧图。
 */
export function dropStoryScriptCellAssetColumn(
    map: unknown,
    columnKey: unknown,
    extras?: readonly StoryScriptExtraColumn[] | null,
): StoryScriptCellAssetMap {
    const normalized = normalizeStoryScriptCellAssetMap(map, extras);
    const key = typeof columnKey === "string" ? columnKey : "";
    if (!key) return normalized;
    const next: StoryScriptCellAssetMap = {};
    for (const [entryKey, ids] of Object.entries(normalized)) {
        const parsed = parseScriptCellAssetKey(entryKey, extras);
        if (!parsed || parsed.columnKey === key) continue;
        next[entryKey] = ids;
    }
    return next;
}

/** 删掉某一列之后：把每一行里这一列的文本一并清掉（与 `dropStoryScriptCellAssetColumn` 配套）。 */
export function dropStoryScriptRowColumn(rows: readonly StoryScriptRow[] | null | undefined, columnKey: unknown): StoryScriptRow[] {
    const key = typeof columnKey === "string" ? columnKey : "";
    if (!key) return [...(rows || [])];
    return (rows || []).map((row) => {
        if (!(key in row)) return row;
        const next: StoryScriptRow = { ...row };
        delete next[key];
        return next;
    });
}

/**
 * 某一镜在哪些资产列上挂了图（按预设列序，只返回非空项）。
 *
 * 铺链路用它做两件事：① 把这些图直连到该镜的图片 / 视频节点；② 收集 `role` 作为
 * 「这一镜已经精准指定过的分类」，让资产条不再对同类素材重复分派（精准优先、资产条兜底）。
 *
 * `preset` 传了才校验「这一列在当前预设里存在」；不传则只校验它是不是资产列。
 */
export function scriptShotCellAssetSlots(
    map: unknown,
    shotNo: unknown,
    preset?: StoryScriptPresetId | string | null,
    extras?: readonly StoryScriptExtraColumn[] | null,
): Array<{ columnKey: string; role: ScriptAssetRole; ids: string[] }> {
    const ordered = preset
        ? getStoryScriptAssetColumns(preset, extras).map((column) => column.key)
        : [...Object.keys(SCRIPT_ASSET_COLUMN_SPECS), ...(extras || []).map((item) => item.key)];
    const allowed = new Set(ordered);
    const target = Math.round(Number(shotNo));
    const out: Array<{ columnKey: string; role: ScriptAssetRole; ids: string[] }> = [];
    // 按列序输出（而不是 map 的插入序），这样铺链路连线的先后与表格里从左到右一致。
    for (const columnKey of ordered) {
        if (!allowed.has(columnKey)) continue;
        const ids = scriptCellAssetIds(map, target, columnKey, extras);
        if (!ids.length) continue;
        out.push({ columnKey, role: scriptAssetColumnRole(columnKey, extras) || "character", ids });
    }
    return out;
}

/**
 * 把某一镜「已用单元格图位精准指定过」的资产列的**名字值清空**，返回一行副本。
 *
 * 铺链路时拿它去喂 `matchScriptRowAssetsByRole`：例如第 3 镜的「场景」格已经挂了图，
 * 这一镜就只剩「还没指定的角色列」参与匹配，资产条里的场景素材不会再糊到这一镜上。
 */
export function blankFilledAssetColumns(
    map: unknown,
    shotNo: unknown,
    row: StoryScriptRow,
    preset?: StoryScriptPresetId | string | null,
    extras?: readonly StoryScriptExtraColumn[] | null,
): StoryScriptRow {
    const slots = scriptShotCellAssetSlots(map, shotNo, preset, extras);
    if (!slots.length) return row;
    const next: StoryScriptRow = { ...row };
    for (const slot of slots) {
        // 角色卡的名字列就是它自己；场景 / 道具同理。站位（blocking）本身既当名字又当描述，一并清掉。
        if (!(slot.columnKey in next)) continue;
        next[slot.columnKey] = "";
    }
    return next;
}

/**
 * **资产锁定**：资产名 → 画布图片节点 id 列表。存在脚本节点的 `metadata.scriptNameLocks`。
 *
 * 为什么要有它：`metadata.scriptCellAssets`（按镜按资产挂图）是「**第 3 镜**的场景用这张图」，
 * 只对那一镜成立；可分镜表里同一个资产名（「张三」「客厅」）会在很多镜里反复出现。
 * 用户手动把图片挂进某一格之后，这个「名字 ↔ 图片」的对应关系应该被**锁定**下来：
 *   - 表里凡是出现「张三」的地方，铺链路时都连同一张 @图片1；
 *   - 出现「客厅」的地方都连 @图片2。
 *
 * 锁按**资产名**索引（不按镜号、也不按分类），所以换一镜、换一列、换一个同名的角色格都照样命中。
 * 归一化后的空串 / 「无」/「-」这类占位不算资产名，不会建锁。
 */
export type StoryScriptNameLockMap = Record<string, string[]>;

/** 资产名归一化：去首尾空白 + 折叠内部空白 + 去全角空格；空 / 占位符 / 非字符串 → 空串（不建锁）。 */
export function scriptNameLockName(value: unknown): string {
    // 只认字符串：数字（镜号 1/2/3、时长 3）和 null / undefined 都算不上资产名，别让它们建出 `{ "3": [...] }` 这种脏锁。
    if (typeof value !== "string") return "";
    const text = storyScriptCellText(value).replace(/[\s\u3000]+/g, " ").trim();
    if (!text) return "";
    const lower = text.toLowerCase();
    if (["无", "-", "—", "/", "\\", "n/a", "na", "none", "null", "空"].includes(lower)) return "";
    return text;
}

/**
 * 两个资产名是否为「**带造型的同一个身份**」：两侧都显式写了造型（`@` / 括号 / 缺右括号）
 * 且身份键一致（`叶辰（校服` ≡ `叶辰（校服）` ≡ `叶辰(校服)` ≡ `叶辰@校服`）。
 *
 * 只在**两侧都显式**时判同（用户 2026-11-23：缺半个括号不能算两个资产）；裸名 / 注释名
 * 不参与（保持老行为，注释名 `叶辰（20岁，短发）` 与裸名 `叶辰` 的锁互不吞并）。
 */
function sameScriptVariantLockIdentity(left: string, right: string): boolean {
    const l = splitScriptAssetVariant(left);
    const r = splitScriptAssetVariant(right);
    if (!l.explicit || !r.explicit) return false;
    const identity = scriptAssetIdentityKey(left);
    return Boolean(identity) && identity === scriptAssetIdentityKey(right);
}

/** 读某个资产名锁定的图片 id（没有 / 非法 → 空数组）。名字大小写不敏感（兼容手写数据）。 */
export function scriptNameLockIds(map: unknown, name: unknown): string[] {
    const label = scriptNameLockName(name);
    if (!label || !map || typeof map !== "object" || Array.isArray(map)) return [];
    const record = map as Record<string, unknown>;
    const lower = label.toLowerCase();
    const readIds = (value: unknown): string[] => {
        if (!Array.isArray(value)) return [];
        return Array.from(new Set(value.filter((id): id is string => typeof id === "string" && Boolean(id))));
    };
    for (const [rawKey, value] of Object.entries(record)) {
        const key = scriptNameLockName(rawKey);
        const repaired = scriptNameLockName(repairLegacyMangledLockKey(key));
        // 命中三层：精确（含大小写）→ 历史坏名键修复 → 造型身份同一（缺右括号 / 全半角 / `@` 写法互通）。
        const hit =
            key === label ||
            key.toLowerCase() === lower ||
            repaired === label ||
            repaired.toLowerCase() === lower ||
            sameScriptVariantLockIdentity(label, key) ||
            sameScriptVariantLockIdentity(label, repaired);
        if (!hit) continue;
        return readIds(value);
    }
    /**
     * 裸名 ↔ 唯一造型全名回退（用户 2026-12-18：个别镜表写 `苏晚晴`、锁在 `苏晚晴（便服）`，
     * 或反过来 —— 精确对不上就整镜漏 @图片）。
     * 同一本体若锁了多套造型（便服 / 校服）→ 不猜，仍返回空。
     */
    const labelVariant = splitScriptAssetVariant(label);
    const labelBase = normalizeScriptAssetMatchText(labelVariant.base || label);
    if (!labelBase) return [];
    const softHits: string[][] = [];
    for (const [rawKey, value] of Object.entries(record)) {
        const key = scriptNameLockName(rawKey);
        if (!key) continue;
        const keyVariant = splitScriptAssetVariant(key);
        const keyBase = normalizeScriptAssetMatchText(keyVariant.base || key);
        if (!keyBase || keyBase !== labelBase) continue;
        const ids = readIds(value);
        if (!ids.length) continue;
        // 只允许「一侧裸名、一侧显式造型」互通；两侧都显式但造型不同 → 上面 exact/identity 已处理或应互斥。
        if (labelVariant.explicit === keyVariant.explicit) continue;
        softHits.push(ids);
    }
    if (softHits.length === 1) return softHits[0];
    return [];
}

/**
 * 历史锁键兼容：2026-11-23 之前 `cleanScriptAssetName` 会把 `妈妈（外出）` 的收尾 `）` 剥掉，
 * 存下坏名键 `妈妈（外出`。剥壳护栏修好后读出来的是全名，老键就差一个收尾括号 ——
 * 这里把「左括号悬空」的键补上收尾括号，让老锁能被新读法命中（`normalizeStoryScriptNameLockMap`
 * 归一时也用它重写键，把坏名键就地修好）。
 */
function repairLegacyMangledLockKey(key: string): string {
    if (!key) return key;
    // 只有左括号悬空（右括号被老实现剥掉）才需要补；配对完整的键原样。
    const opens = (key.match(/[（(【\[「『]/g) || []).length;
    const closes = (key.match(/[）)】\]」』]/g) || []).length;
    if (closes >= opens) return key;
    const CLOSERS: Record<string, string> = { "（": "）", "(": ")", "【": "】", "[": "]", "「": "」", "『": "』" };
    // 从最后一个悬空的左括号取它该配的右括号补到收尾（同一层只有一个悬空位，逐对补齐）。
    let out = key;
    const stack: string[] = [];
    for (const ch of out) {
        if (CLOSERS[ch]) stack.push(ch);
        else if ([")", "）", "]", "】", "」", "』"].includes(ch)) stack.pop();
    }
    while (stack.length) out += CLOSERS[stack.pop()!];
    return out;
}

/** 归一化整张锁表：丢非法键 / 非数组值并去重；同名（归一化后一致）的键合并；坏名键（历史剥壳产物）就地修复。 */
export function normalizeStoryScriptNameLockMap(map: unknown): StoryScriptNameLockMap {
    if (!map || typeof map !== "object" || Array.isArray(map)) return {};
    const out: StoryScriptNameLockMap = {};
    for (const [rawKey, value] of Object.entries(map as Record<string, unknown>)) {
        const name = scriptNameLockName(rawKey);
        if (!name || !Array.isArray(value)) continue;
        const repaired = scriptNameLockName(repairLegacyMangledLockKey(name));
        const key = repaired || name;
        const ids = value.filter((id): id is string => typeof id === "string" && Boolean(id));
        if (!ids.length) continue;
        const merged = [...(out[key] || []), ...ids];
        out[key] = Array.from(new Set(merged));
    }
    return out;
}

/** 写锁：`ids` 为空 = 解锁（删键）；纯函数。同名（忽略大小写）的旧键会先被清掉，不会留下隐形锁。 */
export function setStoryScriptNameLock(map: unknown, name: unknown, ids: readonly unknown[]): StoryScriptNameLockMap {
    const label = scriptNameLockName(name);
    const normalized = normalizeStoryScriptNameLockMap(map);
    if (!label) return normalized;
    const lower = label.toLowerCase();
    const next: StoryScriptNameLockMap = {};
    for (const [key, value] of Object.entries(normalized)) {
        // 同名键（含历史坏名键 `妈妈（外出` ≈ `妈妈（外出）`、以及造型同一身份的 `妈妈@外出` /
        // `妈妈(外出)` / `妈妈（外出`）都清掉，避免新旧两把并存的隐形锁。
        const repaired = scriptNameLockName(repairLegacyMangledLockKey(key));
        const same =
            key === label ||
            key.toLowerCase() === lower ||
            repaired === label ||
            sameScriptVariantLockIdentity(label, key) ||
            sameScriptVariantLockIdentity(label, repaired);
        if (same) continue;
        next[key] = value;
    }
    const clean = Array.from(new Set(ids.filter((id): id is string => typeof id === "string" && Boolean(id))));
    if (clean.length) next[label] = clean;
    return next;
}

/**
 * 把某一格（这一镜这一资产列）刚链接好的图**并进**它的资产名锁里。
 * 同名多镜取并集（不丢图）；这一列的名字是空 / 「无」→ 原样返回（没有可锁的名字）。
 *
 * @param name 这一批图**属于格内哪一个名字**。一格多名（`川晓遥、宁宁、明明`）时**自动生成 / 逐镜生成
 *             必须给**：生成出来的是「某个人的定妆图」，只该锁给那个人。
 *             🔴 不给（＝用户手动把一张图挂进这一格 / 导入本地图）→ 沿用「整格广播」：
 *             这一格写着四个道具、用户往里挂一张图，意思就是「这张图是这一格的资产」，
 *             四个名字各记一把锁是用户的意思（`script-cast-roster-probe` 一直是这么断言的）。
 *             两类调用的分界见 `appendCellAssets`（有归属）与 `handleCellAssetsChange`（无归属）。
 */
export function addScriptNameLockForCell(
    map: unknown,
    row: StoryScriptRow | undefined | null,
    columnKey: unknown,
    ids: readonly unknown[],
    extras?: readonly StoryScriptExtraColumn[] | null,
    name?: string | null,
): StoryScriptNameLockMap {
    const normalized = normalizeStoryScriptNameLockMap(map);
    // 只有资产列才配锁（镜号 / 时长这类列的值不是资产名）。口径与 `parseScriptCellAssetKey` / `cellAssetMapKey` 一致。
    if (typeof columnKey !== "string" || !isScriptAssetColumn(columnKey, extras)) return normalized;
    const label = scriptNameLockName(row ? row[columnKey] : "");
    if (!label || !ids.length) return normalized;
    // 一格多值（`苏晚、阿杰` / `宁宁的智能手机、佳佳的智能手机`）→ 拆开逐个写：铺链路的名字匹配是按
    // 「一个资产」算的，拿整串当锁名永远命中不了任何一格（那把锁等于没写，还会留一条假资产）。
    const names = isMultiNameAssetColumn(columnKey, extras) ? splitScriptAssetNames(label) : [label];
    // 明确说了这张图是谁的 → 只锁那一个名字（且必须真的在这一格里，防止调用方传错串到别人身上）。
    const explicit = scriptNameLockName(name);
    if (explicit) {
        if (names.some((one) => one === explicit || one.toLowerCase() === explicit.toLowerCase())) {
            return setStoryScriptNameLock(normalized, explicit, [...scriptNameLockIds(normalized, explicit), ...ids]);
        }
        return normalized;
    }
    let next = normalized;
    for (const one of names) next = setStoryScriptNameLock(next, one, [...scriptNameLockIds(next, one), ...ids]);
    return next;
}

/**
 * **一键铺链入口**：拿整张表**当前所有格子链接**重建锁表 ——
 * 「将分镜表已经链接好的图片锁成：资产名 → 图片」。已有锁保留（并集），不会因为没有格子链接而被抹掉。
 */
export function syncStoryScriptNameLocks(
    map: unknown,
    cells: unknown,
    rows?: readonly StoryScriptRow[] | null,
    extras?: readonly StoryScriptExtraColumn[] | null,
): StoryScriptNameLockMap {
    let next = normalizeStoryScriptNameLockMap(map);
    if (!rows?.length || !cells || typeof cells !== "object" || Array.isArray(cells)) return next;
    const byShot = new Map<number, StoryScriptRow>();
    rows.forEach((row, index) => {
        const shotNo = Math.round(Number(row.shot_no)) || index + 1;
        if (!byShot.has(shotNo)) byShot.set(shotNo, row);
    });
    for (const [key, value] of Object.entries(cells as Record<string, unknown>)) {
        const parsed = parseScriptCellAssetKey(key, extras);
        if (!parsed || !Array.isArray(value)) continue;
        const row = byShot.get(parsed.shotNo);
        if (!row) continue;
        next = addScriptNameLockForCell(next, row, parsed.columnKey, value, extras);
    }
    return next;
}

/**
 * 一条「这张参考图 = 什么资产」的绑定：一键铺链时写进**图片 / 视频节点提示词**（用户要求「链接的图片
 * 资产要在图片和视频的文本输入框里锁定，即张三锁定@图片1」）。
 *
 * 只负责「这一镜的参考图各自是什么资产」这件事本身（去重 + 名字回落），文案与编号留给调用方 ——
 * 编号必须由 `lib/canvas/canvas-resource-references.ts` 的 `labelResourceNodeIds` 按连线顺序算，
 * 才能和提示词输入框里渲染出的 chip 标签逐字对上。
 */
export type ScriptAssetBindingEntry = {
    /** 画布图片节点 id。 */
    nodeId: string;
    /** 表里的资产名（「张三」「客厅」）；拿不到时回落 `title`。 */
    name?: unknown;
    /** 图片节点的标题（用户建资产时填的，通常就是资产名）。 */
    title?: unknown;
    /** 资产分类（`scriptAssetRoles` / 资产列）；镜头图没有分类 → 传 undefined。 */
    role?: unknown;
};

export type ScriptAssetBinding = {
    nodeId: string;
    name: string;
    role: ScriptAssetRole | null;
};

/**
 * 把「这一镜用到的参考图」收成一份**去重 + 有名字**的绑定清单。
 *
 * - **去重保先**：同一张图可能既是「格子图 / 名字锁的图」、又是「资产条按名匹配」、还是「镜头图」，
 *   先出现的（更具体的来源）赢；调用方按「精准 → 资产条 → 镜头图」的顺序喂进来即可。
 * - **名字回落**：表里的资产名优先（「张三」），否则用图片节点标题；**两者都为空就整条丢掉** ——
 *   写「图片1=」这种空绑定只会污染提示词。
 * - `role` 只认合法分类值，其它（含 undefined）→ `null`（例如镜头图）。
 */
export function collectScriptAssetBindings(entries: ReadonlyArray<ScriptAssetBindingEntry>): ScriptAssetBinding[] {
    const out: ScriptAssetBinding[] = [];
    const seen = new Set<string>();
    for (const entry of entries) {
        const nodeId = typeof entry.nodeId === "string" ? entry.nodeId.trim() : "";
        if (!nodeId || seen.has(nodeId)) continue;
        const name = scriptNameLockName(entry.name) || scriptNameLockName(entry.title);
        if (!name) continue;
        seen.add(nodeId);
        const role = typeof entry.role === "string" && (SCRIPT_ASSET_ROLE_IDS as readonly string[]).includes(entry.role) ? (entry.role as ScriptAssetRole) : null;
        out.push({ nodeId, name, role });
    }
    return out;
}

/**
 * 从分镜表的三张「键 → 图片节点 id[]」表里**摘掉**某一个画布素材 —— 资产池缩略图上的「解除链接」用。
 *
 * `scriptCellAssets` / `scriptRowAssets` / `scriptNameLocks` 结构完全一致（键 → id 数组），所以一个
 * 函数通吃：值数组里删掉这个 id，删空的键连键一起丢掉。**没有任何改动时原样返回入参**（含
 * `undefined` / `null`），上层据此判断 no-op，也不会因为无意义的 metadata 变更把整张画布重渲。
 */
export function stripStoryScriptAssetId<T extends Record<string, string[]>>(map: T | undefined | null, assetNodeId: unknown): T | undefined {
    const id = typeof assetNodeId === "string" ? assetNodeId.trim() : "";
    if (!id) return map ?? undefined;
    const source = (map && typeof map === "object" && !Array.isArray(map) ? map : {}) as Record<string, unknown>;
    let changed = false;
    const next: Record<string, string[]> = {};
    for (const [key, value] of Object.entries(source)) {
        if (!Array.isArray(value)) continue;
        const ids = value.filter((item): item is string => typeof item === "string" && item !== id);
        if (ids.length !== value.length) changed = true;
        if (ids.length) next[key] = ids;
    }
    return (changed ? next : map) as T | undefined;
}

/**
 * 这一格的「名字锁」对应哪些图。
 *
 * 角色格 / 道具格允许一格多名（`苏晚、阿杰、小雨` / `宁宁的智能手机、佳佳的智能手机`）—— 这时必须**逐名取锁再并集**：
 * 这一格可能只挂了苏晚那张图，另外两个人的角色卡在别处（按各自名字锁着）。
 * 拿整串当锁名永远命中不了任何一格，结果就是「这一镜只认一个人 / 一件道具」。
 * 其余分类（场景 / 站位）沿用整串口径。
 *
 * 🔴 **一格多名 → 最多 N 张（N = 名字个数）**（用户 2026-11-09 第 01 条报障：一格标 3 个角色，
 * 表里却挂了 5 张图）。名字锁的语义是「这个资产长什么样，用这张图」，格子里 N 个人就只该有 N 张：
 *  - 旧实现是 `flatMap` 取每个人的**全部**锁 → 谁被广播污染过（旧 `addScriptNameLockForCell`
 *    把整格图写给格内每个名字），这一格就会越攒越多，3 个人攒出 5 张；
 *  - 但**不能**改成「每人只取第一张」：广播留下的脏数据三个人的锁往往一模一样，
 *    那样会塌成 1 张（比 5 张更错）。
 * 所以按「名字顺序 → 各自的锁顺序」去重铺开，然后**截到 N 张**：脏数据不会涨，正常数据一张不少。
 * 追加顺序保证各人自己的图排在前面（`mountScriptAssetToCells` 精确写、广播只是往后追加）。
 */
export function scriptCellNameLockIds(locks: unknown, columnKey: unknown, value: unknown, extras?: readonly StoryScriptExtraColumn[] | null): string[] {
    // 角色格 / **道具格 / 场景格**都可能是一格多值（`苏晚、阿杰` / `宁宁的智能手机、佳佳的智能手机`
    // / `电竞房,办公室`）→ 逐名取锁并起来（2026-11-17 场景也并入，见 `isMultiNameAssetRole`）。
    const names = isMultiNameAssetColumn(columnKey, extras) ? splitScriptAssetNames(value) : [];
    if (names.length > 1) {
        const union: string[] = [];
        for (const name of names) {
            for (const id of scriptNameLockIds(locks, name)) {
                if (!union.includes(id)) union.push(id);
            }
        }
        return union.slice(0, names.length);
    }
    const label = scriptNameLockName(value);
    // 🔴 单名字也**截到 1 张**（2026-11-23 用户报障「一个资产挂载 4 张图」）：锁的语义是
    // 「表里凡是出现这个名字的镜头都用**这张图**」（锁定按钮的原文就是单数）—— 同一个名字
    // 反复链接 / 反复生成会往锁里攒好几张（`addScriptNameLockForCell` 并集、生成不撤旧锁），
    // 不截的话每一格兜底都把整坨锁全落下来（截图实样：一格 4 张日历）。取**先锁的那张**
    // （最早的 = 用户当初点名要的），后攒进来的重复生成不向后传染。
    // 格子自己挂的图不受影响（`cellIds` 优先、几张算几张）；一格多名仍按上面 N = 名字数截。
    return label ? scriptNameLockIds(locks, label).slice(0, 1) : [];
}

/**
 * 存量资产挂载收敛（2027-01-02）：**一个资产名只保留一张图**。
 *
 * 🔴 背景：一键批量生图 / 沿用资产 / 跨集继承 / 自动对齐只往 `scriptCellAssets` 追加、
 * 从不替换旧图，同一个资产名反复生成就攒出十几张（用户截图「汪姐」11 张、「老李」9 张，
 * 甚至角色格混进场景图）。名字锁的显示口 `scriptCellNameLockIds` 早已截断到
 * 单名 1 张 / 多名 N 张，但格子自己挂的图 `cellIds` 在显示层与铺链路都没截，照单全收。
 *
 * 收敛口径（显示层 / 铺链路 / 存盘三处统一）：
 *  - `scriptNameLocks` 每个名字只留最早锁的那张（后攒进来的重复生成不向后传染）；
 *  - `scriptCellAssets` 每格只留「该格名字数」张：格子自己挂的图优先（截到 N 张），
 *    没挂则用名字锁兜底（截到 N 张）；空名 /「无」格的图位不动（由现有 pruner 处理）。
 * 幂等，无改动时返回原引用并 `changed: false`。
 */
export function compactStoryScriptCellAssets(input: {
    cells: unknown;
    locks: unknown;
    rows: readonly StoryScriptRow[] | null | undefined;
    extras?: readonly StoryScriptExtraColumn[] | null;
    preset?: StoryScriptPresetId | string | null;
}): {
    cells: StoryScriptCellAssetMap;
    locks: StoryScriptNameLockMap;
    changed: boolean;
} {
    const extras = input.extras;
    const beforeCells = normalizeStoryScriptCellAssetMap(input.cells, extras);
    const beforeLocks = normalizeStoryScriptNameLockMap(input.locks);
    // 名字锁：每名只留最早的一张。
    const locks: StoryScriptNameLockMap = {};
    for (const [name, ids] of Object.entries(beforeLocks)) locks[name] = ids.slice(0, 1);
    let cells = beforeCells;
    const rows = input.rows;
    if (rows?.length) {
        rows.forEach((row, index) => {
            const shotNo = Math.round(Number(row.shot_no)) || index + 1;
            for (const column of getStoryScriptAssetColumns(input.preset, extras)) {
                if (!isScriptAssetColumn(column.key, extras)) continue;
                const names = isMultiNameAssetColumn(column.key, extras)
                    ? splitScriptAssetNames(row[column.key])
                    : [scriptNameLockName(row[column.key])].filter(Boolean);
                if (!names.length) continue;
                const current = scriptCellAssetIds(cells, shotNo, column.key, extras);
                const lockIds = scriptCellNameLockIds(locks, column.key, row[column.key], extras);
                const wanted = names.length > 1
                    ? Array.from(new Set([...current, ...lockIds])).slice(0, names.length)
                    : current.length
                      ? current.slice(0, 1)
                      : lockIds;
                if (wanted.length === current.length && wanted.every((id, i) => id === current[i])) continue;
                cells = setStoryScriptCellAssetIds(cells, shotNo, column.key, wanted, extras);
            }
        });
    }
    const locksChanged = Object.keys(beforeLocks).length !== Object.keys(locks).length
        || Object.entries(locks).some(([name, ids]) => (beforeLocks[name] || []).join("\0") !== ids.join("\0"));
    const cellsChanged = Object.keys(beforeCells).length !== Object.keys(cells).length
        || Object.entries(cells).some(([key, ids]) => (beforeCells[key] || []).join("\0") !== ids.join("\0"));
    return {
        cells: cellsChanged ? cells : beforeCells,
        locks: locksChanged ? locks : beforeLocks,
        changed: cellsChanged || locksChanged,
    };
}

/**
 * 这一镜「已经被精准指定过」的资产格 —— **格子图优先、资产锁兜底**。铺链路的「精准优先、资产条兜底」
 * 就建立在这上面：
 *  1. 这一镜这一格自己挂了图（`scriptCellAssets`）→ 用这一格的图（`source: "cell"`）；
 *  2. 没挂，但这一格的名字在资产锁里（「张三」锁了 @图片1）→ 用锁定的图，**跨镜生效**（`source: "lock"`）；
 *  3. 都没有 → 这一格不参与，交给资产条按分类兜底（`coveredRoles` 里不会有它的分类）。
 *
 * 「一格多角色」是**并集**：格子图 + 各人的锁都算这一格的（这一格本来就该挂好几个人）。
 *
 * 输出顺序 = 预设列序（连线先后与表格从左到右一致）。
 */
export function scriptShotPreciseAssetRefs(
    cells: unknown,
    locks: unknown,
    shotNo: unknown,
    row: StoryScriptRow | undefined | null,
    preset?: StoryScriptPresetId | string | null,
    extras?: readonly StoryScriptExtraColumn[] | null,
): Array<{ columnKey: string; role: ScriptAssetRole; name: string; ids: string[]; source: "cell" | "lock" }> {
    if (!row) return [];
    const out: Array<{ columnKey: string; role: ScriptAssetRole; name: string; ids: string[]; source: "cell" | "lock" }> = [];
    for (const column of getStoryScriptAssetColumns(preset, extras)) {
        const role = scriptAssetColumnRole(column.key, extras) || "character";
        const name = scriptNameLockName(row[column.key]);
        const splitNames = isMultiNameAssetRole(role) ? splitScriptAssetNames(row[column.key]) : [];
        // 名字列写着空 /「无」→ 这一格没有资产，忽略残留的 scriptCellAssets（与表头展示同口径）。
        const hasAssetLabel = splitNames.length > 0 || Boolean(name) || Boolean(storyScriptCellText(row[column.key]));
        if (!hasAssetLabel) continue;
        const cellIds = scriptCellAssetIds(cells, shotNo, column.key, extras);
        const lockedIds = scriptCellNameLockIds(locks, column.key, row[column.key], extras);
        // 一格多值（角色 / 道具都算）：格子图 + 各名字的锁**并起来**，并截到「名字数」张；
        // 单名字：格子自己挂了图就只听格子的第一张（锁是同名跨镜兜底，不往这一格叠）。
        // 🔴 2027-01-02：格子图也按名字数收敛（一个资产名只留一张），与显示层 `cellDisplayIds` 同口径，
        //    否则存量被批量生图攒出的十几张仍会连进视频节点。
        const multiName = splitNames.length > 1;
        const cappedCellIds = multiName ? cellIds.slice(0, splitNames.length) : cellIds.slice(0, 1);
        const ids = multiName
            ? Array.from(new Set([...cappedCellIds, ...lockedIds])).slice(0, splitNames.length)
            : cappedCellIds;
        if (ids.length) {
            out.push({ columnKey: column.key, role, name, ids, source: cellIds.length ? "cell" : "lock" });
            continue;
        }
        if (lockedIds.length) out.push({ columnKey: column.key, role, name, ids: lockedIds, source: "lock" });
    }
    return out;
}

/** 把「已被精准指定过」的资产列名清空，喂给 `matchStoryScriptRowAssets`（角色条不再对同类重复分派）。 */
export function blankPreciseAssetColumns(row: StoryScriptRow, refs: ReadonlyArray<{ columnKey: string }>): StoryScriptRow {
    if (!refs.length) return row;
    const next: StoryScriptRow = { ...row };
    for (const ref of refs) if (ref.columnKey in next) next[ref.columnKey] = "";
    return next;
}

/**
 * 资产对话框「按描述生图」的候选：`title` 同时作为建出来的图片节点标题
 * （铺链路时角色类素材靠标题做名字匹配，所以角色候选的 title 必须就是角色名），
 * `prompt` 是喂给生图的提示词。
 */
export type ScriptAssetPromptCandidate = {
    title: string;
    prompt: string;
};

/**
 * **资产列**：分镜表里哪几列是「资产槽位」，以及每一列对应哪一类资产。
 *
 * 这是「按镜按资产挂图」（`metadata.scriptCellAssets`）的唯一口径——表格里那一列的图位、「AI 生成」
 * 默认填的候选提示词、铺链路时这张图算哪一类，全部由它决定。
 *
 * - `character_1` / `character_2` → 角色卡（名字列 + 角色描述列）；
 * - `scene` → 场景（名字列 + 场景描述；老分镜表没有这两列时退回「场景标签 + 光影氛围」）；
 * - `prop` → 道具（名字列 + 道具描述）；
 * - `blocking` → 人物站位（只有描述，没有单独的名字列）；
 * - **音频没有对应的表列**（它不是一个字段），所以不在这张表里，也不会有图位。
 *
 * 预设没有的列自然不会出现图位：storyboard 没有角色列，就只有场景 / 道具 / 站位三个图位。
 */
const SCRIPT_ASSET_COLUMN_SPECS: Record<string, { role: ScriptAssetRole; nameKey?: string; textKeys: string[] }> = {
    character_1: { role: "character", nameKey: "character_1", textKeys: ["character_description_1"] },
    character_2: { role: "character", nameKey: "character_2", textKeys: ["character_description_2"] },
    scene: { role: "scene", nameKey: "scene", textKeys: ["scene_description", "scene_tags", "lighting_mood"] },
    prop: { role: "prop", nameKey: "prop", textKeys: ["prop_description"] },
    blocking: { role: "blocking", textKeys: ["blocking"] },
};

/**
 * **手动追加的资产列**（用户要求：「需要能够手动添加资产列，并连接进图片」）。
 *
 * 预设的列是固定的（角色1 / 角色2 / 场景 / 道具 / 人物站位），但一个片子可能还要「宠物」「车辆」
 * 「产品」这类资产。做法是让用户自建一列，**行为与内置资产列完全一致**：
 *   - 格子里能放文字（资产名 / 描述二合一）→ 能挂图位（导入 / 链接 / 生成 / 资产锁）；
 *   - 铺链路时按 `role` 分类把图连进该镜的图片节点（`scriptShotPreciseAssetRefs` 认它）。
 *
 * key 固定 `extra_<数字>`（不跟随列名，改列名不会丢图位）；真正的列名在 `label`。
 */
export type StoryScriptExtraColumn = {
    /** 列 key（`extra_1`…），与行数据 / 图位表（`shot:key`）同键，**一旦建好不再变**。 */
    key: string;
    /** 列名（用户填的，例：「宠物」）。 */
    label: string;
    /** 铺链路时按哪个分类连图（角色会被名字匹配，其余对每一镜都成立）。 */
    role: ScriptAssetRole;
};

/** 自建资产列 key 前缀（`isScriptAssetColumn` 靠它 + extras 双重确认，避免野键被当成资产列）。 */
const EXTRA_COLUMN_KEY_PATTERN = /^extra_[a-z0-9_]{1,24}$/;
/** 自建资产列允许的分类：音频没有表列（它不是字段），所以不给选。 */
export const SCRIPT_EXTRA_COLUMN_ROLE_IDS: ScriptAssetRole[] = ["character", "scene", "prop", "blocking"];
/** 一张表最多几列自建资产列（再多表就宽到没法看了）。 */
export const STORY_SCRIPT_MAX_EXTRA_COLUMNS = 8;
/** 自建资产列默认宽度：和内置资产列（140~150）齐平，够放 56px 缩略图 + 「+」。 */
const EXTRA_COLUMN_WIDTH = 150;

/** 归一化自建资产列：丢非法项、去重 key、分类收敛到允许集合，超过上限截断。 */
export function normalizeStoryScriptExtraColumns(value: unknown): StoryScriptExtraColumn[] {
    if (!Array.isArray(value)) return [];
    const out: StoryScriptExtraColumn[] = [];
    const seen = new Set<string>();
    for (const item of value) {
        if (!item || typeof item !== "object") continue;
        const record = item as Record<string, unknown>;
        const key = typeof record.key === "string" ? record.key.trim() : "";
        if (!EXTRA_COLUMN_KEY_PATTERN.test(key) || seen.has(key)) continue;
        const label = typeof record.label === "string" ? record.label.trim() : "";
        if (!label) continue;
        const role = SCRIPT_EXTRA_COLUMN_ROLE_IDS.includes(record.role as ScriptAssetRole) ? (record.role as ScriptAssetRole) : "scene";
        seen.add(key);
        out.push({ key, label, role });
        if (out.length >= STORY_SCRIPT_MAX_EXTRA_COLUMNS) break;
    }
    return out;
}

/** 下一个可用的自建资产列 key（`extra_1`、`extra_2`…；删过列也不会复用旧号，避免图位串到新列）。 */
export function nextStoryScriptExtraColumnKey(extras: readonly StoryScriptExtraColumn[] | null | undefined): string {
    let max = 0;
    for (const item of extras || []) {
        const matched = /^extra_(\d+)$/.exec(item.key);
        if (matched) max = Math.max(max, Number(matched[1]));
    }
    return `extra_${max + 1}`;
}

/** 自建资产列 → 表格列定义（追加在预设列之后）。 */
export function storyScriptExtraColumnsToColumns(extras: readonly StoryScriptExtraColumn[] | null | undefined): StoryScriptColumn[] {
    return (extras || []).map((item) => ({ key: item.key, label: item.label, width: EXTRA_COLUMN_WIDTH }));
}

/** 预设列 + 自建资产列 = 表格实际渲染的列（导出 / 解析仍只按预设列走，自建列是用户手填的）。 */
export function getStoryScriptColumnsWithExtras(
    preset?: StoryScriptPresetId | string | null,
    extras?: readonly StoryScriptExtraColumn[] | null,
): StoryScriptColumn[] {
    const base = getStoryScriptColumns(preset);
    const extraColumns = storyScriptExtraColumnsToColumns(extras);
    return extraColumns.length ? [...base, ...extraColumns] : base;
}

/** 某一列是不是资产列（角色1 / 角色2 / 场景 / 道具 / 人物站位 + 用户自建列）。 */
export function isScriptAssetColumn(key: unknown, extras?: readonly StoryScriptExtraColumn[] | null): boolean {
    if (typeof key !== "string") return false;
    if (SCRIPT_ASSET_COLUMN_SPECS[key]) return true;
    return Boolean(extras?.some((item) => item.key === key));
}

/** 资产列对应的资产分类；不是资产列（或非字符串）返回 `null`。自建列读它自己的 `role`。 */
export function scriptAssetColumnRole(key: unknown, extras?: readonly StoryScriptExtraColumn[] | null): ScriptAssetRole | null {
    if (typeof key !== "string") return null;
    const spec = SCRIPT_ASSET_COLUMN_SPECS[key];
    if (spec) return spec.role;
    return extras?.find((item) => item.key === key)?.role ?? null;
}

/** 当前预设下真正存在的资产列（按预设列顺序 + 自建列），供表格渲染图位、铺链路按列序连线用。 */
export function getStoryScriptAssetColumns(
    preset?: StoryScriptPresetId | string | null,
    extras?: readonly StoryScriptExtraColumn[] | null,
): StoryScriptColumn[] {
    const presetColumns = getStoryScriptColumns(preset).filter((column) => isScriptAssetColumn(column.key));
    const extraColumns = storyScriptExtraColumnsToColumns(extras).filter((column) => isScriptAssetColumn(column.key, extras));
    return [...presetColumns, ...extraColumns];
}

/* ─────────── 铺链路参考图：按分类逐镜匹配 + 连线顺序（2026-11-08 第 13 条） ─────────── */

/** 候选素材：`role` 来自 `metadata.scriptAssetRoles`（缺省 = 角色，与 `resolveScriptAssetRole` 同口径）。 */
export type ScriptRowAssetCandidate = StoryScriptAssetRef & { role?: ScriptAssetRole };

/**
 * 参考图**连线档位**：角色 → 场景 → 道具 → 站位 / 特效 → 镜头图 → 其它（音频）。
 *
 * 用户原话：「铺出来的视频节点，首先需要按照角色，场景，道具和特效这样的先后顺序去链接，
 * 若多个镜头铺一个视频节点也是先把这几个镜头涉及的角色先都链接参考，然后链接这几个镜头用到的场景，
 * 然后链接这几个镜头用到的道具和特效。」
 *
 * ⚠️ 档位顺序 = `connections` 数组的先后 = 视频节点输入框里参考图 chip 的顺序
 * （`getContextResourceNodes` 按上游连线数组顺序出 chip，见 `canvas-reference-order`）。
 */
export type ScriptRefLinkKind = ScriptAssetRole | "shot" | "other";

export const SCRIPT_REF_LINK_ORDER: ScriptRefLinkKind[] = ["character", "scene", "prop", "blocking", "shot", "other"];

/** 档位排序权重；未知档位一律排到最后（宁可排在音频后面，也不许插进角色前面）。 */
export function scriptRefLinkRank(kind: unknown): number {
    const index = SCRIPT_REF_LINK_ORDER.indexOf(kind as ScriptRefLinkKind);
    return index < 0 ? SCRIPT_REF_LINK_ORDER.length - 1 : index;
}

/**
 * 按档位**稳定**排序（同档保持传入顺序 = 镜头先后），纯函数、探针可直接钉。
 * 传进来的通常是 `[...groupAssetIds]`（Set 保序 = 收集顺序），排序后才是真正写连线的顺序。
 */
export function orderScriptRefIds<T>(items: readonly T[], kindOf: (item: T) => unknown): T[] {
    return items
        .map((item, index) => ({ item, index, rank: scriptRefLinkRank(kindOf(item)) }))
        .sort((left, right) => left.rank - right.rank || left.index - right.index)
        .map((entry) => entry.item);
}

/* ─────────── 一格写多个角色（2026-11-08 第 15 条：群体镜头不许只认「说话的人」） ─────────── */

/**
 * 角色名格里的分隔符：`苏晚、阿杰`、`苏晚，阿杰`、`苏晚/阿杰`、`苏晚+阿杰`、`苏晚&阿杰`、`苏晚；阿杰`。
 *
 * 🔴 **不含空格**：`Shen Zhaozhao` 这种英文名会被劈成两个人。
 */
const SCRIPT_ASSET_NAME_SEPARATOR = /[、，,／/＋+&＆;；]+/;

/**
 * 把一格「资产名」（角色 / 道具 / **场景**）拆成多个名字；单名字 → 长度 1 的数组，空 / 「无」→ 空数组。
 *
 * 为什么需要它：分镜表只有**两个角色列**（`character_1` / `character_2`），而一场戏常有一群人
 * （用户报障：「5 个人一起旅游，后面只有 2 个人说话，镜头里 5 人合拍时其他角色就挂不上」）。
 * 所以口径改成「**一格可以写多个名字**」：`character_1 = 苏晚、阿杰、小雨`。
 * 但匹配 / 挂图 / 生图都必须**逐名字**做 —— 拿整串去算相似度谁都对不上，等于没写。
 *
 * 场景 2026-11-17 起同样按分隔符拆（`电竞房,办公室` → 两个场景，各自复用已有单图），
 * 判据与理由见 `isMultiNameAssetRole`。
 *
 * 纯函数，探针可直接钉。
 */
export function splitScriptAssetNames(value: unknown): string[] {
    const text = storyScriptCellText(value);
    if (!text) return [];
    const out: string[] = [];
    for (const raw of text.split(SCRIPT_ASSET_NAME_SEPARATOR)) {
        const name = cleanScriptAssetName(raw);
        if (!name || out.includes(name)) continue;
        out.push(name);
    }
    return out.length ? out : [text];
}

/**
 * 锁表里的名字是**裸名**、而图片节点标题带造型（`母亲` vs `母亲（连衣裙）`）时，以标题为准。
 *
 * 用户 2026-11-25 第 03 条：分镜表的角色列经常只写 `母亲` / `男青年` / `女子`，资产图却按造型
 * 命名（`母亲（连衣裙）` / `男青年（便服）` / `女子（开衫）`）。铺视频时锁行就成了
 * `@图片1锁定为母亲人物参考` —— 括号被吃掉，多镜头正文里的 `母亲（连衣裙）` 也就锁不到这张图，
 * 一本名多造型时还会串到另一套衣服上。
 *
 * 只在「锁名**没有**造型签名 + 标题有显式造型签名 + 本体一致」时升级：
 *  - 裸名 vs `母亲（连衣裙）` → `母亲（连衣裙）`；
 *  - 标题是长注释（`叶辰（20岁，短发）`）→ 不算造型签名，不升级（`splitScriptAssetVariant` 已判掉）；
 *  - 两侧都显式但不同（表里 `母亲（开衫）` / 图 `母亲（连衣裙）`）→ 不猜，保留表里的写法；
 *  - 本体不同（`母亲` vs `保姆`）→ 不升级。
 */
function variantNameForBareLock(name: string, title: string): string {
    if (!name) return "";
    const lock = splitScriptAssetVariant(name);
    if (lock.explicit) return "";
    const node = splitScriptAssetVariant(title);
    if (!node.explicit || !node.variant) return "";
    const lockBase = normalizeScriptAssetMatchText(lock.base);
    const nodeBase = normalizeScriptAssetMatchText(node.base);
    if (!lockBase || lockBase !== nodeBase) return "";
    return formatScriptAssetDisplayName(title);
}

/**
 * 一个图片节点在锁表里对应的资产名；查不到 → undefined（调用方回落图片节点标题）。
 *
 * 🔴 广播锁消歧（用户 2026-11-24 第 01 条）：一格多名字（`日历、《五年高考三年模拟》`）里
 * 手动挂图走「整格广播」（`addScriptNameLockForCell` 不带 name），**每个名字的锁里都有全部几张图**
 * —— 直接取第一个命中的名字，两张图会拿到同一个名字，资产锁定文案就只锁出一个资产
 * （同名合并还会把两张图并成一行）。多命中时用**图片节点标题**挑最像的那个名字
 * （标题通常就是资产名 / 生图候选的 title），挑不出再回落第一个命中。
 *
 * 🔴 造型签名补全（用户 2026-11-25 第 03 条）：单命中也不能直接返回裸名 —— 表里写 `母亲`、
 * 图叫 `母亲（连衣裙）` 时，锁行必须写带括号的全名（见 `variantNameForBareLock`）。
 */
export function scriptNodeLockName(map: unknown, nodeId: unknown, titleOf?: (id: string) => unknown): string | undefined {
    if (typeof nodeId !== "string" || !nodeId) return undefined;
    const source = map && typeof map === "object" && !Array.isArray(map) ? (map as Record<string, unknown>) : {};
    const hits: string[] = [];
    for (const [name, ids] of Object.entries(source)) {
        if (Array.isArray(ids) && ids.includes(nodeId)) hits.push(name);
    }
    const title = scriptNameLockName(titleOf?.(nodeId));
    if (hits.length <= 1) {
        const only = hits[0];
        if (!only) return only;
        return (title && variantNameForBareLock(scriptNameLockName(only), title)) || only;
    }
    if (title) {
        const named = hits.map((raw) => ({ raw, name: scriptNameLockName(raw) })).filter((item) => item.name);
        // ① 身份键逐字相同最优先（`母亲（连衣裙）` / `母亲(连衣裙)` 视为同一个）
        const titleKey = scriptAssetIdentityKey(title);
        const exact = titleKey ? named.find((item) => scriptAssetIdentityKey(item.name) === titleKey) : undefined;
        if (exact) return exact.raw;
        // ② 表里是裸名、标题带造型 → 用标题的全名。
        //    必须排在 ③ 前面：hits = [`母亲`, `母亲（连衣裙）`] 时，③ 的「包含」判定会让 `母亲`
        //    抢先命中（`母亲（连衣裙）`.includes(`母亲`)），括号照样丢。
        for (const item of named) {
            const upgraded = variantNameForBareLock(item.name, title);
            if (upgraded) return upgraded;
        }
        // ③ 老口径：互相包含（`日历` / `《五年高考三年模拟》` 这类广播脏数据靠它挑）
        const lowerTitle = title.toLowerCase();
        const partial = named.find((item) => {
            const lower = item.name.toLowerCase();
            return (lower.length >= 2 && lowerTitle.includes(lower)) || (lowerTitle.length >= 2 && lower.includes(lowerTitle));
        });
        if (partial) return partial.raw;
    }
    return hits[0];
}

/**
 * 一行分镜里出现过的**角色名**（含造型原串，如 `叶辰（校服）`），供站位合并区分
 * 「人物句 / 环境句」用（`mergeScriptBlockingTexts` 的 `characterNames`）。
 *
 * 只认角色分类的资产列（`character_1` / `character_2` + 角色类自建列），一格多名逐名拆
 * （`splitScriptAssetNames`）；场景 / 道具 / 站位列的名字**不算**人物。纯函数，探针可直接钉。
 */
export function scriptRowCharacterNames(
    row: StoryScriptRow | undefined | null,
    preset?: StoryScriptPresetId | string | null,
    extras?: readonly StoryScriptExtraColumn[] | null,
): string[] {
    if (!row) return [];
    const out: string[] = [];
    for (const column of getStoryScriptAssetColumns(preset, extras)) {
        if (scriptAssetColumnRole(column.key, extras) !== "character") continue;
        for (const name of splitScriptAssetNames(row[column.key])) {
            if (!out.includes(name)) out.push(name);
        }
    }
    return out;
}

/**
 * 清理一个名字外面的包装：`（同一画面）苏晚` → `苏晚`、`【苏晚】` → `苏晚`、`「苏晚」` → `苏晚`。
 *
 * 两种情形必须分开处理，不能一律「剥首尾括号」：
 *  - **前置注释**（`（同一画面）苏晚`）：括号在前、后面还有正文 → 整段括号注释丢掉；
 *  - **括号就是包装**（`【苏晚】`）：括号里是名字本身、后面没别的 → 取括号里的内容。
 *
 * 🔴 2026-11-23 护栏：**名字内部的配对括号不能剥**。换装命名改括号写法（`妈妈（外出）`）后，
 * 老实现把收尾 `）` 当包装剥掉，拆出 `妈妈（外出` 这种坏名 —— 锁键、跨镜联动、名字匹配全被带歪
 * （「同一资产」判不中）。判据：剥掉收尾闭括号后，若剩下的串里左括号比右括号多（= 有括号悬空），
 * 这个右括号就是名字的一部分，停手不剥。
 */
function cleanScriptAssetName(raw: string): string {
    let name = raw.trim();
    const leading = /^[（(【\[「『]([^）)】\]」』]*)[）)】\]」』]/.exec(name);
    if (leading) {
        const rest = name.slice(leading[0].length).trim();
        const inner = leading[1].trim();
        if (rest) name = rest;
        else if (!hasUnmatchedOpener(inner)) name = inner;
        // inner 自己的括号不配对（`【苏晚（20岁）】`）→ 不取内层，交给下面的收尾剥壳兜底。
    }
    // 收尾剥壳：一层层试剥，剥完左括号会悬空就停（`妈妈（外出）` 的 `）` 是配对的，保住）。
    let out = name;
    for (;;) {
        if (!/[）)】\]」』]$/.test(out)) break;
        const candidate = out.slice(0, -1);
        if (hasUnmatchedOpener(candidate)) break;
        out = candidate;
    }
    return out.trim();
}

/** 串里左括号是否比右括号多（= 有括号没闭合）。 */
function hasUnmatchedOpener(text: string): boolean {
    const opens = (text.match(/[（(【\[「『]/g) || []).length;
    const closes = (text.match(/[）)】\]」』]/g) || []).length;
    return closes < opens;
}

/**
 * 从一段「按名字分条」的描述里捞出**这个角色自己那一条**。
 *
 * 模型被要求「一格多角色时，描述按 `名字：外观｜名字：外观` 逐条写」之后，描述格是一个大字符串。
 * 直接把整串当某一个人的角色卡去生图，出来的必然串味（用户报障「排版对不上」）。
 * 命中规则：`名字` 后面紧跟 `：` / `:` ，取到下一个 `｜` / `|` / 换行 / `；` 为止。
 */
export function pickScriptNamedDescription(text: unknown, name: unknown): string {
    const body = String(text ?? "");
    const wanted = String(name ?? "").trim();
    if (!body || !wanted) return "";
    const index = body.indexOf(wanted);
    if (index < 0) return "";
    const rest = body.slice(index + wanted.length);
    const lead = rest.match(/^\s*[：:]/);
    if (!lead) return "";
    const tail = rest.slice(lead[0].length);
    const end = tail.search(/[｜|；;\n]/);
    return (end < 0 ? tail : tail.slice(0, end)).trim();
}

/**
 * 某一镜在「某一类资产」下的表格值：`names` = 名字列（角色1/角色2/场景/道具/自建列），
 * `texts` = 描述列（场景描述、道具描述、人物站位…）。
 * - `coveredColumns`：已被图位 / 资产锁**精准指定**过的列，这里不再出值（那一列不参与兜底匹配）；
 * - 预设里没有的列自然取不到值（storyboard 没有角色列）；
 * - 自建资产列（`extra_*`）没有单独名字列，整格文本既当名字也当文本。
 */
export function scriptRowAssetRoleTexts(
    row: StoryScriptRow,
    role: ScriptAssetRole,
    options?: { preset?: StoryScriptPresetId | string | null; extras?: readonly StoryScriptExtraColumn[] | null; coveredColumns?: ReadonlySet<string> },
): { names: string[]; texts: string[] } {
    const available = new Set(getStoryScriptAssetColumns(options?.preset, options?.extras).map((column) => column.key));
    const covered = options?.coveredColumns;
    const names: string[] = [];
    const texts: string[] = [];
    const multiNameRole = isMultiNameAssetRole(role);
    for (const spec of SCRIPT_ASSET_DESCRIPTION_COLUMNS[resolveScriptAssetRole(role)]) {
        if (!available.has(spec.columnKey)) continue;
        if (covered?.has(spec.columnKey)) continue;
        if (spec.nameKey) {
            const name = storyScriptCellText(row[spec.nameKey]);
            // 角色格 / 道具格允许一格写多个（`苏晚、阿杰、小雨` / `宁宁的智能手机、佳佳的智能手机`）：
            // **拆开逐个参与名字匹配**。拿整串去算相似度时谁都对不上（0.0x），群体镜头「一个人都挂不上」、
            // 道具格则是「四件道具只认到一件」。
            if (name) names.push(...(multiNameRole ? splitScriptAssetNames(name) : [name]));
        }
        for (const key of spec.textKeys) {
            const text = storyScriptCellText(row[key]);
            if (text) texts.push(text);
        }
    }
    for (const extra of options?.extras || []) {
        if (extra.role !== role || covered?.has(extra.key)) continue;
        const text = storyScriptCellText(row[extra.key]);
        if (!text) continue;
        names.push(text);
        texts.push(text);
    }
    return { names, texts };
}

/**
 * 把一整行（所有列，除镜号）归一化成一个检索串。
 *
 * `strict` 挂载口径下，「预设里没有这一类列」时唯一能用的依据就是这段文字 ——
 * 典型：storyboard 预设没有角色列（人写在「画面描述 / 主体动作」里），
 * 老口径会把上游每一张角色图都连到每一镜。这里改成「文字里提到谁就挂谁」。
 */
function scriptRowAllTextHaystack(row: StoryScriptRow): string {
    const values: string[] = [];
    for (const [key, value] of Object.entries(row || {})) {
        if (key === "shot_no") continue;
        const text = storyScriptCellText(value);
        if (text) values.push(text);
    }
    return normalizeScriptAssetMatchText(values.join("\n"));
}

/** 这个预设（含自建列）里到底有没有这一类资产的列 —— 没有就无从判断，只能维持「全部连」。 */
function hasScriptAssetRoleColumn(role: ScriptAssetRole, preset?: StoryScriptPresetId | string | null, extras?: readonly StoryScriptExtraColumn[] | null): boolean {
    const available = new Set(getStoryScriptAssetColumns(preset, extras).map((column) => column.key));
    if (SCRIPT_ASSET_DESCRIPTION_COLUMNS[resolveScriptAssetRole(role)].some((spec) => available.has(spec.columnKey))) return true;
    return Boolean(extras?.some((extra) => extra.role === role));
}

/**
 * 描述兜底用：归一化后的本镜描述里，是不是**字面**提到了这个素材标题。
 *
 * 比 `haystack.includes(title)` 多一层造型变体保护（换装区分，见 `splitScriptAssetVariant`）：
 *  - 素材带 `@造型`（`叶辰@校服`）→ 只认描述里逐字出现「名字@造型」，普通写法（`叶辰穿着校服…`）
 *    不算 —— 否则便服那张图会被挂进学校那一镜；
 *  - 素材是裸名（`叶辰`）→ 描述里出现的是 `叶辰@校服` 时**不算**（那是另一个造型的资产），
 *    否则裸名图会把换装那一镜又合并回去。
 */
function hasScriptAssetTitleMention(haystack: string, assetTitle: unknown): boolean {
    const title = normalizeScriptAssetMatchText(String(assetTitle ?? ""));
    if (!title || !haystack.includes(title)) return false;
    if (splitScriptAssetVariant(assetTitle).explicit) return true;
    // 裸名：逐个出现位置检查，只要有一处后面不是 `@…` 就算真的提到了。
    let from = 0;
    while (from < haystack.length) {
        const at = haystack.indexOf(title, from);
        if (at < 0) return false;
        if (haystack.charAt(at + title.length) !== "@") return true;
        from = at + title.length;
    }
    return false;
}

/**
 * **按分类逐镜匹配上游素材**（取代「角色按名字、场景 / 道具 / 站位无条件每镜全连」）。
 *
 * 报障现场（用户 2026-11-08）：「铺出来的视频节点给我链接了 16 张图？明明这个视频镜头用不到那么多」——
 * 老实现把上游所有非角色素材（场景 / 道具 / 站位）**每一镜都连**，一张表里 13 个场景 / 道具图
 * 就会让每个视频节点都挂 13 张，叠加角色后正好十几张。
 *
 * 现在的口径：**只连这一镜真的写到的那几个**。
 *  - 名字列有值 → 与素材标题做相近匹配（`storyScriptAssetNameSimilarity`，含「双向包含 = 0.9」）；
 *  - 名字对不上 → 再看描述列文本里有没有出现素材标题（人物站位没有名字列，全靠这一条）；
 *  - 这一类列这一镜**整片为空** → 这一镜不涉及这类资产 → 一张都不连；
 *  - 这一类只有**一张**候选、而这一镜确实写了这类资产、却又没匹配上（模型改写 / 图标题被手改）
 *    → 连它（唯一解不会连错，避免「明明用了场景却一张没连」）；
 *  - **场景例外**（用户 2026-12-10）：上游**只链了一张场景图**、且表里场景名跟图名差很多时，
 *    即使 `strict` 也直接用这张场景图（名字相近 / 多张场景图仍只走相似名匹配，避免乱挂）；
 *  - 预设里压根没有这一类列 → `auto` 全部连（没有信息可判，维持老行为）；`strict` 改为整行文字扫名字；
 *  - `strict`（默认，用户 2026-11-19）：角色 / 道具 / 站位**不许「只有一张候选就兜底挂」**，且每类有张数上限，
 *    只挂这一镜文字里真的写到的，见 `ScriptAssetMountMode`；场景见上条例外；
 *  - 已经被图位 / 资产锁精准指定过的列（`coveredColumns`）→ 不再参与，精准优先。
 */
export function matchScriptRowAssetsByRole(
    row: StoryScriptRow,
    assets: readonly ScriptRowAssetCandidate[],
    options?: {
        preset?: StoryScriptPresetId | string | null;
        extras?: readonly StoryScriptExtraColumn[] | null;
        coveredColumns?: ReadonlySet<string>;
        /**
         * 严格挂载（默认 false = 老口径，保持老调用点逐字不变）。
         * 传 true 时：没有专属列不再「整类全挂」而是扫整行文字；角色 / 道具 / 站位取消「唯一候选兜底」；每类限量。
         * 场景：仅一张上游场景图时仍允许唯一候选兜底（名字差再大也直接用）。
         */
        strict?: boolean;
    },
): ScriptRowAssetCandidate[] {
    if (!row || !assets.length) return [];
    const strict = options?.strict === true;
    const grouped = new Map<ScriptAssetRole, ScriptRowAssetCandidate[]>();
    for (const asset of assets) {
        const role = resolveScriptAssetRole(asset.role);
        const list = grouped.get(role);
        if (list) list.push(asset);
        else grouped.set(role, [asset]);
    }
    // 输出按档位排一遍：调用方拿到就是「角色 → 场景 → 道具 → 站位」的顺序。
    const orderedRoles = orderScriptRefIds([...grouped.keys()], (role) => role);
    /** 整行文字只算一次（strict 下「没有专属列」那几类共用）。 */
    let rowHaystack: string | null = null;
    const wholeRowHaystack = () => {
        if (rowHaystack === null) rowHaystack = scriptRowAllTextHaystack(row);
        return rowHaystack;
    };
    const out: ScriptRowAssetCandidate[] = [];
    for (const role of orderedRoles) {
        // `audio` 不是图片资产；真混进来也一句不连（音频只连视频节点，走 `audioRefs` 那条路）。
        if (role === "audio") continue;
        const rawList = grouped.get(role) || [];
        // 同名资产只认**一个画布节点**（用户 2026-12-31 报障：画布上重复导入 / 重复生成的两张同名图
        // 被自动链接全连进来 → subject_definitions 出现重复人名、第二个同名还锁到错图）。
        // 按身份键去重、保留最先连进来的那张；不同造型（叶辰@便服 / 叶辰@校服）身份键不同，照常各留一张。
        const list: ScriptRowAssetCandidate[] = [];
        const seenIdentities = new Set<string>();
        for (const candidate of rawList) {
            const key = scriptAssetIdentityKey(candidate.title);
            if (key && seenIdentities.has(key)) continue;
            if (key) seenIdentities.add(key);
            list.push(candidate);
        }
        const limit = strict ? Math.max(0, SCRIPT_ASSET_MOUNT_LIMITS[role] || 0) : Number.POSITIVE_INFINITY;
        if (!limit) continue;
        if (!hasScriptAssetRoleColumn(role, options?.preset, options?.extras)) {
            // 没有这一类列：auto 维持「整类全连」；strict 只能拿整行文字当依据 ——
            // 典型就是 storyboard 预设（没有角色列，人写在「主体动作 / 画面描述」里），
            // 老口径会把**上游每一张角色图**都连到每一镜，一镜挂十几张。
            if (!strict) {
                out.push(...list.slice(0, limit));
                continue;
            }
            const haystack = wholeRowHaystack();
            if (!haystack) continue;
            out.push(...list.filter((asset) => hasScriptAssetTitleMention(haystack, asset.title)).slice(0, limit));
            continue;
        }
        const { names, texts } = scriptRowAssetRoleTexts(row, role, options);
        if (!names.length && !texts.length) continue;
        const haystack = texts.map((text) => normalizeScriptAssetMatchText(text)).join("\n");
        const matched = list.filter((asset) => {
            const title = normalizeScriptAssetMatchText(asset.title);
            if (!title) return false;
            if (names.some((name) => storyScriptAssetNameSimilarity(name, asset.title) >= STORY_SCRIPT_ASSET_MATCH_THRESHOLD)) return true;
            if (!haystack) return false;
            return hasScriptAssetTitleMention(haystack, asset.title);
        });
        if (matched.length) out.push(...matched.slice(0, limit));
        // 「只有一张候选就兜底挂上」：
        //  - auto：所有分类都保留（老口径）；
        //  - strict：只给**场景**留 —— 用户 2026-12-10：链了一张场景图、表里场景名跟图名差很多时，
        //    直接用这张场景图；多张场景图 / 名字相近仍只走上面的相似名匹配。
        // 角色 / 道具 / 站位在 strict 下仍不兜底：宁可不挂，也不把不相干的图塞进去。
        else if (list.length === 1 && (!strict || role === "scene")) out.push(list[0]);
    }
    return out;
}

/**
 * 每个分类能从分镜表里取到的「描述」列（由 `SCRIPT_ASSET_COLUMN_SPECS` 派生，改列只改上面一处）。

 * - `character`：两张角色卡（角色1/角色描述1、角色2/角色描述2）；
 * - `scene`：场景（名字，充当标题）+ 场景描述（提示词）；
 * - `prop`：道具（名字）+ 道具描述；
 * - `blocking`：人物站位（只有描述，没有单独的名字列）；
 * - `audio`：不参与「按描述生成」（生成 tab 走的是生图链路），故为空数组。
 *   （storyboard 预设没有角色列时，取值自然为空串，无需按预设分支。）
 */
const SCRIPT_ASSET_DESCRIPTION_COLUMNS: Record<ScriptAssetRole, Array<{ columnKey: string; nameKey?: string; textKeys: string[] }>> = (() => {
    const out: Record<ScriptAssetRole, Array<{ columnKey: string; nameKey?: string; textKeys: string[] }>> = { character: [], scene: [], prop: [], blocking: [], audio: [] };
    // ⚠️ `columnKey` 必须一起带上：批量生成完要把图**挂回具体的资产格位**（`scriptCellAssets`），
    // 只按分类算标题是不够的 —— 得知道这个标题是从哪一列来的（角色1 / 角色2 都是 character）。
    for (const [columnKey, spec] of Object.entries(SCRIPT_ASSET_COLUMN_SPECS)) out[spec.role].push({ columnKey, nameKey: spec.nameKey, textKeys: spec.textKeys });
    return out;
})();

/**
 * 某个分类的资产在表里的**具体格位**：`{ 镜号, 资产列, 标题, 名字 }`。
 *
 * 与 `collectScriptAssetPromptCandidates` 用**同一份**列规格、同一套标题口径（`名字 || 描述前 24 字`），
 * 所以两边算出来的 `title` 一定相等 —— 批量生成完就能拿它把图挂回每一格
 * （`scriptCellAssets` 精准指定 + `scriptNameLocks` 按名字兜底），而不是只连一根线躺在脚本节点旁边。
 *
 * `name` 是这个格子里的**资产名**（人物站位 / 自建列没有名字列 → 空串），只有它有值才配按名字上锁。
 */
export type ScriptAssetCellTarget = { shotNo: number; columnKey: string; title: string; name: string };

/** `collectScriptAssetCellTargets` 的选项（口径同 `ScriptAssetPromptCandidateOptions`）。 */
export type ScriptAssetCellTargetOptions = {
    /**
     * 道具**不做重要性收口**：只出现 1 镜的道具也照样给出格位。
     * 只给参考图挂载（`matchScriptAssetReferences` / `buildScriptAssetBatchMounts`）用 ——
     * 用户连进来的产品图命中一件单镜道具时，图必须挂得上去，否则那张图等于白给。
     */
    allProps?: boolean;
};

export function collectScriptAssetCellTargets(role: unknown, rows?: readonly StoryScriptRow[] | null, options: ScriptAssetCellTargetOptions = {}): ScriptAssetCellTarget[] {
    const specs = SCRIPT_ASSET_DESCRIPTION_COLUMNS[resolveScriptAssetRole(role)];
    if (!specs.length || !rows?.length) return [];
    const multiNameRole = isMultiNameAssetRole(role);
    const propRole = resolveScriptAssetRole(role) === "prop";
    /** 道具：跨镜整合 + 重要性收口都看这一份计划（两条入口共用一个函数，别各算一份）。 */
    const propPlan = propRole ? planScriptPropAssets(rows, specs) : null;
    const propFrequency = propPlan ? propPlan.shotsByRaw : null;
    const out: ScriptAssetCellTarget[] = [];
    rows.forEach((row, index) => {
        const shotNo = Math.round(Number(row.shot_no)) || index + 1;
        for (const spec of specs) {
            const name = spec.nameKey ? storyScriptCellText(row[spec.nameKey]) : "";
            const text = joinStoryScriptPromptParts(spec.textKeys.map((key) => storyScriptCellText(row[key])));
            /**
             * 有名字列（角色 / 场景 / 道具）而名字是空 /「无」→ **这一格没有资产**，绝不能拿描述冒充标题。
             *
             * 用户 2026-12-04 报障：角色列写着「无」却挂上角色缩略图。根因是模型常在 `character_2=无`
             * 时仍填 `character_description_2`，旧逻辑 `title = name || text.slice(0, 24)` 把描述前缀
             * 当成资产名，参考图一对上就把图写进 `scriptCellAssets`——表上就出现「无 + 角色图」。
             * 没有名字列的站位等仍可用描述当 title。
             */
            if (spec.nameKey && !name) continue;
            /**
             * 一格写了多个资产（角色 / 道具都算）→ **每个资产各占一个格位**。
             *
             * 群体镜头在表里只有一个 `character_1` 格，但它挂着 5 个人；道具格同理，一格可能写着
             * `宁宁的智能手机、佳佳的智能手机、川晓遥的浅棕色单肩挎包`——三件道具。批量 / 一键生图的图要
             * **逐个**挂回这一格（`scriptCellAssets` 的值本来就是 id 数组，一格挂多张是合法状态）。
             * 不拆的话这 5 个人 / 3 件道具只会得到一张「合照卡 / 一堆道具堆在一起」的图，
             * 后面铺链路也认不出谁是谁（用户 2026-11-08 第 19 条报障）。
             */
            const splitNames = multiNameRole && name ? splitScriptAssetNames(name) : [];
            /**
             * 道具走**独立分支**，两条收口叠在一起（用户 2026-11-11 第 03 条）：
             *  ① 一格之内：`pickScriptPropAssetNames` 把零件并回主体 + 最多 `SCRIPT_PROP_ASSET_LIMIT` 件；
             *  ② 跨镜之间：`planScriptPropAssets` 把同一件道具的多种写法收敛成一个代表名、
             *     再把「只出现 1 镜的一次性道具」整件剔掉（不单独出图）。
             * `title` 用代表名（建节点 / 去重 / 挂格都用它），`name` 仍是格子里那种写法 ——
             * 资产锁（`scriptNameLocks`）是按**格子原文**查的，写代表名会让 `面碗` 那一格查不到锁。
             */
            if (propRole && propPlan && name) {
                const picked = options.allProps ? mergeScriptPropPartNames(splitNames) : pickScriptPropAssetNames(splitNames, propFrequency);
                for (const one of picked) {
                    const titles = options.allProps ? [propPlan.titleByRaw.get(one) || one] : resolveScriptPropAssetTitles(propPlan, [one]);
                    for (const title of titles) out.push({ shotNo, columnKey: spec.columnKey, title, name: one });
                }
                continue;
            }
            const names = splitNames;
            if (names.length > 1) {
                for (const one of names) out.push({ shotNo, columnKey: spec.columnKey, title: one, name: one });
                continue;
            }
            const title = name || text.slice(0, 24);
            const prompt = text || name;
            if (!title || !prompt) continue;
            out.push({ shotNo, columnKey: spec.columnKey, title, name });
        }
    });
    return out;
}

/**
 * 从分镜表里抽某一类资产的描述候选，供资产对话框一键填入生图提示词。
 * 按「标题」去重并保留首次出现顺序（同一角色在多镜里重复出现只留一条）。
 *
 * ⚠️ 资产描述「只在首现镜写全」之后，后面几镜这一格是空的 —— 这里**按名字去重而不是按
 * 「名字 + 描述」**，否则同一个角色会冒出「名字 / 完整描述」和「名字 / 只有名字」两条候选，
 * 而且顺序靠后的那条描述还是残缺的。万一先出现的是空描述（手改过的表），后来补上的描述会覆盖回去。
 */
/**
 * `collectScriptAssetPromptCandidates` 的选项。
 */
export type ScriptAssetPromptCandidateOptions = {
    /**
     * 道具**不做重要性收口**：表里写过的每一件道具都返回（只做跨镜/同格写法归并），
     * 不再按「出现 ≥2 镜」过滤。
     *
     * 只给**参考图挂载**用（`matchScriptAssetReferences`）：它要认的是「分镜表里写过的所有道具名」，
     * 与「这件道具值不值得单独出一张资产图」完全无关 —— 用收口后的清单会让只在 1 镜出现的道具
     * 认不到用户连进来的产品图（图白给，那件道具还会照旧被生图）。
     */
    allProps?: boolean;
};

/**
 * 造型签名补进提示词：`叶辰@校服` 的角色描述如果没写「校服」两个字，生出来的图看不出换装，
 * 等于白拆一个资产。名字带 `@造型` 且提示词里一次都没出现造型词时，把造型词补在最前面
 * （`校服造型 · 原描述`）；提示词本来就写了造型词 → **一个字都不动**（用户写的描述最优先）。
 */
function withScriptAssetVariantHint(title: string, prompt: string): string {
    const variant = splitScriptAssetVariant(title);
    const word = variant.variant.trim();
    if (!variant.explicit || !word) return prompt;
    const body = String(prompt ?? "");
    if (body.includes(word)) return body;
    return body.trim() ? `${word}造型 · ${body.trim()}` : `${word}造型`;
}

export function collectScriptAssetPromptCandidates(
    role: unknown,
    rows?: readonly StoryScriptRow[] | null,
    options: ScriptAssetPromptCandidateOptions = {},
): ScriptAssetPromptCandidate[] {
    const specs = SCRIPT_ASSET_DESCRIPTION_COLUMNS[resolveScriptAssetRole(role)];
    if (!specs.length || !rows?.length) return [];
    const multiNameRole = isMultiNameAssetRole(role);
    const propRole = resolveScriptAssetRole(role) === "prop";
    /** 道具：跨镜整合 + 重要性收口（与 `collectScriptAssetCellTargets` 同一份计划）。 */
    const propPlan = propRole ? planScriptPropAssets(rows, specs) : null;
    const propFrequency = propPlan ? propPlan.shotsByRaw : null;
    const out: ScriptAssetPromptCandidate[] = [];
    /**
     * 道具的提示词按**代表名**归并：同一件道具在 A 镜写全了描述、B 镜只写了名字，
     * 候选里只能有一条、而且必须是描述最全的那条（以前按写法各出一条 → 同一件道具出 2~3 张图）。
     * Map 的插入顺序 = 表里首次出现顺序，所以最后按它 push 就保住了「与表一致的顺序」。
     */
    const propPromptByTitle = new Map<string, { prompt: string; detailed: boolean }>();
    const seen = new Map<string, number>();
    /** 按标题去重 + 「只剩名字 → 有真描述就升级」的唯一入口（单名字 / 多名字两条路共用）。 */
    const upsert = (title: string, prompt: string, meaningful: boolean) => {
        // 🔴 去重键必须归一（空白 / 全角空格），否则「叶辰」与「叶辰 」会各生一张。
        // 展示标题仍用首次出现的原文，方便和表里格子对得上。
        const key = scriptNameLockName(title) || String(title || "").trim();
        if (!key) return;
        const existing = seen.get(key);
        if (existing !== undefined) {
            // 已经有这一条了：只在「之前只剩名字、这次有真描述」时升级，别把完整描述换掉。
            if (meaningful && (out[existing].prompt === out[existing].title || out[existing].prompt === key)) {
                out[existing] = { title: out[existing].title, prompt };
            }
            return;
        }
        seen.set(key, out.length);
        out.push({ title: String(title || "").trim() || key, prompt });
    };
    for (const row of rows) {
        for (const spec of specs) {
            const name = spec.nameKey ? storyScriptCellText(row[spec.nameKey]) : "";
            const text = joinStoryScriptPromptParts(spec.textKeys.map((key) => storyScriptCellText(row[key])));
            // 与 `collectScriptAssetCellTargets` 同口径：有名字列却写着空 /「无」→ 不产出候选，
            // 否则描述前缀会冒充资产名，参考图挂载 / 批量生图都会往「无」格塞图。
            if (spec.nameKey && !name) continue;
            /**
             * 一格多值 → **逐个一条候选**（`苏晚、阿杰、小雨` 出三条；`宁宁的智能手机、佳佳的智能手机` 出两条）。
             *
             * 提示词优先级：这个资产在别处的首现描述（最完整）→ 本格里按名字分条的那一句 → 本格整段描述
             * → 名字本身。绝不把「一群人的描述」整段塞给某一个人（那样五张角色卡会长一样），
             * 也绝不把「四件道具」当成一条去生一张「道具全家福」（用户 2026-11-08 第 19 条报障）。
             */
            if (propRole && propPlan && name) {
                /**
                 * ① 一格之内：零件并回主体 + 最多 `SCRIPT_PROP_ASSET_LIMIT` 件（按跨镜频次排序）。
                 * ⚠️ `options.allProps`（只给参考图挂载用）时**连一格 3 件的上限也不收**：
                 * 一格写了 10 件、用户连进来的图正好是第 8 件，照样要认得出。
                 */
                const picked = options.allProps ? mergeScriptPropPartNames(splitScriptAssetNames(name)) : pickScriptPropAssetNames(splitScriptAssetNames(name), propFrequency);
                for (const one of picked) {
                    // ② 跨镜之间：收敛到代表名；不在 keep 里（只出现 1 镜的一次性道具）直接不生成
                    const titles = options.allProps ? [propPlan.titleByRaw.get(one) || one] : resolveScriptPropAssetTitles(propPlan, [one]);
                    if (!titles.length) continue;
                    const title = titles[0];
                    const own = findStoryScriptAssetDescription(rows, spec, one, row) || pickScriptNamedDescription(text, one);
                    const prompt = own || one;
                    const detailed = Boolean(own);
                    const prev = propPromptByTitle.get(title);
                    // 都有真描述时取更长的那条（更具体的材质 / 状态能画出更准的图）；只剩名字的一条随时让位。
                    if (!prev) propPromptByTitle.set(title, { prompt, detailed });
                    else if (detailed && (!prev.detailed || prompt.length > prev.prompt.length)) propPromptByTitle.set(title, { prompt, detailed });
                }
                continue;
            }
            if (multiNameRole && name) {
                const splitNames = splitScriptAssetNames(name);
                if (splitNames.length > 1) {
                    for (const one of splitNames) {
                        const own = findStoryScriptAssetDescription(rows, spec, one, row) || pickScriptNamedDescription(text, one);
                        upsert(one, own || one, Boolean(own));
                    }
                    continue;
                }
            }
            const title = name || text.slice(0, 24);
            const prompt = text || name;
            if (!title || !prompt) continue;
            upsert(title, prompt, hasMeaningfulAssetDescription(text));
        }
    }
    for (const [title, entry] of propPromptByTitle) out.push({ title, prompt: entry.prompt });
    // 造型签名补进提示词（换装区分，见 `withScriptAssetVariantHint`）：没写造型词的那条补在最前面。
    return out.map((item) => ({ ...item, prompt: withScriptAssetVariantHint(item.title, item.prompt) }));
}

/**
 * 某一镜某一资产列的生成候选：拿**这一行**的这一列（名字）+ 配对描述列当提示词。
 *
 * 与 `collectScriptAssetPromptCandidates`（按分类跨全表汇总、去重）的差别：这里只取一镜一列，
 * 所以「第 3 镜的场景」生成出来的提示词就是第 3 镜那一条，不会串到别的镜头去。
 * 该列在预设里不存在、或这一行这一列本来就是 `无` → 返回 `null`（调用方按「没有可填的候选」处理）。
 */
export function collectScriptCellPromptCandidate(
    columnKey: unknown,
    row?: StoryScriptRow | null,
    extras?: readonly StoryScriptExtraColumn[] | null,
    rows?: readonly StoryScriptRow[] | null,
): ScriptAssetPromptCandidate | null {
    if (typeof columnKey !== "string" || !row) return null;
    // 自建资产列：这一格本身就是「名字 + 描述」二合一，所以名字和提示词都取同一个格子的文字。
    const extra = extras?.find((item) => item.key === columnKey);
    const spec = extra ? { role: extra.role, nameKey: columnKey, textKeys: [columnKey] } : SCRIPT_ASSET_COLUMN_SPECS[columnKey];
    if (!spec) return null;
    const name = spec.nameKey ? storyScriptCellText(row[spec.nameKey]) : "";
    const text = joinStoryScriptPromptParts(spec.textKeys.map((key) => storyScriptCellText(row[key])));
    // 名字列是空 /「无」→ 这一格没有可生成的资产（别拿描述冒充，见 `collectScriptAssetCellTargets`）。
    if (spec.nameKey && !name) return null;
    // 「资产描述只在首现镜写全」之后，后面几镜这一格是空的 —— 直接拿名字当提示词去生图，
    // 出来的角色会走样。这里回填**全表首现镜**的描述（见 `findStoryScriptAssetDescription`）。
    const inherited = !text && !extra && spec.nameKey ? findStoryScriptAssetDescription(rows, spec, name, row) : "";
    const title = name || text.slice(0, 24);
    const prompt = text || inherited || name;
    if (!title || !prompt) return null;
    return { title, prompt };
}

/**
 * 「同名资产的描述只在首现镜写全，后面几镜留空」—— 用户 2026-10-23 的提速诉求。
 *
 * 三处共用同一套口径，缺一处就会露馅：
 *  1. **提示词侧**：`STORY_SCRIPT_ASSET_DEDUPE_SYSTEM_OVERRIDE` 追加进 system，让模型别重复写
 *     （这才是真省时间的那一步：输出短了，生成就快）；
 *  2. **解析后归一化** `dedupeStoryScriptAssetDescriptions`：模型不听话时兜底，把重复描述清空
 *     （幂等，反复跑结果一样）；
 *  3. **显示占位** `buildStoryScriptAssetDescriptionHints` + **单格回填**
 *     `findStoryScriptAssetDescription`：表格看着不漏、逐格「AI 生成」还能拿到首现镜的描述。
 *
 * ⚠️ 只动**描述列**，名字列（角色1 / 角色2 / 场景 / 道具）永远每镜必填 ——
 * 图位、资产锁、铺链路全靠名字匹配（`matchStoryScriptRowAssets` / `scriptShotPreciseAssetRefs`）。
 */
function scriptAssetDescriptionSpecs(preset?: StoryScriptPresetId | string | null) {
    const columns = new Set(getStoryScriptPreset(preset).columns.map((column) => column.key));
    return Object.entries(SCRIPT_ASSET_COLUMN_SPECS)
        .filter(([, spec]) => Boolean(spec.nameKey) && columns.has(String(spec.nameKey)))
        .map(([columnKey, spec]) => ({ columnKey, nameKey: String(spec.nameKey), textKeys: spec.textKeys }));
}

/** 描述「写了东西」——空串与「无」都算没写（`无` 是「这一镜没有这个资产」，不该当首现镜的描述）。 */
function hasMeaningfulAssetDescription(value: string): boolean {
    const text = value.trim();
    return Boolean(text) && text !== "无";
}

function readStoryScriptAssetDescription(row: StoryScriptRow, textKeys: readonly string[]): string {
    return joinStoryScriptPromptParts(textKeys.map((key) => storyScriptCellText(row[key]))).trim();
}

/**
 * 整格名字（可能一格多名字 / 群像）的「资产身份组合键」：逐名取 `scriptAssetIdentityKey`
 * （造型感知：`叶辰（校服）` → `叶辰|校服`），去重排序拼接。
 *
 * 🔴 为什么不能用 `normalizeScriptAssetMatchText` 直接归一整格（2026-11-23 用户报障）：
 * 它会把括号与 `、` 一起剥掉 —— `叶辰（校服）` 和 `叶辰（便服）` 归一后**都是 `叶辰`**，
 * `叶辰（校服）、苏晚` 和 `叶辰（便服）、苏晚` 也是同一个键 → 描述去重层把第二套及后面
 * 造型 / 换装后的群像描述**确定性清空**（用户看到「第二套及后面的服装没有资产提示词」）。
 * 组合键换造型 / 换成员就变 —— 只有「名字组合与造型完全相同」的重复出现才算同一资产。
 */
function scriptAssetIdentityComboKey(value: unknown): string {
    const text = storyScriptCellText(value);
    if (!text) return "";
    const keys = splitScriptAssetNames(text)
        .map((name) => scriptAssetIdentityKey(name))
        .filter(Boolean);
    return Array.from(new Set(keys)).sort().join("\u0001");
}

/** 这一格的名字里有没有「这个身份」：逐名按造型感知的身份键比较
 * （`叶辰（便服）` 的描述不会串到 `叶辰（校服）` 的格子上；裸名只匹配裸名 —— 与
 * `scriptAssetVariantGate`「裸名与造型名不互通」的口径一致）。 */
function scriptCellHasAssetName(value: unknown, identityWanted: string): boolean {
    if (!identityWanted) return false;
    const text = storyScriptCellText(value);
    if (!text) return false;
    return splitScriptAssetNames(text).some((name) => scriptAssetIdentityKey(name) === identityWanted);
}

/** 找「同一身份资产」的首现描述：优先这一镜之前（按镜号），没有再退到全表（顺序反了也能救回来）。
 *  名字按造型感知的身份键匹配（见 `scriptAssetIdentityKey`）—— `叶辰（便服）` 查不到
 *  `叶辰（校服）` 的描述，宁可空着也不把校服卡套到便服头上。 */
export function findStoryScriptAssetDescription(
    rows: readonly StoryScriptRow[] | null | undefined,
    spec: { nameKey?: string; textKeys: readonly string[] },
    name: string,
    current?: StoryScriptRow | null,
): string {
    const wanted = scriptAssetIdentityKey(name);
    const nameKey = spec.nameKey;
    if (!wanted || !nameKey) return "";
    const currentShot = Number(current?.shot_no) || 0;
    const matches = (rows || [])
        .filter((row) => row && scriptCellHasAssetName(row[nameKey], wanted))
        .sort((left, right) => (Number(left.shot_no) || 0) - (Number(right.shot_no) || 0));
    const earlier = currentShot ? matches.filter((row) => (Number(row.shot_no) || 0) < currentShot) : matches;
    for (const row of [...earlier, ...matches]) {
        const text = readStoryScriptAssetDescription(row, spec.textKeys);
        if (!hasMeaningfulAssetDescription(text)) continue;
        // 多名字格的描述是按 `名字：外观｜名字：外观` 分条写的 → 只取这个人的那一条，
        // 整串拿去当角色卡一定会串味（其他角色的外观会跑到这张图上）。
        const own = pickScriptNamedDescription(text, name);
        return own || text;
    }
    return "";
}

/** 分镜表里最容易整段复述的文字列。对白按原文保留，不参与句级去重。 */
export const STORY_SCRIPT_REPEAT_COLLAPSE_KEYS = [
    "visual_description",
    "key_visual",
    "character_action",
    "blocking",
    "blocking_detail",
    "shot_prompt",
    "video_motion_prompt",
    "camera_movement",
    "scene_description",
    "style_prompt",
] as const;

function normalizeStoryScriptRepeatKey(text: string): string {
    return text.replace(/[\s，,。．.；;：:、！!？?（）()［］[\]“”"'‘’《》〈〉【】\-—－·]/g, "").toLowerCase();
}

/** 按句号 / 分号 / 换行切开，标点留在句尾，拼回去不会把两句粘成一句。 */
function splitStoryScriptRepeatSentences(text: string): string[] {
    const parts = text.match(/[^。！？；;\n]+[。！？；;]?|\n+/g);
    return parts && parts.length ? parts : [text];
}

/**
 * 同一短语紧挨着连写多遍时只留一遍。
 * 例：`特写落在其右侧` 连写 9 次，或 `与衣摆。` 连写 9 次。
 * 只收「立刻重复」：`一步一步` 这种两字两遍不动；带句读的短尾巴连写两遍也收。
 */
export function collapseImmediateRepeatedPhrases(value: unknown): string {
    const text = typeof value === "string" ? value : value == null ? "" : String(value);
    // 2 字短语连写 2 遍最短 4 字（「画面画面」），不能再用 <8 把这类短退化放过。
    if (text.length < 4) return text;
    let current = text;
    // 分层折叠：先收内部短重复（「凯哥凯哥凯哥」「占画面右侧占画面右侧」），
    // 再把压扁后的循环块当整体收一遍（「凯哥面部占画面右侧占画面」×N）。
    // 每轮至少消掉一层，8 轮足够覆盖多代嵌套退化且保持幂等。
    for (let guard = 0; guard < 8; guard += 1) {
        const next = collapseImmediateRepeatedPhrasesOnce(current);
        if (next === current) break;
        current = next;
    }
    // 退化波浪叠加：「木柜沉在暗部。木柜沉在左侧木柜沉在暗部。」——
    // 后句只是把前句又重复了一遍并在前面多贴了半截。只合并紧邻且「较长句以较短句结尾」的一对，
    // 不碰跨句全局去重，也不碰共享前缀的合法递进句。
    // 最后收「长锚点波浪复读」（如「汪姐在画面右侧门内蹲着」整段反复黏连），按行、保护 `<d>`。
    return collapseLongAnchorRepetition(collapseAdjacentOverlappingSentences(current));
}

/**
 * 收敛站位 / 「开场静态」里的「短方位残片反复」（2027-01-02）。
 *
 * 🔴 与 `collapseLongAnchorRepetition`（≥8 字连续子串）互补：LLM 生成长站位时会把
 * 「货架靠后墙」「店内一侧不在画内」「头转向画面左后方」这类 3~14 字方位短句隔几句
 * 又原样贴一遍，还夹着「轴线仍为。」「门、仍在画面右侧。」这种无主残句 ——
 * 长锚点阈值够不到、紧邻叠字也不挨着，于是全部漏进 AB 镜「开场静态」。
 *
 * 做法：按行、按句读切分，只对「命中空间底子/方位词且归一化后完全相同」的**短分句**
 * 去重（保留首现），并删掉独立成句的悬空残片（如「轴线仍为。」）。
 * 只动空间底子类短方位残片，不碰「身体朝右 / 脸朝左」这类人物姿态（两个角色可能合法相同），
 * 也不碰对白与长叙事句，避免误伤合法分镜描述。
 */
const STANDING_FRAGMENT_TOKEN =
    /画面|轴线|仍在|一侧|不在画内|虚焦|前景|后景|货架|靠后墙|柜台|布门帘|门窗|门槛|街面|机位|站位|背景/;
/** 无主 / 无宾语的半截残句，独立成句时直接删。 */
const DANGLING_STANDING_FRAGMENT = /^(?:轴线仍为|仍在|门、仍在画面右侧)$/;

export function collapseStandingFragmentRepeats(value: unknown): string {
    const text = typeof value === "string" ? value : value == null ? "" : String(value);
    if (text.length < 8) return text;
    let changed = false;
    const out = text
        .split("\n")
        .map((line) => {
            // 按句读切分，标点留在片段尾，拼回去不粘连。
            const parts = line.match(/[^。！？；;，,]+[。！？；;，,]?|\s+/g);
            if (!parts || parts.length < 2) return line;
            const seen = new Set<string>();
            const kept: string[] = [];
            for (const part of parts) {
                if (/^\s+$/.test(part)) {
                    kept.push(part);
                    continue;
                }
                const punct = part.match(/[。！？；;，,]$/)?.[0] || "";
                const core = punct ? part.slice(0, -1) : part;
                const key = normalizeStoryScriptRepeatKey(core);
                // 悬空残句独立成句（句尾是句号/分号，不是逗号半截）→ 直接删。
                if (DANGLING_STANDING_FRAGMENT.test(key) && /^[。！？；;]?$/.test(punct)) {
                    changed = true;
                    continue;
                }
                // 短方位残片：3~14 字 + 命中空间底子词 + 同段内已出现过 → 丢掉后续重复。
                const isFragment = key.length >= 3 && key.length <= 14 && STANDING_FRAGMENT_TOKEN.test(core);
                if (isFragment && seen.has(key)) {
                    changed = true;
                    continue;
                }
                if (isFragment) seen.add(key);
                kept.push(part);
            }
            const rebuilt = kept.join("");
            if (rebuilt !== line) changed = true;
            return rebuilt;
        })
        .join("\n");
    if (!changed) return text;
    return out
        .replace(/([，,、；;。])\s*\1+/g, "$1")
        .replace(/[，,、]+\s*(?=[。；;])/g, "")
        .replace(/。{2,}/g, "。");
}

/**
 * 收敛「长锚点波浪复读」（2027-01-01，第 4 套 / AB 镜「开场静态」段落级重复）。
 *
 * 🔴 与上层的紧邻叠字不同：LLM 生成长站位描述时会把「汪姐在画面右侧门内蹲着」
 * 「老李并排在画面左侧街边」这类 8~14 字锚点反复吐出，且每次还夹着错位残片
 *（「蹲着侧」「店门回」「面箱画」），彼此不是紧邻相同的连续子串，前面的短折叠全部失效。
 *
 * 做法：忽略标点，找**同一段内出现 ≥2 次的最长连续子串**，保留首现、删掉后续出现，
 * 迭代收敛到没有 ≥MIN 的重复子串。只在**单段正文**调用（AB 镜 lockProse 每段一次），
 * 天然不跨 opening/summary/detailed 各段；`<d>` 台词整段跳过。合法叙事极少出现
 * 8 字以上连续短语原样复现两遍，故误伤风险很低。
 */
const LONG_ANCHOR_MIN = 8;
const LONG_ANCHOR_CHAR = /[\s，,。．.；;：:、！!？?（）()［］[\]“”"'‘’《》〈〉【】\-—－·]/;
const AB_DIALOGUE_TAG = /<d\b[^>]*>[\s\S]*?<\/d>/gi;
/** 内联资产锁是标记不是正文，当断点：避免把「陶乐俭（@图片6）说」黏成假锚点误删说话人。 */
const LONG_ANCHOR_LOCK_SPLIT = /(（@(?:图片|参考音频)\s*\d+）)/;

export function collapseLongAnchorRepetition(value: unknown): string {
    const text = typeof value === "string" ? value : value == null ? "" : String(value);
    if (text.length < LONG_ANCHOR_MIN * 2 + 2 || text.length > 4000) return text;
    // `<d>[Chinese] … </d>` 台词是台词原文，整段跳过，一个字都不动；
    // 非台词段再按行分别收敛，绝不让「开场静态」正文与下一行的 castLine 跨行相遇。
    let out = "";
    let cursor = 0;
    for (const match of text.matchAll(AB_DIALOGUE_TAG)) {
        const start = match.index ?? 0;
        out += collapseLongAnchorLines(text.slice(cursor, start));
        out += match[0];
        cursor = start + match[0].length;
    }
    return out + collapseLongAnchorLines(text.slice(cursor));
}

function collapseLongAnchorLines(chunk: string): string {
    return chunk
        .split("\n")
        .map((line) => collapseLongAnchorChunk(line))
        .join("\n");
}

function collapseLongAnchorChunk(chunk: string): string {
    // 资产锁按原位切段、各段独立收敛，绝不跨 `（@图片N）` 黏出假锚点，也不挪动锁的位置。
    const parts = chunk.split(LONG_ANCHOR_LOCK_SPLIT);
    if (parts.length > 1) {
        return parts
            .map((part, i) => (i % 2 === 0 ? collapseLongAnchorPlain(part) : part))
            .join("");
    }
    return collapseLongAnchorPlain(chunk);
}

function collapseLongAnchorPlain(chunk: string): string {
    let working = chunk;
    for (let round = 0; round < 20; round += 1) {
        // 归一化串 + 每个归一化字符对应的原文下标，便于精确删除原文区间。
        const rawIndex: number[] = [];
        let norm = "";
        for (let i = 0; i < working.length; i += 1) {
            const ch = working.charAt(i);
            if (LONG_ANCHOR_CHAR.test(ch)) continue;
            norm += ch.toLowerCase();
            rawIndex.push(i);
        }
        if (norm.length < LONG_ANCHOR_MIN * 2) break;
        const hit = longestRepeatedSubstring(norm, LONG_ANCHOR_MIN);
        if (!hit) break;
        const from = rawIndex[hit.next];
        const to = rawIndex[hit.next + hit.len - 1] + 1;
        working = working.slice(0, from) + working.slice(to);
    }
    // 删锚点后可能新暴露紧邻叠字（「蹲着侧侧」）或孤立标点（「、，。」），收干净但不动正常句读。
    // 只跑短折叠、不再调长锚点，避免递归；长锚点迭代本身已收敛。
    // 只有这一段真的删过重复锚点（working !== chunk）才放宽短叠字判定：
    // 长锚点删除会把「蹲着侧在画面右侧门内蹲着侧」这类接缝拼成「蹲着蹲着侧侧」，
    // 其中「蹲着蹲着」是 2 字单元连写 2 遍，却被通用白名单的「X着/了/过」
    // 当成「看着看着」放过。已确认退化的行里收紧这一条，干净行（「看着看着」）零影响。
    const relaxed = working !== chunk;
    let cleaned = working;
    for (let guard = 0; guard < 4; guard += 1) {
        const next = collapseImmediateRepeatedPhrasesOnce(cleaned, relaxed);
        if (next === cleaned) break;
        cleaned = next;
    }
    return cleaned
        .replace(/([，,、；;。])\s*\1+/g, "$1")
        .replace(/[，,、]+\s*(?=[。；;])/g, "")
        .replace(/。{2,}/g, "。");
}

/** 找归一化串中出现 ≥2 次的最长连续子串（≥minLen），返回首现与重复次数的起点。 */
function longestRepeatedSubstring(
    norm: string,
    minLen: number,
): { start: number; len: number; next: number } | null {
    const n = norm.length;
    let best: { start: number; len: number; next: number } | null = null;
    for (let i = 0; i <= n - minLen; i += 1) {
        const seed = norm.slice(i, i + minLen);
        const j = norm.indexOf(seed, i + minLen);
        if (j < 0) continue;
        let len = minLen;
        while (i + len < n && j + len < n && norm.charAt(i + len) === norm.charAt(j + len)) len += 1;
        if (!best || len > best.len) best = { start: i, len, next: j };
    }
    return best;
}

function collapseAdjacentOverlappingSentences(text: string): string {
    const parts = text.match(/[^。！？；;\n]+[。！？；;]?|\n+/g);
    if (!parts || parts.length < 2) return text;
    const kept: string[] = [];
    for (const part of parts) {
        if (/^\n+$/.test(part) || !kept.length) {
            kept.push(part);
            continue;
        }
        const prev = kept[kept.length - 1];
        if (/^\n+$/.test(prev)) {
            kept.push(part);
            continue;
        }
        const a = normalizeStoryScriptRepeatKey(prev);
        const b = normalizeStoryScriptRepeatKey(part);
        if (a.length >= 6 && b.length > a.length && b.endsWith(a)) {
            kept[kept.length - 1] = part; // 前句是后句后缀 → 留较长句
        } else if (!(b.length >= 6 && a.length > b.length && a.endsWith(b))) {
            kept.push(part); // 后句是前句后缀 → 丢掉；否则都留
        }
    }
    const result = kept.join("");
    return result || text;
}

function collapseImmediateRepeatedPhrasesOnce(text: string, relaxContinuative = false): string {
    let index = 0;
    let out = "";
    let changed = false;
    while (index < text.length) {
        const hit = findImmediatePhraseRepeat(text, index, relaxContinuative);
        if (!hit) {
            out += text.charAt(index);
            index += 1;
            continue;
        }
        out += hit.unit;
        index += hit.unit.length * hit.count;
        changed = true;
    }
    return changed ? out : text;
}

/**
 * 铺出来的视频提示词：收掉句内连写 / 单字结巴，再收掉整段里逐字重复的正文长句，
 * 最后去掉机位里紧挨着重复的视角。
 * `特写／平视，平视，固定镜头` → `特写／平视，固定镜头`。
 *
 * 🔴 2026-12-30：第 4 套（director）铺出的视频提示词里，模型常把整句「律师双右手把照片
 * 甩在案面上。」隔几句又原样贴一遍，且「轴线仍为…」多次复述。紧邻折叠只管挨在一起
 * 的重复，管不到隔句复现，所以这里对**正文长句**做一次全局去重；结构行（资产锁定、
 * 合规后缀、镜标题、人物站位、时长/景别标签等）一律原样保留、不参与去重，避免破坏多镜块。
 */
export function collapseLaidOutVideoPrompt(value: unknown): string {
    const text = collapseRepeatedLaidOutSentences(collapseImmediateRepeatedPhrases(value));
    return text
        .replaceAll("文字/UI/水印/Logo/角标/可读文字/真实UI/字幕/帽子/僧帽/斗笠/头巾", "文字/UI/水印/Logo/角标/可读文字/真实UI/字幕/")
        .replace(/(微俯|微仰|平视|仰视|俯视|仰拍|俯拍|平拍|过肩|航拍|贴地|顶拍|侧拍)，\1/g, "$1");
}

/** 结构行不参与铺视频提示词的逐句去重（这些行在多镜里语义独立，删掉会破坏块结构）。 */
const LAID_OUT_PROTECTED_LINE = /^\s*(【|\[|@图片|@参考音频|人物站位|多镜头连续片段|- \*\*|第\s*\d+\s*镜|\d+\.\s)/;

function collapseRepeatedLaidOutSentences(text: string): string {
    const parts = splitStoryScriptRepeatSentences(text);
    if (!parts || parts.length < 2) return text;
    const seen = new Set<string>();
    const kept: string[] = [];
    for (const part of parts) {
        if (/^\n+$/.test(part) || LAID_OUT_PROTECTED_LINE.test(part) || /@图片\d+/.test(part)) {
            kept.push(part);
            continue;
        }
        const key = normalizeStoryScriptRepeatKey(part);
        // 只收 >=10 字的正文长句：短句可能是合法的分镜术语，去重风险大于收益。
        if (key.length >= 10 && seen.has(key)) continue;
        if (key.length >= 10) seen.add(key);
        kept.push(part);
    }
    return kept.join("") || text;
}

/** 合法的单字 3+ 连拟声 / 笑声字（「哈哈哈哈哈」「咚咚咚」），不能当结巴收。 */
const LEGIT_REPEAT_CHAR = /[哈呵嘿嘻啧呜哇咚嗡嘀哗啦噜嘟砰啪嗒锵沙唰咯嗯唉哎呀哦呃]/u;

/**
 * 2~3 字短语紧挨连写 2 遍时，判断它是不是**合法叠词**（不能当退化收掉）。
 *
 * 🔴 2027-01-01：第 4 套（director）铺出的 AB 镜「开场静态」里，LLM 退化常是
 * 2~3 字短语连写 2 遍（「画面画面左侧」「店门口店门口店门外景」「汪姐的汪姐的小卖店」），
 * 旧规则要求短单元连写 ≥3 遍才收，于是这类 2 遍叠字全部漏网、原样落进提示词。
 * 这里用白名单保护真正的中文叠词，其余 2 遍连写一律当退化收成 1 遍。
 */
function isLegitShortRepeatUnit(unit: string, relaxContinuative = false): boolean {
    const chars = Array.from(unit);
    // 「一X」式 ABAB：一步一步 / 一点一点 / 一声一声 / 一张一张 / 看一看 / 想一想
    if (chars.length === 2 && chars[0] === "一") return true;
    if (chars.length === 3 && chars[0] === "一" && chars[2] === chars[0]) return true;
    // AA 两字叠字：慢慢 / 轻轻 / 静静 / 悄悄 / 缓缓 / 牢牢
    if (chars.length === 2 && chars[0] === chars[1]) return true;
    // 「X了 / X着 / X过」尾：看着看着 / 走着走着 / 说着说着。
    // 仅在已确认发生过长锚点删除的退化行里放宽（relaxContinuative）：那里「蹲着蹲着」
    // 是接缝残片而非持续体叠词；干净行仍保护合法持续体。
    if (!relaxContinuative && chars.length === 2 && /[了着过]/.test(chars[1])) return true;
    // 状态词 ABAB：雪白雪白 / 通红通红 / 漆黑漆黑 / 冰凉冰凉
    if (chars.length === 2 && /^(雪白|通红|漆黑|冰凉|滚烫|笔直|锃亮|金黄|碧绿|蔚蓝|火红|惨白|煞白|绯红|晶亮|透亮|明晃)$/.test(unit)) return true;
    return false;
}

function findImmediatePhraseRepeat(text: string, index: number, relaxContinuative = false): { unit: string; count: number } | null {
    // 单字连续 ≥4 遍几乎必是模型采样卡住的结巴（「右右右右」「抬抬抬抬」「双双双双双手」），
    // 收成 1 遍。放过 2 连合法叠词（「慢慢」「轻轻」「一步一步」）与 3 连拟声（「哈哈哈」）。
    const firstChar = text.charAt(index);
    if (/[\p{L}\p{N}]/u.test(firstChar) && !LEGIT_REPEAT_CHAR.test(firstChar)) {
        let charCount = 1;
        while (text.charAt(index + charCount) === firstChar) charCount += 1;
        if (charCount >= 4) return { unit: firstChar, count: charCount };
    }
    // 2 字起（「凯哥」「木柜」「上。」这种 2 字核心正是重复退化的最小单元），
    // 上限 48 以一次覆盖更长的整块循环。
    const maxUnit = Math.min(48, Math.floor((text.length - index) / 2));
    for (let unitLength = 2; unitLength <= maxUnit; unitLength += 1) {
        const unit = text.slice(index, index + unitLength);
        if (!/[\p{L}\p{N}]/u.test(unit)) continue; // 纯标点 / 空白不做重复单元
        let count = 1;
        while (text.startsWith(unit, index + count * unitLength)) count += 1;
        if (count < 2) continue;
        const punctuated = /[。！？；;，,]$/.test(unit);
        // 2~3 字短单元：连写 ≥3 遍必收；连写 2 遍时只放过合法叠词（白名单），
        // 其余（「画面画面」「店门口店门口」「汪姐的汪姐的」）都是退化，收成 1 遍。
        // 带句读的短尾巴（「上。上。」）连写 2 遍也收。
        // ≥4 字短语中文里紧挨连写 2 遍几乎必是退化（「木柜沉在左侧木柜沉在左侧」），直接收。
        if (unitLength <= 3) {
            if (count >= 3) return { unit, count };
            if (count === 2 && (punctuated || !isLegitShortRepeatUnit(unit, relaxContinuative))) return { unit, count };
        } else if (count >= 2) {
            return { unit, count };
        }
    }
    return null;
}

/**
 * 存量污染自愈：把近名错字链路误改的摄影术语「镜头」还原回来（2027-01-02）。
 *
 * 🔴 背景：旧版 `buildScriptAssetRenamesFromNearNames` 用 2 字角色名「丫头」做编辑距离 1
 * 的错字兜底，把正文里所有「镜头 / 抬头 / 闷头 / 里头」全改成了「丫头」，已写进存量分镜表
 * （如「35毫米丫头」「固定丫头」）。此处只按**摄影参数上下文**精确还原，绝不全局替换「丫头」
 * —— 剧本里另有一个真实小孩角色就叫「丫头」（「汪姐搂着丫头」「丫头抱着布老虎」），不能误伤。
 * 幂等。
 */
export function restoreStoryScriptLensTypos(value: unknown): string {
    const text = typeof value === "string" ? value : value == null ? "" : String(value);
    if (!text || !text.includes("丫头")) return text;
    return text
        .replace(/(固定)丫头/g, "$1镜头")
        .replace(/(\d+\s*毫米(?:\s*(?:标准|微距|广角|长焦|定焦|移轴))?)\s*丫头/g, "$1镜头")
        .replace(/(标准|微距|广角|长焦|定焦|移轴)丫头/g, "$1镜头");
}

/**
 * 同一格里重复出现的句子只留第一次。
 * 模型常把人物站位同一段连写两遍，或把上一句原样再贴一次。
 * 句内短语连写（没有句号隔开）也一并收掉。
 */
export function collapseRepeatedStoryScriptCell(value: unknown): string {
    const textRaw = typeof value === "string" ? value.trim() : value == null ? "" : String(value).trim();
    if (textRaw.length < 8) return restoreStoryScriptLensTypos(textRaw);
    const text = restoreStoryScriptLensTypos(textRaw);
    const source = collapseImmediateRepeatedPhrases(text);
    const seen = new Set<string>();
    const kept: string[] = [];
    let previousKey = "";
    for (const part of splitStoryScriptRepeatSentences(source)) {
        if (/^\n+$/.test(part)) {
            if (kept.length && !/\n$/.test(kept[kept.length - 1] || "")) kept.push("\n");
            previousKey = "";
            continue;
        }
        const key = normalizeStoryScriptRepeatKey(part);
        // 紧挨着的同一句，哪怕很短（`与衣摆。`）也只留一遍。
        if (key && key === previousKey) continue;
        if (key.length >= 6 && seen.has(key)) continue;
        if (key.length >= 6) seen.add(key);
        previousKey = key;
        kept.push(part);
    }
    const collapsed = kept.join("").replace(/\n{3,}/g, "\n\n").trim();
    return collapsed || source || text;
}

function storyScriptSceneKey(row: StoryScriptRow): string {
    return storyScriptCellText(row.scene).replace(/\s+/g, "");
}

function dropStoryScriptSentencesSeenIn(text: string, previous: string): string {
    const previousKeys = new Set(
        splitStoryScriptRepeatSentences(previous)
            .map((part) => normalizeStoryScriptRepeatKey(part))
            .filter((key) => key.length >= 6),
    );
    if (!previousKeys.size) return text;
    const kept = splitStoryScriptRepeatSentences(text).filter((part) => {
        if (/^\n+$/.test(part)) return true;
        const key = normalizeStoryScriptRepeatKey(part);
        return key.length < 6 || !previousKeys.has(key);
    });
    return kept.join("").replace(/\n{3,}/g, "\n\n").trim();
}

function shortenBlockingCopiedFromDetail(blocking: string, detail: string): string {
    if (!blocking || !detail) return blocking;
    const blockingKey = normalizeStoryScriptRepeatKey(blocking);
    const detailKey = normalizeStoryScriptRepeatKey(detail);
    if (blocking.length <= 48) return blocking;
    if (blockingKey !== detailKey && !detailKey.includes(blockingKey) && !blockingKey.includes(detailKey)) return blocking;
    const first = splitStoryScriptRepeatSentences(blocking).find((part) => normalizeStoryScriptRepeatKey(part).length >= 4) || blocking;
    return first.replace(/[。！？；;]+$/, "").trim() || blocking;
}

/**
 * 出表后去掉重复内容。
 * - 每一格内部：同一句写了两遍只留一遍（画面描述、动作、站位、提示词都做）。
 * - 人物站位 / 人物站位描述：同一场景的后续镜，去掉已经在上一镜写过的句子，只留这一镜的变化。
 * - 「人物站位」若整段照抄了「人物站位描述」，收成首句，避免两列互相复读。
 *
 * 幂等。铺视频时用 `resolveStoryScriptBlockingDetail` 把「承接上一镜」补回完整站位，
 * 成片提示词仍能看到本场空间底子。
 */
export function dedupeStoryScriptRepeatedContent(
    rows: readonly StoryScriptRow[] | null | undefined,
    preset?: StoryScriptPresetId | string | null,
): StoryScriptRow[] {
    const list = Array.isArray(rows) ? rows : [];
    if (!list.length) return list as StoryScriptRow[];
    const columnKeys = new Set(getStoryScriptColumns(preset).map((column) => column.key));
    let changed = false;
    let previousScene = "";
    let previousDetail = "";
    const next = list.map((row) => {
        let copy: StoryScriptRow | null = null;
        const write = (key: string, value: string) => {
            const before = String((copy || row)[key] ?? "");
            if (before === value) return;
            const nextRow: StoryScriptRow = copy || { ...row };
            nextRow[key] = value;
            copy = nextRow;
            changed = true;
        };
        for (const key of STORY_SCRIPT_REPEAT_COLLAPSE_KEYS) {
            if (!columnKeys.has(key)) continue;
            const raw = row[key];
            if (typeof raw !== "string" || !raw.trim()) continue;
            const collapsed = collapseRepeatedStoryScriptCell(raw);
            if (collapsed !== raw.trim()) write(key, collapsed);
        }
        // 镜头术语误改（「35毫米丫头」「固定丫头」）不只落在白名单列，
        // 角色描述 / 道具描述列也有；在已收敛结果上对所有字符串列兜一遍（无「丫头」即短路）。
        const current = copy || row;
        for (const [key, value] of Object.entries(current)) {
            if (typeof value !== "string" || !value.includes("丫头")) continue;
            const restored = restoreStoryScriptLensTypos(value);
            if (restored !== value) write(key, restored);
        }
        const blocking = columnKeys.has("blocking") ? storyScriptCellText(current.blocking) : "";
        let detail = columnKeys.has("blocking_detail") ? storyScriptCellText(current.blocking_detail) : "";
        const scene = storyScriptSceneKey(current);
        const sameScene = Boolean(scene && previousScene && scene === previousScene);
        // 用上一镜「去重前的完整站位」比对：后续镜被收成差分后，再跑一遍也不能把差分误判成新的全文。
        if (sameScene && detail && previousDetail && !/^承接上一镜/.test(detail)) {
            const reduced = dropStoryScriptSentencesSeenIn(detail, previousDetail);
            if (!reduced) detail = "承接上一镜，人物站位与上一镜相同。";
            else if (reduced !== detail) detail = `承接上一镜。${reduced}`;
        }
        const shortened = shortenBlockingCopiedFromDetail(blocking, detail || previousDetail);
        if (columnKeys.has("blocking") && shortened && shortened !== blocking) write("blocking", shortened);
        if (columnKeys.has("blocking_detail") && detail && detail !== storyScriptCellText(current.blocking_detail)) write("blocking_detail", detail);
        if (scene) {
            previousScene = scene;
            const storedDetail = storyScriptCellText((copy || row).blocking_detail);
            // 差分句要并进「本场已写过的站位」，第三镜才能去掉第二镜新出现、第三镜又复述的句子。
            if (storedDetail && !/^承接上一镜/.test(storedDetail)) previousDetail = storedDetail;
            else if (storedDetail && previousDetail) previousDetail = `${previousDetail}${storedDetail}`;
            else if (storedDetail) previousDetail = storedDetail;
        } else {
            previousScene = "";
            previousDetail = "";
        }
        return copy || row;
    });
    return changed ? next : (list as StoryScriptRow[]);
}

/**
 * 铺视频用的完整站位。表里后续镜只保留差分时，把同一场景上一镜的站位补回来，
 * 单段视频提示词仍然能独立读懂空间和走位。
 */
export function resolveStoryScriptBlockingDetail(rows: readonly StoryScriptRow[] | null | undefined, index: number): string {
    const list = Array.isArray(rows) ? rows : [];
    const row = list[index];
    if (!row) return "";
    const detail = storyScriptCellText(row.blocking_detail) || storyScriptCellText(row.blocking);
    if (!detail) return "";
    if (!/^承接上一镜|^仍：/.test(detail)) return detail;
    const scene = storyScriptSceneKey(row);
    for (let cursor = index - 1; cursor >= 0; cursor -= 1) {
        const previous = list[cursor];
        if (!previous) continue;
        const previousScene = storyScriptSceneKey(previous);
        if (scene && previousScene && scene !== previousScene) break;
        const previousDetail = resolveStoryScriptBlockingDetail(list, cursor);
        if (!previousDetail) continue;
        const delta = detail.replace(/^承接上一镜[，,。．]?\s*/, "").replace(/^仍：与上一镜相同。?$/, "").trim();
        if (!delta || delta === "人物站位与上一镜相同。" || delta === "人物站位与上一镜相同") return previousDetail;
        if (normalizeStoryScriptRepeatKey(previousDetail).includes(normalizeStoryScriptRepeatKey(delta))) return previousDetail;
        return `${previousDetail}${/[。！？]$/.test(previousDetail) ? "" : "。"}${delta}`;
    }
    return detail;
}

/** 提示词侧追加：压过「每镜都把站位写全」的旧说明。 */
export const STORY_SCRIPT_BLOCKING_DEDUPE_SYSTEM_OVERRIDE = [
    "## 人物站位去重（最高优先级，压过上文所有相反说明）",
    "- 「人物站位」每一镜只写一句短的，不要把「人物站位描述」整段抄进去，同一句不要在一格里写两遍。",
    "- 同一场景的空间底子（家具、光源、门窗、机位轴线）只在本场第一镜的「人物站位描述」里写全。",
    "- 同场景后续镜的「人物站位描述」只写「承接上一镜」和这一镜真正变化的站位；没人移动就写「承接上一镜，人物站位与上一镜相同。」不要复述上一镜已经写过的句子。",
    "- 画面描述、角色动作、分镜提示词、视频运动提示词里，同一句话也不要连写两遍。",
].join("\n");

/**
 * 解析后归一化：同一个资产名在前面的镜头已经写过描述 → 这一镜的描述列清空。
 *
 * 幂等；只有真的改了才返回新数组（其余情况原样返回，避免无意义的重渲染 / 重存）。
 * 自建资产列不参与（它是「名字 + 描述」二合一，清空就丢了名字）。
 */
export function dedupeStoryScriptAssetDescriptions(
    rows: readonly StoryScriptRow[] | null | undefined,
    preset?: StoryScriptPresetId | string | null,
): StoryScriptRow[] {
    const list = Array.isArray(rows) ? rows : [];
    if (list.length < 2) return list as StoryScriptRow[];
    const specs = scriptAssetDescriptionSpecs(preset);
    if (!specs.length) return list as StoryScriptRow[];
    /** `列key\u0000身份组合键` → 首现镜号（造型感知，见 `scriptAssetIdentityComboKey`：
     *  `叶辰（校服）` 与 `叶辰（便服）` 是两个键，换装后的描述**绝不**被当重复清空）。 */
    const firstSeen = new Map<string, number>();
    let changed = false;
    const next = list.map((row, index) => {
        const shotNo = Number(row.shot_no) || index + 1;
        let copy: StoryScriptRow | null = null;
        for (const spec of specs) {
            const name = storyScriptCellText(row[spec.nameKey]);
            const normalized = scriptAssetIdentityComboKey(name);
            if (!normalized) continue;
            const key = `${spec.columnKey}\u0000${normalized}`;
            const text = readStoryScriptAssetDescription(row, spec.textKeys);
            const meaningful = hasMeaningfulAssetDescription(text);
            if (!firstSeen.has(key)) {
                if (meaningful) firstSeen.set(key, shotNo);
                continue;
            }
            if (!meaningful) continue;
            // 只复制一次：同一行可能有好几列都要清空（角色描述1 + 场景描述…）。
            const target: StoryScriptRow = copy ?? { ...row };
            for (const textKey of spec.textKeys) target[textKey] = "";
            copy = target;
            changed = true;
        }
        return copy || row;
    });
    return changed ? next : (list as StoryScriptRow[]);
}

/**
 * 解析后的**确定性兜底**：按这一镜自己的文字，把漏掉的主角补回角色列（2026-11-08 第 15 条）。
 *
 * 报障原话：「5 个人一起旅游，后面镜头只有 2 个人说话，5 人一起合拍照片时，分镜表对这部分镜头
 * 就识别不到其他没说话的人物角色挂载」。提示词已经要求「画面里有谁就写谁」，但模型仍会漏；
 * 这里用一条**不会瞎编**的规则补：**只补「本镜文字里字面出现过、且全表当过角色名」的人**。
 *
 * 为什么不是「同场次把整组角色都灌进去」：同一场里也常有「只有主角在」的镜头，一律灌进去 =
 * 给每张视频节点挂上所有角色图，正是用户 2026-11-08 另一条报障（「一个镜头挂 16 张图」）。
 *
 * 口径：
 *  - 名册（roster）= 全表 `character_1/2` 里出现过的所有名字（含一格多名拆出来的）；
 *  - 检索范围 = `visual_description` / `shot_prompt` / `character_action` / `blocking`
 *    —— 🔴 **不含 `dialogue`**：「苏晚呢？」这种台词提到的人不一定在画里，补进去就是错的；
 *  - 长名字优先匹配并从检索串里挖掉，避免「苏晚」在「苏晚晴」里再命中一次；
 *  - 补人时挑**名字最少的那个角色格**追加（没有就新起一格），用 `、` 连接；
 *  - 顺带补场景：某一镜场景列为空、前面有过场景名 → 沿用（同场次连续镜头不该丢场景）。
 *
 * 幂等：已经写进去的人不会被再补一遍；返回 `filled` 给调用方决定要不要提示用户。
 */
/* ─────────── 段头声明（【场景】【人物】【道具】）：这一段 15 秒用到的资产清单 ─────────── */

/**
 * 剧本里「这一段用了什么」的段头分类。用户的剧本就是这么标的：
 *
 * ```
 * 【场景】外景·街角咖啡店门口 - 午后
 * 【人物】女人、男人
 * 【道具】外带咖啡杯、纸巾。
 * ```
 *
 * 报障原话：「剧本里已经明确标注了这一组 15 秒镜头里面有几个角色、几个场景、几个道具，一定都要识别到
 * 具体的这组 15 秒镜头里，就算这组 15 秒拆了 3 个镜头……不要丢角色，丢了后续链路就识别不到」。
 *
 * 这些标签**只认这几个**：`【镜头 1】`、`【字幕】`、`【备注】` 都不是资产声明，别把整篇剧本都当成段头。
 */
const STORY_SCRIPT_SEGMENT_HEADER_LABELS: Record<string, "scene" | "character" | "prop"> = {
    场景: "scene",
    地点: "scene",
    场景地点: "scene",
    时间地点: "scene",
    时空: "scene",
    环境: "scene",
    人物: "character",
    角色: "character",
    出场人物: "character",
    主要人物: "character",
    人物角色: "character",
    演员: "character",
    道具: "prop",
    物品: "prop",
    关键道具: "prop",
    道具物品: "prop",
};

/** 一行段头：`【场景】xxx` / `[人物]: xxx` / `- **场景**：xxx` 都认。 */
const STORY_SCRIPT_SEGMENT_HEADER_PATTERN = /^[\s>#*\-\u3000]*[【\[［]\s*([^】\]］]{1,10}?)\s*[】\]］]\s*[：:]?\s*(.*)$/;

/** 一个「段落」在源内容里声明的资产。 */
export type StoryScriptSegmentAssets = {
    /** 第几段（从 1 起，按源内容出现顺序）。 */
    index: number;
    /** 段头原样的「场景」值（`外景·街角咖啡店门口 - 午后`）。 */
    scene: string;
    /** 去掉「内景 / 外景」与时段后缀的场景名（`街角咖啡店门口`），补场景格时用它更像表里的写法。 */
    sceneName: string;
    /** 这一段的人物名（已拆好）。 */
    characters: string[];
    /** 这一段的道具名（已拆好）。 */
    props: string[];
};

/** 段头值清理：去首尾标点 / 引号 / 句号。 */
function cleanSegmentHeaderValue(value: string): string {
    return String(value || "")
        .replace(/^[：:、，,\s]+/, "")
        .replace(/[。；;，,\s]+$/, "")
        .replace(/^[「『"“](.*)[」』"”]$/, "$1")
        .trim();
}

/** 场景名收窄：`外景·街角咖啡店门口 - 午后` → `街角咖啡店门口`（保留原样当兜底）。 */
function cleanSegmentSceneName(value: string): string {
    const raw = cleanSegmentHeaderValue(value);
    if (!raw) return "";
    const narrowed = raw
        .replace(/^(内景|外景|日景|夜景|内外景)\s*[·・\-—:：,]?\s*/, "")
        .replace(/\s*[-—–·・|｜]\s*(清晨|早晨|上午|中午|午后|下午|傍晚|黄昏|入夜|夜晚|深夜|凌晨|日|夜)\S*$/, "")
        .replace(/[（(](清晨|早晨|上午|中午|午后|下午|傍晚|黄昏|夜晚|深夜|凌晨)[）)]\s*$/, "")
        .trim();
    // 砍完只剩一两个字（例如原文就是「内景」）→ 不如保留原文。
    return narrowed.length >= 2 ? narrowed : raw;
}

/** 段头里的名字列表：`女人、男人` / `女人，男人（30岁）` / `纸巾。` */
function splitSegmentHeaderNames(value: string): string[] {
    return splitScriptAssetNames(cleanSegmentHeaderValue(value))
        .map((name) => name.replace(/[（(][^）)]*[）)]\s*$/, "").trim())
        .filter(Boolean);
}

/**
 * 从源剧本里抠出「每一段 15 秒声明了哪些资产」。
 *
 * 判定「另起一段」：段头是**连排**的（场景 → 人物 → 道具）；一旦中间隔了正文 / 空行之后又出现段头，
 * 或者同一类段头重复出现（第二个 `【场景】`），就是新的一段。
 * 纯函数，探针可直接钉。
 */
export function parseStoryScriptSegmentAssets(sourceText: unknown): StoryScriptSegmentAssets[] {
    const text = typeof sourceText === "string" ? sourceText : String(sourceText ?? "");
    if (!text.trim()) return [];
    const out: StoryScriptSegmentAssets[] = [];
    let current: { scene: string; characters: string[]; props: string[] } | null = null;
    /** 当前段头里最后一条声明的分类；`null` = 上一个有内容的行是正文，再遇到段头就开新段。 */
    let lastKind: "scene" | "character" | "prop" | null = null;
    const flush = () => {
        if (!current) return;
        if (!current.scene && !current.characters.length && !current.props.length) return;
        out.push({
            index: out.length + 1,
            scene: current.scene,
            sceneName: cleanSegmentSceneName(current.scene),
            characters: current.characters,
            props: current.props,
        });
    };
    for (const rawLine of text.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line) continue;
        const match = STORY_SCRIPT_SEGMENT_HEADER_PATTERN.exec(line);
        const kind = match ? STORY_SCRIPT_SEGMENT_HEADER_LABELS[match[1].replace(/[\s\u3000]/g, "")] : undefined;
        if (!match || !kind) {
            // 正文行：结束「段头连排」状态。
            lastKind = null;
            continue;
        }
        const value = cleanSegmentHeaderValue(match[2]);
        const repeatScene = kind === "scene" && Boolean(current?.scene);
        if (!current || lastKind === null || lastKind === kind || repeatScene) {
            flush();
            current = { scene: "", characters: [], props: [] };
        }
        if (value) {
            if (kind === "scene") current.scene = value;
            else if (kind === "character") current.characters.push(...splitSegmentHeaderNames(value));
            else current.props.push(...splitSegmentHeaderNames(value));
        }
        lastKind = kind;
    }
    flush();
    return out.map((segment) => ({
        ...segment,
        characters: Array.from(new Set(segment.characters)),
        props: Array.from(new Set(segment.props)),
    }));
}

/**
 * 把表格里的每一行**归到某一段**（源内容里那些段头）。
 *
 * 三步，从硬到软：
 *  1. **场景对上**：行里的场景名与段头场景名双向包含（取命中长度最长的那个段）；
 *  2. **镜号归零**：剩下的行按「镜号变小 = 新一段」切成组，组数刚好等于段数时按顺序对上；
 *  3. **接上一行**：段落是连续的，还没认出来的行沿用上一行的段（开头那几行用后面第一个认出来的）。
 *
 * 都认不出来（源内容里根本没有段头、或者只有一段）→ 全部落在同一段上（一段时）或全 `null`。
 */
export function assignStoryScriptSegmentAssets(
    rows: readonly StoryScriptRow[] | null | undefined,
    segments: readonly StoryScriptSegmentAssets[] | null | undefined,
): Array<StoryScriptSegmentAssets | null> {
    const list = Array.isArray(rows) ? rows : [];
    if (!list.length) return [];
    const blocks = Array.isArray(segments) ? segments : [];
    if (!blocks.length) return list.map(() => null);
    if (blocks.length === 1) return list.map(() => blocks[0]);
    const assigned: Array<StoryScriptSegmentAssets | null> = list.map((row) => {
        const scene = normalizeScriptAssetMatchText(storyScriptCellText(row.scene));
        if (!scene) return null;
        let best: StoryScriptSegmentAssets | null = null;
        let bestLength = 0;
        for (const block of blocks) {
            const declared = normalizeScriptAssetMatchText(block.scene);
            if (!declared) continue;
            if (!scene.includes(declared) && !declared.includes(scene)) continue;
            const length = Math.min(scene.length, declared.length);
            if (length > bestLength) {
                bestLength = length;
                best = block;
            }
        }
        return best;
    });
    if (assigned.some((item) => item === null)) {
        const groups: number[][] = [];
        let previousShot = Number.POSITIVE_INFINITY;
        list.forEach((row, index) => {
            const shot = Math.round(Number(row.shot_no)) || index + 1;
            if (!groups.length || shot <= previousShot) groups.push([]);
            groups[groups.length - 1].push(index);
            previousShot = shot;
        });
        if (groups.length === blocks.length) {
            groups.forEach((group, groupIndex) => {
                for (const index of group) if (!assigned[index]) assigned[index] = blocks[groupIndex];
            });
        }
    }
    const firstKnown = assigned.find((item) => Boolean(item)) || null;
    let carry: StoryScriptSegmentAssets | null = firstKnown;
    return assigned.map((item) => {
        if (item) {
            carry = item;
            return item;
        }
        return carry;
    });
}

/**
 * 解析后的**确定性兜底**：按这一镜自己的文字，把漏掉的主角补回角色列（2026-11-08 第 15 条）。
 *
 * 报障原话：「5 个人一起旅游，后面镜头只有 2 个人说话，5 人一起合拍照片时，分镜表对这部分镜头
 * 就识别不到其他没说话的人物角色挂载」。提示词已经要求「画面里有谁就写谁」，但模型仍会漏；
 * 这里用一条**不会瞎编**的规则补：**只补「本镜文字里字面出现过、且全表当过角色名」的人**。
 *
 * 为什么不是「同场次把整组角色都灌进去」：同一场里也常有「只有主角在」的镜头，一律灌进去 =
 * 给每张视频节点挂上所有角色图，正是用户 2026-11-08 另一条报障（「一个镜头挂 16 张图」）。
 *
 * 2026-11-08 第 17 条补上**源内容自己的段头**（第二条报障）：「剧本里已经明确标注了这一组 15 秒里面
 * 有几个角色、几个场景、几个道具，一定要都识别到这组镜头里」。段头是**作者写死的名单**，不是模型的
 * 推断，所以它比「画面文字里提到」更强：这一段的每一镜都要有这些人 / 这个场景 / 这些道具。
 * 传 `options.sourceText` 才会启用这一层（不传 = 老行为，探针与旧调用点不受影响）。
 *
 * 口径：
 *  - 名册（roster）= 全表 `character_1/2` 里出现过的所有名字（含一格多名拆出来的）**＋ 段头【人物】里
 *    声明过、但表里还没出现的名字**（否则「声明了却没人写」的角色永远补不进来）；
 *  - 「本镜画面提到谁」的检索范围 = `visual_description` / `shot_prompt` / `character_action` / `blocking`
 *    —— 🔴 **不含 `dialogue`**：「苏晚呢？」这种台词提到的人不一定在画里，补进去就是错的；
 *  - 段落归属见 `assignStoryScriptSegmentAssets`；这一段的【人物】全部补进角色格，【场景】补进空的场景格，
 *    【道具】补进空的道具格（多个用 `、`，与角色格同一套写法）；
 *  - 补人时挑**名字最少的那个角色格**追加（没有就新起一格），用 `、` 连接；
 *  - 场景兜底：这一镜场景为空（或写了 `无`）→ 段头场景名优先，其次沿用上一镜。
 *
 * 幂等：已经写进去的人 / 场景 / 道具不会被再补一遍；返回 `filled` / `sceneFilled` / `propFilled`
 * 给调用方决定要不要提示用户。
 */
export function backfillStoryScriptCastNames(
    rows: readonly StoryScriptRow[] | null | undefined,
    preset?: StoryScriptPresetId | string | null,
    options?: { sourceText?: string | null },
): { rows: StoryScriptRow[]; filled: number; sceneFilled: number; propFilled: number } {
    const list = Array.isArray(rows) ? rows : [];
    if (!list.length) return { rows: [], filled: 0, sceneFilled: 0, propFilled: 0 };
    const presetColumns = new Set(getStoryScriptPreset(preset).columns.map((column) => column.key));
    const specs = SCRIPT_ASSET_DESCRIPTION_COLUMNS.character.filter((spec) => Boolean(spec.nameKey) && presetColumns.has(String(spec.nameKey)));
    // 没有角色列（storyboard）也**不能提前返回**：场景沿用那一步照样要做。
    const hasSceneColumn = presetColumns.has("scene");
    const hasPropColumn = presetColumns.has("prop");

    // 段头声明（源内容自己标的「这一段用了什么」）。
    const segments = parseStoryScriptSegmentAssets(options?.sourceText);
    const rowSegments = assignStoryScriptSegmentAssets(list, segments);

    // 名册：全表出现过的角色名（拆多名字格）+ 段头声明过的人，归一化去重，保留第一次出现的原始写法。
    const roster: string[] = [];
    const rosterKeys = new Set<string>();
    const remember = (name: string) => {
        const key = normalizeScriptAssetMatchText(name);
        if (key.length < 2 || rosterKeys.has(key)) return;
        rosterKeys.add(key);
        roster.push(name);
    };
    for (const row of list) {
        for (const spec of specs) {
            for (const name of splitScriptAssetNames(row[String(spec.nameKey)])) remember(name);
        }
    }
    for (const segment of segments) for (const name of segment.characters) remember(name);

    /** 本镜「画面里提到了谁」的检索串（**不含对白**）。 */
    const frameTextKeys = ["visual_description", "shot_prompt", "character_action", "blocking"];
    const orderedRoster = [...roster].sort((left, right) => normalizeScriptAssetMatchText(right).length - normalizeScriptAssetMatchText(left).length);
    /** 真正算「空」的格子：`无` / `-` / 空串都算没写。 */
    const blankCell = (value: unknown) => !scriptNameLockName(value);

    let filled = 0;
    let sceneFilled = 0;
    let propFilled = 0;
    let previousScene = "";
    const next = list.map((row, index) => {
        let copy: StoryScriptRow | null = null;
        const ensure = (): StoryScriptRow => {
            if (copy) return copy;
            const cloned: StoryScriptRow = { ...row };
            copy = cloned;
            return cloned;
        };
        const declared = rowSegments[index];
        // ① 补人
        if (orderedRoster.length) {
            const present = new Set<string>();
            for (const spec of specs) {
                for (const name of splitScriptAssetNames(row[String(spec.nameKey)])) {
                    const key = normalizeScriptAssetMatchText(name);
                    if (key) present.add(key);
                }
            }
            let haystack = frameTextKeys.map((key) => normalizeScriptAssetMatchText(storyScriptCellText(row[key]))).join("\n");
            // 已经在角色列里的人先从检索串里挖掉：否则「苏晚晴」在场时「苏晚」会被算成第二个漏掉的人。
            for (const key of [...present].sort((left, right) => right.length - left.length)) {
                if (haystack.includes(key)) haystack = haystack.split(key).join("\u0000");
            }
            const missing: string[] = [];
            /**
             * 已经「认领」的**本体**：`叶辰@校服` 补进去之后，`叶辰@便服` / `叶辰` 不再补第二遍。
             * 同一镜里同一个人不会同时穿两套衣服，按全名去重会把角色格写成
             * `叶辰@校服、叶辰@便服` —— 那是两个资产，等于凭空多生一张图。
             */
            const claimedBases = new Set<string>();
            const claimBase = (name: unknown): boolean => {
                const base = normalizeScriptAssetMatchText(splitScriptAssetVariant(name).base);
                if (!base) return false;
                if (claimedBases.has(base)) return false;
                claimedBases.add(base);
                return true;
            };
            // 角色格里已经写着的人也先占住本体（归一化过的键同样能拆出本体）。
            for (const key of present) claimBase(key);
            /**
             * 段头名单先来：这一段声明了谁，这一镜就必须有谁（作者写死的，不是推断）。
             * 之后才是「画面文字里提到、但漏挂」的人 —— 后者只补**全表当过角色名**的，避免瞎编。
             */
            for (const name of declared?.characters || []) {
                const key = normalizeScriptAssetMatchText(name);
                if (!key || present.has(key)) continue;
                present.add(key);
                if (haystack.includes(key)) haystack = haystack.split(key).join("\u0000");
                if (!claimBase(name)) continue;
                missing.push(name);
            }
            for (const name of orderedRoster) {
                const key = normalizeScriptAssetMatchText(name);
                if (!key || present.has(key) || !haystack.includes(key)) continue;
                haystack = haystack.split(key).join("\u0000");
                if (!claimBase(name)) continue;
                missing.push(name);
            }
            if (missing.length) {
                // 追加到「当前名字最少」的那一格（都没有名字时就是 character_1）。
                let target = specs[0];
                let targetCount = Number.POSITIVE_INFINITY;
                for (const spec of specs) {
                    const count = splitScriptAssetNames(row[String(spec.nameKey)]).length;
                    if (count < targetCount) {
                        targetCount = count;
                        target = spec;
                    }
                }
                const nameKey = String(target.nameKey);
                const merged = Array.from(new Set([...splitScriptAssetNames(row[nameKey]), ...missing]));
                ensure()[nameKey] = merged.join("、");
                filled += 1;
            }
        }
        // ② 补场景（段头场景优先，其次沿用上一镜 —— 同场次连续镜头不该把场景丢了）
        if (hasSceneColumn) {
            if (blankCell(row.scene)) {
                const fill = declared?.sceneName || declared?.scene || previousScene;
                if (fill) {
                    ensure().scene = fill;
                    sceneFilled += 1;
                }
            } else {
                previousScene = storyScriptCellText(row.scene);
            }
        }
        // ③ 补道具（段头【道具】一栏往往就是这一组镜头要出的三张道具资产；空着等于丢了）
        // 🔴 但**不能把段头整串灌进去**：段头常常写着一桌餐具（10 件），灌进空格 → 格子里一堆道具
        // （用户 2026-11-09「道具还是太碎」报障）。这里跟生成侧同一套口径：先并零件、再收到 3 件。
        if (hasPropColumn && declared?.props.length && blankCell(row.prop)) {
            const fillProps = pickScriptPropAssetNames(declared.props);
            if (fillProps.length) {
                ensure().prop = fillProps.join("、");
                propFilled += 1;
            }
        }
        return copy || row;
    });
    const changed = filled || sceneFilled || propFilled;
    return { rows: changed ? next : (list as StoryScriptRow[]), filled, sceneFilled, propFilled };
}


/**
 * 表格占位用：`镜号:描述列key` → 首现镜号。只对**当前为空、且前面（或全表）已经有描述**的格子给提示。
 * 纯显示口径，不改数据；空描述本身仍然是空（导出 / 下游看到的是空，不是「（同第 3 镜）」）。
 *
 * ⚠️ key 用**描述列**（`character_description_1` / `scene_description`…）而不是资产名列 ——
 * 占位是画在空着的描述格里的，名字列每镜都有内容，永远用不上。
 */
export function buildStoryScriptAssetDescriptionHints(
    rows: readonly StoryScriptRow[] | null | undefined,
    preset?: StoryScriptPresetId | string | null,
): Record<string, number> {
    const list = Array.isArray(rows) ? rows : [];
    const out: Record<string, number> = {};
    if (list.length < 2) return out;
    const specs = scriptAssetDescriptionSpecs(preset);
    if (!specs.length) return out;
    const firstSeen = new Map<string, number>();
    list.forEach((row, index) => {
        const shotNo = Number(row.shot_no) || index + 1;
        for (const spec of specs) {
            const name = storyScriptCellText(row[spec.nameKey]);
            const normalized = scriptAssetIdentityComboKey(name);
            if (!normalized) continue;
            const key = `${spec.columnKey}\u0000${normalized}`;
            const meaningful = hasMeaningfulAssetDescription(readStoryScriptAssetDescription(row, spec.textKeys));
            const seen = firstSeen.get(key);
            if (!meaningful) {
                // 描述格空着、前面写过 → 每个描述列都给占位（场景有「场景描述 / 标签 / 光影」三条）。
                if (seen !== undefined) for (const textKey of spec.textKeys) out[`${shotNo}:${textKey}`] = seen;
                continue;
            }
            if (seen === undefined) firstSeen.set(key, shotNo);
        }
    });
    return out;
}

/** 提示词侧的 system 追加段 —— 三套方案通用（第二 / 第三套的 system 是用户的词库文本，只能这样追加）。 */
export const STORY_SCRIPT_ASSET_DEDUPE_SYSTEM_OVERRIDE = [
    "## 资产描述去重（最高优先级，压过上文所有相反说明）",
    "- 同一个角色 / 场景 / 道具在多镜里反复出现时，**资产描述只在它第一次出现的那一镜写全**；后面再出现它的镜头，描述列（角色描述1 / 角色描述2 / 场景描述 / 场景标签 / 光影氛围 / 道具描述）**一律留空**：不要重复写、不要缩写、不要写「同上 / 同第 N 镜 / 见前」之类占位文字。",
    "- 🔴 **判断「是不是同一个资产」按带造型的完整名字算，不按本体名**：`叶辰（校服）` / `叶辰（便服）` / `叶辰（西服）` 是**三个不同的资产**，各自第一次出现的那一镜都要写全**自己的**外观卡（这套造型的服装款式、颜色、材质，以及该造型下的发型 / 配饰差异）；不能因为本体都是叶辰，就把后面的造型当成「已写过」留空。",
    "- 🔴 **一格多名字（群像）同理**：判断按这一格的名字组合算 —— 成员变了、或其中任何一个人的造型变了，都算**新的组合**，首现镜要按 `名字：外观｜名字：外观` 逐人分条写全；只有名字与造型**完全相同**的组合重复出现才留空。",
    "- 但**资产名字列每一镜都必须照常填写**（角色1 / 角色2 / 场景 / 道具），一个字都不许省略 —— 图位与铺链路靠名字逐镜匹配，名字空了这一镜的资产就丢了。",
    "- 这一镜确实没有某个资产时，仍按原规则把名字与描述都写「无」（「无」不算「已写过描述」）。",
    "- **分镜提示词 / 视频运动提示词不受本条限制**：这两列每一镜都要能独立当生图提示词看，角色外貌必须写全；这一镜的描述列为空时，就按该资产第一次出现时写的描述来写。",
].join("\n");

/**
 * 任务书里的「出场角色不许漏人」硬规则（2026-11-08 第 15 条）。
 *
 * 用户报障两段原话：「该场次是 5 个人一起旅游，后面镜头只有 2 个人说话，但镜头里 5 人一起合拍照片时，
 * 分镜表对这部分镜头就识别不到其他没说话的人物角色挂载」＋「我给到的剧本里已经明确标注了这一个 15 秒
 * 段落的场次里用了角色是什么、场景是什么，输出到表里就能在部分镜头丢失」。
 *
 * 为什么必须写在**紧贴 JSON 契约之前**：模型对越靠后的指令越服从 —— 这段是「补人 / 补场景」的最后一压，
 * 与 system prompt 里 `## Character consistency` 那几条同口径（那边管「怎么填」，这边管「不许漏」）。
 * ⚠️ 同时它把「一格可以写多个名字」这件事明说出来：表只有两个角色格，不点破模型就会按「格数不够」丢人。
 */
export const STORY_SCRIPT_CAST_COMPLETENESS_HINT = [
    "## 出场角色与场景不许漏（硬规则，优先于上文任何相反说明）",
    "- 每一镜都要先回答一句「**这个画面里到底有谁**」：只要人在画框里（哪怕一句台词都没有、只是站着、合影、从背景走过），就必须把名字写进角色列。只有明确不在这个画面里的人才能不写；不要因为「这一镜的台词是别人说的」就把其他人删掉。",
    "- 表里只有 `character_1` / `character_2` 两个角色格，但**一格可以写多个人**：多个名字用 `、` 分隔，例如 `苏晚、阿杰、小雨、老周、莉莉`。画面里出现的所有人必须分布在这两格之中，不许因为「只有两格」就丢人。",
    "- 一格写了多个名字时，`character_description_N` 必须**逐人分条**：`苏晚：28岁女性……｜阿杰：30岁男性……｜小雨：……`（用 `｜` 分隔），每个人都有自己的一条外观卡；只描述第一个人的写法视为不合格。",
    "- 源内容里的段头 `【场景】` / `【人物】` / `【道具】` 是**作者写死的这一段资产清单**（例如 `【场景】外景·街角咖啡店门口 - 午后` / `【人物】女人、男人` / `【道具】外带咖啡杯、纸巾`）：这一段就算拆成 3 个镜头，**每一镜都要把这段的人物全写进角色列、场景列写同一个场景名**。拆分镜只改变景别 / 机位 / 动作，**不许改出场名单**。",
    "- 🔴 **同一个角色换了造型，名字必须带 `（造型）`**：角色列里写 `叶辰（便服）` / `叶辰（校服）` / `叶辰（西服）`。角色列的名字就是这张资产图的键 —— 名字一样就是同一套衣服，同名不同造型不加括号区分，后面所有集、所有镜头都会被套成第一套。括号里只写造型词本身，两三个字、全表统一（`便服` / `校服` / `西服` / `睡衣` / `礼服` / `泳装`），**不要**写成 `叶辰（校服版）` 这类把描述塞进括号的写法，也不要写 `穿校服的叶辰`、`叶辰 校服`、旧写法 `叶辰@校服`。这个角色**整部戏只有一套衣服**时，就只写名字、不加括号。",
    "- ⚠️ `【道具】` 是**例外，不要照抄**：段头那一串是「这一段可能出现的所有东西」（常含餐具、摆件、纸巾、包装、门帘这类次要物件），而**道具列只挑这一镜真正依赖、跨镜要保持同一个样子的关键道具，一镜最多 3 件**；次要道具改用一句话写进「画面描述」。道具列每多写一件就多一张资产图 —— 宁可少写，不要凑数。",
    "- 🔴 **同一件道具在全表必须用完全相同的名字**：这一镜写 `面碗`、那一镜写 `青花瓷面碗`，或写成 `两杯茶`，都会被当成**不同的道具各生一张图**；名字里不要带数量。只在一镜出现、后面不再用的道具**不要**写进道具列，写进「画面描述」即可（画面照样带得出来）。",
    "- 场景列每一镜都必须有名字：同一场次沿用同一个场景名，不要写 `无`、不要留空。",
    "- 🔴 **场景列按「地点」粒度写，不按房间 / 区域拆**：同一栋房子、同一间公寓、同一家店里的客厅、餐厅、卧室、厨房、玄关、门口、走廊、阳台、楼梯口都是**同一个场景**，名字统一写成这处空间（`林家老宅` / `苏晚的出租屋` / `老周面馆`），**不许写成** `林家客厅` / `林家餐厅` / `林家玄关` 这种拆法 —— 场景列每多一个名字就多生成一张场景图，不大的空间一张空镜就够用；这一镜具体拍哪一块（沙发区 / 餐桌上 / 玄关柜前）写进「分镜提示词」「画面描述」。只有真的换了地点（换住宅、换街区、室内转室外）才另起场景名；同一地点里尺度明显不同的两处（一层大堂 vs 顶层天台）才可以分开。",
    "- 源内容段头 `【场景】` 写的是同一地点的不同区域时（例如 `【场景】林家-客厅`、`【场景】林家-餐厅`），场景列一律写**这个地点**的名字（`林家老宅`），不要跟着段头把区域名抄进场景列。",
].join("\n");

/**
 * 任务书里的「资产列只写这一镜真正用到的」硬规则（用户 2026-11-19 第 01 条）。
 *
 * 报障原话：「分镜表现在每个镜头挂载的资产有点多，很多这个镜头用不上的资产也进行了识别和挂载」。
 * 根因是上面 `STORY_SCRIPT_CAST_COMPLETENESS_HINT` 为了「不许漏主角」把口径拉到了另一端 ——
 * 模型于是把背景路人、群众演员、这一场可能用到的道具全写进资产列，**每写一个名字就多一张资产图**，
 * 铺链路也照样把图挂到那一镜上。
 *
 * 所以这一段**必须排在「不许漏」之后**（模型对越靠后的指令越服从），并且显式写「冲突时以本条为准」。
 * 只在节点选了「资产精简」口径（`metadata.scriptAssetMountMode = strict`，默认）时才挂。
 */
export const STORY_SCRIPT_ASSET_LEAN_HINT = [
    "## 资产列只写这一镜真正用到的（最高优先级，压过上文「出场角色与场景不许漏」）",
    "- 上一条「人在画框里就必须写进角色列」是为了**不漏主角**，这一条管的是**别多写**；两条冲突时**以本条为准**：主角 / 有台词 / 有动作 / 后面还要反复复用的角色**必须写**；纯背景群演、路过的路人、镜头里一闪而过的人群**不写角色列**，改用一句话写进「画面描述」（画面照样带得出来，但不会多生成一张资产图）。",
    "- 🔴 角色列一格最多写 6 个名字。写进角色列的每个名字都会**单独生成一张资产图**，每多写一个就多一笔生成费用、多一张图挂到这一镜上。",
    "- 🔴 场景列一镜只写**一个**场景名 —— 就是这一镜实际所在的那个地点。用 `/`、`、`、`或` 并列的备选场景一律不留，只留这一镜真正拍的那处。",
    "- 道具列一镜最多 3 件，且必须是这一镜**真正被使用 / 被特写**、跨镜还要保持同一个样子的关键道具；只是「场景里摆了这么一个东西」的不写。",
    "- 资产描述列（角色描述 / 场景描述 / 道具描述 / 人物站位）**只描述你已经写进名字列的那几个资产**，不要顺手把「这一场可能用得上」的东西也描述一遍：描述里出现完整资产名的，铺链路会当成这一镜真的用到了它。",
    "- 只在这一镜出现、后面不再复用的东西（一次性道具、临时陈设、背景小物），一律写进「画面描述」，不占资产列。",
].join("\n");

/**
 * 把源内容里的段头声明**逐段列成任务书里的一张清单**（2026-11-08 第 17 条）。
 *
 * 为什么不能只靠 system prompt 里那句「段头要照写」：一份剧本里常常有 6~10 个 15 秒段落，每段的人不一样；
 * 只是「要求照写」，模型很容易把上一段的人带到下一段、或者整段只留说话的二个人。把它抠出来**编号列清**，
 * 模型就有一张可对照的表（「第 2 段：女人、男人 + 街角咖啡店门口 + 外带咖啡杯、纸巾」），逐段照抄即可。
 *
 * 源内容没有这种段头 → 返回空串（任务书逐字不变）。
 */
export function buildStoryScriptSegmentAssetSection(sourceText: unknown): string {
    const segments = parseStoryScriptSegmentAssets(sourceText);
    if (!segments.length) return "";
    const lines = segments.map((segment) => {
        const parts: string[] = [];
        if (segment.scene) parts.push(`【场景】${segment.scene}`);
        if (segment.characters.length) parts.push(`【人物】${segment.characters.join("、")}`);
        if (segment.props.length) parts.push(`【道具】${segment.props.join("、")}`);
        return `${segment.index}. ${parts.join("　")}`;
    });
    return [
        "## 源内容已标注的每一段资产（人物 / 场景逐段照写，一镜都不许漏）",
        "下面这些段头是**源内容自己写的**，不是建议：",
        ...lines,
        "硬要求：",
        "1. 每一段拆成几镜都可以，但**这一段里的每一镜**都必须把该段【人物】全部写进角色列（一格可写多人，用 `、`）、场景列写同一个场景名。",
        "1b. 🔴 场景列按**地点**粒度写：这几段的【场景】如果是同一栋房子 / 同一间公寓 / 同一家店的**不同房间**（客厅 / 餐厅 / 玄关 / 门口 …），场景列一律写**这个地点**的名字，不要跟着段头把区域名拆成多个场景 —— 场景列每多一个名字就多生成一张场景图，不大的空间一张空镜就够用。",
        "2. 🔴 道具列**不要**照抄该段【道具】：只挑**这一镜真正依赖、且跨镜要保持同一个样子**的关键道具，**一镜最多 3 件**（多个用 `、`）；段头里剩下的餐具 / 摆件 / 纸巾 / 包装这类次要道具一律不写进道具列，改用一句话写进「画面描述」（这一列会进分镜提示词，画面才带得出来），「道具描述」只补材质与状态 —— 道具列里每写一件就会单独生成一张资产图。**同一件器物的零件 / 配件算一件**（`手机、手机壳、屏幕` 只写 `手机`），不要把同一个整体拆成多件。这一镜确实没有关键道具就写 `无`。",
        "3. 拆镜只改变景别 / 机位 / 动作 / 台词分配，**不许改出场名单**；不要因为某个人这一镜不说话就把他从角色列删掉。",
        "4. 不同段落的人物不要互相串：第 2 段的人物不许出现在第 1 段的镜头里（除非源内容正文明确写了）。",
    ].join("\n");
}

/** 构建分镜脚本生成任务；不传 preset 时保持旧行为（classic）。 */
export function buildStoryScriptTask({
    sourceText,
    prompt,
    characterRefs,
    preset,
    segmentSeconds,
    mergeMode,
    assetPrompt,
    shotPrompt,
    assetDedupe,
    assetLean,
}: {
    sourceText: string;
    prompt?: string;
    characterRefs?: string;
    preset?: StoryScriptPresetId | string | null;
    segmentSeconds?: unknown;
    mergeMode?: StoryScriptMergeMode | string | null;
    /** 资产列的自定义要求（不传 = 只用预设说明，输出与改造前逐字一致） */
    assetPrompt?: unknown;
    /** 分镜提示词 / 视频运动提示词的自定义要求（同上） */
    shotPrompt?: unknown;
    /** 资产描述去重（同名资产只在首现镜写全）；不传 = 任务书与改造前逐字一致 */
    assetDedupe?: boolean;
    /** 资产精简（资产列只写这一镜真正用到的）；不传 = 任务书与改造前逐字一致 */
    assetLean?: boolean;
}): string {
    return getStoryScriptPreset(preset).buildTask({ sourceText, prompt, characterRefs, segmentSeconds, mergeMode, assetPrompt, shotPrompt, assetDedupe, assetLean });
}

/** 构建「只重写某一镜」的任务书；不传 preset 时保持 classic。 */
export function buildStoryScriptRowTask({ preset, ...input }: StoryScriptRowTaskInput & { preset?: StoryScriptPresetId | string | null }): string {
    return getStoryScriptPreset(preset).buildRowTask(input);
}

// ---------------------------------------------------------------------------
// 分镜表「改」相关的纯函数：调序、逐镜/批量重生成、二次识别补资产、逐镜备注
// ---------------------------------------------------------------------------

/**
 * 调序：把第 `fromIndex` 行挪到 `toIndex`，并把 `shot_no` 重排成 1..N（顺序变了镜号也得跟着变）。
 *
 * 返回 `mapping`（**旧镜号 → 新镜号**）：逐镜图（`scriptRowAssets`）、按镜按资产（`scriptCellAssets`）、
 * 逐镜备注（`scriptRowNotes`）都是按镜号存的，不跟着挪就会出现「第 3 镜的图挂到别人身上」。
 */
export function reorderStoryScriptRows(
    rows: readonly StoryScriptRow[],
    fromIndex: number,
    toIndex: number,
): { rows: StoryScriptRow[]; mapping: Map<number, number> } {
    const list = rows.map((row, index) => ({ row, shotNo: Number(row.shot_no) || index + 1 }));
    const mapping = new Map<number, number>();
    if (fromIndex < 0 || fromIndex >= list.length || toIndex < 0 || toIndex >= list.length || fromIndex === toIndex) {
        list.forEach((entry, index) => mapping.set(entry.shotNo, index + 1));
        return { rows: rows.map((row) => ({ ...row })), mapping };
    }
    const [moved] = list.splice(fromIndex, 1);
    list.splice(toIndex, 0, moved);
    const next = list.map((entry, index) => {
        mapping.set(entry.shotNo, index + 1);
        return { ...entry.row, shot_no: index + 1 };
    });
    return { rows: next, mapping };
}

/** 把「镜号 → 数组」的键按 mapping 挪位置；没在 mapping 里的旧键原样保留（宁可留着也别丢数据）。 */
function remapShotNumberKeys<T>(map: unknown, mapping: Map<number, number>, parse: (key: string) => { shotNo: number; rest: string } | null, build: (shotNo: number, rest: string) => string): Record<string, T> {
    const out: Record<string, T> = {};
    if (!map || typeof map !== "object" || Array.isArray(map)) return out;
    for (const [key, value] of Object.entries(map as Record<string, T>)) {
        const parsed = parse(key);
        if (!parsed) continue;
        const nextShotNo = mapping.get(parsed.shotNo) ?? parsed.shotNo;
        out[build(nextShotNo, parsed.rest)] = value;
    }
    return out;
}

/** 逐镜图（`metadata.scriptRowAssets`）跟着镜号一起挪。 */
export function remapStoryScriptRowAssets(map: unknown, mapping: Map<number, number>): StoryScriptRowAssetMap {
    const normalized = normalizeStoryScriptRowAssetMap(map);
    return remapShotNumberKeys<StoryScriptRowAssetMap[string]>(
        normalized,
        mapping,
        (key) => {
            const shotNo = Number(key);
            return Number.isFinite(shotNo) && shotNo > 0 ? { shotNo, rest: "" } : null;
        },
        (shotNo) => String(shotNo),
    );
}

/** 按镜按资产（`metadata.scriptCellAssets`）跟着镜号一起挪，列 key 不动。 */
export function remapStoryScriptCellAssets(
    map: unknown,
    mapping: Map<number, number>,
    extras?: readonly StoryScriptExtraColumn[] | null,
): StoryScriptCellAssetMap {
    const normalized = normalizeStoryScriptCellAssetMap(map, extras);
    return remapShotNumberKeys<StoryScriptCellAssetMap[string]>(
        normalized,
        mapping,
        (key) => {
            const parsed = parseScriptCellAssetKey(key, extras);
            return parsed ? { shotNo: parsed.shotNo, rest: parsed.columnKey } : null;
        },
        (shotNo, rest) => `${shotNo}:${rest}`,
    );
}

/** 逐镜备注（`metadata.scriptRowNotes`）跟着镜号一起挪。 */
export function remapStoryScriptRowNotes(map: unknown, mapping: Map<number, number>): Record<string, string> {
    return remapShotNumberKeys<string>(
        normalizeStoryScriptRowNoteMap(map),
        mapping,
        (key) => {
            const shotNo = Number(key);
            return Number.isFinite(shotNo) && shotNo > 0 ? { shotNo, rest: "" } : null;
        },
        (shotNo) => String(shotNo),
    );
}

/** 统一收成「键是正整数字符串、值是非空字符串」，丢掉空备注。 */
export function normalizeStoryScriptRowNoteMap(map: unknown): Record<string, string> {
    const out: Record<string, string> = {};
    if (!map || typeof map !== "object" || Array.isArray(map)) return out;
    for (const [key, value] of Object.entries(map as Record<string, unknown>)) {
        const shotNo = Number(key);
        if (!Number.isFinite(shotNo) || shotNo <= 0) continue;
        if (typeof value !== "string") continue;
        const note = value.trim();
        if (!note) continue;
        out[String(shotNo)] = note;
    }
    return out;
}

/** 读某一镜的备注（没有 / 非法 → 空串）。 */
export function storyScriptRowNote(map: unknown, shotNo: unknown): string {
    const key = Number(shotNo);
    if (!Number.isFinite(key) || key <= 0) return "";
    const normalized = normalizeStoryScriptRowNoteMap(map);
    return normalized[String(key)] || "";
}

/** 写某一镜的备注，返回**新的 map**；传空 = 删掉这一镜的备注。 */
export function setStoryScriptRowNote(map: unknown, shotNo: unknown, note: string | null | undefined): Record<string, string> {
    const next = normalizeStoryScriptRowNoteMap(map);
    const key = Number(shotNo);
    if (!Number.isFinite(key) || key <= 0) return next;
    const text = typeof note === "string" ? note.trim() : "";
    if (text) next[String(key)] = text;
    else delete next[String(key)];
    return next;
}

/** 二次识别「补资产」的一个目标：资产列 + 它在当前预设下的描述列。 */
export type StoryScriptAssetFillTarget = {
    /** 资产列 key（`character_1` / `scene` / `prop` / `blocking`…） */
    key: string;
    /** 列名（角色1 / 场景…），写进任务书用 */
    label: string;
    role: ScriptAssetRole;
    /** 同组、且在当前预设里真实存在的描述列 key */
    textKeys: string[];
};

/**
 * 这一行**缺哪些资产**：以资产列为锚（角色1 / 角色2 / 场景 / 道具 / 人物站位），
 * 「整组都空」才算缺失 —— 名字列或任意一条描述列有内容，就认为这一组已经统计过了。
 *
 * 表里写成 `无` 的值按空处理（`storyScriptCellText` 口径），所以模型偷懒写「无」的格子也会被认成缺失。
 */
export function collectStoryScriptAssetFillTargets(
    preset: StoryScriptPresetId | string | null | undefined,
    row: StoryScriptRow | null | undefined,
    extras?: readonly StoryScriptExtraColumn[] | null,
): StoryScriptAssetFillTarget[] {
    if (!row) return [];
    const columns = getStoryScriptColumnsWithExtras(preset, extras);
    const byKey = new Map(columns.map((column) => [column.key, column]));
    const targets: StoryScriptAssetFillTarget[] = [];
    for (const [key, spec] of Object.entries(SCRIPT_ASSET_COLUMN_SPECS)) {
        if (!byKey.has(key)) continue;
        const textKeys = spec.textKeys.filter((textKey) => byKey.has(textKey));
        const groupKeys = [key, ...textKeys];
        if (groupKeys.some((groupKey) => storyScriptCellText(row[groupKey]))) continue;
        targets.push({ key, label: byKey.get(key)?.label || key, role: spec.role, textKeys });
    }
    // 自建资产列：只占一列（名字 + 描述二合一），空着就算缺失。
    for (const extra of extras || []) {
        if (!byKey.has(extra.key)) continue;
        if (storyScriptCellText(row[extra.key])) continue;
        targets.push({ key: extra.key, label: byKey.get(extra.key)?.label || extra.key, role: extra.role, textKeys: [] });
    }
    return targets;
}

/**
 * 「二次识别，只补缺失的资产」的任务书。
 *
 * 与整镜重生成（`buildRowTask`）的区别：**只允许补空**——已有内容的列一个字都不许动，
 * 输出也只要那几个缺失字段。这样用户已经满意的画面描述 / 提示词不会被模型顺手改掉。
 */
export function buildStoryScriptAssetFillTask({
    preset,
    sourceText,
    row,
    targets,
    extras,
    assetPrompt,
}: {
    preset?: StoryScriptPresetId | string | null;
    sourceText: string;
    row: StoryScriptRow;
    targets: StoryScriptAssetFillTarget[];
    extras?: readonly StoryScriptExtraColumn[] | null;
    /** 「资产提示词」：补资产也算资产生成，同样吃这套自定义要求（不传 = 老行为） */
    assetPrompt?: unknown;
}): string {
    const columns = getStoryScriptColumnsWithExtras(preset, extras);
    const keySet = new Set(columns.map((column) => column.key));
    const wanted = targets.flatMap((target) => [target.key, ...target.textKeys].filter((key) => keySet.has(key)));
    const wantedLabels = targets
        .map((target) => `${target.label}${target.textKeys.length ? `（${target.textKeys.map((textKey) => columns.find((column) => column.key === textKey)?.label || textKey).join(" / ")}）` : ""}`)
        .join("、");
    const parts = [
        `下面是一张分镜表的第 ${row.shot_no} 镜。这一镜的**部分资产还没有统计出来**，请只补齐这些资产：${wantedLabels}。`,
        "## 硬性要求\n1. 只输出下面列出的字段，其它字段一律不要输出；\n2. 这一镜已经写好的内容（画面 / 动作 / 提示词等）一个字都不要改，也不要重复输出；\n3. 确实没有的资产就写 `无`，不要编造无关内容；\n4. 资产名要与表里其它镜头已有的写法保持一致：同一个场景 / 道具用同一个名字，同一个角色用同一套名字；\n5. 角色格**可以一格写多个名字**（用 `、` 分隔）：只要这个人出现在这一镜的画框里（哪怕一句台词都没有），就要把他的名字写进去，不许只写说话的人；\n6. 输出单个 JSON 对象（不要 markdown 代码块、不要解释、不要前后缀）。",
        `输出字段（只允许这些键）：\n${wanted.map((key) => `- \`${key}\`（${columns.find((column) => column.key === key)?.label || key}）`).join("\n")}`,
        `JSON 形状示例：${JSON.stringify(Object.fromEntries(wanted.map((key) => [key, ""])))}`,
        buildScriptAssetPromptSection(assetPrompt),
        // 补资产也是写角色描述 → 同样吃外貌差异化底线（否则二次识别会给同一个角色换一张脸）。
        buildScriptCharacterDiversitySection(assetPrompt),
        `这一镜当前的内容：\n${describeRowForContext(row, columns) || "（整行几乎都是空的）"}`,
    ].filter((part) => part.length > 0);
    // 上一镜只作为「名字 / 站位要能接上」的参考，不要求重写。
    if (sourceText.trim()) parts.push(`源剧本内容：\n${sourceText.trim()}`);
    return parts.join("\n\n");
}

/**
 * 把「补资产」结果并回原行：**只写空列**。
 *
 * 用户原话：「当镜的已出的其他内容不进行修改，只追加缺失的资产」——所以这里对已有内容的列
 * 一律跳过（哪怕模型硬塞了新值），模型写 `无` 的也不落库（免得格子从空变成「无」看不出差别）。
 */
export function mergeStoryScriptAssetFill(
    row: StoryScriptRow,
    patch: unknown,
    columns: StoryScriptColumn[] = STORY_SCRIPT_CLASSIC_COLUMNS,
): StoryScriptRow {
    if (!patch || typeof patch !== "object" || Array.isArray(patch)) return row;
    const byKey = new Map(columns.map((column) => [column.key, column]));
    const next: StoryScriptRow = { ...row };
    for (const [rawKey, rawValue] of Object.entries(patch as Record<string, unknown>)) {
        const column = byKey.get(rawKey);
        // 只认当前预设里存在、且不是数字列（镜号 / 时长不许被补资产改掉）。
        if (!column || column.numeric) continue;
        if (storyScriptCellText(next[rawKey])) continue;
        const value = toText(rawValue).trim();
        if (!storyScriptCellText(value)) continue;
        next[rawKey] = value;
    }
    return next;
}

function stripCodeFence(text: string): string {
    const trimmed = text.trim();
    const fence = trimmed.match(/^```[a-zA-Z]*\s*([\s\S]*?)\s*```$/);
    return fence ? fence[1].trim() : trimmed;
}

/**
 * 读一个单元格当文本用：模型按约定把「没有内容」写成 `无`（以及 `无。` / `None` 之类变体），
 * 这些值对提示词没意义，统一折算成空串，交给调用方按「缺列」处理。
 */
export function storyScriptCellText(value: unknown): string {
    const text = toText(value);
    if (!text) return "";
    return /^(无|没有|none|null|n\/a)[。.！!]?$/i.test(text) ? "" : text;
}

/** 把若干段提示词拼起来：丢掉空段、去掉重复段，用换行连接。 */
export function joinStoryScriptPromptParts(parts: unknown[]): string {
    const seen = new Set<string>();
    const kept: string[] = [];
    for (const part of parts) {
        const text = storyScriptCellText(part);
        if (!text || seen.has(text)) continue;
        seen.add(text);
        kept.push(text);
    }
    return kept.join("\n");
}

/**
 * 视频节点最终的提示词 = **视频段**（视频运动提示词 / 镜头运动），**不拼分镜提示词**。
 *
 * 2026-10-19 用户明确要求：「一键铺链路创建出的视频节点中不需要添加分镜表中的分镜提示词」。
 * 原因是口径本来就不该重复——分镜提示词是「这一镜长什么样」，已经写进本镜的文本节点、并拿来
 * 生成关键帧图片了；视频节点拿到的是这张关键帧（首帧），再灌一遍整段画面描述只会稀释运镜与
 * 动作指令（长提示词里模型最容易丢掉的就是「怎么动」）。
 *
 * 所以视频节点的提示词来源收敛成一处：`buildShotPrompts().videoPrompt`。
 * 预设自己的兜底仍然有效（经典预设缺 `video_motion_prompt` 时用 角色动作 + 画面描述 … 拼一段），
 * 那是「运镜列缺失时的兜底」，不是把分镜提示词整段搬过来。
 */
export function buildVideoNodePrompt(videoPrompt: unknown): string {
    return storyScriptCellText(videoPrompt);
}

/**
 * 模型幻觉出来的「附件引用」杂质（用户 2026-11-23 报障：分镜表 / 视频提示词里混进
 * `@image#1:Clipboard_Screenshot.png`、`@image#2:Clipboard_Screenshot-1.png`）：
 * 画布自己的引用语法只有 `@图片N`（i18n `imageReferences.label`），`@image#N[:文件名]`
 * 是模型把对话附件的文件名当引用语法抄进了正文 —— 对下游生图 / 生视频毫无意义，
 * 还会被铺链路原样带进视频节点提示词。解析行时一律剥掉（token 前的空格一并吃掉）。
 */
const STORY_SCRIPT_ATTACHMENT_TOKEN = /\s*@image\s*#\s*\d+(?:\s*[:：]\s*\S+)?/g;

function toText(value: unknown): string {
    if (value === null || value === undefined) return "";
    if (typeof value === "string") return value.replace(STORY_SCRIPT_ATTACHMENT_TOKEN, "").trim();
    if (typeof value === "number" || typeof value === "boolean") return String(value);
    if (Array.isArray(value)) return value.map(toText).filter(Boolean).join("、");
    if (typeof value === "object") return Object.values(value as Record<string, unknown>).map(toText).filter(Boolean).join("、");
    return "";
}

function toInt(value: unknown, fallback: number): number {
    if (typeof value === "number" && Number.isFinite(value)) return Math.max(0, Math.round(value));
    const match = String(value ?? "").match(/\d+(\.\d+)?/);
    if (!match) return fallback;
    const parsed = Number(match[0]);
    return Number.isFinite(parsed) ? Math.max(0, Math.round(parsed)) : fallback;
}

/** 按列定义把模型返回的一行规范化为 StoryScriptRow（列驱动，未知列一律丢弃）。 */
export function normalizeStoryScriptRow(raw: unknown, index: number, columns: StoryScriptColumn[] = STORY_SCRIPT_CLASSIC_COLUMNS): StoryScriptRow {
    const source = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
    const row = { shot_no: index + 1, duration: 0 } as StoryScriptRow;
    for (const column of columns) {
        // 键名优先英文 key；模型若按中文列名给键，也一并接住。
        const rawValue = source[column.key] !== undefined ? source[column.key] : source[column.label];
        if (column.numeric) {
            row[column.key] = toInt(rawValue, column.key === "shot_no" ? index + 1 : 3);
        } else {
            row[column.key] = toText(rawValue);
        }
    }
    // 时长缺失时给个 3 秒兜底（toInt 已处理 "2-5" / "3秒" 这类写法）。
    if (columns.some((column) => column.key === "duration") && !Number(row.duration)) row.duration = 3;
    if (!row.shot_no) row.shot_no = index + 1;
    return row;
}

export type StoryScriptParseResult =
    | { ok: true; title: string; rows: StoryScriptRow[] }
    | {
          ok: false;
          error: string;
          /**
           * 模型**没有出表、而是在反问**：返回 `{ title, rows: [] }` 外加
           * `clarification` / `conflicts` 一类的说明（2026-11-05 用户实样：
           * 「要求输出19镜，但实际正文包含镜头1—31…请确认」）。
           * 生成侧据此自动重试一次「不要反问、直接出表」，而不是直接把这句话拍给用户。
           */
          needsClarification?: boolean;
          /**
           * 返回**看起来像在写 JSON**（以 `{` / `[` 开头），但宽松修复后仍解不出表。
           * 常见于字符串里裸换行、被截断、或 `{` 后直接跟中文正文。生成侧据此再压一次「只出合法 JSON」。
           */
          needsFormatRetry?: boolean;
      };

/** 模型是不是「开了头写 JSON、却没写成」——给生成侧决定要不要格式重试。 */
export function isStoryScriptBrokenJsonAttempt(text: string): boolean {
    const raw = stripCodeFence(String(text || "")).replace(/^\uFEFF/, "").trim();
    if (!raw) return false;
    return raw.startsWith("{") || raw.startsWith("[");
}

/**
 * 从上往下扫一遍，取出所有「顶层完整 JSON 值」（对象 / 数组）。
 * 字符串里的括号不计入深度 —— 于是 JSONL（多个顶层对象顺序拼接）能逐个被抠出来，
 * 而 `{ "rows": [...] }` 只会被当成一个整体（里面的行仍是它的子节点，不会被重复切出来）。
 */
function extractTopLevelJsonValues(text: string): unknown[] {
    const values: unknown[] = [];
    let depth = 0;
    let start = -1;
    let inString = false;
    let escaped = false;
    for (let index = 0; index < text.length; index += 1) {
        const char = text[index];
        if (inString) {
            if (escaped) escaped = false;
            else if (char === "\\") escaped = true;
            else if (char === '"') inString = false;
            continue;
        }
        if (char === '"') {
            inString = true;
            continue;
        }
        if (char === "{" || char === "[") {
            if (depth === 0) start = index;
            depth += 1;
            continue;
        }
        if (char === "}" || char === "]") {
            if (depth === 0) continue;
            depth -= 1;
            if (depth === 0 && start >= 0) {
                const slice = text.slice(start, index + 1);
                start = -1;
                try {
                    values.push(JSON.parse(slice));
                } catch {
                    // 片段夹了裸换行 / 尾逗号 / 半截括号时，走与 overlay 同一套宽松修复。
                    const lenient = parseJsonLenient(slice);
                    if (lenient !== undefined) values.push(lenient);
                }
            }
        }
    }
    return values;
}

/**
 * 把抠出来的顶层 JSON 值摊平成行。模型不爱守契约，这里容忍四种常见形态：
 *  - 契约对象 `{ title, rows: [...] }`（也可能把数组塞进 shots / storyboard / data 等任意字段）；
 *  - 裸对象序列（JSONL / 逐行 JSON / 前后裹说明文字）；
 *  - 单个裸对象 —— 单镜重生成时最常见；
 *  - 镜号做键的字典 `{ "1": {...}, "2": {...} }`。
 * 只有「整段 JSON.parse 失败」时才会走到这里，正常契约不走这条路。
 */
function collectStoryScriptRows(values: unknown[], columns: StoryScriptColumn[]): { title: string; rows: StoryScriptRow[] } {
    const rows: StoryScriptRow[] = [];
    const isRowLike = (record: Record<string, unknown>) => columns.some((column) => record[column.key] !== undefined || record[column.label] !== undefined);
    const addRow = (record: Record<string, unknown>) => {
        rows.push(normalizeStoryScriptRow(record, rows.length, columns));
    };
    const consume = (item: unknown) => {
        if (Array.isArray(item)) {
            item.forEach(consume);
            return;
        }
        if (!item || typeof item !== "object") return;
        const record = item as Record<string, unknown>;
        if (Array.isArray(record.rows)) {
            record.rows.forEach(consume);
            return;
        }
        if (isRowLike(record)) {
            addRow(record);
            return;
        }
        // 不是一行、也没有 rows：整表可能被塞在某个数组字段里（shots / storyboard / data …）
        const arrayValues = Object.values(record).filter((value) => Array.isArray(value)) as unknown[][];
        if (arrayValues.length) {
            arrayValues.forEach((list) => list.forEach(consume));
            return;
        }
        // 剩下的对象值：镜号字典，或再包一层的容器
        const objectValues = Object.values(record).filter((value) => value && typeof value === "object" && !Array.isArray(value)) as Record<string, unknown>[];
        if (objectValues.length) {
            objectValues.forEach(consume);
            return;
        }
        // 真正兜底：整段只有标量属性，就当它是一行
        if (Object.values(record).some((value) => value === null || typeof value !== "object")) addRow(record);
    };

    let title = "";
    for (const value of values) {
        if (value && typeof value === "object" && !Array.isArray(value)) {
            const record = value as Record<string, unknown>;
            // 标题只从「非行」的容器上取，免得某一行恰好有 title 列时被误当成表名
            if (!title && !isRowLike(record) && typeof record.title === "string") title = record.title.trim();
        }
        consume(value);
    }
    return { title, rows };
}

/**
 * 第五 / 六套：模型把**整个回复**吐成一整段长视频脚本（没有 JSON / 表格容器）时的兜底。
 *
 * 现象：格式段要求「`video_motion_prompt` 是一整段脚本」，模型有时会理解成「整个回复只写脚本正文」
 * —— 于是 JSON / JSONL / Markdown 表格 / 逐镜标签块四路全落空，报「无法解析为分镜表结构」。
 * 这里按镜号把整段切回一行一镜，整块文本填进 `video_motion_prompt`，其余列交给
 * `normalizeStoryScriptRow` 的预设兜底（镜号 / 时长照常可用）。
 * 判据故意紧：必须有明确的 `镜头N｜起—止秒` 或 `### 视频N（X秒）` 标题，
 * 纯说明文字 / 上游报错字符串不会被吞进来。
 */
function parseLongVideoScriptRows(text: string, columns: StoryScriptColumn[]): StoryScriptRow[] {
    if (!columns.some((column) => column.key === "video_motion_prompt")) return [];
    const ghostBlocks = extractGhostVideoScriptBlocks(text);
    const blocks = ghostBlocks.length ? ghostBlocks : extractMuseVideoScriptBlocks(text);
    if (!blocks.length) return [];
    const byShot = new Map<number, (typeof blocks)[number]>();
    for (const block of blocks) byShot.set(block.shotNo, block);
    return [...byShot.entries()]
        .sort(([a], [b]) => a - b)
        .map(([shotNo, block], index) => {
            const record: Record<string, unknown> = { shot_no: shotNo, video_motion_prompt: block.text };
            if (block.seconds > 0) record.duration = Math.round(block.seconds);
            return normalizeStoryScriptRow(record, index, columns);
        });
}

/* ── 第七套（魔漫）storyboard JSON → 分镜表行 ────────────────────────────────────────────
 *
 * 用户 2026-11-06 给的实样（魔漫技能的输出形态）：
 * `{ "id": "storyboard_02", "duration": "6.0s", "merged_from_shots": "镜3—镜4",
 *    "opening_state": { summary, role_positions, action_end_position, prop_states, emotion_anchor },
 *    "ending_state": { … }, "prompt": "0.00—1.50：【局部特写，微幅下移】…\n1.50—6.00：【双人中景，缓慢后移】…",
 *    "content": "独白|旁白|结婚五十年，她忘了所有人。…|calm", "source_material": { … } }`
 *
 * 这类 JSON 与契约（`{ rows: [{ shot_no, duration, video_motion_prompt … }] }`）**不是一套字段**：
 * 它只有 `duration` 恰好与列同名，其余全落空 —— 走通用 JSON 通道会得到「只有时长、视频列空白」的
 * 半残表（用户看到的就是「视频运动提示词没识别出来」）。所以这里单开一条通道，只认这一种形状：
 *   - 必须同时有 `prompt`（非空字符串）与至少两个魔漫特征键；
 *   - `prompt` → `video_motion_prompt`（换行原样保留，被压平时按时间码还原）；
 *   - `content`（`类型|说话人|台词|情绪`）→ `dialogue` / `emotion`；
 *   - `opening_state` → 画面描述 / 角色动作 / 人物站位，`ending_state` 的 summary 补进画面描述。
 * ⚠️ 判据里带上 `prompt` 是必须的：普通契约行没有 `prompt` 键，绝不会被这条通道吞掉。
 */
const MOMAN_RECORD_KEYS = ["duration", "drama_type", "merged_from_shots", "opening_state", "ending_state", "role_ids", "scene_ids", "prop_ids", "content", "source_material"] as const;

function isMomanStoryboardRecord(record: Record<string, unknown>): boolean {
    if (typeof record.prompt !== "string" || !record.prompt.trim()) return false;
    if (MOMAN_RECORD_KEYS.filter((key) => record[key] !== undefined).length >= 2) return true;
    // 精简形态 `{ id: "storyboard_09", prompt: "…" }`：用户常常只把这一镜的 id + prompt 贴回来。
    // 认它，视频列才能带上 `【分镜信息】`；不认就会掉到「只有 prompt 字面量」那一级（内容对、元信息丢）。
    return /storyboard/i.test(String(record.id ?? ""));
}

/** `独白|旁白|结婚五十年，她忘了所有人。他便每天重新追她一次。|calm` → 台词 / 情绪。 */
function momanContentParts(value: unknown): { dialogue: string; emotion: string } {
    const text = toText(value);
    if (!text) return { dialogue: "", emotion: "" };
    const parts = text.split("|").map((item) => item.trim());
    if (parts.length < 2) return { dialogue: text, emotion: "" };
    const [kind, speaker, line, mood] = parts;
    // 四段式：`类型 | 说话人 | 台词 | 情绪`；三段式则第三段当台词。
    const quote = parts.length >= 4 ? line : parts.slice(2).join("|").trim();
    const body = quote || line || "";
    const dialogue = body ? (speaker ? `${speaker}：“${body}”` : body) : "";
    return { dialogue, emotion: mood || kind || "" };
}

/** 任意值 → 去空白的单行文本（数组按 `、` 连）。 */
function momanText(value: unknown): string {
    if (Array.isArray(value)) return value.map((item) => momanText(item)).filter(Boolean).join("、");
    if (value === null || value === undefined) return "";
    if (typeof value === "object") return "";
    return String(value).replace(/\r?\n+/g, " ").trim();
}

/**
 * storyboard 的一条 → **完整的**视频运动提示词（2026-11-06 第五次报障）。
 *
 * 前几版只把 `prompt` 搬进视频列，用户要的是「整条 storyboard 都进去」：
 * `prompt` 是分段运镜正文，但 `opening_state` / `ending_state`（站位、动作落点、道具状态、
 * 情绪锚点）、`role_ids` / `prop_ids` / `scene_ids`（锚点引用）、`content`（台词与情绪）、
 * `source_material`（原始文本）同样是这一镜的信息，缺了就等于把一条 storyboard 截掉一半。
 *
 * 口径：
 *   - `prompt` **逐字放最前**（一个字不改，只把压平的换行还原）；
 *   - 其余字段按 JSON 原顺序逐条以 `【标签】值` 附后，**空字段整行不写**（不留空壳标签）；
 *   - 数组用 `、` 连，嵌套对象按子字段拆行；
 *   - 每次都从 record 重组，所以对同一份源稿多次调用结果恒定（幂等）。
 */
export function buildMomanVideoPrompt(record: Record<string, unknown>): string {
    if (!record || typeof record !== "object") return "";
    const prompt = reflowLongVideoScript(String(record.prompt ?? "").trim(), "moman");
    const lines: string[] = [];
    if (prompt) lines.push(prompt);
    const push = (label: string, value: string) => {
        if (value) lines.push(`【${label}】${value}`);
    };
    // ① 分镜元信息：只写有的项，缺项不占位。
    const meta = [
        momanText(record.id),
        momanText(record.duration) ? `时长 ${momanText(record.duration)}` : "",
        momanText(record.drama_type),
        momanText(record.merged_from_shots) ? `合并自 ${momanText(record.merged_from_shots)}` : "",
    ].filter(Boolean);
    if (meta.length) push("分镜信息", meta.join(" ｜ "));
    // ② 锚点引用：画布里的 `@role_xxx` / `@scene_xxx` / `@prop_xxx`，生成时用来绑定资产。
    push("场景", momanText(record.scene_ids) || momanText(record.scene_id));
    push("角色", momanText(record.role_ids));
    push("道具", momanText(record.prop_ids));
    // ③ 首尾状态：这两块是「一镜怎么开始、怎么落地」，视频续接全靠它们。
    const states: Array<{ label: string; keys: Array<[string, string]> }> = [
        {
            label: "开场",
            keys: [
                ["状态", "summary"],
                ["承接台词", "last_line_from_previous"],
                ["人物站位", "role_positions"],
                ["动作落点", "action_end_position"],
                ["道具状态", "prop_states"],
                ["情绪锚点", "emotion_anchor"],
            ],
        },
        {
            label: "结束",
            keys: [
                ["状态", "summary"],
                ["落点台词", "last_line"],
                ["人物站位", "role_positions"],
                ["动作落点", "action_end_position"],
                ["道具状态", "prop_states"],
                ["情绪锚点", "emotion_anchor"],
            ],
        },
    ];
    const stateOf = (key: string) => (record[key] && typeof record[key] === "object" ? (record[key] as Record<string, unknown>) : {});
    for (const { label, keys } of states) {
        const state = stateOf(label === "开场" ? "opening_state" : "ending_state");
        for (const [name, key] of keys) {
            push(name === "状态" ? `${label}状态` : `${label}·${name}`, momanText(state[key]));
        }
    }
    // ④ 台词与素材：`content` 是 `类型|说话人|台词|情绪`，逐字保留（不美化分隔符）。
    push("对白", String(record.content ?? "").replace(/\r?\n+/g, " ").trim());
    const material = record.source_material && typeof record.source_material === "object" ? (record.source_material as Record<string, unknown>) : {};
    push("原始文本", momanText(material.original_text));
    push("转写脚本", momanText(material.converted_script));
    return lines.join("\n");
}

/** storyboard JSON 的一条 → 一行分镜（键名对齐 `STORY_SCRIPT_CLASSIC_COLUMNS`）。 */
function momanRowRecord(record: Record<string, unknown>): Record<string, unknown> {
    const prompt = reflowLongVideoScript(String(record.prompt ?? ""), "moman");
    const pickState = (value: unknown) => (value && typeof value === "object" ? (value as Record<string, unknown>) : {});
    const opening = pickState(record.opening_state);
    const ending = pickState(record.ending_state);
    const { dialogue, emotion } = momanContentParts(record.content);
    // 景别 + 运镜取自第一段的方括号：`0.00—1.50：【局部特写，微幅下移】…` → `局部特写，微幅下移`
    const bracket = prompt.match(/【([^】]+)】/)?.[1]?.trim() || "";
    const summaries = [toText(opening.summary), toText(ending.summary)].filter(Boolean);
    return {
        duration: toText(record.duration),
        shot: bracket,
        visual_description: summaries.join(" → "),
        character_action: toText(opening.action_end_position),
        blocking: toText(opening.role_positions),
        dialogue,
        emotion: emotion || toText(opening.emotion_anchor),
        // 视频列放**整条 storyboard**（prompt 在最前，状态/锚点/台词/素材逐条附后），不是只取 prompt。
        video_motion_prompt: buildMomanVideoPrompt(record),
        shot_prompt: "",
        style_prompt: "",
        sound: "",
    };
}

/**
 * 把「复制走形」的 JSON 修回可解析（2026-11-06 第二次报障的根因）：
 * 用户从聊天窗口把 storyboard JSON 粘进画布后，`prompt` 里原本的 `\n` 转义常被还原成**真实换行**
 * —— `JSON.parse` 直接抛错，`extractTopLevelJsonValues` 把整段丢掉，overlay 拿不到源稿，
 * 视频列于是留着模型自己另写的一段（形态对、内容不对，用户看到的就是「识别错了」）。
 *
 * 只做三件收窄的修复，不改变语义：
 *  ① 字符串内的裸 `\n` / `\r` / `\t` → 转义回去；
 *  ② 尾随逗号（`,}` / `,]`）丢掉；
 *  ③ 其它字符原样（绝不碰字符串外的引号配对）。
 */
function repairJsonishText(text: string): string {
    let out = "";
    let inString = false;
    let escaped = false;
    for (let index = 0; index < text.length; index += 1) {
        const char = text[index];
        if (inString) {
            if (escaped) {
                out += char;
                escaped = false;
                continue;
            }
            if (char === "\\") {
                out += char;
                escaped = true;
                continue;
            }
            if (char === "\n") {
                out += "\\n";
                continue;
            }
            if (char === "\r") {
                out += "\\r";
                continue;
            }
            if (char === "\t") {
                out += "\\t";
                continue;
            }
            if (char === '"') {
                inString = false;
                out += char;
                continue;
            }
            out += char;
            continue;
        }
        if (char === '"') {
            inString = true;
            out += char;
            continue;
        }
        if (char === "," && /^\s*[}\]]/.test(text.slice(index + 1, index + 40))) continue;
        out += char;
    }
    return out;
}

/** 补齐未闭合的括号：用户只粘了数组里的一段（`[{…},`）时，尾部补 `]` / `}` 才能 parse。 */
function closeUnbalancedJson(text: string): string {
    const stack: string[] = [];
    let inString = false;
    let escaped = false;
    for (let index = 0; index < text.length; index += 1) {
        const char = text[index];
        if (inString) {
            if (escaped) escaped = false;
            else if (char === "\\") escaped = true;
            else if (char === '"') inString = false;
            continue;
        }
        if (char === '"') {
            inString = true;
            continue;
        }
        if (char === "{") stack.push("}");
        else if (char === "[") stack.push("]");
        else if ((char === "}" || char === "]") && stack.length) stack.pop();
    }
    let tail = inString ? '"' : "";
    while (stack.length) tail += stack.pop() as string;
    return text.replace(/,\s*$/, "") + tail;
}

/** 宽松解析：原样 → 修走形 → 补括号，三种都试，全失败返回 `undefined`。 */
function parseJsonLenient(slice: string): unknown {
    const repaired = repairJsonishText(slice);
    const candidates = [slice, repaired, closeUnbalancedJson(repaired)];
    for (const candidate of candidates) {
        if (!candidate.trim()) continue;
        try {
            return JSON.parse(candidate);
        } catch {
            // 换下一种
        }
    }
    return undefined;
}

/**
 * 按**顶层 `{}` 配对**切出所有对象片段（只切不 parse）。
 *
 * 为什么需要它（2026-11-06 第七次报障）：源稿里贴了**多个 storyboard**（或前后还带说明文字）时，
 * 严格级的括号配对拿到的片段是准的，只是每个片段自己走形（多逗号 / 裸引号）parse 失败；
 * 而宽松级的两种切法「整段」「首个 `{` 到最后一个 `}`」都会把多个对象**粘成一个**去 parse，
 * 必然失败 —— 于是三级全落空，overlay 静默返回原表，视频列仍是模型自编的那段。
 *
 * 裸引号（对白 `"…"` 被还原成未转义）会让字符串状态错乱、切分不可信；
 * 所以调用方还会用 `maskMomanPromptValues` 先把 `prompt` 值挖成占位符再切一次。
 */
function splitTopLevelJsonSlices(text: string): string[] {
    const slices: string[] = [];
    let depth = 0;
    let start = -1;
    let inString = false;
    let escaped = false;
    for (let index = 0; index < text.length; index += 1) {
        const char = text[index];
        if (inString) {
            if (escaped) escaped = false;
            else if (char === "\\") escaped = true;
            else if (char === '"') inString = false;
            continue;
        }
        if (char === '"') {
            inString = true;
            continue;
        }
        if (char === "{") {
            if (depth === 0) start = index;
            depth += 1;
            continue;
        }
        if (char !== "}") continue;
        if (depth === 0) continue;
        depth -= 1;
        if (depth === 0 && start >= 0) {
            slices.push(text.slice(start, index + 1));
            start = -1;
        }
    }
    return slices;
}

/** `\"` / `\n` / `\t` 等转义还原成真字符（与 `extractMomanPromptLiterals` 同口径）。 */
function unescapeMomanLiteral(text: string): string {
    let out = "";
    let escaped = false;
    for (const char of text) {
        if (escaped) {
            out += char === "n" ? "\n" : char === "t" ? "\t" : char === "r" ? "\r" : char;
            escaped = false;
            continue;
        }
        if (char === "\\") {
            escaped = true;
            continue;
        }
        out += char;
    }
    return out;
}

const MOMAN_PROMPT_SLOT = "__MOMAN_PROMPT_";

/**
 * 把所有 `"prompt": "…"` 的**值**挖出来换成占位符，返回「打了码的文本 + 挖出来的值」。
 *
 * 为什么需要（2026-11-06 第五次报障的收尾）：`prompt` 是 storyboard 里唯一会带裸引号
 * （`发出对白："…"`）和真实换行的大字段，它一坏整段 JSON 就 parse 不动，
 * 只能退到「按字面量抓 prompt」的兜底 —— 而那条兜底**只有 prompt**，
 * `opening_state` / `ending_state` / 锚点 / `content` / `source_material` 全丢，
 * 用户看到的就是「上面的内容没加进去」。
 *
 * 挖掉它之后剩下的 JSON 是干净的（其它字段都是中文正文），修一遍就能 parse，
 * 整条 storyboard 的其它字段于是能一并拿到 —— 见 `extractMomanStoryboardRecords` 第三级。
 */
function maskMomanPromptValues(text: string): { text: string; values: string[] } {
    const values: string[] = [];
    const pattern = /"prompt"\s*:\s*"/g;
    let out = "";
    let cursor = 0;
    let match: RegExpExecArray | null = pattern.exec(text);
    while (match) {
        const valueStart = pattern.lastIndex;
        let index = valueStart;
        let escaped = false;
        while (index < text.length) {
            const char = text[index];
            if (escaped) {
                escaped = false;
                index += 1;
                continue;
            }
            if (char === "\\") {
                escaped = true;
                index += 1;
                continue;
            }
            if (char === '"') {
                const tail = text.slice(index + 1);
                // 收尾判据与 extractMomanPromptLiterals 一致：引号后跟 `,` / `}` / `]` 或已到末尾。
                if (/^\s*[,}\]]/.test(tail) || !tail.trim()) break;
            }
            index += 1;
        }
        values.push(unescapeMomanLiteral(text.slice(valueStart, index)));
        out += `${text.slice(cursor, valueStart)}${MOMAN_PROMPT_SLOT}${values.length - 1}__`;
        cursor = index;
        pattern.lastIndex = index + 1;
        match = pattern.exec(text);
    }
    out += text.slice(cursor);
    return { text: out, values };
}

/** 把占位符换回真值（parse 之后递归走一遍）。 */
function restoreMomanPromptValues(value: unknown, values: readonly string[]): unknown {
    if (typeof value === "string") {
        const hit = value.match(new RegExp(`^${MOMAN_PROMPT_SLOT}(\\d+)__$`));
        return hit ? values[Number(hit[1])] ?? "" : value;
    }
    if (Array.isArray(value)) return value.map((item) => restoreMomanPromptValues(item, values));
    if (value && typeof value === "object") {
        const out: Record<string, unknown> = {};
        for (const [key, item] of Object.entries(value as Record<string, unknown>)) out[key] = restoreMomanPromptValues(item, values);
        return out;
    }
    return value;
}

/**
 * 最后一道兜底：连 JSON 都拼不回去时，直接按 `"prompt": "…"` 抓字符串字面量。
 *
 * ⚠️ 收尾判据不能是「遇到第一个 `"` 就停」（2026-11-06 第四次报障「只摘取其中的一段」）：
 * storyboard 的 `prompt` 里带对白，用户从聊天窗口复制后 `\"` 常被还原成裸 `"`，
 * 例如 `发出对白："结婚五十年，她忘了所有人。"`。若见 `"` 就收尾，抓到的只是这段对白之前的半截，
 * 第二段时间码整段丢掉。所以只有「引号后面跟 `,` / `}` / `]`（可跨空白）或已到文本末尾」
 * 才算字符串结束，其余一律当正文里的引号照收。
 */
function extractMomanPromptLiterals(text: string): Record<string, unknown>[] {
    const records: Record<string, unknown>[] = [];
    const pattern = /"prompt"\s*:\s*"/g;
    let match: RegExpExecArray | null = pattern.exec(text);
    while (match) {
        let index = pattern.lastIndex;
        let escaped = false;
        let value = "";
        while (index < text.length) {
            const char = text[index];
            if (escaped) {
                value += char === "n" ? "\n" : char === "t" ? "\t" : char === "r" ? "\r" : char;
                escaped = false;
                index += 1;
                continue;
            }
            if (char === "\\") {
                escaped = true;
                index += 1;
                continue;
            }
            if (char === '"') {
                const tail = text.slice(index + 1);
                if (/^\s*[,}\]]/.test(tail) || !tail.trim()) break;
                value += char;
                index += 1;
                continue;
            }
            value += char;
            index += 1;
        }
        pattern.lastIndex = index + 1;
        const prompt = value.trim();
        if (prompt) records.push({ prompt });
        match = pattern.exec(text);
    }
    return records;
}

/**
 * 从任意文本里抠出所有 storyboard 对象（源稿与模型返回共用同一个抽取器）。
 * 容器形态都认：顶层数组、`{ storyboards: [...] }`、`{ rows: [...] }`（模型混用）、裸对象、JSONL。
 *
 * ⚠️ 四级抽取，**全部跑完再按 `id + prompt 前 60 字` 去重合并**：
 *  ① 严格：`extractTopLevelJsonValues`（括号配对 + JSON.parse）；
 *  ①-b 片段级修复：配对得到的每个片段再各自 `parseJsonLenient`（多逗号 / 走形）；
 *  ② 宽松：整段 / 首个 `{` 到最后一个 `}`（两种切法互斥，避免同一条被当两份）；
 *  ③ 兜底：把 `prompt` 值挖成占位符后重来（裸引号 / 真实换行全在它里面）；
 *  ④ 最后才按 `"prompt": "…"` 抓字面量（只有正文，没有首尾状态）。
 *
 * 🔴 **不能「捞到就走」**（2026-11-06 第七次报障）：用户贴 01+02 两份，01 是合法 JSON、
 * 02 的对白引号被聊天窗口还原成裸 `"`。严格级配对到 01 成功就 return，02 永远进不来 ——
 * 于是「贴了两份，表里只有一份是源稿，另一份仍是模型自编」。凡是通道之间可能互补，
 * 就必须合并去重，而不是先到先得。
 */
function extractMomanStoryboardRecords(raw: string): Record<string, unknown>[] {
    const text = String(raw ?? "");
    const records: Record<string, unknown>[] = [];
    const seen = new Set<string>();
    const consume = (item: unknown) => {
        if (Array.isArray(item)) {
            item.forEach(consume);
            return;
        }
        if (!item || typeof item !== "object") return;
        const record = item as Record<string, unknown>;
        if (isMomanStoryboardRecord(record)) {
            const key = `${String(record.id ?? "").trim()}::${String(record.prompt ?? "").slice(0, 60)}`;
            if (!seen.has(key)) {
                seen.add(key);
                records.push(record);
            }
            return;
        }
        const nested = Object.values(record).filter((value) => value && typeof value === "object");
        nested.forEach(consume);
    };

    // ① 严格：括号配对 + JSON.parse（可能只捞到其中一部分，所以下面还要继续补）。
    for (const value of extractTopLevelJsonValues(text)) consume(value);

    // ①-b 片段级修复：严格级配对是准的，只是每个片段自己走形（多逗号 / 裸引号）。
    //     逐个片段修 —— 多条 storyboard 各救各的；下面两种切法都会把多个对象「粘成一个」。
    for (const slice of splitTopLevelJsonSlices(text)) {
        const parsed = parseJsonLenient(slice);
        if (parsed !== undefined) consume(parsed);
    }

    // ② 整段 / 首个 `{` 到最后一个 `}`：两种切法互斥（源稿没夹说明文字时二者是同一份内容，
    //    都 parse 成功就会把同一条收两次 —— 去重能兜住，但少跑一次也省事）。
    const whole = parseJsonLenient(text.trim());
    if (whole !== undefined) consume(whole);
    else {
        const start = text.indexOf("{");
        if (start >= 0) {
            const lastClose = text.lastIndexOf("}");
            const slice = lastClose > start ? text.slice(start, lastClose + 1) : text.slice(start);
            const parsed = parseJsonLenient(slice);
            if (parsed !== undefined) consume(parsed);
        }
    }

    // ③ 把 `prompt` 的值整体挖掉换成占位符（坏字符全在它里面），剩下的修一遍就能 parse
    //    → 整条 storyboard 的其它字段（首尾状态、锚点、台词、素材）一并拿到，再把 prompt 塞回去。
    //    ⚠️ 这一步**无条件跑**：即使 ①② 已经捞到一份，另一份带裸引号的可能只有这里能救。
    const masked = maskMomanPromptValues(text);
    if (masked.values.length) {
        let restoredCount = 0;
        for (const slice of splitTopLevelJsonSlices(masked.text)) {
            const parsed = parseJsonLenient(slice);
            if (parsed === undefined) continue;
            restoredCount += 1;
            consume(restoreMomanPromptValues(parsed, masked.values));
        }
        if (!restoredCount) {
            const maskedWhole = parseJsonLenient(masked.text.trim());
            if (maskedWhole !== undefined) consume(restoreMomanPromptValues(maskedWhole, masked.values));
            else {
                const maskedStart = masked.text.indexOf("{");
                if (maskedStart >= 0) {
                    const maskedEnd = masked.text.lastIndexOf("}");
                    const slice = maskedEnd > maskedStart ? masked.text.slice(maskedStart, maskedEnd + 1) : masked.text.slice(maskedStart);
                    const parsed = parseJsonLenient(slice);
                    if (parsed !== undefined) consume(restoreMomanPromptValues(parsed, masked.values));
                }
            }
        }
    }
    if (records.length) return records;

    // ④ 连占位符都救不回来 → 至少把 `prompt` 抓出来（宁可只有正文，也不要空转）。
    return extractMomanPromptLiterals(text);
}

/**
 * 第七套的兜底解析：从整段返回里抠出所有 storyboard 对象并转成行。
 * 容器形态都认：顶层数组、`{ storyboards: [...] }`、`{ rows: [...] }`（模型混用）、裸对象。
 */
function parseMomanStoryboardRows(raw: string, columns: StoryScriptColumn[]): StoryScriptRow[] {
    if (!columns.some((column) => column.key === "video_motion_prompt")) return [];
    const records = extractMomanStoryboardRecords(raw);
    if (!records.length) return [];
    return records.map((record, index) => normalizeStoryScriptRow({ ...momanRowRecord(record), shot_no: index + 1 }, index, columns));
}

/**
 * 一段文本是不是「第七套认可的视频运动提示词」：至少两段 `0.00—1.50：` 形式的时间码。
 * 单独开一个断言出口，探针不依赖在别处重复写正则。
 */
export function isMomanVideoScript(text: unknown): boolean {
    const value = String(text ?? "");
    if (!value.trim()) return false;
    const hits = value.match(/\d+(?:\.\d+)?\s*[—–\-~～至]\s*\d+(?:\.\d+)?\s*(?:秒|s)?\s*[：:]/gi) || [];
    return hits.length >= 2;
}

/**
 * 单元格里塞了整个 storyboard JSON 时展开成完整提示词（取不到就把原文还回去）。
 * 整条 storyboard → `buildMomanVideoPrompt`（与源稿覆盖同一口径）；只有 `{ "prompt": … }` → 取 prompt。
 */
function unwrapMomanJsonPrompt(value: string): string {
    const text = String(value ?? "").trim();
    if (!text.startsWith("{")) return value;
    const start = text.indexOf("{");
    const end = text.lastIndexOf("}");
    if (start < 0 || end <= start) return value;
    try {
        const parsed: unknown = JSON.parse(text.slice(start, end + 1));
        if (parsed && typeof parsed === "object") {
            const record = parsed as Record<string, unknown>;
            if (isMomanStoryboardRecord(record)) return buildMomanVideoPrompt(record);
            if (typeof record.prompt === "string") return record.prompt;
        }
    } catch {
        // 不是合法 JSON（可能只是正文以 `{` 开头）→ 原样返回
    }
    return value;
}

/** 第七套时间码写法：`0.00` / `1.50`（两位小数，与用户实样一致）。 */
function momanSeconds(value: number): string {
    return Math.max(0, Number(value) || 0).toFixed(2);
}

/** 模型写的那半句话（去掉时间码前缀与【景别，运镜】括注）→ 能当素材的正文。 */
function momanSalvageBody(text: unknown): string {
    const raw = String(text ?? "");
    if (!raw.trim()) return "";
    return museOneLine(
        raw
            .replace(/\d+(?:\.\d+)?\s*[—–\-~～至]\s*\d+(?:\.\d+)?\s*(?:秒|s)?\s*[：:]/gi, " ")
            .replace(/[【\[][^】\]]{1,60}[】\]]/g, " "),
    );
}

/**
 * 把这一行的动作摊成「起.止—终.止」条目（至少两段，末段落在 `duration`）。
 *
 * 两种来源，优先用模型自己写的时间码：
 *  ① 动作列里已有 `0—5秒 A；5—10秒 B` 这种节拍 → 直接沿用（只在全部落在本镜时长内时才用，
 *     否则说明这份动作是按别的时长写的，交给 ② 重排）；
 *  ② 没有可用时间码 → 按 `duration` 均分 2~3 段，用句读把动作摊上去，缺的段写中性占位（不编剧情）。
 */
function momanBeatsOf(action: string, content: string, duration: number): Array<{ from: number; to: number; text: string }> {
    const explicit = Array.from(action.matchAll(/(\d+(?:\.\d+)?)\s*[—–\-~～至]\s*(\d+(?:\.\d+)?)\s*秒?\s*[：:]?\s*/g));
    if (explicit.length >= 2) {
        const beats = explicit
            .map((match, index) => {
                const start = (match.index ?? 0) + match[0].length;
                const end = index + 1 < explicit.length ? explicit[index + 1].index ?? action.length : action.length;
                return { from: Number(match[1]), to: Number(match[2]), text: museOneLine(action.slice(start, end)) };
            })
            .filter((beat) => beat.text && beat.to > beat.from);
        const inRange = beats.every((beat) => beat.from >= 0 && beat.to <= duration + 0.5);
        if (beats.length >= 2 && inRange) return beats;
    }
    const count = duration >= 12 ? 3 : 2;
    // 落到这里说明动作里的时间码不可用（超出本镜时长）→ 先把时间码抹掉再按句读摊，
    // 否则条目正文里会带着「0—5 秒」这种已经不属于这一镜的旧秒数。
    const clauses = `${museActionWithinShot(action, duration) || content}`
        .replace(/\d+(?:\.\d+)?\s*[—–\-~～至]\s*\d+(?:\.\d+)?\s*秒?\s*[：:]?\s*/g, " ")
        .split(/[；;。]/)
        .map((item) => item.trim())
        .filter(Boolean);
    const beats: Array<{ from: number; to: number; text: string }> = [];
    let cursor = 0;
    for (let index = 0; index < count; index += 1) {
        const to = index === count - 1 ? duration : Math.round(((duration * (index + 1)) / count) * 100) / 100;
        const fallback =
            index === 0
                ? content || "按本镜画面描述展开，机位与光位保持稳定"
                : index === count - 1
                  ? "落幅：动作收住，人物停在最后一个状态，环境动态持续"
                  : "过程：动作延续，机位与光位不变";
        beats.push({ from: cursor, to, text: clauses[index] || fallback });
        cursor = to;
    }
    return beats;
}

/**
 * 第七套「视频列没写够」的**确定性重建**：拿这一行已有的列，拼一份按时间码分段的一镜脚本。
 *
 * 为什么必须补（用户 2026-11-11 报障）：「执行第五套和第七套方案时，有几个镜头的视频运动提示词
 * 是空的，或者内容很少。」第五套至少还有 `composeMuseScriptFromRow`，第七套此前**一条兜底都没有**：
 * `normalizeStoryScriptMomanRows` 只在「空着 + 错列」时动手，空着且分镜列也不是时间码脚本
 * 就直接 return row —— 于是空的就是空的；写了但只有一段概括（`0.00—15.00：【中景，固定机位】…`）
 * 也照样原样留着（`isMomanVideoScript` 要求 ≥2 段，达不到时以前没有任何动作）。
 *
 * 原则与第四 / 八套一致：只用**这一行真实存在的值**，不编剧情；缺的段写中性占位，
 * 保证「时间码从 0.00 起、首尾相接、覆盖到最后一秒、每段带【景别，运镜】」这个结构一定成立。
 *
 * ⚠️ 幂等：拼出来的结果本身就满足 `isMomanVideoScript` + 长度下限，下一次 normalize 不会再动它。
 */
export function buildMomanScriptFromRow(row: StoryScriptRow, sourceText?: unknown, durationOverride?: number): string | null {
    /**
     * ⚠️ 用宽容解析（`momanRowDurationSeconds`）：表格格子可能被写成 `6秒` / `6s` / `0—6`，
     * `Number()` 会得到 `NaN` 再回落到默认段长 —— 于是 6 秒的行被铺成 3 个节拍共 15 秒，
     * 时间码又跑出本行时长（用户 2026-11-16 报障的同一类现象）。
     *
     * `durationOverride`：本行 `duration` 读不出来、但同表其余行能读出来时，由调用方传参照时长进来
     * （见 `momanPeerDurationSeconds`）。不给就按本行 / 默认段长。
     */
    const duration = Math.max(1, Math.round(durationOverride ?? 0) || Math.round(momanRowDurationSeconds(row?.duration)) || STORY_SCRIPT_SEGMENT_TARGET_SECONDS);
    const salvage = momanSalvageBody(sourceText);
    const content = museOneLine(row?.visual_description) || museOneLine(row?.key_visual) || salvage;
    const action = museOneLine(row?.character_action) || museOneLine(row?.blocking) || salvage;
    /**
     * ⚠️ 判「有没有素材」的口径要与 `hasMomanRowMaterial` 对齐（用户 2026-11-02 第二次报障）：
     * 旧实现只认「画面描述 / 关键视觉」与「角色动作 / 人物站位」两对列，于是「只有景别 + 场景 + 音效」
     * 的行会返回 `null` → 上游 `return row` 把那条照抄来的大镜头**原样留下**。
     * 现在的下限是「这一行随便有一列能被用」就出脚本：缺正文的段落由 `momanBeatsOf` 写中性占位
     * （不编剧情），比留一段 30 秒的错内容强。
     */
    if (!content && !action && !salvage && !hasMomanRowMaterial(row)) return null;
    const sceneName = museOneLine(row?.scene);
    /**
     * 光线只取**一两句**：`lighting_mood` / `scene_description` / `visual_description` 三列经常都在讲同一束光，
     * 全拼上去会得到「东侧晨光斜射；逆光勾边；院内偏暗；东侧有晨光盘进来」这种同义堆叠。
     */
    const light = (museLightSentences(row?.lighting_mood, row?.scene_description) || museLightSentences(row?.visual_description))
        .split("；")
        .slice(0, 2)
        .join("；");
    const dialogue = museOneLine(row?.dialogue);
    const sound = museOneLine(row?.sound);
    /** `shot` 列常写成「中景，固定机位」：第一段是景别，其余当运镜；没有就用镜头运动列 / 默认固定机位。 */
    const shotParts = museOneLine(row?.shot)
        .split(/[，,、；;/]/)
        .map((part) => part.trim())
        .filter(Boolean);
    const shotSize = shotParts[0] || "中景";
    const movement = museOneLine(row?.camera_movement) || shotParts.slice(1).join("，") || "固定机位";
    const beats = momanBeatsOf(action, content, duration);
    return beats
        .map((beat, index) => {
            const isFirst = index === 0;
            const isLast = index === beats.length - 1;
            /**
             * 一段只有四五个字（`0—5 秒：奶奶抬头`）等于没写：补上这一镜的画面内容 / 中性延续句，
             * 让每段都够独立指导生成（格式段要求「每一段都要能独立指导生成」）。
             */
            const body =
                beat.text.length >= 12
                    ? beat.text
                    : [beat.text, isFirst ? content : isLast ? "动作收住，画面停在最后一个状态" : "动作延续，机位与光位不变"]
                          .filter(Boolean)
                          .join("，");
            const parts = [body];
            if (isFirst) {
                if (sceneName) parts.push(`场景：${sceneName}`);
                if (light) parts.push(`光线：${light}`);
            }
            if (isLast) {
                if (dialogue) parts.push(`台词：${dialogue}`);
                if (sound) parts.push(`环境音：${sound}`);
                else if (!dialogue) parts.push("环境音延续，不新增音乐");
            }
            return `${momanSeconds(beat.from)}—${momanSeconds(beat.to)}：【${shotSize}，${movement}】${parts.filter(Boolean).join("；")}。`;
        })
        .join("\n");
}

/** 这一行有没有「能拿来重建」的素材（全是空行就别硬编一份假的时间码脚本）。 */
function hasMomanRowMaterial(row: StoryScriptRow): boolean {
    return ["visual_description", "key_visual", "character_action", "blocking", "scene", "scene_description", "dialogue", "sound", "shot"].some((key) =>
        museOneLine(row?.[key]),
    );
}

/** 第七套视频列「写了但没写够」的下限：两段时间码 + 每段景别运镜与动作，不会短于这个长度。 */
const MOMAN_MIN_SCRIPT_LENGTH = 90;

/**
 * `00:19` / `01:02:03` / `19` / `1.50` → 秒。
 *
 * 源剧本的分镜时间码常写成 `00 - 00:19`、`00:19 - 00:29`（mm:ss），第七套要求的是
 * `0.00—1.50`（小数秒）。两种都要能算成秒，否则「这格覆盖到第几秒」永远算不出来。
 */
function momanClockSeconds(token: unknown): number {
    const parts = String(token ?? "")
        .split(":")
        .map((part) => Number(part.trim()));
    if (!parts.length || parts.some((part) => !Number.isFinite(part))) return 0;
    if (parts.length === 1) return parts[0];
    if (parts.length === 2) return parts[0] * 60 + parts[1];
    return parts[0] * 3600 + parts[1] * 60 + parts[2];
}

/**
 * 这一格的时间码覆盖到第几秒（取所有 `起—止` 里最大的「止」；没有时间码返回 0）。
 *
 * 第七套的时间码必须是「从 `0.00` 起、覆盖到本行 `duration` 的最后一秒」。
 * 只看得出「有没有两段时间码」是不够的 —— 把源剧本里某条**未拆解的大镜头**（完整秒数，
 * 时间码跑到 30 秒甚至 60 秒）整段抄进第一行，形态上完全合格。
 *
 * ⚠️ 必须同时认 `mm:ss`：源剧本写成 `00 - 00:19 | …` 时，只认小数秒的旧实现会把「止」
 * 算成 `00`（`00 - 00` 被当成一段），于是越界校验整条失效（用户 2026-11-17 报障的真因之一）。
 */
function momanScriptSpan(text: unknown): number {
    const pattern = /(\d{1,2}(?::\d{2}){1,2}|\d+(?:\.\d+)?)\s*[—–\-~～至]\s*(\d{1,2}(?::\d{2}){1,2}|\d+(?:\.\d+)?)/g;
    let end = 0;
    for (const match of String(text ?? "").matchAll(pattern)) {
        const to = momanClockSeconds(match[2]);
        if (Number.isFinite(to) && to > end) end = to;
    }
    return end;
}

/**
 * 这一格是不是「照抄源剧本的原始分镜行」，而不是第七套要求的 `0.00—1.50：【景别，运镜】…`。
 *
 * 原始剧本的写法是 `00 - 00:19 | 中景至近景 | 手持微晃，正向跟拍 | …`（mm:ss + 管道分隔），
 * 模型整段抄进来时还常带 `**镜头 N**` 与 `<br>`。这种内容即使时间码没越界也不合格 ——
 * 它没有方括号景别运镜、没有按本行时长切段，喂给视频模型只会得到一条 19 秒的连续镜头。
 */
function isRawScriptDump(text: string): boolean {
    if (!text.trim()) return false;
    if (/<br\s*\/?>/i.test(text)) return true;
    if (/\*{0,2}\s*镜头\s*[0-9０-９]{1,2}\s*\*{0,2}\s*\|/.test(text)) return true;
    // 第七套的格式只收小数秒（`0.00—1.50`）。出现 ≥2 个 `mm:ss` 时间码，就一定是源剧本的写法。
    if ((text.match(/\d{1,2}:\d{2}(?::\d{2})?/g) || []).length >= 2) return true;
    const strictHeads = text.match(/(?:^|\n)\s*\d+\.\d+\s*[—–\-~～至]\s*\d+\.\d+\s*(?:秒|s)?\s*[：:]/g) || [];
    const pipes = (text.match(/\s\|\s/g) || []).length;
    return strictHeads.length < 2 && pipes >= 3;
}

/**
 * 本行 `duration` 压成秒数（宽容解析）。
 *
 * 表格是文本格子，`duration` 可能被写成 `6` / `6.0` / `6秒` / `6s` / `6 秒` —— 直接 `Number()`
 * 会把后面几种判成 `NaN`，⑤ 的时间码越界校验就整条失效。
 *
 * ⚠️ **区间写法必须先认出来**（用户 2026-11-02 第二次报障的真因之一）：源稿 storyboard 的
 * `duration` 常写成 `0—15` / `0.00—15.00` / `第0—4秒`（一镜的绝对起止），旧实现「取第一个数字」
 * 会得到 **0** → `seconds > 0` 不成立 → 返回 0 → ⑤ 的 `duration > 0` 直接短路，
 * **整条越界校验静默失效**。第一行于是原样留着那条「一镜到底」的大镜头，而第二行起本来就写对了
 * —— 用户看到的正是「只有第一镜有问题」。
 *
 * 区间口径：`起—止` 取 `止 - 起`（本镜真实时长）；差值太小（`3—4秒` 这种「约 X 秒」的写法）
 * 或退化区间取「止」，避免把 4 秒的行算成 1 秒。
 */
function momanRowDurationSeconds(value: unknown): number {
    const text = String(value ?? "");
    const range = text.match(/(\d+(?:\.\d+)?)\s*[—–\-~～至]\s*(\d+(?:\.\d+)?)/);
    if (range) {
        const from = Number(range[1]);
        const to = Number(range[2]);
        if (Number.isFinite(from) && Number.isFinite(to)) {
            const diff = to - from;
            const seconds = diff >= 2 ? diff : to;
            if (seconds > 0) return seconds;
        }
    }
    const matched = text.match(/\d+(?:\.\d+)?/)?.[0];
    const seconds = Number(matched ?? 0);
    return Number.isFinite(seconds) && seconds > 0 ? seconds : 0;
}

/**
 * 整表「可比时长」的中位数（只统计能读出行时长的那几行）。
 *
 * 用途：某一行 `duration` 是空的（模型漏写 / 源稿没给这一格）时，⑤ 的越界校验会整条短路，
 * 那行就会原样留下一条远超本镜的脚本。这时用同表其余行的中位时长当**参照系** —— 只用来判断
 * 「这一行的脚本是不是明显跑飞了」，不写回表格、不改变任何一行的 `duration` 显示值。
 * 整表都读不出时长 → 返回 0（无从判断，保持旧行为：不动）。
 */
function momanPeerDurationSeconds(rows: readonly StoryScriptRow[]): number {
    const values = rows.map((row) => momanRowDurationSeconds(row?.duration)).filter((seconds) => seconds > 0).sort((a, b) => a - b);
    if (!values.length) return 0;
    const middle = Math.floor(values.length / 2);
    const median = values.length % 2 ? values[middle] : (values[middle - 1] + values[middle]) / 2;
    return Math.max(1, Math.round(median));
}

/**
 * 第七套整表后处理（幂等）：保证 `video_motion_prompt` 是**按时间码分段**的形态。
 *
 * 处理五件事（都只在确实需要时动手）：
 *  ① 字面量 `\\n` / 被压成一行的段落在 → `reflowLongVideoScript(text, "moman")` 还原换行；
 *  ② 视频列空着、但 `shot_prompt` 里塞的是这份时间码脚本（模型写错列）→ 挪到视频列并清空分镜列；
 *  ③ 视频列整格是 JSON（`{"prompt": "…"}` / 整个 storyboard 对象）→ 取 `prompt` 字段；
 *  ④ **空着 / 只有一段概括 / 压根不是时间码形态** → 按这一行自己的列重建一份（见 `buildMomanScriptFromRow`）。
 *     没有 ④ 的话「模型偷懒少写」会原样留在表里，用户看到的就是「有几镜是空的或只有一句」。
 *  ⑤ **时间码跑出本行时长**（整段抄了源剧本未拆解的大镜头）→ 同样按本行列重建（见 `momanScriptSpan`）。
 */
export function normalizeStoryScriptMomanRows(rows: readonly StoryScriptRow[], preset?: StoryScriptPresetId | string | null): StoryScriptRow[] {
    if (!rows?.length) return rows as StoryScriptRow[];
    const columns = getStoryScriptColumns(preset);
    if (!columns.some((column) => column.key === "video_motion_prompt")) return rows as StoryScriptRow[];
    /**
     * 同表中位时长：本行 `duration` 空着时用它当参照（只判越界 / 定节拍，不写回表格）。
     * 没有它，`duration` 一格空着就等于「这一行的越界校验被关掉」，第一行会原样留下大镜头。
     */
    const peerDuration = momanPeerDurationSeconds(rows);
    return rows.map((row) => {
        const rawText = String(row.video_motion_prompt ?? "");
        const rowDuration = momanRowDurationSeconds(row.duration);
        const duration = rowDuration > 0 ? rowDuration : peerDuration;
        if (!rawText.trim()) {
            const shotText = String(row.shot_prompt ?? "");
            if (isMomanVideoScript(shotText) || /^\s*\{/.test(shotText)) {
                const text = unwrapMomanJsonPrompt(shotText);
                if (text && isMomanVideoScript(text)) return { ...row, video_motion_prompt: reflowLongVideoScript(text, "moman"), shot_prompt: "" };
            }
            // ④ 空着且分镜列也不是时间码脚本 → 用这一行的列重建。
            const rebuilt = buildMomanScriptFromRow(row, undefined, duration);
            return rebuilt ? { ...row, video_motion_prompt: rebuilt } : row;
        }
        const text = reflowLongVideoScript(unwrapMomanJsonPrompt(rawText), "moman");
        /**
         * ⑤ **时间码跑出本行时长**（用户 2026-11-16 报障：第一镜的视频运动提示词直接是
         * 源剧本那条「未拆解的大镜头」，完整秒数）。
         *
         * `isMomanVideoScript` 只数「有没有 ≥2 段时间码」，0.00—15.00 / 15.00—30.00 这种
         * 全片时间轴的镜头照样算合格，于是第一行留着整段原稿。判据：最大「止」明显超过本行
         * `duration`（容差 15% + 1 秒，扛住四舍五入与合并镜）→ 按本行自己的列重建。
         * 重建**不拿这段错内容当 salvage**，否则等于把大镜头正文换个头接着抄。
         *
         * ⚠️ `duration` 可能读不出来（格子空着 / 区间写法，后者已在 `momanRowDurationSeconds` 修掉）
         * —— 此时用同表中位时长，别让判据静默短路（用户 2026-11-02 第二次报障）。
         */
        const span = momanScriptSpan(text);
        /**
         * ⑤-a **整格是源剧本原样的分镜行**（`00 - 00:19 | 中景至近景 | 手持微晃…`，常带
         * `<br>` 与 `**镜头 N**`）。这种内容即使时间码没越界也不合格：没有方括号景别运镜、
         * 没按本行 `duration` 切段，喂给视频模型就是一条 19 秒的连续镜头。
         *
         * 它来自 `applyMomanVideoScriptOverlay`（源稿逐字进视频列）—— 源剧本的「一镜」
         * 往往是十几秒的大镜头，与表格行粒度天然不同，所以这里必须按本行重建，不能放行。
         */
        if (isRawScriptDump(text) && hasMomanRowMaterial(row)) {
            const rebuilt = buildMomanScriptFromRow(row, undefined, duration);
            if (rebuilt) return { ...row, video_motion_prompt: rebuilt };
        }
        if (duration > 0 && span > duration * 1.15 + 1 && hasMomanRowMaterial(row)) {
            const rebuilt = buildMomanScriptFromRow(row, undefined, duration);
            if (rebuilt) return { ...row, video_motion_prompt: rebuilt };
        }
        /**
         * ④ 另一个入口：**写了但没写够**。只有一段 `0.00—15.00：…` 的概括、
         * 或者写了一整段散文（压根没有时间码）都算没写完。重建用行内素材 + 模型这句半成品，
         * 重建不出来（行内也空）才保留原文，绝不把原有内容丢掉。
         */
        if ((!isMomanVideoScript(text) || text.length < MOMAN_MIN_SCRIPT_LENGTH) && hasMomanRowMaterial(row)) {
            const rebuilt = buildMomanScriptFromRow(row, text, duration);
            if (rebuilt) return { ...row, video_motion_prompt: rebuilt };
        }
        return text === rawText ? row : { ...row, video_motion_prompt: text };
    });
}

/**
 * storyboard 记录对应的「表格行号」。
 *
 * ⚠️ **`id` 优先于 `merged_from_shots`**（2026-11-06 第六次报障的真因之一）：
 * 表格的镜号是 storyboard 的**序号**（`id: "storyboard_02"` → 第 2 行），而 `merged_from_shots`
 * （`镜3—镜4`）是**原剧本的镜号**，两套编号并不相等。旧实现优先用后者，于是「只贴了
 * storyboard_02、表格有 2 行」时算出镜号 3 → 匹配不到任何行 → 退回按顺序 → 把第 2 条的内容
 * 盖到第 1 行上，第 2 行仍留着模型自编的那段（用户看到的就是「还是错的」）。
 * 认不出返回 0（此时 overlay 退回「按顺序对位」）。
 */
function momanRecordShotNo(record: Record<string, unknown>): number {
    const fromId = String(record.id ?? "").replace(/[０-９]/g, (ch) => String(ch.charCodeAt(0) - 0xff10)).match(/(\d+)\s*$/)?.[1];
    if (fromId) return Number(fromId);
    const merged = String(record.merged_from_shots ?? "").replace(/[０-９]/g, (ch) => String(ch.charCodeAt(0) - 0xff10));
    const fromMerged = merged.match(/(\d+)/)?.[1];
    return fromMerged ? Number(fromMerged) : 0;
}

/**
 * 源内容里**没有 JSON**、只有时间码分段正文时的通道（2026-11-06 第六次报障）。
 *
 * 用户第二次、第三次往往是「把上一轮的 prompt 正文再贴回来改」，或者魔漫技能直接给的
 * 就是 `0.00—1.50：【景别，运镜】…` 纯文本 —— 这类源稿没有 `"prompt"` 键，
 * 三级 JSON 抽取全部落空，overlay 静默返回原表，视频列于是继续留着模型另编的一段
 * （形态一模一样、时间码却是 `0.00—1.00` 这种编出来的）。
 *
 * 口径：**贴什么填什么** —— 按「时间码 + 冒号」切段，遇到 `0.00` 起的段头算新的一条，
 * 其余段续在同一镜里；至少两段才认（避免正文里一句时间码被当成整镜源稿）。
 */
function extractMomanPlainScriptRecords(text: string): Record<string, unknown>[] {
    const raw = String(text ?? "").replace(/\\n/g, "\n").replace(/\r\n?/g, "\n").trim();
    if (!raw) return [];
    /**
     * ① 源稿带 `镜头 N` / `**镜头 N**` 标记（原始剧本最常见）→ **按标记切块**。
     *
     * 旧实现只按「时间码归零」切：`0.00—1.50` 起的段算新的一镜，其余续在同镜里。
     * 但原始剧本的时间码是**绝对时间轴**（`00 - 00:19` / `00:19 - 00:29`，永不归零），
     * 于是一整份剧本被并成**一块**，`applyMomanVideoScriptOverlay` 又把这一整块塞进表格
     * 第 1 行 —— 用户看到的「第一镜是完整大镜头、第二镜起都正常」就是这么来的（2026-11-17 报障）。
     */
    const shotMarks: number[] = [];
    for (const match of raw.matchAll(/\*{0,2}\s*镜头\s*[0-9０-９]{1,2}\s*\*{0,2}/g)) shotMarks.push(match.index ?? 0);
    if (shotMarks.length >= 2) {
        // 第一镜常常没有标记（正文直接从 `00 - 00:19` 起）→ 补一个 0 当第一块的起点。
        const cuts = shotMarks[0] > 0 ? [0, ...shotMarks] : shotMarks;
        const blocks = cuts
            .map((from, index) => raw.slice(from, index + 1 < cuts.length ? cuts[index + 1] : raw.length))
            // 去掉块首的 `**镜头 2** |`：这一镜的正文从时间码开始。
            .map((piece) => piece.replace(/^\s*\*{0,2}\s*镜头\s*[0-9０-９]{1,2}\s*\*{0,2}\s*[|｜]?\s*/, "").trim())
            .filter((piece) => /^\s*(\d{1,2}(?::\d{2}){1,2}|\d+(?:\.\d+)?)\s*[—–\-~～至]/.test(piece));
        if (blocks.length >= 2) return blocks.map((block) => ({ prompt: block }));
    }
    // ② 没有镜头标记 → 沿用「时间码归零算新的一镜」（第七套 storyboard 纯文本的写法）。
    //    时间码一律走 `momanClockSeconds`：`00 - 00:19` 这种绝对时间码只认小数秒会被读成 0。
    const pattern = /(\d{1,2}(?::\d{2}){1,2}|\d+(?:\.\d+)?)\s*[—–\-~～至]\s*(\d{1,2}(?::\d{2}){1,2}|\d+(?:\.\d+)?)\s*(?:秒|s)?\s*[：:]/gi;
    const marks: Array<{ start: number; time: number }> = [];
    for (const match of raw.matchAll(pattern)) marks.push({ start: match.index ?? 0, time: momanClockSeconds(match[1]) });
    if (marks.length < 2) return [];
    const blocks: string[] = [];
    for (let index = 0; index < marks.length; index += 1) {
        const from = marks[index].start;
        const to = index + 1 < marks.length ? marks[index + 1].start : raw.length;
        const piece = raw.slice(from, to).trim();
        if (!piece) continue;
        if (!blocks.length || marks[index].time <= 0.0001) blocks.push(piece);
        else blocks[blocks.length - 1] = `${blocks[blocks.length - 1]}\n${piece}`;
    }
    return blocks
        .filter((block) => /^\s*(\d{1,2}(?::\d{2}){1,2}|\d+(?:\.\d+)?)\s*[—–\-~～至]/i.test(block))
        .map((block) => ({ prompt: block }));
}

/**
 * 源稿 → storyboard 记录（JSON 三级抽取 → 纯文本时间码段落兜底）。
 * 含 `"prompt":` 却抽不出对象时**不再**退到纯文本通道：那种源稿是坏掉的 JSON，
 * 硬抓会把 `{"id":…}` 一起当正文塞进视频列。
 *
 * 🔴 抽取前先剥聊天附件标记（`@image#1:Clipboard_Screenshot.png`，2026-11-23 晚间报障）：
 * 对话层噪声混进源稿时，不该影响第七套的源稿识别，更不该被 overlay 逐字搬进视频列
 * （画布自己的引用语法只有 `@图片N`，见 `STORY_SCRIPT_ATTACHMENT_TOKEN`）。
 */
function resolveMomanSourceRecords(sourceText: string): Record<string, unknown>[] {
    const text = stripStoryScriptAttachmentTokens(sourceText);
    const records = extractMomanStoryboardRecords(text);
    if (records.length) return records;
    if (/["']prompt["']\s*:/.test(text)) return [];
    return extractMomanPlainScriptRecords(text);
}

/** 聊天附件标记剥离（`@image#N[:文件名]` → 空格）：与解析侧 `toText` 同一判据，token 前的空白一并吃掉。 */
function stripStoryScriptAttachmentTokens(text: string): string {
    return String(text ?? "").replace(STORY_SCRIPT_ATTACHMENT_TOKEN, " ");
}

/**
 * 「源内容里贴过 storyboard」的意图判据（2026-11-23 晚间报障）。
 *
 * ⚠️ 第七套从**普通剧本**生成时，视频列由模型按格式写 —— 这是正常路径，不该报
 * 「没找到 storyboard」吓得用户以为出错了。只有源稿里**确实带 storyboard 痕迹**、
 * 却一条都没识别到时才值得提醒：
 *  ① 有 `"prompt":` 键（坏掉的 JSON —— 抽取通道已明确放弃）；
 *  ② 有 `storyboard` 字样（魔漫技能输出的标志）；
 *  ③ ≥2 个「时间码—时间码：」段头（与 `extractMomanPlainScriptRecords` ② 同一口径，
 *     少于 2 个本来就不会接管，报了也是噪音）。
 * 故意**不含**「镜头 N」标记：分镜式剧本里到处是它，但抽取通道 ① 还要求块以时间码开头，
 * 没有 `镜头 标记 + 时间码` 双保险就报，只会回到「普通剧本也报错」的老毛病。
 */
function hasMomanStoryboardIntent(text: string): boolean {
    if (/["']prompt["']\s*:/.test(text)) return true;
    if (/storyboard/i.test(text)) return true;
    let count = 0;
    for (const _match of text.matchAll(MOMAN_TIMECODE_HEADER_PATTERN)) {
        count += 1;
        if (count >= 2) return true;
    }
    return false;
}

/** 「时间码—时间码：」段头（供意图判据复用，与 `extractMomanPlainScriptRecords` ② 的 pattern 一致）。 */
const MOMAN_TIMECODE_HEADER_PATTERN = /(\d{1,2}(?::\d{2}){1,2}|\d+(?:\.\d+)?)\s*[—–\-~～至]\s*(\d{1,2}(?::\d{2}){1,2}|\d+(?:\.\d+)?)\s*(?:秒|s)?\s*[：:]/gi;

/** 诊断用：源内容里的第七套源稿到底是什么形态、有几条（生成完给用户一句明说，别再静默空转）。 */
export function describeMomanSourceOverlay(sourceText: string): { kind: "json" | "plain" | "none"; records: number; intent: boolean } {
    const text = stripStoryScriptAttachmentTokens(String(sourceText ?? ""));
    if (!text.trim()) return { kind: "none", records: 0, intent: false };
    const json = extractMomanStoryboardRecords(text);
    if (json.length) return { kind: "json", records: json.length, intent: true };
    if (/["']prompt["']\s*:/.test(text)) return { kind: "none", records: 0, intent: true };
    const plain = extractMomanPlainScriptRecords(text);
    if (plain.length) return { kind: "plain", records: plain.length, intent: true };
    return { kind: "none", records: 0, intent: hasMomanStoryboardIntent(text) };
}

/**
 * 第七套（魔漫）：把**源内容**里的整条 storyboard 搬进 `video_motion_prompt` 列。
 *
 * 为什么必须有这一层（2026-11-06 报障）：第二 / 五 / 六 / 八套都有各自的 overlay，
 * 唯独第七套只做了 `normalizeStoryScriptMomanRows`（收尾形态），没有「按源稿填入」。
 * 于是用户把 storyboard JSON 贴进源内容后，这一列填的是**模型自己另编的一段**：
 * 形态看着对（也是 `0.00—2.00：【景别，运镜】…`），但时长、台词、构图全不是源稿的
 * —— 用户看到的就是「识别和填进去的不对」。
 *
 * 口径（第五次报障后定稿）：**整条 storyboard 都进去**，不是只取 `prompt`。
 * `buildMomanVideoPrompt` 负责组装：`prompt` 逐字在前，`opening_state` / `ending_state` /
 * `role_ids` / `prop_ids` / `scene_ids` / `content` / `source_material` 逐条以 `【标签】` 附后。
 * 对位优先「源稿第 N 条 → 第 N 行」，条数与行数不一致时才退回按源镜号匹配；
 * 源稿里没有 JSON / 没 `prompt` → 一个字节都不动（模型自己写的仍保留）。
 */
export function applyMomanVideoScriptOverlay(
    rows: readonly StoryScriptRow[],
    sourceText: string,
    preset?: StoryScriptPresetId | string | null,
): StoryScriptRow[] {
    if (!rows?.length) return rows as StoryScriptRow[];
    const columns = getStoryScriptColumns(preset);
    if (!columns.some((column) => column.key === "video_motion_prompt")) return rows as StoryScriptRow[];
    const records = resolveMomanSourceRecords(sourceText);
    if (!records.length) return rows as StoryScriptRow[];
    const prompts = records
        // 整条 storyboard（prompt + 首尾状态 + 锚点 + 台词 + 素材）一起进视频列，见 buildMomanVideoPrompt。
        .map((record) => ({ shotNo: momanRecordShotNo(record), text: buildMomanVideoPrompt(record) }))
        .filter((item) => item.text);
    if (!prompts.length) return rows as StoryScriptRow[];
    /**
     * ⚠️ **纯文本源稿（不是 storyboard JSON）必须「一段一行」对得上才搬**（2026-11-17 报障）。
     *
     * 原始剧本的「一镜」常常是十几二十秒的大镜头，而表格是 6 秒一行 —— 条数不一致时
     * `prompts[index]` 只会把源稿第 1 条硬塞给第 1 行，其余行整体错位；抽块逻辑一旦把整份
     * 剧本并成一块，第 1 行拿到的就直接是**整篇原稿**（用户看到的「第一镜是完整大镜头」）。
     * 这种源稿交给 `normalizeStoryScriptMomanRows` 按行重建才是对的 —— 重建出来的时间码
     * 与表格粒度一致。
     *
     * JSON storyboard 不设这条闸：它的 `prompt` 本来就是逐镜、与本表一一对应。
     */
    const plainOnly = records.every((record) => typeof record.prompt === "string" && Object.keys(record).length === 1);
    if (plainOnly && prompts.length !== rows.length) return rows as StoryScriptRow[];
    const rowShotNos = new Set(rows.map((row, index) => Number(row.shot_no) || index + 1));
    // 条数对得上整表（最常见：源稿 N 条 = 表格 N 行）→ 一律按顺序；
    // 只有源稿比表格少、且镜号能对上时才按源镜号找（避免「源稿镜3 撞上表格第3行」的错位）。
    const alignByShotNo = prompts.length < rows.length && prompts.every((item) => item.shotNo > 0) && prompts.some((item) => rowShotNos.has(item.shotNo));
    return rows.map((row, index) => {
        const shotNo = Number(row.shot_no) || index + 1;
        const hit = alignByShotNo ? prompts.find((item) => item.shotNo === shotNo) : prompts[index];
        if (!hit) return row;
        if (String(row.video_motion_prompt ?? "") === hit.text) return row;
        return { ...row, video_motion_prompt: hit.text };
    });
}

/* ── 第八套（麻薯 · 分镜组）────────────────────────────────────────────────
 *
 * 用户 2026-11-06 给的实样是一份「分镜组」脚本（一整段 = 一行 = 15 秒成片）：
 *
 *   ### 【分镜组2】（0—15秒）
 *   【人物年龄与真人声音锚定】…
 *   【核心静态画面】…
 *   【全局光影与空气】空间与光源：… / 整体受光：… / 跨镜连续：…
 *   【导演与场次参考】… / 参考方法：… / 本组应用：…
 *   镜头 1:
 *   持续时间: 3秒（本组第0—3秒）
 *   景别与运镜: …
 *   场景与配音:
 *   【场景名称】… 【光影设定】… 【场景状态】… 【画面动作】… 【光影与空气】…
 *   【说话状态】… 【原文台词】… 【配音执行稿】… 【发声节拍】… 【配音指令】…
 *   [环境音效(SFX)：…]
 *   镜头 2: …
 *
 * ⚠️ 与第七套的区别：第七套是「一行一镜 + 时间码段落」，第八套是「一行一组 + 组内多镜」。
 * 两组都靠 `### 【分镜组N】` 认边界，组内 `镜头 N:` 只是组内的分镜，**不能再拆成表格行**
 * （拆了「每镜 15 秒」立刻变成每镜 3 秒，而且组级的光影 / 声音锚定会丢）。
 */

/** `０-９` 全角数字 → 半角（`museCnNumber` 只认 `\d`）。 */
function mashuDigits(value: unknown): string {
    return String(value ?? "").replace(/[０-９]/g, (ch) => String(ch.charCodeAt(0) - 0xff10));
}

/** 生成器包在整段外面的 `_::~OUTPUT_START::~_` / `_::~FIELD::~_` / `_::~OUTPUT_END::~_`。 */
function isMashuMarkupLine(line: unknown): boolean {
    const text = String(line ?? "").trim();
    return /^_*\s*::~[A-Za-z_]+::~_*$/.test(text);
}

/** `### 【分镜组2】（0—15秒）` / `## 【分镜组 二 】（第0—15秒）` / `【分镜组1】`。 */
const MASHU_GROUP_HEADING = /^\s*#{0,6}\s*【\s*分镜组\s*([0-9０-９一二三四五六七八九十]+)\s*】\s*(?:[（(]\s*(?:本组)?\s*第?\s*([0-9０-９]+(?:\.[0-9]+)?)\s*[—–\-~～至]\s*([0-9０-９]+(?:\.[0-9]+)?)\s*秒?\s*[）)])?/;

const MASHU_SHOT_HEADING = /^\s*镜头\s*([0-9０-９一二三四五六七八九十]+)\s*[：:]/;

/**
 * 源内容 / 模型返回里的分镜组段：`### 【分镜组N】（起—止秒）` 起，到下一组标题前止。
 * 组内一切（含 `镜头 N:`）都留在正文里 —— 表格的一行就是这一整组。
 */
export function extractMashuStoryboardBlocks(sourceText: string): Array<{ shotNo: number; seconds: number; text: string }> {
    const lines = String(sourceText || "").split(/\r?\n/);
    const blocks: Array<{ shotNo: number; seconds: number; text: string }> = [];
    let current: { shotNo: number; seconds: number; lines: string[] } | null = null;
    const flush = () => {
        if (current) blocks.push({ shotNo: current.shotNo, seconds: current.seconds, text: current.lines.join("\n").trim() });
        current = null;
    };
    for (const line of lines) {
        // 生成器的分隔标记不进正文（留在视频列里会被当成素材念出来）。
        if (isMashuMarkupLine(line)) continue;
        const matched = line.match(MASHU_GROUP_HEADING);
        if (matched) {
            flush();
            const start = Number(mashuDigits(matched[2])) || 0;
            const end = Number(mashuDigits(matched[3])) || 0;
            current = {
                shotNo: museCnNumber(mashuDigits(matched[1])),
                seconds: end > start ? Math.round((end - start) * 100) / 100 : 0,
                lines: [line.trim()],
            };
            continue;
        }
        if (!current) continue;
        current.lines.push(line);
    }
    flush();
    return blocks.filter((block) => block.shotNo > 0 && block.text);
}

/** 一段文本是不是「第八套认可的视频运动提示词」：有 `【分镜组N】` 且至少一个 `镜头 N:`。 */
export function isMashuVideoScript(text: unknown): boolean {
    const value = String(text ?? "");
    if (!value.trim()) return false;
    const group = /【\s*分镜组\s*[0-9０-９一二三四五六七八九十]+\s*】/.test(value);
    const shot = /镜头\s*[0-9０-９一二三四五六七八九十]+\s*[：:]/.test(value);
    return group && shot;
}

/** 组内按 `镜头 N:` 切开（保持顺序），第一段用于填「景别 / 画面描述 / 人物站位」这类单值列。 */
function splitMashuShots(groupText: string): string[] {
    const shots: string[] = [];
    let current: string[] | null = null;
    for (const line of String(groupText || "").split(/\r?\n/)) {
        if (MASHU_SHOT_HEADING.test(line)) {
            if (current) shots.push(current.join("\n").trim());
            current = [line];
            continue;
        }
        if (current) current.push(line);
    }
    if (current) shots.push(current.join("\n").trim());
    return shots.filter(Boolean);
}

/**
 * 从文本里取某个 `【标签】` 紧随的值（切到下一个 `【` / 换行后的 `镜头 N:` / `[环境音效` 前）。
 * 组级四块与镜内十块共用 —— 两处的块名不重名，所以一个函数够用。
 *
 * ⚠️ 正则**不能带 `m` 标志**：m 模式下 `$` 是「行尾」，`【核心静态画面】` 这种「标签独占一行、
 * 正文在下一行」的块会在标签行尾就被判成结束，取到空串（`.split(/[；;。]/)[0].slice(0, 60)` 也一样）。
 * 这里用显式的 `\n\s*镜头N:` 当分镜边界、`$` 当全文结尾。
 */
function mashuBlockValue(text: string, label: string): string {
    const source = String(text || "");
    const pattern = new RegExp(`【\\s*${label}\\s*】([\\s\\S]*?)(?=【|\\n\\s*镜头\\s*[0-9０-９一二三四五六七八九十]+\\s*[：:]|\\[\\s*环境音效|$)`);
    return museOneLine(source.match(pattern)?.[1] || "");
}

/** 组内所有镜的某个块拼起来（跳过「无」「无。」这类空话）。 */
function mashuCollect(text: string, label: string): string[] {
    const values = splitMashuShots(text)
        .map((shot) => mashuBlockValue(shot, label))
        .filter((value) => value && !/^无[。.]?$/.test(value));
    return Array.from(new Set(values));
}

/** 一行 SFX：`[环境音效(SFX)：第1.4秒，接花时手掌与花束接触的轻微摩擦声。]`。 */
function mashuSfxLines(text: string): string[] {
    const found = String(text || "").match(/\[\s*环境音效[^\]]*\]/g) || [];
    return Array.from(
        new Set(
            found
                .map((item) => item.replace(/^\[\s*环境音效\s*\(SFX\)\s*[：:]?\s*/i, "").replace(/\]$/, "").trim())
                .filter((item) => item && !/^无[。.]?$/.test(item)),
        ),
    );
}

/** 分镜组 → 一行分镜（键名对齐 `STORY_SCRIPT_CLASSIC_COLUMNS`）。 */
function mashuRowRecord(block: { shotNo: number; seconds: number; text: string }): Record<string, unknown> {
    const text = reflowLongVideoScript(block.text, "mashu");
    const shots = splitMashuShots(text);
    const first = shots[0] || text;
    /** 组标题没写秒数时退回「组内各镜持续时间相加」。 */
    const seconds =
        block.seconds ||
        shots.reduce((sum, shot) => sum + (Number(mashuDigits(shot.match(/持续时间\s*[：:]\s*([0-9０-９.]+)\s*秒/)?.[1])) || 0), 0);
    const shotLine = museOneLine(first.match(/景别与运镜\s*[：:]\s*([^\n]*)/)?.[1] || "");
    const shotSize = shotLine.split(/[；;]/)[0]?.trim() || shotLine;
    const sceneName = mashuBlockValue(first, "场景名称").replace(/^[：:]\s*/, "");
    const dialogueParts = mashuCollect(text, "原文台词");
    const sfx = mashuSfxLines(text);
    /** 「情绪」列只放一句语感锚定，不能把整段配音说明塞进去；「无对白…」这类占位直接留空。 */
    const speakingLine = mashuBlockValue(first, "说话状态");
    const emotionText = /^无/.test(speakingLine) ? "" : (speakingLine.split(/[；;。]/)[0] || "").slice(0, 60);
    return {
        duration: seconds ? String(Math.round(seconds)) : "",
        shot: shotSize,
        visual_description: mashuBlockValue(text, "核心静态画面"),
        character_action: mashuBlockValue(first, "画面动作"),
        blocking: mashuBlockValue(first, "场景状态"),
        scene: sceneName,
        scene_tags: sceneName,
        lighting_mood: [mashuBlockValue(first, "光影设定"), mashuBlockValue(first, "光影与空气")].filter(Boolean).join("；"),
        dialogue: dialogueParts.join(" → "),
        emotion: emotionText,
        sound: sfx.join("；"),
        video_motion_prompt: text,
        shot_prompt: "",
        style_prompt: "",
    };
}

/**
 * 第八套的原文通道：模型**不按契约出表**、直接把分镜组脚本吐回来时，按 `### 【分镜组N】` 切行。
 *
 * ⚠️ 只有正文（首个非空字符不是 `{` / `[`）才走这里：JSON 契约里的 `video_motion_prompt`
 * 同样包含 `### 【分镜组…`，若在 JSON 上也切，会把契约行拆成错乱的假行。
 * JSON 形态交给通用通道 —— 列名对不上时再由 `normalizeStoryScriptMashuRows` 兜。
 */
function parseMashuStoryboardRows(raw: string, columns: StoryScriptColumn[]): StoryScriptRow[] {
    if (!columns.some((column) => column.key === "video_motion_prompt")) return [];
    const head = String(raw || "").replace(/^[\s\u3000]+/, "")[0] || "";
    if (head === "{" || head === "[") return [];
    const blocks = extractMashuStoryboardBlocks(raw);
    if (!blocks.length) return [];
    return blocks.map((block, index) => normalizeStoryScriptRow({ ...mashuRowRecord(block), shot_no: block.shotNo || index + 1 }, index, columns));
}

/**
 * 第八套「视频列没写够」的**确定性重建**：拿这一行已有的列，拼一份合规的分镜组。
 *
 * 为什么需要（用户 2026-11-11 第 02 条）：「执行第八套方案的时候，有几个镜头的视频运动提示词是空的，
 * 或者内容很少。」提示词侧已经三处钉了格式（system 末尾 / 任务书末尾 / 时长块），但**模型服从度不是 100%**：
 * 一行 15 秒的分镜组动辄四五百字，模型写到后半张表就偷懒 —— 只写个 `### 【分镜组7】（0—15秒）` 加一句，
 * 或者干脆留空。第四套遇到同样情况有一个「按行内各列重新组装八段块」的规范化函数（`normalizeStoryScriptDirectorRows`），
 * 第八套此前只有「压平 / 错列 / 整格 JSON」三种收敛，**没有从行数据重建**的那一条 —— 于是空的就是空的。
 *
 * 原则与第四套一致：只用**这一行真实存在的值**，不编剧情；缺的块写「无。」/「沿用本组…」这类中性占位，
 * 保证块结构完整（视频模型能读懂结构，比读一个 7 个字的短句强）。
 *
 * ⚠️ 幂等：拼出来的结果本身就是合规分镜组，下一次 normalize 不会再动它。
 */
export function buildMashuGroupScriptFromRow(row: StoryScriptRow, groupNo = 1): string {
    const cell = (key: string) => museOneLine(row?.[key]);
    const seconds = Math.max(1, Math.round(Number(row?.duration) || STORY_SCRIPT_SEGMENT_TARGET_SECONDS));
    const visual = cell("visual_description") || cell("key_visual");
    const action = cell("character_action");
    const sceneText = cell("scene");
    const sceneDesc = cell("scene_description");
    const propText = [cell("prop"), cell("prop_description")].filter(Boolean).join("；");
    const lighting = cell("lighting_mood");
    const blocking = cell("blocking");
    const dialogue = cell("dialogue");
    const sound = cell("sound");
    const emotion = cell("emotion");
    const shot = cell("shot");
    const style = cell("style_prompt");
    const cast = [cell("character_1"), cell("character_2")].filter(Boolean);
    const castDesc = [cell("character_description_1"), cell("character_description_2")].filter(Boolean).join("；");
    const voiceBrief = cell("character_voice");
    const castLine = cast.length ? cast.join("、") : "本镜未标注出场人物";
    const core = visual || action || sceneDesc || sceneText || "按本镜画面描述";
    // 声音锚定优先用「角色音色描述」格（五要素：性别/年龄/音色/语调/语速）；没有再退角色描述。
    const voiceAnchor = voiceBrief || castDesc || "按角色描述（须含性别、年龄、音色、语调、语速）";
    return [
        `### 【分镜组${groupNo}】（0—${seconds}秒）`,
        "【人物年龄与真人声音锚定】",
        `${castLine}｜人物年龄：按角色描述｜声音设定（性别/年龄/音色/语调/语速）：${voiceAnchor}｜VoiceID：沿用本表设定｜连续性约束：本组各镜声音一致`,
        "【核心静态画面】",
        core,
        "【全局光影与空气】",
        `空间与光源：${sceneDesc || sceneText || "沿用本镜场景"}`,
        `整体受光：${lighting || "按场景自然光"}`,
        "跨镜连续：沿用本组光位、轴线与人物左右关系",
        "【导演与场次参考】",
        style || "沿用本表风格提示词与服务对象的影像基调",
        "镜头 1:",
        `持续时间: ${seconds}秒（本组第0—${seconds}秒）`,
        `景别与运镜: ${shot || "中景；机位保持稳定，跟随主体动作"}`,
        "场景与配音:",
        `【场景名称】${sceneText || "沿用本镜场景"}`,
        `【光影设定】${lighting || "无。"}`,
        `【场景状态】${blocking || "无。"}`,
        `【画面动作】${action || visual || "无。"}`,
        `【光影与空气】${lighting || "无。"}`,
        `【说话状态】${dialogue ? emotion || "有对白，按台词自然开口" : "无对白，不做说话口型"}`,
        `【原文台词】${dialogue || "无。"}`,
        `【配音执行稿】${dialogue || "无。"}`,
        `【发声节拍】${dialogue ? "按句读停连，重音落在情绪转折处" : "无。"}`,
        `【配音指令】${cast.length ? `${castLine}｜声音设定（性别/年龄/音色/语调/语速）：${voiceAnchor}｜VoiceID：沿用本表设定` : "无。"}`,
        `[环境音效(SFX)：${sound || "无。"}${propText ? `（道具：${propText}）` : ""}]`,
    ].join("\n");
}

/** 这一行有没有「能拿来重建」的素材（全是空行就别硬编一份假的分镜组）。 */
function hasMashuRowMaterial(row: StoryScriptRow): boolean {
    return ["visual_description", "key_visual", "character_action", "scene", "blocking", "dialogue", "sound", "shot"].some((key) => museOneLine(row?.[key]));
}

/** 视频列「写了但没写够」的下限：合格的分镜组一定比这长（块名 + 十块 + SFX）。 */
const MASHU_MIN_SCRIPT_LENGTH = 120;

/**
 * 第八套整表后处理（幂等）：
 *  ① 字面量 `\\n` / 被压成一行的分镜组 → `reflowLongVideoScript(text, "mashu")` 还原换行；
 *  ② 视频列空着、但 `shot_prompt` 里塞的是这份分镜组脚本（模型写错列）→ 挪到视频列并清空分镜列；
 *  ③ 视频列整格是 JSON（`{"prompt": …}` / 整个对象）→ 取出里面的分镜组正文；
 *  ④ **空着 / 短得不像分镜组 / 根本不是分镜组** → 按这一行自己的列重建一份（见 `buildMashuGroupScriptFromRow`）。
 *     没有 ④ 的话「模型偷懒少写几行」会原样留在表里，用户看到的就是「有几镜的视频运动提示词是空的」。
 */
export function normalizeStoryScriptMashuRows(rows: readonly StoryScriptRow[], preset?: StoryScriptPresetId | string | null): StoryScriptRow[] {
    if (!rows?.length) return rows as StoryScriptRow[];
    const columns = getStoryScriptColumns(preset);
    if (!columns.some((column) => column.key === "video_motion_prompt")) return rows as StoryScriptRow[];
    return rows.map((row, index) => {
        const shotNo = Number(row.shot_no) || index + 1;
        const rawText = String(row.video_motion_prompt ?? "");
        if (!rawText.trim()) {
            const shotText = String(row.shot_prompt ?? "");
            if (shotText.trim()) {
                const text = reflowLongVideoScript(unwrapMomanJsonPrompt(shotText), "mashu");
                if (isMashuVideoScript(text)) {
                    // 分镜组脚本整段落到视频列；「分镜提示词」列保持空白（它是图像段，不该重复整段脚本）。
                    return { ...row, video_motion_prompt: text, shot_prompt: "" };
                }
            }
            // ④ 空着且分镜列也不是分镜组 → 用这一行的列重建。
            return hasMashuRowMaterial(row) ? { ...row, video_motion_prompt: buildMashuGroupScriptFromRow(row, shotNo) } : row;
        }
        const text = reflowLongVideoScript(unwrapMomanJsonPrompt(rawText), "mashu");
        /**
         * ④ 的另一个入口：**写了但没写够**。「内容很少」有两种形态 —— 完全不是分镜组（模型写成一句概括 /
         * 八段标签块），以及有个组标题却没有块（`### 【分镜组3】（0—15秒）` 后面就一行）。
         * 判据用「合规 + 长度」两条，都在 `MASHU_MIN_SCRIPT_LENGTH` 之上才放过，避免把合格但精简的分镜组改掉。
         */
        if ((!isMashuVideoScript(text) || text.length < MASHU_MIN_SCRIPT_LENGTH) && hasMashuRowMaterial(row)) {
            return { ...row, video_motion_prompt: buildMashuGroupScriptFromRow(row, shotNo) };
        }
        return text === rawText ? row : { ...row, video_motion_prompt: text };
    });
}

/**
 * 第八套：源内容里贴了整套分镜组脚本时，按组号把整段填进 `video_motion_prompt`。
 * 该列已经写成分镜组脚本时一个字节都不动（模型可能结合了本镜资产信息）。
 */
export function applyMashuVideoScriptOverlay(
    rows: readonly StoryScriptRow[],
    sourceText: string,
    preset?: StoryScriptPresetId | string | null,
): StoryScriptRow[] {
    if (!rows?.length) return rows as StoryScriptRow[];
    const columns = getStoryScriptColumns(preset);
    if (!columns.some((column) => column.key === "video_motion_prompt")) return rows as StoryScriptRow[];
    const blocks = extractMashuStoryboardBlocks(sourceText);
    if (!blocks.length) return rows as StoryScriptRow[];
    const byShot = new Map<number, (typeof blocks)[number]>();
    // 同组号出现多次 → 最后一个赢（用户可能贴了修订版）。
    for (const block of blocks) byShot.set(block.shotNo, block);
    return rows.map((row, index) => {
        const shotNo = Number(row.shot_no) || index + 1;
        const block = byShot.get(shotNo);
        if (!block) return row;
        const current = String(row.video_motion_prompt ?? "");
        if (isMashuVideoScript(current)) return row;
        return { ...row, video_motion_prompt: reflowLongVideoScript(block.text, "mashu") };
    });
}

/**
 * 契约形状的「没有出表」返回：`{ title, rows: [], clarification / conflicts / message / … }`。
 *
 * 用户看到的现象（2026-11-05 实样）是「生成失败：无法解析为分镜表结构（既不是 JSON，也不是表格）」——
 * 这条文案骗人：返回**就是** JSON，只是 `rows` 是空的，模型在反问。把模型自己写的话抽出来，
 * 生成侧才能「自动重试一次」或至少让用户一眼看到真正原因（镜数对不上 / 缺字段）。
 */
function readStoryScriptClarification(record: Record<string, unknown>): string {
    const pieces: string[] = [];
    const pushText = (value: unknown) => {
        if (typeof value === "string" && value.trim()) pieces.push(value.trim());
        else if (Array.isArray(value)) value.forEach(pushText);
    };
    for (const key of ["clarification", "conflicts", "question", "message", "note", "reason", "error"]) pushText(record[key]);
    // 模型常把整段说明直接写进 `title`（「请确认源稿：…」），没有别的字段时才拿它兜底。
    if (!pieces.length) {
        const title = toText(record.title).trim();
        if (title.length >= 12) pieces.push(title);
    }
    return pieces.join("；").replace(/\s+/g, " ").slice(0, 400);
}

/** 各镜 `duration` 之和（秒）；非法值按 0。 */
export function sumStoryScriptRowDurations(rows: StoryScriptRow[]): number {
    return (rows || []).reduce((sum, row) => sum + (Number(row?.duration) || 0), 0);
}

/**
 * 模型输出是不是「结构上被截断」——常见于 max_tokens / 中转输出上限把 JSON 拦腰截断。
 *
 * 判定（任一命中即真）：
 *  ① 括号 / 方括号深度未归零，或停在字符串内部；
 *  ② 以 `{` / `[` 开头，却必须以 `closeUnbalancedJson` 才能 parse（= 原文不完整）；
 *  ③ 文本以明显的半截尾（尾逗号、未闭合键值）收束。
 *
 * 🔴 以前 `parseJsonLenient` 会默默补括号，把「半张表」解成 `ok: true` 落库 ——
 *    用户看到的就是「最后 10~30 秒剧情丢了」。生成侧必须用这个谓词触发续写，不能再静默收下。
 */
export function isStoryScriptOutputTruncated(text: string): boolean {
    const raw = stripCodeFence(String(text || "")).replace(/^\uFEFF/, "").trim();
    if (!raw) return false;
    let depth = 0;
    let inString = false;
    let escaped = false;
    let sawBracket = false;
    for (let index = 0; index < raw.length; index += 1) {
        const char = raw[index];
        if (inString) {
            if (escaped) escaped = false;
            else if (char === "\\") escaped = true;
            else if (char === '"') inString = false;
            continue;
        }
        if (char === '"') {
            inString = true;
            continue;
        }
        if (char === "{" || char === "[") {
            sawBracket = true;
            depth += 1;
            continue;
        }
        if (char === "}" || char === "]") {
            if (depth > 0) depth -= 1;
        }
    }
    // 停在字符串内、或括号没合上 → 典型的 max_tokens 腰斩。
    if (inString || depth > 0) return true;
    if (!sawBracket) {
        // Markdown 表：最后一行格子数明显偏少时也算截断（表头有 ≥4 列、末行 ≤2 列）。
        const pipeLines = raw
            .split(/\r?\n/)
            .map((line) => line.trim())
            .filter((line) => line.includes("|"));
        if (pipeLines.length >= 3) {
            const cellCount = (line: string) =>
                line
                    .replace(/^\|/, "")
                    .replace(/\|$/, "")
                    .split("|").length;
            const headerCells = cellCount(pipeLines[0]);
            const lastCells = cellCount(pipeLines[pipeLines.length - 1]);
            if (headerCells >= 4 && lastCells > 0 && lastCells <= Math.max(2, Math.floor(headerCells / 3))) return true;
        }
        return false;
    }
    // 括号已归零：若能抠出至少一个完整顶层 JSON，就不是截断（允许尾部跟着说明文字）。
    if (extractTopLevelJsonValues(raw).length) return false;
    // 抠不出来，但「补括号」后能 parse → 原文其实缺了尾巴（深度扫描被字符串态搅乱时的兜底）。
    const start = raw.indexOf("{") >= 0 ? raw.indexOf("{") : raw.indexOf("[");
    if (start < 0) return false;
    const slice = raw.slice(start);
    const repaired = repairJsonishText(slice);
    try {
        JSON.parse(repaired);
        return false;
    } catch {
        try {
            JSON.parse(closeUnbalancedJson(repaired));
            return true;
        } catch {
            return false;
        }
    }
}

/**
 * 成片总时长是否明显不足（相对任务书目标）。
 * 与 `buildStoryScriptTotalSecondsBlock` 同一口径：低于目标的 90% 就算没写完。
 * 「不限制」时传 `targetSeconds <= 0` → 永不判定为短。
 */
export function isStoryScriptDurationShort(rows: StoryScriptRow[], targetSeconds: number): boolean {
    const target = Math.round(Number(targetSeconds) || 0);
    if (target <= 0) return false;
    if (!rows?.length) return true;
    const covered = sumStoryScriptRowDurations(rows);
    const low = Math.max(2, Math.round(target * 0.9));
    return covered < low;
}

/**
 * 丢掉截断补括号后可能留下的「空壳末行」（有镜号、几乎没有正文）。
 * 续写前先清掉，避免 shot_no 重复或把半行当成已完成。
 */
export function trimIncompleteTrailingStoryScriptRows(
    rows: StoryScriptRow[],
    _preset?: StoryScriptPresetId | string | null,
): StoryScriptRow[] {
    if (!rows?.length) return [];
    // 只砍「补括号留下的空壳末行」：主内容列全空才算壳。有画面/分镜/视频/动作/台词任一项就保留。
    const isShell = (row: StoryScriptRow) => {
        const main = String(
            row.visual_description || row.shot_prompt || row.video_motion_prompt || row.character_action || row.dialogue || "",
        ).trim();
        return !main;
    };
    const next = [...rows];
    while (next.length && isShell(next[next.length - 1]!)) next.pop();
    return next;
}

/**
 * 续写任务书：上一轮被截断 / 时长不够时，命令模型从下一镜号接着补，不要重开整表。
 * 整表重跑会再次撞上同一输出上限；续写只吐剩余行，成功率高得多。
 */
export function buildStoryScriptContinueTask(input: {
    lastShotNo: number;
    coveredSeconds: number;
    targetSeconds: number;
    /** 已有末尾几镜的极简摘要，帮助模型接戏（可空）。 */
    tailSummary?: string;
}): string {
    const lastShotNo = Math.max(0, Math.round(Number(input.lastShotNo) || 0));
    const covered = Math.max(0, Math.round(Number(input.coveredSeconds) || 0));
    const target = Math.max(0, Math.round(Number(input.targetSeconds) || 0));
    const remaining = target > 0 ? Math.max(1, target - covered) : 0;
    const nextShot = lastShotNo + 1;
    const lines = [
        "## 续写未完成的分镜表（硬要求）",
        `- 上一轮输出被截断或不完整：已落到镜号 **${lastShotNo || 0}**，累计时长约 **${covered}** 秒${target > 0 ? `（目标 **${target}** 秒，还差约 **${remaining}** 秒）` : ""}。`,
        `- 请**只**输出续写部分的合法 JSON：\`{"title":"…","rows":[{...},...]}\`，\`shot_no\` 从 **${nextShot}** 起连续递增。`,
        `- **不要**重复镜号 1~${lastShotNo || 0}；**不要**重开整张表；**不要** Markdown / 说明文字 / 代码围栏。`,
        `- 续写必须覆盖源内容**后半段尚未写到的剧情**，直到${target > 0 ? `累计时长达到 ${target} 秒（允许落在 ${Math.max(2, Math.round(target * 0.9))}~${Math.round(target * 1.1)} 秒）` : "源内容结尾"}。`,
        `- 字符串内换行写成 \`\\n\`；每一行字段齐全，禁止空壳行。`,
    ];
    const tail = String(input.tailSummary || "").trim();
    if (tail) lines.push(`- 已有末尾镜头摘要（仅供接戏，勿照抄成新行）：\n${tail}`);
    return lines.join("\n");
}

/** 末尾几镜的极简摘要（给续写接戏用）。 */
export function summarizeStoryScriptTailRows(rows: StoryScriptRow[], count = 2): string {
    if (!rows?.length) return "";
    const take = rows.slice(Math.max(0, rows.length - Math.max(1, count)));
    return take
        .map((row) => {
            const shot = Number(row.shot_no) || "?";
            const dur = Number(row.duration) || 0;
            const visual = String(row.visual_description || row.shot_prompt || row.video_motion_prompt || "")
                .replace(/\s+/g, " ")
                .trim()
                .slice(0, 80);
            return `镜${shot}（${dur}s）${visual ? `：${visual}` : ""}`;
        })
        .join("\n");
}

/** 从模型输出里解析分镜表：JSON 优先，失败时退回 markdown 表格。列定义由 preset 决定。 */
export function parseStoryScriptOutput(text: string, preset?: StoryScriptPresetId | string | null): StoryScriptParseResult {
    const columns = getStoryScriptColumns(preset);
    const raw = stripCodeFence(String(text || ""));
    if (!raw.trim()) return { ok: false, error: "模型返回为空" };

    // 第七套（魔漫）：模型直接吐 storyboard JSON（`prompt` 里是按时间码分段的正文）时，
    // 必须**先于**所有通用 JSON 通道 —— 它们只认「列同名键 / 顶层数组」，会把这种对象收成
    // 「只有时长」的半残行（用户看到的就是「视频运动提示词没识别出来」）。
    // 判据带 `prompt` 键，普通契约行不会被这条通道吞掉。
    const momanRows = parseMomanStoryboardRows(raw, columns);
    if (momanRows.length) return { ok: true, title: "", rows: momanRows };

    // 从模型返回里抠 JSON：先按整段解析（纯 JSON、或根为数组），失败再退到「第一个 { 到最后一个 }」
    // 的区间切片（应对前后裹了说明文字的常见情形）。
    // 🔴 一律走 `parseJsonLenient`（修裸换行 / 尾逗号 / 补括号），别再只 `JSON.parse`：
    // 用户 2026-12-10 实样「模型返回开头：{ 磨得发亮的青砖…」就是字符串里换行被还原后严格解析全军覆没，
    // 而 overlay 侧早就有这套宽松修复 —— 主解析漏接才会误报「既不是 JSON」。
    const jsonCandidates = [raw];
    const objStart = raw.indexOf("{");
    const objEnd = raw.lastIndexOf("}");
    // 有 `{` 就切：哪怕右括号缺失 / 错位，后面 `parseJsonLenient` → `closeUnbalancedJson` 还能补。
    if (objStart >= 0) jsonCandidates.push(raw.slice(objStart, objEnd > objStart ? objEnd + 1 : undefined));
    const arrStart = raw.indexOf("[");
    const arrEnd = raw.lastIndexOf("]");
    if (arrStart >= 0) jsonCandidates.push(raw.slice(arrStart, arrEnd > arrStart ? arrEnd + 1 : undefined));
    for (const slice of splitTopLevelJsonSlices(raw)) {
        if (!jsonCandidates.includes(slice)) jsonCandidates.push(slice);
    }
    /** 契约形状但 `rows` 为空时，把模型写在里面的疑问原样留一份（后面报错用它，而不是「不是 JSON」）。 */
    let clarificationNote = "";
    for (const candidate of jsonCandidates) {
        const parsed = parseJsonLenient(candidate);
        if (!parsed || typeof parsed !== "object") continue;
        const record = parsed as Record<string, unknown>;
        const list = Array.isArray(record.rows)
            ? record.rows
            : Array.isArray(record.shots)
              ? record.shots
              : Array.isArray(parsed)
                ? (parsed as unknown[])
                : [];
        const rows = list.map((item, index) => normalizeStoryScriptRow(item, index, columns));
        if (rows.length) return { ok: true, title: toText(record.title), rows };
        if (!clarificationNote) clarificationNote = readStoryScriptClarification(record);
    }

    // 结构性兜底：模型常按「一行一个 JSON 对象」逐行输出，或干脆只吐一个裸对象（单镜重生成）。
    // 这类文本整体不是合法 JSON，严格解析会整段崩掉 —— 于是把顶层 JSON 值逐个抠出来再摊平成行。
    const topLevelValues = extractTopLevelJsonValues(raw);
    if (topLevelValues.length) {
        const collected = collectStoryScriptRows(topLevelValues, columns);
        if (collected.rows.length) return { ok: true, title: collected.title, rows: collected.rows };
    }

    const tableRows = parseMarkdownTable(raw, columns);
    if (tableRows.length) return { ok: true, title: "", rows: tableRows };

    // 第八套（麻薯 · 分镜组）：模型不按契约、直接把 `### 【分镜组N】（0—15秒）` 脚本吐回来时，
    // 按组切成表格行（一行 = 一组 15 秒）。放在 JSON / 表格之后：有契约就仍走契约，
    // 只有整段是这种脚本正文时才认（JSON 形态在前面的通道已经返回，不会被这里拆散）。
    const mashuRows = parseMashuStoryboardRows(raw, columns);
    if (mashuRows.length) return { ok: true, title: "", rows: mashuRows };

    // 最后才试「用户自有模版」的逐镜标签块（`- **首帧图片提示词**：…`）。
    // 放在表格之后是刻意的：模型真吐了表格就还走表格，老行为不变。
    const templateRows = parseStoryScriptTemplateRows(raw, columns);
    if (templateRows.length) return { ok: true, title: "", rows: templateRows };

    // 第五路：第五 / 六套有时把整个回复写成纯脚本正文（没有表格容器），按镜号切回行。
    const longVideoRows = parseLongVideoScriptRows(raw, columns);
    if (longVideoRows.length) return { ok: true, title: "", rows: longVideoRows };

    // 模型没出表、而是在反问（`{ rows: [], clarification / conflicts }`）：
    // 报「不是 JSON」会把人引偏 —— 它明明是 JSON，只是空的。这里把模型的原话给出去。
    if (!clarificationNote) {
        for (const value of topLevelValues) {
            if (!value || typeof value !== "object" || Array.isArray(value)) continue;
            clarificationNote = readStoryScriptClarification(value as Record<string, unknown>);
            if (clarificationNote) break;
        }
    }
    if (clarificationNote) {
        return {
            ok: false,
            needsClarification: true,
            error: `模型没有生成分镜表，而是在反问 / 要求确认需求：${clarificationNote}`,
        };
    }

    // 报错带上返回开头：用户点「复制原始返回」之外，弹窗里就能看出是空返回 / 上游报错 / 纯说明文字。
    const preview = raw.replace(/\s+/g, " ").trim().slice(0, 160);
    return {
        ok: false,
        needsFormatRetry: isStoryScriptBrokenJsonAttempt(raw),
        error: `无法解析为分镜表结构（既不是 JSON，也不是 Markdown 表格）。模型返回开头：${preview || "（空）"}`,
    };
}

/** 兜底：解析 markdown / 管道分隔表格。按列名匹配表头，匹配不到时按顺序落在已知列上。 */
function parseMarkdownTable(text: string, columns: StoryScriptColumn[]): StoryScriptRow[] {
    const lines = text
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line.includes("|"));
    if (lines.length < 2) return [];

    const splitCells = (line: string) =>
        line
            .replace(/^\|/, "")
            .replace(/\|$/, "")
            .split("|")
            .map((cell) => cell.trim());

    const header = splitCells(lines[0]);
    if (!header.length) return [];
    const isSeparator = (cells: string[]) => cells.length > 0 && cells.every((cell) => /^:?-{2,}:?$/.test(cell) || cell === "");
    const labelToKey = new Map(columns.map((column) => [column.label, column.key]));
    // 表格里可能把「台词/旁白」写成「台词·旁白」等变体，统一把分隔符抹掉再比。
    const looseLabel = (cell: string) => cell.replace(/\s|\*|`/g, "").replace(/[／·、,，]/g, "/");
    const looseLabelToKey = new Map(columns.map((column) => [looseLabel(column.label), column.key]));
    const cleanCell = (cell: string) => cell.replace(/\s|\*|`/g, "");
    // 首行只要有任意一格能对上列名/key 就当成表头；否则视为无表头管道表，整段都是数据。
    const hasHeaderRow = header.some((cell) => {
        const clean = cleanCell(cell);
        return labelToKey.has(clean) || columns.some((column) => column.key === clean);
    });
    const indexToKey = new Map<number, string>();
    if (hasHeaderRow) {
        header.forEach((cell, index) => {
            const clean = cleanCell(cell);
            const direct = columns.find((column) => column.key === clean)?.key;
            const mapped = labelToKey.get(clean) ?? looseLabelToKey.get(looseLabel(cell));
            const key = direct || mapped || (columns[index] ? columns[index].key : undefined);
            if (key) indexToKey.set(index, key);
        });
    } else {
        columns.forEach((column, index) => indexToKey.set(index, column.key));
    }

    const rows: StoryScriptRow[] = [];
    for (const line of hasHeaderRow ? lines.slice(1) : lines) {
        const cells = splitCells(line);
        if (!cells.length || isSeparator(cells)) continue;
        const record: Record<string, unknown> = {};
        cells.forEach((cell, index) => {
            const key = indexToKey.get(index);
            if (key) record[key] = cell;
        });
        if (!Object.keys(record).length) continue;
        rows.push(normalizeStoryScriptRow(record, rows.length, columns));
    }
    return rows;
}

/** 导出 TSV（含表头），方便直接粘进 Excel / 表格工具。 */
export function storyScriptToTsv(rows: StoryScriptRow[], title?: string, preset?: StoryScriptPresetId | string | null): string {
    const columns = getStoryScriptColumns(preset);
    const header = columns.map((column) => column.label).join("\t");
    const body = rows.map((row) => columns.map((column) => String(row[column.key] ?? "").replace(/[\t\r\n]+/g, " ")).join("\t"));
    // 标题（若有）单独占一行，不要多留空行 —— 多一行空行会在 Excel 里落成一段空行。
    return (title ? [title, header, ...body] : [header, ...body]).join("\n");
}

/** 复制 Markdown 表格（列由 preset 决定）。 */
export function storyScriptToMarkdown(rows: StoryScriptRow[], title?: string, preset?: StoryScriptPresetId | string | null): string {
    const columns = getStoryScriptColumns(preset);
    const header = `| ${columns.map((column) => column.label).join(" | ")} |`;
    const separator = `| ${columns.map(() => "---").join(" | ")} |`;
    const body = rows.map((row) => `| ${columns.map((column) => String(row[column.key] ?? "").replace(/[\r\n|]+/g, " ")).join(" | ")} |`);
    return [title ? `### ${title}` : "", header, separator, ...body].filter(Boolean).join("\n");
}

/* ───────────────────────── 逐镜「标签块」模版 ───────────────────────── */

/**
 * 用户自带的逐镜提示词模版长这样（一镜一块）：
 *
 * ```
 * ## 场次02—镜头005
 * - **镜头编号**：场次02—镜头005
 * - **镜头时长**：3 秒｜时间码 00:15—00:18
 * - **景别**：中景
 * - **首帧图片提示词**：调用 FS-02。16:9。……
 * - **Seedance 2.0 视频提示词**：Seedance 2.0，时长 3 秒，……
 * ```
 *
 * 这类块要能被「认出来」并落到三列上：
 * - `首帧图片提示词` → `shot_prompt`（分镜提示词）
 * - 景别 / 摄影机参数 / 构图方式 / 画面内容 / 人物动作与表演 / 运镜方式 / 台词与声音 → `video_motion_prompt`
 * - 风格类字段（风格提示词 / 视觉风格 …）→ `style_prompt`
 *
 * 用户 2026-10-22 又给了一种写法（第三套方案 · 火X20 的输出）：标签不带加粗、也不带冒号，
 * 而是**整行一个方括号标签**，景别 / 机位写在**标题后面的方括号**里：
 *
 * ```
 * #### 镜头 01：[全景 / 贴地机位低角度仰拍]
 * 【静帧提示词】
 * 正午烈日下的城市柏油马路。30岁疲惫中国男人（林舟）……
 * ```
 *
 * 两种都要认（`【静帧提示词】` 那个方括号里的标签，就是字段名）。
 *
 * ⚠️ **只在识别到这种块时生效**：普通剧本、契约 JSON、Markdown 表格全走原来的路，一个字节都不变。
 * 语法上靠「`**加粗标签**：值` 且至少有两个标签、且含一个锚点标签」来认，普通剧本里不会出现这种写法。
 */
type StoryScriptTemplateField = { label: string; value: string; bracket?: boolean };
type StoryScriptTemplateBlock = { heading: string; fields: StoryScriptTemplateField[] };

/**
 * 行首可选的列表符号：`-` / `*` / `•` / `+`，也容忍 `1.` `1、` `1)` `（1）` 这类有序列表
 * （从 Word / 飞书 / 大纲工具里粘出来的模版经常带序号，缺了这一项就整段认不出来）。
 */
const STORY_SCRIPT_TEMPLATE_BULLET = String.raw`(?:[-*•+]|\d+[.、)）]|（\d+）)`;
const STORY_SCRIPT_TEMPLATE_BOLD_LINE = new RegExp(String.raw`^\s*` + STORY_SCRIPT_TEMPLATE_BULLET + String.raw`?\s*\*\*(.+?)\*\*\s*[：:]\s*(.*)$`);
/**
 * 第四套方案（影视分镜导演）的字段写法：**冒号在加粗里面**。
 *
 * ```
 * **主体与动作提示词：**      ← 值在下一行（通常是 `>` 引用行）
 * **声音：**此处改为真实低声对白
 * ```
 *
 * 上面的老正则要求冒号在 `**` **外面**（`- **标签**：值`），这种写法一行都匹配不上 →
 * 标签被当成正文续行；块首时更是整行丢弃（`lastField` 还是 null）→ 整块字段不足被 `flush` 丢掉，
 * 用户看到的就是「第四套的提示词没识别到」。
 *
 * ⚠️ 值可以紧随 `**`（`**声音：**此处…`），也可以为空（下一行 / 引用行接续）。
 * ⚠️ 只认已知标签（见下方 `KNOWN_LABELS`），别让剧本里的 `**注意：**…` 变成字段。
 */
const STORY_SCRIPT_TEMPLATE_BOLD_INNER_COLON = new RegExp(String.raw`^\s*` + STORY_SCRIPT_TEMPLATE_BULLET + String.raw`?\s*\*\*\s*([^*\n]{1,24}?)\s*[：:]\s*\*\*\s*(.*)$`);
const STORY_SCRIPT_TEMPLATE_PLAIN_LINE = new RegExp(String.raw`^\s*` + STORY_SCRIPT_TEMPLATE_BULLET + String.raw`\s*([^：:*\n]{2,14}?)\s*[：:]\s*(.*)$`);
const STORY_SCRIPT_TEMPLATE_HEADING = /^\s*#{1,6}\s*(.+?)\s*$/;
/**
 * 整行一个方括号标签（第三套方案 · 火X20 的写法）：`【静帧提示词】` / `【视频提示词】`，
 * 冒号可有可无，值可以和标签同行。
 *
 * ⚠️ 只认**已知标签**（见 `STORY_SCRIPT_TEMPLATE_KNOWN_LABELS`）—— `【空镜】`、`【转场：黑场】`
 * 这种「给模型看的批注」在输出里很常见，一律当正文续行，不能当字段名，否则正文会被切碎。
 */
const STORY_SCRIPT_TEMPLATE_BRACKET_LINE = /^\s*【\s*([^】\n]{1,16}?)\s*】\s*[：:]?\s*(.*)$/;

/** 标签归一：去空白 / 星号 / 顿号 / 斜杠 / 括号，让「人物动作与表演」和「人物动作」能对上。 */
function normalizeTemplateLabel(label: string): string {
    return String(label || "")
        .replace(/[\s*`]/g, "")
        .replace(/[与和及／/、,，:：()（）　]/g, "");
}

/** 视频运动提示词按这个顺序拼（用户指定，不是文档里的出现顺序）。 */
const STORY_SCRIPT_TEMPLATE_MOTION_LABELS = [
    "景别",
    // 第四套方案（影视分镜导演）的视频段字段，顺序照用户模版原文（景别／机位 → 运镜 → 站位 → 动作 → 光影 → 转场 → 声音）。
    // 归一后与老标签互不撞车（`景别／机位` → `景别机位`），老模版里没有这些字段，输出一个字节都不变。
    "景别／机位",
    "摄影机参数",
    "构图方式",
    "画面内容",
    // 第四套方案（影视分镜导演）用 `运镜`（老模版是 `运镜方式`），两者归一后不同 key，各占一位。
    "运镜",
    "人物站位与构图",
    "人物动作与表演",
    "主体与动作",
    "运镜方式",
    "光影与色调",
    "转场建议",
    // 第四套方案实样（2026-10-23）：`- **表演要求**：…` 也是视频段的一段，少了它「完整复制」就不完整。
    "表演要求",
    "台词与声音",
    "声音",
];

/**
 * 第四套方案（影视分镜导演）**视频块**的特征标签（归一后）。老模版（第二套）的字段里
 * 没有这几个（老模版用 `景别` / `人物动作与表演` / `运镜方式`），所以命中任意一个就能断定
 * 「这是第四套的视频块」→ 视频运动提示词改走**逐字重建**（见 `buildDirectorVideoMotion`），
 * 老模版仍按 `MOTION_LABELS` 拼 `标签：值`，一个字节都不变。
 * ⚠️ 故意不放 `声音` / `主体与动作` / `转场建议`：老模版也可能有这些字段，放进来会误伤老模版。
 */
const STORY_SCRIPT_DIRECTOR_VIDEO_MARKS = new Set(
    ["景别／机位", "人物站位与构图", "光影与色调", "表演要求", "对白"].map(normalizeTemplateLabel),
);

/** 图像 / 风格段字段：逐字重建视频运动提示词时要跳过（模型偶尔把两块写进同一块时别串味）。 */
const STORY_SCRIPT_TEMPLATE_IMAGE_ONLY_LABELS = new Set(
    [
        "主体与动作提示词", "独立风格提示词", "风格提示词", "视觉风格", "画面风格", "影像风格",
        "首帧图片提示词", "图片提示词", "首帧提示词", "分镜提示词", "静帧提示词", "画面提示词", "首帧图提示词", "分镜图提示词",
    ].map(normalizeTemplateLabel),
);

/**
 * 第四套视频块 → 视频运动提示词**逐字重建**（用户 2026-10-23 要求：模版内容连标签一起完整复制，
 * 一行一条，不要揉到一起）：
 *
 * ```
 * - **时长：**6秒，00:04—00:10。
 * - **景别／机位：**近景，平视。
 * ...
 * - **对白：**
 * “李曼，……我是没出息。”     ← 值里的续行原样保留（`**对白：**` 空值 + 下一行台词）
 * ```
 *
 * 按块内**原始顺序**、用块里写的**标签原文**，每个字段渲染成 `- **标签**：值`；
 * 方括号字段（`【标签】值`）保持方括号写法。`时长` / `对白` 不在 `MOTION_LABELS` 里也照收 ——
 * 这正是逐字重建相对按标签拼的主要增益。
 */
function buildDirectorVideoMotion(block: StoryScriptTemplateBlock): string {
    const seen = new Set<string>();
    const lines: string[] = [];
    for (const field of block.fields) {
        const key = normalizeTemplateLabel(field.label);
        if (!field.value.trim() || seen.has(key)) continue;
        if (STORY_SCRIPT_TEMPLATE_IMAGE_ONLY_LABELS.has(key)) continue;
        seen.add(key);
        lines.push(field.bracket ? `【${field.label}】${field.value}` : `- **${field.label}**：${field.value}`);
    }
    return lines.join("\n");
}

/** 不加粗的 `- 标签：值` 只认这些标签，否则 `16:9。` 这种值会被误当成新字段。 */
const STORY_SCRIPT_TEMPLATE_KNOWN_LABELS = new Set(
    [
        "镜头编号", "镜号", "镜头", "所属场景", "场景", "出场人物", "人物", "角色",
        "镜头时长", "时长", "景别", "摄影机参数", "摄像机参数", "构图方式", "构图",
        "画面内容", "画面描述", "人物动作与表演", "人物动作", "主体动作", "表演",
        "运镜方式", "镜头运动", "运镜", "台词与声音", "台词", "音效", "声音", "台词旁白", "音效配乐",
        "镜头叙事作用", "叙事作用", "首帧图片提示词", "图片提示词", "首帧提示词", "分镜提示词",
        // 第三套方案（火X20）的写法：`【静帧提示词】` 下面接整段画面提示词，`【视频提示词】` 接视频段。
        "静帧提示词", "画面提示词", "首帧图提示词", "分镜图提示词", "视频提示词",
        /**
         * 第四套方案（影视分镜导演）的写法，两种块都要认：
         *
         * ```
         * ### 镜头01提示词
         * **主体与动作提示词：**
         * > 中景，平视，固定镜头。约二十八岁的苏晚……
         * **独立风格提示词：**
         * > 写实都市电影质感，五十毫米镜头……
         * ```
         *
         * 视频块用另一组字段（`景别／机位` / `运镜` / `人物站位与构图` / `主体与动作` / `光影与色调` /
         * `转场建议` / `声音`）。这些标签归一后（去「与」、去「／」）是 `景别机位` / `人物站位构图` …
         * 所以下面的字面量写原样即可，`normalizeTemplateLabel` 会统一。
         */
        "主体与动作提示词", "独立风格提示词", "景别／机位", "人物站位与构图", "光影与色调", "转场建议", "表演要求",
        "视频运动提示词", "风格提示词", "视觉风格", "画面风格", "影像风格", "风格",
        // 机位（`[全景 / 贴地机位低角度仰拍]` 里的后半段，单独成行时也要能认）
        "机位", "拍摄机位", "摄影机机位", "摄像机机位",
        "负面", "负面提示词", "转场方式", "转场",
        // 资产调用行（用户模版把「这一镜用哪些资产」单独列出来，名字带 P-01 / S-01 / D-01 这类编号）
        "出场人物资产", "出场人物资产1", "出场人物资产2", "人物资产", "角色资产", "出场角色资产",
        "出场人物2资产", "第二人物资产",
        "调用场景资产", "场景资产", "使用场景资产", "调用场景",
        "调用道具资产", "道具资产", "使用道具资产", "调用道具",
    ].map(normalizeTemplateLabel),
);

/** 锚点标签：没有其中一个就不算「模版块」（防止把普通剧本里的几行加粗当成分镜）。 */
const STORY_SCRIPT_TEMPLATE_ANCHORS = new Set(
    [
        "镜头编号", "镜号", "首帧图片提示词", "图片提示词", "分镜提示词", "静帧提示词", "画面提示词", "画面内容", "镜头时长", "景别", "人物动作与表演", "运镜方式",
        // 第四套方案（影视分镜导演）：`**主体与动作提示词：**` / `**独立风格提示词：**` 是分镜块，
        // `景别／机位` / `人物站位与构图` 是视频块 —— 两种块都必须能独立成立（否则视频块没有锚点被丢弃）。
        "主体与动作提示词", "独立风格提示词", "景别／机位", "人物站位与构图",
    ].map(normalizeTemplateLabel),
);

function isTemplateAnchor(label: string): boolean {
    const normalized = normalizeTemplateLabel(label);
    if (STORY_SCRIPT_TEMPLATE_ANCHORS.has(normalized)) return true;
    // `Seedance 2.0 视频提示词` 这类带前缀的写法：以「视频提示词」结尾就认。
    return /视频提示词$/.test(normalized) && !/运动提示词$/.test(normalized);
}

/**
 * 「可以逐字复制」的提示词类字段。见 `isTemplatePromptLabel`：
 * 只有出现其中之一，`hasStoryScriptShotTemplate` 才认这是用户贴的逐镜提示词模版。
 */
const STORY_SCRIPT_TEMPLATE_PROMPT_LABELS = new Set(
    ["首帧图片提示词", "首帧提示词", "图片提示词", "分镜提示词", "静帧提示词", "画面提示词", "主体与动作提示词", "独立风格提示词", "视频提示词"].map(normalizeTemplateLabel),
);

/**
 * 「一眼就是模版」的结构字段：第四套视频块专用（`景别／机位` / `摄影机参数` / `构图方式` /
 * `人物站位与构图` / `运镜` / `光影与色调` / `转场建议`）。
 *
 * 为什么需要它：第四套的**视频块**没有任何「提示词」字段，只有这些，不能因此判成「不是模版」；
 * 而普通分场剧本里常见的 `景别：` + `画面内容：` + `人物动作与表演：` 又必须判成「不是模版」
 * （2026-11-05 用户实样：31 镜剧本被认成 19 块模版 → 模型反问）。所以要求**至少命中两个**：
 * 剧本式写法最多命中 0 个，第四套视频块稳定命中 5–6 个。
 */
const STORY_SCRIPT_TEMPLATE_RICH_LABELS = new Set(
    ["摄影机参数", "构图方式", "景别／机位", "人物站位与构图", "运镜", "光影与色调", "转场建议", "表演要求", "台词与声音", "负面", "主体与动作"].map(normalizeTemplateLabel),
);

/** 取末尾一段数字（`场次02—镜头005` → 5）；没有则 0。 */
function trailingNumber(value: string): number {
    const text = String(value || "");
    const digitMatches = text.match(/\d+/g);
    if (digitMatches?.length) return Number(digitMatches[digitMatches.length - 1]);
    /**
     * 中文数字镜号：`### 镜头七｜“总得问一句”` / `### 镜头十二提示词`。
     * 模型经常用中文数字写镜号（用户 2026-10-23 实样），只认阿拉伯数字的话镜号 = 0
     * → 同一镜的图像块 / 视频块合并不了、覆盖层按错位行号乱补 → 视频运动提示词拿不到模版内容。
     * 只在**没有阿拉伯数字**时才走这条路（`镜头06` 的 6 优先），且必须紧跟 镜头 / 镜号 / 第，
     * 避免把标题里「三十秒」这类时间词当成镜号。
     */
    const chinese = /(?:镜头|镜号|第)\s*([一二三四五六七八九十]{1,3})(?![秒分时])/.exec(text);
    if (chinese) return chineseNumeralToNumber(chinese[1]);
    return 0;
}

/** 中文数字 → 数值（`七` → 7、`十二` → 12、`二十七` → 27）；不在词表里返回 0。 */
function chineseNumeralToNumber(text: string): number {
    const value = String(text || "").trim();
    if (!/^[一二三四五六七八九十]{1,3}$/.test(value)) return 0;
    const digit: Record<string, number> = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
    if (value === "十") return 10;
    const tenIndex = value.indexOf("十");
    if (tenIndex < 0) return digit[value] || 0;
    const tens = tenIndex === 0 ? 1 : digit[value[0]] || 0;
    const ones = tenIndex === value.length - 1 ? 0 : digit[value[tenIndex + 1]] || 0;
    return tens * 10 + ones;
}

/**
 * 时长里的中文数字：`二十七至三十秒，三秒` → 取**最后一个**「N秒」= 3。
 * 只在老规则（`/^\d+/` 取开头数字）失手时才用 —— `6秒，00:24—00:30` 这类照旧走老规则，零回归。
 */
function trailingChineseDurationSeconds(text: string): number {
    const matches = Array.from(String(text || "").matchAll(/([一二三四五六七八九十]{1,3})\s*秒/g));
    if (!matches.length) return 0;
    return chineseNumeralToNumber(matches[matches.length - 1][1]);
}

/** 常见景别（用在标题方括号摘要是「景别 / 机位」两段式的时候，先把景别摘出来）。 */
const STORY_SCRIPT_TEMPLATE_SHOT_SIZE = /^(?:大远景|远景|大全景|全景|小全景|中全景|中景|中近景|近景|特写|大特写|微距|空镜|中远景|半身景|全身景)$/;

/**
 * 标题里的「镜号 + 方括号摘要」—— 第三套方案（火X20）的标题长这样：
 *
 * ```
 * #### 镜头 01：[全景 / 贴地机位低角度仰拍]
 * ```
 *
 * 返回 `{ shotNo: 1, shotSize: "全景", camera: "贴地机位低角度仰拍" }`。
 *
 * ⚠️ 镜号只从**方括号之前**那截取：整行跑 `trailingNumber` 会被摘要里的数字抢走
 * （`[全景 / 24mm 广角]` 会变成「第 24 镜」）。
 */
function parseTemplateHeading(heading: string): { shotNo: number; shotSize: string; camera: string } {
    const text = String(heading || "").trim();
    const bracket = /[\[［【(（]([^\]］】)）]+)[\]］】)）]/.exec(text);
    if (!bracket) return { shotNo: trailingNumber(text), shotSize: "", camera: "" };
    const bracketText = bracket[1].trim();
    // `[00:12—00:15]` / `[3 秒]` 这类是时间码 / 时长，不是景别机位摘要 —— 别塞进景别里。
    if (/^[\d\s:：\-—~～.秒sS]+$/.test(bracketText)) {
        return { shotNo: trailingNumber(text.slice(0, bracket.index)), shotSize: "", camera: "" };
    }
    const segments = bracketText
        .split(/[/／|｜、，,;；]+/)
        .map((segment) => segment.trim())
        .filter(Boolean);
    const sizeIndex = segments.findIndex((segment) => STORY_SCRIPT_TEMPLATE_SHOT_SIZE.test(segment));
    const shotSize = sizeIndex >= 0 ? segments.splice(sizeIndex, 1)[0] : "";
    return { shotNo: trailingNumber(text.slice(0, bracket.index)), shotSize, camera: segments.join(" / ") };
}

/**
 * 标题行里「顺手拖出来的字段」。
 *
 * 模型（尤其第三套方案 · 火X20）经常把标签**贴在标题同一行**：
 *
 * ```
 * #### 镜头 01：[全景 / 贴地机位低角度仰拍]【静帧提示词】正午烈日下的城市柏油马路。30岁……
 * ### 镜头 01：[中景] **首帧图片提示词**：电影级写实摄影质感，2.39:1 宽银幕……
 * ```
 *
 * 老实现把这整行当标题 `continue` 掉 —— 块里一个字段都没有，也就达不到「≥2 字段 /
 * 单字段强锚点」的门槛，整块被丢掉，用户看到的就是「第三套 / 第二套的分镜提示词没识别到」。
 *
 * 返回 `{ heading, fields }`：`heading` 只留镜号 + 方括号摘要（给 `parseTemplateHeading`），
 * `fields` 是拖在后面的那些字段（后续行照旧并进最后一个字段的 `value`）。
 * 一行里可能不止一个字段（`【静帧提示词】A【视频提示词】B`），所以要按标签逐个切。
 */
function splitTemplateHeadingInlineFields(text: string): { heading: string; fields: StoryScriptTemplateField[] } {
    const trimmed = String(text || "").trim();
    const knownLabel = (label: string) => STORY_SCRIPT_TEMPLATE_KNOWN_LABELS.has(normalizeTemplateLabel(label));

    /** 从一段文字里找「下一个已知标签」的起始位置（`【标签】` / `**标签**` 都认）。 */
    const nextLabelIndex = (value: string): number => {
        const bracketRe = /【\s*([^】\n]{1,16}?)\s*】/g;
        let match: RegExpExecArray | null;
        while ((match = bracketRe.exec(value))) {
            if (match.index > 0 && knownLabel(match[1])) return match.index;
        }
        const boldRe = /\*\*([^*\n]{1,20}?)\*\*/g;
        while ((match = boldRe.exec(value))) {
            if (match.index > 0 && knownLabel(match[1])) return match.index;
        }
        return -1;
    };

    // 标题结束的位置 = 第一个已知标签的起点（`[全景 / 机位]` 这种摘要不是标签，跳过）。
    const firstBracket = /【\s*([^】\n]{1,16}?)\s*】/.exec(trimmed);
    const bracketStart = firstBracket && firstBracket.index > 0 && knownLabel(firstBracket[1]) ? firstBracket.index : -1;
    let boldStart = -1;
    const boldRe = /\*\*([^*\n]{1,20}?)\*\*/g;
    let boldMatch: RegExpExecArray | null;
    while ((boldMatch = boldRe.exec(trimmed)) && boldStart < 0) {
        if (boldMatch.index > 0 && knownLabel(boldMatch[1])) boldStart = boldMatch.index;
    }
    const candidates = [bracketStart, boldStart].filter((index) => index > 0);
    if (!candidates.length) return { heading: trimmed, fields: [] };
    const start = Math.min(...candidates);

    const fields: StoryScriptTemplateField[] = [];
    let rest = trimmed.slice(start);
    // 上限只是防「一段超长正文里反复出现标签」把这里拖成 O(n²)，正常一行最多两个字段。
    for (let guard = 0; rest && guard < 6; guard += 1) {
        const bracket = rest.match(/^【\s*([^】\n]{1,16}?)\s*】\s*[：:]?\s*([\s\S]*)$/);
        if (bracket && knownLabel(bracket[1])) {
            const cut = nextLabelIndex(bracket[2]);
            fields.push({ label: bracket[1].trim(), value: (cut > 0 ? bracket[2].slice(0, cut) : bracket[2]).trim(), bracket: true });
            rest = cut > 0 ? bracket[2].slice(cut) : "";
            continue;
        }
        const bold = rest.match(/^\s*(?:[-*•+]\s*)?\*\*([^*\n]{1,20}?)\*\*\s*[：:]?\s*([\s\S]*)$/);
        if (bold && knownLabel(bold[1])) {
            const cut = nextLabelIndex(bold[2]);
            fields.push({ label: bold[1].trim(), value: (cut > 0 ? bold[2].slice(0, cut) : bold[2]).trim(), bracket: false });
            rest = cut > 0 ? bold[2].slice(cut) : "";
            continue;
        }
        break;
    }
    if (!fields.length) return { heading: trimmed, fields: [] };
    return { heading: trimmed.slice(0, start).trim(), fields };
}

/**
 * 只有一个字段也算模版的「强锚点」。
 *
 * 用户 03 给的模版就是每镜只有一行 `- **首帧图片提示词**：` 起头、正文全在下面几行 ——
 * 这种块字段数是 1，老门槛（≥2 字段）会整块丢掉，表现就是「我贴了模版，但三列还是模型自己写的」。
 * 只放这几个一看就是分镜模版的标签，普通剧本里的单行加粗（`**注意**：…`）不会被误判。
 */
const STORY_SCRIPT_TEMPLATE_SOLO_ANCHORS = new Set(
    [
        "首帧图片提示词", "图片提示词", "首帧提示词", "分镜提示词", "视频提示词", "静帧提示词", "画面提示词", "首帧图提示词", "分镜图提示词",
        // 第四套方案（影视分镜导演）：模型经常不写 `### 镜头 N` 标题、每镜只有一行主体提示词，
        // 只有把这两个也算强锚点，「同一标签第二次出现 = 下一镜」的切块才会生效。
        "主体与动作提示词", "独立风格提示词",
    ].map(normalizeTemplateLabel),
);

function isSingleFieldTemplateBlock(block: StoryScriptTemplateBlock): boolean {
    if (block.fields.length !== 1) return false;
    const only = block.fields[0];
    return Boolean(only && STORY_SCRIPT_TEMPLATE_SOLO_ANCHORS.has(normalizeTemplateLabel(only.label)) && only.value.trim());
}

/**
 * 把文本切成「一镜一块」。开新块的三种情况：镜号标题行、块内第二次出现 `镜头编号`、以及块外的首个字段。
 * 字段内的续行（换行 / 缩进）并进上一个字段。
 */
function splitStoryScriptTemplateBlocks(raw: string): StoryScriptTemplateBlock[] {
    const blocks: StoryScriptTemplateBlock[] = [];
    let current: StoryScriptTemplateBlock | null = null;
    let lastField: StoryScriptTemplateField | null = null;

    const flush = () => {
        // 少于两个字段、或没有任何锚点标签 → 不是模版块，直接丢掉。
        // 例外：单字段的强锚点块（`- **首帧图片提示词**：` + 整段正文）也要认。
        if (current && current.fields.some((field) => isTemplateAnchor(field.label)) && (current.fields.length >= 2 || isSingleFieldTemplateBlock(current))) {
            blocks.push(current);
        }
        current = null;
        lastField = null;
    };

    /** 开一个新块：`headingText` 里若拖着字段（`镜头 01：[全景]【静帧提示词】…`）一并进块。 */
    const startBlock = (headingText: string) => {
        const inline = splitTemplateHeadingInlineFields(headingText);
        flush();
        const block: StoryScriptTemplateBlock = { heading: inline.heading, fields: [] };
        current = block;
        for (const field of inline.fields) {
            block.fields.push(field);
            // 续行并进**最后一个**字段：`【静帧提示词】A【视频提示词】B` 之后的行属于视频段。
            lastField = field;
        }
    };
    /** 这一行是不是「镜号标题」（`镜头 02` / `场次02—镜头005` / `第 3 镜`）；不是就当正文续行。 */
    const looksLikeShotHeading = (text: string) => /场次|镜头|镜号|第\s*\d+\s*镜|\bshot\b|\bscene\b/i.test(text);
    /**
     * 第五套（muse-长视频）的**段标题**：`视频一（10秒）` / `视频 2` / `第一段视频` / `视频片段3`。
     *
     * 这一套的 `视频运动提示词` 不是八段标签块，而是一整段 10 秒视频脚本，正文第一行就是
     * `### 视频一（10秒）`。旧逻辑把「不认识的 `#` 标题」一律 `continue` 掉 —— 那一行（以及
     * 它带的「10 秒」这个关键信息）会**静默消失**，模型写好的视频提示词从开头就断了一截。
     * 这里放行的判据很紧：整行只能是「视频/片段 + 数字（+（N秒））」，
     * `视频中出现一只猫…` 这种正文不会被误当标题。
     */
    const looksLikeVideoSegmentHeading = (text: string) =>
        /^(?:视频|片段|分镜视频|第)\s*[0-9０-９一二三四五六七八九十]+\s*(?:段|集|条|个)?\s*(?:视频|片段)?\s*(?:[（(]\s*\d+\s*秒?\s*[)）])?\s*$/i.test(text.trim());

    for (const rawLine of String(raw || "").split(/\r?\n/)) {
        /**
         * `>` 引用行：第四套方案（影视分镜导演）的提示词正文就写成引用块
         * （`**主体与动作提示词：**` 下面接 `> 中景，平视…`）。
         * 不剥掉引用标记，整段提示词会带着 `> ` 落进单元格，`> **标签**` 也认不出来。
         */
        const line = rawLine.trim().replace(/^(?:>\s*)+/, "").trim();
        if (!line) continue;
        // `---` / `***` 水平分隔线：既不是字段也不是正文，跳过（模型常在镜与镜之间加一条）。
        if (/^[-*_]{3,}$/.test(line)) continue;

        const heading = line.match(STORY_SCRIPT_TEMPLATE_HEADING);
        if (heading) {
            const text = heading[1].trim();
            // 只把「场次 / 镜头」这类镜号标题当块边界，其它小标题忽略（别把一块拆成两块）。
            if (looksLikeShotHeading(text)) {
                startBlock(text);
                continue;
            }
            // 例外：长视频方案的段标题是**正文的一部分**（见 `looksLikeVideoSegmentHeading`），
            // 并进当前字段而不是丢掉；还没有任何字段（标题出现之前）仍按原样忽略。
            if (lastField && looksLikeVideoSegmentHeading(text)) {
                lastField.value = lastField.value ? `${lastField.value}\n${line}` : `\n${line}`;
            }
            continue;
        }

        /**
         * 不加 `#` 的镜号标题，两种写法都要当块边界，否则这一行会被当成**上一镜的续行**
         * 塞进提示词末尾（`…参考《白日焰火》。\n**镜头 02：中景**`，正文被污染）：
         *  - `**镜头 02：中景**` / `**镜头 02：中景**：`（加粗成一行，冒号在加粗里或在外）
         *  - `镜头 02：中景`（裸标题，必须是「镜号 + 数字」才认，否则 `镜头缓慢横移…` 这种正文会被切走）
         */
        const shotHeadingOnly =
            /^\s*(?:[-*•+]\s*)?\*\*([^*\n]{1,24}?)\*\*\s*[：:]?\s*$/.exec(line)?.[1] ??
            (/^(?:镜头|场次|镜号|第)\s*[0-9０-９一二三四五六七八九十]{1,3}\s*[：:]/.test(line) ? line : "");
        if (shotHeadingOnly && looksLikeShotHeading(shotHeadingOnly) && !STORY_SCRIPT_TEMPLATE_KNOWN_LABELS.has(normalizeTemplateLabel(shotHeadingOnly))) {
            startBlock(shotHeadingOnly);
            continue;
        }

        /**
         * 第五 / 第六套：这一列已经在承载「整段长视频脚本」时，后面每一行都是它的续行。
         *
         * 否则 `【声音】` / `【结束连续性】` 这种行会被 `STORY_SCRIPT_TEMPLATE_KNOWN_LABELS`
         * 认成独立字段（「声音」本来就是表格里的一列），整段脚本从那里被切断 —— 用户
         * 2026-11-05 第六套实样正是这样：表格里只剩到 `【全片光影与空气】 晨光。` 为止。
         * 判据只看「已经写进这一列的正文长什么样」（`————` / `镜头N｜` / `### 视频N`），
         * 普通标签块没有这些标记，行为一个字节不变；真正的镜号标题在上面两处已先开新块。
         */
        const longVideoScriptField =
            lastField &&
            /视频运动提示词|视频提示词|视频段/.test(normalizeTemplateLabel(lastField.label)) &&
            /[—―﹣－─━﹘]{4,}|###\s*视频|镜头\s*[0-9０-９一二三四五六七八九十]+\s*[｜|]/.test(lastField.value);
        if (longVideoScriptField && lastField) {
            lastField.value = lastField.value ? `${lastField.value}\n${line}` : `\n${line}`;
            continue;
        }

        const bold = line.match(STORY_SCRIPT_TEMPLATE_BOLD_LINE);
        // 第四套方案：冒号在加粗里（`**主体与动作提示词：**`），只认已知标签。
        const boldInner = bold ? null : line.match(STORY_SCRIPT_TEMPLATE_BOLD_INNER_COLON);
        // 整行方括号标签（`【静帧提示词】`）：只认已知标签，不认识的当正文续行（见正则上的注释）。
        const bracket = bold || boldInner ? null : line.match(STORY_SCRIPT_TEMPLATE_BRACKET_LINE);
        const plain = bold || boldInner || bracket ? null : line.match(STORY_SCRIPT_TEMPLATE_PLAIN_LINE);
        const matched = bold
            ? { label: bold[1].trim(), value: bold[2].trim(), bracket: false }
            : boldInner && STORY_SCRIPT_TEMPLATE_KNOWN_LABELS.has(normalizeTemplateLabel(boldInner[1]))
              ? { label: boldInner[1].trim(), value: boldInner[2].trim(), bracket: false }
              : bracket && STORY_SCRIPT_TEMPLATE_KNOWN_LABELS.has(normalizeTemplateLabel(bracket[1]))
                ? { label: bracket[1].trim(), value: bracket[2].trim(), bracket: true }
                : plain && STORY_SCRIPT_TEMPLATE_KNOWN_LABELS.has(normalizeTemplateLabel(plain[1]))
                  ? { label: plain[1].trim(), value: plain[2].trim(), bracket: false }
                  : null;

        // `**镜头 02：中景**：`（加粗、无值、标签也不是已知字段）：仍按标题处理，别建成一个空字段 ——
        // 建了空字段，后面几行提示词就全并进它，整镜内容静默消失。
        if (matched && !matched.value && looksLikeShotHeading(matched.label) && !STORY_SCRIPT_TEMPLATE_KNOWN_LABELS.has(normalizeTemplateLabel(matched.label))) {
            startBlock(matched.label);
            continue;
        }

        if (matched) {
            // 没有标题行时，第二次出现「镜头编号」就是新的一镜。
            const isShotNo = /^(镜头编号|镜号)$/.test(normalizeTemplateLabel(matched.label));
            if (isShotNo && current && current.fields.some((field) => /^(镜头编号|镜号)$/.test(normalizeTemplateLabel(field.label)))) {
                flush();
            } else if (
                // 单字段模版（每镜只有一行 `- **首帧图片提示词**：`）：同一锚点第二次出现就是下一镜。
                // 不加这条，整段 10 镜会被并成一块，`fields` 去重后只剩第一镜的提示词。
                STORY_SCRIPT_TEMPLATE_SOLO_ANCHORS.has(normalizeTemplateLabel(matched.label)) &&
                current?.fields.some((field) => normalizeTemplateLabel(field.label) === normalizeTemplateLabel(matched.label))
            ) {
                flush();
            }
            if (!current) current = { heading: "", fields: [] };
            lastField = { label: matched.label, value: matched.value, bracket: matched.bracket };
            current.fields.push(lastField);
            continue;
        }

        // 空值标签（`- **对白**：`）的续行以 `\n` 开头：保住「值在下一行」的原始排版，
        // 第四套视频运动提示词逐字重建时要按原样输出两行。字段映射侧会 trim，列数据不受影响。
        if (lastField) lastField.value = lastField.value ? `${lastField.value}\n${line}` : `\n${line}`;
    }
    flush();
    return blocks;
}

/**
 * 资产编号前缀：`P-01` / `S-01` / `D-01` / `C_2` 这类（用户模版里的资产 ID）。匹配不到就原样返回。
 */
const STORY_SCRIPT_TEMPLATE_ASSET_CODE = /^[A-Za-z]{1,3}\s*[-_－]?\s*\d{1,4}\s*[:：.、]?\s*/;

/**
 * 把一行「资产调用」拆成「名字 + 描述」：
 *   `P-01 苏晚（同镜头 001 造型；中近景）`           → 苏晚 / 同镜头 001 造型；中近景
 *   `D-01 蜜桃乌龙茶（两杯），苏晚持有，杯壁有指痕`   → 蜜桃乌龙茶 / 两杯，苏晚持有，杯壁有指痕
 *   `S-01 奶茶店门外人行道`                         → 奶茶店门外人行道 / （空）
 *
 * 名字列必须干净（不带 `P-01` 编号、不带括号里的注释）——它是拿去和画布素材标题做匹配的键，
 * 留着编号反而匹配不上（用户原话：「不用把资产名锁太死」）。描述列则要保留括号内**和**括号后的全部内容。
 */
function splitTemplateAssetValue(value: string): { name: string; description: string } {
    const raw = String(value || "").trim();
    if (!raw) return { name: "", description: "" };
    const body = raw.replace(STORY_SCRIPT_TEMPLATE_ASSET_CODE, "").trim();
    const open = body.search(/[（(]/);
    if (open < 0) {
        // 没有括号：第一个逗号 / 分号前是名字，剩下是描述（「蜜桃乌龙茶，两杯，苏晚持有」这种写法）。
        const cut = body.search(/[，,；;]/);
        if (cut < 0) return { name: body, description: "" };
        return { name: body.slice(0, cut).trim() || body, description: body.slice(cut + 1).trim() };
    }
    const name = body.slice(0, open).trim().replace(/[，,、；;]$/, "");
    const tail = body.slice(open).trim();
    const close = tail.search(/[）)]/);
    const inner = close < 0 ? tail.replace(/^[（(]/, "") : tail.slice(1, close);
    const after = close < 0 ? "" : tail.slice(close + 1).replace(/^[，,、；;\s]+/, "").trim();
    const description = [inner.trim(), after].filter(Boolean).join("，");
    return { name: name || body, description };
}

/** 模板块 → 分镜行。列映射只落在**当前预设真有这一列**的字段上。 */
function parseStoryScriptTemplateRows(text: string, columns: StoryScriptColumn[]): StoryScriptRow[] {
    const blocks = splitStoryScriptTemplateBlocks(text);
    if (!blocks.length) return [];
    const hasColumn = (key: string) => columns.some((column) => column.key === key);
    const records: Array<Record<string, unknown>> = [];

    for (const block of blocks) {
        const fields = new Map<string, string>();
        for (const field of block.fields) {
            const key = normalizeTemplateLabel(field.label);
            // trim：空值标签的续行值带前导 `\n`（保排版用），进列映射前去掉，别让单元格以空行开头。
            if (!fields.has(key) && field.value.trim()) fields.set(key, field.value.trim());
        }
        const pick = (...labels: string[]) => {
            for (const label of labels) {
                const value = fields.get(normalizeTemplateLabel(label));
                if (value) return value;
            }
            return "";
        };
        // `Seedance 2.0 视频提示词` 这类带前缀的：字段名结尾是「视频提示词」但又不是「视频运动提示词」。
        const videoPromptField = Array.from(fields.entries()).find(([key]) => /视频.*提示词$/.test(key) && !/运动提示词$/.test(key))?.[1] || "";

        const record: Record<string, unknown> = {};
        const headingInfo = parseTemplateHeading(block.heading);
        /**
         * 标题方括号里的摘要（`[全景 / 贴地机位低角度仰拍]`）当作「景别 / 机位」的后备字段。
         * 块里真的写了 `- **景别**：` / `【机位】` 时以块内为准（这里只在没有时补）。
         */
        if (headingInfo.shotSize) {
            const key = normalizeTemplateLabel("景别");
            if (!fields.has(key)) fields.set(key, headingInfo.shotSize);
        }
        if (headingInfo.camera) {
            const key = normalizeTemplateLabel("机位");
            if (!fields.has(key)) fields.set(key, headingInfo.camera);
        }
        const shotNo = trailingNumber(pick("镜头编号", "镜号")) || headingInfo.shotNo;
        if (shotNo) record.shot_no = shotNo;
        // 时长：先按老规则取开头数字（`6秒` / `2-5秒` → 6 / 2），失手再用中文数字兜底
        // （`二十七至三十秒，三秒` → 取最后一个「N秒」= 3，用户 2026-10-23 实样）。
        const durationText = pick("镜头时长", "时长");
        const duration = /^\d+/.exec(durationText)?.[0] ?? trailingChineseDurationSeconds(durationText);
        if (duration) record.duration = Number(duration);

        // 能直接对上列名的字段（先填列，视频运动提示词那边还会再拼一遍，互不影响）。
        const direct: Array<[string[], string]> = [
            [["所属场景", "场景"], "scene"],
            [["出场人物", "人物", "角色"], "character_1"],
            // 第四套方案（影视分镜导演）把景别和机位并成一行 `景别／机位`（`双手与奶茶杯特写，轻俯视`）。
            [["景别", "景别／机位"], "shot"],
            [["画面内容", "画面描述"], "visual_description"],
            [["人物动作与表演", "人物动作", "主体动作", "主体与动作"], "character_action"],
            [["运镜方式", "镜头运动", "运镜", "机位"], "camera_movement"],
            // 第四套方案：`人物站位与构图` / `光影与色调` 是独立字段，分别落站位与光影两列
            // （classic 里这两列在简洁版隐藏，数据仍写进行里，铺链路照常读取）。
            [["人物站位与构图", "人物站位"], "blocking"],
            [["光影与色调", "光影氛围"], "lighting_mood"],
            [["转场方式", "转场", "转场建议"], "transition"],
            // 第四套方案把声音单独成段（`**声音：**…`）—— classic 的音效列接它，
            // 后面 `台词与声音` 那段逻辑若命中会覆盖（老模版行为不变）。
            [["声音", "音效"], "sound"],
        ];
        for (const [labels, key] of direct) {
            if (!hasColumn(key)) continue;
            const value = pick(...labels);
            if (value) record[key] = value;
        }
        /**
         * classic 预设**没有**「镜头运动」列。标题方括号里的机位（`[全景 / 贴地机位低角度仰拍]`）
         * 不能就这么丢掉 —— 并到景别里显示（`全景｜贴地机位低角度仰拍`），否则「完整填入」是一句空话。
         *
         * ⚠️ 只并**标题摘要**里的机位：老模版那种独立 `运镜方式：固定机位…` 是完整句子，
         * 无差别 pick 进来会既挤又串味（第一版就是那么写的，直接把老探针打红了）。
         */
        if (!hasColumn("camera_movement") && hasColumn("shot") && headingInfo.camera) {
            if (record.shot) record.shot = `${record.shot}｜${headingInfo.camera}`;
        }
        const dialogue = pick("台词与声音", "台词", "台词旁白");
        if (dialogue) {
            if (hasColumn("sound")) record.sound = dialogue;
            // 「无台词；鞋底轻擦声…」这类：对白列写「无台词」，声音列留全段。
            if (hasColumn("dialogue")) record.dialogue = /^无台词/.test(dialogue) ? "无台词" : dialogue;
        }

        /**
         * 资产调用行 → 资产列。用户 2026-10-19 明确要求：
         * 「每个镜头使用的资产请识别这个内容下的：`出场人物资产` / `调用场景资产` / `调用道具资产`」。
         * 名字列（角色1 / 场景 / 道具）以模版为准 —— 这是「这一镜用哪张资产图」的唯一依据；
         * 描述列只在模版确实给了括号内容时才有值，覆盖层那边还会再判一次「模型没写才补」。
         */
        const assetFields: Array<[string[], string, string]> = [
            [["出场人物资产", "出场人物资产1", "人物资产", "角色资产", "出场角色资产"], "character_1", "character_description_1"],
            [["出场人物资产2", "出场人物2资产", "第二人物资产"], "character_2", "character_description_2"],
            [["调用场景资产", "场景资产", "使用场景资产", "调用场景"], "scene", "scene_description"],
            [["调用道具资产", "道具资产", "使用道具资产", "调用道具"], "prop", "prop_description"],
        ];
        for (const [labels, nameKey, descriptionKey] of assetFields) {
            if (!hasColumn(nameKey)) continue;
            const split = splitTemplateAssetValue(pick(...labels));
            if (!split.name) continue;
            record[nameKey] = split.name;
            if (split.description && hasColumn(descriptionKey)) record[descriptionKey] = split.description;
        }

        // 分镜提示词 = 首帧图片提示词（storyboard 没有这一列时退到画面描述 —— 那边生图就看画面描述）。
        // `静帧提示词` / `画面提示词` 是第三套方案（火X20）的叫法，`主体与动作提示词` 是第四套
        // （影视分镜导演）的叫法，同一个位置。
        const firstFrame = pick("首帧图片提示词", "图片提示词", "首帧提示词", "静帧提示词", "画面提示词", "首帧图提示词", "分镜图提示词", "分镜提示词", "主体与动作提示词");
        if (firstFrame) {
            if (hasColumn("shot_prompt")) record.shot_prompt = firstFrame;
            else if (hasColumn("visual_description")) record.visual_description = firstFrame;
        }

        // `独立风格提示词` 是第四套方案（影视分镜导演）对风格段的叫法，与 `风格提示词` 同义。
        const style = pick("独立风格提示词", "风格提示词", "视觉风格", "画面风格", "影像风格", "风格");
        if (style && hasColumn("style_prompt")) record.style_prompt = style;

        if (hasColumn("video_motion_prompt")) {
            /**
             * 第四套（影视分镜导演）视频块：特征字段命中 → **逐字重建**——
             * 按块内原始顺序连 `- **标签**：` 一起复制、一行一条、续行（`**对白**：` 下面的台词行）原样保留。
             * 用户 2026-10-23 明确要求这种形态；`时长` / `对白` 不在 MOTION_LABELS 里，按标签拼会漏。
             */
            const isDirectorVideo = block.fields.some((field) => STORY_SCRIPT_DIRECTOR_VIDEO_MARKS.has(normalizeTemplateLabel(field.label)));
            const directorMotion = isDirectorVideo ? buildDirectorVideoMotion(block) : "";
            const motionLines = STORY_SCRIPT_TEMPLATE_MOTION_LABELS.map((label) => {
                const value = pick(label);
                return value ? `${label}：${value}` : "";
            }).filter(Boolean);
            /**
             * 第三套方案（火X20）是**显式分段**的：`【视频提示词】` 那一段就是视频提示词全文，
             * 不能被上面按标签拼出来的「景别：…」顶掉（景别来自标题摘要，只是个摘要）。
             * 老模版（加粗标签）没有这种分段，仍按标签拼 —— 老行为一个字不改。
             */
            const bracketVideoPrompt =
                block.fields.find(
                    (field) =>
                        field.bracket &&
                        /视频.*提示词$/.test(normalizeTemplateLabel(field.label)) &&
                        !/运动提示词$/.test(normalizeTemplateLabel(field.label)) &&
                        field.value.trim(),
                )?.value || "";
            /**
             * 第五套方案（muse-长视频）：模版里**显式写了** `- **视频运动提示词**：` 时，那一段就是这一列的全集
             * （`### 视频一（10秒）` + 参考生视频 / 共享环境与光线 / 时间轴 / Negative prompt），
             * 必须优先于按标签拼出来的「景别：中近景」这类摘要 —— 否则长文整段被一行摘要顶掉，
             * 用户看到的永远是「视频运动提示词没识别出来」。
             * 老模版（只有 景别 / 运镜 / 时长 这几行、没有这一列）完全不受影响：`explicitMotion` 为空，仍走拼装。
             */
            const explicitMotion = pick("视频运动提示词").trim();
            const motion = bracketVideoPrompt || directorMotion || explicitMotion || (motionLines.length ? motionLines.join("\n") : videoPromptField);
            if (motion) record.video_motion_prompt = motion;
        }

        if (!Object.keys(record).length) continue;
        // 标记这块是不是「视频块」（含 时长 / 运镜 / 转场 / 声音 这类视频段字段）。
        // 模型有时把视频段字段写进图像块（或反过来），合并同镜号两块时靠它裁决冲突归谁。
        record.__videoBlock = [
            "时长", "镜头时长", "运镜", "运镜方式", "转场建议", "转场方式", "景别／机位", "人物站位与构图", "光影与色调", "表演要求", "声音",
        ].some((label) => fields.has(normalizeTemplateLabel(label)));
        records.push(record);
    }
    return mergeStoryScriptTemplateRecords(records, columns);
}

/** 合并同镜号两块时，这些列以「视频块」的值为准；其余列（分镜 / 风格提示词等）以「图像块」为准。 */
const STORY_SCRIPT_VIDEO_SIDE_KEYS = new Set([
    "video_motion_prompt", "camera_movement", "blocking", "lighting_mood", "transition", "sound", "shot", "character_action", "duration",
]);

/**
 * 第四套方案（影视分镜导演）的一镜有**两个块**：
 *
 * ```
 * ### 镜头01提示词        ← 图像块：主体与动作提示词 / 独立风格提示词
 * ### 镜头01｜决定        ← 视频块：时长 / 景别／机位 / 运镜 / 声音 …
 * ```
 *
 * 不合并的后果（变体探针抓到的实况）：同一镜号出**两行** —— 图像行有分镜提示词但视频运动提示词是空的，
 * 视频行反过来；覆盖层 `applyStoryScriptTemplateOverlay` 又只取每镜第一行 → 模型行的
 * **视频运动提示词永远拿不到模版内容**，用户看到的就是「视频运动提示词没识别出来」。
 *
 * 合并规则：按 `shot_no` 分组（镜号 0 = 没标题没镜号的块，**永不合并**，保住「无标题连续两镜」的分块）。
 * 键冲突时按 `__videoBlock` 裁决（模型有时把视频段字段写进图像块：`主体与动作` 撞上图像块时，
 * 视频运动提示词必须用**视频块**那份，否则格子里的就是画面描述 —— 用户 2026-10-23 实样）；
 * 两块同侧时先到先得。
 */
function mergeStoryScriptTemplateRecords(records: Array<Record<string, unknown>>, columns: StoryScriptColumn[]): StoryScriptRow[] {
    const merged: Array<Record<string, unknown>> = [];
    const indexByShot = new Map<number, number>();
    for (const record of records) {
        const shot = Number(record.shot_no) || 0;
        const at = shot > 0 ? indexByShot.get(shot) : undefined;
        if (at === undefined) {
            if (shot > 0) indexByShot.set(shot, merged.length);
            merged.push(record);
            continue;
        }
        const target = merged[at];
        const incomingVideo = Boolean(record.__videoBlock);
        const targetVideo = Boolean(target.__videoBlock);
        for (const [key, value] of Object.entries(record)) {
            if (key === "shot_no" || key === "__videoBlock") continue;
            if (storyScriptCellText(target[key])) {
                if (STORY_SCRIPT_VIDEO_SIDE_KEYS.has(key) && incomingVideo && !targetVideo) target[key] = value;
                else if (!STORY_SCRIPT_VIDEO_SIDE_KEYS.has(key) && !incomingVideo && targetVideo) target[key] = value;
                continue;
            }
            target[key] = value;
        }
    }
    return merged.map((record, index) => normalizeStoryScriptRow(record, index, columns));
}

/**
 * 只有出现「提示词」类字段，才算用户真的贴了一套逐镜提示词模版 —— 也就是「有东西可以逐字复制」。
 *
 * 为什么必须这么卡（2026-11-05 用户实样）：31 镜的分场剧本里，个别镜头写了
 * `景别：中景` + `画面内容：…` 两行，就满足了「锚点 + ≥2 字段」的块判据 → 被当成 19 块模版。
 * 于是任务书写「`rows` 必须正好 19 个元素、镜号依次为 2、3、4、3…」，system 又写
 * 「`shot_prompt` 逐字复制 `首帧图片提示词`」—— 正文根本没有这个字段，与正文 31 镜也冲突，
 * 模型只能返回 `{ rows: [], clarification: "请确认源稿…" }`，用户看到的就是「生成失败」。
 */
function isTemplatePromptLabel(label: string): boolean {
    const normalized = normalizeTemplateLabel(label);
    if (STORY_SCRIPT_TEMPLATE_PROMPT_LABELS.has(normalized)) return true;
    return /(?:图片|静帧|画面|分镜|视频)提示词$/.test(normalized) && !/运动提示词$/.test(normalized);
}

/**
 * 源稿正文里出现的镜号标题个数（`镜头 12` / `镜号12` / `第 3 镜`，含 `###`、加粗、引用前缀）。
 * 用来判断「识别到的模版块」与「正文实际镜数」是否对得上 —— 只做提示，不当硬闸门。
 */
function countStoryScriptSourceShots(raw: string): number {
    const numbers = new Set<number>();
    for (const rawLine of String(raw || "").split(/\r?\n/)) {
        const line = rawLine
            .trim()
            .replace(/^(?:>\s*)+/, "")
            .replace(/^#{1,6}\s*/, "")
            .replace(/^\*{1,2}\s*/, "")
            .trim();
        const matched =
            /^(?:镜头|镜号)\s*([0-9]{1,3}|[一二三四五六七八九十]{1,3})(?!\d)/.exec(line) ?? /^第\s*([0-9]{1,3}|[一二三四五六七八九十]{1,3})\s*镜/.exec(line);
        if (!matched) continue;
        const value = /^\d+$/.test(matched[1]) ? Number(matched[1]) : chineseNumeralToNumber(matched[1]);
        if (value > 0) numbers.add(value);
    }
    return numbers.size;
}

/** 这一块够不够「像模版」：有可逐字复制的提示词字段，或命中 ≥2 个第四套视频块专属字段。 */
function isTemplateLikeBlock(block: StoryScriptTemplateBlock): boolean {
    if (block.fields.some((field) => isTemplatePromptLabel(field.label))) return true;
    const hits = new Set<string>();
    for (const field of block.fields) {
        const label = normalizeTemplateLabel(field.label);
        if (STORY_SCRIPT_TEMPLATE_RICH_LABELS.has(label)) hits.add(label);
    }
    return hits.size >= 2;
}

/**
 * 这段文本是不是「逐镜标签块」模版（任务书靠它决定要不要加「原文搬运」要求）。
 * 只认块级命中，不认零星几行 —— 普通剧本不会出现 `- **首帧图片提示词**：…` 这种写法。
 */
export function hasStoryScriptShotTemplate(text: string): boolean {
    const blocks = splitStoryScriptTemplateBlocks(String(text || ""));
    if (!blocks.length) return false;
    // ⚠️ 不能只看「有没有块」：31 镜的分场剧本里，个别镜头写了 `景别：/画面内容：` 两行就算一块，
    // 于是一份剧本被当成 19 块逐镜模版 → 任务书硬写「必须正好 19 行」+ system 要求
    // 「逐字复制首帧图片提示词」（正文没有这个字段）→ 模型判定自相矛盾，返回 rows: [] 反问。
    return blocks.some(isTemplateLikeBlock);
}

/**
 * 源内容里识别到的逐镜模版块数（0 = 没识别到）。
 * UI 用它显示「已识别 N 块」——用户最需要知道的就是「到底认没认出来」，
 * 以前这一步全靠猜（「是没识别到，还是模型没生成？」）。
 */
export function countStoryScriptTemplateShots(text: string): number {
    /**
     * ⚠️ 只数「像模版」的块（与 `hasStoryScriptShotTemplate` 同一判据）。
     * 以前直接 `blocks.length`：31 镜的分场剧本里有 19 镜写了 `景别：/画面内容：`，
     * UI 就显示「已识别 19 块」并发 `templateShotCountMismatch` 警告 —— 用户看到的
     * 是「模版明明识别到了，生成却报错」，比不显示更误导。
     */
    const blocks = splitStoryScriptTemplateBlocks(String(text || "")).filter(isTemplateLikeBlock);
    if (!blocks.length) return 0;
    /**
     * ⚠️ 数的是**镜**，不是块。第四套一镜有两个块（`### 镜头01提示词` 图像块 + `### 镜头01｜标题` 视频块），
     * 以前直接用 `blocks.length` → 12 镜的文档报「识别到 24 镜」。
     * 用户看到的「是没识别到吗？」里那个数字就对不上，反倒让人以为解析坏了。
     * 全部块都带镜号时按镜号去重；有块没镜号（老模版）才退回按块数算。
     */
    const shotNumbers = blocks.map((block) => {
        const shotField = block.fields.find((field) => /^(镜头编号|镜号)$/.test(normalizeTemplateLabel(field.label)));
        return trailingNumber(shotField?.value || block.heading || "");
    });
    return shotNumbers.every((no) => no > 0) ? new Set(shotNumbers).size : blocks.length;
}

/**
 * 模版里**以模版为准**的列（模型写了也覆盖）：
 *  - 三列提示词（照抄）；
 *  - 资产**名字**列（角色1 / 角色2 / 场景 / 道具）—— 模版的 `出场人物资产` / `调用场景资产` /
 *    `调用道具资产` 就是「这一镜用哪张资产」的唯一依据，模型改写名字会导致铺链路连错图。
 * 资产**描述**列刻意不在里面（模版给的括号注释通常比「资产部分自定义要求」生成的短），只在模型没写时才补。
 */
const STORY_SCRIPT_TEMPLATE_FORCE_KEYS = new Set(["shot_prompt", "video_motion_prompt", "style_prompt", "character_1", "character_2", "scene", "prop"]);

/**
 * 把源模版的提示词 / 资产 / 时长**确定性地**盖到模型产出的行上。
 *
 * 为什么要这一步（任务书里已经要求「照搬」了）：模型对「照搬」的执行率不是 100%，而用户要的是
 * 「我贴什么就填什么」。这里兜底：
 *  - `shot_prompt` / `video_motion_prompt` / `style_prompt`：模版有值就**以模版为准**（覆盖模型）；
 *  - 资产名字列（角色1 / 角色2 / 场景 / 道具）：同上，以模版为准（用户 03/04 的明确要求）；
 *  - `duration`：模版写了 `镜头时长` 就以模版为准（用户原话：「镜头的时长请识别这个内容下的，即为 3 秒」）；
 *  - 其余列（景别 / 画面描述 / 角色动作 / 运镜 / 音效 / 资产描述列…）：**只补空**，模型写了的不覆盖；
 *  - `shot_no` 刻意不覆盖：图位表（`scriptRowAssets`）以镜号为键，事后改号会让已有图位错位。
 * 没识别到模版 → 原样返回（同一个数组引用），老流程零变化。
 */
export function applyStoryScriptTemplateOverlay(
    rows: StoryScriptRow[],
    sourceText: string,
    preset?: StoryScriptPresetId | string | null,
): StoryScriptRow[] {
    if (!rows?.length) return rows;
    const columns = getStoryScriptColumns(preset);
    const templateRows = parseStoryScriptTemplateRows(String(sourceText || ""), columns);
    if (!templateRows.length) return rows;
    const byShot = new Map<number, StoryScriptRow>();
    for (const row of templateRows) {
        const shot = Number(row.shot_no) || 0;
        if (shot && !byShot.has(shot)) byShot.set(shot, row);
    }
    /**
     * 镜号一个都对不上（模型自己从 1 重新编号，最常见）→ **按顺序对齐**。
     * 只看「行数是否相等」是不够的：模版 12 块、模型只吐了 8 行时也该把前 8 块对上去，
     * 以前这种情形整层静默不做，用户看到的就是「三列还是空的」。
     */
    const anyShotMatch = rows.some((row, index) => byShot.has(Number(row.shot_no) || index + 1));
    return rows.map((row, index) => {
        const shot = Number(row.shot_no) || index + 1;
        const patch = anyShotMatch ? byShot.get(shot) : templateRows[index];
        if (!patch) return row;
        return overlayStoryScriptRow(row, patch, columns);
    });
}

/** 把模版里某一镜的值盖到一行上（整表 / 单镜两条路径共用同一套覆盖口径）。 */
function overlayStoryScriptRow(row: StoryScriptRow, patch: StoryScriptRow, columns: StoryScriptColumn[]): StoryScriptRow {
    const next: StoryScriptRow = { ...row };
    const templateDuration = Number(patch.duration);
    if (Number.isFinite(templateDuration) && templateDuration > 0) next.duration = templateDuration;
    for (const column of columns) {
        const key = column.key;
        if (column.numeric || key === "shot_no") continue;
        const value = storyScriptCellText(patch[key]);
        if (!value) continue;
        if (STORY_SCRIPT_TEMPLATE_FORCE_KEYS.has(key) || !storyScriptCellText(next[key])) next[key] = value;
    }
    return next;
}

/**
 * 单镜重生成（「重生成这一镜」/ 批量重生成 / 加剧情重写）专用的模版覆盖：
 * **只按镜号精确匹配**，模版里没有这一镜就原样返回。
 *
 * ⚠️ 为什么不复用 `applyStoryScriptTemplateOverlay`：那套在「镜号一个都对不上」时会按**索引**回退，
 * 对单行来说等于「拿第 1 镜的模版盖第 5 镜」—— 串镜比不覆盖糟得多。
 *
 * 为什么必须有这一步（2026-10-24 用户反馈）：整表生成有覆盖层，但单镜重生成没有 → 用户点一次
 * 「重生成这一镜」，视频运动提示词就退回模型自己写的图像段（`主体与动作提示词：[时长：4s] …`），
 * 表现出来就是「第 4 套方案的视频运动提示词还是那样」。
 */
export function applyStoryScriptTemplateOverlayToShot(
    row: StoryScriptRow,
    sourceText: string,
    preset?: StoryScriptPresetId | string | null,
): StoryScriptRow {
    if (!row) return row;
    const shot = Number(row.shot_no) || 0;
    if (!shot) return row;
    const columns = getStoryScriptColumns(preset);
    const patch = parseStoryScriptTemplateRows(String(sourceText || ""), columns).find((templateRow) => Number(templateRow.shot_no) === shot);
    if (!patch) return row;
    return overlayStoryScriptRow(row, patch, columns);
}

// ---------------------------------------------------------------------------
// 第四套方案（影视分镜导演）· `video_motion_prompt` 的**格式护栏**
// ---------------------------------------------------------------------------

/**
 * 第四套视频块的八个字段，顺序就是用户模版原文的顺序。
 * 逐字复制（模版在场）与确定性组装（模版不在场）都照这个顺序。
 */
export const STORY_SCRIPT_DIRECTOR_VIDEO_LABELS = ["时长", "景别／机位", "运镜", "人物站位与构图", "主体与动作", "光影与色调", "转场建议", "对白"] as const;

/**
 * 第四套：`对白`（含声音）与后面那块声明 / 下一镜之间的**分隔线**（2026-10-27 用户要求）。
 *
 * 用户原话：「相关对话和声音输出完，需要再另起一行增加 `---` 用来隔开与其他环节内容」，
 * 并选定位置 = **对白之后、声明块（`【禁止项】` / `【强制声明】`）之前**。
 * 所以整块长这样（`---` 单独一行，前后各空一行）：
 * ```
 * - **对白：**
 * 苏晚：“……算了。总得问一句。”
 *
 * ---
 *
 * 【禁止项】
 * 文字/UI/水印/Logo/角标/可读文字/真实UI
 * 【强制声明】
 * 无背景音乐,仅保留环境音与人声和音效;…
 * ```
 * 多镜合并时每镜都带一条 → 正好把「第 N 镜」的台词段和下一镜隔开（`collapseDirectorSoundNotes`
 * 只收敛尾巴块，不收敛这条线）。
 *
 * ⚠️ 判据只有一处（`isStoryScriptDirectorSectionSeparator`），对白收集 / H3 转写 / 收敛都走它，
 * 别在各处再抄一份正则 —— `---` 被当成台词补上人名（`苏晚：---`）就是漏了这一步。
 */
export const STORY_SCRIPT_DIRECTOR_SECTION_SEPARATOR = "---";

/** 这一行是不是那条分隔线（`---` / `***` / `- - -` 这类 Markdown 水平线都认）。 */
export function isStoryScriptDirectorSectionSeparator(line: unknown): boolean {
    return /^\s*(?:-\s*){3,}$|^\s*_{-3,}\s*$|^\s*\*{3,}\s*$/.test(String(line ?? "").trim());
}

/**
 * 第四套视频块里**认得的标签**（只有它们会被改写成「冒号进加粗」的形式）。
 * ⚠️ 不认得的 `**加粗：**` 一律原样留着 —— 正文里的强调句不能被当成字段切碎。
 */
const STORY_SCRIPT_DIRECTOR_LABEL_ALIASES = new Set<string>([
    ...STORY_SCRIPT_DIRECTOR_VIDEO_LABELS,
    "声音",
    // 半角斜杠的写法（用户 2026-10-27 的示例就是这么打的）与全角视为同一个标签。
    "景别/机位",
    // 铺链路后追加 / 模版里抄进来的风格行，也统一成 `- **视觉风格：**`。
    "视觉风格",
    "风格提示词",
    "独立风格提示词",
    "画面风格",
    "影像风格",
    "风格",
]);

/**
 * 把导演块每一行的标签改写成 **`- **标签：**值`**（冒号在加粗**里面**，用户 2026-10-27 要求）。
 *
 * 用户原话：「输出的视频运动提示词中，每一行的类型词均使用 `- **景别：**` 进行隔开」，
 * 所以 `- **景别／机位**：中景，平视。` → `- **景别／机位：**中景，平视。`
 * （老节点、模版逐字复制过来的块也一起收敛，整个功能只有这一种形态）。
 *
 * ⚠️ 只认 `STORY_SCRIPT_DIRECTOR_LABEL_ALIASES` 里的标签；只挪冒号位置，值一个字不动。
 * ⚠️ 幂等：已经是 `- **标签：**` 的行原样返回（第二遍归一化不会多出冒号）。
 * ⚠️ 裸写的 `视觉风格：…`（铺链路老写法）也会收成 `- **视觉风格：**…`。
 */
export function reformatStoryScriptDirectorLabels(text: string): string {
    const value = String(text || "");
    if (!value) return value;
    return value
        .split("\n")
        .map((line) => {
            // ① 冒号在加粗外面（老写法 / 用户原模版）；② 冒号在加粗里面（新写法）。
            const match = line.match(/^(\s*-\s*)\*\*\s*([^*\n]{1,24}?)\s*[：:]?\s*\*\*\s*[：:]?\s*([\s\S]*)$/);
            if (match) {
                const label = match[2].trim();
                if (!STORY_SCRIPT_DIRECTOR_LABEL_ALIASES.has(label)) return line;
                const rest = match[3].replace(/^\s+/, "");
                return `${match[1]}**${label}：**${rest}`;
            }
            // 裸字段：`视觉风格：七十五毫米…` → `- **视觉风格：**七十五毫米…`（用户 2026-10-27）。
            const bare = line.match(/^\s*(视觉风格|风格提示词|独立风格提示词|画面风格|影像风格|风格)\s*[：:]\s*([\s\S]*)$/);
            if (!bare) return line;
            return `- **${bare[1]}：**${bare[2].replace(/^\s+/, "")}`;
        })
        .join("\n");
}

/**
 * 第四套：`video_motion_prompt` 末尾**默认追加**的一块固定尾巴。
 *
 * 2026-10-26 用户改口径（原话「第4套执行方案在出 视频运动提示词 时，最后的添加内容修改为如下」）：
 * ```
 * 【禁止项】
 * 文字/UI/水印/Logo/角标/可读文字/真实UI
 * 【强制声明】
 * 无背景音乐,仅保留环境音与人声和音效;画面禁字幕/文字/水印/Logo;禁止可读文字(指画面字幕文字,不含人声台词)
 * ```
 * ⚠️ **逐字照抄，连半角标点都不要「美化」**（用户原文就是半角 `,` `;` `(）`）—— 这块是给视频模型的
 * 负向约束，格式由用户指定，不是我们发挥的地方。改它之前先问。
 *
 * 为什么是后置追加而不是让模型自己写：用户要的是「每一镜的输出里都有这一块」，
 * 这种「每条都必须带」的东西靠提示词会漏，靠 `normalizeStoryScriptDirectorRows` 才能 100% 保证。
 * 提示词里也照样写一遍（模型自己写了就按下面的判据去重，不会出现两份）。
 */
export const STORY_SCRIPT_DIRECTOR_SOUND_NOTE_LINES = [
    "【禁止项】",
    "文字/UI/水印/Logo/角标/可读文字/真实UI",
    "【强制声明】",
    "无背景音乐,仅保留环境音与人声和音效;画面禁字幕/文字/水印/Logo;禁止可读文字(指画面字幕文字,不含人声台词)",
] as const;

/** 整块（四行，行间无空行）。判重 / 收敛 / 生成提示词都用这个字符串。 */
export const STORY_SCRIPT_DIRECTOR_SOUND_NOTE = STORY_SCRIPT_DIRECTOR_SOUND_NOTE_LINES.join("\n");

/**
 * **旧版**那一句的指纹（≤2026-10-25）：`不要出现字幕和文字，不要音乐，只要对白和环境音效。`
 *
 * 节点里已存的旧文案必须照样认出来，否则合并时会叠成两段、干净模式也剥不掉。
 * ⚠️ 别整句比对：旧版还分「只要台词」/「只要对白」两代，只有「不要出现字幕」是共有的。
 */
export const STORY_SCRIPT_DIRECTOR_SOUND_NOTE_MARK = "不要出现字幕";

/**
 * 尾巴块的**行首指纹**（新旧两代共用）。命中任意一条即视为「这行属于我们追加的尾巴」。
 *
 * 新版是四行、不再以「不要出现字幕」开头，所以从「整句前缀」升级成「一组行首指纹」；
 * 旧版那句是单行，仍然以 `不要出现字幕` 开头 → 老节点照样认。
 */
const STORY_SCRIPT_DIRECTOR_SOUND_NOTE_PREFIXES = [
    STORY_SCRIPT_DIRECTOR_SOUND_NOTE_MARK,
    "【禁止项】",
    "【强制声明】",
    "文字/UI/水印/Logo",
    "无背景音乐",
];

/** 这一行是不是那句声音约定 / 尾巴块的一部分（去前导 `- ` / `* ` / 空白后按行首指纹判）。 */
export function isStoryScriptDirectorSoundNoteLine(line: unknown): boolean {
    const value = String(line ?? "")
        .trim()
        .replace(/^[-*·•\s]+/, "");
    if (!value) return false;
    return STORY_SCRIPT_DIRECTOR_SOUND_NOTE_PREFIXES.some((prefix) => value.startsWith(prefix));
}

/**
 * 第四套 `video_motion_prompt` 的**唯一合法格式**说明（用户 2026-10-24 给的实样）。
 *
 * 为什么要单独一段（这是用户连着四次说「还是不对」的根因）：
 * 第四套的 system 提示词是用户词库里的「影视分镜导演」，它只交代「每镜写一块、图像段用
 * `**主体与动作提示词：**`」，**完全没说 `video_motion_prompt` 这一列该放什么**；而任务书里还带着
 * 第一套的 `- \`video_motion_prompt\` 里的 \`[时长：Xs]\` 写 N 秒`。两头一夹，模型就把
 * 「`[时长：4s]` + 图像段正文」塞进视频运动提示词 —— 既不是括号链、也不是八段标签块，
 * 用户看到的就是「感觉像拼出来的」。
 *
 * ⚠️ 这段必须**同时**进 system（作废上文写法）与任务书末尾（最后说话），只放一处压不住；
 * ⚠️ 只在方案 = `director` 时拼进去 —— 第一/二/三套的 `[时长：Xs]` 链式格式一个字节都不能变。
 */
export const STORY_SCRIPT_DIRECTOR_VIDEO_FORMAT = [
    "## `video_motion_prompt` 的唯一合法格式（第四套 · 影视分镜导演）",
    "⚠️ 本节只规定这一列的值：整表仍按任务书输出，**优先给 JSON 契约（`rows` 数组）**；不要用 Markdown 管道表格 —— 它的单元格装不下换行，会把八行标签块压成一行。这一列的换行必须原样保留（JSON 字符串里写 `\\n`）。",
    "`video_motion_prompt` **不是**图像提示词，**不是** `[a] + [b]` 括号链。它必须是一块逐行标签文本：",
    "一行一个字段，标签写成 `- **标签：**`——**冒号放在两个星号里面**（`- **景别／机位：**中景，平视。`），值紧跟在第二个 `**` 后面、不留空格；顺序固定为下面八行（示例只用来说明格式）：",
    "- **时长：**6秒，00:59—01:05。",
    "- **景别／机位：**中景，平视。",
    "- **运镜：**固定镜头。",
    "- **人物站位与构图：**苏晚位于右侧三分线，两杯茶在胸腹之间；左侧留出后续移动空间。",
    "- **主体与动作：**苏晚收紧握杯的手，低声说完一句。",
    "- **光影与色调：**门檐下柔光不变，杯壁凝结水珠清楚。",
    "- **转场建议：**在“问一句”结束后切行走全景。",
    "- **对白：**",
    "苏晚：“……算了。总得问一句。”",
    "",
    "---",
    "",
    "硬约束：",
    "- 禁止出现 `[时长：4s]` 这类方括号写法；时长只写在 `- **时长：**` 这一行（秒数 + 起止时间码）。",
    "- **每一行的类型词都必须写成 `- **标签：**`，冒号在两个星号里面**（`- **景别／机位：**中景，平视。`）。写成 `- **景别／机位**：中景，平视。`（冒号在星号外面）不合规。",
    "- 禁止把 `主体与动作提示词` / `独立风格提示词` / `首帧图片提示词` 的**图像段**内容写进 `video_motion_prompt`（图像段归 `shot_prompt`）。",
    "- `- **主体与动作：**` 只写「人名 + 具体动作」，**一个外貌词都不许带**：年龄、面孔、五官、发型、发色、肤色、身材、上衣、裤子、鞋子、配饰全部不写。人名用 `角色1` / `角色2` 列里的名字原样写（`苏晚`），不要写成 `27岁的中国女生苏晚，亚洲面孔、五官…穿米白针织衫` —— 外貌与服装属于 `角色描述1/2` 列和 `shot_prompt` 的图像段，写进视频运动提示词会让视频模型按文字重新捏一个人。",
    "- `- **对白：**` 单独占一行，台词写在**下一行**，并且**台词本体必须用中文双引号 `“` 开头、`”` 结尾**（`苏晚：“……算了。总得问一句。”`）；这一镜没有对白就写 `- **对白：**无`。没包引号的台词（`苏晚：算了，总得问一句。`）不合规。",
    "- **台词必须标注说话人**：每一行台词都以 `角色名：` 开头，名字用 `角色1` / `角色2` 列里的原名（`苏晚：“……”`）。一镜里有两个人说话就一行一个说话人（`苏晚：“……”` 换行 `陈默：“……”`），**禁止**写成没有主语的裸台词（`“……”`）—— 视频模型要据此判断谁在第几秒开口，缺主语时双人对白会串音或干脆不出声。",
    "- 八行都要有，不许合并成一段，也不许省成一句概括。",
    "- **对白（和声音）写完之后另起一行写一条 `---`**（单独一行，前后各空一行），用来把这一镜的台词段和后面的内容隔开；`---` 之后**另起一段**，把下面这一整块（四行）**原样照抄**：不加任何标签、不加代码框、不要并进对白、不要改写其中的标点：",
    STORY_SCRIPT_DIRECTOR_SOUND_NOTE,
    // 图像段（`shot_prompt`）同样不许写角色外貌 —— 用户 2026-10-24 晚追加要求。
    // 放在同一个常量里，是因为它跟上面一样「只在第四套生效、且必须 system + 任务书两处都挂」。
    "",
    "## `shot_prompt`（分镜提示词 / 图像段）同样不写角色外貌与服装",
    "人物**只用名字指代**（`苏晚`），不要写：年龄、性别+年龄段、面孔、五官、眼睛眉毛鼻子嘴、发型发色、肤色皮肤质感、身高体型、上衣裤子裙子鞋子、饰品。",
    "角色的长相与服装由**角色资产参考图**负责，写进 `shot_prompt` 只会和参考图打架；这一列只写：景别、机位、构图、人物站位与动作、场景与道具、光线与色调、镜头与画质参数。",
    "硬约束：`shot_prompt` 里出现「27岁的中国男生林舟，亚洲面孔，东亚五官，身高178厘米，精瘦身形…穿洗旧深灰色纯棉翻领夹克」这类描写，等于让图像模型忽略参考图重新捏人。",
].join("\n");

/** system 侧的挂载形态：先声明「本节压过上文」，再给格式。 */
const STORY_SCRIPT_DIRECTOR_VIDEO_SYSTEM_OVERRIDE = [
    "本节优先级高于上文所有关于 `video_motion_prompt` 的写法说明（含 6 段链式、`[a] + [b]` 括号连接、`[时长：Xs]`、以及任何「一行一个 `label: value` / 字段清单归视频列」的 routing），也高于上文任何要求你在 `shot_prompt` / 主体与动作提示词里描写角色长相与服装的说法。",
    STORY_SCRIPT_DIRECTOR_VIDEO_FORMAT,
].join("\n");

/**
 * 第五套（muse 长视频）`video_motion_prompt` 的**唯一合法格式**（用户 2026-11-05 给的实样）。
 *
 * 为什么必须单独压一段：这一套要的是「一整段可直接喂长视频模型的中文脚本」——
 * `### 视频一（10秒）` + 参考生视频 / 共享环境与光线 / 时间轴 / Negative prompt。
 * （2026-11-06 用户改口径：这一套是**参考生视频**、已经给了设定图 → 首句由「文生视频」改成
 * 「参考生视频」，并整段删掉 `角色设定：`；见 `normalizeMuseReferenceScript`。）
 * 但任务书里还带着第一套的「`video_motion_prompt` 按 6 段写 / `[时长：Xs]` 不超过 N 秒」，
 * 用户词库那条也只说「每镜怎么写」，两头一夹，模型就退回成
 * `景别：… / 摄影机参数：… / 构图方式：… / 画面内容：… / 人物动作与表演：… / 运镜方式：… / 台词与声音：… / 负面：…`
 * 这一套八行标签块（用户看到的正是这个，且 `[时长：5s]` 还是老默认值）。
 *
 * ⚠️ 与第四套一样，必须**同时**进 system（作废上文写法）与任务书末尾（最后说话）；
 * ⚠️ 只在方案 = `muse` 时拼进去 —— 其它几套一个字节都不能变。
 */
export const STORY_SCRIPT_MUSE_VIDEO_FORMAT = [
    "## `video_motion_prompt` 的唯一合法格式（第五套 · muse 长视频 · 参考生视频）",
    "⚠️ 本节只规定 `video_motion_prompt` **这一列的值**：整表仍按任务书输出，**优先给 JSON 契约（`rows` 数组）**；不要用 Markdown 管道表格 —— 它的单元格装不下换行，会把整段脚本压成一行流水句。这一列的换行必须原样保留（JSON 字符串里写 `\\n`），**禁止**写成 `### 视频一（10秒） 参考生视频，… 时间轴：…` 这样一行到底。",
    "这一套走的是**参考生视频**（图生视频），**不是文生视频**：人物长相、发型、年龄、服装、妆容都由用户已经提供的**设定图 / 首帧参考图**决定，所以这一列里**不写任何角色设定**。",
    "`video_motion_prompt` 要写成一整段**可以直接喂给长视频模型的中文脚本**：不是标签块，不是 `[a] + [b]` 括号链，不是 `[时长：Xs]`。这一列里每一镜只写下面这一块，行序固定：",
    "",
    "```",
    "### 视频N（X秒）",
    "参考生视频，16:9 横屏，时长 X 秒，人物与场景以已给的设定图 / 首帧参考图为准。{这一镜的场景与整体氛围一句话：地点、时段、画风、表演基调}。",
    "共享环境与光线：{光源位置与方向、明暗关系、室内补光、火光/门光范围、热气与风这类背景动态、要保留的环境音}。",
    "时间轴：",
    "- 0—A 秒：{景别 + 机位 + 光线落点 + 具体动作；有台词就写「谁对谁说：『…』」}",
    "- A—B 秒：{…}",
    "- B—X 秒：{…}",
    "镜头以固定机位为主，动作真实连贯，不快速跳切，不把多个动作压缩成夸张表演；末帧是{末帧落点}。人物身份、服装、道具数量与位置与参考图保持一致。",
    "Negative prompt：{不要出现的东西，逗号分隔}",
    "```",
    "",
    "硬约束：",
    "- 首行必须是 `### 视频N（X秒）`：N 是镜号（视频一 / 视频二 也可以），**X 必须等于这一镜 `duration` 列的秒数**（10 秒的镜就写 `（10秒）`，不许写 5）。",
    "- 第二段**必须以 `参考生视频` 四个字开头**（**不许写「文生视频」**），紧接着画幅、时长，再补一句「人物与场景以已给的设定图 / 首帧参考图为准」，然后才是这一镜的场景与氛围。",
    "- 这四段**必须都有、顺序固定**：`参考生视频…` / `共享环境与光线：` / `时间轴：` / `Negative prompt：`。其余句子可以按这一镜的情况增删，但这四段一个都不能少。",
    "- **禁止**出现 `角色设定：`（也别写 `人物设定：`）这一行，**禁止**在这一列里描写人物长相、发型、年龄、身材、服装、妆容 —— 用户已经给了设定图，重复描写只会和参考图打架。人物只用称谓指代（`母亲` / `儿子` / `苏晚`，或源稿给的 `@role_xxx` 资产 id），写的永远是**动作、表演、站位与状态**。",
    "- `时间轴：` 下面必须是 `- 起—止 秒：内容` 的条目（`- 0—3 秒：…`），条目**首尾相接覆盖 0 到 X 秒**，不许跳空、不许重叠、不许只写一条概括。",
    "- **禁止**出现 `景别：` / `摄影机参数：` / `构图方式：` / `画面内容：` / `人物动作与表演：` / `运镜方式：` / `台词与声音：` / `负面：` 这类标签行 —— 这一列是给长视频模型的自然语言脚本，标签行会被当成素材照念。景别、机位、光线、动作这些信息要**写进 `时间轴` 的对应条目里**，不要单独起标签行。",
    "- **禁止** `[时长：5s]` 这种方括号时长（时长只写在标题和 `参考生视频` 那句里）；**禁止** `（…）+（…）` 括号链；**禁止**把 `shot_prompt`（分镜提示词 / 图像段）整段复制过来。",
    "- 台词写进时间轴对应秒数那一条里，标明谁说的、什么语气；没有台词就写环境音。",
].join("\n");

const STORY_SCRIPT_MUSE_VIDEO_SYSTEM_OVERRIDE = [
    "本节优先级高于上文所有关于 `video_motion_prompt` 的写法说明（含 6 段链式、8 段、`[a] + [b]` 括号连接、`[时长：Xs]`、以及任何「一行一个标签」的字段清单）。",
    STORY_SCRIPT_MUSE_VIDEO_FORMAT,
].join("\n");

/**
 * 第六套（鬼怪 · 光影全流程）的 `video_motion_prompt` 格式 —— 与第五套外形完全不同。
 *
 * 用户给的实样：`————————————` 分隔 + `镜头八｜25.00—30.00秒` + 景别/画面两句 +
 * 再来一条分隔线 + 逐时间段 `25.00—26.20秒：` + `【全片光影与空气】` / `【声音】` /
 * `【结束连续性】` 三块。时间码是**全片累计秒**（两位小数），不是每镜从 0 开始。
 *
 * ⚠️ 同样必须 system 末尾 + 任务书末尾双挂，且这一段只在 `scheme = ghost` 时生效。
 */
export const STORY_SCRIPT_GHOST_VIDEO_FORMAT = [
    "## `video_motion_prompt` 的唯一合法格式（第六套 · 鬼怪光影全流程）",
    "⚠️ 本节只规定 `video_motion_prompt` **这一列的值**：整表仍按任务书输出，**优先给 JSON 契约（`rows` 数组）**；不要用 Markdown 管道表格 —— 它的单元格装不下换行，会把整段脚本压成一行流水句。这一列的换行必须原样保留（JSON 字符串里写 `\\n`），**禁止**写成 `———————————— 镜头八｜25.00—30.00秒 全景…` 这样一行到底。",
    "`video_motion_prompt` 要写成一整段**按全片累计时间轴排好的光影分镜脚本**：不是标签块，不是括号链，不是 `[时长：Xs]`，也不是第五套那种 `### 视频N（X秒）` 脚本。这一列里每一镜只写下面这一块，行序固定：",
    "",
    "```",
    "————————————",
    "镜头N｜起.止—终.止秒",
    "{景别 + 机位，一句}。",
    "{画面里同时能看见什么，一句}。",
    "————————————",
    "起.止—下一段起点秒：",
    "{具体动作 + 表演分寸 + 道具状态；有对白就写「角色：“台词”」并注明语气}",
    "……（按时间顺序逐条，首尾相接覆盖这一镜的全部秒数）",
    "【全片光影与空气】",
    "{光源的世界位置与方向、室内外明暗关系、门光/火光范围、热气与风、人物停顿时背景不冻结}",
    "【声音】",
    "{保留的环境音、对白音量与距离变化、明确禁止的音乐/旁白/叹息/额外台词}",
    "【结束连续性】",
    "{道具、车辆、衣物、食物的最终状态，人数与物体数量，最后一个动作停在什么状态}",
    "```",
    "",
    "硬约束：",
    "- 开头必须是一条 `————————————` 分隔线，紧接着 `镜头N｜起—止秒`（N 可以用中文数字，如「镜头八」；**起止秒是全片累计时间**，两位小数）。分隔线之后先写两句「景别 / 画面同时看见什么」，再写一条同样的分隔线。",
    "- 之后每一条都是 `起.止—终.止秒：` 独占一行，下接正文；条目**首尾相接、覆盖这一镜从起到止的全部秒数**，不许跳空、不许重叠、不许只写一条概括。时间码沿用全片累计秒，不要从 0 重新数。",
    "- 结尾三块**必须都有、顺序固定**：`【全片光影与空气】` / `【声音】` / `【结束连续性】`。编号、方括号、中文书名号都不许换。",
    "- **禁止** `景别：` / `摄影机参数：` / `构图方式：` / `画面内容：` / `人物动作与表演：` / `运镜方式：` / `台词与声音：` / `负面：` 这类标签行，也**禁止**第五套的 `### 视频N（X秒）` / `参考生视频，…` / `角色设定：` / `时间轴：` / `Negative prompt：`。景别、机位、光线、动作都要写进对应时间段条目，不单独起标签行。",
    "- **禁止** `[时长：5s]` 这种方括号时长、`（…）+（…）` 括号链、把 `shot_prompt` 整段复制过来。台词写进对应秒数的条目里，标明说话人与语气；没有台词就写环境音。",
].join("\n");

const STORY_SCRIPT_GHOST_VIDEO_SYSTEM_OVERRIDE = [
    "本节优先级高于上文所有关于 `video_motion_prompt` 的写法说明（含 6 段链式、8 段标签块、`[a] + [b]` 括号连接、`[时长：Xs]`、任何「一行一个标签」的字段清单，以及第五套 muse 的 `### 视频N（X秒）` 脚本格式）。",
    STORY_SCRIPT_GHOST_VIDEO_FORMAT,
].join("\n");

/**
 * 第七套（魔漫 · 15 秒分镜）的 `video_motion_prompt` 格式 —— 用户 2026-11-06 给的实样就是
 * storyboard JSON 里的 `prompt` 字段：`0.00—1.50：【局部特写，微幅下移】…` 换行
 * `1.50—6.00：【双人中景，缓慢后移】…`。时间码从 0.00 起、两位小数、首尾相接覆盖整镜。
 *
 * 与第五 / 第六套的区别：那两套各有自己的段标题（`### 视频N（X秒）` / `———— 镜头N｜起—止秒`），
 * 这一套**没有标题**，只有纯时间码段落 + 方括号里的「景别，运镜」。
 *
 * ⚠️ 同样 system 末尾 + 任务书末尾双挂，且只在 `scheme = moman` 时生效。
 */
export const STORY_SCRIPT_MOMAN_VIDEO_FORMAT = [
    "## `video_motion_prompt` 的唯一合法格式（第七套 · 魔漫 15 秒分镜）",
    "⚠️ 本节只规定 `video_motion_prompt` **这一列的值**：整表仍按任务书输出，**优先给 JSON 契约（`rows` 数组）**；不要用 Markdown 管道表格 —— 它的单元格装不下换行，会把整段脚本压成一行流水句。这一列的换行必须原样保留（JSON 字符串里写 `\\n`）。",
    "`video_motion_prompt` 要写成**按时间码分段的一镜到底脚本**，每一段独占一行，格式固定：",
    "",
    "```",
    "0.00—1.50：【景别，运镜】画面内容：机位与镜头、人物与道具的具体动作、光线落点、前后景层次、声音与对白（要写谁说的、什么语气）。",
    "1.50—4.00：【景别，运镜】…",
    "4.00—6.00：【景别，运镜】…",
    "```",
    "",
    "硬约束：",
    "- 每一行**必须以 `起.止—终.止` 的时间码开头**（两位小数，如 `0.00—1.50`），紧接着冒号 `：` 与方括号 `【景别，运镜】`。方括号里第一项写景别（`局部特写` / `双人中景` / `全景`），第二项写运镜（`微幅下移` / `缓慢后移` / `固定机位`）。",
    "- 时间码**从 `0.00` 起、首尾相接、连续覆盖到这一镜 `duration` 的最后一秒**，不许跳空、不许重叠、不许只写一段概括。",
    "- 🔴 **每一行（尤其是第一行）都必须按本行 `duration` 重新切段**：源内容里的一条镜头常常是「原剧本一镜到底的完整秒数」（`0.00—15.00`，甚至写到 30 / 60 秒）。**禁止**把那条大镜头的脚本整段复制进第一行的视频列 —— 先看本行 `duration` 是几秒，再把这几十秒的内容重新按时间码切开。视频列里出现超出本行时长的止秒（本行 6 秒却写到 `15.00`）一律算不合格。",
    "- 🔴 **禁止原样搬运源剧本的分镜行**：源稿可能是 `00 - 00:19 | 中景至近景 | 手持微晃，正向跟拍 | …` 这种 `mm:ss` + 竖线分隔的写法，还夹着 `<br>`、`**镜头 2**`。那是**源稿**，不是本列要求的值 —— 竖线、`<br>`、`镜头 N` 标记一个都不许出现在 `video_motion_prompt` 里。第一行尤其容易犯：必须把源稿第一个大镜头里属于这几秒的那一段，改写成 `0.00—X.XX：【景别，运镜】画面内容：… 声音：… 对白：…`。",
    "- 段数按内容需要给（通常 2—4 段），但每一段都要能独立指导生成：景别 + 机位 + 动作 + 光线 + 声音，不要只写「继续上一个动作」。",
    "- 台词写进它发生的那一段里，标明说话人与语气（`奶奶：“我不认识你，不能收你的花。” 语气平缓偏冷`）；没有台词就写环境音与音乐进入 / 退出。",
    "- 源稿用 `@role_xxx` / `@scene_xxx` / `@prop_xxx` 这类资产 id 指代角色、场景、道具时，**在视频列里原样保留**，不要换成自然语言描述；源稿没给这类 id 时不要自己造。",
    "- **禁止** `景别：` / `摄影机参数：` / `构图方式：` / `画面内容：` / `人物动作与表演：` / `运镜方式：` / `台词与声音：` / `负面：` 这类标签行；**禁止** `### 视频N（X秒）`、`参考生视频，…`、`角色设定：`、`时间轴：`、`Negative prompt：`（那是第五套）；**禁止** `———————————— 镜头N｜起—止秒`（那是第六套）；**禁止** `[时长：5s]` 方括号时长、`（…）+（…）` 括号链、把 `shot_prompt` 整段复制过来。",
    "- 该镜由多镜合并而来（源稿写 `镜3—镜4` / `merged_from_shots`）时，时间码按**合并后的总时长**从 `0.00` 连续排，不要按原镜号重新从 0 起。",
].join("\n");

const STORY_SCRIPT_MOMAN_VIDEO_SYSTEM_OVERRIDE = [
    "本节优先级高于上文所有关于 `video_motion_prompt` 的写法说明（含 6 段链式、8 段标签块、`[a] + [b]` 括号连接、`[时长：Xs]`、任何「一行一个标签」的字段清单，以及第五套 muse 的 `### 视频N（X秒）` 与第六套的 `———————————— 镜头N｜起—止秒`）。",
    STORY_SCRIPT_MOMAN_VIDEO_FORMAT,
].join("\n");

/**
 * 第八套（麻薯 · 优化镜头 / 音色 / 光影空气版）的 `video_motion_prompt` 格式 ——
 * 用户 2026-11-06 给的实样就是一份**「分镜组」脚本**：
 *
 * ```
 * ### 【分镜组2】（0—15秒）
 * 【人物年龄与真人声音锚定】奶奶｜人物年龄：…｜VoiceID：NAINAI_01｜…
 * 【核心静态画面】奶奶坐在画面左侧…
 * 【全局光影与空气】空间与光源：… / 整体受光：… / 跨镜连续：…
 * 【导演与场次参考】李安《饮食男女》… / 参考方法：… / 本组应用：…
 * 镜头 1:
 * 持续时间: 3秒（本组第0—3秒）
 * 景别与运镜: …
 * 场景与配音:
 * 【场景名称】… 【光影设定】… 【场景状态】… 【画面动作】… 【光影与空气】…
 * 【说话状态】… 【原文台词】… 【配音执行稿】… 【发声节拍】… 【配音指令】…
 * [环境音效(SFX)：…]
 * …（组内继续 镜头 2 / 镜头 3 …，秒数相加等于这一组的 duration）
 * ```
 *
 * 与前几套的区别：**一个表格行 = 一个 15 秒分镜组**，组内 2~5 个镜头分秒切开。
 * 所以这一列天然比别人的长，且**必须保留换行**（压成一行就完全没法用）。
 *
 * ⚠️ 同样 system 末尾 + 任务书末尾双挂，且只在 `scheme = mashu` 时生效。
 */
export const STORY_SCRIPT_MASHU_VIDEO_FORMAT = [
    "## `video_motion_prompt` 的唯一合法格式（第八套 · 麻薯 分镜组）",
    "⚠️ 本节只规定 `video_motion_prompt` **这一列的值**：整表仍按任务书输出，**优先给 JSON 契约（`rows` 数组）**；不要用 Markdown 管道表格 —— 它的单元格装不下换行，会把整段分镜组脚本压成一行流水句。这一列的换行必须原样保留（JSON 字符串里写 `\\n`），**禁止**写成 `### 【分镜组1】（0—15秒） 【人物年龄与真人声音锚定】… 镜头 1: …` 这样一行到底。",
    "这一列每一行写一个**完整的分镜组**（一行 = 一段 15 秒成片，组内再分若干镜头）。行序与块名固定，一个都不能少：",
    "",
    "```",
    "### 【分镜组N】（起—止秒）",
    "【人物年龄与真人声音锚定】",
    "{每个出场人物一行：名字｜人物年龄：…｜声音设定（性别/年龄/音色/语调/语速）：…｜VoiceID：…｜真人发声特征：…｜连续性约束：…}",
    "【核心静态画面】",
    "{一句：谁在画面哪一侧、正在做什么、光落在哪里}",
    "【全局光影与空气】",
    "空间与光源：{光源的画外位置、高度、方向，以及人物遮挡与室内漫反射补光}",
    "整体受光：{迎光面 / 暗部 / 色温与反差}",
    "跨镜连续：{本组各镜必须继承的光位、轴线、人物左右关系}",
    "【导演与场次参考】",
    "{影片名 + 场次}",
    "参考方法：{借鉴什么关系表达 / 为什么不照搬事件}",
    "本组应用：{这一组具体怎么用}",
    "镜头 1:",
    "持续时间: X秒（本组第起—止秒）",
    "景别与运镜: {景别；机位角度；固定或运动；焦点落在哪}",
    "场景与配音:",
    "【场景名称】…",
    "【光影设定】…",
    "【场景状态】{人物位置、道具状态、上一个动作停在哪}",
    "【画面动作】{逐秒拆开：第0—1秒…；第1—2秒…}",
    "【光影与空气】{本镜光位与遮挡变化，不新增光源}",
    "【说话状态】{有没有对白、音量、口型约定}",
    "【原文台词】{照抄原稿台词；没有就写「无。」}",
    "【配音执行稿】{第A—B秒，谁说：“台词”；没有就写「无。」}",
    "【发声节拍】{停连与重音；没有就写「无。」}",
    "【配音指令】{说话人｜性别 / 年龄 / 音色 / 语调 / 语速｜VoiceID｜场景状态｜说话状态｜发声方式}",
    "[环境音效(SFX)：{秒数 + 具体音效；没有就写「无。」}]",
    "镜头 2:",
    "…（同上四行 + 十个【】块 + 一行 SFX，直到把这一组的秒数用完）",
    "```",
    "",
    "硬约束：",
    "- 每组首行必须是 `### 【分镜组N】（起—止秒）`：N 从 1 起连续递增；括号里的秒数**必须等于这一行 `duration` 列的值**（这一套默认每镜 15 秒，就写 `（0—15秒）`）。",
    "- 组级四块**必须都有、顺序固定**：`【人物年龄与真人声音锚定】` / `【核心静态画面】` / `【全局光影与空气】` / `【导演与场次参考】`。`【全局光影与空气】` 下固定三行 `空间与光源：` / `整体受光：` / `跨镜连续：`；`【导演与场次参考】` 下固定两行 `参考方法：` / `本组应用：`。",
    "- 组内每镜固定四行标题：`镜头 N:`（半角冒号）→ `持续时间: X秒（本组第A—B秒）` → `景别与运镜: …` → `场景与配音:`，紧接着十个 `【】` 块，顺序固定：`【场景名称】` / `【光影设定】` / `【场景状态】` / `【画面动作】` / `【光影与空气】` / `【说话状态】` / `【原文台词】` / `【配音执行稿】` / `【发声节拍】` / `【配音指令】`。每镜最后一行是 `[环境音效(SFX)：…]`（半角方括号，没有音效就写 `无。`）。",
    "- 组内所有镜头的**持续时间相加必须正好等于**这一行的 `duration`（15 秒就写 3+5+2+5 这类组合），且括号里的「本组第A—B秒」首尾相接、从 0 起连续覆盖到 `duration`。",
    "- 台词要**同时**出现在 `【原文台词】`、`【配音执行稿】`（带秒数区间）与 `【配音指令】`（带 VoiceID）里；没有台词的镜这三块都写「无。」，并明确「不做说话口型」。",
    "- **禁止** `景别：` / `摄影机参数：` / `构图方式：` / `画面内容：` / `人物动作与表演：` / `运镜方式：` / `台词与声音：` / `负面：` 这类八段标签行；**禁止**第五套的 `### 视频N（X秒）` / `参考生视频，…` / `角色设定：` / `时间轴：` / `Negative prompt：`；**禁止**第六套的 `———————————— 镜头N｜起—止秒`；**禁止**第七套的 `0.00—1.50：【景别，运镜】…` 时间码行；**禁止** `[时长：5s]` 方括号时长、`（…）+（…）` 括号链、把 `shot_prompt` 整段复制过来。",
    "- 源稿用 `@role_xxx` / `@scene_xxx` / `@prop_xxx` 这类资产 id 指代角色、场景、道具时，在 `【场景状态】` / `【画面动作】` 里原样保留，不要换成自然语言。",
].join("\n");

const STORY_SCRIPT_MASHU_VIDEO_SYSTEM_OVERRIDE = [
    "本节优先级高于上文所有关于 `video_motion_prompt` 的写法说明（含 6 段链式、8 段标签块、`[a] + [b]` 括号连接、`[时长：Xs]`、任何「一行一个标签」的字段清单，以及第五套 `### 视频N（X秒）`、第六套 `———————————— 镜头N｜起—止秒`、第七套 `0.00—1.50：【景别，运镜】`）。",
    STORY_SCRIPT_MASHU_VIDEO_FORMAT,
].join("\n");

/**
 * 第九套 · 不执行视频方案：任务书末尾提示 —— **不要**自创第四～八套视频格式；
 * 链接文本会按镜拆进提示词列，并把角色 / 道具 / 站位 / 音效 / 对白等字段抽进对应列。
 * （真正落列在 `applyNovideoVideoPromptOverlay`，这里只压住模型别另起炉灶。）
 */
export const STORY_SCRIPT_NOVIDEO_VIDEO_FORMAT = [
    "## 第九套 · 不执行视频方案（按镜回填提示词与分镜字段）",
    "本方案**不执行**第四～八套的视频格式硬约束：不要写八段标签块、`### 视频N（X秒）`、`———————————— 镜头N｜起—止秒`、`0.00—1.50：【景别，运镜】`、`### 【分镜组N】` 等形态。",
    "系统会在生成后把**链接到本脚本生成器的文本节点正文**按镜拆分：第 N 镜正文 → `shot_prompt` / `video_motion_prompt`；并从该镜抽出角色、道具、场景、人物站位、音效、对白、景别、运镜、光影等写入对应列。你可以在这些列留空或写占位，**不要**另编一套去覆盖它们。",
    "镜号等无法从正文确定的列仍按任务书正常产出。",
].join("\n");

/** 一行是不是「已经是八段标签块」（至少命中四个标签就算 —— 容忍模型少写一两行）。 */
function isDirectorVideoBlockText(text: unknown): boolean {
    const value = String(text || "");
    if (!value) return false;
    let hits = 0;
    for (const label of STORY_SCRIPT_DIRECTOR_VIDEO_LABELS) {
        // 两个世代的标签都认：`- **标签**：值`（老写法 / 用户原模版）与 `- **标签：**值`（2026-10-27 起）。
        if (value.includes(`- **${label}**`) || value.includes(`- **${label}：**`)) hits += 1;
        // `景别/机位`（半角斜杠）也算。
        else if (label === "景别／机位" && (value.includes("- **景别/机位**") || value.includes("- **景别/机位：**"))) hits += 1;
    }
    return hits >= 4;
}

/** 秒 → `MM:SS`（整表时间码按 `duration` 累加，与用户模版的 `00:59—01:05` 同口径）。 */
export function formatStoryScriptTimecode(totalSeconds: number): string {
    const safe = Math.max(0, Math.round(Number(totalSeconds) || 0));
    const pad = (value: number) => String(value).padStart(2, "0");
    return `${pad(Math.floor(safe / 60))}:${pad(safe % 60)}`;
}

/** 清理要落进标签行的值：去首尾空白、抹掉结尾重复的句读（行尾会统一补 `。`）。 */
function cleanDirectorFieldValue(value: unknown): string {
    return storyScriptCellText(value).trim().replace(/[。．.；;，,、\s]+$/, "");
}

/**
 * 「外貌 / 服装」的特征词 —— 出现在 `- **主体与动作**` 分句或 `shot_prompt` 分句里就整句丢掉。
 *
 * 只收**没有歧义**的写法（岁 / 面孔 / 五官 / 眼眉鼻唇 / 发型 / 肤色 / 穿着 / 衣服鞋袜 / 身材 / 配饰…），
 * 故意不收 `表情` `抿唇` `唇` `下颌` `视线` 这类表演词 —— 用户模版里的正样本就是
 * 「表情从抿唇转为放松下颌」，收到了就把正确内容也删了（所以唇只收 `薄唇` / `厚唇` / `唇色`）。
 *
 * ⚠️ `穿` 只收「身穿 / 穿着 / 穿的 / 穿洗」，不收裸 `穿`（`穿过街道` 是动作，不是服装）。
 */
const DIRECTOR_SUBJECT_APPEARANCE_PATTERN = new RegExp(
    [
        String.raw`\d+岁`,
        "面孔|五官|长相|眉眼|眉形|浓眉|细眉|双眼|眼眸|眼睛|眼神光|鼻梁|鼻翼|薄唇|厚唇|唇色",
        "发型|头发|短发|长发|卷发|发丝|发色|肤色|皮肤|素颜|妆容|浓妆|淡妆|油光|泛油",
        "身穿|穿着|穿的|穿洗|上身|下身|外套|夹克|衬衫|T恤|卫衣|毛衣|上衣|连衣裙|裙子|裤子|牛仔裤|运动裤",
        "帆布鞋|运动鞋|球鞋|板鞋|皮鞋|凉鞋|高跟鞋|靴|帽|围巾|眼镜|手表|饰品|耳环|项链|戒指|手链|指甲",
        "体型|身材|身形|身高|肩宽|锁骨|精瘦|微胖|发福",
    ].join("|"),
);

/** 第四套：从 `角色1` / `角色2` 列取「人名」（名字列每镜必填，取第一个分隔符之前那段）。 */
function resolveDirectorSubjectNames(row: StoryScriptRow): string[] {
    const names: string[] = [];
    for (const key of ["character_1", "character_2"]) {
        const raw = storyScriptCellText(row[key]).trim();
        if (!raw) continue;
        const head = raw.split(/[（(，,、/／|｜]/)[0].trim();
        if (!head || head.length > 12) continue;
        if (DIRECTOR_SUBJECT_APPEARANCE_PATTERN.test(head)) continue;
        if (names.includes(head)) continue;
        names.push(head);
    }
    return names;
}

/**
 * 第四套：`- **主体与动作**` 的**唯一口径** —— 「人名 + 具体动作」，不写外貌 / 服装。
 *
 * 用户 2026-10-24 的原话：「这一行不要将角色的描述放进来，只给具体的人名就行了」。
 * 模型写出来的 `character_action` 常常是「27岁的中国男生林舟，亚洲面孔、东亚五官，精瘦，
 * 黑色凌乱短发…穿洗旧深灰夹克…他身体保持不动，以偏慢…说完」—— 前一半是**角色卡内容**，
 * 视频模型照着这段会重新捏一个人，所以按分句把外貌句整句丢掉，再把丢掉的人名补回来。
 *
 * 幂等：清干净之后再跑一遍，分句里没有外貌词、名字已在正文里，输出逐字相同。
 */
function cleanDirectorSubjectValue(value: unknown, names: readonly string[]): string {
    const raw = cleanDirectorFieldValue(value);
    if (!raw) return "";
    const clauses = raw
        .split(/[，,；;。]+/)
        .map((clause) => clause.trim())
        .filter(Boolean);
    let text = clauses.filter((clause) => !DIRECTOR_SUBJECT_APPEARANCE_PATTERN.test(clause)).join("，");
    text = text.replace(/^[、，,\s]+/, "").trim();
    if (!text) return names.join("、");
    // 人名被当成外貌句一起删掉了（「27岁的中国男生林舟」）→ 补回名字，别让这一行没有主体。
    const missing = names.filter((name) => !text.includes(name));
    if (missing.length === 1 && /^(他|她)(?!们)/.test(text)) {
        // 「他身体保持不动」+ 只有一个缺的名字 → 代词换成人名，读起来最自然。
        text = text.replace(/^(他|她)(?!们)/, missing[0]);
    } else if (missing.length) {
        text = `${missing.join("、")}，${text}`;
    }
    return text;
}

/**
 * 第四套：`shot_prompt`（分镜提示词 / 图像段）里也**不写角色外貌与服装**。
 *
 * 用户 2026-10-24 晚的要求：`shot_prompt` 和 `- **主体与动作**` 一样，只留人名，不写
 * 「27岁的中国男生林舟，亚洲面孔，东亚五官，身高178厘米，精瘦身形…穿洗旧深灰色纯棉翻领夹克…」
 * —— 角色的长相与服装由角色资产参考图决定，写进提示词只会和参考图打架。
 *
 * 做法比 `cleanDirectorSubjectValue` 保守：**只按 `，；。` 切分句**（不切 `、`），
 * 所以「夹克、上衣、牛仔裤和帆布鞋」这种顿号枚举整段一起丢，其它地方的顿号枚举一个字不动。
 * 丢完把句首的「他/她」换成被丢掉的那个人名；整段都是外貌时兜底写人名。
 *
 * ⚠️ 没有外貌词时**原样返回**（模版逐字复制的图像段不能被重排标点）。
 * ⚠️ 幂等：剥干净之后再跑，没有外貌词 → 直接原样返回。
 */
function stripDirectorAppearanceFromPrompt(value: unknown, names: readonly string[]): string {
    const text = storyScriptCellText(value).trim();
    if (!text) return text;
    if (!DIRECTOR_SUBJECT_APPEARANCE_PATTERN.test(text)) return text;
    const tokens = text.split(/([，,；;。])/);
    const kept: Array<{ text: string; sep: string }> = [];
    let droppedName = "";
    for (let index = 0; index < tokens.length; index += 2) {
        const clause = tokens[index];
        const sep = tokens[index + 1] || "";
        const trimmed = clause.trim();
        if (!trimmed) continue;
        if (DIRECTOR_SUBJECT_APPEARANCE_PATTERN.test(trimmed)) {
            const found = names.find((name) => trimmed.includes(name));
            if (found && !droppedName) droppedName = found;
            continue;
        }
        let body = trimmed;
        const spoken = kept.map((item) => item.text).join("");
        const wantedName = droppedName || (names.length === 1 && !spoken.includes(names[0]) ? names[0] : "");
        if (wantedName && /^[他她](?!们)/.test(body)) {
            body = body.replace(/^[他她](?!们)/, wantedName);
            droppedName = "";
        }
        kept.push({ text: body, sep });
    }
    const result = kept
        .map((item) => `${item.text}${item.sep}`)
        .join("")
        .replace(/\s+([，,；;。])/g, "$1")
        .replace(/([，,；;])[，,；;]+/g, "$1")
        .replace(/([，,；;])。/g, "。")
        .replace(/。{2,}/g, "。")
        .replace(/^[，,；;。]+/, "")
        .trim();
    return result || names.join("、");
}

/** 去掉末尾的空行与重复的分隔线（补 `---` 之前先清干净，保证幂等）。 */
function trimTrailingSectionSeparator(text: string): string {
    const lines = String(text || "").split("\n");
    while (lines.length) {
        const last = lines[lines.length - 1];
        if (!last.trim() || isStoryScriptDirectorSectionSeparator(last)) lines.pop();
        else break;
    }
    return lines.join("\n");
}

/**
 * 第四套：给视频运动提示词补上尾巴块（【禁止项】/【强制声明】四行，已经有一块就一个字不动）。
 *
 * 2026-10-27 起尾巴块**前面多一行 `---`**（用户要求「对白和声音输出完另起一行加 `---`隔开」）：
 * 已有尾巴块但前面没有那条线的（老节点 / 模型自己照抄的）→ 就地补，块内四行逐字不动。
 */
function withDirectorSoundNote(text: string): string {
    const value = String(text || "");
    if (!value.trim()) return value;
    // 按键词判（`isStoryScriptDirectorSoundNoteLine`）：新旧两版文案、不带句号、带 `- ` 前缀都认。
    const lines = value.split("\n");
    const firstNote = lines.findIndex((line) => isStoryScriptDirectorSoundNoteLine(line));
    if (firstNote < 0) {
        const body = trimTrailingSectionSeparator(value);
        return `${body}\n\n${STORY_SCRIPT_DIRECTOR_SECTION_SEPARATOR}\n${STORY_SCRIPT_DIRECTOR_SOUND_NOTE}`;
    }
    // 已经有尾巴块：只保证它前面有一条 `---`（已有的原样保留 → 幂等），块内一个字不动。
    const head = lines.slice(0, firstNote);
    while (head.length && (!head[head.length - 1].trim() || isStoryScriptDirectorSectionSeparator(head[head.length - 1]))) head.pop();
    if (!head.length) return value;
    return [...head, "", STORY_SCRIPT_DIRECTOR_SECTION_SEPARATOR, ...lines.slice(firstNote)].join("\n");
}

/** 第四套：把**已经合规**的八段块里的 `主体与动作` 那一行就地换掉（其余行一个字不动）。 */
function rewriteDirectorSubjectLine(blockText: string, names: readonly string[]): string {
    const lines = String(blockText || "").split("\n");
    const out: string[] = [];
    for (let index = 0; index < lines.length; index += 1) {
        const line = lines[index];
        // 两种标签写法都认：`- **主体与动作**：` 与 `- **主体与动作：**`（2026-10-27 起）。
        const match = line.match(/^(\s*-\s*\*\*\s*主体与动作\s*[：:]?\s*\*\*\s*[：:]?\s*)([\s\S]*)$/);
        if (!match) {
            out.push(line);
            continue;
        }
        // 值可能折行：一直收，直到下一个 `- **标签**` 或标题行为止。
        const collected = [match[2]];
        let cursor = index + 1;
        while (cursor < lines.length) {
            const next = lines[cursor];
            if (/^\s*-\s*\*\*/.test(next) || /^\s*#{1,6}\s/.test(next)) break;
            collected.push(next);
            cursor += 1;
        }
        const cleaned = cleanDirectorSubjectValue(collected.join(""), names);
        if (!DIRECTOR_SUBJECT_APPEARANCE_PATTERN.test(collected.join(""))) {
            // 一句外貌词都没有（模版正样本就是这种）→ 连标点都别重排，原样吐回去。
            out.push(line, ...collected.slice(1));
            index = cursor - 1;
            continue;
        }
        out.push(`${match[1]}${cleaned ? `${cleaned}。` : "无。"}`);
        index = cursor - 1;
    }
    return out.join("\n");
}

/** 「无对白」的几种写法（整段就这些字 → 收敛成 `无`）。 */
const DIRECTOR_DIALOGUE_SILENT_PATTERN = /^(无|无台词|无对白|（无）|\(无\)|none)$/i;

/** `名字：` / `名字:` —— 说话人标签只认短、无标点的词头。 */
const DIRECTOR_DIALOGUE_SPEAKER_PATTERN = /^([^：:，,。；;、「」“”"'（）()\s]{1,12})\s*[：:]\s*/;

/** 「他低声说：」「苏晚问：」这类是**舞台提示**，不是说话人标签（结尾是说话动词）。 */
const DIRECTOR_DIALOGUE_STAGE_VERB_PATTERN = /(说|道|问|答|喊|叫|念|读|笑|叹|应|嘟囔|开口|低语|自语)$/;

/**
 * 第四套：`- **对白**` 里的台词**必须标注说话人**（用户 2026-10-24 要求）。
 *
 * 为什么非要纯函数兜底：提示词里已经写死「每行台词以 `角色名：` 开头」，但模型照旧会写裸台词
 * （`“……算了。总得问一句。”`）。而这句话是要喂给视频模型的 —— 双人对白没有主语时，
 * 视频模型不知道谁在第几秒开口，结果是串音、或者干脆没人出声（用户反馈的「没有让他说的台词」）。
 *
 * 判定顺序（幂等：合规台词原样返回）：
 *  1. 整段是 `无` / `无台词` → 收敛成 `无`；
 *  2. 行首已经是本镜角色名（`苏晚：` / `苏晚（低声）：`）→ 原样保留；
 *  3. 行首是「他/她」这种代词标签 → 换成本镜第一主角的名字（`他：“…”` → `苏晚：“…”`）；
 *  4. 行首是别的短词但不是说话动词（`画外音：`）→ 当成说话人保留；
 *  5. 其余（裸台词）→ 补 `主角名：` 前缀。
 *
 * ⚠️ 一镜里没有 `角色1` / `角色2` 名字时**不加前缀**（编不出名字就不编，交给提示词侧）。
 */
function ensureDirectorDialogueSpeakers(value: unknown, names: readonly string[]): string {
    const text = storyScriptCellText(value).trim();
    if (!text) return "";
    if (DIRECTOR_DIALOGUE_SILENT_PATTERN.test(text)) return "";
    const speakerNames = names.filter(Boolean);
    const primary = speakerNames[0] || "";
    const rows: string[] = [];
    for (const raw of text.split(/\n+/)) {
        const line = raw.trim();
        if (!line || DIRECTOR_DIALOGUE_SILENT_PATTERN.test(line)) continue;
        // 分隔线不是台词（`---` 被补成 `苏晚：---` 就是这里漏判）。
        if (isStoryScriptDirectorSectionSeparator(line)) continue;
        if (!primary) {
            rows.push(line);
            continue;
        }
        if (speakerNames.some((name) => line.startsWith(name))) {
            rows.push(line);
            continue;
        }
        const match = line.match(DIRECTOR_DIALOGUE_SPEAKER_PATTERN);
        const speaker = match ? match[1].trim() : "";
        if (match && speaker && !DIRECTOR_DIALOGUE_STAGE_VERB_PATTERN.test(speaker)) {
            // 代词标签换人名；`画外音：` / `旁白：` 这类照原样留着。
            rows.push(/^(他|她)$/.test(speaker) ? `${primary}${line.slice(speaker.length)}` : line);
            continue;
        }
        rows.push(`${primary}：${line}`);
    }
    return rows.join("\n");
}

/**
 * 第四套：台词本体**必须用中文双引号 `“…”` 包起来**（用户 2026-10-27 要求）。
 *
 * 用户原话：「对白部分人物说的话需要用双引号在开始和结束时标记好」。
 * 模型经常写成 `苏晚：算了，总得问一句。`（没有引号）或者 `苏晚: "…"`（英文引号），
 * 视频模型分不清「哪部分是念出来的」。所以统一成：`说话人：` + `“台词”`。
 *
 * 幂等：已经包好的原样返回（引号类型统一成中文双引号，其余逐字不动）。
 * ⚠️ 引号内的内容一个字都不改 —— 包括台词内部本来就有的 `“…”`。
 */
function quoteDirectorDialogueLine(line: string): string {
    const value = line.trim();
    if (!value) return line;
    // 分隔线 / `无` 不是台词。
    if (isStoryScriptDirectorSectionSeparator(value)) return value;
    if (DIRECTOR_DIALOGUE_SILENT_PATTERN.test(value)) return value;
    // 说话人前缀：`苏晚：` / `苏晚（低声）：` / `画外音：`（冒号前那段原样保留，含全角括号）。
    const split = value.match(/^([^：:\n]{1,20}[）)]?)\s*[：:]\s*([\s\S]*)$/);
    const prefix = split ? `${split[1].trim()}：` : "";
    const speech = (split ? split[2] : value).trim();
    if (!speech) return value;
    // 整行就是一段引号包起来的话 → 只统一引号类型（英文 `""` / `「」` → 中文 `“”`）。
    const fullyQuoted = speech.match(/^["“「『]([\s\S]*)["”」』]$/);
    if (fullyQuoted) return `${prefix}“${fullyQuoted[1]}”`;
    // 台词不在行首（`他低声说：“……”` / `“……”（转身）`）→ 里面已经有完整的引号，别在外面再包一层。
    if (/[“「『"][^”」』"]*[”」』"]/.test(speech)) return `${prefix}${speech}`;
    // 只有开引号没有收引号（模型写漏了）→ 去掉开引号重包，避免 `““台词”`。
    const bare = speech.replace(/^[“"「『]+/, "");
    return `${prefix}“${bare}”`;
}

/** 整段对白逐行加引号（`无` 与分隔线原样保留）。 */
function ensureDirectorDialogueQuotes(value: unknown): string {
    const text = storyScriptCellText(value);
    if (!text.trim()) return "";
    return text
        .split("\n")
        .map((line) => (line.trim() ? quoteDirectorDialogueLine(line) : line))
        .join("\n");
}

/**
 * 第四套：把**已经合规**的八段块里的 `- **对白**：` 就地修好（其余行一个字不动）。
 *
 * 值可能折行（`- **对白**：` 空值 + 下一行台词），所以从标签行一直收到下一个 `- **标签**` /
 * 标题 / 末尾那句声音要求为止。收完交给 `ensureDirectorDialogueSpeakers` 补说话人。
 *
 * ⚠️ 必须停在尾巴块（`【禁止项】` / `【强制声明】` 四行，旧版是「不要出现字幕和文字…」那一句；
 * 它在八行之后、不带标签），否则会被当成台词补上人名。
 * ⚠️ 幂等：合规的台词（已带说话人）收完与原文逐字相同 → 原样吐回。
 */
function rewriteDirectorDialogueBlock(blockText: string, names: readonly string[], sourceText = ""): string {
    const lines = String(blockText || "").split("\n");
    const out: string[] = [];
    for (let index = 0; index < lines.length; index += 1) {
        const line = lines[index];
        // 两种标签写法都认：`- **对白**：` 与 `- **对白：**`（2026-10-27 起）。
        const match = line.match(/^(\s*-\s*\*\*\s*对白\s*[：:]?\s*\*\*\s*[：:]?\s*)([\s\S]*)$/);
        if (!match) {
            out.push(line);
            continue;
        }
        const collected = [match[2]];
        let cursor = index + 1;
        while (cursor < lines.length) {
            const next = lines[cursor];
            if (/^\s*-\s*\*\*/.test(next) || /^\s*#{1,6}\s/.test(next)) break;
            if (isStoryScriptDirectorSoundNoteLine(next)) break;
            // 对白后面那条 `---` 不是台词（2026-10-27）—— 否则第二遍归一化会把它补成人名（`苏晚：---`）。
            if (isStoryScriptDirectorSectionSeparator(next)) break;
            collected.push(next);
            cursor += 1;
        }
        // 尾部空行原样留着（声音要求那句前面通常空一行）。
        const tail: string[] = [];
        while (collected.length > 1 && !collected[collected.length - 1].trim()) tail.unshift(collected.pop() as string);
        const raw = collected.join("\n");
        const ordered = restoreOrderedDialogue(raw, extractOrderedSourceDialogue(sourceText));
        const ensured = ensureDirectorDialogueQuotes(ensureDirectorDialogueSpeakers(ordered || raw, names));
        if (ensured === raw.trim()) {
            // 合规 → 原样吐回**原始行**（不能把 match[2] 当成新行再拼一遍，那会凭空多一个空行）。
            out.push(...lines.slice(index, cursor));
        } else if (!ensured || ensured === "无") {
            out.push(`${match[1].replace(/\s*$/, "")}无`, ...tail);
        } else {
            out.push(`${match[1].replace(/\s*$/, "")}`, ...ensured.split("\n"), ...tail);
        }
        index = cursor - 1;
    }
    return out.join("\n");
}

/** 从模型自己的文字里捞「机位 / 运镜 / 转场」—— 这三样在本仓的列里没有独立列。 */
const DIRECTOR_CAMERA_ANGLE_PATTERN = /(微俯|微仰|平视|仰视|俯视|仰拍|俯拍|平拍|过肩|航拍|贴地|顶拍|侧拍|俯角|仰角)/;
const DIRECTOR_CAMERA_MOVE_PATTERN = /(固定镜头|固定机位|缓慢推镜|推镜头|推镜|拉镜头|拉镜|摇镜|摇摄|横移|移镜|跟拍|跟镜|升降|手持|环绕|旋转|变焦|甩镜)/;
const DIRECTOR_TRANSITION_PATTERN = /转场(?:建议|方式|手法)?\s*[：:]\s*([^\n。；;]+)/;

/** 铺链路方案04镜内正文不要带【禁止项】尾巴（整段末尾由 collapse / compliance 统一补）。 */
function stripDirectorSoundNoteLines(text: string): string {
    const value = String(text || "");
    if (!value.split("\n").some((line) => isStoryScriptDirectorSoundNoteLine(line))) return value.trim();
    return value
        .split("\n")
        .filter((line) => !isStoryScriptDirectorSoundNoteLine(line) && !isStoryScriptDirectorSectionSeparator(line))
        .join("\n")
        .replace(/\n{3,}/g, "\n\n")
        .trim();
}

/**
 * 从分镜行确定性组装方案04**镜内八段正文**（不含第K镜抬头 / 人物站位段 / 禁止项尾巴）。
 *
 * 与 `normalizeStoryScriptDirectorRows` 同口径：
 *  ① `videoPromptHint` / `video_motion_prompt` 已是八段块 → 标签归一 + 主体/对白清洗；
 *  ② 否则用行内列组装；机位/运镜/转场优先读独立列，再从正文正则捞，捞不到写「无」。
 *
 * 铺链路勾选「转格式04提示词」与第四套生表共用这一份，避免两套拼法漂移。
 */
export function assembleScheme04ShotBodyFromRow(
    row: StoryScriptRow,
    options?: { startSeconds?: number; durationSeconds?: number; videoPromptHint?: unknown; omitBlockingComposition?: boolean; sourceText?: string },
): string {
    const start = Math.max(0, Math.round(Number(options?.startSeconds) || 0));
    const duration = Math.max(1, Math.round(Number(options?.durationSeconds ?? row.duration) || 0) || 1);
    const names = resolveDirectorSubjectNames(row);
    const omitBlockingComposition = Boolean(options?.omitBlockingComposition);
    const hintCandidates = [options?.videoPromptHint, row.video_motion_prompt];
    for (const hint of hintCandidates) {
        const raw = String(hint ?? "");
        if (!raw.trim()) continue;
        const videoPrompt = reflowLongVideoScript(raw, "director");
        if (!isDirectorVideoBlockText(videoPrompt)) continue;
        const rewritten = rewriteDirectorDialogueBlock(
            rewriteDirectorSubjectLine(reformatStoryScriptDirectorLabels(videoPrompt), names),
            names,
            options?.sourceText || "",
        );
        const cleaned = stripDirectorSoundNoteLines(rewritten);
        return omitBlockingComposition ? stripDirectorBlockingCompositionLines(cleaned) : cleaned;
    }

    const blob = [storyScriptCellText(row.video_motion_prompt), storyScriptCellText(options?.videoPromptHint), storyScriptCellText(row.shot_prompt), storyScriptCellText(row.visual_description)].join("\n");
    const angle = (blob.match(DIRECTOR_CAMERA_ANGLE_PATTERN) || [])[1] || "";
    const moveFromColumn = cleanDirectorFieldValue(row.camera_movement);
    const move = moveFromColumn || (blob.match(DIRECTOR_CAMERA_MOVE_PATTERN) || [])[1] || "";
    const transitionFromColumn = cleanDirectorFieldValue(row.transition);
    const transition = transitionFromColumn || ((blob.match(DIRECTOR_TRANSITION_PATTERN) || [])[1] || "").trim();
    const shotSize = cleanDirectorFieldValue(row.shot);
    const lighting = cleanDirectorFieldValue(row.lighting_mood) || cleanDirectorFieldValue(row.emotion) || "";
    const dialogue = ensureDirectorDialogueQuotes(
        ensureDirectorDialogueSpeakers(
            restoreOrderedDialogue(row.dialogue, extractOrderedSourceDialogue(options?.sourceText || "")) || row.dialogue,
            names,
        ),
    );
    const cameraAngle = angle && shotSize && shotSize.includes(angle) ? "" : angle;
    const lines = [
        `- **时长：**${duration}秒，${formatStoryScriptTimecode(start)}—${formatStoryScriptTimecode(start + duration)}。`,
        `- **景别／机位：**${[shotSize, cameraAngle].filter(Boolean).join("，") || "无"}。`,
        `- **运镜：**${move || "无"}。`,
        ...(omitBlockingComposition ? [] : [`- **人物站位与构图：**${cleanDirectorFieldValue(row.blocking) || "无"}。`]),
        `- **主体与动作：**${cleanDirectorSubjectValue(row.character_action, names) || cleanDirectorFieldValue(row.visual_description) || "无"}。`,
        `- **光影与色调：**${lighting || "无"}。`,
        `- **转场建议：**${transition || "无"}。`,
        dialogue ? `- **对白：**\n${dialogue}` : "- **对白：**无",
    ];
    return lines.join("\n");
}

/**
 * 第四套：把每一行的 `video_motion_prompt` **收敛成八段标签块**。
 *
 * 两种情况：
 *  ① 已经是八段块（模版逐字复制、或模型自己写对了）→ 除 `- **主体与动作**` 这一行外**一个字都不动**；
 *     这一行要剥掉角色的外貌 / 服装描写（见 `cleanDirectorSubjectValue`，用户 2026-10-24 要求）；
 *  ② 还是模型写的图像段 / 括号链 → 用这一行**自己的列**确定性组装一份八行块，
 *     机位 / 运镜 / 转场从原文里捞（本仓没有这几列），捞不到写 `无`。
 *
 * 为什么要这一步而不是继续加提示词：用户前后四次反馈的都是「格式不对」，
 * 提示词的服从率做不到 100%，而这是一个**纯函数就能保证**的事 —— 表格里的东西不该靠模型自觉。
 * 时间码按 `duration` 累加算，和用户模版里的 `00:59—01:05` 同一口径。
 * 两条路径出来的结果**末尾都补一句声音要求**（`STORY_SCRIPT_DIRECTOR_SOUND_NOTE`，已有就不重复）。
 *
 * ⚠️ 只给 `director` 方案调用（`storyboard` 预设没有 `video_motion_prompt` 列，直接原样返回）。
 * ⚠️ 幂等：已经合规（且主体行没有外貌词）的行原样返回，反复调用不会累积变形。
 */
export function normalizeStoryScriptDirectorRows(
    rows: readonly StoryScriptRow[],
    preset?: StoryScriptPresetId | string | null,
    sourceText = "",
): StoryScriptRow[] {
    if (!rows?.length) return rows as StoryScriptRow[];
    const columns = getStoryScriptColumns(preset);
    if (!columns.some((column) => column.key === "video_motion_prompt")) return rows as StoryScriptRow[];

    let cursor = 0;
    const timeline = rows.map((row) => {
        const duration = Math.max(1, Math.round(Number(row.duration) || 0) || 1);
        const entry = { start: cursor, duration };
        cursor += duration;
        return entry;
    });

    return rows.map((row, index) => {
        const names = resolveDirectorSubjectNames(row);
        // `shot_prompt`（图像段）同样不许带角色外貌 / 服装 —— 两条路径（合规块 / 组装）都要剥。
        const rawShotPrompt = storyScriptCellText(row.shot_prompt);
        const cleanedShotPrompt = stripDirectorAppearanceFromPrompt(rawShotPrompt, names);
        const shotPatch = cleanedShotPrompt === rawShotPrompt ? null : { shot_prompt: cleanedShotPrompt };
        const { start, duration } = timeline[index];
        const rawVideoPrompt = String(row.video_motion_prompt ?? "");
        const assembled = assembleScheme04ShotBodyFromRow(row, {
            startSeconds: start,
            durationSeconds: duration,
            videoPromptHint: rawVideoPrompt,
            sourceText,
        });
        const finalText = withDirectorSoundNote(assembled);
        if (finalText === rawVideoPrompt && !shotPatch) return row;
        return {
            ...row,
            ...(finalText === rawVideoPrompt ? null : { video_motion_prompt: finalText }),
            ...(shotPatch || null),
        };
    });
}

/**
 * 方案 = 第四 / 第五套时，任务书末尾追加的格式段（其它套返回空串，任务书逐字不变）。
 *
 * ⚠️ 判据只能用 `resolveScriptSchemeId`（脏值归一到 `builtin`），别自己 `String(scheme)` 比字符串 ——
 * 第五套刚加时这里只认 `director`，`muse` 直接漏过去，任务书里就只剩第一套那套「按 6 段写」。
 */
export function buildStoryScriptSchemeFormatHint(scheme?: unknown): string {
    const id = resolveScriptSchemeId(scheme);
    if (id === "director") return STORY_SCRIPT_DIRECTOR_VIDEO_FORMAT;
    if (id === "muse") return STORY_SCRIPT_MUSE_VIDEO_FORMAT;
    if (id === "ghost") return STORY_SCRIPT_GHOST_VIDEO_FORMAT;
    if (id === "moman") return STORY_SCRIPT_MOMAN_VIDEO_FORMAT;
    if (id === "mashu") return STORY_SCRIPT_MASHU_VIDEO_FORMAT;
    if (id === "novideo") return STORY_SCRIPT_NOVIDEO_VIDEO_FORMAT;
    return "";
}

/**
 * 第九套：链接文本拆出的一镜。
 * - `text`：整段正文（进分镜 / 视频运动提示词）；
 * - `fields`：从正文标签抽到的分镜列（角色 / 道具 / 站位 / 音效 / 对白…）。
 */
export type NovideoShotBlock = { shotNo: number; text: string; fields: Partial<StoryScriptRow> };

/** 「无对白」占位 —— 抽到这些就落成 `无`，不把「无对白」整句塞进对白列。 */
const NOVIDEO_DIALOGUE_SILENT = /^(无|无台词|无对白|（无）|\(无\)|none|n\/a|na|\.|。)$/i;

/**
 * 正文标签 → 分镜列。多个别名归一后共用同一 key；先写先得（同列不互相覆盖）。
 * 资产名列（角色 / 场景 / 道具）同时认「出场人物」与「出场人物资产」。
 */
const NOVIDEO_LABEL_COLUMN_MAP: Array<{ labels: string[]; key: keyof StoryScriptRow | string }> = [
    { labels: ["镜头时长", "时长", "持续时间"], key: "duration" },
    { labels: ["所属场景", "场景", "场景名称", "调用场景资产", "场景资产", "使用场景资产", "调用场景"], key: "scene" },
    { labels: ["场景描述"], key: "scene_description" },
    { labels: ["出场人物资产", "出场人物资产1", "人物资产", "角色资产", "出场角色资产", "出场人物", "人物", "角色", "角色1"], key: "character_1" },
    { labels: ["出场人物资产2", "出场人物2资产", "第二人物资产", "角色2", "人物2"], key: "character_2" },
    { labels: ["角色描述1", "人物描述", "角色描述"], key: "character_description_1" },
    { labels: ["角色描述2"], key: "character_description_2" },
    { labels: ["角色音色描述", "角色音色", "音色描述"], key: "character_voice" },
    { labels: ["调用道具资产", "道具资产", "使用道具资产", "调用道具", "道具"], key: "prop" },
    { labels: ["道具描述"], key: "prop_description" },
    { labels: ["景别", "景别／机位", "景别/机位", "景别与运镜"], key: "shot" },
    { labels: ["画面内容", "画面描述", "核心静态画面", "场景状态"], key: "visual_description" },
    { labels: ["人物动作与表演", "人物动作", "主体动作", "主体与动作", "画面动作", "角色动作", "表演要求"], key: "character_action" },
    { labels: ["运镜方式", "镜头运动", "运镜", "机位"], key: "camera_movement" },
    { labels: ["人物站位与构图", "人物站位", "站位"], key: "blocking" },
    { labels: ["人物站位描述", "站位描述"], key: "blocking_detail" },
    { labels: ["光影与色调", "光影氛围", "光影设定", "光影与空气"], key: "lighting_mood" },
    { labels: ["转场方式", "转场", "转场建议"], key: "transition" },
    { labels: ["声音", "音效", "环境音效", "音效配乐", "配乐"], key: "sound" },
    { labels: ["对白", "台词与声音", "台词", "台词旁白", "原文台词"], key: "dialogue" },
    { labels: ["情绪", "说话状态", "情绪关键词"], key: "emotion" },
    { labels: ["场景标签"], key: "scene_tags" },
    { labels: ["独立风格提示词", "风格提示词", "视觉风格", "画面风格", "影像风格", "风格"], key: "style_prompt" },
];

const NOVIDEO_LABEL_TO_KEY = (() => {
    const map = new Map<string, string>();
    for (const entry of NOVIDEO_LABEL_COLUMN_MAP) {
        for (const label of entry.labels) {
            const key = normalizeTemplateLabel(label);
            if (key && !map.has(key)) map.set(key, String(entry.key));
        }
    }
    return map;
})();

/** 已知标签集合（裸 `标签：值` 行只认这些，避免把正文冒号误切成字段）。 */
const NOVIDEO_KNOWN_PLAIN_LABELS = new Set(NOVIDEO_LABEL_TO_KEY.keys());

/**
 * 从一镜正文收集「标签 → 原文值」（标签已归一）。
 * 认得：`- **标签：**值`、`【标签】值`、行首 `标签：值`；空值标签收下续行。
 */
export function collectNovideoLabeledValues(blockText: string): Map<string, string> {
    const values = new Map<string, string>();
    const raw = String(blockText || "").replace(/\r\n?/g, "\n");
    if (!raw.trim()) return values;
    const lines = raw.split("\n");
    let pendingKey = "";
    let pendingParts: string[] = [];

    const flushPending = () => {
        if (!pendingKey) return;
        while (pendingParts.length > 1 && !pendingParts[pendingParts.length - 1].trim()) pendingParts.pop();
        const value = pendingParts.join("\n").trim();
        if (value && !values.has(pendingKey)) values.set(pendingKey, value);
        pendingKey = "";
        pendingParts = [];
    };

    const startField = (label: string, inline: string) => {
        const key = normalizeTemplateLabel(label);
        if (!key || !NOVIDEO_LABEL_TO_KEY.has(key)) return false;
        flushPending();
        pendingKey = key;
        pendingParts = [inline ?? ""];
        return true;
    };

    for (const line of lines) {
        if (/^\s*[-*_]{3,}\s*$/.test(line)) {
            flushPending();
            continue;
        }
        if (isStoryScriptDirectorSoundNoteLine(line) && /【\s*(?:禁止项|强制声明)\s*】/.test(line)) {
            flushPending();
            continue;
        }
        // 方案04：`---` 后的 `人物站位，…` 段落不当普通续行（单独抽取）。
        if (/^\s*人物站位[，,]/.test(line.trim())) {
            flushPending();
            continue;
        }

        const bold = line.match(/^\s*(?:[-*•+]\s*)?\*\*\s*([^*\n]{1,24}?)\s*\*\*\s*[：:]?\s*(.*)$/);
        if (bold && startField(bold[1], bold[2] ?? "")) continue;

        const bracket = line.match(/^\s*【\s*([^】\n]{1,24}?)\s*】\s*[：:]?\s*(.*)$/);
        if (bracket && startField(bracket[1], bracket[2] ?? "")) continue;

        const plain = line.match(/^\s*([^\s：:【】\-*#]{1,24}?)\s*[：:]\s*(.*)$/);
        if (plain) {
            const key = normalizeTemplateLabel(plain[1]);
            if (key && NOVIDEO_KNOWN_PLAIN_LABELS.has(key) && startField(plain[1], plain[2] ?? "")) continue;
        }

        if (pendingKey) {
            // 下一个标签行打断续行。
            if (/^\s*(?:[-*•+]\s*)?\*\*/.test(line) || /^\s*【/.test(line) || /^\s*#{1,6}\s+\S/.test(line)) {
                flushPending();
                // 本行可能是新标签 —— 回退用同一套匹配再走一遍太绕，直接当新行处理：
                // 这里已经决定 flush，把本行重新丢进循环等价于不 continue；简化：再匹配一次。
                const boldAgain = line.match(/^\s*(?:[-*•+]\s*)?\*\*\s*([^*\n]{1,24}?)\s*\*\*\s*[：:]?\s*(.*)$/);
                if (boldAgain && startField(boldAgain[1], boldAgain[2] ?? "")) continue;
                const bracketAgain = line.match(/^\s*【\s*([^】\n]{1,24}?)\s*】\s*[：:]?\s*(.*)$/);
                if (bracketAgain && startField(bracketAgain[1], bracketAgain[2] ?? "")) continue;
                continue;
            }
            pendingParts.push(line);
            continue;
        }
    }
    flushPending();
    return values;
}

/** 方案04 镜块末尾 `---` + `人物站位，` 整段 → 人物站位描述。 */
function extractNovideoBlockingDetailParagraph(blockText: string): string {
    const raw = String(blockText || "").replace(/\r\n?/g, "\n");
    const match = raw.match(/(?:^|\n)\s*-{3,}\s*\n+\s*人物站位[，,]\s*([\s\S]*)$/);
    if (!match) return "";
    return match[1]
        .split("\n")
        .filter((line) => {
            const trimmed = line.trim();
            if (!trimmed) return true;
            if (/^[-*_]{3,}$/.test(trimmed)) return false;
            if (/^-\s*\*\*\s*第/.test(trimmed)) return false;
            if (/【\s*(?:禁止项|强制声明)\s*】/.test(trimmed)) return false;
            if (isStoryScriptDirectorSoundNoteLine(trimmed)) return false;
            return true;
        })
        .join("\n")
        .trim();
}

/** 出场人物「红月、凯哥」→ 角色1 / 角色2。 */
function splitNovideoCharacterNames(value: string): { first: string; second: string } {
    const cleaned = String(value || "")
        .replace(/（\s*锁定\s*@[^）]*）/g, "")
        .replace(/\(\s*锁定\s*@[^)]*\)/g, "")
        .trim();
    if (!cleaned) return { first: "", second: "" };
    const parts = cleaned
        .split(/[、，,/／|｜]+/)
        .map((part) => part.trim())
        .filter(Boolean);
    if (parts.length >= 2) return { first: parts[0], second: parts.slice(1).join("、") };
    return { first: cleaned, second: "" };
}

/**
 * 从一镜正文抽出要落进分镜表的字段（角色 / 道具 / 站位 / 音效 / 对白…）。
 * 抽不到的 key 不出现在结果里（调用方不会用空串清掉模型已有内容）。
 */
export function extractNovideoFieldsFromBlock(blockText: string): Partial<StoryScriptRow> {
    const labeled = collectNovideoLabeledValues(blockText);
    const fields: Partial<StoryScriptRow> = {};
    const pickLabeled = (...labels: string[]) => {
        for (const label of labels) {
            const hit = labeled.get(normalizeTemplateLabel(label));
            if (hit) return hit;
        }
        return "";
    };

    for (const [norm, rawValue] of labeled) {
        const columnKey = NOVIDEO_LABEL_TO_KEY.get(norm);
        if (!columnKey || fields[columnKey] != null && fields[columnKey] !== "") continue;
        let value = rawValue.trim();
        if (!value) continue;

        if (columnKey === "duration") {
            const seconds = /^\d+/.exec(value)?.[0] ?? trailingChineseDurationSeconds(value);
            if (seconds) fields.duration = Number(seconds);
            continue;
        }
        if (columnKey === "dialogue") {
            if (NOVIDEO_DIALOGUE_SILENT.test(value)) fields.dialogue = "无";
            else if (/^无台词/.test(value)) fields.dialogue = "无台词";
            else fields.dialogue = value;
            continue;
        }
        if (columnKey === "character_1" || columnKey === "scene" || columnKey === "prop") {
            const split = splitTemplateAssetValue(value);
            value = split.name || value;
            if (columnKey === "character_1") {
                const names = splitNovideoCharacterNames(value);
                if (names.first) fields.character_1 = names.first;
                if (names.second && !fields.character_2) fields.character_2 = names.second;
                if (split.description && !fields.character_description_1) fields.character_description_1 = split.description;
                continue;
            }
            if (columnKey === "scene") {
                fields.scene = value;
                if (split.description && !fields.scene_description) fields.scene_description = split.description;
                continue;
            }
            fields.prop = value;
            if (split.description && !fields.prop_description) fields.prop_description = split.description;
            continue;
        }
        if (columnKey === "character_2") {
            const split = splitTemplateAssetValue(value);
            fields.character_2 = split.name || value;
            if (split.description && !fields.character_description_2) fields.character_description_2 = split.description;
            continue;
        }
        if (columnKey === "emotion" && /^无/.test(value)) continue;
        fields[columnKey] = value;
    }

    // 方案04 镜尾站位段。
    const blockingDetail = extractNovideoBlockingDetailParagraph(blockText);
    if (blockingDetail && !storyScriptCellText(fields.blocking_detail)) fields.blocking_detail = blockingDetail;
    // 短站位空着时，站位描述首句也可顶上（没有独立「人物站位与构图」时）。
    if (blockingDetail && !storyScriptCellText(fields.blocking)) {
        const head = blockingDetail.split(/[。；;\n]/)[0]?.trim() || "";
        if (head && head.length <= 40) fields.blocking = head;
    }

    // 对白兜底：标签没命中时再扫引号台词 / 行内 `对白：`。
    if (!storyScriptCellText(fields.dialogue)) {
        const dialogue = extractNovideoDialogueFallback(blockText);
        if (dialogue) fields.dialogue = dialogue;
    }

    // 第八套 SFX 行。
    if (!storyScriptCellText(fields.sound)) {
        const sfx = mashuSfxLines(blockText);
        if (sfx.length) fields.sound = sfx.join("；");
    }

    // 麻薯【原文台词】有时只在方括号通道；collect 已覆盖，这里再补一次 join。
    if (!storyScriptCellText(fields.dialogue)) {
        const parts = mashuCollect(blockText, "原文台词");
        if (parts.length) fields.dialogue = parts.join("\n");
    }

    return fields;
}

/**
 * 对白兜底（标签通道没抽到时）：行内 `对白：`、整行 `角色：“…”`。
 * 保留旧导出函数名，方便探针 / 单测。
 */
export function extractNovideoDialogueFromBlock(blockText: string): string {
    const fromFields = extractNovideoFieldsFromBlock(blockText).dialogue;
    const text = storyScriptCellText(fromFields);
    if (text) return text;
    return extractNovideoDialogueFallback(blockText);
}

function extractNovideoDialogueFallback(blockText: string): string {
    const raw = String(blockText || "").replace(/\r\n?/g, "\n");
    if (!raw.trim()) return "";
    const lines = raw.split("\n");

    const inlineHits: string[] = [];
    for (const match of raw.matchAll(/(?:^|[\s；;。])(?:对白|台词)\s*[：:]\s*([^\n]+)/g)) {
        const value = String(match[1] || "").trim().replace(/[；;]\s*$/, "");
        if (!value || NOVIDEO_DIALOGUE_SILENT.test(value) || /^无台词/.test(value)) continue;
        inlineHits.push(value);
    }
    if (inlineHits.length) return inlineHits.join("\n");

    const spoken: string[] = [];
    const speakerLine = /^([^\s：:，,。；;、！!？?“”"'‘’「」『』]{1,12})(?:[（(][^）)]*[）)])?\s*[：:]\s*[“"「『].+[”"」』]\s*$/;
    for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed || !speakerLine.test(trimmed)) continue;
        if (/^(?:景别|运镜|时长|光影|转场|画面|主体|人物站位|镜头|第\d)/.test(trimmed)) continue;
        spoken.push(trimmed);
    }
    if (spoken.length) return spoken.join("\n");
    return "";
}

/** 方案04 / 合并段：`- **第K镜**` 起切到下一镜标题前。 */
function extractScheme04ShotBlocks(sourceText: string): Array<{ shotNo: number; text: string }> {
    const lines = String(sourceText || "").replace(/\r\n?/g, "\n").split("\n");
    const blocks: Array<{ shotNo: number; text: string }> = [];
    let current: { shotNo: number; lines: string[] } | null = null;
    const flush = () => {
        if (current) {
            const text = current.lines.join("\n").trim();
            if (text) blocks.push({ shotNo: current.shotNo, text });
        }
        current = null;
    };
    const heading = /^\s*(?:[-*•+]\s*)?(?:\*\*\s*)?第\s*([0-9０-９一二三四五六七八九十]+)\s*镜\s*(?:\*\*)?\s*$/;
    for (const line of lines) {
        const matched = line.match(heading);
        if (matched) {
            flush();
            current = { shotNo: museCnNumber(matched[1]), lines: [line.trim()] };
            continue;
        }
        if (!current) continue;
        // 整段末尾的禁止项 / 强制声明不属于某一镜正文（否则每镜都会带尾巴）。
        if (isStoryScriptDirectorSoundNoteLine(line) && /【\s*(?:禁止项|强制声明)\s*】/.test(line)) {
            flush();
            continue;
        }
        current.lines.push(line);
    }
    flush();
    return blocks.filter((block) => block.shotNo > 0);
}

/**
 * 通用「镜头 N」标记切块（原始剧本 / 无方案格式常见）。
 * 至少两块才认；块首的 `镜头 N` / `**镜头 N**` 保留在正文里（用户贴什么就填什么）。
 */
function extractGenericShotMarkBlocks(sourceText: string): Array<{ shotNo: number; text: string }> {
    const raw = String(sourceText || "").replace(/\r\n?/g, "\n").trim();
    if (!raw) return [];
    const marks: Array<{ index: number; shotNo: number }> = [];
    const pattern = /(?:^|\n)\s*(?:\*{0,2}\s*)?(?:镜头|第)\s*([0-9０-９一二三四五六七八九十]{1,3})\s*(?:镜)?(?:\*{0,2})?\s*(?:[：:|｜]|\s*$)/g;
    for (const match of raw.matchAll(pattern)) {
        const shotNo = museCnNumber(match[1]);
        if (!shotNo) continue;
        const index = (match.index ?? 0) + (match[0].startsWith("\n") ? 1 : 0);
        marks.push({ index, shotNo });
    }
    if (marks.length < 2) return [];
    const cuts = marks[0].index > 0 ? [{ index: 0, shotNo: 1 }, ...marks] : marks;
    // 开头补的假「第1镜」若与真正第一标记重叠则去重。
    const deduped: typeof cuts = [];
    for (const mark of cuts) {
        if (deduped.length && Math.abs(deduped[deduped.length - 1].index - mark.index) < 2) {
            deduped[deduped.length - 1] = mark;
            continue;
        }
        deduped.push(mark);
    }
    return deduped
        .map((mark, index) => {
            const to = index + 1 < deduped.length ? deduped[index + 1].index : raw.length;
            const text = raw.slice(mark.index, to).trim();
            return { shotNo: mark.shotNo || index + 1, text };
        })
        .filter((block) => block.text);
}

/** 给一镜正文补上抽字段；`seed` 可预先带上对白等（魔漫 content / 模版行）。 */
function toNovideoShotBlock(shotNo: number, text: string, seed?: Partial<StoryScriptRow>): NovideoShotBlock | null {
    const body = String(text || "").trim();
    if (!shotNo || !body) return null;
    const extracted = extractNovideoFieldsFromBlock(body);
    const fields: Partial<StoryScriptRow> = { ...extracted };
    if (seed) {
        for (const [key, value] of Object.entries(seed) as Array<[string, unknown]>) {
            if (value == null || value === "") continue;
            if (fields[key] == null || fields[key] === "") fields[key] = value as never;
        }
    }
    return { shotNo, text: body, fields };
}

/**
 * 第九套：从链接文本里按镜切开（优先认各套已知标题，再退到通用「镜头 N」）。
 * 返回空数组 = 认不出多镜结构（调用方退回「整段灌每一行」）。
 */
export function extractNovideoShotBlocks(sourceText: string): NovideoShotBlock[] {
    const text = String(sourceText || "").trim();
    if (!text) return [];

    const wrap = (blocks: Array<{ shotNo: number; text: string; seconds?: number }>, seedOf?: (block: { shotNo: number; text: string; seconds?: number }, index: number) => Partial<StoryScriptRow> | undefined): NovideoShotBlock[] =>
        blocks
            .map((block, index) => toNovideoShotBlock(block.shotNo, block.text, seedOf?.(block, index)))
            .filter((block): block is NovideoShotBlock => Boolean(block));

    const candidates: Array<() => NovideoShotBlock[]> = [
        () => wrap(extractMuseVideoScriptBlocks(text)),
        () => wrap(extractGhostVideoScriptBlocks(text)),
        () =>
            wrap(extractMashuStoryboardBlocks(text), (block) => {
                const record = mashuRowRecord({ shotNo: block.shotNo, seconds: block.seconds || 0, text: block.text });
                const seed: Partial<StoryScriptRow> = {};
                for (const key of ["dialogue", "sound", "scene", "character_action", "blocking", "lighting_mood", "visual_description", "emotion", "shot", "duration"] as const) {
                    const value = record[key];
                    if (value != null && value !== "") seed[key] = value as never;
                }
                return seed;
            }),
        () => wrap(extractScheme04ShotBlocks(text)),
        () => {
            const records = resolveMomanSourceRecords(text);
            if (records.length < 2) return [];
            return records
                .map((record, index) => {
                    const prompt = buildMomanVideoPrompt(record) || String(record.prompt ?? "").trim();
                    if (!prompt) return null;
                    const row = momanRowRecord(record);
                    const seed: Partial<StoryScriptRow> = {};
                    for (const key of ["dialogue", "emotion", "shot", "duration", "visual_description", "character_action", "blocking"] as const) {
                        const value = row[key];
                        if (value != null && value !== "") seed[key] = value as never;
                    }
                    return toNovideoShotBlock(momanRecordShotNo(record) || index + 1, prompt, seed);
                })
                .filter((block): block is NovideoShotBlock => Boolean(block));
        },
        () => {
            const columns = getStoryScriptColumns("classic");
            const rows = parseStoryScriptTemplateRows(text, columns);
            if (rows.length < 2) return [];
            return rows
                .map((row, index) => {
                    const prompt = storyScriptCellText(row.video_motion_prompt) || storyScriptCellText(row.shot_prompt) || storyScriptCellText(row.visual_description);
                    if (!prompt) return null;
                    const seed: Partial<StoryScriptRow> = { ...row };
                    delete seed.shot_no;
                    delete seed.shot_prompt;
                    delete seed.video_motion_prompt;
                    return toNovideoShotBlock(Number(row.shot_no) || index + 1, prompt, seed);
                })
                .filter((block): block is NovideoShotBlock => Boolean(block));
        },
        () => wrap(extractGenericShotMarkBlocks(text)),
    ];

    let best: NovideoShotBlock[] = [];
    for (const run of candidates) {
        const blocks = run();
        if (blocks.length >= 2) return blocks;
        if (blocks.length > best.length) best = blocks;
    }
    return best;
}

/** 把抽到的字段盖进一行：只动当前预设里存在的列；有值才覆盖；不动镜号。 */
function applyNovideoFieldsToRow(row: StoryScriptRow, fields: Partial<StoryScriptRow>, columns: StoryScriptColumn[]): StoryScriptRow {
    if (!fields || !Object.keys(fields).length) return row;
    const allowed = new Set(columns.map((column) => column.key));
    const patch: StoryScriptRow = { ...row };
    let changed = false;
    for (const column of columns) {
        const key = column.key;
        if (key === "shot_no") continue;
        if (!allowed.has(key)) continue;
        if (!(key in fields)) continue;
        const nextValue = fields[key];
        if (nextValue == null || nextValue === "") continue;
        if (column.numeric) {
            const numeric = Number(nextValue);
            if (!Number.isFinite(numeric) || numeric <= 0) continue;
            if (Number(row[key]) === numeric) continue;
            patch[key] = numeric;
            changed = true;
            continue;
        }
        const text = storyScriptCellText(nextValue);
        if (!text) continue;
        if (storyScriptCellText(row[key]) === text) continue;
        patch[key] = text;
        changed = true;
    }
    return changed ? patch : row;
}

/**
 * 第九套：把链接到脚本生成器的文本节点正文写进分镜表对应列。
 *
 * - 能按镜切开（≥2 段）→ 第 N 镜正文进 `shot_prompt` / `video_motion_prompt`，
 *   并从该镜抽出角色 / 道具 / 场景 / 人物站位 / 音效 / 对白 / 景别 / 运镜等写入对应列；
 * - 认不出多镜结构 → 退回旧口径：整段原文灌每一行的提示词列（字段只在单行表时落）；
 * - 正文为空则原样返回（不拿空串清掉模型刚写好的内容）。
 * 幂等：已经等于目标值的字段一个字节都不动。
 */
export function applyNovideoVideoPromptOverlay(
    rows: readonly StoryScriptRow[],
    videoPrompt: unknown,
    preset?: StoryScriptPresetId | string | null,
): StoryScriptRow[] {
    const text = String(videoPrompt ?? "").trim();
    if (!text || !rows?.length) return rows as StoryScriptRow[];
    const columns = getStoryScriptColumns(preset);
    const hasShot = columns.some((column) => column.key === "shot_prompt");
    const hasVideo = columns.some((column) => column.key === "video_motion_prompt");
    if (!columns.length) return rows as StoryScriptRow[];

    const blocks = extractNovideoShotBlocks(text);
    if (blocks.length >= 2) {
        const byShot = new Map<number, NovideoShotBlock>();
        for (const block of blocks) byShot.set(block.shotNo, block);
        const rowShotNos = new Set(rows.map((row, index) => Number(row.shot_no) || index + 1));
        const anyShotMatch = blocks.some((block) => rowShotNos.has(block.shotNo));
        // 镜号对得上 → 按镜号；否则按顺序（模型常从 1 重编号）。
        return rows.map((row, index) => {
            const shotNo = Number(row.shot_no) || index + 1;
            const block = anyShotMatch ? byShot.get(shotNo) : blocks[index];
            if (!block) return row;
            const promptFields: Partial<StoryScriptRow> = { ...block.fields };
            if (hasShot) promptFields.shot_prompt = block.text;
            if (hasVideo) promptFields.video_motion_prompt = block.text;
            return applyNovideoFieldsToRow(row, promptFields, columns);
        });
    }

    // 单段 / 认不出结构 → 整段灌提示词列；单行表时把抽到的字段也落进去。
    const singleFields = blocks.length === 1 ? blocks[0].fields : rows.length === 1 ? extractNovideoFieldsFromBlock(text) : {};
    const singleText = blocks.length === 1 ? blocks[0].text : text;
    return rows.map((row) => {
        const promptFields: Partial<StoryScriptRow> = rows.length === 1 ? { ...singleFields } : {};
        if (hasShot) promptFields.shot_prompt = singleText;
        if (hasVideo) promptFields.video_motion_prompt = singleText;
        return applyNovideoFieldsToRow(row, promptFields, columns);
    });
}

/** 旧名（第四套时期就在用，探针与老调用点都认它）—— 现在按方案返回对应格式段。 */
export function buildStoryScriptDirectorFormatHint(scheme?: unknown): string {
    return buildStoryScriptSchemeFormatHint(scheme);
}

/* ── 第五套（muse）确定性后处理：把「标签块」改写成整段长视频脚本 ───────────────────────
 *
 * 模型对任务书末段的服从度并不总够（第五套第一次上线就是这么被打回来的）：
 * 给了 10 秒长视频脚本的格式，它照样吐
 * `景别：… / 摄影机参数：… / 构图方式：… / 画面内容：… / 人物动作与表演：… / 运镜方式：… / 台词与声音：… / 负面：…`。
 * 提示词那边已经加了 `STORY_SCRIPT_MUSE_VIDEO_FORMAT` 双挂（system + 任务书），这里是**纯函数兜底**：
 * 一旦发现那一列是标签块，就按语义槽重组成 `### 视频N（X秒）` + 五段结构，
 * 保证用户看到的、以及后续喂给长视频模型的，永远是整段脚本而不是八行标签。
 *
 * ⚠️ 只在「明显是标签块」时动手：至少 4 个已知标签、且没有 `### 视频` / `时间轴` 这些长视频特征。
 * ⚠️ 幂等：已经是合规长视频脚本的行，一个字节都不动。
 */
type MuseSlot = "shot" | "camera" | "composition" | "content" | "action" | "movement" | "sound" | "negative";

const MUSE_TAG_SLOTS: Record<string, MuseSlot> = {
    "景别": "shot",
    "景别／机位": "shot",
    "景别/机位": "shot",
    "机位": "shot",
    "摄影机参数": "camera",
    "摄像机参数": "camera",
    "镜头参数": "camera",
    "摄影机": "camera",
    "构图方式": "composition",
    "构图": "composition",
    "画面内容": "content",
    "画面描述": "content",
    "人物动作与表演": "action",
    "主体与动作": "action",
    "人物动作": "action",
    "运镜方式": "movement",
    "运镜": "movement",
    "台词与声音": "sound",
    "声音": "sound",
    "音效": "sound",
    "对白": "sound",
    "负面": "negative",
    "负面提示词": "negative",
    "负向提示词": "negative",
    "negative prompt": "negative",
};

/** 标签归一后找语义槽（`- **景别**：` / `景别:` / `【景别】` 三种写法都认）。 */
function museSlotOf(label: string): MuseSlot | null {
    const key = String(label || "")
        .toLowerCase()
        .replace(/[【】\[\]`*·•\s]/g, "")
        .replace(/[:：]/g, "");
    if (!key) return null;
    return MUSE_TAG_SLOTS[key] || MUSE_TAG_SLOTS[key.replace(/／/g, "/")] || MUSE_TAG_SLOTS[key.replace(/\//g, "／")] || null;
}

/**
 * 长视频脚本「被压成一行」的还原（第五 / 第六套共用）。
 *
 * 为什么会压平：这两套的格式段要求「整表仍然是一张表」，模型最省事的做法是吐 **Markdown 管道表格**，
 * 而管道表格的单元格不能换行 —— 于是 `### 视频一（10秒） 文生视频，16:9… 角色设定：… 时间轴：…`
 * 全挤在一行里。内容一个字没少，用户看到的却是「专属模板没生效」：标题、五段、逐秒条目糊成一串。
 * （2026-11-05 晚用户报障，回归点就是上一版格式段第一句把「JSON 或 Markdown 表格」并列写出。）
 *
 * 这里只做一件事：在**已知段名前面**补换行，不新增 / 删除任何字符。
 * 判据：必须有一行同时命中 ≥2 个段名（确实被压平了才动手）→ 已经分好行的文本一个字节都不改，幂等。
 */
export function reflowLongVideoScript(text: unknown, kind: "muse" | "ghost" | "director" | "moman" | "mashu"): string {
    let raw = String(text ?? "");
    if (!raw.trim()) return raw;
    /**
     * 另一种「看着像没适配」：模型在 JSON 字符串里把换行**双转义**了（`\\n`），
     * 解析完拿到的是字面量 `\n` 两个字符，表格里就是一行带满 `\n` 的流水句。
     * 判据：真换行 0 个且有字面量（一定是转义了），或真换行 <2 而字面量 ≥3（压平的老情形）。
     */
    const realBreaks = (raw.match(/\n/g) || []).length;
    const literalBreaks = (raw.match(/\\n/g) || []).length;
    if ((literalBreaks >= 1 && realBreaks === 0) || (realBreaks < 2 && literalBreaks >= 3)) {
        raw = raw.replace(/\\r\\n|\\n/g, "\n").replace(/\\t/g, " ");
    }
    /**
     * `after: true` = 这个段名**独占一行**（`【全片光影与空气】` / `————————————`），
     * 否则只要求在它前面断开。用户实样里三块标签都是单独一行、正文另起。
     */
    const rules: Array<{ re: RegExp; after?: boolean }> =
        kind === "muse"
            ? [
                  { re: /###\s*视频\s*[0-9０-９一二三四五六七八九十]/g },
                  // `参考生视频，…` 是现在的口径；`文生视频，…` 留着认旧输出（模型 / 旧源稿还在写），
                  // 归一函数 `normalizeMuseReferenceScript` 会把它们改成「参考生视频」。
                  { re: /参考生视频\s*[，,]/g },
                  { re: /文生视频\s*[，,]/g },
                  // `角色设定：…` 现在要被整行删掉，但先得分出来才能删干净（压平时它粘在上一段尾巴上）。
                  { re: /角色设定\s*[：:]/g },
                  { re: /共享环境与光线\s*[：:]/g },
                  { re: /时间轴\s*[：:]/g },
                  { re: /Negative prompt\s*[：:]/gi },
                  { re: /镜头以固定机位为主/g },
              ]
            : kind === "director"
              ? [
                    // 第四套八行块：`- **时长：**…` —— 压平时这八行会粘成一行。
                    { re: /-\s*\*\*/g },
                    { re: /【禁止项】/g, after: true },
                    { re: /【强制声明】/g, after: true },
                ]
              : kind === "moman"
                ? [
                      // 第七套没有段标题，唯一的分段依据就是时间码段落（见下面的 itemPattern）。
                  ]
                : kind === "mashu"
                  ? [
                        // 第八套：`### 【分镜组N】（0—15秒）` 独占一行，组级四块与镜内十块各占一行，
                        // 逐镜标题 `镜头 1:` 与四行头也在前面断开。
                        { re: /###\s*【分镜组/g },
                        { re: /【人物年龄与真人声音锚定】/g, after: true },
                        { re: /【核心静态画面】/g, after: true },
                        { re: /【全局光影与空气】/g, after: true },
                        { re: /【导演与场次参考】/g, after: true },
                        { re: /镜头\s*[0-9０-９一二三四五六七八九十]+\s*[：:]/g },
                        { re: /持续时间\s*[：:]/g },
                        { re: /景别与运镜\s*[：:]/g },
                        { re: /场景与配音\s*[：:]/g },
                        { re: /【场景名称】/g, after: true },
                        { re: /【光影设定】/g, after: true },
                        { re: /【场景状态】/g, after: true },
                        { re: /【画面动作】/g, after: true },
                        { re: /【光影与空气】/g, after: true },
                        { re: /【说话状态】/g, after: true },
                        { re: /【原文台词】/g, after: true },
                        { re: /【配音执行稿】/g, after: true },
                        { re: /【发声节拍】/g, after: true },
                        { re: /【配音指令】/g, after: true },
                        { re: /\[环境音效\s*\(SFX\)/gi },
                    ]
                  : [
                    { re: /[—―﹣－─━﹘]{4,}/g, after: true },
                    { re: /镜头\s*[0-9０-９一二三四五六七八九十]+\s*[｜|]\s*\d/g },
                    { re: /【全片光影与空气】/g, after: true },
                    { re: /【声音】/g, after: true },
                    { re: /【结束连续性】/g, after: true },
                ];
    /** 时间轴条目：`- 0—1.2 秒：…`（muse）/ `25.00—26.20秒：`（ghost）/ `0.00—1.50：…`（moman）。都要求带冒号。 */
    const itemPattern =
        kind === "muse"
            ? /-\s*\d+(?:\.\d+)?\s*[—–\-~～至]\s*\d+(?:\.\d+)?\s*秒\s*[：:]/g
            : kind === "ghost"
              ? /\d+(?:\.\d+)?\s*[—–\-~～至]\s*\d+(?:\.\d+)?\s*秒\s*[：:]/g
              : kind === "moman"
                ? /\d+(?:\.\d+)?\s*[—–\-~～至]\s*\d+(?:\.\d+)?\s*(?:秒|s)?\s*[：:]/gi
                : null;
    const breakRules = itemPattern ? [...rules, { re: itemPattern }] : rules;
    const lines = raw.split(/\r?\n/);
    const flattened = lines.some((line) => breakRules.reduce((count, rule) => count + (line.match(rule.re)?.length || 0), 0) >= 2);
    if (!flattened) return raw;
    const reflowed = lines
        .map((line) => {
            let next = line;
            for (const rule of breakRules) next = next.replace(rule.re, (matched) => (rule.after ? `\n${matched}\n` : `\n${matched}`));
            return next;
        })
        .join("\n");
    return reflowed.replace(/\n{2,}/g, "\n").replace(/^\n+|\n+$/g, "");
}

/**
 * 这一列已经是长视频脚本（有 `### 视频…`，或「开头那句 + `时间轴：`」都在）→ 不许再改写。
 *
 * ⚠️ 参考生视频口径后开头是 `参考生视频，`；`文生视频，` / `角色设定：` 留着认旧输出，
 * 否则「模型自己写对的脚本」会被判成标签块、被二次重组。
 */
function looksLikeMuseScript(text: string): boolean {
    return /###\s*视频/.test(text) || (/时间轴\s*[：:]/.test(text) && /(?:参考生视频|文生视频|角色设定)\s*[，,：:]/.test(text));
}

/**
 * 第五套口径 = **参考生视频**（用户 2026-11-06：已经给了设定图，不需要角色设定描述）。
 *
 * 这一列里两样东西必须清掉：
 *  ① 首句的「文生视频」→「参考生视频」（模型、旧模版、用户自己的词库都可能还写着「文生视频」）；
 *  ② 整段 `角色设定：…`（含 `人物设定：…` 写法）—— 重复描写长相 / 服装只会和参考图打架。
 *
 * 为什么必须在**收敛函数里**做、而不是只改提示词模板：模型经常「写对了一半」——
 * `### 视频N（X秒）` 有、`时间轴：` 有，`looksLikeMuseScript` 就判「已合规」直接放过，
 * 于是视频列里照样留着「文生视频」和角色长相描述，用户看到的还是文生视频那套。
 * 幂等：合规文本原样返回。
 */
function normalizeMuseReferenceScript(text: unknown): string {
    let value = String(text ?? "");
    if (!value.trim()) return value;
    // ① 角色设定段：先按「整行」删（reflow 之后基本都在行首），再兜底处理粘在上一段尾巴上的情形。
    value = value
        .replace(/(?:^|\n)[ \t]*(?:[-*•][ \t]*)?(?:角色设定|人物设定)[ \t]*[：:][^\n]*/g, "")
        .replace(/(?:角色设定|人物设定)\s*[：:][\s\S]*?(?=\n?[ \t]*(?:共享环境与光线|时间轴|Negative prompt)\s*[：:]|$)/g, "");
    // ② 「文生视频」→「参考生视频」；替换结果不含原串，天然幂等。
    value = value.replace(/文生视频/g, "参考生视频");
    return value.replace(/\n{3,}/g, "\n\n").replace(/^\n+|\n+$/g, "");
}

/**
 * 标签名按**长度倒序**拼成一条正则：`人物动作与表演` 必须优先于 `人物动作` 命中，
 * 否则 `人物动作与表演：翻蛋` 会被切成 `人物动作`+`与表演：翻蛋`。
 */
const MUSE_LABEL_PATTERN = new RegExp(
    `[\\s\\-*·•#>—–；;/、，,]*[【\\[]?(?:\\*\\*)?(${Object.keys(MUSE_TAG_SLOTS)
        .sort((a, b) => b.length - a.length)
        .map((key) => key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
        .join("|")})(?:\\*\\*)?[】\\]]?\\s*[：:]`,
    "gi",
);

/**
 * 从标签块里抽语义槽；命中标签少于 4 个就当「不是标签块」，返回 null。
 *
 * ⚠️ **不能只按换行切**（2026-11-05 晚用户第二次报障的真因）：八段块一旦落进 Markdown
 * 表格单元格，换行会被压掉，整块变成一行 ——
 * `- **景别**：中景 - **摄影机参数**：… - **负面**：…`。
 * 旧实现逐行 split，一行里 8 个标签只算 1 次命中（`parseMuseTagSlots` 直接返回 null），
 * 收敛函数就把这一行原样留在视频列里，用户看到的就是「第五套的适配逻辑根本没跑」。
 * 现在改成**按标签名本身切**：换行块、`-`/`/`/`；` 分隔的压平行、`【景别】` 写法都走同一条路。
 */
function parseMuseTagSlots(text: string): Partial<Record<MuseSlot, string>> | null {
    const raw = String(text || "");
    if (!raw.trim()) return null;
    // 已经是合规长视频脚本（`### 视频…`，或开头 `参考生视频 / 文生视频 / 角色设定` + `时间轴：`）→ 不是标签块，别把它的段落名当标签。
    if (looksLikeMuseScript(raw)) return null;
    const matches = Array.from(raw.matchAll(MUSE_LABEL_PATTERN));
    if (matches.length < 4) return null;
    const slots: Partial<Record<MuseSlot, string>> = {};
    let hits = 0;
    for (let index = 0; index < matches.length; index += 1) {
        const match = matches[index];
        const slot = museSlotOf(match[1]);
        if (!slot) continue;
        const start = (match.index ?? 0) + match[0].length;
        const end = index + 1 < matches.length ? matches[index + 1].index ?? raw.length : raw.length;
        // 值：从标签冒号之后切到下一个标签之前；顺手剥掉压平时遗留的分隔符与粗体尾巴。
        const value = raw
            .slice(start, end)
            .replace(/^[\s；;，,、*·•]+|[\s；;，,、*·•]+$/g, "")
            .trim();
        hits += 1;
        slots[slot] = [slots[slot], value].filter(Boolean).join(" ");
    }
    return hits >= 4 ? slots : null;
}

/** 压成一句（去换行、去重复标点、去末尾句号）。 */
function museOneLine(value: unknown): string {
    return String(value ?? "")
        .replace(/\s*\n+\s*/g, " ")
        .replace(/\s{2,}/g, " ")
        .replace(/^[\s。；;，,、]+|[\s。；;，,、]+$/g, "")
        .trim();
}

/** 从一段文字里挑出讲「光 / 明暗」的句子 —— 用来填 `共享环境与光线`。 */
function museLightSentences(...values: unknown[]): string {
    const text = values.map((value) => museOneLine(value)).filter(Boolean).join("。");
    if (!text) return "";
    // 按逗号 / 分号 / 句号切成小句再挑 —— 整句里往往只有半句在讲光（"全程固定…；右侧门光方向稳定"）。
    const picked = text
        .split(/[，,；;。]/)
        .map((item) => item.trim())
        .filter((item) => item && /光|亮|暗|影|色温|逆光|顺光|顶光|反光/.test(item));
    return picked.join("；");
}

/**
 * 把「0—1.2秒…1.2—2.2秒…」切成时间轴条目。
 *
 * ⚠️ 不能用 `split(/(?=时间码)/)` —— 零宽 lookahead 的切点会在小数点后断开
 * （`1.2—2.2秒` 被切成 `1.` + `2—2.2秒`）。改成先用 `matchAll` 把时间码的**位置**全找出来，
 * 再按位置切片，一个字都不会丢。
 */
function museTimelineItems(text: unknown, duration: number): string[] {
    const value = museOneLine(text);
    if (!value) return [];
    const pattern = /\d+(?:\.\d+)?\s*[—–\-~～至]\s*\d+(?:\.\d+)?\s*秒/g;
    const matches = Array.from(value.matchAll(pattern));
    if (matches.length <= 1) return [`- 0—${duration} 秒：${value}`];
    const items: string[] = [];
    for (let index = 0; index < matches.length; index += 1) {
        const match = matches[index];
        const start = match.index ?? 0;
        const end = index + 1 < matches.length ? matches[index + 1].index ?? value.length : value.length;
        const body = value.slice(start, end).trim().replace(/^[，,、。；;]\s*/, "");
        if (!body) continue;
        // 时间码本身规范成「0—1.2 秒：」（原样是「0—1.2秒母亲左手…」）。
        const normalized = body.replace(
            /^(\d+(?:\.\d+)?)\s*[—–\-~～至]\s*(\d+(?:\.\d+)?)\s*秒\s*[：:]?\s*/,
            (_all, from, to) => `${from}—${to} 秒：`,
        );
        items.push(`- ${normalized}`);
    }
    return items.length ? items : [`- 0—${duration} 秒：${value}`];
}

/** 镜号 → 中文数字标签（用户实样写的是 `### 视频一（10秒）`，不是 `视频1`）。 */
function museShotNoLabel(shotNo: number): string {
    const n = Math.max(1, Math.round(Number(shotNo) || 1));
    const digits = ["零", "一", "二", "三", "四", "五", "六", "七", "八", "九"];
    if (n < 10) return digits[n];
    if (n < 20) return `十${n % 10 ? digits[n % 10] : ""}`;
    if (n < 100) return `${digits[Math.floor(n / 10)]}十${n % 10 ? digits[n % 10] : ""}`;
    return String(n);
}

/**
 * 标签块 → 长视频脚本（第五套的唯一合法形态，见 `STORY_SCRIPT_MUSE_VIDEO_FORMAT`）。
 *
 * ⚠️ 2026-11-06 口径变更：这一套是**参考生视频**（用户已经给了设定图）→
 * 首句写「参考生视频，…，人物与场景以已给的设定图 / 首帧参考图为准」，
 * 并且**不再生成 `角色设定：` 段**（人物外形由参考图决定，重复描写会和图打架）。
 * 所以这里既不需要 `cast` 入参，也不能拿「画面内容」里的外貌小句顶上去。
 */
function buildMuseScriptFromSlots(
    slots: Partial<Record<MuseSlot, string>>,
    duration: number,
    shotNo: number,
): string {
    const dur = Math.max(1, Math.round(duration) || 10);
    // `[时长：5s]` / `[时长：5秒]` 两种写法都要剥掉（用户实样写的是 `5s`）；剥完顺手收一下重复标点。
    const camera = museOneLine(slots.camera)
        .replace(/\[?\s*时长\s*[：:]\s*\d+(?:\.\d+)?\s*(?:秒|s)?\s*\]?/gi, "")
        .replace(/[，,]{2,}/g, "，")
        .replace(/^[，,、\s]+|[，,、\s]+$/g, "")
        .trim();
    const composition = museOneLine(slots.composition);
    const shotSize = museOneLine(slots.shot);
    const content = museOneLine(slots.content);
    const negative = museOneLine(slots.negative) || "不出现多余人物，不出现字幕、水印、Logo。";
    // 画幅优先取模型自己写的（16:9 / 9:16 / 2.39:1 …），没有就按默认 16:9 横屏。
    const ratio = `${camera} ${composition}`.match(/\b(16:9|9:16|4:3|3:4|21:9|1:1|2\.39:1)\b/)?.[1] || "16:9";
    const orientation = /^(9:16|3:4|1:1)$/.test(ratio) ? "竖屏" : "横屏";
    /** 第一句：**参考生视频** + 画幅 + 时长 + 人物外形以设定图为准 + 这一镜的景别/机位。 */
    const opening = [`参考生视频，${ratio} ${orientation}，时长 ${dur} 秒，人物与场景以已给的设定图 / 首帧参考图为准`, shotSize ? `画面为${shotSize}` : "", camera, composition ? `构图：${composition}` : ""]
        .filter(Boolean)
        .join("。");
    /** 共享环境与光线：优先从摄影机参数 / 运镜 / 画面内容里挑讲光的句子（内容里常写「清晨侧逆光」）。 */
    const light = museLightSentences(slots.camera, slots.movement, slots.composition, slots.content) || "环境光方向保持不变，人物面部与手部细节清楚，背景不出现光线突变";
    /** 时间轴：动作段里的时间码就是天然的分镜节拍。 */
    const timeline = museTimelineItems(slots.action, dur);
    /**
     * 台词从**动作槽**里抽（用户实样：台词写在「人物动作与表演」里，`开始说"明儿也煎一个，别光喝粥。"`），
     * 声音槽里的引号多半是**语气描述**（`母亲的"哎"比前面略轻`），不是台词本身 —— 别混为一谈。
     */
    const dialogueFrom = (raw: string) =>
        (raw.match(/[说喊问答叫唤应][：:]?\s*[“"'‘]([^“”"'’\n]{1,120})[”"'’]/g) || [])
            .map((item) => item.replace(/^[说喊问答叫唤应][：:]?\s*[“"'‘]/, "").replace(/[”"'’]$/, ""))
            .join(" ");
    const quoted = dialogueFrom(museOneLine(slots.action)) || dialogueFrom(museOneLine(slots.sound));
    /**
     * 环境音：声音槽去掉**台词**片段（`说"…"`）、去掉开头的「保留」（下面那句会自己补「保留」二字）。
     * ⚠️ 只删「动词+引号」那种真台词；`母亲的"哎"比前面略轻` 这种**语气描述**里的引号要留着内容
     * （否则会留下「母亲的 比前面略轻」这种断句）。
     */
    const ambience = museOneLine(slots.sound)
        .replace(/[说喊问答叫唤应][：:]?\s*[“"'‘][^“”"'’\n]{1,120}[”"'’]/g, " ")
        .replace(/[“"'‘]([^“”"'’\n]{1,120})[”"'’]/g, "$1")
        .replace(/^(保留|要有|加入)/, "")
        .replace(/[，,]{2,}/g, "，")
        .replace(/\s{2,}/g, " ")
        .trim();
    const tail = [
        "镜头以固定机位为主，动作真实连贯，不快速跳切，不把多个动作压缩成夸张表演。",
        ambience ? `保留${ambience}，不加音乐、旁白或煽情音效。` : "保留现场环境音，不加音乐、旁白或煽情音效。",
        "人物身份、服装、道具数量与位置与参考图保持一致。",
    ].join("");
    const timelineLines = timeline.length ? timeline : [`- 0—${dur} 秒：${museOneLine(slots.action) || "按本镜动作完成表演"}`];
    /**
     * 台词：动作槽里已经**内嵌**了（`开始说"明儿…"`）→ 不再重复追加；
     * 只有时间轴里完全没有引号台词时，才把抽出来的台词补到最后一条后面。
     */
    if (quoted && !/[“"'‘][^”"'’\n]{1,120}[”"'’]/.test(timelineLines.join("\n"))) {
        const last = timelineLines[timelineLines.length - 1];
        timelineLines[timelineLines.length - 1] = `${last.replace(/[。；;]\s*$/, "")}；台词：“${quoted}”。`;
    }
    return [
        `### 视频${museShotNoLabel(shotNo)}（${dur}秒）`,
        `${opening}。${content ? `${content}。` : ""}`,
        `共享环境与光线：${light}。`,
        "时间轴：",
        ...timelineLines,
        tail,
        `Negative prompt：${negative}`,
    ].join("\n");
}

/**
 * 第五套（muse）整表后处理：`video_motion_prompt` 必须是**一整段合规的长视频脚本**。
 *
 * 幂等（合规就原样返回）、只在该预设真有这一列时生效；其它方案完全不受影响。
 *
 * 2026-11-05 晚第二次报障补齐的三种「适配逻辑没跑」情形：
 *  ① 八段块被压成**一行**（表格单元格装不下换行）→ 旧实现逐行切，只算 1 个标签命中而整块放过；
 *  ② 整段 muse 脚本被写进了 **`shot_prompt` 列**、视频列空着 → 以前直接 return row，视频列一直空；
 *  ③ 视频列空着、但本镜的行内语义素材齐全 → 以前留着空列，视频节点只能拼一句上下文。
 * 三种都在这里收敛，模型照不照格式都不影响表格里看到的形态。
 *
 * 2026-11-11 第三轮报障补的 ④（用户原话：「有几个镜头的视频运动提示词是空的，或者内容很少」）：
 * 以前判「合规」用的是 `looksLikeMuseScript`——**只要出现 `### 视频` 就放过**。模型偷懒写
 * `### 视频三（15秒）` 加一句话（没有 `共享环境与光线` / `时间轴` / `Negative prompt`）时，
 * 它照样判合规，于是那段 30 字原样留在表里；写成语义无关的散文时更救不回来（`parseMuseTagSlots`
 * 认不出标签就 return）。现在改成「**五段齐 + 长度过线**」才算写完，不达标就走确定性重建
 * （与第八套 ④ 同一口径，见 `buildMashuGroupScriptFromRow`）。
 */
export function normalizeStoryScriptMuseRows(rows: readonly StoryScriptRow[], preset?: StoryScriptPresetId | string | null): StoryScriptRow[] {
    if (!rows?.length) return rows as StoryScriptRow[];
    const columns = getStoryScriptColumns(preset);
    if (!columns.some((column) => column.key === "video_motion_prompt")) return rows as StoryScriptRow[];
    return rows.map((row, index) => {
        const shotNo = Number(row.shot_no) || index + 1;
        const seconds = Math.max(1, Math.round(Number(row.duration) || 0) || STORY_SCRIPT_SEGMENT_TARGET_SECONDS);
        const rawText = String(row.video_motion_prompt ?? "");
        if (!rawText.trim()) {
            /**
             * 视频列空：先看是不是被写到了 `shot_prompt` 列（模型把这一列当成「分镜提示词」很常见），
             * 再退一步用本镜其它列（景别 / 画面描述 / 角色动作 / 音效）拼一段 —— 有素材才拼，不造空壳。
             */
            const relocated = relocateMuseScriptFromRow(row);
            if (relocated) return relocated;
            const composed = composeMuseScriptFromRow(row, shotNo, seconds);
            return composed ? { ...row, video_motion_prompt: composed } : row;
        }
        /**
         * 先还原「被压成一行」的脚本：模型把多行塞进 Markdown 表格单元格 / JSON 单行字符串时，
         * `### 视频一（10秒）` 还在，只要判据松就会「已经合规」直接放过 ——
         * 用户看到的却是一行流水句，等于专属格式没生效。reflow 幂等，已分行的原样返回。
         * 再统一成**参考生视频**口径：`文生视频` → `参考生视频`、整段删掉 `角色设定：`（幂等）。
         */
        const text = normalizeMuseReferenceScript(reflowLongVideoScript(rawText, "muse"));
        if (isCompleteMuseScript(text)) return text === rawText ? row : { ...row, video_motion_prompt: text };
        /**
         * ④ 写了但没写够：先看是不是八段标签块（模型退回旧写法），能拆出语义槽就按槽重组成完整脚本；
         * 拆不出来（只有标题 + 一句散文 / 只剩时间轴）就把这句散文当素材，连同这一行其它列重建。
         */
        const slots = parseMuseTagSlots(text);
        /**
         * 八段块里常有一两格写得极短（`人物动作：抬头`）：时间轴靠它切就会只有一条四个字的条目。
         * 所以槽值太短时用这一行同类列补，补完再交给 `buildMuseScriptFromSlots` 组装。
         */
        const mergedSlots = slots
            ? {
                  ...slots,
                  content: mergeMuseSlotText(slots.content, 8, [row.visual_description, row.key_visual]),
                  action: museActionWithinShot(mergeMuseSlotText(slots.action, 12, [row.character_action, row.blocking]), seconds),
                  sound: mergeMuseSlotText(slots.sound, 4, [row.sound, row.dialogue]),
              }
            : null;
        const rebuilt = mergedSlots
            ? buildMuseScriptFromSlots(mergedSlots, seconds, shotNo)
            : composeMuseScriptFromRow(row, shotNo, seconds, text);
        if (rebuilt) return { ...row, video_motion_prompt: rebuilt };
        return text === rawText ? row : { ...row, video_motion_prompt: text };
    });
}

/** 视频列「写了但没写够」的下限：一份四段齐的脚本不可能短于这个长度（重建结果约 300~400 字）。 */
const MUSE_MIN_SCRIPT_LENGTH = 150;

/**
 * 是不是一份**写完的**第五套脚本：四段齐（`### 视频N（X秒）` / `参考生视频，…` / `共享环境与光线：` /
 * `时间轴：` + 条目 / `Negative prompt：`）且长度过线。
 *
 * ⚠️ 别退回 `looksLikeMuseScript`（只要 `### 视频` 就真）——那条判据的用途是「这是不是长视频脚本形态」，
 * 用来判「写没写完」会把模型的半成品全部放过（2026-11-11 报障的真因）。
 */
function isCompleteMuseScript(text: unknown): boolean {
    const value = String(text ?? "");
    if (value.trim().length < MUSE_MIN_SCRIPT_LENGTH) return false;
    if (!/###\s*视频/.test(value)) return false;
    if (!/(?:参考生视频|文生视频)\s*[，,]/.test(value)) return false;
    if (!/共享环境与光线\s*[：:]/.test(value)) return false;
    if (!/Negative\s*prompt\s*[：:]/i.test(value)) return false;
    const timeline = value.split(/时间轴\s*[：:]/)[1] || "";
    if (!timeline.trim()) return false;
    return /\d+(?:\.\d+)?\s*[—–\-~～至]\s*\d+(?:\.\d+)?/.test(timeline) || timeline.trim().length >= 12;
}

/**
 * 行内动作的时间码如果**超出本镜时长**（改分段 / 合并后最常见：15 秒的动作用在 4 秒的镜上），
 * 重建时把时间码抹掉，交给 `buildMuseScriptFromSlots` 用「0—时长」整段兜住 ——
 * 否则会写出 `10—15 秒` 这种根本不在这一镜里的条目。
 */
function museActionWithinShot(action: string, duration: number): string {
    const value = museOneLine(action);
    if (!value) return "";
    const ends = Array.from(value.matchAll(/\d+(?:\.\d+)?\s*[—–\-~～至]\s*(\d+(?:\.\d+)?)\s*秒?/g)).map((match) => Number(match[1]));
    if (!ends.length || Math.max(...ends) <= duration + 0.5) return value;
    return value
        .replace(/\d+(?:\.\d+)?\s*[—–\-~～至]\s*\d+(?:\.\d+)?\s*秒\s*[：:]?\s*/g, "")
        .replace(/\s{2,}/g, " ")
        .trim();
}

/**
 * 八段块的某一格太短（`人物动作：抬头`）时，用这一行同类列补上 —— 否则按槽组装出来的
 * 时间轴只有一条四个字的条目，用户看到的仍是「内容很少」。
 * 判据是**长度**而不是空/非空：模型经常填了但只填两三个字。
 */
function mergeMuseSlotText(slotValue: unknown, minLength: number, rowValues: readonly unknown[]): string {
    const own = museOneLine(slotValue);
    if (own.length >= minLength) return own;
    return museOneLine([own, ...rowValues.map((value) => museOneLine(value))].filter(Boolean).join("；"));
}

/**
 * 模型写的那半句话 → 能当「画面内容」的素材。
 *
 * ⚠️ 只取 `时间轴：` **之前**、`Negative prompt` 之前的部分：`时间轴` 的条目要靠行内的动作列重排，
 * 结尾那句固定话术与负面段也不是画面内容。把它们一起塞进 content 会得到一行又长又乱的第二段
 * （而且那行里同时出现两个段名，`reflowLongVideoScript` 会再分一次行 —— 归一就不幂等了）。
 */
function museSalvageBody(text: unknown): string {
    const raw = String(text ?? "");
    if (!raw.trim()) return "";
    const head = raw.split(/时间轴\s*[：:]/)[0].replace(/Negative\s*prompt\s*[：:][\s\S]*$/i, " ");
    return museOneLine(
        head
            .replace(/^#{1,6}\s*视频[^\n]*/gm, " ")
            .replace(/共享环境与光线\s*[：:]/gi, " ")
            .replace(/^\s*(?:参考生视频|文生视频)\s*[，,]\s*/i, " ")
            .replace(/\b\d{1,2}:\d{1,2}\b\s*(?:竖屏|横屏)?\s*[，,]?/g, " ")
            .replace(/时长\s*\d+(?:\.\d+)?\s*秒\s*[，,]?/g, " ")
            .replace(/人物与场景以已给的设定图\s*\/\s*首帧参考图为准\s*[，,。]?/g, " ")
            .replace(/镜头以固定机位为主[^。]*。/g, " "),
    );
}

/** `shot_prompt` 里整段都是长视频脚本（模型写错列）→ 挪到视频列，并把分镜列清空。 */
function relocateMuseScriptFromRow(row: StoryScriptRow): StoryScriptRow | null {
    const shotText = String(row.shot_prompt ?? "");
    if (!/^\s*###\s*视频/.test(shotText)) return null;
    const text = normalizeMuseReferenceScript(reflowLongVideoScript(shotText, "muse"));
    if (!looksLikeMuseScript(text)) return null;
    return { ...row, video_motion_prompt: text, shot_prompt: "" };
}

/**
 * 视频列空 / 没写够时，用本镜已有的语义列拼一段长视频脚本。
 * 判据很紧：至少要有画面描述或角色动作（含模型自己那句半成品），否则返回 null（不拿空行造垃圾）。
 */
function composeMuseScriptFromRow(row: StoryScriptRow, shotNo: number, seconds?: number, extra?: unknown): string | null {
    const duration = Math.max(1, Math.round(Number(seconds) || Number(row?.duration) || 0) || STORY_SCRIPT_SEGMENT_TARGET_SECONDS);
    const salvage = museSalvageBody(extra);
    const rowContent = museOneLine([row.visual_description, row.key_visual, row.lighting_mood].filter(Boolean).join("；"));
    const rowAction = museOneLine([row.character_action, row.blocking].filter(Boolean).join("；"));
    const content = rowContent || salvage;
    const action = rowAction || salvage;
    if (!content && !action) return null;
    const sound = museOneLine([row.sound, row.dialogue].filter(Boolean).join("；"));
    return buildMuseScriptFromSlots(
        { shot: museOneLine(row.shot), content, action: museActionWithinShot(action, duration), sound },
        duration,
        shotNo,
    );
}

/* ── 第五套（muse）源内容识别：`### 视频一（10秒）` 整段 → 视频运动提示词列 ───────────────
 *
 * 用户 2026-11-05 原话：「当使用第 5 套执行方案时，视频运动提示词需要识别下列该内容并填入」，
 * 给的样例就是 `### 视频一（10秒）` + 参考生视频 / 共享环境与光线 / 时间轴 / Negative prompt
 * （样例原写作「文生视频 / 角色设定」，2026-11-06 用户改成参考生视频口径，源稿里那两样会在
 * `normalizeMuseReferenceScript` 里统一清掉）。
 *
 * 为什么必须**独立开一条通道**（不能靠模版覆盖层）：
 *  ① 模版覆盖层的判据是「`- **标签**：值` 的字段块」，而这一段是**散文正文**（没有任何标签），
 *    走那条路会被判成「不是模版块」直接丢掉；
 *  ② 段标题 `### 视频一（10秒）` 会被模版解析当成「不认识的 `#` 标题」跳过。
 * 这一条通道只认「视频段标题 + 整段正文」，与模版通道互不干扰，两边同时在场也不会打架。
 */

/** 中文数字 → 阿拉伯数字（只到 99，够镜号用）。 */
function museCnNumber(text: string): number {
    const map: Record<string, number> = { 零: 0, 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
    const value = String(text || "").trim();
    if (!value) return 0;
    if (/^\d+$/.test(value)) return Number(value);
    if (value === "十") return 10;
    if (value.includes("十")) {
        const [head, tail] = value.split("十");
        const high = head ? map[head] ?? 0 : 1;
        const low = tail ? map[tail] ?? 0 : 0;
        return high * 10 + low;
    }
    return map[value] ?? 0;
}

/** 源内容里的长视频段：`### 视频一（10秒）` 起，到下一个标题 / 分隔线前止。 */
export function extractMuseVideoScriptBlocks(sourceText: string): Array<{ shotNo: number; seconds: number; text: string }> {
    const lines = String(sourceText || "").split(/\r?\n/);
    const blocks: Array<{ shotNo: number; seconds: number; text: string }> = [];
    let current: { shotNo: number; seconds: number; lines: string[] } | null = null;
    const flush = () => {
        if (current) blocks.push({ shotNo: current.shotNo, seconds: current.seconds, text: current.lines.join("\n").trim() });
        current = null;
    };
    const heading = /^\s{0,3}#{1,6}\s*视频\s*([0-9０-９一二三四五六七八九十]+)\s*(?:[（(]\s*(\d+(?:\.\d+)?)\s*秒?\s*[)）])?\s*$/;
    for (const line of lines) {
        const matched = line.match(heading);
        if (matched) {
            flush();
            current = { shotNo: museCnNumber(matched[1]), seconds: Number(matched[2]) || 0, lines: [line.trim()] };
            continue;
        }
        if (!current) continue;
        // 碰到**别的**标题或水平分隔线 → 本段结束（视频段之间常用 `---` 分隔）。
        if (/^\s{0,3}#{1,6}\s+\S/.test(line) || /^\s*[-*_]{3,}\s*$/.test(line)) {
            flush();
            continue;
        }
        current.lines.push(line);
    }
    flush();
    return blocks.filter((block) => block.shotNo > 0 && block.text);
}

/**
 * 第五套：把源内容里的整段长视频脚本按镜号填进 `video_motion_prompt` 列。
 *
 * 判定「模型已经写对了就不动」：那一列本身已经是长视频脚本（`### 视频…`，或开头那句 + `时间轴：`）时，
 * 保留模型写的（它可能结合了本镜的资产信息）；否则用源内容整段覆盖。
 * 覆盖进来的文本也要过一遍 `normalizeMuseReferenceScript`（源稿里常写着「文生视频 / 角色设定」）。
 */
export function applyMuseVideoScriptOverlay(
    rows: readonly StoryScriptRow[],
    sourceText: string,
    preset?: StoryScriptPresetId | string | null,
): StoryScriptRow[] {
    if (!rows?.length) return rows as StoryScriptRow[];
    const columns = getStoryScriptColumns(preset);
    if (!columns.some((column) => column.key === "video_motion_prompt")) return rows as StoryScriptRow[];
    const blocks = extractMuseVideoScriptBlocks(sourceText);
    if (!blocks.length) return rows as StoryScriptRow[];
    const byShot = new Map<number, (typeof blocks)[number]>();
    for (const block of blocks) {
        // 同镜号出现多次 → 最后一个赢（用户可能贴了修订版）。
        byShot.set(block.shotNo, block);
    }
    return rows.map((row, index) => {
        const shotNo = Number(row.shot_no) || index + 1;
        const block = byShot.get(shotNo);
        if (!block) return row;
        const current = String(row.video_motion_prompt ?? "");
        if (looksLikeMuseScript(current)) return row;
        return { ...row, video_motion_prompt: normalizeMuseReferenceScript(reflowLongVideoScript(block.text, "muse")) };
    });
}

/**
 * 第六套（鬼怪 · 光影全流程）：源内容里的 `————————————` + `镜头N｜起—止秒` 整段。
 *
 * 与第五套的 `### 视频N（X秒）` 切法不同：
 *  - 标题前通常还有一条 `————` 分隔线，要一起带进正文（用户实样就是这么写的）；
 *  - 一镜一直吃到下一个镜头标题（或别的 `#` 标题），中间的逐秒条目 / `【】` 块都算本段；
 *  - 时间码是**全片累计秒**（`25.00—30.00秒`），别拿它当每镜时长。
 */
export function extractGhostVideoScriptBlocks(sourceText: string): Array<{ shotNo: number; seconds: number; text: string }> {
    const lines = String(sourceText || "").split(/\r?\n/);
    const blocks: Array<{ shotNo: number; seconds: number; text: string }> = [];
    let current: { shotNo: number; seconds: number; lines: string[] } | null = null;
    let pending: string[] = [];
    const flush = () => {
        if (current) blocks.push({ shotNo: current.shotNo, seconds: current.seconds, text: current.lines.join("\n").trim() });
        current = null;
    };
    /** `————————————`（全角破折号）或 `------------` 分隔线。 */
    const isDivider = (line: string) => /^[—―﹣－─━﹘\-_=]{4,}$/u.test(line.trim());
    /** `镜头八｜25.00—30.00秒` / `镜头 8|25.00-30.00秒` / `第八镜｜25—30秒`。 */
    const heading = /^\s*(?:镜头|第)\s*([0-9０-９一二三四五六七八九十]+)\s*(?:镜)?\s*[｜|]\s*(\d+(?:\.\d+)?)\s*[—–\-~～至]\s*(\d+(?:\.\d+)?)\s*秒?\s*$/;
    for (const line of lines) {
        if (isDivider(line)) {
            // 标题前的分隔线先攒着；段内的分隔线直接并进正文（用户格式里标题后还有一条）。
            if (current) current.lines.push(line.trim());
            else pending.push(line.trim());
            continue;
        }
        const matched = line.match(heading);
        if (matched) {
            flush();
            const start = Number(matched[2]) || 0;
            const end = Number(matched[3]) || 0;
            current = {
                shotNo: museCnNumber(matched[1]),
                seconds: Math.max(0, end - start),
                lines: [...pending, line.trim()],
            };
            pending = [];
            continue;
        }
        if (!current) {
            pending = [];
            continue;
        }
        // 别的 `#` 标题 → 本段结束（别把下一节说明吞进来）。
        if (/^\s{0,3}#{1,6}\s+\S/.test(line)) {
            flush();
            continue;
        }
        current.lines.push(line);
    }
    flush();
    return blocks.filter((block) => block.shotNo > 0 && block.text);
}

/** 那一列已经是第六套脚本 → 不动（幂等；模型可能结合了本镜资产信息，别盖掉）。 */
function looksLikeGhostScript(text: unknown): boolean {
    const value = String(text || "");
    return /【全片光影与空气】/.test(value) && /[—―﹣－─━﹘]{4,}|[｜|]/.test(value);
}

/**
 * 第六套：把源内容里的整段「光影全流程」脚本按镜号填进 `video_motion_prompt`。
 * 源内容没有这种段 / 该列已经写对时一个字节都不动。
 */
export function applyGhostVideoScriptOverlay(
    rows: readonly StoryScriptRow[],
    sourceText: string,
    preset?: StoryScriptPresetId | string | null,
): StoryScriptRow[] {
    if (!rows?.length) return rows as StoryScriptRow[];
    const columns = getStoryScriptColumns(preset);
    if (!columns.some((column) => column.key === "video_motion_prompt")) return rows as StoryScriptRow[];
    const blocks = extractGhostVideoScriptBlocks(sourceText);
    if (!blocks.length) return rows as StoryScriptRow[];
    const byShot = new Map<number, (typeof blocks)[number]>();
    // 同镜号出现多次 → 最后一个赢（用户可能贴了修订版）。
    for (const block of blocks) byShot.set(block.shotNo, block);
    return rows.map((row, index) => {
        const shotNo = Number(row.shot_no) || index + 1;
        const block = byShot.get(shotNo);
        if (!block) return row;
        const current = String(row.video_motion_prompt ?? "");
        if (looksLikeGhostScript(current)) return row;
        return { ...row, video_motion_prompt: block.text };
    });
}

/** 全片累计秒的统一写法（用户实样是两位小数：`25.00—30.00秒`）。 */
function ghostStamp(seconds: number): string {
    return Math.max(0, Number(seconds) || 0).toFixed(2);
}

/**
 * 标签块 / 一段散文 → 第六套的整段光影脚本（结构骨架）。
 *
 * 与第五套 `buildMuseScriptFromSlots` 的差别：时间码是**全片累计秒**（不是每镜从 0 开始），
 * 结尾是 `【全片光影与空气】` / `【声音】` / `【结束连续性】` 三块，没有 Negative prompt。
 * 只保证「结构一定是用户要的形状」，措辞尽量沿用模型给的信息 —— 不凭空编镜头内容。
 */
function buildGhostScriptFromSlots(
    slots: Partial<Record<MuseSlot, string>>,
    startSeconds: number,
    endSeconds: number,
    shotNo: number,
): string {
    const start = Math.max(0, Number(startSeconds) || 0);
    const end = Math.max(start + 1, Number(endSeconds) || start + 1);
    const duration = end - start;
    const stripDurationTag = (value: unknown) => museOneLine(value).replace(/\[?\s*时长\s*[：:]\s*\d+(?:\.\d+)?\s*(?:秒|s)?\s*\]?/gi, "").trim();
    const shotSize = stripDurationTag(slots.shot) || "中景";
    const camera = stripDurationTag(slots.camera);
    const movement = stripDurationTag(slots.movement);
    const composition = stripDurationTag(slots.composition);
    const content = stripDurationTag(slots.content);
    const action = stripDurationTag(slots.action);
    const sound = museOneLine(slots.sound);

    const shotLine = `${shotSize}${camera ? `，${camera}` : ""}${movement ? `，${movement}` : ""}。`.replace(/。。+$/, "。");
    /** `构图方式：对称构图` → 别写成「构图对称构图」。 */
    const pictureLine = `${content || "人物、道具与光位保持连续，画面不出现跳切"}${composition ? (composition.includes("构图") ? `；${composition}` : `；构图${composition}`) : ""}。`.replace(/。。+$/, "。");

    /** 动作槽里的时间码就是天然节拍；没有时间码就一条覆盖整镜（不许留空）。 */
    const beats = museTimelineItems(action || content, Math.round(duration));
    const items = beats.map((beat) => {
        const matched = beat.match(/^-\s*(\d+(?:\.\d+)?)\s*[—–\-~～至]\s*(\d+(?:\.\d+)?)\s*秒\s*[：:]\s*([\s\S]*)$/);
        if (!matched) {
            return `${ghostStamp(start)}—${ghostStamp(end)}秒：\n${museOneLine(String(beat).replace(/^-\s*/, "")) || "按本镜动作完成表演"}`;
        }
        const from = start + Math.min(Number(matched[1]) || 0, duration);
        const to = start + Math.min(Number(matched[2]) || duration, duration);
        return `${ghostStamp(from)}—${ghostStamp(Math.max(to, from + 0.1))}秒：\n${museOneLine(matched[3]) || "动作延续，不停顿"}。`;
    });
    if (!items.length) items.push(`${ghostStamp(start)}—${ghostStamp(end)}秒：\n按本镜动作完成表演，动作连贯不停顿。`);

    /**
     * 台词是**要保留的信息**，不能跟着标签一起剥掉：`母亲说“趁热吃”` → 声音块里只剩「保留油锅滋滋声」，
     * 台词却在 strip 时被抹掉了（用户实样要求台词出现在条目里，至少在声音块留一条）。
     */
    const spoken: string[] = [];
    const pullDialogue = (value: string) => {
        const found = value.match(/[说喊问答叫唤应][：:]?\s*[“"'‘]([^“”"'’\n]{1,120})[”"'’]/g) || [];
        for (const matched of found) {
            const line = matched.replace(/^[说喊问答叫唤应][：:]?\s*[“"'‘]/, "").replace(/[”"'’]$/, "").trim();
            if (line && !spoken.includes(line)) spoken.push(line);
        }
        return value.replace(/[^\s，,、。；;：:]{0,8}[说喊问答叫唤应][：:]?\s*[“"'‘][^“”"'’\n]{1,120}[”"'’]/g, " ");
    };
    const soundRest = pullDialogue(sound);
    pullDialogue(action);
    const ambience = soundRest
        .replace(/[“"'‘]([^“”"'’\n]{1,120})[”"'’]/g, "$1")
        .replace(/^(保留|要有|加入)/, "")
        .replace(/[，,]{2,}/g, "，")
        .replace(/\s{2,}/g, " ")
        .replace(/^[，,、\s]+|[，,、\s]+$/g, "")
        .trim();
    const dialogueLine = spoken.length ? `对白${spoken.map((line) => `“${line}”`).join("；")}，` : "";
    const lastBeat = items.length ? String(items[items.length - 1]).split("\n").pop() || "" : "";
    const light = museLightSentences(slots.camera, slots.movement, slots.composition, slots.content);

    return [
        "————————————",
        `镜头${museShotNoLabel(shotNo)}｜${ghostStamp(start)}—${ghostStamp(end)}秒`,
        shotLine,
        pictureLine,
        "————————————",
        ...items,
        "【全片光影与空气】",
        `${light || "光源位置与方向保持不变，室内外明暗关系连续，门光 / 火光范围稳定"}；人物停顿时背景不冻结，热气与风持续可见。`,
        "【声音】",
        `${ambience ? `保留${ambience}，` : "保留现场环境音，"}${dialogueLine}对白音量随距离变化；不加音乐、旁白、叹息与额外台词。`,
        "【结束连续性】",
        `${lastBeat ? `最后一个动作停在「${lastBeat.replace(/[。；;，,\s]+$/g, "")}」` : "人数、道具数量与位置保持到最后一帧"}；服装、车辆、食物状态与本镜开头一致。`,
    ].join("\n");
}

/**
 * 第六套（ghost）整表后处理：`video_motion_prompt` 必须收敛成
 * `———— / 镜头N｜起—止秒 / 逐秒条目 / 【全片光影与空气】/【声音】/【结束连续性】`。
 *
 * 为什么第五套有、第六套也必须补上：第五套有 `normalizeStoryScriptMuseRows` 兜底，
 * 模型退回八段标签块也能被重组成长视频脚本；第六套之前只有「源内容 overlay」，
 * 模型不听话 / 源内容模版把视频列盖成旧格式时，整列会原样留在那里 —— 用户看到的就是
 * 「第六套的专属格式没起作用」。
 *
 * 幂等：已经合规（含 `【全片光影与空气】`）的行只做「压平还原」，不改写内容。
 * 时间码按**全片累计秒**推进（前面各镜 duration 累加），与用户实样一致。
 */
export function normalizeStoryScriptGhostRows(rows: readonly StoryScriptRow[], preset?: StoryScriptPresetId | string | null): StoryScriptRow[] {
    if (!rows?.length) return rows as StoryScriptRow[];
    const columns = getStoryScriptColumns(preset);
    if (!columns.some((column) => column.key === "video_motion_prompt")) return rows as StoryScriptRow[];
    let cursor = 0;
    return rows.map((row, index) => {
        const duration = Math.max(1, Math.round(Number(row.duration) || 0) || 5);
        const start = cursor;
        const end = start + duration;
        cursor = end;
        const rawText = String(row.video_motion_prompt ?? "");
        if (!rawText.trim()) return row;
        const text = reflowLongVideoScript(rawText, "ghost");
        if (looksLikeGhostScript(text)) return text === rawText ? row : { ...row, video_motion_prompt: text };
        const slots = parseMuseTagSlots(text);
        const shotNo = Number(row.shot_no) || index + 1;
        return { ...row, video_motion_prompt: buildGhostScriptFromSlots(slots || {}, start, end, shotNo) };
    });
}

