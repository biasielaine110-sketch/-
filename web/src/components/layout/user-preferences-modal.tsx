import { Button, Modal } from "antd";
import { useTranslation } from "react-i18next";

import { PersonalPreferencesFields } from "@/components/layout/preferences-fields";
import { useAccountStore } from "@/stores/use-account-store";
import { useConfigStore } from "@/stores/use-config-store";

/**
 * 个人偏好提供当前账户的默认模型，词库验证通过后可只读查看。
 *
 * 渠道 / Key / 价格这些系统级配置仍只在管理员配置面板里；这里只读写本机 localStorage 里的个人项。
 */
export function UserPreferencesModal() {
    const { t } = useTranslation();
    const open = useConfigStore((state) => state.isUserPreferencesOpen);
    const setOpen = useConfigStore((state) => state.setUserPreferencesOpen);
    const userId = useAccountStore((state) => state.user?.id);

    return (
        <Modal
            title={
                <div>
                    <div className="text-lg font-semibold">{t("config.preferences.modalTitle")}</div>
                    <div className="mt-1 text-xs font-normal text-stone-500">{t("config.preferences.modalDescription")}</div>
                </div>
            }
            open={open}
            width={920}
            centered
            destroyOnHidden
            onCancel={() => setOpen(false)}
            footer={
                <div className="flex justify-end">
                    <Button type="primary" onClick={() => setOpen(false)}>
                        {t("common.done")}
                    </Button>
                </div>
            }
            styles={{ body: { maxHeight: "72vh", overflowY: "auto", paddingRight: 12 } }}
        >
            <PersonalPreferencesFields key={userId} />
        </Modal>
    );
}
