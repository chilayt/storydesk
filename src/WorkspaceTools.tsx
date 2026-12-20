import React, { useEffect, useState } from 'react';
import type { AppContext, Navigation, Page, SourceDocument } from './domain';
import { Badge, Empty, Icon } from './components';
import { ReferenceButton } from './DiscussionReference';
import { RevealSourceButton } from './LocalFileActions';
import { DraftImport, NewChapterDraft, importDate, isImportedLibraryText, newestImportFirst } from './DraftImport';

const Reader = React.lazy(() => import('./Reader').then(m => ({ default: m.Reader })));
const Characters = React.lazy(() => import('./Characters').then(m => ({ default: m.Characters })));
const Library = React.lazy(() => import('./Knowledge').then(m => ({ default: m.Library })));
const Boards = React.lazy(() => import('./Knowledge').then(m => ({ default: m.Boards })));
const Obligations = React.lazy(() => import('./Obligations'));
const ResearchTool = React.lazy(() => import('./ResearchTool'));
const ManuscriptReview = React.lazy(() => import('./ManuscriptReview'));
const BookReview = React.lazy(() => import('./BookReview'));
const Updates = React.lazy(() => import('./UpdatesSettings').then(m => ({ default: m.Updates })));

export const workspaceToolPages = new Set<Page>(['reader', 'manuscript', 'book-review', 'characters', 'settings-docs', 'plot', 'entities', 'library', 'obligations', 'research', 'updates', 'attachment']);
export const pageLabels: Record<Page, string> = {
  cowriting: '创作空间', overview: '作品总览', reader: '正文', characters: '人物档案', 'settings-docs': '世界观设定',
  plot: '剧情总览', entities: '地点 · 势力 · 道具', library: '资料库', obligations: '场景与核对',
  manuscript: '稿件核对', 'book-review': '全书核对', research: '查资料', updates: '更新与核对', settings: '作品设置',
  attachment: '地图', extensions: '写作扩展', 'extension-draft': '创建写作扩展',
};

export const workspaceCards: { label?: string; icon: string; hint: string; nav: Navigation }[] = [
  { label: '正文与草稿', icon: 'book', hint: '读原文、编辑和引用', nav: { page: 'reader' } },
  { icon: 'users', hint: '查人物、关系与来源', nav: { page: 'characters' } },
  { icon: 'folder', hint: '浏览作品文件和设定', nav: { page: 'library' } },
  { label: '地点与地图', icon: 'map', hint: '打开现行图和地点档案', nav: { page: 'entities', tab: 'location' } },
  { icon: 'world', hint: '读世界观和作者裁定', nav: { page: 'settings-docs' } },
  { icon: 'plot', hint: '卷纲、事件和伏笔', nav: { page: 'plot' } },
  { icon: 'check', hint: '本章用词、对白和文风', nav: { page: 'manuscript' } },
  { icon: 'book', hint: '跨章时间线与证据', nav: { page: 'book-review' } },
  { icon: 'inbox', hint: '归档建议与处理记录', nav: { page: 'updates' } },
  { icon: 'shield', hint: '逐场检查应落实的内容', nav: { page: 'obligations' } },
  { icon: 'search', hint: '联网查证与资料候选', nav: { page: 'research' } },
  { icon: 'home', hint: '作品进度与资料概况', nav: { page: 'overview' } },
];

