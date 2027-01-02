import { create } from "zustand";
import { persist, type PersistStorage, type StorageValue } from "zustand/middleware";

import { nanoid } from "nanoid";
import i18n from "@/i18n";
import { canvasPersistFingerprint, stringifyScrubbingBlobUrls } from "@/lib/canvas/scrub-blob-urls";
import { localForageStorage } from "@/lib/localforage-storage";
import type { CanvasBackgroundMode } from "@/lib/canvas-theme";
import type { CanvasAssistantSession, CanvasConnection, CanvasNodeData, ViewportTransform } from "@/types/canvas";

export type CanvasProject = {
    id: string;
    title: string;
    createdAt: string;
    updatedAt: string;
    nodes: CanvasNodeData[];
    connections: CanvasConnection[];
    chatSessions: CanvasAssistantSession[];
    activeChatId: string | null;
    backgroundMode: CanvasBackgroundMode;
    showImageInfo: boolean;
    viewport: ViewportTransform;
};

type CanvasStore = {
    hydrated: boolean;
    projects: CanvasProject[];
    createProject: (title?: string) => string;
    importProject: (project: Partial<CanvasProject>) => string;
    openProject: (id: string) => CanvasProject | null;
    renameProject: (id: string, title: string) => void;
    deleteProjects: (ids: string[]) => void;
    replaceProjects: (projects: CanvasProject[]) => void;
    updateProject: (id: string, patch: Partial<Pick<CanvasProject, "nodes" | "connections" | "chatSessions" | "activeChatId" | "backgroundMode" | "showImageInfo" | "viewport">>) => void;
};

const initialViewport: ViewportTransform = { x: 0, y: 0, k: 1 };
const CANVAS_STORE_KEY = "infinite-canvas:canvas_store";
/**
 * Viewport 单独存到极小的 localStorage（几十字节/项目），与多 MB 主库解耦。
 * 平移/缩放是高频手势，若把 viewport 放进主库，每次手势停下都会触发一次全量
 * JSON.stringify + IndexedDB 重写（数十 MB、数百 ms），表现为「一顿一顿」。
 */
const VIEWPORT_MAP_KEY = "infinite-canvas:viewport_map";
type PersistedCanvasState = Pick<CanvasStore, "projects">;

function readViewportMap(): Record<string, ViewportTransform> {
    try {
        const raw = localStorage.getItem(VIEWPORT_MAP_KEY);
        if (!raw) return {};
        const parsed = JSON.parse(raw);
        return parsed && typeof parsed === "object" ? (parsed as Record<string, ViewportTransform>) : {};
    } catch {
        return {};
    }
}

function writeViewportMap(map: Record<string, ViewportTransform>) {
    try {
        localStorage.setItem(VIEWPORT_MAP_KEY, JSON.stringify(map));
    } catch {
        // 隐私模式 / 配额满时静默降级：viewport 仍在内存态生效，仅刷新后回到主库里的旧值。
    }
}

/** 保存单个项目的视口；只写轻量 key，绝不触碰多 MB 主库。 */
export function saveProjectViewport(projectId: string, viewport: ViewportTransform) {
    const map = readViewportMap();
    map[projectId] = viewport;
    writeViewportMap(map);
}

/** 读取单个项目的最新视口（同会话切换项目时 zustand 内存里仍是旧值，需读轻量 key）。 */
export function readProjectViewport(projectId: string): ViewportTransform | null {
    return readViewportMap()[projectId] || null;
}

/** 载入主库时把轻量视口合并回各项目，保证刷新后停在原来的位置/缩放。 */
function applySavedViewports(projects: CanvasProject[]): CanvasProject[] {
    const map = readViewportMap();
    if (!Object.keys(map).length) return projects;
    return projects.map((project) => {
        const saved = map[project.id];
        return saved ? { ...project, viewport: saved } : project;
    });
}

let saveTimer: ReturnType<typeof setTimeout> | null = null;
let queuedPersistValue: StorageValue<CanvasStore> | null = null;
let persistChain: Promise<void> = Promise.resolve();
let persistRunning = false;
let persistDirty = false;
let persistPaused = false;
/** Panning / zooming gesture in progress: defer ordinary debounced writes so a multi-MB
 *  synchronous JSON.stringify never lands mid-drag and stalls the main thread. */
let interactionActive = false;
/** Watchdog: a lost pointerup/blur must never leave writes paused forever. */
let interactionWatchdog: ReturnType<typeof setTimeout> | null = null;
let lastWrittenFingerprint: string | null = null;
let lastPayloadBytes = 0;
/** Disk still embeds data: URLs beside storageKey — rewrite once to shrink the library. */
let forceCompactWrite = false;

function persistDebounceMs(bytesHint: number) {
    // Large libraries pay hundreds of ms per write — wait for hydrate/edit bursts to settle.
    if (bytesHint > 20_000_000) return 4000;
    if (bytesHint > 5_000_000) return 2500;
    if (bytesHint > 1_000_000) return 1200;
    return 400;
}

