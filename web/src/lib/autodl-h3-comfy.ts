/**
 * AutoDL MiniMax H3 ComfyUI workflows
 * Docs: https://autodl.art/docs/comfyui_api/
 * Workflow schemas: GET /api/v1/comfyui/workflows/{workflow_id}
 *
 * Resolution option strings differ by workflow:
 * - lightx2v-style: 480p竖 / 1080p横 / 768p(1:1)
 * - image+audio (v2_15s): 480p竖 / 768p横 only
 * - adl_int8 (minimax_h3_adl_int8): 768p竖 / 768p横 only（官方 INT8 多图多音）
 * - adl_int8_1080p (minimax_h3_adl_int8_1080p): 1080p竖 / 1080p横，最多 7 图 + 3 音
 * - z09xx (e.g. minimax_h3_z0903): 1088p横(1920*1088) — includes pixel size, uses 1088 not 1080
 */

/** Default / lightx2v-style options (minimax_h3_lightx2v_v5). */
export const AUTODL_H3_RESOLUTION_OPTIONS = [
    "480p竖",
    "480p横",
    "480p(1:1)",
    "768p竖",
    "768p横",
    "768p(1:1)",
    "1080p竖",
    "1080p横",
    "1080p(1:1)",
] as const;

const AUTODL_H3_IMAGE_AUDIO_RESOLUTIONS = ["480p竖", "480p横", "768p竖", "768p横"] as const;

/**
 * minimax_h3_adl_int8（schema 实测 2026-12-02）：仅 768p竖 / 768p横；
 * 画布选中该模型时默认 **768p横 · 15s**（用户 2026-12-03）。
 * 支持 ref_image_0…5 + 可选 ref_audio_0…2。
 */
const AUTODL_H3_ADL_INT8_RESOLUTIONS = ["768p竖", "768p横"] as const;
const AUTODL_H3_ADL_INT8_DEFAULT_RESOLUTION = "768p横";
const AUTODL_H3_ADL_INT8_DEFAULT_DURATION = "15";

/**
 * minimax_h3_adl_int8_1080p（docs 2026-12-04）：1080p竖 / 1080p横，默认 1080p竖；
 * 最多 7 张参考图（ref_image_0…6）+ 可选 3 段音频。
 * https://www.autodl.art/large-model/comfyui/minimax_h3_adl_int8_1080p
 */
const AUTODL_H3_ADL_INT8_1080_RESOLUTIONS = ["1080p竖", "1080p横"] as const;
const AUTODL_H3_ADL_INT8_1080_DEFAULT_RESOLUTION = "1080p竖";

/** minimax_h3_zm_u24 等：480/768 + 1:1，无 1080/1088/1440。 */
const AUTODL_H3_ZM_RESOLUTIONS = ["480p竖", "480p横", "480p(1:1)", "768p竖", "768p横", "768p(1:1)"] as const;

/**
 * minimax_h3_zm_u30 / zm_nono：480/768/960 竖横，无 1:1（AutoDL input_rules 实测 2026-11-22，
 * schema：GET /api/v1/comfyui/workflows/{id}，resolution enum 恰好这六项）。
 * 画布默认改为 **768p横 · 15s**（用户 2026-12-05：与反推默认 16:9 横屏对齐）。
 */
const AUTODL_H3_ZM960_RESOLUTIONS = ["480p竖", "480p横", "768p竖", "768p横", "960p竖", "960p横"] as const;
const AUTODL_H3_ZM960_DEFAULT_RESOLUTION = "768p横";
const AUTODL_H3_ZM960_DEFAULT_DURATION = "15";

/** minimax_h3_z0902 / z0903 / h3_803 — exact enum labels from AutoDL input_rules. */
const AUTODL_H3_Z09_RESOLUTIONS = [
    "480p竖(480*864)",
    "480p横(864*480)",
    "768p竖(768*1376)",
    "768p横(1376*768)",
    "1088p竖(1088*1920)",
    "1088p横(1920*1088)",
    "1440p竖(1440*2560)",
    "1440p横(2560*1440)",
] as const;

