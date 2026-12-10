import { CanvasNodeType, type CanvasNodeData, type ConnectionHandle } from "@/types/canvas";

export function nodeBounds(nodes: CanvasNodeData[]) {
    return nodes.reduce(
        (acc, node) => ({
            left: Math.min(acc.left, node.position.x),
            top: Math.min(acc.top, node.position.y),
            right: Math.max(acc.right, node.position.x + node.width),
            bottom: Math.max(acc.bottom, node.position.y + node.height),
        }),
        { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity },
    );
}

export function findGroupDropTarget(movedIds: Set<string>, nodes: CanvasNodeData[]) {
    if (nodes.some((node) => movedIds.has(node.id) && node.type === CanvasNodeType.Group)) return null;
    const movingNodes = nodes.filter((node) => movedIds.has(node.id) && node.type !== CanvasNodeType.Group);
    if (!movingNodes.length) return null;
    return (
        [...nodes].reverse().find((group) => {
            if (group.type !== CanvasNodeType.Group || movedIds.has(group.id)) return false;
            return movingNodes.some((node) => {
                const centerX = node.position.x + node.width / 2;
                const centerY = node.position.y + node.height / 2;
                return centerX >= group.position.x && centerX <= group.position.x + group.width && centerY >= group.position.y && centerY <= group.position.y + group.height;
            });
        }) || null
    );
}

/** Drop-target hit test using drag base positions + live offset — no per-frame node clones. */
export function findGroupDropTargetOffset(
    movedIds: Set<string>,
    nodes: CanvasNodeData[],
    baseById: Map<string, { x: number; y: number }>,
    dx: number,
    dy: number,
) {
    const movingCenters: { x: number; y: number }[] = [];
    for (const node of nodes) {
        if (!movedIds.has(node.id)) continue;
        if (node.type === CanvasNodeType.Group) return null;
        const base = baseById.get(node.id);
        const x = (base?.x ?? node.position.x) + dx;
        const y = (base?.y ?? node.position.y) + dy;
        movingCenters.push({ x: x + node.width / 2, y: y + node.height / 2 });
    }
    if (!movingCenters.length) return null;
    for (let i = nodes.length - 1; i >= 0; i -= 1) {
        const group = nodes[i];
        if (group.type !== CanvasNodeType.Group || movedIds.has(group.id)) continue;
        const left = group.position.x;
        const top = group.position.y;
        const right = left + group.width;
        const bottom = top + group.height;
        if (movingCenters.some((center) => center.x >= left && center.x <= right && center.y >= top && center.y <= bottom)) {
            return group;
        }
    }
    return null;
}

export function snapNodesIntoGroup(movedIds: Set<string>, nodes: CanvasNodeData[], group: CanvasNodeData) {
    const movingNodes = nodes.filter((node) => movedIds.has(node.id) && node.type !== CanvasNodeType.Group);
    if (!movingNodes.length) return nodes;
    const pad = 24;
    const bounds = nodeBounds(movingNodes);
    const left = group.position.x + pad;
    const top = group.position.y + pad;
    const right = group.position.x + group.width - pad;
    const bottom = group.position.y + group.height - pad;
    const dx = bounds.right - bounds.left > right - left ? left - bounds.left : bounds.left < left ? left - bounds.left : bounds.right > right ? right - bounds.right : 0;
    const dy = bounds.bottom - bounds.top > bottom - top ? top - bounds.top : bounds.top < top ? top - bounds.top : bounds.bottom > bottom ? bottom - bounds.bottom : 0;
    return nodes.map((node) => {
        if (!movedIds.has(node.id) || node.type === CanvasNodeType.Group) return node;
        return { ...node, position: { x: node.position.x + dx, y: node.position.y + dy }, metadata: { ...node.metadata, groupId: group.id } };
    });
}

export function findContainingGroupId(node: CanvasNodeData, nodes: CanvasNodeData[]) {
    const centerX = node.position.x + node.width / 2;
    const centerY = node.position.y + node.height / 2;
    return (
        [...nodes]
            .reverse()
            .find((group) => group.type === CanvasNodeType.Group && group.id !== node.id && centerX >= group.position.x && centerX <= group.position.x + group.width && centerY >= group.position.y && centerY <= group.position.y + group.height)?.id ||
        undefined
    );
}

export function getConnectionTargetAnchor(node: CanvasNodeData, current: ConnectionHandle) {
    return {
        x: current.handleType === "source" ? node.position.x : node.position.x + node.width,
        y: node.position.y + node.height / 2,
    };
}

export function buildConnectionPathD(
    from: { x: number; y: number; width: number; height: number },
    to: { x: number; y: number; width: number; height: number },
) {
    const startX = from.x + from.width;
    const startY = from.y + from.height / 2;
    const endX = to.x;
    const endY = to.y + to.height / 2;
    const dx = Math.abs(endX - startX);
    const curvature = Math.max(dx * 0.5, 50);
    return `M ${startX} ${startY} C ${startX + curvature} ${startY}, ${endX - curvature} ${endY}, ${endX} ${endY}`;
}

/** 与 `buildConnectionPathD` 同一套三次贝塞尔控制点。 */
export function connectionBezierPoints(
    from: { x: number; y: number; width: number; height: number },
    to: { x: number; y: number; width: number; height: number },
) {
    const startX = from.x + from.width;
    const startY = from.y + from.height / 2;
    const endX = to.x;
    const endY = to.y + to.height / 2;
    const dx = Math.abs(endX - startX);
    const curvature = Math.max(dx * 0.5, 50);
    return {
        x0: startX,
        y0: startY,
        x1: startX + curvature,
        y1: startY,
        x2: endX - curvature,
        y2: endY,
        x3: endX,
        y3: endY,
    };
}