function yieldToMainThread() {
    return new Promise<void>((resolve) => {
        if (typeof window !== "undefined" && "requestAnimationFrame" in window) {
            window.requestAnimationFrame(() => resolve());
            return;
        }
        setTimeout(resolve, 0);
    });
}

/**
 * 紧急落盘（刷新 / pagehide / 手动保存）：禁止先等 rAF。
 * 刷新瞬间页面马上拆掉，`requestAnimationFrame` 常常永远不会再跑，
 * 结果是「前台改过、提示也保存了，一刷新滚回旧画布」。
 */
let urgentPersistWrites = 0;

async function writePersistValue(name: string, value: StorageValue<CanvasStore>) {
    // 普通防抖写盘可以让出一帧，避免大 JSON 卡交互；紧急写盘绝不能等。
    if (urgentPersistWrites <= 0) await yieldToMainThread();
    const fingerprint = canvasPersistFingerprint(value);
    if (!forceCompactWrite && fingerprint === lastWrittenFingerprint) return;

    const startedAt = Date.now();
    const payload = stringifyScrubbingBlobUrls(value);
    const stringifyCost = Date.now() - startedAt;
    forceCompactWrite = false;
    lastPayloadBytes = payload.length;
    lastWrittenFingerprint = fingerprint;

    if (stringifyCost > 150 || payload.length > 1_048_576) {
        console.warn(`[canvas] 本地库写盘 ${(payload.length / 1048576).toFixed(2)}MB 序列化 ${stringifyCost}ms`);
    }

    const writeStartedAt = Date.now();
    await localForageStorage.setItem(name, payload);
    const writeCost = Date.now() - writeStartedAt;
    if (writeCost > 300) {
        console.warn(`[canvas] 本地库 IndexedDB 写入 ${(payload.length / 1048576).toFixed(2)}MB 耗时 ${writeCost}ms`);
    }
}

function schedulePersistWrite(name: string, force = false) {
    persistDirty = true;
    if (persistPaused || persistRunning || (interactionActive && !force)) return;
    persistRunning = true;
    persistChain = persistChain
        .then(async () => {
            try {
                // Absorb every setItem that arrives while a multi-MB write is in flight.
                while (persistDirty && !persistPaused) {
                    persistDirty = false;
                    const snapshot = queuedPersistValue;
                    if (!snapshot) break;
                    await writePersistValue(name, snapshot);
                }
            } finally {
                persistRunning = false;
                if (persistDirty && !persistPaused && !interactionActive) schedulePersistWrite(name);
            }
        })
        .catch((error) => {
            persistRunning = false;
            console.warn("[canvas] 本地库写盘失败", error);
        });
}

/**
 * Pause disk writes while a project is hydrating media. Queued state is kept and
 * flushed once on resume so open-canvas does not rewrite tens of MB dozens of times.
 */
export function pauseCanvasStorePersist() {
    persistPaused = true;
    if (saveTimer) {
        clearTimeout(saveTimer);
        saveTimer = null;
    }
}

export function resumeCanvasStorePersist() {
    if (!persistPaused) return;
    persistPaused = false;
    if (!queuedPersistValue) return;
    if (saveTimer) {
        clearTimeout(saveTimer);
        saveTimer = null;
    }
    // 打开项目时已经合并完媒体，恢复写盘应立刻落一次，不能再等 1–4 秒防抖 ——
    // 用户刚打开就改两下再刷新，会整段丢在防抖窗口里。
    schedulePersistWrite(CANVAS_STORE_KEY, true);
}

/**
 * 拖动 / 缩放手势期间暂缓普通防抖写盘，避免数十 MB 的同步 JSON.stringify 卡在拖动中途
 * 造成「时不时顿一下」。手势结束后恢复；若期间有变更，用普通防抖写回（可再让出一帧）。
 * 紧急写盘（flushCanvasStorePersist urgent）不受影响，仍可强制落地。
 */
export function setCanvasInteractionActive(active: boolean) {
    if (interactionWatchdog) {
        clearTimeout(interactionWatchdog);
        interactionWatchdog = null;
    }
    if (active) {
        interactionActive = true;
        interactionWatchdog = setTimeout(() => setCanvasInteractionActive(false), 15_000);
        return;
    }
    if (!interactionActive) return;
    interactionActive = false;
    if (persistDirty && !persistPaused && !persistRunning) {
        schedulePersistWrite(CANVAS_STORE_KEY);
    }
}

