import {checkConstraints} from './continuity-state.mjs';

// The reviewer receives the sources independently of the planner's instructions.
// No text proposed by the planner creates a source of its own.
export const basisAdvice='authorMessage 是起草时的作者原话，followup 是本轮返修原话（对应编号 followup，单独核对是否满足本轮目的和保护范围）。原话可能含讨论、举例或否定。先按完整上下文区分明确决定与建议。只按 sourceLedger 可回查的硬依据判冲突。documents 用文档 id，writingRules 用 rules，本轮明确要求用 author。主持人的 goal、cue、推演、措辞和写法示例均不能据此要求照做。每个 conflict 除正文 quote 外必须给 sourceId 和 sourceQuote（原始依据中不截掉否定、条件和例外的一整句），并给 basisKind：明确要求 requirement、已核实事实 fact 或可选建议 suggestion。作者原话仅明确硬性要求可判冲突。不确定就 unclear。建议写入 points，不能冒称违反作者硬性要求。';

export function fullQuote(text,value){
  if(typeof text!=='string'||typeof value!=='string'||!value.trim())return false;
  const quote=value.trim();
  for(let i=text.indexOf(quote);i>=0;i=text.indexOf(quote,i+1)){
    const left=text.slice(0,i),right=text.slice(i+quote.length);
    if(left.trim()&&!/[。！？!?\r\n][”」』）]*[ \t]*$/u.test(left))continue;
    if(!right.trim()||/[。！？!?][”」』）]*$/u.test(quote)||/^[ \t]*[。！？!?\r\n]/u.test(right))return true;
  }
  return false;
}

export function evidenceFor({message,documents,rules,known,requirements}){
  const ledger=[{id:'author',kind:'作者原话',text:message}];
  if(rules)ledger.push({id:'rules',kind:'本书文风与规则',text:rules});
  for(const doc of documents)ledger.push({id:doc.id,kind:'获准资料',text:doc.text,hash:doc.hash});
  for(const row of known)ledger.push({id:row.id,kind:'已登记约束',text:row.truth,registered:true,limit:row.rule});
  const exact=s=>fullQuote(message,s);
  const verified=[...new Set(requirements.filter(exact).map(s=>s.trim()))];
  return {ledger,verified,soft:requirements.filter(s=>!exact(s))};
}

export function adjudicate(review,checks,original,ledger){
  const rows=checkConstraints(review,checks,original);
  return rows.map((item,i)=>{
    if(item.verdict!=='conflict')return item;
    const check=checks[i],raw=review.constraints.find(c=>c.id===item.id);
    const registered=ledger.find(s=>s.registered&&s.id===item.id);
    const src=ledger.find(s=>s.id===raw.sourceId);
    const quote=typeof raw.sourceQuote==='string'?raw.sourceQuote.trim():'';
    // Historical registered facts already carry the pinned note ID and applicable limit.
    if(registered&&!raw.sourceId&&!quote)
      return {...item,sourceId:registered.id,sourceQuote:registered.limit||registered.text,repairable:true};
    const valid=src&&quote.length>=2&&quote.length<=800&&
      (fullQuote(src.text,quote)||fullQuote(src.limit,quote))&&
      (raw.basisKind==='requirement'||raw.basisKind==='fact'&&!['author','followup'].includes(src.id))&&
      (!src.registered||src.id===item.id)&&(!check.sourceId||check.sourceId===src.id);
    if(!valid)return {...item,verdict:'unclear',repairable:false,reason:'未核实独立依据，仅供讨论。'+item.reason};
    return {...item,basisKind:raw.basisKind,sourceId:src.id,sourceQuote:quote,repairable:true};
  });
}