export type AutodlH3Resolution = string;
type AutodlH3Tier = "480" | "768" | "960" | "1080" | "1088" | "1440";
type AutodlH3Orientation = "竖" | "横" | "(1:1)";

const DEFAULT_H3_RESOLUTION = "768p竖";
const DEFAULT_Z09_RESOLUTION = "768p竖(768*1376)";
const H3_DURATION_MIN = 1;
const H3_DURATION_MAX = 15;
const H3_DURATION_DEFAULT = 5;

function workflowId(model: string): string {
    return (
        String(model || "")
            .split("::")
            .pop()
            ?.trim()
            .toLowerCase() || ""
    );
}

/** Detect AutoDL H3 / ComfyUI video workflow ids (model name = workflow_id). */
export function isAutodlH3ComfyVideoModel(model: string, baseUrl = ""): boolean {
    // OpenAI /videos relays (Metaso, manxue, …) must never be treated as AutoDL ComfyUI.
    if (baseUrl && !/autodl\.art/i.test(baseUrl)) return false;
    const name = workflowId(model);
    if (!name) return false;
    // Bare "minimax-h3" / "minimax_h3" is Metaso's product id; AutoDL workflows always have a suffix
    // (z0903, lightx2v, zm_u24, image_audio, …).
    if (/^minimax[_-]?h3$/i.test(name)) return false;
    if (/minimax[_-]?h3|h3comfyui|h3[_-]?comfy|lightx2v|h3_image_audio|image_audio_to_video|z09\d*|(?:^|[_-])zm(?:[_-]|$)/i.test(name)) return true;
    if (/autodl\.art/i.test(baseUrl) && /(^|[_-])h3([_-]|$)|minimax|comfyui/i.test(name)) return true;
    return false;
}

/**
 * Prefer the built-in ComfyUI submit path over a channel-saved plugin script.
 * Saved AutoDL templates often omit ref_audio_*; those scripts must not win.
 * Scripts that already send ref_audio_* are honored (e.g. z0903 dedicated template).
 *
 * ComfyUI workflow routes exist only on AutoDL — never on Metaso / manxue / New API relays.
 */
export function shouldUseAutodlComfyVideoBuiltin(model: string, baseUrl = "", script = ""): boolean {
    if (!/autodl\.art/i.test(baseUrl)) return false;
    if (script && /ref_audio/i.test(script) && /comfyui/i.test(script)) return false;
    if (isAutodlH3ComfyVideoModel(model, baseUrl)) return true;
    if (/comfyui_workflow|comfyui\/comfyui/i.test(script)) return true;
    return /minimax|h3|comfy|lightx2v|z09|zm_/i.test(workflowId(model));
}

/** Workflows whose resolution enum embeds pixel sizes and uses 1088p (not 1080p).
 *  minimax_h3_803（2026-11-22 schema 实测）：枚举与 z09 族完全一致（带像素尾巴 8 项、默认 768p竖(768*1376)），
 *  并入本族；正则要求 803 前后是分隔符/边界，不会误伤 z1803、803x 之类。 */
export function isAutodlH3Z09Workflow(model = ""): boolean {
    return /z09\d*|(?:^|[_-])803(?:[_-]|$)/i.test(workflowId(model));
}

/** zm_* 升级画质类（zm_u24 等）：仅 480/768（含 1:1）。 */
export function isAutodlH3ZmWorkflow(model = ""): boolean {
    return /(?:^|[_-])zm(?:[_-]|$)/i.test(workflowId(model));
}

/**
 * zm_u30 / zm_nono（2026-11-22 新增）：比老 zm 族多 960p、无 1:1。
 * 必须排在 isAutodlH3ZmWorkflow 之前判断（`_zm_` 同样命中 zm 正则）。
 */
export function isAutodlH3Zm960Workflow(model = ""): boolean {
    return /zm[_-]?(u30|nono)(?:[_-]|$)/i.test(workflowId(model));
}

/**
 * minimax_h3_adl_int8_1080p：1080p 档 INT8；须排在普通 adl_int8 判断之前。
 */
export function isAutodlH3AdlInt8_1080Workflow(model = ""): boolean {
    return /adl[_-]?int8[_-]?1080p(?:[_-]|$)/i.test(workflowId(model));
}

