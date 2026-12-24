/**
 * 普通会员生成记录。只记谁、什么时间、用了哪个模型，不碰积分账本。
 * 每个会员单独保存最近 200 条，打开弹窗只读这一份。
 */

const USER_PREFIX = "generation-log:user:v1:";
const USER_LIMIT = 200;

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

export function createGenerationLog(kv) {
    const memory = [];
    return {
        async append(raw) {
            const entry = normalizeEntry(raw);
            if (!entry) return;
            if (!kv) {
                memory.push(entry);
                const kept = memory.filter((item) => item.userId === entry.userId).slice(-USER_LIMIT);
                for (let index = memory.length - 1; index >= 0; index -= 1) {
                    if (memory[index].userId === entry.userId) memory.splice(index, 1);
                }
                memory.push(...kept);
                return;
            }
            const key = `${USER_PREFIX}${entry.userId}`;
            const current = await kv.get(key, "json");
            const items = Array.isArray(current) ? current.map(normalizeEntry).filter(Boolean) : [];
            items.push(entry);
            await kv.put(key, JSON.stringify(items.slice(-USER_LIMIT)));
        },
        async list(userId) {
            const target = clean(userId, 80);
            if (!target) return [];
            if (!kv) return memory.filter((item) => item.userId === target).slice(-USER_LIMIT).reverse();
            const current = await kv.get(`${USER_PREFIX}${target}`, "json");
            return (Array.isArray(current) ? current : []).map(normalizeEntry).filter(Boolean).slice(-USER_LIMIT).reverse();
        },
    };
}
