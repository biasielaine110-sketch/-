/**
 * Cursor Agent / Composer 常在最终答案前塞一串英文「步骤摘要」：
 *
 *   **Preserved structural integrity**
 *
 *   Maintained strict adherence to …
 *
 * 画布对话会把这些 text 块原样拼进回复，用户看到「每次对话后带一堆英文」。
 * 这里只剥这类进度腔，不动正常中英文混排正文。
 */

const AB_SHOT_ANCHOR = /^\s*subject_definitions\s*:/im;
const BOLD_TITLE_LINE = /^\*\*[^*\n]{2,120}\*\*\s*$/;
/** Composer 步骤摘要正文：过去式开头的说明句（Maintained / Evaluated / Aligned…）。 */
const ENGLISH_PROGRESS_SENTENCE =
    /^(?:Maintained|Evaluated|Aligned|Analyzed|Mapped|Incorporated|Appended|Verified|Reviewed|Integrated|Preserved|Ensured|Updated|Fixed|Resolved|Checked|Confirmed|Processed|Applied|Refactored|Implemented|Adjusted|Compared|Validated|Replaced|Cross-checked)\b/i;

function latinLetterCount(text: string) {
    return (String(text || "").match(/[A-Za-z]/g) || []).length;
}

function cjkCount(text: string) {
    return (String(text || "").match(/[\u4e00-\u9fff]/g) || []).length;
}

/** 整段是否「几乎全是英文步骤摘要」。 */
export function looksLikeAgentEnglishProgress(text: string) {
    const raw = String(text || "").trim();
    if (!raw) return false;
    const lines = raw.split(/\n/).map((line) => line.trim()).filter(Boolean);
    const boldTitles = lines.filter((line) => BOLD_TITLE_LINE.test(line)).length;
    const progressSentences = lines.filter((line) => ENGLISH_PROGRESS_SENTENCE.test(line)).length;
    const latin = latinLetterCount(raw);
    const cjk = cjkCount(raw);
    if (boldTitles >= 2 && progressSentences >= 1 && latin > cjk * 3) return true;
    if (boldTitles >= 1 && progressSentences >= 2 && latin > cjk * 2) return true;
    // 没有加粗标题、但连续多段英文进度句
    if (progressSentences >= 3 && latin > 80 && latin > cjk * 4) return true;
    return false;
}

function stripThinkTags(text: string) {
    return String(text || "")
        .replace(/<think\b[^>]*>[\s\S]*?<\/think>/gi, "")
        .replace(/<\/?think\b[^>]*>/gi, "");
}

/** 从开头连续剥掉 `**Title**` + 英文进度段。 */
function stripLeadingEnglishProgressBlocks(text: string) {
    let rest = String(text || "").replace(/^\uFEFF/, "");
    for (let guard = 0; guard < 40; guard += 1) {
        const match = rest.match(/^\s*(\*\*[^*\n]{2,120}\*\*)\s*\n+(\S[\s\S]*?)(?=\n\s*\*\*[^*\n]+\*\*\s*\n|\n\s*subject_definitions\s*:|\s*$)/i);
        if (!match) break;
        const body = String(match[2] || "").trim();
        // 正文段必须像英文进度句，否则可能是用户/模型正常的加粗标题，别误删。
        if (!ENGLISH_PROGRESS_SENTENCE.test(body) && !looksLikeAgentEnglishProgress(`${match[1]}\n\n${body}`)) {
            break;
        }
        rest = rest.slice(match[0].length);
    }
    return rest;
}

/**
 * 剥 Cursor Agent 英文进度摘要；若其后是 AB 镜 `subject_definitions:`，从该锚点起保留。
 */
export function stripAgentProgressEnglish(text: string) {
    let t = stripThinkTags(String(text || ""));
    if (!t.trim()) return "";

    const ab = t.search(AB_SHOT_ANCHOR);
    if (ab > 0) {
        const preamble = t.slice(0, ab);
        if (looksLikeAgentEnglishProgress(preamble) || /^\s*(\*\*[^*\n]+\*\*\s*\n+)/.test(preamble)) {
            return t.slice(ab).replace(/^\s+/, "");
        }
    }

    t = stripLeadingEnglishProgressBlocks(t);
    // 剥完若整段仍是纯进度摘要，直接清空（避免对话里只剩英文小标题）。
    if (looksLikeAgentEnglishProgress(t)) return "";
    return t.replace(/^\s+/, "");
}
