import { useEffect, useRef, useState, type CSSProperties } from "react";
import { Dropdown, type MenuProps } from "antd";
import { BookMarked, Settings2 } from "lucide-react";
import { useTranslation } from "react-i18next";

import { ConfigPasswordModal } from "@/components/layout/config-password-modal";
import { isTextPromptEnabled } from "@/constant/text-prompt-library";
import { useLibraryGateId, useGateUnlocked } from "@/lib/gate-unlock";
import { useAccountStore } from "@/stores/use-account-store";
import { useConfigStore, type TextPromptEntry } from "@/stores/use-config-store";
import { usePersonalPromptLibraryStore } from "@/stores/use-personal-prompt-library-store";

const EMPTY_PERSONAL_PROMPTS: TextPromptEntry[] = [];

type CanvasTextPromptPickerProps = {
    onSelect: (prompt: TextPromptEntry) => void;
    onOpenPreferences?: () => void;
    size?: "small" | "default";
    className?: string;
    buttonStyle?: CSSProperties;
};

export function CanvasTextPromptPicker(props: CanvasTextPromptPickerProps) {
    const gateId = useLibraryGateId();
    const personal = useAccountStore((state) => state.user?.role === "user");
    if (personal) return <PersonalPromptPicker {...props} />;
    return <AuthorizedPromptPicker key={gateId} {...props} />;
}

function PersonalPromptPicker({ onSelect, onOpenPreferences, size = "default", className, buttonStyle }: CanvasTextPromptPickerProps) {
    const { t } = useTranslation();
    const rootRef = useRef<HTMLSpanElement>(null);
    const [open, setOpen] = useState(false);
    const userId = useAccountStore((state) => state.user?.id || "");
    const prompts = usePersonalPromptLibraryStore((state) => state.libraries[userId] || EMPTY_PERSONAL_PROMPTS);
    const openPreferencesDialog = useConfigStore((state) => state.openPreferencesDialog);
    const visiblePrompts = prompts.filter(isTextPromptEnabled);

    useEffect(() => {
        if (!open) return;
        const close = (event: PointerEvent | KeyboardEvent) => {
            if (event instanceof KeyboardEvent) {
                if (event.key === "Escape") setOpen(false);
                return;
            }
            const target = event.target instanceof Element ? event.target : null;
            if (target && (rootRef.current?.contains(target) || target.closest(".ant-dropdown"))) return;
            setOpen(false);
        };
        window.addEventListener("pointerdown", close, true);
        window.addEventListener("keydown", close);
        return () => {
            window.removeEventListener("pointerdown", close, true);
            window.removeEventListener("keydown", close);
        };
    }, [open]);

    const items: MenuProps["items"] = [
        ...(visiblePrompts.length
            ? visiblePrompts.map((prompt) => ({
                  key: prompt.id,
                  label: (
                      <div className="max-w-72">
                          <div className="truncate text-sm font-medium">{prompt.title}</div>
                          <div className="mt-0.5 line-clamp-2 text-xs opacity-60">{prompt.content}</div>
                      </div>
                  ),
                  onClick: () => {
                      onSelect(prompt);
                      setOpen(false);
                  },
              }))
            : [{ key: "empty", label: t("canvas.personalPromptLibrary.empty"), disabled: true }]),
        { type: "divider" as const },
        {
            key: "manage",
            icon: <Settings2 className="size-3.5" />,
            label: t("canvas.personalPromptLibrary.manage"),
            onClick: () => {
                setOpen(false);
                if (onOpenPreferences) onOpenPreferences();
                else openPreferencesDialog();
            },
        },
    ];

    return (
        <span ref={rootRef} className="inline-flex">
            <Dropdown
                open={open}
                destroyOnHidden
                trigger={[]}
                placement="bottomRight"
                autoAdjustOverflow={false}
                getPopupContainer={() => document.body}
                menu={{ items }}
                onOpenChange={setOpen}
            >
                <button
                    type="button"
                    className={
                        className ||
                        `inline-flex items-center gap-1 rounded-full border px-2.5 text-xs font-medium opacity-85 backdrop-blur-md transition hover:scale-[1.02] hover:opacity-100 ${
                            size === "small" ? "h-7" : "h-8"
                        }`
                    }
                    style={buttonStyle}
                    onClick={(event) => {
                        event.stopPropagation();
                        setOpen((value) => !value);
                    }}
                    onMouseDown={(event) => event.stopPropagation()}
                    onPointerDown={(event) => event.stopPropagation()}
                    title={t("canvas.personalPromptLibrary.title")}
                    aria-label={t("canvas.personalPromptLibrary.title")}
                >
                    <BookMarked className={size === "small" ? "size-3" : "size-3.5"} />
                    {t("canvas.personalPromptLibrary.short")}
                </button>
            </Dropdown>
        </span>
    );
}

