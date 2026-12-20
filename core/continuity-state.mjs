import { AppError } from './io.mjs';

const key = value => String(value || '').normalize('NFKC').trim().toLowerCase();
const cmp = (a,b) => (b.chapter??-1)-(a.chapter??-1) || (b.sceneNumber||0)-(a.sceneNumber||0) ||
  (b.start||0)-(a.start||0) || (b.revision||0)-(a.revision||0);
const materialTypes=new Set(['knowledge','reader','relationship','ability','hook','state','task','route','item','movement','cause','timeline','location']);
export const tracks=new Set(['world','report','inference','bluff','belief','plan','reader','unknown']);
export const channelLabel={world:'已发生',report:'转述，仅证明说过',inference:'推测',bluff:'诈问或试探',belief:'人物相信',plan:'计划',reader:'读者已知',unknown:'待核对'};
export function channelOf(f) {
  if(f.layer==='plan')return 'plan';
  if(f.layer==='belief')return ['report','inference','bluff','belief','unknown','reader'].includes(f.channel)?f.channel:'belief';
  if(tracks.has(f.channel))return f.channel;
  return f.field==='knowledge'?'unknown':'world';
}
export function factMeta(f){
  const channel=channelOf(f);
  return {channel,label:channelLabel[channel],...(f.topic?{topic:f.topic}:{}),...(f.via?{via:f.via}:{})};
}
export function effectiveFacts(w,cutoff,options={}){
  const approvals=new Set(w.project.approvals.filter(a=>a.status==='active').map(a=>a.id));
  const pending=new Set(w.project.jobs.filter(j=>j.reviewPlot&&(j.status!=='completed'||j.pending)).map(j=>j.approvalId));
  const byTopic=new Map(),selected=[];
  const facts=w.visibleFacts(cutoff,{...options,currentOnly:true}).filter(f=>!f.sourceRetired&&
    (!f.approvalId||approvals.has(f.approvalId)&&!pending.has(f.approvalId)));
  for(const f of facts.sort((a,b)=>cmp({...a,chapter:a.source_chapter},{...b,chapter:b.source_chapter}))){
    if(!f.topic){selected.push(f);continue;}
    const role=channelOf(f);
    const family=role==='reader'?'reader':f.field;
    const owner=f.field==='item_holder'&&role==='world'?'shared-custody':f.entity_id;
    const slot=JSON.stringify([owner,family,key(f.topic),role==='bluff'?'speech':
      f.field!=='knowledge'&&f.layer==='belief'?'reported':'current']);
    const newer=byTopic.get(slot);
    if(newer){
      if(role==='plan'||channelOf(newer)!=='plan')continue;
      selected.push({...f,historical:true});
      continue;
    }
    byTopic.set(slot,f);selected.push(f);
  }
  return selected;
}
export function effectiveNotes(rows,{chapter,sceneNumber,focus='',hooks=[],facts=[],limit=8}){
  const newer=new Map(),kept=[],history=[];
  const asOf=r=>r.chapter==null||chapter==null||r.chapter<chapter||
    r.chapter===chapter&&sceneNumber!=null&&r.sceneNumber!=null&&r.sceneNumber<sceneNumber;
  const eligible=rows.filter(r=>materialTypes.has(r.type)&&asOf(r)).sort(cmp);
  const settled=new Set(hooks.filter(h=>['abandoned','paid_off'].includes(h.status)).map(h=>key(h.title)));
  const slotFor=r=>r.topic||['hook','item'].includes(r.type)?
    JSON.stringify([r.type,key(r.subject),key(r.topic||r.subject),r.cognition==='bluff'?'speech':'state']):null;
  for(const r of eligible){
    const slot=slotFor(r),existing=slot&&newer.get(slot);
    const laterFact=r.topic&&facts.find(f=>key(f.topic)===key(r.topic)&&key(f.subject)===key(r.subject)&&f.chapter>=r.chapter&&
      f.type===r.type&&!['unknown','plan','bluff','reader'].includes(f.channel)&&r.cognition!=='bluff');
    const done=r.type==='hook'&&settled.has(key(r.subject));
    if(done||laterFact||existing&&cmp(existing,r)<0){
      history.push({...r,replacedBy:done?'正式伏笔已关闭':laterFact?.id||existing.id});continue;
    }
    if(slot&&!existing)newer.set(slot,r);
    if(!['open','paused'].includes(r.status))continue;
    const related=(!focus||focus.includes(r.subject)||r.topic&&focus.includes(r.topic)||r.aliases?.some(s=>focus.includes(s)));
    if(!related)continue;
    const historical=!slot&&['state','knowledge'].includes(r.type)&&r.chapter!=null&&(facts.some(f=>key(f.subject)===key(r.subject)&&f.chapter>r.chapter&&f.type===r.type)||
      eligible.some(n=>n.type===r.type&&key(n.subject)===key(r.subject)&&n.chapter>r.chapter&&n.status==='open'));
    kept.push({...r,historical,conflict:!!existing&&existing.text!==r.text});
    if(existing&&existing.text!==r.text){
      const other=kept.find(p=>p.id===existing.id);if(other)other.conflict=true;
    }
  }
  kept.sort((a,b)=>Number(!!a.historical)-Number(!!b.historical)||Number(b.conflict)-Number(a.conflict)||cmp(a,b)||
    Number(!!b.topic&&focus.includes(b.topic))-Number(!!a.topic&&focus.includes(a.topic))||String(a.id).localeCompare(String(b.id)));
  return {rows:kept.slice(0,limit),omitted:kept.slice(limit).map(r=>r.id),history};
}
export function splitConstraints(rows,chapter){
  const writer=[],reviewer=[];
  for(const r of rows){
    if(r.type!=='boundary'||r.status!=='open'||!r.chapter||chapter<r.chapter||chapter>r.revealChapter)continue;
    const due=chapter===r.revealChapter;
    const safe={id:r.id,topic:r.topic,rule:due?r.payoff:r.writerLimit};
    writer.push(safe);
    reviewer.push({...safe,truth:r.text,due,revealChapter:r.revealChapter});
  }
  return {writer,reviewer};
}
export function checkConstraints(review,requirements,draft){
  if(!requirements.length)return [];
  const rows=review.constraints;
  if(!Array.isArray(rows))throw new AppError('REVIEW_INCOMPLETE','主审未回传后章依赖核对结果。');
  return requirements.map(req=>{
    const found=rows.filter(r=>r?.id===req.id),r=found[0];
    if(found.length!==1||!['ok','conflict','unclear'].includes(r.verdict)||!r.reason?.trim()||
      r.quote&&!draft.includes(r.quote)||r.verdict==='conflict'&&!r.quote?.trim())
      throw new AppError('REVIEW_INCOMPLETE','后章依赖未逐条查完，或依据不在原稿。');
    return {id:req.id,topic:req.topic,verdict:r.verdict,quote:r.quote||'',reason:r.reason};
  });
}
// Keep the chapter verbatim, but do not let a raw excerpt silently promote a
// rejected or unverified extraction back into the story state.
export function disputedPassages(project,documents,slices){
  const out=[];
  for(const p of project.proposals||[]){
    if(!['pending','rejected'].includes(p.status)||p.operation==='withdraw')continue;
    const f=p.fact;
    const source=documents.find(d=>d.id===f?.source_document_id&&d.hash===f.source_hash);
    if(!source||!f.evidence||source.text?.slice(f.start,f.end)!==f.evidence)continue;
    const range=slices.find(s=>s.id===source.id&&s.start<f.end&&s.end>f.start);
    if(!range)continue;
    out.push({chapter:source.chapter,topic:f.topic||f.field,sourceHash:source.hash,
      quote:source.text.slice(Math.max(range.start,f.start),Math.min(range.end,f.end)).slice(-300),
      status:p.status==='rejected'?'这项提取未获采纳':'提取尚待核对',rule:'只保留原文，不据此断言该项为真，也不能推断其反面。'});
  }
  return out;
}
export const viaInstruction='资料中要把作者真相、读者已知、各人听来的说法、亲眼所见、推测、误信和诈问分开。一个人这样说不等于事情属实。切勿替另一人编造确认口供或补日期。受保护的后续前提只约束情节，不能照抄成台词。';
