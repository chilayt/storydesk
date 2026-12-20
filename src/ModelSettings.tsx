import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { AppContext, CodexModelCatalog } from './domain';
import { Icon, Modal } from './components';
import { ProviderDiagnostic } from './ProviderDiagnostic';
import { effortLabel } from './WritingEffort';
import { WritingModels } from './WritingModels';
import openCodeGo from '../core/opencode-go-models.json';


const GO_BASE = 'https://opencode.ai/inference/go/openai/v1';
const OPENAI_BASE = 'https://api.openai.com/v1';
type Backend = 'go' | 'local' | 'openai' | 'custom';
type Catalog = { models: string[]; efforts: Record<string, string[]>; images?: Record<string, boolean> };
const providers = { custom: '自定义 HTTPS API', go: 'OpenCode Go', local: '本机模型', openai: 'OpenAI API' };
const goLabels: Partial<Record<string, string>> = openCodeGo.labels;
const modelName = (id: string, aliases: Record<string, string>, provider: Backend) =>
  (Object.hasOwn(aliases, id) && aliases[id]?.trim()) || (provider === 'go' && Object.hasOwn(goLabels, id) && goLabels[id]) ||
  id;
const localModelIds = (ai: { model?: string; modelList?: string[] }) =>
  [...new Set([ai.model, ...(ai.modelList || [])].filter((id): id is string => !!id))];
const goModelIdsWithCurrent = (ids: string[], current: string) =>
  current && !/\s/u.test(current) && current.length <= 200 && !ids.includes(current) ? [...ids, current] : ids;

type Provider = Backend | 'codex';
const providerNames = { ...providers, codex: 'Codex App Server', local: '本机模型' };
const providerIds = ['go', 'openai', 'custom', 'codex', 'local'] as const;

export function ModelSettings({ ctx, view }: { ctx: AppContext; view?: string }) {
  const settings = ctx.work.settings;
  const active: Backend | null = !settings.ai.baseUrl ? null : settings.ai.baseUrl === OPENAI_BASE ? 'openai'
    : settings.ai.baseUrl.startsWith('http:') ? 'local' : settings.ai.baseUrl.startsWith('https://opencode.ai/') ? 'go' : 'custom';
  const presets = ctx.work.localPresets.filter(model => model.available);
  const disabled: Provider[] = settings.disabledModelProviders || [];
  const profileFor = (id: Backend) => active === id ? settings.ai : settings.modelProviderProfiles?.[id];
  const visible = providerIds.filter(id => !disabled.includes(id) &&
    (id === 'codex' || !!profileFor(id) || id === 'local' && (presets.length > 0 || settings.showLocalModelProvider)));
  const [newProvider, setNewProvider] = useState<Provider | ''>('');
  const [removing, setRemoving] = useState<Provider>();
  const [busy, setBusy] = useState(false);
  const navigate = (modelSettingsView?: string) => ctx.navigate({ page: 'settings', tab: 'models', modelSettingsView });
  const close = () => { setNewProvider(''); navigate(); };
  const adding = view === 'add';
  const editor = adding ? newProvider : visible.find(id => id === view);

  async function changeProvider(id: Provider, action: 'remove' | 'restore') {
    setBusy(true);
    try {
      const result = await ctx.act(() => ctx.call('updateSettings', { modelProvider: { id, action } }),
        action === 'remove' ? '已从本作品移除服务商' : '服务商已添加');
      if (result) {
        setRemoving(undefined);
        if (ctx.isNavigationCurrent()) close();
      }
    } finally { setBusy(false); }
  }

  if (view) return <div className="model-settings provider-detail">
    {adding && <section className="settings-section">
      <h2>添加模型</h2>
      <label className="provider-selector">提供商
        <select aria-label="提供商" value={newProvider} onChange={event => setNewProvider(event.target.value as Provider | '')}>
          <option value="">选择提供商</option>
          {providerIds.map(id => <option key={id} value={id}>{providerNames[id]}</option>)}
        </select>
      </label>
    </section>}
    {editor === 'codex' && <CodexProvider key={editor} ctx={ctx} adding={adding && !visible.includes(editor)} onAdd={() => changeProvider('codex', 'restore')} busy={busy}/>}
    {(editor === 'go' || editor === 'local' || editor === 'openai' || editor === 'custom') && <ModelConnectionEditor key={editor} ctx={ctx} provider={editor}
      profile={profileFor(editor)} active={active} presets={editor === 'local' ? presets : []} onClose={close}/>}
  </div>;

  return <div className="model-settings">
    <WritingTeam key={ctx.work.id} ctx={ctx}/>
    <h2>模型服务商</h2>
    <ul className="provider-list" aria-label="模型服务商">
      {visible.map(id => <li key={id}>
        <div className="provider-row-name"><span className="provider-row-icon">
          <Icon name={id === 'local' ? 'panel' : id === 'codex' ? 'link' : 'key'} size={19}/>
        </span><strong>{providerNames[id]}</strong></div>
        <div className="provider-row-actions">
          <button type="button" className="icon-button" aria-label={'编辑 ' + providerNames[id]} title={'编辑 ' + providerNames[id]} onClick={() => navigate(id)}><Icon name="edit" size={17}/></button>
          <button type="button" className="icon-button provider-remove" aria-label={'删除 ' + providerNames[id]} title={'删除 ' + providerNames[id]} onClick={() => setRemoving(id)}><Icon name="trash" size={17}/></button>
        </div>
      </li>)}
    </ul>
    <button className="model-add-entry" onClick={() => { setNewProvider(''); navigate('add'); }}><Icon name="plus" size={17}/>添加模型</button>
    {removing && <Modal title={'删除 ' + providerNames[removing]} onClose={() => { if (!busy) setRemoving(undefined); }}
      footer={<div className="modal-footer">
        <button disabled={busy} onClick={() => setRemoving(undefined)}>取消</button>
        <button className="primary" disabled={busy} onClick={() => void changeProvider(removing, 'remove')}>删除</button>
      </div>}>
      <p>从当前作品移除此服务商。其他作品、共享账号和本机模型文件会保留。之后可重新添加。</p>
    </Modal>}
  </div>;
}

