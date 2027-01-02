export type Position = {
    x: number;
    y: number;
};

export type ViewportTransform = {
    x: number;
    y: number;
    k: number;
};

export enum CanvasNodeType {
    Image = "image",
    Text = "text",
    Config = "config",
    Video = "video",
    Audio = "audio",
    Group = "group",
    Director = "director",
    Chat = "chat",
    Annotate = "annotate",
    Marker = "marker",
    Merge = "merge",
    Script = "script",
    VideoMerge = "video-merge",
    ReverseVideo = "reverse-video",
    Mochiani = "mochiani",
    ProduceWorkflow = "produce-workflow",
    ProduceWorkflowHappywan = "produce-workflow-happywan",
    ProduceWorkflowLaoli = "produce-workflow-laoli",
    ProduceWorkflowFull = "produce-workflow-full",
    ProduceWorkflowZhiguai = "produce-workflow-zhiguai",
    ProduceWorkflowCaptain = "produce-workflow-captain",
    ProduceWorkflowOldx3d = "produce-workflow-oldx3d",
}

// Node types are open strings: built-ins use CanvasNodeType and plugins use "<pluginId>:<name>".
export type CanvasNodeTypeId = CanvasNodeType | (string & {});

export type CanvasNodeStatus = "idle" | "success" | "loading" | "error";
export type CanvasGenerationMode = "text" | "image" | "video" | "audio";
export type CanvasImageGenerationType = "generation" | "edit";

export type CanvasGridMeta = {
    groupId: string;
    row: number;
    column: number;
    rows: number;
    columns: number;
};

export type CanvasNodeImage = {
    id: string;
    status: CanvasNodeStatus;
    errorDetails?: string;
    /**
     * 单张历史版本「正在从本地库读字节」—— 刷新后 `blob:` URL 失效时的过渡态。
     *
     * 🔴 与节点级 `metadata.mediaRestoring` 同一口径，但作用在 `images[]` 的单张图上：
     * 主图好好的、只是某个历史版本的 `blob:` 死了，`status` 也会被写成 `loading`；
     * 不带这个标记的话，UI 会把它算成「生成中」（还会显示秒数），而这条路径没人收口，
     * 于是一刷新就永久转圈（2026-11-19 第二次反馈）。
     */
    mediaRestoring?: boolean;
    content: string;
    storageKey: string;
    /** Optional on-canvas preview; full `content` stays for export/edit. */
    thumbnailContent?: string;
    thumbnailStorageKey?: string;
    naturalWidth: number;
    naturalHeight: number;
    bytes: number;
    mimeType: string;
    /** Midjourney Imagine parent task id — used for manual Upscale (U1–U4). */
    midjourneyTaskId?: string;
    /** Midjourney tile index 1–4 when this image is a specific Imagine tile. */
    midjourneyIndex?: number;
};

/** Snapshot of an audio node's media fields so trim can be undone. */
export type CanvasAudioSnapshot = {
    content: string;
    storageKey?: string;
    mimeType?: string;
    bytes?: number;
    durationMs?: number;
};

export type CanvasAnnotationKind = "rect" | "ellipse" | "arrow" | "text";

export type CanvasAnnotationBase = {
    id: string;
    stroke: string;
    strokeWidth: number;
};

export type CanvasRectAnnotation = CanvasAnnotationBase & {
    kind: "rect";
    x: number;
    y: number;
    w: number;
    h: number;
};

export type CanvasEllipseAnnotation = CanvasAnnotationBase & {
    kind: "ellipse";
    x: number;
    y: number;
    w: number;
    h: number;
};

export type CanvasArrowAnnotation = CanvasAnnotationBase & {
    kind: "arrow";
    x1: number;
    y1: number;
    x2: number;
    y2: number;
};

export type CanvasTextAnnotation = CanvasAnnotationBase & {
    kind: "text";
    x: number;
    y: number;
    text: string;
    color: string;
    fontSize: number;
};

export type CanvasAnnotation = CanvasRectAnnotation | CanvasEllipseAnnotation | CanvasArrowAnnotation | CanvasTextAnnotation;

/**
 * 视频合并节点里的一段素材。
 *
 * 只记「哪个节点 + 取哪一段」，不复制文件：素材始终是画布节点原来的那个 blob，
 * 导出时才按 `inSec`/`outSec` 换成剪映草稿里的微秒区间。
 * 图片没有「入点」概念，它的 `outSec` 就是在时间线上占的时长。
 */
export type CanvasVideoMergeClip = {
    /** 来源节点 id。 */
    nodeId: string;
    kind: "video" | "image";
    /** 落盘用的标题快照 —— 源节点之后改名，不会改掉已排好的时间线。 */
    title: string;
    /** 素材总长（秒）；图片为 0。 */
    durationSec?: number;
    /** 取用区间起点（秒）。 */
    inSec: number;
    /** 取用区间终点（秒）；图片用它的时长。 */
    outSec: number;
    /**
     * 「段落时长跟随源片真实时长」（用户 2026-11-14：「拾取的视频几秒，段就几秒」）。
     *
     * `true` = 用户没手动裁过：合并节点测出源片真实时长后，把 `inSec=0 / outSec=durationSec` 一起对齐；
     * `false` = 用户手动调过入出点（或点过「设入点 / 设出点」），别再被探测回填写覆盖；
     * 不写 = 老数据，按「已有已知时长就尊重现有区间，否则当占位回填一次」处理（见 `mergeClipFollowsSource`）。
     */
    autoDuration?: boolean;
};

/**
 * 反推视频节点一次执行的快照（一条命令从点下到跑完）。
 *
 * 只有 `running` / `done` / `error` 三态：反推是**一次性任务**，没有「队列」也没有「取消后继续」，
 * 所以不需要更细的状态机。`chatNodeId` / `textNodeId` / `scriptNodeId` 用来在窗口里回跳产物。
 */
export type CanvasReverseVideoRun = {
    status: "running" | "done" | "error";
    /** 当前阶段文案（「反推中…」「写进文本节点…」），给人看进度用。 */
    stage?: string;
    error?: string;
    /** 01 / 02 / 03 / 04（04 = 剧集批量生成） */
    mode?: number;
    chatNodeId?: string;
    textNodeId?: string;
    scriptNodeId?: string;
    /**
     * 最近一次状态更新时间（epoch ms）—— **不是「开始时间」**。
     * 每次阶段推进都刷新它，节点据此判断「running 却很久没动静 = 上次被刷新掐断了」。
     */
    at?: number;
};

/**
 * 「反推视频」节点的目标视频参数：风格 / 模型 / 成片总时长 / 比例 / 分辨率。
 *
 * 全部可选：空 = 跟随全局配置（沿用以前的行为）。字段名刻意与视频节点保持一致
 * （`model` / `size` = 比例 / `quality` = 分辨率 / `styleTemplateId`），铺链路时能**原样**搬过去。
 */
