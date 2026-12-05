/**
 * 对话输入草稿：画布用 visibleNodes 把屏外节点整棵卸掉，组件 useState 会一起丢。
 * 用模块级 Map 按 nodeId 保住草稿，移回视野 / 短时 grace 后重挂载仍能回填。
 */

const drafts = new Map<string, string>();

export function getChatDraft(nodeId: string): string {
    return drafts.get(nodeId) ?? "";
}

export function setChatDraft(nodeId: string, draft: string) {
    const value = String(draft ?? "");
    if (value) drafts.set(nodeId, value);
    else drafts.delete(nodeId);
}

export function clearChatDraft(nodeId: string) {
    drafts.delete(nodeId);
}
