import { AppError } from './io.mjs';
import codexTerra from './codex-terra.json' with { type: 'json' };
import openCodeGo from './opencode-go-models.json' with { type: 'json' };

export const GO_BASE = 'https://opencode.ai/inference/go/openai/v1';
export const GO_CATALOG = 'https://opencode.ai/inference/go/v1/models';
export const OPENAI_BASE = 'https://api.openai.com/v1';
const OPENAI_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const OPENAI_EFFORTS_WITH_OFF = ['none', ...OPENAI_EFFORTS];
const openAIEffortProfiles = new Map([
  ...['gpt-6.3-astra', 'gpt-6.2-astra', 'gpt-6.2-sol', 'gpt-6-astra'].map(id =>
    [id, { efforts: OPENAI_EFFORTS }]),
  ['gpt-6.1-sol', { efforts: OPENAI_EFFORTS, defaultEffort: 'medium' }],
  ...['gpt-6.1-terra', 'gpt-6-sol', 'gpt-6-luna'].map(id =>
    [id, { efforts: OPENAI_EFFORTS_WITH_OFF, defaultEffort: 'medium' }]),
]);

export function openAIWritingEfforts(model) {
  return openAIEffortProfiles.get(model) || { efforts: [] };
}
export const { key: CODEX_TERRA_KEY, model: CODEX_TERRA_MODEL } = codexTerra;
const CODEX_MODEL_PREFIX = 'codex:';
const codexIdPattern = /^[a-z0-9][a-z0-9_.-]{0,199}$/iu;

export function codexModelKey(model) {
  if (typeof model !== 'string' || !codexIdPattern.test(model)) return null;
  return model === CODEX_TERRA_MODEL ? CODEX_TERRA_KEY : CODEX_MODEL_PREFIX + model;
}

export function codexModelId(key) {
  if (key === CODEX_TERRA_KEY) return CODEX_TERRA_MODEL;
  if (typeof key !== 'string' || !key.startsWith(CODEX_MODEL_PREFIX)) return null;
  const model = key.slice(CODEX_MODEL_PREFIX.length);
  return codexModelKey(model) === key ? model : null;
}
// The desktop network bridge bounds request bodies independently of model token budgets.
export const MODEL_REQUEST_BODY_LIMIT = 150_000;
export const WRITING_OUTPUT_LIMIT = 131_072;

export function goModelIds(settings) {
  return Array.isArray(settings.goModelIds) && settings.goModelIds.length
    ? settings.goModelIds : openCodeGo.defaults;
}

export function validateGoModelIds(ids) {
  if (!Array.isArray(ids) || !ids.length || ids.length > 300 || ids.some(id =>
    typeof id !== 'string' || !id || id.length > 200 || /[\s\x00-\x1f\x7f]/u.test(id))) {
    throw new AppError('AI_CONFIG', '请保留至少一个有效的 OpenCode Go 模型 ID。');
  }
  return [...new Set(ids)];
}

export function modelNames(ids, names) {
  if (!names || typeof names !== 'object' || Array.isArray(names)) {
    throw new AppError('AI_CONFIG', '模型显示名称格式无效。');
  }
  return Object.fromEntries(ids.flatMap(id => {
    const name = Object.hasOwn(names, id) && typeof names[id] === 'string' ? names[id].trim() : '';
    if (name.length > 80 || /[\x00-\x1f\x7f]/u.test(name)) {
      throw new AppError('AI_CONFIG', '模型显示名称需在 80 字以内，且不能换行。');
    }
    return name ? [[id, name]] : [];
  }));
}

export function isGoBase(value) {
  try {
    const url = new URL(value);
    return url.origin === 'https://opencode.ai' && !url.username && !url.password && !url.search && !url.hash &&
      /^\/(?:zen\/go\/v1|inference\/go\/(?:openai\/)?v1)(?:\/chat\/completions)?\/?$/.test(url.pathname);
  } catch { return false; }
}

export function isLocalModelUrl(url) {
  return url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) &&
    url.port !== '3425' && !url.username && !url.password && !url.search && !url.hash;
}

export function isOpenAIBase(value) {
  return value === OPENAI_BASE || value === OPENAI_BASE + '/';
}

export function connectionBase(value) {
  if (!value) return '';
  if (isGoBase(value)) return GO_BASE;
  if (isOpenAIBase(value)) return OPENAI_BASE;
  let url;
  try { url = new URL(value); } catch { /* Invalid input gets the same configuration error. */ }
  if (url && !url.username && !url.password && !url.search && !url.hash &&
      (isLocalModelUrl(url) || url.protocol === 'https:')) {
    const pathname = url.pathname.replace(/\/+$/, '').replace(/\/chat\/completions$/, '');
    return url.origin + pathname;
  }
  throw new AppError('AI_CONFIG', '云端服务请用 HTTPS，本机服务可用 HTTP。地址中请勿填写密钥或查询参数。');
}