type WriterOption={key:string;model:string;title:string;provider:'go'|'openai'};
function WritingTeam({ctx}:{ctx:AppContext}){
  const {work,call}=ctx;
  const [hostBusy,setHostBusy]=useState(false);
  const current=work.settings.writerChoice;
  const key:string=current?.key||'';
  const [choices,setChoices]=useState<WriterOption[]>();
  const [levels,setLevels]=useState<string[]>();
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [retry,setRetry]=useState(0);
  const signature=JSON.stringify([work.settings.ai,work.settings.modelProviderProfiles,work.settings.disabledModelProviders,work.settings.goModelIds,work.settings.goModelNames]);
  useEffect(()=>{
    let live=true;
    setLevels(undefined);setError('');
    void (async()=>{
      const list:WriterOption[]=(await call('writingEffortStatus',{writerOptions:true})).choices;
      if(!live)return;
      setChoices(list);
      const selected=list.find(r=>r.key===key);
      if(!selected)return;
      const {configured,authorized}=await call('keyStatus',{provider:selected.provider});
      if(!live)return;
      if(!configured||!authorized){setError('请在下方编辑服务商并为本书授权。');return;}
      const data=await call('writingEffortStatus',{writerOptions:true,writerKey:key});
      if(live)setLevels(data.efforts||[]);
    })().catch(()=>{if(live)setError('未能读取模型或档位，请检查连接。')});
    return ()=>{live=false};
  },[key,signature,retry,call]);
  async function save(id:string,effort:string|null=null){
    setBusy(true);
    try{await ctx.act(()=>call('updateSettings',{writerChoice:id?{key:id,effort}:null}),'本书创作分工已保存')}
    finally{setBusy(false)}
  }
  const unavailable=key&&choices&&!choices.some(c=>c.key===key);
  const selected=choices?.find(c=>c.key===key);
  const missingEffort=!!current?.effort&&!!levels&&!levels.includes(current.effort);
  return <section className="writing-team" aria-label="创作分工">
    <h2>创作分工</h2>
    <div className="team-line"><div><strong>主模型</strong><small>负责对话、构思和审稿，与对话框同步</small></div>
      <div className="team-controls"><WritingModels ctx={ctx} settings running={busy} onBusy={setHostBusy}/></div></div>
    <div className="team-line"><div><strong>子模型</strong><small>{key?'负责本书执笔与自检，交主模型复审':'默认由主模型执笔，不额外委托'}</small></div>
      <div className="team-controls">
        {selected&&<span className="model-provider-tag">{providers[selected.provider]}</span>}
        <select aria-label="执笔模型" disabled={busy||hostBusy||!choices} value={key} onChange={e=>void save(e.target.value)}>
          <option value="">由主模型执笔</option>
          {unavailable&&<option disabled value={key}>不可用 · {key}</option>}
          {(['go','openai'] as const).map(p=>choices?.some(c=>c.provider===p)&&<optgroup key={p} label={providers[p]}>
            {choices.filter(c=>c.provider===p).map(c=><option key={c.key} value={c.key}>{c.title}</option>)}
          </optgroup>)}
        </select>
        {selected&&levels&&(levels.length>0||missingEffort)&&<select aria-label="执笔思考档位" disabled={busy||hostBusy} value={current?.effort||''} onChange={e=>void save(key,e.target.value||null)}>
          <option value="">模型默认</option>
          {missingEffort&&<option disabled value={current.effort}>不可用 · {effortLabel(current.effort)}</option>}
          {levels.map(level=><option value={level} key={level}>{effortLabel(level)}</option>)}
        </select>}
      </div></div>
    {error?<small role="alert">{error} <button onClick={()=>setRetry(v=>v+1)}>重试</button></small>:
      unavailable?<small role="alert">请重新选择执笔模型，章间不会自动换用其他服务。</small>:
      missingEffort?<small role="alert">原执笔档位已不可用，请重新选择或恢复模型默认。</small>:
      choices?.length===0?<small>在下方启用云端 API 后，就能选择独立执笔助手。</small>:null}
  </section>
}

