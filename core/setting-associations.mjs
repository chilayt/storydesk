// All indices below are query-local and only see the eligible work view.
const normalize=s=>String(s||'').normalize('NFKC').trim().toLowerCase();
const roles=/(?:兄弟|姐妹|兄妹|姐弟|师徒|师兄弟|同门|师生|夫妻|夫妇|父女|父子|母女|母子|祖孙|搭档|同事|邻居|合伙人)$/u;
const weak=/^(?:知道|看到|今天|昨天|明天|当时|曾经|后来|已经|没有|可以|自己|他们|她们|告诉|一起|一个|两个|这次|那天|时候|因为|所以|还是|之前|之后|不是|不能|什么|原来|一直|可能|过去)$/u;
const retired=/(?:^|[。；\n])\s*(?:【|\[|#\s*)?(?:已废弃|废弃|弃用|已弃用|作废|已作废|废案|旧稿|过期|已过期|已撤回)(?:的|版|稿|分支|[:：\]】\s_-]|$)/u;
export const inactiveSource=text=>retired.test((text||'').slice(0,650));

export function queryContext(characters,term){
  const owners=new Map();
  for(const c of characters){
    if(c.status==='merged')continue;
    for(const n of new Set([c.name,...(Array.isArray(c.aliases)?c.aliases:[])].map(normalize))){
      if(n.length<2)continue;
      owners.set(n,owners.has(n)?null:c);
    }
  }
  const tokens=term.split(/[\s、，,。;；/：:]+/u).filter(x=>x.length>=2).slice(0,6);
  const names=[...owners.keys()].filter(n=>term.includes(n)).sort((a,b)=>b.length-a.length);
  const keys=names.filter((n,i)=>!names.slice(0,i).some(before=>before.includes(n)));
  const ambiguous=keys.some(n=>!owners.get(n));
  const people=new Set(keys.map(n=>owners.get(n)).filter(Boolean));
  const aliases=ambiguous?[]:[...owners].filter(([,c])=>people.has(c)).map(([n])=>n);
  const role=term.match(roles)?.[0];
  return {term,ambiguous,people,aliases,tokens,role:role!==term?role:null};
}

// Cheap pass on the existing in-memory catalogue. Rank small windows around
// hits only; never load a new document to decide whether to read it.
export function associationProbe(ctx){
  const keys=[...new Set([...ctx.aliases,...(ctx.tokens.length>1?ctx.tokens:[]),ctx.role].filter(Boolean))];
  const plain=keys.every(s=>/^[\p{Script=Han}]+$/u.test(s));
  return (text,size)=>{
    if(!keys.length)return;
    const body=plain?text:normalize(text);
    for(const key of keys){
      const at=body.indexOf(key);
      if(at<0)continue;
      const from=Math.max(0,at-Math.floor(size/2));
      const link=relatedByText(ctx,body.slice(from,from+size));
      if(link)return link;
    }
  };
}

export function relatedByText(ctx,body){
  if(ctx.ambiguous||ctx.term.length<2||inactiveSource(body))return;
  const snippet=normalize(body);
  const hits=ctx.tokens.filter(t=>snippet.includes(t));
  if(hits.length>=2)return {anchor:hits[0],matchedBy:'关键词组合',terms:hits,score:2.7};
  const aliases=ctx.aliases.filter(n=>snippet.includes(n));
  if(aliases.length)return {anchor:aliases[0],matchedBy:'人物称谓',terms:aliases.slice(0,3),score:2.5};
  if(ctx.role&&snippet.includes(ctx.role)){
    const prefix=ctx.term.slice(0,-ctx.role.length);
    const families=[...snippet.matchAll(/([\p{Script=Han}])家(?:兄弟|姐妹|兄妹|姐弟|夫妇|夫妻|父女|父子|母女|母子|祖孙)/gu)];
    if(families.some(m=>!prefix.includes(m[1])))return;
    return {anchor:ctx.role,matchedBy:'关系称谓待辨',terms:[ctx.role],score:1.5};
  }
}

export function relatedByMember(ctx,record,chapter){
  if(ctx.ambiguous||record.status!=='active'||record.kind!=='organization')return;
  for(const c of ctx.people)if(record.details?.members?.some?.(m=>m.characterId===c.id&&
      (!m.fromChapter&&!m.toChapter||Number.isInteger(chapter)&&(!m.fromChapter||m.fromChapter<chapter)&&(!m.toChapter||m.toChapter>=chapter))))
    return {anchor:normalize(c.name),matchedBy:'成员记录',terms:[c.name],score:5};
}

// Require two disjoint short anchors shared by the same pair of passages.
// No graph walk, no expansion from an expanded candidate or a hidden document.
export function sharedPassageProbe(seed){
  const keys=new Set();
  for(const word of seed.match(/[\p{Script=Han}]{2,}/gu)||[]){
    for(let i=0;i<word.length-1;i++){
      const k=word.slice(i,i+2);
      if(!weak.test(k))keys.add(k);
    }
  }
  if(keys.size<2||inactiveSource(seed))return ()=>undefined;
  // Only two-Han-character literals are admitted into this expression.
  const probe=new RegExp([...keys].join('|'),'gu');
  return body=>{
    let previous=null,hit;
    probe.lastIndex=0;
    while((hit=probe.exec(body))){
      if(previous&&hit[0]!==previous[0]&&hit.index-previous.index<110&&
        !/[\n。！？]/u.test(body.slice(previous.index,hit.index))){
        return {anchor:previous[0],matchedBy:'同段共现待辨',terms:[previous[0],hit[0]],score:1,offset:previous.index};
      }
      previous=hit;
    }
  };
}