export function WorkspaceShelf({ onNavigate, onDocument, onEvidence }: {
  onNavigate: (nav: Navigation) => void; onDocument: () => void; onEvidence: () => void;
}) {
  const [query, setQuery] = useState('');
  const match = (text: string) => text.toLowerCase().includes(query.trim().toLowerCase());
  const cards = workspaceCards.filter(item => match((item.label || pageLabels[item.nav.page]) + ' ' + item.hint));
  const groups: { title: string; pages: Page[] }[] = [
    { title: '文稿与核对', pages: ['reader', 'manuscript', 'book-review', 'updates', 'obligations'] },
    { title: '人物、设定与剧情', pages: ['characters', 'library', 'entities', 'settings-docs', 'plot', 'overview'] },
    { title: '查证', pages: ['research'] },
  ];
  const showDocument = match('当前文稿 章纲 正文 草稿 试写');
  const showEvidence = match('本次依据 参考来源 版本');
  return <div className="dock-shelf">
    <label className="dock-search"><Icon name="search" size={16}/><input aria-label="搜索工作区入口" placeholder="查找文件或工具" value={query} onChange={e => setQuery(e.target.value)}/></label>
    {(showDocument || showEvidence) && <section className="dock-shelf-section">
      <h3>当前对话</h3>
      <div className="dock-card-grid">
        {showDocument && <button onClick={onDocument}><Icon name="edit"/><strong>当前文稿</strong><small>章纲、草稿和试写</small></button>}
        {showEvidence && <button onClick={onEvidence}><Icon name="link"/><strong>本次依据</strong><small>查看本轮资料和版本</small></button>}
      </div>
    </section>}
    {groups.map(group => {
      const entries = cards.filter(item => group.pages.includes(item.nav.page));
      return entries.length > 0 && <section className="dock-shelf-section" key={group.title}>
        <h3>{group.title}</h3>
        <div className="dock-card-grid">
          {entries.map(item => <button key={item.nav.page} onClick={() => onNavigate(item.nav)}>
            <Icon name={item.icon}/><strong>{item.label || pageLabels[item.nav.page]}</strong><small>{item.hint}</small>
          </button>)}
        </div>
      </section>;
    })}
    {query.trim() && !cards.length && !showDocument && !showEvidence && <p className="muted">没有匹配的工作区入口。</p>}
  </div>;
}

function Attachment({ ctx, id }: { ctx: AppContext; id?: string }) {
  const doc = ctx.work.documents.find(row => row.id === id && row.kind === 'attachment');
  const place = ctx.work.locationMaps?.find(row => row.map.documentId === id);
  if (!doc) return <Empty title="地图文件不可用" detail="可以在地点档案核对现行图的路径。"/>;
  const url = `storydesk-map://preview/${ctx.work.id}/${doc.id}?v=${encodeURIComponent(doc.modified || '')}`;
  const label = place ? `${place.map.title} ${place.map.version}` : doc.title;
  const image = /\.(?:svg|png|jpe?g|webp)$/i.test(doc.path);
  return <section className="dock-attachment">
    <div className="dock-attachment-head"><strong>{label}</strong><small>{doc.path}</small>
      <div className="actions">{place && <ReferenceButton item={{ kind: 'map', id: place.id, title: place.name, documentId: doc.id, version: place.map.version }}/>}
        <RevealSourceButton ctx={ctx} documentId={doc.id} compact/>
        <button onClick={() => ctx.act(() => ctx.call('openSource', { documentId: doc.id }))}>在系统中打开</button></div>
    </div>
    {image ? <img src={url} alt={label}/> : /\.html$/i.test(doc.path) ?
      <iframe key={url} src={url} sandbox="allow-scripts" title={label}/> : <Empty title="请在系统中打开此附件"/>}
    {place && <div className="dock-attachment-sources">{place.summary && <p>{place.summary}</p>}
      {place.sources.filter(row => row.documentId).map(row => <button className="text-button" key={row.path}
        onClick={() => ctx.navigate({ page: 'reader', documentId: row.documentId! })}>{row.title}</button>)}</div>}
  </section>;
}

