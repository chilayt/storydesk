import {AppError,hash} from './io.mjs';
import {visibleDocuments} from './workspace-actions.mjs';
import {loadRecording} from './workspace-actions.mjs';
import {selectedWebSources} from './research-search.mjs';
const text={type:'string',minLength:1,maxLength:300};
const array=items=>({type:'array',items,minItems:1,maxItems:40});
const obj=(properties,required=[])=>({type:'object',properties,required,additionalProperties:false});
function reject(message){throw new AppError('VALIDATION',message);}
export function calculate(steps){
  const results=[];
  for(const {label,unit,op,inputs,assumption} of steps){
    const values=inputs.map(v=>typeof v==='number'?v:results.find(r=>r.label===v)?.value);
    if(results.some(r=>r.label===label)||values.some(v=>!Number.isFinite(v))||!values.length)reject('引用必须是已算出的唯一项目名。');
    let value=values[0];
    for(const v of values.slice(1)){
      if(op==='add')value+=v;
      else if(op==='subtract')value-=v;
      else if(op==='multiply')value*=v;
      else if(op==='divide'&&v!==0)value/=v;
      else reject('不支持该运算或除数为零。');
    }
    if(!Number.isFinite(value)||Math.abs(value)>Number.MAX_SAFE_INTEGER)reject('超出安全计算范围。');
    results.push({label,unit,op,inputs,values,value,assumption});
  }
  return {status:'completed',results,scope:'按提供的数字与单位计算，假设和单位换算需核实。'};
}
export async function statistics(w,{from=1,to=99999,documentIds,words=[],offset=0,person},signal){
  if(from>to)reject('请按章序指定范围。');
  const docs=visibleDocuments(w).filter(d=>d.kind!=='attachment'&&(documentIds?documentIds.includes(d.id):d.kind==='chapter'&&d.chapter>=from&&d.chapter<=to))
    .sort((a,b)=>a.chapter-b.chapter);
  if(documentIds&&new Set(documentIds).size!==docs.length)reject('指定资料缺失、隐藏或不属于可见文本。');
  const people=w.project.characters.filter(c=>c.status!=='merged'&&(!person||[c.id,c.name,...c.aliases].includes(person)));
  if(person&&people.length>1)reject('同名人物，请指定人物编号。');
  const chunks=[],freq=new Map(),phrases=new Map(),skipped=[];
  const count=(map,k)=>{if(map.has(k)||map.size<60000)map.set(k,(map.get(k)||0)+1);};
  for(const d of docs){
    signal.throwIfAborted();
    const b=await w.store.read(d.path);
    if(!b||hash(b)!==d.hash){skipped.push(d.path);continue;}
    const body=d.text.replace(/^#{1,6}\s+.*$/gmu,'');
    const chars=body.match(/[\p{L}\p{N}]/gu)?.length||0;
    const sentences=body.split(/[。！？]+/u).map(s=>s.trim()).filter(s=>s.length>1);
    for(const s of sentences)if(s.length>=6&&s.length<150)count(phrases,s);
    for(const part of body.match(/[\p{Script=Han}]+/gu)||[])for(let i=1;i<part.length;i++)count(freq,part.slice(i-1,i+1));
    const mentions=people.filter(c=>[c.name,...c.aliases].some(n=>n&&body.includes(n))).map(c=>c.name);
    chunks.push({documentId:d.id,chapter:d.chapter,path:d.path,hash:d.hash,chars,sentences:sentences.length,
      mean:sentences.length?+(chars/sentences.length).toFixed(1):null,mentions,counts:words.map(word=>[word,body.split(word).length-1])});
  }
  const top=map=>[...map].filter(([,n])=>n>1).sort((a,b)=>b[1]-a[1]).slice(0,20);
  const inScope=new Set(chunks.map(c=>c.documentId));
  const facts=w.visibleFacts(to,{currentOnly:true}).filter(f=>inScope.has(f.source_document_id)&&f.layer==='occurred'&&(!person||people.some(p=>p.id===f.entity_id||p.id===f.value?.otherId)));
  const names=new Map(w.project.characters.map(c=>[c.id,c.name]));
  const links=facts.filter(f=>f.field==='relationship').map(f=>({from:names.get(f.entity_id),to:names.get(f.value.otherId),relation:f.value.type,chapter:f.source_chapter}));
  const timeline=[...new Map(facts.map(f=>[f.eventId,{id:f.eventId,title:f.eventTitle,chapter:f.source_chapter}])).values()].sort((a,b)=>a.chapter-b.chapter);
  const appearances=people.map(c=>({person:c.name,mentioned:chunks.filter(d=>d.mentions.includes(c.name)).map(d=>d.chapter),
    confirmed:[...new Set(facts.filter(f=>f.entity_id===c.id&&f.field==='appearance'&&f.value.type==='onscreen').map(f=>f.source_chapter))]}));
  return {status:skipped.length?'partial':'completed',skipped,files:chunks.length,characters:chunks.reduce((n,r)=>n+r.chars,0),
    chapters:chunks.slice(offset,offset+25),frequentPairs:top(freq),repeatedSentences:top(phrases),appearances:appearances.slice(offset,offset+25),
    relationshipGraph:links.slice(offset,offset+25),timeline:timeline.slice(offset,offset+25),
    nextOffset:Math.max(chunks.length,appearances.length,links.length,timeline.length)>offset+25?offset+25:null,
    scope:'已存正文或指定文本，去掉 Markdown 标题，字母数字按字符计。平均句长以句末标点分隔估算。连续双字仅为候选，最多统计前六万种。提及不等于出场。关系图边和时间线取已归档事件，缺记录不能断言没有。'};
}
export function analysisTools(register,{workspace:w,request,signal,mayWrite}){
  if(w.transcribeRecording)register('transcribe_work_recording','转录本书音视频','作者要求转录本书音视频时提供文件相对路径。单次授权，使用电脑的语音识别组件，短片只提取声音。不能据此声称看过画面。',obj({path:text},['path']),async a=>{
    const first=await loadRecording(w,a.path);
    if(!await request({type:'transcribe',files:[{path:a.path+' · 本机识别，文字交给当前模型'}],signature:first.hash}))return {status:'denied'};
    const next=await loadRecording(w,a.path);
    if(first.hash!==next.hash)reject('录音在授权后已变化，未转录。');
    signal.throwIfAborted();
    const output=await w.transcribeRecording(next.bytes);
    if(!output?.text?.trim())reject('没有可核实的转录文字。');
    return {status:'completed',path:a.path,sourceHash:next.hash,text:output.text,scope:'自动转录，未看画面'};
  });
  const positive={type:'integer',minimum:1};
  register('fiction_math','核算创作数字','复核人口、经营收支、运输距离时间、成本等。按顺序给步骤，inputs 可用数字或前一步 label，列单位和假设。',
    obj({steps:array(obj({label:text,unit:text,assumption:text,inputs:array({anyOf:[{type:'number'},text]}),
      op:{type:'string',enum:['add','subtract','multiply','divide']}},['label','unit','op','inputs','assumption']))},['steps']),a=>calculate(a.steps));
  register('fiction_statistics','统计章节和资料','统计已存正文或指定资料，按章字数、平均句长、高频双字、重复句、指定词、人物提及及确认出场、时间线和关系图边。按 nextOffset 翻页。',
    obj({from:positive,to:positive,documentIds:array(text),person:text,words:array(text),offset:{type:'integer',minimum:0}}),a=>statistics(w,a,signal));
  register('save_source_comparison','保存查证对照','明确要求保留时使用，核对公开搜索返回的 id 和逐字引文。写入资料候选，不确定处保留争议，架空改造单列。',
    obj({title:text,claim:text,dispute:text,fiction:text,sources:array(obj({id:text,quote:text,level:{type:'string',enum:['原始资料','二手转述','待核']},reason:text},['id','quote','level','reason']))},['title','claim','sources']),
    async a=>{
      if(!mayWrite())reject('当前只读。');
      const ids=a.sources.map(r=>r.id);
      const rows=selectedWebSources(w,ids);
      if(rows.length!==ids.length||rows.some((s,i)=>!s.excerpt.includes(a.sources[i].quote)))reject('存在重复来源或引文与搜索回执不一致。');
      const body=[a.claim,...rows.map((s,i)=>a.sources[i].level+' · '+s.domain+' · '+a.sources[i].quote+' · '+a.sources[i].reason),
        '争议：'+(a.dispute||'未说明'),'架空改造：'+(a.fiction||'未采用')].join('\n');
      if(!await request({type:'story_record',files:[{path:a.title+' · '+body}]}))return {status:'denied'};
      return w.exclusive(async()=>{
        signal.throwIfAborted();
        const c=await w.createResearchCandidate({sourceIds:ids,fields:{title:a.title,body,category:'查证对照',nature:'historical'}});
        return {status:'applied',candidateId:c.id,domains:new Set(rows.map(r=>r.domain)).size,canon:false};
      });
    });
}
