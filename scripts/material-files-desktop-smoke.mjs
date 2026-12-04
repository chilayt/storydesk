import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { createRequire } from 'node:module';
import { _electron as electron } from 'playwright-core';
import { chapterText, fixture } from '../test/helpers.mjs';

const f = await fixture('material-files-desktop');
const folder = '渡口资料';
const existing = '资料/原始说明.md';
const note = `${folder}/船籍.txt`;
const map = `${folder}/渡口.svg`;
const invalid = `${folder}/无效地图.svg`;
const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 100"><rect width="240" height="100" fill="#3065a0"/><text x="20" y="40" fill="white">南门</text></svg>';
const create = '请新建渡口资料文件夹，保存船籍，把泊位从北岸改到南岸，再绘制并保存渡口 SVG 图。';
const reject = '请实际新建一个拒绝验收目录。';
const badMap = '请实际保存无效地图 SVG。';
const receipts = [];
const respond = (res, body) => {
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
};
const server = http.createServer(async (req, res) => {
  if (req.method === 'GET') return respond(res, { data: [{ id: 'fixture' }] });
  let raw = '';
  for await (const chunk of req) raw += chunk;
  const request = JSON.parse(raw);
  const { content } = request.messages.findLast(row => row.role === 'user');
  const { request: authorRequest } = JSON.parse(typeof content === 'string' ? content : content.map(part => part.text).join(''));
  const replies = request.messages.filter(row => row.role === 'tool').map(row => JSON.parse(row.content));
  const steps = {
    [reject]: [['create_workspace_directory', { path: '拒绝验收' }]],
    [create]: [
      ['create_workspace_directory', { path: folder }],
      ['create_workspace_material', { path: note, text: '泊位在北岸。' }],
      ['read_workspace_material', { path: note }],
      ['edit_workspace_material', { path: note, sourceHash: replies[2]?.sourceHash, edits: [{ before: '北岸', after: '南岸' }] }],
      ['create_workspace_material', { path: map, text: svg }],
      ['create_workspace_material', { path: note, text: '不得覆盖。' }],
      ['create_workspace_directory', { path: '_创作管理/禁止测试' }],
      ['create_workspace_directory', { path: '../外部目录' }],
      ['list_workspace_directory', { folder: '资料' }],
      ['read_workspace_material', { path: existing }],
      ['edit_workspace_material', { path: existing, sourceHash: replies[9]?.sourceHash, edits: [{ before: '西门', after: '南门' }] }],
    ],
    [badMap]: [['create_workspace_material', { path: invalid, text: svg.replace('</svg>', '<script>0</script></svg>') }]],
  }[authorRequest];
  if (!steps) return respond(res, { choices: [{ message: { role: 'assistant', content: '已结束。' }, finish_reason: 'stop' }] });
  const step = steps[replies.length];
  if (step) {
    const [name, args] = step;
    return respond(res, { choices: [{ message: { role: 'assistant', content: null, tool_calls: [{ id: `${name}_${replies.length}`,
      type: 'function', function: { name, arguments: JSON.stringify(['read_workspace_material', 'list_workspace_directory'].includes(name) ? args : { ...args, authorRequest }) } }] },
    finish_reason: 'tool_calls' }] });
  }
  receipts.push({ authorRequest, replies });
  respond(res, { choices: [{ message: { role: 'assistant', content: '已收到文件操作回执。' }, finish_reason: 'stop' }] });
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
await f.write(existing, '# 原始说明\n\n行人从西门进入。\n');
await f.workspace.updateSettings({ writingModel: 'analysis', ai: { enabled: true, baseUrl: `http://127.0.0.1:${server.address().port}/v1`, model: 'fixture' } });
await f.close();

const require = createRequire(import.meta.url);
const packaged = process.env.NOVEL_PACKAGED_EXE;
const env = { ...process.env, NOVEL_TEST_MODE: '1', NOVEL_DEFAULT_WORK: f.root, NOVEL_USER_DATA: path.join(f.root, '_ui-runtime') };
delete env.ELECTRON_RUN_AS_NODE;
let app;
try {
  app = await electron.launch({ executablePath: packaged || require('electron'), args: packaged ? [] : [process.cwd()], env });
  const page = await app.firstWindow();
  page.setDefaultTimeout(20000);
  const sendButton = page.getByRole('button', { name: '发送讨论', exact: true });
  const approval = page.getByRole('region', { name: '文件授权' });
  const send = async message => {
    await page.locator('#cowriting-message').fill(message);
    await sendButton.click();
  };
  const absent = async relative => assert.equal(await fs.stat(path.join(f.root, relative)).catch(error => error.code), 'ENOENT');

  await send(reject);
  await approval.getByText('拒绝验收', { exact: true }).waitFor();
  await absent('拒绝验收');
  await approval.getByRole('button', { name: '拒绝', exact: true }).click();
  await sendButton.waitFor();
  await absent('拒绝验收');

  await send(create);
  await approval.getByText(folder, { exact: true }).waitFor();
  await absent(folder);
  await approval.getByRole('button', { name: '只允许这次' }).click();
  await approval.getByText(note, { exact: true }).waitFor();
  assert.ok((await fs.stat(path.join(f.root, folder))).isDirectory());
  await absent(note);
  await approval.getByRole('button', { name: '允许本轮' }).click();
  await sendButton.waitFor();
  assert.equal(await f.read(note), '泊位在南岸。');
  assert.equal(await f.read(map), svg);
  await page.locator('.cowriting-file-card').getByTitle(map, { exact: true }).click();
  const preview = page.locator('.dock-attachment img');
  await preview.waitFor();
  await preview.evaluate(image => image.decode());

  await send(badMap);
  await approval.getByText(invalid, { exact: true }).waitFor();
  await approval.getByRole('button', { name: '只允许这次' }).click();
  await sendButton.waitFor();
  await absent(invalid);
  const [denied, applied, blocked] = receipts.map(row => row.replies);
  assert.equal(denied[0].status, 'denied');
  assert.deepEqual(applied.map(row => row.status || row.format), ['applied', 'applied', 'text', 'applied', 'applied', 'failed', 'failed', 'failed', undefined, 'text', 'applied']);
  assert.equal(applied[4].receipt.kind, 'attachment');
  assert.equal(applied[5].code, 'CONFLICT');
  assert.equal(applied[6].code, 'READ_ONLY');
  assert.equal(applied[7].code, 'PATH');
  assert.equal(await f.read(existing), '# 原始说明\n\n行人从南门进入。\n');
  assert.equal(blocked[0].code, 'SVG');
  assert.equal(await f.read('05-剧本/正文/第01章_渡口.md'), chapterText);
  console.log(JSON.stringify({ packaged: !!packaged, passed: true, directoryCreated: true, textEdited: true, mapRendered: true,
    denialRespected: true, overwriteBlocked: true, invalidSvgBlocked: true, manuscriptUnchanged: true }));
} finally {
  await app?.close();
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
}
