import assert from 'node:assert/strict';
import test from 'node:test';
import {fixture} from './helpers.mjs';
import {hash} from '../core/io.mjs';
import {findWritingSetting} from '../core/world-context.mjs';

async function setup(t,rows){
  const f=await fixture('setting-links');
  t.after(f.close);
  for(const [i,s] of rows.entries())await f.write('03-世界观/新档'+i+'.md',s);
  const w=f.workspace;await w.refresh();
  const search=(query,chapter=4)=>findWritingSetting(w,query,async(p,h)=>{
    const bytes=await w.store.read(p);
    return bytes&&hash(bytes)===h?bytes.toString():null;
  },chapter);
  return {w,f,search};
}

test('悬索桥值班表，旧称补查须有唯一人物且成员章序有效',async t=>{
  const {w,search}=await setup(t,['沈舟曾在索桥西侧换班。']);
  const c=w.project.characters.find(p=>p.name==='沈舟');
  const other=w.project.characters.find(p=>p.name==='阿青');
  c.aliases=['白鹤'];
  await w.saveRecord({kind:'organization',status:'active',title:'松岭救援队',body:'夏季值班。',details:{
    members:[{characterId:c.id,role:'队长',fromChapter:2,toChapter:5}]}});
  const lookup=await search('白鹤');
  assert.ok(lookup.matches.some(m=>m.matchedBy==='成员记录'&&m.members[0].name==='沈舟'));
  assert.ok(lookup.matches.some(m=>m.matchedBy==='人物称谓'&&m.sourceHash&&m.relationHint));
  for(const n of [2,6])assert.ok(!(await search('白鹤',n)).matches.some(m=>m.kind==='organization'));
  w.project.characters.find(p=>p.id===other.id).aliases=['白鹤'];
  assert.equal((await search('白鹤')).matches.length,0);
});
test('无人值守灯塔：同段双线索可提示补查，单词、退役、隐藏、外改不能带出其他文件',async t=>{
  const {w,f,search}=await setup(t,[
    '金棠把灯油送去北堤。','北堤的灯油要凭票领取。','北堤有两条狗。',
    '废弃的甲稿：灯油藏在北堤。','北堤还有一罐灯油。','灯油要经北堤送走。']);
  const lookup=(await search('金棠')).matches;
  assert.ok(lookup.length<=3);
  const byName=n=>w.documents.find(d=>d.path.endsWith('/新档'+n+'.md'));
  w.project.hiddenChapterMaterials=[byName(4).id];
  await f.write(byName(5).path,'外部修改后的正文。');
  const hits=(await search('金棠')).matches;
  assert.deepEqual(hits.map(m=>m.excerpt),['金棠把灯油送去北堤。','北堤的灯油要凭票领取。']);
  assert.equal(hits[1].via,hits[0].path);
  assert.match(hits[1].relationHint,/不能直接认定/);
  assert.match((await search('甲稿')).matches[0].status,/旧稿/);
});
test('关系缩词保持身份未定，排除相反姓氏；长材料暴露补查截限',async t=>{
  const {search}=await setup(t,['师徒在窑口争执。','董家姐妹联名递信。','木'.repeat(2500)]);
  const r=await search('烧瓷师徒');
  assert.equal(r.matches[0].matchedBy,'关系称谓待辨');
  assert.ok(r.coverage.partial);assert.match(r.scope,/遗漏/);
  assert.equal((await search('秦家姐妹')).matches.length,0);
});
