import {visibleDocuments} from './workspace-actions.mjs';

export const states={known:'确实知道',inference:'推测',bluff:'故意诈问',breach:'信息越界',belief:'误信',unclear:'依据不足'};
export const narrativeGuide='分别判断人物的认知和表达意图。确实知道须有在此之前获得该具体内容的途径。推测有线索但未证实。故意诈问需有试探目的或观察反应的依据，语气肯定不等于知情，问号也不能单独证明诈问。只有原文明示此时不可能获知，人物却以确定事实使用且不能以试探、误信或推断解释，才报信息越界。没有出场不排除事后转述，听到一部分不等于知道全部。读者所见不赋予人物。称呼、心理、动作和选择同样核对。按故事内先后判断，同场揭晓只在揭晓后有效。证据不够保留待核，禁止补造传话。';
export const auditInstruction=narrativeGuide+
  '在同一 JSON 顶层增加 boundary 数组。每个 segments 输入段都必须回一行 {"id":"段号","points":[{"person":"人物","quote":"本段中能唯一定位这条信息的原话","claim":"一个信息点","state":"known|inference|bluff|breach|belief|unclear","reason":"简述来源或缺口","basis":[{"id":"e编号","quote":"依据中的连续原句"}]}]}。'+
  '每句话中多个独立事实分开判。无相关信息的段落 points 为空。举证用 evidence 的 id 或 segments 的 basisId，不能拿待审话语本身证明自己；不要引后文证明先前已知。若一句同时有猜测和诈问，按说话目的判 bluff 并在 reason 中说明猜测。只有 breach 才列为明确越界，unclear 仅供作者核对。';

const words=text=>new Set((text.match(/[\p{L}\p{N}]+/gu)||[]).flatMap(s=>Array.from({length:s.length-1},(_,i)=>s.slice(i,i+2))));
export async function earlierPassages(w,chapter,focus,readPinned,excludeId){
  if(!Number.isInteger(chapter)||chapter<2)return [];
  const keys=words(focus);
  if(!keys.size)return [];
  const approved=new Map(w.project.approvals.filter(a=>a.status==='active'&&a.kind==='prose'&&!a.sceneId).map(a=>[a.documentId,a.sourceHash]));
  const candidates=[];
  for(const doc of visibleDocuments(w)){
    if(doc.id===excludeId||doc.kind!=='chapter'||!doc.chapter||doc.chapter>=chapter||approved.get(doc.id)!==doc.hash)continue;
    if(w.project.jobs.some(j=>j.documentId===doc.id&&j.sourceHash===doc.hash&&j.reviewPlot&&
       (j.status!=='completed'||j.pending)))continue;
    let best;
    for(const m of doc.text.matchAll(/[^\r\n]+/gu)){
      if(m[0].startsWith('#'))continue;
      const terms=[...words(m[0])].filter(t=>keys.has(t));
      if(!terms.length||best&&terms.length<=best.score)continue;
      const start=Math.max(m.index-80,m.index+m[0].indexOf(terms[0])-120,0);
      best={doc,start,end:Math.min(start+350,doc.text.length),score:terms.length};
    }
    if(best)candidates.push(best);
  }
  const out=[];
  for(const {doc,start,end} of candidates.sort((a,b)=>b.score-a.score||b.doc.chapter-a.doc.chapter).slice(0,3)){
    const raw=await readPinned(doc.path,doc.hash);
    if(raw!=null)out.push({doc,start,end,quote:raw.slice(start,end)});
  }
  return out;
}
const nonempty=s=>typeof s==='string'&&s.trim().length>0;
function locate(raw,quote){
  if(!nonempty(quote))return -1;
  const i=raw.indexOf(quote);
  return i===raw.lastIndexOf(quote)?i:-1;
}
export function auditRows(data,window,doc,byId){
  const rows=Array.isArray(data?.boundary)?data.boundary:[];
  return window.map(span=>{
    const matches=rows.filter(r=>String(r?.id)===span.id);
    const raw=matches[0]?.points;
    const result={id:span.id,checked:matches.length===1&&Array.isArray(raw)&&raw.length<=40,points:[]};
    if(!result.checked)return result;
    for(const p of raw){
      const at=locate(span.text,p?.quote);
      if(at<0||!nonempty(p.person)||!nonempty(p.reason)||!nonempty(p.claim)||!Object.hasOwn(states,p.state)){
        result.checked=false;continue;
      }
      const start=span.start+at,basis=[];
      for(const ref of (Array.isArray(p.basis)?p.basis:[]).slice(0,4)){
        const row=byId.get(ref?.id);
        if(!row||!nonempty(ref.quote)||ref.quote.trim().length<2)continue;
        const i=locate(row.text,ref.quote);
        if(i<0)continue;
        const pos=row.start+i;
        if(row.documentId===doc.id&&pos+ref.quote.length>start)continue;
        basis.push({id:row.id,documentId:row.documentId,sourceHash:row.sourceHash,start:pos,quote:ref.quote,title:row.title});
      }
      const state=basis.length?p.state:'unclear';
      result.points.push({person:p.person.slice(0,90),claim:p.claim.slice(0,240),quote:p.quote,start,state,
        label:states[state],reason:state===p.state?p.reason.slice(0,450):'没有可定位的前置依据，暂不采纳模型判断。',basis});
    }
    // Empty rows for explicit speech must not silently pass the special audit.
    for(const speech of span.text.matchAll(/[“「『]([^”」』\n]{3,})[”」』]/gu)){
      const start=span.start+speech.index;
      if(!result.points.some(p=>p.start<start+speech[0].length&&p.start+p.quote.length>start))result.checked=false;
    }
    return result;
  });
}
export function summarizeAudit(rows=[],offset=0){
  const points=rows.flatMap(r=>r.points);
  const missing=rows.filter(r=>!r.checked).map(r=>r.id);
  return {checked:rows.length-missing.length,missing,unclear:points.filter(p=>p.state==='unclear').length,
    breaches:points.filter(p=>p.state==='breach').length,points:points.slice(offset,offset+10),total:points.length,
    nextOffset:points.length>offset+10?offset+10:null};
}