function ManuscriptFiles({ ctx, initialTab }: { ctx: AppContext; initialTab?: string }) {
  const [filter, setFilter] = useState<'chapter' | 'draft'>(initialTab === 'draft' ? 'draft' : 'chapter');
  const [query, setQuery] = useState('');
  const [draftImport, setDraftImport] = useState<{ source?: SourceDocument } | null>(null);
  const [newDraft, setNewDraft] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [restoreIds, setRestoreIds] = useState<string[]>([]);
  useEffect(() => { if (initialTab === 'draft') setFilter('draft'); }, [initialTab]);
  const matches = (doc: SourceDocument) => !query.trim() ||
    `${doc.title} ${doc.path} 第${doc.chapter ?? doc.draftChapterHint ?? ''}章`.includes(query.trim());
  const showingDrafts = filter === 'draft';
  const documents = ctx.work.documents.filter(doc => doc.kind === filter && !ctx.work.hiddenChapterMaterials?.includes(doc.id) &&
    matches(doc)).sort(showingDrafts ? newestImportFirst : (a, b) => (a.chapter || 0) - (b.chapter || 0));
  const imports = showingDrafts ? ctx.work.documents.filter(doc => isImportedLibraryText(doc) && doc.draftChapterHint &&
    !doc.error && !doc.historical).sort(newestImportFirst) : [];
  const matchingImports = imports.filter(matches);
  const archived = showingDrafts ? Object.values(ctx.work.sourceHistory?.retired || {}).filter(doc => doc.archivedByAuthor && matches(doc))
    .sort((a, b) => b.at.localeCompare(a.at)) : [];
  const selected = archived.filter(doc => restoreIds.includes(doc.id));
  async function restore(rows: typeof archived) {
    if (restoring || !rows.length) return;
    setRestoring(true);
    try {
      const files = rows.map(doc => ({ documentId: doc.id, sourceHash: doc.hash }));
      const saved = await ctx.act(() => ctx.call('restoreWorkspaceFile', { files }), '已恢复到原位置');
      if (saved) setRestoreIds([]);
    } finally { setRestoring(false); }
  }
  return <div className="dock-shelf manuscript-files">
    <div className="manuscript-file-toolbar">
      <div className="tabs" aria-label="稿件类型">
        <button className={!showingDrafts ? 'active' : undefined} aria-pressed={!showingDrafts} onClick={() => setFilter('chapter')}>正文</button>
        <button className={showingDrafts ? 'active' : undefined} aria-pressed={showingDrafts} onClick={() => setFilter('draft')}>草稿</button>
      </div>
      {showingDrafts && <div className="studio-actions">
        <button type="button" className="primary" onClick={() => setNewDraft(true)}><Icon name="plus" size={16}/>新建草稿</button>
        <button type="button" onClick={() => setDraftImport({})}><Icon name="upload" size={16}/>导入草稿</button>
      </div>}
    </div>
    <label className="dock-search"><Icon name="search" size={16}/><input aria-label="筛选文稿" placeholder="输入章名或章号" value={query} onChange={e => setQuery(e.target.value)}/></label>
    {documents.length > 0 && <div className="dock-detail-list">
      {documents.map(doc => <button key={doc.id} className={showingDrafts ? 'draft-file-row' : undefined}
        onClick={() => ctx.navigate({ page: 'reader', documentId: doc.id })}>
        <span>{doc.title}</span> <Badge status={doc.status}/>
        {showingDrafts && <small>{doc.path.split('/').at(-1)}{doc.importedAt && ` · 导入于 ${importDate(doc.importedAt)}`}</small>}
      </button>)}
    </div>}
    {!documents.length && matchingImports.length > 0 && <p className="muted">还没有登记的草稿。可选下方资料库原件存为草稿。</p>}
    {matchingImports.length > 0 && <section aria-labelledby="imported-manuscripts-heading">
      <h3 id="imported-manuscripts-heading">资料库中的章节稿件</h3>
      <div className="dock-detail-list">
        {matchingImports.map(doc => <button key={doc.id} className="draft-file-row" type="button"
          title={`存为第${doc.draftChapterHint}章草稿`} onClick={() => setDraftImport({ source: doc })}>
          <span>{doc.title}</span><Badge>{doc.id === imports[0]?.id ? '最近导入' : '存为草稿'}</Badge>
          <small>{doc.path.split('/').at(-1)} · {importDate(doc.importedAt || doc.modified)}</small>
        </button>)}
      </div>
    </section>}
    {!documents.length && !matchingImports.length && <Empty title={query.trim() ? '没有匹配的文稿' : showingDrafts ? '还没有章节草稿' : '这里还没有正文'}
      detail={showingDrafts && !query.trim() ? '新建空白草稿，或导入已有文稿。' : undefined}/>}
    {!!archived.length && <details className="workspace-archive-list">
      <summary>已归档文件（{archived.length}）</summary>
      {archived.length > 1 && <button type="button" disabled={restoring || !selected.length}
        onClick={() => void restore(selected)}>恢复所选（{selected.length}）</button>}
      {archived.map(doc => <div key={doc.id} className="workspace-archive-row">
        {archived.length > 1 && <input type="checkbox" aria-label={'选择恢复 ' + doc.title}
          disabled={restoring || selected.length >= 12 && !restoreIds.includes(doc.id)} checked={restoreIds.includes(doc.id)}
          onChange={event => setRestoreIds(event.target.checked ? [...restoreIds, doc.id] : restoreIds.filter(id => id !== doc.id))}/>}
        <div>
        <strong>{doc.title}</strong><small className="studio-path">{doc.path}</small></div>
        <button type="button" disabled={restoring} onClick={() => void restore([doc])}>恢复</button></div>)}
    </details>}
    {draftImport && <DraftImport ctx={ctx} initialDocument={draftImport.source}
      chapter={draftImport.source?.draftChapterHint ?? ctx.work.nextChapter ?? ctx.work.stats.latestFile + 1}
      onClose={() => setDraftImport(null)} onSaved={() => { setQuery(''); setDraftImport(null); }}/>}
    {newDraft && <NewChapterDraft ctx={ctx} chapter={ctx.work.nextChapter ?? ctx.work.stats.latestFile + 1}
      onClose={() => setNewDraft(false)} onSaved={draft => {
        setNewDraft(false); setQuery(''); ctx.navigate({ page: 'reader', documentId: draft.id });
      }}/>}
  </div>;
}

