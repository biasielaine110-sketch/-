/**
 * 漫剧老李 V9.0.0 压成画布文档技能。
 * 原文远超画布单份 8000 字上限，这里只保留画布能执行的规程。
 * 出图、出视频仍走画布节点和当前偏好模型，不调用 Seedance，也不启动 Python 工作台。
 */
import type { LocalSkillPack } from "@/lib/chat-skill-pack";
import { useChatSkillPacksStore } from "@/stores/use-chat-skill-packs-store";

export const MANJU_LAOLI_SKILL_VERSION = "laoli-canvas-2";

export const LAOLI_SCRIPT_SKILL_IDS = ["laoli-director", "laoli-script"] as const;
export const LAOLI_ASSET_SKILL_IDS = ["laoli-director", "laoli-asset"] as const;
export const LAOLI_SHOT_SKILL_IDS = ["laoli-director", "laoli-storyboard", "laoli-feed", "laoli-qc"] as const;
export const LAOLI_COMBAT_SKILL_IDS = ["laoli-combat"] as const;

const CANVAS_ADAPT = [
    "这是画布「出片工作流-漫剧老李」调用的规程，改编自漫剧老李 V9.0.0。",
    "只产出文本，不生图、不生视频、不运行 Python、不打开迷你工作台。",
    "真正出图出视频由画布节点完成，模型跟随当前画布偏好。",
    "节点上已经选好的发行、画幅、动作强度直接使用，不要再停下来追问。",
].join("");

function docSkill(id: string, alias: string, description: string, body: string): LocalSkillPack {
    const systemHint = `${CANVAS_ADAPT}\n\n${body}`.trim();
    if (systemHint.length > 8000) throw new Error(`漫剧老李技能 ${id} 超过画布文档上限`);
    return {
        id,
        name: id,
        alias,
        description,
        version: MANJU_LAOLI_SKILL_VERSION,
        kind: "doc",
        tools: [],
        systemHint,
    };
}

