import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './helpers.mjs';
import {Workspace} from '../core/workspace.mjs';
import {GO_BASE,OPENAI_BASE} from '../core/model-connections.mjs';
import {routes} from '../core/exploration.mjs';
import {chapterTools} from '../core/chapter-workshop.mjs';

test('主持和执笔分别保存，跨服务商切换与重开后不串号，已移除时拒绝替代',async t=>{
 const calls=[];
 const f=await fixture('team-setting',{fetcher:async(_,init)=>{
   const req=JSON.parse(init.body);calls.push(req);
   const body=JSON.parse(req.messages[1].content);
   const value=body.original?{text:body.original,reason:'时序清楚',replies:body.findings.map(f=>({id:f.id,reason:'保留'}))}:{text:'岸边停着一只小船。'};
   return Response.json({model:req.model,choices:[{message:{content:JSON.stringify(value)}}],usage:{total_tokens:100}});
 }});
 const w=f.workspace;
 t.after(f.close);
 w.codex={turn:async({modelId,text})=>{
   const p=JSON.parse(text);calls.push({model:modelId});
   return {text:JSON.stringify({points:[],keep:[],summary:'已审',constraints:p.reviewOnly.map(c=>({id:c.id,verdict:'ok',reason:'符合'})),replies:p.machine.map(f=>({id:f.id,reason:'保留'}))})};
 }};
 const ai={enabled:true,baseUrl:GO_BASE,model:'deepseek-v4.1-flash'};
 await w.updateSettings({ai,writingModel:'codex:gpt-6.3-astra'});
 w.goEffortCatalog={efforts:{'gemini-4-argon':['low','high']},expires:Date.now()+60000};
 const key='go:gemini-4-argon';
 await assert.rejects(w.updateSettings({writerChoice:{key,effort:'unknown'}}));
 await w.updateSettings({writerChoice:{key,effort:'high'}});
 await w.updateSettings({ai:{enabled:true,baseUrl:OPENAI_BASE,model:'gpt-6.1-terra',modelList:['gpt-6.3-astra']}});
 assert.equal(w.agentProfile(true).model,'gpt-6.3-astra');
 const list=(await w.writerOptions()).choices;
 assert.ok(list.some(c=>c.key===key)&&list.some(c=>c.key==='openai:gpt-6.3-astra'));
 assert.ok(!list.some(c=>c.ai));
 const run=(extra={},text='试写下一章',approve=async()=>true)=>{
   let fn;
   chapterTools((n,l,d,s,cb)=>{fn=cb},{workspace:w,signal:new AbortController().signal,author:{id:'a',text},task:{id:'task'},
    parent:{profile:w.agentProfile(true),progress(){}},request:approve,mayWrite:()=>true});
   return fn({op:'draft',chapter:3,goal:'试写下一章',...extra});
 };
 const result=await run({writer:'analysis',reviewer:key},'让 Argon 写，你审稿');
 assert.equal(result.status,'candidate');
 assert.deepEqual(calls.map(c=>c.model),['gemini-4-argon','gemini-4-argon','gpt-6.3-astra']);
 assert.equal(calls[0].reasoning_effort,'high');
 assert.equal(calls[1].reasoning_effort,'high');
 const override={writer:'go:deepseek-v4.1-flash',writerRequest:'换人写这段',reviewer:'analysis'};
 await assert.rejects(run(override),/原话/);
 assert.equal((await run(override,'换人写这段',async action=>{
   assert.match(action.files[0].path,/gemini-4-argon → go:deepseek/);
   return false;
 })).status,'denied');
 assert.equal(calls.length,3);
 await run(override,'换人写这段');
 assert.deepEqual(calls.splice(3).map(c=>c.model),['deepseek-v4.1-flash','deepseek-v4.1-flash','gpt-6.3-astra']);
 assert.equal(w.project.settings.writerChoice.key,key);
 await w.updateSettings({writerChoice:{key,effort:null}});
 await w.updateSettings({ai,writingModel:'analysis'});
 await w.updateSettings({ai:{...ai,model:'gemini-4-argon'}});
 await w.selectWritingEffort({...w.agentProfile(true),effort:'high'});
 assert.equal(routes(w).get(key).profile.reasoningEffort,undefined);
 assert.equal(w.agentProfile(true).reasoningEffort,'high');
 await w.updateSettings({writingModel:'codex:gpt-6.3-astra'});
 await w.updateSettings({modelProvider:{action:'remove',id:'go'}});
 assert.ok(!routes(w).has(key));await assert.rejects(run(),/不可用/);
 assert.equal(calls.length,3);
 await w.close();
 const opened=new Workspace(f.root);
 await opened.init();try{
   assert.equal(opened.project.settings.writerChoice.key,key);
   await opened.updateSettings({writerChoice:null});
   assert.equal(opened.project.settings.writerChoice,undefined);
 }finally{await opened.close()}
});
