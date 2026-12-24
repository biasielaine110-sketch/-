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
    let chain = Promise.resolve();
    const enqueue = (task) => {
        const run = chain.then(task, task);
        chain = run.then(() => undefined, () => undefined);
        return run;
    };
    const readItems = async (key) => {
        const current = await kv.get(key, "json");
        return (Array.isArray(current) ? current : []).map(normalizeEntry).filter(Boolean);
    };
    return {
        async append(raw) {
            const entry = normalizeEntry(raw);
            if (!entry) return;
            // 批量生成会同时上报多条。同一用户必须串行合并，不能让后写入的旧快照盖掉先记下的任务。
            await enqueue(async () => {
                if (!kv) {
                    if (!memory.some((item) => item.id === entry.id)) memory.push(entry);
                    const kept = memory.filter((item) => item.userId === entry.userId).slice(-USER_LIMIT);
                    for (let index = memory.length - 1; index >= 0; index -= 1) {
                        if (memory[index].userId === entry.userId) memory.splice(index, 1);
                    }
                    memory.push(...kept);
                    return;
                }
                const key = `${USER_PREFIX}${entry.userId}`;
                const items = await readItems(key);
                if (!items.some((item) => item.id === entry.id)) items.push(entry);
                const next = items.slice(-USER_LIMIT);
                await kv.put(key, JSON.stringify(next));
                const saved = await readItems(key);
                if (saved.some((item) => item.id === entry.id)) return;
                const merged = [...saved];
                for (const item of next) {
                    if (!merged.some((existing) => existing.id === item.id)) merged.push(item);
                }
                merged.sort((left, right) => left.createdAt - right.createdAt);
                await kv.put(key, JSON.stringify(merged.slice(-USER_LIMIT)));
            });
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
