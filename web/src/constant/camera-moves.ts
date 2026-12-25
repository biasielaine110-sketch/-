/**
 * 视频生成窗口的运镜选项。
 * 名称与可选顺序按视频窗口「运镜」面板：迎面跟拍 … 机械臂，共 20 项。
 */

export type CanvasCameraMove = {
    id: string;
    label: string;
    /** 选中后追加到生视频提示词末尾的运镜说明。 */
    prompt: string;
};

export const CANVAS_CAMERA_MOVES: CanvasCameraMove[] = [
    { id: "front-follow", label: "迎面跟拍", prompt: "运镜：迎面跟拍。镜头在人物正前方后退跟随，始终对着人物正面，步伐平稳，人物面部保持清晰。" },
    { id: "side-follow", label: "侧面跟拍", prompt: "运镜：侧面跟拍。镜头与人物平行横移跟随，保持侧面构图，速度与人物一致，背景从画面一侧掠过。" },
    { id: "truck-left", label: "镜头左移", prompt: "运镜：镜头左移。机位水平向左平移，画面内容向右滑过，主体尽量保持在构图中，移动匀速。" },
    { id: "truck-right", label: "镜头右移", prompt: "运镜：镜头右移。机位水平向右平移，画面内容向左滑过，主体尽量保持在构图中，移动匀速。" },
    { id: "pedestal-up", label: "镜头上移", prompt: "运镜：镜头上移。机位垂直向上升起，从较低处抬到较高处，露出更多上方空间，主体不要出画。" },
    { id: "pedestal-down", label: "镜头下移", prompt: "运镜：镜头下移。机位垂直向下降落，从较高处落到较低处，露出更多下方空间，主体不要出画。" },
    { id: "rush-in", label: "急速推进", prompt: "运镜：急速推进。镜头快速向前逼近主体，景别迅速由远变近，推进干脆，落幅停在主体上。" },
    { id: "rush-out", label: "急速后移", prompt: "运镜：急速后移。镜头快速向后拉开，景别迅速由近变远，露出更多环境，主体仍留在画面中。" },
    { id: "fpv", label: "FPV穿越机", prompt: "运镜：FPV穿越机。第一人称高速穿越空间，镜头贴近障碍物飞行并带轻微倾斜，路线连续，不要切镜。" },
    { id: "oner", label: "一镜到底", prompt: "运镜：一镜到底。整段保持一个连续镜头，中间不切、不跳，用机位移动把动作和空间连贯拍完。" },
    { id: "orbit-rise", label: "盘旋抬升", prompt: "运镜：盘旋抬升。镜头绕主体盘旋的同时逐渐升高，由平视转为略俯视，旋转平稳，主体居中。" },
    { id: "handheld", label: "手持拍摄", prompt: "运镜：手持拍摄。保留轻微的手持晃动和呼吸感，跟随人物动作，不要剧烈抖动，也不要切成固定机位。" },
    { id: "low-orbit", label: "低角度环绕", prompt: "运镜：低角度环绕。镜头贴近地面从低处绕主体旋转，强调仰视和体积感，环绕速度均匀。" },
    { id: "pov", label: "第一视角", prompt: "运镜：第一视角。画面就是人物双眼所见，镜头随头部转动和行走轻微起伏，不要切到旁观机位。" },
    { id: "hitchcock", label: "希区柯克", prompt: "运镜：希区柯克变焦。镜头推进的同时反向变焦，或后拉的同时正向变焦，主体大小基本不变，背景透视被拉伸或压缩。" },
    { id: "bullet-time", label: "子弹时间", prompt: "运镜：子弹时间。动作瞬间放慢或近乎冻结，镜头绕凝固的主体旋转，随后动作再恢复正常速度。" },
    { id: "whip-pan", label: "快速摇摄", prompt: "运镜：快速摇摄。镜头原地急速横摇，中间画面带运动模糊，摇到新的主体或方向后立刻稳住。" },
    { id: "freeze-frame", label: "定格抽帧", prompt: "运镜：定格抽帧。动作进行中突然定格成静帧，短暂停住后再以抽帧感继续，节奏顿挫清楚。" },
    { id: "rack-focus", label: "焦点转移", prompt: "运镜：焦点转移。机位基本不动，焦点从前景清晰转到后景清晰，或从后景转到前景，景深变化可见。" },
    { id: "robot-arm", label: "机械臂", prompt: "运镜：机械臂。镜头沿平滑的机械臂轨迹运动，可同时完成推进、升降和环绕，轨迹精确、没有手持晃动。" },
];

const CAMERA_MOVE_BY_ID = new Map(CANVAS_CAMERA_MOVES.map((item) => [item.id, item]));

export function getCanvasCameraMove(id: unknown): CanvasCameraMove | undefined {
    const key = typeof id === "string" ? id.trim() : "";
    return key ? CAMERA_MOVE_BY_ID.get(key) : undefined;
}

/** 生视频时追加的运镜段。未选择时返回空串，调用方不要改原提示词。 */
export function buildCameraMovePrompt(id: unknown): string {
    return getCanvasCameraMove(id)?.prompt || "";
}
