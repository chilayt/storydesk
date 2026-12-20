import React from 'react';
import type { AppContext } from './domain';
import { Icon } from './components';
import { openMaterial } from './WorldSources';
import { StageFields } from './StagePlans';
type Field = { key:string; label:string; type:'text'|'long'|'number'|'person'|'events'|'documents'|'record'|'boolean'|'choice'; kind?:string; options?:string[]; documentKinds?:string[] };
const config:Record<string,Field[]>={
  plot_arc:[{key:'goal',label:'阶段目标',type:'text'},{key:'conflict',label:'核心矛盾',type:'long'},{key:'phase',label:'当前阶段',type:'text'},{key:'plannedNodes',label:'已拍板节点与候选节点',type:'long'},{key:'actualEventIds',label:'实际发生的关联事件',type:'events'}],
  hook:[{key:'introducedChapter',label:'首次埋设章节',type:'number'},{key:'targetRange',label:'预期回收范围',type:'text'},{key:'paidOffChapter',label:'实际回收章节',type:'number'},{key:'relatedEventIds',label:'推进与回收事件',type:'events'}],
  location:[{key:'parentId',label:'上级地点',type:'record',kind:'location'},{key:'aliases',label:'地点别名与使用范围',type:'text'},{key:'region',label:'所属地区',type:'text'},{key:'attachmentDocIds',label:'关联地图与图纸',type:'documents',documentKinds:['attachment']},{key:'sourceDocIds',label:'关联地点原档',type:'documents',documentKinds:['location']}],
  organization:[{key:'parentId',label:'上级势力',type:'record',kind:'organization'},{key:'nature',label:'势力性质',type:'text'},{key:'goal',label:'目标与立场',type:'long'},{key:'sourceDocIds',label:'关联门派与家族原档',type:'documents',documentKinds:['organization','family']}],
  item:[{key:'unique',label:'此道具为独一件',type:'boolean'},{key:'itemType',label:'道具类型',type:'text'},{key:'initialHolderId',label:'初始持有人',type:'person'},{key:'currentHolderId',label:'当前持有人（作者维护）',type:'person'},{key:'custodyEventIds',label:'流转事件',type:'events'},{key:'sourceDocIds',label:'关联道具原档',type:'documents',documentKinds:['item']}],
  knowledge:[{key:'knowerId',label:'谁知道 / 相信',type:'person'},{key:'factContent',label:'所知或所信的具体内容',type:'long'},{key:'knownSinceChapter',label:'获知章节',type:'number'},{key:'informerId',label:'消息来自谁',type:'person'},{key:'beliefState',label:'认知性质',type:'choice',options:['确认知晓','误信','怀疑','尚未确定']},{key:'relatedEventIds',label:'相关事件',type:'events'}],
  decision:[{key:'effectiveRange',label:'裁定适用范围',type:'text'},{key:'reason',label:'裁定理由',type:'long'},{key:'supersedesRecordId',label:'替代的旧裁定',type:'record',kind:'decision'},{key:'sourceDocIds',label:'涉及的源文档',type:'documents'}]
};
export function RecordFields({kind,value,onChange,ctx}:{kind:string;value:Record<string,any>;onChange:(value:Record<string,any>)=>void;ctx:AppContext}){
  const update=(key:string,v:any)=>onChange({...value,[key]:v});
  const documents = (field: Field) => ctx.work.documents.filter(doc => !field.documentKinds ||
    field.documentKinds.includes(doc.kind) || value[field.key]?.includes(doc.id));
  const linked = ctx.work.documents.filter(doc => value.sourceDocIds?.includes(doc.id) || value.attachmentDocIds?.includes(doc.id));
  const questions:any[]=value.questions||[];
  const updates:any[]=(value.chapterUpdates||[]).flatMap((u:any)=>u.questionChanges||[]);
  const active=new Map([...questions,...updates].map(q=>[q.id,q]));
  return <div className="record-structured"><h4>结构化记录</h4><div className="form-grid">{(config[kind]||[]).map(f=><label key={f.key} className={['long','events','documents'].includes(f.type)?'full-width':''}>{f.type==='boolean'?<span className="check-label"><input type="checkbox" checked={!!value[f.key]} onChange={e=>update(f.key,e.target.checked)}/>{f.label}</span>:<>{f.label}{f.type==='long'?<textarea rows={3} value={value[f.key]||''} onChange={e=>update(f.key,e.target.value)}/>:f.type==='person'?<select value={value[f.key]||''} onChange={e=>update(f.key,e.target.value)}><option value="">尚未确定</option>{ctx.work.characters.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}</select>:f.type==='record'?<select value={value[f.key]||''} onChange={e=>update(f.key,e.target.value)}><option value="">无 / 尚未确定</option>{ctx.work.records.filter(r=>r.kind===f.kind).map(r=><option key={r.id} value={r.id}>{r.title}</option>)}</select>:f.type==='events'||f.type==='documents'?<><select multiple className="multi-select" value={value[f.key]||[]} onChange={e=>update(f.key,[...e.target.selectedOptions].map(o=>o.value))}>{(f.type==='events'?ctx.work.events:documents(f)).map(d=><option key={d.id} value={d.id}>{d.title}</option>)}</select><small>按住 Ctrl 可多选。</small></>:f.type==='choice'?<select value={value[f.key]||''} onChange={e=>update(f.key,e.target.value)}><option value="">尚未确定</option>{f.options?.map(o=><option key={o}>{o}</option>)}</select>:<input type={f.type==='number'?'number':'text'} min={f.type==='number'?1:undefined} value={value[f.key]??''} onChange={e=>update(f.key,f.type==='number'?(e.target.value?Number(e.target.value):null):e.target.value)}/>}</>}</label>)}</div>
    {!!linked.length && <div className="actions">{linked.map(doc => <button key={doc.id} onClick={() => openMaterial(ctx, doc)}>打开 {doc.title}</button>)}</div>}
    {kind === 'plot_arc' && <StageFields ctx={ctx} value={value} onChange={onChange}/>}
    {kind==='hook'&&<section>
      <div className="panel-heading"><h4>分开追踪的疑问</h4>
        <button type="button" disabled={active.size>=16} onClick={()=>update('questions',[...questions,{id:crypto.randomUUID(),question:'',status:'introduced'}])}>添加疑问</button>
      </div>
      <p className="muted">每项只问一件事。回收其中一项不会关闭其他疑问。</p>
      {questions.map((q,i)=>updates.some(u=>u.id===q.id)?null:<div key={q.id} className="actions">
        <input placeholder="待揭晓的问题" maxLength={160} value={q.question} onChange={e=>update('questions',questions.map((r,j)=>i===j?{...r,question:e.target.value}:r))}/>
        <button type="button" onClick={()=>update('questions',questions.filter((_,j)=>i!==j))}>移除</button>
      </div>)}
      {[...active.values()].filter(q=>updates.some(u=>u.id===q.id)).map(q=><p key={q.id}>{q.status==='paid_off'?'已回收':'待回收'} · {q.question}</p>)}
    </section>}
    {kind==='organization'&&<div><div className="panel-heading"><h4>成员与职位</h4><button type="button" onClick={()=>update('members',[...(value.members||[]),{characterId:'',role:'',fromChapter:null,toChapter:null}])}><Icon name="plus" size={13}/>增加成员</button></div>{(value.members||[]).map((m:any,i:number)=><div className="membership-row" key={i}><select aria-label="成员人物" value={m.characterId} onChange={e=>update('members',value.members.map((v:any,j:number)=>i===j?{...v,characterId:e.target.value}:v))}><option value="">选择人物</option>{ctx.work.characters.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}</select><input aria-label="职位" placeholder="职位 / 身份" value={m.role} onChange={e=>update('members',value.members.map((v:any,j:number)=>i===j?{...v,role:e.target.value}:v))}/><input aria-label="加入章节" type="number" min="1" placeholder="加入章" value={m.fromChapter??''} onChange={e=>update('members',value.members.map((v:any,j:number)=>i===j?{...v,fromChapter:e.target.value?Number(e.target.value):null}:v))}/><input aria-label="离开章节" type="number" min="1" placeholder="离开章" value={m.toChapter??''} onChange={e=>update('members',value.members.map((v:any,j:number)=>i===j?{...v,toChapter:e.target.value?Number(e.target.value):null}:v))}/><button className="icon-button" aria-label="移除成员" onClick={()=>update('members',value.members.filter((_:any,j:number)=>i!==j))}><Icon name="close" size={14}/></button></div>)}</div>}
  </div>;
}
