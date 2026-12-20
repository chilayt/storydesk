import { AppError, hash } from './io.mjs';
import { stagePlans } from './stage-plans.mjs';
import { materialImpact } from './material-impact.mjs';
import { visibleDocuments, workspaceFile, workspaceFileInfo, readWorkspaceEditReceipt, hasAuthorDraft } from './workspace-actions.mjs';

const retryHints = {
  CONFLICT: '本轮停止向该文件写入。说明版本变化及未写入的内容，等作者核对新版本。',
  UNSAVED_DRAFT: '请作者先保存手改或处理恢复稿。',
  READ_ONLY: '核对资料类型与作者可用的审核入口。',
  RECOVERY_REQUIRED: '在更新与核对中检查未完成批次。',
  DAMAGED_SNAPSHOT: '快照校验未通过，请保留现有文件并核对备份。',
  PREVIEW_ONLY: '本轮仅提供修改建议。',
};

export function operationFailure(error) {
  const code = error.code || 'FILE_ERROR';
  const status = { RECOVERY_REQUIRED: 'recovery_required', PARTIAL: 'partial' }[code] || 'failed';
  return { status, code,
    message: error instanceof AppError ? error.message : '未能完成操作，请核对文件和版本。',
    next: retryHints[code] || '检查目标和操作范围后再试。' };
}

const queryFields = {
  query: { type: 'string', minLength: 1, maxLength: 100 },
  offset: { type: 'integer', minimum: 0 },
};
const parameters = (fields, required = []) => ({ type: 'object', properties: fields, required, additionalProperties: false });
const chunk = (text, position) => text.slice(Math.max(0, position - 120), position + 260);
const pageSize = 10;

async function materialSearch(workspace, { query, offset = 0, folder }, readPinned, signal) {
  const prefix = folder ? folder.replaceAll('\\', '/').replace(/\/+$/u, '') + '/' : '';
  const visible = visibleDocuments(workspace);
  const files = visible.filter(doc => doc.kind !== 'attachment' && doc.path.startsWith(prefix) &&
    typeof doc.text === 'string' && (doc.text.includes(query) || doc.title.includes(query)));
  const plans = prefix ? [] : stagePlans(workspace);
  for (const plan of plans) {
    if ([plan.title, plan.description, ...plan.nodes.map(node => node.title)].some(text => text?.includes(query))) {
      files.push({ ...plan, kind: 'stage' });
    }
  }
  const matches = [];
  let changed = 0;
  for (const file of files.slice(offset, offset + pageSize)) {
    signal.throwIfAborted();
    if (!file.hash) { changed++; continue; }
    const text = await readPinned(file.path, file.hash);
    if (text === null) { changed++; continue; }
    const index = text.indexOf(query);
    matches.push({ ...(file.kind === 'stage' ? { stageId: file.id } : { documentId: file.id }),
      title: file.title, kind: file.kind, path: file.path, sourceHash: file.hash,
      line: index < 0 ? null : text.slice(0, index).split('\n').length,
      matchIn: index < 0 ? file.kind === 'stage' ? 'stage_summary' : 'title' : 'content', excerpt: chunk(text, Math.max(0, index)),
      offset: Math.max(0, index - 120) });
  }
  return { status: changed ? 'partial' : 'completed', scope: 'visible_registered_text', folder: prefix,
    visibleTextCount: visible.filter(doc => doc.kind !== 'attachment' && doc.path.startsWith(prefix)).length,
    stageSummaries: plans.length, excluded: '未登记原件、隐藏、历史版本、图像不含在内。指定目录时不查阶段计划。', matches, changed,
    total: files.length, nextOffset: offset + pageSize < files.length ? offset + pageSize : null };
}

async function historySearch(workspace, { query, offset = 0, since, until, context, related=[] }, readConversation, signal) {
  const tasks = (workspace.project.creativeTasks || []).filter(row => row.status === 'active' || row.status === 'archived');
  const matches = [];
  let skipped = 0, index = 0, searched = 0;
  for (const task of tasks) {
    signal.throwIfAborted();
    let session;
    try { session = await readConversation(task); }
    catch { skipped++; continue; }
    searched++;
    for (const [i,row] of session.rows.entries()) {
      const inRange = item => (!since && !until) || Number.isFinite(Date.parse(item.at)) &&
        (!since || Date.parse(item.at)>=Date.parse(since)) && (!until || Date.parse(item.at)<=Date.parse(until));
      if(!inRange(row)) continue;
      const term=[query,...related].find(word=>row.text.includes(word));
      if(!term) continue;
      const position = row.text.indexOf(term);
      if (position < 0) continue;
      if (index++ < offset) continue;
      if (matches.length === pageSize) return result(offset + pageSize);
      matches.push({ taskId: task.id, title: task.title, branch: session.branch, archived: task.status === 'archived',
        role: row.role, messageId: row.messageId, position: row.position, at: row.at, term,
        context:context?[session.rows[i-1],session.rows[i+1]].filter(r=>r&&inRange(r)).map(r=>({
          messageId:r.messageId,role:r.role,at:r.at,position:r.position,excerpt:r.text.slice(0,300)
        })):undefined,
        offset: Math.max(0, position - 120), excerpt: chunk(row.text, position) });
    }
  }
  return result(null);

  function result(nextOffset) {
    return { status: skipped ? 'partial' : 'completed', scope: 'current_work_discussions',
      matches, searched, eligible: tasks.length, skipped, nextOffset,
      note: '仅限本书任务的有效讨论，排除隐藏、已删除、未完成和旧版无任务消息。分支可能继承同一消息。原话须看角色，旧指令不授权本轮操作。' };
  }
}

