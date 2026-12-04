import fs from 'node:fs/promises';
import { AppError, decode, encode, hash, stamp } from './io.mjs';
import { isImportedTextPath } from './text-import.mjs';

const labels = { chapter: '正文', draft: '草稿', plan: '章纲 剧情设计', reference: '资料 文本', character: '人物档案', attachment: '地图' };
const pinned = doc => ({ documentId: doc.id, sourceHash: doc.hash, title: doc.title, path: doc.path, kind: doc.kind });
const lineText = value => value.replace(/\r\n?/gu, '\n');
const changePath = id => `_创作管理/草稿修改痕迹/${id}.json`;

function visibleDocuments(workspace) {
  const hidden = new Set(workspace.project.hiddenChapterMaterials || []);
  return workspace.documents.filter(doc => !doc.error && !doc.historical && !doc.generated && !hidden.has(doc.id));
}

export function workspaceFile(workspace, id) {
  return typeof id === 'string' ? visibleDocuments(workspace).find(doc => doc.id === id) : undefined;
}

function canArchive(workspace, doc) {
  return !doc.readOnly && (doc.kind === 'draft' || doc.kind === 'reference' && isImportedTextPath(doc.path)) &&
    !workspace.project.approvals.some(row => row.documentId === doc.id && row.status === 'active');
}

export function workspaceFileInfo(workspace, doc) {
  return { ...pinned(doc), chapter: doc.chapter, canEdit: doc.kind === 'draft' && !doc.readOnly,
    canArchive: canArchive(workspace, doc) };
}

export function findWorkspaceFiles(workspace, query) {
  const terms = String(query || '').trim().toLowerCase().normalize('NFKC').split(/\s+/u).filter(Boolean);
  if (!terms.length || terms.length > 8) return [];
  return visibleDocuments(workspace).filter(doc => {
    const chapter = doc.chapter ?? doc.draftChapterHint;
    const target = [doc.title, doc.path, labels[doc.kind], chapter && `第${chapter}章`].filter(Boolean).join(' ').toLowerCase().normalize('NFKC');
    return terms.every(term => target.includes(term));
  }).slice(0, 15).map(doc => workspaceFileInfo(workspace, doc));
}

const inventoryArchives = new Set(['_archive', '90-历史归档']);
const ignoredInventoryNames = new Set([...inventoryArchives, '80-工程与工具', '_小说管理程序',
  '_tools', 'node_modules', 'test-output']);
const materialFile = /\.(?:md|txt|docx?|rtf|odt|pdf|html?|svg|png|jpe?g|webp|csv|xlsx?)$/iu;
const readableMaterial = /\.(?:md|txt|svg|csv)$/iu;
const inventoryKey = value => process.platform === 'win32' ? value.toLowerCase() : value;
const ignoredInventoryName = name => name.startsWith('.') || ignoredInventoryNames.has(name.toLowerCase());
const managedInternals = new Set(['缓存', '共写', '共写输入', '创作任务', '历史', '草稿恢复', '草稿修改痕迹',
  '场景义务', '稿件核对', '关系', '记忆', '阶段讨论', '全书核对', '人物进展', '任务', '事件', '事件索引.md',
  '外部资料备份', '修订建议', '义务核对', '资料', '资料候选', 'project.json', 'workspace.lock']);

