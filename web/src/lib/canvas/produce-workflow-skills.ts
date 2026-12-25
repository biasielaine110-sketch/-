/**
 * 出片工作流专用技能。
 * 原文来自公开 SKILL.md，按画布上限压成可调用的写作/提示词规程；
 * 真正出图出视频仍走画布节点和偏好模型，不调用 Higgsfield / LibTV / Seedance 接口。
 */
import { chatSkillsSystemHint } from "@/lib/chat-skills";
import type { LocalSkillPack } from "@/lib/chat-skill-pack";
import { useChatSkillPacksStore } from "@/stores/use-chat-skill-packs-store";

export const PRODUCE_SCRIPT_SKILL_IDS = [
    "sw-premise-theme",
    "sw-character-conflict",
    "sw-story-structure",
    "sw-scene-craft",
    "sw-dialogue",
    "short-drama-write",
] as const;

export const PRODUCE_ASSET_SKILL_IDS = ["short-drama-write"] as const;

export const PRODUCE_SHOT_SKILL_IDS = [
    "higgsfield-prompt",
    "higgsfield-shotlist-director",
    "higgsfield-camera",
    "higgsfield-seedance-2-5",
] as const;

export const PRODUCE_WORKFLOW_SKILL_IDS = [...PRODUCE_SCRIPT_SKILL_IDS, ...PRODUCE_SHOT_SKILL_IDS] as const;

const CANVAS_ADAPT = [
    "这是画布出片工作流调用的写作/提示词规程。",
    "只产出文本，不生图、不生视频、不调用 Higgsfield / LibTV / Seedance / 本地脚本。",
    "真正出图出视频由画布节点完成，模型跟随当前画布偏好。",
].join("");

function docSkill(id: string, name: string, description: string, body: string): LocalSkillPack {
    return {
        id,
        name,
        description,
        version: "canvas-6",
        kind: "doc",
        tools: [],
        systemHint: `${CANVAS_ADAPT}\n\n${body}`.slice(0, 8000),
    };
}

