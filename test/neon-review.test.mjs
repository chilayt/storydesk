import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture, chapterText, configure } from './helpers.mjs';
import { neonReviewRequested } from '../core/neon-review-intent.mjs';
import { buildNeonReview } from '../core/neon-review.mjs';

test('Neon 只收到外部复核任务，本地保存和启动指令留在原对话', async t => {
  const f = await fixture('neon-task-scope');
  t.after(f.close);
  const source = f.workspace.documents.find(row => row.kind === 'chapter');
  const message = '先把虚构设定都保存好。就在这个工作区里面保存起来。把工作区的路径发给其他 Agent。' +
    '再次调用一下这个 Anti Gravity。调用它 CLI 模型使用 Neo，思考模式中等就行。' +
    '你可以让他把这部分内容再复核一遍，同时呢问问他有没有什么新的想法？哪些部分还可以增加？';
  const options = { preparedText: '虚构的海岛城邦由港务长主持。' };
  const sent = await buildNeonReview(f.workspace, source, message, [], [], options);
  assert.match(sent.blocks[0].text, /外部复审者/u);
  assert.doesNotMatch(sent.text, /保存起来|工作区的路径|调用它 CLI|思考模式中等/u);
  assert.match(sent.blocks.at(-1).text, /复核一遍.*新的想法/u);
  assert.match(sent.text, /哪些部分还可以增加/u);
  const former = await buildNeonReview(f.workspace, source, message, [], [], { ...options, packetVersion: 2 });
  assert.equal(former.blocks.at(-1).text, message);
  const fictional = '请复核人物把档案保存到哪里，是否与前一幕一致。';
  const narrative = await buildNeonReview(f.workspace, source, fictional, [], [], options);
  assert.equal(narrative.blocks.at(-1).text, fictional);
});

test('Neon 送审只在明确委托时准备资料，提交前重核原文与设定', async t => {
  assert.ok(neonReviewRequested('请让 Gemini Neon 复审一下这两段'));
  assert.ok(neonReviewRequested('再试试，把这部分跟antigravity的neon讨论一下'));
  assert.ok(neonReviewRequested('把刚才的章纲交给 Antigravity 的 Gemini 4 Neon 复审'));
  assert.ok(neonReviewRequested('复核这段内容，问一下 Neon'));
  assert.ok(neonReviewRequested('让Neon帮我们搭一个整体框架，结合之前讨论的结果'));
  assert.ok(neonReviewRequested('把刚才讨论的内容发给Neon'));
  assert.ok(neonReviewRequested('给Neon发信息，问他怎么改'));
  assert.ok(!neonReviewRequested('讨论归讨论，先别让 Neon 复审'));
  assert.ok(!neonReviewRequested('我刚才发给 Neon 了'));
  assert.ok(!neonReviewRequested('先别让 Neon 复审这两段'));
  assert.ok(!neonReviewRequested('Neon 怎么复审这两段？'));
  assert.ok(!neonReviewRequested('为什么和 Antigravity 的 Neon 讨论不了？'));
  assert.ok(!neonReviewRequested('先别跟 Antigravity 的 Neon 讨论这部分'));
  const f = await fixture('neon-review');
  t.after(f.close);
  const w = f.workspace;
  const source = w.documents.find(row => row.kind === 'chapter' && row.chapter === 1);
  const setting = w.documents.find(row => row.kind === 'setting');
  await w.updateSettingMeta({ documentId: setting.id, expectedHash: setting.hash, category: '武学体系', nature: 'fiction', confirmed: true });
  const task = await w.createCreativeTask({ kind: 'chapter', documentId: source.id, sceneId: null, title: '复审虚构稿' });
  const target = { documentId: source.id, sceneId: null, taskId: task.id };
  const references = ['七月廿三，阿青在渡口遇见沈舟。', '阿青把《听潮诀》交给沈舟。'].map(text => {
    const start = chapterText.indexOf(text);
    return { kind: 'document', id: source.id, hash: source.hash, title: source.title, selection: { text, start, end: start + text.length } };
  });
  const request = { ...target, sourceHash: source.hash, message: '让 Neon 复审这两段', references };
  const needsMore = await w.prepareNeonReview({ ...request, references: references.slice(0, 1) });
  assert.equal(needsMore.messages.at(-1).neonReview, undefined);
  const preview = await w.prepareNeonReview(request);
  const { id: messageId, neonReview } = preview.messages.at(-1);
  assert.equal(neonReview.receipt, null);
  assert.equal(neonReview.blocks.filter(row => row.title.startsWith('原文')).length, 2);
  assert.match(neonReview.blocks.find(row => row.title.startsWith('相关设定')).text, /此功只增长听力/);
  const approval = { ...target, messageId };
  const run = await w.beginNeonReview(approval);
  assert.equal(run.text, neonReview.blocks.map(row => `【${row.title}】\n${row.text}`).join('\n\n'));
  assert.ok(!run.text.includes('明日去北城'));
  assert.ok(!run.text.includes(w.root));
  await assert.rejects(w.beginNeonReview(approval), { code: 'CONFLICT' });
  assert.equal(await w.finishNeonReview({ ...approval, runId: run.runId, status: 'completed', text: '复审意见' }), true);
  assert.equal((await w.getCowriting(target)).messages.at(-1).neonReview.receipt.text, '复审意见');
  await assert.rejects(w.beginNeonReview(approval), { code: 'CONFLICT' });

  const old = await w.prepareNeonReview(request);
  const oldApproval = { ...target, messageId: old.messages.at(-1).id };
  const oldRun = await w.beginNeonReview(oldApproval);
  await w.finishNeonReview({ ...oldApproval, runId: oldRun.runId, status: 'completed',
    text: '\n⚠ agent executor error: generating and executing: Error 429 RESOURCE_EXHAUSTED quotaId: GenerateRequests-FreeTier' });
  const misclassified = (await w.getCowriting(target)).messages.at(-1).neonReview.receipt;
  assert.equal(misclassified.status, 'failed');
  assert.equal(misclassified.text, '');
  assert.match(misclassified.error, /429.*免费额度/);
  const recovery = await w.beginNeonReview(oldApproval);
  await w.finishNeonReview({ ...oldApproval, runId: recovery.runId, status: 'completed', text: '可重新送审' });

  const next = await w.prepareNeonReview(request);
  const updatedSetting = w.doc(setting.id);
  await w.updateSettingMeta({ documentId: setting.id, expectedHash: updatedSetting.hash,
    category: '武学体系', nature: 'fiction', confirmed: false });
  await assert.rejects(w.beginNeonReview({ ...target, messageId: next.messages.at(-1).id }), { code: 'CONFLICT' });
  await f.write(source.path, chapterText.replace('阿青在渡口遇见沈舟', '阿青在路口遇见沈舟'));
  await assert.rejects(w.beginNeonReview({ ...target, messageId: next.messages.at(-1).id }), { code: 'CONFLICT' });
});