export type CanvasReverseVideoTarget = {
    /** 风格模板 id（`constant/style-templates.ts`）；空 = 默认「国产都市」。 */
    styleTemplateId?: string;
    /** 视频模型（`channelId::model`，见 `encodeChannelModel`）；空 = 跟随全局视频模型。 */
    model?: string;
    /** 成片**总**时长（秒，字符串，默认 30）：文案 / 剧本按它来规划镜头与台词量。 */
    seconds?: string;
    /** 视频比例（`16:9` / `9:16` / `1:1` …）；空 = 跟随全局。 */
    size?: string;
    /** 视频分辨率档位（`480` / `720` / `1080` / `2k`）；空 = 跟随全局 / 模型默认。 */
    quality?: string;
    /**
     * 生视频「引擎」（用户 2026-11-10 第 02 条）：空 / `"video"` = 普通视频节点；
     * `"mochiani"` = 铺链路时改成 **MochiAni 生视频节点**（见 `constant/mochiani-video.ts`）。
     *
     * 与 `model` 并存是刻意的：`model` 只描述「普通视频节点用哪个模型」，MochiAni 的模型 / 渠道
     * 走偏好里的 `AiConfig.mochiani`（第 03 条），两者互不覆盖 —— 用户在两个引擎之间来回切时，
     * 各自的模型选择都还在。
     */
    videoEngine?: string;
    /**
     * 03 里**分镜表按第几套执行方案**出（用户 2026-11-10）。
     *
     * 八套方案对 `视频运动提示词` 的格式约束各不相同（第四套 = 八段标签块、第五套 = 整段 10 秒视频脚本、
     * 第八套 = 分镜组…），03 走的是「建脚本节点 → 立刻一键视频」，中间没有机会让用户点方案，
     * 所以要在 03 的弹窗里先选好，建节点时直接写进 `scriptScheme`。
     *
     * 空 = 不表态 → 仍走默认判定（第四套「影视分镜导演」优先，词库没这条退第二套）。
     * ⚠️ 空**不能**归一成 `builtin`：一旦元数据里有值，自动套用就会认为「用户已经选过」而彻底退让。
     */
    scriptScheme?: import("@/constant/script-scheme").ScriptSchemeId;
    /**
     * 「每 N 个镜头合一个视频」开关：`2` / `3` / `4` = 点了哪颗，
     * **不填 = 反推默认 4 镜**（与单独新建脚本生成器的默认 3 镜分开）。
     *
     * 只在这个节点上表达「我选了哪档」；03 / 04 建脚本节点时把**生效档**写进 `scriptShotsPerClip`，
     * 之后铺链路读的是脚本节点自己的那个键（反推节点删了也不影响已建好的脚本节点）。
     */
    shotsPerClip?: number;
    /**
     * 「按每 N 秒合一个视频」的目标秒数：与 `shotsPerClip` 的 `-2` 哨兵配套（见 `story-script.ts`）。
     * 默认 45 秒、可手填 5~600；02 / 03 / 04 建脚本节点时搬进 `scriptClipSeconds`。
     */
    clipSeconds?: number;
    /**
     * 02 / 03 自动接着跑哪几步（用户 2026-11-17）：「生成分镜 / 一键生图 / 一键生视频」三颗勾。
     *
     * 三颗**默认全勾**，且是**级联**的（关上游 = 下游一起关）：
     *  - 不勾「生成分镜」→ 一键生图 / 一键生视频 都不跑（连分镜表都不出，后面两步没有东西可跑）；
     *  - 不勾「一键生图」→ 一键生视频 不跑（没有关键帧，铺出来的视频节点是空的）。
     * 所以只可能存在四种组合：全勾 / 只关生视频 / 只到分镜表 / 全不勾。
     * 收口在 `lib/canvas/video-reverse.ts` 的 `cascadeReverseVideoStages`，
     * 勾选联动在 `setReverseVideoStage` —— UI 与执行器共用这两个函数，别各写一遍。
     *
     * 🔴 **全勾时不写这个键**（`normalizeReverseVideoTarget` 会丢掉）：缺省本身就是「全勾」，
     * 写进去等于「用户手动确认过」，以后改默认对老节点就不生效了（同 size / quality 那个坑）。
     */
    autoStages?: { script?: boolean; image?: boolean; video?: boolean };
    /**
     * 04「剧集批量生成」：**每集时长（秒）**，默认 120。
     *
     * 拆集时按它算「一集 = 多少秒的剧本」，脚本节点的 `scriptTotalSeconds` 也写这个数 ——
     * 于是每集的分镜表按同一套镜数 / 台词量规划，不会出现「第一集 30 秒、第二集 3 分钟」。
     * 空 = 用默认 120（`resolveEpisodeSeconds` 在读取时给，不写死进 metadata）。
     */
    episodeSeconds?: string;
    /**
     * 04「剧集批量生成」：**输入类型**（用户 2026-11-24）——
     * `"novel"` = 小说 / 故事（默认，按字数密度展开）、`"script"` = 成形剧本（压缩 / 扩写到每集秒数）。
     * 空 = 默认小说（`resolveEpisodeSourceType` 在读取时给，默认值不落盘）。
     */
    episodeSourceType?: string;
    /**
     * 04 小说模式的「**每集字数**」（用户 2026-11-24）：默认 2500 字 = 120 秒一集，
     * 与每集秒数等比（180 秒 → 3750）。**只在用户显式改过且 ≠ 按秒数换算的值时才写**——
     * 缺省即跟随每集秒数自动换算（`novelCharsForEpisodeSeconds` 唯一换算点）。
     */
    episodeNovelChars?: string;
    /**
     * 01 / 02 / 03：反推出剧本写进文本节点后，是否再跑一遍「15秒-小说转剧本分镜」
     * （与文本节点上的「小说转剧本」按钮同命令），再进入生成分镜 / 生图 / 生视频。
     *
     * **默认关**（2026-12-16）；只在勾选时写 `true`。
     */
    novelToScript?: boolean;
    /**
     * 01 / 02 / 03：反推出剧本后，是否再跑「转为 AI 对话剧本格式」
     * （与 AI 对话窗口快捷回复「转为剧本格式」同文案 / 同命令）。
     *
     * **默认开**（2026-12-16）；只在取消勾选时写 `false`（缺省不落盘 = 跑这一步）。
     */
    toAiChatScriptFormat?: boolean;
};

/**
 * MochiAni 生视频节点：上一次任务快照。
 *
 * 和反推视频同理 —— 节点滚出视口会被裁掉重挂，生成要跑几分钟，
 * 进度只放组件 state 会在回来时凭空消失、用户以为任务丢了。
 */
export type CanvasMochianiRun = {
    id: string;
    stage: string;
    nodeId?: string;
    videoUrl?: string;
    prompt?: string;
    error?: string;
    /** 预估灵点 */
    points?: number | null;
    modelKey?: string;
    channelId?: string;
    /** 最近一次状态更新时间（epoch ms） */
    at?: number;
    log?: Array<{ at: string; message: string }>;
    warnings?: string[];
    /**
     * 成片已经在**本机媒体库**留了一份（`storageKey`）。
     *
     * MochiAni 回的是 `tencentcloud.mochiani.com/temporary/…` 临时地址，会过期；
     * 桥重启后 `/api/jobs/:id` 也可能查不到这个任务。用户「离开节点再回来 / 隔天再打开」
     * 就再也找不到那段片子了 —— 所以任务一完成就把字节落到本机，预览与「放到画布」
     * 都优先吃这份副本。
     */
    localKey?: string;
    localBytes?: number;
    localMime?: string;
    localDurationMs?: number;
    /** 留档失败的原因（本地库满了 / 地址过期），拿来在面板上给用户一句实话。 */
    localError?: string;
};

