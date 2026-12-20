import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {fixture,configure} from './helpers.mjs';
import {boundedChanges,chapterTools,plainDraft,variantOf} from '../core/chapter-workshop.mjs';
import {auditRows,summarizeAudit} from '../core/narrative-audit.mjs';
import {sceneNotes,recordNotes,traceStory} from '../core/story-research.mjs';
import {evaluationSummary,blindDialogue,chapterStatus} from '../core/creative-evaluation.mjs';

test('信息点必须有可定位的前置来源，当前对白与后文不能倒证，漏回不得算完',()=>{
  const span={id:'2',start:12,text:'甲：“门锁坏了。”乙：“可有备用？”'};
  const point={person:'甲',quote:'门锁坏了',claim:'门锁状态',state:'known',reason:'见原句'};
  const doc={id:'d'};
  const byId=new Map([['a',{documentId:'d',start:0,text:'锁芯掉了'}],['b',{documentId:'d',start:55,text:'锁芯掉了'}]]);
  function run(id){
    const p={...point,basis:[{id,quote:'锁芯掉了'}]};
    return auditRows({boundary:[{id:'2',points:[p]}]},[span],doc,byId);
  }
  assert.equal(run('a')[0].points[0].state,'known');
  assert.equal(run('b')[0].points[0].state,'unclear');
  assert.equal(run('fake')[0].points[0].basis.length,0);
  assert.deepEqual(summarizeAudit(run('a')).missing,['2']);
  assert.equal(auditRows({},[span],doc,byId)[0].checked,false);
});
test('同章不同场次，获知位置和知道物品存在分开，产品笔记不入场',async t=>{
  const f=await fixture('scene-notes');t.after(f.close);
  const w=f.workspace,signal=new AbortController().signal;
  const data=[{type:'knowledge',subject:'柳七',chapter:2,sceneNumber:1,topic:'铜印存在',text:'世间有铜印。',cognition:'known'},
    {type:'knowledge',subject:'柳七',chapter:2,sceneNumber:3,topic:'铜印藏处',text:'藏在暗格里。',firstLearned:true,learnedVia:'亲见'},
    {type:'product',subject:'柳七',text:'界面调整'}];
  await recordNotes(w,data,{id:'a'},async()=>true,signal);
  const read=async p=>f.read(p);
  const before=JSON.stringify(await sceneNotes(w,2,'柳七谈铜印藏处',read,2));
  assert.match(before,/场前未获知/);assert.doesNotMatch(before,/暗格|界面/);
  const after=await sceneNotes(w,2,'柳七谈铜印藏处',read,4);
  assert.ok(after.some(a=>a.text?.includes('暗格')));
  const trace=await traceStory(w,{query:'柳七',chapter:2,sceneNumber:2});
  assert.doesNotMatch(JSON.stringify(trace),/暗格|界面/);
  await assert.rejects(recordNotes(w,[{...data[1],cognition:'bluff'}],{id:'b'},async()=>true,signal));
});
test('限定返修拒绝碰保护句、重复原句与非授权替换',()=>{
  const text='船还在等。屋里没人。';
  const fix={before:'屋里没人。',after:'屋里空着。'};
  assert.equal(boundedChanges(text,[fix],[fix.before],['船还在等。']).text,'船还在等。屋里空着。');
  assert.throws(()=>boundedChanges(text,[fix],[],[]));
  assert.throws(()=>boundedChanges(text,[fix],[fix.before],['没人']));
  const long='乔三把门带上，又把门带上。';
  assert.equal(boundedChanges(long,[{before:long,after:'乔三把门带上。'}],[long],['乔三把门带上']).text,'乔三把门带上。');
  assert.throws(()=>boundedChanges(text+text,[fix],[fix.before],[]));
  assert.equal(plainDraft('【第二章·试写初稿】\n船还在等。\n\n【审稿意见】\n建议保留。'),'船还在等。');
});
test('对照实验固定题目，排除前情原文，未变化的技能不能报为有效实验',()=>{
  const source={goal:'过闸',rules:'普通写作',documents:[{text:'暗号'}],continuity:{events:['秘密']}};
  const alt=variantOf(source,'context',[]);
  assert.equal(alt.goal,source.goal);
  assert.doesNotMatch(JSON.stringify(alt),/暗号|秘密/);
  assert.throws(()=>variantOf(source,'skill',[]));
  assert.equal(variantOf(source,'rules',[]).rules,undefined);
  assert.equal(blindDialogue('甲说：“好。”乙答：“明早。”').length,2);
  assert.equal(evaluationSummary([{expected:true,detected:false}]).falsePositiveRate,null);
  assert.equal(evaluationSummary([{expected:true,detected:true},{expected:true,detected:false}]).missRate,.5);
});
test('来源变化和拒绝授权不能出稿。复核失败后只保留阶段版',async t=>{
  const f=await fixture('workshop-scope');t.after(f.close);
  const w=f.workspace;await configure(w);
  const d=w.documents.find(row=>row.chapter===1);
  const args={op:'draft',documentIds:[d.id],chapter:3,goal:'写一个场景'};
  let calls=0;
  w.fetcher=async()=>{calls++;return Response.json({choices:[{message:{content:'{"text":"初稿。"}'}}],usage:{total_tokens:20}});};
  function run(request){
    let fn;
    chapterTools((n,l,p,s,h)=>fn=h,{workspace:w,task:{id:'test'},author:{text:'试写'},parent:{profile:w.agentProfile(true),progress(){}},signal:new AbortController().signal,request,mayWrite:()=>true});
    return fn(args);
  }
  assert.equal((await run(async()=>false)).status,'denied');
  await assert.rejects(run(async()=>{await f.write(d.path,'新版本');return true;}));
  assert.equal(calls,0);
  await f.write(d.path,d.text);
  await assert.rejects(run(async()=>true),/回执/);
  const dir=path.join(f.root,'_创作管理/任务/共写版本');
  const files=await fs.readdir(dir);
  assert.equal(files.length,1);
  const record=JSON.parse(await fs.readFile(path.join(dir,files[0]),'utf8'));
  assert.equal(record.partial,true);assert.equal(record.versions[0].text,'初稿。');
});
