import test from 'node:test';
import assert from 'node:assert/strict';
import {chapterTools} from '../core/chapter-workshop.mjs';
import {latestWorkshop,visibleWorkshops} from '../core/scene-brief.mjs';
import {configure,fixture} from './helpers.mjs';

test('历史初稿被后续复审和改稿遮住时，凭本对话编号复审并局部返修，保留赶路动机',async t=>{
 const target='“我知道你爹病了，可规矩就是规矩。”';
 const after='“我爹病了！”他举起家书。守渡人摇了摇头。';
 const ending='守渡人递给他一盏灯。';
 const original=target+'\n\n'+ending;
 const requirement='要让人知道他为病父赶路，守渡人事先不知病情。';
 const calls=[],actions=[];
 const f=await fixture('linked-workshop',{fetcher:async(url,options)=>{
   const input=JSON.parse(JSON.parse(options.body).messages[1].content);
   calls.push(input);
   const conflict=input.original===original;
   const reply=input.targets?.[0]?.before?{edits:[{before:target,after}]}:
     input.original?{summary:'复核',keep:[ending],points:[],replies:input.machine.map(m=>({id:m.id,reason:'核对'})),
       functions:[{before:target,purpose:'交代赶路是为了病父',anchor:'你爹病了'}],
       constraints:input.reviewOnly.map(c=>({id:c.id,verdict:conflict?'conflict':'ok',quote:conflict?target:after,
         sourceId:'author',sourceQuote:requirement,basisKind:'requirement',reason:'知情时间'})),
       retention:input.functionChanges?.map(c=>({id:c.id,status:'kept',evidence:'我爹病了！',reason:'本人告知来意'}))}
     :{text:original};
   return Response.json({choices:[{message:{content:JSON.stringify(reply)}}],usage:{total_tokens:30}});
 }});
 t.after(f.close);
 const w=f.workspace;await configure(w);
 const history=[];
 const invoke=async(a,{taskId='same',text='只改这句，要保留信和递灯。',approve=true}={})=>{
   let call;
   chapterTools((n,l,d,s,fn)=>call=fn,{workspace:w,task:{id:taskId},author:{id:'author',text},
    parent:{profile:w.agentProfile(true),visibleWorkshops:visibleWorkshops(history),progress(){}},
    request:async action=>{actions.push(action);return approve},signal:new AbortController().signal,mayWrite:()=>true});
   return call(a);
 };
 const draft=await invoke({op:'draft',goal:'夜渡',chapter:3,authorRequirements:[requirement]},{text:requirement});
 const id=draft.id;
 assert.equal(draft.guardResults[0].repairable,true);
 await assert.rejects(invoke({op:'audit',id}),/可见历史/);
 history.push({role:'assistant',workshop:draft});
 assert.equal((await invoke({op:'read',id})).status,'historical');
 await assert.rejects(invoke({op:'revise',id},{taskId:'other'}),/本对话/);
 await assert.rejects(invoke({op:'audit',id,original:'替换稿'}),/候选不符/);
 await assert.rejects(invoke({op:'revise',id,targets:[ending]}),/冲突原句/);
 await assert.rejects(invoke({op:'revise',id,documentIds:['extra']}),/候选不符/);
 assert.equal((await invoke({op:'audit',id},{approve:false})).status,'denied');
 assert.equal(calls.length,2);
 const audit=await invoke({op:'audit',id});
 assert.equal(audit.versions[0].text,original);
 assert.equal(audit.calls.length,1);
 history.push({role:'assistant',workshop:audit});
 assert.equal((await latestWorkshop(w,history,'same')).index[0].id,id);
 const fix=await invoke({op:'revise',id,original,targets:[target],protect:[ending]});
 assert.equal(JSON.parse(actions.at(-1).workshopPreview).original,original);
 assert.equal(fix.versions[0].text,after+'\n\n'+ending);
 assert.equal(fix.needsAuthor,false);
 assert.equal(fix.guardResults.at(-1).quote,'我爹病了！');
 assert.equal(calls.at(-1).functionChanges[0].purpose,'交代赶路是为了病父');
 assert.equal(calls.at(-1).authorMessage,requirement);
 history.push({role:'assistant',workshop:fix});
 assert.equal((await latestWorkshop(w,history,'same')).id,id);
 history[0].hiddenAt='hidden';
 assert.equal(await latestWorkshop(w,history,'same'),undefined);
 await assert.rejects(invoke({op:'read',id}),/可见历史/);
 assert.equal(calls.length,5);
});
