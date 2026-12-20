import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture,confirmFirst,waitJob,configure,chapterText} from './helpers.mjs';
import {Workspace} from '../core/workspace.mjs';
import {effectiveNotes,checkConstraints,effectiveFacts,channelOf,disputedPassages} from '../core/continuity-state.mjs';
test('上章原句只在同一版本、同一引文区间带出拒绝提示',()=>{
 const d={text:'房客说他亲眼看见嫌疑人。',hash:'saved',id:'test',chapter:6};
 const project={proposals:[{status:'rejected',fact:{evidence:d.text,start:0,end:d.text.length,source_document_id:d.id,source_hash:'saved'}}]};
 const run=()=>disputedPassages(project,[d],[{id:'test',start:3,end:7}]);
 assert.equal(run()[0].quote,d.text.slice(3,7));
 d.hash='other';assert.equal(run().length,0);
});
import {recordNotes,sceneNotes,traceStory} from '../core/story-research.mjs';
import {createBrief} from '../core/chapter-workshop.mjs';
import {validateExtraction} from '../core/analysis.mjs';
import {chapterTools} from '../core/chapter-workshop.mjs';
const signal=new AbortController().signal;
const approve=async()=>true;

test('工业和现代题材：先归并再限量；旧章可追溯，关闭的伏笔不混入待办',()=>{
 const rows=Array.from({length:13},(_,i)=>({id:String(i),status:'open',type:'state',subject:'甲厂',text:'库存'+i,topic:'库存',chapter:i+1}));
 rows.push({id:'a',status:'open',type:'item',subject:'紧固件',chapter:12},{id:'b',status:'open',type:'hook',subject:'缺页',chapter:13});
 const scope={chapter:14,hooks:[{title:'缺页',status:'paid_off'}]};
 const result=effectiveNotes(rows,scope);
 assert.deepEqual(result.rows.map(r=>r.id),['12','a']);
 assert.deepEqual(effectiveNotes([...rows].reverse(),scope).rows,result.rows);
 assert.equal(effectiveNotes(rows,{chapter:8}).rows[0].text,'库存6');
 const many=rows.map((r,i)=>({...r,topic:'项目'+i}));
 assert.equal(effectiveNotes(many,scope).omitted.length,6);
 assert.equal(effectiveNotes(many,scope).rows[0].chapter,13);
});
test('未来题材：到达揭晓章前，写手不看谜底；主审漏答和伪造引文均不能通过',async t=>{
 const f=await fixture('airlock');t.after(f.close);
 const w=f.workspace;
 const row={subject:'外舱门',topic:'访客身份',type:'boundary',chapter:2,revealChapter:5,writerLimit:'不得揭开来者身份',payoff:'读出胸牌',text:'来客真名为桑冬'};
 await recordNotes(w,[row],{id:'test'},approve,signal);
 const {payload,reviewOnly}=await createBrief(w,{chapter:3,op:'draft',goal:'夜班工人追问来客'});
 assert.match(JSON.stringify(payload),/不得揭开/);
 assert.doesNotMatch(JSON.stringify(payload),/桑冬|读出胸牌/);
 assert.match(JSON.stringify(reviewOnly),/桑冬/);
 assert.match(JSON.stringify((await createBrief(w,{chapter:5,op:'draft',goal:'当值者开门'})).payload),/读出胸牌/);
 assert.throws(()=>checkConstraints({},reviewOnly,'正文'));
 assert.throws(()=>checkConstraints({constraints:[{id:reviewOnly[0].id,verdict:'conflict',quote:'虚构',reason:'提前'}]},reviewOnly,'正文'));
 assert.doesNotMatch(JSON.stringify(await traceStory(w,{query:'外舱门'})),/桑冬/);
});
test('不把转述、诈问和误信入档成事实，读者认知和说话意图分开',()=>{
 const snap={text:chapterText,document:{chapter:1,id:'d',hash:'a'},characters:[{id:'x',name:'阿青'}],locks:[],approval:{start:0,end:chapterText.length}};
 for(const channel of ['report','bluff','belief','inference','reader','unknown']){
   const result=validateExtraction([{title:'消息',facts:[{entity_id:'x',value:'明日去北城',field:'knowledge',layer:'occurred',certainty:'explicit',channel,evidence:'阿青说：“明日去北城。”'}]}],snap);
   assert.equal(result[0].facts[0].layer,'belief');
   assert.equal(result[0].facts[0].channel,channel);
 }
});
test('订阅归档进入正式任务，作者核准后重开直接读到原文，不需要手工记笔记',async t=>{
 let calls=0;
 const f=await fixture('archive-route',{reviewWithNeon:async(text,{beforePrompt})=>{
   calls++;await beforePrompt();
   const data=JSON.parse(text.slice(text.lastIndexOf('\n')+1));
   const person=data.characters.find(c=>c.name==='阿青');
   return {status:'completed',text:JSON.stringify({events:[{title:'渡口相遇',summary:'阿青在渡口遇见沈舟',layer:'occurred',evidence:'阿青在渡口遇见沈舟。',
     facts:[{entity_id:person.id,field:'knowledge',value:'渡口见过沈舟',topic:'行踪',channel:'world',layer:'occurred',certainty:'explicit',evidence:'阿青在渡口遇见沈舟。'}]}]})};
 }});
 let w=f.workspace;t.after(()=>w.close());
 const d=w.documents.find(d=>d.chapter===1);
 await w.checksFor({documentId:d.id});
 const params={documentId:d.id,sourceHash:d.hash,archiveChannel:'neon'};
 const {job}=await w.confirmRevision(params);
 const ready=await waitJob(w,job.id);
 assert.equal(ready.status,'partial',ready.error);
 const item=w.project.chapterReviews.find(r=>r.jobId===job.id);
 await w.decideChapterReview({id:item.id,expectedRevision:item.revision,accept:true,title:item.title,summary:item.event.summary,layer:item.event.editorial_layer});
 const p=w.project.proposals.find(x=>x.jobId===job.id);
 await w.resolveProposal({proposalId:p.id,expectedRevision:p.revision,resolution:'accept'});
 await w.confirmRevision(params);assert.equal(calls,1);
 await w.close();w=new Workspace(f.root);await w.init();
 const {brief}=await createBrief(w,{chapter:2,op:'draft',goal:'阿青问沈舟渡口的事'});
 assert.equal(brief.previousEnding.excerpt,chapterText);
 assert.match(JSON.stringify(brief.continuity.characters),/渡口见过沈舟/);
});
test('没有归档授权不回退外发，空回执只报失败',async t=>{
 let calls=0;
 const f=await fixture('archive-deny',{reviewWithNeon:async()=>{calls++;return {status:'completed',text:''}}});t.after(f.close);
 const w=f.workspace;
 const {job}=await confirmFirst(w);assert.equal(job.status,'waiting_config');assert.equal(calls,0);
 const d=w.documents.find(d=>d.chapter===2);await w.checksFor({documentId:d.id});
 const result=await w.confirmRevision({documentId:d.id,sourceHash:d.hash,archiveChannel:'neon'});
 assert.equal((await waitJob(w,result.job.id)).status,'failed');
 assert.equal(calls,1);assert.equal(w.events.length,0);
});
test('跨题材的已结事项、道具转移、角色误信、对外诈问与读者独知不串层',async t=>{
 const f=await fixture('station');t.after(f.close);
 const w=f.workspace;
 const rows=[
   {type:'state',subject:'站长',topic:'电费',text:'尚未结清',chapter:10},
   {type:'state',subject:'站长',topic:'电费',text:'分摊结清',chapter:12},
   {type:'item',subject:'门卡',text:'原件交研究员',chapter:13},
   {type:'hook',subject:'信号灯',text:'灯色有异',chapter:10},
   ...Array.from({length:15},(_,i)=>({type:'knowledge',topic:'厂房'+i,subject:'站长',text:'旧信息'+i,chapter:1}))
 ];
 await recordNotes(w,rows,{id:'authority'},approve,signal);
 const focus='站长检查电费、信号灯、门卡';
 const audit={};
 const notes=await sceneNotes(w,14,focus,p=>f.read(p),null,[{title:'信号灯',status:'paid_off'}],audit);
 assert.ok(notes.some(n=>n.text==='分摊结清'));
 assert.ok(!notes.some(n=>n.text==='尚未结清'||n.subject==='信号灯'));
 assert.ok(notes.some(n=>n.type==='item')&&audit.omitted.length>0);
 assert.ok((await sceneNotes(w,11,focus,p=>f.read(p))).some(n=>n.text==='尚未结清'));
 const facts=['inference','world','reader','bluff'].map((channel,i)=>({entity_id:'a',field:'knowledge',topic:'身份',layer:i===1?'occurred':'belief',channel,source_chapter:i+1}));
 const current=effectiveFacts({project:w.project,visibleFacts:()=>facts},4);
 assert.deepEqual(current.map(channelOf).sort(),['bluff','reader','world']);
});
test('退回重开不丢作者真相，其他书和写手包都不可见；缺失回执拦截',async t=>{
 const f=await fixture('harbor');const other=await fixture('another');
 t.after(other.close);let w=f.workspace;t.after(()=>w.close());
 const note={type:'boundary',chapter:3,revealChapter:7,subject:'林工',topic:'零件去向',text:'流入展厅',writerLimit:'只可推测',payoff:'签收单入场'};
 await recordNotes(w,[note],{id:'n'},approve,signal);
 await w.close();w=new Workspace(f.root);await w.init();
 const a={op:'draft',goal:'林工查零件',chapter:4};
 const x=await createBrief(w,a);
 assert.equal(x.reviewOnly.length,1);
 assert.doesNotMatch(JSON.stringify(x.payload),/流入展厅/);
 assert.equal((await createBrief(other.workspace,a)).reviewOnly.length,0);
 const check={id:x.reviewOnly[0].id,reason:'说漏了',quote:'零件在展厅',verdict:'conflict'};
 assert.equal(checkConstraints({constraints:[check]},x.reviewOnly,'零件在展厅')[0].verdict,'conflict');
 assert.throws(()=>checkConstraints({constraints:[check,check]},x.reviewOnly,'零件在展厅'));
});
test('已等待配置的旧章节可经明确授权重启，取消授权前不外发',async t=>{
 let calls=0;
 const f=await fixture('backfill',{reviewWithNeon:async()=>{calls++;return {status:'completed',text:'{"events":[]}'}}});t.after(f.close);
 const w=f.workspace,{job}=await confirmFirst(w);
 assert.equal(calls,0);
 await w.restartJob({jobId:job.id,archiveChannel:'neon'});
 assert.equal((await waitJob(w,job.id)).status,'completed');
 assert.equal(calls,1);
});
test('写手只见当前边界；主审先拦截，原对话仅返修定位句并重新核对',async t=>{
 let request,stage=0;
 const f=await fixture('nonfictional-scope',{fetcher:async(_,args)=>{
   const body=JSON.parse(args.body);
   const input=JSON.parse(body.messages[1].content);
   request.push(input);
   const answer=[{text:'甲说：“开工了。”\n\n他掩上门。'},
     {constraints:[],keep:['他掩上门。'],points:[],replies:[],summary:'提前透露',
       functions:[{before:'开工了。',anchor:'开工',purpose:'把话题引向开工，不把未核实的信息说死。'}]},
     {edits:[{before:'开工了。',after:'要开工么？'}]},
     {constraints:[],keep:['他掩上门。'],points:[],replies:[],summary:'试探成立',
       retention:[{id:'function-1',status:'kept',evidence:'要开工么？',reason:'仍有开工这一话题和试探目的。'}]}][stage++];
   if(answer.constraints)answer.constraints=input.reviewOnly.map(c=>({id:c.id,verdict:stage===2?'conflict':'ok',quote:stage===2?'开工了。':'要开工么？',reason:'看知情顺序'}));
   return Response.json({choices:[{message:{content:JSON.stringify(answer)}}],usage:{total_tokens:10}});
 }});
 t.after(f.close);const w=f.workspace;await configure(w);request=[];
 await recordNotes(w,[{subject:'机器',topic:'生产',type:'boundary',chapter:1,revealChapter:6,text:'六月投产',writerLimit:'不能断定',payoff:'开工'}],{id:'a'},approve,signal);
 const invoke=(input,taskId='t')=>{
   let run;
   chapterTools((name,label,desc,schema,fn)=>run=fn,{workspace:w,task:{id:taskId},author:{id:'a',text:'试写'},request:approve,mayWrite:()=>true,signal,parent:{profile:w.agentProfile(true),progress(){}}});
   return run(input);
 };
 const original=await invoke({chapter:2,goal:'工厂',op:'draft'});
 assert.equal(original.needsAuthor,true);
 const args={op:'repair_conflicts',id:original.id};
 await assert.rejects(invoke(args,'other'));
 await assert.rejects(invoke({...args,targets:['他掩上门。']}),/冲突原句不符/);
 await assert.rejects(invoke({...args,protect:['这里没有这句话']}),/保护句/);
 const result=await invoke({...args,targets:['开工了。'],protect:['他掩上门。'],repairNote:'只让他说出怀疑。'});
 assert.deepEqual(request[2].revisionGoals,['只让他说出怀疑。']);
 assert.equal(request[2].functions[0].anchor,'开工');
 assert.equal(request[3].functionChanges[0].after,'要开工么？');
 assert.equal(result.guardResults.at(-1).verdict,'ok');
 assert.ok(request[2].protect.includes('他掩上门。'));
 assert.equal(request[3].followup,'试写');
 assert.equal(result.needsAuthor,false);
 assert.equal(result.versions[0].text,'甲说：“要开工么？”\n\n他掩上门。');
 assert.deepEqual(request.map(x=>JSON.stringify(x).includes('六月投产')),[false,true,false,true]);
});
test('同件物品移交后不再同时归两个持有人，未兑现的计划和完成记录按时点切换',()=>{
 const chain=[
   {entity_id:'x',field:'item_holder',layer:'occurred',channel:'world',source_chapter:1,topic:'扳手'},
   {entity_id:'y',field:'item_holder',layer:'occurred',channel:'world',source_chapter:2,topic:'扳手'},
   {entity_id:'y',field:'status',layer:'occurred',channel:'world',source_chapter:1,topic:'运输费',value:'待议'},
   {entity_id:'y',field:'status',layer:'plan',channel:'plan',source_chapter:2,topic:'运输费',value:'月底付'},
   {entity_id:'y',field:'status',layer:'occurred',channel:'world',source_chapter:3,topic:'运输费',value:'已支付'}
 ];
 const w={project:{jobs:[],approvals:[]},visibleFacts:cutoff=>chain.filter(f=>f.source_chapter<=cutoff)};
 const current=n=>effectiveFacts(w,n).filter(r=>!r.historical);
 assert.equal(current(1).find(r=>r.field==='item_holder').entity_id,'x');
 assert.deepEqual(current(2).filter(r=>r.field==='item_holder').map(r=>r.entity_id),['y']);
 assert.deepEqual(current(2).filter(r=>r.field==='status').map(r=>r.value),['月底付']);
 assert.deepEqual(current(3).filter(r=>r.field==='status').map(r=>r.value),['已支付']);
});
test('拒绝归档渠道串换；已授权的旧任务才可以选择新通路',async t=>{
 const f=await fixture('selected-model');t.after(f.close);
 const w=f.workspace;const {job}=await confirmFirst(w);
 for(const archiveChannel of ['local-program','neon','codex']){
   await assert.rejects(w.restartJob({jobId:job.id,archiveChannel}),{code:'AI_CONFIG'});
 }
 assert.equal(w.project.jobs[0].status,'waiting_config');
 assert.equal(w.project.jobs[0].archiveChannel,undefined);
});
