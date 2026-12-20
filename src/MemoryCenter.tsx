import React, { useEffect, useRef, useState } from 'react';
import type { AppContext } from './domain';
import { dateText } from './domain';
import { Badge, Icon } from './components';
import { MemoryEditor, memoryKinds, memoryStates, memoryScope } from './MemoryEditor';
import { MemoryTrace } from './MemoryTrace';
import { ManagedReview } from './ManagedReview';

export default function MemoryCenter({ ctx, initialQuery = '' }: { ctx: AppContext; initialQuery?: string }) {
  const [focusedCandidate, focusedSource = ''] = initialQuery.startsWith('candidate:')
    ? initialQuery.slice('candidate:'.length).split(':', 2) : ['', ''];
  const memoryQuery = focusedCandidate ? '' : initialQuery;
  const [engine,setEngine]=useState<{status:string;version?:string}|null>(null);
  useEffect(()=>{
    let live=true;
    setEngine(null);
    ctx.call('memlayerStatus').then(status=>{if(live)setEngine(status)}).catch(()=>{if(live)setEngine({status:'unavailable'})});
    return ()=>{live=false};
  },[ctx.call,ctx.work.id]);
  const workMemorySection = useRef<HTMLElement>(null);
  const [filter, setFilter] = useState(memoryQuery ? 'all' : 'active'), [query, setQuery] = useState(memoryQuery);
  const [shared, setShared] = useState<any>(null), [sharedScope, setSharedScope] = useState('work');
  const [sharedBusy, setSharedBusy] = useState(false), [sharedError, setSharedError] = useState('');
  const [sharedEdit, setSharedEdit] = useState<{ id: string; text: string } | null>(null);
  const [savedEdit, setSavedEdit] = useState<{ id: string; text: string } | null>(null);
  const [replacement, setReplacement] = useState<{
    id: string; query: string; options: { id: string; text: string }[]; target: string; total: number;
  } | null>(null);
  const [rejection, setRejection] = useState<{ id: string; reason: string } | null>(null);
  const [sharedSearch, setSharedSearch] = useState('');
  const [sharedFilter, setSharedFilter] = useState('');
  const [editing, setEditing] = useState<any>(null), [reviewPath, setReviewPath] = useState(''), [preview, setPreview] = useState<any>(null);
  const [obCardId,setObCardId]=useState('');
  const [docId, setDocId] = useState(ctx.work.documents.find(d => d.kind === 'chapter')?.id || ''), [task, setTask] = useState('revision');
  const memories = ctx.work.memories || [], runs = ctx.work.memoryRuns || [];
  const visible = memories.filter(m => (filter === 'all' || filter === 'active' && ['candidate', 'confirmed'].includes(m.status) || m.status === filter) && `${m.title} ${m.content} ${m.source?.reference}`.includes(query));
  const onceUsed = (id: string) => !!memories.find(m=>m.id===id)?.consumedBy;
  const findCandidate = (rows: { id: string; source: string }[]) =>
    rows.find(item => item.id === focusedCandidate) || (focusedSource ? rows.find(item => item.source === focusedSource) : undefined);
  const selectedCandidate = sharedScope === 'work' && shared ? findCandidate(shared.candidates) : undefined;
  const showingFocusedMemory = !!focusedSource && sharedScope === 'work' && sharedFilter === focusedSource;
  async function loadShared(scope = sharedScope, offset = shared?.offset ?? 0, search = sharedFilter, followSource = false) {
    setSharedBusy(true); setSharedError('');
    try {
      let page = await ctx.call('memlayerMemory', { scope, offset, search });
      if (followSource && scope === 'work' && focusedSource && !findCandidate(page.candidates)) {
        page = await ctx.call('memlayerMemory', { scope, offset: 0, search: focusedSource, authorNotesOnly: true });
        setSharedSearch(focusedSource);
        setSharedFilter(focusedSource);
      }
      if (offset > 0 && offset >= page.total) {
        const lastOffset = Math.floor(Math.max(0, page.total - 1) / page.limit) * page.limit;
        page = await ctx.call('memlayerMemory', { scope, offset: lastOffset, search });
      }
      setShared(page);
    } catch (error: any) {
      setSharedError(error?.message || '共享记忆暂不可用');
      setShared(null);
    } finally { setSharedBusy(false); }
  }
  useEffect(() => {
    void loadShared('work', 0, '', true);
  }, [ctx.work.id]);
  useEffect(() => {
    if (memoryQuery) workMemorySection.current?.scrollIntoView({ block: 'start' });
  }, [memoryQuery]);
  async function reviewShared(item: any, decision: 'approve' | 'reject' | 'approve-replacement' | 'approve-exception', supersedesFactId?: string, reason?: string) {
    setSharedBusy(true); setSharedError('');
    try {
      await ctx.call('memlayerReview', { scope: sharedScope, decision, id: item.id, hash: item.hash, supersedesFactId, reason });
      ctx.notify(decision === 'reject' ? '已拒绝，不会进入记忆' : decision === 'approve-replacement'
        ? '已替换，后续对话会使用新记忆' : decision === 'approve-exception'
          ? '已增加适用例外，其他情况继续沿用原约定' : '已确认，后续对话可以读到这条记忆');
      setSharedEdit(null); setReplacement(null); setRejection(null);
      if (focusedSource && item.id === selectedCandidate?.id) await loadShared(sharedScope, 0, '', true);
      else await loadShared(sharedScope, decision === 'reject' ? shared?.offset : 0);
    } catch (error: any) { setSharedError(error?.message || '核对失败'); }
    finally { setSharedBusy(false); }
  }
  async function findReplacement(item: any, query: string, preselect = false) {
    setSharedBusy(true); setSharedError(''); setRejection(null);
    try {
      const result = await ctx.call('memlayerMemory', { scope: sharedScope, search: query, authorNotesOnly: true });
      const target = preselect ? result.facts.find((fact: any) => fact.id === item.suggestedFactId)?.id || '' : '';
      setReplacement({ id: item.id, query: preselect ? '' : query, options: result.facts, target, total: result.total });
    } catch (error: any) { setSharedError(error?.message || '无法查找旧记忆'); }
    finally { setSharedBusy(false); }
  }
  async function resubmitShared(item: any) {
    if (!sharedEdit || sharedEdit.id !== item.id) return;
    setSharedBusy(true); setSharedError('');
    try {
      await ctx.call('memlayerReview', { scope: sharedScope, decision: 'replace', id: item.id, hash: item.hash, text: sharedEdit.text });
      ctx.notify('候选已保存，等待确认');
      setSharedEdit(null); await loadShared();
    } catch (error: any) { setSharedError(error?.message || '修改后提交失败'); }
    finally { setSharedBusy(false); }
  }
  async function retractShared(fact: any) {
    setSharedBusy(true); setSharedError('');
    try {
      await ctx.call('memlayerRetract', { scope: sharedScope, factId: fact.id, reason: '作者在记忆中心撤回' });
      ctx.notify('已撤回，后续对话不再召回');
      await loadShared();
    } catch (error: any) { setSharedError(error?.message || '撤回失败'); }
    finally { setSharedBusy(false); }
  }
  async function saveFactEdit(fact: any) {
    if (!savedEdit || savedEdit.id !== fact.id || sharedBusy) return;
    setSharedBusy(true); setSharedError('');
    try {
      await ctx.call('memlayerEdit', { scope: sharedScope, factId: fact.id, expectedHash: fact.reviewHash, text: savedEdit.text });
      ctx.notify('记忆已更新');
      setSavedEdit(null); await loadShared(sharedScope, 0, '');
      setSharedSearch(''); setSharedFilter('');
    } catch (error: any) { setSharedError(error?.message || '记忆保存失败'); }
    finally { setSharedBusy(false); }
  }

  async function changeStatus(m: any, status: string) {
    await ctx.act(() => ctx.call('setMemoryStatus', { id: m.id, expectedHash: m._hash, expectedRevision: m.revision, status }), status === 'disabled' ? '已停用，后续任务不再加载' : '状态已保存');
  }
  return <div className="memory-center">
    <div className="page-heading">
      <div><h1>记忆</h1><p>创作助手按任务读取已确认的记忆。作品内的记忆默认仅用于本书。</p>
        <small className="muted">{engine?.version?'MemLayer '+engine.version:engine?.status==='disabled'?'本作品未启用 MemLayer':engine?'MemLayer 暂未连接':'正在检测 MemLayer'}</small>
      </div>
      <button className="text-button" onClick={()=>void ctx.act(()=>ctx.call('openWebSource',{url:'https://github.com/chilayt/memlayer/blob/main/README.zh-CN.md'}))}>了解 MemLayer</button>
    </div>
    <section className="memory-section" aria-labelledby="dialog-memory-heading">
      <div className="memory-section-heading">
        <div><h2 id="dialog-memory-heading">对话记忆</h2><p className="muted">从创作对话中提取的长期偏好，由你核对后保存。</p></div>
        <button disabled={sharedBusy || !!savedEdit} onClick={() => void loadShared()}><Icon name="refresh" size={15}/>{sharedBusy ? '读取中…' : '刷新'}</button>
      </div>
      {sharedError && <p className="notice danger" role="alert">{sharedError}</p>}
      {shared?.scopes?.length > 1 && <label className="memory-scope-select">记忆范围
        <select aria-label="记忆范围" value={sharedScope} disabled={sharedBusy || !!savedEdit}
          onChange={event => {
            const scope = event.target.value;
            setSharedScope(scope); setSharedEdit(null); setReplacement(null); setRejection(null);
            setSharedSearch(''); setSharedFilter(''); void loadShared(scope, 0, '');
          }}>
          {shared.scopes.map((item: any) => <option key={item.scope} value={item.scope}>{item.label}</option>)}
        </select>
      </label>}
      {!!shared?.candidates.length && <h3>待核对候选（{shared.candidates.length}）</h3>}
      {focusedCandidate && !focusedSource && sharedScope === 'work' && shared && !selectedCandidate &&
        <p className="muted">此候选已处理或无法读取。</p>}
      {shared?.candidates.slice().sort((a: any, b: any) => Number(b.id === selectedCandidate?.id) - Number(a.id === selectedCandidate?.id)).map((item: any) => {
        const edit = sharedEdit?.id === item.id ? sharedEdit : null;
        const change = replacement?.id === item.id ? replacement : null;
        const old = change?.options.find(fact => fact.id === change.target);
        const reject = rejection?.id === item.id ? rejection : null;
        const suggestedLabel = ({ exception: '建议增加例外', duplicate: '可能与已有记忆重复', replace: '建议替换旧记忆' } as Record<string, string>)[item.suggestedAction];
        return <div className="memory-card" key={item.id} data-candidate-id={item.id} data-focused={item.id === selectedCandidate?.id || undefined}>
        {edit ? <textarea aria-label="修改候选原话" rows={4} maxLength={2000} value={edit.text}
          onChange={event => setSharedEdit({ id: edit.id, text: event.target.value })}/> : <p className="memory-content">{item.text}</p>}
        <p className="muted small-text">范围：{item.scopeLabel} · 来源原话：{item.source}</p>
        {suggestedLabel && <p className="muted small-text">{suggestedLabel}</p>}
        <div className="actions">
          {edit
            ? <><button disabled={sharedBusy || !edit.text.trim()} onClick={() => void resubmitShared(item)}>改后重新提交</button>
              <button disabled={sharedBusy} onClick={() => setSharedEdit(null)}>取消修改</button></>
            : !change && !reject && <>
              <button className={item.suggestedFactId ? undefined : 'primary'} disabled={sharedBusy} onClick={() => void reviewShared(item, 'approve')}>确认新增</button>
              <button className={item.suggestedFactId ? 'primary' : undefined} disabled={sharedBusy}
                onClick={() => { setSharedEdit(null); void findReplacement(item, item.suggestedFactId || '', !!item.suggestedFactId); }}>
                {item.suggestedAction === 'exception' ? '核对适用例外' : item.suggestedAction === 'duplicate' ? '核对已有记忆' : '替换旧记忆'}
              </button>
              <button disabled={sharedBusy} onClick={() => setRejection({ id: item.id, reason: '' })}>拒绝</button>
              <button disabled={sharedBusy} onClick={() => { setReplacement(null); setSharedEdit({ id: item.id, text: item.text }); }}>编辑</button>
            </>}
        </div>
        {reject && <form className="writing-reference-picker" onSubmit={event => {
          event.preventDefault();
          if (!sharedBusy) void reviewShared(item, 'reject', undefined, reject.reason || undefined);
        }}>
          <label>拒绝原因（可选）
            <select disabled={sharedBusy} value={reject.reason} onChange={event => setRejection({ ...reject, reason: event.target.value })}>
              <option value="">不填写</option><option value="only_once">只限本次</option>
              <option value="scope_too_broad">范围太广</option><option value="already_exists">已经有了</option>
            </select>
          </label>
          <div className="actions"><button type="submit" disabled={sharedBusy}>确认拒绝</button>
            <button type="button" disabled={sharedBusy} onClick={() => setRejection(null)}>取消</button></div>
        </form>}
        {change && <div>
          <form className="list-toolbar" onSubmit={event => {
            event.preventDefault();
            if (!sharedBusy) void findReplacement(item, change.query.trim());
          }}>
            <input aria-label="搜索要替换的旧记忆" placeholder="输入旧记忆内容或编号" maxLength={200} value={change.query}
              onChange={event => setReplacement({ ...change, query: event.target.value })}/>
            <button type="submit" disabled={sharedBusy}>查找旧记忆</button>
          </form>
          <select aria-label="选择要替换的旧记忆" value={change.target} disabled={sharedBusy}
            onChange={event => setReplacement({ ...change, target: event.target.value })}>
            <option value="">请选择旧记忆</option>
            {change.options.map(fact => <option key={fact.id} value={fact.id}>{fact.text}</option>)}
          </select>
          {old && <p className="memory-content">现行记忆「{old.text}」</p>}
          {old && item.suggestedAction === 'exception' && <p className="muted">确认增加例外后，现行做法继续用于其他情况。</p>}
          {!change.options.length && <p className="muted">没有找到可替换的旧记忆。</p>}
          {change.total > change.options.length && <p className="muted">可用关键词缩小结果范围。</p>}
          <div className="actions">
            <button className={item.suggestedAction === 'exception' ? 'primary' : undefined} disabled={sharedBusy || !old}
              onClick={() => { if (old) void reviewShared(item, 'approve-exception', old.id); }}>确认增加例外</button>
            <button className={item.suggestedAction === 'replace' ? 'primary' : undefined} disabled={sharedBusy || !old}
              onClick={() => { if (old) void reviewShared(item, 'approve-replacement', old.id); }}>确认替换</button>
            {item.suggestedAction === 'duplicate' && <button className="primary" disabled={sharedBusy || !old}
              onClick={() => void reviewShared(item, 'reject', undefined, 'already_exists')}>保留已有记忆</button>}
            <button disabled={sharedBusy} onClick={() => setReplacement(null)}>返回候选</button>
          </div>
        </div>}
      </div>;
      })}
      {!!shared?.total && <h3>已保存的对话记忆（{shared.total}）</h3>}
      {(!!shared?.total || sharedFilter) && <form className="list-toolbar" onSubmit={event => {
        event.preventDefault();
        if (sharedBusy || savedEdit) return;
        const search = sharedSearch.trim();
        setSharedFilter(search);
        void loadShared(sharedScope, 0, search);
      }}>
        <input aria-label="查找已保存的记忆" placeholder="输入记忆内容或来源编号" value={sharedSearch} maxLength={200}
          onChange={event => setSharedSearch(event.target.value)}/>
        <button type="submit" disabled={sharedBusy || !!savedEdit}>查找</button>
        {sharedFilter && <button type="button" disabled={sharedBusy || !!savedEdit} onClick={() => {
          setSharedSearch(''); setSharedFilter(''); void loadShared(sharedScope, 0, '');
        }}>清除查找</button>}
      </form>}
      {shared && !shared.facts.length && <p className="muted">{showingFocusedMemory ? '这段对话目前没有对应的已确认记忆。'
        : sharedFilter ? '没有找到符合条件的记忆。' : '还没有已确认的对话记忆。你可以在创作对话里让助手记住一项长期约定。'}</p>}
      {showingFocusedMemory && !!shared?.facts.length && <p className="memory-origin-result"><Icon name="check" size={16}/>以下是从这段对话确认的记忆。</p>}
      {shared?.facts.map((fact: any) => <div className="memory-card" key={fact.id}>
        <p className="memory-content">{fact.text}</p>
        <p className="muted small-text">范围：{fact.scopeLabel} · 来源：{fact.source || '未记录'} · 自 {fact.validFrom || '—'}</p>
        {savedEdit && savedEdit.id === fact.id ? <form onSubmit={event => { event.preventDefault(); void saveFactEdit(fact); }}>
          <label>修改已保存的记忆<textarea aria-label="修改已保存的记忆" autoFocus rows={4} maxLength={2000} value={savedEdit.text}
            onChange={event => setSavedEdit({ id: fact.id, text: event.target.value })}/></label>
          <div className="actions">
            <button className="primary" type="submit" disabled={sharedBusy || !savedEdit.text.trim() || savedEdit.text.trim() === fact.text}>保存修改</button>
            <button type="button" disabled={sharedBusy} onClick={() => setSavedEdit(null)}>取消</button>
          </div>
        </form> : <div className="actions">
          {fact.reviewHash && <button disabled={sharedBusy || !!savedEdit} onClick={() => setSavedEdit({ id: fact.id, text: fact.text })}>编辑记忆</button>}
          <button disabled={sharedBusy || !!savedEdit} onClick={() => void retractShared(fact)}>撤回</button>
        </div>}
      </div>)}
      {shared && shared.total > shared.limit && <div className="actions">
        <button disabled={sharedBusy || !!savedEdit || shared.offset === 0} onClick={() => void loadShared(sharedScope, shared.offset - shared.limit)}>上一页</button>
        <span aria-live="polite">{shared.offset + 1}–{shared.offset + shared.facts.length} / {shared.total} 条</span>
        <button disabled={sharedBusy || !!savedEdit || shared.offset + shared.limit >= shared.total}
          onClick={() => void loadShared(sharedScope, shared.offset + shared.limit)}>下一页</button>
      </div>}
    </section>
    <section className="memory-section" ref={workMemorySection} aria-labelledby="work-memory-heading">
      <div className="memory-section-heading">
        <div><h2 id="work-memory-heading">作品记忆</h2><p className="muted">为《{ctx.work.name}》记录约定、偏好和纠错案例。</p></div>
        <button onClick={() => setEditing({})}><Icon name="plus" size={16}/>新增记忆</button>
      </div>
      {!!memories.length && <div className="list-toolbar">
        <input aria-label="搜索记忆" placeholder="搜索标题、内容或来源" value={query} onChange={event => setQuery(event.target.value)}/>
        <select aria-label="筛选记忆状态" value={filter} onChange={event => setFilter(event.target.value)}>
          <option value="active">已确认与待核对</option><option value="all">所有条目</option>
          {Object.entries(memoryStates).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
        </select>
      </div>}
      {!visible.length && <p className="muted">{memories.length ? '没有符合条件的记忆。' : '还没有作品记忆。'}</p>}
      {visible.map(m => <section className="memory-card" key={m.id} data-memory-id={m.id}><div className="panel-heading"><div><h3>{m.title}</h3><p className="muted small-text">{memoryKinds[m.kind] || '资料损坏'} · {memoryScope(m, ctx)} · {m.revision ? `第 ${m.revision} 版` : ''}</p></div><Badge status={m.status === 'confirmed' ? 'accepted' : 'pending'}>{memoryStates[m.status] || '待恢复'}</Badge></div>
        <p className="memory-content">{m.content || m.error}</p>{m.exceptions && <p>例外：{m.exceptions}</p>}
        <p className="muted small-text">AI参考 · {m.tasks?.map((t: string) => ({revision:'AI 修订',extraction:'剧情归档',obligation:'场景核对',cowriting:'创作空间'} as Record<string,string>)[t]||t).join('、')} · 来源：{m.source?.reference || '待核对'} · {dateText(m.updated_at)}</p>
        {m.lifetime === 'once' && <div className="notice">{onceUsed(m.id) ? '这条约定已用于一次请求，后续任务不会再次加载。' : '仅下一次适用的 AI 任务读取；预览不会消耗，网络请求失败也会留下使用记录。'}</div>}
        {(m.damaged || m.externalPending || m.unreviewedExternal) && <div className="notice danger">本地文件有变化或尚未登记，已暂停加载。<button className="text-button" onClick={() => setReviewPath(`_创作管理/记忆/${m.id}.md`)}>核对本地文件</button></div>}
        {!!m.example?.after && <details><summary>查看纠错案例与来源原话</summary><div className="memory-example"><p>原文：{m.example.before || '未记录'}</p><p>AI建议：{m.example.suggested || '未记录'}</p><p>作者改写：{m.example.after}</p>{m.source.quote && <blockquote>{m.source.quote}</blockquote>}</div></details>}
        {m.status === 'superseded' ? <p className="muted small-text">已保留为旧版本，不再加载。</p> : <div className="actions"><button disabled={m.damaged || m.externalPending || m.unreviewedExternal} onClick={() => setEditing(m)}>{m.status === 'candidate' ? '核对并编辑' : '编辑'}</button>{m.status === 'confirmed' && <button onClick={() => changeStatus(m, 'disabled')}>停用</button>}{m.status === 'disabled' && <button onClick={() => setEditing({ ...m, status: 'confirmed' })}>检查后重新启用</button>}</div>}
      </section>)}
    </section>
    <details className="memory-section memory-disclosure">
      <summary>任务读取预览</summary>
      <p className="muted">预览在本机运行，不会调用模型或消耗一次性约定。</p>
      <div className="memory-form-grid">
        <label>任务
          <select aria-label="预览AI任务" value={task} onChange={event => { setTask(event.target.value); setPreview(null); }}>
            <option value="revision">AI 修订</option>
            <option value="extraction">剧情归档</option>
            <option value="obligation">场景核对</option>
            <option value="cowriting">创作空间</option>
          </select>
        </label>
        <label>稿件
          <select aria-label="预览稿件" value={docId} onChange={event => { setDocId(event.target.value); setObCardId(''); setPreview(null); }}>
            {ctx.work.documents.filter(doc => ['chapter', 'draft', 'plan'].includes(doc.kind)).map(doc =>
              <option value={doc.id} key={doc.id}>{doc.title}</option>)}
          </select>
        </label>
      </div>
      {task === 'obligation' && <label>核对义务卡
        <select aria-label="预览义务卡" value={obCardId} onChange={event => { setObCardId(event.target.value); setPreview(null); }}>
          <option value="">请选择已确认的卡片</option>
          {ctx.work.obligationCards?.filter(card => card.documentId === docId && card.status === 'confirmed').map(card =>
            <option key={card.id} value={card.id}>{card.title}</option>)}
        </select>
      </label>}
      <button disabled={!docId || (task === 'obligation' && !obCardId)} onClick={async () => {
        const result = await ctx.act(() => ctx.call('memoryContext', {
          task, documentId: docId, cardId: task === 'obligation' ? obCardId : null,
        }));
        if (result) setPreview(result);
      }}>预览将加载的记忆</button>
      {preview && <>
        <p>加载 {preview.selected.length} 条 · {preview.chars} / {preview.limit} 字符</p>
        {preview.selected.map((item: any) => <div className="memory-trace-item" key={item.id}>
          <strong>{item.title}</strong><p>{item.content}</p><small>{memoryScope(item, ctx)}</small>
        </div>)}
        {!!preview.excluded.length && <details open>
          <summary>未加载的原因</summary>
          <ul>{preview.excluded.map((item: any) => <li key={item.id}>{item.title} · {item.reason}</li>)}</ul>
        </details>}
      </>}
    </details>
    <details className="memory-section memory-disclosure">
      <summary>AI 调用记录</summary>
      {runs.length ? <>
        <p className="muted">显示最近 100 次准备或调用。</p>
        {runs.map(run => <MemoryTrace key={run.id} ctx={ctx} run={run} compact/>)}
      </> : <p className="muted">还没有记忆调用记录。</p>}
    </details>
    {editing && <MemoryEditor ctx={ctx} initial={editing} onClose={() => setEditing(null)}/>}
    {reviewPath && <ManagedReview ctx={ctx} path={reviewPath} onClose={() => setReviewPath('')}/>}
  </div>;
}
