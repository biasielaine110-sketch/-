/**
 * 部分模型（Cursor Agent / Composer / 部分 Gemini 中转）会在最终答案前塞英文「步骤摘要」：
 *
 *   **Responded to greeting**
 *
 *   Acknowledged the introductory hello and prepared to assist…
 *
 *   你好！有什么我可以帮你的？
 *
 * 画布对话必须剥掉这类进度腔，只留真正回复。
 */

const AB_SHOT_ANCHOR = /^\s*subject_definitions\s*:/im;
const BOLD_TITLE_LINE = /^\*\*[^*\n]{2,120}\*\*\s*$/;

function latinLetterCount(text: string) {
    return (String(text || "").match(/[A-Za-z]/g) || []).length;
}

function cjkCount(text: string) {
    return (String(text || "").match(/[\u4e00-\u9fff]/g) || []).length;
}

function isBoldProgressTitle(line: string) {
    const raw = String(line || "").trim();
    if (!BOLD_TITLE_LINE.test(raw)) return false;
    const inner = raw.slice(2, -2).trim();
    // Title Case / 英文短语标题（Responded to greeting）；含中文的加粗不当进度标题。
    if (cjkCount(inner) > 0) return false;
    return latinLetterCount(inner) >= 4;
}

function isMostlyEnglishLine(line: string) {
    const raw = String(line || "").trim();
    if (!raw) return false;
    if (isBoldProgressTitle(raw)) return true;
    const latin = latinLetterCount(raw);
    const cjk = cjkCount(raw);
    if (cjk > 0 && cjk >= Math.max(1, Math.floor(latin / 3))) return false;
    return latin >= 8 && latin > cjk * 3;
}

/** 整段是否「几乎全是英文步骤摘要」。 */
export function looksLikeAgentEnglishProgress(text: string) {
    const raw = String(text || "").trim();
    if (!raw) return false;
    const lines = raw
        .split(/\n/)
        .map((line) => line.trim())
        .filter(Boolean);
    const boldTitles = lines.filter((line) => isBoldProgressTitle(line)).length;
    const englishLines = lines.filter((line) => isMostlyEnglishLine(line) && !isBoldProgressTitle(line)).length;
    const latin = latinLetterCount(raw);
    const cjk = cjkCount(raw);
    if (boldTitles >= 1 && englishLines >= 1 && latin > cjk * 2) return true;
    if (boldTitles >= 2 && latin > cjk * 3) return true;
    if (englishLines >= 2 && latin > 40 && latin > cjk * 3) return true;
    return false;
}

function stripThinkTags(text: string) {
    return String(text || "")
        .replace(/<think\b[^>]*>[\s\S]*?<\/think>/gi, "")
        .replace(/<\/?think\b[^>]*>/gi, "");
}

/**
 * 从开头按行剥掉连续的 `**Title**` + 英文进度段，遇到中文/正文行即停。
 */
function stripLeadingEnglishProgressBlocks(text: string) {
    const lines = String(text || "").replace(/^\uFEFF/, "").split("\n");
    let i = 0;
    while (i < lines.length && !lines[i].trim()) i += 1;
    if (i >= lines.length || !isBoldProgressTitle(lines[i])) return String(text || "");

    while (i < lines.length && isBoldProgressTitle(lines[i].trim())) {
        // 跳过标题
        i += 1;
        while (i < lines.length && !lines[i].trim()) i += 1;
        // 吞掉紧随其后的英文段落（可含空行）
        while (i < lines.length) {
            const trimmed = lines[i].trim();
            if (!trimmed) {
                i += 1;
                continue;
            }
            if (isBoldProgressTitle(trimmed)) break;
            if (!isMostlyEnglishLine(trimmed)) {
                // 正文（通常是中文）从这里开始
                while (i < lines.length && !lines[i].trim()) i += 1;
                return lines.slice(i).join("\n");
            }
            i += 1;
        }
    }

    while (i < lines.length && !lines[i].trim()) i += 1;
    if (i >= lines.length) return "";
    return lines.slice(i).join("\n");
}

/**
 * 剥模型英文进度摘要；AB 镜从 `subject_definitions:` 起保留。
 */
export function stripAgentProgressEnglish(text: string) {
    let t = stripThinkTags(String(text || ""));
    if (!t.trim()) return "";

    const ab = t.search(AB_SHOT_ANCHOR);
    if (ab > 0) {
        const preamble = t.slice(0, ab);
        if (looksLikeAgentEnglishProgress(preamble) || /^\s*\*\*[^*\n]+\*\*\s*$/m.test(preamble)) {
            return t.slice(ab).replace(/^\s+/, "");
        }
    }

    t = stripLeadingEnglishProgressBlocks(t);
    if (looksLikeAgentEnglishProgress(t) && cjkCount(t) === 0) return "";
    return t.replace(/^\s+/, "");
}

/** 包装 onDelta：流式过程中持续剥英文进度，避免界面先闪一截英文。 */
export function wrapOnDeltaStripAgentProgress(onDelta: (text: string) => void): (text: string) => void {
    return (text: string) => {
        const clean = stripAgentProgressEnglish(text);
        if (!clean.trim()) return;
        onDelta(clean);
    };
}
