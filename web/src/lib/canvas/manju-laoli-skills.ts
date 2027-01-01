/**
 * 漫剧老李 V9.5.25 压成画布文档技能。
 * 原文 Markdown 仍留在 web/src/skills/manju-laoli，运行时只送当前步骤用得上的精简规程。
 * 出图、出视频仍走画布节点和当前偏好模型，不调用 Seedance，也不启动 Python 工作台。
 */
import type { LocalSkillPack } from "@/lib/chat-skill-pack";
import { useChatSkillPacksStore } from "@/stores/use-chat-skill-packs-store";

export const MANJU_LAOLI_SKILL_VERSION = "laoli-canvas-9525";
export const LAOLI_DOC_HINT_CHARS = 8_000;

export const LAOLI_SCRIPT_SKILL_IDS = ["laoli-director", "laoli-script"] as const;
export const LAOLI_ASSET_SKILL_IDS = ["laoli-director", "laoli-asset"] as const;
export const LAOLI_SHOT_SKILL_IDS = ["laoli-director", "laoli-storyboard", "laoli-feed", "laoli-qc"] as const;
export const LAOLI_COMBAT_SKILL_IDS = ["laoli-combat"] as const;

const CANVAS_ADAPT = [
    "这是画布「出片工作流-漫剧老李」调用的规程，改编自漫剧老李 V9.5.25。",
    "原文仍按 V9.5.25 的剧本、资产、分镜、投喂和机检口径执行，这里只保留画布当前步骤能落地的规则。",
    "只产出文本，不生图、不生视频、不运行 Python、不打开迷你工作台。",
    "真正出图出视频由画布节点完成，模型跟随当前画布偏好。",
    "节点上已经选好的发行、画幅、动作强度和风格直接使用，不要再停下来发开场锁确认卡。",
].join("");

