import { create } from "zustand";
import { persist, type PersistStorage, type StorageValue } from "zustand/middleware";

import { nanoid } from "nanoid";
import i18n from "@/i18n";
import { scrubProjectsBlobUrls } from "@/lib/canvas/scrub-blob-urls";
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
let queuedPersistState: PersistedCanvasState | null = null;
let queuedPersistValue: StorageValue<CanvasStore> | null = null;
let persistChain: Promise<void> = Promise.resolve();

async function writePersistValue(name: string, value: StorageValue<CanvasStore>) {
    const startedAt = Date.now();
    // 落盘前清掉 blob:：刷新后必失效；只留 https/data + storageKey，字节在独立媒体库。
    const scrubbed: StorageValue<CanvasStore> = {
        ...value,
        state: {
            ...(value.state as PersistedCanvasState),
            projects: scrubProjectsBlobUrls((value.state as PersistedCanvasState).projects),
        } as StorageValue<CanvasStore>["state"],
    };
    const payload = JSON.stringify(scrubbed);
    const cost = Date.now() - startedAt;
    if (cost > 150) console.warn(`[canvas] 本地库写盘 ${(payload.length / 1048576).toFixed(2)}MB 耗时 ${cost}ms`);
    await localForageStorage.setItem(name, payload);
}

const canvasStorage: PersistStorage<CanvasStore> = {
    getItem: async (name) => {
        const startedAt = Date.now();
        const value = await localForageStorage.getItem(name);
        if (!value) return null;
        const parsed = JSON.parse(value) as StorageValue<CanvasStore>;
        queuedPersistState = parsed.state as PersistedCanvasState;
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
        const nextState = value.state as PersistedCanvasState;
        if (queuedPersistState && queuedPersistState.projects === nextState.projects) return;
        queuedPersistState = nextState;
        queuedPersistValue = value;
        if (saveTimer) clearTimeout(saveTimer);
        saveTimer = setTimeout(() => {
            saveTimer = null;
            const snapshot = queuedPersistValue;
            if (!snapshot) return;
            persistChain = persistChain.then(() => writePersistValue(name, snapshot)).catch((error) => {
                console.warn("[canvas] 本地库写盘失败", error);
            });
        }, 400);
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
    persistChain = persistChain.then(() => writePersistValue(CANVAS_STORE_KEY, snapshot));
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