test('自然跟进只引用同一对话的有效讨论，略过 Neon 权限误答', async t => {
  const f = await fixture('neon-discussion');
  t.after(f.close);
  const w = f.workspace, documentId = 'outline_work', sceneId = null;
  const task = await w.createCreativeTask({ kind: 'work', documentId, sceneId, title: '虚构设定讨论' });
  const target = { documentId, sceneId, taskId: task.id };
  const { sourceHash } = await w.getCowriting(target);
  const question = '主角站在渡口时正在犹豫，不知道该不该把听潮诀交给船工。';
  const reply = '他可以先从检查渡口水位开始，发现摆渡船的绳结松了。\n\n他帮船工重新系绳，直到船到岸边才决定要不要交出听潮诀。这个安排让他的判断受人物和处境影响。';
  const refusal = '这是独立的沙盒环境，没有网络接口或本地命令行权限，无法连接外部 Antigravity 或调起 Neon 模型。';
  const log = '_创作管理/共写/cowrite_outline_work.ending.' + task.id + '.json';
  const record = { schema: 1, workId: w.project.id, ...target, status: 'completed', messages: [
    { role: 'author', id: 'author_prior', text: '我还有一道和眼下无关的问题。' },
    { role: 'assistant', id: 'assistant_prior', text: '不应被整段复制进去的早期互动。' },
    { role: 'author', id: 'author_design', text: question },
    { role: 'assistant', id: 'assistant_design', text: reply },
    { role: 'author', id: 'author_neon', text: '再试试，把这部分跟antigravity的neon讨论一下' },
    { role: 'assistant', id: 'assistant_refusal', text: refusal },
  ] };
  await f.write(log, JSON.stringify(record));
  const message = '再试试，把这部分跟antigravity的neon讨论一下';
  const prepared = await w.prepareNeonReview({ ...target, sourceHash, message, resumeFromId: 'author_neon' });
  assert.equal(prepared.messages.filter(item => item.role === 'author' && item.text === message).length, 1);
  await assert.rejects(w.prepareNeonReview({ ...target, sourceHash, message, resumeFromId: 'author_neon' }), { code: 'CONFLICT' });
  const row = prepared.messages.at(-1);
  assert.deepEqual(row.neonReview.blocks.slice(1, 3).map(block => block.text), [question, reply]);
  assert.ok(row.neonReview.blocks.every(block => !block.text.includes('沙盒') && !block.text.includes('早期互动')));
  const first = await w.beginNeonReview({ ...target, messageId: row.id });
  assert.match(first.text, /渡口水位/);
  await w.finishNeonReview({ ...target, messageId: row.id, runId: first.runId, status: 'completed', text: '可送审' });
  const follow = '他的这部分的回复已经看过。让 Neon 帮我们搭一个框架，结合之前讨论的结果。\n\n一定要告诉他：把确定的设定和备选意见分开。';
  const followView = await w.prepareNeonReview({ ...target, sourceHash, message: follow });
  const followCard = followView.messages.at(-1);
  assert.equal(followCard.neonReview.blocks.find(block => block.title === '本轮问题').text, follow);
  assert.ok(!followCard.neonReview.blocks.some(block => block.title.startsWith('原文')));
  assert.equal(followCard.neonReview.blocks.find(block => block.title.includes('上次 Neon 回复')).text, '可送审');
  assert.deepEqual(followCard.neonReview.blocks.filter(block => block.title.startsWith('原对话')).map(block => block.text), [question, reply]);
  const followRun = await w.beginNeonReview({ ...target, messageId: followCard.id });
  assert.match(followRun.text, /把确定的设定和备选意见分开/);
  await w.finishNeonReview({ ...target, messageId: followCard.id, runId: followRun.runId, status: 'completed', text: '框架候选' });
  const draft = await w.prepareNeonReview({ ...target, sourceHash, message });
  await w.setCowritingMessageVisibility({ ...target, messageId: 'assistant_design', hidden: true });
  await assert.rejects(w.beginNeonReview({ ...target, messageId: draft.messages.at(-1).id }), { code: 'CONFLICT' });
  const missing = await w.prepareNeonReview({ ...target, sourceHash, message: '让 Neon 复审这两段' });
  assert.equal(missing.messages.at(-1).neonReview, undefined);
});

