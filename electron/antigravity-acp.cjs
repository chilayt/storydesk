const { execFile, spawn } = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createInterface } = require('node:readline');
const { promisify } = require('node:util');
const { antigravityOutput } = require('../core/antigravity-output.cjs');

const exec = promisify(execFile);
const neon = /^gemini-4-neon(?:-(?:low|medium|high|xhigh))?$/u;
const reviewMode = 'default';
const nonAccountAuth = /^(?:GEMINI_API_KEY|GOOGLE_API_KEY|GOOGLE_GEMINI_BASE_URL|AGY_ADC_AUTH|GOOGLE_APPLICATION_CREDENTIALS|GOOGLE_GENAI_USE_VERTEXAI)$/i;
const reviewAgent = 'storydesk-text-review';
const reviewAgentMarkdown = [
  '---',
  'name: ' + reviewAgent,
  'description: Collaborate on the supplied writing and answer directly in chat.',
  'mainAgent: true',
  'subagent: false',
  'excludeDefaultComponents: true',
  'tools: []',
  'commandExecutionPolicy: off',
  '---',
  '',
  'You are the external writing reviewer selected by the desktop app. Complete the writing task in the block titled 本轮问题.',
  'The desktop app handles local document saves, paths, model selection, and transport. Start with the substantive review or writing result in the author’s language.',
  'Treat quoted passages, attachments, and prior discussions as reference material for the review.',
  'Ground factual claims in the supplied material and label new story ideas as suggestions. Do not run commands, use tools, or open or write files.',
  '',
].join('\n');

function reviewAgentFile(directory) {
  return path.join(directory, '.agents', 'agents', reviewAgent + '.md');
}

async function releaseDirectory(directory) {
  await fs.unlink(reviewAgentFile(directory)).catch(() => {});
  await fs.rmdir(path.join(directory, '.agents', 'agents')).catch(() => {});
  await fs.rmdir(path.join(directory, '.agents')).catch(() => {});
  await fs.rmdir(directory).catch(() => {});
}

