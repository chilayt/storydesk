import fs from 'node:fs/promises';
import {AppError,hash} from './io.mjs';
import {parseModelJson} from './analysis.mjs';

// Re-read the signed-off candidate text, not a title or a chapter number. A shared
// paragraph is cause to ask for verification, never proof of an error by itself.
export async function archiveConcerns(w,fact){
  if(fact.layer!=='occurred'||!fact.evidence||!fact.source_hash)return [];
  const dir='_创作管理/任务/共写版本';
  const files=await fs.readdir(await w.store.resolve(dir)).catch(e=>{if(e.code!=='ENOENT')throw e;return [];});
  const issues=[];
  for(const name of files){
    if(!/^workshop_[a-f0-9-]{36}\.json$/u.test(name))continue;
    const data=await w.store.read(dir+'/'+name);
    if(!data)continue;
    let r;
    try{r=JSON.parse(data.toString());}catch{continue;}
    if(r.work!==w.project.id||r.partial||r.brief?.chapter!==fact.source_chapter||
       !r.versions?.[0]?.text||hash(r.versions[0].text)!==fact.source_hash||
       !w.project.creativeTasks.some(t=>t.id===r.taskId&&t.status==='active'))continue;
    for(const issue of [...(r.review?.points||[]),...(r.guardResults||[]).filter(g=>g.verdict!=='ok')]){
      if(!issue.quote||!issue.reason)continue;
      const pos=r.versions[0].text.indexOf(issue.quote);
      if(pos<0||fact.start>=pos+issue.quote.length||fact.end<=pos)continue;
      issues.push({quote:issue.quote,reason:issue.reason,workshop:r.id});
    }
  }
  return issues;
}

export function archiveProfile(w,job){
  const base=w.agentProfile();
  if(!job?.archiveChannel)return base;
  const neon=job.archiveChannel==='neon';
  const profile=neon?{...base,enabled:!!w.reviewWithNeon,provider:'neon',model:'gemini-4-neon',maxOutputTokens:4096}:w.agentProfile(true);
  if(!neon&&(job.archiveChannel!=='codex'||profile.provider!=='codex'||!w.codex))throw new AppError('AI_CONFIG','本次归档指定的 Codex 通路不可用。');
  if(job.archiveModel&&job.archiveModel!==profile.model)throw new AppError('MODEL_CHANGED','归档模型变化，未切换接收方。');
  if(!profile.enabled)throw new AppError('AI_CONFIG','指定的归档服务未连接。');
  return profile;
}
export async function subscriptionExtraction(w,job,profile,messages,controller,checkStop){
  const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(420000)]);
  const beforePrompt=async()=>{
    checkStop();
    signal.throwIfAborted();
    const doc=w.doc(job.documentId),bytes=await w.store.read(doc.path);
    if(!bytes||hash(bytes)!==job.sourceHash)throw new AppError('CONFLICT','确认稿已变化，未转交提取。',{requestSent:false});
    archiveProfile(w,job);
  };
  const instruction=messages[0].content+'\n只取本章最重要的有据变化，单次最多六个事件及十二项事实，含物品流转的最终持有者。每项人物事实给稳定短主题 topic，同一事沿用相同主题；channel 为 world（客观状态）、report（听人说）、inference（猜测）、bluff（诈问）、belief（误信）、plan（计划）、reader（仅读者知道）或 unknown，via 记具体获知途径。只凭人物一句话不能证明内容为真。续用原伏笔标题和 hook_id，避免另建同一件事。角色 ID 和段号必须逐字使用所给编号。';
  let text,usage;
  if(job.archiveChannel==='neon'){
    const out=await w.reviewWithNeon('【本轮问题】\n'+instruction+'\n'+messages[1].content,{signal,beforePrompt,onSent:()=>{}});
    signal.throwIfAborted();
    if(out.status!=='completed'||!out.text?.trim())throw new AppError('AI_EMPTY','Neon 未返回完整归档结果。');
    text=out.text;
  }else{
    await beforePrompt();
    const result=await w.codex.turn({modelId:profile.model,instructions:instruction,text:messages[1].content,signal,effort:profile.reasoningEffort});
    usage={total_tokens:result.usage?.totalTokens};text=result.text;
  }
  const data=parseModelJson(text);
  if(!Array.isArray(data.events)||data.events.length>60)throw new AppError('AI_FORMAT','归档没有返回可核对的事件列表。');
  return {events:data.events,usage,diagnostics:{channel:job.archiveChannel,model:profile.model}};
}