function materialPath(workspace, relative) {
  const normalized = typeof relative === 'string' ? relative.trim().replaceAll('\\', '/') : null;
  const parts = normalized === '' ? [] : normalized?.split('/');
  if (!parts || parts.some(part => !part || /[:<>?"|*\p{Cc}]/u.test(part) || part.endsWith('.') ||
      part.endsWith(' ') || ignoredInventoryName(part))) {
    throw new AppError('PATH', '请使用当前作品内的相对目录，留空可清点作品根目录。');
  }
  if (inventoryKey(parts[0] || '') === inventoryKey(workspace.store.management) &&
      managedInternals.has((parts[1] || '').toLowerCase())) {
    throw new AppError('PATH', '这是章间的内部存储。请通过工作台对应功能查看记录。');
  }
  return normalized;
}

async function actualMaterialPath(workspace, relative, directory) {
  const absolute = await workspace.store.resolve(relative);
  const stat = await fs.lstat(absolute);
  if (stat.isSymbolicLink() || !(directory ? stat.isDirectory() : stat.isFile()) ||
      inventoryKey(await fs.realpath(absolute)) !== inventoryKey(absolute)) {
    throw new AppError('PATH', '请选择作品内的实际资料路径。');
  }
  return { absolute, stat };
}

export async function listWorkspaceDirectory(workspace, { folder = '', offset = 0 } = {}) {
  if (!Number.isSafeInteger(offset) || offset < 0) throw new AppError('VALIDATION', '目录翻页位置无效。');
  const normalized = materialPath(workspace, folder);
  const prefix = normalized ? `${normalized}/` : '';
  const managedName = inventoryKey(workspace.store.management);
  const managementRoot = inventoryKey(normalized) === managedName;
  const docs = visibleDocuments(workspace);
  const registered = new Map(docs.map(doc => [inventoryKey(doc.path), doc]));
  const knownPaths = new Set(workspace.documents.map(doc => inventoryKey(doc.path)));
  const entries = [];
  const excluded = new Map();
  function exclude(reason, name) {
    const item = excluded.get(reason) || { reason, count: 0, names: [] };
    item.count++;
    if (name) item.names.push(name);
    excluded.set(reason, item);
  }

  const { absolute } = await actualMaterialPath(workspace, normalized, true);
  for (const item of await fs.readdir(absolute, { withFileTypes: true })) {
      const nameKey = item.name.toLowerCase();
      if (inventoryArchives.has(nameKey)) { exclude('历史归档和备份', item.name); continue; }
      if (item.isSymbolicLink()) { exclude('目录链接或文件链接'); continue; }
      if (item.name.startsWith('.')) { exclude('隐藏项目'); continue; }
      if (ignoredInventoryNames.has(nameKey)) { exclude('工具、程序或测试目录', item.name); continue; }
      if (managementRoot && managedInternals.has(nameKey)) { exclude('章间内部记录和缓存', item.name); continue; }
      const relative = prefix + item.name;
      if (item.isDirectory()) {
        entries.push({ type: 'directory', name: item.name, path: relative });
        continue;
      }
      const doc = registered.get(inventoryKey(relative));
      if (!item.isFile() || !doc && !materialFile.test(item.name)) { exclude('非资料文件'); continue; }
      if (!doc && knownPaths.has(inventoryKey(relative))) { exclude('当前视图隐藏的登记文件'); continue; }
      entries.push(doc ? { type: 'file', name: item.name, registered: true, ...workspaceFileInfo(workspace, doc) }
        : { type: 'file', name: item.name, path: relative, registered: false, readable: readableMaterial.test(item.name) });
  }
  entries.sort((a, b) => Number(a.type === 'file') - Number(b.type === 'file') ||
    a.name.localeCompare(b.name, 'zh-Hans', { numeric: true }));
  const folders = entries.filter(entry => entry.type === 'directory').length;
  const unregistered = entries.filter(entry => entry.registered === false).length;
  const exclusions = [...excluded.values()];
  const limit = 40;
  return { folder: normalized, scope: 'current_project_materials',
    scopeNote: managementRoot ? '清点此目录和资料子目录的实存文件，区分已登记和未登记。内部记录列在排除项。'
      : '此处清点当前作品的创作资料。排除项及其理由见 excluded。',
    total: entries.length, folders, files: entries.length - folders, unregistered,
    omitted: exclusions.reduce((sum, row) => sum + row.count, 0), excluded: exclusions, offset,
    entries: entries.slice(offset, offset + limit), nextOffset: offset + limit < entries.length ? offset + limit : null };
}

export async function readWorkspaceMaterial(workspace, { path, offset = 0, sourceHash }) {
  const relative = materialPath(workspace, path);
  if (!readableMaterial.test(relative) || !Number.isSafeInteger(offset) || offset < 0) {
    throw new AppError('VALIDATION', '请选择 Markdown、TXT、CSV 或 SVG 资料，并使用有效的续读位置。');
  }
  const { absolute, stat } = await actualMaterialPath(workspace, relative, false);
  const limit = 2 * 1024 * 1024;
  if (stat.size > limit) throw new AppError('VALIDATION', '这份资料超过当前工具的 2 MiB 读取上限。');
  const bytes = await fs.readFile(absolute);
  if (bytes.length > limit) throw new AppError('VALIDATION', '这份资料超过当前工具的 2 MiB 读取上限。');
  const current = hash(bytes);
  if (sourceHash && sourceHash !== current) throw new AppError('CONFLICT', '原件已更新，请从开头重新读取。');
  const { text } = decode(bytes);
  const svg = /\.svg$/iu.test(relative);
  const end = Math.min(text.length, offset + (svg ? 7000 : 14000));
  const labels = svg && offset === 0 ? [...text.matchAll(/<text\b[^>]*>([\s\S]*?)<\/text>/giu)]
    .slice(0, 100).map(match => match[1].replace(/<[^>]*>/gu, '').replace(/\s+/gu, ' ').trim().slice(0, 160)).filter(Boolean) : [];
  return { result: { path: relative, sourceHash: current, format: svg ? 'svg' : 'text', labels,
    excerpt: text.slice(offset, end), offset, nextOffset: end < text.length ? end : null }, svg: svg && offset === 0 ? bytes : null };
}

async function currentDocument(workspace, documentId, sourceHash, check) {
  const registered = workspaceFile(workspace, documentId);
  if (!registered || !check(registered)) throw new AppError('READ_ONLY', '文件当前不可修改，请核对文件类型和状态');
  const current = await workspace.readDocument(documentId);
  if (current.hash !== sourceHash) throw new AppError('CONFLICT', '文件已变化，请按当前版本重新处理');
  if (current.draft && current.draft.text !== current.text) throw new AppError('UNSAVED_DRAFT', '文件有未保存编辑，请先保存或处理恢复稿');
  return current;
}

export async function prepareWorkspaceEdit(workspace, { documentId, sourceHash, edits, selection }) {
  const document = await currentDocument(workspace, documentId, sourceHash, doc => doc.kind === 'draft' && !doc.readOnly);
  return { type: 'edit', ...pinned(document), ...(selection ? { selection } : {}), edits: normalizeEdits(document, edits, selection) };
}

function normalizeEdits(document, edits, selection) {
  if (!Array.isArray(edits) || !edits.length || edits.length > 12) throw new AppError('VALIDATION', '请选择 1–12 处文件修改');
  const newline = document.text.includes('\r\n') ? '\r\n' : '\n';
  let first = 0, last = document.text.length;
  if (selection) {
    const content = lineText(document.text);
    if (!Number.isInteger(selection.start) || !Number.isInteger(selection.end) || selection.start < 0 ||
        selection.end <= selection.start || !selection.text || content.slice(selection.start, selection.end) !== selection.text) {
      throw new AppError('CONFLICT', '引用选段已变化，请按当前版本重新选段');
    }
    first = content.slice(0, selection.start).replace(/\n/g, newline).length;
    last = first + selection.text.replace(/\n/g, newline).length;
  }
  const target = document.text.slice(first, last);
  const normalized = edits.map(row => {
    if (typeof row?.before !== 'string' || !row.before.trim() || row.before.length > 10000 ||
        typeof row.after !== 'string' || row.after.length > 12000 || row.after.includes('\0')) {
      throw new AppError('VALIDATION', '请提供原句和替换文字');
    }
    const before = row.before.replace(/\r?\n/g, newline), after = row.after.replace(/\r?\n/g, newline);
    const index = target.indexOf(before);
    if (index < 0 || target.indexOf(before, index + 1) >= 0) {
      throw new AppError('EVIDENCE', '原句找不到或重复，请补足相邻文字，定位到唯一段落');
    }
    const start = first + index;
    return { before, after, start, end: start + before.length, reason: String(row.reason || '').slice(0, 320) };
  }).sort((a, b) => a.start - b.start);
  if (normalized.some((row, index) => index && row.start < normalized[index - 1].end)) throw new AppError('EVIDENCE', '修改范围重叠，请重新选段');
  const changed = normalized.filter(row => row.before !== row.after);
  if (!changed.length) throw new AppError('VALIDATION', '替换文字与原文相同');
  return changed;
}

function appliedSpans(original, edits) {
  let text = '', position = 0;
  const marks = [];
  for (const row of edits) {
    text += original.slice(position, row.start);
    const from = lineText(text).length;
    text += row.after;
    marks.push({ from, to: from + lineText(row.after).length });
    position = row.start + row.before.length;
  }
  return { text: text + original.slice(position), marks };
}

async function writableMaterialPath(workspace, input, kind) {
  const relative = materialPath(workspace, input);
  const parts = relative.split('/');
  const root = inventoryKey(parts[0]);
  const manuscript = workspace.project.sources.some(source => ['chapter', 'draft'].includes(source.kind) &&
    (inventoryKey(relative) === inventoryKey(source.path) || inventoryKey(relative).startsWith(`${inventoryKey(source.path)}/`)));
  if (!relative || root === inventoryKey(workspace.store.management) || root === '00-项目导航' ||
      manuscript || /^(?:05-剧本|创作资料库)\/(?:正文|草稿章节|章纲)(?:\/|$)/iu.test(relative) ||
      parts.some(part => /^(?:agents\.md|con(?:in\$|out\$)?|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/iu.test(part))) {
    throw new AppError('READ_ONLY', '此路径需走作品原有的正文、章纲或配置入口。请选择一般作品资料目录。');
  }
  if (kind !== 'mkdir' && !readableMaterial.test(relative)) {
    throw new AppError('VALIDATION', '资料工具支持 Markdown、TXT、CSV 和静态 SVG。');
  }
  await actualMaterialPath(workspace, parts.slice(0, -1).join('/'), true).catch(error => {
    if (error.code !== 'ENOENT') throw error;
    throw new AppError('PATH', '父目录还不存在。请先从上一级开始创建目录。');
  });
  return relative;
}

async function unusedMaterialPath(workspace, relative) {
  const absolute = await workspace.store.resolve(relative);
  const exists = await fs.lstat(absolute).catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
  if (exists || workspace.documents.some(doc => inventoryKey(doc.path) === inventoryKey(relative))) {
    throw new AppError('CONFLICT', '该位置已有文件、目录或登记记录，未覆盖。');
  }
  return absolute;
}

async function editableMaterial(workspace, relative, sourceHash) {
  const docs = workspace.documents.filter(doc => inventoryKey(doc.path) === inventoryKey(relative));
  const editable = ['setting', 'reference', 'plan', 'location', 'organization', 'family', 'item'];
  if (docs.some(doc => doc.historical || doc.generated || doc.error ||
      !(doc.kind === 'attachment' && /\.svg$/iu.test(relative) || editable.includes(doc.kind) && !doc.readOnly) ||
      workspace.project.approvals.some(row => row.documentId === doc.id && row.status === 'active'))) {
    throw new AppError('READ_ONLY', '这是已登记或已确认的资料，请使用此文件原有的编辑入口。');
  }
  const { absolute, stat } = await actualMaterialPath(workspace, relative, false);
  if (stat.size > 2 * 1024 * 1024) throw new AppError('VALIDATION', '原件超过 2 MiB 编辑上限。');
  const bytes = await fs.readFile(absolute);
  if (hash(bytes) !== sourceHash) throw new AppError('CONFLICT', '原件已变化，请重新读取。');
  const registered = docs.find(doc => doc.kind !== 'attachment');
  if (registered) {
    const current = await currentDocument(workspace, registered.id, sourceHash, doc => !doc.readOnly);
    return { ...decode(bytes), documentId: current.id };
  }
  return decode(bytes);
}

export async function prepareWorkspacePathAction(workspace, { type, path: input, text, sourceHash, edits }) {
  const relative = await writableMaterialPath(workspace, input, type);
  if (type === 'edit_material') {
    const current = await editableMaterial(workspace, relative, sourceHash);
    return { type, path: relative, sourceHash, edits: normalizeEdits(current, edits) };
  }
  await unusedMaterialPath(workspace, relative);
  if (type === 'mkdir') return { type, path: relative };
  if (typeof text !== 'string' || !text.trim() || text.length > 90000 || text.includes('\0')) {
    throw new AppError('VALIDATION', '请输入完整资料内容，最多 90000 字符。');
  }
  return { type, path: relative, text };
}

export async function applyWorkspacePathAction(workspace, action, { onApplied, signal }) {
  const relative = await writableMaterialPath(workspace, action.path, action.type);
  if (action.type === 'mkdir') {
    const target = await unusedMaterialPath(workspace, relative);
    signal.throwIfAborted();
    await fs.mkdir(target);
    const receipt = { path: relative, kind: 'directory' };
    await workspace.store.batch('新建作品目录', onApplied(receipt));
    return receipt;
  }
  const edit = action.type === 'edit_material';
  const original = edit ? await editableMaterial(workspace, relative, action.sourceHash) : null;
  if (!edit) await unusedMaterialPath(workspace, relative);
  const bytes = original ? encode(appliedSpans(original.text, action.edits).text, original) : encode(action.text);
  const map = /\.svg$/iu.test(relative);
  if (map) {
    try { await workspace.renderMaterialSvg(bytes, true); }
    catch (error) { throw new AppError('SVG', `地图未保存，SVG 校验未通过。${error.message}`); }
  }
  signal.throwIfAborted();
  if (edit) await editableMaterial(workspace, relative, action.sourceHash);
  else await unusedMaterialPath(workspace, relative);
  const receipt = { path: relative, kind: map ? 'attachment' : 'material', sourceHash: hash(bytes) };
  const existingMap = map && workspace.documents.some(doc => inventoryKey(doc.path) === inventoryKey(relative) && doc.kind === 'attachment');
  const changes = [{ path: relative, expectedHash: action.sourceHash ?? null, bytes }, ...onApplied(receipt)];
  if (original?.documentId) {
    await workspace.saveDocument({ documentId: original.documentId, expectedHash: action.sourceHash, text: decode(bytes).text }, {
      label: '修改资料原件', additionalChanges: changes.slice(1),
    });
  } else if (map && !existingMap) {
    const next = structuredClone(workspace.project);
    next.sources.push({ kind: 'attachment', path: relative, depth: 0, readOnly: true });
    await workspace.commit('保存地图附件', changes, next);
  } else {
    await workspace.store.batch(edit ? '修改资料原件' : '新建作品资料', changes);
    await workspace.refresh(false, [relative]);
  }
  return receipt;
}

export async function saveWorkspaceEdit(workspace, proposal, { receipt, onApplied = () => [] } = {}) {
  const action = await prepareWorkspaceEdit(workspace, proposal);
  const current = await currentDocument(workspace, action.documentId, action.sourceHash, doc => doc.kind === 'draft' && !doc.readOnly);
  const { text, marks } = appliedSpans(current.text, action.edits);
  const path = changePath(current.id);
  const previous = await workspace.store.read(path);
  const sourceHash = hash(encode(text, current));
  const metadata = { sourceHash, marks, ...(receipt ? { receipt, beforeHash: current.hash } : {}) };
  return workspace.saveDocument({ documentId: current.id, expectedHash: current.hash, text }, {
    label: '应用 Agent 草稿修改',
    additionalChanges: [...onApplied(sourceHash), { path, expectedHash: previous ? hash(previous) : null,
      text: JSON.stringify(metadata) }],
  });
}

export async function readWorkspaceEditReceipt(workspace, documentId, sourceHash) {
  const doc = workspaceFile(workspace, documentId);
  if (doc?.kind !== 'draft') return null;
  const path = changePath(documentId);
  const bytes = await workspace.store.read(path);
  if (!bytes) return null;
  const record = JSON.parse(bytes.toString('utf8'));
  return record.sourceHash === sourceHash && record.receipt && record.beforeHash
    ? { ...record, path, metadataHash: hash(bytes) } : null;
}

export async function restoreWorkspaceEdit(workspace, documentId, sourceHash, record, changes) {
  const current = await currentDocument(workspace, documentId, sourceHash, doc => doc.kind === 'draft' && !doc.readOnly);
  const snapshot = await workspace.store.read(`_创作管理/历史/文档版本/${documentId}/${record.beforeHash}.md`);
  if (!snapshot || hash(snapshot) !== record.beforeHash) throw new AppError('DAMAGED_SNAPSHOT', '修改前的草稿快照缺失或损坏');
  const restored = decode(snapshot).text;
  if (hash(encode(restored, current)) !== record.beforeHash) throw new AppError('CONFLICT', '文件编码已变化，当前版本无法安全撤回');
  return workspace.saveDocument({ documentId, expectedHash: sourceHash, text: restored }, {
    label: '撤回 Agent 草稿修改',
    additionalChanges: [...changes, { path: record.path, expectedHash: record.metadataHash, bytes: null }],
  });
}
export function prepareWorkspaceArchive(workspace, ids) {
  if (!Array.isArray(ids) || !ids.length || ids.length > 12 || new Set(ids).size !== ids.length) {
    throw new AppError('VALIDATION', '请选择 1–12 份具体文件');
  }
  const files = ids.map(id => {
    const doc = workspaceFile(workspace, id);
    if (!doc || !canArchive(workspace, doc)) throw new AppError('READ_ONLY', '当前可整理章节草稿和未确认的导入文本');
    return pinned(doc);
  });
  return { type: 'archive', files };
}

export const workspaceActionMethods = {
  async getWorkspaceDraftEdit({ documentId, sourceHash }) {
    const receipt = await readWorkspaceEditReceipt(this, documentId, sourceHash);
    return { marks: await this.getWorkspaceEditMarks({ documentId, sourceHash }), canUndo: !!receipt };
  },
  async getWorkspaceEditMarks({ documentId, sourceHash }) {
    const doc = workspaceFile(this, documentId);
    if (doc?.kind !== 'draft' || doc.hash !== sourceHash) return [];
    const found = await this.store.read(changePath(documentId));
    if (found) {
      const result = JSON.parse(found.toString('utf8'));
      if (result.sourceHash === sourceHash) return result.marks;
    }
    // Earlier app releases recorded applied edits in the same batch as the conversation.
    const batch = (await this.store.history()).find(row => row.label === '应用 Agent 草稿修改' && row.status === 'committed' &&
      row.files.some(file => file.path === doc.path && file.afterHash === sourceHash));
    if (!batch) return [];
    const fileIndex = batch.files.findIndex(file => file.path === doc.path);
    const chatIndex = batch.files.findIndex(file => /^_创作管理\/共写\/cowrite_/u.test(file.path));
    if (chatIndex < 0) return [];
    const prefix = `_创作管理/历史/${batch.id}/`;
    const [before, conversation] = await Promise.all([this.store.read(prefix + fileIndex + '.before'), this.store.read(prefix + chatIndex + '.after')]);
    if (!before || !conversation || hash(before) !== batch.files[fileIndex].beforeHash) return [];
    const action = JSON.parse(conversation.toString('utf8')).messages?.at(-1)?.workspaceAction;
    if (action?.type !== 'edit' || !action.applied || action.documentId !== documentId || action.sourceHash !== hash(before)) return [];
    const original = decode(before);
    const edits = action.edits.map(row => ({ ...row, start: original.text.indexOf(row.before) })).sort((a, b) => a.start - b.start);
    if (edits.some(row => row.start < 0)) return [];
    const applied = appliedSpans(original.text, edits);
    return hash(encode(applied.text, original)) === sourceHash ? applied.marks : [];
  },
  async applyWorkspaceDraftEdit(input) { return saveWorkspaceEdit(this, input); },
  async archiveWorkspaceFiles({ files }) {
    const action = prepareWorkspaceArchive(this, files?.map(row => row.documentId));
    const changes = [], next = structuredClone(this.project);
    next.sourceHistory ||= { moves: [], retired: {} };
    for (const file of action.files) {
      const expected = files.find(row => row.documentId === file.documentId);
      const doc = await currentDocument(this, file.documentId, expected.sourceHash, row => canArchive(this, row));
      const bytes = await this.store.read(doc.path);
      if (!bytes || hash(bytes) !== doc.hash) throw new AppError('CONFLICT', '文件已变化，请重新核对');
      const archivePath = `_创作管理/历史/已归档文件/${doc.id}/${doc.hash}.md`;
      const registration = next.documents[doc.path];
      next.sourceHistory.retired[doc.id] = { ...registration, snapshot: doc.snapshot, archivePath, archivedByAuthor: true,
        at: stamp(), reason: '作者确认移入归档' };
      delete next.documents[doc.path];
      delete next.externalChanges[doc.id];
      changes.push({ path: archivePath, expectedHash: null, bytes }, { path: doc.path, expectedHash: doc.hash, bytes: null });
    }
    await this.commit('归档草稿与导入文本', changes, next);
    return true;
  },
  async restoreWorkspaceFile({ documentId }) {
    const doc = this.project.sourceHistory?.retired[documentId];
    if (!doc?.archivedByAuthor || !doc.archivePath) throw new AppError('NOT_FOUND', '找不到可恢复的归档文件');
    const bytes = await this.store.read(doc.archivePath);
    if (!bytes || hash(bytes) !== doc.hash || await this.store.read(doc.path)) {
      throw new AppError('CONFLICT', '归档版本有变化或原位置已有文件，请先核对');
    }
    const next = structuredClone(this.project);
    delete next.sourceHistory.retired[documentId];
    const { at, reason, archivePath, archivedByAuthor, ...registration } = doc;
    next.documents[doc.path] = registration;
    await this.commit('恢复已归档文件', [
      { path: doc.path, expectedHash: null, bytes }, { path: archivePath, expectedHash: doc.hash, bytes: null },
    ], next);
    return true;
  },
};
