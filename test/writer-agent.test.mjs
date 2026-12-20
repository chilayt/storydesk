import test from 'node:test';
import assert from 'node:assert/strict';
import {runWriterAgent} from '../core/writer-agent.mjs';
import {inlineProse,requestsProse} from '../core/pre-delivery-review.mjs';
import {routes} from '../core/exploration.mjs';
import {GO_BASE} from '../core/model-connections.mjs';
const settings={ai:{baseUrl:GO_BASE,enabled:true,model:'a'},goModelIds:['a','b'],writingModel:'analysis'};
test('选择独立执笔通路不改变主持模型，不显示未配置的通路',()=>{
 const w={project:{settings},agentProfile:(_,s)=>({...s.ai,key:'analysis'})};
 assert.equal(routes(w).get('go:b').model,'b');
 assert.equal(settings.ai.model,'a');
 assert.equal(routes(w).has('go:c'),false);
});
const packet={documents:[{id:'a',text:'桥断了',hash:'123'},{id:'b',text:'不可见'}],rules:'保留声口'};
const options={guide:'写作',packet,validate:t=>t,progress(){},inspect:async()=>[{id:'g'}]};
test('执笔只读所选资料，初稿机检意见回到执笔人，自检留证',async()=>{
 const trace=[],calls=[];
 const steps=[{read:['a']},{text:'骑马过桥。'},{text:'下马绕道。',reason:'桥已断',replies:[{id:'g',reason:'已改'}]}];
 const result=await runWriterAgent({...options,trace,ask:async(s,d)=>{calls.push(d);return steps.shift()}});
 assert.equal(result,'下马绕道。');
 assert.ok(!JSON.stringify(calls).includes('不可见'));
 assert.equal(calls[1].documents[0].text,'桥断了');
 assert.equal(calls[2].findings[0].id,'g');
 assert.ok(calls.every(x=>x.rules===packet.rules));
 assert.equal(trace.at(-1).original,'骑马过桥。');
});
test('越权查阅和空核对回执均不算成功',async()=>{
 await assert.rejects(runWriterAgent({...options,trace:[],ask:async()=>({read:['../b']})}),/未授权/);
 await assert.rejects(runWriterAgent({...options,trace:[],ask:async()=>({text:'初稿',reason:'已查'})}),/未逐项/);
});
test('普通讨论不进审稿，混合回答只查正文',()=>{
 assert.ok(requestsProse('帮我接着写第二章，四五百字。'));
 assert.ok(!requestsProse('只讨论下一章怎么写。'));
 assert.equal(inlineProse('这事还没定。',false),undefined);
 const part=inlineProse('说明<storydesk-prose>原稿</storydesk-prose>问句',false);
 assert.equal(part.apply('复查稿'),'说明复查稿问句');
});
