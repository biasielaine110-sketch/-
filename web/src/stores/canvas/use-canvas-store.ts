import { create } from "zustand";
import { persist, type PersistStorage, type StorageValue } from "zustand/middleware";

import { nanoid } from "nanoid";
import i18n from "@/i18n";
import { stringifyScrubbingBlobUrls } from "@/lib/canvas/scrub-blob-urls";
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
type PersistedCanvasState = Pick<CanvasStore, "projects">;

let saveTimer: ReturnType<typeof setTimeout> | null = null;
let queuedPersistValue: StorageValue<CanvasStore> | null = null;
let persistChain: Promise<void> = Promise.resolve();
let persistFlushScheduled = false;
let lastWrittenPayload: string | null = null;
let lastPayloadBytes = 0;

function persistDebounceMs(bytesHint: number) {
    // Large libraries pay ~1s+ for a single stringify; coalesce aggressively.
    if (bytesHint > 20_000_000) return 2500;
    if (bytesHint > 5_000_000) return 1500;
    if (bytesHint > 1_000_000) return 800;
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

async function writePersistValue(name: string, value: StorageValue<CanvasStore>) {
    // Let input/drag frames land before a multi-MB JSON.stringify stalls the main thread.
    await yieldToMainThread();
    const startedAt = Date.now();
    // One-pass stringify that strips blob: URLs — previously scrub did stringify+parse, then stringify again.
    const payload = stringifyScrubbingBlobUrls(value);
    const stringifyCost = Date.now() - startedAt;
    lastPayloadBytes = payload.length;
    if (payload === lastWrittenPayload) return;
    lastWrittenPayload = payload;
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

function schedulePersistWrite(name: string) {
    if (persistFlushScheduled) return;
    persistFlushScheduled = true;
    persistChain = persistChain
        .then(async () => {
            persistFlushScheduled = false;
            const snapshot = queuedPersistValue;
            if (!snapshot) return;
            await writePersistValue(name, snapshot);
        })
        .catch((error) => {
            persistFlushScheduled = false;
            console.warn("[canvas] 本地库写盘失败", error);
        });
}

const canvasStorage: PersistStorage<CanvasStore> = {
    getItem: async (name) => {
        const startedAt = Date.now();
        const value = await localForageStorage.getItem(name);
        if (!value) return null;
        const parsed = JSON.parse(value) as StorageValue<CanvasStore>;
        lastWrittenPayload = value;
        lastPayloadBytes = value.length;
        // 启动取证：整站第一次画出来的前置条件是「整个 projects 数组」读完 + parse 完。
        // 这条日志只在大库时打（>1MB），用来判断「空画布也慢」到底是包大还是本地库大。
        const mb = value.length / 1024 / 1024;
        if (mb > 1) {
            const projects = (parsed.state as PersistedCanvasState)?.projects?.length || 0;
            console.info(`[canvas] 本地库载入 ${mb.toFixed(2)}MB / ${projects} 个项目 / ${Date.now() - startedAt}ms`);
        }
        return parsed;
    },
    setItem: (name, value) => {
        queuedPersistValue = value;
        if (saveTimer) clearTimeout(saveTimer);
        saveTimer = setTimeout(() => {
            saveTimer = null;
            schedulePersistWrite(name);
        }, persistDebounceMs(lastPayloadBytes));
    },
    removeItem: (name) => localForageStorage.removeItem(name),
};

/**
 * 出图/拖入后必须调用：把防抖中的项目 JSON **立刻**写入 IndexedDB。
 * 以前只 setTimeout(400ms) + fire-and-forget，用户一刷新就丢刚生成的 storageKey。
 */
export async function flushCanvasStorePersist() {
    if (saveTimer) {
        clearTimeout(saveTimer);
        saveTimer = null;
    }
    const snapshot = queuedPersistValue;
    if (!snapshot) {
        await persistChain;
        return;
    }
    schedulePersistWrite(CANVAS_STORE_KEY);
    await persistChain;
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
