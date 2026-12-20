import { ProposalReview } from './ProposalReview';
import { CurrentArchiveJobs, PendingReviews, ReviewHistoryPanel, ArchiveVersions, inChapter } from './ReviewRecords';
import { EvidenceRepair } from './EvidenceRepair';
import { JobDiagnostic } from './JobDiagnostic';
import React, { useEffect, useState } from 'react';
import type { AppContext, Proposal, CommitBatch } from './domain';
import { dateText, fieldLabels, layerLabels, statusLabels, valueText, kindLabels } from './domain';
import { Icon, Badge, Empty, Modal, Evidence } from './components';
import { humanValue } from './domain';
import { RecoveryPanel } from './RecoveryPanel';
import { RevisionPanel } from './RevisionPanel';
import { ManagedReview } from './ManagedReview';
import { SourceChanges } from './SourceChanges';

import windowAppearance from '../core/window-appearance.json';
import { settingsItems, type SettingsTab } from './settings-navigation';
import { ModelSettings } from './ModelSettings';
import MemoryCenter from './MemoryCenter';

export function Updates({ctx,initialTab}:{ctx:AppContext;initialTab?:string}){
  const [chapter,setChapter]=useState(''),[recordVersion,setRecordVersion]=useState(''),[includeObsolete,setIncludeObsolete]=useState(false),[reconsider,setReconsider]=useState(false);
  const [revisionReview,setRevisionReview]=useState<any>(null);
  const [managedPath,setManagedPath]=useState<string|null>(null);
  const [recovery,setRecovery]=useState<any>(null);const [tab,setTab]=useState(initialTab||'jobs');const [review,setReview]=useState<Proposal|null>(null);const [history,setHistory]=useState<CommitBatch[]>([]);const [report,setReport]=useState<any>(null);const [undo,setUndo]=useState<CommitBatch|null>(null);
  useEffect(() => { if (initialTab) setTab(initialTab); }, [initialTab]);
  useEffect(()=>{if(tab==='history')ctx.call('history').then(setHistory).catch(e=>ctx.notify(e.message,true));},[tab,ctx.work]);
  const pending=ctx.work.proposals.filter(p=>p.status==='pending'&&inChapter(ctx,ctx.work.jobs.find(j=>j.id===p.jobId)?.documentId||p.fact.source_document_id,chapter));
  const tabs=[['jobs','归档任务'],['proposals',`待核对 ${pending.length||''}`],['reviewed','已处理记录'],['archive','章节归档历史'],['external',`外部修改 ${ctx.work.stats.external||''}`],['checks','门禁历史报告'],['revisions','AI修订建议'],['wording','用词裁定'],['history','版本与恢复']];
  return <div className="content-page"><div className="page-heading"><div><span className="eyebrow">REVIEW & HISTORY</span><h1>更新与核对</h1><p>自动写回有记录，待定事项由你裁定。</p></div><button onClick={()=>ctx.act(()=>ctx.call('refresh'),'本地状态已刷新')}><Icon name="refresh"/>刷新</button></div>{!!ctx.work.recovery?.length&&<div className="notice danger">存在未完成写入。<button onClick={()=>ctx.act(()=>ctx.call('recover'),'恢复检查已完成')}>检查并恢复</button>{ctx.work.recovery.map(r=><button key={r.id} onClick={()=>setRecovery(r)}>比较并处理：{r.label}</button>)}<p>如果文件已经出现第三个版本，程序会保留现场。请先比较历史快照与当前文件，再重试恢复。</p></div>}
    <div className="tabs archive-tabs">
      {tabs.slice(0, 4).map(([key, label]) => <button key={key} className={key === tab ? 'active' : ''} aria-pressed={key === tab}
        onClick={() => { setTab(key); if (key === 'reviewed') { setRecordVersion(''); setIncludeObsolete(false); } }}>{label.trim()}</button>)}
      <label className="archive-record-selector"><select aria-label="更多记录" value={tabs.slice(4).some(([key]) => key === tab) ? tab : ''}
        onChange={e => { if (e.target.value) setTab(e.target.value); }}>
        <option value="">更多记录</option>
        {tabs.slice(4).map(([key, label]) => <option key={key} value={key}>{label.trim()}</option>)}
      </select></label>
    </div>
    {['jobs','proposals','reviewed','archive'].includes(tab)&&<div className="review-chapter-filter panel"><label>查看范围<select aria-label="核对章节" value={chapter} onChange={e=>{setChapter(e.target.value);setRecordVersion('');setIncludeObsolete(false);}}><option value="">全部章节</option>{ctx.work.documents.filter(d=>['chapter','draft'].includes(d.kind)).sort((a,b)=>(a.chapter||Infinity)-(b.chapter||Infinity)).map(d=><option key={d.id} value={d.id}>{d.title}</option>)}<option value="__other__">其他资料</option></select></label><p>切换章节只筛选列表。当前任务与历史记录按确认版本保留。</p></div>}
    {tab==='jobs'&&<CurrentArchiveJobs ctx={ctx} chapter={chapter} onProposals={id=>{
      if (ctx.work.jobs.some(job => job.documentId === id && job.reviewPlot && job.sourceHash === ctx.work.documents.find(d => d.id === id)?.hash)) {
        ctx.navigate({ page: 'plot', tab: 'review', documentId: id });
      } else { setChapter(id); setTab('proposals'); }
    }} onHistory={()=>setTab('archive')}/>}
    {tab==='proposals'&&<PendingReviews ctx={ctx} chapter={chapter} onOpen={p=>{setReconsider(false);setReview(p);}}/>}
    {tab==='reviewed'&&<ReviewHistoryPanel ctx={ctx} chapter={chapter} version={recordVersion} onVersion={setRecordVersion} includeObsolete={includeObsolete} onReconsider={p=>{setReconsider(true);setReview(p);}}/>}
    {tab==='archive'&&<ArchiveVersions ctx={ctx} chapter={chapter} onRecords={(id,version)=>{setChapter(id);setRecordVersion(version);setIncludeObsolete(true);setTab('reviewed');}} onPending={id=>{setChapter(id);setTab('proposals');}}/>}

    {tab==='external'&&<SourceChanges ctx={ctx} onManaged={setManagedPath}/>}
    {tab==='checks'&&(ctx.work.checks.length?<div>{ctx.work.checks.slice().reverse().map(c=><button key={c.id} className="check-card panel" onClick={()=>setReport(c)}><Icon name="shield"/><span><strong>{ctx.work.documents.find(d=>d.id===c.documentId)?.title||'稿件'}</strong><small>{dateText(c.checked_at)} · 绑定检查时的稿件版本</small></span><Badge status={c.status}/><Icon name="chevron" size={16}/></button>)}</div>:<Empty title="还没有检查报告" detail="稿件核对与发布时的机检报告会保留在这里。"/>)}
    {tab==='revisions'&&<>{(ctx.work.revisionTasks||[]).length?(ctx.work.revisionTasks||[]).slice().reverse().map((r:any)=><section className="panel" key={r.id}><div className="panel-heading"><h3>{ctx.work.documents.find(d=>d.id===r.documentId)?.title||'源稿已移除'}</h3><Badge>{r.status==='applied'?'已应用':'待作者审核'}</Badge></div><p>{dateText(r.created_at)} · 建议不会自动确认成稿</p><button onClick={async()=>{const d=await ctx.call('readDocument',{documentId:r.documentId});setRevisionReview({id:r.id,document:d});}}>打开建议与手动编辑</button></section>):<Empty title="还没有修订建议" detail="可从稿件核对生成修订建议，或在创作空间查看候选稿。"/>}</>}
    {tab==='wording'&&<><div className="notice">用词裁定按本版、本章或全作品生效。撤销放行后恢复提醒。</div>{(ctx.work.wordingDecisions||[]).length?(ctx.work.wordingDecisions||[]).slice().reverse().map((r:any)=><section className="panel" key={r.id}><div className="panel-heading"><h3>{r.term}</h3><Badge>{r.active===false?'已撤销':r.allow?'作者放行':'保留提醒'}</Badge></div><p>{({revision:'本章本次版本全文',document:'本章全文及后续修订',work:'全作品及后续章节'} as Record<string,string>)[r.scope]} · {r.documentPath}</p>{r.usage && <p>适用词义 · {r.usage}</p>}<p>{r.reason||'作者裁定'} · {dateText(r.confirmed_at)}</p>{r.active!==false&&<button onClick={()=>ctx.act(()=>ctx.call('revokeWording',{id:r.id}),'用词裁定已撤销')}>撤销裁定</button>}</section>):<Empty title="尚无作者用词裁定" detail="在稿件核对的用词详情中选择放行范围。"/>}</>}
    {tab==='history'&&<><div className="notice">撤销会核对每个文件的当前版本。存在后续修改时会停止覆盖；已完成批次的快照不会自动清理。</div>{history.map(h=><div className="history-row panel" key={h.id}><div className="history-icon"><Icon name="clock"/></div><div><h3>{h.label}</h3><p>{dateText(h.created_at)} · {h.files.length}个文件</p><details><summary>查看涉及文件</summary>{h.files.map(f=><small className="history-path" key={f.path}>{f.path}</small>)}</details></div><Badge status={h.status}/><button disabled={h.status!=='committed'} onClick={()=>setUndo(h)}>撤销此批次</button></div>)}</>}
    {revisionReview&&<RevisionPanel ctx={ctx} document={revisionReview.document} initialId={revisionReview.id} onClose={()=>setRevisionReview(null)}/>}
    {managedPath&&<ManagedReview ctx={ctx} path={managedPath} onClose={()=>setManagedPath(null)}/>}
    {recovery&&<RecoveryPanel ctx={ctx} record={recovery} onClose={()=>setRecovery(null)}/>}
    {review&&<ProposalReview ctx={ctx} proposal={review} reconsider={reconsider} onClose={()=>setReview(null)}/>}
    {report&&<Modal title="门禁历史报告" subtitle="报告只对检查时的文件版本有效；软线与量化指标由作者裁定。" onClose={()=>setReport(null)} wide><Badge status={report.status}/><pre className="full-report">{report.output.split("\n").filter((l:string)=>!l.startsWith("STORYDESK_GATE_JSON:")).join("\n")}</pre></Modal>}
    {undo&&<Modal title="撤销这次文件修改" subtitle="程序会比较当前文件与本批次的写入后版本，任何不一致都会停止。" onClose={()=>setUndo(null)}><h3>{undo.label}</h3>{undo.files.map(f=><p className="small-text" key={f.path}>{f.path}</p>)}<div className="modal-footer"><button onClick={()=>setUndo(null)}>取消</button><button className="primary" onClick={async()=>{const r=await ctx.act(()=>ctx.call('undo',{id:undo.id}),'批次已撤销并保留反向记录');if(r)setUndo(null);}}>核对版本并撤销</button></div></Modal>}
  </div>;
}

