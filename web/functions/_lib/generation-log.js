/**
 * 普通会员生成记录。只记谁、什么时间、用了哪个模型，不碰积分账本。
 * 每条记录单独保存；用户索引只保存最近 200 个编号。
 */

const USER_PREFIX = "generation-log:user:v2:";
const ENTRY_PREFIX = "generation-log:entry:v1:";
const LEGACY_USER_PREFIX = "generation-log:user:v1:";
const USER_LIMIT = 200;
const ENTRY_TTL_SECONDS = 180 * 24 * 60 * 60;

function clean(value, limit = 160) {
    return String(value || "").trim().slice(0, limit);
}

function normalizeEntry(raw) {
    if (!raw || typeof raw !== "object") return null;
    const id = clean(raw.id, 80);
    const userId = clean(raw.userId, 80);
    const createdAt = Number(raw.createdAt) || 0;
    const model = clean(raw.model, 180);
    if (!id || !userId || !createdAt || !model) return null;
    const kind = ["image", "video", "audio", "text", "update"].includes(raw.kind) ? raw.kind : "image";
    return {
        id,
        userId,
        username: clean(raw.username, 80),
        model,
        kind,
        createdAt,
    };
}

function rememberIndex(indexes, entry) {
    const current = indexes.get(entry.userId) || [];
    const next = current.filter((item) => item.id !== entry.id);
    next.push({ id: entry.id, createdAt: entry.createdAt });
    next.sort((left, right) => left.createdAt - right.createdAt);
    indexes.set(entry.userId, next.slice(-USER_LIMIT));
}

export function createGenerationLog(kv) {
    const memory = [];
    const indexes = new Map();
    let chain = Promise.resolve();
    const enqueue = (task) => {
        const run = chain.then(task, task);
        chain = run.then(() => undefined, () => undefined);
        return run;
    };
    const readIndex = async (userId) => {
        const saved = await kv.get(`${USER_PREFIX}${userId}`, "json");
        const items = Array.isArray(saved) ? saved : [];
        return items
            .map((item) => ({ id: clean(item?.id, 80), createdAt: Number(item?.createdAt) || 0 }))
            .filter((item) => item.id && item.createdAt)
            .sort((left, right) => left.createdAt - right.createdAt)
            .slice(-USER_LIMIT);
    };
    const readLegacyEntries = async (userId) => {
        const saved = await kv.get(`${LEGACY_USER_PREFIX}${userId}`, "json");
        return (Array.isArray(saved) ? saved : []).map(normalizeEntry).filter(Boolean);
    };
    return {
        async append(raw) {
            const entry = normalizeEntry(raw);
            if (!entry) return;
            if (!kv) {
                if (!memory.some((item) => item.id === entry.id)) memory.push(entry);
                rememberIndex(indexes, entry);
                return;
            }
            // 记录本体独占一个键。批量请求即使分到不同进程，也不能互相覆盖内容。
            await kv.put(`${ENTRY_PREFIX}${entry.id}`, JSON.stringify(entry), { expirationTtl: ENTRY_TTL_SECONDS });
            await enqueue(async () => {
                const writeIndex = async (items) => {
                    const unique = [];
                    for (const item of items) {
                        if (!item?.id || unique.some((saved) => saved.id === item.id)) continue;
                        unique.push({ id: item.id, createdAt: Number(item.createdAt) || 0 });
                    }
                    unique.sort((left, right) => left.createdAt - right.createdAt);
                    const next = unique.slice(-USER_LIMIT);
                    await kv.put(`${USER_PREFIX}${entry.userId}`, JSON.stringify(next));
                    return next;
                };
                let index = await readIndex(entry.userId);
                const legacy = index.length ? [] : await readLegacyEntries(entry.userId);
                for (const item of legacy) {
                    await kv.put(`${ENTRY_PREFIX}${item.id}`, JSON.stringify(item), { expirationTtl: ENTRY_TTL_SECONDS });
                    index.push({ id: item.id, createdAt: item.createdAt });
                }
                index.push({ id: entry.id, createdAt: entry.createdAt });
                let next = await writeIndex(index);
                // 不同进程会同时读到旧索引。写回后必须再读一次，把期间新增的编号并回来。
                for (let attempt = 0; attempt < 4; attempt += 1) {
                    const saved = await readIndex(entry.userId);
                    if (saved.some((item) => item.id === entry.id) && next.every((item) => saved.some((existing) => existing.id === item.id))) return;
                    next = await writeIndex([...saved, ...next, { id: entry.id, createdAt: entry.createdAt }]);
                }
            });
        },
        async list(userId) {
            const target = clean(userId, 80);
            if (!target) return [];
            if (!kv) {
                const index = indexes.get(target) || [];
                return index
                    .slice(-USER_LIMIT)
                    .reverse()
                    .map((item) => memory.find((entry) => entry.id === item.id))
                    .filter(Boolean);
            }
            let index = await readIndex(target);
            if (!index.length) {
                const legacy = await readLegacyEntries(target);
                await Promise.all(legacy.map((item) => kv.put(`${ENTRY_PREFIX}${item.id}`, JSON.stringify(item), { expirationTtl: ENTRY_TTL_SECONDS })));
                index = legacy.map((item) => ({ id: item.id, createdAt: item.createdAt }));
                if (index.length) await kv.put(`${USER_PREFIX}${target}`, JSON.stringify(index.slice(-USER_LIMIT)));
            }
            const selected = index.slice(-USER_LIMIT).reverse();
            const entries = await Promise.all(selected.map(async (item) => normalizeEntry(await kv.get(`${ENTRY_PREFIX}${item.id}`, "json"))));
            return entries.filter(Boolean);
        },
    };
}
