import {AppError,uid} from './io.mjs';

function invalid(message){throw new AppError('VALIDATION',message);}
const titleKey=s=>s.trim().normalize('NFKC').toLowerCase();
const valid=new Set(['introduced','progressing','paid_off']);
export function validateQuestions(rows=[]){
  if(!Array.isArray(rows)||rows.length>16)invalid('一组伏笔最多十六个问题。');
  const seen=new Set(),ids=new Set();
  for(const row of rows){
    if(!row||typeof row.question!=='string'||!row.question.trim()||row.question.length>160||
      !valid.has(row.status)||seen.has(titleKey(row.question))||row.id&&(!/^[\w-]{1,110}$/u.test(row.id)||ids.has(row.id)))invalid('伏笔问题、编号或状态无效，请拆分为独立问题。');
    seen.add(titleKey(row.question));if(row.id)ids.add(row.id);
  }
}
export function questionsAt(details={},chapter=Infinity,eligible=()=>true){
  const items=new Map();
  for(const q of details.questions||[])if((q.chapter??details.introducedChapter??0)<chapter)items.set(q.id,{...q});
  const updates=(details.chapterUpdates||[]).filter(u=>u.chapter<chapter&&eligible(u)).sort((a,b)=>a.chapter-b.chapter||a.at.localeCompare(b.at));
  for(const u of updates)for(const q of u.questionChanges||[])items.set(q.id,{...q,chapter:u.chapter});
  return [...items.values()];
}
export function aggregateQuestions(rows,otherwise){
  if(!rows.length)return otherwise;
  if(rows.every(q=>q.status==='paid_off'))return 'paid_off';
  return rows.every(q=>q.status==='introduced')&&otherwise==='introduced'?'introduced':'progressing';
}
export function updateQuestions(details,rows,chapter,sourceText){
  validateQuestions(rows);
  const known=questionsAt(details,chapter+1);
  const changes=rows.map(row=>{
    const prior=known.find(q=>row.id?q.id===row.id:titleKey(q.question)===titleKey(row.question));
    if(row.id&&!prior)invalid('子问题编号不属于当前伏笔或尚未生效。');
    if(prior&&titleKey(prior.question)!==titleKey(row.question))invalid('子问题编号与名称不符。');
    if(!prior&&row.status==='paid_off')invalid('不能凭空回收未建立的问题。');
    if(prior?.status==='paid_off'&&row.status!=='paid_off')invalid('已回收的问题不能由后续提取自动重新打开。');
    const quote=row.quote;
    if(typeof quote!=='string'||quote.trim().length<2||quote.length>480||sourceText.indexOf(quote)<0||
       sourceText.indexOf(quote)!==sourceText.lastIndexOf(quote))invalid('每个子问题都要有可唯一定位的本章依据。');
    return {id:prior?.id||uid('thread'),question:row.question.trim(),status:row.status,quote,
      summary:String(row.summary||'').slice(0,320)};
  });
  validateQuestions(changes);
  const combined=new Map(known.map(q=>[q.id,q]));
  for(const row of changes)combined.set(row.id,row);
  validateQuestions([...combined.values()]);
  return changes;
}
export const hookAdvice='一条伏笔可能包含若干个可独立回答的问题。只判断本次发生变化的问题，不能由局部答案推出整组已回收。已有问题沿用原 id 与 question，更新时给出能逐字定位的新依据。';
