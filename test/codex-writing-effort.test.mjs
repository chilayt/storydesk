import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { codexModelCatalog, codexModelStatus, runCodexTurn } from '../electron/codex-app-server.mjs';
import { output } from './helpers.mjs';

test('Codex catalog controls the effort sent in the actual turn request', async t => {
  await fs.mkdir(output, { recursive: true });
  const dir = await fs.mkdtemp(path.join(output, 'codex-effort-'));
  const script = path.join(dir, 'app-server.cjs');
  await fs.writeFile(script, `
const readline = require('node:readline');
const send = message => console.log(JSON.stringify(message));
const turn = { id: 'turn', status: 'completed' };
let model;
readline.createInterface({ input: process.stdin }).on('line', line => {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) return;
  let result = {};
  if (method === 'account/read') result = { account: { type: 'chatgpt' } };
  if (method === 'model/list') {
    const astra = { model: 'gpt-6.3-astra', displayName: 'GPT-6.3 Astra', defaultReasoningEffort: 'medium',
      supportedReasoningEfforts: ['medium', 'high'].map(reasoningEffort => ({ reasoningEffort })) };
    const terra = { model: 'gpt-6.1-terra', defaultReasoningEffort: 'low',
      supportedReasoningEfforts: ['low', 'high', 'ultra'].map(reasoningEffort => ({ reasoningEffort })) };
    result = params.cursor ? { data: [astra, { model: 'gpt-internal', hidden: true }] } : { data: [terra], nextCursor: 'second-page' };
  }
  if (method === 'thread/start') {
    model = params.model;
    result = { thread: { id: 'thread' }, model, modelProvider: 'openai' };
  }
  if (method === 'turn/start') result = { turn };
  send({ id, result });
  if (method === 'turn/start') {
    send({ method: 'item/completed', params: { threadId: 'thread', item: {
      type: 'agentMessage', text: model + ' ' + params.effort,
    } } });
    send({ method: 'turn/completed', params: { threadId: 'thread', turn } });
  }
});
`);
  const env = { NOVEL_TEST_MODE: '1', NOVEL_TEST_CODEX_SCRIPT: script, NOVEL_TEST_CODEX_NODE: process.execPath };
  for (const [name, value] of Object.entries(env)) {
    const old = process.env[name];
    process.env[name] = value;
    t.after(() => { if (old === undefined) delete process.env[name]; else process.env[name] = old; });
  }
  const terra = 'gpt-6.1-terra', astra = 'gpt-6.3-astra';
  assert.deepEqual((await codexModelCatalog()).models.map(model => model.id), [terra, astra]);
  assert.deepEqual(await codexModelStatus(terra), { ready: true, efforts: ['low', 'high', 'ultra'], defaultEffort: 'low' });
  const run = (modelId, effort) =>
    runCodexTurn({ signal: AbortSignal.timeout(5000), instructions: '验收模型', text: '渡口', modelId, effort });
  assert.equal((await run(terra)).text, terra + ' low');
  assert.equal((await run(terra, 'ultra')).text, terra + ' ultra');
  assert.equal((await run(astra)).text, astra + ' medium');
  assert.equal((await run(astra, 'high')).text, astra + ' high');
  await assert.rejects(run(astra, 'ultra'), { code: 'CODEX_MODEL' });
  await assert.rejects(run('gpt-unavailable'), { code: 'CODEX_UNAVAILABLE' });
});
