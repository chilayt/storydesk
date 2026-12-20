import { AppError } from './io.mjs';
import { bookDecisionView } from './book-decisions.mjs';
import { visibleDocuments } from './workspace-actions.mjs';

// A document association is evidence to review, not proof that a change is required.
export async function materialImpact(workspace, { documentId, decisionId, offset = 0 }, readPinned, signal) {
  if (!!documentId === !!decisionId || !Number.isSafeInteger(offset) || offset < 0) {
    throw new AppError('VALIDATION', '请指定一个可见文件或一条构思，逐页核对。');
  }
  const docs = new Map(visibleDocuments(workspace).map(doc => [doc.id, doc]));
  const decisions = bookDecisionView(workspace);
  const source = documentId ? docs.get(documentId) : decisions.find(row => row.id === decisionId);
  if (!source) throw new AppError('NOT_FOUND', '本书可见资料中找不到该目标。');
  if (documentId && source.kind !== 'attachment' && await readPinned(source.path, source.hash) === null) {
    throw new AppError('CONFLICT', '目标已变化，请刷新资料后重新核对。');
  }

  const links = [];
  const children = new Map();
  const queue = [];
  for (const row of decisions) {
    if (row.id === decisionId || row.documents.some(doc => doc.id === documentId)) queue.push({ row, depth: 0 });
    for (const parent of row.dependsOn) {
      if (!children.has(parent.id)) children.set(parent.id, []);
      children.get(parent.id).push(row);
    }
  }
  const visited = new Set();
  let skipped = 0;
  function linkFile(id, via, relation) {
    if (id === documentId) return;
    const doc = docs.get(id);
    if (!doc) { skipped++; return; }
    links.push({ relation, via, documentId: id, title: doc.title, kind: doc.kind, path: doc.path, sourceHash: doc.hash });
  }
  for (const { row, depth, parent } of queue) {
    signal.throwIfAborted();
    if (visited.has(row.id)) continue;
    visited.add(row.id);
    links.push({ relation: depth ? '依赖上游构思' : '关联构思', depth, parent, decisionId: row.id,
      title: row.title, status: row.status, revision: row.revision, requiresReview: !!row.review.length });
    for (const doc of row.documents) linkFile(doc.id, row.id, '构思关联文件');
    for (const child of children.get(row.id) || []) queue.push({ row: child, depth: depth + 1, parent: row.id });
  }
  for (const place of workspace.locationMaps?.places || []) {
    const ids = [place.map.documentId, ...place.sources.map(row => row.documentId)].filter(Boolean);
    if (documentId && ids.includes(documentId)) {
      for (const id of new Set(ids)) linkFile(id, place.name, '地点及地图关联');
    }
  }
  if (documentId) {
    for (const doc of docs.values()) {
      signal.throwIfAborted();
      if (doc.id === documentId || !doc.text?.includes(source.title)) continue;
      const at = doc.text.indexOf(source.title);
      links.push({ relation: '标题字面提及，待核实', documentId: doc.id, title: doc.title, kind: doc.kind,
        path: doc.path, sourceHash: doc.hash, line: doc.text.slice(0, at).split('\n').length,
        excerpt: doc.text.slice(Math.max(0, at - 60), at + 110) });
    }
  }
  const matches = [];
  for (const entry of links.slice(offset, offset + 15)) {
    if (entry.path && entry.kind !== 'attachment' && await readPinned(entry.path, entry.sourceHash) === null) {
      skipped++;
      continue;
    }
    matches.push(entry);
  }
  return { status: skipped ? 'partial' : 'completed', target: source.title, matches, skipped,
    total: links.length, nextOffset: offset + 15 < links.length ? offset + 15 : null,
    scope: '仅本作品已登记构思依赖、目标文件的地图关联和可见文本首次同名提及。依赖列出一条最短路径。同名需核实。未覆盖外部文件和隐含关系。' };
}
