import test from 'node:test';
import assert from 'node:assert/strict';
import {functionsFor,functionChanges,retentionChecks} from '../core/narrative-retention.mjs';
const before='行李还在寄存柜，钥匙放你桌上了。';
const functions=functionsFor([before],{functions:[{before,anchor:'钥匙',purpose:'给对方交代钥匙去向。'}]});
test('冲突解决但关键信息消失、虚构举证、漏答和重复回执都不能放行',()=>{
 const after='行李还在寄存柜。';
 const changes=functionChanges(functions,[{before,after}]);
 const item={id:'function-1',status:'kept',evidence:'钥匙在桌上',reason:'已交代'};
 for(const rows of [[],[item],[{...item,status:'lost',evidence:after}],[{...item,evidence:after},{...item,evidence:after}]]){
   const [check]=retentionChecks(changes,{retention:rows},after);
   assert.equal(check.verdict,'unclear');assert.equal(check.repairable,false);
   assert.match(check.reason,/钥匙去向/);
 }
});
test('已从上下文交代的信息可以换写，超出授权时不扩写',()=>{
 const after='行李还在寄存柜。',text='桌上的钥匙交给你。'+after;
 const receipt={retention:[{id:'function-1',status:'kept',evidence:'桌上的钥匙交给你。',reason:'去向已有交代'}]};
 assert.equal(retentionChecks(functionChanges(functions,[{before,after}]),receipt,text)[0].verdict,'ok');
 const [check]=retentionChecks(functionChanges(functions,[],[{before,reason:'须改邻句'}]),receipt,text);
 assert.equal(check.verdict,'unclear');assert.match(check.reason,/须改邻句/);
 assert.equal(functionsFor([before],{functions},['钥匙去向'])[0].unverified,true);
});
