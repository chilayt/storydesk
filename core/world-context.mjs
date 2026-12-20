import { WORLD_SOURCE_KINDS } from './catalog.mjs';
import { RESEARCH_SETTINGS_FOLDER, researchNatures } from './research.mjs';
import { findLocationReferences, locationMapVersion } from './location-maps.mjs';
import {queryContext,associationProbe,relatedByMember,sharedPassageProbe,inactiveSource} from './setting-associations.mjs';

const recordKinds = new Set(['organization', 'location', 'item']);
const pendingStatuses = new Set(['candidate', 'unknown', 'abandoned']);
const lower = value => typeof value === 'string' ? value.normalize('NFKC').trim().toLocaleLowerCase() : '';

function nameScore(term, title, aliases) {
  const names = [title, ...(Array.isArray(aliases) ? aliases : String(aliases || '').split(/[，、,]/u))].map(lower);
  return names.includes(term) ? 6 : names.some(name => name.includes(term)) ? 4 : 0;
}

function searchableBody(text) {
  return text.replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, '')
    .replace(/<!-- storydesk:[^\r\n]+:start -->[\s\S]*?<!-- storydesk:[^\r\n]+:end -->/g, '').trim();
}
function excerpt(text, term, offset) {
  const body = searchableBody(text);
  const at = Math.max(0, (offset??body.toLocaleLowerCase().indexOf(term)) - 75);
  return body.slice(at, at + 430);
}

const isResearch = (doc, metadata) => !!metadata?.research || doc.path.startsWith(RESEARCH_SETTINGS_FOLDER + '/');

function researchInScope(metadata, chapter) {
  if (!metadata?.research) return false;
  const { fromChapter, toChapter } = metadata.research;
  if (fromChapter == null && toChapter == null) return true;
  return Number.isInteger(chapter) &&
    (fromChapter == null || chapter >= fromChapter) && (toChapter == null || chapter <= toChapter);
}

function rulingDocuments(workspace) {
  return new Set(workspace.project.approvals.filter(a => a.kind === 'ruling' && a.status === 'active')
    .map(a => a.documentId + ':' + a.sourceHash));
}

function settingConfirmed(workspace, doc, metadata, approvals) {
  return !!metadata?.confirmed && approvals.has(doc.id + ':' + doc.hash) && !workspace.project.externalChanges[doc.id];
}

function researchReference(doc, metadata, content, term = '') {
  const entries = Array.isArray(metadata.research.sources) ? metadata.research.sources : [];
  const sources = entries.filter(source => source?.type === 'web' && typeof source.title === 'string' &&
      typeof source.url === 'string' && source.url.length <= 360)
    .slice(0, 1).map(source => ({ title: source.title.slice(0, 65), url: source.url }));
  return { title: doc.title, path: doc.path, nature: metadata.nature, scope: metadata.scope,
    status: `作者已确认 · ${researchNatures[metadata.nature] || '设定'}`,
    excerpt: excerpt(content, term), ...(sources.length ? { sources } : {}) };
}

export async function relevantConfirmedSettings(workspace, chapter, hints, readPinned) {
  const approvals = rulingDocuments(workspace), search = lower(hints);
  const matches = [];
  for (const doc of workspace.documents) {
    if (doc.error || doc.historical || !WORLD_SOURCE_KINDS.has(doc.kind)) continue;
    const meta = workspace.project.settingMeta?.[doc.id];
    if (!settingConfirmed(workspace, doc, meta, approvals) || isResearch(doc, meta) && !researchInScope(meta, chapter)) continue;
    const terms = [doc.title, ...(Array.isArray(doc.aliases) ? doc.aliases : [])].map(lower);
    const term = terms.find(name => name.length >= 2 && search.includes(name));
    if (!term) continue;
    const content = await readPinned(doc.path, doc.hash);
    if (!content?.trim()) continue;
    matches.push({ title: doc.title, status: '作者已确认', excerpt: excerpt(content, term) });
    if (matches.length >= 3) break;
  }
  return matches;
}

export async function confirmedResearchSettings(workspace, chapter, hints, readPinned) {
  const approvals = rulingDocuments(workspace);
  const search = lower(hints);
  const choices = [];
  for (const doc of workspace.documents) {
    if (doc.kind !== 'setting' || doc.error) continue;
    const meta = workspace.project.settingMeta?.[doc.id];
    if (!researchInScope(meta, chapter) || !settingConfirmed(workspace, doc, meta, approvals)) continue;
    const title = lower(doc.title);
    const terms = title.split(/[\s、，：·/()（）-]+/u).filter(word => word.length > 1);
    const relevance = title && search.includes(title) ? 4 : terms.some(word => search.includes(word)) ? 2 : 0;
    choices.push({ doc, meta, relevance });
  }
  choices.sort((a, b) => b.relevance - a.relevance || String(b.meta.updated_at).localeCompare(String(a.meta.updated_at)));
  const settings = [];
  let chars = 0;
  for (const { doc, meta } of choices.slice(0, 4)) {
    const content = await readPinned(doc.path, doc.hash);
    if (typeof content !== 'string') continue;
    const reference = researchReference(doc, meta, content);
    chars += JSON.stringify(reference).length;
    if (chars > 2400) break;
    settings.push(reference);
    if (settings.length >= 3) break;
  }
  return settings;
}

