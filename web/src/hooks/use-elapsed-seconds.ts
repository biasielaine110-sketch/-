import { useEffect, useState } from "react";

import { beginElapsed, clearElapsed, elapsedSecondsSince } from "@/hooks/elapsed-seconds-registry";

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
 * Resets to 0 when `active` turns false. 新一次生成应换 key（带上 `generationStartedAt`），
 * 或先 `clearElapsedForNode`，否则同 key 会复用旧起点、把历史时间叠进去。
 *
 * Chrome 后台会把 `setInterval` 节流到分钟级：回到前台时立刻用 Date.now() 校正一次，
 * 避免读秒停在切走那一秒、看起来像卡死。
 */
export function useElapsedSeconds(active: boolean, key?: string | null) {
    // Fallback key unique per mount → keyless callers keep the old reset-on-remount semantics.
    const [mountKey] = useState(() => `__local_${Math.random().toString(36).slice(2)}`);
    const registryKey = key || mountKey;
    const [seconds, setSeconds] = useState(0);

    useEffect(() => {
        if (!active) {
            clearElapsed(registryKey);
            setSeconds(0);
            return;
        }
        const startedAt = beginElapsed(registryKey);
        const tick = () => setSeconds(elapsedSecondsSince(startedAt));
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
    }, [active, registryKey]);

    return seconds;
}
