import test from 'node:test';
import assert from 'node:assert/strict';
import { chapterText, configure, fixture } from './helpers.mjs';
import { directNeonReviewRequested, neonNamedForPreparation, neonReviewRequested } from '../core/neon-review-intent.mjs';
import { RESEARCH_MCP_URL } from '../core/research-search.mjs';
import { hash } from '../core/io.mjs';
import { readStoryDeskInterface, sanitizeStoryDeskLayout } from '../core/storydesk-interface.mjs';

function completion(text, name, args) {
  const message = { role: 'assistant', content: text };
  if (name) message.tool_calls = [{ id: 'call_' + name, type: 'function', function: { name, arguments: JSON.stringify(args) } }];
  return Response.json({ id: 'capability-fixture', model: 'fixture-model', choices: [{ message, finish_reason: name ? 'tool_calls' : 'stop' }] });
}

function writingInput(packet) {
  const { content } = packet.messages.findLast(row => row.role === 'user');
  return JSON.parse(typeof content === 'string' ? content : content.map(part => part.text).join(''));
}

async function setup(t, fetcher, purpose = 'writing', reviewWithNeon) {
  const f = await fixture('capability-fixture', { fetcher, reviewWithNeon });
  t.after(f.close);
  const w = f.workspace;
  await configure(w);
  const documentId = 'outline_work';
  const task = await w.createCreativeTask({ kind: 'work', documentId, title: '虚构海岛', purpose });
  const target = { documentId, sceneId: null, taskId: task.id };
  if(reviewWithNeon)w.notify=event=>{
    if(event.fileApproval){
      assert.equal(event.fileApproval.action.externalReview,true);
      assert.ok(event.fileApproval.action.workshopPreview);
      w.respondCowritingFileApproval({...target,approvalId:event.fileApproval.id,decision:'once'});
    }
  };
  const { sourceHash } = await w.getCowriting(target);
  return { w, target, sourceHash };
}

test('桌面 Agent 查真实页面结构和功能目录，界面工具不回传去向不明的字段', async t => {
  const privateText = '不应进入工具结果的本机文本';
  const snapshot = { page: 'cowriting', width: 1200, height: 800, text: privateText,
    regions: [{ id: 'chat', x: 200, y: 80, width: 540, height: 700, value: privateText },
      { id: 'workarea', x: 740, y: 80, width: 460, height: 700 }, { id: privateText, x: 1, y: 1, width: 1, height: 1 }] };
  const { w, target, sourceHash } = await setup(t, async (_url, init) => {
    const packet = JSON.parse(init.body);
    assert.ok(packet.tools.some(tool => tool.function.name === 'read_storydesk_interface'));
    const reply = packet.messages.find(row => row.role === 'tool');
    if (!reply) return completion(null, 'read_storydesk_interface', { view: 'overview' });
    const data = JSON.parse(reply.content);
    assert.equal(data.currentStatus, 'measured');
    assert.deepEqual(data.current.regions.map(row => row.label), ['写作对话', '右侧工作区']);
    assert.ok(data.catalogue.settings.areas.some(([label]) => label.includes('模型')));
    assert.ok(!reply.content.includes(privateText));
    return completion('已查看章间的当前布局和设置目录。');
  });
  w.readInterfaceLayout = async () => snapshot;
  const view = await w.sendCowriting({ ...target, sourceHash, desktop: true, message: '章间的当前布局和设置入口是什么？' });
  assert.equal(view.status, 'completed', view.error);
  assert.ok(view.manifest.sections.some(row => row.title === '查看章间界面和功能' && row.excerpt.includes('measured')));
  assert.equal(sanitizeStoryDeskLayout({ ...snapshot, page: privateText }), null);
  const captured = [];
  w.renderMaterialSvg = async svg => { captured.push(svg.toString()); return 'synthetic-image'; };
  const rendered = await readStoryDeskInterface(w, { view: 'current', includeImage: true }, { canShowImage: true });
  assert.equal(rendered.image, 'synthetic-image');
  assert.match(captured[0], /写作对话/u);
  assert.doesNotMatch(captured[0], new RegExp(privateText, 'u'));
});

