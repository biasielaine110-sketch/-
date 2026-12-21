/**
 * 聚算 Hub 的 429 重试环。
 *
 * 为什么单独一层而不是塞进 `jusuanhub-media.ts`：那个文件是**纯逻辑**（探针直接喂 JSON、
 * 不碰 axios），重试要读 `error.response.headers`，属于收发层。放这里两边共用。
 *
 * 三条硬约束（改之前先想清楚）：
 *  ① **Idempotency-Key 由调用方生成一次**，环里只重发同一个 body/headers。
 *     每次重试换新 key 就有重复建单的风险 —— 两条都进队 = 白烧一次额度。
 *  ② **只重 429**（`isJusuanhubRetryableStatus`）。401/403/400 重试再多次也不会变。
 *  ③ 必须响应 `signal`：用户点了取消就立刻停，别在后台偷偷等 24 秒。
 */
import axios from "axios";
import {
    JUSUANHUB_RETRY_MAX_ATTEMPTS,
    explainJusuanhubErrorCode,
    isJusuanhubKeyFailoverStatus,
    isJusuanhubRetryableStatus,
    readJusuanhubErrorCode,
    readJusuanhubRetryAfterMs,
    resolveJusuanhubRetryDelayMs,
    summarizeJusuanhubKeyFailoverStatuses,
} from "./jusuanhub-media";

export interface JusuanhubRetryInfo {
    /** 1 起：这是第几次失败（第 1 次失败后才会重试）。 */
    attempt: number;
    status: number;
    waitMs: number;
}

export interface JusuanhubRetryOptions {
    signal?: AbortSignal;
    /** 总尝试次数（含首次）。默认 4，即首次 + 3 次重试。 */
    maxAttempts?: number;
    /**
     * 整条重试的**总时间预算**（毫秒）。到点就放弃，把真实 429 抛出去。
     * 为什么要这个：账户是「排队 10 条 / 同时跑 4 条」（unitsPerJob 8 与 6），一条视频约 2 分钟，
     * 排队满了之后 429 会持续很久 —— 只靠次数上限会让等待时间随退避指数膨胀到不可控。
     */
    deadlineMs?: number;
    /** 退避基数，默认 `JUSUANHUB_RETRY_BASE_DELAY_MS`。只有探针该改它（传 1 即毫秒级跑完）。 */
    baseDelayMs?: number;
    /**
     * 429 等待加随机抖动（门户 `/docs/video` 错误表：「按 Retry-After 加随机抖动后重试」）。
     * 在算出的等待上加 0～25% 的随机量，错开同一时刻撞车的多个提交。默认 false（等待可断言）。
     */
    jitter?: boolean;
    onRetry?: (info: JusuanhubRetryInfo) => void;
}

export async function runWithJusuanhubRetry<T>(run: () => Promise<T>, options: JusuanhubRetryOptions = {}): Promise<T> {
    const configured = Math.floor(Number(options.maxAttempts));
    const maxAttempts = Number.isFinite(configured) && configured > 0 ? configured : JUSUANHUB_RETRY_MAX_ATTEMPTS;
    const startedAt = Date.now();
    let lastError: unknown;
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
        if (options.signal?.aborted) throw new DOMException("Aborted", "AbortError");
        try {
            return await run();
        } catch (error) {
            lastError = error;
            // 用户主动取消 / 请求被 abort：不是限流，直接抛。
            if (axios.isCancel(error) || options.signal?.aborted) throw error;
            const isAxios = axios.isAxiosError(error);
            const status = isAxios ? Number(error.response?.status) || 0 : 0;
            if (!isJusuanhubRetryableStatus(status) || attempt >= maxAttempts) break;
            const retryAfterMs = readJusuanhubRetryAfterMs(isAxios ? error.response?.headers : undefined);
            let waitMs = resolveJusuanhubRetryDelayMs(attempt - 1, retryAfterMs, options.baseDelayMs);
            // 文档口径：429 重试要加随机抖动（Retry-After 越长抖动窗口越大，上限 +25%）。
            if (options.jitter && waitMs > 0) waitMs += Math.floor(Math.random() * Math.max(1, Math.floor(waitMs * 0.25)));
            // 总预算不够这一次等待了就别等：白等 24 秒再抛同一个 429 比立刻报错更糟。
            if (Number.isFinite(options.deadlineMs) && Date.now() + waitMs - startedAt > Number(options.deadlineMs)) break;
            options.onRetry?.({ attempt, status, waitMs });
            await sleep(waitMs, options.signal);
        }
    }
    // 把最后一次的真实错误抛出去（上层会把它翻成 `rateLimited` 文案），别包一层假错误。
    throw lastError;
}

