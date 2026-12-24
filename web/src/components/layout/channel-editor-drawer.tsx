import { AutoComplete, Button, Drawer, Input, Select, Space, Switch, message } from "antd";
import { Cable, Eye, EyeOff, FileCode, GripVertical, Info, ListPlus, Trash2 } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { CapabilityGroupHeader } from "@/components/layout/capability-group-header";
import { HealthDot } from "@/components/model-picker";
import { useOrderDrag } from "@/hooks/use-order-drag";
import { familyLabelOptions, groupModelFamilies } from "@/lib/canvas/model-family";
import { groupByCapability, readCollapsedGroups, writeCollapsedGroups } from "@/lib/model-capability-groups";
import { defaultDurationByResolution, formatVideoModelInfoDetail, formatVideoModelInfoLine, inferVideoModelInfo, resolveVideoModelInfo, splitVideoResolutions } from "@/lib/canvas/video-model-info";
import { channelModelHasApiOverride, encodeChannelModel, defaultBaseUrlForApiFormat, defaultConfig, guessCapability, isChannelModelEnabled, normalizeChannelModels, normalizeChannelModelVideoInfo, normalizeModelPrice, parseApiKeys, resolveChannelModelApiFormat, useConfigStore, type ApiCallFormat, type ChannelModel, type ChannelModelPrice, type ChannelModelVideoInfo, type ModelCapability, type ModelChannel, type ModelPriceUnit } from "@/stores/use-config-store";
import { runningHubOrigin } from "@/lib/runninghub-workflow";
import { getModelHealth, modelHealthKey, subscribeModelHealth } from "@/services/api/model-health";
import { ChannelModelApiEditor, type ChannelModelApiPatch } from "./channel-model-api-editor";
import { ChannelModelVideoInfoEditor } from "./channel-model-video-info-editor";
import { ModelScriptEditor } from "./model-script-editor";
import { ModelSelectModal } from "./model-select-modal";

type ScriptTarget = { name: string; capability: ModelCapability; value: string };

/**
 * 渠道模型列表的列宽（2026-12-07 用户：「一个模型一行，价格那些横着排，一行行去调，现在太挤」）。
 *
 * 🔴 表头和每一行共用这同一份宽度定义：整行只有一个 `flex-1` 列（模型名），其余列全是固定宽度，
 * 所以两者天然对齐。任何一列改宽度只改这里，绝不要在行里另写一套 —— 之前挤成一团就是因为
 * 名字列里又套了三行控件（画布名 / 模型族 / 价格），右边控件组还会 wrap。
 */
const MODEL_COLUMNS = {
    drag: "w-5 shrink-0",
    /** 模型名可编辑：给足宽度，避免 `hm-video-sd-2.0-…` 只剩半截。 */
    name: "min-w-[18rem] w-[22rem] shrink-0",
    canvasName: "w-[8.5rem] shrink-0",
    family: "w-[8.5rem] shrink-0",
    price: "w-[4rem] shrink-0",
    unit: "w-[6.5rem] shrink-0",
    currency: "w-[3.5rem] shrink-0",
    capability: "w-[7.5rem] shrink-0",
    apiFormat: "w-[7rem] shrink-0",
    toggle: "w-[3.5rem] shrink-0",
    actions: "w-[7.5rem] shrink-0",
} as const;


