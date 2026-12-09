import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

import { canvasRectsOverlap, type CanvasFreeRect } from "./canvas-free-space";

/**
 * 脚本节点加宽（配置态与生成后同宽）。
 *
 * 历史：
 *  - 最早默认 760，配置态挤成三行；
 *  - 一度加宽到 1520，但生成分镜后自动适配会顶到表格上限 2200，按钮仍会「乱飞」；
 *  - 现在目标宽 = 自动适配上限 2200（与 `canvas-script-node-content` 的 `AUTO_SIZE_*` 对齐）。
 *
 * 这里负责**存量节点**：还停在 760 / 1520 的脚本节点一次性加宽到 2200。
 *
 * 为什么不直接 `width = 2200`：
 *  - 一键铺链路是**从脚本节点右侧 48px 开始**排视频节点的（`planRightwardChainSlots`），
 *    老画布上右侧往往紧贴着下游，单纯往右长会正好盖住它们；
 *  - 所以优先「左右各扩一半」（用户原话就是「左右向加长」），左边也挤才退化成只往右长，
 *    两边都挤就**宁可不加宽**也不覆盖下游（用户随时能自己拖右下角）。
 *
 * 纯几何、无副作用，探针里可以单独跑。
 */

/** 历史上出现过的窄默认宽（精确匹配才迁移，用户手拖过的不动）。 */
export const SCRIPT_LEGACY_WIDTHS = [760, 1520] as const;
/** @deprecated 兼容旧引用：最早一档默认宽。 */
export const SCRIPT_LEGACY_WIDTH = SCRIPT_LEGACY_WIDTHS[0];
/** 配置态 / 生成后共用的目标宽度（= 分镜表自动适配上限）。 */
export const SCRIPT_WIDE_WIDTH = 2200;
/** 脚本节点兜底高度（老数据偶尔缺 height）。 */
const SCRIPT_FALLBACK_HEIGHT = 520;

function isLegacyScriptWidth(width: number): boolean {
    const rounded = Math.round(width);
    return SCRIPT_LEGACY_WIDTHS.some((legacy) => legacy === rounded);
}

/**
 * 把仍停在历史窄默认宽的脚本节点加宽到 `SCRIPT_WIDE_WIDTH`，返回新数组（没有要改的就原样返回）。
 *
 * 只认 `SCRIPT_LEGACY_WIDTHS` 里的精确值：用户手动拉伸过的一律不动。
 */
export function widenLegacyScriptNodes(nodes: readonly CanvasNodeData[]): CanvasNodeData[] {
    const legacyIds = new Set(
        nodes
            .filter((node) => node.type === CanvasNodeType.Script && isLegacyScriptWidth(Number(node.width) || 0))
            .map((node) => node.id),
    );
    if (!legacyIds.size) return nodes as CanvasNodeData[];

    // 组框不算占位（半透明容器，节点本来就该能排在里面）。
    // ⚠️ 待扩展的脚本节点**也算占位**（用它现在的矩形）：两个脚本节点挨着时，
    // 前者不能为了变宽把后者盖住 —— 顺序处理时把已扩的那一个换成新矩形再往后判断。
    const occupied: CanvasFreeRect[] = nodes
        .filter((node) => node.type !== CanvasNodeType.Group && node.width > 0 && node.height > 0)
        .map((node) => ({ x: node.position.x, y: node.position.y, width: node.width, height: node.height }));

    const patches = new Map<string, { x: number; width: number }>();
    const rectOf = (node: CanvasNodeData): CanvasFreeRect => ({
        x: node.position.x,
        y: node.position.y,
        width: Math.max(1, Number(node.width) || 1),
        height: Math.max(1, Number(node.height) || SCRIPT_FALLBACK_HEIGHT),
    });

    for (const node of nodes) {
        if (!legacyIds.has(node.id)) continue;
        const height = Number(node.height) || SCRIPT_FALLBACK_HEIGHT;
        const currentWidth = Math.round(Number(node.width) || 0);
        const halfDelta = Math.round((SCRIPT_WIDE_WIDTH - currentWidth) / 2);
        const selfRect = rectOf(node);
        // 与自身那一格比较：同坐标同尺寸即为自身，从占位里剔掉。
        const ownIndex = occupied.findIndex(
            (other) => other.x === selfRect.x && other.y === selfRect.y && other.width === selfRect.width && other.height === selfRect.height,
        );
        const others = ownIndex >= 0 ? [...occupied.slice(0, ownIndex), ...occupied.slice(ownIndex + 1)] : occupied;
        const collision = (x: number) =>
            others.some((other) => canvasRectsOverlap(other, { x, y: node.position.y, width: SCRIPT_WIDE_WIDTH, height }));

        // ① 左右各扩一半：不压任何邻居就用它（最常见 —— 脚本节点是链条起点，右边远处才是下游）。
        const centeredX = node.position.x - halfDelta;
        if (!collision(centeredX)) {
            patches.set(node.id, { x: centeredX, width: SCRIPT_WIDE_WIDTH });
            occupied.push({ x: centeredX, y: node.position.y, width: SCRIPT_WIDE_WIDTH, height });
            continue;
        }
        // ② 左边挤：只往右长，前提是右侧本来就空。
        if (!collision(node.position.x)) {
            patches.set(node.id, { x: node.position.x, width: SCRIPT_WIDE_WIDTH });
            occupied.push({ x: node.position.x, y: node.position.y, width: SCRIPT_WIDE_WIDTH, height });
        }
        // ③ 两边都挤（典型：一键视频已经把视频节点排在右侧 48px）→ 保持原宽。
        //    宁可窄，也不盖住下游；用户把下游挪开后再刷新即可。
    }

    if (!patches.size) return nodes as CanvasNodeData[];

    return nodes.map((node) => {
        const patch = patches.get(node.id);
        if (!patch) return node;
        return { ...node, position: { ...node.position, x: patch.x }, width: patch.width };
    });
}
