import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs/promises';
import { _electron as electron } from 'playwright-core';
import {fixture,output} from '../test/helpers.mjs';
import {GO_BASE,OPENAI_BASE} from '../core/model-connections.mjs';
import {openDesktopSettings} from './desktop-settings-navigation.mjs';

const exe=process.env.NOVEL_PACKAGED_EXE;
assert.ok(exe&&path.isAbsolute(exe),'Use the isolated packaged build');
const f=await fixture('team-picker');
const runtime=path.join(f.root,'_test-runtime');
await fs.mkdir(runtime);
const camera=path.join(output,'screenshots');
await fs.mkdir(camera,{recursive:true});
const argon='demo-a',deep='demo-b',astra='demo-c';
const argonKey='go:'+argon,solKey='openai:demo-d';
const workId=f.workspace.project.id;
try{
  await f.workspace.updateSettings({writingModel:'analysis',ai:{baseUrl:GO_BASE,model:argon,enabled:true},goModelIds:[argon,deep],goModelNames:{[argon]:'清风',[deep]:'映月'}});
  await f.workspace.updateSettings({modelProvider:{action:'save',id:'openai',activate:false},ai:{
    baseUrl:OPENAI_BASE,model:astra,enabled:true,modelList:[astra,'demo-d'],modelNames:{[astra]:'远山','demo-d':'星桥'}}});
}finally{await f.close()}
const env={...process.env,NOVEL_DEFAULT_WORK:f.root,NOVEL_USER_DATA:runtime,NOVEL_TEST_MODE:'1'};
for(const k of ['ELECTRON_RUN_AS_NODE','OPENAI_API_KEY','OPENCODE_GO_API_KEY','OPENCODE_API_KEY'])delete env[k];
const checks=[],screenshots=[],errors=[];
let version;
for(const pass of [1,2]){
  const app=await electron.launch({executablePath:exe,env,timeout:45000});
  let page;
  try{
    const data=await app.evaluate(({app,net})=>{
      const original=net.fetch.bind(net);
      globalThis.teamInferenceCount=0;
      net.fetch=async (input,opts)=>{
        const url=new URL(input);
        if(url.origin==='https://opencode.ai'&&url.pathname==='/inference/go/v1/models'){
          return Response.json({data:['demo-a','demo-b'].map(id=>({id,
            modalities:{input:['text'],output:['text']},go:{monthly_usage:{go:100}},
            capabilities:{reasoning:{supported:true,effort:['low','medium','high']}},cost:{input:0.15,output:0.5}}))});
        }
        if(url.origin==='https://api.openai.com'||url.origin==='https://opencode.ai'){
          globalThis.teamInferenceCount++;throw Error('Unexpected paid request');
        }
        return original(input,opts);
      };
      return {runtime:app.getPath('userData'),version:app.getVersion()};
    });
    version=data.version;
    assert.equal(path.resolve(data.runtime),path.resolve(runtime));
    page=await app.firstWindow();
    page.setDefaultTimeout(12500);
    page.on('pageerror',e=>errors.push(e.message));
    const button=name=>page.getByRole('button',{name,exact:true});
    const chat=button('选择写作模型'),main=button('选择主模型');
    const writer=page.getByLabel('执笔模型',{exact:true});
    const level=page.getByLabel('执笔思考档位',{exact:true});
    const call=(method,args={})=>page.evaluate(({method,args,id})=>window.storyDesk.call(method,args,id),{method,args,id:workId});
    const screenshot=async name=>{
      const file=version+'-team-'+name+'.png';
      await page.screenshot({path:path.join(camera,file)});
      screenshots.push(file);
    };
    const choose=async(trigger,provider,title)=>{
      await trigger.click();
      const summary=page.getByRole('dialog',{name:'模型与思考档位'});
      await summary.getByRole('button',{name:'切换模型',exact:true}).click();
      const picker=page.getByRole('dialog',{name:'选择写作模型'});
      const item=picker.getByRole('region',{name:provider,exact:true}).getByRole('button',{name:title,exact:true});
      await item.waitFor();
      if(trigger===main)await screenshot('picker');
      await item.click();await summary.waitFor();await page.keyboard.press('Escape');
      await trigger.getByText(title,{exact:true}).waitFor();
    };
    const verify=async(host,child,effort,label)=>{
      const summary=await call('summary');
      assert.equal(summary.id,workId);
      assert.equal(summary.writingModel.model,host);
      assert.deepEqual(summary.settings.writerChoice,{key:child,effort});
      checks.push({label,host,child,effort});
    };
    const waitSaved=async(key,effort)=>{
      await page.waitForFunction(({key,effort})=>{
        const w=document.querySelector('select[aria-label="执笔模型"]:enabled');
        const s=document.querySelector('select[aria-label="执笔思考档位"]:enabled');
        return w?.value===key&&s?.value===(effort||'');
      },{key,effort});
    };
    await chat.waitFor();
    if(pass===1){
      for(const provider of ['go','openai'])assert.equal((await call('setKey',{provider,key:'synthetic-fixture-key-'+provider})).configured,true);
      const existing=await call('summary');
      for(const id of ['go','openai']){
        await call('updateSettings',{ai:existing.settings.modelProviderProfiles[id],modelProvider:{id,action:'save',activate:id==='go'}});
        assert.ok((await call('keyStatus',{provider:id})).authorized);
      }
      await openDesktopSettings(page);
      await writer.selectOption(argonKey);await waitSaved(argonKey,null);
      await level.selectOption('high');await waitSaved(argonKey,'high');
      await verify(argon,argonKey,'high','单独修改执笔与档位');
      await choose(main,'OpenAI API','远山');
      await verify(astra,argonKey,'high','设置中切换主模型保留执笔');
      await screenshot('settings');
      await button('创作空间').click();
      await chat.getByText('远山',{exact:true}).waitFor();
      await screenshot('chat');
      await choose(chat,'OpenCode Go','映月');
      await openDesktopSettings(page);
      await main.getByText('映月',{exact:true}).waitFor();
      await waitSaved(argonKey,'high');
      await verify(deep,argonKey,'high','对话框更换主模型后设置同步');
      await writer.selectOption(solKey);
      await page.waitForFunction(()=>document.querySelector('select[aria-label="执笔模型"]:enabled')?.value==='openai:demo-d'&&!document.querySelector('select[aria-label="执笔思考档位"]'));
      await verify(deep,solKey,null,'跨服务商更换执笔时清除原档位');
      await writer.selectOption(argonKey);await waitSaved(argonKey,null);await level.selectOption('medium');await waitSaved(argonKey,'medium');
      await verify(deep,argonKey,'medium','重新设置执笔档位不改变主模型');
    }else{
      await chat.getByText('映月',{exact:true}).waitFor();
      await openDesktopSettings(page);
      await main.getByText('映月',{exact:true}).waitFor();
      await waitSaved(argonKey,'medium');
      await verify(deep,argonKey,'medium','重启后两处主模型一致并保留独立执笔及档位');
      await screenshot('restart');
    }
    assert.equal(await app.evaluate(()=>globalThis.teamInferenceCount),0);
    assert.deepEqual(errors,[]);
  }catch(e){
    if(page)await page.screenshot({path:path.join(camera,'team-failed.png')}).catch(()=>{});
    throw e;
  }finally{await app.close()}
}
const report={version,passed:true,checks,screenshots,errors,inferenceRequests:0};
await fs.writeFile(path.join(output,version+'-team-picker.json'),JSON.stringify(report,null,2));
console.log(JSON.stringify(report));
