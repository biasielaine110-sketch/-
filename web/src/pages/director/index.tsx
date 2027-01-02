import { useCallback, useEffect, useState } from "react";
import { Button } from "antd";
import { useTranslation } from "react-i18next";
import { probeStudio, START_COMMAND } from "@/components/canvas/director-panel";

// 导演台全屏页：桥接老李漫剧·迷你工作台（本机 Python 服务 127.0.0.1:8765）。
export default function DirectorPage() {
    const { t } = useTranslation();
    const [online, setOnline] = useState<boolean | null>(null);
    const [copied, setCopied] = useState(false);

    const check = useCallback(async () => {
        setOnline(await probeStudio());
    }, []);

    useEffect(() => {
        void check();
        const timer = setInterval(() => { void check(); }, 4000);
        return () => clearInterval(timer);
    }, [check]);

    const copyStart = useCallback(async () => {
        try {
            await navigator.clipboard.writeText(START_COMMAND);
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
        } catch { /* 剪贴板不可用时静默 */ }
    }, []);

    return (
        <main className="h-full bg-black" data-canvas-no-zoom>
            {online ? (
                <iframe src="http://127.0.0.1:8765/" title="manju-laoli-workbench" className="h-full w-full border-0" allow="clipboard-write; download; fullscreen" />
            ) : (
                <div className="flex h-full flex-col items-center justify-center gap-4 px-8 text-center text-white" style={{ background: "#111318" }}>
                    <div className="text-base font-semibold">{t("canvas.director.studioOfflineTitle")}</div>
                    <div className="max-w-xl text-sm leading-6 opacity-75">{t("canvas.director.studioOfflineHint")}</div>
                    <code className="max-w-full rounded-md bg-white/10 px-3 py-2 text-xs break-all">{START_COMMAND}</code>
                    <div className="flex items-center gap-3">
                        <Button type="primary" onClick={copyStart}>{copied ? t("canvas.director.startCommandCopied") : t("canvas.director.copyStartCommand")}</Button>
                        <Button onClick={() => void check()}>{t("canvas.director.retryConnect")}</Button>
                    </div>
                </div>
            )}
        </main>
    );
}