function AuthorizedPromptPicker({ onSelect, onOpenPreferences, size = "default", className, buttonStyle }: CanvasTextPromptPickerProps) {
    const { t } = useTranslation();
    const rootRef = useRef<HTMLSpanElement>(null);
    const [open, setOpen] = useState(false);
    const [gateOpen, setGateOpen] = useState(false);
    const gateId = useLibraryGateId();
    const unlocked = useGateUnlocked(gateId);
    const textPrompts = useConfigStore((state) => unlocked && open ? state.config.textPrompts : undefined);
    const openPreferencesDialog = useConfigStore((state) => state.openPreferencesDialog);
    const readOnly = useAccountStore((state) => state.user?.role === "user");
    // Entries switched off in preferences stay saved but are hidden from this picker.
    const visiblePrompts = (textPrompts ?? []).filter(isTextPromptEnabled);
    useEffect(() => { if (!unlocked) setOpen(false); }, [unlocked]);

    useEffect(() => {
        if (!open) return;
        const close = (event: PointerEvent | KeyboardEvent) => {
            if (event instanceof KeyboardEvent) {
                if (event.key === "Escape") setOpen(false);
                return;
            }
            const target = event.target instanceof Element ? event.target : null;
            if (target && (rootRef.current?.contains(target) || target.closest(".ant-dropdown"))) return;
            setOpen(false);
        };
        // Canvas pan/transform swallows bubbling mousedown; close on capture instead.
        window.addEventListener("pointerdown", close, true);
        window.addEventListener("keydown", close);
        return () => {
            window.removeEventListener("pointerdown", close, true);
            window.removeEventListener("keydown", close);
        };
    }, [open]);

    const items: MenuProps["items"] = [
        ...(visiblePrompts.length
            ? visiblePrompts.map((prompt) => ({
                  key: prompt.id,
                  label: (
                      <div className="max-w-72">
                          <div className="truncate text-sm font-medium">{prompt.title}</div>
                          <div className="mt-0.5 line-clamp-2 text-xs opacity-60">{prompt.content}</div>
                      </div>
                  ),
                  onClick: () => {
                      onSelect(prompt);
                      setOpen(false);
                  },
              }))
            : [
                  {
                      key: "empty",
                      label: t("canvas.textPromptLibrary.empty"),
                      disabled: true,
                  },
              ]),
        { type: "divider" as const },
        {
            key: "manage",
            icon: <Settings2 className="size-3.5" />,
            label: readOnly ? t("config.preferences.modalTitle") : t("canvas.textPromptLibrary.manage"),
            onClick: () => {
                setOpen(false);
                if (onOpenPreferences) onOpenPreferences();
                else openPreferencesDialog();
            },
        },
    ];

    return (
        <span ref={rootRef} className="inline-flex">
            <Dropdown
                open={unlocked && open}
                destroyOnHidden
                trigger={[]}
                placement="bottomRight"
                // Keep the library under the trigger (into the text node). Auto-flip
                // occasionally puts it above the node on a transformed canvas.
                autoAdjustOverflow={false}
                getPopupContainer={() => document.body}
                menu={{ items }}
                onOpenChange={setOpen}
            >
                <button
                    type="button"
                    className={
                        className ||
                        `inline-flex items-center gap-1 rounded-full border px-2.5 text-xs font-medium opacity-85 backdrop-blur-md transition hover:scale-[1.02] hover:opacity-100 ${
                            size === "small" ? "h-7" : "h-8"
                        }`
                    }
                    style={buttonStyle}
                    onClick={(event) => {
                        event.stopPropagation();
                        if (open) {
                            setOpen(false);
                            return;
                        }
                        // 与脚本生成器共享当前账户的 24 小时验证。
                        if (unlocked) {
                            setOpen(true);
                            return;
                        }
                        setGateOpen(true);
                    }}
                    onMouseDown={(event) => event.stopPropagation()}
                    onPointerDown={(event) => event.stopPropagation()}
                    title={t("canvas.textPromptLibrary.title")}
                    aria-label={t("canvas.textPromptLibrary.title")}
                >
                    <BookMarked className={size === "small" ? "size-3" : "size-3.5"} />
                    {t("canvas.textPromptLibrary.short")}
                </button>
            </Dropdown>
            <ConfigPasswordModal
                open={gateOpen}
                gateId={gateId}
                title={t("canvas.textPromptLibrary.passwordTitle")}
                hint={t("canvas.textPromptLibrary.passwordHint")}
                onCancel={() => setGateOpen(false)}
                onUnlock={() => {
                    setGateOpen(false);
                    setOpen(true);
                }}
            />
        </span>
    );
}
