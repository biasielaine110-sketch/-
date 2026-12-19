import { useTranslation } from "react-i18next";
import { Navigate } from "react-router-dom";

import { AppConfigPanel, ConfigPasswordGate } from "@/components/layout/app-config-modal";
import { useAccountStore } from "@/stores/use-account-store";

export default function ConfigPage() {
    const { t } = useTranslation();
    const role = useAccountStore((state) => state.user?.role);
    if (role !== "admin") return <Navigate to="/" replace />;

    return (
        <main className="h-full overflow-y-auto bg-background">
            <div className="mx-auto max-w-6xl px-6 py-6">
                <div className="mb-5">
                    <h1 className="text-xl font-semibold text-stone-950 dark:text-stone-100">{t("config.title")}</h1>
                    <p className="mt-1 text-sm text-stone-500">{t("config.description")}</p>
                </div>
                <ConfigPasswordGate>
                    <AppConfigPanel />
                </ConfigPasswordGate>
            </div>
        </main>
    );
}
