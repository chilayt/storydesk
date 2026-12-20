import test from 'node:test';
import assert from 'node:assert/strict';
import {searchForWork} from '../core/research-search.mjs';
import {analysisTools} from '../core/fiction-analysis.mjs';
import {setTimeout as sleep} from 'node:timers/promises';
import {fixture,configure,confirmFirst,waitJob,chapterText} from './helpers.mjs';
import {Workspace} from '../core/workspace.mjs';
import {calculate,statistics} from '../core/fiction-analysis.mjs';
import {readWorkspaceMaterial} from '../core/workspace-actions.mjs';
import {publicReading} from '../core/public-reading.mjs';
const yes=async()=>true;
const ok=(s,model='fixture-model')=>Response.json({model,choices:[{message:{content:JSON.stringify({answer:s})}}],usage:{total_tokens:120}});
async function sample(t,fetcher){
  const f=await fixture('explore',{fetcher});
  t.after(f.close);
  const w=f.workspace;
  await configure(w);
  const task=await w.createCreativeTask({kind:'work',title:'雾港',documentId:'outline_work'});
  const doc=w.documents.find(d=>d.chapter===1);
  const args={documentIds:[doc.id],goal:'推演',steps:[{question:'甲'},{question:'乙'},{question:'对照',dependsOn:[1,2],blind:true}]};
  return {f,w,task,doc,args,r:w.exploration};
}
async function idle(r){
  for(let i=0;i<500;i++){
    if(!r.running&&![...r.jobs.values()].some(m=>m.state==='queued'))return;
    await sleep(12);
  }
  assert.fail('未停止');
}
test('明确授权、同一请求去重、独立材料、匿名审阅、原任务隔离',async t=>{
  const inputs=[];
  const {r,task,args}=await sample(t,async (_,opt)=>{
    inputs.push(JSON.parse(JSON.parse(opt.body).messages[1].content));
    return ok('结果'+inputs.length);
  });
  assert.equal((await r.start(task.id,'a',args,async()=>false)).status,'denied');
  await r.register('读者','analysis','关注读者反应',yes);
  args.steps[1].agent='读者';
  const start=await r.start(task.id,'a',args,yes);
  assert.equal((await r.start(task.id,'a',args,yes)).status,'duplicate');
  await idle(r);
  const [job]=r.list(task.id);
  assert.equal(job.state,'completed',job.error);
  assert.equal(job.id,start.job.id);
  assert.equal(job.tokens,360);
  assert.deepEqual(inputs.map(s=>s.prior.length),[0,0,2]);
  assert.equal(inputs[1].role,'关注读者反应');
  assert.equal(inputs[2].prior[0].model,undefined);
  assert.equal(r.list('other').length,0);
});
test('预算不足不发出、模型不符不采纳、前台优先和排队调整',async t=>{
  const calls=[];
  const {r,w,task,args}=await sample(t,async(_,opt)=>{
    calls.push(JSON.parse(JSON.parse(opt.body).messages[1].content).goal);return ok('结果','unexpected');
  });
  w.controllers.set('前台',new AbortController());
  await r.start(task.id,'a',{...args,goal:'限费',maxCost:0.001,pricePerMillion:500},yes);
  const b=await r.start(task.id,'b',{...args,goal:'普通'},yes);
  await r.start(task.id,'c',{...args,goal:'优先'},yes);
  await r.control(task.id,b.job.id,'priority',yes,0);
  await sleep(45);assert.equal(calls.length,0);
  w.controllers.clear();await idle(r);
  assert.deepEqual(calls,['优先','普通']);
  assert.deepEqual(r.list(task.id).map(m=>m.state),['budget','failed','failed']);
  assert.match(r.list(task.id)[1].error,/模型/);
});
test('保存阶段、暂停后重开不自启、只继续余下步骤，原稿改变停写',async t=>{
  const first=Promise.withResolvers(),resume=Promise.withResolvers();
  let calls=0;
  const fetcher=async()=>{calls++;if(calls===1){first.resolve();await resume.promise;}return ok('已完成');};
  const {r,w,task,args,f,doc}=await sample(t,fetcher);
  const {job}=await r.start(task.id,'p',args,yes);
  await first.promise;
  await r.control(task.id,job.id,'pause');
  resume.resolve();await idle(r);
  assert.equal(r.list(task.id)[0].state,'paused');
  await w.close();
  const next=new Workspace(f.root,{fetcher});await next.init();
  try{
    await sleep(60);assert.equal(calls,1);
    await next.exploration.control(task.id,job.id,'resume',yes);
    await idle(next.exploration);assert.equal(calls,3);
    assert.equal(next.exploration.list(task.id)[0].state,'completed');
    await next.exploration.start(task.id,'b',args,yes);
    await f.write(doc.path,'被作者修改');
    await idle(next.exploration);
    assert.equal(next.exploration.list(task.id)[1].state,'stale');
    assert.equal(calls,3);
  }finally{await next.close();}
});
test('委托取得模型连接期间原稿变化，真正发出前暂停',async t=>{
  let calls=0;
  const {r,w,task,args,f,doc}=await sample(t,async()=>{calls++;return ok('不应发出')});
  w.getKey=async()=>{await f.write(doc.path,'取连接期间修改');return ''};
  await r.start(task.id,'changed',args,yes);
  await idle(r);
  assert.equal(r.list(task.id)[0].state,'stale');
  assert.equal(calls,0);
});
test('取消委托不接受迟到结果，部分失败不重跑成功步骤',async t=>{
  let n=0;
  const hold=Promise.withResolvers(),first=Promise.withResolvers();
  const {r,task,args}=await sample(t,async()=>{
    n++;
    if(n===2)throw Error('模拟断线');
    if(n===5){first.resolve();await hold.promise;}
    return ok('意见');
  });
  const {job}=await r.start(task.id,'a',args,yes);await idle(r);
  assert.equal(r.list(task.id)[0].state,'failed');
  await r.control(task.id,job.id,'resume',yes);await idle(r);
  assert.equal(n,4);
  assert.equal(r.list(task.id)[0].steps[0].attempts,1);
  const b=await r.start(task.id,'b',args,yes);
  await first.promise;await r.control(task.id,b.job.id,'cancel');hold.resolve();await idle(r);
  assert.equal(r.list(task.id)[1].state,'cancelled');assert.equal(r.list(task.id)[1].steps[0].text,undefined);
});
test('归档在片段边界让出，前台结束后复用已有成果',async t=>{
  const hold=Promise.withResolvers(),first=Promise.withResolvers(),calls=[];
  const f=await fixture('yield',{fetcher:async(_,opt)=>{
    calls.push(JSON.parse(opt.body).messages[1].content);
    if(calls.length===1){first.resolve();await hold.promise;}
    return Response.json({choices:[{message:{content:'{"events":[]}'}}],usage:{total_tokens:30}});
  }});
  t.after(f.close);const w=f.workspace;await configure(w);
  const d=w.documents.find(d=>d.chapter===1);
  await w.saveDocument({documentId:d.id,expectedHash:d.hash,text:chapterText+'虚构的潮水涨落记录。'.repeat(200)});
  const {job}=await confirmFirst(w);await first.promise;
  const waiting=w.yieldArchiveForChat();hold.resolve();await waiting;
  w.controllers.set('前台',new AbortController());
  await sleep(80);
  assert.equal(calls.length,1);
  assert.equal(w.project.jobs.find(j=>j.id===job.id).status,'queued');
  w.controllers.clear();await w.executeJob(job.id);
  const result=await waitJob(w,job.id);
  assert.equal(result.status,'completed',result.error);
  assert.equal(result.reusedChunks,1);
});
test('统计、计价、静态取材与公开地址限制',async t=>{
  const {f,w}=await sample(t);
  const a=await statistics(w,{words:['阿青']},new AbortController().signal);
  assert.equal(a.files,2);assert.equal(a.chapters[0].counts[0][1],3);
  assert.equal(calculate([{label:'吨',op:'multiply',inputs:[16,7]},{label:'价',op:'multiply',inputs:['吨',20]}]).results[1].value,2240);
  assert.throws(()=>calculate([{label:'例',op:'divide',inputs:[1,0]}]));
  await f.write('网页/船.html','<p>铁船</p><script>不可读</script>');
  const html=await readWorkspaceMaterial(w,{path:'网页/船.html'});
  assert.equal(html.result.excerpt,'铁船');
  await assert.rejects(publicReading('https://127.0.0.1/',0,null,new AbortController().signal));
  await assert.rejects(readWorkspaceMaterial(w,{path:'_创作管理/任务/未授权.pdf'}));
});
test('两份查证原文需逐条匹配，争议只进候选',async t=>{
  const text='Title: 港务局\nURL: https://port.example.com/a\nText: 单船十二吨\nTitle: 地方报纸\nURL: https://news.example.org/b\nText: 单船十六吨';
  const {w}=await sample(t,async()=>Response.json({jsonrpc:'2.0',id:1,result:{content:[{type:'text',text}]}}));
  const signal=new AbortController().signal;
  const web=await searchForWork(w,'船型',undefined,signal);
  const api={};
  analysisTools((name,l,d,p,run)=>{api[name]=run;},{workspace:w,signal,request:yes,mayWrite:()=>true});
  const args={title:'单船载重',claim:'可能使用不同船型',dispute:'载重口径不一致',fiction:'新船载重暂定十吨',
    sources:web.results.map((r,i)=>({id:r.id,quote:r.excerpt,level:i?'二手转述':'原始资料',reason:r.title}))};
  const result=await api.save_source_comparison(args);
  assert.equal(result.domains,2);
  assert.equal(result.canon,false);
  const rows=await w.listResearchCandidates();
  assert.equal(rows.candidates[0].status,'pending');
  args.sources[0].quote='捏造引文';
  await assert.rejects(api.save_source_comparison(args));
});
test('关闭工作区后中断活动请求，重开不恢复收费调用',async t=>{
  const sent=Promise.withResolvers();
  let calls=0;
  const fetcher=async(_,opt)=>{calls++;sent.resolve();await new Promise((_,reject)=>opt.signal.addEventListener('abort',()=>reject(Error('关闭'))));};
  const {w,f,r,task,args}=await sample(t,fetcher);
  await r.start(task.id,'bye',args,yes);
  await sent.promise;await w.close();
  const next=new Workspace(f.root,{fetcher});await next.init();
  try{
    await sleep(50);
    assert.equal(calls,1);
    assert.equal(next.exploration.list(task.id)[0].state,'interrupted');
  }finally{await next.close();}
});
