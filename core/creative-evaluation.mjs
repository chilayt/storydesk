import {AppError,hash,uid,stamp} from './io.mjs';
import {visibleDocuments,workspaceFile,hasAuthorDraft} from './workspace-actions.mjs';
import {bookDecisionView} from './book-decisions.mjs';
import {traceStory} from './story-research.mjs';
import {stagePlans} from './stage-plans.mjs';
import {randomInt} from 'node:crypto';
import craftCases from './craft-cases.json' with {type:'json'};
import guides from './creative-guides.json' with {type:'json'};

const fail=message=>{throw new AppError('VALIDATION',message);};
const str={type:'string',minLength:1,maxLength:700};
const obj=(properties,required=[])=>({type:'object',properties,required,additionalProperties:false});
export function evaluationSummary(cases){
  const positives=cases.filter(c=>c.expected), negatives=cases.filter(c=>!c.expected);
  const misses=positives.filter(c=>!c.detected),falseAlarms=negatives.filter(c=>c.detected);
  return {samples:cases.length,positives:positives.length,negatives:negatives.length,misses:misses.length,
    falseAlarms:falseAlarms.length,missRate:positives.length?misses.length/positives.length:null,
    falsePositiveRate:negatives.length?falseAlarms.length/negatives.length:null};
}
export function chapterStatus(w){
  const docs=visibleDocuments(w).filter(d=>d.kind==='chapter');
  const approvals=w.project.approvals.filter(a=>a.status==='active'&&a.author==='作者'&&a.kind==='prose'&&!a.sceneId);
  const chapters=docs.map(d=>{
    const selected=approvals.find(a=>a.documentId===d.id&&a.sourceHash===d.hash);
    const job=selected&&w.project.jobs.find(j=>j.approvalId===selected.id);
    return {chapter:d.chapter,id:d.id,title:d.title,hash:d.hash,approvalId:selected?.id,
      archive:job?.status||'未找到',pending:job?.pending,events:w.events.filter(e=>e.approval_id===selected?.id&&selected&&!e.stale&&!e.withdrawn).length,
      issue:!selected?'当前文件未确认':!job?'未归档':job.status!=='completed'||job.pending?'归档待核':null};
  }).sort((a,b)=>a.chapter-b.chapter);
  return chapters;
}
export function blindDialogue(text){
  const rows=[...text.matchAll(/“([^”\n]+)”|「([^」\n]+)」/gu)].map(m=>({start:m.index,text:m[1]||m[2]}));
  for(let i=rows.length-1;i>0;i--){const j=randomInt(i+1);[rows[i],rows[j]]=[rows[j],rows[i]];}
  return rows.slice(0,40).map((r,i)=>({...r,label:i+1}));
}
export function evaluationTools(register,{workspace:w,task,signal,request,mayWrite,author}){
  register('craft_reference','查写作判例和创作方法','查询内置规则、适用条件、例外、正反判例和创作技能步骤。判例不能代替本书原文。',obj({query:str}),({query})=>{
    const matches=item=>!query||JSON.stringify(item).includes(query);
    return {status:'completed',cases:craftCases.filter(matches),methods:guides.filter(matches)};
  });
  const samples=new Map();
  register('work_overview','本书进度与前提核对','汇总当前作品可见正文章序、版本及归档缺口。按章列计划、阻塞项、已就绪的暂缓事项与决定变更影响。不是联网查云盘。',
    obj({chapter:{type:'integer',minimum:1},offset:{type:'integer',minimum:0}}),async({chapter,offset=0})=>{
      const chapters=chapterStatus(w);
      const notes=[];
      for(let i=0;i<5000;i+=20){
        const page=await traceStory(w,{type:'task',chapter,offset:i});
        notes.push(...page.evidence.filter(e=>e.type==='task'));
        if(!page.nextOffset||page.evidence.some(e=>!e.type))break;
      }
      const active=notes.filter(n=>['paused','open'].includes(n.status)).sort((a,b)=>(b.priority??0)-(a.priority??0));
      const decisions=bookDecisionView(w).filter(d=>d.review.length);
      const selected=chapters.filter(d=>!chapter||d.chapter===chapter);
      return {status:'completed',total:chapters.length,confirmed:chapters.filter(c=>c.approvalId).length,unresolved:selected.filter(c=>c.issue).length,
        chapters:selected.slice(offset,offset+25),pending:active.slice(offset,offset+25).map(n=>({id:n.id,revision:n.revision,title:n.subject,
          status:n.status,reason:n.reason,priority:n.priority,blocked:n.warnings,canReconsider:n.status==='paused'&&!!n.dependsOn?.length&&!n.warnings.length})),
        review:decisions.slice(offset,offset+25),plans:stagePlans(w,chapter).slice(offset,offset+25).map(s=>({title:s.title,nodes:s.nodes})),
        nextOffset:Math.max(active.length,selected.length,decisions.length,stagePlans(w,chapter).length)>offset+25?offset+25:null};
    });
  register('dialogue_test','隐去说话人核对','指定稿件并打乱直接引语。先仅根据语气辨认人物，给出判断，之后带 sampleId 回查原句及说话上下文，不能据此自动定案。',
    obj({documentId:str,sampleId:str}),async({documentId,sampleId})=>{
      const sample=samples.get(sampleId);
      const d=workspaceFile(w,sample?.id||documentId);
      if(!d?.text||sampleId&&!sample||sample&&d.hash!==sample.hash)fail('请先选定当前可见文稿并创建本轮样本。');
      const bytes=await w.store.read(d.path);
      if(!bytes||hash(bytes)!==d.hash||await hasAuthorDraft(w,d))fail('请先核对最新稿件。');
      if(sample)return {status:'matched',rows:sample.rows.map(r=>({label:r.label,text:r.text,start:r.start,context:d.text.slice(Math.max(0,r.start-85),r.start+r.text.length+70)}))};
      const id=uid('voices'),rows=blindDialogue(d.text);
      samples.set(id,{id:d.id,hash:d.hash,rows});
      return {status:'sample',sampleId:id,rows:rows.map(({label,text})=>({label,text}))};
    });
  const example=obj({quote:str,rule:str,expected:{type:'boolean'},decision:str,reason:str,change:str,regression:{type:'boolean'}},
    ['quote','rule','expected','decision','reason']);
  register('review_retrospective','按作者判例复盘','只按作者提供的已标注原句核算。expected 是该句应否标疑。decision 给作者原话，reason 解释缺少上下文、误判、规则不清等。仅在作者要求记录时 save=true，保存复盘不改规则或原稿。',
    obj({documentId:str,cases:{type:'array',items:example,minItems:1,maxItems:40},save:{type:'boolean'}},['documentId','cases']),async a=>{
      const d=workspaceFile(w,a.documentId);
      if(!d?.text||await hasAuthorDraft(w,d))fail('请先选定已保存稿件。');
      const report=await w.getManuscriptReport({documentId:d.id});
      if(!report||report.stale||report.sourceHash!==d.hash)fail('需先核对当前保存版本。');
      const examples=a.cases.map(c=>{
        const pos=d.text.indexOf(c.quote);
        if(!author.text.includes(c.decision)||pos<0||d.text.lastIndexOf(c.quote)!==pos)fail('作者裁定或原句不唯一，请给出本轮原话与完整原句。');
        const hits=report.issues.filter(i=>i.start!=null&&i.start<pos+c.quote.length&&i.end>pos);
        const span=report.coverage.find(s=>s.start<=pos&&s.end>=pos+c.quote.length);
        return {...c,position:pos,detected:hits.length>0,machine:hits.some(i=>i.origin==='machine'),ai:hits.some(i=>i.origin==='ai'),
          checked:span?.checked||[],targets:hits.map(i=>({id:i.id,message:i.message,category:i.category}))};
      });
      const record={id:uid('evaluation'),work:w.project.id,task:task.id,authorId:author.id,reportId:report.id,sourceHash:d.hash,
        documentId:d.id,model:report.model,ruleHash:report.ruleHash,created:stamp(),examples,metrics:evaluationSummary(examples),
        scope:'限本次明确标注的唯一原句，按疑点位置重叠统计，不能当作全书或单条规则命中率。没有核对回执不代表已通过。'};
      if(!a.save||!mayWrite())return {status:'preview',record};
      if(!await request({type:'story_record',files:examples.map(c=>({path:c.rule+' · '+c.quote+' · '+c.decision}))}))return {status:'denied'};
      return w.exclusive(async()=>{
        signal.throwIfAborted();
        const fresh=await w.getManuscriptReport({documentId:d.id});
        if(fresh?.id!==report.id||fresh.stale)fail('复盘依据已改变。');
        const path='_创作管理/历史/写作复盘/'+record.id+'.json';
        const text=JSON.stringify(record);
        await w.store.batch('保存作者复盘',[{path,text,expectedHash:null}]);
        if((await w.store.read(path))?.toString()!==text)fail('复盘写入待核对。');
        return {status:'applied',record};
      });
    });
}
