import { Button, Modal } from "antd";
import { useTranslation } from "react-i18next";

import { PreferencesFields } from "@/components/layout/preferences-fields";
import { shouldForceBillingProxy } from "@/lib/billing-runtime";
import { useConfigStore } from "@/stores/use-config-store";

/**
 * 独立的「个人偏好」弹窗：普通用户也能改默认模型、生成默认值、系统提示词、MochiAni 偏好和提示词词库。
 *
 * 渠道 / Key / 价格这些系统级配置仍只在管理员配置面板里；这里只读写本机 localStorage 里的个人项。
 */
export function UserPreferencesModal() {
    const { t } = useTranslation();
    const open = useConfigStore((state) => state.isUserPreferencesOpen);
    const setOpen = useConfigStore((state) => state.setUserPreferencesOpen);
    // 登录后的计费模式会强制走站点代理，普通用户改这个开关没有实际效果，直接隐藏。
    const showApiTransport = !shouldForceBillingProxy();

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
            <PreferencesFields showApiTransport={showApiTransport} />
        </Modal>
    );
}