test('自然说法能区分直接送审、先整理再送审和取消委托', () => {
  const combined = '好，现在就是把这份虚构的提纲保存起来。你整合完之后，你看能发给这个Anti Gravity的，Neon的，也发给他再思考一下。';
  assert.equal(neonReviewRequested(combined), true);
  assert.equal(directNeonReviewRequested(combined), false);
  assert.equal(directNeonReviewRequested('把这份虚构提纲发给 Anti Gravity 的 CLI。'), true);
  assert.equal(neonReviewRequested('先整理一下，先别发给 Anti Gravity 的 CLI。'), false);
  assert.equal(neonReviewRequested('你能用 Qoder Max 吗？不要发给 Neon。'), false);
  assert.equal(neonNamedForPreparation('这份框架修齐以后，劳烦 Neon 拿去挑挑毛病。'), true);
  assert.equal(neonNamedForPreparation('Neon 的稿子是资料，请把整合稿交给 Qoder Max。'), false);
});

test('同一轮分批准备 22 份人物档案，逐项回执并经作者一次核对保存', async t => {
  const quote = '把这批虚构人物全部建档';
  const people = Array.from({ length: 22 }, (_, index) => ({ kind: 'character', title: `虚构船工${index + 1}`,
    text: '## 待定设定\n\n职业和动机等待作者确认。', quote }));
  const { w, target, sourceHash } = await setup(t, async (_url, init) => {
    const packet = JSON.parse(init.body);
    const results = packet.messages.filter(row => row.role === 'tool').map(row => JSON.parse(row.content));
    if (!results.length) return completion(null, 'prepare_book_design', { items: people.slice(0, 9) });
    if (results.length === 1) {
      assert.equal(results[0].preparedThisTurn, 9);
      return completion(null, 'prepare_book_design', { items: [...people.slice(9), people[0], { ...people[1], title: '不合格候选', quote: '无此作者原话' }] });
    }
    assert.equal(results[1].preparedThisTurn, 22);
    assert.deepEqual(results[1].duplicates.map(row => row.title), [people[0].title]);
    assert.deepEqual(results[1].failed.map(row => [row.title, row.code]), [['不合格候选', 'EVIDENCE']]);
    return completion('已备齐这批人物档案，待核对。');
  }, 'book');
  const reply = await w.sendCowriting({ ...target, sourceHash, message: quote });
  assert.equal(reply.status, 'completed', reply.error);
  const card = reply.messages.at(-1);
  assert.equal(card.bookDesign.length, 22);
  assert.ok(reply.manifest.sections.some(row => row.title === '建档准备回执'));
  const { path: occupied } = card.bookDesign.at(-1);
  const outsider = Buffer.from('作者手动创建的文件。');
  const batch = { taskId: target.taskId, messageId: card.id, itemIds: card.bookDesign.map(item => item.id) };
  assert.equal(await w.store.read(card.bookDesign[0].path), null);
  await w.store.batch('模拟作者先建档', [{ path: occupied, expectedHash: null, bytes: outsider }]);
  await assert.rejects(w.applyBookDesignBatch(batch), { code: 'CONFLICT' });
  assert.equal(await w.store.read(card.bookDesign[0].path), null);
  assert.deepEqual(await w.store.read(occupied), outsider);
  await w.store.batch('复原虚构验收文件', [{ path: occupied, expectedHash: hash(outsider), bytes: null }]);
  assert.deepEqual(await w.applyBookDesignBatch(batch), { saved: 22, alreadySaved: 0 });
  assert.deepEqual(await w.applyBookDesignBatch(batch), { saved: 0, alreadySaved: 22 });
  assert.ok((await w.getCowriting(target)).messages.at(-1).bookDesign.every(item => item.savedAt));
  for (const item of card.bookDesign) {
    assert.match((await w.store.read(item.path)).toString('utf8'), /待定设定/u);
    assert.ok(w.documents.some(doc => doc.path === item.path && doc.kind === 'character'));
  }
  assert.equal(w.project.bookDecisions?.length || 0, 0);
});