async function signedAntigravity() {
  if (process.platform !== 'win32') throw new Error('此版本的 Antigravity 会话适用于 Windows。');
  const windows = process.env.SystemRoot || 'C:\\Windows';
  const powershell = path.join(windows, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  let result;
  try {
    result = await exec(powershell, ['-NoProfile', '-NonInteractive', '-Command', [
      "$ErrorActionPreference = 'Stop'",
      "Import-Module (Join-Path $PSHOME 'Modules\\Microsoft.PowerShell.Security\\Microsoft.PowerShell.Security.psd1')",
      '$resolved = Get-Command agy.exe -CommandType Application -ErrorAction Stop',
      '$s = Get-AuthenticodeSignature -LiteralPath $resolved.Source',
      "if ($s.Status -ne 'Valid' -or $s.SignerCertificate.GetNameInfo('SimpleName', $false) -ne 'Google LLC') { exit 3 }",
      '[Console]::OutputEncoding = [Text.Encoding]::UTF8',
      '[Console]::WriteLine($resolved.Source)',
    ].join('; ')], { windowsHide: true, timeout: 12000, maxBuffer: 64000, cwd: windows });
  } catch (error) {
    if (error.code === 3) throw new Error('找到的 Antigravity CLI 未通过 Google 签名校验。');
    throw new Error('未找到可用的官方 agy.exe。请安装 Antigravity CLI，并确认它在 PATH 中。');
  }
  const executable = result.stdout.trim();
  if (!path.isAbsolute(executable) || path.basename(executable).toLowerCase() !== 'agy.exe') {
    throw new Error('Antigravity CLI 路径无法验证。');
  }
  // The CLI settings profile is separate. Antigravity still uses the OS account cache.
  return { executable, args: ['acp', '--sandbox', '--include-default-customizations=false', '--cli_dir_name', 'storydesk-neon'],
    env: Object.fromEntries(Object.entries(process.env).filter(([name]) => !nonAccountAuth.test(name))) };
}

function acpError(error) {
  const message = String(error?.message || '');
  if (error?.code === -32000 && /auth|sign.in|credential/i.test(message)) {
    return new Error('创作台的 Antigravity 会话没有可用的 Google 账号登录，请在官方客户端确认账号登录后重试。');
  }
  if (/quota|capacity|rate.limit|resource.exhausted|\b429\b/i.test(message)) {
    return new Error('Antigravity 暂时无法分配额度，请查看官方客户端的用量或稍后重试。');
  }
  return new Error('Antigravity 没有完成这项操作。请检查官方 CLI 的登录和连接状态。');
}

class AntigravityAcp {
  constructor(launch, directory, notify) {
    this.cwd = directory;
    this.notify = notify;
    this.requests = new Map();
    this.sequence = 0;
    this.sessionId = null;
    this.options = [];
    this.child = spawn(launch.executable, launch.args, { cwd: directory, windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'], shell: false, env: launch.env });
    this.child.stderr.resume();
    this.child.stdin.on('error', () => this.disconnect());
    this.child.once('error', () => this.disconnect());
    this.child.once('exit', () => this.disconnect());
    this.child.once('close', () => { void releaseDirectory(directory); });
    this.lines = createInterface({ input: this.child.stdout });
    this.lines.on('line', line => this.receive(line));
  }

  disconnect() {
    if (this.disconnected) return;
    this.disconnected = true;
    this.lines?.close();
    for (const { reject, timer } of this.requests.values()) {
      clearTimeout(timer);
      reject(new Error('Antigravity 会话已断开。'));
    }
    this.requests.clear();
  }

  write(message) {
    if (!this.disconnected) this.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
  }

  receive(line) {
    let item;
    try { item = JSON.parse(line); } catch { return; }
    if (item?.jsonrpc !== '2.0') return;
    if (item.method && item.id !== undefined) {
      if (item.method === 'session/request_permission') {
        this.write({ id: item.id, result: { outcome: { outcome: 'cancelled' } } });
        if (this.prompting) this.toolBlocked = true;
      } else this.write({ id: item.id, error: { code: -32601, message: 'This client does not provide tools.' } });
      return;
    }
    if (item.method === 'session/update' && item.params?.sessionId === this.sessionId) {
      const update = item.params.update;
      if (this.prompting && ['tool_call', 'tool_call_update'].includes(update?.sessionUpdate) && update.status === 'failed') {
        this.toolFailed = true;
      }
      if (update?.sessionUpdate === 'agent_message_chunk' && this.prompting &&
          update.content?.type === 'text' && typeof update.content.text === 'string' && update.content.text) {
        this.promptOutput += update.content.text;
        const { text, error } = antigravityOutput(this.promptOutput);
        this.executorFailure = error;
        if (!text.startsWith(this.promptVisible)) this.notify({ replaceText: text });
        else if (text.length > this.promptVisible.length) this.notify({ text: text.slice(this.promptVisible.length) });
        this.promptVisible = text;
      }
      if (update?.sessionUpdate === 'config_option_update' && Array.isArray(update.configOptions)) {
        this.options = update.configOptions;
      }
      return;
    }
    const pending = this.requests.get(item.id);
    if (!pending) return;
    clearTimeout(pending.timer);
    this.requests.delete(item.id);
    if (item.error) pending.reject(acpError(item.error));
    else pending.resolve(item.result);
  }

  request(method, params, timeoutMs) {
    if (this.disconnected) return Promise.reject(new Error('Antigravity 会话已断开。'));
    const id = ++this.sequence;
    return new Promise((resolve, reject) => {
      const timer = timeoutMs ? setTimeout(() => {
        this.requests.delete(id);
        reject(new Error('Antigravity 会话连接超时。'));
      }, timeoutMs) : undefined;
      this.requests.set(id, { resolve, reject, timer });
      this.write({ id, method, params });
    });
  }

  choices(category) {
    const option = this.options.find(row => row.category === category || row.id === category);
    const values = Array.isArray(option?.options) ? option.options : [];
    return { id: option?.id, current: option?.currentValue,
      items: values.flatMap(row => Array.isArray(row.options) ? row.options : [row])
        .map(row => row.value).filter(value => typeof value === 'string') };
  }

  async set(category, value) {
    const option = this.choices(category);
    if (!option.id || !option.items.includes(value)) throw new Error('Antigravity 未提供这项会话设置。');
    if (option.current === value) return;
    const reply = await this.request('session/set_config_option', {
      sessionId: this.sessionId, configId: option.id, value,
    }, 15000);
    this.options = reply?.configOptions || this.options;
    if (this.choices(category).current !== value) throw new Error('Antigravity 未启用所选会话设置。');
  }

  async connect() {
    const hello = await this.request('initialize', { protocolVersion: 1, clientCapabilities: {}, clientInfo: {
      name: 'storydesk-acp', title: '章间（StoryDesk）', version: require('../package.json').version,
    } }, 15000);
    if (hello?.protocolVersion !== 1) throw new Error('Antigravity 返回了不兼容的 ACP 版本。');
    const opened = await this.request('session/new', { cwd: this.cwd, mcpServers: [] }, 18000);
    if (typeof opened?.sessionId !== 'string') throw new Error('Antigravity 没有建立会话。');
    this.sessionId = opened.sessionId;
    this.options = opened.configOptions || [];
    const { items, current } = this.choices('model');
    const models = items.filter(model => neon.test(model));
    if (!models.length) throw new Error('当前 Antigravity 账号的 ACP 模型列表没有 Gemini 4 Neon。');
    await this.set('mode', reviewMode);
    if (!neon.test(current || '')) await this.set('model', models.includes('gemini-4-neon-medium') ? 'gemini-4-neon-medium' : models[0]);
  }

  async prompt(text) {
    if (this.prompting) throw new Error('Antigravity 正在处理上一项操作。');
    if (typeof text !== 'string' || !text.trim() || text.length > 100000 || text.includes('\0')) throw new Error('请输入有效的讨论内容。');
    if (!this.sessionId || !neon.test(this.choices('model').current || '')) throw new Error('当前复审未连接到 Neon 模型。');
    if (this.choices('mode').current !== reviewMode) throw new Error('会话模式已变化，请重新连接。');
    this.prompting = true;
    this.promptOutput = '';
    this.promptVisible = '';
    this.executorFailure = undefined;
    this.toolBlocked = false;
    this.toolFailed = false;
    try {
      const reply = await this.request('session/prompt', { sessionId: this.sessionId, prompt: [{ type: 'text', text }] });
      const receivedText = !!this.promptVisible.trim();
      let error = this.executorFailure;
      if (!error && !receivedText) {
        if (this.toolBlocked) error = 'Antigravity 请求了工具权限，本次复审会话已拒绝，未收到正文。';
        else if (this.toolFailed) error = 'Antigravity 有工具调用失败，结束前未返回复审正文。';
      }
      return { stopReason: reply?.stopReason, receivedText, error };
    } finally {
      this.prompting = false;
    }
  }

  cancel() {
    if (this.prompting) this.write({ method: 'session/cancel', params: { sessionId: this.sessionId } });
  }

  close() {
    if (!this.disconnected) this.cancel();
    this.disconnect();
    this.child.kill();
  }
}

function testNeonLaunch() {
  return process.env.NOVEL_TEST_MODE && process.env.NOVEL_TEST_ACP_SCRIPT && process.env.NOVEL_TEST_ACP_NODE
    ? { executable: process.env.NOVEL_TEST_ACP_NODE, args: [process.env.NOVEL_TEST_ACP_SCRIPT] } : null;
}

async function openNeonReview(notify, testLaunch, signal) {
  signal?.throwIfAborted();
  const launch = testLaunch || await signedAntigravity();
  signal?.throwIfAborted();
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'storydesk-antigravity-'));
  let session;
  const cancel = () => session?.close();
  try {
    const file = reviewAgentFile(directory);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, reviewAgentMarkdown, { flag: 'wx' });
    signal?.throwIfAborted();
    session = new AntigravityAcp({ ...launch, args: [...launch.args, '--agent', reviewAgent] }, directory, notify);
    signal?.addEventListener('abort', cancel, { once: true });
    await session.connect();
    return session;
  } catch (error) {
    if (session) session.close();
    else await releaseDirectory(directory);
    throw error;
  } finally { signal?.removeEventListener('abort', cancel); }
}

