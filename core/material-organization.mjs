import fs from 'node:fs/promises';
import path from 'node:path';
import { AppError, decode, encode, hash, uid } from './io.mjs';
import { hasAuthorDraft, visibleDocuments } from './workspace-actions.mjs';
import { recordSourceMove } from './source-lifecycle.mjs';
import { LOCATION_MAP_INDEX } from './location-maps.mjs';
import { importEntities } from './catalog.mjs';

const posix = path.posix;
export const kinds = ['character', 'setting', 'organization', 'family', 'item', 'location', 'reference', 'plan', 'plot'];
export const batchLabel = '整理作品资料';
const key = value => value.normalize('NFC').toLowerCase();
const fingerprint = data => hash(JSON.stringify(data));
const invalid = message => { throw new AppError('VALIDATION', message); };
const conflict = message => { throw new AppError('CONFLICT', message); };
const under = (file, root) => key(file) === key(root) || key(file).startsWith(key(root) + '/');
const protectedPath = /^(?:00-项目导航|80-工程与工具|90-历史归档|正文|草稿章节|05-剧本\/(?:正文|草稿章节|章纲))(?:\/|$)/iu;
const forbidden = /^(?:[._]|AGENTS\.md$|node_modules$|con(?:in\$|out\$)?(?:\.|$)|prn(?:\.|$)|aux(?:\.|$)|nul(?:\.|$)|(?:lpt|com)[1-9¹²³](?:\.|$))/iu;
export const eligible = doc => kinds.includes(doc.kind) && !doc.readOnly && !doc.historical && !doc.generated &&
  !doc.error && !doc.path.startsWith('_') && !protectedPath.test(doc.path) && !doc.chapterMaterial;

