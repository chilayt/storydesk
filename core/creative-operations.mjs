import fs from 'node:fs/promises';
import { AppError, decode, hash } from './io.mjs';
import { creativeTaskChange, readCreativeTask } from './creative-tasks.mjs';
import { hasAuthorDraft, workspaceFile } from './workspace-actions.mjs';
import { operationFailure } from './workspace-inspection.mjs';

const pointer = { type: 'string', minLength: 1, maxLength: 110 };
const hashField = { type: 'string', minLength: 64, maxLength: 64 };
const offsetField = { type: 'integer', minimum: 0 };
const properties = (fields, required = []) => ({ type: 'object', properties: fields, required, additionalProperties: false });

async function versions(workspace, doc, requested) {
  const dir = '_创作管理/历史/文档版本/' + doc.id;
  const snapshots = [];
  for (const file of await fs.readdir(await workspace.store.resolve(dir))) {
    if (!/^[a-f0-9]{64}\.md$/u.test(file) || file === doc.hash + '.md') continue;
    const stat = await fs.stat(await workspace.store.resolve(dir + '/' + file));
    snapshots.push({ hash: file.slice(0, -3), at: stat.mtime.toISOString() });
  }
  snapshots.sort((a, b) => b.at.localeCompare(a.at));
  const history = await workspace.store.history();
  const previous = history.find(batch => batch.status === 'committed' &&
    batch.files.some(row => row.path === doc.path && row.afterHash === doc.hash && row.beforeHash));
  const beforeHash = previous?.files.find(row => row.path === doc.path)?.beforeHash;
  const selected = requested || beforeHash || snapshots[0]?.hash;
  if (!selected) throw new AppError('NOT_FOUND', '没有可比较的其他历史快照。');
  if (!snapshots.some(item => item.hash === selected)) throw new AppError('NOT_FOUND', '这个版本没有可读的文档快照。');
  const bytes = await workspace.store.read(dir + '/' + selected + '.md');
  if (!bytes || hash(bytes) !== selected) throw new AppError('DAMAGED_SNAPSHOT', '历史版本校验失败。');
  return { text: decode(bytes).text, selected, snapshots, basis: requested ? '指定版本' :
    beforeHash ? '本次写入前版本' : '其他快照中最近创建的一份，未证实为直接上一版' };
}

function difference(before, after) {
  let start = 0, tail = 0;
  while (start < before.length && before[start] === after[start]) start++;
  while (tail < Math.min(before.length, after.length) - start &&
    before.at(-tail - 1) === after.at(-tail - 1)) tail++;
  const startAt = Math.max(0, start - 60);
  const end = value => Math.min(value.length, value.length - tail + 60);
  const cut = value => value.slice(startAt, Math.min(startAt + 3000, end(value)));
  return { firstDifference: start, before: cut(before), after: cut(after),
    truncated: Math.max(end(before), end(after)) > startAt + 3000 };
}