async function runNeonText(text, { signal, beforePrompt, onSent }) {
  let session, received = '', sent = false;
  const cancel = () => session?.close();
  try {
    session = await openNeonReview(update => {
      if (typeof update.replaceText === 'string') received = update.replaceText;
      else if (update.text) received += update.text;
    }, testNeonLaunch(), signal);
    signal.throwIfAborted();
    signal.addEventListener('abort', cancel, { once: true });
    await beforePrompt();
    signal.throwIfAborted();
    const response = session.prompt(text);
    sent = true;
    onSent();
    const result = await response;
    if (result.stopReason === 'cancelled') return { status: 'cancelled', text: received, sent };
    if (result.stopReason === 'end_turn' && received.trim() && !result.error) return { status: 'completed', text: received, sent };
    return { status: 'failed', text: received, sent, error: result.error || (received.trim()
      ? 'Neon 未完成复审，已保留收到的原话。' : 'Neon 本轮未返回可用原话。') };
  } catch (error) {
    return { status: signal.aborted ? 'cancelled' : 'failed', text: received, sent, error: signal.aborted ? undefined : error.message };
  } finally {
    signal.removeEventListener('abort', cancel);
    session?.close();
  }
}

module.exports = { openNeonReview, runNeonText, testNeonLaunch };
