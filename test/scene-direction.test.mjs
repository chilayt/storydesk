import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture,configure} from './helpers.mjs';
import {writerPacket,directionsFor,findEchoes,sceneRequirements} from '../core/scene-direction.mjs';
import {questionsAt,aggregateQuestions,updateQuestions} from '../core/hook-questions.mjs';
import {chapterTools} from '../core/chapter-workshop.mjs';
import {recordNotes} from '../core/story-research.mjs';
import {adjudicate,evidenceFor,fullQuote} from '../core/workshop-evidence.mjs';
const rule='软垫只能防止刮伤，不能替代承重装置。';
const cue='工人先挂上吊索，随后往棱角塞软垫。';
const directions=[{kind:'physics',instruction:rule,cue}];
test('工业动作：幕后原句从目标、固定事项和章纲隔离，原始材料不被改写',()=>{
 const reviews=directionsFor(directions);
 const source={goal:'工人装货。'+rule,fixed:[rule],outlines:[{excerpt:rule}]};
 const safe=writerPacket(source,reviews);
 assert.equal(source.fixed[0],rule);
 assert.doesNotMatch(JSON.stringify(safe),/承重装置/);
 assert.ok(safe.goal.includes(cue));
 assert.throws(()=>writerPacket({documents:[{text:rule}]},reviews));
 assert.throws(()=>directionsFor([{...directions[0],cue:rule}]));
 assert.throws(()=>directionsFor(directions,[rule]));
});
test('近似复述仅提示，原话保护和独立对白不误报',()=>{
 const txt='他说：“软垫只能防止刮伤，可不能替代承重装置！”';
 const echoes=findEchoes(txt,[rule]);
 assert.equal(echoes.length,1);assert.equal(echoes[0].severity,'review');
 assert.equal(txt.slice(echoes[0].start,echoes[0].end),echoes[0].quote);
 assert.deepEqual(findEchoes(txt,[rule],[txt]),[]);
 assert.deepEqual(findEchoes('“停！人还没下来！”',[rule]),[]);
});
test('跨章路线：旧事实不提前失效，同章矛盾阻止直接选择，撤销不让旧值复活',()=>{
 const a={subject:'岬角',topic:'桥',chapter:3,type:'space',status:'open',text:'桥断了',writerLimit:'绕行北坡'};
 const b={...a,chapter:6,text:'桥已修好',writerLimit:'马车过桥'};
 assert.equal(sceneRequirements([b,a],5,'岬角')[0].truth,a.text);
 assert.equal(sceneRequirements([b,a],6,'岬角')[0].truth,b.text);
 assert.deepEqual(sceneRequirements([a,{...b,status:'resolved'}],7,'岬角'),[]);
 assert.throws(()=>sceneRequirements([b,{...a,chapter:6}],6,'岬角'));
});
test('同一谜案按子问题分开核对，拒绝无据结案、重名和错用编号',()=>{
 const q={id:'who',question:'谁先到？',status:'introduced'};
 const details={questions:[q,{...q,id:'why',question:'为何来？'}]};
 const updates=updateQuestions(details,[{...q,status:'paid_off',quote:'守夜人先到'}],3,'守夜人先到。');
 details.chapterUpdates=[{chapter:3,at:'1',questionChanges:updates}];
 assert.equal(aggregateQuestions(questionsAt(details,4),'paid_off'),'progressing');
 assert.deepEqual(questionsAt(details,3).map(q=>q.status),['introduced','introduced']);
 assert.deepEqual(questionsAt(details,4).map(q=>q.status),['paid_off','introduced']);
 const second=updateQuestions(details,[{...details.questions[1],status:'paid_off',quote:'去接女儿'}],5,'去接女儿。');
 details.chapterUpdates.push({chapter:5,at:'2',questionChanges:second});
 assert.equal(aggregateQuestions(questionsAt(details,6),'progressing'),'paid_off');
 assert.throws(()=>updateQuestions(details,[{...q,id:'wrong',quote:'无人'}],6,'无人'));
 assert.throws(()=>updateQuestions(details,[{...q,quote:'无人'}],6,'无人'));
 assert.throws(()=>updateQuestions({},[{...q,id:null,quote:'无人'},{...q,id:null,quote:'无人'}],6,'无人'));
});
test('执笔端未收到幕后原句，照搬台词触发独立主审和原句返修范围',async t=>{
 const requests=[];
 const f=await fixture('direction-leak',{fetcher:async(_,o)=>{
   const prompt=JSON.parse(JSON.parse(o.body).messages[1].content);
   requests.push(prompt);
   const result=prompt.original?{summary:'需改',points:[],keep:[],
     constraints:prompt.reviewOnly.map(c=>({id:c.id,verdict:'conflict',quote:prompt.original,reason:'在转述幕后说明',sourceId:'author',sourceQuote:rule,basisKind:'requirement'})),
     replies:prompt.machine.map(e=>({id:e.id,reason:'确认'}))}:{text:'他说：“'+rule+'”'};
   return Response.json({choices:[{message:{content:JSON.stringify(result)}}],usage:{total_tokens:30}});
 }});
 t.after(f.close);
 const w=f.workspace;await configure(w);
 let run;
 chapterTools((n,l,d,s,fn)=>run=fn,{workspace:w,signal:new AbortController().signal,author:{id:'a',text:'装货。'+rule},task:{id:'t'},
   parent:{profile:w.agentProfile(true),progress(){}},request:async()=>true,mayWrite:()=>true});
 const r=await run({chapter:4,goal:'写一场装货。'+rule,op:'draft',directions});
 assert.ok(!JSON.stringify(requests[0]).includes(rule));
 assert.equal(requests[1].reviewOnly[0].truth,rule);
 assert.equal(r.versions[0].gate.echoes.length,1);
 assert.equal(r.needsAuthor,true);
 assert.ok(r.guardResults.some(g=>g.id.startsWith('echo-')&&g.verdict==='conflict'));
});
test('完整原句、事实、推演分开，不能把可选方式变成硬要求',()=>{
 const message='不要写倒叙。结尾只用一个动作，也可以让钟响。';
 const doc={id:'clock',text:'钟摆昨夜已卸下。',hash:'v1'};
 const e=evidenceFor({message,documents:[doc],known:[],requirements:['要写倒叙','只用一个动作','结尾只用一个动作，也可以让钟响。']});
 assert.deepEqual(e.verified,['结尾只用一个动作，也可以让钟响。']);
 assert.equal(fullQuote(message,'要写倒叙。'),false);
 assert.equal(fullQuote(message,'结尾只用一个动作'),false);
 const q='钟摆还在晃动。';
 const check=(sourceId,sourceQuote,basisKind)=>adjudicate({constraints:[{id:'d',quote:q,reason:'依据',verdict:'conflict',sourceId,sourceQuote,basisKind}]},[{id:'d'}],q,e.ledger)[0];
 for(const row of [check('author','只用一个动作','requirement'),check('author',e.verified[0],'suggestion'),check('author',e.verified[0]),check('author','要写倒叙。','requirement'),check('clock','把钟藏到柜子里。','fact')]){
   assert.equal(row.verdict,'unclear');assert.equal(row.repairable,false);
 }
 assert.equal(check('clock',doc.text,'fact').repairable,true);
 assert.equal(check('author','不要写倒叙。','requirement').verdict,'conflict');
 const pkt=writerPacket({goal:rule,fixed:[rule],authorRequirements:[rule],scenePlan:{turn:rule,leads:[{quote:doc.text}]}},directionsFor(directions));
 assert.deepEqual(pkt.fixed,[]);assert.deepEqual(pkt.authorRequirements,[]);
 assert.equal(pkt.scenePlan.turn,cue);assert.equal(pkt.scenePlan.leads[0].quote,doc.text);
 assert.throws(()=>writerPacket({scenePlan:{leads:[{quote:rule}]}},directionsFor(directions)));
});
test('不能从资料编辑入口直接结清仍有悬问的整组伏笔',async t=>{
 const f=await fixture('hook-parent-check');
 t.after(f.close);
 const questions=[{id:'origin',question:'谁寄出信件？',status:'paid_off'},{id:'recipient',question:'谁收到了信？',status:'introduced'}];
 const record={kind:'hook',title:'来信',body:'信件',details:{questions},status:'paid_off'};
 await assert.rejects(f.workspace.saveRecord(record),/未解问题/);
 assert.equal((await f.workspace.saveRecord({...record,status:'progressing'})).status,'progressing');
});
