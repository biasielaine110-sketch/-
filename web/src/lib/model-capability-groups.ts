import type { ModelCapability } from "@/stores/use-config-store";

export const MODEL_CAPABILITY_ORDER: ModelCapability[] = ["text", "image", "video", "audio"];

export function groupByCapability<T>(items: T[], readCapability: (item: T) => ModelCapability) {
    return MODEL_CAPABILITY_ORDER.map((capability) => ({
        capability,
        items: items.filter((item) => readCapability(item) === capability),
    })).filter((group) => group.items.length > 0);
}

export function reorderIds(ids: string[], fromId: string, toId: string) {
    const fromIndex = ids.indexOf(fromId);
    const toIndex = ids.indexOf(toId);
    if (fromIndex < 0 || toIndex < 0 || fromIndex === toIndex) return ids;
    const next = [...ids];
    const [moved] = next.splice(fromIndex, 1);
    next.splice(toIndex, 0, moved);
    return next;
}

export function readCollapsedGroups(storageKey: string): Record<string, boolean> {
    try {
        const raw = localStorage.getItem(storageKey);
        if (!raw) return {};
        const parsed = JSON.parse(raw) as Record<string, unknown>;
        return Object.fromEntries(Object.entries(parsed).map(([key, value]) => [key, Boolean(value)]));
    } catch {
        return {};
    }
}

export function writeCollapsedGroups(storageKey: string, value: Record<string, boolean>) {
    try {
        localStorage.setItem(storageKey, JSON.stringify(value));
    } catch {
        // ignore quota / private mode
    }
}
