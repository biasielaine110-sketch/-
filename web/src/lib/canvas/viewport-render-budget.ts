/**
 * 无限画布视口裁剪的「渲染预算」（2027-01-01 卡死修复）。
 *
 * 背景：视口裁剪范围按 `size / viewport.k` 换算，缩放 k 越小（最小 0.05）视口覆盖的
 * 世界范围越大 → 缩到看全图时几乎全量节点 + 上千条连线被一次性挂载（连同图片/视频解码），
 * 主线程被堵死、Chrome 弹「页面无响应」。
 *
 * 因此无论视口多大，都按「距视口中心的距离」只保留最近的一批节点/连线；缩小时进一步收紧。
 * 选中的节点/连线始终保留。正常规模画布（未超预算）完全不受影响，只在超限时生效。
 *
 * 纯函数、无 React 依赖，供 `project.tsx` 与探针共用，保证口径一致。
 */

export type BudgetNode = {
    id: string;
    position: { x: number; y: number };
    width: number;
    height: number;
};

export type BudgetConnection = {
    id: string;
    fromNodeId: string;
    toNodeId: string;
};

/** 按缩放档位给出节点 / 连线的渲染上限。缩得越小，预算越紧。 */
export function viewportRenderBudget(k: number): { nodes: number; connections: number } {
    if (k < 0.2) return { nodes: 60, connections: 200 };
    if (k < 0.4) return { nodes: 120, connections: 400 };
    return { nodes: 220, connections: 700 };
}

/**
 * 缩放/平移**手势进行中**的临时收紧预算（2027-01-02，100+ 节点丝滑优化）。
 * 比正式 `viewportRenderBudget` 更紧：手势期间浏览器会重新栅格化 world 层，
 * 临时只合成距视口中心最近的一批节点，手势结束由 `onViewportChange` 恢复全量正式预算。
 * 仅为视觉降级，不改任何节点数据 / 选中态。
 */
export function viewportGestureBudget(k: number): { nodes: number } {
    if (k < 0.2) return { nodes: 28 };
    if (k < 0.4) return { nodes: 50 };
    return { nodes: 90 };
}

/** 手势期 cull 用的节点中心（屏幕坐标）与是否强制保留（选中节点）。 */
export type GestureCullItem = { id: string; cx: number; cy: number; keep?: boolean };

/**
 * 手势期按「距视口中心距离」挑出要保留的节点 id：选中节点始终保留，其余由近及远补足 budget。
 * 纯函数、无 React/DOM 依赖，供 `atelier-canvas.tsx` 与探针共用，保证口径一致。
 */
export function selectGestureVisibleIds<T extends GestureCullItem>(
    items: readonly T[],
    viewCenterX: number,
    viewCenterY: number,
    budget: number,
): Set<string> {
    const keep = new Set<string>();
    for (const item of items) if (item.keep) keep.add(item.id);
    const rest = items
        .filter((item) => !item.keep)
        .sort((a, b) => {
            const da = (a.cx - viewCenterX) ** 2 + (a.cy - viewCenterY) ** 2;
            const db = (b.cx - viewCenterX) ** 2 + (b.cy - viewCenterY) ** 2;
            return da - db;
        });
    for (const item of rest) {
        if (keep.size >= budget) break;
        keep.add(item.id);
    }
    return keep;
}

function nodeCenterDistanceSq(node: BudgetNode, centerX: number, centerY: number): number {
    const dx = node.position.x + node.width / 2 - centerX;
    const dy = node.position.y + node.height / 2 - centerY;
    return dx * dx + dy * dy;
}

/** 超预算时只保留距视口中心最近的 budget 个节点，另强制保留 keepIds（选中节点）。 */
export function budgetVisibleNodes<T extends BudgetNode>(
    nodes: readonly T[],
    centerX: number,
    centerY: number,
    budget: number,
    keepIds: ReadonlySet<string>,
): T[] {
    if (nodes.length <= budget) return nodes as T[];
    const keep = new Set(nodes.slice().sort((a, b) => nodeCenterDistanceSq(a, centerX, centerY) - nodeCenterDistanceSq(b, centerX, centerY)).slice(0, budget).map((n) => n.id));
    for (const id of keepIds) keep.add(id);
    return nodes.filter((node) => keep.has(node.id));
}

/** 超预算时只保留两端连线中点距视口中心最近的 budget 条，另强制保留 keepIds（选中连线）。 */
export function budgetVisibleConnections<T extends BudgetConnection>(
    connections: readonly T[],
    nodeById: ReadonlyMap<string, BudgetNode>,
    centerX: number,
    centerY: number,
    budget: number,
    keepIds: ReadonlySet<string>,
): T[] {
    if (connections.length <= budget) return connections as T[];
    const dist = (connection: T): number => {
        const from = nodeById.get(connection.fromNodeId);
        const to = nodeById.get(connection.toNodeId);
        if (!from || !to) return Number.POSITIVE_INFINITY;
        const dx = (from.position.x + from.width / 2 + to.position.x + to.width / 2) / 2 - centerX;
        const dy = (from.position.y + from.height / 2 + to.position.y + to.height / 2) / 2 - centerY;
        return dx * dx + dy * dy;
    };
    const keep = new Set(connections.slice().sort((a, b) => dist(a) - dist(b)).slice(0, budget).map((c) => c.id));
    for (const id of keepIds) keep.add(id);
    return connections.filter((connection) => keep.has(connection.id));
}
