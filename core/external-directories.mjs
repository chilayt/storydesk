import fs from 'node:fs/promises';
import path from 'node:path';
import { AppError, atomicJson, encode, hash, jsonOr, stamp, uid } from './io.mjs';
import { isMapPath } from './catalog.mjs';

const textExtensions = new Set(['.md', '.markdown', '.txt', '.html', '.svg', '.json', '.csv']);
const importedText = new Set(['.md', '.markdown', '.txt']);
const manuscriptKinds = new Set(['reference', 'setting', 'plan', 'location', 'organization', 'family', 'item']);
const excluded = new Set(['_创作管理', 'node_modules', '_章间回收', '__pycache__']);
const section = 12_000;
const textLimit = 5_000_000;
const assetLimit = 25_000_000;
const pageSize = 80;
const extension = file => path.extname(file).toLowerCase();
const isText = file => textExtensions.has(extension(file));
const usableName = name => !!name && name[0] !== '.' && !excluded.has(name.toLowerCase()) &&
  !/[<>:"\\|?*\u0000-\u001f]/u.test(name) && !/[.\s]$/u.test(name) &&
  !/^(?:con|nul|prn|aux|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/iu.test(name);
// Keep authority in the desktop profile. A cloned or imported novel never grants filesystem access.
const within = (root, file) => {
  const tail = path.relative(root, file);
  return !tail || (!path.isAbsolute(tail) && tail !== '..' && !tail.startsWith('..' + path.sep));
};
const samePath = (a, b) => !path.relative(a, b);
const identity = stat => stat.dev.toString() + ':' + stat.ino.toString();
const externalError = (code, message) => new AppError(code, message);

function relativeParts(relative, directory) {
  if (typeof relative !== 'string' || relative.length > 1200) throw externalError('PATH', '外部资料相对路径无效。');
  if (!relative && directory) return [];
  const parts = relative.split('/');
  if (parts.some(part => !usableName(part) || /(?:^(?:credentials|secrets|tokens|auth)(?:[._-]|$)|\.(?:pem|pfx|key)$)/iu.test(part))) {
    throw externalError('PATH', '请选择已授权目录中的常规资料路径。');
  }
  return parts;
}

function decodedText(bytes) {
  const encoding = bytes[0] === 255 && bytes[1] === 254 ? 'utf-16le' : bytes[0] === 254 && bytes[1] === 255 ? 'utf-16be' : 'utf-8';
  let text;
  try { text = new TextDecoder(encoding, { fatal: true }).decode(bytes); }
  catch { throw externalError('ENCODING', '文件编码无法识别。可另存为 UTF-8 后再读或修改。'); }
  if (text.includes('\0')) throw externalError('ENCODING', '文件不属于可读的纯文本资料。');
  return { text, encoding, bom: bytes.subarray(0, 3).equals(Buffer.from([239, 187, 191])) };
}

function encodeEdited(text, { encoding, bom }) {
  if (encoding !== 'utf-8') {
    const bytes = Buffer.from('\uFEFF' + text, 'utf16le');
    return encoding === 'utf-16be' ? bytes.swap16() : bytes;
  }
  return Buffer.from((bom ? '\uFEFF' : '') + text, 'utf8');
}

function locateEdit(text, before, after) {
  if (typeof before !== 'string' || !before.trim() || before.length > section ||
      typeof after !== 'string' || after.length > 16_000 || after.includes('\0')) {
    throw externalError('VALIDATION', '请给出可唯一定位的原文与替换内容。');
  }
  const newline = text.includes('\r\n') ? '\r\n' : '\n';
  const original = before.replace(/\r?\n/gu, newline);
  const replacement = after.replace(/\r?\n/gu, newline);
  const start = text.indexOf(original);
  if (start < 0 || text.indexOf(original, start + 1) >= 0) throw externalError('EVIDENCE', '原文找不到或出现多次，请扩大选段重试。');
  if (original === replacement) throw externalError('VALIDATION', '改前改后的内容一致。');
  return { original, replacement, text: text.slice(0, start) + replacement + text.slice(start + original.length) };
}

export class ExternalDirectories {
  constructor(workspace, file) {
    this.workspace = workspace;
    this.file = file;
    this.direct = new Map();
    this.writableForAction = new Set();
  }

  async rows() {
    const state = await jsonOr(this.file, null);
    const saved = typeof state?.workRoot === 'string' && samePath(state.workRoot, this.workspace.store.root) &&
      Array.isArray(state.directories) ? state.directories : [];
    return [...saved, ...this.direct.values()];
  }

  forTurn() { return new ExternalDirectories(this.workspace, this.file); }

  async save(directories) {
    await atomicJson(this.file, { workRoot: this.workspace.store.root, directories });
    return directories;
  }

  async inspectFolder(selected) {
    const root = await fs.realpath(selected);
    const stat = await fs.stat(root, { bigint: true });
    const work = this.workspace.store.root;
    if (!stat.isDirectory() || root === path.parse(root).root || within(work, root) || within(root, work) || !usableName(path.basename(root))) {
      throw externalError('PATH', '请选择独立的创作资料目录。作品内部资料可直接登记。');
    }
    return { root, name: path.basename(root), identity: identity(stat) };
  }

  async openDirect(selected) {
    const relative = selected.slice(path.parse(selected).root.length).split(path.sep).join('/');
    relativeParts(relative, false);
    let folder;
    try { folder = await this.inspectFolder(selected); }
    catch (error) {
      if (['ENOENT', 'ENOTDIR'].includes(error.code)) throw externalError('NOT_FOUND', '在你指明的位置找不到该目录。');
      throw error;
    }
    if (!samePath(folder.root, path.resolve(selected))) throw externalError('PATH', '这个目录是链接，请指明资料实际所在的位置。');
    const existing = (await this.rows().catch(() => [...this.direct.values()])).find(row => samePath(row.root, folder.root));
    if (existing) return existing;
    const id = uid('directory');
    const grant = { id, ...folder, writable: false, direct: true };
    this.direct.set(id, grant);
    return grant;
  }

  approvalPath(id) {
    if (!/^external_[a-f\d-]{36}$/u.test(id)) throw externalError('VALIDATION', '操作编号无效。');
    return path.join(path.dirname(this.file), 'pending', path.basename(this.file, '.json'), id + '.json');
  }

  async rememberApproval(action) {
    const grant = this.direct.get(action.directoryId);
    if (grant) await atomicJson(this.approvalPath(action.id), { workRoot: this.workspace.store.root, grant });
  }

  async forApproval(action) {
    const scope = this.forTurn();
    if (!action.direct) return scope;
    const record = await jsonOr(this.approvalPath(action.id), null);
    if (!record || record.grant?.id !== action.directoryId || typeof record.workRoot !== 'string' || !samePath(record.workRoot, this.workspace.store.root)) {
      throw externalError('PATH', '找不到这项迁入或合并的原目录记录，请在对话中重新准备。');
    }
    scope.direct.set(record.grant.id, { ...record.grant, writable: false });
    return scope;
  }

  async finishApproval(action) {
    if (action.direct) await fs.unlink(this.approvalPath(action.id)).catch(() => {});
  }

  async grant(selected, writable) {
    const folder = await this.inspectFolder(selected);
    const rows = await this.rows();
    const existing = rows.find(row => samePath(row.root, folder.root));
    if (!existing && rows.length >= 24) throw externalError('VALIDATION', '当前作品已连接 24 个目录，请先整理连接列表。');
    const id = existing?.id || uid('directory');
    const next = { id, ...folder, writable: writable === true };
    return this.save([...rows.filter(row => row.id !== id), next]);
  }

  async update(id, access) {
    const rows = await this.rows();
    if (!rows.some(row => row.id === id)) throw externalError('NOT_FOUND', '外部目录连接已移除。');
    if (![true, false, null].includes(access)) throw externalError('VALIDATION', '请选择只读、可编辑或断开连接。');
    return this.save(access === null ? rows.filter(row => row.id !== id) :
      rows.map(row => row.id === id ? { ...row, writable: access } : row));
  }

  async resolve(id, relative, { directory = false, write = false } = {}) {
    const grant = (await this.rows()).find(row => row.id === id);
    if (!grant) throw externalError('PATH', '此目录未授权给当前作品。');
    if (write && !grant.writable && !this.writableForAction.has(id)) throw externalError('READ_ONLY', grant.direct
      ? '此目录是本轮直接查阅。修改原件需在「外部资料目录」明确授予编辑权限。'
      : '该外部目录为只读，请在「外部资料目录」启用编辑。');
    const parts = relativeParts(relative, directory);
    const expected = path.join(grant.root, ...parts);
    let physical, stat;
    try {
      const root = await fs.realpath(grant.root);
      if (!samePath(root, grant.root) || identity(await fs.stat(root, { bigint: true })) !== grant.identity) {
        throw externalError('PATH', '外部目录已迁移或更换，请重新连接。');
      }
      physical = await fs.realpath(expected);
      stat = await fs.lstat(physical, { bigint: true });
    } catch (e) {
      if (e.code === 'ENOENT' || e.code === 'ENOTDIR') throw externalError('NOT_FOUND', '找不到该资料，请重新清点目录。');
      throw e;
    }
    if (!within(grant.root, physical) || !samePath(physical, expected) || !(directory ? stat.isDirectory() : stat.isFile())) {
      throw externalError('PATH', '此路径不是授权目录内的常规文件或文件夹。');
    }
    return { grant, fullPath: physical, stat };
  }

  async list(id, folder = '', offset = 0) {
    if (!Number.isSafeInteger(offset) || offset < 0) throw externalError('VALIDATION', '目录页码无效。');
    const resolved = await this.resolve(id, folder, { directory: true });
    const rows = (await fs.readdir(resolved.fullPath, { withFileTypes: true }))
      .filter(row => row.isDirectory() || row.isFile()).filter(row => {
        try { relativeParts(row.name, false); return true; } catch { return false; }
      }).sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name, 'zh-CN'));
    return { directoryId: id, name: resolved.grant.name, folder, total: rows.length,
      nextOffset: offset + pageSize < rows.length ? offset + pageSize : null,
      entries: rows.slice(offset, offset + pageSize).map(row => {
        const relative = folder ? folder + '/' + row.name : row.name;
        return { path: relative, kind: row.isDirectory() ? 'directory' : 'file', readable: row.isFile() && isText(relative),
          importable: row.isFile() && (importedText.has(extension(relative)) || isMapPath(relative)) };
      }) };
  }

  async snapshot(id, relative, { write = false, byteLimit = assetLimit } = {}) {
    const resolved = await this.resolve(id, relative, { write });
    const handle = await fs.open(resolved.fullPath, 'r');
    try {
      const stat = await handle.stat({ bigint: true });
      if (identity(stat) !== identity(resolved.stat) || !stat.isFile() || stat.nlink !== 1n) {
        throw externalError('PATH', '文件已替换或有其他硬链接，请复制一份普通文件后再试。');
      }
      if (stat.size > BigInt(byteLimit)) throw externalError('INPUT_LIMIT', '文件超出该操作的大小限制。');
      const bytes = Buffer.alloc(Number(stat.size) + 1);
      let bytesRead = 0;
      while (bytesRead < bytes.length) {
        const chunk = await handle.read(bytes, bytesRead, bytes.length - bytesRead, bytesRead);
        if (!chunk.bytesRead) break;
        bytesRead += chunk.bytesRead;
      }
      const ending = await handle.stat({ bigint: true });
      if (bytesRead !== Number(stat.size) || ending.mtimeNs !== stat.mtimeNs || ending.ctimeNs !== stat.ctimeNs || ending.size !== stat.size) {
        throw externalError('CONFLICT', '资料正在变化，请稍后重试。');
      }
      return { ...resolved, bytes: bytes.subarray(0, bytesRead), sourceHash: hash(bytes.subarray(0, bytesRead)) };
    } finally { await handle.close(); }
  }

  async read(id, file, offset = 0, expectedHash) {
    if (!Number.isSafeInteger(offset) || offset < 0) throw externalError('VALIDATION', '原文读取位置无效。');
    const snapshot = await this.snapshot(id, file, { byteLimit: isText(file) ? textLimit : assetLimit });
    if (expectedHash && expectedHash !== snapshot.sourceHash) throw externalError('CONFLICT', '原文已更新，请从开头重新读取。');
    const result = { directoryId: id, path: file, sourceHash: snapshot.sourceHash, size: snapshot.bytes.length,
      writable: snapshot.grant.writable, importable: importedText.has(extension(file)) || isMapPath(file) };
    if (!isText(file)) return { ...result, excerpt: null, nextOffset: null, note: '该格式当前可清点和核对版本。支持的地图可迁入后在工作区查看。' };
    const { text } = decodedText(snapshot.bytes);
    const end = Math.min(offset + section, text.length);
    return { ...result, excerpt: text.slice(offset, end), nextOffset: end < text.length ? end : null, totalCharacters: text.length };
  }

  async prepare(args, { previewWrite = false } = {}) {
    const { operation, directoryId, files } = args;
    if (!['copy', 'edit', 'merge', 'trash'].includes(operation) || !Array.isArray(files) || !files.length ||
        files.length > (operation === 'copy' ? 12 : 1) || new Set(files.map(item => item.path)).size !== files.length) {
      throw externalError('VALIDATION', '请选择要处理的文件。迁入可选 1–12 份，编辑、合并和移到回收站每次处理一份。');
    }
    const rows = [];
    let total = 0;
    for (const item of files) {
      const checked = await this.snapshot(directoryId, item.path, { write: !previewWrite && (operation === 'edit' || operation === 'trash'),
        byteLimit: operation === 'edit' ? textLimit : assetLimit });
      if (checked.sourceHash !== item.sourceHash) throw externalError('CONFLICT', '外部原文已变动，请重新读取后准备。');
      const row = { path: item.path, sourceHash: item.sourceHash };
      total += checked.bytes.length;
      if (total > assetLimit) throw externalError('INPUT_LIMIT', '本批迁入超过 25 MB，请分批迁入。');
      if (operation === 'copy') {
        const kind = importedText.has(extension(item.path)) ? item.kind || 'reference' : isMapPath(item.path) ? 'attachment' : '';
        if (kind !== 'attachment' && !manuscriptKinds.has(kind)) throw externalError('VALIDATION', '目前可迁入 Markdown、TXT 和工作区支持的地图格式。');
        const relative = kind === 'attachment' ? item.path : item.path.replace(/\.[^.]+$/u, '.md');
        row.kind = kind;
        row.destination = '创作资料库/外部导入/' + checked.grant.name + '/' + relative;
      }
      if (operation === 'edit') {
        if (!isText(item.path)) throw externalError('VALIDATION', '该文件格式没有纯文本编辑功能。');
        const edit = locateEdit(decodedText(checked.bytes).text, args.before, args.after);
        row.before = edit.original;
        row.after = edit.replacement;
      }
      rows.push(row);
    }
    if (new Set(rows.map(row => row.destination?.toLowerCase())).size !== rows.length) {
      throw externalError('CONFLICT', '两份资料转换后的文件名相同，请分别迁入并处理同名。');
    }
    const grant = (await this.rows()).find(row => row.id === directoryId);
    if (!grant) throw externalError('PATH', '外部目录连接已移除。');
    const action = { id: uid('external'), operation, directoryId, directoryName: grant.name, directoryPath: grant.root,
      files: rows, ...(grant.direct ? { direct: true } : {}) };
    if (operation === 'merge') {
      const current = await this.mergeTarget(args.documentId, args.targetHash);
      const edit = locateEdit(current.text, args.before, args.after);
      action.target = { documentId: args.documentId, sourceHash: current.hash, path: current.path, before: edit.original, after: edit.replacement };
    }
    return action;
  }

  async mergeTarget(id, expectedHash) {
    const registered = this.workspace.doc(id);
    if (registered.readOnly || registered.historical || registered.generated || !manuscriptKinds.has(registered.kind)) {
      throw externalError('READ_ONLY', '合并目标请选择本作品中可编辑的设定、规划或资料。');
    }
    const current = await this.workspace.readDocument(id);
    if (current.hash !== expectedHash || current.draft && current.draft.text !== current.text) {
      throw externalError('CONFLICT', '目标资料已有变更或有未保存编辑，请重新核对。');
    }
    return current;
  }

  async apply(action, onApplied, trashFile) {
    const { operation, directoryId, files } = action;
    if (!/^external_[a-f\d-]{36}$/u.test(action.id)) throw externalError('VALIDATION', '操作编号无效。');
    const work = this.workspace, first = files[0], target = action.target;
    const backup = '_创作管理/外部资料备份/' + action.id + '.before';
    const earlier = operation === 'edit' ? await work.store.read(backup) : null;
    if (earlier) {
      if (hash(earlier) !== first.sourceHash) throw externalError('CONFLICT', '修改前的备份版本不一致。');
      const format = decodedText(earlier);
      const expected = encodeEdited(locateEdit(format.text, first.before, first.after).text, format);
      const actual = await this.snapshot(directoryId, first.path, { write: true, byteLimit: textLimit });
      if (actual.sourceHash === hash(expected)) {
        const receipt = { at: stamp(), destinations: [], backup };
        await work.commit('补记外部资料修改回执', onApplied(receipt));
        return receipt;
      }
    }
    // Rebuild the plan with live access and source hashes before using any stored proposal.
    const verified = await this.prepare({ operation, directoryId, files, documentId: target?.documentId,
      targetHash: target?.sourceHash, before: target?.before ?? first.before, after: target?.after ?? first.after });
    if (operation === 'copy') {
      const next = structuredClone(work.project), changes = [], destinations = [];
      const sourceKey = value => process.platform === 'win32' ? value.toLowerCase() : value;
      for (const row of verified.files) {
        const file = await this.snapshot(directoryId, row.path);
        if (file.sourceHash !== row.sourceHash) throw externalError('CONFLICT', '外部资料在迁入前发生变化。');
        const bytes = row.kind === 'attachment' ? file.bytes : Buffer.from(decodedText(file.bytes).text, 'utf8');
        const existing = await work.store.read(row.destination);
        if (existing && hash(existing) !== hash(bytes)) throw externalError('CONFLICT', '目标文件已存在且内容不同：' + row.destination);
        if (!existing) changes.push({ path: row.destination, expectedHash: null, bytes });
        const registered = next.sources.some(source => sourceKey(source.path) === sourceKey(row.destination));
        if (!registered) next.sources.unshift({ path: row.destination, kind: row.kind, depth: 0 });
        destinations.push(row.destination);
      }
      const receipt = { at: stamp(), destinations };
      await work.commit('从外部目录迁入资料', [...changes, ...onApplied(receipt)], next);
      return receipt;
    }
    if (operation === 'merge') {
      const current = await this.mergeTarget(verified.target.documentId, verified.target.sourceHash);
      const edit = locateEdit(current.text, verified.target.before, verified.target.after);
      const receipt = { at: stamp(), destinations: [current.path], appliedHash: hash(encode(edit.text, current)) };
      await work.saveDocument({ documentId: current.id, expectedHash: current.hash, text: edit.text },
        { label: '合并外部创作资料', additionalChanges: onApplied(receipt) });
      return receipt;
    }

    const original = await this.snapshot(directoryId, first.path, { write: true, byteLimit: operation === 'edit' ? textLimit : assetLimit });
    if (original.sourceHash !== first.sourceHash) throw externalError('CONFLICT', '确认后原文件又有改动。');
    if (operation === 'trash') {
      if (!trashFile) throw externalError('UNAVAILABLE', '请在桌面执行移到回收站。');
      await trashFile(original.fullPath, original.sourceHash);
      const receipt = { at: stamp(), destinations: [] };
      await work.commit('外部资料已移到回收站', onApplied(receipt));
      return receipt;
    }

    const format = decodedText(original.bytes);
    const edit = locateEdit(format.text, verified.files[0].before, verified.files[0].after);
    const replacement = encodeEdited(edit.text, format);
    if (!earlier) await work.store.batch('备份外部资料原件', [{ path: backup, expectedHash: null, bytes: original.bytes }]);
    const temporary = path.join(path.dirname(original.fullPath), '.storydesk-' + uid('edit') + '.tmp');
    const handle = await fs.open(temporary, 'wx', Number(original.stat.mode & 0o777n));
    try {
      try { await handle.writeFile(replacement); await handle.sync(); } finally { await handle.close(); }
      const current = await this.snapshot(directoryId, first.path, { write: true, byteLimit: textLimit });
      if (replacement.length > textLimit || current.sourceHash !== original.sourceHash || identity(current.stat) !== identity(original.stat)) {
        throw externalError('CONFLICT', '写入前发现其他修改，已保留原件。');
      }
      await fs.rename(temporary, original.fullPath);
    } finally { await fs.unlink(temporary).catch(() => {}); }
    const receipt = { at: stamp(), destinations: [], backup };
    await work.commit('保存外部资料修改记录', onApplied(receipt));
    return receipt;
  }

  async applyAuthorized(action, onApplied, trashFile) {
    this.writableForAction.add(action.directoryId);
    try { return await this.apply(action, onApplied, trashFile); }
    finally { this.writableForAction.delete(action.directoryId); }
  }
}