function CodexProvider({ ctx, adding, onAdd, busy }: { ctx: AppContext; adding: boolean; onAdd: () => void; busy: boolean }) {
  const [status, setStatus] = useState<CodexModelCatalog>();
  const [refreshCount, setRefreshCount] = useState(0);
  const [choice, setChoice] = useState('');
  const [saving, setSaving] = useState(false);
  const { call, work } = ctx;
  const currentKey = work.writingModel.key;
  const selected = status?.models?.find(model => model.key === (choice || currentKey));
  const isCurrent = !!selected && selected.key === currentKey;
  const currentEffort = work.writingModel.reasoningEffort;

  useEffect(() => {
    if (adding) return;
    let current = true;
    void call('codexModelCatalog').then(result => { if (current) setStatus(result); },
      error => { if (current) setStatus({ ready: false, message: (error as Error).message }); });
    return () => { current = false; };
  }, [call, adding, refreshCount]);

  async function useModel() {
    if (!selected || selected.key === currentKey) return;
    setSaving(true);
    try {
      await ctx.act(() => call('selectWritingModel', { key: selected.key }), '已切换到 ' + selected.title);
    } finally {
      setSaving(false);
    }
  }

  async function setEffort(value: string) {
    if (!selected || !isCurrent) return;
    setSaving(true);
    try {
      await ctx.act(() => call('selectWritingEffort', { key: selected.key, model: selected.id,
        baseUrl: work.writingModel.baseUrl, effort: value || null }), '已保存思考档位');
    } finally {
      setSaving(false);
    }
  }

  return <section className="settings-section provider-editor">
    <h2>Codex App Server</h2>
    <p>使用本机 Codex 登录</p>
    {adding ? <button className="primary" disabled={busy} onClick={onAdd}>添加服务商</button> : <>
      <div className="model-editor-heading">
        <h3>本机 Codex 模型</h3>
        <button disabled={!status || saving} onClick={() => { setStatus(undefined); setRefreshCount(count => count + 1); }}>刷新模型</button>
      </div>
      {status?.ready ? <div className="model-connection-form">
        <label className="provider-selector">写作模型
          <select aria-label="写作模型" value={selected?.key || ''} disabled={saving} onChange={event => setChoice(event.target.value)}>
            <option value="" disabled>选择模型</option>
            {status.models?.map(model => <option key={model.key} value={model.key}>{model.title}</option>)}
          </select>
        </label>
        {selected && isCurrent && selected.efforts.length > 0 && <label className="provider-selector">思考档位
          <select aria-label="思考档位" disabled={saving}
            value={selected.efforts.includes(currentEffort || '') ? currentEffort : ''}
            onChange={event => void setEffort(event.target.value)}>
            <option value="">跟随模型默认{selected.defaultEffort ? ' · ' + effortLabel(selected.defaultEffort) : ''}</option>
            {selected.efforts.map(effort => <option key={effort} value={effort}>{effortLabel(effort)}</option>)}
          </select>
        </label>}
        <div className="actions">
          <button className="primary" disabled={saving || !selected || selected.key === currentKey} onClick={() => void useModel()}>
            {saving ? '正在切换…' : selected?.key === currentKey ? '当前使用' : '使用此模型'}
          </button>
        </div>
      </div> : <p role="status">{status?.message || '正在读取本机 Codex 模型…'}</p>}
    </>}
  </section>;
}