export interface JusuanhubKeyFailoverOptions {
    signal?: AbortSignal;
    /** 每个 Key 自己的 429 重试次数（含首次）。多 Key 时默认 1：时间花在换账户上更划算。 */
    perKeyAttempts?: number;
    /** 每个 Key 自己的 429 等待预算。多 Key 时默认 0（不等待，直接换下一个）。 */
    perKeyDeadlineMs?: number;
    /**
     * **只配了 1 个 Key** 时用的重试预算 —— 就是旧的单 Key 行为（视频 6 次 / 图片 4 次）。
     * 多 Key 时忽略。不给 `singleKey` 才回落到 `perKeyAttempts` / `perKeyDeadlineMs`。
     */
    singleKey?: { maxAttempts?: number; deadlineMs?: number };
    /**
     * 「所有 Key 都被 429 挡回来」时的兜底：回到第一个 Key 做一次带退避的长等。
     * 这是单 Key 的旧行为 —— 多 Key 不该比单 Key 更容易失败（都排满时还是得等位）。
     */
    finalRetry?: { maxAttempts?: number; deadlineMs?: number };
    /** 退避基数，只有探针该改它（传 1 即毫秒级跑完）。 */
    baseDelayMs?: number;
    /** 429 等待加随机抖动（/docs/video 错误表口径），传给每一层重试。 */
    jitter?: boolean;
    onKeyFailover?: (info: { fromKey: string; toKey: string; status: number }) => void;
    /**
     * 🔴 计费代理模式（`shouldForceBillingProxy()`，2026-12-21）：普通用户的渠道来自目录脱敏，
     * 本地 `apiKey` / `apiKeys` 恒为空，真正的 Key 由服务端代理注入
     * （`authorizeProxyRequest` 按 host 匹配渠道，`emptyAuthHeader` 把空 `Bearer ` 换成渠道真 Key）。
     * 开启后空列表不再抛「no API key configured」，而是当作单把空 Key 照常发请求 ——
     * 不开就是普通用户还没发请求就被本地拦死（qwen-image-2.1 / minimax-h3 报障根因）。
     * 默认 false：探针与直连场景维持「没配 Key → 明确报错」的原契约。
     */
    billingProxyKeys?: boolean;
}

/**
 * 多 Key 排队试：随机顺序（`orderJusuanhubApiKeys` 洗好的列表），
 * 一个 Key 撞上「账户级」失败（401/402/403/422/429）就换下一个，直到成功或全部试完。
 *
 * 两条容易写错的地方：
 *  ① **缩略每一个 Key 的 429 预算**。单 Key 时那 30s/90s 的长等是为了「等队列腾位」；
 *     有备用 Key 时把 90 秒耗在一个排满的账户上毫无意义 —— 先花 1 秒试试别的账户。
 *     所以多 Key 时 `perKeyAttempts` 默认 1（不重试，失败就换），全部试完才走 `finalRetry` 长等。
 *  ② **Idempotency-Key 由调用方在环外生成一次**，换 Key 也复用它。每个账户的幂等空间独立，
 *     复用不会串单，反而能挡住「同一个逻辑提交被重复建单」。
 *  ③ **单 Key 的预算要单独给**（`singleKey`）。多 Key 缩预算是为了「先试别的账户」；
 *     只有一个 Key 时没得换，那 90 秒等队列腾位就是唯一出路，不能顺手把它也缩成 1 次。
 */
