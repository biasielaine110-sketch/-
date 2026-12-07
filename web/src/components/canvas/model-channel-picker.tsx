/**
 * 「先选模型，再选线路（渠道）」两级模型选择器（2026-12-07）。
 *
 * 旧的 `ModelPicker` 是把 `channels[].models[]` 摊平成一维 `channelId::modelName`：
 * 同一个 `wan-3.0-月牙` 挂在 3 个渠道上就是 3 行，用户分不清「这是同一个模型的不同线路」。
 *
 * 这里换成左栏「模型族」+ 右栏「线路」：
 * - 写回值仍然是 `channelId::modelName`（`encodeChannelModel` 口径），老节点零迁移；
 * - 价格 / 健康点 / 额度锁都在右栏逐条显示，是「同一模型哪家便宜、哪家还活着」的唯一视图；
 * - 表单一栏没有渠道名，右栏才有 —— 用户搜「阿里云」仍能命中（`matchModelFamily` 也打渠道名）。
 *
 * 🔴 必须走 `createPortal` + `getBoundingClientRect`（不能包 antd Popover）：
 * 画布容器带 `transform: scale()`，任何在容器内 absolute 定位的浮层都会被缩放/裁切。
 * 与 `canvas-style-picker` / `canvas-image-settings-popover` 同一套做法。
 */
import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { Button, Input, Tooltip } from "antd";
import { Check, ListChecks, Search } from "lucide-react";
import { useTranslation } from "react-i18next";

import { HealthDot } from "@/components/model-picker";
import { canvasThemes } from "@/lib/canvas-theme";
import { cheapestRoute, formatModelPrice, groupModelFamilies, locateModelFamily, matchModelFamily, type ModelFamily, type ModelFamilyRoute } from "@/lib/canvas/model-family";
import { getQuotaLock, subscribeQuotaLocks } from "@/lib/model-quota-lockout";
import { cn } from "@/lib/utils";
import { ensureModelHealth, ensureModelsHealth, getModelHealth, modelHealthKey, subscribeModelHealth } from "@/services/api/model-health";
import type { AiConfig, ModelCapability } from "@/stores/use-config-store";
import { useThemeStore } from "@/stores/use-theme-store";

export type ModelChannelPickerPlacement = "topLeft" | "top" | "topRight" | "bottomLeft" | "bottom" | "bottomRight";

type ModelChannelPickerProps = {
    config: AiConfig;
    value?: string;
    onChange: (value: string) => void;
    capability: ModelCapability;
    className?: string;
    placeholder?: string;
    onMissingConfig?: () => void;
    placement?: ModelChannelPickerPlacement;
};

const PANEL_WIDTH = 468;

