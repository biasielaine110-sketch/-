import type { CanvasCameraMoveSchematic } from "@/constant/camera-moves";

type CameraMoveSchematicProps = {
    kind: CanvasCameraMoveSchematic;
    accent?: string;
    muted?: string;
};

/** 运镜悬停用的轻量示意图：线条画面 + 方向箭头，不依赖外部素材。 */
export function CameraMoveSchematic({ kind, accent = "#38bdf8", muted = "#94a3b8" }: CameraMoveSchematicProps) {
    return (
        <svg viewBox="0 0 168 92" width="100%" height="92" aria-hidden="true" style={{ display: "block" }}>
            <defs>
                <marker id="cm-arrow" markerWidth="7" markerHeight="7" refX="6" refY="3.5" orient="auto">
                    <path d="M0 0 L7 3.5 L0 7 Z" fill={accent} />
                </marker>
            </defs>
            <rect x="1" y="1" width="166" height="90" rx="10" fill="rgba(15,23,42,0.35)" stroke={muted} strokeOpacity="0.35" />
            {renderSchematic(kind, accent, muted)}
        </svg>
    );
}

function renderSchematic(kind: CanvasCameraMoveSchematic, accent: string, muted: string) {
    switch (kind) {
        case "follow-front":
            return (
                <>
                    <Subject x={108} y={46} color={accent} />
                    <Camera x={46} y={50} color={muted} />
                    <Arrow d="M62 46 H40" color={accent} />
                    <text x="84" y="78" fill={muted} fontSize="9" textAnchor="middle">镜头后退 · 对着正面</text>
                </>
            );
        case "follow-side":
            return (
                <>
                    <Subject x={84} y={42} color={accent} />
                    <Camera x={84} y={68} color={muted} />
                    <Arrow d="M50 62 H118" color={accent} />
                    <text x="84" y="82" fill={muted} fontSize="9" textAnchor="middle">侧面平行跟随</text>
                </>
            );
        case "follow-back":
            return (
                <>
                    <Camera x={42} y={50} color={muted} />
                    <Subject x={96} y={46} color={accent} facing="back" />
                    <Arrow d="M58 46 H78" color={accent} />
                    <text x="84" y="78" fill={muted} fontSize="9" textAnchor="middle">从背后向前跟</text>
                </>
            );
        case "truck-left":
            return (
                <>
                    <Subject x={96} y={44} color={accent} />
                    <Camera x={58} y={62} color={muted} />
                    <Arrow d="M78 62 H36" color={accent} />
                    <Parallax color={muted} />
                    <text x="84" y="82" fill={muted} fontSize="9" textAnchor="middle">机位向左平移</text>
                </>
            );
        case "truck-right":
            return (
                <>
                    <Subject x={72} y={44} color={accent} />
                    <Camera x={110} y={62} color={muted} />
                    <Arrow d="M90 62 H132" color={accent} />
                    <Parallax color={muted} />
                    <text x="84" y="82" fill={muted} fontSize="9" textAnchor="middle">机位向右平移</text>
                </>
            );
        case "pedestal-up":
            return (
                <>
                    <Subject x={108} y={50} color={accent} />
                    <Camera x={48} y={62} color={muted} />
                    <Arrow d="M48 54 V28" color={accent} />
                    <text x="96" y="80" fill={muted} fontSize="9" textAnchor="middle">机位垂直上升</text>
                </>
            );
        case "pedestal-down":
            return (
                <>
                    <Subject x={108} y={42} color={accent} />
                    <Camera x={48} y={32} color={muted} />
                    <Arrow d="M48 40 V66" color={accent} />
                    <text x="96" y="80" fill={muted} fontSize="9" textAnchor="middle">机位垂直下降</text>
                </>
            );
        case "tilt-up":
            return (
                <>
                    <Subject x={108} y={40} color={accent} />
                    <Camera x={42} y={58} color={muted} />
                    <path d="M54 54 Q78 28 104 34" fill="none" stroke={accent} strokeWidth="2" markerEnd="url(#cm-arrow)" />
                    <text x="84" y="80" fill={muted} fontSize="9" textAnchor="middle">镜头向上摇</text>
                </>
            );
        case "tilt-down":
            return (
                <>
                    <Subject x={108} y={50} color={accent} />
                    <Camera x={42} y={36} color={muted} />
                    <path d="M54 40 Q78 68 108 58" fill="none" stroke={accent} strokeWidth="2" markerEnd="url(#cm-arrow)" />
                    <text x="84" y="80" fill={muted} fontSize="9" textAnchor="middle">镜头向下摇</text>
                </>
            );
        case "dolly-in":
        case "slow-in":
        case "rush-in":
            return (
                <>
                    <Subject x={118} y={44} color={accent} />
                    <Camera x={40} y={50} color={muted} />
                    <Arrow d={kind === "rush-in" ? "M56 46 H96" : "M56 46 H88"} color={accent} />
                    <text x="84" y="80" fill={muted} fontSize="9" textAnchor="middle">{kind === "slow-in" ? "缓慢向前推进" : kind === "rush-in" ? "快速向前推进" : "向前推进"}</text>
                </>
            );
        case "dolly-out":
        case "slow-out":
        case "rush-out":
            return (
                <>
                    <Subject x={118} y={44} color={accent} />
                    <Camera x={70} y={50} color={muted} />
                    <Arrow d="M58 46 H30" color={accent} />
                    <text x="84" y="80" fill={muted} fontSize="9" textAnchor="middle">{kind === "slow-out" ? "缓慢向后拉开" : "快速向后拉开"}</text>
                </>
            );
        case "zoom-in":
        case "snap-zoom":
        case "macro-zoom":
            return (
                <>
                    <rect x="46" y="22" width="76" height="46" rx="4" fill="none" stroke={muted} />
                    <rect x={kind === "macro-zoom" ? 70 : 62} y={kind === "macro-zoom" ? 34 : 30} width={kind === "macro-zoom" ? 28 : 44} height={kind === "macro-zoom" ? 22 : 30} rx="3" fill="none" stroke={accent} />
                    <Arrow d="M28 46 H44" color={accent} />
                    <text x="84" y="80" fill={muted} fontSize="9" textAnchor="middle">{kind === "macro-zoom" ? "推到微观特写" : kind === "snap-zoom" ? "突然推近" : "机位不动 · 拉近"}</text>
                </>
            );
        case "zoom-out":
            return (
                <>
                    <rect x="62" y="30" width="44" height="30" rx="3" fill="none" stroke={muted} />
                    <rect x="42" y="20" width="84" height="50" rx="4" fill="none" stroke={accent} />
                    <Arrow d="M40 46 H22" color={accent} />
                    <text x="84" y="80" fill={muted} fontSize="9" textAnchor="middle">机位不动 · 拉远</text>
                </>
            );
        case "hyper-zoom":
            return (
                <>
                    <circle cx="36" cy="34" r="12" fill="none" stroke={muted} />
                    <Subject x={122} y={46} color={accent} />
                    <Arrow d="M52 36 H96" color={accent} />
                    <text x="84" y="80" fill={muted} fontSize="9" textAnchor="middle">从大尺度收到人物</text>
                </>
            );
        case "hitchcock":
            return (
                <>
                    <Subject x={84} y={42} color={accent} />
                    <path d="M28 28 L52 40 L52 58 L28 70 Z" fill="none" stroke={muted} />
                    <path d="M140 22 L116 40 L116 58 L140 76 Z" fill="none" stroke={accent} />
                    <Arrow d="M60 70 H40" color={accent} />
                    <text x="84" y="84" fill={muted} fontSize="9" textAnchor="middle">主体不变 · 背景变形</text>
                </>
            );
        case "fpv":
            return (
                <>
                    <path d="M24 64 C48 28, 78 70, 108 34 S148 58, 150 40" fill="none" stroke={accent} strokeWidth="2" />
                    <Camera x={28} y={62} color={muted} />
                    <text x="84" y="82" fill={muted} fontSize="9" textAnchor="middle">第一人称高速穿越</text>
                </>
            );
        case "fpv-dive":
            return (
                <>
                    <path d="M48 22 L48 70" stroke={muted} />
                    <path d="M120 18 L120 70" stroke={muted} />
                    <Arrow d="M84 22 V64" color={accent} />
                    <text x="84" y="82" fill={muted} fontSize="9" textAnchor="middle">高速向下俯冲</text>
                </>
            );
        case "fly-through":
            return (
                <>
                    <rect x="70" y="20" width="28" height="48" fill="none" stroke={muted} />
                    <Camera x={36} y={48} color={muted} />
                    <Subject x={128} y={44} color={accent} />
                    <Arrow d="M50 44 H64" color={accent} />
                    <Arrow d="M100 44 H112" color={accent} />
                    <text x="84" y="82" fill={muted} fontSize="9" textAnchor="middle">穿过开口进入空间</text>
                </>
            );
        case "oner":
            return (
                <>
                    <path d="M24 50 C48 22, 78 74, 110 40 S146 62, 148 48" fill="none" stroke={accent} strokeWidth="2" />
                    <circle cx="24" cy="50" r="3" fill={accent} />
                    <circle cx="148" cy="48" r="3" fill={accent} />
                    <text x="84" y="82" fill={muted} fontSize="9" textAnchor="middle">一条连续镜头</text>
                </>
            );
        case "orbit-rise":
            return (
                <>
                    <Subject x={84} y={48} color={accent} />
                    <ellipse cx="84" cy="50" rx="46" ry="18" fill="none" stroke={muted} />
                    <Arrow d="M128 42 L118 28" color={accent} />
                    <text x="84" y="82" fill={muted} fontSize="9" textAnchor="middle">环绕同时升高</text>
                </>
            );
        case "orbit-half":
            return (
                <>
                    <Subject x={84} y={46} color={accent} />
                    <path d="M40 58 A44 22 0 0 1 128 58" fill="none" stroke={accent} strokeWidth="2" markerEnd="url(#cm-arrow)" />
                    <text x="84" y="82" fill={muted} fontSize="9" textAnchor="middle">绕主体 180°</text>
                </>
            );
        case "orbit-full":
            return (
                <>
                    <Subject x={84} y={44} color={accent} />
                    <ellipse cx="84" cy="46" rx="48" ry="20" fill="none" stroke={accent} strokeWidth="2" />
                    <Arrow d="M128 40 L118 28" color={accent} />
                    <text x="84" y="82" fill={muted} fontSize="9" textAnchor="middle">快速绕一整圈</text>
                </>
            );
        case "slow-arc":
            return (
                <>
                    <Subject x={78} y={46} color={accent} />
                    <path d="M36 62 Q84 18 132 58" fill="none" stroke={accent} strokeWidth="2" markerEnd="url(#cm-arrow)" />
                    <text x="84" y="82" fill={muted} fontSize="9" textAnchor="middle">缓慢弧线绕到侧面</text>
                </>
            );
        case "low-orbit":
            return (
                <>
                    <Subject x={84} y={40} color={accent} />
                    <ellipse cx="84" cy="62" rx="46" ry="12" fill="none" stroke={accent} />
                    <Camera x={40} y={64} color={muted} />
                    <text x="84" y="82" fill={muted} fontSize="9" textAnchor="middle">贴地低角度环绕</text>
                </>
            );
        case "drone-orbit":
            return (
                <>
                    <Subject x={84} y={50} color={accent} />
                    <ellipse cx="84" cy="46" rx="54" ry="22" fill="none" stroke={accent} />
                    <path d="M120 24 h14 l-4 6 h-10 z" fill={muted} />
                    <text x="84" y="82" fill={muted} fontSize="9" textAnchor="middle">空中大范围环绕</text>
                </>
            );
        case "handheld":
            return (
                <>
                    <Subject x={112} y={44} color={accent} />
                    <path d="M30 50 l8 -4 l6 6 l8 -5 l6 4 l8 -3" fill="none" stroke={accent} strokeWidth="2" />
                    <Camera x={36} y={58} color={muted} />
                    <text x="84" y="82" fill={muted} fontSize="9" textAnchor="middle">轻微手持晃动</text>
                </>
            );
        case "pov":
            return (
                <>
                    <path d="M28 70 L84 22 L140 70 Z" fill="none" stroke={muted} />
                    <Subject x={84} y={50} color={accent} />
                    <text x="84" y="84" fill={muted} fontSize="9" textAnchor="middle">双眼所见 · 随步伐起伏</text>
                </>
            );
        case "bullet-time":
            return (
                <>
                    <Subject x={84} y={42} color={accent} />
                    <ellipse cx="84" cy="50" rx="48" ry="16" fill="none" stroke={muted} strokeDasharray="4 3" />
                    <text x="84" y="28" fill={accent} fontSize="10" textAnchor="middle">动作停住</text>
                    <text x="84" y="82" fill={muted} fontSize="9" textAnchor="middle">镜头绕凝固主体转</text>
                </>
            );
        case "whip-pan":
            return (
                <>
                    <Subject x={40} y={44} color={muted} />
                    <Subject x={124} y={44} color={accent} />
                    <path d="M56 46 H108" stroke={accent} strokeWidth="6" strokeOpacity="0.25" />
                    <Arrow d="M58 46 H110" color={accent} />
                    <text x="84" y="82" fill={muted} fontSize="9" textAnchor="middle">急速横摇到新主体</text>
                </>
            );
        case "freeze-frame":
            return (
                <>
                    <Subject x={58} y={44} color={muted} />
                    <Subject x={108} y={44} color={accent} />
                    <rect x="98" y="26" width="28" height="36" fill="none" stroke={accent} />
                    <text x="84" y="82" fill={muted} fontSize="9" textAnchor="middle">动作中突然定格</text>
                </>
            );
        case "rack-focus":
            return (
                <>
                    <circle cx="52" cy="46" r="14" fill={accent} fillOpacity="0.25" stroke={accent} />
                    <circle cx="116" cy="46" r="14" fill="none" stroke={muted} strokeDasharray="3 2" />
                    <Arrow d="M70 46 H98" color={accent} />
                    <text x="84" y="82" fill={muted} fontSize="9" textAnchor="middle">前景清晰 → 后景清晰</text>
                </>
            );
        case "focus-pull":
            return (
                <>
                    <circle cx="58" cy="46" r="16" fill="none" stroke={muted} strokeDasharray="3 2" />
                    <Subject x={112} y={44} color={accent} />
                    <Arrow d="M78 46 H96" color={accent} />
                    <text x="84" y="82" fill={muted} fontSize="9" textAnchor="middle">虚焦收到主体清晰</text>
                </>
            );
        case "robot-arm":
            return (
                <>
                    <path d="M28 68 L52 48 L78 56 L108 30" fill="none" stroke={muted} strokeWidth="3" />
                    <Camera x={112} y={28} color={accent} />
                    <Subject x={128} y={58} color={accent} />
                    <text x="84" y="84" fill={muted} fontSize="9" textAnchor="middle">平滑机械臂轨迹</text>
                </>
            );
        case "over-shoulder":
            return (
                <>
                    <circle cx="40" cy="58" r="10" fill={muted} fillOpacity="0.35" />
                    <path d="M28 78 Q40 60 54 78" fill={muted} fillOpacity="0.35" />
                    <Subject x={112} y={40} color={accent} />
                    <text x="84" y="84" fill={muted} fontSize="9" textAnchor="middle">越过前景肩膀看主体</text>
                </>
            );
        case "fisheye":
            return (
                <>
                    <ellipse cx="84" cy="44" rx="52" ry="26" fill="none" stroke={accent} />
                    <path d="M36 44 Q84 28 132 44" fill="none" stroke={muted} />
                    <path d="M36 44 Q84 60 132 44" fill="none" stroke={muted} />
                    <Subject x={84} y={42} color={accent} />
                    <text x="84" y="82" fill={muted} fontSize="9" textAnchor="middle">边缘向外弯曲</text>
                </>
            );
        case "wipe-reveal":
            return (
                <>
                    <rect x="28" y="22" width="36" height="48" fill={muted} fillOpacity="0.35" />
                    <Subject x={112} y={44} color={accent} />
                    <Arrow d="M70 46 H92" color={accent} />
                    <text x="84" y="82" fill={muted} fontSize="9" textAnchor="middle">横移揭开遮挡</text>
                </>
            );
        case "crane-up":
            return (
                <>
                    <Subject x={70} y={58} color={accent} />
                    <Camera x={108} y={28} color={muted} />
                    <Arrow d="M78 50 L104 32" color={accent} />
                    <text x="84" y="82" fill={muted} fontSize="9" textAnchor="middle">升高并后退 · 视野变宽</text>
                </>
            );
        case "crane-down":
            return (
                <>
                    <Camera x={48} y={26} color={muted} />
                    <Subject x={112} y={54} color={accent} />
                    <Arrow d="M60 32 L96 50" color={accent} />
                    <text x="84" y="82" fill={muted} fontSize="9" textAnchor="middle">从高处落到主体</text>
                </>
            );
        case "drone-flyover":
            return (
                <>
                    <path d="M22 62 H146" stroke={muted} />
                    <Subject x={84} y={60} color={accent} />
                    <path d="M36 28 H70 l-6 8 h-16 z" fill={accent} />
                    <Arrow d="M78 30 H124" color={accent} />
                    <text x="84" y="82" fill={muted} fontSize="9" textAnchor="middle">高空向前俯掠</text>
                </>
            );
        case "drone-reveal":
            return (
                <>
                    <path d="M22 70 L58 34 L86 70 Z" fill={muted} fillOpacity="0.28" />
                    <Subject x={124} y={48} color={accent} />
                    <Arrow d="M50 58 V30" color={accent} />
                    <text x="84" y="84" fill={muted} fontSize="9" textAnchor="middle">升高后揭开后方景观</text>
                </>
            );
        case "top-down":
            return (
                <>
                    <rect x="40" y="18" width="88" height="52" rx="4" fill="none" stroke={muted} />
                    <circle cx="84" cy="44" r="10" fill="none" stroke={accent} />
                    <Arrow d="M84 16 V28" color={accent} />
                    <text x="84" y="82" fill={muted} fontSize="9" textAnchor="middle">正上方垂直俯拍</text>
                </>
            );
        case "dutch-angle":
            return (
                <>
                    <g transform="rotate(-16 84 44)">
                        <rect x="40" y="22" width="88" height="44" fill="none" stroke={accent} />
                        <Subject x={84} y={42} color={accent} />
                    </g>
                    <text x="84" y="82" fill={muted} fontSize="9" textAnchor="middle">画面故意倾斜</text>
                </>
            );
        default:
            return <Subject x={84} y={44} color={accent} />;
    }
}

