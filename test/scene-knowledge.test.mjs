import assert from 'node:assert/strict';
import test from 'node:test';
import {fixture,configure,confirmFirst,waitJob,modelFetch} from './helpers.mjs';
import {writingContext} from '../core/cowriting-context.mjs';
import {reviewEvidence} from '../core/manuscript-evidence.mjs';
import {sceneKnowledge} from '../core/scene-knowledge.mjs';

test('拟写只提船期，审稿另从对白查远章的钥匙转述，后面发生多件事也不漏',async t=>{
  const earlier=['阿青只听说钥匙丢了，没听说藏在何处。','阿青知道船期改了。','阿青听说涨潮。','阿青得知集市休市。','阿青知道田租已缴。','阿青得知新桥通车。','阿青听说北门失火。'];
  const f=await fixture('scene-knowledge',{fetcher:modelFetch(({aq})=>earlier.map((evidence,i)=>({
    title:'消息'+i,summary:'传话',facts:[{entity_id:aq.id,field:'knowledge',layer:'occurred',certainty:'explicit',value:evidence,evidence}]
  })))});
  t.after(f.close);
  const w=f.workspace;
  await configure(w);
  const first=w.documents.find(d=>d.chapter===1);
  await w.saveDocument({documentId:first.id,expectedHash:first.hash,text:'# 第一章 渡口\n\n'+earlier.join('\n\n')});
  const {job}=await confirmFirst(w);
  const r=await waitJob(w,job.id);
  assert.equal(r.status,'completed',r.error||JSON.stringify(w.project.proposals).slice(0,250));
  await f.write('05-剧本/正文/第28章_码头.md','# 第二十八章 码头\n\n阿青来问船期。');
  await w.refresh();
  const doc=w.documents.find(d=>d.chapter===28);
  const context=await writingContext(w,doc,{start:0,end:doc.text.length,label:'全章'},null,'写阿青来问船期。');
  const notes=context.input.continuity.boundaries;
  assert.ok(notes.some(n=>n.quote===earlier[1]));
  assert.ok(!notes.some(n=>n.quote===earlier[0]));
  const text='阿青道：“钥匙就藏在后舱。”';
  const spans=[{id:'1',text,start:0,end:text.length}];
  const {evidence}=await reviewEvidence(w,{...doc,text},spans,spans,[],context);
  assert.ok(evidence.some(e=>e.text===earlier[0]&&e.label.includes('第1章')));
  assert.deepEqual(await sceneKnowledge(w,1,text,context.readPinned),[]);
  await f.write(first.path,'作者已改动旧章');
  assert.deepEqual(await sceneKnowledge(w,28,text,context.readPinned),[]);
});
