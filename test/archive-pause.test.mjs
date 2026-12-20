import test from 'node:test';
import assert from 'node:assert/strict';
import { Workspace } from '../core/workspace.mjs';
import { fixture, configure, confirmFirst, waitJob, chapterText } from './helpers.mjs';

async function settled(w,id){
  for(let n=0;n<500;n++){
    if(!w.controllers.has(id))return w.project.jobs.find(j=>j.id===id);
    await new Promise(r=>setTimeout(r,10));
  }
  assert.fail('归档未停止');
}
const result=()=>Response.json({choices:[{message:{content:'{"events":[]}'}}],usage:{total_tokens:20}});
test('分段归档暂停后重开，保留已付片段，明确继续才执行余下部分',async t=>{
  const calls=[];
  const first=Promise.withResolvers(),resume=Promise.withResolvers();
  const fetcher=async(url,opt)=>{
    calls.push(JSON.parse(opt.body).messages[1].content);
    if(calls.length===1){first.resolve();await resume.promise;}
    return result();
  };
  const f=await fixture('archive-pause',{fetcher});
  let w=f.workspace;
  t.after(()=>w.close());
  await configure(w);
  const d=w.documents.find(d=>d.chapter===1);
  await w.saveDocument({documentId:d.id,expectedHash:d.hash,text:chapterText+'\n'+('潮汐记录仅用于虚构归档的片段测试。'.repeat(130))});
  const {job}=await confirmFirst(w);
  const jobId=job.id;
  await first.promise;
  await w.exclusive(()=>w.pauseJob({jobId}));
  resume.resolve();
  const paused=await settled(w,jobId);
  assert.equal(paused.status,'paused');
  assert.equal(paused.completedChunks,1);
  assert.ok(paused.totalChunks>1);
  assert.equal(w.events.length,0);
  await w.close();
  w=new Workspace(f.root);
  w.fetcher=fetcher;
  await w.init();
  assert.equal((await confirmFirst(w)).job.status,'paused');
  assert.equal(calls.length,1);
  await w.restartJob({jobId});
  const done=await waitJob(w,jobId);
  assert.equal(done.status,'completed',done.error);
  assert.equal(done.reusedChunks,1);
  assert.equal(calls.filter(c=>c===calls[0]).length,1);
  assert.equal(done.usage.total_tokens,calls.length*20);
  await assert.rejects(w.cancelJob({jobId}),{code:'BUSY'});
});
test('排队暂停不调用模型，作者改稿后不能按旧稿续跑',async t=>{
  const f=await fixture('pause-queued',{fetcher:async()=>assert.fail('不得发送')});
  t.after(f.close);
  const w=f.workspace;
  await configure(w);
  const {job}=await confirmFirst(w);
  const paused=await w.pauseJob({jobId:job.id});
  assert.equal(paused.status,'paused');
  const d=w.doc(job.documentId);
  await f.write(d.path,'外部手改');
  await assert.rejects(w.restartJob({jobId:job.id}),{code:'STALE_REVIEW'});
});

test('暂停请求遇取消，以取消为准，迟到的结果不写入正式事件',async t=>{
  const first=Promise.withResolvers(),resume=Promise.withResolvers();
  const f=await fixture('pause-cancel',{fetcher:async()=>{first.resolve();await resume.promise;return result();}});
  t.after(f.close);
  const w=f.workspace;
  await configure(w);
  const {job}=await confirmFirst(w);
  await first.promise;
  await w.exclusive(()=>w.pauseJob({jobId:job.id}));
  await w.exclusive(()=>w.cancelJob({jobId:job.id}));
  resume.resolve();
  assert.equal((await settled(w,job.id)).status,'cancelled');
  assert.equal(w.events.length,0);
});
