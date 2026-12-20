import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { configure, fixture } from './helpers.mjs';
import { hash } from '../core/io.mjs';
import { listWorkspaceDirectory, prepareWorkspaceArchive, prepareWorkspaceEdit } from '../core/workspace-actions.mjs';
import { planningTarget, saveOutline } from '../core/planning.mjs';
import { importTextDocuments } from '../core/text-import.mjs';
import { updateBookDecision } from '../core/book-decisions.mjs';

async function scenario(t) {
  const calls = [], prompts = [];
  let steps = [];
  const f = await fixture('phase-one', { fetcher: async (_url, init) => {
    const packet = JSON.parse(init.body);
    if (!packet.stream) return Response.json({ choices: [{ message: { content: '{"results":[]}' }, finish_reason: 'stop' }],
      usage: { total_tokens: 30 } });
    const results = packet.messages.filter(row => row.role === 'tool');
    if (!results.length) prompts.push(packet.tools.map(row => row.function.name));
    else calls.push(JSON.parse(results.at(-1).content));
    const next = steps[results.length];
    const message = next ? { role: 'assistant', content: null, tool_calls: [{ id: 'step_' + results.length, type: 'function',
      function: { name: next[0], arguments: JSON.stringify(next[1]) } }] } : { role: 'assistant', content: '核实完毕。' };
    return Response.json({ id: 'phase', model: 'fixture', choices: [{ message, finish_reason: next ? 'tool_calls' : 'stop' }] });
  } });
  t.after(f.close);
  const w = f.workspace;
  await configure(w);
  const create = title => w.createCreativeTask({ kind: 'work', documentId: 'outline_work', title });
  const target = task => ({ taskId: task.id, documentId: task.documentId });
  const send = async (task, message, plan = [], options = {}) => {
    steps = plan;
    const { sourceHash } = await w.getCowriting(target(task));
    return w.sendCowriting({ ...target(task), sourceHash, message, desktop: true, filePermission: 'turn', ...options });
  };
  return { ...f, w, create, target, send, calls, prompts };
}

test('改动影响按登记依赖追踪，区分同名提及并过滤隐藏资料', async t => {
  const { w, create, send, calls } = await scenario(t);
  const task = await create('核对影响');
  const doc = w.documents.find(row => row.kind === 'setting');
  const chapter = w.documents.find(row => row.kind === 'chapter' && row.chapter === 1);
  const next = structuredClone(w.project);
  const add = (title, dependsOn, documents) => updateBookDecision(next,
    { topic: 'plot', title, dependsOn, documents, quote: title }, { text: title, status: 'tentative' });
  const root = add('能力限制', [], [doc.id]);
  const child = add('过河', [root.id], []);
  add('入城', [child.id], [chapter.id]);
  await w.commit('虚构关联', [], next);
  const tool = ['inspect_material_impact', { documentId: doc.id }];
  await send(task, '改这个设定会牵连哪里？', [tool]);
  assert.ok(calls[0].matches.some(row => row.depth === 2 && row.title === '入城'));
  assert.ok(calls[0].matches.some(row => row.documentId === chapter.id && row.excerpt));
  w.project.hiddenChapterMaterials = [chapter.id];
  await send(task, '再核对', [tool]);
  assert.equal(calls[1].status, 'partial');
  assert.ok(!calls[1].matches.some(row => row.documentId === chapter.id));
});

test('单章核对保留缺失回执，归还执行权，审计只含运行元数据', async t => {
  const { w, create, send, calls } = await scenario(t);
  const task = await create('稿件确认');
  const doc = w.documents.find(row => row.kind === 'chapter');
  const review = ['review_chapter', { documentId: doc.id }];
  const answer = await send(task, '检查一下，私有提示ABC', [review, review]);
  assert.equal(answer.status, 'completed', answer.error);
  assert.equal(calls[0].status, 'partial');
  assert.equal(calls[0].semantic, 'partial');
  assert.equal(calls[0].reportId, calls[1].reportId);
  assert.equal(w.controllers.size, 0);
  const audit = answer.messages.at(-1).audit;
  assert.ok(audit.dispatches[0].tools.includes('review_chapter'));
  assert.ok(audit.gaps.includes('review_chapter/partial'));
  assert.doesNotMatch(JSON.stringify(audit), /私有提示ABC|听潮诀/u);
  assert.ok(audit.firstVisibleMs != null);
});