export function worldContextVersion(workspace) {
  const sources = workspace.documents.filter(doc => WORLD_SOURCE_KINDS.has(doc.kind))
    .map(doc => [doc.id, doc.hash, doc.kind]).sort();
  const cards = workspace.records.filter(record => recordKinds.has(record.kind))
    .map(record => [record.id, workspace.project.managedHeads?.[`_创作管理/资料/${record.id}.md`]?.hash, !!record.externalPending]).sort();
  const versions = new Set(sources.map(([id, hash]) => id + ':' + hash));
  const adopted = workspace.project.approvals.filter(approval => approval.kind === 'ruling' &&
    approval.status === 'active' && versions.has(approval.documentId + ':' + approval.sourceHash))
    .map(approval => approval.id).sort();
  const maps = locationMapVersion(workspace);
  return maps ? [sources, cards, adopted, maps] : [sources, cards, adopted];
}

export async function findWritingSetting(workspace, query, readPinned, chapter = null, { researchChapter = chapter } = {}) {
  const term = lower(query);
  if (!term) return { scope: '本作品设定与档案', matches: [] };
  const places = await findLocationReferences(workspace, query, readPinned, { lookup: true });
  const matches = places.map(place => ({ ...place, kind: 'location',
    status: place.map.available ? '作者指定现行地图' : '指定地图文件不可用', path: place.map.path }));
  const linkedPaths = new Set(places.flatMap(place => place.settings.map(setting => setting.path)));
  const historicalPaths = new Set(workspace.locationMaps?.historicalPaths);
  const indexed = new Set([...WORLD_SOURCE_KINDS].flatMap(kind =>
    workspace.index.search(workspace.project.id, query, kind).map(row => row.id)));
  const approvals = rulingDocuments(workspace);
  const candidates = [], pool = [];
  const coverage={scanned:0,limit:120,perFile:2400,partial:false,eligible:0,considered:0};
  const ctx=queryContext(workspace.project.characters,term);
  const probe=associationProbe(ctx);
  const hidden=new Set(workspace.project.hiddenChapterMaterials||[]);
  const currentScope = !chapter || chapter >= Math.max(1, ...workspace.documents.filter(d => d.kind === 'chapter').map(d => d.chapter || 0));
  for (const doc of workspace.documents.filter(d => WORLD_SOURCE_KINDS.has(d.kind) && !d.error)) {
    if (linkedPaths.has(doc.path) || historicalPaths.has(doc.path)||doc.historical||doc.generated||hidden.has(doc.id)) continue;
    const meta = workspace.project.settingMeta?.[doc.id];
    const confirmed = settingConfirmed(workspace, doc, meta, approvals);
    if (isResearch(doc, meta) && (!confirmed || !researchInScope(meta, researchChapter))) continue;
    const byTitle=nameScore(term,doc.title,doc.aliases);
    coverage.eligible++;
    const score=byTitle||(indexed.has(doc.id)||doc.text?.includes(term)?1:0);
    if(score){
      candidates.push({doc,meta,confirmed,score:score*3+(confirmed?2:0),direct:true});
    }else if(!workspace.project.externalChanges[doc.id]&&!isResearch(doc,meta)&&term.length>=2&&!ctx.ambiguous){
      coverage.scanned++;
      if(doc.text?.length>coverage.perFile)coverage.partial=true;
      const body=doc.text;
      if(!body||inactiveSource(body)||inactiveSource(doc.title))continue;
      const link=probe(body,coverage.perFile);
      if(link)candidates.push({doc,meta,confirmed,...link});
      else pool.push({doc,meta,confirmed,body});
    }
  }
  for (const record of workspace.records.filter(r => recordKinds.has(r.kind) && !r.damaged && !r.externalPending &&
    !r.unreviewedExternal && !pendingStatuses.has(r.status))) {
    const score = nameScore(term, record.title, record.details?.aliases) || (lower(record.body).includes(term) ? 1 : 0);
    if(score)candidates.push({record,score:score*3+(record.status==='active'?2:0),direct:true});
    else{
      const link=relatedByMember(ctx,record,chapter);
      if(link)candidates.push({record,...link});
    }
  }
  const name = id => workspace.project.characters.find(c => c.id === id && c.status !== 'merged')?.name;
  const roleCount=candidates.filter(c=>c.matchedBy==='关系称谓待辨').length;
  const order=(a,b)=>b.score-a.score||Number(!!b.confirmed)-Number(!!a.confirmed)||
    String(a.doc?.path||a.record?.id).localeCompare(String(b.doc?.path||b.record?.id));
  const queue=candidates.sort(order).slice(0,12);
  coverage.considered=queue.length;
  if(queue.length<candidates.length||roleCount>2)coverage.partial=true;
  const seeds=[];
  for(let i=0;i<=queue.length;i++){
    if (matches.length >= 3) break;
    if(i===queue.length){
      const additions=[];
      const probes=seeds.map(s=>({find:sharedPassageProbe(s.excerpt),path:s.path}));
      for(const row of pool)for(const seed of probes){
        if(!seed.find(row.body))continue;
        const link=seed.find(searchableBody(row.body));
        if(link){additions.push({...row,...link,via:seed.path});break;}
      }
      const available=coverage.limit-coverage.considered;
      coverage.considered+=Math.min(available,additions.length);
      if(additions.length>3-matches.length)coverage.partial=true;
      queue.push(...additions.sort(order).slice(0,Math.min(available,3-matches.length)));
      seeds.length=0;
      if(i===queue.length)break;
    }
    const {doc,meta,confirmed,record,anchor=term,matchedBy,terms,via,direct}=queue[i];
    if(matchedBy==='关系称谓待辨'&&roleCount>2)continue;
    const hint={matchedBy:matchedBy||'直接匹配',...(terms?{terms}:{}),...(via?{via}:{}),
      ...(matchedBy||ctx.ambiguous?{relationHint:ctx.ambiguous?'称谓重名，不得据此确定身份':'关联候选，须核实人物身份、时点和原句，不能直接认定事实或知情'}:{})};
    if (doc) {
      const content = await readPinned(doc.path, doc.hash);
      if (typeof content !== 'string') continue;
      const source={...hint,documentId:doc.id,sourceHash:doc.hash};
      if (meta?.research) matches.push({ ...source,kind: doc.kind, ...researchReference(doc, meta, content, term) });
      else {
        const passage=excerpt(content,anchor,queue[i].offset);
        if(!direct&&!terms.every(t=>lower(passage).includes(t)))continue;
        const inactive=inactiveSource(passage)||inactiveSource(doc.title)||inactiveSource(content);
        if(direct&&!inactive&&!ctx.ambiguous&&term.length>=2&&!workspace.project.externalChanges[doc.id])seeds.push({excerpt:passage,path:doc.path});
        matches.push({ ...source,title: doc.title, kind: doc.kind, path: doc.path,
        status: confirmed ? '作者已确认' : '待核对原档', nature: meta?.nature, scope: meta?.scope,
        ...(confirmed && !inactive && meta.summary ? { authorNote: meta.summary.slice(0, 300) } : {}),
        excerpt: passage, ...(inactive?{status:'旧稿或废弃内容，仅供辨别版本，不能视为现行设定'}:{}) });
      }
    } else {
      const path = `_创作管理/资料/${record.id}.md`;
      const registered = workspace.project.managedHeads?.[path];
      if (!registered || typeof await readPinned(path, registered.hash) !== 'string') continue;
      const details = record.details || {};
      const members = record.kind === 'organization' && Array.isArray(details.members) ? details.members
        .filter(m => !chapter || (!m.fromChapter || m.fromChapter < chapter) && (!m.toChapter || m.toChapter >= chapter))
        .map(m => ({ name: name(m.characterId), role: String(m.role || '').slice(0, 60) })).filter(m => m.name).slice(0, 6) : [];
      const maps = record.kind === 'location' ? workspace.documents.filter(d => d.kind === 'attachment' && details.attachmentDocIds?.includes(d.id))
        .map(d => d.title).slice(0, 4) : [];
      matches.push({ ...hint,recordId:record.id,sourceHash:registered.hash,title: record.title, kind: record.kind, path, excerpt: excerpt(record.body, anchor),
        status: record.status === 'active' ? '作者维护的档案' : record.status === 'planned' ? '作者已定计划' : '作者档案',
        ...(members.length ? { members } : {}), ...(maps.length ? { maps } : {}),
        ...(record.kind === 'location' && details.region ? { region: String(details.region).slice(0, 120) } : {}),
        ...(record.kind === 'item' && currentScope && details.currentHolderId ? { currentHolder: name(details.currentHolderId) } : {}) });
    }
  }
  if(matches.length>=3)coverage.partial=true;
  return { scope: '仅查本作品可见设定与档案，最多返回三项。关系称谓和共现只是补查线索，不证明身份、知情或事实。'+
    (coverage.partial?'检索有截限，可能遗漏，请按具体人名、关系或事件补查。':''), coverage, matches:matches.slice(0,3) };
}