function docSkill(id: string, alias: string, description: string, body: string): LocalSkillPack {
    const systemHint = `${CANVAS_ADAPT}\n\n${body}`.trim();
    if (systemHint.length > LAOLI_DOC_HINT_CHARS) throw new Error(`漫剧老李技能 ${id} 超过画布文档上限`);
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
- 发行轨只用节点已选的国内或海外。国内守常规短剧合规；海外仍不写未成年人相关内容。不写校园霸凌，不写把未成年人写成欲望对象。
- 动作强度只在节点选了 R1、R2 或 R3 时使用。没选时不要写动作强度。没写打戏时按文戏处理。
- 节点已选风格时，提示词跟着该风格的光影、色调和材质写。没选风格时按剧本题材写看得见的光影，不另停下来问画风。
- 角色板默认 16:9 四格横排。场景默认单张空镜。不另出五宫格、白模或黑白故事板。
- 参考图在画布上按连线写成 @图片N，并写清这张图锁脸、锁服装、锁场景还是锁道具。
- 提示词里不写平台参数、分辨率、帧率和模型名。
- 不索要用户先交图。缺图不阻断文本产出。
- 多段衔接默认换机位硬切：演满到最后一帧直接切。不写末尾 0.5 秒定格，也不写接口余量。只有节点或用户明确要求尾帧承接时，才写末尾短暂停稳。
- 动作和表情写成镜头能直接拍到的部位变化，不写气息一滞、破碎感、松弛感、眼神深邃这类给人看的抽象词。`,
    ),
    docSkill(
        "laoli-script",
        "漫剧老李剧本",
        "漫剧老李短剧剧本：可拍分场、人物冲突和对白。",
        `# 漫剧老李剧本
只写可拍摄的中文分场剧本。
- 一集只保留一个主冲突。开场尽快进入人物动作，不先写长段说明，开篇不连写两个没有人物的空镜。
- 场景标题用「内/外 · 地点 · 时间」。动作写看得见的位移、手部和表情变化。
- 对白写成「角色：台词」，口语，能在镜头时长里说完。不写旁白解说剧情。不写「凭你也配」这类不像人说的怪词。
- 人物要有明确欲望和对手。冲突靠选择升级，结局由人物行为造成。
- 有名字、有台词、有互动、反复出场或推动情节的人物都要出场，不要只写主角。
- 有参考文本、参考图或参考视频时，只吸收人物、场景和节奏，不复述成片解说。
- 用户要求优化已有剧本时，保留原稿事件、人物、场次顺序和结局。不新增人物，不删场，不改情节结果。只补神态、动作、站位，并把书面台词改成这个角色会说出口的口语。不改谁在说，不删关键信息。
- 不改成梗概，不输出创作说明，不提外部平台。`,
    ),
    docSkill(
        "laoli-asset",
        "漫剧老李资产",
        "漫剧老李资产锁定：角色、场景、道具各出一条生图提示词。",
        `# 漫剧老李资产
先从剧本抽出角色、场景、道具三张清单，再写生图提示词。只输出工作流要求的 JSON。
- 每个角色只出一条。title 只用角色名。不要把同一人拆成定妆、半身、三视图多条。
- 角色要覆盖剧本里所有会露脸、开口或有动作的人物。有名字、有台词、有互动、反复出场或推动情节的重要配角也要各出一条。只有无姓名、无台词、一闪而过的背景群演才不单列。
- 不同角色的脸、发型、体态和服装颜色要能区分，不要写成同一张模板脸。
- 角色图是一张 16:9 四格横排设定板：正面半身、侧面半身、正面全身、背面全身。四格是同一个人、同一套服装。写清年龄感、脸型、发型、体态、服装材质和颜色。画面无文字、无边框。不要写成 2×2。
- 每个场景只出一条，画面里不出现人物。室外大场景、街景、大远景和竖屏用 16:9，保住完整天际线。横屏里的大中型室内可用 21:9，写清左右动线和主要家具。不要把两个场景写进同一条。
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
- 先写这一场 00:00 的站位：谁在画面左、中、右，前中后景，身体和脸朝哪，手里有什么。后续镜承接上一镜，左右归属不对调。站位只写开场状态，不提前写出后半镜才出现的道具变化。
- 角色第一次近景或特写之前，先让他在全景、双人或过肩镜里露面，或明确走进画面。
- 全景、大全景、远景、大远景必须逐个点名本镜全部在场角色及画面方位，不写众人、两翼、几人这类模糊群称。
- 景别用特写、近景、中近景、中景、全景、远景。相邻镜拉开景别或换机位，避免连着三镜同景别同运镜。
- 一镜只保留一个主动作。动作写成看得见的节拍，并写结束时人停在哪。
- 单手特写必须交代另一只手在做什么。角色在画左，伸出的手和手里的道具也从画左出现。
- 对白逐句保留，写成「角色：台词」。不删上游剧本里的对白。超过 1.2 秒的镜头，台词不超过每秒 6 个字；说不完就拆镜或拉长。
- 单镜按内容取 4 到 8 秒，最多 24 镜。
- 声音只保留对白和现场声。不写配乐、歌曲、哼唱、旁白。
- assetTitles 只写已确认资产名本身。`,
    ),
    docSkill(
        "laoli-combat",
        "漫剧老李打戏",
        "漫剧老李打戏分镜：攻防因果、受击反应和动作强度。",
        `# 漫剧老李打戏
剧本出现打斗、追逐或法术对抗，或节点已选动作强度时使用。
- 锁里写了动作强度时，按那一档的具体写法执行。锁里没写时，只写看得见的出手、命中和受击，不套档。
- R1 写实克制：动作写短、幅度小。开局不强制硬撞，1.5秒内发生攻防接触即可。以真实受力反馈为主：身体被打偏、后退、脚步犁地，手里的东西还在不在。不强制气爆和特效。允许收势或悬念收尾。不套高燃套路，不写大招光效盖住人物。
- R2 商业高燃：开局0.5秒内出现对立招式正面硬撞。至少一段近景连续对招。打击点明确，受击者身体被打偏、后退或倒地，并有气爆或环境反馈。8到12秒出现局势逆转。最后一帧停在终结技命中、重创失衡或冲击波炸开，不写平缓收势。蓄力在运动中完成，不写站桩对峙。
- R3 玄幻大招：开局必有硬撞。用法宝、术法和能量对打，不硬套武侠拳脚。先写出手，再写命中和受击，特效服务动作，不让光效盖住人物。常规交锋能量色和大招能量色分开。终结技按破局、绽放、余震展开，最后一帧停在最高潮定格。
- 每一招写清谁先出手、打到哪里、对方怎么偏、怎么退、手里的东西还在不在。
- 打斗镜短于文戏对白镜。不写连续站桩：不能连着 3 镜既没有攻防也没有台词。
- 手部特写写清是哪一只手。多人同场时，后景人物要有视线或躲闪，不要全员木桩。
- 全景里不拍掏钥匙、按开关这类小道具细动作。单镜不要让三个人做成过肩对峙。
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
3. 【画面】写景别、运镜、人物动作、受击或表情变化。运镜写推、拉、摇、移、跟，或写固定。动作写成具体部位和肉眼能看见的变化。
4. 【对白】逐句写「角色：台词」。没人说话写「对白：无」。台词本身不要再套一层【】。
5. 【声音】只写现场声。不写配乐，不写旁白。
6. 【结束】写这一镜最后停在哪个动作和位置。换机位硬切时演满到最后一帧，不写末尾定格。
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
- 超过 1.2 秒的对白镜，台词没有超过每秒 6 个字。
- 没有配乐、BGM、歌曲、旁白。
- 没有要求画面出现字幕或水印。台词没有再套【】。
- 没有让角色在前面镜头从未露面，却突然特写出现。
- 全景、远景里的在场角色都已点名，没有写众人、两翼。
- 同一场后续镜没有把左右站位对调。
- 道具状态变化前有手部动作。
- 换机位硬切的镜头没有写末尾定格或接口余量。
- 没有写模型名，不写平台参数。`,
    ),
];

export function laoliNeedsCombat(script: string) {
    return /打斗|打架|交手|搏斗|厮杀|追杀|对打|拳|刀|剑|棍|枪战|武功|招式|法术/.test(script);
}

export function laoliShotSkillIds(script: string, intensity?: string) {
    const selected = intensity === "R1" || intensity === "R2" || intensity === "R3";
    return laoliNeedsCombat(script) || selected ? [...LAOLI_SHOT_SKILL_IDS, ...LAOLI_COMBAT_SKILL_IDS] : [...LAOLI_SHOT_SKILL_IDS];
}

export function ensureManjuLaoliSkillsInstalled() {
    const store = useChatSkillPacksStore.getState();
    const stale = MANJU_LAOLI_SKILL_PACKS.filter((pack) => {
        const current = store.getPack(pack.id);
        return !current || current.version !== pack.version || current.systemHint !== pack.systemHint;
    });
    for (const pack of stale) store.upsert(pack);
    const live = new Set(MANJU_LAOLI_SKILL_PACKS.map((pack) => pack.id));
    for (const pack of store.packs) {
        if (pack.id.startsWith("laoli-") && !live.has(pack.id)) store.uninstall(pack.id);
    }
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
