import { AppError, hash, uid } from './io.mjs';
import { visibleDocuments } from './workspace-actions.mjs';
import { stagePlans } from './stage-plans.mjs';
import {sceneRequirements,sceneTypes,directionsFor} from './scene-direction.mjs';
import {effectiveNotes,effectiveFacts,factMeta,splitConstraints} from './continuity-state.mjs';
import { decode } from './io.mjs';
import fs from 'node:fs/promises';

const folder='_创作管理/历史/创作线索/';
const invalid=msg=>{throw new AppError('VALIDATION',msg);};
export const topics=['idea','task','relationship','ability','state','knowledge','reader','cause','timeline','location','route','movement','item','hook','term','product','boundary',...sceneTypes];
const name={type:'string',minLength:1,maxLength:160};
const number={type:'number',minimum:0};
const names={type:'array',items:name,maxItems:20};
const firstLearned={type:'boolean',description:'仅用于知识记录。作者明确某章才首次得知时填 true，并用 subject 填知情者。某章已经知道不等于首次得知。'};
export const fields={
  revealChapter:{type:'integer',minimum:1,description:'后章依赖的兑现章号，chapter 是开始生效章号。'},
  writerLimit:{...name,description:'揭晓前给执笔人的限制，不写谜底。'},
  payoff:{...name,description:'到兑现章才交给执笔人的信息。'},
  topic:{...name,description:'一项具体信息的短名，不把后文答案写进名称。不同信息分开登记。'},
  learnedVia:{...name,description:'亲历、转述者、线索或推断过程。'},
  cognition:{...name,enum:['known','inference','bluff','belief','excluded','unclear']},
  sceneNumber:{type:'integer',minimum:1},
  priority:{type:'integer',minimum:0,maximum:3},
  firstLearned,
  type:{...name,enum:topics},subject:name,text:{...name,maxLength:1600},chapter:{type:'integer',minimum:0},
  status:{...name,enum:['open','paused','abandoned','resolved']},reason:name,
  id:name,revision:{type:'integer',minimum:1},dependsOn:names,documentIds:names,aliases:names,
  domain:name,parent:name,from:name,to:name,via:name,condition:name,km:number,hours:number,kmh:number,
  basis:{...name,enum:['fiction','real','unverified']},citation:name
};
const dbPath=w=>folder+w.project.id+'.json';
async function load(w){
  const path=dbPath(w), bytes=await w.store.read(path);
  const db=bytes?JSON.parse(bytes.toString()):{work:w.project.id,rows:[]};
  if(db.work!==w.project.id||!Array.isArray(db.rows))invalid('线索与作品不匹配');
  return {path,db,expectedHash:bytes?hash(bytes):null};
}
export async function constraintsFor(w,chapter,readPinned,focus=''){
  const {db,path,expectedHash}=await load(w);
  const result=splitConstraints(db.rows,chapter);
  for(const r of sceneRequirements(db.rows,chapter,focus)){
    result.writer.push({id:r.id,kind:r.kind,topic:r.topic,rule:r.rule});
    result.reviewer.push(r);
  }
  if(result.writer.length&&await readPinned(path,expectedHash)==null)invalid('后章约束已有变化，请重新取材。');
  return result;
}
export async function sceneNotes(w,chapter,focus,readPinned,sceneNumber,hooks=[],audit={}){
  if(!Number.isInteger(chapter)||chapter<1)return [];
  const {db,path,expectedHash}=await load(w);
  if(!expectedHash)return [];
  const docs=visibleDocuments(w);
  const output=[];
  const candidates=db.rows.filter(row=>!row.sources?.some(s=>!docs.some(d=>d.id===s.id&&d.hash===s.hash)));
  const facts=effectiveFacts(w,chapter-1).map(f=>({...factMeta(f),id:f.id,chapter:f.source_chapter,
    subject:w.project.characters.find(c=>c.id===f.entity_id)?.name,type:({status:'state',item_holder:'item'})[f.field]||f.field}));
  const completeHooks=w.records.filter(r=>r.kind==='hook'&&!r.damaged&&!r.externalPending&&!r.unreviewedExternal&&
    (r.status==='paid_off'&&r.details?.paidOffChapter<chapter||r.status==='abandoned'&&r.details?.introducedChapter<chapter));
  const effective=effectiveNotes(candidates,{chapter,sceneNumber,focus,hooks:[...hooks,...completeHooks],facts});
  audit.older=effective.history.length;
  audit.omitted=effective.omitted;
  const edges=candidates.filter(r=>r.firstLearned&&r.status==='open'&&r.topic&&focus.includes(r.topic)&&
    (r.chapter>chapter||r.chapter===chapter&&(!sceneNumber||!r.sceneNumber||r.sceneNumber>=sceneNumber)));
  for(const row of [...edges,...effective.rows]){
    const later=row.chapter>chapter||row.chapter===chapter&&(!sceneNumber||!row.sceneNumber||row.sceneNumber>=sceneNumber);
    const item={type:row.type,subject:row.subject,topic:row.topic,id:row.id,status:row.status,conflict:row.conflict||undefined,
      ...(row.historical?{scope:'无唯一主题且有更新，原说法仅供追溯，不得当作当前事实'}:{})};
    if(row.sources?.some(s=>!docs.some(d=>d.id===s.id&&d.hash===s.hash)))continue;
    if(later){
      if(!row.firstLearned||!row.topic||!focus.includes(row.topic))continue;
      output.push({...item,limit:row.chapter===chapter&&(!sceneNumber||!row.sceneNumber)?'本章存在首次获知安排，先核对具体时点':'场前未获知，勿提前使用'});
    }else output.push({...item,chapter:row.chapter,scene:row.sceneNumber,cognition:row.cognition,
      via:row.learnedVia,text:row.text.slice(0,220),reason:row.reason});
  }
  if(output.length&&await readPinned(path,expectedHash)==null)invalid('工作笔记发生变化，请重取。');
  return output;
}
export async function recordNotes(w,entries,author,approve,signal){
  if(!entries?.length||entries.length>40)invalid('每批 1 至 40 条工作笔记。');
  const {path,db,expectedHash}=await load(w);
  const docs=visibleDocuments(w), changes=[];
  for(const input of entries){
    if(!topics.includes(input.type)||!input.subject?.trim()||!input.text?.trim())invalid('请给出类别、主题和内容。');
    const old=input.id?db.rows.find(r=>r.id===input.id):null;
    if(input.id&&(!old||old.revision!==input.revision||old.type!==input.type))invalid('请先查看当前线索和版本。');
    const row={status:'open',...old,...input,id:old?.id||uid('note'),revision:(old?.revision||0)+1,
      messageId:author?.id,at:new Date().toISOString()};
    if(row.status==='abandoned'&&!row.reason)invalid('请保留放弃原因。');
    if(sceneTypes.includes(row.type)){
      if(!row.topic||!row.chapter||row.revealChapter&&row.revealChapter<row.chapter)invalid('请指定场所或物件、属性和生效章序。');
      directionsFor([{kind:row.type,instruction:row.text,cue:row.writerLimit}]);
    }
    if(row.type==='boundary'&&(!row.topic||!row.writerLimit||!row.payoff||!Number.isInteger(row.chapter)||row.chapter<1||
      !Number.isInteger(row.revealChapter)||row.revealChapter<row.chapter))invalid('后章约束需要主题、生效章、揭晓章、写前限制和兑现要求。');
    if(row.type==='product'&&(row.documentIds?.length||row.dependsOn?.length))invalid('产品讨论不能挂到小说资料。');
    if(row.type==='route'&&(!row.from||!row.to))invalid('路线需要起点与终点。');
    if(row.firstLearned&&(!['reader','knowledge'].includes(row.type)||row.chapter==null||(row.cognition&&row.cognition!=='known')))invalid('首次得知必须是明确知情，不能把推测或诈问算作获知。');
    if(row.type==='term'&&!row.domain)invalid('术语需要领域。');
    for(const id of row.dependsOn||[]){
      const upstream=db.rows.find(r=>r.id===id);
      if(!upstream||upstream.type==='product'||upstream.id===row.id)invalid('无效依赖。');
      if(row.type==='task'&&row.status==='resolved'&&upstream.status!=='resolved')invalid('前置任务尚未完成。');
    }
    if(row.type==='term'&&row.basis==='real'&&!row.citation)invalid('现实术语请注明出处，未查证时标为 unverified。');
    if(!old || input.documentIds)row.sources=(row.documentIds||[]).map(id=>{
      const d=docs.find(d=>d.id===id);
      if(!d)invalid('没有对应可见资料。');
      return {id,hash:d.hash};
    });
    if(old){
      (db.history??=[]).push(old);
      db.rows[db.rows.indexOf(old)]=row;
    }else db.rows.push(row);
    changes.push(row);
  }
  const byId=new Map(db.rows.map(r=>[r.id,r]));
  if(new Set(changes.map(r=>r.id)).size!==changes.length)invalid('同一项请合并提交。');
  const visiting=new Set(),done=new Set();
  function walk(id){
    if(done.has(id))return;
    if(visiting.has(id))invalid('线索依赖形成循环。');
    visiting.add(id);
    for(const next of byId.get(id).dependsOn||[])walk(next);
    visiting.delete(id);done.add(id);
  }
  db.rows.forEach(r=>walk(r.id));
  const text=JSON.stringify(db);
  if(!await approve('story_record',changes.map(r=>({path:[r.type,r.subject,r.topic,r.type==='boundary'?'生效至第'+r.revealChapter+'章，执笔限制：'+r.writerLimit+'；兑现：'+r.payoff+'；主审真相见下文':'',r.cognition,r.learnedVia,r.priority!=null?'优先级'+r.priority:'',r.sceneNumber?'场次'+r.sceneNumber:'',r.chapter!=null?'第'+r.chapter+'章':'',r.firstLearned?'首次得知':'',r.status,r.text,r.reason,r.domain,r.basis,r.citation,r.parent,r.from,r.to,r.via,r.condition,r.km!=null?r.km+'km':'',r.hours!=null?r.hours+'h':'',r.kmh!=null?r.kmh+'km/h':'',...(r.aliases||[]),...(r.dependsOn||[]).map(id=>byId.get(id).subject),...r.sources.map(s=>docs.find(d=>d.id===s.id)?.path)].filter(Boolean).join(' · ')})),hash(text)))return {status:'denied'};
  return w.exclusive(async()=>{
    signal.throwIfAborted();
    const batch=await w.commit('创作线索与待办',[{path,text,expectedHash}]);
    if((await w.store.read(path))?.toString()!==text)throw new AppError('PARTIAL','写入后回读不一致。');
    return {status:'applied',verification:'verified',batchId:batch.id,notes:changes,canon:false};
  });
}
export async function traceStory(w,{query='',type,chapter=null,domain,offset=0,sceneNumber}) {
  const {db}=await load(w);
  const product=type==='product';
  const docs=visibleDocuments(w);
  const people=product?[]:w.project.characters.filter(c=>c.status!=='merged'&&(!query||[c.id,c.name,...c.aliases].includes(query)));
  const terms=new Set([query,...people.flatMap(c=>[c.id,c.name,...c.aliases])].filter(Boolean));
  const later=r=>chapter!=null&&r.chapter!=null&&(r.chapter>chapter||r.chapter===chapter&&sceneNumber!=null&&r.sceneNumber>sceneNumber);
  const matching=db.rows.filter(r=>(r.type==='product')===product&&!later(r)&&(!['boundary',...sceneTypes].includes(r.type)||type===r.type));
  const closed=new Set(w.records.filter(r=>r.kind==='hook'&&!r.damaged&&!r.externalPending&&['paid_off','abandoned'].includes(r.status)&&
    (chapter==null||r.details?.paidOffChapter<=chapter)).map(r=>r.title));
  const historical=effectiveNotes(matching,{chapter:chapter==null?null:chapter+1,limit:matching.length}).history;
  const older=new Set(historical.map(r=>r.id));
  const rows=matching.map(r=>r.type==='hook'&&closed.has(r.subject)?{...r,status:'resolved',effectiveSource:'正式伏笔已关闭'}:
    older.has(r.id)?{...r,effectiveSource:'已被更新，仅作历史',historical:true}:r);
  if(query&&!product)for(const p of [...rows,...(w.locationMaps?.places||[])]){
    const names=[p.subject||p.name,...(p.aliases||[])].filter(Boolean);
    if(names.includes(query))for(const n of names)terms.add(n);
  }
  const match=v=>!query||[...terms].some(t=>JSON.stringify(v).includes(t));
  const hits=rows.filter(r=>(!type||r.type===type)&&(!domain||r.domain===domain)&&match(r));
  const selected=new Set(hits.map(r=>r.id));
  const evidence=[];
  if(!product&&chapter!=null){
    for(const r of db.rows){
      if(!r.firstLearned||!['reader','knowledge'].includes(r.type)||!later(r)||r.status!=='open'||
          (type&&r.type!==type)||!match(r))continue;
      const earlier=rows.some(n=>n.type===r.type&&n.subject===r.subject&&n.status==='open'&&(!r.topic||n.topic===r.topic)&&(!n.cognition||n.cognition==='known')&&match(n));
      evidence.push({source:'工作笔记的首次知情边界，非定案',id:r.id,subject:r.subject,asOf:chapter,
        conclusion:earlier?'同一对象还有较早的知情记录，请核对是否同一件事':'截至该章尚未首次得知笔记所指事项。未披露后续章节及内容。'});
    }
  }
  let previous;
  do{
    previous=selected.size;
    for(const r of rows)if(r.dependsOn?.some(id=>selected.has(id)))selected.add(r.id);
  }while(previous!==selected.size);
  for(const r of rows.filter(r=>selected.has(r.id)||hits.some(h=>h.dependsOn?.includes(r.id))).sort((a,b)=>(a.chapter??Infinity)-(b.chapter??Infinity))){
    const warnings=[];
    if(r.kmh>0&&r.hours!=null&&r.km>r.hours*r.kmh)warnings.push('按给定速度无法按时抵达');
    if(r.type==='hook'&&r.status==='open'&&!r.historical)warnings.push('伏笔待回收');
    if(r.type==='movement'){
      const routes=rows.filter(n=>n.type==='route'&&n.from===r.from&&n.to===r.to&&n.status==='open'&&
        (n.chapter==null||r.chapter==null||n.chapter<=r.chapter));
      for(const route of routes){
        if(route.condition)warnings.push('通行条件待核：'+route.condition);
        if(r.hours!=null&&route.hours>r.hours&&route.via===r.via)warnings.push('行程短于已记路线耗时');
      }
    }
    if(r.dependsOn?.some(id=>rows.find(n=>n.id===id)?.status!=='resolved'))warnings.push('前置事项需核对');
    if(rows.some(n=>n.id!==r.id&&n.subject===r.subject&&n.type===r.type&&n.chapter===r.chapter&&n.domain===r.domain&&n.status==='open'&&n.text!==r.text))warnings.push('同主题有不同记录，待核对');
    const previousVersions=(db.history||[]).filter(h=>h.id===r.id&&!later(h))
      .map(({revision,status,text,reason,at})=>({revision,status,text,reason,at}));
    evidence.push({source:'工作笔记，非定案',...r,previousVersions,warnings,files:r.sources.map(s=>{
      const d=docs.find(d=>d.id===s.id);return {path:d?.path,changed:d?.hash!==s.hash};
    })});
  }
  if(!product){
    if(query){
      const folder='_创作管理/大纲';
      const files=await fs.readdir(await w.store.resolve(folder),{withFileTypes:true}).catch(e=>{if(e.code!=='ENOENT')throw e;return [];});
      for(const file of files){
        if(!file.isFile()||! /^(?:全书大纲|第[1-9]\d{0,4}(?:卷大纲|章章纲))\.md$/u.test(file.name))continue;
        const num=file.name.match(/^第(\d+)章/u);
        if(num&&chapter!=null&&Number(num[1])>chapter)continue;
        const path=folder+'/'+file.name, bytes=await w.store.read(path);
        if(!bytes)continue;
        const text=decode(bytes).text,i=[...terms].map(t=>text.indexOf(t)).filter(x=>x>=0).sort((a,b)=>a-b)[0];
        if(i!=null)evidence.push({source:'已存规划，非正文事实',path,hash:hash(bytes),excerpt:text.slice(Math.max(0,i-120),i+200)});
      }
      for(const p of stagePlans(w)){
        const nodes=p.nodes.filter(n=>(chapter==null||n.chapter<=chapter)&&match(n.title));
        if(match([p.title,p.description])||nodes.length)evidence.push({source:'阶段计划',id:p.id,title:p.title,nodes});
      }
    }
    for(const fact of effectiveFacts(w,chapter).filter(match))evidence.push({source:'事件',fact,...factMeta(fact)});
    for(const place of (w.locationMaps?.places||[]).filter(match)) evidence.push({source:'地点图',place});
    for(const d of (w.project.bookDecisions||[]).filter(match)) evidence.push({source:'构思',id:d.id,title:d.title,status:d.status,dependsOn:d.dependsOn});
    for(const d of docs){
      if(!query||!d.text||chapter!=null&&d.chapter>chapter)continue;
      const i=[...terms].map(t=>d.text.indexOf(t)).filter(x=>x>=0).sort((a,b)=>a-b)[0];
      if(i!=null)evidence.push({source:'文本提及，时间及是否定案待核',kind:d.kind,id:d.id,path:d.path,hash:d.hash,excerpt:d.text.slice(Math.max(0,i-100),i+190)});
    }
  }
  return {status:'completed',count:evidence.length,evidence:evidence.slice(offset,offset+20),nextOffset:evidence.length>offset+20?offset+20:null,
    note:'按章限制有章号的事实和线索。无章号文字仅供核对。作者、读者和角色知情分别判断，未记录不等于未知。'};
}
