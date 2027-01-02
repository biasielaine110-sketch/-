import React, { useEffect, useLayoutEffect, useRef, useState } from "react";

import { canvasThemes, type CanvasBackgroundMode } from "@/lib/canvas-theme";
import { viewportGridScreenStep } from "@/lib/canvas/viewport-grid-step";
import { selectGestureVisibleIds, viewportGestureBudget } from "@/lib/canvas/viewport-render-budget";
import { useThemeStore } from "@/stores/use-theme-store";
import type { ViewportTransform } from "@/types/canvas";
import { blurActiveCanvasTextInput } from "@/components/canvas/canvas-text-clipboard-menu";

type AtelierCanvasProps = {
    containerRef: React.RefObject<HTMLDivElement | null>;
    viewport: ViewportTransform;
    tool: "select" | "pan";
    backgroundMode?: CanvasBackgroundMode;
    onViewportChange: (viewport: ViewportTransform) => void;
    onCanvasMouseDown?: (event: React.PointerEvent<HTMLDivElement>) => void;
    onCanvasDeselect?: () => void;
    onCanvasDoubleClick?: (event: React.MouseEvent<HTMLDivElement>) => void;
    onContextMenu?: (event: React.MouseEvent) => void;
    onDrop?: (event: React.DragEvent<HTMLDivElement>) => void;
    /** Fired the moment the user starts a manual pan/zoom, before the viewport is committed. */
    onUserInteract?: () => void;
    children: React.ReactNode;
};

/** 延迟撤销合成层：停手瞬间立刻撤 will-change 会触发整层重新栅格化（「停手顿一下」），延迟再撤。 */
const worldPromoteTimer = new WeakMap<HTMLDivElement, number>();

/** 手势期 DOM 级收紧状态：首次进入手势读一次节点世界中心并缓存，后续帧纯算术换算，不碰布局。 */
type GestureCullState = {
    centers: Map<HTMLElement, { wx: number; wy: number }>;
    pausedVideos: Set<HTMLVideoElement>;
    hidden: Set<HTMLElement>;
};
const gestureCullState = new WeakMap<HTMLDivElement, GestureCullState>();

/**
 * 缩放/平移手势进行中：按距离临时 cull 远处节点、暂停播放中的视频解码。
 * 手势结束由 clearGestureCull 恢复全量，不写任何节点数据、不改选中态。
 * 因手势期 React 不重渲染，这里必须直接操作 DOM，不能走 project.tsx 的 visibleNodes。
 */
function applyGestureCull(worldEl: HTMLDivElement, transform: ViewportTransform) {
    const containerEl = worldEl.parentElement;
    if (!containerEl) return;
    let state = gestureCullState.get(worldEl);
    if (!state) {
        state = { centers: new Map(), pausedVideos: new Set(), hidden: new Set() };
        gestureCullState.set(worldEl, state);
    }
    const rect = containerEl.getBoundingClientRect();
    const viewCx = rect.width / 2;
    const viewCy = rect.height / 2;
    const nodeEls = Array.from(worldEl.querySelectorAll<HTMLElement>("[data-node-id]"));

    // 手势首帧读一次布局，反算每个节点的世界中心；之后每帧用 transform 换算屏幕坐标，杜绝 layout thrashing。
    if (state.centers.size === 0) {
        for (const el of nodeEls) {
            const r = el.getBoundingClientRect();
            const wx = (r.left + r.width / 2 - rect.left - transform.x) / transform.k;
            const wy = (r.top + r.height / 2 - rect.top - transform.y) / transform.k;
            state.centers.set(el, { wx, wy });
        }
    }

    const budget = viewportGestureBudget(transform.k).nodes;
    const items = nodeEls.map((el) => {
        const center = state!.centers.get(el);
        const cx = center ? center.wx * transform.k + transform.x : viewCx;
        const cy = center ? center.wy * transform.k + transform.y : viewCy;
        return { el, id: el.dataset.nodeId || "", cx, cy, keep: el.dataset.nodeSelected === "1" };
    });
    const visible = selectGestureVisibleIds(items, viewCx, viewCy, budget);

    // 仅对集合变化写 DOM，避免每帧无谓属性写入触发样式重算。
    for (const el of state.hidden) {
        if (visible.has(el.dataset.nodeId || "")) {
            delete el.dataset.canvasGestureCull;
            state.hidden.delete(el);
        }
    }
    for (const item of items) {
        if (!visible.has(item.id)) {
            if (item.el.dataset.canvasGestureCull !== "1") item.el.dataset.canvasGestureCull = "1";
            state.hidden.add(item.el);
        }
    }

    // 视频解码降档：手势期暂停正在播放的 <video>（先打标记让 onPause 跳过状态翻转），手势结束恢复。
    for (const video of worldEl.querySelectorAll<HTMLVideoElement>("video")) {
        if (video.paused || video.ended || state.pausedVideos.has(video)) continue;
        video.dataset.canvasGesturePaused = "1";
        video.pause();
        state.pausedVideos.add(video);
    }
}

