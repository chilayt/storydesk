import {AppError,hash} from './io.mjs';

const invalid=message=>{throw new AppError('VALIDATION',message);};
const normal=s=>s.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu,'');
const type={direction:'幕后要求',space:'空间连续性',physics:'物理连续性'};
export const sceneTypes=Object.keys(type);
export const directionFields={
 kind:{type:'string',enum:sceneTypes},
 sourceQuote:{type:'string',maxLength:800,description:'来自本轮原话或已批准资料的完整依据原句；没有则留空。'},
 instruction:{type:'string',minLength:1,maxLength:800,description:'作者原始限制，只给主审，不能原样出现在目标或固定台词中。'},
 cue:{type:'string',minLength:1,maxLength:320,description:'给执笔人的可见动作、声音、阻碍与后果。用自己的话，避免结论或示范台词。'}
};
export const directionSchema={type:'array',maxItems:12,items:{type:'object',additionalProperties:false,properties:directionFields,required:['kind','instruction','cue']}};

export function directionsFor(items=[],protect=[]){
  if(!Array.isArray(items)||items.length>12)invalid('请精简本场的幕后约束。');
  return items.map(({kind,instruction,cue},i)=>{
    if(!Object.hasOwn(type,kind)||!instruction?.trim()||!cue?.trim()||!normal(instruction))invalid('缺少幕后要求或可观察结果。');
    if(normal(cue).includes(normal(instruction))||protect.some(q=>normal(q).includes(normal(instruction))))invalid('幕后要求被当成动作提示或保护台词，请先区分用途。');
    return {id:'director-'+(i+1),kind,topic:type[kind],truth:instruction.trim(),rule:cue.trim()};
  });
}
export function sceneRequirements(rows,chapter,focus){
  const byKey=new Map();
  for(const r of rows){
    if(!sceneTypes.includes(r.type)||!r.chapter||r.chapter>chapter||!r.writerLimit||!r.topic)continue;
    if(!(focus.includes(r.subject)||focus.includes(r.topic)||r.aliases?.some(a=>focus.includes(a))))continue;
    const key=JSON.stringify([r.subject,r.topic,r.type]);
    const previous=byKey.get(key)||[];
    if(!previous.length||r.chapter>previous[0].chapter)byKey.set(key,[r]);
    else if(r.chapter===previous[0].chapter)previous.push(r);
  }
  const out=[];
  for(const group of byKey.values()){
    const active=group.filter(r=>r.status==='open');
    if(new Set(active.map(r=>r.text)).size>1)invalid('同一场景的'+group[0].topic+'有互相竞争的版本，请先核实。');
    const r=active.at(-1);
    if(!r||r.revealChapter&&r.revealChapter<chapter)continue;
    out.push({id:r.id,topic:r.subject+' · '+r.topic,kind:r.type,truth:r.text,rule:r.writerLimit,chapter:r.chapter});
  }
  return out;
}
export const writerAdvice='authorRequirements 是本轮核实的原话，场景事实按已有资料核对。suggestions、scenePlan 和 cue 只是参考，允许换一种合情合理的做法。不得把示范动作用作定案或新增硬规则。只写人物为眼前目的采取的行动及其后果。幕后限制不得改写成对白、自言自语、章末总结或说明书。说话要有对象和当下的用处。不要用自言自语来解释动作原理，能从动作看出的不必再说。已知的障碍、路径、受力和物件位置需经过动作才能改变。';
export const reviewAdvice='逐条核实幕后条件。direction 检查是否把指令原句或同义改写塞进人物对白、内心或旁白；判断说话人为何此刻对这个人说、听者是否需要、是否影响下一步。即使物理限制本身被遵守，仍须单独查台词。如果角色把限制换个说法教给本已知情的听者，或自言自语只有给读者讲解的功能，判 conflict，指出完整原句和人物动机缺口。真正必要的警告、教学、争执、作者指定原话可保留。space/physics 按前后时点逐个追踪地点、遮挡、视听、移动、持有、数量与受力；区分人物说法和客观事实。章纲与既有事实不合且缺少变化过程时列冲突。hook 只核对此子问题，不能用一个答案代替同组其余问题。对 echo 候选逐一判断，不得因字面相同直接删句。';
export function writerPacket(payload,requirements){
  const raw=requirements.filter(r=>sceneTypes.includes(r.kind));
  if(!raw.length)return payload;
  const safe=structuredClone(payload);
  function visit(value){
    if(typeof value==='string'){
      for(const r of raw)value=value.replaceAll(r.truth,r.rule);
      return value;
    }
    if(Array.isArray(value))return value.map(visit);
    if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).map(([k,v])=>[k,visit(v)]));
    return value;
  }
  // Never change the actual quoted evidence, selected files, or previous prose.
  for(const k of ['fixed','authorRequirements'])if(Array.isArray(safe[k]))safe[k]=safe[k].filter(t=>!raw.some(r=>t.includes(r.truth)));
  for(const k of ['goal','open','outlines','obligations','stagePlans','rules','suggestions'])if(safe[k])safe[k]=visit(safe[k]);
  if(safe.scenePlan){
    const {leads,...suggested}=safe.scenePlan;
    safe.scenePlan={...visit(suggested),...(leads?{leads}:{})};
  }
  for(const r of raw)if(JSON.stringify(safe).includes(JSON.stringify(r.truth).slice(1,-1)))
    invalid('选定材料仍含幕后指令，请改用不含该指令的资料。');
  return safe;
}
function shared(a,b){
  const x=normal(a),y=normal(b);
  if(Math.min(x.length,y.length)<6)return false;
  if(x.includes(y)||y.includes(x))return true;
  const grams=new Set();
  for(let i=1;i<x.length;i++)grams.add(x.slice(i-1,i+1));
  let count=0;
  for(let i=1;i<y.length;i++)if(grams.delete(y.slice(i-1,i+1)))count++;
  return count>=5&&count/(Math.min(x.length,y.length)-1)>=.62;
}
export function findEchoes(text,items,protect=[]){
  const out=[];
  for(const m of text.matchAll(/“([^”\n]+)”|「([^」\n]+)」|『([^』\n]+)』|"([^"\n]+)"/gu)){
    const line=m[1]||m[2]||m[3]||m[4];
    if(protect.some(q=>q.includes(line)))continue;
    const hits=items.filter(s=>typeof s==='string'&&shared(line,s));
    if(!hits.length)continue;
    out.push({id:hash('direction:'+m.index+line).slice(0,22),category:'dialogue',quote:m[0],start:m.index,
      end:m.index+m[0].length,severity:'review',message:'对白与写作要求近似，核对人物说这句话的必要性。',source:hits[0].slice(0,320)});
  }
  return out;
}