export type CanvasNodeMetadata = {
    content?: string;
    composerContent?: string;
    prompt?: string;
    /** Bumped when chat skills (or similar) write prompt text so the prompt panel can sync. */
    promptSyncAt?: number;
    /** 定时生成：到点（epoch ms）后自动触发一次生成；生成开始后清空。 */
    scheduledAt?: number;
    /**
     * 「正在从本地库读回媒体」—— 刷新后 blob URL 失效时的过渡态。
     *
     * 🔴 必须与「正在生成」区分开：两者都会把 `status` 置成 loading，但恢复态
     * 不该显示「生成中 N 秒」（那会让用户以为在跑付费任务），也不该给「取消」按钮。
     */
    mediaRestoring?: boolean;
    /**
     * 本次点「生成」的起点（epoch ms）。读秒 registry 用它拼 key，
     * 保证**每一次生成从 0 计**，不会把该节点历史上所有生成时间叠在一起。
     */
    generationStartedAt?: number;
    status?: CanvasNodeStatus;
    errorDetails?: string;
    /**
     * 用户点了取消，只是暂停取回，不是放弃上游任务。
     * 打开项目 / 回到前台时不要自动续查；节点上仍要留「重新取回成片」。
     */
    mediaTaskRetrievePaused?: boolean;
    /**
     * 「这条视频浏览器解不开，但字节已经存进库里了」—— HEVC / ProRes / MPEG-4 Part2 这类。
     *
     * 🔴 为什么不是直接拒绝入库：以前 `uploadMediaFile()` 一遇到不可播编码就抛错，节点根本建不出来，
     *    用户拖着一条辛苦拍/导的素材扔进画布，得到的是「什么都没发生」—— 素材当场就丢了，
     *    连文件名都没留下。现在照常存字节、照常建节点，只在这里记一笔「待转码」，
     *    节点上给一个转码入口（2026-12-06 用户选择「保留节点 + 手动转码按钮」）。
     *
     * 有值 = 需要转码；转码成功后由转码流程整段清空。
     */
    transcodeNeeded?: {
        /** 实际认出来的编码（`hevc` / `prores` / `mpeg4` / `mjpeg` / `dolby-vision`）。 */
        codec: string;
        /** 给用户看的一句「为什么播不了」。 */
        reason: string;
        /** 原始文件名（导出转码产物、回填标题都用它）。 */
        fileName?: string;
        /** 原始字节大小，转码前后对比用。 */
        bytes?: number;
    };
    fontSize?: number;
    /** 标记节点的字色。只给标记牌用，不改文本节点的主题色。 */
    fontColor?: string;
    generationMode?: CanvasGenerationMode;
    generationType?: CanvasImageGenerationType;
    /** 生图风格模板 id（见 constant/style-templates.ts）；文本会追加进生图提示词。 */
    styleTemplateId?: string;
    /** 生图摄像机参数（见 constant/camera-options.ts）；设定后会覆盖风格模板里自带的相机描述。 */
    cameraSelection?: import("@/constant/camera-options").CanvasCameraSelection;
    /** 运镜 id（见 constant/camera-moves.ts）；图片节点和视频节点选中后都追加进生成提示词。 */
    cameraMoveId?: string;
    /** 脚本生成器：源剧本内容。 */
    scriptSource?: string;
    /** 脚本生成器：用户补充要求。 */
    scriptPrompt?: string;
    /**
     * 脚本生成器：节点级自定义系统提示词。非空时**整段替换**预设自带的 systemPrompt
     * （见 constant/story-script.ts 的 resolveScriptSystemPrompt），这样不改代码就能换一个
     * 「生成器」；列定义仍跟预设走。
     */
    scriptSystemPrompt?: string;
    /**
     * 脚本生成器：**资产部分的自定义要求**（角色 / 场景 / 道具 / 人物站位这些列怎么写）。
     * 与 `scriptSystemPrompt`（整段换系统提示词）不同，它只往任务书里加一段「资产专项要求」，
     * 且优先生效于预设里与之冲突的说明；空 = 只用预设（输出与改造前逐字一致）。
     */
    scriptAssetPrompt?: string;
    /**
     * 脚本生成器：**分镜提示词部分的自定义要求**（分镜提示词 / 视频运动提示词 / 风格提示词怎么写）。
     * 与 `scriptAssetPrompt` 平行、互不影响 —— 用户要「资产的生成和分镜提示词的生成用不同的提示词控制」。
     */
    scriptShotPrompt?: string;
    /**
     * 脚本生成器：上面三段提示词里**被固定住**的段（用户 2026-11-08 口径）。
     *
     * 🔴 默认（缺省）= **跟随词库**：生成脚本时按此刻的词库重新解析，用户改了词条下次生成就是新的，
     * 不再读上面那三个字段里的旧快照（改造前就是这样「固定化」，词库更新对不上）。
     * 只有用户在「自定义提示词」弹窗里保存了**与词库不同**的内容，那一段才会带上 `true` 变成固定，
     * 之后词库再变也不覆盖它。见 `constant/script-scheme.ts` 的 `resolveScriptPromptValues`。
     */
    scriptPromptPins?: import("@/constant/script-scheme").ScriptPromptPins;
    /**
     * 脚本生成器：**执行方案**（六套）。`builtin` = 只用预设自带的内置提示词，三个自定义字段留空；
     * `library` = 从词库预填三段（自定义 ←「分镜表------首帧图和视频提示词」/ 资产 ←「资产提取」+「最佳拍档」/
     * 分镜 ← 同自定义）；`x20` = 自定义与分镜都换「火_X20_主图分镜图_简洁版」，资产同上；
     * `director` = 换成「影视分镜导演」；`muse` = 换成「muse-长视频」（视频运动提示词整段 10 秒脚本）；
     * `ghost` = 自定义与分镜**运行时从画布技能库**取「鬼怪-----光影全流程」的 doc 技能正文（不写死文本），
     * 资产仍走词库；视频运动提示词按「———— + 镜头N｜起—止秒 + 逐时间段 +【全片光影与空气】/【声音】/【结束连续性】」整段识别。
     * **默认自动套用 `director`**（词库缺词时回落 `library`，都没有则留在 `builtin`），见
     * constant/script-scheme.ts 的 `resolveAutoApplyScriptScheme`；`muse` / `ghost` 只手点、不参与默认判定。
     * 预填只是写入那三个字段，之后照常可改 —— 方案不封闭。
     */
    scriptScheme?: import("@/constant/script-scheme").ScriptSchemeId;
    /**
     * 从词库方案切回第一套时暂存的三段提示词：切回去（或再切回来）直接恢复，
     * 不用为了「对比两套效果」反复重填。只在**离开第一套**时写入。
     */
    scriptLibraryBackup?: { system?: string; asset?: string; shot?: string };
    /** 脚本生成器：结构化分镜表（见 constant/story-script.ts）。 */
    scriptRows?: import("@/constant/story-script").StoryScriptRow[];
    /** 脚本生成器：输出预设（classic / storyboard），决定系统提示词与输出列。 */
    scriptPreset?: import("@/constant/story-script").StoryScriptPresetId;
    /** 脚本生成器：上游资产分类（节点 id → 角色/场景/道具/站位图），决定铺链路时素材连到哪些镜。 */
    scriptAssetRoles?: Record<string, import("@/constant/story-script").ScriptAssetRole>;
    /**
     * 脚本生成器：**逐镜图片**关联（镜号 → 画布图片节点 id 列表）。在分镜表「镜头图」列里直接
     * 导入 / 链接 / 生成，铺链路时只连到这一镜的图片节点，并随该分组合并进视频节点。
     */
    scriptRowAssets?: import("@/constant/story-script").StoryScriptRowAssetMap;
    /**
     * 脚本生成器：**逐镜声音**关联（镜号 → 画布音频节点 id 列表）。分镜表「声音」列里链接 / 导入，
     * 铺链路时只直连到这一镜（或该分段）的视频节点 —— 只连视频，不参与生图。
     */
    scriptRowAudios?: import("@/constant/story-script").StoryScriptRowAudioMap;
    /**
     * 脚本生成器：**逐镜备注**（镜号 → 用户给这一镜追加的剧情 / 修改要求）。
     *
     * 「给某一镜单独加剧情再重生成」时写进来：表里能看出这一镜是按什么要求改的，
     * 下次再点重生成还能沿用 / 微调；调序与删行时镜号键会跟着一起挪。
     */
    scriptRowNotes?: Record<string, string>;
    /**
     * 脚本生成器：**按镜按资产**挂图（`"镜号:资产列key"` → 画布图片节点 id 列表）。在分镜表的
     * 「角色1 / 角色2 / 场景 / 道具 / 人物站位」格子里直接导入 / 链接 / 生成，铺链路时只连到
     * **这一镜的那一个资产**（并顶掉资产条对同一镜同一分类的分派）。
     */
    scriptCellAssets?: import("@/constant/story-script").StoryScriptCellAssetMap;
    /**
     * 脚本生成器：**资产锁定**（资产名 → 画布图片节点 id 列表）。把「分镜表里已经链接好的图片」
     * 按**资产名**锁死（例：`张三` → @图片1、`客厅` → @图片2），铺链路时表里凡是出现这个名字的
     * 地方都用同一张图。来源：格子链接时自动并入 + 一键铺链时按全表链接重建。
     */
    scriptNameLocks?: import("@/constant/story-script").StoryScriptNameLockMap;
    /**
     * 脚本生成器：**自动对齐跳过名单**（用户亲手解绑过的资产名）。
     *
     * 用户点了资产格的 × / 拆了连线之后，图可能仍然连着脚本节点、标题也仍然像那个资产名，
     * 于是下一次「连线签名变化 → 自动对齐」又把它锁回去 —— 用户看到的就是「解绑不掉、保有历史状态」。
     * 这里记下被解绑的名字，自动对齐时整张图跳过；用户重新挂图 / 重新上锁时再把名字删掉。
     */
    scriptAssetAlignSkip?: string[];
    /**
     * 脚本生成器：**手动追加的资产列**（例：「宠物」「车辆」）。自建列的行为与内置资产列一致 ——
     * 格子里能放文字、能挂图位、能上资产锁，铺链路时按 `role` 把图连进该镜的图片节点。
     * key 固定 `extra_<n>`（改列名不丢图位），见 constant/story-script.ts 的 `StoryScriptExtraColumn`。
     */
    scriptExtraColumns?: import("@/constant/story-script").StoryScriptExtraColumn[];
    /**
     * 脚本生成器：**资产挂载口径**（`"strict"` 缺省 / `"auto"`）。
     *
     * - `strict`：每镜只挂这一镜文字里真的写到的资产（没有专属资产列时扫整行文字），
     *   角色 / 道具 / 站位不做「唯一候选兜底」；场景在只链一张场景图时仍可兜底；每类有张数上限；
     *   生成分镜表时同时让模型少写群演 / 背景小物。
     * - `auto`：老口径（信息不足时宁可多挂）。
     *
     * 用户 2026-11-19：「每个镜头挂载的资产有点多，很多这个镜头用不上的资产也进行了识别和挂载」。
     * 表格右上角那颗「资产精简 / 资产全量」按钮写的就是这个键。
     */
    scriptAssetMountMode?: import("@/constant/story-script").ScriptAssetMountMode;
    /**
     * 脚本生成器 / **反推视频节点**：铺视频链路时是否**直接按方案04排版**拼视频提示词（**默认开**）。
     *
     * - 缺省 / `true`：`handleBuildScriptPipeline` 用 `buildScheme04PipelineVideoPrompt` 直接写出
     *   「多镜头连续片段 / 第K镜 / 人物站位」版式，**不调用**模型做「转为方案04格式」；
     * - 显式 `false`：仍按原方案（合并多镜模板 / 单镜模板）写入。
     *
     * 反推节点上改这个开关会同步到它关联出的脚本生成器；02 / 03 / 04 建脚本时也会把生效值写进去。
     */
    scriptScheme04FormatPrompt?: boolean;
    /**
     * 脚本生成器 / **反推视频节点**：铺视频链路时是否按 **AB 镜六段式**写入视频提示词（**默认关**）。
     *
     * - 显式 `true`：`handleBuildScriptPipeline` 用 `buildAbShotPipelineVideoPrompt` 直接写出
     *   `subject_definitions` / `summary` / `retention_analysis` / `detailed_description` /
     *   `overall_soundscape` / `non_diegetic_music`（含 `<Picture N>`），**优先于**方案04排版；
     * - 缺省 / `false`：不启用 AB 镜格式。
     *
     * 反推节点上改这个开关会同步到它关联出的脚本生成器；02 / 03 / 04 建脚本时也会把生效值写进去。
     */
    scriptAbShotFormatPrompt?: boolean;
    /**
     * 脚本生成器 / **反推视频节点**：铺视频链路时是否把**人物站位描述**写入视频提示词（**默认开**）。
     *
     * - 缺省 / `true`：合并段块尾 `人物站位，` / 单镜顶栏【人物站位】写入；
     * - 显式 `false`：提示词里不带站位段落（方案04 里的「人物站位与构图」字段见 `scriptOmitBlockingCompositionPrompt`）。
     *
     * 反推节点上改这个开关会同步到它关联出的脚本生成器；02 / 03 / 04 建脚本时也会把生效值写进去。
     */
    scriptIncludeBlockingPrompt?: boolean;
    /**
     * 脚本生成器 / **反推视频节点**：铺视频链路时是否**移除** `- **人物站位与构图：**` 相关描述行（**默认开 = 移除**）。
     *
     * - 缺省 / `true`：方案04 八段与自由正文里凡是「人物站位与构图」标签行一律不写入；
     * - 显式 `false`：保留该行（与「人物站位」块开关互不替代）。
     *
     * 反推节点上改这个开关会同步到它关联出的脚本生成器；02 / 03 / 04 建脚本时也会把生效值写进去。
     */
    scriptOmitBlockingCompositionPrompt?: boolean;
    /**
     * 脚本生成器：是否要求与上下镜**保持人物站位一致**（**默认开**）。
     *
     * - 缺省 / `true`：整表 / 加剧情重生成时锁定轴线与站位差分（写进分镜表站位列）；
     * - 显式 `false`：重生成允许重排站位。
     *
     * 只约束**分镜表站位输出**，不写入单段视频提示词（每组成片提示词独立，跨段「上一镜」无效）。
     * 工具栏与加剧情弹窗共用这一项。
     */
    scriptKeepBlocking?: boolean;
    /**
     * 反推视频节点：由此节点**创建过**的脚本生成器 id 列表（开关同步 + 溯源用）。
     *
     * 02 / 03 / 04 每建出一批脚本就 append；删节点后收集时会自动跳过不存在的 id。
     * 与 `scriptAssetGroup` / `reverseVideoRun.scriptNodeId` 一起用来定位「关联出的脚本生成器」。
     */
    reverseVideoLinkedScriptIds?: string[];
    /**
     * 脚本生成器：**资产沿用来源**（另一个脚本节点的 id，一般就是上一集）。
     *
     * 只记录「这台机器的资产是从哪一集搬来的」，真正的搬运动作由
     * `lib/canvas/script-asset-inherit.ts` 算出来、写进 `scriptAssetRoles` / `scriptNameLocks` /
     * `scriptExtraColumns`。所以把这个键删掉不会让已沿用的资产失效，只是「自动沿用」不再有目标。
     */
    scriptAssetInheritSource?: string;
    /**
     * 脚本生成器：**每次生成 / 重生成分镜表后自动沿用来源集的资产**（默认关）。
     *
     * 开启后只搬「新表里真的出现过的资产名」的锁（`scriptRowAssetNames` 做过滤），
     * 上一集没用上的角色锁不会被静默灌进来。手动点「沿用资产」不受这个开关影响。
     */
    scriptAssetInheritAuto?: boolean;
    /**
     * 脚本生成器：**资产关联组**（同一批脚本节点共用一套资产图）。
     *
     * 04 拆集时自动写入（同一批集共用一个组 id），也可以由用户在多选脚本节点后右键
     * 「资产关联」手动建组。组内任何一台机器点「一键生图」/ 「一键视频」时会先把**组内其它节点**
     * 已经有的同名资产锁搬过来（`collectScriptAssetGroupPeers`），所以同一张角色图不会被生第二遍。
     */
    scriptAssetGroup?: string;
    /**
     * 脚本生成器：在资产格子里**单独挑的生图模型**（不填就跟随节点的默认图片模型）。
     * 只作为「格子生图弹窗」的默认值：每次生成都会把选中的模型写到新建的那张图片节点上。
     */
    scriptCellImageModel?: string;
    /**
     * 脚本生成器：**AI 生图的比例**（`9:16` / `16:9` / `1:1` …，空 = 跟随全局配置）。
     * 三处都读它：「添加资产」「镜头图」「按镜按资产」弹窗的默认值，以及一键铺链路建出来的图片节点。
     */
    scriptImageSize?: string;
    /**
     * 脚本生成器：**角色外貌差异化**档位（`off` / `light` / `standard` / `strong` / `extreme`）。
     *
     * 只影响**角色**资产图的生图提示词：会给角色补一段确定性的「外貌锚点」
     * （脸型轮廓 / 眼型 / 眉型 / 鼻型 / 嘴型 / 发型 / 体型 / 辨识特征），解决「多个剧本的角色都长一个样」。
     * 取值只依赖 `稳定哈希(脚本节点 id + 角色基础名 + 维度)`，所以同一角色跨镜头、跨集、重新生图
     * 都是同一张脸；`@造型` 不参与哈希（`叶辰@校服` 与 `叶辰@便服` 共用一张脸）。
     *
     * 空 / 脏值 = **轻度**（补 2 个维度）；`off` = 完全回到没有这一层的老行为。
     * `strong` / `extreme` 都是八项全给并清掉笼统审美词，差别在形状本身（正常人鲜明骨相 vs 类型片夸张比例）。
     * 明细见 `lib/canvas/script-character-look.ts`。
     */
    scriptAssetLookLevel?: string;
    /**
     * 脚本生成器：**成片总时长（秒）**。来自反推节点的「秒数」，也可以在脚本节点「输入」视图里直接改。
     * 只影响**写剧本**：任务书末尾追加一段「总时长 N 秒」硬要求（镜数按「每 15 秒 4 镜」的节律、
     * 各镜 `duration` 之和落在 N 秒附近、台词量按能念完的字数）。
     *
     * **不填时的数字兜底**见 `resolveScriptTotalSeconds`（现默认 135 秒，仅在未开「不限制」时生效）。
     * 单独新建脚本节点默认开 `scriptTotalSecondsUnlimited`；反推 / 分集写入明确秒数时会关掉不限制。
     */
    scriptTotalSeconds?: number;
    /**
     * 脚本生成器：**不限制成片总时长**（2026-12-14 起单独新建默认开启）。
     * 打开后不再追加时长硬要求块，按剧情内容展开；关掉 = 按 `scriptTotalSeconds` 压缩或拉长。
     */
    scriptTotalSecondsUnlimited?: boolean;
    /**
     * 脚本生成器：铺链路时给**视频节点**用的模型（`channelId::model`）。
     * 不填 = 视频节点跟随全局（老行为）。来源：反推节点上选的「视频模型」。
     */
    scriptVideoModel?: string;
    /**
     * 脚本生成器：铺链路时**建哪种生视频窗口**（用户 2026-11-10 第 01 条）。
     *
     * 空 = 普通视频节点（老行为）；`"mochiani"` = 每段建一个 MochiAni 生视频节点（`CanvasNodeType.Mochiani`），
     * 提示词 / 参考图 / 风格 / 合并连线都与普通视频节点一致，只是「生成」由 MochiAni 节点自己的
     * 「预检」按钮驱动。哨兵与判定见 `constant/mochiani-video.ts`。
     */
    scriptVideoEngine?: string;
    /**
     * 脚本生成器：铺链路时给**视频节点**用的比例（`16:9` / `9:16` …）。
     * 与 `scriptImageSize`（关键帧的比例）分开存：反推节点上选的比例要同时喂给两者，
     * 但手工改关键帧比例时不该把视频比例一起改掉。
     */
    scriptVideoSize?: string;
    /** 脚本生成器：铺链路时给**视频节点**用的分辨率档位（写进节点的 `vquality`）。 */
    scriptVideoQuality?: string;
    /**
     * 脚本生成器：**每几镜合一个视频节点**（用户 2026-11-11 第 01 条，2026-11-14 加 2 镜档 + 默认开启；
     * 2026-04-05 加「全镜合一个视频」）。
     *
     * `2` / `3` / `4` = 点了对应的那颗「每 N 镜合一个视频」档位，铺链路时一律按 N 镜切片（含
     * 「一键铺链路」/「只铺视频窗口」/「一键铺视频链路」/「一键视频」）；
     * `-1` = 「全镜合一个视频」：整表全部镜头提示词合成**一个**视频节点；
     * `1` = 用户**显式关掉**了开关 → 交回「视频分段」档位 / 「一键铺视频链路」写死的 4；
     * **没有这个键 = 单独新建脚本默认 12 镜**；从反推创建时会恒写反推侧生效档（默认 6）。
     * 各档互斥 —— 这个键只存一个数字。
     *
     * 🔴 只存白名单里的 `-1` / `1` / `2` / `3` / `4`：读生效档位走 `readScriptShotsPerClip`，
     * 判断「是否被关掉」走 `isScriptShotsPerClipOff`，「是否全镜」走 `isScriptShotsPerClipAll`，
     * 其它值一律当「没写过」（= 默认 3），绝不让脏值改铺法。铺链路统一走 `resolveScriptPipelineMergeEvery`。
     */
    scriptShotsPerClip?: number;
    /**
     * 「按每 N 秒合一个视频」的目标秒数：与 `scriptShotsPerClip = -2` 哨兵配套（见 `story-script.ts`）。
     * 默认 45 秒、可手填 5~600；铺链路按每镜 `duration` 累加凑够秒数切段。
     */
    scriptClipSeconds?: number;
    /**
     * 脚本生成器：这张图片是**本节点「一键批量生成」出来的资产图**（值 = 脚本节点 id）。
     *
     * 只有两个用途，别拿它当业务分类：
     *  ① 同一批资产图排在同一条「车道」上（脚本节点右侧的整齐网格），续排时靠它认出自己那批；
     *  ② 「一键铺链路」把三列起点让到车道右侧，避免资产图与分镜链路两批节点叠在一起。
     * 真正的分类仍然只认 `scriptAssetRoles`。
     */
    scriptAssetLane?: string;
    /**
     * 脚本生成器：**反推节点连进来的参考图挂到了哪些资产格**（键 = `分类:资产名`，与
     * `scriptAssetBatchKey` 同一口径）。
     *
     * 为什么必须落库：挂载发生在「一键视频」的 ①.5 步，而**之后**任何一次「批量生成资产图」
     * （含脚本节点上那颗按钮、或第二次跑一键视频）都会重新算一遍要生成哪些资产 ——
     * 不记住这份清单，用户连进来的产品图就会被一张新生成的图顶掉（用户 2026-11-09 报障：
     * 「还是重新生了图，也没用我链接进去的道具图」）。
     * 每次 03 带参考图跑一遍就整份覆盖；03 不带参考图跑（= 用户把图删了）就写成空数组。
     */
    scriptReferenceAssetKeys?: string[];
    /** 脚本生成器：每段目标时长（none / 10 / 15），同时用于生成时的分段要求与铺链路的自动合并。 */
    scriptSegmentSeconds?: import("@/constant/story-script").StoryScriptSegmentSeconds;
    /** 脚本生成器：铺链路时每个视频节点合并几镜（shot / 2 / 3 / duration）。 */
    scriptMergeMode?: import("@/constant/story-script").StoryScriptMergeMode;
    /**
     * 脚本生成器：**手动合并组**（每组是一串连续的行下标，≥2 行）。分镜表里勾几行点「合并为一镜」
     * 就写进这里；一键铺链路时组内多镜合成**一个**视频节点，优先于 `scriptMergeMode` 的档位。
     * 口径见 `constant/story-script.ts: normalizeStoryScriptMergeGroups`（不连续会补齐、组不许重叠）。
     */
    scriptMergeGroups?: number[][];
    /**
     * 脚本生成器：已经按这份内容自动适配过窗口尺寸的「内容签名」。
     * 节点滚出视口会卸载、回来时重新自动适配会覆盖用户手动拉伸的尺寸，故把它存进 metadata。
     */
    scriptAutoSizeKey?: string;
    /**
     * 脚本生成器：内容基准字号（px，档位见 STORY_SCRIPT_FONT_SIZES，默认 18）。
     * 组件里除外壳挂的这个 px 值外一律用 em，所以只改它就能整体缩放分镜表与各类文字。
     */
    scriptFontSize?: number;
    /**
     * 脚本生成器：分镜表展开后固定按简洁版渲染，描述类长列不显示。
     * 完整版不再作为显示档。旧数据里的 `false` 也不再展开全列。只影响显示，行数据不删。
     */
    scriptCompactColumns?: boolean;
    /**
     * 脚本生成器：分镜表「缩放」态 —— 整张表**收起不渲染**（用户 2026-11-11 第 03 条）。
     *
     * **默认收起**，所以 `undefined` 也按收起算，只有展开时才存 `false`（与 `scriptCompactColumns` 同款三态）。
     * 🔴 只是不显示：`scriptRows` / `scriptCellAssets` / 连线 / 铺链路 / 一键视频全都不受影响，
     * 任何「收起就清空行」的写法都是错的。
     */
    scriptTableCollapsed?: boolean;
    /** 脚本生成器：生成的脚本标题。 */
    scriptTitle?: string;
    /** 脚本生成器：解析失败时保留的原始返回，供用户查看/复制。 */
    scriptRaw?: string;
    /** 脚本生成器：生成状态（独立于 status，避免与画布的 loading/error 语义打架）。 */
    scriptStatus?: "idle" | "loading" | "success" | "error";
    model?: string;
    reasoningEffort?: "auto" | "low" | "medium" | "high" | "xhigh";
    size?: string;
    quality?: string;
    background?: string;
    count?: number;
    mjVersion?: string;
    textCount?: number;
    seconds?: string;
    /** MiniMax H3 story video resolution (ResolutionSelector megapixels); empty = workflow default. */
    videoResolution?: string;
    vquality?: string;
    generateAudio?: string;
    watermark?: string;
    /** 生成后自动切掉画面底部字幕带（H3/Fisher 会把字幕烧进画面，图上没有可关的开关）。 */
    cropSubtitles?: string;
    /** ComfyUI video sampling steps. */
    steps?: string;
    /** MiniMax H3 reference image sizing (match / max). */
    refImageSize?: string;
    /** ComfyUI sampler name. */
    samplerName?: string;
    /** ComfyUI scheduler. */
    scheduler?: string;
    /** U30/U35 seed mode: `random` | `fixed`. */
    seedMode?: string;
    /** Fixed seed when `seedMode` is `fixed`. */
    seed?: string;
    /** DualClock audio strategy: `reference_only` | `lock_source`. */
    audioMode?: string;
    /** Work-Fisher RH pipeline mode: `video` | `character` | `scene` | `multiview`. */
    fisherMode?: string;
    /** Work-Fisher 风格 LoRA（279）权重：`0` = 关（默认），去掉韩语人声/硬字幕/自编台词。 */
    fisherLoraStrength?: string;
    /** Work-Fisher 是否提交 `视觉风格：…` 的值：`on` = 提交（只丢字段名），其余 = 整行不发。 */
    fisherStyleFields?: string;
    /** RunningHub 机器档位：`default`(Standard) | `plus` | `ultra`。 */
    rhInstanceType?: string;
    /** MJ 风格 V2.0 LoRA 味型：`strong` | `standard` | `light` | `off`. */
    mjFlavor?: string;
    /** Native H3 client FIFO: 1-based queue position while waiting/running. */
    nativeVideoQueuePosition?: number;
    /** Native H3 client FIFO: total jobs in the canvas queue. */
    nativeVideoQueueTotal?: number;
    /** Native H3 client FIFO phase. */
    nativeVideoQueuePhase?: "queued" | "running";
    /**
     * 视频上游任务快照：提交成功后写入，成片落盘后可清。
     * 前台卡在「生成中」但后台已出片时，用它「重新取回成片」（只轮询，不重新提交）。
     */
    videoTask?: {
        id: string;
        provider: "openai" | "plugin" | "jusuanhub" | "apipath" | "scenora" | "autodl" | "huimiao" | "hfsy" | "aimasker";
        model: string;
        apiKey?: string;
        billingJobId?: string;
        createdAt?: number;
    };
    /**
     * 图片上游异步任务快照：提交拿到 task id 后写入，成片落盘后可清。
     * 刷新后可点「重新取回成片」续查（只轮询，不重新提交）。
     */
    imageTask?: {
        id: string;
        model?: string;
        createdAt?: number;
    };
    audioVoice?: string;
    audioFormat?: string;
    audioSpeed?: string;
    audioInstructions?: string;
    sunoVersion?: string;
    sunoCustom?: string;
    sunoInstrumental?: string;
    sunoTitle?: string;
    sunoStyle?: string;
    sunoVocalGender?: string;
    references?: string[];
    naturalWidth?: number;
    naturalHeight?: number;
    freeResize?: boolean;
    images?: CanvasNodeImage[];
    primaryImageId?: string;
    storageKey?: string;
    thumbnailContent?: string;
    thumbnailStorageKey?: string;
    mimeType?: string;
    bytes?: number;
    durationMs?: number;
    /** Previous audio versions after in-place trim; last entry is the most recent pre-trim snapshot. */
    audioHistory?: CanvasAudioSnapshot[];
    groupId?: string;
    interactive?: boolean; // Plugin node interaction/move state; see CanvasNodeDefinition.interactionToggle.
    messages?: CanvasAssistantMessage[];
    chatTextEnabled?: boolean;
    chatImageEnabled?: boolean;
    /**
     * 「Agent 写词 + 出图」开关（只在 chatTextEnabled && chatImageEnabled 时生效）。
     * 打开后先跑文字/agent 那一路，把它写到节点上的提示词（agent 用 update_node_prompt /
     * create_text_node 落的正文，或它回复的正文）当作生图提示词，而不是拿用户原话去生图。
     * 代价是两路从并行变串行；语义上「先想清楚再画」，所以默认关闭。
     */
    chatImageUseAgentPrompt?: boolean;
    /** Enabled tool-type skill ids for this chat node (e.g. canvas, utils). */
    chatSkillIds?: string[];
    /**
     * 画布技能建图节点时用的生图模型；空 / 未设 = 跟随全局偏好。
     */
    chatCanvasImageModel?: string;
    /**
     * 画布技能建视频节点时用的视频模型；空 / 未设 = 跟随全局偏好。
     */
    chatCanvasVideoModel?: string;
    /**
     * 画布技能建图 / 同步关联图片节点时的画幅（`metadata.size`）；空 = 跟随全局偏好。
     */
    chatCanvasImageSize?: string;
    /**
     * 画布技能建图 / 同步关联图片节点时的分辨率档（`metadata.quality`）；空 = 跟随全局偏好。
     */
    chatCanvasImageQuality?: string;
    /**
     * 画布技能建视频 / 同步关联视频节点时的画幅（`metadata.size`）；空 = 跟随全局偏好。
     */
    chatCanvasVideoSize?: string;
    /**
     * 画布技能建视频 / 同步关联视频节点时的分辨率（`metadata.vquality`）；空 = 跟随全局偏好。
     */
    chatCanvasVideoVquality?: string;
    /**
     * 画布技能建图 / 建视频时写入节点的风格模板 id（与图片节点 `styleTemplateId` 同款）；
     * 空 = 不指定风格。生图与生视频都会吃这份设置。
     */
    chatCanvasStyleTemplateId?: string;
    /**
     * 对话画布三列排布：asset=角色/场景/道具，keyframe=镜头关键帧，video=对应视频。
     */
    chatLayoutColumn?: "asset" | "keyframe" | "video";
    /**
     * 对话画布镜头号：关键帧与视频按同号对齐（第 N 镜视频排在第 N 镜关键帧右侧）。
     */
    chatShotNo?: number;
    /**
     * 绑定的 agent id（见 constant/canvas-agents.ts）。绑上之后这个 Chat 节点按 agent 的人设与技能跑：
     * 一次发送就让 agent 自己拆步骤、连调工具、干完再汇报，不用一轮轮喂指令。
     */
    agentId?: string;
    /**
     * Cursor SDK 本地 agent id：AI 对话选「Cursor Agent」后续聊用 `Agent.resume`。
     */
    cursorAgentId?: string;
    imageModel?: string;
    annotations?: CanvasAnnotation[];
    grid?: CanvasGridMeta;
    /** Merge node: layout direction. */
    mergeOrientation?: "horizontal" | "vertical" | "grid";
    mergeRows?: number;
    mergeColumns?: number;
    mergeAspectRatio?: string | null;
    /** Ordered source node ids filling merge slots (null = empty). */
    mergeSlotIds?: Array<string | null>;
    /** Cover focus 0..1 keyed by source node id. */
    mergeOffsets?: Record<string, { x: number; y: number }>;
    /** 视频合并节点：数组顺序 = 时间线顺序。 */
    videoMergeClips?: CanvasVideoMergeClip[];
    /** 视频合并：画幅（null / "original" = 跟随第一段素材）。 */
    videoMergeAspect?: string | null;
    /** 视频合并：这条视频是哪个合并节点渲染出来的（溯源用，不影响播放）。 */
    videoMergeFrom?: string;
    /**
     * 反推视频节点：**手动接入**的视频节点 id。
     * 正常接入走画布连线（视频节点 → 本节点），只有用户在窗口里从列表 / 粘贴链接挑的时候才写这里。
     * 连线和这里都有值时**连线优先**（连线是用户当下看得见的那个关系）。
     */
    reverseVideoSourceId?: string;
    /**
     * 反推视频节点：**目标视频参数**（用户 2026-11-09 口径：窗口里要先选好风格 / 模型 / 秒数 / 比例 / 分辨率）。
     *
     * 两处用：
     *  ① `seconds` = **成片总时长**，02/03 写文案 / 03 生剧本时按它规划镜头数与台词量（默认 30 秒）；
     *  ② 03 跑「一键视频」时，风格 / 模型 / 比例 / 分辨率会**落到它建出来的脚本节点上**，再被铺链路
     *     写进每一个视频节点（见 `project.tsx: runVideoReverse` / `handleBuildScriptPipeline`）。
     *
     * ⚠️ 单独一个对象而不是散在 metadata 顶层：这些是「**目标值**」，语义与视频节点自己生成用的
     * `model` / `size` / `vquality` 不同（本节点自己并不生成任何东西），混在一起迟早被别的逻辑读错。
     */
    reverseVideoTarget?: CanvasReverseVideoTarget;
    /**
     * 反推视频节点：**用哪个技能反推**（用户 2026-11-12 第 02 条「需要能够切换技能」）。
     *
     * 取值是 `VIDEO_REVERSE_SKILL_OPTIONS` 里的 id：`"ss"`（SS视频反推）/ `"storyboard"`（视频反推-分镜提示词）
     * / `"teardown"`（老李-扒剧 · short-drama-teardown）。
     * 空 / 缺省 / 脏值 → **默认 `ss`**（2026-12-16；此前为 `storyboard`）。
     *
     * ⚠️ 只存 id，不存中文技能名：名字会改、用户还可能起备注名，存名字等于把展示文案冻进数据里。
     */
    reverseVideoSkill?: string;
    /**
     * 反推视频节点：**反推（看片）用哪个文本模型**（用户 2026-11-12 第 05 条
     * 「反推视频的那个模型也需要能够选择，放置在反推视频节点窗口」）。
     *
     * 存编码值 `channelId::model`（`encodeChannelModel`）；空 / 缺省 = 用内置默认
     * （默认 `gemini-3.8-flash (toapis)`，见 `project.tsx: reverseVideoModel`）。
     * ⚠️ **不要**把默认值写进 metadata：写进去就等于「用户已经选过」，以后改默认模型对老节点不生效。
     * 只影响反推那一步的对话节点；生视频用什么模型是 `reverseVideoTarget.model`，两者互不覆盖。
     */
    reverseVideoChatModel?: string;
    /**
     * 反推视频节点：**04「剧集批量生成」用的剧本正文**（用户 2026-11-17 第 04 条：
     * 「在执行 04 的时候需要输入剧本到反推视频节点才可执行」）。
     *
     * 02 / 03 的输入是一条视频（走连线），04 的输入是**文字剧本**（小说 / 故事 / 大纲都行）——
     * 它先被拆成每集 N 秒的多集剧本，再逐集走「分镜 → 生图 → 生视频」。
     * 与 `content` 分开存：本节点自己也可能是被生成出来的节点，混用会被生图 / 生视频流程当成产物。
     */
    reverseVideoScript?: string;
    /**
     * 反推视频节点：上一次执行的结果快照。
     * 节点滚出视口会被裁掉重挂，进度只放组件 state 会在回来时凭空消失，所以落到 metadata。
     */
    reverseVideoRun?: CanvasReverseVideoRun;
    /** MochiAni 生视频节点：上一次任务快照（理由同 reverseVideoRun）。 */
    mochianiRun?: CanvasMochianiRun;
    /** MochiAni 生视频节点：窗口里填的提示词（滚出视口重挂后要还在）。 */
    mochianiPrompt?: string;
    /**
     * MochiAni 生视频节点：选中的模型 / 渠道 / 参数，以及漫剧编辑器的「出场素材 + 配音」。
     *
     * `cast` 存的是**名字**不是 ID —— 名字是用户写的，ID 只在桥那边按作品素材库现解析，
     * 换个作品还能用同一份节点。`voiceover` 就是「角色名：台词」的原文。
     */
    /** 独立出片工作流节点的进度与产物 id。ProduceWorkflow、ProduceWorkflowFull、ProduceWorkflowCaptain 和 ProduceWorkflowOldx3d 都读这一份，别的节点不读。 */
    produceWorkflow?: {
        brief?: string;
        stage?: string;
        statusText?: string;
        error?: string;
        scriptNodeId?: string;
        scriptText?: string;
        assetChatNodeId?: string;
        shotChatNodeId?: string;
        assetPlanNodeId?: string;
        shotPlanNodeId?: string;
        assetNodeIds?: string[];
        /** 从画布别处认领的资产图 id：始终留在原位，任何轮次都不搬动或改写。 */
        foreignAssetIds?: string[];
        videoNodeIds?: string[];
        mergeNodeId?: string;
        assets?: Array<{ role: "character" | "scene" | "prop"; title: string; prompt: string; size: string }>;
        shots?: Array<{ no: number; title: string; prompt: string; seconds: string; assetTitles: string[]; blocking?: string; episode?: number }>;
        episodes?: Array<{ no: number; title: string; script: string }>;
        episodeSource?: string;
        episodeNodeId?: string;
        assetsConfirmed?: boolean;
        videoMergeMode?: "shots" | "seconds";
        shotsPerVideo?: number;
        secondsPerVideo?: number;
        /** 铺视频链路时视频节点的画幅比例（默认 9:16，只影响视频节点，不影响生资产图）。 */
        videoRatio?: string;
        videoLayoutKey?: string;
        /** 方案二：勾选要更新的视频段稳定标识（produceVideoGroupKey）；空 = 全量重铺。 */
        selectedVideoGroupKeys?: string[];
        /**
         * 风格模板 id（用户 2026-12-20 第 02 条：出片工作流要能选风格）。
         * 空 = 不指定；生图 / 生视频节点会自动落各自的 `metadata.styleTemplateId`。
         */
        styleTemplateId?: string;
        /** 本工作流单独选的文本 / 生图 / 视频模型。空 = 跟随偏好。 */
        textModel?: string;
        imageModel?: string;
        videoModel?: string;
        /** 铺视频提示词是否写入人物站位。缺省开；显式 false 才关。 */
        includeBlockingPrompt?: boolean;
        /** 写剧本时按原稿梳理逻辑并优化。缺省开；显式 false 才改回重写一集。 */
        optimizeScript?: boolean;
        /** 写剧本或优化剧本时的目标总时长，单位秒。空 = 不指定，沿用默认时长。 */
        scriptSeconds?: number;
        /** 出片后的审片批注。 */
        reviewNotes?: { overall?: string; shots?: Record<string, string> };
        /** 审片分层改动清单。 */
        reviewPlan?: {
            status: "listed" | "awaiting_assets" | "applied";
            summary: string;
            items: Array<{ layer: "prompt" | "asset" | "scene" | "plot"; shotNos: number[]; assetTitles: string[]; reason: string }>;
            needsAssetConfirm: boolean;
            scriptText?: string;
            assets?: Array<{ role: "character" | "scene" | "prop"; title: string; prompt: string; size: string }>;
            regenAssetTitles: string[];
            shotPatches: Array<{ no: number; title: string; prompt: string; seconds: string; assetTitles: string[]; blocking?: string; episode?: number }>;
            segmentPatches?: Array<{ no: number; title: string; prompt: string; seconds: string; assetTitles: string[]; episode?: number }>;
            affectedShotNos: number[];
        };
    };
    /** 出片工作流-happywan 的进度。只给这个新节点用，原出片工作流不读。 */
    produceWorkflowHappywan?: {
        brief?: string;
        stage?: string;
        statusText?: string;
        error?: string;
        scriptNodeId?: string;
        scriptText?: string;
        assetChatNodeId?: string;
        shotChatNodeId?: string;
        assetPlanNodeId?: string;
        shotPlanNodeId?: string;
        assetNodeIds?: string[];
        /** 从画布别处认领的资产图 id：始终留在原位，任何轮次都不搬动或改写。 */
        foreignAssetIds?: string[];
        videoNodeIds?: string[];
        mergeNodeId?: string;
        assets?: Array<{ role: "character" | "scene" | "prop"; title: string; prompt: string; size: string }>;
        shots?: Array<{ no: number; title: string; prompt: string; seconds: string; assetTitles: string[]; blocking?: string; episode?: number }>;
        episodes?: Array<{ no: number; title: string; script: string }>;
        episodeSource?: string;
        episodeNodeId?: string;
        assetsConfirmed?: boolean;
        videoMergeMode?: "shots" | "seconds";
        shotsPerVideo?: number;
        secondsPerVideo?: number;
        /** 铺视频链路时视频节点的画幅比例（默认 9:16，只影响视频节点，不影响生资产图）。 */
        videoRatio?: string;
        videoLayoutKey?: string;
        styleTemplateId?: string;
        textModel?: string;
        imageModel?: string;
        videoModel?: string;
        includeBlockingPrompt?: boolean;
        /** 写剧本时按原稿梳理逻辑并优化。缺省开；显式 false 才改回重写一集。 */
        optimizeScript?: boolean;
        /** 写剧本或优化剧本时的目标总时长，单位秒。空 = 不指定，沿用默认时长。 */
        scriptSeconds?: number;
        /** 方案二：勾选要更新的视频段。HappyWan 用段号。空 = 全量。 */
        selectedVideoGroupKeys?: string[];
        /** 出片后的审片批注。 */
        reviewNotes?: { overall?: string; shots?: Record<string, string> };
        /** 审片分层改动清单。 */
        reviewPlan?: {
            status: "listed" | "awaiting_assets" | "applied";
            summary: string;
            items: Array<{ layer: "prompt" | "asset" | "scene" | "plot"; shotNos: number[]; assetTitles: string[]; reason: string }>;
            needsAssetConfirm: boolean;
            scriptText?: string;
            assets?: Array<{ role: "character" | "scene" | "prop"; title: string; prompt: string; size: string }>;
            regenAssetTitles: string[];
            shotPatches: Array<{ no: number; title: string; prompt: string; seconds: string; assetTitles: string[]; blocking?: string; episode?: number }>;
            segmentPatches?: Array<{ no: number; title: string; prompt: string; seconds: string; assetTitles: string[]; episode?: number }>;
            affectedShotNos: number[];
        };
        /** HappyWan 全片画幅。写分镜前锁定。 */
        happywanAspect?: "9:16" | "16:9";
        /** HappyWan 分段提示词。一段就是一条视频。 */
        segments?: Array<{ no: number; title: string; prompt: string; seconds: string; assetTitles: string[]; episode?: number }>;
    };
    /** 出片工作流-漫剧老李的进度。只给这个新节点用，原出片工作流和 HappyWan 不读。 */
    produceWorkflowLaoli?: {
        brief?: string;
        stage?: string;
        statusText?: string;
        error?: string;
        scriptNodeId?: string;
        scriptText?: string;
        assetPlanNodeId?: string;
        shotPlanNodeId?: string;
        assetNodeIds?: string[];
        /** 从画布别处认领的资产图 id：始终留在原位，任何轮次都不搬动或改写。 */
        foreignAssetIds?: string[];
        videoNodeIds?: string[];
        mergeNodeId?: string;
        assets?: Array<{ role: "character" | "scene" | "prop"; title: string; prompt: string; size: string }>;
        shots?: Array<{ no: number; title: string; prompt: string; seconds: string; assetTitles: string[]; blocking?: string; episode?: number }>;
        episodes?: Array<{ no: number; title: string; script: string }>;
        episodeSource?: string;
        episodeNodeId?: string;
        assetsConfirmed?: boolean;
        videoMergeMode?: "shots" | "seconds";
        shotsPerVideo?: number;
        secondsPerVideo?: number;
        /** 铺视频链路时视频节点的画幅比例（默认 9:16，只影响视频节点，不影响生资产图）。 */
        videoRatio?: string;
        videoLayoutKey?: string;
        styleTemplateId?: string;
        textModel?: string;
        imageModel?: string;
        videoModel?: string;
        includeBlockingPrompt?: boolean;
        laoliAspect?: "9:16" | "16:9" | "21:9";
        laoliMarket?: "domestic" | "overseas";
        laoliIntensity?: "R1" | "R2" | "R3" | "";
        /** 方案二：勾选要更新的视频段稳定标识。空 = 全量。 */
        selectedVideoGroupKeys?: string[];
        /** 出片后的审片批注。 */
        reviewNotes?: { overall?: string; shots?: Record<string, string> };
        /** 审片分层改动清单。 */
        reviewPlan?: {
            status: "listed" | "awaiting_assets" | "applied";
            summary: string;
            items: Array<{ layer: "prompt" | "asset" | "scene" | "plot"; shotNos: number[]; assetTitles: string[]; reason: string }>;
            needsAssetConfirm: boolean;
            scriptText?: string;
            assets?: Array<{ role: "character" | "scene" | "prop"; title: string; prompt: string; size: string }>;
            regenAssetTitles: string[];
            shotPatches: Array<{ no: number; title: string; prompt: string; seconds: string; assetTitles: string[]; blocking?: string; episode?: number }>;
            affectedShotNos: number[];
        };
    };
    /** 出片工作流-志怪的进度。只给这个新节点用。 */
    produceWorkflowZhiguai?: {
        brief?: string;
        stage?: string;
        statusText?: string;
        error?: string;
        scriptNodeId?: string;
        scriptText?: string;
        assetChatNodeId?: string;
        shotChatNodeId?: string;
        assetPlanNodeId?: string;
        shotPlanNodeId?: string;
        assetNodeIds?: string[];
        foreignAssetIds?: string[];
        videoNodeIds?: string[];
        mergeNodeId?: string;
        assets?: Array<{ role: "character" | "scene" | "prop"; title: string; prompt: string; size: string }>;
        shots?: Array<{ no: number; title: string; prompt: string; seconds: string; assetTitles: string[]; blocking?: string; episode?: number }>;
        episodes?: Array<{ no: number; title: string; script: string }>;
        episodeSource?: string;
        episodeNodeId?: string;
        assetsConfirmed?: boolean;
        videoMergeMode?: "shots" | "seconds";
        shotsPerVideo?: number;
        secondsPerVideo?: number;
        videoRatio?: string;
        videoLayoutKey?: string;
        styleTemplateId?: string;
        textModel?: string;
        imageModel?: string;
        videoModel?: string;
        includeBlockingPrompt?: boolean;
        optimizeScript?: boolean;
        scriptSeconds?: number;
        selectedVideoGroupKeys?: string[];
        reviewNotes?: { overall?: string; shots?: Record<string, string> };
        reviewPlan?: {
            status: "listed" | "awaiting_assets" | "applied";
            summary: string;
            items: Array<{ layer: "prompt" | "asset" | "scene" | "plot"; shotNos: number[]; assetTitles: string[]; reason: string }>;
            needsAssetConfirm: boolean;
            scriptText?: string;
            assets?: Array<{ role: "character" | "scene" | "prop"; title: string; prompt: string; size: string }>;
            regenAssetTitles: string[];
            shotPatches: Array<{ no: number; title: string; prompt: string; seconds: string; assetTitles: string[]; blocking?: string; episode?: number }>;
            segmentPatches?: Array<{ no: number; title: string; prompt: string; seconds: string; assetTitles: string[]; episode?: number }>;
            affectedShotNos: number[];
        };
        zhiguaiAspect?: "9:16" | "16:9";
        segments?: Array<{ no: number; title: string; prompt: string; seconds: string; assetTitles: string[]; episode?: number }>;
    };
    mochianiConfig?: {
        modelKey?: string;
        channelId?: string;
        params?: Record<string, string>;
        /**
         * 视频「生成模式」= MochiAni 的 `specific_type`（11=全能参考 / 3=多参考图 / 1=首尾帧 / 9=文生视频）。
         * 默认 11；漫剧编辑器里模式跟着模型走，画布那边桥会调原生 `video_category`。
         */
        videoCategory?: number | null;
        /**
         * 画幅偏好（默认 `9:16`）。
         *
         * 只有模型/渠道真的提供画幅参数（`model_size` / `lable1`）时才会写进 `params` 生效；
         * 不提供时（如 `Seedance2.0 fast` 的 AL 线路）只作为偏好记着，换到带画幅的渠道会自动带上。
         */
        aspectRatio?: string;
        cast?: { characters?: string; scenes?: string; props?: string };
        voiceover?: string;
        generateVoice?: boolean;
    };
    /** Midjourney Imagine parent task id — enables manual Upscale (U1–U4). */
    midjourneyTaskId?: string;
    /** Midjourney tile index 1–4 when the primary image is a specific Imagine tile. */
    midjourneyIndex?: number;
    /** Media + knobs parked by a node type conversion, keyed by the type they belong to. */
    convertedMedia?: Partial<Record<CanvasNodeType, CanvasNodeConvertedSnapshot>>;
    /**
     * 出片工作流重铺视频链路时，为保留旧成片而复制到左侧的存档节点：
     * 记下它来自哪个原视频节点 id，便于识别与避免重复存档。
     */
    produceArchivedVideoOf?: string;
    /** 存档时所保留的旧视频内容标识（content/storageKey），与 produceArchivedVideoOf 一起做幂等键。 */
    produceArchivedVideoContent?: string;
};