export const MANJU_LAOLI_SKILL_PACKS: LocalSkillPack[] = [
    docSkill(
        "laoli-director",
        "漫剧老李总控",
        "漫剧老李开场锁、资产先行和画布出片边界。",
        `# 漫剧老李总控
全流程顺序固定：剧本 → 资产 → 分镜 → 投喂提示词 → 文本机检。资产没锁定之前，不写分镜，不写视频提示词。
- 同一角色跨镜、跨段保持脸、发型、服装、伤势和手持物。场景和道具也先锁定再引用。
- 画幅只用节点已选的 9:16、16:9 或 21:9，全片统一。
- 发行轨只用节点已选的国内或海外。国内守常规短剧合规；海外仍不写未成年人相关内容。
- 动作强度只用节点已选的 R1 写实克制、R2 商业高燃、R3 玄幻大招。没写打戏时按文戏处理。
- 参考图在画布上按连线写成 @图片N，并写清这张图锁脸、锁服装、锁场景还是锁道具。
- 提示词里不写平台参数、分辨率、帧率和模型名。
- 不索要用户先交图。缺图不阻断文本产出。
- 多段衔接默认换机位硬切，演满到最后一帧。只有明确要求承接时，才写末尾短暂停稳。`,
    ),
    docSkill(
        "laoli-script",
        "漫剧老李剧本",
        "漫剧老李短剧剧本：可拍分场、人物冲突和对白。",
        `# 漫剧老李剧本
只写可拍摄的中文分场剧本。
- 一集只保留一个主冲突。开场尽快进入人物动作，不先写长段说明。
- 场景标题用「内/外 · 地点 · 时间」。动作写看得见的位移、手部和表情变化。
- 对白写成「角色：台词」，口语，能在镜头时长里说完。不写旁白解说剧情。
- 人物要有明确欲望和对手。冲突靠选择升级，结局由人物行为造成。
- 有参考文本、参考图或参考视频时，只吸收人物、场景和节奏，不复述成片解说。
- 用户要求优化已有剧本时，保留原稿事件、人物和台词意思，只补神态、动作、站位，并把台词改成口语。
- 不改成梗概，不输出创作说明，不提外部平台。`,
    ),
    docSkill(
        "laoli-asset",
        "漫剧老李资产",
        "漫剧老李资产锁定：角色、场景、道具各出一条生图提示词。",
        `# 漫剧老李资产
先从剧本抽出角色、场景、道具三张清单，再写生图提示词。
- 每个角色只出一条。title 只用角色名。不要把同一人拆成定妆、半身、三视图多条。
- 角色图是一张设定板：同一人、同一套服装。写清年龄感、脸型、发型、体态、服装材质和颜色。画面无文字、无边框。
- 角色板默认 16:9 四格横排：正面半身、侧面半身、正面全身、背面全身。同一张图里四格是同一个人。
- 每个场景只出一条。室外大场景和竖屏用 16:9。横屏里的大中型室内可用 21:9，写清左右动线和主要家具。不要把两个场景写进同一条。
- 每件关键道具只出一条，默认 16:9 单体静物。只出现这一件道具，不出现人手、人脸。
- 不同角色、不同场景、不同道具必须分开写。
- 提示词按当前画布生图模型来写，不写死某个外部模型名。`,
    ),
    docSkill(
        "laoli-storyboard",
        "漫剧老李分镜",
        "漫剧老李文戏分镜：景别、站位、动作节拍和对白。",
        `# 漫剧老李文戏分镜
把已确认剧本拆成连续镜头，不重新编剧。
- 先写这一场 00:00 的站位：谁在画面左、中、右，前中后景，身体和脸朝哪，手里有什么。后续镜承接上一镜，左右归属不对调。
- 角色第一次近景或特写之前，先让他在全景、双人或过肩镜里露面，或明确走进画面。
- 景别用特写、近景、中近景、中景、全景、远景。相邻镜拉开景别或换机位，避免连着三镜同景别同运镜。
- 一镜只保留一个主动作。动作写成看得见的节拍，并写结束时人停在哪。
- 对白逐句保留，写成「角色：台词」。不删上游剧本里的对白。
- 单镜按内容取 4 到 8 秒。对白镜按大约每秒 4 到 6 个字估算，说不完就拆镜。
- 声音只保留对白和现场声。不写配乐、歌曲、哼唱。
- assetTitles 只写已确认资产名本身。`,
    ),
    docSkill(
        "laoli-combat",
        "漫剧老李打戏",
        "漫剧老李打戏分镜：攻防因果、受击反应和动作强度。",
        `# 漫剧老李打戏
只在剧本出现打斗、追逐或法术对抗时使用。
- R1 写实克制：动作短、幅度小，受击后有停顿和呼吸。
- R2 商业高燃：攻防清楚，打击点明确，受击者身体被打偏、后退或倒地。
- R3 玄幻大招：特效服务动作，先有出手，再有命中和受击，不让光效盖住人物。
- 每一招写清谁先出手、打到哪里、对方怎么偏、怎么退、手里的东西还在不在。
- 不写连续站桩。打斗镜短于文戏对白镜。
- 手部特写写清是哪一只手。多人同场时，后景人物要有视线或躲闪，不要全员木桩。
- 全程按正常速度写，不写慢动作充时长。`,
    ),
    docSkill(
        "laoli-feed",
        "漫剧老李投喂",
        "漫剧老李投喂提示词：站位、时间轴、对白和参考图职责。",
        `# 漫剧老李投喂
把分镜收成可直接交给画布视频节点的提示词。不改剧情，不删对白。
每镜 prompt 按这个顺序写：
1. 【画幅】写节点已选画幅。
2. 【站位】写 00:00 的人物位置和朝向，不提前写出后半段才出现的道具变化。
3. 【画面】写景别、运镜、人物动作、受击或表情变化。运镜写推、拉、摇、移、跟，或写固定。
4. 【对白】逐句写「角色：台词」。没人说话写「对白：无」。
5. 【声音】只写现场声。不写配乐。
6. 【结束】写这一镜最后停在哪个动作和位置。
- 参考资产用资产名点名。画布铺视频时会补上 @图片N。
- 角色在画左，他伸出的手和手里的道具也从画左出现。
- 道具被拿起、打开或放下之前，先写手的动作。
- 不写字幕，不写水印，不写“同上”“保持一致”这类空话。
- 台词必须能在这一镜秒数里说完。`,
    ),
    docSkill(
        "laoli-qc",
        "漫剧老李机检",
        "漫剧老李文本机检：对白、站位、声音和参考资产。",
        `# 漫剧老李文本机检
分镜和投喂稿交出去之前，按下面几条自检。有一条不过就改完再交。
- 每镜都有站位、秒数、画面动作和资产名。
- 剧本里的对白在分镜里都能找到，没有漏句。
- 没有配乐、BGM、歌曲、旁白。
- 没有要求画面出现字幕或水印。
- 没有让角色在前面镜头从未露面，却突然特写出现。
- 同一场后续镜没有把左右站位对调。
- 道具状态变化前有手部动作。
- 不写模型名，不写平台参数。`,
    ),
];

export function laoliNeedsCombat(script: string) {
    return /打斗|打架|交手|搏斗|厮杀|追杀|对打|拳|刀|剑|棍|枪战|武功|招式|法术/.test(script);
}

export function laoliShotSkillIds(script: string) {
    return laoliNeedsCombat(script) ? [...LAOLI_SHOT_SKILL_IDS, ...LAOLI_COMBAT_SKILL_IDS] : [...LAOLI_SHOT_SKILL_IDS];
}

export function ensureManjuLaoliSkillsInstalled() {
    const store = useChatSkillPacksStore.getState();
    const stale = MANJU_LAOLI_SKILL_PACKS.filter((pack) => {
        const current = store.getPack(pack.id);
        return !current || current.version !== pack.version || current.systemHint !== pack.systemHint;
    });
    for (const pack of stale) store.upsert(pack);
    return stale.map((pack) => pack.id);
}

export function missingManjuLaoliSkills(ids: readonly string[]) {
    const store = useChatSkillPacksStore.getState();
    return ids.filter((id) => !store.getPack(id));
}

export function installManjuLaoliSkillsWhenReady() {
    const persistApi = useChatSkillPacksStore.persist;
    if (persistApi.hasHydrated()) {
        ensureManjuLaoliSkillsInstalled();
        return;
    }
    persistApi.onFinishHydration(() => {
        ensureManjuLaoliSkillsInstalled();
    });
}
