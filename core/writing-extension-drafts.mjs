import { AppError, hash, stamp, uid } from './io.mjs';

export function writingExtensionInput({ title, kind, text }) {
  title = typeof title === 'string' ? title.trim() : '';
  if (!title || title.length > 90 || /[\0\r\n]/u.test(title) || !['rule', 'skill', 'mcp'].includes(kind) ||
      typeof text !== 'string' || !text.trim() || text.length > 30000 || text.includes('\0')) {
    throw new AppError('VALIDATION', '请输入扩展名称及 3 万字符以内的 Markdown 内容');
  }
  return { title, kind, text: text.trim() };
}

export const writingExtensionDraftMethods = {
  listWritingExtensionDrafts() {
    return [...(this.project.writingExtensionDrafts || [])].sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  },
  async readWritingExtensionDraft({ id }) {
    const entry = (this.project.writingExtensionDrafts || []).find(row => row.id === id);
    if (!entry) throw new AppError('NOT_FOUND', '此作品中没有这份扩展草案');
    const bytes = await this.store.read(entry.path);
    if (!bytes || hash(bytes) !== entry.hash) throw new AppError('CONFLICT', '扩展草案已有外部变更，请打开本地原稿核对');
    return { ...entry, text: bytes.toString('utf8') };
  },
  async saveWritingExtensionDraft(input, onSaved = () => []) {
    const { id, expectedHash } = input;
    const { title, kind, text } = writingExtensionInput(input);
    const previous = id ? await this.readWritingExtensionDraft({ id }) : null;
    if (previous && expectedHash !== previous.hash) throw new AppError('CONFLICT', '草案已变更，请重新打开');
    const collection = this.project.writingExtensionDrafts || [];
    if (collection.some(row => row.id !== id && row.kind === kind && row.title === title)) throw new AppError('CONFLICT', '本作品已保存同名扩展');
    if (!previous && collection.length >= 100) throw new AppError('INPUT_LIMIT', '本作品已保存 100 项自定义扩展');
    const draftId = previous?.id || uid('extension_draft');
    const path = previous?.path || `_创作管理/写作扩展/草案/${draftId}.md`;
    const bytes = Buffer.from(text, 'utf8');
    const entry = { id: draftId, workId: this.project.id, title, kind, path, hash: hash(bytes),
      enabled: false, updated_at: stamp() };
    const next = structuredClone(this.project);
    next.writingExtensionDrafts = [...(next.writingExtensionDrafts || []).filter(row => row.id !== draftId), entry];
    await this.commit('保存写作扩展', [{ path, bytes, expectedHash: previous?.hash || null }, ...onSaved(entry)], next);
    return { ...entry, text };
  },
  async setWritingExtensionEnabled({ id, enabled, expectedHash }) {
    if (this.controllers.size) throw new AppError('BUSY', '请等这轮创作结束后调整扩展');
    if (typeof enabled !== 'boolean') throw new AppError('VALIDATION', '请选择扩展状态');
    const entry = await this.readWritingExtensionDraft({ id });
    if(expectedHash&&expectedHash!==entry.hash)throw new AppError('CONFLICT','扩展版本已变化，请重新查看原文。');
    if (entry.kind === 'mcp') throw new AppError('VALIDATION', '这份文件是接口草案，运行工具需要完成独立接入');
    const next = structuredClone(this.project);
    if (enabled && entry.kind === 'rule' && next.writingExtensionDrafts.filter(row => row.enabled && row.kind === 'rule' && row.id !== id).length >= 4) {
      throw new AppError('INPUT_LIMIT', '每部作品可同时启用 4 份自定义规则，请先停用已不用的规则');
    }
    next.writingExtensionDrafts.find(row => row.id === id).enabled = enabled;
    await this.commit(enabled ? '启用写作扩展' : '停用写作扩展', [], next);
    return this.listWritingExtensionDrafts();
  },
};