/**
 * Everything a node type owns exclusively, parked here when the node is converted to the other
 * generation type (image ↔ video) and restored when it converts back. Keeping the payload means
 * converting is lossless: the parked `storageKey` is still scanned by the asset cleanup, so the
 * file survives, and a convert-and-convert-back returns the node exactly as it was.
 */
export type CanvasNodeConvertedSnapshot = {
    /** Media payload. */
    content?: string;
    storageKey?: string;
    thumbnailContent?: string;
    thumbnailStorageKey?: string;
    mimeType?: string;
    bytes?: number;
    durationMs?: number;
    naturalWidth?: number;
    naturalHeight?: number;
    images?: CanvasNodeImage[];
    primaryImageId?: string;
    midjourneyTaskId?: string;
    midjourneyIndex?: number;
    /** Generation knobs that only ever applied to the parked type. */
    model?: string;
    size?: string;
    quality?: string;
    count?: number;
    background?: string;
    mjVersion?: string;
    generationType?: CanvasImageGenerationType;
    freeResize?: boolean;
    seconds?: string;
    videoResolution?: string;
    vquality?: string;
    generateAudio?: string;
    watermark?: string;
    cropSubtitles?: string;
    steps?: string;
    refImageSize?: string;
    samplerName?: string;
    scheduler?: string;
};

