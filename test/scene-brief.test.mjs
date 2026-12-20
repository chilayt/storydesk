import test from 'node:test';
import assert from 'node:assert/strict';
import {buildScenePlan,latestWorkshop} from '../core/scene-brief.mjs';
import {runWriterAgent} from '../core/writer-agent.mjs';

const docs=[{id:'line',hash:'v1',text:'雨下了一整天。小任把剩下的船票锁进抽屉。'}];
test('同轮候选带入下轮，拒绝跨分支、隐藏、过期、已被替换的记录',async()=>{
 const id='workshop_12345678-1234-1234-1234-123456789abc',versions=[{text:'明日开船。'}];
 const record={id,work:'w',taskId:'t',op:'draft',versions,brief:{chapter:4},calls:[{model:'agent'}],
   guardResults:[{verdict:'conflict',repairable:true,quote:versions[0].text},{verdict:'unclear',quote:'开船'}]};
 const row={role:'assistant',workshop:{id,versions}};
 const w={project:{id:'w'},store:{read:async()=>Buffer.from(JSON.stringify(record))}};
 assert.deepEqual((await latestWorkshop(w,[row,{role:'author'}],'t')).targets,['明日开船。']);
 assert.equal(await latestWorkshop(w,[row],'fork'),undefined);
 for(const change of [{hiddenAt:1},{sourceStale:true},{workshop:{id,versions:[{text:'天晴。'}]}}])
   assert.equal(await latestWorkshop(w,[{...row,...change}],'t'),undefined);
});
const plan={turn:'她不再等船。',pressure:'有票也未必有人愿意开船。',open:['停航原因未明'],leads:[{documentId:'line',quote:'小任把剩下的船票锁进抽屉。'}]};
test('场景推演只引用获准交接的真实片段，不把推演硬化，不伪造缺失依据',()=>{
 assert.equal(buildScenePlan(undefined,docs),undefined);
 const s=buildScenePlan(plan,docs);
 assert.match(s.scope,/建议/);assert.equal(s.leads[0].hash,'v1');
 assert.deepEqual(s.open,plan.open);
 assert.throws(()=>buildScenePlan(plan,[]),/资料原文/);
 assert.throws(()=>buildScenePlan({...plan,leads:[{documentId:'line',quote:'今天所有的船都停了。'}]},docs),/资料原文/);
 assert.throws(()=>buildScenePlan({...plan,pressure:''},docs));
});
test('无需额外模型调用即可把选择和阻力送进起草与自检，两轮都保留未决状态',async()=>{
 const trace=[],rounds=[];
 const draft='小任没动钥匙。';
 const r=await runWriterAgent({guide:'',packet:{documents:docs,scenePlan:buildScenePlan(plan,docs)},trace,inspect:async()=>[],validate:x=>x,progress(){},
 ask:async(s,data)=>{rounds.push(data);return {text:draft,reason:'没有擅自宣布停航。'}}});
 assert.equal(r,draft);assert.equal(rounds.length,2);
 assert.ok(rounds.every(x=>x.scenePlan.pressure===plan.pressure&&x.scenePlan.open[0]===plan.open[0]));
 assert.equal(trace[0].kind,'suggestion');
 assert.equal(trace[0].sources[0].hash,'v1');
});
