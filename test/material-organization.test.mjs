import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { Workspace } from '../core/workspace.mjs';
import { fixture } from './helpers.mjs';
import { planMaterials, applyMaterials, undoMaterials } from '../core/material-organization.mjs';
import { updateBookDecision } from '../core/book-decisions.mjs';

test('目录移动与单文件改名后保留重复文件身份、人物、引用及任务关联，重开可整批撤回', async t => {
  const f = await fixture('organize');
  let w = f.workspace;
  t.after(()=>w.close());
  await f.write('资料/船档/甲.md','相同内容');
  await f.write('资料/船档/乙.md','相同内容');
  await f.write('资料/清单.md','[档案](船档/甲.md#码头) [阿青](../01-人物/人物分档/阿青.md)');
  await w.refresh();
  const byPath = path => w.documents.find(doc=>doc.path===path);
  const a = byPath('资料/船档/甲.md'), b = byPath('资料/船档/乙.md');
  const person = w.project.characters.find(row=>row.name==='阿青');
  const task = await w.createCreativeTask({kind:'work',documentId:'outline_work',title:'试验'});
  await w.saveCreativeTask({id:task.id,expectedHash:task.taskHash,referenceIds:[a.id]});
  const next = structuredClone(w.project);
  updateBookDecision(next,{topic:'plot',title:'登船',quote:'登船',documents:[a.id],dependsOn:[]},{text:'登船',status:'confirmed'});
  await w.commit('虚构依赖',[],next);
  const actions = [{op:'move',from:'资料/船档',to:'资料/港口/旧档'},
    {op:'move',from:'01-人物/人物分档/阿青.md',to:'人物/东城/青姑娘.md'}];
  const plan = await planMaterials(w,actions);
  assert.equal(byPath(a.path).id,a.id);
  const result = await applyMaterials(w,plan);
  assert.equal(result.status,'applied');
  await w.close();
  w = new Workspace(f.root);
  await w.init();
  assert.equal(byPath('资料/港口/旧档/甲.md').id,a.id);
  assert.equal(byPath('资料/港口/旧档/乙.md').id,b.id);
  assert.equal(byPath('人物/东城/青姑娘.md').id,person.primarySourceId);
  assert.equal(w.project.characters.find(c=>c.id===person.id).name,'阿青');
  assert.equal(w.project.bookDecisions[0].documents[0],a.id);
  assert.deepEqual((await w.getCreativeTask({id:task.id})).referenceIds,[a.id]);
  assert.match(await f.read('资料/清单.md'),/港口\/旧档\/甲\.md#码头/);
  const batch = (await w.store.history()).find(row=>row.id===result.batchId);
  await f.write('资料/港口/旧档/甲.md','新版本');
  await assert.rejects(undoMaterials(w,batch),{code:'CONFLICT'});
  assert.equal(await f.read('资料/港口/旧档/乙.md'),'相同内容');
  await f.write('资料/港口/旧档/甲.md','相同内容');
  await undoMaterials(w,batch);
  assert.equal(byPath(a.path).id,a.id);
  assert.equal(byPath(b.path).id,b.id);
  assert.equal(byPath('01-人物/人物分档/阿青.md').id,person.primarySourceId);
  assert.equal(await f.read('资料/清单.md'),'[档案](船档/甲.md#码头) [阿青](../01-人物/人物分档/阿青.md)');
  await assert.rejects(fs.stat(await w.store.resolve('资料/港口')),{code:'ENOENT'});
});

test('越界、正文、路径占用和不完整目录均拒绝',async t=>{
  const f=await fixture('protected');
  t.after(f.close);
  const w=f.workspace;
  const from='01-人物/人物分档/阿青.md';
  for(const to of ['../越界.md','05-剧本/正文/新章.md','01-人物/人物分档/沈舟.md','_创作管理/资料.md']) {
    await assert.rejects(planMaterials(w,[{op:'move',from,to}]));
  }
  await f.write('01-人物/人物分档/散件.txt','待登记');
  await assert.rejects(planMaterials(w,[{op:'move',from:'01-人物/人物分档',to:'人物/新'}]));
});