/** 手势结束：撤 cull 标记、恢复被暂停的视频、清空缓存。 */
function clearGestureCull(worldEl: HTMLDivElement | null) {
    if (!worldEl) return;
    const state = gestureCullState.get(worldEl);
    if (!state) return;
    for (const el of state.hidden) delete el.dataset.canvasGestureCull;
    for (const video of state.pausedVideos) {
        delete video.dataset.canvasGesturePaused;
        if (video.isConnected) void video.play().catch(() => {});
    }
    state.hidden.clear();
    state.pausedVideos.clear();
    state.centers.clear();
    gestureCullState.delete(worldEl);
}

function applyWorldTransform(worldEl: HTMLDivElement | null, transform: ViewportTransform, promote = false) {
    if (!worldEl) return;
    worldEl.style.transform = `translate(${transform.x}px, ${transform.y}px) scale(${transform.k})`;
    const pending = worldPromoteTimer.get(worldEl);
    if (promote) {
        if (pending) {
            window.clearTimeout(pending);
            worldPromoteTimer.delete(worldEl);
        }
        if (worldEl.style.willChange !== "transform") worldEl.style.willChange = "transform";
        // 手势期标记：CSS 临时关闭节点内毛玻璃/滤镜/过渡，让每帧只做纯 transform 合成。
        // 100+ 节点时，缩放触发的重新栅格化里数百个 backdrop-filter 是最重的开销。
        worldEl.dataset.canvasGesturing = "1";
        applyGestureCull(worldEl, transform);
    } else {
        // 立即恢复毛玻璃等滤镜与 cull 掉的节点/视频，但延后撤合成层，避免「恢复滤镜 + 撤层」挤在同一帧。
        delete worldEl.dataset.canvasGesturing;
        clearGestureCull(worldEl);
        if (!pending && worldEl.style.willChange === "transform") {
            worldPromoteTimer.set(
                worldEl,
                window.setTimeout(() => {
                    worldPromoteTimer.delete(worldEl);
                    if (worldEl.dataset.canvasGesturing !== "1") worldEl.style.willChange = "";
                }, 250),
            );
        }
    }
}

/** 缓存每个 grid 层上次的 backgroundImage / backgroundSize，平移每帧只改 position，避免重复写字符串触发样式重算。 */
const gridBackgroundImageCache = new WeakMap<HTMLDivElement, string>();
const gridBackgroundSizeCache = new WeakMap<HTMLDivElement, string>();

