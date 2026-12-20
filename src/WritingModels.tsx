import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Icon } from './components';
import type { AppContext, CodexModelCatalog, LocalModelStatus } from './domain';

import goModels from '../core/opencode-go-models.json';
import { WritingEffort, effortLabel, effortStops } from './WritingEffort';

const emptyStatus: LocalModelStatus = { active: null, ready: [] };
type EffortStatus = { efforts?: string[]; defaultEffort?: string };
const goTitles: Record<string, string> = goModels.labels;

function positionPicker(panel: HTMLElement, button: HTMLElement, maxWidth: number) {
  const rect = button.getBoundingClientRect();
  const width = Math.min(maxWidth, window.innerWidth - 24);
  const above = rect.top >= window.innerHeight - rect.bottom;
  panel.style.setProperty('--picker-width', `${width}px`);
  panel.style.setProperty('--picker-left', `${Math.max(12, Math.min(rect.left, window.innerWidth - width - 12))}px`);
  panel.style.setProperty('--picker-top', above ? 'auto' : `${rect.bottom + 8}px`);
  panel.style.setProperty('--picker-bottom', above ? `${window.innerHeight - rect.top + 8}px` : 'auto');
  panel.style.setProperty('--picker-height', `${Math.min(550, (above ? rect.top : window.innerHeight - rect.bottom) - 18)}px`);
}

