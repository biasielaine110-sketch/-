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
 * 🔴 左栏点击**只切换、不确认**（2026-12-07 用户反馈「点左侧模型分类就直接确认了，我没法选右侧
 * 具体渠道」）：哪怕这一族只有一条线路，也必须由用户在右栏点一次才写回值。
 * 顺序由用户拖拽决定（`MODEL_FAMILY_ORDER_KEY`，按 capability 分开存）。
 *
 * 🔴 必须走 `createPortal` + `getBoundingClientRect`（不能包 antd Popover）：
 * 画布容器带 `transform: scale()`，任何在容器内 absolute 定位的浮层都会被缩放/裁切。
 * 与 `canvas-style-picker` / `canvas-image-settings-popover` 同一套做法。
 */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type RefObject } from "react";
import { createPortal } from "react-dom";
import { Button, Input, Tooltip, message } from "antd";
import { saveAdminModelColor } from "@/lib/billing-client";
import { useAccountStore } from "@/stores/use-account-store";
import { Check, ChevronRight, GripVertical, ListChecks, Palette, Search } from "lucide-react";
import { useTranslation } from "react-i18next";

import { HealthDot } from "@/components/model-picker";
import { canvasThemes } from "@/lib/canvas-theme";
import {
    MODEL_FAMILY_COLOR_PALETTE,
    MODEL_ROUTE_SORT_MODES,
    applyFamilyOrder,
    cheapestRoute,
    formatModelPrice,
    groupModelFamilies,
    isFamilyColorValue,
    locateModelFamily,
    matchModelFamily,
    mergeFamilyOrder,
    modelRouteColorKey,
    readFamilyColor,
    readFamilyOrder,
    readRouteColor,
    readRouteSortMode,
    resolveModelColor,
    reorderFamilyKeys,
    sortModelRoutes,
    writeFamilyOrder,
    writeRouteSortMode,
    type ModelFamily,
    type ModelFamilyColors,
    type ModelFamilyRoute,
    type ModelRouteColors,
    type ModelRouteSortMode,
} from "@/lib/canvas/model-family";
import { formatVideoModelInfoDetail, formatVideoModelInfoLine, resolveVideoModelInfo } from "@/lib/canvas/video-model-info";
import { catalogPriceFromEntry, findBillingPriceEntry, imageChargeResolution, priceForResolution, videoChargeResolution } from "@/lib/billing-price";
import { getBillingCatalogPrices, getBillingModelColors, setBillingModelColors, shouldForceBillingProxy, subscribeBillingCatalogPrices, subscribeBillingModelColors } from "@/lib/billing-runtime";
import { getQuotaLock, subscribeQuotaLocks } from "@/lib/model-quota-lockout";
import { cn } from "@/lib/utils";
import { ensureModelHealth, ensureModelsHealth, getModelHealth, modelHealthKey, subscribeModelHealth } from "@/services/api/model-health";
import { maskChannelName, useConfigStore, type AiConfig, type ChannelModel, type ModelCapability } from "@/stores/use-config-store";
import { useThemeStore } from "@/stores/use-theme-store";

export type ModelChannelPickerPlacement = "topLeft" | "top" | "topRight" | "bottomLeft" | "bottom" | "bottomRight";

// 所有选择器共享队列，确保连续设置、清除按点击顺序保存。
let colorSaveQueue = Promise.resolve();
function syncModelColorToServer(change: Parameters<typeof saveAdminModelColor>[0], onError: () => void) {
    const account = useAccountStore.getState().user;
    if (account?.role !== "admin") return;
    const isActive = () => {
        const user = useAccountStore.getState().user;
        return user?.role === "admin" && user.id === account.id;
    };
    colorSaveQueue = colorSaveQueue.then(async () => {
        if (!isActive()) return;
        try {
            const { modelColors } = await saveAdminModelColor(change);
            if (isActive()) setBillingModelColors(modelColors);
        } catch {
            if (isActive()) onError();
        }
    });
}

type ModelChannelPickerProps = {
    config: AiConfig;
    value?: string;
    onChange: (value: string) => void;
    capability: ModelCapability;
    className?: string;
    /** 触发钮额外 class（如脚本生成器标题栏的圆角 pill）。 */
    buttonClassName?: string;
    /** 触发钮底色 / 描边（脚本生成器用来给对话 / 视频模型上区分色）。 */
    buttonStyle?: CSSProperties;
    placeholder?: string;
    onMissingConfig?: () => void;
    placement?: ModelChannelPickerPlacement;
    /**
     * 不属于任何渠道的「特殊引擎」选项（脚本生成器的 `MochiAni 生视频节点` 就是这种）。
     *
     * 🔴 2026-12-07 用户要求脚本生成器 / 视频工具也用这套两级选择器，
     *    但这些选项不是 `channelId::model`，没法走「族 → 线路」；
     *    统一放在左栏顶部的「特殊入口」区，点一下直接写回值。
     */
    extraOptions?: Array<{ value: string; label: string; title?: string }>;
    /**
     * 对话窗口整体是 20px 字号；紧凑档给生图 / 生视频节点用，舒适档给对话窗口用，
     * 避免 13px / 10px 的选择器贴在 20px 界面里显得过小。
     */
    size?: ModelChannelPickerSize;
    /** 只读展示（普通账户跟随管理员默认模型时用）。 */
    disabled?: boolean;
    /** 未手动标色时，对话窗口表面模型名用的默认强调色。 */
    fallbackColor?: string;
    /**
     * 当前计费分辨率。传入后按这一档显示单价；不传时生图 / 生视频会从 config 读取。
     * 传空串表示还没选定分辨率，继续显示区间价。
     */
    resolution?: string;
};

