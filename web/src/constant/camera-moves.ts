/**
 * 图片 / 视频生成窗口共用的运镜选项。
 * 现有 20 项 id 保持不变，避免已保存节点失效；
 * 飞书「各种运镜提示词」里与现有项同义的条目合并进原 id，其余按文档补齐。
 */

export type CanvasCameraMoveSchematic =
    | "follow-front"
    | "follow-side"
    | "follow-back"
    | "truck-left"
    | "truck-right"
    | "pedestal-up"
    | "pedestal-down"
    | "tilt-up"
    | "tilt-down"
    | "dolly-in"
    | "dolly-out"
    | "slow-in"
    | "slow-out"
    | "rush-in"
    | "rush-out"
    | "zoom-in"
    | "zoom-out"
    | "snap-zoom"
    | "macro-zoom"
    | "hyper-zoom"
    | "hitchcock"
    | "fpv"
    | "fpv-dive"
    | "fly-through"
    | "oner"
    | "orbit-rise"
    | "orbit-half"
    | "orbit-full"
    | "slow-arc"
    | "low-orbit"
    | "drone-orbit"
    | "handheld"
    | "pov"
    | "bullet-time"
    | "whip-pan"
    | "freeze-frame"
    | "rack-focus"
    | "focus-pull"
    | "robot-arm"
    | "over-shoulder"
    | "fisheye"
    | "wipe-reveal"
    | "crane-up"
    | "crane-down"
    | "drone-flyover"
    | "drone-reveal"
    | "top-down"
    | "dutch-angle";

export type CanvasCameraMove = {
    id: string;
    /** 中文默认名；界面优先走 i18n。 */
    label: string;
    /** 选中后追加到生视频提示词末尾的运镜说明。 */
    prompt: string;
    schematic: CanvasCameraMoveSchematic;
};

