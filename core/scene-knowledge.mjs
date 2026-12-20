import { visibleDocuments } from './workspace-actions.mjs';
import {effectiveFacts,factMeta} from './continuity-state.mjs';

// Retrieval signals only. A name or matching phrase is never a knowledge ruling.
function grams(text) {
  const keys=new Set();
  for(const word of text.match(/[\p{L}\p{N}]+/gu)||[]){
    for(let i=1;i<word.length;i++)keys.add(word.slice(i-1,i+1));
  }
  return keys;
}
export async function sceneKnowledge(w,chapter,scene,readPinned) {
  if(!Number.isInteger(chapter)||chapter<2||!scene?.trim())return [];
  const characters=w.project.characters.filter(c=>c.status!=='merged');
  const names=new Map();
  for(const c of characters)for(const n of new Set([c.name,...c.aliases])){
    if(n)names.set(n,names.has(n)?null:c);
  }
  const participants=new Map();
  const terms=grams(scene);
  for(const [n,c] of names){
    if(!scene.includes(n))continue;
    for(const key of grams(n))terms.delete(key);
    if(c)participants.set(c.id,c.name);
  }
  if(!participants.size)return [];
  const docs=new Map(visibleDocuments(w).filter(d=>d.kind==='chapter').map(d=>[d.id,d]));
  const approvals=new Map(w.project.approvals.filter(a=>a.status==='active'&&a.kind==='prose').map(a=>[a.id,a]));
  const events=new Map(w.events.map(e=>[e.id,e]));
  const rows=[];
  for(const f of effectiveFacts(w,chapter-1)){
    if(f.historical||f.channel==='reader'||!['knowledge','relationship','identity','item_holder','status'].includes(f.field)||
       (!['occurred','ruling'].includes(f.layer)&&!(f.layer==='belief'&&f.channel))||f.sourceRetired||
       !Number.isInteger(f.source_chapter)||f.source_chapter>=chapter||!f.evidence||!Number.isInteger(f.start)||!Number.isInteger(f.end))continue;
    const related=f.field==='relationship'&&participants.has(f.value?.otherId);
    if(!participants.has(f.entity_id)&&!related)continue;
    const d=docs.get(f.source_document_id),a=approvals.get(f.approvalId),e=events.get(f.eventId);
    if(!d||d.chapter!==f.source_chapter||d.hash!==f.source_hash||a?.documentId!==d.id||a.sourceHash!==d.hash||
       w.project.jobs.some(j=>j.documentId===d.id&&j.sourceHash===d.hash&&j.reviewPlot&&(j.status!=='completed'||j.pending))||
       f.start<0||f.start<a.start||f.end>a.end||f.end<=f.start||f.end-f.start>360||
       !e||e.stale||e.externalPending||e.sourceRetired)continue;
    const overlap=[...grams(f.evidence)].filter(k=>terms.has(k)).length;
    if(!overlap&&!(related&&participants.has(f.entity_id)))continue;
    rows.push({f,d,score:Math.min(overlap,10)+(related?1:0)});
  }
  rows.sort((a,b)=>b.score-a.score||b.d.chapter-a.d.chapter);
  const result=[],seen=new Set(),pinned=new Map();
  function readOnce(path,hash){
    if(!pinned.has(path))pinned.set(path,readPinned(path,hash));
    return pinned.get(path);
  }
  for(const {f,d} of rows.slice(0,16)){
    const key=d.id+':'+f.start+':'+f.end+':'+f.entity_id;
    if(seen.has(key))continue;
    const path='_创作管理/事件/'+f.eventId+'.md',head=w.project.managedHeads?.[path];
    if(!head||await readOnce(path,head.hash)==null)continue;
    const raw=await readOnce(d.path,d.hash);
    if(!raw||raw.slice(f.start,f.end)!==f.evidence)continue;
    seen.add(key);
    result.push({person:characters.find(c=>c.id===f.entity_id)?.name||'身份待核',field:f.field,...factMeta(f),
      chapter:d.chapter,documentId:d.id,path:d.path,start:f.start,end:f.end,quote:f.evidence});
    if(result.length===4)break;
  }
  return result;
}
export const knowledgeInstruction='逐人核对本场对白中每个事实、称谓、心理和行动所需的信息及来源。提及不代表在场，在场不代表听见。区分亲历、部分转述、推测、误信和诈问。旁白或读者已知不等于角色已知。场内揭晓只在发生之后生效；缺少证据标为待核，不补造传话，也不要把核对说明写进小说。';
