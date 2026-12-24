/**
 * 普通会员生成记录。只记谁、什么时间、用了哪个模型，不碰积分账本。
 * 每条记录独占一个键。列表按用户前缀直接列举，不再维护会被并发覆盖的共享索引。
 */

const ENTRY_PREFIX = "generation-log:entry:v1:";
const USER_ENTRY_PREFIX = "generation-log:user-entry:v1:";
const LEGACY_USER_PREFIX = "generation-log:user:v1:";
const SHARED_INDEX_PREFIX = "generation-log:user:v2:";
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

function userEntryKey(userId, createdAt, id) {
    const stamp = String(Math.max(0, Number(createdAt) || 0)).padStart(16, "0");
    return `${USER_ENTRY_PREFIX}${userId}:${stamp}:${id}`;
}

function remember(entries, entry) {
    const index = entries.findIndex((item) => item.id === entry.id);
    if (index >= 0) entries[index] = entry;
    else entries.push(entry);
}

async function listByPrefix(kv, prefix) {
    if (!kv || typeof kv.list !== "function") return [];
    const keys = [];
    let cursor;
    do {
        const page = await kv.list({ prefix, cursor, limit: 1000 });
        for (const item of page?.keys || []) {
            if (item?.name) keys.push(item.name);
        }
        cursor = page?.list_complete ? undefined : page?.cursor;
    } while (cursor);
    return keys;
}

export function createGenerationLog(kv) {
    const memory = [];
    const readLegacyEntries = async (userId) => {
        if (!kv) return [];
        const [legacy, indexed] = await Promise.all([
            kv.get(`${LEGACY_USER_PREFIX}${userId}`, "json"),
            kv.get(`${SHARED_INDEX_PREFIX}${userId}`, "json"),
        ]);
        const entries = (Array.isArray(legacy) ? legacy : []).map(normalizeEntry).filter(Boolean);
        const indexIds = (Array.isArray(indexed) ? indexed : [])
            .map((item) => clean(item?.id, 80))
            .filter(Boolean);
        const indexedEntries = await Promise.all(indexIds.map(async (id) => normalizeEntry(await kv.get(`${ENTRY_PREFIX}${id}`, "json"))));
        for (const entry of indexedEntries) {
            if (entry?.userId === userId) remember(entries, entry);
        }
        return entries;
    };
    const readListedEntries = async (userId) => {
        const names = await listByPrefix(kv, `${USER_ENTRY_PREFIX}${userId}:`);
        const selected = names.slice(-USER_LIMIT);
        const entries = await Promise.all(selected.map(async (name) => normalizeEntry(await kv.get(name, "json"))));
        return entries.filter((entry) => entry?.userId === userId);
    };
    return {
        async append(raw) {
            const entry = normalizeEntry(raw);
            if (!entry) return;
            if (!kv) {
                remember(memory, entry);
                return;
            }
            // 同一条记录写到两个独立键。任意一个成功，列表都能找到；没有共享索引可被覆盖。
            const payload = JSON.stringify(entry);
            const options = { expirationTtl: ENTRY_TTL_SECONDS };
            await Promise.all([
                kv.put(`${ENTRY_PREFIX}${entry.id}`, payload, options),
                kv.put(userEntryKey(entry.userId, entry.createdAt, entry.id), payload, options),
            ]);
        },
        async list(userId) {
            const target = clean(userId, 80);
            if (!target) return [];
            if (!kv) {
                return memory
                    .filter((entry) => entry.userId === target)
                    .sort((left, right) => left.createdAt - right.createdAt)
                    .slice(-USER_LIMIT)
                    .reverse();
            }
            const [listed, legacy] = await Promise.all([
                readListedEntries(target),
                readLegacyEntries(target),
            ]);
            const merged = [];
            for (const entry of [...listed, ...legacy]) remember(merged, entry);
            merged.sort((left, right) => left.createdAt - right.createdAt);
            const selected = merged.slice(-USER_LIMIT);
            await Promise.all(selected.map((entry) => kv.put(
                userEntryKey(entry.userId, entry.createdAt, entry.id),
                JSON.stringify(entry),
                { expirationTtl: ENTRY_TTL_SECONDS },
            )));
            return selected.slice().reverse();
        },
    };
}
