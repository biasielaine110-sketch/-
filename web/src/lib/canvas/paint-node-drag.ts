import { buildConnectionPathD } from "@/lib/canvas/canvas-node-geometry";
import type { CanvasConnection, CanvasNodeData } from "@/types/canvas";

export type NodeDragBase = { id: string; x: number; y: number };

export type NodeDragLivePaint = {
    dx: number;
    dy: number;
    ids: readonly string[];
    baseById: Map<string, { x: number; y: number }>;
};

/** Paint dragged nodes + connected edges directly on the DOM (no React re-render). */
export function paintNodeDragLive(
    live: NodeDragLivePaint,
    nodes: readonly CanvasNodeData[],
    connections: readonly CanvasConnection[],
    root: ParentNode | Document = document,
) {
    const moved = new Set(live.ids);
    for (const id of live.ids) {
        const base = live.baseById.get(id);
        const el = root.querySelector(`[data-node-id="${CSS.escape(id)}"]`) as HTMLElement | null;
        if (!el || !base) continue;
        el.style.transform = `translate(${base.x + live.dx}px, ${base.y + live.dy}px)`;
        el.style.willChange = "transform";
    }

    if (!connections.length || !moved.size) return;

    const nodeById = new Map(nodes.map((node) => [node.id, node]));
    for (const connection of connections) {
        const fromMoved = moved.has(connection.fromNodeId);
        const toMoved = moved.has(connection.toNodeId);
        if (!fromMoved && !toMoved) continue;

        const fromNode = nodeById.get(connection.fromNodeId);
        const toNode = nodeById.get(connection.toNodeId);
        if (!fromNode || !toNode) continue;

        const fromBase = live.baseById.get(connection.fromNodeId);
        const toBase = live.baseById.get(connection.toNodeId);
        const from = {
            x: fromMoved && fromBase ? fromBase.x + live.dx : fromNode.position.x,
            y: fromMoved && fromBase ? fromBase.y + live.dy : fromNode.position.y,
            width: fromNode.width,
            height: fromNode.height,
        };
        const to = {
            x: toMoved && toBase ? toBase.x + live.dx : toNode.position.x,
            y: toMoved && toBase ? toBase.y + live.dy : toNode.position.y,
            width: toNode.width,
            height: toNode.height,
        };
        const pathD = buildConnectionPathD(from, to);
        const hit = root.querySelector(`[data-connection-id="${CSS.escape(connection.id)}"]`);
        if (!hit) continue;
        hit.setAttribute("d", pathD);
        const visual = hit.nextElementSibling;
        if (visual?.tagName === "path") visual.setAttribute("d", pathD);
        const foreign = visual?.nextElementSibling;
        if (foreign?.tagName === "foreignObject") {
            const startX = from.x + from.width;
            const startY = from.y + from.height / 2;
            const endX = to.x;
            const endY = to.y + to.height / 2;
            foreign.setAttribute("x", String((startX + endX) / 2 - 16));
            foreign.setAttribute("y", String((startY + endY) / 2 - 16));
        }
    }
}

export function clearNodeDragWillChange(ids: readonly string[], root: ParentNode | Document = document) {
    for (const id of ids) {
        const el = root.querySelector(`[data-node-id="${CSS.escape(id)}"]`) as HTMLElement | null;
        if (el) el.style.willChange = "";
    }
}

export function buildDragBaseMap(items: readonly NodeDragBase[]) {
    return new Map(items.map((item) => [item.id, { x: item.x, y: item.y }]));
}