function pointInExpandedRect(x: number, y: number, rect: { x: number; y: number; width: number; height: number }, pad: number) {
    return x >= rect.x - pad && x <= rect.x + rect.width + pad && y >= rect.y - pad && y <= rect.y + rect.height + pad;
}

/** 线段与轴对齐矩形是否相交（含端点在矩形内）。 */
function segmentIntersectsAabb(
    ax: number,
    ay: number,
    bx: number,
    by: number,
    rect: { x: number; y: number; width: number; height: number },
    pad: number,
) {
    const left = rect.x - pad;
    const right = rect.x + rect.width + pad;
    const top = rect.y - pad;
    const bottom = rect.y + rect.height + pad;
    if (pointInExpandedRect(ax, ay, rect, pad) || pointInExpandedRect(bx, by, rect, pad)) return true;
    // Liang–Barsky
    let t0 = 0;
    let t1 = 1;
    const dx = bx - ax;
    const dy = by - ay;
    const clips: Array<[number, number]> = [
        [-dx, ax - left],
        [dx, right - ax],
        [-dy, ay - top],
        [dy, bottom - ay],
    ];
    for (const [p, q] of clips) {
        if (Math.abs(p) < 1e-12) {
            if (q < 0) return false;
            continue;
        }
        const r = q / p;
        if (p < 0) {
            if (r > t1) return false;
            if (r > t0) t0 = r;
        } else {
            if (r < t0) return false;
            if (r < t1) t1 = r;
        }
    }
    return t0 <= t1;
}

/**
 * 框选连线：采样贝塞尔曲线，采样点落在选区内，或相邻采样段穿过选区即命中。
 * 用于「只框到线、没框到窗口节点」时选中连线。
 */
export function connectionIntersectsWorldRect(
    from: { x: number; y: number; width: number; height: number },
    to: { x: number; y: number; width: number; height: number },
    rect: { x: number; y: number; width: number; height: number },
    options?: { samples?: number; pad?: number },
) {
    if (rect.width <= 0 && rect.height <= 0) return false;
    const samples = Math.max(8, Math.min(48, options?.samples ?? 24));
    const pad = Math.max(0, options?.pad ?? 8);
    const { x0, y0, x1, y1, x2, y2, x3, y3 } = connectionBezierPoints(from, to);
    let prevX = x0;
    let prevY = y0;
    if (pointInExpandedRect(prevX, prevY, rect, pad)) return true;
    for (let i = 1; i <= samples; i += 1) {
        const t = i / samples;
        const u = 1 - t;
        const x = u * u * u * x0 + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t * x3;
        const y = u * u * u * y0 + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * y3;
        if (pointInExpandedRect(x, y, rect, pad)) return true;
        if (segmentIntersectsAabb(prevX, prevY, x, y, rect, pad)) return true;
        prevX = x;
        prevY = y;
    }
    return false;
}

/** Non-group nodes that belong to a group frame. */
export function getGroupMemberNodes(groupId: string, nodes: CanvasNodeData[]) {
    return nodes.filter((node) => node.type !== CanvasNodeType.Group && node.metadata?.groupId === groupId);
}

function connectionEndpointIds(nodeId: string, nodes: CanvasNodeData[]) {
    const node = nodes.find((item) => item.id === nodeId);
    if (!node) return [];
    if (node.type !== CanvasNodeType.Group) return [node.id];
    return getGroupMemberNodes(node.id, nodes).map((member) => member.id);
}

/**
 * Resolve one or many from→to pairs. Group endpoints expand to every member node
 * so linking a group links all of its children.
 */
export function resolveConnectionPairs(firstNodeId: string, secondNodeId: string, nodes: CanvasNodeData[], firstHandleType: "source" | "target") {
    if (firstNodeId === secondNodeId) return [] as Array<{ fromNodeId: string; toNodeId: string }>;
    const firstIds = connectionEndpointIds(firstNodeId, nodes);
    const secondIds = connectionEndpointIds(secondNodeId, nodes);
    if (!firstIds.length || !secondIds.length) return [];

    const pairs: Array<{ fromNodeId: string; toNodeId: string }> = [];
    const seen = new Set<string>();
    for (const firstId of firstIds) {
        for (const secondId of secondIds) {
            if (firstId === secondId) continue;
            const connection = normalizeConnection(firstId, secondId, nodes, firstHandleType);
            if (!connection) continue;
            const key = `${connection.fromNodeId}->${connection.toNodeId}`;
            if (seen.has(key)) continue;
            seen.add(key);
            pairs.push(connection);
        }
    }
    return pairs;
}

export function canConnectNodes(firstNodeId: string, secondNodeId: string, nodes: CanvasNodeData[], firstHandleType: "source" | "target") {
    return resolveConnectionPairs(firstNodeId, secondNodeId, nodes, firstHandleType).length > 0;
}

export function normalizeConnection(firstNodeId: string, secondNodeId: string, nodes: CanvasNodeData[], firstHandleType: "source" | "target") {
    const first = nodes.find((node) => node.id === firstNodeId);
    const second = nodes.find((node) => node.id === secondNodeId);
    if (!first || !second || first.id === second.id) return null;
    if (first.type === CanvasNodeType.Group || second.type === CanvasNodeType.Group) return null;
    if (first.type === CanvasNodeType.Config && second.type === CanvasNodeType.Config) return null;
    if (first.type === CanvasNodeType.Merge && second.type === CanvasNodeType.Merge) return null;
    // Input handle / keyboard X on the receiver: clicked node outputs into the first node.
    if (firstHandleType === "target") return { fromNodeId: second.id, toNodeId: first.id };
    // Output handle: first node outputs into the clicked node.
    return { fromNodeId: first.id, toNodeId: second.id };
}
