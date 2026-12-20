import {AppError} from './io.mjs';

const short={type:'string',minLength:1,maxLength:240};
export const scenePlanSchema={
  type:'object',additionalProperties:false,required:['turn','pressure'],
  description:'本场创作推演，供写手取舍，不作为主审要求。不要给示范台词、指定动作数或透露未来真相。',
  properties:{
    turn:{...short,description:'本场谁的处境、选择或关系发生什么变化'},
    pressure:{...short,description:'他想得到什么，阻力、代价或双方信息差在哪里'},
    leads:{type:'array',maxItems:5,items:{type:'object',additionalProperties:false,required:['documentId','quote'],
      properties:{documentId:{...short,description:'本次 documentIds 内一份资料的编号'},quote:{...short,description:'与选择有关的连续原文，不总结'}}}},
    open:{type:'array',maxItems:4,items:short,description:'相关但仍未核实的前提；不得填成事实'}
  }
};

function required(value){
  if(typeof value!=='string'||!value.trim()||value.length>240)
    throw new AppError('VALIDATION','场景推演每一项须有内容，且不超过 240 字。');
  return value.trim();
}
export function buildScenePlan(plan,docs){
  if(plan==null)return;
  const {turn,pressure,leads=[],open=[]}=plan;
  if(!Array.isArray(leads)||leads.length>5||!Array.isArray(open)||open.length>4)
    throw new AppError('VALIDATION','单场最多引用五条线索，保留四条待核问题。');
  const verified=leads.map(row=>{
    const id=required(row?.documentId),quote=required(row?.quote);
    const doc=docs.find(d=>d.id===id);
    if(!doc||!doc.text.includes(quote))throw new AppError('VALIDATION','场景线索未能对应本次交接的资料原文。请查清来源，或仅将不确定处列为待核。');
    return {documentId:id,hash:doc.hash,quote};
  });
  return {scope:'创作建议，非作者要求；引文只核实出处，不保证其中说法属实或在场者已知。',
    turn:required(turn),pressure:required(pressure),leads:verified,open:open.map(required)};
}
export const sceneIntentGuide=[
  '讨论或写戏，先弄清作者想让谁发生什么变化、让读者体会什么；缺少出场名单时，沿事件、物件、利益或承诺找可能推动选择的人，不只搜索已点名的人。',
  '再核实改变选择的前提。名字没找到可换别称、关系称谓、职业或行为查；用 find_setting 查关联线索，结合人物档案和前文原句确定时间与知情途径。提到某人不代表他在场，没查到≠他不知道。记忆、旧案和检索联想只供查证。证据足够就停，非关键缺口留白；仅对影响剧情取舍且查不清的事提问。',
  '写前把人物想要什么、为什么难、知道多少转化为选择。共写时用 scenePlan 交接转折与压力，leads 引用选中档案中真正改变选择的原句，尚无依据的推测留在 open。不要把资料复述成对白。短场不另开分析任务，不要求作者填表。'
].join('');
export const writerPlanGuide='scenePlan 是可替换的创作推演，suggestions 和 cue 只提供思路。用人物自己的选择表现压力，允许换动作、换对白和节奏。先看线索出处与适用时点，未知项不自行确定，不能为实现某个动作而新造原因、权限或过去经历。自检时优先核对作者目标、已确认事实和人物当时的认知，不为迎合建议抹去有用细节。';
export function visibleWorkshops(history){
  return new Map(history.filter(m=>m.role==='assistant'&&!m.hiddenAt&&!m.incomplete&&!m.sourceStale&&m.workshop?.id)
    .map(m=>[m.workshop.id,m.workshop.versions?.map(v=>v.text)]));
}
// Scan only visible, same-conversation references. A later audit or edit must not hide its draft.
export async function latestWorkshop(w,history,taskId){
  if(!taskId)return;
  const index=[];
  for(const [id,texts] of [...visibleWorkshops(history)].reverse()){
    if(!texts||texts.length!==1)continue;
    const entry=await readEntry(w,id,texts[0],taskId);
    if(entry)index.push(entry);
    if(index.length===5)break;
  }
  if(index.length)return {...index[0],index:index.map(({id,chapter,writer,total,targets})=>({id,chapter,writer,total,excerpt:targets[0]?.slice(0,90)}))};
}
async function readEntry(w,id,text,taskId){
  if(!id||!/^workshop_[a-f0-9-]{36}$/u.test(id))return;
  const bytes=await w.store.read('_创作管理/任务/共写版本/'+id+'.json');
  if(!bytes)return;
  let saved;
  try{saved=JSON.parse(bytes.toString())}catch{return}
  if(saved.taskId!==taskId||saved.work!==w.project.id||saved.id!==id||saved.partial||saved.op!=='draft'||
     saved.versions?.length!==1||!text||saved.versions[0]?.text!==text||!saved.brief?.chapter||!saved.calls?.[0])return;
  const quotes=[...new Set((saved.guardResults||[]).filter(g=>g.verdict==='conflict'&&g.repairable===true&&
    g.quote&&saved.versions[0].text.includes(g.quote)).map(g=>g.quote))];
  if(!quotes.length)return;
  return {id,chapter:saved.brief.chapter,writer:saved.calls[0].model,targets:quotes.slice(0,6).filter(q=>q.length<=500),
    total:quotes.length,notice:'本对话已审候选，未采纳。仅本轮明确请求改动才可发起返修，重新核实版本并申请批准。'};
}