test('核对同一句口语请求在不同入口下发的工具；阶段命中保留原计划和版本', async t => {
  const { w, create, send, calls, prompts } = await scenario(t);
  const task = await create('雾港');
  const plan = await w.saveRecord({ kind: 'plot_arc', title: '潮水归来', status: 'active', body: '码头停工',
    details: { fromChapter: 2, toChapter: 7, milestones: [{ id: 'whistle', title: '藏好紫檀笛', chapter: 6 }] } });
  const ask = '查一下以前说的紫檀笛';
  const result = await send(task, ask, [['search_work_materials', { query: '紫檀笛' }]]);
  assert.equal(calls[0].matches[0].stageId, plan.id);
  assert.equal(calls[0].matches[0].sourceHash, w.project.managedHeads['_创作管理/资料/' + plan.id + '.md'].hash);
  assert.deepEqual(result.messages.at(-1).audit.dispatches[0].tools, prompts[0]);
  const fork = await w.forkCowriting({ documentId: task.documentId, taskId: task.id, messageId: result.messages.at(-1).id });
  await send(fork, ask);
  assert.ok(prompts.at(-1).includes('search_work_conversations'));
  await send(task, ask, [], { readOnlyDiscussion: true, desktop: false });
  assert.ok(!prompts.at(-1).includes('review_chapter'));
  const chapter = w.documents.find(doc => doc.kind === 'chapter');
  await send(task, ask, [], { taskId: null, documentId: chapter.id, sourceHash: chapter.hash, mode: 'draft' });
  assert.ok(prompts.at(-1).includes('submit_draft'));
  assert.ok(!prompts.at(-1).includes('defer_creative_topic'));
});

test('暂缓事项单次授权、重复调用只保存一次，拒绝后不能从新任务读取', async t => {
  const { w, create, send, calls } = await scenario(t);
  const task = await create('当前');
  const quote = '机器名字等结局确认后再说';
  const defer = ['defer_creative_topic', { quote }];
  w.notify = event => {
    if (!event.fileApproval) return;
    w.respondCowritingFileApproval({ documentId: event.documentId, taskId: event.taskId,
      approvalId: event.fileApproval.id, decision: event.taskId === task.id ? 'once' : 'deny' });
  };
  await send(task, quote, [defer, defer]);
  const actual = await w.getCreativeTask({ id: task.id });
  assert.equal(actual.notes.split(quote).length, 2);
  assert.equal(actual.status, 'active');
  const second = await create('新会话');
  await send(second, '查待办', [['list_creative_progress', {}]]);
  assert.deepEqual(calls.at(-1), { status: 'denied' });
});

test('版本比较不写回，隐藏资料和未授权恢复被拒绝', async t => {
  const { w, create, send, calls, read } = await scenario(t);
  const task = await create('比对');
  const [doc] = await importTextDocuments(w, [{ title: '航程', text: '北岸' }]);
  await w.saveDocument({ documentId: doc.id, expectedHash: doc.hash, text: '南岸' });
  const compare = ['compare_document_versions', { documentId: doc.id }];
  await send(task, '版本差异', [compare]);
  assert.equal(calls.at(-1).diff.before, '北岸');
  assert.equal(await read(doc.path), '南岸');
  w.project.hiddenChapterMaterials = [doc.id];
  await send(task, '再查', [compare]);
  assert.equal(calls.at(-1).code, 'NOT_FOUND');
  w.project.hiddenChapterMaterials = [];
  await w.archiveWorkspaceFiles(prepareWorkspaceArchive(w, [doc.id]));
  w.notify = event => {
    if (event.fileApproval) w.respondCowritingFileApproval({ documentId: task.documentId, taskId: task.id,
      approvalId: event.fileApproval.id, decision: 'deny' });
  };
  await send(task, '恢复资料', [['restore_archived_materials', {}], ['restore_archived_materials', { documentIds: [doc.id] }]]);
  assert.equal(calls.at(-1).status, 'denied');
  assert.equal(await w.store.read(doc.path), null);
});