export function WorkspaceTools({ ctx, nav, active }: { ctx: AppContext; nav: Navigation; active?: boolean }) {
  return <div className={`workspace-tool tool-${nav.page}`} role="region" aria-label={`${pageLabels[nav.page]}工具`}>
    <React.Suspense fallback={<Empty title="正在打开工具…"/>}>
      {nav.page === 'reader' ? nav.documentId || nav.newChapterNumber !== undefined
        ? <Reader ctx={ctx} nav={nav}/> : <ManuscriptFiles ctx={ctx} initialTab={nav.tab}/> : nav.page === 'characters' ? <Characters ctx={ctx} selectedId={nav.characterId}/>
        : nav.page === 'settings-docs' ? <Library ctx={ctx} settingsOnly/> : nav.page === 'library' ? <Library ctx={ctx}/>
          : nav.page === 'plot' || nav.page === 'entities' ? <Boards ctx={ctx} entities={nav.page === 'entities'} initialTab={nav.tab} initialChapter={nav.documentId}/>
            : nav.page === 'obligations' ? <Obligations ctx={ctx} nav={nav}/>
              : nav.page === 'research' ? <ResearchTool ctx={ctx} requestedId={nav.researchId}/>
                : nav.page === 'manuscript' ? <ManuscriptReview ctx={ctx} nav={nav} activeView={active}/>
                  : nav.page === 'book-review' ? <BookReview ctx={ctx} returnTo={nav.bookReviewReturn}/>
                    : nav.page === 'updates' ? <Updates ctx={ctx} initialTab={nav.tab}/>
                      : nav.page === 'attachment' ? <Attachment ctx={ctx} id={nav.documentId}/>
                        : null}
    </React.Suspense>
  </div>;
}