export function WritingModels({ ctx, running, onBusy, onReady, settings = false }: {
  ctx: AppContext; running: boolean; onBusy: (busy: boolean) => void; onReady?: (ready: boolean) => void; settings?: boolean;
}) {
  const { work, call } = ctx;
  const { writingModel: model, localPresets, settings: { ai } } = work;
  const disabledProviders: string[] = work.settings.disabledModelProviders || [];
  const popover = useRef<HTMLDivElement>(null), trigger = useRef<HTMLButtonElement>(null);
  const effortTrigger = useRef<HTMLButtonElement>(null);
  const modelChoice = useRef<HTMLButtonElement>(null), back = useRef<HTMLButtonElement>(null);
  const id = useId();
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState(emptyStatus);
  const [hasKey, setHasKey] = useState<boolean>();
  const [authRevision, setAuthRevision] = useState(0);
  const authSequence = useRef(0);
  useEffect(()=>{
    const changed=(event:Event)=>{
      if((event as CustomEvent).detail!==work.id)return;
      ++authSequence.current;
      setHasKey(undefined);
      setOtherKeys({});
      setAuthRevision(n=>n+1);
    };
    window.addEventListener('storydesk-connection-changed',changed);
    return ()=>window.removeEventListener('storydesk-connection-changed',changed);
  },[work.id]);
  const [otherKeys, setOtherKeys] = useState<Partial<Record<'openai' | 'go', boolean>>>({});
  const [codex, setCodex] = useState<CodexModelCatalog>();
  const [browseModels, setBrowseModels] = useState(false);
  const [effortStatus, setEffortStatus] = useState<{ identity: string; value: EffortStatus }>();
  const [catalog, setCatalog] = useState<{ baseUrl: string; models: string[] }>();
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const sequence = useRef(0);
  const cloud = ai.baseUrl?.startsWith('https://');
  const openAI = ai.baseUrl === 'https://api.openai.com/v1';
  const activeKey = openAI ? 'openai' : !cloud || ai.baseUrl.startsWith('https://opencode.ai/') ? 'go' : 'custom';
  const keyArgs=()=>!cloud?{provider:'local',baseUrl:ai.baseUrl}:activeKey==='custom'?{provider:activeKey,baseUrl:ai.baseUrl}:{provider:activeKey};
  const keyReady=(r:{configured:boolean;authorized:boolean})=>r.authorized&&(!cloud||r.configured);
  const showGo = (!cloud || activeKey !== 'go') && !disabledProviders.includes('go') && !!work.settings.modelProviderProfiles?.go?.enabled;
  const showOpenAI = !openAI && !disabledProviders.includes('openai') && !!work.settings.modelProviderProfiles?.openai?.enabled;
  const showConnection = !!ai.baseUrl && !disabledProviders.includes(cloud ? activeKey : 'local');
  const connectionName = openAI ? 'OpenAI API' : activeKey==='custom'?'自定义 HTTPS API':cloud || !ai.baseUrl ? 'OpenCode Go' : '本机兼容服务';
  const connected = !!ai.enabled && !!ai.baseUrl && hasKey === true;
  const listed = catalog && catalog.baseUrl === ai.baseUrl ? catalog.models : ai.modelList || [];
  const modelNames: string[] = activeKey === 'go' && cloud ? work.settings.goModelIds ?? goModels.defaults
    : [...new Set<string>([ai.model, ...listed].filter(Boolean))];
  const aliases: Record<string, string> = (activeKey === 'go' && cloud ? work.settings.goModelNames : ai.modelNames) || {};
  const modelTitle = (name: string) => {
    if (Object.hasOwn(aliases, name)) return aliases[name];

    return activeKey==='go' && cloud && Object.hasOwn(goTitles, name) ? goTitles[name] : name;
  };
  const matches = modelNames.filter(name => `${name} ${modelTitle(name)}`.toLowerCase().includes(search.trim().toLowerCase()));
  const usesCodex = model.provider === 'codex';
  const providerLabel = usesCodex ? 'Codex App Server' : model.key !== 'analysis' ? '本机模型' : !ai.baseUrl ? '未配置' : connectionName;
  const codexSelection = usesCodex ? codex?.models?.find(row => row.key === model.key) : undefined;
  const title = codexSelection?.title || model.title || (model.key === 'analysis' ? modelTitle(model.model) : model.model);
  const effortIdentity = JSON.stringify([work.id, model.key, model.baseUrl, model.model]);
  const effortInfo = usesCodex ? codexSelection
    : effortStatus?.identity === effortIdentity ? effortStatus.value : undefined;
  const efforts = effortStops(effortInfo?.efforts || []);
  const effort = efforts.includes(model.reasoningEffort || '') ? model.reasoningEffort : undefined;
  const effective = effort ?? effortInfo?.defaultEffort;
  const canLoadEfforts = model.key === 'analysis' || status.ready.includes(model.key);
  const showEfforts = !!efforts.length && (usesCodex || canLoadEfforts);
  const explicitEffort = showEfforts && (usesCodex || openAI && model.key === 'analysis');
  const effortText = effective ? effortLabel(effective) : '默认';

  const refresh = useCallback(async () => {
    if (!localPresets.length) return;
    const request = ++sequence.current;
    try {
      const next = await call('localStatus');
      if (request === sequence.current) setStatus(next);
    } catch (e) {
      if (request === sequence.current) { setStatus(emptyStatus); setError((e as Error).message); }
    }
  }, [call, localPresets.length]);

  useEffect(() => {
    if (model.key !== 'analysis' || open) void refresh();
    const focus = () => { if (model.key !== 'analysis' || open) void refresh(); };
    window.addEventListener('focus', focus);
    const timer = open || model.key !== 'analysis' ? setInterval(focus, 3500) : undefined;
    return () => { ++sequence.current; window.removeEventListener('focus', focus); clearInterval(timer); };
  }, [refresh, model.key, open]);
  useEffect(() => {
    const current=++authSequence.current;
    setHasKey(undefined);
    if (!ai.baseUrl || !ai.enabled) return;
    void call('keyStatus', keyArgs()).then(result => { if (current===authSequence.current) setHasKey(keyReady(result)); }).catch(() => {});
    return () => { ++authSequence.current; };
  }, [call, cloud, activeKey, ai.enabled, ai.baseUrl, open, work.id, authRevision]);
  useEffect(() => {
    if (!open) return;
    let live = true;
    setOtherKeys({});
    for (const provider of ['go', 'openai'] as const) {
      if (!(provider === 'go' ? showGo : showOpenAI)) continue;
      void call('keyStatus', { provider }).then(result => !!result.configured&&!!result.authorized, () => false)
        .then(ready => { if (live) setOtherKeys(previous => ({ ...previous, [provider]: ready })); });
    }
    return () => { live = false; };
  }, [call, open, work.id, showGo, showOpenAI, authRevision]);
  useEffect(() => {
    if (!open && !usesCodex) return;
    let current = true;
    const check = () => void call('codexModelCatalog').then(result => { if (current) setCodex(result); })
      .catch(() => { if (current) setCodex({ ready: false, message: '暂未连上本机 Codex。' }); });
    check();
    window.addEventListener('focus', check);
    return () => { current = false; window.removeEventListener('focus', check); };
  }, [call, open, usesCodex]);
  useEffect(() => {
    onReady?.(usesCodex ? !!codexSelection
      : model.key === 'analysis' ? connected : status.ready.includes(model.key));
  }, [model.key, status, onReady, connected, usesCodex, codexSelection]);
  useEffect(() => {
    if (usesCodex || !model.enabled || !canLoadEfforts) return;
    let live = true;
    const check = () => void call('writingEffortStatus').then(value => {
      if (live) setEffortStatus({ identity: effortIdentity, value });
    }).catch(() => {});
    check();
    window.addEventListener('focus', check);
    return () => { live = false; window.removeEventListener('focus', check); };
  }, [call, effortIdentity, usesCodex, model.enabled, canLoadEfforts]);

  async function fetchModels() {
    setLoading(true); setError('');
    try {
      const result = await call('listModels', { baseUrl: ai.baseUrl });
      setCatalog({ baseUrl: ai.baseUrl, models: result.models });
    } catch (e) { setError((e as Error).message); }
    finally { setLoading(false); }
  }

  async function checkConnection() {
    try {
      const current=++authSequence.current;
      const key = !!ai.baseUrl&&keyReady(await call('keyStatus',keyArgs()));
      if(current!==authSequence.current)return;
      setHasKey(key);
      if (key && !cloud && ai.enabled && ai.baseUrl && catalog?.baseUrl !== ai.baseUrl && !ai.modelList?.length) await fetchModels();
    } catch (e) { setError((e as Error).message); }
  }

  function toggle(focusEffort = false) {
    const panel = popover.current, button = focusEffort ? effortTrigger.current : trigger.current;
    if (!panel || !button) return;
    if (panel.matches(':popover-open')) { panel.hidePopover(); return; }
    setError('');
    setBrowseModels(false);
    positionPicker(panel, button, 348);
    panel.showPopover();
    requestAnimationFrame(() => (focusEffort
      ? panel.querySelector<HTMLElement>('.thinking-dial input, .thinking-dial .text-button')
      : modelChoice.current)?.focus());
  }

  function showModelList(show: boolean) {
    const panel = popover.current, button = trigger.current;
    if (!panel || !button) return;
    setBrowseModels(show);
    setError('');
    setSearch('');
    positionPicker(panel, button, show ? 410 : 348);
    if (show) void checkConnection();
    requestAnimationFrame(() => (show ? back.current : modelChoice.current)?.focus());
  }

  async function select(key: string, title: string, options: object = {}) {
    setBusy(title); onBusy(true); setError('');
    try {
      await window.storyDesk.call('selectWritingModel', { key, ...options }, work.id);
      await ctx.refresh();
      await refresh();
      if (popover.current?.matches(':popover-open')) showModelList(false);
    } catch (e) { setError((e as Error).message); await refresh(); }
    finally { setBusy(''); onBusy(false); }
  }

  async function stop(key: string) {
    setBusy('正在停止'); onBusy(true); setError('');
    try { await call('localStop', { key }); }
    catch (e) { setError((e as Error).message); }
    finally { await refresh(); setBusy(''); onBusy(false); }
  }

  async function selectEffort(value: string | null) {
    setBusy('正在保存'); onBusy(true); setError('');
    try {
      const { key, baseUrl, model: name } = model;
      await window.storyDesk.call('selectWritingEffort', { key, baseUrl, model: name, effort: value }, work.id);
      await ctx.refresh();
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(''); onBusy(false); }
  }

  return <>
    <button ref={trigger} type="button" className="model-trigger" aria-label={settings ? '选择主模型' : '选择写作模型'} aria-expanded={open}
      aria-controls={id} aria-haspopup="dialog" disabled={running || !!busy} onClick={() => toggle()}
      title={['主模型', providerLabel, title, showEfforts ? (effective ? effortLabel(effective) : '默认档位') : ''].filter(Boolean).join(' · ')}>
      {(settings || usesCodex || cloud && model.key === 'analysis') && <span className="model-provider-tag">{providerLabel}</span>}
      <span>{title || '选择模型'}</span>{showEfforts && !explicitEffort && <span className="model-trigger-effort">
        {effortText}
      </span>}<Icon name="chevron" size={13}/>
    </button>
    {explicitEffort && <button ref={effortTrigger} type="button" className="model-trigger model-effort-trigger"
      aria-label="思考档位" aria-controls={id} aria-haspopup="dialog" aria-expanded={open && !browseModels}
      disabled={running || !!busy} onClick={() => toggle(true)}>
      <span>思考档位</span><span className="model-trigger-effort">{effortText}</span>
    </button>}
    <div id={id} ref={popover} popover="auto" role="dialog" aria-label={browseModels ? '选择写作模型' : '模型与思考档位'}
      className="writing-model-picker" onToggle={event => setOpen(event.currentTarget.matches(':popover-open'))}>
      {browseModels ? <>
      <div className="model-picker-heading"><button ref={back} type="button" className="text-button"
        aria-label="返回模型与思考档位" onClick={() => showModelList(false)}><Icon name="chevron" size={16}/></button>
        <h3>选择模型</h3></div>
      {showConnection && <section aria-labelledby={`${id}-connection`}>
        <div className="model-section-title"><h3 id={`${id}-connection`}>{connectionName}</h3>
          {connected && !cloud && <button className="text-button" disabled={loading || !!busy} onClick={() => void fetchModels()}>{loading ? '读取中…' : '刷新列表'}</button>}
        </div>
        {connected ? <>
          {modelNames.length > 7 && <input aria-label="搜索模型" placeholder="搜索模型" value={search} onChange={e => setSearch(e.target.value)}/>}
          {matches.length ? <div className="model-options">{matches.map(name => <button key={name} type="button"
            disabled={!!busy || running} aria-pressed={model.key === 'analysis' && model.model === name}
            onClick={() => void select('analysis', '正在切换模型', { model: name, baseUrl: ai.baseUrl, ...(!cloud ? { modelList: modelNames } : {}) })}>
            <span>{modelTitle(name)}</span>{model.key === 'analysis' && model.model === name && <Icon name="check" size={15}/>}
          </button>)}</div> : <p className="model-note">{loading ? '正在读取可用模型…' : modelNames.length ? '没有匹配的模型。' : '刷新列表以读取可用模型。'}</p>}
        </> : <div className="model-row">
          <span className="model-note">{ai.enabled && cloud && hasKey === undefined ? '正在核对连接…' : '尚未配置连接'}</span>
          <button className="text-button" onClick={() => { popover.current?.hidePopover(); ctx.navigate({ page: 'settings', tab:'models', modelSettingsView: ai.baseUrl ? (cloud ? activeKey : 'local') : 'add' }); }}>配置连接</button>
        </div>}
      </section>}
      {(['go','openai'] as const).map(otherKey => {
        if (!(otherKey === 'go' ? showGo : showOpenAI)) return null;
        const otherProfile = work.settings.modelProviderProfiles[otherKey];
        const otherHasKey = otherKeys[otherKey];
        return <section key={otherKey} aria-labelledby={`${id}-other-${otherKey}`}>
        <div className="model-section-title"><h3 id={`${id}-other-${otherKey}`}>{otherKey === 'openai' ? 'OpenAI API' : 'OpenCode Go'}</h3></div>
        {otherHasKey ? <div className="model-options">
          {(otherKey === 'go' ? work.settings.goModelIds ?? goModels.defaults
            : [...new Set<string>([otherProfile.model, ...(otherProfile.modelList || [])].filter(Boolean))]).map((name: string) => {
            const label = otherKey === 'go' ? work.settings.goModelNames?.[name] || goTitles[name] || name
              : otherProfile.modelNames?.[name] || name;
            if (!`${name} ${label}`.toLowerCase().includes(search.trim().toLowerCase())) return null;
            return <button key={name} type="button" disabled={!!busy || running}
              onClick={() => void select('analysis', '正在切换模型', { model: name, baseUrl: otherProfile.baseUrl })}>{label}</button>;
          })}
        </div> : <p className="model-note">{otherHasKey === undefined ? '正在核对连接…' : '请在模型设置中为本书授权并检查密钥'}</p>}
      </section>;
      })}
      {!disabledProviders.includes('codex') && <section aria-labelledby={`${id}-codex`}>
        <div className="model-section-title"><h3 id={`${id}-codex`}>OpenAI Codex</h3></div>
        <div className="model-options">{codex?.models?.map(row => <button key={row.key} type="button" aria-pressed={model.key === row.key}
          disabled={!!busy || running} onClick={() => void select(row.key, '正在切换 Codex 模型')}>
          <span>{row.title}</span>{model.key === row.key && <Icon name="check" size={15}/>}
        </button>)}</div>
        <p className="model-note">{codex?.ready ? '使用本机 Codex 登录账号，模型与用量以账号实际可用范围为准'
          : codex?.message || '正在核对本机 Codex 登录…'}</p>
      </section>}
      {!disabledProviders.includes('local') && <section aria-labelledby={`${id}-local`}>
        <div className="model-section-title"><h3 id={`${id}-local`}>本机模型</h3></div>
        {localPresets.length ? localPresets.map(preset => {
          const ready = status.ready.includes(preset.id), active = status.active === preset.id;
          const current = model.key === preset.id;
          const label = !preset.available && !ready ? '启动项不可用' : ready ? active ? '已运行' : '外部运行' : active ? '正在启动' : '已停止';
          return <div className="model-row" key={preset.id}>
            <button className="model-local-choice" aria-pressed={current} disabled={!!busy || running || !ready}
              onClick={() => void select(preset.id, '正在切换模型')}>
              <strong>{preset.title}</strong><small>{label}{current ? ' · 当前选择' : ''}</small>
            </button>
            {active ? <button disabled={!!busy || running} onClick={() => void stop(preset.id)} aria-label={`停止 ${preset.title}`}>停止</button>
              : !ready && preset.available && <button disabled={!!busy || running} onClick={() => void select(preset.id, `正在启动 ${preset.title}`, { start: true })}
                aria-label={`启动 ${preset.title}`}>{status.active ? '切换并启动' : '启动并使用'}</button>}
          </div>;
        }) : <p className="model-note">未找到本地模型启动器。</p>}
      </section>}
      </> : <>
        <button ref={modelChoice} type="button" className="model-picker-current" aria-label="切换模型"
          disabled={running || !!busy} onClick={() => showModelList(true)}>
          <span><small>主模型 · {providerLabel}</small><strong>{title || '选择模型'}</strong></span><Icon name="chevron" size={16}/>
        </button>
        {showEfforts && <WritingEffort key={effortIdentity} stops={efforts} selected={effort}
          defaultEffort={effortInfo?.defaultEffort} disabled={running} busy={!!busy} onSelect={selectEffort}/>}
      </>}
      {busy && <p role="status" className="model-note">{busy}…</p>}
      {error && <p role="alert" className="notice danger">{error}</p>}
    </div>
  </>;
}