// Local providers are available to existing offline workspaces. Cloud targets
// must be explicitly approved in this installation and matched by full URL.
export function permitsModelRequest(url, method, configured) {
  if (isLocalModelUrl(url)) return (method === 'POST' && url.pathname.endsWith('/chat/completions')) ||
    (method === 'GET' && url.pathname.endsWith('/models'));
  if (!configured) return false;
  if (isOpenAIBase(configured) && method==='POST' && url.href===OPENAI_BASE+'/responses') return true;
  if (isGoBase(configured) && method === 'GET' && url.href === GO_CATALOG) return true;
  const suffix = method === 'GET' ? '/models' : method === 'POST' ? '/chat/completions' : '';
  return !!suffix && url.href === configured + suffix;
}

export function analysisProvider(profile) {
  return profile?.baseUrl ? isGoBase(profile.baseUrl) ? 'go' : isOpenAIBase(profile.baseUrl) ? 'openai' : profile.baseUrl.startsWith('https:') ? 'custom' : 'local' : null;
}

// Keep a provider-qualified id even when the host changes its active API.
export function writerProfiles(settings) {
  const result=new Map();
  for(const provider of ['go','openai']){
    if(settings.disabledModelProviders?.includes(provider))continue;
    const ai=analysisProvider(settings.ai)===provider?settings.ai:settings.modelProviderProfiles?.[provider];
    if(!ai?.enabled||analysisProvider(ai)!==provider)continue;
    const ids=provider==='go'?goModelIds(settings):[ai.model,...(ai.modelList||[])];
    for(const model of ids){
      if(typeof model!=='string'||!model.trim())continue;
      const key=provider+':'+model;
      const names=provider==='go'?settings.goModelNames:ai.modelNames;
      const title=names&&Object.hasOwn(names,model)&&names[model]||
        (provider==='go'&&Object.hasOwn(openCodeGo.labels,model)&&openCodeGo.labels[model])||model;
      result.set(key,{key,provider,title,model,ai:{...ai,model}});
    }
  }
  return result;
}

export function updateModelProvider(settings, change, profile) {
  if (change && (!['go', 'local', 'codex', 'openai', 'custom'].includes(change.id) ||
    !['save', 'remove', 'restore'].includes(change.action) ||
    (profile && analysisProvider(profile) !== change.id))) {
    throw new AppError('AI_CONFIG', '模型服务商配置无效。');
  }
  const current = analysisProvider(settings.ai);
  const profiles = { ...settings.modelProviderProfiles };
  const disabled = new Set(settings.disabledModelProviders || []);
  if (current && (change || analysisProvider(profile) !== current)) profiles[current] = settings.ai;
  if (change?.action === 'remove') {
    disabled.add(change.id);
    if (current === change.id) {
      const other = ['go', 'local', 'openai','custom'].find(id => !disabled.has(id) && profiles[id]);
      settings.ai = profiles[other] || {
        ...settings.ai, enabled: false, baseUrl: '', model: '', modelList: [], modelNames: {},
      };
    }
    const codex = codexModelId(settings.writingModel);
    if ((change.id === 'codex' && codex) || (change.id === 'local' && !codex)) settings.writingModel = 'analysis';
  }
  if (change && change.action !== 'remove') disabled.delete(change.id);
  if (profile) {
    const target = analysisProvider(profile);
    if (target) {
      disabled.delete(target);
      profiles[target] = profile;
    }
    if (!change || change.activate || (!current && !change.standby) || current === target) settings.ai = profile;
  }
  if (Object.keys(profiles).length) settings.modelProviderProfiles = profiles;
  if (change) {
    settings.disabledModelProviders = [...disabled];
    if (change.id === 'local') settings.showLocalModelProvider = change.action !== 'remove';
  }
}

export function checkGoBilling(usage) {
  const source = usage?.opencode?.billing_source;
  if (source && !['go', 'go-plus', 'go-teams'].includes(source)) {
    throw new AppError('AI_BILLING', '服务返回了订阅以外的计费来源，请关闭 OpenCode 控制台的 Extra Usage 并核对所选模型');
  }
}

export function writingReasoningBody(profile) {
  const effort = profile.reasoningEffort;
  if (!effort) return {};
  if (isGoBase(profile.baseUrl)) return { reasoning_effort: effort };
  if (effort === 'enabled' || effort === 'disabled') {
    return { chat_template_kwargs: { enable_thinking: effort === 'enabled' } };
  }
  return {};
}

export function writingModel(settings, presets) {
  const preferGemma = presets.some(model => model.id === 'Gemma4' && model.available);
  const selected = settings.writingModel ?? (preferGemma ? 'Gemma4' : 'analysis');
  const disabled = settings.disabledModelProviders || [];
  const codex = codexModelId(selected);
  const key = selected !== 'analysis' && disabled.includes(codex ? 'codex' : 'local') ? 'analysis' : selected;
  if (key === 'analysis') return { ...settings.ai, key };
  if (codex) return { ...settings.ai, key, model: codex,
    title: codex === CODEX_TERRA_MODEL ? codexTerra.title : codex, provider: 'codex', enabled: true, baseUrl: '' };
  const preset = presets.find(model => model.id === key);
  return { ...settings.ai, enabled: !!preset?.available, key, model: preset?.model || '', baseUrl: preset?.baseUrl || '',
    title: preset?.title || (key === 'Gemma4' ? 'Gemma 4 Vain' : undefined) };
}