/**
 * minimax_h3_adl_int8：官方 INT8 非剪枝版；resolution 仅 768p竖/横，音画可选。
 * 正则锚定 adl_int8，避免误伤其它 adl_* 工作流（含 1080p 变体）。
 */
export function isAutodlH3AdlInt8Workflow(model = ""): boolean {
    return /adl[_-]?int8(?:[_-]|$)/i.test(workflowId(model));
}

/**
 * AutoDL H3 按工作流族给出的画布默认（切模型时写入节点；空值归一化时兜底）。
 * adl_int8_1080p → 1080p竖 · 15s；adl_int8 → 768p横 · 15s；zm_u30 / zm_nono → 768p横 · 15s。
 */
export function resolveAutodlH3VideoSettingDefaults(model = ""): { vquality?: string; videoSeconds?: string } {
    if (isAutodlH3AdlInt8_1080Workflow(model)) {
        return { vquality: AUTODL_H3_ADL_INT8_1080_DEFAULT_RESOLUTION, videoSeconds: AUTODL_H3_ADL_INT8_DEFAULT_DURATION };
    }
    if (isAutodlH3AdlInt8Workflow(model)) {
        return { vquality: AUTODL_H3_ADL_INT8_DEFAULT_RESOLUTION, videoSeconds: AUTODL_H3_ADL_INT8_DEFAULT_DURATION };
    }
    if (isAutodlH3Zm960Workflow(model)) {
        return { vquality: AUTODL_H3_ZM960_DEFAULT_RESOLUTION, videoSeconds: AUTODL_H3_ZM960_DEFAULT_DURATION };
    }
    return {};
}

function isImageAudioWorkflow(model = ""): boolean {
    const name = workflowId(model);
    if (isAutodlH3Z09Workflow(name) || isAutodlH3ZmWorkflow(name) || isAutodlH3AdlInt8Workflow(name)) return false;
    return /image[_-]?audio|audio[_-]?to[_-]?video/i.test(name);
}

/** Workflows that accept ref_audio_0… (image+audio / z09 / zm / adl_int8). */
export function autodlH3SupportsRefAudio(model = ""): boolean {
    return (
        isAutodlH3Z09Workflow(model) ||
        isAutodlH3ZmWorkflow(model) ||
        isImageAudioWorkflow(model) ||
        isAutodlH3AdlInt8Workflow(model)
    );
}

/**
 * Workflows that must always submit ref_audio_0 (blank wav if none connected).
 * adl_int8 marks audio as optional (default "") — do not force a blank placeholder.
 */
export function autodlH3RequiresRefAudio(model = ""): boolean {
    if (isAutodlH3AdlInt8Workflow(model)) return false;
    return autodlH3SupportsRefAudio(model);
}

/** AutoDL blank wav used as workflow default when no reference audio is connected. */
export const AUTODL_H3_BLANK_AUDIO_URL = "https://codewithgpu.ks3-cn-beijing.ksyuncs.com/comfyui_api/blank/blank.wav";

/** Max `ref_image_N` slots for the workflow（1080p INT8 = 0…6；768 INT8 = 0…5）。 */
export function autodlH3MaxRefImages(model = ""): number {
    if (isAutodlH3AdlInt8_1080Workflow(model)) return 7;
    if (isAutodlH3AdlInt8Workflow(model)) return 6;
    return 9;
}

/** Allowed resolution strings for the given workflow. */
export function autodlH3ResolutionOptions(model = ""): readonly string[] {
    if (isAutodlH3AdlInt8_1080Workflow(model)) return AUTODL_H3_ADL_INT8_1080_RESOLUTIONS;
    if (isAutodlH3AdlInt8Workflow(model)) return AUTODL_H3_ADL_INT8_RESOLUTIONS;
    if (isAutodlH3Z09Workflow(model)) return AUTODL_H3_Z09_RESOLUTIONS;
    if (isAutodlH3Zm960Workflow(model)) return AUTODL_H3_ZM960_RESOLUTIONS;
    if (isAutodlH3ZmWorkflow(model)) return AUTODL_H3_ZM_RESOLUTIONS;
    if (isImageAudioWorkflow(model)) return AUTODL_H3_IMAGE_AUDIO_RESOLUTIONS;
    return AUTODL_H3_RESOLUTION_OPTIONS;
}

