import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './helpers.mjs';
import { addThirdBatchTools } from '../core/third-batch.mjs';
import { planMaterials, applyMaterials, undoMaterials } from '../core/material-organization.mjs';

async function init(t,request=async()=>true) {
  const f=await fixture('third');
  t.after(f.close);
  const w=f.workspace;
  await f.write('资料/甲.md','甲港寒潮');
  await f.write('资料/乙.md','乙港停泊');
  await w.refresh();
  const api={};
  addThirdBatchTools((name,label,desc,params,run)=>{api[name]=run;},{workspace:w,signal:new AbortController().signal,mayWrite:()=>true,request});
  return {f,w,...api};
}
test('命名、比较、恢复、损坏时停止',async t=>{
  const {w,f,work_checkpoint:s,organize_materials:o}=await init(t);
  const a={name:'甲版'};
  const from='资料/甲.md';
  const doc=w.documents.find(d=>d.path===from);
  assert.equal((await s({...a,op:'save'})).status,'applied');
  assert.equal((await s({...a,op:'read',documentId:doc.id})).text,'甲港寒潮');
  await o({actions:[{op:'edit',from,edits:[{before:'寒潮',after:'涨水'}]},{op:'move',from,to:'资料/丙.md'}]});
  assert.equal((await s({...a,op:'compare'})).files.length,1);
  assert.equal((await s({...a,op:'restore'})).status,'applied');
  assert.equal(await f.read(from),'甲港寒潮');
  await f.write(doc.snapshot,'破损');
  await assert.rejects(s({...a,op:'verify'}),{code:'DAMAGED_SNAPSHOT'});
});
test('复制、拆分、合并、别名、分类、关联与登记可回退',async t=>{
  const {w,f,audit_project_materials:a}=await init(t);
  const from='资料/甲.md',b='资料/乙.md',c='另存/散件.md';
  await f.write(c,'原始字节');
  const id=w.project.characters.find(c=>c.name==='阿青').id;
  const plan=await planMaterials(w,[{op:'register',from:c,kind:'setting'},{op:'classify',from,kind:'location'},
    {op:'copy',from,to:'文集/甲.md'},{op:'merge',from,also:[b],to:'文集/合.md'},
    {op:'split',from,fragment:'寒潮',to:'文集/天气.md'},{op:'link',from,to:b},
    {op:'alias',characterId:id,name:'阿晴',aliases:['晴姐']}]);
  const r=await applyMaterials(w,plan);
  assert.equal(r.status,'applied');
  assert.equal(w.project.characters.find(p=>p.id===id).name,'阿晴');
  assert.equal(w.documents.find(d=>d.path===from).kind,'location');
  assert.equal(await f.read('文集/合.md'),'甲港寒潮\n\n乙港停泊');
  assert.ok((await a()).links.some(l=>l.from===from&&l.to===b));
  assert.equal((await undoMaterials(w,(await w.store.history()).find(h=>h.id===r.batchId))).status,'applied');
  assert.equal(await f.read(c),'原始字节');
  assert.equal(w.project.characters.find(p=>p.id===id).name,'阿青');
});
test('笔记区分角色、读者、产品、专业领域和路线耗时，重开及依赖检查',async t=>{
  const {trace_story:q,record_work_notes:write}=await init(t);
  const note={subject:'闸门',text:'铜匙'};
  const r=await write({entries:[{...note,type:'reader',chapter:2},{...note,type:'knowledge',chapter:5,firstLearned:true},
    {...note,type:'route',from:'甲',to:'乙',km:150,kmh:10,hours:1},{...note,type:'product'},
    {...note,type:'term',domain:'工业'},{...note,type:'idea',status:'abandoned',reason:'延期'}]});
  const report=await q({query:'闸门',chapter:3});
  assert.equal(report.evidence.filter(row=>row.type==='knowledge'||row.type==='product').length,0);
  assert.ok(report.evidence.some(r=>r.conclusion?.includes('尚未首次得知')&&!r.text&&!r.chapter));
  assert.ok(report.evidence.some(row=>row.warnings?.length));
  assert.ok((await q({type:'term',domain:'工业'})).count);
  const id=r.notes.at(-1).id;
  await write({entries:[{...note,type:'idea',id,revision:1,status:'open'}]});
  await assert.rejects(write({entries:[{...note,type:'task',status:'resolved',dependsOn:[id]}]}));
});
test('拒绝与越权不写入',async t=>{
  const {organize_materials:o,f}=await init(t,async()=>false);
  const actions=[{op:'move',from:'资料/甲.md',to:'其他/丁.md'}];
  await assert.rejects(o({actions,scope:{folder:'资料'}}));
  assert.equal((await o({actions})).status,'denied');
  assert.equal(await f.read(actions[0].from),'甲港寒潮');
});

test('后续新增引用时不能撤成断链，引用定义和带标题的链接随路径变化',async t=>{
  const {w,f,organize_materials:o,undo_material_batch:u}=await init(t);
  await f.write('资料/清单.md','[甲](甲.md "旧档")\n[一]: 甲.md');
  await w.refresh();
  const r=await o({actions:[{op:'move',from:'资料/甲.md',to:'资料/庚.md'}]});
  assert.equal(await f.read('资料/清单.md'),'[甲](庚.md "旧档")\n[一]: 庚.md');
  await f.write('资料/新建.md','[新](庚.md)');
  await w.refresh();
  await assert.rejects(u({batchId:r.batchId}),{code:'CONFLICT'});
  assert.equal(await f.read('资料/庚.md'),'甲港寒潮');
});

test('地点原文移动后地图清单同步并可整批恢复',async t=>{
  const {w,f,organize_materials:o,undo_material_batch:u}=await init(t);
  const from='资料/甲.md',to='资料/新港.md';
  const index='00-项目导航/地点地图.json';
  const json=JSON.stringify({version:1,places:[{id:'port',name:'甲港',summary:'旧港',map:{title:'海图',version:'1',path:'地图/海图.svg'},sources:[{path:from,title:'甲',anchors:['寒潮'],status:'待核'}]}]});
  await f.write(index,json);
  await w.refresh();
  const r=await o({actions:[{op:'classify',from,kind:'location'},{op:'move',from,to}]});
  assert.equal(w.locationMaps.places[0].sources[0].path,to);
  assert.ok(w.locationMaps.places[0].sources[0].documentId);
  await u({batchId:r.batchId});
  assert.equal(await f.read(index),json);
});
