import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ConfigPasswordModal } from "@/components/layout/config-password-modal";
import { currentLibraryKey, isGateUnlocked, useGateUnlocked, useLibraryGateId } from "@/lib/gate-unlock";

/** Keep one prompt per canvas. A cancelled or stale request must never resume node creation. */
export function useScriptAccess(projectId: string) {
    const { t } = useTranslation();
    const id = useLibraryGateId();
    const unlocked = useGateUnlocked(id);
    const pending = useRef<{ id: string; resolve: (ok: boolean) => void } | null>(null);
    const [open, setOpen] = useState(false);
    const finish = useCallback((ok: boolean) => {
        const request = pending.current;
        pending.current = null;
        setOpen(false);
        if (request) request.resolve(ok && request.id === currentLibraryKey() && isGateUnlocked(request.id));
    }, []);
    useEffect(() => () => finish(false), [projectId, id, finish]);
    useEffect(() => {
        if (open && unlocked) finish(true);
    }, [open, unlocked, finish]);
    const requestAccess = useCallback((): Promise<boolean> => {
        const key = currentLibraryKey();
        if (isGateUnlocked(key)) return Promise.resolve(true);
        if (pending.current) return Promise.resolve(false);
        return new Promise((resolve) => {
            pending.current = { id: key, resolve };
            setOpen(true);
        });
    }, []);
    const deferScript = useCallback((resume?: () => void) => {
        if (isGateUnlocked(currentLibraryKey())) return false;
        void requestAccess().then((ok) => { if (ok) resume?.(); });
        return true;
    }, [requestAccess]);
    const scriptDialog = open && pending.current?.id === id ? (
        <ConfigPasswordModal key={id} open gateId={id} title={t("canvas.textPromptLibrary.scriptPassword")}
            hint={t("canvas.textPromptLibrary.scriptHint")} onCancel={() => finish(false)} onUnlock={() => finish(true)} />
    ) : null;
    return { unlocked, requestAccess, deferScript, scriptDialog };
}