export const PRODUCE_WORKFLOW_SKILL_PACKS: LocalSkillPack[] = [
    docSkill(
        "sw-premise-theme",
        "sw-premise-theme",
        "前提、主题、立意、选材与一句话故事。改编自 screenwriting-skills。",
        `# 前提·主题·立意·戏核
写剧本前先回答：写什么、为什么写、从哪切、一句话怎么说。
- 一部戏只保留一个前提。前提＝人物 + 冲突 + 结局，例如“冷酷的野心导致自我毁灭”。前提不写进对白，但全剧用行动证明。
- 主控思想＝价值 + 原因。先想高潮带来什么价值、主要原因是什么，再回推前面的戏。思想靠演出来，不靠角色讲解。
- 第三条轨道：主人公渴望的东西，对抗他坚信正确、其实害他的错误信念。外部事件必须逼他面对这条内心轨道。
- 前提五问：谁是主角？谁是对手？为什么对抗？结果改变了什么？主角为什么必须行动？
- 主题一旦确定就不变，变的是人物对主题的态度。障碍不等于对手：只有能体现主题的对抗者才是对手。
- 先写一句话故事：钩子、画面、主人公、冲突、赌注。写不出合格一句话，说明故事本身有问题。
- 选材要严、开掘要深、视角要新、戏核要好。题材大不等于意义大。
- 结局必须由人物行为造成，不能靠偶然或外力救场。`,
    ),
    docSkill(
        "sw-character-conflict",
        "sw-character-conflict",
        "人物、对手与戏剧冲突。改编自 screenwriting-skills。",
        `# 人物与冲突
- 人物至少有生理、社会、心理三维。作者要知道，但用行动传达，不写说明书。
- 人物真相在压力下的选择里暴露。压力越大，揭示越深。
- 主人公必须最多维，并有明确欲望。对手要强，给对手一把刀；最强的对手也可以是自己。
- 配角存在是为了照出主人公的不同侧面，不要写成扁平怪癖清单。
- 冲突要升级：先最小行动，再遇鸿沟，再加大风险。风险若只是“回到正常”，就不值得讲。
- 人物要活：独特行动、不简单化、有发展、有细节、出场能立刻看出性格。
- 争斗须由主角自己赢下来。外力解救会抽空人物弧光。
- 对白和动作都要符合这个人会怎么做，而不是作者想让他说什么。`,
    ),
    docSkill(
        "sw-story-structure",
        "sw-story-structure",
        "故事结构、情节点与短剧节奏。改编自 screenwriting-skills。",
        `# 故事结构
- 结构＝对事件的选择与排序。事件必须造成价值变化；没有转折的场次要删或并进别处。
- 层级：节拍 → 场景 → 序列 → 幕 → 故事。故事高潮的变化必须不可逆。
- 短剧/单集默认走大情节：主动主人公、外部对抗、因果清楚、结尾闭合。
- 动笔前先知道：开端、转折、高潮、结尾。开场尽快交代谁、什么前提、什么局面。
- 入戏要快，脉络要清，高潮要高，转变要顺。前几秒就要有冲突、反常或强视听钩子。
- 每场戏结束时，局面要比开场更紧、更明或更险。禁止原地解释。
- 激励事件打破平衡；随后冲突升级，直到危机逼主人公做不可回头的选择。
- 集尾停在未完成的张力上，但本集核心看点必须落地。`,
    ),
    docSkill(
        "sw-scene-craft",
        "sw-scene-craft",
        "分场、进出场、道具与可拍动作。改编自 screenwriting-skills。",
        `# 场景与段落
- 场景是相对连续时空里通过冲突完成的动作，结束时价值必须转折。
- 先定这场谁要什么、对手要什么，再写动作和对白。
- 晚进早出：冲突尚未彻底解决就离开，把张力交给下一场。
- 动作优于对白。让人物做事，不要只坐着说话。电话、吃饭、开车除非必要，否则换更能出戏的地点。
- 道具和细节要能推动情节或揭示人物，不能只做装饰。
- 场景标题写清地点与时间。动作必须看得见、拍得出来。
- 换场依据：时间/地点变化、人物增减、戏剧目的改变。
- 删掉只负责解说、没有新信息也没有人物变化的场次。`,
    ),
    docSkill(
        "sw-dialogue",
        "sw-dialogue",
        "对白、潜台词与人物口吻。改编自 screenwriting-skills。",
        `# 对白
- 对白是行动。每句下面都有欲望和策略。先问：此刻要什么？用什么动作去拿？才会说出什么话？
- 解说要演出来：不要让角色互报观众或对方已经知道的事实。
- 保留潜台词。不要把情绪和主题写在鼻子上。
- 每人有自己的词汇、句长和口气。遮住名字也应能分辨是谁在说。
- 越激动句子越短。删掉嗨、哦、那个等空词。
- 沉默、停顿、打断也是反应。
- 对白写「角色：台词」。可加极少动作提示，不要写心理分析。
- 改不好的对白，先回头查这场的欲望和冲突，不要只换同义词。`,
    ),
    docSkill(
        "short-drama-write",
        "short-drama-write",
        "可拍摄的短剧单集剧本格式与写法。改编自 zenstory-ai/drama-skills。",
        `# 短剧写作
把单集写成能演、能拍、能推进剧情的中文分场剧本。不另建大纲卡片或本地目录。
- 一级信息写本集看点、开场承接、当集结果、集尾停点。
- 场景标题：内/外 · 地点 · 时间/天气。
- 对白：角色（可选语气或小动作）：台词。
- 需要时用行首标记：[VO] [OS] [SFX] [画面文字] [连续性] [转场]。
- 动作段不要写成“短词组＋冒号”，避免和对白撞车。
- 开场第一拍就要抓人：冲突动作、反常景象或强视听钩子。
- 关键转折靠看得见、听得着的动作和物证，不用大段心理说明。
- 对抗场写清谁占上风、谁拿到筹码。破局靠前文有迹可循的实据、权限或人物出招。
- 不凭空编造原稿没有的精确数字、关系或机关。会改核心走向的分岔先停住，不擅自改戏。
- 按目标时长压稿：先砍过场水分、重复查验和嘴碎解释。
- 集尾前后，关键道具、知情范围和连戏状态要对得上。
- 时长可按中文约 4 字/秒口头估算，标明是估算。
- 本步只写剧本。资产图、分镜和生视频留给后续步骤。`,
    ),
    docSkill(
        "higgsfield-prompt",
        "higgsfield-prompt",
        "镜头提示词写法：主体、动作、镜头、光线。改编自 higgsfield-ai-prompt-skill，已去掉平台接口。",
        `# 镜头提示词
按四层写：镜头、主体、光线风格、动作。每镜再补对白、现场声、切点、时长，并各自单独成行。提示词里不要写当前视频模型名称，也不要写「现行画布视频模型」这一行。
- 镜头一行写清景别、焦段和机位运镜，焦段写具体毫米数，例如「镜头：近景，85mm，机位在案侧，固定」。
- 主体写画面里的人和关键物件。光线风格写光源和落在哪里。动作写看得见的表演。
- 没有对白写「对白：无」。没有现场声写「现场声：无」。切点写结束时人物停在哪。
- 时长单独一行，放在主体上面，写成「时长：6秒」。
- 一条视频提示词只保留 1 个主动作，最多 1 到 2 个次动作。
- 图生视频只写会动、会变的东西，不要重复描述参考图里已经看见的静态内容。人物站位仍要写清，参考图没有锁定这一镜谁站在画面哪一侧。
- 文生视频才从零写完整场面：主体外形、环境、动作、镜头、光线。
- 禁止空泛情绪词。把“悲伤/愤怒”拆成呼吸、眼神、肌肉、手部动作。
- 身份外观和运动镜头分开写：先锁定人物可见特征，再写这一镜怎么动。
- 具体动词胜过形容词。删掉 beautiful / stunning / epic / amazing 这类空词。
- 同一镜不要同时推进又拉远。微动作写清幅度和时间。
- 声音只保留剧本对白和现场声。不要配乐、BGM、歌曲、哼唱或额外旁白。
- 参考图按画布连线写成 @图片N，并说明这张图锁定脸、服装还是场景。
- 真正生成由画布视频节点完成，提示词里不要写平台参数表。`,
    ),
    docSkill(
        "higgsfield-shotlist-director",
        "higgsfield-shotlist-director",
        "把剧本拆成连续分镜提示词。改编自 higgsfield shotlist director，产出改为画布 JSON。",
        `# 分镜导演
把剧本拆成一条连续镜头表，而不是互不相干的提示词堆。
- 先锁定全片统一的光线、色调和时代感，再逐镜继承。
- 先声明角色、场景、道具，再写每一镜。同一角色跨镜保持服装、伤势、手持物。
- 每镜写：景别与运镜、场面调度、动作节拍、对白、现场声、结束时人物停在哪。
- 每镜 prompt 按行写全：镜头、时长、主体、光线风格、动作、对白、现场声、切点。镜头一行带上焦段毫米数。时长单独写成「时长：6秒」，放在主体上面。
- 每镜另写人物站位：画面左中右、前中后景、身体朝向、脸朝哪、手里拿什么，以及机位轴线和谁在画面左、谁在画面右。同场景后续镜承接上一镜，左右归属不要对调。
- 同一地点、同一批人、同一情绪单元可合成一镜；换场、换人、换调度、插入特写就拆镜。
- 不要把悲伤或对峙拆得太碎。连续三镜不要重复同一景别加同一种运镜。
- 刚离场的人写清从哪一侧出去、离开时手里拿着什么，方便下一镜接回。
- 相邻镜尽量切在同一个动作上，便于后面合并。
- 动作要拆成看得见的节拍，不要只写“他跳舞/她很生气”。
- 输出必须是画布需要的 JSON 镜头列表，不要输出 HTML 分镜页。
- 单镜时长跟当前默认视频模型能接受的时长走，提示词里写清秒数。`,
    ),
    docSkill(
        "higgsfield-camera",
        "higgsfield-camera",
        "景别、运镜与镜头情绪。改编自 higgsfield camera skill。",
        `# 镜头与运镜
运镜名称要写具体，不要只写“镜头很有电影感”。
- 常用运镜：推近 Dolly In、拉远 Dolly Out、横移、升/降、环绕、跟拍、摇镜、变焦。摇镜是机位不动地转，移镜是机位在空间里走，两者要分开写。
- 一镜最多叠两种兼容运动。禁止同一镜又推又拉、又升又降。
- 分阶段运动要写时间：先跟拍 0-3 秒，停住，再推到面部。
- 景别：大远景、远景、中远景、中景、中近景、近景、特写、大特写、插入镜头。对白多用中近景/近景，情绪爆点用特写，信息物用插入。
- 镜头是焦点人物的情绪替身：平静戏不要乱晃，愤怒戏不要无动机地平滑慢推。
- 焦段服务目的：情绪近景可用长焦浅景深，空间关系用较广的景别。
- 微动作写清距离和时间，例如“7 秒内推进 10 到 15 厘米”。
- 连续镜头要有变化：不要三镜重复同一景别和同一种运动。`,
    ),
    docSkill(
        "higgsfield-seedance-2-5",
        "higgsfield-seedance-2-5",
        "多参考图视频提示词、参考职责与结束状态。改编自 Seedance 2.5 规程，生成改走画布默认视频模型。",
        `# 多参考视频提示词
这套规程只借“怎么写多参考视频提示词”，不把出片绑到 Seedance 或 Higgsfield。
- 先判断这一镜是文生、参考图生视频，还是承接上一镜结束状态。画布上有资产图时，优先按参考图生视频写。
- 每张参考图写清职责：锁脸、锁服装、锁场景、锁道具，以及不要继承什么。
- 保真度写明白：完全保持 / 只保持点名部位 / 把某材质转到指定对象 / 只借气氛。
- 参考图不要堆砌。优先少而准：角色正面或有表情的一张、场景一张、关键道具一张。
- 多视图分开写，不要把正侧背糊成一张说明。至少让一张参考带明确表情，避免对白时口型乱编。
- 长动作拆成阶段，每段写结束状态：人在哪、朝哪、手里有什么、情绪停在哪。
- 每镜写清人物站位：画面位置、前后景、身体朝向、脸朝哪，以及同场景里谁始终在画面左、谁在画面右。
- 不兼容的任务拆开，例如激烈打斗和细腻表演不要塞进同一条提示词。
- 对白、音效可以写进提示词，但只保留剧本对白和现场声。
- 画布会把资产图连到视频节点；提示词里用资产名或 @图片N 点名，不要发明不存在的参考编号。
- 不要承诺逐帧精确、锁死参数或与参考图像素级一致。`,
    ),
];

export function ensureProduceWorkflowSkillsInstalled() {
    const store = useChatSkillPacksStore.getState();
    const stale = PRODUCE_WORKFLOW_SKILL_PACKS.filter((pack) => {
        const current = store.getPack(pack.id);
        return !current || current.version !== pack.version || current.systemHint !== pack.systemHint;
    });
    for (const pack of stale) store.upsert(pack);
    return stale.map((pack) => pack.id);
}

export function missingProduceWorkflowSkills(ids: readonly string[]) {
    const store = useChatSkillPacksStore.getState();
    return ids.filter((id) => !store.getPack(id));
}

export function produceWorkflowSkillHint(ids: readonly string[]) {
    return chatSkillsSystemHint([...ids]);
}

export function installProduceWorkflowSkillsWhenReady() {
    const persistApi = useChatSkillPacksStore.persist;
    if (persistApi.hasHydrated()) {
        ensureProduceWorkflowSkillsInstalled();
        return;
    }
    persistApi.onFinishHydration(() => {
        ensureProduceWorkflowSkillsInstalled();
    });
}