function Subject({ x, y, color, facing = "front" }: { x: number; y: number; color: string; facing?: "front" | "back" }) {
    return (
        <g>
            <circle cx={x} cy={y - 10} r="6" fill="none" stroke={color} strokeWidth="1.6" />
            {facing === "back" ? <path d={`M${x - 3} ${y - 12} h6`} stroke={color} strokeWidth="1.4" /> : <circle cx={x} cy={y - 10} r="1.2" fill={color} />}
            <path d={`M${x} ${y - 4} v14 M${x - 8} ${y + 4} h16 M${x - 6} ${y + 18} l6 -8 l6 8`} fill="none" stroke={color} strokeWidth="1.6" />
        </g>
    );
}

function Camera({ x, y, color }: { x: number; y: number; color: string }) {
    return (
        <g>
            <rect x={x - 10} y={y - 7} width="16" height="12" rx="2" fill="none" stroke={color} strokeWidth="1.5" />
            <path d={`M${x + 6} ${y - 3} l8 -4 v12 l-8 -4 z`} fill="none" stroke={color} strokeWidth="1.5" />
        </g>
    );
}

function Arrow({ d, color }: { d: string; color: string }) {
    return <path d={d} fill="none" stroke={color} strokeWidth="2" markerEnd="url(#cm-arrow)" />;
}

function Parallax({ color }: { color: string }) {
    return (
        <g opacity="0.7">
            <path d="M24 28 h18" stroke={color} />
            <path d="M30 36 h24" stroke={color} />
            <path d="M126 28 h18" stroke={color} />
            <path d="M118 36 h24" stroke={color} />
        </g>
    );
}