export function ChannelEditorDrawer({ open, channel, onSave, onClose }: { open: boolean; channel: ModelChannel | null; onSave: (channel: ModelChannel) => void; onClose: () => void }) {
    const { t } = useTranslation();
    const [draft, setDraft] = useState<ModelChannel | null>(channel);
    const [selectOpen, setSelectOpen] = useState(false);
    const [scriptTarget, setScriptTarget] = useState<ScriptTarget | null>(null);
    const [apiTargetName, setApiTargetName] = useState("");
    const [videoInfoTargetName, setVideoInfoTargetName] = useState("");
    // 价格金额是「可清空」的受控输入：直接绑 `model.price.amount` 会出问题 ——
    // 用户打到 `0.` 时 `normalizeModelPrice` 判定 amount<=0 把整条价格删掉，输入框立刻被清空、光标跳走。
    // 所以原文单独留在本地 state，只把解析成功的值写回模型。
    const [priceText, setPriceText] = useState<Record<string, string>>({});
    /** 模型名编辑草稿（按当前 name 键）；失焦 / Enter 才正式改名，避免每键改 React key。 */
    const [nameText, setNameText] = useState<Record<string, string>>({});
    /** 是否展开低频项（协议 / 独立 API / 调用脚本）。默认收起，一行一个模型才放得下。 */
    const [showDetail, setShowDetail] = useState(false);
    const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>(() => readCollapsedGroups("infinite-canvas:channel-editor-cap-collapsed"));
    const [, bumpHealth] = useState(0);
    /** 其它渠道的模型表：只用来算「下拉里有哪些现成分类」，不参与本渠道的保存。 */
    const allChannels = useConfigStore((state) => state.config.channels);
    const apiFormatOptions: Array<{ label: string; value: ApiCallFormat }> = [
        { label: "OpenAI", value: "openai" },
        { label: "Gemini", value: "gemini" },
    ];
    const capabilityOptions: Array<{ label: string; value: ModelCapability }> = ["image", "video", "text", "audio"].map((value) => ({ label: t(`config.channelEditor.capabilities.${value}`), value: value as ModelCapability }));
    const priceUnitOptions: Array<{ label: string; value: ModelPriceUnit }> = (["per_call", "per_second", "per_image", "per_1m_tokens"] as ModelPriceUnit[]).map((value) => ({
        label: t(`config.channelEditor.priceUnits.${value}`),
        value,
    }));

    useEffect(() => {
        if (open && channel) {
            // Rebuild the key field as a multi-line string (primary + backup keys) so the editor
            // shows every stored key instead of only the primary.
            const keys = [channel.apiKey, ...(channel.apiKeys || [])].map((key) => key.trim()).filter(Boolean);
            setDraft({ ...channel, apiKey: keys.join("\n") });
            setPriceText({});
            setNameText({});
        }
    }, [open, channel]);

    useEffect(() => subscribeModelHealth(() => bumpHealth((value) => value + 1)), []);

    // 排序走指针事件（`useOrderDrag`）：原生 HTML5 drag 在抽屉里拖起即被取消
    // （2026-11-07「模型列表小抓手拖不动」，根因见 `hooks/use-order-drag.ts`）。
    // 放在 `if (!draft) return null` 之前，避免条件调用 Hook；顺序靠 setDraft 的函数式更新取最新值。
    const modelDrag = useOrderDrag((fromName, toName) => {
        if (!fromName || !toName || fromName === toName) return;
        setDraft((current) => {
            if (!current) return current;
            const fromIndex = current.models.findIndex((model) => model.name === fromName);
            const toIndex = current.models.findIndex((model) => model.name === toName);
            if (fromIndex < 0 || toIndex < 0) return current;
            if (current.models[fromIndex].capability !== current.models[toIndex].capability) return current;
            const next = [...current.models];
            const [moved] = next.splice(fromIndex, 1);
            next.splice(toIndex, 0, moved);
            return { ...current, models: next };
        });
    });

    /**
     * 🔴 「模型族」下拉选项（2026-12-07 用户：「需要自己能够下拉选择，把当前的分类显示出来，
     * 自己去选或者手动新建」）。
     *
     * 选项来源 = 拿「其它渠道 + 当前草稿」真实跑一遍 `groupModelFamilies`，
     * 所以下拉里列的就是模型选择器左栏此刻真实存在的分类，**不是另造一份名单**
     * （另造名单就会跟选择器对不上，正是这类功能最容易踩的坑）。按能力分开，
     * 免得把「wan 3.0」这种视频族塞进生图模型的下拉里。
     *
     * 🔴 必须过 `familyLabelOptions()` 去重（2026-12-08 用户：「模型的分类下拉中，怎么那么多乱掉的分类」）：
     * 未命中规则的族会把 `canvasName` 当族名，用户把几个模型都改名成「视频」时，
     * 就会冒出几个 key 不同、label 相同的族 —— 下拉里一排一模一样的行（value 也是 label，
     * 选哪个都等价，纯噪音）。去重在 `familyLabelOptions` 里统一收口。
     *
     * 🔴 选项 value 用 `family.label`，绝不能用 `familyKey`：
     *   · 规则族的 label（`wan 3.0` / `超分` / `seedream`…）本身能命中规则，写回 `family` 后仍归同一族
     *     （规则优先于手工值，见 `groupModelFamilies`）；
     *   · 非规则族的 label 就是模型名，写进去等于「跟这个名字同族」。
     *   而 `familyKey` 是内部归一化键（`seedance20fast`），它不命中任何规则，
     *   写进 `family` 会被当成强制隔离 —— 左栏标签会从「seedance 2.0 fast」掉回某个渠道的怪名字。
     */
    const familyOptionsByCapability = useMemo(() => {
        const table = draft ? [...allChannels.filter((item) => item.id !== draft.id), draft] : allChannels;
        const result: Partial<Record<ModelCapability, Array<{ value: string; label: string }>>> = {};
        for (const capability of ["image", "video", "text", "audio"] as ModelCapability[]) {
            result[capability] = familyLabelOptions(groupModelFamilies(table, capability, { includeDisabled: true }));
        }
        return result;
    }, [allChannels, draft]);

    if (!draft) return null;

    const patch = (value: Partial<ModelChannel>) => setDraft((current) => (current ? { ...current, ...value } : current));
    const setModels = (models: ChannelModel[]) => patch({ models });

    const changeApiFormat = (apiFormat: ApiCallFormat) => {
        const baseUrl = !draft.baseUrl.trim() || draft.baseUrl.trim() === defaultBaseUrlForApiFormat(draft.apiFormat) ? defaultBaseUrlForApiFormat(apiFormat) : draft.baseUrl;
        patch({ apiFormat, baseUrl });
    };

    const applySelection = (names: string[]) => {
        const map = new Map(draft.models.map((model) => [model.name, model]));
        const selected = new Set(names);
        // Keep the current order for models that remain selected, then append newly added ones.
        const kept = draft.models.filter((model) => selected.has(model.name));
        const keptNames = new Set(kept.map((model) => model.name));
        const added = names
            .filter((name) => !keptNames.has(name))
            .map((name) => map.get(name) || { name, capability: guessCapability(name), apiFormat: draft.apiFormat });
        setModels([...kept, ...added]);
    };

    const setCapability = (name: string, capability: ModelCapability) => setModels(draft.models.map((model) => (model.name === name ? { ...model, capability } : model)));
    const setModelApiFormat = (name: string, apiFormat: ApiCallFormat) => setModels(draft.models.map((model) => (model.name === name ? { ...model, apiFormat } : model)));
    const setModelEnabled = (name: string, enabled: boolean) =>
        setModels(draft.models.map((model) => (model.name === name ? { ...model, enabled: enabled ? undefined : false } : model)));
    const setScript = (name: string, script: string) => setModels(draft.models.map((model) => (model.name === name ? { ...model, script: script || undefined } : model)));
    // Per-model independent API: a field set to `undefined` in the patch drops that override, so
    // clearing every field returns the model to the channel's unified API.
    const setModelApi = (name: string, patch: ChannelModelApiPatch) =>
        setModels(
            draft.models.map((model) => {
                if (model.name !== name) return model;
                const next: ChannelModel = { ...model };
                if (patch.baseUrl) next.baseUrl = patch.baseUrl;
                else delete next.baseUrl;
                if (patch.apiKey) next.apiKey = patch.apiKey;
                else delete next.apiKey;
                if (patch.apiKeys?.length) next.apiKeys = patch.apiKeys;
                else delete next.apiKeys;
                if (patch.apiTransport) next.apiTransport = patch.apiTransport;
                else delete next.apiTransport;
                return next;
            }),
        );
    const setCanvasName = (name: string, canvasName: string) =>
        setModels(
            draft.models.map((model) => {
                if (model.name !== name) return model;
                const trimmed = canvasName.trim();
                return { ...model, canvasName: trimmed && trimmed !== model.name ? trimmed : undefined };
            }),
        );
    /**
     * 改调用用的模型 id（创建后也可改）。
     * 重名拒绝；画布名若之前等于旧 id 则一并清掉，避免跟新 id 打架。
     */
    const commitModelName = (oldName: string, nextRaw: string) => {
        const next = nextRaw.trim();
        setNameText((current) => {
            if (!(oldName in current)) return current;
            const copy = { ...current };
            delete copy[oldName];
            return copy;
        });
        if (!next || next === oldName) return;
        if (draft.models.some((model) => model.name === next)) {
            message.warning(t("config.channelEditor.modelNameDuplicate", { name: next }));
            return;
        }
        setModels(
            draft.models.map((model) => {
                if (model.name !== oldName) return model;
                const entry: ChannelModel = { ...model, name: next };
                if (entry.canvasName === oldName) delete entry.canvasName;
                return entry;
            }),
        );
        setPriceText((current) => {
            if (!(oldName in current)) return current;
            const { [oldName]: amount, ...rest } = current;
            return { ...rest, [next]: amount };
        });
        if (apiTargetName === oldName) setApiTargetName(next);
        if (videoInfoTargetName === oldName) setVideoInfoTargetName(next);
        setScriptTarget((current) => (current?.name === oldName ? { ...current, name: next } : current));
    };
    const removeModel = (name: string) => setModels(draft.models.filter((model) => model.name !== name));
    // 模型族：留空 = 按模型名自动归并；填了就让同族不同叫法的两个渠道合并成一行。
    const setFamily = (name: string, family: string) =>
        setModels(draft.models.map((model) => (model.name === name ? { ...model, family: family.trim() || undefined } : model)));
    const setVideoInfo = (name: string, videoInfo: ChannelModelVideoInfo | undefined) =>
        setModels(
            draft.models.map((model) => {
                if (model.name !== name) return model;
                const entry: ChannelModel = { ...model };
                if (videoInfo) entry.videoInfo = videoInfo;
                else delete entry.videoInfo;
                return entry;
            }),
        );
    /** 行内改某一规格字段：空串 = 删掉该覆盖，回退目录默认。 */
    const setVideoInfoField = (name: string, field: "resolution" | "duration" | "ratios" | "eta" | "note", raw: string) =>
        setModels(
            draft.models.map((model) => {
                if (model.name !== name) return model;
                const next = { ...(model.videoInfo || {}) };
                const value = raw.trim();
                if (value) next[field] = value;
                else delete next[field];
                if (field === "duration") {
                    // 改整体时长范围时，旧的自动镜像 durationByResolution 会遮住新范围，
                    // 例如旧值 4–45 让每档继续显示 4/5/6…；清掉映射后各分辨率统一继承新范围。
                    delete next.durationByResolution;
                } else if (field === "resolution") {
                    const resolved = resolveVideoModelInfo({ ...model, videoInfo: next }, model.baseUrl || draft.baseUrl);
                    next.durationByResolution = defaultDurationByResolution(resolved.resolution, resolved.duration, next.durationByResolution);
                }
                const normalized = normalizeChannelModelVideoInfo(next);
                const entry: ChannelModel = { ...model };
                if (normalized) entry.videoInfo = normalized;
                else delete entry.videoInfo;
                return entry;
            }),
        );
    const setVideoInfoDurationForResolution = (name: string, resolution: string, raw: string) =>
        setModels(
            draft.models.map((model) => {
                if (model.name !== name) return model;
                const resolved = resolveVideoModelInfo(model, model.baseUrl || draft.baseUrl);
                const next = {
                    ...(model.videoInfo || {}),
                    durationByResolution: {
                        ...defaultDurationByResolution(resolved.resolution, resolved.duration, model.videoInfo?.durationByResolution),
                        [resolution]: raw.trim(),
                    },
                };
                const normalized = normalizeChannelModelVideoInfo(next);
                const entry: ChannelModel = { ...model };
                if (normalized) entry.videoInfo = normalized;
                else delete entry.videoInfo;
                return entry;
            }),
        );
    /** 把目录默认值写入手填（方便在此基础上改）。 */
    const seedVideoInfoDefaults = (name: string) =>
        setModels(
            draft.models.map((model) => {
                if (model.name !== name) return model;
                const inferred = inferVideoModelInfo(model.name, model.baseUrl || draft.baseUrl);
                const merged = normalizeChannelModelVideoInfo({
                    ...inferred,
                    ...(model.videoInfo || {}),
                    // 已有手填优先；缺的用默认补上
                    resolution: model.videoInfo?.resolution || inferred.resolution,
                    duration: model.videoInfo?.duration || inferred.duration,
                    durationByResolution: defaultDurationByResolution(
                        model.videoInfo?.resolution || inferred.resolution || "",
                        model.videoInfo?.duration || inferred.duration || "",
                        model.videoInfo?.durationByResolution,
                    ),
                    ratios: model.videoInfo?.ratios || inferred.ratios,
                    eta: model.videoInfo?.eta,
                    note: model.videoInfo?.note,
                });
                const entry: ChannelModel = { ...model };
                if (merged) entry.videoInfo = merged;
                else delete entry.videoInfo;
                return entry;
            }),
        );
    // 价格是纯展示字段：`normalizeModelPrice` 会把 amount <= 0 / 非数字整条丢掉，所以清空输入 = 删掉价格。
    const setPrice = (name: string, patch: Partial<ChannelModelPrice>) =>
        setModels(
            draft.models.map((model) => {
                if (model.name !== name) return model;
                const base: Partial<ChannelModelPrice> = model.price || { unit: "per_call" };
                const merged = normalizeModelPrice({ ...base, ...patch });
                const entry: ChannelModel = { ...model };
                if (merged) entry.price = merged;
                else delete entry.price;
                return entry;
            }),
        );
    const setPriceAmount = (name: string, raw: string) => {
        setPriceText((current) => ({ ...current, [name]: raw }));
        const amount = Number(raw);
        setPrice(name, { amount: raw.trim() && Number.isFinite(amount) ? amount : 0 });
    };
    const enabledCount = draft.models.filter((model) => isChannelModelEnabled(model)).length;

    // 排序走指针事件（`useOrderDrag`），不再用 HTML5 drag：
    // 原生 drag 在抽屉里拖起即被取消（2026-11-07 报障，根因见 `hooks/use-order-drag.ts`）。

    const save = () => {
        // Split the (possibly multi-line) key field into an ordered list. The first key is the
        // backward-compatible `apiKey`; the rest are stored as `apiKeys` for auto-switch on
        // balance exhaustion.
        const keys = parseApiKeys(draft.apiKey);
        onSave({
            ...draft,
            name: draft.name.trim() || t("config.channels.unnamed"),
            apiKey: keys[0] || "",
            ...(keys.length > 1 ? { apiKeys: keys.slice(1) } : { apiKeys: [] }),
            models: normalizeChannelModels(draft.models),
        });
        onClose();
    };

    return (
        <Drawer
            open={open}
            // 一行里要塞「可编辑模型名 + 画布名 + 开关 + 协议 + 能力 + …」；
            // 模型名列已加到 ~22rem，抽屉再放宽一点避免横向滚动过狠。
            size="min(1180px, 96vw)"
            title={t("config.channelEditor.title")}
            onClose={onClose}
            styles={{ body: { paddingTop: 16 } }}
            extra={
                <Space>
                    <Button onClick={onClose}>{t("common.cancel")}</Button>
                    <Button type="primary" onClick={save}>
                        {t("common.save")}
                    </Button>
                </Space>
            }
        >
            <div className="grid gap-4 md:grid-cols-2">
                <label className="block">
                    <span className="mb-1 block text-sm font-medium">{t("config.channelEditor.name")}</span>
                    <Input value={draft.name} onChange={(event) => patch({ name: event.target.value })} />
                </label>
                <label className="block">
                    <span className="mb-1 block text-sm font-medium">{t("config.channelEditor.defaultProtocol")}</span>
                    <Select className="w-full" value={draft.apiFormat} options={apiFormatOptions} onChange={changeApiFormat} />
                    <span className="mt-1 block text-xs text-stone-500">{t("config.channelEditor.defaultProtocolHint")}</span>
                </label>
                <label className="block md:col-span-2">
                    <span className="mb-1 block text-sm font-medium">{t("config.channelEditor.baseUrl")}</span>
                    <Input value={draft.baseUrl} onChange={(event) => patch({ baseUrl: event.target.value })} placeholder="https://api.example.com" />
                    <span className="mt-1 block text-xs text-stone-500">{t("config.channelEditor.baseUrlHint")}</span>
                </label>
                <label className="block md:col-span-2">
                    <span className="mb-1 block text-sm font-medium">API Key</span>
                    <Input.TextArea
                        value={draft.apiKey}
                        onChange={(event) => patch({ apiKey: event.target.value })}
                        placeholder="sk-..."
                        autoSize={{ minRows: 1, maxRows: 6 }}
                    />
                    <span className="mt-1 block text-xs text-stone-500">
                        {runningHubOrigin(draft.baseUrl)
                            ? t("config.channelEditor.apiKeyMultiHint")
                            : t("config.channelEditor.apiKeyHint")}
                    </span>
                </label>
            </div>

            <div className="mt-6 mb-3 flex flex-wrap items-start justify-between gap-2">
                <div>
                    <div className="text-sm font-semibold">{t("config.channelEditor.models")}</div>
                    <div className="mt-0.5 text-xs text-stone-500">{t("config.channelEditor.modelDescription", { count: draft.models.length, enabled: enabledCount })}</div>
                    <div className="mt-0.5 text-xs text-stone-500">{t("config.channelEditor.reorderHint")}</div>
                </div>
                <Space>
                    {/* 显示 / 隐藏低频项：默认收起「协议、独立 API、调用脚本」，一行一个模型不再挤。 */}
                    <Button
                        icon={showDetail ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
                        onClick={() => setShowDetail((value) => !value)}
                        title={t("config.channelEditor.detailHint")}
                    >
                        {t(showDetail ? "config.channelEditor.hideDetail" : "config.channelEditor.showDetail")}
                    </Button>
                    <Button type="primary" icon={<ListPlus className="size-4" />} onClick={() => setSelectOpen(true)}>
                        {t("config.channelEditor.selectModels")}
                    </Button>
                </Space>
            </div>

            <div className="overflow-x-auto rounded-lg border border-stone-200 dark:border-stone-800">
                <div className="min-w-[1120px] p-2">
                    {/* 表头：列宽跟每一行共用 MODEL_COLUMNS；模型名列加宽可编辑。 */}
                    <div className="flex items-center gap-2 border-b border-stone-200 pb-1.5 text-[11px] text-stone-400 dark:border-stone-800">
                        <span className={MODEL_COLUMNS.drag} />
                        <span className={MODEL_COLUMNS.name}>{t("config.channelEditor.modelName")}</span>
                        <span className={MODEL_COLUMNS.canvasName}>{t("config.channelEditor.canvasName")}</span>
                        <span className={MODEL_COLUMNS.family}>{t("config.channelEditor.family")}</span>
                        <span className={MODEL_COLUMNS.price}>{t("config.channelEditor.priceAmount")}</span>
                        <span className={MODEL_COLUMNS.unit}>{t("config.channelEditor.priceUnit")}</span>
                        <span className={MODEL_COLUMNS.currency}>{t("config.channelEditor.priceCurrency")}</span>
                        <span className={MODEL_COLUMNS.capability}>{t("config.channelEditor.capability")}</span>
                        {showDetail ? <span className={MODEL_COLUMNS.apiFormat}>{t("config.channelEditor.protocol")}</span> : null}
                        <span className={MODEL_COLUMNS.toggle}>{t("config.channelEditor.enabledColumn")}</span>
                        <span className={MODEL_COLUMNS.actions}>{t("config.channelEditor.actions")}</span>
                    </div>

                    <div className="mt-1 space-y-2">
                        {draft.models.length ? (
                            groupByCapability(draft.models, (model) => model.capability).map((group) => {
                                const collapsed = Boolean(collapsedGroups[group.capability]);
                                return (
                                    <div key={group.capability} className="rounded-md border border-stone-200 dark:border-stone-800">
                                        <CapabilityGroupHeader
                                            title={t(`admin.sync${group.capability[0].toUpperCase()}${group.capability.slice(1)}`)}
                                            count={group.items.length}
                                            collapsed={collapsed}
                                            onToggle={() =>
                                                setCollapsedGroups((current) => {
                                                    const next = { ...current, [group.capability]: !current[group.capability] };
                                                    writeCollapsedGroups("infinite-canvas:channel-editor-cap-collapsed", next);
                                                    return next;
                                                })
                                            }
                                        />
                                        {collapsed ? null : (
                                            <div className="space-y-1 p-1">
                                                {group.items.map((model) => {
                                const enabled = isChannelModelEnabled(model);
                                const hasOwnApi = channelModelHasApiOverride(model);
                                const videoResolved = model.capability === "video" ? resolveVideoModelInfo(model, model.baseUrl || draft.baseUrl) : null;
                                const videoInferred = model.capability === "video" ? inferVideoModelInfo(model.name, model.baseUrl || draft.baseUrl) : null;
                                const videoInfoOverride = Boolean(videoResolved?.hasOverride);
                                const dragging = modelDrag.draggingId === model.name;
                                const isDropTarget = modelDrag.dragOverId === model.name && Boolean(modelDrag.draggingId);
                                return (
                                    <div
                                        key={model.name}
                                        {...modelDrag.rowProps(model.name)}
                                        className={`rounded-md px-1 py-1 transition-colors hover:bg-stone-50 dark:hover:bg-stone-900/40 ${
                                            dragging ? "opacity-50" : ""
                                        } ${!enabled ? "opacity-50" : ""} ${isDropTarget ? "bg-sky-50 ring-1 ring-sky-400 dark:bg-sky-950/40 dark:ring-sky-500" : ""}`}
                                    >
                                    <div className="flex items-center gap-2">
                                        <button
                                            type="button"
                                            className={`${MODEL_COLUMNS.drag} inline-flex cursor-grab touch-none items-center text-stone-400 active:cursor-grabbing`}
                                            title={t("config.channelEditor.dragHandle")}
                                            aria-label={t("config.channelEditor.dragHandle")}
                                            {...modelDrag.handleProps(model.name)}
                                        >
                                            <GripVertical className="size-4" />
                                        </button>
                                        <div className={`${MODEL_COLUMNS.name} flex items-center gap-1.5`}>
                                            <ChannelModelHealth draft={draft} model={model} />
                                            <Input
                                                size="small"
                                                className={`min-w-0 flex-1 ${enabled ? "" : "line-through opacity-70"}`}
                                                value={nameText[model.name] ?? model.name}
                                                title={t("config.channelEditor.modelNameHint")}
                                                aria-label={t("config.channelEditor.modelName")}
                                                onChange={(event) => setNameText((current) => ({ ...current, [model.name]: event.target.value }))}
                                                onBlur={() => {
                                                    if (nameText[model.name] == null) return;
                                                    commitModelName(model.name, nameText[model.name]);
                                                }}
                                                onPressEnter={(event) => (event.target as HTMLInputElement).blur()}
                                            />
                                        </div>
                                        <div className={MODEL_COLUMNS.canvasName}>
                                            <Input
                                                size="small"
                                                className="w-full"
                                                placeholder={model.name}
                                                value={model.canvasName || ""}
                                                title={t("config.channelEditor.canvasNameHint")}
                                                aria-label={t("config.channelEditor.canvasName")}
                                                onChange={(event) => setCanvasName(model.name, event.target.value)}
                                            />
                                        </div>
                                        <div className={MODEL_COLUMNS.family}>
                                            <AutoComplete
                                                size="small"
                                                className="w-full"
                                                value={model.family || ""}
                                                options={familyOptionsByCapability[model.capability] || []}
                                                placeholder={t("config.channelEditor.familyAuto")}
                                                title={t("config.channelEditor.familyHint")}
                                                aria-label={t("config.channelEditor.family")}
                                                allowClear
                                                // 🔴 下拉不要跟随输入框宽度（表格里这列只有几十像素）：
                                                // 否则 `AI短剧制作全流程-场景图` / `…-人物图` 全被截成同一个
                                                // 「AI短剧制作全…」，看着就像重复分类（2026-12-08 用户报）。
                                                popupMatchSelectWidth={false}
                                                // 选项不多（一个能力下就几个到十几个），前缀/包含都认，用户敲「3.0」也能筛出来。
                                                filterOption={(input, option) => String(option?.value ?? "").toLowerCase().includes(input.trim().toLowerCase())}
                                                onChange={(value) => setFamily(model.name, String(value ?? ""))}
                                            />
                                        </div>
                                        <div className={MODEL_COLUMNS.price}>
                                            <Input
                                                size="small"
                                                className="w-full"
                                                inputMode="decimal"
                                                placeholder="¥"
                                                title={t("config.channelEditor.priceHint")}
                                                aria-label={t("config.channelEditor.priceAmount")}
                                                value={priceText[model.name] ?? (model.price ? String(model.price.amount) : "")}
                                                onChange={(event) => setPriceAmount(model.name, event.target.value)}
                                            />
                                        </div>
                                        <div className={MODEL_COLUMNS.unit}>
                                            <Select className="w-full" size="small" value={model.price?.unit || "per_call"} options={priceUnitOptions} title={t("config.channelEditor.priceUnit")} onChange={(unit) => setPrice(model.name, { unit: unit as ModelPriceUnit })} />
                                        </div>
                                        <div className={MODEL_COLUMNS.currency}>
                                            <Input
                                                size="small"
                                                className="w-full"
                                                placeholder="¥"
                                                title={t("config.channelEditor.priceCurrency")}
                                                aria-label={t("config.channelEditor.priceCurrency")}
                                                value={model.price?.currency || ""}
                                                onChange={(event) => setPrice(model.name, { currency: event.target.value })}
                                            />
                                        </div>
                                        <div className={MODEL_COLUMNS.capability}>
                                            {/* 这里是表格里的一列，宽度固定：`Segmented` 四个中文/英文标签会撑破列宽
                                                （英文 Image/Video/Text/Audio 更宽），换成下拉既对齐又不换行。 */}
                                            <Select className="w-full" size="small" value={model.capability} options={capabilityOptions} onChange={(value) => setCapability(model.name, value as ModelCapability)} />
                                        </div>
                                        {showDetail ? (
                                            <div className={MODEL_COLUMNS.apiFormat}>
                                                <Select className="w-full" size="small" value={resolveChannelModelApiFormat(draft, model)} options={apiFormatOptions} onChange={(value) => setModelApiFormat(model.name, value)} />
                                            </div>
                                        ) : null}
                                        <div className={`${MODEL_COLUMNS.toggle} flex justify-center`}>
                                            <Switch
                                                size="small"
                                                checked={enabled}
                                                onChange={(checked) => setModelEnabled(model.name, checked)}
                                                checkedChildren={t("config.channelEditor.enabled")}
                                                unCheckedChildren={t("config.channelEditor.disabled")}
                                                title={enabled ? t("config.channelEditor.disableTitle") : t("config.channelEditor.enableTitle")}
                                            />
                                        </div>
                                        <div className={`${MODEL_COLUMNS.actions} flex items-center justify-end gap-1`}>
                                            {showDetail ? (
                                                <>
                                                    <Button
                                                        size="small"
                                                        type={hasOwnApi ? "primary" : "default"}
                                                        ghost={hasOwnApi}
                                                        icon={<Cable className="size-3.5" />}
                                                        title={hasOwnApi ? t("config.modelApi.buttonOverrideTitle") : t("config.modelApi.buttonTitle")}
                                                        aria-label={t(hasOwnApi ? "config.modelApi.buttonOverride" : "config.modelApi.button")}
                                                        onClick={() => setApiTargetName(model.name)}
                                                    />
                                                    <Button
                                                        size="small"
                                                        type={model.script ? "primary" : "default"}
                                                        ghost={Boolean(model.script)}
                                                        icon={<FileCode className="size-3.5" />}
                                                        title={t(model.script ? "config.channelEditor.scriptReady" : "config.channelEditor.script")}
                                                        aria-label={t(model.script ? "config.channelEditor.scriptReady" : "config.channelEditor.script")}
                                                        onClick={() => setScriptTarget({ name: model.name, capability: model.capability, value: model.script || "" })}
                                                    />
                                                </>
                                            ) : null}
                                            <Button size="small" type="text" danger icon={<Trash2 className="size-3.5" />} onClick={() => removeModel(model.name)} title={t("config.channelEditor.removeModel")} aria-label={t("config.channelEditor.removeModel")} />
                                        </div>
                                    </div>
                                    {model.capability === "video" ? (
                                        <div className="mt-1.5 ml-7 flex flex-wrap items-end gap-2 rounded-md border border-dashed border-stone-200 bg-stone-50/80 px-2 py-1.5 dark:border-stone-700 dark:bg-stone-900/40">
                                            <span className="w-full text-[11px] text-stone-500 dark:text-stone-400">
                                                {t("config.channelEditor.videoInfoInlineHint")}
                                                {videoInfoOverride ? (
                                                    <span className="ml-1 text-sky-600 dark:text-sky-400">{t("config.channelEditor.videoInfoOverridden")}</span>
                                                ) : null}
                                            </span>
                                            <label className="min-w-[7.5rem] flex-1">
                                                <span className="mb-0.5 block text-[10px] text-stone-400">{t("config.channelEditor.videoInfoResolution")}</span>
                                                <Input
                                                    size="small"
                                                    value={model.videoInfo?.resolution ?? ""}
                                                    placeholder={videoInferred?.resolution || t("config.channelEditor.videoInfoResolutionPh")}
                                                    onChange={(event) => setVideoInfoField(model.name, "resolution", event.target.value)}
                                                />
                                            </label>
                                            <label className="min-w-[7.5rem] flex-1">
                                                <span className="mb-0.5 block text-[10px] text-stone-400">{t("config.channelEditor.videoInfoDuration")}</span>
                                                <Input
                                                    size="small"
                                                    value={model.videoInfo?.duration ?? ""}
                                                    placeholder={videoInferred?.duration || t("config.channelEditor.videoInfoDurationPh")}
                                                    onChange={(event) => setVideoInfoField(model.name, "duration", event.target.value)}
                                                />
                                            </label>
                                            {splitVideoResolutions(videoResolved?.resolution).length > 1 ? (
                                                <div className="w-full space-y-1">
                                                    <span className="block text-[10px] text-stone-400">{t("config.channelEditor.videoInfoDurationByResolution")}</span>
                                                    <div className="flex flex-wrap gap-2">
                                                        {splitVideoResolutions(videoResolved?.resolution).map((resolution) => (
                                                            <label key={`${model.name}-${resolution}`} className="min-w-[7.5rem]">
                                                                <span className="mb-0.5 block text-[10px] text-stone-400">{resolution}</span>
                                                                <Input
                                                                    size="small"
                                                                    value={model.videoInfo?.durationByResolution?.[resolution] ?? videoResolved?.durationByResolution?.[resolution] ?? ""}
                                                                    placeholder={videoResolved?.duration || t("config.channelEditor.videoInfoDurationPh")}
                                                                    onChange={(event) => setVideoInfoDurationForResolution(model.name, resolution, event.target.value)}
                                                                />
                                                            </label>
                                                        ))}
                                                    </div>
                                                </div>
                                            ) : null}
                                            <label className="min-w-[7.5rem] flex-1">
                                                <span className="mb-0.5 block text-[10px] text-stone-400">{t("config.channelEditor.videoInfoEta")}</span>
                                                <Input
                                                    size="small"
                                                    value={model.videoInfo?.eta ?? ""}
                                                    placeholder={t("config.channelEditor.videoInfoEtaPh")}
                                                    onChange={(event) => setVideoInfoField(model.name, "eta", event.target.value)}
                                                />
                                            </label>
                                            <label className="min-w-[9rem] flex-[1.2]">
                                                <span className="mb-0.5 block text-[10px] text-stone-400">{t("config.channelEditor.videoInfoRatios")}</span>
                                                <Input
                                                    size="small"
                                                    value={model.videoInfo?.ratios ?? ""}
                                                    placeholder={videoInferred?.ratios || t("config.channelEditor.videoInfoRatiosPh")}
                                                    onChange={(event) => setVideoInfoField(model.name, "ratios", event.target.value)}
                                                />
                                            </label>
                                            <div className="flex shrink-0 items-center gap-1 pb-0.5">
                                                <Button size="small" onClick={() => seedVideoInfoDefaults(model.name)} title={t("config.channelEditor.videoInfoSeedTitle")}>
                                                    {t("config.channelEditor.videoInfoSeed")}
                                                </Button>
                                                <Button
                                                    size="small"
                                                    type={videoInfoOverride ? "primary" : "default"}
                                                    ghost={videoInfoOverride}
                                                    icon={<Info className="size-3.5" />}
                                                    title={t("config.channelEditor.videoInfoButtonTitle")}
                                                    onClick={() => setVideoInfoTargetName(model.name)}
                                                >
                                                    {t("config.channelEditor.videoInfoMore")}
                                                </Button>
                                            </div>
                                            {videoResolved?.hasDisplay ? (
                                                <div className="w-full truncate text-[10px] text-stone-500" title={formatVideoModelInfoDetail(videoResolved)}>
                                                    {t("config.channelEditor.videoInfoPreview")}: {formatVideoModelInfoLine(videoResolved)}
                                                    {videoResolved.ratios ? ` · ${videoResolved.ratios}` : ""}
                                                </div>
                                            ) : null}
                                        </div>
                                    ) : null}
                                    </div>
                                );
                                                })}
                                            </div>
                                        )}
                                    </div>
                                );
                            })
                        ) : (
                            <div className="px-2 py-8 text-center text-sm text-stone-500">{t("config.channelEditor.empty")}</div>
                        )}
                    </div>
                </div>
            </div>

            <ModelSelectModal open={selectOpen} channel={draft} selectedNames={draft.models.map((model) => model.name)} onConfirm={applySelection} onClose={() => setSelectOpen(false)} />

            <ChannelModelApiEditor
                open={Boolean(apiTargetName)}
                channel={draft}
                model={draft.models.find((model) => model.name === apiTargetName) || null}
                onSave={(patch) => apiTargetName && setModelApi(apiTargetName, patch)}
                onClose={() => setApiTargetName("")}
            />

            <ChannelModelVideoInfoEditor
                open={Boolean(videoInfoTargetName)}
                model={draft.models.find((model) => model.name === videoInfoTargetName) || null}
                baseUrl={draft.models.find((model) => model.name === videoInfoTargetName)?.baseUrl || draft.baseUrl}
                onSave={(info) => videoInfoTargetName && setVideoInfo(videoInfoTargetName, info)}
                onClose={() => setVideoInfoTargetName("")}
            />

            <ModelScriptEditor
                open={Boolean(scriptTarget)}
                capability={scriptTarget?.capability || "text"}
                modelName={scriptTarget?.name || ""}
                value={scriptTarget?.value || ""}
                onSave={(script) => scriptTarget && setScript(scriptTarget.name, script)}
                onClose={() => setScriptTarget(null)}
            />
        </Drawer>
    );
}

function ChannelModelHealth({ draft, model }: { draft: ModelChannel; model: ChannelModel }) {
    const configLike = { ...defaultConfig, channels: [draft], baseUrl: draft.baseUrl, apiKey: draft.apiKey, apiFormat: draft.apiFormat };
    const health = getModelHealth(modelHealthKey(configLike, encodeChannelModel(draft.id, model.name), model.capability));
    return <HealthDot status={health.status} message={health.message} />;
}
