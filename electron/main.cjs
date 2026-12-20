const { app, BrowserWindow, ipcMain, dialog, safeStorage, protocol, net, shell, nativeImage, clipboard } = require('electron');
const { Worker } = require('node:worker_threads');
const { localModels, localStatus, localStart, localStop } = require('./local-models.cjs');
const { resolveSpeechRuntime, findSpeechRuntime, transcribeSpeech } = require('./local-speech.cjs');
const { ensureMemlayer, closeMemlayer } = require('./memlayer-runtime.cjs');
const { createOpenCodeAccount, sharedProfilePatch } = require('./opencode-account.cjs');
const { openNeonReview, testNeonLaunch } = require('./antigravity-acp.cjs');
const { renderSvgPreview } = require('./svg-preview.cjs');

const fs = require('node:fs/promises');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { createHash } = require('node:crypto');
const windowAppearance = require('../core/window-appearance.json');
const nativeCaption = process.platform === 'win32';
const captionHeight = 32;
const captionOptions = palette => ({ color: palette.caption, symbolColor: palette.ink, height: captionHeight });

const root = path.resolve(__dirname, '..');
const resources = app.isPackaged ? process.resourcesPath : null;
process.env.STORYDESK_BUNDLED_PYTHON=path.join(resources || path.join(root,'.build-runtime'),'python','python.exe');
if (process.env.NOVEL_TEST_MODE) app.disableHardwareAcceleration();
if (process.env.NOVEL_USER_DATA) app.setPath('userData', process.env.NOVEL_USER_DATA);
// Preserve the installed works, model keys, and memory when the product name changes.
else if (!app.isPackaged) app.setPath('userData', path.join(root, '.runtime'));
else app.setPath('userData', path.join(app.getPath('appData'), '创作协作台开源版'));
if (!app.requestSingleInstanceLock()) {
  app.exit(0);
  return;
}
protocol.registerSchemesAsPrivileged([
  { scheme: 'storydesk', privileges: { standard: true, secure: true, supportFetchAPI: true } },
  { scheme: 'storydesk-map', privileges: { standard: true, secure: true } },
]);
const {publishRenderer}=require('./renderer-events.cjs');
let window, worker, nextId = 0, activeWork = null, quitting = false;
let focusRequested=false, openWindow;
const neonReviewInternals = new Set(['beginNeonReview', 'finishNeonReview']);
let neonReviewJob;
function stopNeonReview(job = neonReviewJob) {
  if (!job) return;
  job.cancelled = true;
  job.session?.close();
  return job.session ? job.done : undefined;
}
async function runNeonReview(job) {
  const { workId, target } = job;
  const emit = update => publishRenderer(window, { type: 'neon-review-progress', workId, ...target, ...update });
  let ticket, text = '', status = 'failed', error;
  try {
    const session = await openNeonReview(update => {
      if (job.cancelled) return;
      if (typeof update.replaceText === 'string') { text = update.replaceText; emit({ preview: text }); }
      else if (update.text) { text += update.text; emit({ chunk: update.text }); }
    }, testNeonLaunch());
    job.session = session;
    if (job.cancelled || workId !== activeWork) return;
    ticket = await rpc('beginNeonReview', target, workId);
    if (!job.cancelled) {
      emit({ stage: 'sent' });
      const response = await session.prompt(ticket.text);
      if (response.stopReason === 'cancelled') status = 'cancelled';
      else if (response.error) error = response.error;
      else if (response.stopReason === 'end_turn' && text.trim()) status = 'completed';
      else error = text.trim() ? 'Neon 未完成复审，已保留收到的回复。' : 'Neon 本轮未返回可用的复审文字。';
    }
  } catch (failure) {
    if (!ticket && !job.cancelled) throw failure;
    error = failure.message;
  } finally {
    job.session?.close();
    if (ticket) {
      if (job.cancelled) { status = 'cancelled'; error = undefined; }
      await rpc('finishNeonReview', { ...target, runId: ticket.runId, status, text, error }, workId);
      emit({ stage: 'finished' });
    }
  }
}
async function sendNeonReview(args, workId) {
  if (!workId || workId !== activeWork) throw new Error('作品已切换，请在当前对话重新打开复审资料。');
  if (neonReviewJob && (!neonReviewJob.cancelled || neonReviewJob.session)) throw new Error('已有一份 Neon 复审在进行。');
  const { documentId, sceneId, taskId, messageId } = args;
  const job = { workId, target: { documentId, sceneId, taskId, messageId }, cancelled: false };
  neonReviewJob = job;
  job.done = runNeonReview(job);
  try { await job.done; }
  finally { if (neonReviewJob === job) neonReviewJob = null; }
  return true;
}
function focusMainWindow() {
  if (!window || window.isDestroyed()) { focusRequested = true; return; }
  focusRequested = false;
  if (window.isMinimized()) window.restore();
  if (!process.env.NOVEL_TEST_MODE) window.show();
  window.focus();
}
app.on('second-instance', (_event, argv) => {

  if (openWindow) void openWindow().then(focusMainWindow).catch(() => {});
  else focusMainWindow();
});
const pending = new Map(); let registry = { works: [], lastRoot: null }; let notifyTimer;
const networkControllers = new Map();
let localModelChanging = false;
const blockedDuringModelChange = new Set(['chooseWork', 'openWork', 'newWork', 'sendCowriting', 'testModel', 'checkManuscript',
  'suggestManuscriptEdit', 'startBookReview', 'startBookSemanticReview', 'checkObligations', 'reviewObligation', 'restartJob', 'generateRevision', 'confirmRevision']);