test('授权限本轮关键词，包含分支原话，排除已隐藏和删除的消息，拒绝不会升级文件权限', async t => {
  const { w, create, send, calls, prompts, target } = await scenario(t);
  const first = await create('主对话');
  const before = await send(first, '暗号雨桥，第一处。');
  const branch = await w.forkCowriting({ ...target(first), messageId: before.messages.at(-1).id });
  await send(branch, '雨桥的分支原话。');
  const hidden = await send(first, '雨桥隐藏片段。');
  await w.setCowritingMessageVisibility({ ...target(first), messageId: hidden.messages.at(-2).id, hidden: true });
  const deleted = await create('雨桥已删除');
  await send(deleted, '雨桥丢弃片段。');
  await w.saveCreativeTask({ id: deleted.id, expectedHash: deleted.taskHash, status: 'deleted' });
  const grants = [];
  w.notify = event => {
    if (!event.fileApproval) return;
    const { id, action } = event.fileApproval;
    grants.push(action.query);
    const request = { ...target(task), approvalId: id };
    assert.throws(() => w.respondCowritingFileApproval({ ...request, decision: 'chat' }), { code: 'VALIDATION' });
    w.respondCowritingFileApproval({ ...request, decision: grants.length === 1 ? 'once' : 'deny' });
  };
  const task = await create('新对话');
  const ask = ['search_work_conversations', { query: '雨桥' }];
  const result = await send(task, '查上回', [ask, ask, ['search_work_conversations', { query: '其他' }], ['inspect_workspace_state', {}]]);
  assert.equal(result.status, 'completed', result.error);
  assert.ok(calls[0].matches.some(row => row.branch && row.excerpt.includes('分支原话')));
  assert.doesNotMatch(JSON.stringify(calls), /隐藏片段|丢弃片段/);
  assert.equal(calls[2].status, 'denied');
  assert.equal(calls[3].filePermission, 'turn');
  await send(task, '再查', [ask]);
  assert.equal(calls.at(-1).status, 'denied');
  assert.deepEqual(grants, ['雨桥', '其他', '雨桥']);
  await send(task, '只读', [], { readOnlyDiscussion: true, desktop: false });
  assert.ok(!prompts.at(-1).includes('search_work_conversations'));
});

test('资料原词命中有版本依据，手改挡住写入，资料可从同一回执撤回', async t => {
  const { w, create, send, calls, read } = await scenario(t);
  const [file] = await importTextDocuments(w, [{ title: '船期表', text: '暗潮于午夜退去。' }]);
  const task = await create('讨论船期');
  const edit = ['prepare_workspace_edit', { documentId: file.id, sourceHash: file.hash, edits: [{ before: '午夜', after: '子时' }] }];
  const inspect = ['inspect_workspace_state', { documentId: file.id }];
  await send(task, '找到暗潮', [['search_work_materials', { query: '暗潮' }]]);
  assert.equal(calls[0].matches[0].sourceHash, file.hash);
  w.flushAuthorEdits = () => w.setDraft({ documentId: file.id, baseHash: file.hash, text: '作者手改' });
  const refused = await send(task, '改船期', [edit, inspect]);
  assert.equal(refused.status, 'completed', refused.error);
  assert.equal(calls[1].code, 'UNSAVED_DRAFT');
  assert.equal(calls[2].document.blocked, 'UNSAVED_DRAFT');
  assert.equal((await w.readDocument(file.id)).draft.text, '作者手改');
  delete w.flushAuthorEdits;
  await w.clearDraft(file.id);
  const response = await send(task, '把午夜改成子时', [edit, inspect]);
  assert.equal(response.status, 'completed', response.error);
  assert.equal(calls[3].status, 'applied');
  assert.equal(calls[4].document.undoInReader, true);
  assert.equal(calls[4].lastFileOperation.receiptId, calls[3].receiptId);
  assert.match(await read(file.path), /子时/);
  await w.undoCowritingDraftEdit({ documentId: file.id, sourceHash: calls[3].appliedHash });
  assert.match(await read(file.path), /午夜/);
  await assert.rejects(w.undoCowritingDraftEdit({ documentId: file.id, sourceHash: calls[3].appliedHash }), { code: 'CONFLICT' });
});