test('先整理再委托保留模型实际生成的稿件，只在核对后由桌面送出', async t => {
  let calls = 0;
  const arranged = '## 本轮新稿\n\n守灯人要先找到停航记录。请查这一点是否与拟定的时间线一致。';
  const { w, target, sourceHash } = await setup(t, async (_url, init) => {
    const packet = JSON.parse(init.body);
    assert.ok(packet.tools.some(tool => tool.function.name === 'prepare_external_review'));
    return ++calls === 1 ? completion(null, 'prepare_external_review', { target: 'antigravity-neon', text: arranged }) : completion('已整理，可以打开送审卡核对。');
  });
  const view = await w.sendCowriting({ ...target, sourceHash, desktop: true, message: '先整理这份海岛提纲，再发给这个 Anti Gravity 的，Neon 的。' });
  assert.equal(view.status, 'completed', view.error);
  assert.equal(calls, 2);
  const card = view.messages.at(-1);
  assert.equal(card.neonReview.blocks.find(block => block.title.startsWith('本轮整理稿')).text, arranged);
  assert.ok(!card.neonReview.receipt);
  const ticket = await w.beginNeonReview({ ...target, messageId: card.id });
  assert.equal(ticket.text, card.neonReview.blocks.map(block => `【${block.title}】\n${block.text}`).join('\n\n'));
  assert.equal(await w.finishNeonReview({ taskId: target.taskId, messageId: card.id, runId: ticket.runId,
    status: 'completed', text: 'Neon 虚构回执' }), true);
  assert.equal((await w.getCowriting(target)).messages.at(-1).neonReview.receipt.text, 'Neon 虚构回执');
});

test('模型从对话理解语音转写，用工具直接委托并取得原话', async t => {
  const received = '原文写「明日去北城」，这里是计划。';
  const order = [];
  const requests = [];
  const message = '这回还是找题盖的那个西艾歪看一遍第一章，重点对时间。';
  let submitted, first;
  const { w, target, sourceHash } = await setup(t, async (_url, init) => {
    order.push('创作模型');
    const packet = JSON.parse(init.body);
    requests.push(packet);
    const { request } = writingInput(packet);
    if (request !== message) return completion('记下了，本组找 Neon。');
    if (!packet.messages.some(row => row.role === 'tool')) return completion(null, 'consult_external_agent', {
      recipient: 'antigravity-neon', authorRequest: message, documentIds: [first.id],
      question: '请核对第一章的时间顺序，指出疑点。',
    });
    return completion('Neon 认为去北城仍是计划。');
  }, 'writing', async (text, { beforePrompt, onSent }) => {
    await beforePrompt();
    order.push('Neon');
    onSent();
    submitted = text;
    return { status: 'completed', text: received, sent: true };
  });
  first = w.documents.find(doc => doc.kind === 'chapter' && doc.chapter === 1);
  const second = w.documents.find(doc => doc.kind === 'chapter' && doc.chapter === 2);
  const reference = [{ id: second.id, kind: 'document', title: second.title, hash: second.hash }];
  await w.sendCowriting({ ...target, sourceHash, desktop: true, message: '这组复核以后找 Antigravity 的 Neon。先记下，暂不发送。' });
  const view = await w.sendCowriting({ ...target, sourceHash, desktop: true, reference, message });
  assert.equal(view.status, 'completed', view.error);
  assert.deepEqual(order, ['创作模型', '创作模型', 'Neon', '创作模型']);
  assert.ok(submitted.includes(chapterText));
  assert.match(submitted, /【本轮问题】\n请核对第一章的时间顺序，指出疑点。/u);
  assert.doesNotMatch(submitted, /七月廿四|此功只增长听力|让 Neon/u);
  const packet = requests.at(-1);
  assert.match(writingInput(packet).activeSource.conversationHistory.excerpts[0].text, /Antigravity/u);
  const tool = JSON.parse(packet.messages.findLast(row => row.role === 'tool').content);
  assert.equal(tool.text, received);
  assert.equal(tool.status, 'completed');
  assert.ok(!requests[0].tools.some(tool => tool.function.name === 'consult_external_agent'));
  assert.ok(packet.tools.some(tool => tool.function.name === 'read_neon_review_result'));
  assert.ok(!packet.tools.some(tool => tool.function.name === 'prepare_external_review'));
  const saved = (await w.getCowriting(target)).messages;
  assert.equal(saved.filter(row => row.role === 'author').length, 2);
  assert.equal(saved.at(-1).text, 'Neon 认为去北城仍是计划。');
  assert.equal(saved.at(-2).neonReview.automatic, true);
  assert.equal(saved.at(-2).neonReview.receipt.text, received);
  await assert.rejects(w.beginNeonReview({ ...target, messageId: saved.at(-2).id }), { code: 'CONFLICT' });
  const original = saved.find(row => row.text === message);
  const branch = await w.forkCowriting({ ...target, messageId: original.id, editedText: original.text });
  const regenerated = await w.sendCowriting({ ...target, taskId: branch.id, sourceHash, desktop: true, message });
  assert.equal(regenerated.status, 'completed', regenerated.error);
  assert.equal(order.filter(step => step === 'Neon').length, 1);
  assert.equal(writingInput(requests.at(-1)).activeSource.neonReply.inherited, true);
});