type ModelChannelPickerSize = "compact" | "comfortable";

const PICKER_UI = {
    compact: {
        panelWidth: 880,
        triggerButton: "h-8 min-h-8 !py-0",
        triggerText: "",
        triggerMeta: "text-[10px]",
        searchSize: "small" as const,
        extra: "px-2.5 py-1 text-[12px] leading-5",
        name: "text-[13px] leading-5",
        meta: "text-[10px] leading-4",
        price: "text-[11px] leading-4",
        hint: "text-[10px] leading-4",
        section: "text-[11px] leading-5",
        empty: "text-[12px]",
        icon: "size-3.5",
        check: "size-3.5",
        palette: "size-5",
        rowPad: "px-1.5 py-1.5",
        routePad: "px-2 py-1.5",
        leftCol: "w-[34%]",
        metaWrap: "truncate",
    },
    comfortable: {
        panelWidth: 1080,
        triggerButton: "!h-11 !min-h-11 !py-0 !text-[20px] !font-medium",
        triggerText: "text-[20px] font-medium leading-none",
        triggerMeta: "text-[16px]",
        searchSize: "middle" as const,
        extra: "px-3 py-1.5 text-[16px] leading-6",
        name: "text-[16px] leading-6",
        meta: "text-[13px] leading-5",
        price: "text-[14px] leading-5",
        hint: "text-[13px] leading-5",
        section: "text-[15px] leading-6",
        empty: "text-[16px]",
        icon: "size-4",
        check: "size-4",
        palette: "size-6",
        rowPad: "px-2 py-2",
        routePad: "px-2.5 py-2",
        leftCol: "w-[38%]",
        metaWrap: "whitespace-normal break-words",
    },
} as const;

/**
 * 面板总宽（2026-12-07 用户：「模型选择的时候显示不全，稍微宽一些」；
 * 2026-12-30 再加宽并让模型名换行，彻底消除长名字截断）。
 *
 * 演进：468 → 600 → 640/800 → 880/1080；左栏 46% → 40% → 34%/38%。
 * 🔴 长模型名（如 `happywan-prime-chao720-2.5` / `minimax-h3-comfyi-turbo`）在右栏
 *    扣掉健康点 + 价格 + 色板 + 勾选后必须能完整显示：加宽面板 + 收窄左栏 +
 *    模型名改用 `whitespace-normal break-words [overflow-wrap:anywhere]` 换行不截断。
 *    小屏仍受下面 `Math.min(panelWidth, window.innerWidth - 24)` 保护，不会撑出视口。
 */

/** 登录后的积分价优先：管理员本地渠道可能还留着渠道标价，对话选择器也要按后台配置显示。 */
function pickerChargeResolution(capability: ModelCapability, config: AiConfig, resolution?: string) {
    if (resolution !== undefined) {
        const raw = String(resolution || "").trim();
        if (!raw) return "";
        return capability === "image" ? imageChargeResolution({ quality: raw, size: raw }) : videoChargeResolution(raw);
    }
    if (capability === "video") return videoChargeResolution(config.vquality);
    if (capability === "image") return imageChargeResolution(config);
    return "";
}

function applyResolutionFamilyPrices(families: ModelFamily[], resolution: string) {
    if (!resolution) return families;
    return families.map((family) => ({
        ...family,
        routes: family.routes.map((route) => ({ ...route, price: priceForResolution(route.price, resolution) })),
    }));
}

function overlayCatalogFamilyPrices(families: ModelFamily[]) {
    const prices = getBillingCatalogPrices();
    if (!prices || !Object.keys(prices).length) return families;
    return families.map((family) => ({
        ...family,
        routes: family.routes.map((route) => {
            // 按渠道取价：同名模型在不同渠道单价不同（用户 2026-12-20 第 01 条）。
            const catalogPrice = catalogPriceFromEntry(findBillingPriceEntry(prices, route.channelId, route.modelName));
            return catalogPrice ? { ...route, price: catalogPrice } : route;
        }),
    }));
}

function lookupChannelModel(config: AiConfig, route: Pick<ModelFamilyRoute, "channelId" | "modelName">): ChannelModel | undefined {
    const channel = (config.channels || []).find((item) => item.id === route.channelId);
    return channel?.models.find((model) => model.name === route.modelName);
}