export function ModelChannelPicker({ config, value, onChange, capability, className, placeholder, onMissingConfig, placement = "topLeft" }: ModelChannelPickerProps) {
    const { t } = useTranslation();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const buttonRef = useRef<HTMLSpanElement>(null);
    const panelRef = useRef<HTMLDivElement>(null);
    const [open, setOpen] = useState(false);
    const [buttonRect, setButtonRect] = useState<DOMRect | null>(null);
    const [query, setQuery] = useState("");
    const [activeKey, setActiveKey] = useState("");
    const [, bump] = useState(0);

    const families = useMemo(() => groupModelFamilies(config.channels, capability), [capability, config.channels]);
    const located = useMemo(() => locateModelFamily(families, value || ""), [families, value]);

    // 健康点 / 额度锁都是外部状态，订阅一次就够（选择器里每条线路都要跟着变色）。
    useEffect(() => subscribeModelHealth(() => bump((tick) => tick + 1)), []);
    useEffect(() => subscribeQuotaLocks(() => bump((tick) => tick + 1)), []);

    // 当前选中的线路一定先探一次（与旧 ModelPicker 同口径），否则下拉里全是灰点。
    useEffect(() => {
        if (!value) return;
        if (capability !== "image" && capability !== "video") return;
        const controller = new AbortController();
        void ensureModelHealth(config, value, capability, { priority: true, signal: controller.signal });
        return () => controller.abort();
    }, [capability, config, value]);

    const updateOpen = (nextOpen: boolean) => {
        if (nextOpen) {
            setQuery("");
            // 每次打开都回到「当前值所在族」：上次浏览到别的族就关掉，再开还停在那儿会让人以为选错了。
            setActiveKey(located?.family.key || families[0]?.key || "");
            if (!families.length && config.channelMode === "local") onMissingConfig?.();
        }
        setOpen(nextOpen);
    };

    useEffect(() => {
        if (!open) return;
        const syncPosition = () => setButtonRect(buttonRef.current?.getBoundingClientRect() || null);
        const closeOnOutsidePointer = (event: PointerEvent) => {
            const target = event.target;
            if (!(target instanceof Node)) return;
            if (buttonRef.current?.contains(target) || panelRef.current?.contains(target)) return;
            setOpen(false);
        };
        const closeOnEscape = (event: KeyboardEvent) => {
            if (event.key === "Escape") setOpen(false);
        };

        syncPosition();
        window.addEventListener("resize", syncPosition);
        window.addEventListener("scroll", syncPosition, true);
        window.addEventListener("pointerdown", closeOnOutsidePointer, true);
        window.addEventListener("keydown", closeOnEscape);
        return () => {
            window.removeEventListener("resize", syncPosition);
            window.removeEventListener("scroll", syncPosition, true);
            window.removeEventListener("pointerdown", closeOnOutsidePointer, true);
            window.removeEventListener("keydown", closeOnEscape);
        };
    }, [open]);

    const currentPrice = formatModelPrice(located?.route.price);
    const routeCount = located?.family.routes.length || 0;
    const triggerText = located ? located.family.label : placeholder || t("settingsPanels.model.select");
    // 多渠道时把当前渠道名带在按钮上：用户一眼能看出「我这条跑在哪家」。
    const triggerChannel = located && routeCount > 1 ? located.route.channelName : "";

    const choose = (route: ModelFamilyRoute) => {
        onChange(route.value);
        setOpen(false);
    };

    const panel =
        open && buttonRect ? (
            <ModelChannelPickerPortal
                panelRef={panelRef}
                buttonRect={buttonRect}
                placement={placement}
                theme={theme}
                capability={capability}
                config={config}
                families={families}
                currentValue={value || ""}
                activeKey={selectedActiveKey(families, activeKey, located?.family.key)}
                query={query}
                onQueryChange={setQuery}
                onActivate={setActiveKey}
                onChoose={choose}
            />
        ) : null;

    return (
        <>
            <span ref={buttonRef} className={cn("inline-flex min-w-0 shrink-0", className)}>
                <Button
                    size="small"
                    type="text"
                    className="!h-8 min-w-0 max-w-full !justify-start !rounded-full !px-2.5"
                    style={{ background: theme.node.fill, color: theme.node.text }}
                    title={`${t("canvas.modelPicker.triggerHint")}${triggerChannel ? `：${triggerChannel}` : ""}`}
                    onMouseDown={(event) => event.stopPropagation()}
                    onPointerDown={(event) => event.stopPropagation()}
                    onClick={() => updateOpen(!open)}
                >
                    <span className="flex min-w-0 items-center gap-1.5">
                        <HealthDot status={located ? getModelHealth(modelHealthKey(config, located.route.value, capability)).status : "idle"} />
                        <span className="truncate">{triggerText}</span>
                        {triggerChannel ? <span className="max-w-[5.5rem] truncate text-[10px] opacity-55">· {triggerChannel}</span> : null}
                        {currentPrice ? <span className="shrink-0 text-[10px] opacity-65">{currentPrice}</span> : null}
                    </span>
                </Button>
            </span>
            {panel}
        </>
    );
}