test('没有点明原文范围时反馈缺口且不提交，复核失败时保留收到的部分', async t => {
  let sends = 0;
  let first;
  const statuses = [];
  const { w, target, sourceHash } = await setup(t, async (_url, init) => {
    const packet = JSON.parse(init.body);
    const input = writingInput(packet);
    const result = packet.messages.findLast(row => row.role === 'tool');
    if (!result) return completion(null, 'consult_external_agent', {
      recipient: 'antigravity-neon', authorRequest: input.request, question: '核对时间。',
      documentIds: input.request.includes('第一章') ? [first.id] : [],
    });
    statuses.push(JSON.parse(result.content).status);
    return completion('见本轮回执。');
  }, 'writing', async (_text, { beforePrompt, onSent }) => {
    await beforePrompt();
    sends++;
    onSent();
    return { status: 'failed', sent: true, text: '只收到这句。', error: '虚构限额错误' };
  });
  first = w.documents.find(doc => doc.kind === 'chapter' && doc.chapter === 1);
  for (const message of ['让 Neon 复审这两段，看看时间。', '让 Neon 核对第一章的时间。']) {
    const view = await w.sendCowriting({ ...target, sourceHash, desktop: true, message });
    assert.equal(view.status, 'completed', view.error);
  }
  assert.deepEqual(statuses, ['needs_source', 'failed']);
  assert.equal(sends, 1);
  const saved = (await w.getCowriting(target)).messages;
  assert.equal(saved.at(-2).neonReview.receipt.text, '只收到这句。');
  assert.equal(saved.at(-2).neonReview.receipt.status, 'failed');
});

test('保存同轮设计后可重建精确的送审预览，旧卡和后续修改都不能发', async t => {
  const quote = '先保存海岛年表';
  const old = '未保存的结构。';
  const current = '作者保存的现行结构。';
  const { w, target, sourceHash } = await setup(t, async (_url, init) => {
    const packet = JSON.parse(init.body);
    if (packet.messages.some(row => row.role === 'tool')) return completion('设计已整理，等作者保存。');
    return completion(null, 'prepare_book_design', { items: [
      { kind: 'work', title: '全书大纲', text: old, quote },
      { kind: 'setting', title: '海岛年表', text: '渡船停航一周。', quote },
    ] });
  }, 'book');
  const view = await w.sendCowriting({ ...target, sourceHash, desktop: true, message: `${quote}，再请 Neon 复核框架。` });
  assert.equal(view.status, 'completed', view.error);
  const [origin, preview] = view.messages.slice(-2);
  for (const item of origin.bookDesign) {
    await w.applyBookDesign({ taskId: target.taskId, messageId: origin.id, itemId: item.id, text: item.kind === 'work' ? current : item.text });
  }
  const stale = (await w.getCowriting(target)).messages.at(-1).neonReview;
  assert.equal(stale.canRefresh, true);
  assert.match(stale.sourceIssue, /全书大纲.*海岛年表/u);
  await assert.rejects(w.beginNeonReview({ ...target, messageId: preview.id }), { code: 'CONFLICT' });
  const renewed = await w.refreshNeonReview({ ...target, messageId: preview.id });
  assert.equal(renewed.messages.find(row => row.id === preview.id).neonReview.replaced, true);
  const pending = renewed.messages.at(-1);
  assert.equal(pending.neonReview.sourceIssue, null);
  assert.deepEqual(pending.neonReview.blocks.filter(block => block.title.startsWith('已保存文件')).map(block => block.title),
    ['已保存文件 · 全书大纲', '已保存文件 · 海岛年表']);
  await assert.rejects(w.beginNeonReview({ ...target, messageId: preview.id }), { code: 'CONFLICT' });
  const setting = origin.bookDesign.find(item => item.kind === 'setting');
  await w.store.batch('作者修订年表', [{ path: setting.path, expectedHash: w.documents.find(doc => doc.path === setting.path).hash,
    text: '# 海岛年表\n\n渡船停航五日。\n' }]);
  await assert.rejects(w.beginNeonReview({ ...target, messageId: pending.id }), /《海岛年表》.*变更/u);
  const latest = (await w.refreshNeonReview({ ...target, messageId: pending.id })).messages.at(-1);
  const ticket = await w.beginNeonReview({ ...target, messageId: latest.id });
  assert.match(ticket.text, /作者保存的现行结构/u);
  assert.match(ticket.text, /渡船停航五日/u);
  assert.doesNotMatch(ticket.text, /未保存的结构/u);
  assert.equal(ticket.text, latest.neonReview.blocks.map(block => `【${block.title}】\n${block.text}`).join('\n\n'));
  assert.equal(await w.finishNeonReview({ taskId: target.taskId, messageId: latest.id, runId: ticket.runId,
    status: 'completed', text: '已收到现行资料。' }), true);
});