function routeVideoInfoLine(config: AiConfig, capability: ModelCapability, route: ModelFamilyRoute) {
    if (capability !== "video") return { line: "", detail: "" };
    const model = lookupChannelModel(config, route);
    const channel = (config.channels || []).find((item) => item.id === route.channelId);
    const info = resolveVideoModelInfo(model || { name: route.modelName, capability: "video" }, model?.baseUrl || channel?.baseUrl || "");
    if (!info.hasDisplay) return { line: "", detail: "" };
    return { line: formatVideoModelInfoLine(info), detail: formatVideoModelInfoDetail(info) };
}

function familyVideoInfoLine(config: AiConfig, capability: ModelCapability, family: ModelFamily) {
    if (capability !== "video") return "";
    for (const route of family.routes) {
        const { line } = routeVideoInfoLine(config, capability, route);
        if (line) return line;
    }
    return "";
}

export function ModelChannelPicker({ config, value, onChange, capability, className, buttonClassName, buttonStyle, placeholder, onMissingConfig, placement = "topLeft", extraOptions, size = "compact", disabled = false, fallbackColor, resolution }: ModelChannelPickerProps) {
    const ui = PICKER_UI[size];
    const { t } = useTranslation();
    const colorTheme = useThemeStore((state) => state.theme);
    const theme = canvasThemes[colorTheme];
    /** 与反推视频节点分辨率下拉同一套深色底，模型名不再贴在节点底色上。 */
    const triggerFill = colorTheme === "dark" ? "#141414" : "#ffffff";
    const buttonRef = useRef<HTMLSpanElement>(null);
    const panelRef = useRef<HTMLDivElement>(null);
    const [open, setOpen] = useState(false);
    const [buttonRect, setButtonRect] = useState<DOMRect | null>(null);
    const [query, setQuery] = useState("");
    const [activeKey, setActiveKey] = useState("");
    const [order, setOrder] = useState<string[]>(() => readFamilyOrder(capability));
    const [pickerTick, bump] = useState(0);

    /**
     * 模型族标色（2026-12-07 用户：「能对某个模型的字体手动给颜色，好分辨哪个是标注过的」）。
     *
     * 🔴 直接订阅 store，不只依赖 `config` 入参：点完色板要**立刻**在按钮和面板里生效，
     * 不能等父级因为别的原因重渲染（那种「点了没反应、关掉再开才变色」最容易挨骂）。
     *
     * 登录后只使用云端标色，避免同一浏览器的旧本地颜色覆盖普通账户的显示。
     */
    const role = useAccountStore((state) => state.user?.role);
    const canSetColor = role !== "user";
    const localFamilyColors = useConfigStore((state) => state.config.modelFamilyColors);
    const localRouteColors = useConfigStore((state) => state.config.modelRouteColors);
    const serverColors = useSyncExternalStore(subscribeBillingModelColors, getBillingModelColors);
    const familyColors = role ? serverColors.family : localFamilyColors;
    const routeColors = role ? serverColors.route : localRouteColors;
    const setColor = useCallback((scope: "family" | "route", key: string, rawColor: string) => {
        if (!key) return;
        const activeRole = useAccountStore.getState().user?.role;
        if (activeRole === "user") return;
        const color = isFamilyColorValue(rawColor) ? rawColor.trim().toLowerCase() : "";
        if (activeRole === "admin") {
            syncModelColorToServer({ scope, key, color }, () => void message.error(t("admin.syncFailed")));
            return;
        }
        const { config: local, updateConfig } = useConfigStore.getState();
        const field = scope === "family" ? "modelFamilyColors" : "modelRouteColors";
        const next = { ...local[field] };
        if (color) next[key] = color;
        else delete next[key];
        updateConfig(field, next);
    }, [t]);

    // 拖拽顺序按能力分开存；切到另一种能力（生图 ↔ 视频）要重新读，不能串。
    useEffect(() => setOrder(readFamilyOrder(capability)), [capability]);

    const chargeResolution = pickerChargeResolution(capability, config, resolution);
    const grouped = useMemo(() => applyResolutionFamilyPrices(overlayCatalogFamilyPrices(groupModelFamilies(config.channels, capability)), chargeResolution), [capability, chargeResolution, config.channels, pickerTick]);
    const families = useMemo(() => applyFamilyOrder(grouped, order), [grouped, order]);
    const located = useMemo(() => locateModelFamily(families, value || ""), [families, value]);

    // 健康点 / 额度锁都是外部状态，订阅一次就够（选择器里每条线路都要跟着变色）。
    useEffect(() => subscribeModelHealth(() => bump((tick) => tick + 1)), []);
    useEffect(() => subscribeQuotaLocks(() => bump((tick) => tick + 1)), []);
    useEffect(() => subscribeBillingCatalogPrices(() => bump((tick) => tick + 1)), []);

    // 当前选中的线路一定先探一次（与旧 ModelPicker 同口径），否则下拉里全是灰点。
    useEffect(() => {
        if (!value) return;
        if (capability !== "image" && capability !== "video") return;
        const controller = new AbortController();
        void ensureModelHealth(config, value, capability, { priority: true, signal: controller.signal });
        return () => controller.abort();
    }, [capability, config, value]);

    /** 拖拽落点：把 fromKey 插到 toKey 的位置并落盘（同一轮内 UI 立刻按新顺序重排）。 */
    const reorder = useCallback(
        (fromKey: string, toKey: string) => {
            const currentKeys = mergeFamilyOrder(order, grouped.map((family) => family.key));
            const next = reorderFamilyKeys(currentKeys, fromKey, toKey);
            if (next === currentKeys) return;
            setOrder(next);
            writeFamilyOrder(capability, next);
        },
        [capability, grouped, order],
    );

    const updateOpen = (nextOpen: boolean) => {
        if (disabled) return;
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
    /** 特殊引擎（MochiAni 等）：不参与族 / 线路，只作为一个直接可选的入口。 */
    const extraOption = (extraOptions || []).find((option) => option.value === value);
    /**
     * 触发按钮显示**当前选中的完整模型名**（`route.modelName`），而不是族简称（2026-12-30 用户：
     * 「按钮只显示族名简称，想看到当前选中的完整模型名，如 gpt-4o / deepseek-v3 / wan3.0-720p」）。
     * 一个模型族常含多条不同版本 / 渠道的线路，只显示 `family.label` 根本看不出实际选了哪一条。
     * 特殊引擎仍用 `extraOption.label`；无定位时退回占位符。
     */
    const triggerText = extraOption?.label || (located ? located.route.modelName || located.route.label || located.family.label : placeholder || t("settingsPanels.model.select"));
    /**
     * 标过色的模型，按钮上的模型名也跟着变色 —— 不打开选择器也能一眼认出「这条是我标注过的」。
     * 🔴 走 `resolveModelColor`：**单条线路色优先于族色**，否则给某一家渠道单独标的色会被族色盖掉。
     */
    const triggerColor = extraOption ? "" : (located ? resolveModelColor(routeColors, familyColors, capability, located.route.value, located.family.key) : "") || fallbackColor || "";
    // 多渠道时把当前渠道名带在按钮上：用户一眼能看出「我这条跑在哪家」。
    const triggerChannel = extraOption ? "" : located && routeCount > 1 ? maskChannelName(located.route.channelName) : "";

    // 🔴 只有右栏点具体线路才写回值；左栏永远只切族（见文件头注释）。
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
                onReorder={reorder}
                onChoose={choose}
                onChooseExtra={(next) => {
                    onChange(next);
                    setOpen(false);
                }}
                familyColors={familyColors}
                onSetFamilyColor={canSetColor ? (key, color) => setColor("family", key, color) : undefined}
                routeColors={routeColors}
                onSetRouteColor={canSetColor ? (value, color) => setColor("route", modelRouteColorKey(capability, value), color) : undefined}
                extraOptions={extraOptions}
                size={size}
            />
        ) : null;

    return (
        <>
            <span ref={buttonRef} className={cn("inline-flex min-w-0 shrink-0", className)}>
                <Button
                    size="small"
                    type="text"
                    className={cn("canvas-model-channel-trigger", ui.triggerButton, "min-w-0 max-w-full !justify-start !rounded-full !border !px-2.5", buttonClassName)}
                    style={{ background: triggerFill, color: theme.node.text, borderColor: theme.node.stroke, ...buttonStyle }}
                    title={`${triggerText}${triggerChannel ? ` · ${triggerChannel}` : ""}${currentPrice ? ` · ${currentPrice}` : ""}（${t("canvas.modelPicker.triggerHint")}）`}
                    disabled={disabled}
                    onMouseDown={(event) => event.stopPropagation()}
                    onPointerDown={(event) => event.stopPropagation()}
                    onClick={() => updateOpen(!open)}
                >
                    <span className="flex w-full min-w-0 items-center gap-1.5">
                        <HealthDot status={located ? getModelHealth(modelHealthKey(config, located.route.value, capability)).status : "idle"} />
                        {/* 关闭态只占一行：模型名单行省略，完整名字放在 title / 下拉里看。
                            以前 `overflow-wrap:anywhere` 会在窄按钮里把 gpt-image-2 拆成三行，偏好页和音频节点尤其难看。 */}
                        <span className={cn("canvas-model-channel-trigger-name min-w-0 flex-1 truncate text-left", ui.triggerText)} style={{ color: triggerColor || undefined }}>
                            {triggerText}
                        </span>
                        {triggerChannel ? <span className={cn("max-w-[4.5rem] shrink-0 truncate opacity-55", ui.triggerMeta)}>· {triggerChannel}</span> : null}
                        {currentPrice ? <span className={cn("shrink-0 whitespace-nowrap opacity-65", ui.triggerMeta)}>{currentPrice}</span> : null}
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
    onReorder,
    onChoose,
    onChooseExtra,
    familyColors,
    onSetFamilyColor,
    routeColors,
    onSetRouteColor,
    extraOptions,
    size = "compact",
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
    onReorder: (fromKey: string, toKey: string) => void;
    onChoose: (route: ModelFamilyRoute) => void;
    onChooseExtra: (value: string) => void;
    familyColors?: ModelFamilyColors;
    onSetFamilyColor?: (key: string, color: string) => void;
    routeColors?: ModelRouteColors;
    onSetRouteColor?: (routeValue: string, color: string) => void;
    extraOptions?: Array<{ value: string; label: string; title?: string }>;
    size?: ModelChannelPickerSize;
}) {
    const { t } = useTranslation();
    const ui = PICKER_UI[size];
    const visible = families.filter((family) => matchModelFamily(family, query));
    const active = visible.find((family) => family.key === activeKey) || visible[0] || null;
    const queryText = String(query || "").trim().toLowerCase();
    const visibleExtras = (extraOptions || []).filter((option) => !queryText || option.label.toLowerCase().includes(queryText));
    const [checking, setChecking] = useState(false);
    /** 右栏线路排序：默认价格从低到高；可切降序 / 按渠道分组（用户 2026-12-09）。 */
    const [routeSortMode, setRouteSortMode] = useState<ModelRouteSortMode>(() => readRouteSortMode(capability));
    useEffect(() => {
        setRouteSortMode(readRouteSortMode(capability));
    }, [capability]);
    const sortedRoutes = useMemo(() => (active ? sortModelRoutes(active.routes, routeSortMode) : []), [active, routeSortMode]);
    /** 当前展开了色板的族（同一时间只展开一个；点空白/再点图标收起）。 */
    const [colorOpenKey, setColorOpenKey] = useState("");
    /** 当前展开了色板的单条线路（用 `route.value` 做键；与族色板互斥）。 */
    const [routeColorOpenKey, setRouteColorOpenKey] = useState("");

    // 拖拽排序：整行可点（role=button 的 div，内含色板触发钮），只有左侧手柄能起拖；
    // 真正移动超过 4px 才算拖拽，否则「手柄上点一下」会被当成点击（那样用户点手柄反而切了族）。
    const [dragKey, setDragKey] = useState<string | null>(null);
    const [overKey, setOverKey] = useState<string | null>(null);
    const pendingRef = useRef<{ key: string; x: number; y: number } | null>(null);
    const dragMovedRef = useRef(false);

    useEffect(() => {
        const handleMove = (event: PointerEvent) => {
            const pending = pendingRef.current;
            if (!pending) return;
            if (!dragMovedRef.current) {
                if (Math.hypot(event.clientX - pending.x, event.clientY - pending.y) < 4) return;
                dragMovedRef.current = true;
                setDragKey(pending.key);
            }
            const element = document.elementFromPoint(event.clientX, event.clientY);
            const row = element instanceof HTMLElement ? element.closest("[data-family-key]") : null;
            const key = row?.getAttribute("data-family-key") || "";
            setOverKey(key && key !== pending.key ? key : null);
        };
        const handleUp = () => {
            const pending = pendingRef.current;
            pendingRef.current = null;
            if (pending && dragMovedRef.current && overKey && overKey !== pending.key) onReorder(pending.key, overKey);
            setDragKey(null);
            setOverKey(null);
        };
        window.addEventListener("pointermove", handleMove);
        window.addEventListener("pointerup", handleUp);
        window.addEventListener("pointercancel", handleUp);
        return () => {
            window.removeEventListener("pointermove", handleMove);
            window.removeEventListener("pointerup", handleUp);
            window.removeEventListener("pointercancel", handleUp);
        };
    }, [onReorder, overKey]);

    // 面板高度按上下剩余空间算，但不低于 260（和图片设置面板同一口径）。
    const width = Math.min(ui.panelWidth, Math.max(320, window.innerWidth - 24));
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
            onPointerDown={(event) => {
                event.stopPropagation();
                // 每次按下都算「新一轮」：上一次拖拽若落在空白处结束，标记不会自动清，
                // 不清的话下一次正常点击会被误吞（表现为「点一下没反应」）。
                dragMovedRef.current = false;
            }}
            onMouseDown={(event) => event.stopPropagation()}
            onClick={(event) => {
                event.stopPropagation();
                // 点面板任意别处（族行 / 右栏 / 空白）都收起色板；色板内部自己 stopPropagation，不会被这条误收。
                setColorOpenKey("");
                setRouteColorOpenKey("");
            }}
        >
            <div className="flex items-center gap-1.5">
                <Input
                    size={ui.searchSize}
                    allowClear
                    value={query}
                    onChange={(event) => onQueryChange(event.target.value)}
                    placeholder={t("canvas.modelPicker.searchPlaceholder")}
                    prefix={<Search className={cn(ui.icon, "opacity-50")} />}
                    className={size === "comfortable" ? "!text-[16px]" : undefined}
                />
                <Tooltip title={t("canvas.modelPicker.checkAll")}>
                    <Button size="small" type="text" className={cn("shrink-0 !rounded-full !p-0", size === "comfortable" ? "!size-9" : "!size-7")} onClick={checkAll} aria-label={t("canvas.modelPicker.checkAll")}>
                        <ListChecks className={cn(ui.icon, checking && "animate-pulse text-amber-500")} />
                    </Button>
                </Tooltip>
            </div>

            {visibleExtras.length ? (
                <div className="flex flex-wrap gap-1.5">
                    {visibleExtras.map((option) => {
                        const selected = option.value === currentValue;
                        return (
                            <button
                                key={option.value}
                                type="button"
                                title={option.title}
                                className={cn(
                                    "inline-flex min-w-0 items-center gap-1 rounded-full border transition-colors hover:bg-stone-500/10",
                                    ui.extra,
                                    selected && "border-sky-400/70 bg-sky-500/10",
                                )}
                                style={{ borderColor: theme.node.stroke, color: theme.node.text }}
                                onClick={() => onChooseExtra(option.value)}
                            >
                                <span className="truncate">{option.label}</span>
                                {selected ? <Check className={cn(ui.check, "shrink-0 text-sky-500")} /> : null}
                            </button>
                        );
                    })}
                </div>
            ) : null}

            {visible.length ? (
                <div className="flex min-h-0 flex-1 gap-2">
                    {/* 左栏：模型族（点=只看右边，拖=排序）。40% 是给右栏模型名让位（见 PANEL_WIDTH 注释）。 */}
                    <div className={cn("thin-scrollbar shrink-0 overflow-y-auto pr-1", ui.leftCol)}>
                        {visible.map((family) => {
                            const isActive = family.key === active?.key;
                            const current = family.routes.some((route) => route.value === currentValue);
                            const cheapest = cheapestRoute(family);
                            const familyColor = readFamilyColor(familyColors, family.key);
                            const colorOpen = colorOpenKey === family.key;
                            const familyInfoLine = familyVideoInfoLine(config, capability, family);
                            return (
                                <div key={family.key} className="mb-0.5">
                                    <div
                                        role="button"
                                        tabIndex={0}
                                        data-family-key={family.key}
                                        onClick={() => {
                                            // 🔴 只切族，绝不写回值：右栏才是「选哪条线路」的地方。
                                            if (dragMovedRef.current) return;
                                            onActivate(family.key);
                                        }}
                                        onKeyDown={(event) => {
                                            if (event.key !== "Enter" && event.key !== " ") return;
                                            event.preventDefault();
                                            if (dragMovedRef.current) return;
                                            onActivate(family.key);
                                        }}
                                        className={cn(
                                            "flex w-full min-w-0 cursor-pointer items-center gap-1 rounded-lg text-left transition-colors hover:bg-stone-500/10",
                                            ui.rowPad,
                                            isActive && "bg-sky-500/10 hover:bg-sky-500/10",
                                            dragKey === family.key && "opacity-45",
                                            overKey === family.key && "ring-1 ring-sky-400/60",
                                        )}
                                    >
                                    <span
                                        role="presentation"
                                        title={t("canvas.modelPicker.dragHint")}
                                        className="flex shrink-0 cursor-grab touch-none items-center self-stretch pl-0.5 pr-0.5 text-stone-400 hover:text-stone-300"
                                        onPointerDown={(event) => {
                                            if (event.button !== 0) return;
                                            pendingRef.current = { key: family.key, x: event.clientX, y: event.clientY };
                                            dragMovedRef.current = false;
                                        }}
                                    >
                                        <GripVertical className={cn(ui.icon, "opacity-45")} />
                                    </span>
                                    <span className="min-w-0 flex-1">
                                        <span className={cn("block whitespace-normal break-words [overflow-wrap:anywhere]", ui.name)} style={{ color: familyColor || undefined }}>
                                            {family.label}
                                        </span>
                                        <span className={cn("block opacity-55", ui.meta, ui.metaWrap)}>
                                            {t("canvas.modelPicker.routeCount", { count: family.routes.length })}
                                            {cheapest?.price ? ` · ${formatModelPrice(cheapest.price)}` : ""}
                                        </span>
                                        {familyInfoLine ? (
                                            <span className={cn("block truncate opacity-55", ui.meta)} title={familyInfoLine}>
                                                {familyInfoLine}
                                            </span>
                                        ) : null}
                                    </span>
                                    {current ? <Check className={cn(ui.check, "shrink-0 text-sky-500")} /> : null}
                                    {/* 🔴 分类标色入口（2026-12-07 用户：想给标注过的模型上色好辨认）。
                                        这里必须是独立可点区域：外层行是 role=button，色板按钮 stopPropagation 免切族。
                                        ⚠️ 2026-12-07 二次修正：这是**整组**标色，单条线路的标色在右栏每行里。 */}
                                    {onSetFamilyColor ? <Tooltip title={t("canvas.modelPicker.setColor")}>
                                        <span
                                            role="button"
                                            tabIndex={-1}
                                            aria-label={t("canvas.modelPicker.setColor")}
                                            aria-expanded={colorOpen}
                                            className={cn(
                                                "flex shrink-0 cursor-pointer items-center justify-center rounded-full transition-colors hover:bg-stone-500/20",
                                                ui.palette,
                                                colorOpen && "bg-stone-500/20",
                                                familyColor ? "" : "text-stone-400",
                                            )}
                                            style={familyColor ? { color: familyColor } : undefined}
                                            onClick={(event) => {
                                                event.stopPropagation();
                                                setRouteColorOpenKey("");
                                                setColorOpenKey(colorOpen ? "" : family.key);
                                            }}
                                        >
                                            <Palette className={ui.icon} />
                                        </span>
                                    </Tooltip> : null}
                                    <ChevronRight className={cn(ui.icon, "shrink-0 opacity-30", isActive && "opacity-70")} />
                                    </div>
                                    {onSetFamilyColor && colorOpen ? (
                                        <ColorSwatchRow
                                            activeColor={familyColor}
                                            onPick={(color) => {
                                                onSetFamilyColor(family.key, color);
                                                setColorOpenKey("");
                                            }}
                                            onClear={() => {
                                                onSetFamilyColor(family.key, "");
                                                setColorOpenKey("");
                                            }}
                                        />
                                    ) : null}
                                </div>
                            );
                        })}
                        <div className={cn("px-1 pb-1 pt-1 opacity-45", ui.hint)}>{t("canvas.modelPicker.dragHint")}</div>
                    </div>
                    {/* 右栏：该族的线路（点这里才生效）；默认按价格从低到高，可切排序。 */}
                    <div className="thin-scrollbar min-w-0 flex-1 overflow-y-auto border-l border-stone-500/20 pl-2">
                        {active ? (
                            <>
                                <div className={cn("mb-0.5 whitespace-normal break-words [overflow-wrap:anywhere] px-1 opacity-70", ui.section)} style={{ color: readFamilyColor(familyColors, active.key) || undefined }}>{active.label}</div>
                                <div className="mb-1 flex flex-wrap items-center gap-1 px-1">
                                    <span className={cn("opacity-45", ui.hint)}>{t("canvas.modelPicker.pickRouteHint")}</span>
                                    <span className="ml-auto inline-flex flex-wrap justify-end gap-0.5">
                                        {MODEL_ROUTE_SORT_MODES.map((mode) => {
                                            const on = routeSortMode === mode;
                                            return (
                                                <button
                                                    key={mode}
                                                    type="button"
                                                    className={cn(
                                                        "rounded-full border px-1.5 py-0.5 transition-colors",
                                                        ui.hint,
                                                        on ? "border-sky-400/70 bg-sky-500/15 text-sky-600" : "border-transparent opacity-55 hover:opacity-90",
                                                    )}
                                                    style={on ? undefined : { color: theme.node.text }}
                                                    aria-pressed={on}
                                                    title={t(`canvas.modelPicker.sort_${mode}_hint`)}
                                                    onClick={(event) => {
                                                        event.stopPropagation();
                                                        setRouteSortMode(mode);
                                                        writeRouteSortMode(capability, mode);
                                                    }}
                                                >
                                                    {t(`canvas.modelPicker.sort_${mode}`)}
                                                </button>
                                            );
                                        })}
                                    </span>
                                </div>
                                {sortedRoutes.map((route) => {
                                    const health = getModelHealth(modelHealthKey(config, route.value, capability));
                                    const lock = getQuotaLock(config, route.value);
                                    const selected = route.value === currentValue;
                                    const price = formatModelPrice(route.price);
                                    // 线路色 > 族色：给某一家渠道单独标的色必须压住整组色。
                                    const routeColor = readRouteColor(routeColors, capability, route.value);
                                    const rowColor = routeColor || readFamilyColor(familyColors, active.key);
                                    const rowColorOpen = routeColorOpenKey === route.value;
                                    const videoInfo = routeVideoInfoLine(config, capability, route);
                                    const rowTitle = [maskChannelName(route.channelName), route.modelName, videoInfo.detail].filter(Boolean).join(" · ");
                                    return (
                                        <div key={route.value} className="mb-0.5">
                                            <div
                                                role="button"
                                                tabIndex={0}
                                                aria-disabled={Boolean(lock)}
                                                onClick={() => {
                                                    if (lock) return;
                                                    onChoose(route);
                                                }}
                                                onKeyDown={(event) => {
                                                    if (event.key !== "Enter" && event.key !== " ") return;
                                                    event.preventDefault();
                                                    if (lock) return;
                                                    onChoose(route);
                                                }}
                                                className={cn(
                                                    "flex w-full min-w-0 items-center gap-1.5 rounded-lg text-left transition-colors hover:bg-stone-500/10",
                                                    ui.routePad,
                                                    !lock && "cursor-pointer",
                                                    selected && "bg-sky-500/10 hover:bg-sky-500/10",
                                                    lock && "cursor-not-allowed opacity-45",
                                                )}
                                                title={rowTitle}
                                            >
                                                <HealthDot status={health.status} message={health.message} />
                                                <span className="min-w-0 flex-1">
                                                    {/* 🔴 模型名大、渠道名小（2026-12-07 用户：以前是反的，
                                                        渠道名 13px 抢了主视线，看不出自己选的是哪个模型）。 */}
                                                    <span className={cn("block whitespace-normal break-words [overflow-wrap:anywhere]", ui.name)} style={{ color: rowColor || undefined }}>{route.label}</span>
                                                    <span className={cn("block truncate opacity-55", ui.meta)}>{maskChannelName(route.channelName)}</span>
                                                    {videoInfo.line ? (
                                                        <span className={cn("block truncate opacity-70", ui.meta)}>{videoInfo.line}</span>
                                                    ) : null}
                                                </span>
                                                <span className="shrink-0 text-right">
                                                    {price ? <span className={cn("block whitespace-nowrap", ui.price)}>{price}</span> : null}
                                                    {lock ? <span className={cn("block whitespace-nowrap text-amber-600", ui.meta)}>{t("canvas.modelPicker.locked")}</span> : null}
                                                </span>
                                                {/* 🔴 单条线路标色入口：用户要的是「单独的模型」能单独标，不受整组色影响。 */}
                                                {onSetRouteColor ? <Tooltip title={t("canvas.modelPicker.setModelColor")}>
                                                    <span
                                                        role="button"
                                                        tabIndex={-1}
                                                        aria-label={t("canvas.modelPicker.setModelColor")}
                                                        aria-expanded={rowColorOpen}
                                                        className={cn(
                                                            "flex shrink-0 items-center justify-center rounded-full transition-colors hover:bg-stone-500/20",
                                                            ui.palette,
                                                            rowColorOpen && "bg-stone-500/20",
                                                            routeColor ? "" : "text-stone-400",
                                                        )}
                                                        style={routeColor ? { color: routeColor } : undefined}
                                                        onClick={(event) => {
                                                            event.stopPropagation();
                                                            setColorOpenKey("");
                                                            setRouteColorOpenKey(rowColorOpen ? "" : route.value);
                                                        }}
                                                    >
                                                        <Palette className={ui.icon} />
                                                    </span>
                                                </Tooltip> : null}
                                                {selected ? <Check className={cn(ui.check, "shrink-0 text-sky-500")} /> : null}
                                            </div>
                                            {onSetRouteColor && rowColorOpen ? (
                                                <ColorSwatchRow
                                                    activeColor={routeColor}
                                                    onPick={(color) => {
                                                        onSetRouteColor(route.value, color);
                                                        setRouteColorOpenKey("");
                                                    }}
                                                    onClear={() => {
                                                        onSetRouteColor(route.value, "");
                                                        setRouteColorOpenKey("");
                                                    }}
                                                />
                                            ) : null}
                                        </div>
                                    );
                                })}
                            </>
                        ) : null}
                    </div>
                </div>
            ) : visibleExtras.length ? null : (
                <div className={cn("px-2 py-6 text-center opacity-60", ui.empty)}>{families.length ? t("canvas.modelPicker.noMatch") : t("canvas.modelPicker.noModels")}</div>
            )}

            <div className={cn("truncate px-1 opacity-45", ui.hint)}>{t(shouldForceBillingProxy() ? "canvas.modelPicker.footerHintCredits" : "canvas.modelPicker.footerHint")}</div>
        </div>,
        document.body,
    );
}