export const CANVAS_CAMERA_MOVES: CanvasCameraMove[] = [
    { id: "front-follow", label: "迎面跟拍", schematic: "follow-front", prompt: "运镜：迎面跟拍。镜头在人物正前方后退跟随，始终对着人物正面，步伐平稳，距离和构图基本不变，人物面部保持清晰。" },
    { id: "side-follow", label: "侧面跟拍", schematic: "follow-side", prompt: "运镜：侧面跟拍。镜头与人物平行横移跟随，保持侧面构图，速度与距离和人物一致，背景从画面一侧掠过。" },
    { id: "truck-left", label: "镜头左移", schematic: "truck-left", prompt: "运镜：镜头左移。机位平视水平向左平移，画面内容向右滑过，主体尽量保持在构图中，前景与背景产生视差，移动匀速。" },
    { id: "truck-right", label: "镜头右移", schematic: "truck-right", prompt: "运镜：镜头右移。机位平视水平向右平移，画面内容向左滑过，主体尽量保持在构图中，前景与背景产生视差，移动匀速。" },
    { id: "pedestal-up", label: "镜头上移", schematic: "pedestal-up", prompt: "运镜：镜头上移。机位垂直向上升起，镜头朝向大致不变，从较低处抬到较高处，露出更多上方空间，主体不要出画。" },
    { id: "pedestal-down", label: "镜头下移", schematic: "pedestal-down", prompt: "运镜：镜头下移。机位垂直向下降落，镜头朝向大致不变，从较高处落到较低处，露出更多下方空间，主体不要出画。" },
    { id: "rush-in", label: "急速推进", schematic: "rush-in", prompt: "运镜：急速推进。镜头快速向前逼近主体，景别迅速由远变近，推进干脆，落幅停在主体上。" },
    { id: "rush-out", label: "急速后移", schematic: "rush-out", prompt: "运镜：急速后移。镜头快速向后拉开，景别迅速由近变远，露出更多环境，主体仍留在画面中。" },
    { id: "fpv", label: "FPV穿越机", schematic: "fpv", prompt: "运镜：FPV穿越机。第一人称高速穿越空间，镜头贴近障碍物飞行并带轻微倾斜，路线连续，不要切镜。" },
    { id: "oner", label: "一镜到底", schematic: "oner", prompt: "运镜：一镜到底。整段保持一个连续镜头，中间不切、不跳，用机位移动把动作和空间连贯拍完。" },
    { id: "orbit-rise", label: "盘旋抬升", schematic: "orbit-rise", prompt: "运镜：盘旋抬升。镜头绕主体盘旋的同时逐渐升高，由平视转为略俯视，旋转平稳，主体居中。" },
    { id: "handheld", label: "手持拍摄", schematic: "handheld", prompt: "运镜：手持拍摄。保留轻微的手持晃动和呼吸感，跟随人物动作，不要剧烈抖动，也不要切成固定机位。" },
    { id: "low-orbit", label: "低角度环绕", schematic: "low-orbit", prompt: "运镜：低角度环绕。镜头贴近地面从低处绕主体旋转，强调仰视和体积感，环绕速度均匀。" },
    { id: "pov", label: "第一视角", schematic: "pov", prompt: "运镜：第一视角。画面就是人物双眼所见，镜头随头部转动和行走轻微起伏，不要切到旁观机位。" },
    { id: "hitchcock", label: "希区柯克", schematic: "hitchcock", prompt: "运镜：希区柯克变焦。镜头推进的同时反向变焦，或后拉的同时正向变焦，主体大小基本不变，背景透视被拉伸或压缩。" },
    { id: "bullet-time", label: "子弹时间", schematic: "bullet-time", prompt: "运镜：子弹时间。动作瞬间放慢或近乎冻结，镜头绕凝固的主体旋转，随后动作再恢复正常速度。" },
    { id: "whip-pan", label: "快速摇摄", schematic: "whip-pan", prompt: "运镜：快速摇摄。镜头原地急速横摇，中间画面带运动模糊，摇到新的主体或方向后立刻稳住。" },
    { id: "freeze-frame", label: "定格抽帧", schematic: "freeze-frame", prompt: "运镜：定格抽帧。动作进行中突然定格成静帧，短暂停住后再以抽帧感继续，节奏顿挫清楚。" },
    { id: "rack-focus", label: "焦点转移", schematic: "rack-focus", prompt: "运镜：焦点转移。机位基本不动，焦点从前景清晰转到后景清晰，或从后景转到前景，景深变化可见。" },
    { id: "robot-arm", label: "机械臂", schematic: "robot-arm", prompt: "运镜：机械臂。镜头沿平滑的机械臂轨迹运动，可同时完成推进、升降和环绕，轨迹精确、没有手持晃动。" },
    { id: "slow-dolly-in", label: "慢速推进", schematic: "slow-in", prompt: "运镜：慢速推进。镜头缓慢向前靠近主体，景别逐渐由远变近，运动平稳，不抢戏，把注意力慢慢收到主体上。" },
    { id: "slow-dolly-out", label: "慢速后拉", schematic: "slow-out", prompt: "运镜：慢速后拉。镜头缓慢向后拉开，逐渐露出更多环境，主体仍留在画面中，把焦点从人物转到所处空间。" },
    { id: "macro-zoom", label: "微距变焦", schematic: "macro-zoom", prompt: "运镜：微距变焦。镜头极近距离逼近局部细节，画面从正常尺度推进到微观特写，焦点落在细部纹理上。" },
    { id: "hyper-zoom", label: "超远距变焦", schematic: "hyper-zoom", prompt: "运镜：超远距变焦。一条不间断的轴向变焦，从极大尺度迅速收到人物尺度，中间不切镜，最后落在主体上。" },
    { id: "over-shoulder", label: "过肩镜头", schematic: "over-shoulder", prompt: "运镜：过肩镜头。镜头越过前景人物的肩背拍摄对面主体，前景肩部略虚，主体面部清晰，适合对话与对峙。" },
    { id: "fisheye", label: "鱼眼镜头", schematic: "fisheye", prompt: "运镜：鱼眼镜头。使用夸张广角，画面边缘向外弯曲，空间被拉伸，带一点窥视和压迫感，主体仍在画面中心。" },
    { id: "wipe-reveal", label: "遮挡后显露", schematic: "wipe-reveal", prompt: "运镜：遮挡后显露。开场主体被前景遮挡，镜头横向移开遮挡物，主体逐渐露出来，最后完整入画。" },
    { id: "fly-through", label: "穿拍镜头", schematic: "fly-through", prompt: "运镜：穿拍镜头。镜头向前穿过门窗、玻璃或栏杆等实体开口，把视线带进后面的空间，过程连续不切镜。" },
    { id: "focus-pull", label: "模糊变清晰", schematic: "focus-pull", prompt: "运镜：模糊变清晰。机位基本不动，画面从整体虚焦逐渐收到主体清晰，焦点变化可见。" },
    { id: "tilt-up", label: "向上仰拍", schematic: "tilt-up", prompt: "运镜：向上仰拍。机位基本不动，镜头从下往上摇，由低处摇到主体面部或上方，逐步建立人物存在感。" },
    { id: "tilt-down", label: "向下俯拍", schematic: "tilt-down", prompt: "运镜：向下俯拍。机位基本不动，镜头从上往下摇，由面部或高处摇到脚部或下方细节。" },
    { id: "orbit-half", label: "半环绕", schematic: "orbit-half", prompt: "运镜：半环绕。镜头绕主体转动约一百八十度，与主体距离大致不变，从一侧转到另一侧，主体保持居中。" },
    { id: "orbit-full", label: "快速全环绕", schematic: "orbit-full", prompt: "运镜：快速全环绕。镜头快速绕主体转一整圈，背景被甩成动感，主体始终在画面中心。" },
    { id: "slow-arc", label: "慢速弧形", schematic: "slow-arc", prompt: "运镜：慢速弧形运镜。镜头沿弧线缓慢绕到主体侧面，距离变化很小，轮廓逐渐显现，运动克制。" },
    { id: "crane-up", label: "摇臂上抬", schematic: "crane-up", prompt: "运镜：摇臂上抬。镜头一边升高一边略向后退，视野变宽，由近处转为更高更远的俯看，露出周围环境。" },
    { id: "crane-down", label: "摇臂下降", schematic: "crane-down", prompt: "运镜：摇臂下降。镜头从较高较远处缓缓落到主体附近，视野收窄，重新聚焦到人物。" },
    { id: "zoom-in", label: "平滑内变焦", schematic: "zoom-in", prompt: "运镜：平滑内变焦。机位固定不动，焦距慢慢拉近，主体在画面中逐渐变大，背景被压缩。" },
    { id: "zoom-out", label: "平滑外变焦", schematic: "zoom-out", prompt: "运镜：平滑外变焦。机位固定不动，焦距慢慢拉远，主体在画面中逐渐变小，周围环境更多露出来。" },
    { id: "snap-zoom", label: "急速变焦", schematic: "snap-zoom", prompt: "运镜：急速变焦。机位基本不动，焦距突然快速推到主体，中间几乎没有过渡，落幅停在主体上。" },
    { id: "drone-flyover", label: "无人机俯掠", schematic: "drone-flyover", prompt: "运镜：无人机高空俯掠。镜头在高空向前飞过，俯瞰下方场景，人物显得很小，环境尺度很大。" },
    { id: "drone-reveal", label: "史诗揭露", schematic: "drone-reveal", prompt: "运镜：无人机史诗级揭露。镜头先被前景地形挡住，随后升高并略作旋转，把后方的主体和开阔景观揭出来。" },
    { id: "drone-orbit", label: "无人机环绕", schematic: "drone-orbit", prompt: "运镜：无人机大范围环绕。镜头在空中绕主体大圈飞行，主体保持居中，周围环境随之转动，尺度感强。" },
    { id: "top-down", label: "上帝视角", schematic: "top-down", prompt: "运镜：上帝视角。镜头从正上方垂直向下拍摄，场景被看成平面布局，可带轻微旋转，主体位于画面中心。" },
    { id: "fpv-dive", label: "穿越机俯冲", schematic: "fpv-dive", prompt: "运镜：穿越机俯冲。第一人称高速向下俯冲，贴近建筑或地形下落，速度感强，路线连续不切镜。" },
    { id: "dutch-angle", label: "荷兰角", schematic: "dutch-angle", prompt: "运镜：荷兰角。画面故意倾斜，地平线不平，构图失衡，用来表现不安或混乱，主体仍可辨认。" },
    { id: "follow-behind", label: "背向跟拍", schematic: "follow-back", prompt: "运镜：背向跟拍。镜头在主体身后向前跟随，始终看着主体后背，保持大致距离，前方道路或空间不断展开。" },
];

const CAMERA_MOVE_BY_ID = new Map(CANVAS_CAMERA_MOVES.map((item) => [item.id, item]));

export function getCanvasCameraMove(id: unknown): CanvasCameraMove | undefined {
    const key = typeof id === "string" ? id.trim() : "";
    return key ? CAMERA_MOVE_BY_ID.get(key) : undefined;
}

/** 生图 / 生视频时追加的运镜段。未选择时返回空串，调用方不要改原提示词。 */
export function buildCameraMovePrompt(id: unknown): string {
    return getCanvasCameraMove(id)?.prompt || "";
}