test('批准期间作者修改原件，同轮再次提交不会二次申请或覆盖，保留冲突回执', async t => {
  const { w, create, send, calls, write, read, target } = await scenario(t);
  const [doc] = await importTextDocuments(w, [{ title: '渡口便条', text: '明早开船。' }]);
  const task = await create('试写冲突');
  const proposed = ['prepare_workspace_edit', { documentId: doc.id, sourceHash: doc.hash,
    edits: [{ before: '明早', after: '今晚' }] }];
  let count = 0;
  w.notify = async event => {
    if (!event.fileApproval) return;
    count++;
    await write(doc.path, '明早开船。手改。');
    w.respondCowritingFileApproval({ ...target(task), approvalId: event.fileApproval.id, decision: 'once' });
  };
  const retry = ['prepare_workspace_edit', { ...proposed[1], sourceHash: hash('明早开船。手改。') }];
  const result = await send(task, '请改渡口便条', [proposed, retry], { filePermission: 'ask' });
  assert.equal(count, 1);
  assert.deepEqual(calls.map(row => row.code), ['CONFLICT', 'CONFLICT']);
  assert.match(result.messages.at(-1).text, /版本已变化/u);
  assert.equal(await read(doc.path), '明早开船。手改。');
});

test('章纲的独立恢复稿阻止 Agent 通过登记文档覆盖', async t => {
  const { w } = await scenario(t);
  const id = 'outline_chapter_3';
  await saveOutline(w, { documentId: id, expectedHash: hash(''), text: '清晨出航' });
  const file = w.documents.find(doc => doc.path === planningTarget(id).path);
  await w.setWritingRecovery({ documentId: id, baseHash: file.hash, text: '手改保留' });
  await assert.rejects(prepareWorkspaceEdit(w, { documentId: file.id, sourceHash: file.hash,
    edits: [{ before: '清晨', after: '夜间' }] }, true), { code: 'UNSAVED_DRAFT' });
});

test('目录按登记状态、格式与文件版本筛选，隐藏资料不进入同版清单', async t => {
  const { w, write } = await scenario(t);
  await write('线索/甲.txt', '待登记');
  await write('线索/乙.doc', '格式样本');
  assert.equal((await listWorkspaceDirectory(w, { folder: '线索', filter: 'unregistered' })).matching, 2);
  const unsupported = await listWorkspaceDirectory(w, { folder: '线索', filter: 'unsupported' });
  assert.deepEqual(unsupported.entries.map(row => row.name), ['乙.doc']);
  const a = w.documents.find(doc => doc.kind === 'chapter');
  const b = w.documents.find(doc => doc.kind === 'chapter' && doc.id !== a.id);
  await w.saveDocument({ documentId: b.id, expectedHash: b.hash, text: a.text });
  const check = () => listWorkspaceDirectory(w, { folder: '05-剧本/正文', filter: 'duplicates' });
  assert.equal((await check()).matching, 2);
  w.project.hiddenChapterMaterials = [a.id];
  assert.equal((await check()).matching, 0);
});

