import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './helpers.mjs';
import {hash} from '../core/io.mjs';
import {findWritingSetting} from '../core/world-context.mjs';

test('长篇：补查不受前置干扰件、长文尾部及目录排序影响，文件变更后不采信缓存',async t=>{
 const f=await fixture('late-evidence');t.after(f.close);
 const w=f.workspace;
 const dir='03-世界观/';
 await f.write(dir+'寻常摊位.md','季由把木签放回榆村。');
 await f.write(dir+'末页.md','甲'.repeat(3400)+'\n木签由榆村周家保管。');
 await f.write(dir+'另一册.md','乙'.repeat(3600)+'\n红薯在磨坊存了一年。');
 await w.refresh();
 const incoming=Array.from({length:350},(_,i)=>({id:'irrelevant-'+i,kind:'setting',title:'货单'+i,path:dir+i+'.md',text:'瓦片在后院。'}));
 w.documents.unshift(...incoming);
 const search=query=>findWritingSetting(w,query,async(p,h)=>{
   const b=await w.store.read(p);return b&&hash(b)===h?b.toString():null;
 },64);
 for(let i=0;i<2;i++){
   const r=await search('季由');
   assert.ok(r.coverage.scanned>120);
   assert.equal(r.matches.length,2);
   assert.ok(r.matches.some(m=>m.excerpt.includes('由榆村周家保管')));
   assert.ok((await search('磨坊 红薯')).matches.some(m=>m.excerpt.includes('存了一年')));
   w.documents.reverse();
 }
 await f.write(dir+'末页.md','已被作者改掉。');
 assert.equal((await search('季由')).matches.length,1);
});

test('跨章：成员任期按进入和离开时点取用，不得以旧职推断后章关系',async t=>{
 const f=await fixture('duty-interval');t.after(f.close);
 const w=f.workspace;
 const person=w.project.characters.find(c=>c.name==='沈舟');
 await w.saveRecord({kind:'organization',status:'active',title:'夜航队',body:'负责夜班。',details:{
   members:[{characterId:person.id,role:'值守',fromChapter:48,toChapter:72}]}});
 for(const chapter of [48,49,72,73,120]){
   const r=await findWritingSetting(w,'沈舟',async(p,h)=>{
     const b=await w.store.read(p);return b&&hash(b)===h?b.toString():null;
   },chapter);
   assert.equal(r.matches.some(m=>m.title==='夜航队'),chapter>48&&chapter<=72);
 }
});