async function changeLocalModel(workId, operation) {
  if (localModelChanging) throw new Error('正在处理本机模型，请稍候。');
  if (workId !== activeWork || !activeWork) throw new Error('请先选择当前作品。');
  localModelChanging = true;
  try { await rpc('checkModelIdle', {}, workId); return await operation(); }
  finally { localModelChanging = false; }
}
let recognizingSpeech = false;
async function startMemory() {
  const bundled=resources||root;
  const baseUrl = await ensureMemlayer(app.getPath('userData'), bundled).catch(() => null);
  if (!quitting) worker.postMessage({ type: 'memlayerRuntime', baseUrl });
}
async function flushRenderer() {
  if (!window || window.isDestroyed()) return { ok: true };
  return new Promise(resolve => {
    const id = `flush-${++nextId}`;
    const done = value => { clearTimeout(timer); ipcMain.removeListener('storydesk:flush-result', listener); resolve(value); };
    const listener = (event, result) => { if (event.sender === window.webContents && result.id === id) done(result); };
    const timer = setTimeout(() => done({ ok: false, error: '编辑器未能及时保存恢复草稿' }), 8000);
    ipcMain.on('storydesk:flush-result', listener); window.webContents.send('storydesk:flush', id);
  });
}
async function allowCloseAfterFlush() {
  const result = await flushRenderer(); if (result.ok) return true;
  const choice = await dialog.showMessageBox(window, { type: 'warning', title: '恢复草稿尚未保存', message: '当前恢复草稿无法保存', detail: result.error || '请保留程序并检查文件存储位置。', buttons: ['留在程序', '仍然退出'], defaultId: 0, cancelId: 0 });
  return choice.response === 1;
}
const statePath = name => path.join(app.getPath('userData'), name);
async function writeJson(file, data) { await fs.mkdir(path.dirname(file), { recursive: true }); const tmp = `${file}.tmp`; await fs.writeFile(tmp, JSON.stringify(data, null, 2)); await fs.rename(tmp, file); }
async function readJson(file, fallback) { try { return JSON.parse(await fs.readFile(file, 'utf8')); } catch (e) { if (e.code === 'ENOENT') return fallback; throw e; } }
async function readStateJson(file, fallback, label, valid) {
  try {
    const value = await readJson(file, fallback);
    if (!valid(value)) throw new Error('状态数据结构不符');
    return value;
  }
  catch (cause) {
    const error = new Error(`${label}损坏，无法读取：${file}`);
    error.code = 'STATE_CORRUPT'; error.stateFile = file; error.stateLabel = label; error.cause = cause;
    throw error;
  }
}
function rpc(method, args = {}, expectedWorkId = null) {
  return new Promise((resolve, reject) => { const id = ++nextId; pending.set(id, { resolve, reject }); worker.postMessage({ id, method, args, expectedWorkId }); });
}
let goAccount, openAIAccount;
let workOpening = Promise.resolve();
let modelStateFile, approvedModelBase='', approvedCloud=new Set(), approvedCodex='';
const digest = value => createHash('sha256').update(value).digest('hex');
const connectionFile=(root,id)=>statePath('model-connection-'+digest(root.toLowerCase()+'\0'+id)+'.json');
async function saveGrants(file,base,cloud,codex){
  if(!file||file!==modelStateFile)throw new Error('作品已切换，请重新选择。');
  await writeJson(file,{base,cloud:[...cloud],codex});
  if(file!==modelStateFile)throw new Error('作品已切换，请重新选择。');
  approvedModelBase=base;approvedCloud=cloud;approvedCodex=codex;
}
function modelKeyPath(base) { return statePath('model-key-' + digest(modelStateFile + '\0' + base) + '.encrypted'); }
async function getKey(workId = activeWork, base = approvedModelBase) {
  if (!modelStateFile || workId !== activeWork || !base || base !== approvedModelBase) return '';
  let bytes;
  try { bytes = await fs.readFile(modelKeyPath(base)); } catch (e) { if (e.code === 'ENOENT') return ''; throw e; }
  return safeStorage.decryptString(bytes);
}
async function setKey(key) {
  if (!modelStateFile || !approvedModelBase) throw new Error('请先保存模型地址');
  const file = modelKeyPath(approvedModelBase);
  if (typeof key !== 'string' || key.length > 10000) throw new Error('密钥格式无效');
  if (!key) { await fs.unlink(file).catch(e => { if (e.code !== 'ENOENT') throw e; }); return; }
  const available = safeStorage.isEncryptionAvailable();
  if (!available) throw new Error('系统加密服务不可用，密钥未保存');
  const bytes = safeStorage.encryptString(key);
  await fs.writeFile(file, bytes);
}
function chooseWorkRoot(workRoot) {
  const pending = workOpening.then(() => openWork(workRoot));
  workOpening = pending.catch(() => {});
  return pending;
}
// ── 本地 llama.cpp 一键启停 ──────────────────────────────────────────
// 每个 start-*.bat 用的端口可能不同（实测 8090/8091/8092/8093），
// 所以端口一律从 bat 里的 --port 解析，找不到才用默认 8090。
async function openWork(workRoot) {
  const resolved = await fs.realpath(workRoot);
  if (activeWork) await rpc('checkModelIdle', {}, activeWork);
  await stopNeonReview()?.catch(() => {});
  const { models } = await localModels().catch(() => ({ models: [] }));
  let summary;
  try { summary = await rpc('init', { root: resolved, localPresets: models }); }
  catch(error){activeWork=null;throw error;}
  activeWork = summary.id;
  approvedCloud=new Set();approvedModelBase='';approvedCodex='';
  modelStateFile = connectionFile(resolved,summary.id);
  const state=await readJson(modelStateFile,{});
  approvedModelBase=state.base||'';
  approvedCloud=new Set(Array.isArray(state.cloud)?state.cloud:[]);
  if(!summary.settings.disabledModelProviders?.includes('codex')&&state.codex===summary.settings.writingModel)
    approvedCodex=state.codex||'';
  for(const [provider,account] of [['go',goAccount],['openai',openAIAccount]]){
    // Only pre-migration records lack the explicit cloud grant list.
    if(state.cloud===undefined&&approvedModelBase===account.baseUrl)approvedCloud.add(provider);
    if(summary.settings.disabledModelProviders?.includes(provider))approvedCloud.delete(provider);
    if(!approvedCloud.has(provider)){
      if(approvedModelBase===account.baseUrl)approvedModelBase='';
      continue;
    }
    try{
      const catalogue=await account.sharedCatalogue({},[]);
      const patch=sharedProfilePatch(summary.settings,provider,account.baseUrl,catalogue);
      if(patch)summary=await rpc('updateSettings',patch,activeWork);
    }catch{publishRenderer(window,{type:'warning',message:'共享模型目录读取失败，请检查模型连接。'});}
  }
  void startMemory();
  registry.works = [...registry.works.filter(w => w.root.toLowerCase() !== resolved.toLowerCase()), { id: summary.id, name: summary.name, root: resolved, opened_at: new Date().toISOString() }]; registry.lastRoot = resolved;
  await writeJson(statePath('works.json'), registry); return summary;
}
app.whenReady().then(async () => {
  await fs.mkdir(app.getPath('userData'), { recursive: true });
  protocol.handle('storydesk', request => {
    const pathname = decodeURIComponent(new URL(request.url).pathname);
    const file = path.resolve(root, 'dist', `.${pathname === '/' ? '/index.html' : pathname}`);
    const relative = path.relative(path.join(root, 'dist'), file);
    if (relative.startsWith('..') || path.isAbsolute(relative)) return new Response('Forbidden', { status: 403 });
    return net.fetch(pathToFileURL(file).toString());
  });
  const mapFormats = { '.html': 'text/html; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png',
    '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' };
  protocol.handle('storydesk-map', async request => {
    const url = new URL(request.url);
    const [, workId, documentId] = url.pathname.split('/');
    if (request.method !== 'GET' || url.host !== 'preview' || !activeWork || workId !== activeWork ||
        !/^doc_[\w-]+$/u.test(documentId || '') || url.pathname !== `/${workId}/${documentId}`) return new Response(null, { status: 403 });
    try {
      const file = await rpc('mapPreviewPath', { documentId }, workId);
      const type = mapFormats[path.extname(file).toLowerCase()];
      if (!type || workId !== activeWork) return new Response(null, { status: 404 });
      const stream = await net.fetch(pathToFileURL(file).toString());
      return new Response(stream.body, { status: stream.status, headers: {
        'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; base-uri 'none'; form-action 'none'",
      } });
    } catch { return new Response(null, { status: 404 }); }
  });
  registry = await readStateJson(statePath('works.json'), registry, '作品登记 works.json', value =>
    Array.isArray(value?.works) && value.works.every(work => typeof work?.id === 'string' && typeof work.root === 'string') &&
    (value.lastRoot == null || typeof value.lastRoot === 'string'));
  let { theme: currentTheme } = await readStateJson(statePath('appearance.json'), { theme: 'light' }, '外观设置 appearance.json',
    value => value !== null && typeof value === 'object' && !Array.isArray(value));
  if (!Object.hasOwn(windowAppearance, currentTheme)) currentTheme = 'light';
  let appearanceSave = Promise.resolve();
  const {GO_BASE,GO_CATALOG,OPENAI_BASE,MODEL_REQUEST_BODY_LIMIT,isGoBase,isOpenAIBase,isLocalModelUrl,connectionBase,permitsModelRequest}=await import('../core/model-connections.mjs');
  goAccount = createOpenCodeAccount({ safeStorage, statePath, readJson, writeJson, isGoBase, baseUrl: GO_BASE });
  openAIAccount = createOpenCodeAccount({ safeStorage, statePath, readJson, writeJson, fileName: 'openai-api.json',
    provider:'openai',baseUrl:OPENAI_BASE,isGoBase:isOpenAIBase });
  const accountFor = provider => {
    if (provider === 'openai') return openAIAccount;
    if (provider === undefined || provider === 'go') return goAccount;
    throw new Error('模型服务商无效。');
  };
  const { RESEARCH_MCP_URL, publicSourceUrl } = await import('../core/research-search.mjs');
  const { measureStoryDeskLayoutScript } = await import('../core/storydesk-interface.mjs');
  worker = new Worker(path.join(__dirname, 'worker.mjs'), { workerData: { userData: app.getPath('userData') } });
  worker.on('message', async message => {
    if(message.type==='checkCodexGrant'){
      const ok=!!activeWork&&message.workId===activeWork&&message.root&&
        modelStateFile===connectionFile(message.root,message.workId)&&
        !!approvedCodex&&approvedCodex==='codex:'+message.modelId;
      worker.postMessage({type:'checkCodexGrantResult',id:message.id,...(ok?{}:{
        code:'AI_CONFIG',error:'本机尚未授权这本作品使用该 Codex 模型。请在主模型菜单中明确选择后重试。'})});
      return;
    }
    if (message.type === 'flushAuthorEdits') {
      const reply = { type: 'flushAuthorEditsResult', id: message.id };
      try {
        if (!activeWork || activeWork !== message.workId || !window || window.isDestroyed()) throw new Error();
        const saved = await flushRenderer();
        if (!saved.ok || activeWork !== message.workId) throw new Error();
      } catch {
        reply.code = 'UNSAVED_DRAFT';
        reply.error = '未能核实编辑器里的手改，已暂停写入。';
      }
      worker.postMessage(reply);
      return;
    }
    if(message.type==='transcribeRecording'){
      const reply={type:'transcribeRecordingResult',id:message.id};
      let occupied=false;
      try{
        if(!activeWork||message.workId!==activeWork||!window||window.isDestroyed())throw new Error('作品窗口已变化。');
        if(recognizingSpeech)throw new Error('语音识别正在使用中。');
        recognizingSpeech=occupied=true;
        const config=await readJson(statePath('speech-runtime.json'),{});
        const engine=await findSpeechRuntime(config.root);
        if(!engine)throw new Error('本机未配置 SenseVoice，未转录。');
        const audio=await require('./media-wave.cjs')(window.webContents,message.bytes);
        if(message.workId!==activeWork)throw new Error('作品窗口已变化。');
        reply.layout=await transcribeSpeech(audio,engine);
        if(message.workId!==activeWork)throw new Error('作品窗口已变化。');
      }catch(e){delete reply.layout;reply.error=e.message;}
      finally{if(occupied)recognizingSpeech=false;}
      worker.postMessage(reply);return;
    }
    if (message.type === 'readInterfaceLayout') {
      const reply = { type: 'readInterfaceLayoutResult', id: message.id };
      let timer;
      try {
        if (!window || window.isDestroyed() || !activeWork || message.workId !== activeWork) throw new Error('当前作品窗口不可用。');
        reply.layout = await Promise.race([
          window.webContents.executeJavaScript(measureStoryDeskLayoutScript()),
          new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('读取窗口布局超时。')), 4000); }),
        ]);
        if (message.workId !== activeWork) throw new Error('作品已切换。');
      } catch (error) {
        reply.error = error.message;
        delete reply.layout;
      } finally {
        clearTimeout(timer);
      }
      worker.postMessage(reply);
      return;
    } else if (message.type === 'renderMaterialSvg') {
      const reply = { type: 'renderMaterialSvgResult', id: message.id };
      try {
        if (!activeWork || message.workId !== activeWork) throw new Error('作品已切换。');
        reply.image = await renderSvgPreview(message.bytes, message.validate === true);
        if (message.workId !== activeWork) throw new Error('作品已切换。');
      } catch (error) {
        delete reply.image;
        reply.error = error.message;
      }
      worker.postMessage(reply);
      return;
    }
    if (message.type === 'openPublicPage') {
      const reply = { type: 'openPublicPageResult', id: message.id };
      try {
        const url = publicSourceUrl(message.url);
        if (!url || !activeWork || message.workId !== activeWork) throw new Error('公开网页地址无效或作品已切换。');
        await shell.openExternal(url);
      } catch (error) { reply.error = error.message; }
      worker.postMessage(reply);
    } else if (message.type === 'trashExternalFile') {
      const reply = { type: 'trashExternalFileResult', id: message.id };
      try {
        if (!activeWork || message.workId !== activeWork) throw new Error('作品已切换，请重新核对外部资料。');
        const file = await fs.realpath(message.file);
        const stat = await fs.lstat(file);
        if (path.relative(message.file, file) || !stat.isFile() || stat.nlink !== 1 || stat.size > 25_000_000 ||
            createHash('sha256').update(await fs.readFile(file)).digest('hex') !== message.sourceHash || message.workId !== activeWork) {
          throw new Error('原文件已变化，未移到回收站。');
        }
        await shell.trashItem(file);
      } catch (error) { reply.error = error.message; }
      worker.postMessage(reply);
    } else if (message.type === 'networkCancel') { networkControllers.get(message.id)?.abort(); }
    else if (message.type === 'network') {
      const controller = new AbortController(); networkControllers.set(message.id, controller);
      let headersReceived = false;
      try {
        const url = new URL(message.url);
        const research = url.href === RESEARCH_MCP_URL;
        const openai = message.method === 'GET' ? url.href === OPENAI_BASE + '/models'
          : message.method === 'POST' && url.href === OPENAI_BASE + '/responses';
        const localInfo=isLocalModelUrl(url)&&message.method==='GET'&&url.pathname==='/props';
        const official=openai||url.href===GO_CATALOG&&message.method==='GET'||url.href===GO_BASE+'/chat/completions'&&message.method==='POST';
        if(official&&message.method==='POST'&&!approvedCloud.has(openai?'openai':'go'))
          throw Object.assign(new Error('该作品尚未在本机授权此模型连接，请先在模型设置中保存。'),{code:'NET_MODEL_CONNECTION'});
        if(!research&&(message.workId!==activeWork||!activeWork||(!official&&!localInfo&&!permitsModelRequest(url,message.method,approvedModelBase)))){
          throw Object.assign(new Error('请在作品设置中保存并授权当前模型连接。'),{code:'NET_MODEL_CONNECTION'});
        }
        const isModelInfo = message.method === 'GET' && (/\/models\/?$/.test(url.pathname) ||
          isLocalModelUrl(url) && url.pathname === '/props');
        const writingStream = message.streamResponse === true && !research && !isModelInfo;
        if (!isModelInfo && (message.method !== 'POST' || typeof message.body !== 'string' ||
            (!writingStream && message.body.length > (research ? 1500 : MODEL_REQUEST_BODY_LIMIT)))) {
          throw new Error('请求格式无效');
        }
        const headers=research?{accept:'application/json, text/event-stream','content-type':'application/json'}:{...message.headers};
        if(!research&&!official&&(!approvedModelBase||!url.href.startsWith(approvedModelBase+'/')))for(const name of Object.keys(headers))if(name.toLowerCase()==='authorization')delete headers[name];
        const response = await net.fetch(url.href, { method: message.method, headers, redirect: 'error',
          ...(isModelInfo ? {} : { body: message.body }), ...(research ? { credentials: 'omit' } : {}), signal: controller.signal });
        headersReceived = true;
        const responseHeaders = Object.fromEntries(['content-type','date','retry-after','x-request-id','x-ratelimit-remaining-requests','x-ratelimit-reset-requests']
          .map(name => [name, response.headers.get(name)]).filter(([, value]) => value !== null));
        const streamed = writingStream && response.ok && !!response.body;
        if (streamed) worker.postMessage({ type: 'networkHead', id: message.id, status: response.status, headers: responseHeaders });
        const reader = response.body?.getReader();
        const chunks = [];
        let length = 0;
        const limit = research ? 600000 : 2000000;
        if (reader) while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          length += value.byteLength;
          if (!streamed && length > limit) {
            controller.abort();
            worker.postMessage({ type: 'networkResult', id: message.id, error: '模型响应超过本机接收上限', code: 'NET_RESPONSE_LIMIT' });
            return;
          }
          if (streamed) worker.postMessage({ type: 'networkChunk', id: message.id, bytes: value });
          else chunks.push(Buffer.from(value));
        }
        if (streamed) worker.postMessage({ type: 'networkEnd', id: message.id });
        else worker.postMessage({ type: 'networkResult', id: message.id, status: response.status, headers: responseHeaders, body: Buffer.concat(chunks).toString('utf8') });
      } catch (error) {
        const transport = String(error?.code || error?.message).match(/\b(?:ERR_[A-Z_]+|E(?:CONNRESET|CONNREFUSED|TIMEDOUT|PIPE|HOSTUNREACH|NETUNREACH))\b/u)?.[0];
        const reason = headersReceived ? '接收模型响应时连接中断' : '未能连接模型服务';
        worker.postMessage({ type: 'networkResult', id: message.id,
          error: controller.signal.aborted ? '模型请求已取消' : reason + (transport ? `（${transport}）` : ''),
          code: controller.signal.aborted ? 'NET_CANCELLED' : headersReceived ? 'NET_STREAM_INTERRUPTED' : 'NET_CONNECT' });
      }
      finally { networkControllers.delete(message.id); }
    } else if (message.type === 'key') {
      try {
        if (message.workId !== activeWork) throw new Error('作品已切换，请重试。');
        const base=connectionBase(message.base||'');
        const legacy=await getKey(message.workId,base);
        const account=message.provider==='go'&&isGoBase(base)||message.provider==='openai'&&isOpenAIBase(base)?accountFor(message.provider):null;
        const key=legacy||(account?await account.getKey():'');
        if(message.workId!==activeWork)throw new Error('作品已切换，请重试。');
        worker.postMessage({type:'keyResult',id:message.id,key});
      } catch (e) { worker.postMessage({ type: 'keyResult', id: message.id, error: e.message }); }
    } else if (message.type === 'event') {
      if (quitting) return;
      if (message.event?.type === 'cowriting-progress') {

        publishRenderer(window, message.event);
      } else {
        clearTimeout(notifyTimer); notifyTimer = setTimeout(() => publishRenderer(window,message.event), 180);
      }
    } else {
      const p = pending.get(message.id); if (!p) return; pending.delete(message.id);
      message.error ? p.reject(Object.assign(new Error(message.error.message), message.error)) : p.resolve(message.result);
    }
  });
  worker.on('error', e => { for (const p of pending.values()) p.reject(e); pending.clear(); publishRenderer(window, { type: 'fatal', message: '本地数据服务中断，请重启程序。' }); });
  openWindow = async () => {
    if (window && !window.isDestroyed()) return;
    const startupPalette = windowAppearance[currentTheme];
    window = new BrowserWindow({ width: 1480, height: 980, minWidth: 1080, minHeight: 720, backgroundColor: startupPalette.ground,
    ...(nativeCaption ? { titleBarStyle: 'hidden', titleBarOverlay: captionOptions(startupPalette) } : {}),
    title: '章间', show: !process.env.NOVEL_TEST_MODE, autoHideMenuBar: true, icon: path.join(root,'assets/workbench-mark.png'), webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true, backgroundThrottling: false, offscreen: !!process.env.NOVEL_TEST_MODE } });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event, url) => { if (!url.startsWith('storydesk://app/')) event.preventDefault(); });
  const trustedMediaFrame = (wc, details) => wc === window?.webContents && details.isMainFrame === true
    && (details.requestingUrl === 'storydesk://app/index.html' || details.securityOrigin === 'storydesk://app');
  window.webContents.session.setPermissionRequestHandler((wc, permission, callback, details) => callback(
    permission === 'media' && trustedMediaFrame(wc, details) && details.mediaTypes?.length === 1 && details.mediaTypes[0] === 'audio'));
  window.webContents.session.setPermissionCheckHandler((wc, permission, _origin, details) =>
    permission === 'media' && trustedMediaFrame(wc, details) && details.mediaType === 'audio');
  let closeReady = false, closePending = false;
  window.on('close', event => {

    if (quitting || closeReady) return; event.preventDefault(); if (closePending) return; closePending = true;
    allowCloseAfterFlush().then(ok => { closePending = false; if (ok) { closeReady = true; window.close(); } });
  });
    window.on('closed',()=>{clearTimeout(notifyTimer);stopNeonReview()?.catch(() => {});window=null;});
    await window.loadURL('storydesk://app/index.html');
    window?.on('focus', () => { if (activeWork) rpc('refresh', {}, activeWork).catch(() => {}); });
    if (focusRequested) focusMainWindow();

  };
  const MAIN_METHODS = new Set(['appInfo', 'bootstrap', 'listWorks', 'chooseWork', 'openWork', 'newWork', 'newDemoWork', 'setKey', 'keyStatus', 'openSource', 'openWebSource', 'export', 'pickPython', 'localModels', 'localStart', 'localStop', 'localStatus', 'selectWritingModel', 'pickMaterial']);
  for (const name of ['setWindowTheme', 'speechStatus', 'pickSpeechRuntime', 'transcribeSpeech', 'pickManuscript', 'pickWritingExtension', 'importTexts', 'pickConversationImages', 'revealSource']) MAIN_METHODS.add(name);
  const directoryMethods = new Set(['pickExternalDirectory', 'listExternalDirectories', 'updateExternalDirectory', 'applyCowritingExternalAction']);
  for (const name of directoryMethods) MAIN_METHODS.add(name);

  ipcMain.handle('storydesk:call', async (event, request) => {
    try {
      if (event.sender !== window.webContents || !event.senderFrame.url.startsWith('storydesk://app/')) throw new Error('请求来源无效');
      const { method, args = {}, workId } = request || {};
      if (method==='setMobileDesktopTarget'||method==='mobileModelSettingsDisplayed')return {ok:true,result:false};
      if (localModelChanging && blockedDuringModelChange.has(method)) throw new Error('正在切换本机模型，请稍候。');
      if (typeof method !== 'string') throw new Error('请求格式无效');
      if (method === 'copyText') {
        if (typeof args.text !== 'string' || !args.text.length) throw new Error('没有可复制的文字。');
        await clipboard.writeText(args.text);
        return { ok: true, result: true };
      }
      if (neonReviewInternals.has(method)) throw new Error('请在创作对话确认发送复审资料。');
      if (method === 'sendNeonReview') return { ok: true, result: await sendNeonReview(args, workId) };
      if (method === 'stopNeonReview') {
        const job = neonReviewJob;
        if (job && job.workId === workId && job.target.taskId === args.taskId && job.target.messageId === args.messageId) stopNeonReview(job)?.catch(() => {});
        return { ok: true, result: true };
      }
      if (MAIN_METHODS.has(method)) {
        let result;
        if (directoryMethods.has(method)) {
          if (!activeWork || activeWork !== workId) throw new Error('请先选择当前作品。');
          if (method === 'pickExternalDirectory') {
            const selected = await dialog.showOpenDialog(window, { title: '选择要连接的外部创作资料目录', properties: ['openDirectory'] });
            if (activeWork !== workId) throw new Error('作品已切换，请重新选择目录。');
            result = selected.canceled ? null : await rpc('grantExternalDirectory',
              { path: selected.filePaths[0], writable: args.writable === true }, workId);
          } else result = await rpc(method, args, workId);
        }
        else if (method === 'appInfo') result = { version: app.getVersion(), packaged: app.isPackaged, nativeCaption, captionHeight };
        else if (method === 'setWindowTheme') {
          const theme = args.theme;
          if (typeof theme !== 'string' || !Object.hasOwn(windowAppearance, theme)) throw new Error('工作台外观无效');
          const palette = windowAppearance[theme];
          window.setBackgroundColor(palette.ground);
          if (nativeCaption) window.setTitleBarOverlay(captionOptions(palette));
          if (theme !== currentTheme) {
            currentTheme = theme;
            appearanceSave = appearanceSave.catch(() => {}).then(() => writeJson(statePath('appearance.json'), { theme }));
            await appearanceSave;
          }
          result = { theme, nativeCaption };
        }
        else if (method === 'bootstrap') {
          const workRoot = registry.lastRoot || process.env.NOVEL_DEFAULT_WORK;
          try { result = activeWork ? await rpc('summary', {}, activeWork) :
            workRoot ? await chooseWorkRoot(workRoot) : { needsWork: true, works: registry.works }; }
          catch (e) { result = { needsWork: true, error: e.message, works: registry.works }; }
        } else if (method === 'listWorks') result = registry.works;
        else if (method === 'openWork') {
          const registered = registry.works.find(w => w.id === args.id); if (!registered) throw new Error('作品未登记，请使用选择目录'); result = await chooseWorkRoot(registered.root);
        } else if (method === 'chooseWork') {
          const picked = await dialog.showOpenDialog(window, { title: '选择作品资料根目录', properties: ['openDirectory'] }); result = picked.canceled ? null : await chooseWorkRoot(picked.filePaths[0]);
        } else if (method === 'newWork') {
          if (typeof args.name !== 'string' || !args.name.trim() || /[<>:"/\\|?*\r\n]/.test(args.name) || args.name.length > 100) throw new Error('作品名称无效');
          const picked = await dialog.showOpenDialog(window, { title: '选择新作品的存放位置', properties: ['openDirectory'] });
          if (!picked.canceled) {
            const target = path.join(picked.filePaths[0], args.name.trim()); await fs.mkdir(target);
            for (const folder of ['正文', '草稿章节', '人物', '设定', '资料']) await fs.mkdir(path.join(target, folder)); result = await chooseWorkRoot(target);
          } else result = null;
        } else if (method === 'newDemoWork') {
          const picked = await dialog.showOpenDialog(window, { title: '选择示例作品的保存位置', properties: ['openDirectory'] });
          if (picked.canceled) result = null;
          else {
            const example = path.join(resources || root, 'examples', '北岸电台');
            const target = path.join(picked.filePaths[0], '北岸电台（示例）');
            await fs.mkdir(target);
            for (const name of await fs.readdir(example)) {
              await fs.cp(path.join(example, name), path.join(target, name),
                { recursive: true, force: false, errorOnExist: true });
            }
            result = await chooseWorkRoot(target);
          }
        } else if(method==='setKey'){
          if(!activeWork||workId!==activeWork)throw new Error('作品已切换，请重新打开设置。');
          if(args.provider==='custom'||args.provider==='local'||(!args.provider&&args.baseUrl)){
            if(!approvedModelBase||connectionBase(args.baseUrl)!==approvedModelBase)throw new Error('请先保存当前模型连接');
            await setKey(args.key); result={configured:!!args.key,authorized:true};
          }else{
            const account=accountFor(args.provider);
            if(account.baseUrl===approvedModelBase&&await getKey(workId,approvedModelBase))await setKey(args.key);
            else await account.setKey(args.key);
            result={configured:!!args.key};
          }
        }
        else if (method === 'speechStatus') {
          const config = await readJson(statePath('speech-runtime.json'), {});
          result = { available: !!await findSpeechRuntime(config.root), engine: 'SenseVoice' };
        } else if (method === 'pickSpeechRuntime') {
          const picked = await dialog.showOpenDialog(window, { title: '选择已安装 SenseVoice 的目录', properties: ['openDirectory'] });
          if (picked.canceled) result = null;
          else {
            const root = picked.filePaths[0];
            if (!await resolveSpeechRuntime(root)) throw new Error('该目录未发现 SenseVoice 运行组件和模型文件');
            await writeJson(statePath('speech-runtime.json'), { root });
            result = { available: true, engine: 'SenseVoice' };
          }
        } else if (method === 'transcribeSpeech') {
          if (!activeWork || workId !== activeWork) throw new Error('作品已切换，请在当前对话重新录音');
          if (recognizingSpeech) throw new Error('正在识别上一段语音');
          recognizingSpeech = true;
          try {
            const config = await readJson(statePath('speech-runtime.json'), {});
            result = await transcribeSpeech(args.audio, await findSpeechRuntime(config.root));
          } finally { recognizingSpeech = false; }
        }
        else if(method==='keyStatus'){
          try{
            const account=['go','openai'].includes(args.provider)?accountFor(args.provider):null;
            const base=account?.baseUrl||connectionBase(args.baseUrl)||approvedModelBase;
            const authorized=!!base&&workId===activeWork&&base===approvedModelBase;
            result={authorized:authorized||!!account&&approvedCloud.has(args.provider),configured:!!(await getKey(workId,base)||account&&await account.getKey())};
            if(account&&result.configured)result.catalogue=await account.sharedCatalogue({},[]);
          }catch{result={configured:false,authorized:false,unavailable:true};}
        }
        else if (method === 'openSource') {
          const p = await rpc('sourcePath', args, workId); const error = await shell.openPath(p); if (error) throw new Error(error); result = true;
        } else if (method === 'revealSource') {
          if (!activeWork || workId !== activeWork) throw new Error('作品已切换，请重新选择文件');
          const file = await rpc('sourcePath', { documentId: args.documentId }, workId);
          if (workId !== activeWork) throw new Error('作品已切换，请重新选择文件');
          shell.showItemInFolder(file);
          result = true;
        } else if (method === 'openWebSource') {
          const url = publicSourceUrl(args.url);
          if (!url || !activeWork || workId !== activeWork) throw new Error('无法打开该出处，请核对地址和当前作品。');
          await shell.openExternal(url);
          result = true;
        } else if (method === 'pickConversationImages') {
          if (workId !== activeWork) throw new Error('请先选择本作品');
          const selected = await dialog.showOpenDialog(window, { title: '添加对话图片', properties: ['openFile', 'multiSelections'],
            filters: [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'webp'] }] });
          result = [];
          if (!selected.canceled) {
            const limit = Math.max(1, Math.min(4, Math.floor(Number(args.limit)) || 4));
            if (selected.filePaths.length > limit) throw new Error(`本轮最多再添加 ${limit} 张图片`);
            for (const file of selected.filePaths) {
              if ((await fs.stat(file)).size > 12_000_000) throw new Error('请选小于 12 MB 的图片');
              let image = nativeImage.createFromBuffer(await fs.readFile(file), { scaleFactor: 1 });
              if (image.isEmpty()) throw new Error('无法识别这张图片');
              const size = image.getSize();
              if (size.width > 1800 || size.height > 1800) image = image.resize(size.width >= size.height ? { width: 1800 } : { height: 1800 });
              result.push({ name: path.basename(file), mimeType: 'image/jpeg', data: image.toJPEG(84).toString('base64') });
            }
            if (workId !== activeWork) throw new Error('作品已切换，请重新选择图片');
          }
        } else if (['pickManuscript', 'pickWritingExtension', 'importTexts'].includes(method)) {
          const current = registry.works.find(work => work.id === activeWork && work.id === workId);
          if (!current) throw new Error('请先选择本作品');
          const importing = method === 'importTexts';
          const { textFileExtensions, readSelectedText } = await import('../core/text-import.mjs');
          const picked = await dialog.showOpenDialog(window, {
            title: importing ? '导入 Markdown 或 TXT 到作品资料库' : method === 'pickWritingExtension'
              ? '选择要添加的写作扩展' : '选择要核对的 Markdown 或纯文本稿件',
            ...(importing ? { defaultPath: current.root } : {}),
            properties: importing ? ['openFile', 'multiSelections'] : ['openFile'],
            filters: [{ name: 'Markdown 和 TXT', extensions: textFileExtensions }],
          });
          result = null;
          if (!picked.canceled) {
            if (activeWork !== workId) throw new Error('作品已切换，请重新选择文件');
            const limit = importing ? Math.min(20, Number.isInteger(args.maxFiles) && args.maxFiles > 0 ? args.maxFiles : 20) : 1;
            if (picked.filePaths.length > limit) throw new Error(`本次可选 ${limit} 个文件，请减少选择`);
            if (picked.filePaths.length) {
              const files = [];
              for (const file of picked.filePaths) files.push(await readSelectedText(file, importing ? '文本文件' : '稿件'));
              if (activeWork !== workId) throw new Error('作品已切换，请重新选择文件');
              result = importing ? await rpc('importSelectedTexts', { files }, workId) : files[0];
            }
          }

        } else if (method === 'pickMaterial') {
          const current = registry.works.find(w => w.id === activeWork);
          if (!current || current.id !== workId) throw new Error('请先选择本作品');
          const map = args.map === true;
          const folder = !map && args.folder === true;
          const extensions = map ? (await import('../core/catalog.mjs')).MAP_EXTENSIONS : ['md','txt'];
          const picked = await dialog.showOpenDialog(window, { title: map ? '选择本作品内的地图' : folder ? '选择本作品内的资料目录' : '选择本作品内的资料文件',
            defaultPath: current.root, properties: [folder ? 'openDirectory' : 'openFile'],
            ...(folder ? {} : { filters: [{ name: map ? '地图图片、PDF 或 HTML' : 'Markdown 和 UTF-8 文本', extensions }] }) });
          if (picked.canceled) result = null;
          else {
            const selected = path.relative(current.root, await fs.realpath(picked.filePaths[0]));
            if (!selected || selected === '..' || selected.startsWith(`..${path.sep}`) || path.isAbsolute(selected)) {
              throw new Error('请选择本作品目录下的资料');
            }
            result = selected.split(path.sep).join('/');
          }
        } else if (method === 'pickPython') {
          const picked = await dialog.showOpenDialog(window, { title: '选择Python解释器', properties: ['openFile'], filters: [{ name: 'Python解释器', extensions: ['exe'] }] });
          result = picked.canceled ? null : picked.filePaths[0];
        } else if (method === 'localModels') result = await localModels();
        else if (method === 'localStart') result = await changeLocalModel(workId, () => localStart(args.key));
        else if (method === 'localStop') result = await changeLocalModel(workId, () => localStop(args.key));
        else if (method==='localStatus')result=await localStatus();
        else if (method === 'selectWritingModel') {
          const file=modelStateFile;
          if (!activeWork || workId !== activeWork) throw new Error('作品已切换，请重新选择模型。');
          if (localModelChanging) throw new Error('正在切换本机模型，请稍候。');
          if (args.start && args.key !== 'analysis') result = await changeLocalModel(workId, async () => {
            await localStart(args.key);
            return rpc('selectWritingModel', args, workId);
          });
          else result = await rpc('selectWritingModel', args, workId);
          const codex=args.key?.startsWith('codex:')&&result.settings.writingModel===args.key?args.key:'';
          if(approvedCodex!==codex)await saveGrants(file,approvedModelBase,approvedCloud,codex);
          if (args.key === 'analysis') await goAccount.rememberModel(result.settings.ai);
        }
        else if (method === 'export') {
          const picked = await dialog.showSaveDialog(window, { title: '导出可迁移资料包', defaultPath: '小说资料导出.json', filters: [{ name: '本地资料包', extensions: ['json'] }] });
          if (picked.canceled) result = null;
          else { await writeJson(picked.filePath, await rpc('exportData', {}, workId)); result = picked.filePath; }
        }
        return { ok: true, result };
      }
      if (method === 'importSelectedTexts') throw new Error('请通过文件选择窗口导入文本');
      if (method === 'undo' && activeWork === workId) {
        const flushed = await flushRenderer();
        if (!flushed.ok) throw new Error('编辑器里的手改尚未保存，已暂停批次撤销。');
      }
      if (method === 'grantExternalDirectory') throw new Error('请通过文件夹选择窗口连接目录');
      if (method === 'respondCowritingFileApproval' && workId !== activeWork) throw new Error('作品已切换，请回到原对话授权。');

      if (workId === activeWork && (method === 'sendCowriting' || /^memlayer[A-Z]/u.test(method))) await startMemory();
      const settingsFile=modelStateFile;
      const result = await rpc(method, ['sendCowriting', 'getCowriting'].includes(method) ? { ...args, desktop: true } : args, workId);
      if (method === 'updateSettings' && result?.id === activeWork) {
        if(args.ai||args.modelProvider){
          const provider=args.modelProvider?.id;
          const base=connectionBase(args.ai?.baseUrl||'');
          const id=isGoBase(base)?'go':isOpenAIBase(base)?'openai':null;
          const cloud=new Set(approvedCloud);
          let codex=approvedCodex;
          let local=approvedModelBase;
          if(args.modelProvider?.action==='remove'){
            cloud.delete(provider);
            if(provider==='codex')codex='';
            if((provider==='go'&&isGoBase(local))||(provider==='openai'&&isOpenAIBase(local)))local='';
            if(provider==='local'||provider==='custom')local='';
          }else if(args.ai){
            if(id){
              if(args.ai.enabled)cloud.add(id);else {cloud.delete(id);if(local===base)local='';}
              await accountFor(id).saveCatalogue(result.settings);
            }else local=base;
          }
          await saveGrants(settingsFile,local,cloud,codex);
        }
      }
      return { ok: true, result };
    } catch (e) { return { ok: false, error: { code: e.code || 'ERROR', message: e.message, details: e.details || {} } }; }
  });
  await openWindow();
}).catch(async e => {
  const logPath = statePath('startup-error.txt');
  await fs.mkdir(app.getPath('userData'), { recursive: true });
  if (e?.stateFile) {
    const message = `启动所需的状态文件无法读取或格式不符：\n\n${e.stateFile}\n\n1. 将损坏文件重命名备份（例如改为 ${path.basename(e.stateFile)}.broken）；\n2. 重新启动章间；\n3. 如需恢复作品列表或外观，可修复备份中的 JSON 后再放回原位置。`;
    const logSaved = await fs.writeFile(logPath, `${message}\n\n${e.cause?.stack || e.stack || e.message}`).then(() => true, () => false);
    dialog.showErrorBox('章间无法启动：状态文件损坏', logSaved ? `${message}\n\n详细错误已写入：\n${logPath}` : message);
    app.exit(1);
    return;
  }
  await fs.writeFile(logPath, e.stack || e.message);
  app.exit(1);
});
app.on('window-all-closed',()=>app.quit());
app.on('before-quit', event => {
  if (quitting || !worker) return; event.preventDefault(); quitting = true;clearTimeout(notifyTimer);
  allowCloseAfterFlush().then(async ok => {
    if (!ok) { quitting = false; return; }

    await stopNeonReview()?.catch(() => {});

    await Promise.race([rpc('close'), new Promise(resolve => setTimeout(resolve, 10000))]); await worker.terminate(); closeMemlayer(); app.quit();
  });
});
