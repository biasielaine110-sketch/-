import { buildConnectionPathD } from "@/lib/canvas/canvas-node-geometry";
import type { CanvasConnection, CanvasNodeData } from "@/types/canvas";

export type NodeDragBase = { id: string; x: number; y: number };

export type NodeDragLivePaint = {
    dx: number;
    dy: number;
    baseById: Map<string, { x: number; y: number }>;
};

type ConnectionDom = {
    hit: Element;
    visual: Element | null;
    foreign: Element | null;
};

const DROP_BORDER = "#2f80ff";
const DROP_SHADOW = `0 0 0 2px ${DROP_BORDER}66, inset 0 0 0 999px ${DROP_BORDER}10`;

/** Cached DOM handles for one drag gesture — built once, painted every frame without querySelector. */
export type NodeDragPaintSession = {
    movedIds: Set<string>;
    nodeEls: Map<string, HTMLElement>;
    connectionEls: Map<string, ConnectionDom>;
    affectedConnections: CanvasConnection[];
    dropTargetId: string | null;
    dropFrameEl: HTMLElement | null;
    dropPrevBorder: string;
    dropPrevShadow: string;
};

export function buildDragBaseMap(items: readonly NodeDragBase[]) {
    return new Map(items.map((item) => [item.id, { x: item.x, y: item.y }]));
}

export function createNodeDragPaintSession(
    ids: readonly string[],
    connections: readonly CanvasConnection[],
    root: ParentNode | Document = document,
): NodeDragPaintSession {
    const movedIds = new Set(ids);
    const nodeEls = new Map<string, HTMLElement>();
    for (const id of ids) {
        const el = root.querySelector(`[data-node-id="${CSS.escape(id)}"]`) as HTMLElement | null;
        if (!el) continue;
        el.style.willChange = "transform";
        nodeEls.set(id, el);
    }

    const affectedConnections = connections.filter((connection) => movedIds.has(connection.fromNodeId) || movedIds.has(connection.toNodeId));
    const connectionEls = new Map<string, ConnectionDom>();
    for (const connection of affectedConnections) {
        const hit = root.querySelector(`[data-connection-id="${CSS.escape(connection.id)}"]`);
        if (!hit) continue;
        const visual = hit.nextElementSibling?.tagName === "path" ? hit.nextElementSibling : null;
        const foreign = visual?.nextElementSibling?.tagName === "foreignObject" ? visual.nextElementSibling : null;
        connectionEls.set(connection.id, { hit, visual, foreign });
    }

    return {
        movedIds,
        nodeEls,
        connectionEls,
        affectedConnections,
        dropTargetId: null,
        dropFrameEl: null,
        dropPrevBorder: "",
        dropPrevShadow: "",
    };
}

function endpointBox(
    nodeId: string,
    moved: boolean,
    live: NodeDragLivePaint,
    node: CanvasNodeData | undefined,
) {
    if (!node) return null;
    const base = live.baseById.get(nodeId);
    return {
        x: moved && base ? base.x + live.dx : node.position.x,
        y: moved && base ? base.y + live.dy : node.position.y,
        width: node.width,
        height: node.height,
    };
}

function restoreDropTarget(session: NodeDragPaintSession) {
    if (!session.dropFrameEl) return;
    session.dropFrameEl.style.borderColor = session.dropPrevBorder;
    session.dropFrameEl.style.boxShadow = session.dropPrevShadow;
    session.dropFrameEl = null;
    session.dropPrevBorder = "";
    session.dropPrevShadow = "";
}

function paintDropTarget(session: NodeDragPaintSession, dropTargetId: string | null, root: ParentNode | Document) {
    if (session.dropTargetId === dropTargetId) return;
    restoreDropTarget(session);
    session.dropTargetId = dropTargetId;
    if (!dropTargetId) return;
    const nodeEl = root.querySelector(`[data-node-id="${CSS.escape(dropTargetId)}"]`);
    const frame = nodeEl?.querySelector("[data-node-frame]") as HTMLElement | null;
    if (!frame) return;
    session.dropFrameEl = frame;
    session.dropPrevBorder = frame.style.borderColor;
    session.dropPrevShadow = frame.style.boxShadow;
    frame.style.borderColor = DROP_BORDER;
    frame.style.boxShadow = DROP_SHADOW;
}

/** Paint dragged nodes + touched edges. Uses CSS vars so React style commits cannot wipe the preview. */
export function paintNodeDragLive(
    live: NodeDragLivePaint,
    session: NodeDragPaintSession,
    getNode: (id: string) => CanvasNodeData | undefined,
    dropTargetId: string | null = null,
    root: ParentNode | Document = document,
) {
    for (const [id, el] of session.nodeEls) {
        el.style.setProperty("--node-drag-x", `${live.dx}px`);
        el.style.setProperty("--node-drag-y", `${live.dy}px`);
        // Keep willChange only if missing (alt-copy may add new els mid-drag).
        if (!el.style.willChange) el.style.willChange = "transform";
    }

    for (const connection of session.affectedConnections) {
        const dom = session.connectionEls.get(connection.id);
        if (!dom) continue;
        const fromMoved = session.movedIds.has(connection.fromNodeId);
        const toMoved = session.movedIds.has(connection.toNodeId);
        const from = endpointBox(connection.fromNodeId, fromMoved, live, getNode(connection.fromNodeId));
        const to = endpointBox(connection.toNodeId, toMoved, live, getNode(connection.toNodeId));
        if (!from || !to) continue;
        const pathD = buildConnectionPathD(from, to);
        dom.hit.setAttribute("d", pathD);
        dom.visual?.setAttribute("d", pathD);
        if (dom.foreign) {
            const startX = from.x + from.width;
            const startY = from.y + from.height / 2;
            const endX = to.x;
            const endY = to.y + to.height / 2;
            dom.foreign.setAttribute("x", String((startX + endX) / 2 - 16));
            dom.foreign.setAttribute("y", String((startY + endY) / 2 - 16));
        }
    }

    paintDropTarget(session, dropTargetId, root);
}

export function clearNodeDragPaintSession(session: NodeDragPaintSession | null | undefined) {
    if (!session) return;
    restoreDropTarget(session);
    for (const el of session.nodeEls.values()) {
        el.style.removeProperty("--node-drag-x");
        el.style.removeProperty("--node-drag-y");
        el.style.willChange = "";
    }
    session.dropTargetId = null;
}

/** Refresh cached node/connection elements after alt-copy spawn (new ids enter the drag set). */
export function refreshNodeDragPaintSession(
    session: NodeDragPaintSession,
    ids: readonly string[],
    connections: readonly CanvasConnection[],
    root: ParentNode | Document = document,
) {
    clearNodeDragPaintSession(session);
    const next = createNodeDragPaintSession(ids, connections, root);
    session.movedIds = next.movedIds;
    session.nodeEls = next.nodeEls;
    session.connectionEls = next.connectionEls;
    session.affectedConnections = next.affectedConnections;
}