function ModelConnectionEditor({ ctx, provider, profile, active, presets, onClose }: {
  ctx: AppContext; provider: Backend; profile?: any; active: Backend | null;
  presets: { id: string; title: string }[]; onClose: () => void;
}) {
  const settings = ctx.work.settings;
  const isGo = provider === 'go';
  const isOpenAI = provider === 'openai';
  const custom = provider === 'custom';
  const usesKey = isGo || isOpenAI || custom;
  const defaultBase = isGo ? GO_BASE : isOpenAI ? OPENAI_BASE : '';
  const [ai, setAi] = useState(() => profile ? { ...profile } : {
    ...settings.ai, baseUrl: defaultBase, enabled: true, model: '', modelList: [], modelNames: {},
  });
  const storedGo: string[] = settings.goModelIds ?? openCodeGo.defaults;
  const startingGo = goModelIdsWithCurrent(storedGo, provider === 'go' ? profile?.model : '');
  const [goIds, setGoIds] = useState(startingGo);
  const [goAliases, setGoAliases] = useState<Record<string, string>>(settings.goModelNames || {});
  const [localAliases, setLocalAliases] = useState<Record<string, string>>(profile?.modelNames || {});
  const [key, setKey] = useState('');
  const [hasKey, setHasKey] = useState<boolean>();
  const [savedDirectory,setSavedDirectory]=useState<{model:string;modelList:string[];modelNames?:Record<string,string>}>();
  function importDirectory(){
    if(!savedDirectory)return;
    const models=[...new Set([savedDirectory.model,...savedDirectory.modelList].filter(Boolean))];
    if(!models.length)return;
    if(isGo){
      setGoIds(models);
      setGoAliases(savedDirectory.modelNames||{});
      setAi({...ai,model:models[0]});
    }else{
      setLocalAliases(savedDirectory.modelNames||{});
      setAi({...ai,model:models[0],modelList:models});
    }
    setSavedDirectory(undefined);
  }
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [modelTest, setModelTest] = useState(ctx.work.modelTest || null);
  const [catalog, setCatalog] = useState<(Catalog & { address: string })>();
  const [selection, setSelection] = useState<Set<string>>();
  const [query, setQuery] = useState('');
  const [entry, setEntry] = useState('');
  const [entryName, setEntryName] = useState('');
  const [activate, setActivate] = useState(custom || !active || active === provider);
  const stillEditing = useRef(false);
  useLayoutEffect(() => {
    stillEditing.current = true;
    return () => { stillEditing.current = false; };
  }, []);
  const idField = useId();
  const address = ai.baseUrl || defaultBase;
  const aliases = isGo ? goAliases : localAliases;
  const ids = isGo ? goIds : localModelIds(ai);
  const canAdd = !!entry.trim() && !/\s/u.test(entry.trim()) && !ids.includes(entry.trim()) && ids.length < 300;
  const activeCatalog = catalog?.address === address ? catalog : undefined;
  const call = ctx.call;

  useEffect(() => {
    let active = true;
    if (usesKey) void call('keyStatus', { provider, ...(custom ? {baseUrl:address} : {}) }).then(result => { if(active){setHasKey(result.configured);if(!custom&&!profile&&result.configured&&result.catalogue?.modelList?.length)setSavedDirectory(result.catalogue)} }).catch(() => {});
    return () => { active = false; };
  }, [call, provider, usesKey, address, custom]);

  function changeModels(next: string[]) {
    if (isGo) setGoIds(next);
    else setAi((previous: typeof ai) => ({ ...previous,
      model: next.includes(previous.model) ? previous.model : next[0] || '', modelList: next }));
  }

  function changeAlias(id: string, name: string) {
    (isGo ? setGoAliases : setLocalAliases)(previous => ({ ...previous, [id]: name }));
  }

  function stageManual() {
    if (!canAdd || busy) return;
    const id = entry.trim();
    changeModels([...ids, id]);
    changeAlias(id, entryName);
    setEntry('');
    setEntryName('');
  }

  async function readCatalog() {
    setBusy('catalog');
    setError('');
    try {
      const next = await ctx.call('listModels', { baseUrl: address.trim(), ...(usesKey && !custom ? { key: key.trim() } : {}) });
      setCatalog({ ...next, address });
      setQuery('');
      setSelection(new Set(ids));
    } catch (reason) { setError((reason as Error).message); }
    finally { setBusy(''); }
  }

  async function save(test = false) {
    setBusy(test ? 'test' : 'save');
    setError('');
    try {
      if (!usesKey && (address.trim() || !presets.length) && !address.trim().startsWith('http://')) throw new Error('请输入本机兼容服务的 HTTP 地址。');
      if (custom && !/^https:\/\//iu.test(address.trim())) throw new Error('自定义模型需要 HTTPS 服务地址。');
      if (custom && (!hasKey && !key.trim())) throw new Error('请填写当前地址的 API 密钥。');
      if (isGo && !address.trim().startsWith('https://opencode.ai/')) throw new Error('请输入 OpenCode Go 的 HTTPS 服务地址。');
      if (isOpenAI && !hasKey && !key.trim()) throw new Error('请填写 OpenAI API Key。');
      if (entry.trim() && !canAdd) throw new Error('请输入一个有效且未添加的模型 ID。');
      const manuallyAdded = entry.trim();
      const savedIds = manuallyAdded ? [...ids, manuallyAdded] : ids;
      if (custom && !savedIds.length) throw new Error('请填写模型 ID。');
      if (isOpenAI && !savedIds.length) throw new Error('请选择至少一个 OpenAI 模型。');
      const savedAliases = manuallyAdded ? { ...aliases, [manuallyAdded]: entryName } : aliases;
      const changeIds = isGo && (savedIds.length !== storedGo.length || savedIds.some((id, i) => id !== storedGo[i]));
      const nextAi = isGo ? ai : { ...ai, modelList: savedIds, modelNames: savedAliases,
        model: savedIds.includes(ai.model) ? ai.model : savedIds[0] || '' };
      const result = await ctx.act(async () => {
        if (usesKey && !custom && key.trim()) {
          await ctx.call('setKey', { provider, key: key.trim() });
          setKey('');
          setHasKey(true);
        }
        const saved = await ctx.call('updateSettings', {
          ...(custom ? {writingModel:'analysis'} : {}),
          modelProvider: { id: provider, action: 'save', activate },
          ...(address.trim() ? { ai: { ...nextAi, baseUrl: address.trim() } } : {}),
          ...(changeIds ? { goModelIds: savedIds } : {}),
          ...(isGo ? { goModelNames: savedAliases } : {}),
        });
        if (custom && key.trim()) {
          const status = await ctx.call('setKey', {provider, baseUrl:address.trim(), key:key.trim()});
          if (!status.configured) throw new Error('服务地址已保存，但密钥未能保存。');
          setKey(''); setHasKey(true);
        }
        return saved;
      }, '作品设置已保存');
      if (!result || !stillEditing.current || !ctx.isNavigationCurrent()) return;
      if (!test) { onClose(); return; }
      setEntry('');
      setEntryName('');
      setAi(result.settings.ai);
      try { setModelTest(await ctx.call('testModel', { connection: true })); }
      catch { setModelTest((await ctx.call('summary')).modelTest); }
    } catch (reason) { setError((reason as Error).message); }
    finally { setBusy(''); }
  }

  const matches = activeCatalog?.models.filter(id => (id + ' ' + modelName(id, aliases, provider)).toLowerCase().includes(query.trim().toLowerCase())) || [];

  return <section className="settings-section provider-editor">
    <h2>{providerNames[provider]}</h2>
    <div className="model-connection-form" aria-busy={!!busy}>
      <div className="model-connection-fields">
        <label>服务地址<input value={address} placeholder={custom ? 'https://api.example.com/v1' : defaultBase || 'http://127.0.0.1:8090/v1'} disabled={!!busy}
          readOnly={isOpenAI||isGo} onChange={event => {setKey('');setHasKey(false);setCatalog(undefined);setAi({ ...ai, baseUrl: event.target.value, model:'', modelList:[], modelNames:{} });}}/></label>
        {usesKey && <label>{custom ? 'API 密钥' : isGo ? 'Go API 密钥' : 'OpenAI API Key'}<input type="password" autoComplete="off"
          placeholder={hasKey ? '已有密钥，输入可更新' : isGo ? '输入 Go 订阅工作区密钥' : '输入 API Key'}
          value={key} disabled={!!busy} onChange={event => { setKey(event.target.value); setCatalog(undefined); setSavedDirectory(undefined); }}/></label>}
      </div>
      {custom&&<p className="muted">仅支持兼容 Chat Completions 的 HTTPS 服务。保存后切换为当前作品的连接，密钥按作品与地址加密保存。首次请先填模型 ID 和密钥保存，再编辑这项连接获取目录。切换地址后需重新授权。</p>}
      {!!presets.length && <div className="preset-model-list"><h3>本机预设</h3><ul>{presets.map(preset => <li key={preset.id}>{preset.title}</li>)}</ul></div>}
      {savedDirectory&&<p className="muted">本机已配置此服务商，保存后才会用于本书。 <button disabled={!!busy} onClick={importDirectory}>使用本机已有模型列表</button></p>}
      <div className="model-editor-heading">
        <h3>模型列表</h3>
        <button disabled={!!busy || !address.trim() || custom && (!hasKey || !!key.trim()) || isOpenAI && !hasKey && !key.trim()} onClick={() => void readCatalog()}>
          {busy === 'catalog' ? '正在读取…' : '获取可用模型'}
        </button>
      </div>
      {!!ids.length && <ul className="configured-models" aria-label="已配置模型">
        {ids.map(id => <li key={id}>
          <div className="model-info"><strong>{id}</strong>
            {!!activeCatalog?.efforts?.[id]?.length && <small>思考档位 {activeCatalog.efforts[id].map(effortLabel).join(' / ')}</small>}
            {activeCatalog?.images && Object.hasOwn(activeCatalog.images, id) &&
              <small>{activeCatalog.images[id] ? '支持图片输入' : '文本输入'}</small>}
          </div>
          <input aria-label={id + ' 的显示名称'} maxLength={80} placeholder={modelName(id, {}, provider)}
            value={Object.hasOwn(aliases, id) ? aliases[id] : ''} disabled={!!busy} onChange={event => changeAlias(id, event.target.value)}/>
          <button className="icon-button" aria-label={'移除 ' + modelName(id, aliases, provider)} title="移除模型"
            disabled={!!busy || isGo && ids.length === 1} onClick={() => changeModels(ids.filter(value => value !== id))}><Icon name="trash" size={16}/></button>
        </li>)}
      </ul>}
      <div className="model-editor-manual">
        <label htmlFor={idField}>模型 ID<input id={idField} value={entry} maxLength={200} placeholder="输入模型 ID" disabled={!!busy}
          onChange={event => setEntry(event.target.value)} onKeyDown={event => {
            if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); stageManual(); }
          }}/></label>
        <label>显示名称<input value={entryName} maxLength={80} placeholder="可留空" disabled={!!busy} onChange={event => setEntryName(event.target.value)}/></label>
        <button disabled={!canAdd || !!busy} onClick={stageManual}><Icon name="plus" size={16}/>加入列表</button>
      </div>
      <div className="model-connection-fields">
        <label className="check-label"><input type="checkbox" checked={!!ai.enabled} disabled={!!busy}
          onChange={event => setAi({ ...ai, enabled: event.target.checked })}/>启用后台模型连接</label>
        {!custom && active && active !== provider && <label className="check-label"><input type="checkbox" checked={activate}
          onChange={event => setActivate(event.target.checked)}/>设为当前后台连接</label>}
        <div className="actions">
          <button disabled={!!busy || !activate || !ai.enabled || !address.trim() || usesKey && !hasKey && !key.trim()} onClick={() => void save(true)}>
            {busy === 'test' ? '正在测试…' : '保存并测试连接'}
          </button>
          {usesKey && hasKey && <button disabled={!!busy} onClick={() => ctx.act(async () => {
            const result = await ctx.call('setKey', { provider, ...(custom ? {baseUrl:address} : {}), key: '' });
            setHasKey(result.configured); return true;
          }, '已清除本机保存的 ' + providerNames[provider] + ' 密钥')}>{custom?'清除密钥':'清除共享密钥'}</button>}
        </div>
        {modelTest && <ProviderDiagnostic test={modelTest} model={ai.model || modelTest?.model || ''} baseUrl={address}/>}
        <details>
          <summary>归档与核对用量</summary>
          <div className="form-grid">
            <label>每任务 Token 上限<input type="number" min="1000" value={ai.maxTokensPerJob} onChange={event => setAi({ ...ai, maxTokensPerJob: Number(event.target.value) })}/></label>
            <label>每日 Token 上限<input type="number" min="1000" value={ai.dailyTokenLimit} onChange={event => setAi({ ...ai, dailyTokenLimit: Number(event.target.value) })}/></label>
            <label>单次输出上限<input type="number" min="256" max="131072" value={ai.maxOutputTokens} onChange={event => setAi({ ...ai, maxOutputTokens: Number(event.target.value) })}/></label>
          </div>
        </details>
      </div>
      {error && <p className="notice danger" role="alert">{error}</p>}
      <div className="provider-editor-footer">
        <button disabled={!!busy} onClick={onClose}>取消</button>
        <button className="primary" disabled={!!busy} onClick={() => void save()}>{busy === 'save' ? '正在保存…' : '保存设置'}</button>
      </div>
    </div>
    {selection && activeCatalog && <Modal title="选择模型" onClose={() => setSelection(undefined)} footer={<div className="modal-footer">
      <button onClick={() => setSelection(undefined)}>取消</button>
      <button className="primary" disabled={isGo && selection.size === 0 || selection.size > 300} onClick={() => {
        changeModels([...selection]); setSelection(undefined);
      }}>更新列表</button>
    </div>}>
      <div className="model-catalog">
        <label>搜索模型<input value={query} onChange={event => setQuery(event.target.value)}/></label>
        <div className="model-catalog-items">
          {matches.map(id => {
            const title = modelName(id, aliases, provider);
            return <label className="check-label" key={id}>
              <input type="checkbox" checked={selection.has(id)} onChange={event => {
                const next = new Set(selection);
                if (event.target.checked) next.add(id);
                else next.delete(id);
                setSelection(next);
              }}/><span>{title}{title !== id && <small>{id}</small>}</span>
            </label>;
          })}
          {!matches.length && <p>没有找到匹配的模型。</p>}
        </div>
        <small>已选 {selection.size} 项</small>
      </div>
    </Modal>}
  </section>;
}
