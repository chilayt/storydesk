import { openDesktopSettings } from './desktop-settings-navigation.mjs';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright-core';
import { fixture, output } from '../test/helpers.mjs';

const project = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const packaged = process.env.NOVEL_PACKAGED_EXE;
const require = createRequire(import.meta.url);
const f = await fixture('memlayer-desktop');
const runtime = path.join(f.root, '_ui-runtime');
const requests = [], checks = [];
const model = createServer(async (request, response) => {
  response.setHeader('Content-Type', 'application/json');
  if (request.method !== 'POST') {
    response.end(JSON.stringify({ data: [{ id: 'fixture-memory' }] }));
    return;
  }
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  const requestBody = JSON.parse(Buffer.concat(chunks).toString());
  requests.push(requestBody);
  const last = requestBody.messages.findLast(item => item.role === 'user');
  const isLookup = JSON.stringify(last?.content || '').includes('查一下保存的盐灯记忆');
  const toolCall = isLookup && !requestBody.messages.some(item => item.role === 'tool');
  response.end(JSON.stringify({ id: 'memory-e2e', model: 'fixture-memory', choices: [{ finish_reason: toolCall ? 'tool_calls' : 'stop',
    message: toolCall ? { role: 'assistant', content: null, tool_calls: [{ id: 'memory-lookup', type: 'function',
      function: { name: 'read_author_memory', arguments: JSON.stringify({ query: '盐灯', scope: 'work' }) } }] }
      : { role: 'assistant', content: '记忆样例已收到。' } }],
  usage: { prompt_tokens: 200, completion_tokens: 30, total_tokens: 230 } }));
});
let app;
try {
  await new Promise(resolve => model.listen(0, '127.0.0.1', resolve));
  let baseUrl;
  const workId = f.workspace.project.id;
  await f.workspace.updateSettings({ writingModel:'analysis', ai: { enabled: true,
    baseUrl: `http://127.0.0.1:${model.address().port}/v1`, model: 'fixture-memory', maxTokensPerJob: 120000, dailyTokenLimit: 300000 } });
  await f.close();
  await fs.mkdir(runtime, { recursive: true });
  const env = { ...process.env, NOVEL_TEST_MODE: '1', NOVEL_DEFAULT_WORK: f.root, NOVEL_USER_DATA: runtime };
  delete env.ELECTRON_RUN_AS_NODE;
  const launch = () => electron.launch({
    executablePath: packaged || require('electron'), args: packaged ? [] : [project], env, timeout: 45000,
  });
  app = await launch();
  let page = await app.firstWindow();
  page.setDefaultTimeout(15000);
  const call = (method, args) => page.evaluate(({ method, args, workId }) => window.storyDesk.call(method, args, workId), { method, args, workId });
  const openSharedMemory = async () => {
    await openDesktopSettings(page, '个性化');
    await page.getByRole('heading', { name: '对话记忆', exact: true }).waitFor();
  };
  const newConversation = async () => {
    await page.getByRole('navigation', { name: '作品导航' }).getByRole('button', { name: '创作空间', exact: true }).click();
    await page.getByRole('button', { name: '新对话', exact: true }).click();
    await page.getByRole('heading', { name: '新对话', exact: true }).waitFor();
  };
  const send = async text => {
    const count = requests.length;
    await page.getByLabel(/^(写作要求|讨论要求)$/u).fill(text);
    await page.getByRole('button', { name: '发送讨论', exact: true }).click().catch(async err=>{
      console.log('Fixture',await call('keyStatus',keyArgs),(await call('summary')).writingModel);
      console.log((await page.locator('body').innerText()).slice(-700),await page.getByLabel(/^(写作要求|讨论要求)$/u).inputValue());
      throw err;
    });
    await page.getByText('记忆样例已收到。', { exact: true }).last().waitFor();
    assert.ok(requests.length > count);
    return JSON.stringify(requests.at(-1));
  };
  await page.getByRole('heading', { name: '写作对话', exact: true }).waitFor();
  const newStatus = await call('memlayerStatus');
  assert.equal(newStatus.status, 'empty');
  assert.equal(newStatus.version, '0.3.1');
  baseUrl = newStatus.baseUrl;
  assert.equal((await (await fetch(baseUrl + '/health')).json()).semantic.enabled, false);
  checks.push('全新配置首次打开自动启动随 Windows 包提供的真实 Memlayer');
  const keyArgs={provider:'local',baseUrl:(await call('summary')).settings.ai.baseUrl};
  assert.equal((await call('keyStatus',keyArgs)).authorized,false);
  const input=page.getByLabel(/^(写作要求|讨论要求)$/u);
  await input.fill('这句话属于未授权的虚构作品，不能发给模型。');
  assert.equal(await page.getByRole('button',{name:'发送讨论',exact:true}).isDisabled(),true);
  assert.equal(requests.length,0);
  await input.fill('');
  await openDesktopSettings(page,'模型');
  await page.getByRole('button',{name:'编辑 本机模型',exact:true}).click();
  await page.getByRole('button',{name:'保存设置',exact:true}).click();
  await page.getByRole('button',{name:'添加模型',exact:true}).waitFor();
  assert.equal((await call('keyStatus',keyArgs)).authorized,true);
  await page.getByRole('button',{name:'创作空间',exact:true}).click();
  checks.push('外部作品自带本机连接未发送对话，作者在模型设置页确认后授权生效');
  const immediate = '请说说这个虚构场景的气氛。';
  const liveInput = await send(immediate);
  assert.ok(liveInput.includes(immediate));
  assert.ok(!liveInput.includes('这句话属于未授权的虚构作品'));
  checks.push('同址授权后返回创作空间即可发送，未重启或切换模型，不自动补发未授权文字');
  await app.close();
  app=await launch();page=await app.firstWindow();
  page.setDefaultTimeout(15000);
  await page.getByRole('heading',{name:'写作对话',exact:true}).waitFor();
  assert.equal((await call('keyStatus',keyArgs)).authorized,true);
  baseUrl=(await call('memlayerStatus')).baseUrl;
  await newConversation();
  await openDesktopSettings(page, '个性化');
  const memoryPanel = page.locator('.memory-center');
  await memoryPanel.getByText('创作助手按任务读取已确认的记忆。作品内的记忆默认仅用于本书。').waitFor();
  assert.equal(await memoryPanel.getByRole('checkbox').count(), 0);
  assert.equal(await page.getByLabel('本机服务地址', { exact: true }).count(), 0);
  await memoryPanel.screenshot({ path: path.join(runtime, 'memory-settings.png') });
  await page.getByRole('heading', { name: '对话记忆', exact: true }).waitFor();
  await page.getByText(/还没有已确认的对话记忆/u).waitFor();
  await page.getByRole('button', { name: '后退', exact: true }).click();
  await page.getByRole('navigation', { name: '作品导航' }).getByRole('button', { name: '创作空间', exact: true }).click();

  async function post(route, payload) {
    const response = await fetch(baseUrl + route, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload) });
    const data = await response.json();
    assert.equal(data.ok, true, JSON.stringify(data));
    return data.result;
  }
  async function add(project, text, id, approve) {
    const { candidate } = await post('/v1/candidates', { project, text, source_event_id: id, subject: '试用写作偏好' });
    if (approve) await post('/v1/candidates/approve', { candidate_id: candidate.id, expected_hash: candidate.content_hash,
      note: '此批准仅用于虚构验收' });
  }
  const approved = '遇到风灯时，先写光落在物件上的位置。';
  const waiting = '候选说明不能进入对话。';
  const unrelated = '另一部作品的记忆不可见。';
  await add(workId, approved, 'fixture_approved', true);
  await add(workId, waiting, 'fixture_waiting', false);
  await add('work_foreign', unrelated, 'fixture_other', true);
  assert.equal((await call('memlayerStatus')).available, 1);

  const actual = await send('讨论风灯场景，并给这份人物档案补充一个思路。');
  assert.ok(actual.includes(approved));
  await page.getByText(/本轮记忆 · 查到匹配 · 召回 \d+ 条 · 本轮使用 1 条/u).last().waitFor();
  assert.ok(!actual.includes(waiting) && !actual.includes(unrelated));
  checks.push('同作品的已确认记忆进入实际 Agent 请求，待审批和其他作品的内容按范围拦截');
  await app.close();
  const file = path.join(f.root, '_创作管理', 'project.json');
  const previous = JSON.parse(await fs.readFile(file, 'utf8'));
  previous.settings.memlayer = { enabled: true, baseUrl: 'http://127.0.0.1:9' };
  await fs.writeFile(file, JSON.stringify(previous));
  app = await launch(); page = await app.firstWindow();
  await page.getByRole('heading', { name: '写作对话', exact: true }).waitFor();
  const restored = await call('memlayerStatus');
  assert.equal((await call('keyStatus',keyArgs)).authorized,true);
  assert.equal(restored.available, 1);
  baseUrl = restored.baseUrl;
  assert.notEqual(baseUrl, previous.settings.memlayer.baseUrl);
  checks.push('已启用记忆的旧作品自动改用动态端口，退出重开保留已确认记忆');

  await newConversation();
  const original = '讨论盐灯场面时，先写窗上的灯影。';
  const edit = '讨论盐灯场面时，先写光落在铜盘上的轮廓。';
  await send(original);
  const note = page.getByRole('button', { name: '存为共享记忆', exact: true }).last();
  await note.click();
  assert.equal(await page.getByLabel('候选原话', { exact: true }).inputValue(), original);
  await page.getByRole('button', { name: '提交候选', exact: true }).click();
  await page.getByText('已提交候选，需在记忆中心确认后才会被 AI 读取', { exact: true }).waitFor();
  const pendingPage = await call('memlayerMemory');
  assert.equal(pendingPage.candidates.length, 1);
  const source = pendingPage.candidates[0].source;
  assert.ok(source);
  assert.equal((await call('memlayerStatus')).available, 1);
  checks.push('从创作对话点击保存绑定作者原话，候选未经确认时不可召回');

  await openSharedMemory();
  const activeMemory = await call('memlayerStatus');
  await page.getByText('MemLayer ' + activeMemory.version, { exact: true }).waitFor();
  await app.evaluate(({ shell }) => {
    shell.openExternal = async url => { globalThis.memoryDocsUrl = url; };
  });
  await page.getByRole('button', { name: '了解 MemLayer', exact: true }).click();
  let docsUrl;
  for (let i = 0; !docsUrl && i < 30; i++) {
    docsUrl = await app.evaluate(() => globalThis.memoryDocsUrl);
    if (!docsUrl) await delay(25);
  }
  assert.equal(docsUrl, 'https://github.com/chilayt/memlayer/blob/main/README.zh-CN.md');
  checks.push('记忆中心显示实际运行版本，链接打开 MemLayer 中文介绍');
  const pendingCard = page.locator('.memory-card').filter({ hasText: original });
  await pendingCard.getByRole('button', { name: '编辑', exact: true }).click();
  await page.getByLabel('修改候选原话', { exact: true }).fill(edit);
  await page.getByRole('button', { name: '改后重新提交', exact: true }).click();
  const editedCard = page.locator('.memory-card').filter({ hasText: edit });
  await editedCard.getByRole('button', { name: '确认新增', exact: true }).click();
  await editedCard.getByRole('button', { name: '撤回', exact: true }).waitFor();
  checks.push('编辑并审批候选，确认后的记忆保留原消息编号');

  await delay(1100);
  for (let i = 0; i < 23; i++) await add(workId, '普通工作记录 ' + i, 'fixture-new-' + i, true);
  await page.getByRole('button', { name: '刷新', exact: true }).click();
  await page.getByRole('button', { name: '下一页', exact: true }).click();
  await editedCard.getByRole('button', { name: '撤回', exact: true }).waitFor();
  await page.getByLabel('查找已保存的记忆', { exact: true }).fill(source);
  await page.getByRole('button', { name: '查找', exact: true }).click();
  await page.getByRole('heading', { name: '已保存的对话记忆（1）', exact: true }).waitFor();
  assert.equal(await editedCard.count(), 1);
  checks.push('落出前 20 条的记忆可翻页，也可按原消息编号查找');

  await page.getByRole('button', { name: '后退', exact: true }).click();
  await newConversation();
  const answerInput = await send('给盐灯场面出一个写法。');
  assert.ok(answerInput.includes(edit));
  assert.ok(answerInput.includes('confirmedAuthorPreferences') && answerInput.includes('可见正文的首字符'));
  if (!await page.getByRole('button', { name: '新建工作区标签', exact: true }).isVisible()) {
    await page.getByRole('button', { name: '打开工作区', exact: true }).click();
  }
  await page.getByRole('button', { name: '新建工作区标签', exact: true }).click();
  await page.locator('.dock-card-grid button').filter({ has: page.getByText('本次依据', { exact: true }) }).click();
  const evidence = page.getByRole('region', { name: '本次依据详情', exact: true });
  await evidence.getByRole('button', { name: '上轮实际', exact: true }).click();
  const recalled = evidence.locator('details').filter({ has: page.getByText('本轮读取的已确认记忆', { exact: true }) })
    .filter({ hasText: source });
  await recalled.locator('summary').click();
  await recalled.getByText(edit, { exact: true }).waitFor();
  await recalled.getByText(`出处编号 · ${source}`, { exact: true }).waitFor();
  checks.push('本次依据的上轮实际记录能核对已召回的原话和来源编号');
  await recalled.getByRole('button', { name: '反馈这条记忆', exact: true }).click();
  await recalled.getByRole('combobox').selectOption('not_applied');
  await recalled.getByRole('textbox').fill('虚构回归，核对这项偏好。');
  await recalled.getByRole('button', { name: '保存记忆反馈', exact: true }).click();
  await recalled.getByRole('status').filter({ hasText: '已记录' }).waitFor();
  checks.push('在实际依据内为指定已读记忆提交反馈，经桌面 IPC 成功保存');
  await openSharedMemory();
  await page.getByLabel('查找已保存的记忆', { exact: true }).fill(source);
  await page.getByRole('button', { name: '查找', exact: true }).click();
  await editedCard.getByRole('button', { name: '编辑记忆', exact: true }).click();
  const revised = '写盐灯场面时，先写光照见了人物手里的旧信。';
  await page.getByLabel('修改已保存的记忆', { exact: true }).fill(revised);
  await page.getByRole('button', { name: '保存修改', exact: true }).click();
  const revisedCard = page.locator('.memory-card').filter({ hasText: revised });
  await revisedCard.getByRole('button', { name: '撤回', exact: true }).waitFor();
  let saved = await call('memlayerMemory', { search: revised, scope: 'work' });
  assert.equal(saved.facts.at(0)?.text, revised);
  assert.ok(!(await call('memlayerMemory', { search: edit, scope: 'work' })).facts.length);
  await page.getByRole('button', { name: '后退', exact: true }).click();
  await newConversation();
  const revisedInput = await send('给盐灯场面出一个写法。');
  assert.ok(revisedInput.includes(revised) && !revisedInput.includes(edit));
  checks.push('可直接编辑已保存记忆，后续对话实际读取新版本');
  await newConversation();
  await send('请查一下保存的盐灯记忆，告诉我当前具体约定。');
  const actualLookup = requests.at(-1).messages.findLast(item => item.role === 'tool');
  assert.ok(actualLookup?.content?.includes(revised), 'Agent 应能按主题查阅现行记忆');
  checks.push('从创作对话请求查看记忆，工具返回最新已保存条目');
  await openSharedMemory();
  await revisedCard.getByRole('button', { name: '撤回', exact: true }).click();
  await revisedCard.waitFor({ state: 'detached' });
  await app.close(); app = await launch(); page = await app.firstWindow();
  await page.getByRole('heading', { name: '写作对话', exact: true }).waitFor();
  baseUrl = (await call('memlayerStatus')).baseUrl;
  await newConversation();
  assert.ok(!(await send('给盐灯场面出一个写法。')).includes(revised));
  checks.push('确认的原话进入新对话的实际模型请求，撤回后重启也不会进入请求');
  const refused = await post('/v1/candidates', { project: workId, subject: 'author-note',
    text: '虚构巡检表只在这一份测试表中采用青色表头。', source_event_id: 'fictional-rejection' });
  await openSharedMemory();
  const review = page.locator('[data-candidate-id="' + refused.candidate.id + '"]');
  await review.getByRole('button', { name: '拒绝', exact: true }).click();
  await review.getByRole('combobox').selectOption('only_once');
  await review.getByRole('button', { name: '确认拒绝', exact: true }).click();
  await review.waitFor({ state: 'detached' });
  const { candidates: rejected } = await (await fetch(baseUrl + '/v1/candidates?status=rejected&project=' + workId)).json();
  assert.equal(rejected.find(row => row.id === refused.candidate.id)?.review_note, 'only_once');
  checks.push('拒绝候选的只限本次理由跟随原候选编号保存');
  const info = await call('appInfo');
  const report = { version: info.version, packaged: !!packaged, passed: true, checks, realMemlayer: true, simulatedWritingModel: true };
  await fs.writeFile(path.join(output, info.version + '-Memlayer-桌面验收.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report));
} finally {
  await app?.close();
  model.closeAllConnections();
  model.close();
}