const themeLabels = { light: '浅色', paper: '暖纸', dark: '夜墨', charcoal: '炭灰' };
type StudioTheme = keyof typeof windowAppearance;

export function Settings({ ctx, tab, theme, onTheme, modelView, memoryQuery }: {
  ctx: AppContext; tab: SettingsTab; theme: StudioTheme; onTheme: (theme: StudioTheme) => void;
  modelView?: string; memoryQuery?: string;
}) {
  const [name, setName] = useState(ctx.work.name);
  const [era, setEra] = useState(ctx.work.settings.era);
  const [parent, setParent] = useState(ctx.work.settings.parentWork || '');
  const [gate, setGate] = useState({ ...ctx.work.settings.gate });
  const [sources, setSources] = useState<any[]>((ctx.work as any).sources || []);
  function save() {
    const settings = tab === 'tools' ? { gate } : { name, era, parentWork: parent, sources };
    return ctx.act(() => ctx.call('updateSettings', settings), '作品设置已保存');
  }

  const section = settingsItems.find(item => item.id === tab)!;
  const editable = tab === 'work' || tab === 'tools';
  if (tab === 'personalization') return <div className="content-page settings-page">
    <MemoryCenter key={memoryQuery || 'preferences'} ctx={ctx} initialQuery={memoryQuery}/>
  </div>;
  return <div className="content-page settings-page">
    <div className="settings-page-intro">
      <div className="page-heading"><div><h1>{section.label}</h1>
        {tab === 'appearance' && <p>适用于这台电脑上的章间</p>}</div>
        {editable && <button className="primary" onClick={save}><Icon name="save"/>保存设置</button>}
      </div>
    </div>
    <section className="settings-section" hidden={tab !== 'appearance'}>
      <div className="panel-heading"><h3>界面主题</h3></div>
      <div className="theme-gallery" role="group" aria-label="外观主题">
        {Object.entries(windowAppearance).map(([id, colors]) => {
          const key = id as StudioTheme;
          return <button type="button" key={id} aria-pressed={theme === key} onClick={() => onTheme(key)}>
            <span className="theme-sample" aria-hidden="true" style={{ background: colors.ground, color: colors.ink, borderColor: colors.line }}>
              <span style={{ background: colors.nav, borderColor: colors.line }}/>
              <span style={{ background: colors.paper, borderColor: colors.line }}>
                <i style={{ background: colors.bubble }}/><i style={{ background: colors.accent }}/><i style={{ background: colors.file }}/>
              </span>
            </span>
            <strong>{themeLabels[key]}</strong>{theme === key && <Icon name="check" size={15}/>}
          </button>;
        })}
      </div>
    </section>
    <section className="settings-section" hidden={tab !== 'work'}><div className="panel-heading"><h3>作品信息</h3><Badge>本地优先</Badge></div><div className="form-grid"><label>作品名称<input value={name} onChange={e=>setName(e.target.value)}/></label><label>时代与架空前提<input value={era} onChange={e=>setEra(e.target.value)}/></label></div><label>所属主作品 / 关联说明<input value={parent} onChange={e=>setParent(e.target.value)} placeholder="可留空，不会隐式混入其他作品资料"/></label><div className="setting-path"><Icon name="folder" size={16}/>{ctx.work.root}</div></section>
    {tab === 'models' && <ModelSettings ctx={ctx} view={modelView}/>}
    <section className="settings-section" hidden={tab !== 'tools'}><div className="panel-heading"><h3>稿件检查</h3>{gate.required&&<Badge>本作品必需</Badge>}</div><label className="check-label"><input type="checkbox" disabled={gate.required} checked={gate.enabled} onChange={e=>setGate({...gate,enabled:e.target.checked})}/>运行现有统一门禁</label><label>Python解释器<div className="input-actions"><input value={gate.python||''} onChange={e=>setGate({...gate,python:e.target.value})} placeholder="自动发现本机可用解释器"/><button onClick={async()=>{const p=await ctx.call('pickPython');if(p)setGate({...gate,python:p});}}>选择解释器</button></div></label><label>默认承接卡（相对作品路径）<input value={gate.defaultCard} onChange={e=>setGate({...gate,defaultCard:e.target.value})}/></label><p className="muted">硬线、软线、数据完整性与承接对账一并展示。依赖缺失按“检查未完成”处理。</p></section>
    <section className="settings-section" hidden={tab !== 'work'}>
      <div className="panel-heading"><h3>登记的资料位置</h3>
        <button onClick={() => setSources([...sources, { path: '资料', kind: 'reference', depth: 0 }])}><Icon name="plus"/>增加路径</button>
      </div>
      <p className="muted">只读取明确登记的路径。深度为 0 时，只读取该目录里的文件。</p>
      <div className="source-config">
        <div className="source-config-head" aria-hidden="true"><span>相对作品路径</span><span>资料类型</span><span>子目录深度</span><span/></div>
        {sources.map((source, index) => <div className="source-config-row" key={index}>
          <div className="source-row-path">
            <input aria-label="相对作品路径" value={source.path} onChange={event => setSources(rows => rows.map((row, i) =>
              i === index ? { ...row, path: event.target.value } : row))}/>
            {source.readOnly && <small>只读</small>}
          </div>
          <label className="source-row-field"><span aria-hidden="true">资料类型</span><select aria-label="资料类型" value={source.kind} onChange={event => setSources(rows => rows.map((row, i) =>
            i === index ? { ...row, kind: event.target.value } : row))}>
            {Object.entries(kindLabels).filter(([kind]) => !['event', 'memory'].includes(kind)).map(([kind, label]) =>
              <option value={kind} key={kind}>{label}</option>)}
          </select></label>
          <label className="source-row-field"><span aria-hidden="true">子目录深度</span><input aria-label="子目录深度" type="number" min="0" max="3" value={source.depth}
            onChange={event => setSources(rows => rows.map((row, i) => i === index ? { ...row, depth: Number(event.target.value) } : row))}/></label>
          <button className="icon-button" title="移除资料路径" aria-label="移除资料路径"
            onClick={() => setSources(rows => rows.filter((_, i) => i !== index))}><Icon name="close" size={15}/></button>
        </div>)}
      </div>
    </section>
    <section className="settings-section" hidden={tab !== 'work'}>
      <div className="panel-heading"><h3>写作扩展</h3></div>
      <button type="button" onClick={() => ctx.navigate({ page: 'extensions' })}>管理风格与规则<Icon name="arrow" size={15}/></button>
    </section>
    <section className="settings-section" hidden={tab !== 'help'}>
      <div className="panel-heading"><h3>快捷键与反馈</h3></div>
      <dl className="settings-shortcuts">
        <div><dt>搜索作品资料</dt><dd><kbd>Ctrl</kbd> <kbd>K</kbd></dd></div>
        <div><dt>打开设置</dt><dd><kbd>Ctrl</kbd> <kbd>,</kbd></dd></div>
        <div><dt>页面后退</dt><dd><kbd>Ctrl</kbd> <kbd>[</kbd></dd></div>
        <div><dt>页面前进</dt><dd><kbd>Ctrl</kbd> <kbd>]</kbd></dd></div>
      </dl>
      <button onClick={() => ctx.act(() => ctx.call('openWebSource', { url: 'https://github.com/chilayt/storydesk/issues' }))}>
        <Icon name="info" size={16}/>打开 GitHub 反馈
      </button>
    </section>
    <section className="settings-section" hidden={tab !== 'data'}><div className="panel-heading"><h3>版本与迁移</h3><Icon name="shield"/></div><p>正式内容保存在Markdown和本地管理记录中。每次批次保留前后快照，已有版本不会自动清理；当前版本恢复可在更新中心操作。</p><button onClick={()=>ctx.act(()=>ctx.call('export'),'资料包已导出')}><Icon name="download"/>导出作品资料包</button><small className="setting-note">导出包括文档、事件和管理记录；密钥不导出。图纸保留来源路径，请随作品文件夹一并备份。</small></section>
  </div>;
}