test('批量归档和恢复整批校验，目标占用时全部保留，恢复后沿用原 ID', async t => {
  const { w, write } = await scenario(t);
  const docs = await importTextDocuments(w, [{ title: '北港', text: '北港一' }, { title: '南港', text: '南港一' }]);
  const action = prepareWorkspaceArchive(w, docs.map(d => d.id));
  await w.archiveWorkspaceFiles(action);
  await write(docs[1].path, '后来手写的内容');
  await assert.rejects(w.restoreWorkspaceFile(action), { code: 'CONFLICT' });
  assert.equal(await w.store.read(docs[0].path), null);
  await fs.unlink(await w.store.resolve(docs[1].path));
  await w.restoreWorkspaceFile(action);
  assert.ok(docs.every(doc => w.doc(doc.id).hash === doc.hash));
  await w.archiveWorkspaceFiles(action);
  const archive = (await w.store.history()).find(row => row.label === '归档草稿与导入文本');
  await w.undoBatch(archive.id);
  assert.ok(docs.every(doc => w.doc(doc.id).hash === doc.hash));
});

test('批次写入中断会停止共写，恢复后回执与磁盘一致，后续手改阻止撤销', async t => {
  const { w, create, send, read } = await scenario(t);
  const [doc] = await importTextDocuments(w, [{ title: '验收登记', text: '原件甲' }]);
  const task = await create('虚构写入中断');
  const batch = w.store.batch.bind(w.store);
  w.store.batch = (label, changes, options) => label === '应用 Agent 资料修改'
    ? batch(label, changes, { afterWrite: () => { throw new Error('中断'); } }) : batch(label, changes, options);
  const operation = ['prepare_workspace_edit', { documentId: doc.id, sourceHash: doc.hash, edits: [{ before: '甲', after: '乙' }] }];
  await assert.rejects(send(task, '请修改', [operation]), { code: 'RECOVERY_REQUIRED' });
  assert.equal(w.recovery.length, 1);
  const [{ id }] = w.recovery;
  w.recovery = await w.store.recover();
  w.project = JSON.parse(await read('_创作管理/project.json'));
  await w.refresh();
  assert.match(await read(doc.path), /原件乙/u);
  const record = await w.getCowriting({ documentId: task.documentId, taskId: task.id });
  assert.equal(record.messages.at(-1).workspaceAction.appliedHash, w.doc(doc.id).hash);
  await w.setDraft({ documentId: doc.id, baseHash: w.doc(doc.id).hash, text: '作者下一版' });
  await assert.rejects(w.undoBatch(id), { code: 'UNSAVED_DRAFT' });
});

test('中断批次先验全部目标快照，损坏时停止恢复或撤回，规范化别名不可重复写', async t => {
  const { w, write, read } = await scenario(t);
  const paths = ['资料/甲.md', '资料/乙.md', '资料/丙.md'];
  for (const name of paths) await write(name, '旧');
  const changes = paths.map(path => ({ path, expectedHash: hash('旧'), text: '新' }));
  await assert.rejects(w.store.batch('重复', [changes[0], { ...changes[0], path: '资料/./甲.md' }]), { code: 'DUPLICATE_PATH' });
  await assert.rejects(w.store.batch('中断', changes, { afterWrite: () => { throw new Error('中断'); } }), { code: 'RECOVERY_REQUIRED' });
  const [batch] = await w.store.recover(false);
  await write(`_创作管理/历史/${batch.id}/2.after`, '损坏');
  await assert.rejects(w.store.recover(), { code: 'DAMAGED_SNAPSHOT' });
  assert.equal(await read(paths[1]), '旧');
  await write(`_创作管理/历史/${batch.id}/0.before`, '损坏');
  await assert.rejects(w.store.abandonRecovery(batch.id), { code: 'DAMAGED_SNAPSHOT' });
  assert.equal(await read(paths[0]), '新');
});