const canvasStorage: PersistStorage<CanvasStore> = {
    getItem: async (name) => {
        const startedAt = Date.now();
        const value = await localForageStorage.getItem(name);
        if (!value) return null;
        const parsed = JSON.parse(value) as StorageValue<CanvasStore>;
        lastPayloadBytes = value.length;
        // 合并轻量视口：手势期间视口只落 localStorage，主库里可能是旧值。
        if (parsed?.state?.projects) {
            parsed.state.projects = applySavedViewports(parsed.state.projects);
        }
        // Legacy libraries kept data: payloads even after storageKey existed — compact on next write.
        forceCompactWrite = /data:(image|video|audio|application)\//i.test(value);
        try {
            lastWrittenFingerprint = canvasPersistFingerprint(parsed);
        } catch {
            lastWrittenFingerprint = null;
        }
        const mb = value.length / 1024 / 1024;
        if (mb > 1) {
            const projects = (parsed.state as PersistedCanvasState)?.projects?.length || 0;
            console.info(`[canvas] 本地库载入 ${mb.toFixed(2)}MB / ${projects} 个项目 / ${Date.now() - startedAt}ms`);
        }
        return parsed;
    },
    setItem: (name, value) => {
        queuedPersistValue = value;
        if (persistPaused) {
            persistDirty = true;
            return;
        }
        if (saveTimer) clearTimeout(saveTimer);
        saveTimer = setTimeout(() => {
            saveTimer = null;
            schedulePersistWrite(name);
        }, persistDebounceMs(lastPayloadBytes));
    },
    removeItem: (name) => localForageStorage.removeItem(name),
};

/**
 * 出图/拖入/刷新前必须调用：把防抖中的项目 JSON **立刻**写入 IndexedDB。
 * 以前只 setTimeout(400ms) + fire-and-forget，用户一刷新就丢刚生成的 storageKey。
 *
 * @param options.urgent 跳过 rAF 让出；刷新 / pagehide / 手动保存必须为 true。
 */
export async function flushCanvasStorePersist(options?: { urgent?: boolean }) {
    if (saveTimer) {
        clearTimeout(saveTimer);
        saveTimer = null;
    }
    if (!queuedPersistValue) {
        await persistChain;
        return;
    }
    // Flushes must win even during hydrate pause (generation / import durability).
    const wasPaused = persistPaused;
    persistPaused = false;
    if (options?.urgent) urgentPersistWrites += 1;
    try {
        schedulePersistWrite(CANVAS_STORE_KEY, true);
        await persistChain;
    } finally {
        if (options?.urgent) urgentPersistWrites = Math.max(0, urgentPersistWrites - 1);
        persistPaused = wasPaused;
    }
}

export const useCanvasStore = create<CanvasStore>()(
    persist(
        (set, get) => ({
            hydrated: false,
            projects: [],
            createProject: (title = i18n.t("canvas.project.untitled")) => {
                const now = new Date().toISOString();
                const id = nanoid();
                const project: CanvasProject = {
                    id,
                    title,
                    createdAt: now,
                    updatedAt: now,
                    nodes: [],
                    connections: [],
                    chatSessions: [],
                    activeChatId: null,
                    backgroundMode: "lines",
                    showImageInfo: false,
                    viewport: initialViewport,
                };
                set((state) => ({ projects: [project, ...state.projects] }));
                return id;
            },
            importProject: (source) => {
                const now = new Date().toISOString();
                const project: CanvasProject = {
                    id: nanoid(),
                    title: source.title || i18n.t("canvas.project.imported"),
                    createdAt: source.createdAt || now,
                    updatedAt: now,
                    nodes: source.nodes || [],
                    connections: source.connections || [],
                    chatSessions: source.chatSessions || [],
                    activeChatId: source.activeChatId || null,
                    backgroundMode: source.backgroundMode || "lines",
                    showImageInfo: source.showImageInfo || false,
                    viewport: source.viewport || initialViewport,
                };
                set((state) => ({ projects: [project, ...state.projects] }));
                return project.id;
            },
            openProject: (id) => {
                return get().projects.find((item) => item.id === id) || null;
            },
            renameProject: (id, title) =>
                set((state) => ({
                    projects: state.projects.map((project) => (project.id === id ? { ...project, title: title.trim() || project.title, updatedAt: new Date().toISOString() } : project)),
                })),
            deleteProjects: (ids) =>
                set((state) => {
                    const projects = state.projects.filter((project) => !ids.includes(project.id));
                    return { projects };
                }),
            replaceProjects: (projects) => set({ projects }),
            updateProject: (id, patch) =>
                set((state) => ({
                    projects: state.projects.map((project) => (project.id === id ? { ...project, ...patch, updatedAt: new Date().toISOString() } : project)),
                })),
        }),
        {
            name: CANVAS_STORE_KEY,
            storage: canvasStorage,
            partialize: (state) =>
                ({
                    projects: state.projects,
                }) as StorageValue<CanvasStore>["state"],
            onRehydrateStorage: () => () => {
                useCanvasStore.setState({ hydrated: true });
            },
        },
    ),
);
