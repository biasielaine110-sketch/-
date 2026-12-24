/**
 * 视频时长规格：解析渠道手填 / 目录时长，并给出默认值、输入校验与提交校验。
 *
 * 单独成文件，避免 `video.ts` 为了提交前校验去引用会再导入 `video.ts` 的模块。
 */

export type VideoDurationSpec = {
    raw: string;
    min: number;
    max: number;
    choices: number[];
};

export function parseVideoDurationSpec(raw: unknown): VideoDurationSpec {
    const text = String(raw || "").trim();
    const empty = { raw: text, min: 0, max: 0, choices: [] as number[] };
    if (!text) return empty;
    const listed = text
        .split(/[,，/|]/)
        .map((item) => Math.round(Number(String(item).replace(/s$/i, "").trim())))
        .filter((item) => Number.isFinite(item) && item > 0);
    if (listed.length > 1 || (listed.length === 1 && /[,，/|]/.test(text))) {
        const choices = Array.from(new Set(listed)).sort((a, b) => a - b);
        return { raw: text, min: choices[0], max: choices[choices.length - 1], choices };
    }
    const range = text.match(/(\d+)\s*[–\-~～到至]\s*(\d+)/);
    if (range) {
        const min = Math.max(1, Math.round(Number(range[1])));
        const max = Math.max(min, Math.round(Number(range[2])));
        return { raw: text, min, max, choices: [] };
    }
    const single = text.match(/(\d+)/);
    if (single) {
        const value = Math.max(1, Math.round(Number(single[1])));
        return { raw: text, min: value, max: value, choices: [value] };
    }
    return empty;
}

export function normalizeVideoDurationResolutionKey(value: unknown) {
    const raw = String(value || "")
        .trim()
        .toLowerCase()
        .replace(/\s+/g, "");
    if (!raw) return "";
    if (raw === "1k" || raw === "2k" || raw === "3k" || raw === "4k") return raw;
    const numbered = raw.match(/^(\d{3,4})p?$/);
    if (numbered) return `${numbered[1]}p`;
    return raw;
}

export function durationForVideoResolution(info: { duration?: string; durationByResolution?: Record<string, string> }, resolution?: string) {
    const key = normalizeVideoDurationResolutionKey(resolution);
    const specific = key ? String(info.durationByResolution?.[key] || "").trim() : "";
    if (specific) return specific;
    if (key) {
        for (const [item, value] of Object.entries(info.durationByResolution || {})) {
            if (normalizeVideoDurationResolutionKey(item) === key && String(value || "").trim()) return String(value).trim();
        }
    }
    return String(info.duration || "").trim();
}

export function videoDurationSpecHasBounds(spec: VideoDurationSpec) {
    return Boolean(spec.choices.length || spec.min > 0 || spec.max > 0);
}

export function defaultVideoSecondsForSpec(spec: VideoDurationSpec, fallbackMax = 30) {
    if (spec.choices.length) return spec.choices[spec.choices.length - 1];
    if (spec.max > 0) return spec.max;
    return fallbackMax;
}

export function videoSecondsInSpec(value: unknown, spec: VideoDurationSpec) {
    const seconds = Math.round(Number(value));
    if (!Number.isFinite(seconds) || seconds <= 0) return false;
    if (spec.choices.length) return spec.choices.includes(seconds);
    if (spec.min > 0 && spec.max > 0) return seconds >= spec.min && seconds <= spec.max;
    if (spec.min > 0) return seconds >= spec.min;
    if (spec.max > 0) return seconds <= spec.max;
    return seconds >= 1;
}

/** 输入过程允许前缀（30–45 时可先打 `3`），完整数字必须落在规格内。 */
export function typedVideoSecondsAllowed(raw: unknown, spec: VideoDurationSpec, fallbackMin = 1, fallbackMax = 30) {
    const text = String(raw ?? "").trim();
    if (!text) return true;
    if (!/^\d+$/.test(text)) return false;
    if (spec.choices.length) return spec.choices.some((choice) => String(choice).startsWith(text));
    const min = spec.min > 0 ? spec.min : fallbackMin;
    const max = spec.max > 0 ? spec.max : fallbackMax;
    if (!(min > 0 && max >= min)) return true;
    for (let value = min; value <= max; value += 1) {
        if (String(value).startsWith(text)) return true;
    }
    return false;
}

/**
 * 把想要的成片秒数适配到模型时长规格。
 * 连续区间内原样保留；超出上限收到最长秒数；低于下限抬到最短秒数。
 * 离散档位不在名单里时，收到最近的合法档（超出上限则用最长档）。
 */
export function adaptVideoSecondsToSpec(desired: unknown, spec: VideoDurationSpec, fallbackMax = 30) {
    const parsed = Math.round(Number(desired));
    const seconds = Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
    const fallback = defaultVideoSecondsForSpec(spec, fallbackMax);
    if (!videoDurationSpecHasBounds(spec)) return seconds || fallback;
    if (spec.choices.length) {
        const value = seconds || fallback;
        if (spec.choices.includes(value)) return value;
        if (value >= spec.max) return spec.max;
        if (value <= spec.min) return spec.min;
        return spec.choices.reduce((best, choice) => (Math.abs(choice - value) < Math.abs(best - value) ? choice : best), spec.choices[0]);
    }
    const min = spec.min > 0 ? spec.min : 1;
    const max = spec.max > 0 ? spec.max : fallbackMax;
    const value = seconds || fallback;
    return Math.max(min, Math.min(max, value));
}

export function reconcileVideoSeconds(raw: unknown, spec: VideoDurationSpec, fallbackMax = 30) {
    const text = String(raw ?? "").trim();
    const fallback = String(defaultVideoSecondsForSpec(spec, fallbackMax));
    if (!text) return fallback;
    if (videoSecondsInSpec(text, spec)) return String(Math.round(Number(text)));
    if (typedVideoSecondsAllowed(text, spec, spec.min || 1, spec.max || fallbackMax)) return text;
    return fallback;
}

export function durationPillsFromRange(min: number, max: number) {
    if (!(min > 0) || !(max >= min)) return [] as number[];
    if (min === max) return [min];
    const span = max - min;
    // 4–45 这类连续区间需要一组可点的固定秒数，不能只留手动输入。
    // 跨度越大步长越大，同时保证首尾都在，按钮数量控制在大约十个以内。
    const step = span > 60 ? 10 : span > 24 ? 5 : span > 12 ? 2 : 1;
    const pills: number[] = [];
    for (let value = min; value <= max; value += step) pills.push(value);
    if (pills[pills.length - 1] !== max) pills.push(max);
    return pills;
}

export function videoDurationRangeMessage(spec: VideoDurationSpec) {
    if (spec.choices.length) return `视频时长必须是 ${spec.choices.join(" / ")} 秒`;
    if (spec.min > 0 && spec.max > 0) return `视频时长必须在 ${spec.min}-${spec.max} 秒范围内`;
    if (spec.min > 0) return `视频时长不能小于 ${spec.min} 秒`;
    if (spec.max > 0) return `视频时长不能大于 ${spec.max} 秒`;
    return "视频时长不在模型允许范围内";
}