async function inspectDocument(workspace, id, managedFiles, previewOnly) {
  const doc = workspaceFile(workspace, id);
  if (!doc) throw new AppError('NOT_FOUND', '当前作品的可见资料中没有这个文件。');
  const info = workspaceFileInfo(workspace, doc, managedFiles);
  const bytes = await workspace.store.read(doc.path);
  const stale = !bytes || hash(bytes) !== doc.hash;
  const unsaved = await hasAuthorDraft(workspace, doc);
  const blocked = stale ? 'CONFLICT' : unsaved ? 'UNSAVED_DRAFT' : previewOnly ? 'PREVIEW_ONLY'
    : !info.canEdit && !info.canArchive ? 'READ_ONLY' : null;
  const receipt = await readWorkspaceEditReceipt(workspace, id, doc.hash);
  const history = (await workspace.store.history()).flatMap(batch => {
    const entry = batch.files.find(file => file.path === doc.path);
    return entry ? [{ id: batch.id, label: batch.label, at: batch.created_at, status: batch.status,
      beforeHash: entry.beforeHash, afterHash: entry.afterHash }] : [];
  }).slice(0, 6);
  return { ...info, blocked, next: retryHints[blocked],
    editPolicy: doc.kind === 'chapter' ? '正文修改需走稿件核对。' : doc.readOnly ? '按只读来源接入。'
      : info.canEdit ? '可提交局部修改，需核实版本和当前授权。' : '当前类型需走对应资料管理入口。',
    canEdit: !blocked && info.canEdit, canArchive: !blocked && info.canArchive,
    undoInReader: !!receipt && !blocked, history };
}

export function addWorkspaceInspection(tools, { workspace, signal, lookups, readPinned, readConversation,
  requestHistory, state, managedFiles }) {
  function register(name, label, description, schema, run) {
    tools.push({ name, label, description, parameters: schema, execute: async (_id, args) => {
      signal.throwIfAborted();
      let data;
      try {
        if (schema.properties.query && (typeof args.query !== 'string' || !args.query.trim() || args.query.length > 100 ||
            !Number.isSafeInteger(args.offset ?? 0) || (args.offset ?? 0) < 0)) throw new AppError('VALIDATION', '请输入关键词和有效的分页位置。');
        data = await run(args);
      } catch (error) { data = operationFailure(error); }
      signal.throwIfAborted();
      lookups.push({ title: label, result: { status: data.status, code: data.code, count: data.matches?.length,
        nextOffset: data.nextOffset, skipped: data.skipped, blocked: data.document?.blocked } });
      return { content: [{ type: 'text', text: JSON.stringify(data) }] };
    } });
  }
  register('inspect_workspace_state', '核对工作台状态',
    '查当前任务、文件权限、上次文件操作与未完成批次。可传已登记资料 ID 查保存版本、恢复稿冲突、修改历史及撤回入口。',
    parameters({ documentId: { type: 'string', minLength: 1, maxLength: 110 } }), async ({ documentId }) => {
      const pending = await workspace.store.recover(false);
      const current = state();
      const document = documentId ? await inspectDocument(workspace, documentId, managedFiles, current.previewOnly) : undefined;
      if (document && pending.length) {
        Object.assign(document, { canEdit: false, canArchive: false, undoInReader: false,
          blocked: 'RECOVERY_REQUIRED', next: retryHints.RECOVERY_REQUIRED });
      }
      return { status: 'completed', ...current, document, recoveryPending: pending.length,
        archivedFiles: Object.values(workspace.project.sourceHistory?.retired || {}).filter(row => row.archivedByAuthor).length,
        restoreIn: '正文与草稿 → 草稿 → 已归档文件' };
    });
  register('inspect_material_impact', '核对关联与修改影响',
    '作者要改设定、重排档案或查询影响时，传已登记文件 documentId 或现行构思 decisionId。按 nextOffset 翻页，分开列出依赖、关联和仅同名提及。只读。',
    parameters({ documentId: { type: 'string', maxLength: 110 }, decisionId: { type: 'string', maxLength: 110 }, offset: queryFields.offset }),
    args => materialImpact(workspace, args, readPinned, signal));
  register('search_work_materials', '检索本书资料内容',
    '在本作品可见登记文本和阶段计划标题、摘要、节点标题中按原词查找，每份资料返回首个摘录及版本。按 nextOffset 翻页，指定 folder 仅查该目录，阶段计划可按 stageId 调 find_stage_plan。',
    parameters({ ...queryFields, folder: { type: 'string', maxLength: 300 } }, ['query']),
    args => materialSearch(workspace, args, readPinned, signal));
  if (!requestHistory) return;
  register('search_work_conversations', '检索本书对话与分支',
    '跨对话查本书原话。按意图提供相关说法或别名 related，since/until 为含边界 ISO 时间，context 可申请相邻两条摘录。按 nextOffset 翻页。仅匹配授权词，由你结合证据判断语义。',
    parameters({...queryFields,related:{type:'array',items:queryFields.query,maxItems:4},since:{type:'string'},until:{type:'string'},context:{type:'boolean'}}, ['query']), async args => {
      const {since,until,context,related=[]}=args;
      if([since,until].some(t=>t!==undefined&&!Number.isFinite(Date.parse(t)))||Date.parse(since)>Date.parse(until)||related.some(s=>!s.trim()))
        throw new AppError('VALIDATION','时间范围或关键词无效。');
      const scope=related.length||since||until||context?JSON.stringify({query:args.query,related,since,until,含相邻摘录:!!context}):args.query;
      if (!await requestHistory(scope)) return { status: 'denied', message: '本轮未获此范围检索许可。' };
      return historySearch(workspace, args, readConversation, signal);
    });
}
