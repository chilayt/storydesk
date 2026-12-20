// Narrative purpose is an editorial inference, never a new fact or authority.
export const identifyFunctions='顶层另给 functions 数组。对 targets 中每一处和每处 conflict 原句，先指出其在原稿中承担的必要叙事作用（事件信息、误解的依据、动作因果、人物动机、关系或声音等），区分应改的错误与仍须保留的内容。格式 [{"before":"完整目标原句","purpose":"要保留的作用，若仅有冗余则明确说明","anchor":"支撑该判断的目标句中连续原文"}]。不能泄露幕后真相或把建议当作定案。';
export const protectFunctions='先据上下文核实每处原句的叙事作用，再改有问题的部分。保留其必要信息、反应和因果作用，可换表达。若原句是唯一的信息来源，不可只删句或用空泛动作替代。functions 是作用提示，不能当新事实。仅允许在 before 原范围内调整；不能兼顾时不要扩写别处，该处不提交修改，并用 blocked 数组说明 before、reason 和需要作者确认的最小范围。';
export const verifyFunctions='按 functionChanges 逐项对照修改前后及作者要求。即使原问题已消失，也要独立判断原来承担的叙事作用是否仍在。不能用消除错误代替保留信息。顶层另给 retention 数组 [{"id":"原样编号","status":"kept、lost 或 unclear","evidence":"新版本能独立证明作用仍在的连续原文","reason":"具体说明作用如何保留，若丢失则指出应恢复什么、最小调整范围"}]。不把换一种说法当成丢失，不以字数判优。';
export function functionsFor(targets,review,hidden=[]){
  return targets.map((before,i)=>{
    const id='function-'+(i+1);
    const row=Array.isArray(review?.functions)&&review.functions.find(r=>r?.before===before&&
      typeof r.anchor==='string'&&r.anchor.trim()&&before.includes(r.anchor)&&
      typeof r.purpose==='string'&&r.purpose.trim()&&r.purpose.length<=300&&
      !hidden.some(x=>x&&r.purpose.includes(x)));
    return row?{id,before,purpose:row.purpose,anchor:row.anchor}:
      {id,before,unverified:true,purpose:'旧稿作用未标明。先从原句和前后文辨认必须保留的内容，无法判定则保留原句。'};
  });
}
export function functionChanges(functions,edits,blocked){
  return functions.map(f=>{
    const edit=edits.find(e=>e.before===f.before);
    if(edit)return {...f,after:edit.after};
    const reason=Array.isArray(blocked)&&blocked.find(b=>b?.before===f.before)?.reason;
    return {...f,after:f.before,blocked:typeof reason==='string'&&reason.trim()?reason:'未得到授权范围内的有效替换'};
  });
}
export function retentionChecks(changes,review,text){
  return changes.map(change=>{
    const {id,before,blocked,purpose}=change;
    const items=Array.isArray(review?.retention)?review.retention.filter(row=>row?.id===id):[];
    const row=items.length===1?items[0]:null;
    const reason=typeof row?.reason==='string'?row.reason.trim():'';
    const valid=typeof row?.evidence==='string'&&row.evidence.trim().length>=2&&text.includes(row.evidence);
    const ok=!blocked&&row?.status==='kept'&&valid&&reason;
    const problem=blocked||(row?.status==='lost'?'原句作用丢失。':'未取得足够的新稿依据。')+reason;
    return {id,topic:'叙事作用',verdict:ok?'ok':'unclear',repairable:false,
      quote:ok?row.evidence:change.after||'',before,purpose,
      reason:ok?reason:problem+' 请核对「'+before+'」原有作用：'+purpose+' 先保留原稿；若原句内无法兼顾，请指定可调整的相邻原句。'};
  });
}