/**
 * 色板条：**分类标色和单条线路标色共用同一份 UI**。
 *
 * 🔴 别在调用处各写一份色板：两处色号/清色逻辑一旦漂移，就会出现「分类能清、线路清不掉」
 * 这类只在个别路径复现的问题。所有点色/清色都从这里回调出去，由调用方决定写哪张表。
 */
function ColorSwatchRow({
    activeColor,
    onPick,
    onClear,
}: {
    activeColor: string;
    onPick: (color: string) => void;
    onClear: () => void;
}) {
    const { t } = useTranslation();
    return (
        <div className="mb-1 mt-0.5 flex flex-wrap items-center gap-1 rounded-lg bg-stone-500/10 px-1.5 py-1.5" onClick={(event) => event.stopPropagation()}>
            {MODEL_FAMILY_COLOR_PALETTE.map((color) => (
                <button
                    key={color}
                    type="button"
                    aria-label={color}
                    title={color}
                    className={cn(
                        "size-4 shrink-0 rounded-full border border-black/15 transition-transform hover:scale-110",
                        activeColor === color && "ring-2 ring-sky-400 ring-offset-1",
                    )}
                    style={{ background: color }}
                    onClick={(event) => {
                        event.stopPropagation();
                        onPick(color);
                    }}
                />
            ))}
            <button
                type="button"
                className="ml-auto shrink-0 rounded px-1 text-[10px] leading-4 opacity-60 hover:opacity-100"
                onClick={(event) => {
                    event.stopPropagation();
                    onClear();
                }}
            >
                {t("canvas.modelPicker.clearColor")}
            </button>
        </div>
    );
}