/** Max duration in seconds for AutoDL H3 workflows. */
export function autodlH3DurationMax(_model = ""): number {
    return H3_DURATION_MAX;
}

function pickOrientation(raw: string): AutodlH3Orientation {
    if (/1\s*:\s*1|正方形|square|\(1:1\)/i.test(raw)) return "(1:1)";
    if (/横|landscape|16\s*:\s*9|21\s*:\s*9/i.test(raw)) return "横";
    if (/竖|portrait|9\s*:\s*16|3\s*:\s*4/i.test(raw)) return "竖";
    return "竖";
}

function pickTier(lower: string, prefer1088: boolean): AutodlH3Tier {
    if (/1440|2k|qhd/i.test(lower)) return "1440";
    if (/1088/.test(lower)) return prefer1088 ? "1088" : "1080";
    if (/1080|full\s*hd|fhd/i.test(lower)) return prefer1088 ? "1088" : "1080";
    if (/960/.test(lower)) return "960";
    if (/480|low/.test(lower)) return "480";
    if (/720|768|medium|high|auto/.test(lower) || /^\d+/.test(lower)) {
        const numeric = Number(lower.replace(/p$/i, "").replace(/[^\d.].*$/, ""));
        if (Number.isFinite(numeric) && numeric > 0) {
            if (numeric <= 480) return "480";
            if (numeric >= 1400) return "1440";
            if (numeric >= 1080) return prefer1088 ? "1088" : "1080";
            if (numeric >= 900) return "960";
            return "768";
        }
        return "768";
    }
    return "768";
}

function optionPrefix(option: string): string {
    return option.replace(/\([^)]*\)$/, "");
}

function tierFallback(tier: AutodlH3Tier, prefer1088: boolean): AutodlH3Tier[] {
    if (prefer1088) {
        const map: Record<AutodlH3Tier, AutodlH3Tier[]> = {
            "480": ["480", "768", "960", "1088", "1440"],
            "768": ["768", "480", "960", "1088", "1440"],
            "960": ["960", "768", "480", "1088", "1440"],
            "1080": ["1088", "1440", "960", "768", "480"],
            "1088": ["1088", "1440", "960", "768", "480"],
            "1440": ["1440", "1088", "960", "768", "480"],
        };
        return map[tier];
    }
    const map: Record<AutodlH3Tier, AutodlH3Tier[]> = {
        "480": ["480", "768", "960", "1080", "1440"],
        "768": ["768", "480", "960", "1080", "1440"],
        "960": ["960", "768", "480", "1080", "1440"],
        "1080": ["1080", "1440", "960", "768", "480"],
        "1088": ["1080", "1440", "960", "768", "480"],
        "1440": ["1440", "1080", "960", "768", "480"],
    };
    return map[tier];
}

function clampToOptions(candidate: string, options: readonly string[], prefer1088: boolean): string {
    if (options.includes(candidate)) return candidate;

    const byPrefix = options.find((item) => optionPrefix(item) === candidate || optionPrefix(item) === optionPrefix(candidate));
    if (byPrefix) return byPrefix;

    const orientation = pickOrientation(candidate);
    const tier = pickTier(candidate.toLowerCase(), prefer1088);
    const tierOrder = tierFallback(tier, prefer1088);

    const sameOrientation = options.filter((item) => {
        const prefix = optionPrefix(item);
        if (orientation === "(1:1)") return /\(1:1\)$/.test(prefix);
        return prefix.endsWith(orientation);
    });
    for (const nextTier of tierOrder) {
        const hit = sameOrientation.find((item) => optionPrefix(item).startsWith(`${nextTier}p`));
        if (hit) return hit;
    }

    const anyTier = tierOrder.map((nextTier) => options.find((item) => optionPrefix(item).startsWith(`${nextTier}p`))).find(Boolean);
    return anyTier || options[0] || (prefer1088 ? DEFAULT_Z09_RESOLUTION : DEFAULT_H3_RESOLUTION);
}