async function inspectPath(w, raw) {
  if (typeof raw !== 'string' || !raw.trim() || raw.length > 360) invalid('请指定作品内的相对资料路径。');
  const name = raw.replaceAll('\\','/');
  const parts = name.split('/');
  if (protectedPath.test(name) || parts.some(part => !part || part !== part.trim() || forbidden.test(part) ||
      /[<>:"|?*\p{Cc}]|\.$/u.test(part)) || w.project.sources.some(s =>
        (s.readOnly || ['chapter','draft','rule'].includes(s.kind)) && under(name, s.path))) {
    throw new AppError('READ_ONLY', '该路径不在可整理的资料范围内。');
  }
  let relative = '';
  for (const part of parts) {
    relative = posix.join(relative, part);
    const full = await w.store.resolve(relative);
    const stat = await fs.lstat(full).catch(error => {
      if (error.code !== 'ENOENT') throw error;
      return null;
    });
    if (stat?.isSymbolicLink()) invalid('不处理链接目录或链接文件。');
  }
  return name;
}

function linkRewriter(routes, source, destination, broken) {
  function rewrite(original, start, href, end) {
    const [, raw, suffix] = /^([^?#]*)(.*)$/u.exec(href);
    if (!raw || /^(?:[a-z]+:|\/)/iu.test(raw)) return original;
    let decoded;
    try { decoded = decodeURIComponent(raw); } catch { broken.push(source); return original; }
    const target = posix.normalize(posix.join(posix.dirname(source), decoded.replaceAll('\\','/')));
    if (target.startsWith('../')) {
      if (source !== destination) invalid('存在作品外相对链接，请先核对 ' + source);
      return original;
    }
    const mapped = routes.get(key(target)) || target;
    if (mapped === target && posix.dirname(source) === posix.dirname(destination)) return original;
    const result = posix.relative(posix.dirname(destination), mapped).replaceAll('%','%25')
      .replaceAll('#','%23').replaceAll(' ','%20').replaceAll('(','%28').replaceAll(')','%29');
    return start + result + suffix + end;
  }
  return text => text.replace(/(\]\(\s*<?)([^<>\r\n)]+?)(>?(?:[ \t]+"[^"\n]*")?\s*\))/gu,rewrite)
    .replace(/^( {0,3}\[[^\]\r\n]+\]:[ \t]*<?)([^<>\s]+)(>?)/gmu,rewrite);
}

export async function checkNewReferences(w,batch) {
  const changed=new Set(batch.files.map(f=>key(f.path)));
  const removed=new Map(batch.files.filter(f=>!f.beforeHash&&f.afterHash&&!f.path.startsWith('_')).map(f=>[key(f.path),'_撤回检查.md']));
  if(!removed.size)return;
  for(const d of visibleDocuments(w)){
    if(changed.has(key(d.path))||d.kind==='attachment')continue;
    const bytes=await w.store.read(d.path);
    if(!bytes||hash(bytes)!==d.hash)conflict('撤回前发现外部编辑，请刷新后再试。');
    if(linkRewriter(removed,d.path,d.path,[])(d.text)!==d.text)conflict('后续新增了指向本批的引用，请先核对：'+d.path);
  }
}

function replaceOnce(text, edits) {
  const ranges = edits.map(({ before, after }) => {
    if (!before || typeof after !== 'string' || before === after || after.includes('\0')) invalid('需要不同的原句和替换内容。');
    const start = text.indexOf(before);
    if (start < 0 || text.indexOf(before, start + 1) !== -1) conflict('原句已变化或不唯一。');
    return { start, end: start + before.length, after };
  }).sort((a,b) => b.start - a.start);
  let last = text.length;
  for (const row of ranges) {
    if (row.end > last) invalid('修改片段重叠。');
    text = text.slice(0, row.start) + row.after + text.slice(row.end);
    last = row.start;
  }
  return text;
}

async function expand(w, actions, docs) {
  const expanded = [], dirs = [];
  async function collect(from, to) {
    const entries = await fs.readdir(await w.store.resolve(from), { withFileTypes: true });
    dirs.push(from);
    if (!entries.length) invalid('请先处理空目录：' + from);
    for (const entry of entries) {
      const file = from + '/' + entry.name, dest = to + '/' + entry.name;
      if (entry.isSymbolicLink()) invalid('目录包含链接，已停止。');
      if (entry.isDirectory()) await collect(file, dest);
      else if (entry.isFile() && docs.has(file)) expanded.push({ op:'move', from:file, to:dest });
      else invalid('目录含未登记或不可见文件，先核对后再整批移动。');
    }
  }
  for (const action of actions) {
    if (action.op !== 'move' || docs.has(action.from)) { expanded.push(action); continue; }
    const from = await inspectPath(w, action.from);
    const to = await inspectPath(w, action.to);
    if (under(to, from)) invalid('不能移动到原目录内部。');
    if (await exists(w, to)) conflict('目标目录已存在：' + to);
    await collect(from, to);
  }
  return { expanded, dirs };
}

async function exists(w, relative) {
  return fs.lstat(await w.store.resolve(relative)).then(() => true, error => {
    if (error.code === 'ENOENT') return false;
    throw error;
  });
}

export async function planMaterials(w, actions, scope = {}, trustedRestore = false) {
  const restored = new Set();
  if (!Array.isArray(actions) || !actions.length || actions.length > 100) invalid('每批请提供 1 到 100 个操作。');
  const docs = new Map(visibleDocuments(w).map(doc => [doc.path, doc]));
  const { expanded, dirs } = await expand(w, actions, docs);
  const next = structuredClone(w.project);
  const routes = new Map(), reserved = new Set(), edited = new Map(), added = [], changes = [], preview = [];
  const scopePath = scope.folder ? await inspectPath(w, scope.folder) : '';
  const checkScope = (name, kind) => {
    if (scopePath && !under(name, scopePath) || scope.kinds?.length && !scope.kinds.includes(kind)) invalid('超出本批限定目录或资料类型：' + name);
  };
  const touched = new Set();
  const inputs = new Map();
  async function get(name, writable = true) {
    const doc = docs.get(name);
    if (!doc || !eligible(doc)) invalid('请选择可写的普通登记资料：' + name);
    await inspectPath(w, name);
    if (writable) checkScope(name, doc.kind);
    if (await hasAuthorDraft(w, doc)) throw new AppError('UNSAVED_DRAFT', '资料有未保存编辑：' + name);
    const bytes = await w.store.read(name);
    if (!bytes || hash(bytes) !== doc.hash) conflict('资料版本已改变：' + name);
    inputs.set(name, doc.hash);
    return doc;
  }
  async function reserve(name, kind) {
    const to = await inspectPath(w, name);
    checkScope(to, kind);
    if (!/\.md$/iu.test(to) || reserved.has(key(to)) || await exists(w, to) ||
        [...Object.values(next.missingDocuments || {}), ...Object.values(next.sourceHistory?.retired || {})].some(d => key(d.path) === key(to)) ||
        next.libraryOriginals?.[to]?.some(row => row.adopted)) conflict('目标名称冲突或扩展名不支持：' + to);
    for (const other of reserved) if (under(to,other) || under(other,to)) conflict('文件与目录路径冲突。');
    reserved.add(key(to));
    return to;
  }
  function register(name, kind, text) {
    if (!kinds.includes(kind)) invalid('资料类型不可用。');
    next.sources = [{ path:name, kind, depth:0 }, ...next.sources.filter(s => key(s.path) !== key(name))];
    const doc = { path:name, kind, id:uid('doc'), title:posix.basename(name,'.md'), text };
    added.push(doc);
    next.documents[name] = { id:doc.id, kind, path:name, hash:hash(encode(text)) };
  }
  for (const action of expanded.sort((a,b)=>Number(a.op==='move')-Number(b.op==='move'))) {
    const { op, kind, from } = action;
    if (op === 'alias') {
      const person = next.characters.find(c => c.id === action.characterId && c.status !== 'merged');
      if (!person || !action.name?.trim() || !Array.isArray(action.aliases)) invalid('需要当前人物编号、姓名和别名。');
      await get(docsById(person.primarySourceId).path);
      const names = [...new Set([action.name.trim(), ...action.aliases, person.name, ...person.aliases])];
      if (names.some(v=>!v.trim() || v.length > 80) || next.characters.some(c => c.id !== person.id && c.status !== 'merged' &&
        [c.name,...c.aliases].some(v=>names.includes(v)))) conflict('姓名或别名与其他人物冲突。');
      [person.name,...person.aliases] = names;
      person.revision++;
      preview.push({ path:'人物称谓 · ' + names.join(' / ') });
      continue;
    }
    if (op === 'register') {
      const file = await inspectPath(w, from);
      if (!/\.md$/iu.test(file) || w.documents.some(d => key(d.path) === key(file)) ||
          Object.values(next.missingDocuments || {}).some(d=>key(d.path) === key(file)) ||
          Object.values(next.sourceHistory?.retired || {}).some(d=>key(d.path) === key(file)) ||
          reserved.has(key(file))) invalid('只登记未跟踪的 Markdown 资料。');
      checkScope(file,kind);
      const bytes = await w.store.read(file);
      if (!bytes) invalid('待登记文件不存在。');
      inputs.set(file, hash(bytes));
      reserved.add(key(file));
      register(file, kind, decode(bytes).text);
      added.at(-1).format=decode(bytes);
      next.documents[file].hash = hash(bytes);
      preview.push({ path:'登记为 ' + kind + ' · ' + file });
      continue;
    }
    const doc = await get(from);
    if (op === 'move') {
      if (routes.has(key(from))) invalid('原路径重复移动。');
      const to = await reserve(action.to, doc.kind);
      routes.set(key(from), to);
      recordSourceMove(next, doc, to, '作者批准整批整理', '');
      next.documents[to] = { ...next.documents[from], path:to };
      delete next.documents[from];
      for (const source of next.sources) if (source.path === from) source.path = to;
      preview.push({ path:from + ' → ' + to });
    } else if (op === 'restoreText' && trustedRestore) {
      if(doc.hash!==action.expected) conflict('快照还原前版本改变');
      restored.add(from);
      edited.set(from,action.original);
      preview.push({path:from,before:doc.text,after:action.original});
    } else if (op === 'edit') {
      if (edited.has(from) || !action.edits?.length) invalid('每份文件的修改请合并提交。');
      const text = replaceOnce(doc.text, action.edits);
      edited.set(from, text);
      for (const item of action.edits) preview.push({ path:from, before:item.before, after:item.after });
    } else if (op === 'classify') {
      checkScope(from,kind);
      if (!kinds.includes(kind) || doc.kind === 'character' || kind === 'character') invalid('人物档案需保留原类型。');
      next.sources = [{ path:from, kind, depth:0 }, ...next.sources.filter(s=>s.path !== from)];
      next.documents[from].kind = kind;
      preview.push({ path:from + ' → 类别 ' + kind });
    } else if (op === 'link') {
      const target = await get(action.to);
      const link = posix.relative(posix.dirname(from), target.path);
      edited.set(from, (edited.get(from) || doc.text) + '\n\n[' + target.title.replaceAll(']','') + '](<' + link + '>)\n');
      preview.push({ path:'新增关联 · ' + from + ' → ' + target.path });
    } else if (['copy','merge','split'].includes(op)) {
      const to = await reserve(action.to, kind || 'reference');
      const sources = [doc];
      if (op === 'merge') {
        if (!action.also?.length) invalid('合并需指定其他资料。');
        for (const name of action.also) sources.push(await get(name));
      }
      let text = sources.map(row => linkRewriter(new Map(), row.path, to, [])(row.text)).join('\n\n');
      if (op === 'split') {
        if (!action.fragment || doc.text.split(action.fragment).length !== 2) invalid('请给出唯一的拆出原文。');
        text = linkRewriter(new Map(), from, to, [])(action.fragment);
      }
      register(to,kind || 'reference',text);
      preview.push({ path:op + ' · ' + sources.map(s=>s.path).join(' + ') + ' → ' + to });
    } else invalid('无效的资料操作。');
  }
  function docsById(id) {
    const doc = [...docs.values()].find(row=>row.id === id);
    if (!doc) invalid('找不到对应人物档案。');
    return doc;
  }
  for (const name of reserved) if (dirs.some(d => under(name,d))) invalid('移出目录不能同时作为写入目标。');
  const broken = [];
  for (const doc of [...docs.values(), ...added]) {
    if (!doc.text && !routes.has(key(doc.path)) && !edited.has(doc.path) || doc.kind === 'attachment') continue;
    const from = doc.path, to = routes.get(key(from)) || from;
    const original = edited.get(from) ?? doc.text;
    if(routes.size && /\[\[[^\]\n]+\]\]/u.test(original) && (from!==to ||
      [...routes.keys()].some(p=>key(original).includes(posix.basename(p,'.md')))))invalid('含有需要人工核对的双链：'+from);
    const text = restored.has(from) ? original : linkRewriter(routes,from,to,broken)(original);
    const created = added.includes(doc) && !inputs.has(from);
    if (text !== original) preview.push({ path:'同步相对链接 · ' + to,before:original,after:text });
    if (!created && from === to && text === doc.text) continue;
    if (w.project.approvals.some(row=>row.documentId === doc.id && row.status === 'active') && text !== doc.text) {
      invalid('已确认资料的内容变更需由作者单独审核：' + from);
    }
    if (!created && !added.includes(doc)) await get(from);
    const bytes = !created && text===doc.text ? await w.store.read(from) : encode(text,doc.format);
    if(!created && text===doc.text && (!bytes || hash(bytes)!==inputs.get(from)))conflict('来源内容变化，请重试。');
    changes.push({ path:to, expectedHash:created || from !== to ? null : inputs.get(from), bytes });
    if (from !== to) changes.push({ path:from, expectedHash:inputs.get(from), bytes:null });
    next.documents[to].hash = hash(bytes);
    touched.add(to);
  }
  if (broken.length) invalid('资料存在无法安全解析的链接，请核对：' + broken[0]);
  const mapBytes = await w.store.read(LOCATION_MAP_INDEX);
  if (mapBytes && routes.size) {
    const map = JSON.parse(decode(mapBytes).text);
    let modified = false;
    for (const place of map.places) for (const row of place.sources || []) {
      const changed = routes.get(key(row.path));
      if (changed) { row.path = changed; modified = true; }
    }
    if (modified) {
      changes.push({ path: LOCATION_MAP_INDEX, expectedHash:hash(mapBytes), text:JSON.stringify(map,null,2) });
      preview.push({ path:'同步地点地图清单' });
    }
  }
  if (changes.length > 400 || changes.reduce((n,c)=> n + (c.bytes?.length || 0),0) > 32*1024*1024) invalid('本批过大，请分批整理。');
  next.characters = importEntities([...docs.values()].map(d=>({...d,path:routes.get(key(d.path)) || d.path})).concat(added), next);
  const identities=[...inputs].map(([name,h])=>[name,h,docs.get(name)?.id,docs.get(name)?.kind]);
  return { next, changes, preview, dirs, touched:[...touched], signature:fingerprint([w.project.id,scope,actions, preview, identities, changes.map(c=>[c.path,c.expectedHash,c.bytes ? hash(c.bytes):c.text])]) };
}

async function removeEmpty(w, folders) {
  const retained = [];
  for (const folder of [...new Set(folders)].sort((a,b)=>b.length-a.length)) {
    try {
      await inspectPath(w, folder);
      await fs.rmdir(await w.store.resolve(folder));
    } catch (error) {
      if (error.code !== 'ENOENT') retained.push(folder);
    }
  }
  return retained;
}

const receiptDir = '_创作管理/历史/资料整理/';
export async function applyMaterials(w, plan, signal) {
  const createdFolders = [];
  for (const file of plan.changes.filter(entry => entry.bytes !== null && !entry.path.startsWith('00-'))) {
    let dir = posix.dirname(file.path);
    while (dir !== '.' && !await exists(w,dir)) {
      createdFolders.push(dir);
      dir = posix.dirname(dir);
    }
  }
  const receipt = { createdFolders, dirs:plan.dirs, preview:plan.preview.map(item=>item.path) };
  const changes = [...plan.changes.filter(c=>c.bytes!==null), ...plan.changes.filter(c=>c.bytes===null),
    { path:receiptDir + uid('operation') + '.json', expectedHash:null, text:JSON.stringify(receipt) }];
  signal?.throwIfAborted();
  const batch = await w.commit(batchLabel,changes,plan.next);
  const retained = await removeEmpty(w,plan.dirs);
  const failures = [];
  for (const change of plan.changes) {
    const actual = await w.store.read(change.path);
    const expected = change.bytes === null ? null : hash(change.bytes ?? change.text);
    if ((actual ? hash(actual) : null) !== expected) failures.push(change.path);
  }
  for (const name of plan.touched) {
    if (!w.documents.some(doc=>doc.path === name && doc.id === plan.next.documents[name].id && doc.kind===plan.next.documents[name].kind)) failures.push(name);
  }
  return { status:failures.length || retained.length ? 'partial' : 'applied', batchId:batch.id, retained, failures,
    verification:failures.length || retained.length ? 'unverified':'verified', actions:receipt.preview };
}

export async function batchInfo(w, batch) {
  const file = batch.files.find(entry=>entry.path.startsWith(receiptDir));
  if (!file || batch.label !== batchLabel || batch.status !== 'committed') return null;
  const bytes = await w.store.read(file.path);
  if (!bytes || hash(bytes) !== file.afterHash) return null;
  return JSON.parse(decode(bytes).text);
}

export async function undoMaterials(w,batch,owner) {
  const info = await batchInfo(w,batch);
  if (!info) conflict('批次已撤销或回执失效。');
  await w.undoBatch(batch.id,owner);
  const retained = await removeEmpty(w,info.createdFolders);
  const failures = [];
  for (const file of batch.files) {
    if (file.path === '_创作管理/project.json') continue;
    const bytes = await w.store.read(file.path);
    if ((bytes ? hash(bytes) : null) !== file.beforeHash) failures.push(file.path);
  }
  return { status:failures.length || retained.length ? 'partial':'applied', verification:failures.length || retained.length ? 'unverified':'verified',
    batchId:batch.id, retained, failures, restored:info.preview };
}