test('普通跟进读取同一对话完成的 Neon 原始回复并记录实际依据', async t => {
  const captured = [];
  const f = await fixture('neon-follow-up', { fetcher: async (_url, init) => {
    const packet = JSON.parse(init.body);
    const user = packet.messages.findLast(row => row.role === 'user');
    captured.push(JSON.parse(typeof user.content === 'string' ? user.content : user.content.map(part => part.text).join('')));
    const chunk = delta => 'data: ' + JSON.stringify({ id: 'fixture', model: packet.model,
      choices: [{ index: 0, delta, finish_reason: delta.content ? null : 'stop' }] }) + '\n\n';
    return new Response(chunk({ content: '关于双闸的意见应列作候选。' }) + chunk({}) + 'data: [DONE]\n\n',
      { headers: { 'content-type': 'text/event-stream' } });
  } });
  t.after(f.close);
  const w = f.workspace, documentId = 'outline_work', sceneId = null;
  await configure(w);
  await w.updateSettings({ writingModel: 'analysis' });
  const task = await w.createCreativeTask({ kind: 'work', documentId, sceneId, title: '虚构续谈' });
  const target = { documentId, sceneId, taskId: task.id };
  const chatPath = id => `_创作管理/共写/cowrite_outline_work.ending.${id}.json`;
  const earlier = [
    { id: 'legacy_author', role: 'author', mode: 'discuss', text: '先看看旧渡口。' },
    { id: 'legacy_assistant', role: 'assistant', mode: 'discuss', text: '旧渡口只有一道闸。' },
  ];
  await f.write(chatPath(task.id), JSON.stringify({ schema: 1, workId: w.project.id, ...target, messages: earlier, status: 'completed' }));
  const { sourceHash } = await w.getCowriting(target);
  const preparation = await w.prepareNeonReview({ ...target, sourceHash, message: '让 Neon 复审这段\n\n渡口之前只有一道闸。' });
  const messageId = preparation.messages.at(-1).id;
  const scope = { ...target, messageId };
  const ticket = await w.beginNeonReview(scope);
  const returned = '建议改成双闸。' + '这仍是候选意见。'.repeat(1180) + '末尾待考：闸下有暗号。';
  assert.ok(returned.length < 12_000);
  await w.finishNeonReview({ ...scope, runId: ticket.runId, status: 'completed', text: returned });
  const message = '整理成MD文档，我再发给其他Agent核对';
  const preview = await w.getWritingContext({ ...target, message });
  const result = await w.sendCowriting({ ...target, sourceHash, message, expectedContextSignature: preview.signature });
  assert.equal(result.status, 'completed');
  assert.equal(captured.length, 1);
  assert.deepEqual(captured[0].activeSource.neonReply.text, returned);
  const view = await w.getCowriting(target);
  const evidence = view.manifest.sections.find(section => section.kind === 'neon');
  assert.equal(evidence.excerpt, returned);
  assert.ok(evidence.hash);
  assert.match(evidence.status, /全文/);
  const other = await w.createCreativeTask({ kind: 'work', documentId, sceneId, title: '另一对话' });
  const otherPreview = await w.getWritingContext({ ...target, taskId: other.id, message: 'Neon 提了什么意见？' });
  assert.ok(!otherPreview.sections.some(section => section.kind === 'neon'));

  const anchor = view.messages.findLast(row => row.role === 'author');
  const regenerate = await w.forkCowriting({ ...target, messageId: anchor.id, editedText: anchor.text });
  const regenerated = { ...target, taskId: regenerate.id };
  const inheritedView = await w.getCowriting(regenerated);
  assert.equal(inheritedView.messages.find(row => row.id === messageId).neonReview.receipt.text, returned);
  await assert.rejects(w.beginNeonReview({ ...regenerated, messageId }), { code: 'CONFLICT' });
  const regeneratedResult = await w.sendCowriting({ ...regenerated, sourceHash, message: anchor.text });
  assert.equal(regeneratedResult.status, 'completed');
  assert.deepEqual(captured.at(-1).activeSource.neonReply.text, returned);
  assert.equal(captured.at(-1).activeSource.neonReply.inherited, true);

  // The old branch format copied the ordinary prefix and dropped the Neon card.
  // The original question is replayed with a new ID after the dropped card.
  const legacy = await w.createCreativeTask({ kind: 'work', documentId, sceneId, title: task.title + ' · 分支' });
  const oldBranch = { ...target, taskId: legacy.id };
  const ordinary = view.messages.slice(0, view.messages.findIndex(row => row.id === anchor.id)).filter(row => !row.neonReview);
  const replay = { ...anchor, id: 'legacy_regenerated_author' };
  const oldRecord = { schema: 1, workId: w.project.id, ...oldBranch, messages: [...ordinary, replay,
    { id: 'legacy_refusal', role: 'assistant', mode: 'discuss', text: '我没有收到 Neon 回复。', sourceHash }], status: 'completed' };
  await f.write(chatPath(legacy.id), JSON.stringify(oldRecord));
  const follow = '你这里需要把上面Neon回复的内容思考进来，你看看他建议了哪些内容。';
  const legacyPreview = await w.getWritingContext({ ...oldBranch, message: follow });
  const previous = legacyPreview.sections.find(section => section.kind === 'neon');
  assert.equal(previous.excerpt, returned);
  assert.match(previous.title, /分支继承/);
  assert.ok(previous.path.includes(task.id));
  assert.equal((await w.sendCowriting({ ...oldBranch, sourceHash, message: follow, expectedContextSignature: legacyPreview.signature })).status, 'completed');
  assert.equal(captured.at(-1).activeSource.neonReply.text, returned);
  const oldBranchView = await w.getCowriting(oldBranch);
  const followId = oldBranchView.messages.findLast(row => row.role === 'author').id;
  const retryLegacy = await w.forkCowriting({ ...oldBranch, messageId: followId, editedText: follow });
  const copiedLegacy = await w.getCowriting({ ...oldBranch, taskId: retryLegacy.id });
  assert.equal(copiedLegacy.messages.find(row => row.id === messageId).neonReview.receipt.text, returned);

  const hidden = await w.setCowritingMessageVisibility({ ...scope, hidden: true });
  assert.equal(hidden, true);
  const withoutHidden = await w.getWritingContext({ ...target, message: '再对照 Neon 回复' });
  assert.ok(!withoutHidden.sections.some(section => section.kind === 'neon'));
  assert.ok(withoutHidden.missing.some(text => text.includes('没有可读取的已完成 Neon 回复')));
});