function applyGridTransform(
    gridEl: HTMLDivElement | null,
    transform: ViewportTransform,
    mode: CanvasBackgroundMode,
    themeDot: string,
    themeLine: string,
) {
    if (!gridEl || mode === "blank") return;
    // 网格 LOD：缩小时按 2 的幂加稀世界步长，屏幕间距保底 24px，避免平移每帧重绘几十万格。
    const gridSize = viewportGridScreenStep(transform.k);
    const x = transform.x % gridSize;
    const y = transform.y % gridSize;
    const dotSize = transform.k < 0.12 ? 0.8 : 1.15;
    const size = `${gridSize}px ${gridSize}px`;
    if (gridBackgroundSizeCache.get(gridEl) !== size) {
        gridBackgroundSizeCache.set(gridEl, size);
        gridEl.style.backgroundSize = size;
    }
    gridEl.style.backgroundPosition = `${x}px ${y}px`;
    const image =
        mode === "dots"
            ? `radial-gradient(circle, ${themeDot} ${dotSize}px, transparent ${dotSize + 0.2}px)`
            : `linear-gradient(${themeLine} 1px, transparent 1px), linear-gradient(90deg, ${themeLine} 1px, transparent 1px)`;
    if (gridBackgroundImageCache.get(gridEl) !== image) {
        gridBackgroundImageCache.set(gridEl, image);
        gridEl.style.backgroundImage = image;
    }
}

