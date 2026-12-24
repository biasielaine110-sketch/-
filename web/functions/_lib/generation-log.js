/**
 * 普通会员生成记录。只记谁、什么时间、用了哪个模型，不碰积分账本。
 * 每条记录单独存放，打开列表只读索引，避免一份大账本把弹窗卡住。
 */

const INDEX_KEY = "generation-log:index:v1";
const ENTRY_PREFIX = "generation-log:entry:v1:";
const INDEX_LIMIT = 1000;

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
    const kind = ["image", "video", "audio", "text"].includes(raw.kind) ? raw.kind : "image";
    return {
        id,
        userId,
        username: clean(raw.username, 80),
        model,
        kind,
        createdAt,
    };
}

export function createGenerationLog(kv) {
    const memory = [];
    return {
        async append(raw) {
            const entry = normalizeEntry(raw);
            if (!entry) return;
            if (!kv) {
                memory.push(entry);
                if (memory.length > INDEX_LIMIT) memory.splice(0, memory.length - INDEX_LIMIT);
                return;
            }
            await kv.put(`${ENTRY_PREFIX}${entry.id}`, JSON.stringify(entry));
            const current = await kv.get(INDEX_KEY, "json");
            const index = Array.isArray(current) ? current : [];
            index.push({ id: entry.id, userId: entry.userId, createdAt: entry.createdAt });
            await kv.put(INDEX_KEY, JSON.stringify(index.slice(-INDEX_LIMIT)));
        },
        async list(userId) {
            const target = clean(userId, 80);
            if (!target) return [];
            if (!kv) return memory.filter((item) => item.userId === target).slice(-200).reverse();
            const current = await kv.get(INDEX_KEY, "json");
            const ids = (Array.isArray(current) ? current : [])
                .filter((item) => item && item.userId === target && item.id)
                .slice(-200)
                .reverse();
            const entries = await Promise.all(ids.map(async (item) => normalizeEntry(await kv.get(`${ENTRY_PREFIX}${item.id}`, "json"))));
            return entries.filter(Boolean);
        },
    };
}