import { addThirdBatchTools } from './third-batch.mjs';
import { missionTools } from './mission-tools.mjs';
import { analysisTools } from './fiction-analysis.mjs';
import {summarizeAudit} from './narrative-audit.mjs';
import {chapterTools} from './chapter-workshop.mjs';
import {evaluationTools} from './creative-evaluation.mjs';
export function addCreativeOperations(tools, { workspace, task, author, signal, parent, request, lookups, currentId, onNote, onResult, mayWrite, mayWorkshop=mayWrite, afterChange, onWorkshop }) {
  const reports = new Map();
  let failedWorkshop=false;
  let savedNote;
  const restoredIds = new Set();
  function register(name, label, description, parameters, run) {
    tools.push({ name, label, description, parameters, execute: async (_id, args) => {
      signal.throwIfAborted();
      let data;
      try { data = await run(args); }
      catch (error) { data = operationFailure(error); }
      if(name==='chapter_workshop'&&['draft','audit','revise','experiment','repair_conflicts'].includes(args.op))onWorkshop?.(data);
      if(name==='chapter_workshop'&&['failed','denied'].includes(data.status))failedWorkshop=true;
      signal.throwIfAborted();
      const { status, code, reportId, reviewer, sourceHash, documentId, verification, totals, missingRules } = data;
      lookups.push({ title: label, result: { status, code, reportId, reviewer, sourceHash, documentId, verification, totals, missingRules,
        ...(name==='chapter_workshop'?{candidate:data.id,models:data.calls?.map(c=>c.model),message:data.message}:{}),
        ...(data.boundary?{boundary:{checked:data.boundary.checked,missing:data.boundary.missing,unclear:data.boundary.unclear,breaches:data.boundary.breaches}}:{}) } });
      return { content: [{ type: 'text', text: JSON.stringify(data) }] };
    } });
  }
  async function savedDocument(documentId) {
    const doc = workspaceFile(workspace, documentId || currentId);
    if (!doc || doc.kind === 'attachment') throw new AppError('NOT_FOUND', '请先确定本书的一个登记文本。');
    await workspace.flushAuthorEdits?.();
    signal.throwIfAborted();
    if (await hasAuthorDraft(workspace, doc)) throw new AppError('UNSAVED_DRAFT', '有手改或未处理的恢复稿，请先核对。');
    const bytes = await workspace.store.read(doc.path);
    if (!bytes || hash(bytes) !== doc.hash) throw new AppError('CONFLICT', '稿件已有新版本。');
    return doc;
  }
  register('review_chapter', '完整核对单章',
    '作者要机检、核对某章、审稿时，直接启动章间正式单章核对并等待结果。优先传文档 ID；省略则用当前打开的稿件。仅查看已有报告用 existingOnly。按 nextOffset 续读同一份报告。不会改正文。',
    properties({ documentId: pointer, existingOnly: { type: 'boolean' }, offset: offsetField }),
    async ({ documentId, existingOnly = false, offset = 0 }) => {
      const doc = await savedDocument(documentId);
      if (!['draft', 'chapter'].includes(doc.kind)) throw new AppError('VALIDATION', '请指定正文或章节草稿。');
      let report = reports.get(doc.id);
      if (!report) {
        if (existingOnly || offset) report = await workspace.getManuscriptReport({ documentId: doc.id });
        else {
          report = await workspace.checkManuscript({ documentId: doc.id, sourceHash: doc.hash }, parent);
          if (report) reports.set(doc.id, report);
        }
      }
      if (!report) throw new AppError('NOT_FOUND', '没有本章已保存的报告。');
      if (reports.has(doc.id)) {
        const current = await workspace.getManuscriptReport({ documentId: doc.id });
        if (current?.id !== report.id || current.stale) throw new AppError('CONFLICT', '核对报告已变化，请重新读取。');
      }
      if (report.stale || report.sourceHash !== doc.hash) throw new AppError('CONFLICT', '核对依据已变更，请重新核对。');
      const issues = report.issues.filter(row => !row.allowed && !row.confirmedOkay);
      const gaps = report.coverage.filter(row => row.checked.length < 4);
      const boundary=summarizeAudit(report.boundary,offset);
      const limited = boundary.checked!==report.passages || boundary.unclear || report.semanticStatus !== 'complete' || gaps.length || report.missingRules?.length ||
        ['incomplete', 'not_required'].includes(report.gate.status) || report.specialReview?.chapter?.status === 'pending' ||
        report.specialReview?.pending || report.specialReview?.missing ||
        issues.some(issue => issue.basisStatus === 'pending');
      const result = { status: report.semanticStatus === 'cancelled' ? 'cancelled' : limited ? 'partial' : 'completed', documentId: doc.id, sourceHash: doc.hash,
        reportId: report.id, reviewer: report.model, channel: report.channel, calls: report.modelCalls, reused: report.reused,
        checkedAt: report.checked_at, ruleHash: report.ruleHash, ruleSources: report.ruleSources, missingRules: report.missingRules,
        gate: report.gate.status, semantic: report.semanticStatus, error: report.error, passages: report.passages,
        special: report.specialReview && { chapter: report.specialReview.chapter, missing: report.specialReview.missing,
          pending: report.specialReview.pending, unscoped: report.specialReview.unscoped }, reviewTokens: report.usage,
        totals: report.totals,boundary, uncheckedLines: gaps.slice(0, 20).map(row => row.line),
        issueCount: issues.length, issues: issues.slice(offset, offset + 10).map(({ id, line, category, quote, basisStatus, message, severity }) =>
          ({ id, line, category, quote, basisStatus, message, severity })),
        nextOffset: offset + 10 < Math.max(issues.length,boundary.total) ? offset + 10 : null,
        note: 'boundary 是人物认知回执。归因须核对前置出处，未勾完片段不能算通过。回执按段和分类统计。未配置门禁、依据不足、缺项和未执行必须说明，不能承诺每条规则均通过。' };
      onResult({ kind: 'review', documentId: doc.id, title: doc.title, sourceHash: doc.hash,
        reportId: report.id, reviewer: report.model, semantic: report.semanticStatus, gate: report.gate.status,
        totals: report.totals, passages: report.passages, issueCount: issues.length, limited: !!limited });
      return result;
    });

  register('compare_document_versions', '比较文档版本',
    '比较登记文档当前版和历史快照。默认比较上次保存前的版本，可传历史 hash。返回原句差异，并在对话提供版本比较与载入编辑稿入口。恢复由作者在阅读器内确认。',
    properties({ documentId: pointer, previousHash: hashField, offset: offsetField }),
    async ({ documentId, previousHash, offset = 0 }) => {
      const doc = await savedDocument(documentId);
      const { text, selected, snapshots, basis } = await versions(workspace, doc, previousHash);
      const diff = difference(text, doc.text);
      onResult({ kind: 'version', documentId: doc.id, title: doc.title, sourceHash: doc.hash, previousHash: selected });
      return { status: diff.truncated ? 'partial' : 'completed', documentId: doc.id, sourceHash: doc.hash,
        previousHash: selected, basis, diff, snapshots: snapshots.slice(offset, offset + 12),
        nextOffset: snapshots.length > offset + 12 ? offset + 12 : null,
        restore: doc.readOnly ? '只读资料不能直接恢复。' : '待作者选择载入为编辑稿并保存，尚未写回。' };
    });

  if (!task || !request) return;
  chapterTools(register,{workspace,task,author,request,signal,parent,mayWrite:mayWorkshop});
  evaluationTools(register,{workspace,task,author,request,signal,mayWrite});
  analysisTools(register,{workspace,request,signal,mayWrite});
  if(workspace.exploration)missionTools(register,{workspace,task,author,request,signal,mayWrite:()=>mayWrite()&&!failedWorkshop});
  addThirdBatchTools(register,{workspace, signal, parent, request, mayWrite, afterChange, author});
  const offered = new Map();
  register('restore_archived_materials', '查找和恢复已归档文件',
    '作者询问归档或要求恢复时使用。先不传 documentIds 列出本书已归档文件，再按明确要求提交相应编号并等待一次批准。不能覆盖原位置已有文件。',
    properties({ documentIds: { type: 'array', minItems: 1, maxItems: 12, items: pointer }, offset: offsetField }),
    async ({ documentIds, offset = 0 }) => {
      if (!documentIds) {
        const archived = Object.values(workspace.project.sourceHistory?.retired || {}).filter(row => row.archivedByAuthor);
        const files = archived.slice(offset, offset + 25).map(doc => ({
          documentId: doc.id, path: doc.path, sourceHash: doc.hash, title: doc.title }));
        for (const file of files) offered.set(file.documentId, file);
        return { status: 'completed', files, nextOffset: archived.length > offset + 25 ? offset + 25 : null };
      }
      if (!mayWrite()) throw new AppError('PREVIEW_ONLY', '当前只能查看归档。');
      if (documentIds.some(id => restoredIds.has(id))) throw new AppError('CONFLICT', '已处理过这份归档，请核对最新状态。');
      const files = documentIds.map(id => offered.get(id));
      if (!files.length || files.some(file => !file) || new Set(documentIds).size !== files.length) {
        throw new AppError('VALIDATION', '请先查找归档，再选择不同的归档文件。');
      }
      if (!await request({ type: 'restore_files', files })) return { status: 'denied' };
      await workspace.flushAuthorEdits?.();
      return workspace.exclusive(async () => {
        signal.throwIfAborted();
        await workspace.restoreWorkspaceFile({ files });
        for (const file of files) {
          restoredIds.add(file.documentId);
          offered.delete(file.documentId);
          const bytes = await workspace.store.read(file.path);
          if (!bytes || hash(bytes) !== file.sourceHash || workspaceFile(workspace, file.documentId)?.path !== file.path) {
            return { status: 'partial', verification: 'unverified', message: '提交后版本无法核实，请复查，勿重复恢复。' };
          }
        }
        return { status: 'applied', verification: 'verified', files };
      });
    });
  register('list_creative_progress', '查询创作待办',
    '查询本书活动或归档的创作任务、待议、暂缓原因与重启条件。查其他对话的任务备注须本轮授权。原始聊天另用 search_work_conversations。',
    properties({ query: { type: 'string', maxLength: 100 }, offset: offsetField }), async ({ query = '', offset = 0 }) => {
      if (!await request({ type: 'progress_read', query })) return { status: 'denied' };
      const matches = [];
      let skipped = 0;
      for (const entry of await workspace.listCreativeTasks()) {
        signal.throwIfAborted();
        if (!['active', 'archived'].includes(entry.status)) continue;
        try {
          const row = await readCreativeTask(workspace, entry.id);
          const pending = row.planningProgress?.pending || [];
          if (![row.title, row.goal, row.notes, ...pending].some(value => value?.includes(query))) continue;
          matches.push({ id: row.id, title: row.title, phase: row.phase, status: row.status,
            notes: row.notes, pending, updated: row.updated_at });
        } catch { skipped++; }
      }
      return { status: skipped ? 'partial' : 'completed', skipped, total: matches.length,
        matches: matches.slice(offset, offset + 4), nextOffset: matches.length > offset + 4 ? offset + 4 : null };
    });
  if (task.status !== 'active') return;
  register('defer_creative_topic', '记录暂缓事项',
    '作者明确要求暂缓或留待讨论时，将原话和重启条件追加到当前创作任务的备注，保留其他待办。quote 必须逐字来自本轮。不会结束当前任务或修改人物设定。',
    properties({ quote: { type: 'string', minLength: 2, maxLength: 800 } }, ['quote']), async ({ quote }) => {
      if (!quote?.trim() || !author.text.includes(quote)) throw new AppError('EVIDENCE', '需引用本轮作者原话。');
      if (!mayWrite()) throw new AppError('PREVIEW_ONLY', '当前仅预览，待议未保存。');
      if (savedNote) return quote === savedNote.quote ? savedNote :
        { status: 'not_saved', message: '仅已保存第一项，请另行登记其他待议。' };
      if (!await request({ type: 'defer_topic', query: quote })) return { status: 'denied' };
      signal.throwIfAborted();
      return workspace.exclusive(async () => {
        const current = await readCreativeTask(workspace, task.id);
        if (current.taskHash !== task.taskHash || current.status !== 'active') throw new AppError('CONFLICT', '任务已修改。');
        const addition = '待议 · ' + quote + '（来源 ' + author.id + '）';
        const notes = [current.notes, addition].filter(Boolean).join('\n');
        if (notes.length > 4000) throw new AppError('INPUT_LIMIT', '备注空间不足，请先整理旧备注。');
        signal.throwIfAborted();
        if (!current.notes.includes(addition)) {
          const next = structuredClone(workspace.project);
          await workspace.commit('记录创作待议', [creativeTaskChange(next, { ...current, notes })], next);
        }
        const updated = await readCreativeTask(workspace, task.id);
        onNote(updated);
        savedNote = { status: 'applied', verification: 'verified', taskId: task.id, quote, sourceId: author.id };
        return savedNote;
      });
    });
}
