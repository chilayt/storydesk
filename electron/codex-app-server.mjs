import { execFile, spawn } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { mkdtemp, rmdir, unlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { delimiter, dirname, isAbsolute, join } from 'node:path';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';
import { AppError } from '../core/io.mjs';
import { codexModelKey } from '../core/model-connections.mjs';
import codexTerra from '../core/codex-terra.json' with { type: 'json' };

const execFileAsync = promisify(execFile);
let bundledCodex;

async function windowsDesktopCodex() {
  if (bundledCodex && existsSync(bundledCodex)) return bundledCodex;
  const systemRoot = process.env.SystemRoot;
  if (!systemRoot || !isAbsolute(systemRoot)) return;
  try {
    const powershell = join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const { stdout } = await execFileAsync(powershell, [
      '-NoLogo', '-NoProfile', '-NonInteractive', '-Command',
      '(Get-AppxPackage -Name "OpenAI.Codex" -ErrorAction Stop).InstallLocation',
    ], { windowsHide: true, timeout: 4000, maxBuffer: 16384 });
    bundledCodex = stdout.split(/\r?\n/u).map(line => line.trim()).filter(isAbsolute)
      .map(root => join(root, 'app', 'resources', 'codex.exe')).find(existsSync);
    return bundledCodex;
  } catch { /* Keep supporting a standalone Codex CLI. */ }
}

async function localCodex() {
  const name = process.platform === 'win32' ? 'codex.exe' : 'codex';
  if (process.platform === 'win32') {
    const desktop = await windowsDesktopCodex();
    if (desktop) return desktop;
  }
  if (process.platform === 'win32' && process.env.APPDATA) {
    try {
      const installed = realpathSync(join(process.env.APPDATA, 'npm', 'node_modules', '@openai', 'codex'));
      const require = createRequire(join(installed, 'package.json'));
      const arch = process.arch === 'arm64' ? 'arm64' : 'x64';
      const target = arch === 'arm64' ? 'aarch64-pc-windows-msvc' : 'x86_64-pc-windows-msvc';
      const native = dirname(require.resolve(`@openai/codex-win32-${arch}/package.json`));
      const executable = join(native, 'vendor', target, 'bin', name);
      if (existsSync(executable)) return executable;
    } catch { /* Try the native executable on PATH. */ }
  }
  return (process.env.PATH || '').split(delimiter).filter(isAbsolute).map(path => join(path, name)).find(existsSync);
}

async function withCodex(signal, operation) {
  const testScript = process.env.NOVEL_TEST_MODE && process.env.NOVEL_TEST_CODEX_SCRIPT;
  const executable = testScript ? process.env.NOVEL_TEST_CODEX_NODE : await localCodex();
  if (!executable) throw new AppError('CODEX_UNAVAILABLE', '请先安装 OpenAI 官方 Codex CLI。');
  signal.throwIfAborted();
  const directory = await mkdtemp(join(tmpdir(), 'storydesk-codex-'));
  const env = { ...process.env };
  for (const name of ['OPENAI_API_KEY', 'CODEX_API_KEY', 'CODEX_ACCESS_TOKEN', 'OPENAI_BASE_URL',
    'ELECTRON_RUN_AS_NODE']) delete env[name];
  const files = [];
  const child = spawn(executable, [
    ...(testScript ? [testScript] : []),
    'app-server', '--listen', 'stdio://', '--disable', 'shell_tool', '--disable', 'plugins',
    '-c', 'model_provider="openai"', '-c', 'web_search="disabled"', '-c', 'mcp_servers={}',
  ], { env, cwd: directory, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
  let next = 0, failure, onEvent = () => {}, onTool;
  const pending = new Map();
  const readers = createInterface({ input: child.stdout });
  let rejectDisconnected;
  const disconnected = new Promise((_, reject) => { rejectDisconnected = reject; });
  disconnected.catch(() => {});
  const stop = error => {
    if (failure) return;
    failure = error;
    for (const task of pending.values()) task.reject(error);
    pending.clear();
    rejectDisconnected(error);
  };
  const abort = () => { stop(signal.reason); child.kill(); };
  const send = packet => { if (!failure && child.stdin.writable) child.stdin.write(JSON.stringify(packet) + '\n'); };
  const request = async (method, params) => {
    if (failure) throw failure;
    const id = ++next;
    const timer = setTimeout(() => stop(new AppError('CODEX_RPC', 'Codex App Server 没有确认请求。')), 25000);
    try {
      return await new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        send({ id, method, params });
      });
    } finally { clearTimeout(timer); }
  };
  signal.addEventListener('abort', abort, { once: true });
  child.once('error', () => stop(new AppError('CODEX_UNAVAILABLE', '无法启动本机 Codex App Server。')));
  child.once('close', () => stop(new AppError('AI_STREAM_INCOMPLETE', 'Codex App Server 在本轮完成前关闭。')));
  child.stdin.on('error', () => stop(new AppError('CODEX_RPC', '与本机 Codex 的通信中断。')));
  readers.on('line', line => {
    let message;
    try { message = JSON.parse(line); } catch { return; }
    if (!message || typeof message !== 'object') return;
    if (message.method) {
      if (message.id === undefined) { onEvent(message); return; }
      if (message.method === 'item/tool/call' && onTool) {
        void onTool(message.params).then(result => send({ id: message.id, result }),
          () => send({ id: message.id, result: toolFeedback(false, '章间工具调用未完成。') }));
      } else send({ id: message.id, error: { code: -32601, message: 'Unsupported client request' } });
      return;
    }
    const task = pending.get(message.id);
    if (!task) return;
    pending.delete(message.id);
    if (message.error) task.reject(new AppError('CODEX_RPC', `Codex App Server 拒绝了请求（${Number(message.error.code) || 'RPC'}）。`));
    else task.resolve(message.result);
  });
  try {
    if (signal.aborted) abort();
    await request('initialize', { clientInfo: { name: 'storydesk', title: '章间', version: '2.1.9' },
      capabilities: { experimentalApi: true, requestAttestation: false } });
    send({ method: 'initialized' });
    const { account } = await request('account/read', { refreshToken: false });
    if (account?.type !== 'chatgpt') throw new AppError('CODEX_AUTH', '请先在本机官方 Codex 登录 ChatGPT 账号。');
    return await Promise.race([operation({
      request, directory, files,
      subscribe: (event, tool) => { onEvent = event; onTool = tool; },
    }), disconnected]);
  } finally {
    signal.removeEventListener('abort', abort);
    readers.close();
    child.stdin.destroy();
    child.kill();
    await Promise.all(files.map(path => unlink(path).catch(() => {})));
    await rmdir(directory).catch(() => {});
  }
}

async function readModels(request) {
  const models = new Map();
  let cursor = null;
  do {
    const result = await request('model/list', { cursor, limit: 100, includeHidden: false });
    for (const model of result.data) {
      const id = model.model || model.id;
      const key = codexModelKey(id);
      if (!model.hidden && key && !models.has(id)) {
        models.set(id, { id, key, title: model.displayName?.trim() || (id === codexTerra.model ? codexTerra.title : id),
          efforts: supportedEfforts(model), defaultEffort: model.defaultReasoningEffort,
          ...(Array.isArray(model.inputModalities) ? { acceptsImages: model.inputModalities.includes('image') } : {}) });
      }
    }
    cursor = result.nextCursor;
  } while (cursor);
  return models;
}

async function requireModel(request, modelId) {
  const model = (await readModels(request)).get(modelId);
  if (!model) throw new AppError('CODEX_UNAVAILABLE', `本机 Codex 的模型目录暂未提供 ${modelId}。`);
  return model;
}

function supportedEfforts(model) {
  const options = Array.isArray(model.supportedReasoningEfforts) ? model.supportedReasoningEfforts : [];
  return [...new Set(options.map(row => row?.reasoningEffort)
    .filter(value => typeof value === 'string' && /^[a-z][a-z0-9_-]{0,23}$/u.test(value)))];
}

function connectionError(error) {
  return { ready: false, message: error instanceof AppError ? error.message : '暂未连上本机 Codex。' };
}

export async function codexModelCatalog() {
  try {
    return await withCodex(AbortSignal.timeout(14000), async ({ request }) => {
      const models = [...(await readModels(request)).values()];
      if (!models.length) throw new AppError('CODEX_UNAVAILABLE', '本机 Codex 未返回可选模型。');
      recentModels = { models, expires: Date.now() + 60_000 };
      return { ready: true, models };
    });
  } catch (error) {
    return connectionError(error);
  }
}

let recentModels;
export function recentCodexModels() {
  return recentModels?.expires > Date.now() ? recentModels.models : [];
}

export async function codexModelStatus(modelId) {
  try {
    return await withCodex(AbortSignal.timeout(14000), async ({ request }) => {
      const { efforts, defaultEffort } = await requireModel(request, modelId);
      return { ready: true, efforts, defaultEffort };
    });
  } catch (error) {
    return connectionError(error);
  }
}

const toolFeedback = (success, text) => ({ success, contentItems: [{ type: 'inputText', text }] });

export function runCodexTurn({ modelId, signal, instructions, text, images = [], tools = [], executeTool, onDelta, onPhase, onUsage, effort, onDispatch }) {
  return withCodex(signal, async ({ request, directory, files, subscribe }) => {
    const catalogModel = await requireModel(request, modelId);
    if (images.length && catalogModel.acceptsImages === false) {
      throw new AppError('CODEX_MODEL', `当前所选模型 ${catalogModel.title} 不支持图片输入。`);
    }
    if (effort && !catalogModel.efforts.includes(effort)) {
      throw new AppError('CODEX_MODEL', 'Codex 当前未提供所选思考档位，请重新选择。');
    }
    const turnEffort = effort || catalogModel.defaultEffort;
    const input = [{ type: 'text', text, text_elements: [] }];
    for (const image of images) {
      const file = join(directory, `reference-${files.length + 1}.${image.mimeType === 'image/png' ? 'png' : 'jpg'}`);
      files.push(file);
      await writeFile(file, Buffer.from(image.data, 'base64'));
      input.push({ type: 'localImage', path: file });
    }
    signal.throwIfAborted();
    const dynamicTools = tools.map(tool => ({ type: 'function', name: tool.name, description: tool.description,
      inputSchema: tool.parameters, deferLoading: false }));
    const { thread, model, modelProvider } = await request('thread/start', {
      model: modelId, modelProvider: 'openai', allowProviderModelFallback: false, serviceTier: 'default',
      cwd: directory, ephemeral: true, sandbox: 'read-only', approvalPolicy: 'never', environments: [],
      developerInstructions: `${instructions}\n只使用当前章间会话提供的动态工具。请通过现有工具读取作品、搜索或委托，按工具回执回答。`,
      dynamicTools,
    });
    if (model !== modelId || modelProvider !== 'openai') {
      throw new AppError('CODEX_MODEL', `Codex 未按要求选择 ${catalogModel.title}。`);
    }
    onDispatch?.(dynamicTools.map(tool => tool.name));
    let finish, activeTurn, terminalError, usage = null, toolQueue = Promise.resolve();
    const finalMessages = [], streamed = new Map(), toolCalls = new Map();
    const completed = new Promise(resolve => { finish = resolve; });
    subscribe(({ method, params }) => {
      if (params?.threadId !== thread.id) return;
      if (method === 'turn/started') activeTurn = params.turn.id;
      if (params.turnId && activeTurn && params.turnId !== activeTurn) return;
      if (method === 'item/agentMessage/delta') {
        const fragment = (streamed.get(params.itemId) || '') + params.delta;
        streamed.set(params.itemId, fragment);
        onDelta?.(fragment);
      } else if (method === 'item/completed' && params.item?.type === 'agentMessage') {
        finalMessages.push(params.item);
      } else if (method === 'item/started' && params.item?.type === 'reasoning') {
        onPhase?.('reasoning');
      } else if (method === 'thread/tokenUsage/updated') {
        usage = params.tokenUsage?.total;
        onUsage?.(usage);
      } else if (method === 'error' && !params.willRetry) {
        terminalError = params.error?.codexErrorInfo;
      } else if (method === 'turn/completed') finish(params.turn);
    }, async params => {
      if (params?.threadId !== thread.id || (activeTurn && params.turnId !== activeTurn) || !params.callId ||
        !dynamicTools.some(tool => tool.name === params.tool) || !executeTool) {
        return toolFeedback(false, '这个工具不在本轮章间的会话范围。');
      }
      if (toolCalls.has(params.callId)) return toolCalls.get(params.callId);
      const task = toolQueue.then(async () => {
        signal.throwIfAborted();
        onPhase?.('tool');
        const result = await executeTool(params);
        return { success: true, contentItems: result.content.flatMap(item => {
          if (item.type === 'text') return [{ type: 'inputText', text: item.text }];
          if (item.type === 'image' && ['image/jpeg','image/png'].includes(item.mimeType)) {
            if(catalogModel.acceptsImages===false)throw new AppError('CODEX_MODEL','当前模型不能看图，不要根据文件名推测画面。');
            return [{ type: 'inputImage', imageUrl: 'data:'+item.mimeType+';base64,' + item.data }];
          }
          return [];
        }) };
      }).catch(error => toolFeedback(false, error instanceof AppError ? error.message : '章间工具无法执行。请核对工具参数。'));
      toolCalls.set(params.callId, task);
      toolQueue = task;
      return task;
    });
    const { turn: started } = await request('turn/start', {
      threadId: thread.id, input, ...(turnEffort ? { effort: turnEffort } : {}), serviceTierForTurn: 'default',
    });
    activeTurn = started.id;
    const turn = await completed;
    signal.throwIfAborted();
    if (turn.id !== started.id || turn.status !== 'completed') {
      const info = JSON.stringify(turn.error?.codexErrorInfo || terminalError || '');
      const reason = /usageLimit|rateLimit|quota/iu.test(info) ? 'ChatGPT 的 Codex 额度或频率达到限制。'
        : 'Codex 没有完成本轮回复。请检查本机登录、额度和网络。';
      throw new AppError('AI_STREAM_INCOMPLETE', reason);
    }
    const answer = finalMessages.findLast(item => item.phase === 'final_answer') || finalMessages.at(-1);
    return { text: answer?.text || [...streamed.values()].at(-1) || '', usage };
  });
}
