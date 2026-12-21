import { useEffect, useId, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { getBillingModelColors, subscribeBillingModelColors } from "@/lib/billing-runtime";
import { groupModelFamilies, resolveModelColor } from "@/lib/canvas/model-family";
import { useAccountStore } from "@/stores/use-account-store";
import { useConfigStore } from "@/stores/use-config-store";
import { Select, Tooltip } from "antd";
import type { DefaultOptionType } from "antd/es/select";
import { Cpu, ListChecks, LockOpen, RefreshCw } from "lucide-react";
import { useTranslation } from "react-i18next";

import i18n from "@/i18n";
import { clearQuotaLock, getQuotaLock, subscribeQuotaLocks, type ModelQuotaLock } from "@/lib/model-quota-lockout";
import { cn } from "@/lib/utils";
import { ensureModelHealth, ensureModelsHealth, getModelHealth, modelHealthKey, subscribeModelHealth, type ModelHealthStatus } from "@/services/api/model-health";
import { modelOptionLabel, modelOptionName, selectableModelsByCapability, type AiConfig, type ModelCapability } from "@/stores/use-config-store";

const MODEL_PICKER_POPUP_MIN_WIDTH = 420;

type ModelPickerProps = {
    config: AiConfig;
    value?: string;
    onChange: (model: string) => void;
    capability?: ModelCapability;
    className?: string;
    fullWidth?: boolean;
    placeholder?: string;
    onMissingConfig?: () => void;
    /**
     * 额外的「不是普通模型」的选项（用户 2026-11-10 第 01 / 02 条）：值不走渠道模型表，
     * 而是引擎哨兵（如 `mochiani` = 改用 MochiAni 生视频节点）。排在列表末尾，单独着色，
     * 且不参与健康检查（它不是 API 模型，没有 baseUrl 可探测）。
     */
    extraOptions?: Array<{ value: string; label: ReactNode; title?: string }>;
};

export function ModelPicker({ config, value, onChange, capability, className, fullWidth = false, placeholder, onMissingConfig, extraOptions }: ModelPickerProps) {
    const { t } = useTranslation();
    const pickerId = useId();
    const [open, setOpen] = useState(false);
    const [bulkChecking, setBulkChecking] = useState(false);
    const [, bump] = useState(0);
    const extraList = useMemo(() => extraOptions || [], [extraOptions]);
    const extraValues = useMemo(() => new Set(extraList.map((item) => item.value)), [extraList]);
    const models = useMemo(
        () =>
            Array.from(
                new Set(
                    [...(config.channelMode === "local" && !capability ? [value] : []), ...selectableModelsByCapability(config, capability)].filter(
                        (model): model is string => typeof model === "string" && model.length > 0 && !extraValues.has(model),
                    ),
                ),
            ),
        [capability, config, extraValues, value],
    );
    const healthCapability = capability || "text";
    const signedIn = useAccountStore((state) => Boolean(state.user));
    const localFamilyColors = useConfigStore((state) => state.config.modelFamilyColors);
    const localRouteColors = useConfigStore((state) => state.config.modelRouteColors);
    const serverColors = useSyncExternalStore(subscribeBillingModelColors, getBillingModelColors);
    const familyColors = signedIn ? serverColors.family : localFamilyColors;
    const routeColors = signedIn ? serverColors.route : localRouteColors;
    const colorsByModel = useMemo(() => {
        const colors = new Map<string, string>();
        for (const family of groupModelFamilies(config.channels, capability)) {
            for (const route of family.routes) {
                colors.set(route.value, resolveModelColor(routeColors, familyColors, family.capability, route.value, family.key));
            }
        }
        return colors;
    }, [capability, config.channels, familyColors, routeColors]);
    const current = value || undefined;
    /** 当前值是不是那个「非模型」的额外选项（MochiAni 等）：是就不查健康、不显示健康点。 */
    const currentExtra = useMemo(() => extraList.find((item) => item.value === current), [current, extraList]);
    const autoHealth = (healthCapability === "image" || healthCapability === "video") && !currentExtra;

    useEffect(() => subscribeModelHealth(() => bump((value) => value + 1)), []);
    // 今日额度用完被停用 / 到期自动恢复 / 手动恢复 —— 都要让选择器立刻变样。
    useEffect(() => subscribeQuotaLocks(() => bump((value) => value + 1)), []);

    useEffect(() => {
        if (!autoHealth || !current || current === "__empty__") return;
        const controller = new AbortController();
        // Selected model always jumps ahead of any in-progress bulk check.
        void ensureModelHealth(config, current, healthCapability, { priority: true, signal: controller.signal });
        return () => controller.abort();
    }, [autoHealth, config, current, healthCapability]);

    const selectOptions = useMemo<DefaultOptionType[]>(() => {
        const modelOptions: DefaultOptionType[] = models.map((model) => {
            // 「今日额度用完」的模型：下拉里直接标出来并禁选 —— 选它只会白跑一轮，
            // 到期（北京时间次日 0 点）自动恢复，也可以点旁边的「恢复使用」手动解。
            const lock = getQuotaLock(config, model);
            return {
                value: model,
                disabled: Boolean(lock),
                label: <ModelLabel config={config} model={model} capability={healthCapability} lock={lock} color={colorsByModel.get(model)} />,
                title: modelOptionLabel(config, model),
            };
        });
        // 额外选项排在最后：它们是「换引擎」这种结构性的选择，别和模型列表混在一起。
        const extraEntries: DefaultOptionType[] = extraList.map((item) => ({
            value: item.value,
            label: (
                <span className="flex w-full min-w-0 items-center gap-2">
                    <span className="inline-block size-2 shrink-0 rounded-full bg-violet-500" />
                    <span className="min-w-0 flex-1 truncate">{item.label}</span>
                </span>
            ),
            title: item.title || item.value,
        }));
        if (modelOptions.length || extraEntries.length) return [...modelOptions, ...extraEntries];
        return [
            {
                value: "__empty__",
                label: emptyModelLabel(config, capability),
                title: emptyModelLabel(config, capability),
                disabled: true,
            },
        ];
    }, [bump, capability, colorsByModel, config, extraList, healthCapability, models]);
    const pickerPlaceholder = placeholder || t("settingsPanels.model.select");
    const currentHealth = current && current !== "__empty__" && !currentExtra ? getModelHealth(modelHealthKey(config, current, healthCapability)) : { status: "idle" as const };
    const currentLock = current && current !== "__empty__" && !currentExtra ? getQuotaLock(config, current) : null;
    const canCheck = Boolean(current && current !== "__empty__" && !currentExtra);
    const checking = currentHealth.status === "checking";
    const anyChecking = bulkChecking || models.some((model) => getModelHealth(modelHealthKey(config, model, healthCapability)).status === "checking");

    const checkCurrent = () => {
        if (!canCheck || !current) return;
        void ensureModelHealth(config, current, healthCapability, { force: true, priority: true });
    };

    const checkAll = () => {
        if (!models.length || bulkChecking) return;
        setBulkChecking(true);
        void ensureModelsHealth(config, models, healthCapability, { force: true })
            .catch(() => undefined)
            .finally(() => setBulkChecking(false));
        // Re-assert selected model at the front of the queue after bulk enqueue.
        if (current && current !== "__empty__") {
            void ensureModelHealth(config, current, healthCapability, { priority: true });
        }
    };

    useEffect(() => {
        const closeOtherPicker = (event: Event) => {
            if ((event as CustomEvent<string>).detail !== pickerId) setOpen(false);
        };
        window.addEventListener("model-picker-open", closeOtherPicker);
        return () => window.removeEventListener("model-picker-open", closeOtherPicker);
    }, [pickerId]);

    return (
        <div className={cn("flex min-w-0 max-w-full items-center gap-1", fullWidth && "w-full")} onMouseDown={(event) => event.stopPropagation()} onPointerDown={(event) => event.stopPropagation()}>
            <div className={cn("min-w-0 overflow-hidden", fullWidth ? "w-full flex-1" : "w-auto", className)}>
                <Select
                    open={open}
                    value={current}
                    placeholder={pickerPlaceholder}
                    className={cn("canvas-composer-model-picker h-8 w-full min-w-0 max-w-full [&_.ant-select-selector]:!rounded-full [&_.ant-select-selector]:!px-3")}
                    popupMatchSelectWidth={MODEL_PICKER_POPUP_MIN_WIDTH}
                    options={selectOptions}
                    optionLabelProp="title"
                    getPopupContainer={() => document.body}
                    classNames={{ popup: { root: "canvas-model-picker-dropdown" } }}
                    styles={{ popup: { root: { minWidth: MODEL_PICKER_POPUP_MIN_WIDTH } } }}
                    popupRender={(menu) => (
                        <div
                            data-canvas-no-zoom
                            data-canvas-shortcuts-ignore
                            className="w-full"
                            onMouseDown={(event) => event.stopPropagation()}
                            onPointerDown={(event) => event.stopPropagation()}
                            onClick={(event) => event.stopPropagation()}
                        >
                            {menu}
                        </div>
                    )}
                    onOpenChange={(nextOpen) => {
                        if (nextOpen && !models.length && config.channelMode === "local") onMissingConfig?.();
                        if (nextOpen) window.dispatchEvent(new CustomEvent("model-picker-open", { detail: pickerId }));
                        setOpen(nextOpen);
                    }}
                    onSelect={(model) => {
                        if (model && model !== "__empty__") onChange(String(model));
                    }}
                    onChange={(model) => {
                        if (model && model !== "__empty__") onChange(String(model));
                    }}
                    labelRender={(props) => {
                        const model = String(props.value || current || "");
                        const extra = extraList.find((item) => item.value === model);
                        if (extra) {
                            // 额外选项（换引擎）：没有健康点、没有模型图标 —— 它不是一条 API 线路。
                            return (
                                <span className="flex min-w-0 items-center gap-2">
                                    <span className="inline-block size-2 shrink-0 rounded-full bg-violet-500" />
                                    <span className="canvas-model-picker-text min-w-0 flex-1 truncate text-left">{extra.label}</span>
                                </span>
                            );
                        }
                        const titleText = model && model !== "__empty__" ? modelOptionLabel(config, model) : "";
                        const fallback = typeof props.label === "string" || typeof props.label === "number" ? String(props.label) : pickerPlaceholder;
                        const text: ReactNode = titleText || fallback;
                        return (
                            <span className="flex min-w-0 items-center gap-2">
                                <HealthDot
                                    status={model && model !== "__empty__" ? currentHealth.status : "idle"}
                                    message={currentHealth.status === "fail" ? currentHealth.message : undefined}
                                    idleHint={autoHealth ? t("settingsPanels.model.healthIdleAuto") : t("settingsPanels.model.healthIdleManual")}
                                />
                                <ModelIcon model={model} />
                                <span className="canvas-model-picker-text min-w-0 flex-1 truncate text-left" style={{ color: colorsByModel.get(model) || undefined }}>{text}</span>
                                {currentLock ? <QuotaLockChip lock={currentLock} /> : null}
                            </span>
                        );
                    }}
                />
            </div>
            {currentLock ? (
                <Tooltip title={t("modelQuota.unlockTitle")}>
                    <button
                        type="button"
                        aria-label={t("modelQuota.unlock")}
                        onClick={(event) => {
                            event.stopPropagation();
                            if (current) clearQuotaLock(config, current);
                        }}
                        className="inline-flex size-8 shrink-0 items-center justify-center rounded-full border border-amber-200 bg-amber-50 text-amber-600 transition hover:bg-amber-100 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-400 dark:hover:bg-amber-900/40"
                    >
                        <LockOpen className="size-3.5" />
                    </button>
                </Tooltip>
            ) : null}
            {autoHealth ? (
                <Tooltip title={t("settingsPanels.model.healthCheckAll")}>
                    <button
                        type="button"
                        aria-label={t("settingsPanels.model.healthCheckAll")}
                        disabled={!models.length || bulkChecking}
                        onClick={(event) => {
                            event.stopPropagation();
                            checkAll();
                        }}
                        className={cn(
                            "inline-flex size-8 shrink-0 items-center justify-center rounded-full border border-stone-200 bg-white text-stone-600 transition hover:bg-stone-50 disabled:cursor-not-allowed disabled:opacity-40 dark:border-stone-700 dark:bg-stone-900 dark:text-stone-300 dark:hover:bg-stone-800",
                            anyChecking && "text-amber-500",
                        )}
                    >
                        <ListChecks className={cn("size-3.5", anyChecking && "animate-pulse")} />
                    </button>
                </Tooltip>
            ) : null}
            <Tooltip title={autoHealth ? t("settingsPanels.model.healthRecheck") : t("settingsPanels.model.healthCheck")}>
                <button
                    type="button"
                    aria-label={autoHealth ? t("settingsPanels.model.healthRecheck") : t("settingsPanels.model.healthCheck")}
                    disabled={!canCheck || checking}
                    onClick={(event) => {
                        event.stopPropagation();
                        checkCurrent();
                    }}
                    className={cn(
                        "inline-flex size-8 shrink-0 items-center justify-center rounded-full border border-stone-200 bg-white text-stone-600 transition hover:bg-stone-50 disabled:cursor-not-allowed disabled:opacity-40 dark:border-stone-700 dark:bg-stone-900 dark:text-stone-300 dark:hover:bg-stone-800",
                        checking && "text-amber-500",
                    )}
                >
                    <RefreshCw className={cn("size-3.5", checking && "animate-spin")} />
                </button>
            </Tooltip>
        </div>
    );
}

function emptyModelLabel(config: AiConfig, capability?: ModelCapability) {
    const label = capability ? i18n.t(`settingsPanels.model.capabilities.${capability}`) : "";
    if (capability && config.models.length) return i18n.t("settingsPanels.model.assign", { capability: label });
    return config.models.length ? i18n.t("settingsPanels.model.noMatch", { capability: label }) : i18n.t("settingsPanels.model.addFirst");
}

function ModelLabel({ config, model, capability, lock, color }: { config: AiConfig; model: string; capability: ModelCapability; lock?: ModelQuotaLock | null; color?: string }) {
    const health = getModelHealth(modelHealthKey(config, model, capability));
    return (
        <span className="flex w-full min-w-0 items-center gap-2">
            <HealthDot status={health.status} message={health.message} />
            <ModelIcon model={model} />
            <span className="min-w-0 flex-1 whitespace-nowrap" title={modelOptionName(model)} style={{ color: color || undefined }}>{modelOptionLabel(config, model)}</span>
            {lock ? <QuotaLockChip lock={lock} /> : null}
        </span>
    );
}

/** 「额度用完」小标：点上去能看到具体几点自动恢复，以及上游的原话。 */
function QuotaLockChip({ lock }: { lock: ModelQuotaLock }) {
    const time = new Date(lock.until).toLocaleString();
    return (
        <Tooltip title={`${i18n.t("modelQuota.badgeTitle", { time })}${lock.reason ? `\n${lock.reason}` : ""}`}>
            <span className="shrink-0 whitespace-nowrap rounded-full bg-amber-100 px-1.5 py-0.5 text-[10px] font-medium leading-none text-amber-700 dark:bg-amber-950/60 dark:text-amber-300">
                {i18n.t("modelQuota.badge")}
            </span>
        </Tooltip>
    );
}

export function HealthDot({ status, message, idleHint }: { status: ModelHealthStatus; message?: string; idleHint?: string }) {
    const { t } = useTranslation();
    const title =
        status === "ok"
            ? t("settingsPanels.model.healthOk")
            : status === "fail"
              ? message || t("settingsPanels.model.healthFail")
              : status === "checking"
                ? t("settingsPanels.model.healthChecking")
                : idleHint || t("settingsPanels.model.healthIdle");
    return (
        <Tooltip title={title}>
            <span
                aria-label={title}
                className={cn(
                    "inline-block size-2 shrink-0 rounded-full",
                    status === "ok" && "bg-emerald-500",
                    status === "fail" && "bg-rose-500",
                    status === "checking" && "animate-pulse bg-amber-400",
                    status === "idle" && "bg-stone-300 dark:bg-stone-600",
                )}
            />
        </Tooltip>
    );
}

function ModelIcon({ model }: { model: string }) {
    const icon = resolveModelIcon(modelOptionName(model));
    return icon ? <img src={icon} alt="" className="size-4 shrink-0 dark:invert" /> : <Cpu className="size-4 shrink-0 opacity-70" />;
}

function resolveModelIcon(model: string) {
    const name = model.toLowerCase();
    if (name.includes("claude") || name.includes("anthropic")) return "/icons/claude.svg";
    if (name.includes("gemini") || name.includes("google")) return "/icons/gemini.svg";
    if (name.includes("gpt") || name.includes("openai")) return "/icons/openai.svg";
    if (name.includes("grok")) return "/icons/grok.svg";
    if (name.includes("deepseek")) return "/icons/deepseek.svg";
    if (name.includes("glm")) return "/icons/glm.svg";
    return "";
}