export async function runWithJusuanhubKeyFailover<T>(
    keys: readonly string[],
    run: (apiKey: string) => Promise<T>,
    options: JusuanhubKeyFailoverOptions = {},
): Promise<T> {
    const list = keys.map((key) => String(key || "").trim()).filter(Boolean);
    if (!list.length && !options.billingProxyKeys) throw new Error("Jusuanhub hub: no API key configured");
    // 计费代理模式：本地无 Key，交服务端注入。给一把哨兵 Key 占位走单 Key 链路
    // （run 回调用它覆盖 headers；服务端 emptyAuthHeader 会替换空 Bearer）。
    const effectiveKeys = list.length ? list : ["__billing_proxy__"];
    const multi = effectiveKeys.length > 1;
    let lastError: unknown;
    // 每把 Key 的失败状态码（触发换号的那次）。全挂时压成摘要挂在最后一个错误上，
    // 用户就能看到「12 把 Key 全部被拒（402×11、401×1）」而不是一句笼统的 402。
    const failoverStatuses: number[] = [];
    for (let index = 0; index < effectiveKeys.length; index += 1) {
        if (options.signal?.aborted) throw new DOMException("Aborted", "AbortError");
        try {
            return await runWithJusuanhubRetry(() => run(effectiveKeys[index]), {
                signal: options.signal,
                baseDelayMs: options.baseDelayMs,
                jitter: options.jitter,
                maxAttempts: multi
                    ? options.perKeyAttempts ?? 1
                    : options.singleKey?.maxAttempts ?? options.perKeyAttempts,
                deadlineMs: multi
                    ? options.perKeyDeadlineMs ?? 0
                    : options.singleKey?.deadlineMs ?? options.perKeyDeadlineMs,
            });
        } catch (error) {
            if (axios.isCancel(error) || options.signal?.aborted) throw error;
            lastError = error;
            const status = axios.isAxiosError(error) ? Number(error.response?.status) || 0 : 0;
            if (!isJusuanhubKeyFailoverStatus(status)) throw error;
            failoverStatuses.push(status);
            if (index < effectiveKeys.length - 1) options.onKeyFailover?.({ fromKey: effectiveKeys[index], toKey: effectiveKeys[index + 1], status });
        }
    }
    attachJusuanhubKeyFailoverSummary(lastError, failoverStatuses, effectiveKeys.length);
    // 全部 Key 都被账户级问题挡住。429 = 立即名额全满 → 兜底长等（多 Key 回第一个；单 Key 本来就在等）。
    // 🔴 按 /docs/video 错误表的唯一规定口径处理：「按 Retry-After 加随机抖动后，用**同一 Idempotency-Key**
    //    重试」（Idempotency-Key 由调用方环外生成一次，这里只重发）。**不带 overflow** ——
    //    闲时是账号能力（契约：「账号开放闲时额度时生效」），未开放闲时的账号带上一律 422
    //    （2026-11-22 两次实证：默认带、兜底带都让 429 变 422）。想要闲时排队，去门户 /keys
    //    给 Key 勾「立即名额满时自动转闲时」，上游服务端会自动转，画布无需任何改动。
    // 401/402/403/422 → 换谁都没用，直接把最后一个真实错误抛上去。
    const status = axios.isAxiosError(lastError) ? Number(lastError.response?.status) || 0 : 0;
    if (status === 429) {
        try {
            return await runWithJusuanhubRetry(() => run(effectiveKeys[0]), {
                signal: options.signal,
                baseDelayMs: options.baseDelayMs,
                jitter: options.jitter,
                maxAttempts: options.finalRetry?.maxAttempts,
                deadlineMs: options.finalRetry?.deadlineMs,
            });
        } catch (error) {
            // 长等也没等到位：把这次的真实错误连同「N 把全挂」的摘要一起抛上去。
            attachJusuanhubKeyFailoverSummary(error, failoverStatuses, effectiveKeys.length);
            throw error;
        }
    }
    throw lastError;
}

type JusuanhubAxiosErrorWithSummary = import("axios").AxiosError & { jusuanhubKeyFailoverSummary?: string };

/**
 * 把「N 把 Key 全部被拒（402×11、401×1）」挂到错误对象上。
 * 文案翻译层（`appendJusuanhubKeyFailoverSummary`）负责把它接进用户可见的错误信息。
 */
function attachJusuanhubKeyFailoverSummary(error: unknown, statuses: readonly number[], keyCount: number): void {
    if (!axios.isAxiosError(error)) return;
    const summary = summarizeJusuanhubKeyFailoverStatuses(statuses);
    if (!summary) return;
    (error as JusuanhubAxiosErrorWithSummary).jusuanhubKeyFailoverSummary = `${keyCount} 把 Key 全部被拒（${summary}）`;
}

/** 读出换 Key 摘要；没挂过（单 Key / 中途抛出）返回空串。 */
export function readJusuanhubKeyFailoverSummary(error: unknown): string {
    if (axios.isAxiosError(error)) {
        const summary = (error as JusuanhubAxiosErrorWithSummary).jusuanhubKeyFailoverSummary;
        if (typeof summary === "string" && summary.trim()) return summary.trim();
    }
    return "";
}

/**
 * 把摘要接在用户可见的错误文案后面：`上游返回 402…（12 把 Key 全部被拒（402×11、401×1））`。
 *
 * 🔴 账号级业务拒绝（并发名额满 `portal_user_media_quota_exceeded` / 素材拉不到 `source_fetch_failed`）
 * **不挂这句摘要**（2026-12-07）：这类失败换 Key 也是同一个账号同一个限额，挂上「12 把 Key 全部被拒」
 * 只会把用户引去查 Key 余额，而真因在 `describeJusuanhubUpstreamError` 的中文提示里。
 */
export function appendJusuanhubKeyFailoverSummary(error: unknown, text: string): string {
    const summary = readJusuanhubKeyFailoverSummary(error);
    if (!summary) return text;
    if (explainJusuanhubErrorCode(readJusuanhubErrorCode(error))) return text;
    return `${text}（${summary}）`;
}

function sleep(ms: number, signal?: AbortSignal) {    return new Promise<void>((resolve, reject) => {
        if (signal?.aborted) {
            reject(new DOMException("Aborted", "AbortError"));
            return;
        }
        const timer = setTimeout(() => {
            signal?.removeEventListener("abort", onAbort);
            resolve();
        }, Math.max(0, ms));
        function onAbort() {
            clearTimeout(timer);
            reject(new DOMException("Aborted", "AbortError"));
        }
        signal?.addEventListener("abort", onAbort, { once: true });
    });
}