export type CanvasNodeData = {
    id: string;
    type: CanvasNodeTypeId;
    title: string;
    position: Position;
    width: number;
    height: number;
    metadata?: CanvasNodeMetadata;
};

export type CanvasConnection = {
    id: string;
    fromNodeId: string;
    toNodeId: string;
};

export type CanvasAssistantReference = {
    id: string;
    type: CanvasNodeTypeId;
    title: string;
    dataUrl?: string;
    storageKey?: string;
    text?: string;
};

export type CanvasAssistantImage = {
    id: string;
    dataUrl: string;
    storageKey?: string;
    prompt: string;
    /** 气泡里嵌的成片类型；缺省按图片处理。 */
    kind?: "image" | "video";
    /** 对应画布上的图片/视频节点，便于「点图继续改」。 */
    sourceNodeId?: string;
    /** 视频封面或缩略图（可选）。 */
    thumbnailUrl?: string;
};

export type CanvasAssistantMessage = {
    id: string;
    role: "user" | "assistant" | "system" | "tool" | "error";
    title?: string;
    text: string;
    meta?: string;
    detail?: unknown;
    references?: CanvasAssistantReference[];
    images?: CanvasAssistantImage[];
    /** 排队中：上一轮还在跑，这条先挂进气泡，等它收尾后自动执行（`queued` 会被清掉）。 */
    queued?: boolean;
};

export type CanvasAssistantSession = {
    id: string;
    title: string;
    messages: CanvasAssistantMessage[];
    createdAt: string;
    updatedAt: string;
};

export type ConnectionHandle = {
    nodeId: string;
    handleType: "source" | "target";
    /** Keep linking after each successful connect until X/Esc cancels (keyboard X mode). */
    sticky?: boolean;
};

export type SelectionBox = {
    startWorldX: number;
    startWorldY: number;
    currentWorldX: number;
    currentWorldY: number;
    additive: boolean;
    initialSelectedNodeIds: string[];
};

export type ContextMenuState =
    | {
          type: "node";
          x: number;
          y: number;
          nodeId: string;
      }
    | {
          type: "connection";
          x: number;
          y: number;
          connectionId: string;
      };