/** 右栏激活的族：用户点过的优先，其次当前值所在族，最后第一族。 */
function selectedActiveKey(families: ModelFamily[], activeKey: string, locatedKey?: string) {
    if (activeKey && families.some((family) => family.key === activeKey)) return activeKey;
    if (locatedKey && families.some((family) => family.key === locatedKey)) return locatedKey;
    return families[0]?.key || "";
}

function ModelChannelPickerPortal({
    panelRef,
    buttonRect,
    placement,
    theme,
    capability,
    config,
    families,
    currentValue,
    activeKey,
    query,
    onQueryChange,
    onActivate,
    onChoose,
}: {
    panelRef: RefObject<HTMLDivElement | null>;
    buttonRect: DOMRect;
    placement: ModelChannelPickerPlacement;
    theme: (typeof canvasThemes)[keyof typeof canvasThemes];
    capability: ModelCapability;
    config: AiConfig;
    families: ModelFamily[];
    currentValue: string;
    activeKey: string;
    query: string;
    onQueryChange: (value: string) => void;
    onActivate: (key: string) => void;
    onChoose: (route: ModelFamilyRoute) => void;
}) {
    const { t } = useTranslation();
    const visible = families.filter((family) => matchModelFamily(family, query));
    const active = visible.find((family) => family.key === activeKey) || visible[0] || null;
    const [checking, setChecking] = useState(false);

    // 面板高度按上下剩余空间算，但不低于 260（和图片设置面板同一口径）。
    const width = Math.min(PANEL_WIDTH, Math.max(320, window.innerWidth - 24));
    const gap = 8;
    const margin = 12;
    const alignRight = placement.endsWith("Right");
    const alignCenter = placement === "top" || placement === "bottom";
    const left = alignCenter ? buttonRect.left + buttonRect.width / 2 - width / 2 : alignRight ? buttonRect.right - width : buttonRect.left;
    const topPlacement = placement.startsWith("top");
    const style = {
        position: "fixed",
        zIndex: 1200,
        width,
        left: Math.max(margin, Math.min(window.innerWidth - width - margin, left)),
        ...(topPlacement ? { bottom: window.innerHeight - buttonRect.top + gap, maxHeight: Math.max(300, buttonRect.top - margin * 2) } : { top: buttonRect.bottom + gap, maxHeight: Math.max(300, window.innerHeight - buttonRect.bottom - margin * 2) }),
        background: theme.toolbar.panel,
        borderRadius: 18,
        boxShadow: "0 18px 54px rgba(28, 25, 23, 0.18)",
        padding: 10,
        color: theme.node.text,
        display: "flex",
        flexDirection: "column",
        gap: 8,
    } as const;

    const checkAll = () => {
        if (!families.length || checking) return;
        setChecking(true);
        const values = families.flatMap((family) => family.routes.map((route) => route.value));
        void ensureModelsHealth(config, values, capability, { force: true })
            .catch(() => undefined)
            .finally(() => setChecking(false));
    };

    return createPortal(
        <div
            ref={panelRef}
            className="canvas-model-channel-picker"
            style={style}
            data-canvas-no-zoom
            data-canvas-shortcuts-ignore
            onPointerDown={(event) => event.stopPropagation()}
            onMouseDown={(event) => event.stopPropagation()}
            onClick={(event) => event.stopPropagation()}
        >
            <div className="flex items-center gap-1.5">
                <Input
                    size="small"
                    allowClear
                    value={query}
                    onChange={(event) => onQueryChange(event.target.value)}
                    placeholder={t("canvas.modelPicker.searchPlaceholder")}
                    prefix={<Search className="size-3.5 opacity-50" />}
                />
                <Tooltip title={t("canvas.modelPicker.checkAll")}>
                    <Button size="small" type="text" className="!size-7 shrink-0 !rounded-full !p-0" onClick={checkAll} aria-label={t("canvas.modelPicker.checkAll")}>
                        <ListChecks className={cn("size-3.5", checking && "animate-pulse text-amber-500")} />
                    </Button>
                </Tooltip>
            </div>

            {visible.length ? (
                <div className="flex min-h-0 flex-1 gap-2">
                    {/* 左栏：模型族 */}
                    <div className="thin-scrollbar w-[46%] shrink-0 overflow-y-auto pr-1">
                        {visible.map((family) => {
                            const isActive = family.key === active?.key;
                            const current = family.routes.some((route) => route.value === currentValue);
                            const cheapest = cheapestRoute(family);
                            return (
                                <button
                                    key={family.key}
                                    type="button"
                                    onClick={() => {
                                        // 单线路族直接选中，省一次点击（绝大多数模型只有一条渠道）。
                                        if (family.routes.length === 1) onChoose(family.routes[0]);
                                        else onActivate(family.key);
                                    }}
                                    className={cn(
                                        "mb-0.5 flex w-full min-w-0 items-center gap-1.5 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-stone-500/10",
                                        isActive && "bg-sky-500/10 hover:bg-sky-500/10",
                                    )}
                                >
                                    <span className="min-w-0 flex-1">
                                        <span className="block truncate text-[13px] leading-5">{family.label}</span>
                                        <span className="block truncate text-[10px] leading-4 opacity-55">
                                            {t("canvas.modelPicker.routeCount", { count: family.routes.length })}
                                            {cheapest?.price ? ` · ${formatModelPrice(cheapest.price)}` : ""}
                                        </span>
                                    </span>
                                    {current ? <Check className="size-3.5 shrink-0 text-sky-500" /> : null}
                                </button>
                            );
                        })}
                    </div>
                    {/* 右栏：该族的线路 */}
                    <div className="thin-scrollbar min-w-0 flex-1 overflow-y-auto border-l border-stone-500/20 pl-2">
                        {active ? (
                            <>
                                <div className="mb-1 truncate px-1 text-[10px] opacity-50">{active.label}</div>
                                {active.routes.map((route) => {
                                    const health = getModelHealth(modelHealthKey(config, route.value, capability));
                                    const lock = getQuotaLock(config, route.value);
                                    const selected = route.value === currentValue;
                                    const price = formatModelPrice(route.price);
                                    return (
                                        <button
                                            key={route.value}
                                            type="button"
                                            disabled={Boolean(lock)}
                                            onClick={() => onChoose(route)}
                                            className={cn(
                                                "mb-0.5 flex w-full min-w-0 items-center gap-1.5 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-stone-500/10",
                                                selected && "bg-sky-500/10 hover:bg-sky-500/10",
                                                lock && "cursor-not-allowed opacity-45",
                                            )}
                                            title={`${route.channelName} · ${route.modelName}`}
                                        >
                                            <HealthDot status={health.status} message={health.message} />
                                            <span className="min-w-0 flex-1">
                                                <span className="block truncate text-[13px] leading-5">{route.channelName}</span>
                                                <span className="block truncate text-[10px] leading-4 opacity-55">{route.label}</span>
                                            </span>
                                            <span className="shrink-0 text-right">
                                                {price ? <span className="block whitespace-nowrap text-[11px] leading-4">{price}</span> : null}
                                                {lock ? <span className="block whitespace-nowrap text-[10px] leading-4 text-amber-600">{t("canvas.modelPicker.locked")}</span> : null}
                                            </span>
                                            {selected ? <Check className="size-3.5 shrink-0 text-sky-500" /> : null}
                                        </button>
                                    );
                                })}
                            </>
                        ) : null}
                    </div>
                </div>
            ) : (
                <div className="px-2 py-6 text-center text-[12px] opacity-60">{families.length ? t("canvas.modelPicker.noMatch") : t("canvas.modelPicker.noModels")}</div>
            )}

            <div className="truncate px-1 text-[10px] opacity-45">{t("canvas.modelPicker.footerHint")}</div>
        </div>,
        document.body,
    );
}