/**
 * @param sizeHint 画布比例（`16:9` / `9:16`…）。画质只写了 `720` 这类数字时，靠它决定横/竖，
 *   否则会默认竖屏 —— 反推默认 16:9 + AutoDL 一键生视频时就会错成 `768p竖` 甚至被上游拒。
 */
export function normalizeAutodlH3Resolution(value: string, model = "", sizeHint = ""): AutodlH3Resolution {
    const options = autodlH3ResolutionOptions(model);
    const prefer1088 = isAutodlH3Z09Workflow(model);
    const raw = String(value || "").trim();
    const size = String(sizeHint || "").trim();
    if (!raw) {
        const familyDefault = resolveAutodlH3VideoSettingDefaults(model).vquality;
        if (familyDefault) {
            // 空画质：族默认再按画幅掰一次方向（族默认已是横时与 16:9 一致，竖屏画幅则改竖）。
            if (size) return normalizeAutodlH3Resolution(familyDefault, model, size);
            if (options.includes(familyDefault)) return familyDefault;
        }
    }
    if (options.includes(raw)) {
        // 已是合法枚举，但仍可用画幅纠正横竖（`768p竖` + `16:9` → `768p横`）。
        if (!size) return raw;
        const want = pickOrientation(size);
        const prefix = optionPrefix(raw);
        if (want === "横" && /竖$/.test(prefix)) {
            const flipped = options.find((item) => optionPrefix(item) === prefix.replace(/竖$/, "横"));
            if (flipped) return flipped;
        }
        if (want === "竖" && /横$/.test(prefix)) {
            const flipped = options.find((item) => optionPrefix(item) === prefix.replace(/横$/, "竖"));
            if (flipped) return flipped;
        }
        return raw;
    }

    // Short forms / legacy values → workflow-specific enum label.
    // 把画幅拼进判据：`720` + `16:9` → 横；单看 `720` 会落到默认竖。
    let remapped = [raw, size].filter(Boolean).join(" ");
    if (prefer1088) {
        remapped = remapped.replace(/1080p/gi, "1088p");
    } else {
        remapped = remapped.replace(/1088p/gi, "1080p");
    }
    remapped = remapped.replace(/2k/gi, "1440p");

    if (options.includes(raw)) return raw;
    const prefixHit = options.find((item) => optionPrefix(item) === raw || optionPrefix(item) === optionPrefix(raw));
    if (prefixHit) return prefixHit;

    const orientation = pickOrientation(remapped);
    const tier = pickTier(raw.toLowerCase() || remapped.toLowerCase(), prefer1088);
    const candidate = orientation === "(1:1)" ? `${tier}p(1:1)` : `${tier}p${orientation}`;
    return clampToOptions(candidate, options, prefer1088);
}

/** Short label for UI pills (strip trailing pixel size). */
export function autodlH3ResolutionDisplay(value: string, model = ""): string {
    return optionPrefix(normalizeAutodlH3Resolution(value, model));
}

/** Clamp to AutoDL integer `duration` seconds for the workflow. */
export function normalizeAutodlH3Duration(value: string, model = ""): string {
    const max = autodlH3DurationMax(model);
    const raw = String(value ?? "").trim();
    if (!raw) {
        const familyDefault = resolveAutodlH3VideoSettingDefaults(model).videoSeconds;
        if (familyDefault) return normalizeAutodlH3Duration(familyDefault, model);
        return String(H3_DURATION_DEFAULT);
    }
    const numeric = Math.round(Number(raw));
    if (!Number.isFinite(numeric)) return String(H3_DURATION_DEFAULT);
    return String(Math.min(max, Math.max(H3_DURATION_MIN, numeric)));
}

/** Integer seconds for API body.duration (AutoDL ComfyUI). */
export function autodlH3DurationSeconds(value: string, model = ""): number {
    return Number(normalizeAutodlH3Duration(value, model));
}

export function autodlH3DurationOptions(model = ""): number[] {
    const max = autodlH3DurationMax(model);
    return Array.from({ length: max - H3_DURATION_MIN + 1 }, (_, index) => H3_DURATION_MIN + index);
}

export function autodlH3ResolutionLabel(value: string, model = ""): string {
    return autodlH3ResolutionDisplay(value, model);
}
