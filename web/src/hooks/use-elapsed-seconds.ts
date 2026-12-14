import { useEffect, useState } from "react";

import { beginElapsed, elapsedSecondsSince, peekElapsed } from "@/hooks/elapsed-seconds-registry";

/**
 * Live elapsed whole seconds while `active`.
 *
 * Canvas nodes are unmounted as soon as they leave the viewport, so a purely
 * component-local timer restarts from 0 every time the user scrolls away and comes
 * back. The start timestamp therefore lives in a module-level registry keyed by `key`
 * (the node id at the call sites), so the counter keeps counting across
 * unmount/remount within the same page session. Without a `key` the hook keeps the old
 * per-mount behaviour.
 *
 * Prefer passing `startedAtMs`（节点 `metadata.generationStartedAt`）：它是本轮生成的
 * 权威起点，首屏渲染就能算出正确秒数，切到别的网站再回来也不会从 0 重计。
 *
 * 🔴 失活时**不再** `clearElapsed`：切标签 / 前台对账会让 `active` 短暂变 false，
 * 清掉起点再激活就会从 Date.now() 重开。新一轮生成靠 `clearElapsedForNode` + 新的
 * `generationStartedAt` key 隔离。
 *
 * Chrome 后台会把 `setInterval` 节流到分钟级：回到前台时立刻用 Date.now() 校正一次，
 * 避免读秒停在切走那一秒、看起来像卡死。
 */
export function useElapsedSeconds(active: boolean, key?: string | null, startedAtMs?: number | null) {
    // Fallback key unique per mount → keyless callers keep the old reset-on-remount semantics.
    const [mountKey] = useState(() => `__local_${Math.random().toString(36).slice(2)}`);
    const registryKey = key || mountKey;
    // Tick only exists to re-render once a second / on foreground; elapsed is derived from origin.
    const [, setTick] = useState(0);
    // 无 stamp 时的 registry 回填（effect 里 beginElapsed 之后才能读到）。
    const [fallbackOrigin, setFallbackOrigin] = useState<number | null>(null);

    const preferred =
        startedAtMs != null && Number.isFinite(startedAtMs) && startedAtMs > 0 ? Math.floor(startedAtMs) : null;

    useEffect(() => {
        if (!active) {
            setFallbackOrigin(null);
            return;
        }
        const started = beginElapsed(registryKey, Date.now(), preferred);
        setFallbackOrigin(started);
        const tick = () => setTick((value) => value + 1);
        tick();
        const timer = window.setInterval(tick, 1000);
        const onVisible = () => {
            if (document.visibilityState === "visible") tick();
        };
        document.addEventListener("visibilitychange", onVisible);
        window.addEventListener("focus", onVisible);
        return () => {
            window.clearInterval(timer);
            document.removeEventListener("visibilitychange", onVisible);
            window.removeEventListener("focus", onVisible);
        };
    }, [active, registryKey, preferred]);

    // 有 generationStartedAt → 首帧即正确；否则 peek registry（重挂续跑）或等 effect 回填。
    const origin = active ? preferred ?? peekElapsed(registryKey) ?? fallbackOrigin : null;
    return origin != null ? elapsedSecondsSince(origin) : 0;
}
