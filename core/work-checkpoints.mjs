import { AppError, decode, hash, uid } from './io.mjs';
import { visibleDocuments, hasAuthorDraft } from './workspace-actions.mjs';
import { eligible } from './material-organization.mjs';
import { posix } from 'node:path';

const prefix = '_创作管理/历史/命名快照/';
const fail = message => { throw new AppError('DAMAGED_SNAPSHOT',message); };
const stamp = data => hash(JSON.stringify(data));
async function version(w,d) {
  const bytes = await w.store.read('_创作管理/历史/文档版本/'+d.id+'/'+d.hash+'.md');
  if (!bytes || hash(bytes)!==d.hash) fail('版本缺失或损坏：'+d.path);
  return decode(bytes).text;
}
async function capture(w) {
  const files=[];
  for (const d of visibleDocuments(w).filter(d=>d.snapshot && d.kind!=='attachment')) {
    const bytes=await w.store.read(d.path);
    if (!bytes || hash(bytes)!==d.hash || await hasAuthorDraft(w,d))
      throw new AppError('CONFLICT','存在手改或未存版本：'+d.path);
    await version(w,d);
    files.push({id:d.id,path:d.path,kind:d.kind,hash:d.hash,restorable:eligible(d)});
  }
  return {work:w.project.id,files,decisions:w.project.bookDecisions||[],characters:w.project.characters.map(({id,name,aliases})=>({id,name,aliases}))};
}
export async function checkpoint(w,args,approve,organize,signal) {
  const {op,name,other,documentId,offset=0}=args;
  const catalog=[];
  for(const b of await w.store.history()){
    if(b.status!=='committed'||b.label!=='命名资料快照') continue;
    const file=b.files.find(f=>f.path.startsWith(prefix));
    if(!file) continue;
    const bytes=await w.store.read(file.path);
    if(!bytes) continue;
    if(hash(bytes)!==file.afterHash) fail('快照清单校验失败');
    const s=JSON.parse(bytes.toString());
    if(s.work!==w.project.id) fail('快照所属作品不匹配');
    catalog.push(s);
  }
  if(op==='list') return {status:'completed',snapshots:catalog.map(s=>({name:s.name,at:s.at,count:s.files.length}))};
  const saved=catalog.find(s=>s.name===name);
  if(op==='save') {
    if(!name?.trim()||saved) throw new AppError('VALIDATION','请指定未使用的快照名。');
    await w.flushAuthorEdits?.();
    const data=await capture(w);
    const signature=stamp([name,data]);
    if(!await approve('save_snapshot',[{path:name+' · '+data.files.length+' 份登记文本、人物与决定清单'}],signature))return {status:'denied'};
    return w.exclusive(async()=>{
      if(signature!==stamp([name,await capture(w)])) throw new AppError('CONFLICT','资料版本变化，请重新确认。');
      const path=prefix+uid('set')+'.json',text=JSON.stringify({...data,name,at:new Date().toISOString()});
      signal.throwIfAborted();
      const batch=await w.commit('命名资料快照',[{path,text,expectedHash:null}]);
      if((await w.store.read(path))?.toString()!==text)fail('快照未核实');
      return {status:'applied',batchId:batch.id,name,verification:'verified',count:data.files.length};
    });
  }
  if(!saved) throw new AppError('NOT_FOUND','没有对应的命名快照。');
  const files=saved.files.filter(d=>!documentId||d.id===documentId);
  if(documentId&&!files.length)throw new AppError('NOT_FOUND','快照中没有这份资料。');
  if(op==='read' && documentId) {
    const text=await version(w,files[0]);
    return {status:'completed',file:files[0],text:text.slice(offset,offset+6000),nextOffset:text.length>offset+6000?offset+6000:null};
  }
  if(op==='verify'||op==='restore') for(const d of files) await version(w,d);
  if(op==='verify')return {status:'completed',verification:'verified',count:files.length};
  if(op==='restore'){
    const actions=[],protectedFiles=[];
    for(const d of files){
      const now=visibleDocuments(w).find(n=>n.id===d.id);
      if(!d.restorable){protectedFiles.push(d.path);continue;}
      if(!now||!eligible(now)) throw new AppError('CONFLICT','有缺失或已受保护的资料，请先处理：'+d.path);
      if(d.path!==now.path)actions.push({op:'move',from:now.path,to:d.path});
      if(d.hash!==now.hash)actions.push({op:'restoreText',from:now.path,original:await version(w,d),expected:now.hash});
      if(d.kind!==now.kind)actions.unshift({op:'classify',from:now.path,kind:d.kind});
    }
    const result=actions.length?await organize(actions,{},args.preview):{status:'unchanged'};
    return {...result,protectedFiles,scope:'仅还原快照内现存普通资料的路径、分类和文字，保留新增资料及作者决定，正式稿另审。'};
  }
  if(op==='compare'){
    const target=other?catalog.find(s=>s.name===other):await capture(w);
    if(!target)throw new AppError('NOT_FOUND','没有目标快照');
    function diff(a,b){
      const byId=new Map(b.map(d=>[d.id,d]));
      return [...a.filter(d=>stamp(d)!==stamp(byId.get(d.id)??null)).map(d=>({before:d,after:byId.get(d.id)})),
        ...b.filter(d=>!a.some(c=>c.id===d.id)).map(after=>({after}))];
    }
    return {status:'completed',files:diff(saved.files,target.files),characters:diff(saved.characters,target.characters),decisions:diff(saved.decisions,target.decisions)};
  }
  return {status:'completed',files,decisions:saved.decisions,characters:saved.characters};
}

export async function auditMaterials(w) {
  const docs=visibleDocuments(w), incoming=new Set(),outgoing=new Set(),groups=new Map();
  const broken=[],empty=[],stale=[],links=[];
  for(const d of docs){
    if(d.kind==='attachment')continue;
    const bytes=await w.store.read(d.path);
    if(!bytes||hash(bytes)!==d.hash){stale.push(d.path);continue;}
    if(!d.text?.trim())empty.push(d.path);
    if(!groups.has(d.hash))groups.set(d.hash,[]);
    groups.get(d.hash).push(d.path);
    for(const match of d.text.matchAll(/\]\(\s*<?([^<>?#)\n]+)(?:[?#][^)]*)?>?\s*\)/gu)){
      if(/^(?:\w+:|\/)/u.test(match[1]))continue;
      let target;
      try{target=posix.normalize(posix.join(posix.dirname(d.path),decodeURIComponent(match[1].trim())));}
      catch { broken.push({from:d.path,href:match[1]});continue; }
      const found=docs.find(f=>f.path.toLowerCase()===target.toLowerCase());
      if(!found)broken.push({from:d.path,target});
      else{incoming.add(found.id);outgoing.add(d.id);links.push({from:d.path,to:found.path});}
    }
  }
  return {status:stale.length?'partial':'completed',empty,stale,links,broken,
    missing:Object.values(w.project.missingDocuments||{}).map(d=>d.path),
    duplicates:[...groups.values()].filter(v=>v.length>1),
    isolated:docs.filter(d=>eligible(d)&&!incoming.has(d.id)&&!outgoing.has(d.id)).map(d=>d.path),
    note:'只统计登记资料内 Markdown 相对链接。未命中也可能是未登记文件。没有链接不代表无剧情依赖，不得据此删除。'};
}