export function AtelierCanvas({ containerRef, viewport, tool, backgroundMode = "lines", onViewportChange, onCanvasMouseDown, onCanvasDeselect, onCanvasDoubleClick, onContextMenu, onDrop, onUserInteract, children }: AtelierCanvasProps) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const panState = useRef({
        isPanning: false,
        startX: 0,
        startY: 0,
        initialX: 0,
        initialY: 0,
        hasMoved: false,
        startedOnBackground: false,
    });
    const scaleRef = useRef(viewport.k);
    const viewportLiveRef = useRef(viewport);
    const onViewportChangeRef = useRef(onViewportChange);
    const onUserInteractRef = useRef(onUserInteract);
    const frameRef = useRef<number | null>(null);
    const panFrameRef = useRef<number | null>(null);
    const nextViewportRef = useRef<ViewportTransform | null>(null);
    const worldLayerRef = useRef<HTMLDivElement | null>(null);
    const gridLayerRef = useRef<HTMLDivElement | null>(null);
    const backgroundModeRef = useRef(backgroundMode);
    const themeCanvasRef = useRef(theme.canvas);
    const [isSpacePressed, setIsSpacePressed] = useState(false);
    const [isControlPressed, setIsControlPressed] = useState(false);
    const [isPanning, setIsPanning] = useState(false);
    const zoomCommitTimerRef = useRef<number | null>(null);

    backgroundModeRef.current = backgroundMode;
    themeCanvasRef.current = theme.canvas;

    const paintTransform = (transform: ViewportTransform, promote = false) => {
        applyWorldTransform(worldLayerRef.current, transform, promote);
        applyGridTransform(gridLayerRef.current, transform, backgroundModeRef.current, themeCanvasRef.current.dot, themeCanvasRef.current.line);
    };

    // Own transform on the DOM. Any React re-render (cursor, theme, parent) would otherwise
    // rewrite style from the committed `viewport` prop and snap mid-pan/zoom back.
    useLayoutEffect(() => {
        const gesturing = panState.current.isPanning || Boolean(nextViewportRef.current) || Boolean(zoomCommitTimerRef.current);
        // Adopt the parent viewport only when we are not mid-gesture; otherwise keep the live ref.
        if (!gesturing) {
            scaleRef.current = viewport.k;
            viewportLiveRef.current = viewport;
        }
        paintTransform(viewportLiveRef.current, gesturing);
        // eslint-disable-next-line react-hooks/exhaustive-deps -- re-paint after every render that touches shell/grid
    }, [viewport, backgroundMode, theme.canvas.dot, theme.canvas.line, theme.canvas.background, isPanning, isSpacePressed, isControlPressed]);

    useEffect(() => {
        onViewportChangeRef.current = onViewportChange;
    }, [onViewportChange]);

    useEffect(() => {
        onUserInteractRef.current = onUserInteract;
    }, [onUserInteract]);

    const flushViewport = () => {
        frameRef.current = null;
        const next = nextViewportRef.current;
        if (!next) return;
        nextViewportRef.current = null;
        // Debounce the actual parent commit: a rapid wheel burst only mutates this shell's DOM.
        // The parent re-renders nodes exactly once after the gesture settles.
        if (zoomCommitTimerRef.current) window.clearTimeout(zoomCommitTimerRef.current);
        zoomCommitTimerRef.current = window.setTimeout(() => {
            zoomCommitTimerRef.current = null;
            onViewportChangeRef.current(viewportLiveRef.current);
        }, 160);
    };

    /** Synchronously commit any pending zoom viewport — must run before any world-coordinate
     *  interaction (node click, drop, connection) so the parent never computes positions with
     *  a stale viewport during the debounce window. */
    const flushPendingViewport = () => {
        if (zoomCommitTimerRef.current) {
            window.clearTimeout(zoomCommitTimerRef.current);
            zoomCommitTimerRef.current = null;
        }
        if (nextViewportRef.current || viewportLiveRef.current !== viewport) {
            onViewportChangeRef.current(viewportLiveRef.current);
        }
    };

    const scheduleViewport = (next: ViewportTransform) => {
        nextViewportRef.current = next;
        viewportLiveRef.current = next;
        scaleRef.current = next.k;
        // Direct DOM paint — no React setState on the pan/zoom hot path.
        paintTransform(next, true);
        if (frameRef.current) return;
        frameRef.current = requestAnimationFrame(flushViewport);
    };

    useEffect(
        () => () => {
            if (frameRef.current) cancelAnimationFrame(frameRef.current);
            if (panFrameRef.current) cancelAnimationFrame(panFrameRef.current);
            if (zoomCommitTimerRef.current) window.clearTimeout(zoomCommitTimerRef.current);
            const world = worldLayerRef.current;
            if (world) {
                const pending = worldPromoteTimer.get(world);
                if (pending) window.clearTimeout(pending);
                clearGestureCull(world);
            }
        },
        [],
    );

    useEffect(() => {
        const handleKeyDown = (event: KeyboardEvent) => {
            if (event.key === "Control") setIsControlPressed(true);
            if (event.code !== "Space") return;
            const target = event.target instanceof Element ? event.target : null;
            if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement || event.target instanceof HTMLSelectElement || target?.closest("[contenteditable='true']")) return;
            event.preventDefault();
            setIsSpacePressed(true);
        };

        const handleKeyUp = (event: KeyboardEvent) => {
            if (event.code === "Space") {
                const target = event.target instanceof Element ? event.target : null;
                if (!(event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement || event.target instanceof HTMLSelectElement || target?.closest("[contenteditable='true']"))) event.preventDefault();
                setIsSpacePressed(false);
            }
            if (event.key === "Control") setIsControlPressed(false);
        };

        const handleBlur = () => {
            setIsSpacePressed(false);
            setIsControlPressed(false);
            panState.current.isPanning = false;
            setIsPanning(false);
            document.body.style.cursor = "";
            applyWorldTransform(worldLayerRef.current, viewportLiveRef.current, false);
        };

        window.addEventListener("keydown", handleKeyDown);
        window.addEventListener("keyup", handleKeyUp);
        window.addEventListener("blur", handleBlur);
        return () => {
            window.removeEventListener("keydown", handleKeyDown);
            window.removeEventListener("keyup", handleKeyUp);
            window.removeEventListener("blur", handleBlur);
        };
    }, []);

    const handleWheel = (event: React.WheelEvent<HTMLDivElement>) => {
        const target = event.target instanceof Element ? event.target : null;
        // Text inputs (contentEditable prompt boxes, chat composer, text nodes) scroll their own
        // content on wheel — never let that gesture fall through to canvas zoom.
        // `.canvas-style-picker` / `.canvas-camera-picker` 是 portal 到 body 的浮层：DOM 上早已脱离
        // 节点，但 React 19 的合成事件仍沿**组件树**冒到这里 → 在浮层里滚轮会缩画布。按容器类名拦掉
        // （与 `isOverlayEventTarget` 的 mousedown 白名单保持一致）。
        if (target?.closest("[data-canvas-no-zoom],.ant-modal,.ant-popover,.ant-dropdown,.ant-select-dropdown,.ant-picker-dropdown,.canvas-style-picker,.canvas-camera-picker,[data-canvas-resource-mention-menu],[contenteditable='true'],[data-canvas-text-input]")) return;

        onUserInteractRef.current?.();
        const current = nextViewportRef.current || viewportLiveRef.current;
        const delta = -event.deltaY;
        const factor = Math.pow(1.1, delta / 100);
        const newScale = Math.min(Math.max(current.k * factor, 0.05), 5);
        const rect = containerRef.current?.getBoundingClientRect();
        if (!rect) return;

        const mouseX = event.clientX - rect.left;
        const mouseY = event.clientY - rect.top;
        const worldX = (mouseX - current.x) / current.k;
        const worldY = (mouseY - current.y) / current.k;

        scheduleViewport({
            x: mouseX - worldX * newScale,
            y: mouseY - worldY * newScale,
            k: newScale,
        });
    };

    const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
        // Any pointer interaction needs a world-accurate viewport: commit a pending (debounced)
        // zoom synchronously before hit-testing / node creation runs with it.
        flushPendingViewport();
        const target = event.target instanceof Element ? event.target : null;
        if (target?.closest("[data-canvas-no-zoom],.ant-select,.ant-select-dropdown,.ant-picker-dropdown,.ant-dropdown,.ant-modal,.ant-popover")) return;
        if (target?.closest("[data-connection-create-menu]")) return;
        const isBackgroundClick = !target?.closest("[data-node-id],[data-connection-id]");
        const temporaryTool = event.ctrlKey || isSpacePressed;
        const activeTool = temporaryTool ? (tool === "select" ? "pan" : "select") : tool;
        const shouldPan = event.button === 1 || (event.button === 0 && activeTool === "pan" && isBackgroundClick);

        if (shouldPan) {
            blurActiveCanvasTextInput(event.target);
            event.preventDefault();
            event.currentTarget.setPointerCapture(event.pointerId);
            onUserInteractRef.current?.();
            // Anchor pan to the live viewport (not the possibly-stale `viewport` prop), so a
            // wheel-zoom that has been scheduled but not yet flushed to the parent cannot cause
            // the canvas to jump back to an old position when the user starts panning right after.
            const live = viewportLiveRef.current;
            panState.current = {
                isPanning: true,
                startX: event.clientX,
                startY: event.clientY,
                initialX: live.x,
                initialY: live.y,
                hasMoved: false,
                startedOnBackground: isBackgroundClick,
            };
            setIsPanning(true);
            applyWorldTransform(worldLayerRef.current, live, true);
            document.body.style.cursor = "grabbing";
            return;
        }

        if (event.button === 0 && isBackgroundClick) {
            // preventDefault blocks the browser's default blur; clear focus explicitly for shortcuts.
            blurActiveCanvasTextInput(event.target);
            event.preventDefault();
            event.currentTarget.setPointerCapture(event.pointerId);
            onCanvasMouseDown?.(event);
        }
    };

    const handleDoubleClick = (event: React.MouseEvent<HTMLDivElement>) => {
        const target = event.target instanceof Element ? event.target : null;
        if (target?.closest("[data-canvas-no-zoom],[data-node-id],[data-connection-id]")) return;
        onCanvasDoubleClick?.(event);
    };

    useEffect(() => {
        const handlePointerMove = (event: PointerEvent) => {
            if (!panState.current.isPanning) return;

            const dx = event.clientX - panState.current.startX;
            const dy = event.clientY - panState.current.startY;
            if (Math.abs(dx) > 3 || Math.abs(dy) > 3) {
                panState.current.hasMoved = true;
            }

            const next = {
                x: panState.current.initialX + dx,
                y: panState.current.initialY + dy,
                k: scaleRef.current,
            };
            viewportLiveRef.current = next;

            // Coalesce to one paint per frame and mutate CSS transform directly — no React
            // setState, so the shell/grid/children subtree is not reconciled while panning.
            if (panFrameRef.current) return;
            panFrameRef.current = requestAnimationFrame(() => {
                panFrameRef.current = null;
                paintTransform(viewportLiveRef.current, true);
            });
        };

        const handlePointerUp = () => {
            if (!panState.current.isPanning) return;

            if (!panState.current.hasMoved && panState.current.startedOnBackground) {
                onCanvasDeselect?.();
            }
            if (panFrameRef.current) {
                cancelAnimationFrame(panFrameRef.current);
                panFrameRef.current = null;
            }
            const finalViewport = viewportLiveRef.current;
            panState.current.isPanning = false;
            setIsPanning(false);
            document.body.style.cursor = "";
            paintTransform(finalViewport, false);
            // Commit the final viewport exactly once; the parent then re-renders nodes once.
            onViewportChangeRef.current(finalViewport);
        };

        window.addEventListener("pointermove", handlePointerMove);
        window.addEventListener("pointerup", handlePointerUp);
        window.addEventListener("pointercancel", handlePointerUp);
        return () => {
            window.removeEventListener("pointermove", handlePointerMove);
            window.removeEventListener("pointerup", handlePointerUp);
            window.removeEventListener("pointercancel", handlePointerUp);
            document.body.style.cursor = "";
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps -- paintTransform reads refs
    }, [onCanvasDeselect]);

    useEffect(() => {
        const container = containerRef.current;
        if (!container) return;

        // Prevent page scroll while zooming the canvas, but allow native scrolling inside
        // node panels marked data-canvas-no-zoom (chat history, text editors, dialogs).
        const preventWheelScroll = (event: WheelEvent) => {
            const target = event.target instanceof Element ? event.target : null;
            if (target?.closest("[data-canvas-no-zoom],.ant-modal,.ant-popover,.ant-dropdown,.ant-select-dropdown,.ant-picker-dropdown,.canvas-style-picker,.canvas-camera-picker,[data-canvas-resource-mention-menu]")) return;
            event.preventDefault();
        };
        container.addEventListener("wheel", preventWheelScroll, { passive: false });
        return () => container.removeEventListener("wheel", preventWheelScroll);
    }, [containerRef]);

    const temporaryTool = isControlPressed || isSpacePressed;
    const activeTool = temporaryTool ? (tool === "select" ? "pan" : "select") : tool;
    const cursor = isPanning ? "grabbing" : activeTool === "pan" ? "grab" : undefined;

    const handleDrop = (event: React.DragEvent<HTMLDivElement>) => {
        // Drops create nodes at a world position — commit any pending zoom first.
        flushPendingViewport();
        onDrop?.(event);
    };

    return (
        <div
            ref={containerRef}
            className="relative h-full w-full select-none overflow-hidden"
            style={{ background: theme.canvas.background, cursor }}
            onPointerDown={handlePointerDown}
            onDoubleClick={handleDoubleClick}
            onWheel={handleWheel}
            onContextMenu={onContextMenu}
            onDragOver={(event) => event.preventDefault()}
            onDrop={handleDrop}
        >
            <CanvasGrid ref={gridLayerRef} viewport={viewport} mode={backgroundMode} />
            <div
                ref={worldLayerRef}
                className="absolute origin-top-left"
                style={{
                    transform: `translate(${viewport.x}px, ${viewport.y}px) scale(${viewport.k})`,
                }}
            >
                {children}
            </div>
        </div>
    );
}

const CanvasGrid = React.forwardRef<HTMLDivElement, { viewport: ViewportTransform; mode: CanvasBackgroundMode }>(function CanvasGrid({ viewport, mode }, ref) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    if (mode === "blank") return null;

    const gridSize = viewportGridScreenStep(viewport.k);
    const x = viewport.x % gridSize;
    const y = viewport.y % gridSize;
    const dotSize = viewport.k < 0.12 ? 0.8 : 1.15;
    const backgroundImage =
        mode === "dots" ? `radial-gradient(circle, ${theme.canvas.dot} ${dotSize}px, transparent ${dotSize + 0.2}px)` : `linear-gradient(${theme.canvas.line} 1px, transparent 1px), linear-gradient(90deg, ${theme.canvas.line} 1px, transparent 1px)`;

    return (
        <div
            ref={ref}
            className="pointer-events-none absolute inset-0 opacity-40"
            style={{
                backgroundImage,
                backgroundSize: `${gridSize}px ${gridSize}px`,
                backgroundPosition: `${x}px ${y}px`,
            }}
        />
    );
});