test('能力回执与真实工具一致，网页入口只接受当前作者链接或真实搜索结果', async t => {
  const url = 'https://example.org/lighthouse';
  const requests = [];
  let searches = 0;
  const { w, target, sourceHash } = await setup(t, async (address, init) => {
    const packet = JSON.parse(init.body);
    if (address === RESEARCH_MCP_URL) {
      searches++;
      assert.equal(packet.params.arguments.query, '灯塔博物馆 公开资料');
      return Response.json({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: `Title: 灯塔博物馆\nURL: ${url}\nText: 灯塔航海史与开放记录。` }] } });
    }
    requests.push(packet);
    const tools = packet.messages.filter(row => row.role === 'tool');
    if (!tools.length) return completion(null, 'get_agent_capabilities', {});
    if (tools.length === 1) return completion(null, 'search_public_web', { query: '灯塔博物馆 公开资料' });
    if (tools.length === 2) return completion(null, 'prepare_open_web_page', { url: 'https://unknown.example/not-verified' });
    if (tools.length === 3) return completion(null, 'prepare_open_web_page', { url });
    return completion('找到灯塔博物馆的公开资料，已准备网页按钮。');
  });
  const view = await w.sendCowriting({ ...target, sourceHash, desktop: true, message: '先看看你有什么工具。灯塔博物馆真的存在吗？给我找个可靠出处，再打开它。' });
  assert.equal(view.status, 'completed', view.error);
  const toolResults = requests.at(-1).messages.filter(row => row.role === 'tool').map(row => JSON.parse(row.content));
  const [report, search, unknown, open] = toolResults;
  assert.equal(report.desktopActions.externalAgents[0].id, 'antigravity-neon');
  assert.match(report.otherExternalAgents, /Qoder/);
  assert.deepEqual(report.tools.map(tool => tool.name), requests[0].tools.map(tool => tool.function.name));
  assert.equal(report.arbitraryShell, false);
  assert.equal(searches, 1);
  assert.equal(search.results[0].url, url);
  assert.equal(unknown.status, 'needs_url');
  assert.equal(open.status, 'ready_for_click');
  assert.equal(view.messages.at(-1).webPage, url);
});

test('手机讨论可查当前工具，但无法借同一句话触发桌面送审或浏览器操作', async t => {
  let tools;
  const { w, target, sourceHash } = await setup(t, async (_url, init) => {
    tools = JSON.parse(init.body).tools.map(tool => tool.function.name);
    return completion('当前对话可以查询作品资料。');
  });
  const view = await w.sendCowriting({ ...target, sourceHash, desktop: true, readOnlyDiscussion: true,
    message: '整理完发给 Neon，再打开 https://example.org。' });
  assert.equal(view.status, 'completed', view.error);
  assert.ok(tools.includes('get_agent_capabilities'));
  assert.equal(tools.some(name => ['search_public_web', 'prepare_open_web_page', 'prepare_external_review'].includes(name)), false);
  assert.equal(view.messages.at(-1).neonReview, undefined);
  assert.equal(view.messages.at(-1).webPage, undefined);
});
