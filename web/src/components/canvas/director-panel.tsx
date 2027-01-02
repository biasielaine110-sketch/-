import { useCallback, useEffect, useRef, useState } from "react";
import { Button, Modal } from "antd";
import { useTranslation } from "react-i18next";

// 老李漫剧·迷你工作台桥接：工作台是本机 Python 服务（127.0.0.1:8765，web/tools/manju-laoli-workbench）。
// 打开面板时先探活；在线直接 iframe 嵌入，离线给出启动指引并周期重试。
const STUDIO_BASE = "http://127.0.0.1:8765";
export const START_COMMAND = "web\\tools\\manju-laoli-workbench\\启动迷你工作台.bat";

type DirectorPanelProps = {
    open: boolean;
    onClose: () => void;
};

export async function probeStudio(): Promise<boolean> {
    try {
        // no-cors：拿到不透明响应即视为服务在线（连接被拒会 reject）。
        await fetch(`${STUDIO_BASE}/api/jobs`, { mode: "no-cors", cache: "no-store" });
        return true;
    } catch {
        return false;
    }
}

export function DirectorPanel({ open, onClose }: DirectorPanelProps) {
    const { t } = useTranslation();
    const [online, setOnline] = useState<boolean | null>(null);
    const [copied, setCopied] = useState(false);
    const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);

    const check = useCallback(async () => {
        const ok = await probeStudio();
        setOnline(ok);
        return ok;
    }, []);

    useEffect(() => {
        if (!open) return;
        void check();
        timerRef.current = setInterval(() => { void check(); }, 4000);
        return () => { if (timerRef.current) clearInterval(timerRef.current); };
    }, [open, check]);

    const copyStart = useCallback(async () => {
        try {
            await navigator.clipboard.writeText(START_COMMAND);
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
        } catch { /* 剪贴板不可用时静默 */ }
    }, []);

    return (
        <Modal
            open={open}
            onCancel={onClose}
            footer={null}
            width="min(96vw, 1380px)"
            centered
            destroyOnHidden
            title={t("canvas.director.title")}
            styles={{ body: { height: "min(84vh, 860px)", padding: 0, overflow: "hidden" } }}
        >
            {online ? (
                <iframe src={STUDIO_BASE + "/"} title="manju-laoli-workbench" className="h-full w-full border-0" allow="clipboard-write; download; fullscreen" />
            ) : (
                <div className="flex h-full w-full flex-col items-center justify-center gap-4 px-8 text-center">
                    <div className="text-base font-semibold">{t("canvas.director.studioOfflineTitle")}</div>
                    <div className="max-w-xl text-sm leading-6 opacity-75">{t("canvas.director.studioOfflineHint")}</div>
                    <code className="max-w-full rounded-md bg-black/10 px-3 py-2 text-xs break-all">{START_COMMAND}</code>
                    <div className="flex items-center gap-3">
                        <Button type="primary" onClick={copyStart}>{copied ? t("canvas.director.startCommandCopied") : t("canvas.director.copyStartCommand")}</Button>
                        <Button onClick={() => void check()}>{t("canvas.director.retryConnect")}</Button>
                    </div>
                    {online === null ? <div className="text-xs opacity-50">{t("canvas.director.probing")}</div> : null}
                </div>
            )}
        </Modal>
    );
}
