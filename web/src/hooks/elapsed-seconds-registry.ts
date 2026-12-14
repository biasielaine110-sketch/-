/**
 * Start-time registry behind {@link useElapsedSeconds}.
 *
 * Canvas nodes are unmounted whenever they leave the viewport, so the elapsed counter
 * must keep its origin outside React state: one timestamp per key (node id), shared by
 * every mount of that node within the page session. Anything older than MAX_ENTRY_AGE_MS
 * is treated as stale so a leftover entry from a job that was cancelled while the node
 * was off-screen cannot inflate the next run's counter.
 *
 * When the caller also stamps `generationStartedAt` on the node, that value is the
 * authoritative origin — the registry only fills gaps for older call sites / first paint
 * before the stamp lands.
 */
const MAX_ENTRY_AGE_MS = 6 * 60 * 60 * 1000;
const PRUNE_THRESHOLD = 64;
const startTimes = new Map<string, number>();

function isFresh(startedAt: number | undefined, now: number): startedAt is number {
    return startedAt != null && now - startedAt < MAX_ENTRY_AGE_MS;
}

function pruneIfNeeded(now: number): void {
    if (startTimes.size <= PRUNE_THRESHOLD) return;
    for (const [entryKey, startedAt] of startTimes) {
        if (!isFresh(startedAt, now)) startTimes.delete(entryKey);
    }
}

/**
 * First call for a key records `now` (or `preferredStart` when given); later calls reuse
 * it so a remount resumes, not restarts.
 *
 * `preferredStart`（通常是节点上的 `generationStartedAt`）有值时一律以它为准，避免切标签 /
 * 重挂时 registry 被误写成 Date.now() 导致读秒归零。
 */
export function beginElapsed(key: string, now: number = Date.now(), preferredStart?: number | null): number {
    const preferred =
        preferredStart != null && Number.isFinite(preferredStart) && preferredStart > 0 ? Math.floor(preferredStart) : undefined;
    if (preferred != null) {
        startTimes.set(key, preferred);
        pruneIfNeeded(now);
        return preferred;
    }
    const existing = startTimes.get(key);
    if (isFresh(existing, now)) return existing;
    startTimes.set(key, now);
    pruneIfNeeded(now);
    return now;
}

/** Read-only peek — does not create an entry. */
export function peekElapsed(key: string, now: number = Date.now()): number | null {
    const existing = startTimes.get(key);
    return isFresh(existing, now) ? existing : null;
}

/** Drops the origin so the next active run starts from zero. */
export function clearElapsed(key: string): void {
    startTimes.delete(key);
}

/**
 * 清掉某节点下所有读秒起点（`nodeId` / `nodeId:media` / `nodeId:media:173…` 等）。
 * 新一次「点生成」时调用，避免旧 key 残留把计时撑成几十分钟。
 */
export function clearElapsedForNode(nodeId: string): void {
    const id = String(nodeId || "").trim();
    if (!id) return;
    const prefix = `${id}:`;
    for (const key of [...startTimes.keys()]) {
        if (key === id || key.startsWith(prefix)) startTimes.delete(key);
    }
}

/** 拼读秒 registry key：带上本次 generationStartedAt，每次生成独占一条时间线。 */
export function generationElapsedKey(nodeId: string, channel: string, generationStartedAt?: number | null): string {
    const id = String(nodeId || "").trim() || "node";
    const ch = String(channel || "run").trim() || "run";
    return generationStartedAt ? `${id}:${ch}:${generationStartedAt}` : `${id}:${ch}`;
}

export function elapsedSecondsSince(startedAt: number, now: number = Date.now()): number {
    return Math.max(0, Math.floor((now - startedAt) / 1000));
}

/** Test/debug helper. */
export function resetElapsedRegistry(): void {
    startTimes.clear();
}

export const MAX_ELAPSED_ENTRY_AGE_MS = MAX_ENTRY_AGE_MS;
