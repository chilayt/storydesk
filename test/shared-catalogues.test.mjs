import test from 'node:test';
import assert from 'node:assert/strict';
import {createOpenCodeAccount,sharedProfilePatch} from '../electron/opencode-account.cjs';
import {isOpenAIBase,OPENAI_BASE,GO_BASE} from '../core/model-connections.mjs';
import {fixture} from './helpers.mjs';

const api={enabled:true,baseUrl:OPENAI_BASE,model:'astra',modelList:['astra','terra'],modelNames:{astra:'Astra'}};
const shared={model:'astra',modelList:api.modelList,modelNames:api.modelNames};
const patch=settings=>sharedProfilePatch(settings,'openai',OPENAI_BASE,shared);

test('旧账号只导入服务商目录，忽略登记身份不符的资料，重复打开不重新读取',async()=>{
  const files=new Map([['openai-api.json',{encryptedKey:'test-only'}]]);
  let reads=0;
  const account=createOpenCodeAccount({fileName:'openai-api.json',provider:'openai',statePath:x=>x,baseUrl:OPENAI_BASE,
    isGoBase:isOpenAIBase,readJson:async file=>{
      if(files.has(file))return files.get(file);
      reads++;
      const profile=file.includes('other')?{...api,model:'wrong'}:{...api,secret:'private',maxTokensPerJob:1};
      return {id:'work_abc',settings:{modelProviderProfiles:{openai:profile}}};
    },writeJson:async(file,data)=>files.set(file,data)});
  const works=[{id:'work_def',root:'other'},{id:'work_abc',root:'book'}];
  assert.deepEqual(await account.sharedCatalogue({},works),shared);
  assert.deepEqual(await account.sharedCatalogue({},works),shared);
  assert.equal(reads,2);
  await account.saveCatalogue({ai:{...api,modelList:['astra','new-model']}});
  assert.deepEqual((await account.sharedCatalogue({},works)).modelList,['astra','new-model']);
  assert.equal(files.get('openai-api.json').encryptedKey,'test-only');
  files.set('openai-api.json',{encryptedKey:'legacy-key',modelPreference:shared});
  assert.deepEqual(await account.sharedCatalogue({},[]),shared);
});

test('空作品加入备用 API 不自动激活，主模型、执笔和主动移除均保持原状',async t=>{
  const f=await fixture('shared-catalogue');
  t.after(f.close);
  const w=f.workspace;
  const state=()=>w.project.settings;
  const old=structuredClone(state().ai);
  await w.updateSettings(patch(state()));
  assert.deepEqual(state().ai,old);
  assert.equal(state().modelProviderProfiles.openai.model,'astra');
  assert.equal(patch(state()),null);
  await w.updateSettings({ai:{baseUrl:GO_BASE,enabled:true,model:'gemini-4-argon'},writingModel:'codex:gpt-6.3-astra'});
  await w.updateSettings({writerChoice:{key:'go:gemini-4-argon'}});
  await w.updateSettings({modelProvider:{id:'openai',action:'remove'}});
  assert.equal(patch(state()),null);
  assert.equal(state().writingModel,'codex:gpt-6.3-astra');
  assert.equal(state().writerChoice.key,'go:gemini-4-argon');
});

test('既有目录仅增补缺项，不覆盖本书命名或预算，不重新启用停用连接',()=>{
  const active={...api,model:'local-choice',modelList:['local-choice','astra'],modelNames:{astra:'本书别名'},maxTokensPerJob:55555};
  const change=patch({ai:active});
  assert.deepEqual(change.ai,{...active,modelList:['local-choice','astra','terra']});
  assert.equal(patch({ai:{...active,enabled:false}}),null);
  assert.equal(patch({ai:change.ai}),null);
});
