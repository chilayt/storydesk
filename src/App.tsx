import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Work, Navigation, AppContext, SearchResult } from './domain';
import { kindLabels } from './domain';
import { Icon, Badge, Empty, Modal } from './components';
import windowAppearance from '../core/window-appearance.json';
import { WorkspaceTools, pageLabels, workspaceToolPages } from './WorkspaceTools';
import { WritingExtensions } from './WritingExtensions';
import { settingsGroups, settingsItems, settingsTab } from './settings-navigation';
import { DesktopMenu } from './DesktopMenu';
import appMark from '../assets/workbench-mark.png';
const Overview=React.lazy(()=>import('./Knowledge').then(m=>({default:m.Overview})));
const Cowriting=React.lazy(()=>import('./Cowriting'));
const Settings=React.lazy(()=>import('./UpdatesSettings').then(m=>({default:m.Settings})));

const navigation: { nav: Navigation; label: string; icon: string }[] = [
  { nav: { page: 'cowriting' }, label: '创作空间', icon: 'home' },
  { nav: { page: 'library' }, label: '资料库', icon: 'folder' },
  { nav: { page: 'entities', tab: 'location' }, label: '地图', icon: 'map' },
  { nav: { page: 'extensions' }, label: '写作扩展', icon: 'book' },
];
const dockId = (value: Navigation) => [value.page, value.documentId, value.characterId, value.researchId].filter(Boolean).join(':');
const dockLabel = (work: Work, value: Navigation) => {
  const doc = work.documents.find(row => row.id === value.documentId);
  if ((value.page === 'reader' || value.page === 'attachment') && doc) return doc.title;
  if (value.page === 'reader' && !value.documentId) return '正文与草稿';
  if (value.page === 'characters' && value.characterId) return work.characters.find(row => row.id === value.characterId)?.name || '人物档案';
  if (value.page === 'entities' && value.tab === 'location') return '地点与地图';
  return pageLabels[value.page];
};
export default function App() {
  const [work, setWork] = useState<Work | null>(null); const workRef = useRef<Work | null>(null);
  const pageBody = useRef<HTMLDivElement>(null);
  const [loading, setLoading] = useState(true); const [nav, setNav] = useState<Navigation>({ page: 'cowriting' });
  const inSettings = nav.page === 'settings';
  const inExtensions = nav.page === 'extensions' || nav.page === 'extension-draft';
  const travelLog = useRef<{ past: Navigation[]; future: Navigation[] }>({ past: [], future: [] });
  const [workspaceNav, setWorkspaceNav] = useState<Navigation | null>(null);
  const [dockTabs, setDockTabs] = useState<Navigation[]>([]);
  const [sidebarHost, setSidebarHost] = useState<HTMLDivElement | null>(null);
  const toolLocation = useRef<Navigation | null>(null);
  const toolHistory = useRef<Navigation[]>([]);
  const documentGuards = useRef(new Map<string, () => Promise<boolean>>());
  const registerDocumentLeave = useCallback((id: string, confirm: () => Promise<boolean>) => {
    documentGuards.current.set(id, confirm);
    return () => { if (documentGuards.current.get(id) === confirm) documentGuards.current.delete(id); };
  }, []);
  const confirmDocumentLeave = useCallback(async () => {
    const current = toolLocation.current;
    if (current?.page !== 'reader' || !current.documentId) return true;
    return await documentGuards.current.get(current.documentId)?.() ?? true;
  }, []);
  const [canGoBack, setCanGoBack] = useState(false);
  const [writingRequest, setWritingRequest] = useState<{ documentId?: string; chapterNumber?: number; prompt?: string; id: number }>();
  const navigationSequence = useRef(0);
  const [navigating, setNavigating] = useState(false);
  const [switchingWork, setSwitchingWork] = useState(false);
  const workSwitchLock = useRef(false);
  const mobileSwitch = useRef<{ id: string; restore: () => void } | null>(null);
  const displayedModel = useRef<{ requestId: string; workId: string; version: string } | null>(null);
  const [version, setVersion] = useState('');
  const [cutoff, setCutoff] = useState<number | null>(null); const [toast, setToast] = useState<{ text: string; error: boolean } | null>(null);
  const [search, setSearch] = useState(false); const [query, setQuery] = useState(''); const [results, setResults] = useState<SearchResult[]>([]);
  const [switcher, setSwitcher] = useState(false); const [works, setWorks] = useState<any[]>([]); const [busy, setBusy] = useState(0);
  const [newWork, setNewWork] = useState(false); const [newWorkName, setNewWorkName] = useState('');
  const [studioTheme, setStudioTheme] = useState<keyof typeof windowAppearance>(() => {
    const saved = localStorage.getItem('writing-theme');
    return saved === 'dark' || saved === 'paper' || saved === 'charcoal' ? saved : 'light';
  });
  const [captionHeight, setCaptionHeight] = useState<number | null>(null);
  const palette = windowAppearance[studioTheme];
  const [navHidden, setNavHidden] = useState(() => window.innerWidth < 900);
  const assignWork = (w: Work | null) => { workRef.current = w; setWork(w); };
  const notify = useCallback((text: string, error = false) => setToast({ text, error }), []);
  const callForWork = useCallback(async (workId:string|null, method:string, args:any={}) => {
    const value=await window.storyDesk.call(method,args,workId);
    if(workId && (method==='setKey'||(method==='updateSettings'&&(args.ai||args.modelProvider)))){
      window.dispatchEvent(new CustomEvent('storydesk-connection-changed',{detail:workId}));
    }
    return value;
  }, []);
  const call=useCallback((method:string,args:any={})=>callForWork(workRef.current?.id||null,method,args),[callForWork]);
  const refresh = useCallback(async () => {
    const origin = workRef.current?.id;
    const summary = await call('summary');
    if (origin === workRef.current?.id && summary.id === origin) assignWork(summary);
  }, [call]);
  const act = useCallback(async <T,>(action: () => Promise<T>, success?: string): Promise<T | undefined> => {
    setBusy(n => n + 1); try { const r = await action(); await refresh(); if (success) notify(success); return r; } catch (e: any) { notify(e.message, true); return undefined; } finally { setBusy(n => Math.max(0, n - 1)); }
  }, [refresh, notify]);
  const navigate = useCallback((destination: Navigation, back = false, direction?: 'past' | 'future') => {
    const { composerPrompt, ...location } = destination;
    const next = location.page === 'settings' ? { ...location, tab: settingsTab(location.tab) } : location;
    const request = ++navigationSequence.current, origin = workRef.current?.id;
    setNavigating(true);
    void (async () => {
      const current = toolLocation.current;
      if (nav.page === 'reader' && !(next.page === 'reader' && current?.documentId === next.documentId) &&
          !await confirmDocumentLeave()) return;
      await window.storyDesk.flushNow();
      if (request !== navigationSequence.current || origin !== workRef.current?.id) return;
      const { past, future } = travelLog.current;
      const from = nav.page === 'manuscript' && next.reviewDocumentId
        ? { ...nav, documentId: next.reviewDocumentId, reviewIssueId: next.reviewIssueId, reviewPane: next.reviewPane }
        : nav.page === 'book-review' && next.bookReviewReturn ? { ...nav, bookReviewReturn: next.bookReviewReturn }
        : nav.page === 'cowriting' ? { page: 'cowriting' as const } : nav;
      if (direction) {
        travelLog.current[direction].pop();
        travelLog.current[direction === 'past' ? 'future' : 'past'].push(from);
      } else if (JSON.stringify(nav) !== JSON.stringify(next)) {
        travelLog.current = { past: [...past.slice(-39), from], future: [] };
      }
      if (next.page === 'cowriting') {
        setWorkspaceNav(null);
        toolLocation.current = null; toolHistory.current = []; setCanGoBack(false);
        if (composerPrompt || next.documentId || next.newChapterNumber) setWritingRequest({
          documentId: next.documentId, chapterNumber: next.newChapterNumber, prompt: composerPrompt, id: request,
        });
      } else if (workspaceToolPages.has(next.page)) {
        const last = toolLocation.current;
        const returning = next.page === 'manuscript' && !!next.documentId && last?.reviewDocumentId === next.documentId;
        if (back || returning && toolHistory.current.at(-1)?.page === 'manuscript') toolHistory.current.pop();
        else if (!returning && last && JSON.stringify(last) !== JSON.stringify(next)) {
          const fromReview = last.page === 'manuscript' && next.page === 'reader' && next.reviewDocumentId;
          const origin = fromReview ? { ...last, documentId: next.reviewDocumentId, reviewIssueId: next.reviewIssueId, reviewPane: next.reviewPane }
            : last.page === 'book-review' && next.page === 'reader' && next.bookReviewReturn ? { ...last, bookReviewReturn: next.bookReviewReturn } : last;
          toolHistory.current = [...toolHistory.current.slice(-19), origin];
        }
        toolLocation.current = next;
        setDockTabs(rows => rows.some(row => dockId(row) === dockId(next))
          ? rows.map(row => dockId(row) === dockId(next) ? next : row) : [...rows, next]);
        setWorkspaceNav(next); setCanGoBack(toolHistory.current.length > 0);
      }
      setNav(next);
      if (next.page === 'settings' && !inSettings) setNavHidden(window.innerWidth <= 670);
      else if (window.innerWidth <= 670 || next.page !== 'settings' && window.innerWidth <= 900) setNavHidden(true);
    })().catch(e => notify(`切换前未能保存编辑：${e.message}`, true))
      .finally(() => { if (request === navigationSequence.current) setNavigating(false); });
  }, [confirmDocumentLeave, inSettings, nav, notify]);
  const travel = useCallback((direction: 'past' | 'future') => {
    if (navigating || switchingWork) return;
    const entry = travelLog.current[direction].at(-1);
    if (entry) navigate(entry, false, direction);
  }, [navigate, navigating, switchingWork]);
  const home = () => navigate({ page: 'cowriting' });
  const changeTheme = (theme: keyof typeof windowAppearance) => {
    localStorage.setItem('writing-theme', theme);
    setStudioTheme(theme);
  };
  useEffect(() => {
    const keys = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || (!event.ctrlKey && !event.metaKey) || event.altKey) return;
      if (event.key === '[' || event.key === ']') { event.preventDefault(); travel(event.key === '[' ? 'past' : 'future'); }
      if (event.key === ',' && workRef.current) { event.preventDefault(); navigate({ page: 'settings', tab: 'models' }); }
    };
    window.addEventListener('keydown', keys);
    return () => window.removeEventListener('keydown', keys);
  }, [navigate, travel]);
  useEffect(() => {
    window.storyDesk.call('appInfo').then(info => {
      setVersion(info.version);
      setCaptionHeight(info.nativeCaption ? info.captionHeight : 0);
      document.title = `章间 · ${info.version}`;
    }).catch(() => {});
    window.storyDesk.call('bootstrap').then(w => { if (!w.needsWork) assignWork(w); else if (w.error) notify(w.error, true); }).catch(e => notify(e.message, true)).finally(() => setLoading(false));
    let timer: ReturnType<typeof setTimeout>;
    const unsubscribe = window.storyDesk.subscribe(event => {
      if (event.type === 'cowriting-progress' || event.type.startsWith('mobile-work-switch-')) return;
      if (event.type === 'mobile-model-settings') {
        const { workId, requestId, version } = event;
        if (workRef.current?.id !== workId) return;
        void window.storyDesk.call('summary', {}, workId).then(summary => {
          if (workRef.current?.id !== workId || summary.settings.writingSettingsVersion !== version) return;
          displayedModel.current = { workId, requestId, version };
          assignWork(summary);
        }).catch(() => {});
        return;
      }
      if (event.type === 'warning' || event.type === 'fatal') notify(event.message, true);
      clearTimeout(timer); timer = setTimeout(() => { if (workRef.current) refresh().catch(() => {}); }, 200);
    });
    return () => { unsubscribe(); clearTimeout(timer); };
  }, [refresh, notify]);
  useLayoutEffect(() => {
    const pending = displayedModel.current;
    if (!pending || work?.id !== pending.workId || work.settings.writingSettingsVersion !== pending.version) return;
    displayedModel.current = null;
    void window.storyDesk.call('mobileModelSettingsDisplayed', pending, pending.workId).catch(() => {});
  }, [work]);
  useEffect(() => {
    if (captionHeight !== null) void window.storyDesk.call('setWindowTheme', { theme: studioTheme }).catch(e => notify(e.message, true));
  }, [captionHeight, studioTheme, notify]);
  useEffect(() => { if (!toast) return; const t = setTimeout(() => setToast(null), toast.error ? 14000 : 4500); return () => clearTimeout(t); }, [toast]);
  useEffect(() => {
    const narrow = window.matchMedia('(max-width: 900px)');
    const overlay = window.matchMedia('(max-width: 670px)');
    const usesOverlay = () => overlay.matches || !inSettings && narrow.matches;
    const resize = () => setNavHidden(usesOverlay());
    narrow.addEventListener('change', resize);
    overlay.addEventListener('change', resize);
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape' && usesOverlay()) setNavHidden(true); };
    window.addEventListener('keydown', escape);
    return () => { narrow.removeEventListener('change', resize); overlay.removeEventListener('change', resize); window.removeEventListener('keydown', escape); };
  }, [inSettings]);
  useEffect(() => { const listener = (e: KeyboardEvent) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setSearch(s => !s); } }; window.addEventListener('keydown', listener); return () => window.removeEventListener('keydown', listener); }, []);
  useEffect(() => { if (!search || !query.trim() || !work) { setResults([]); return; } let live = true; const t = setTimeout(() => call('search', { query }).then(r => { if (live) setResults(r); }).catch(e => notify(e.message, true)), 240); return () => { live = false; clearTimeout(t); }; }, [query, search, work?.id, call, notify]);
  function setWorkSwitchLock(locked: boolean) {
    workSwitchLock.current = locked;
    if (pageBody.current) pageBody.current.inert = locked;
    setSwitchingWork(locked);
  }
  function showWork(next: Work) {
    ++navigationSequence.current;
    assignWork(next); setNav({ page: 'cowriting' }); travelLog.current = { past: [], future: [] };
    setWorkspaceNav(null); setDockTabs([]); toolLocation.current = null; toolHistory.current = [];
    setCanGoBack(false); setWritingRequest(undefined); setCutoff(null); setSwitcher(false); setNewWork(false);
    setSearch(false); setQuery(''); setResults([]); setNavigating(false);
  }
  async function selectWork(method: string, args?: any) {
    if (workSwitchLock.current) return;
    setBusy(n => n + 1); setWorkSwitchLock(true);
    try {
      if (!await confirmDocumentLeave()) return;
      await window.storyDesk.flushNow();
      const next = await window.storyDesk.call(method, args);
      if (next) showWork(next);
    } catch (e: any) { notify(e.message, true); }
    finally { setBusy(n => n - 1); setWorkSwitchLock(false); }
  }
  useEffect(() => window.storyDesk.subscribe(event => {
    const pending = mobileSwitch.current;
    if (event.type === 'mobile-work-switch-prepare') {
      if (workSwitchLock.current || navigating || event.workId !== workRef.current?.id) {
        void window.storyDesk.call('mobileWorkSwitchFlushed', { id: event.id, busy: true }).catch(() => {});
        return;
      }
      const location = toolLocation.current, previousTools = toolHistory.current, previousTravel = travelLog.current;
      mobileSwitch.current = { id: event.id, restore: () => {
        setNav(nav); setWorkspaceNav(workspaceNav); setDockTabs(dockTabs); setCutoff(cutoff);
        setWritingRequest(writingRequest); setCanGoBack(canGoBack);
        toolLocation.current = location; toolHistory.current = previousTools; travelLog.current = previousTravel;
      } };
      setWorkSwitchLock(true);
      void window.storyDesk.flushNow().then(
        () => window.storyDesk.call('mobileWorkSwitchFlushed', { id: event.id, ok: true }),
        () => window.storyDesk.call('mobileWorkSwitchFlushed', { id: event.id, ok: false }),
      ).catch(() => {});
    } else if (pending && pending.id === event.id) {
      if (event.type === 'mobile-work-switch-apply') showWork(event.work);
      if (event.type === 'mobile-work-switch-restore') {
        assignWork(event.work);
        pending.restore();
      }
      if (event.type === 'mobile-work-switch-done') {
        mobileSwitch.current = null;
        setWorkSwitchLock(false);
      }
    }
  }), [nav, workspaceNav, dockTabs, cutoff, writingRequest, canGoBack, navigating]);
  const scopedCall = useCallback((method:string,args:any={})=>callForWork(work?.id||null,method,args),[work?.id,callForWork]);
  const pageRevision = navigationSequence.current;
  const context: AppContext | null = work ? { work, cutoff, call: scopedCall, refresh, navigate, notify, act,
    isNavigationCurrent: () => navigationSequence.current === pageRevision, registerDocumentLeave, confirmDocumentLeave } : null;
  useLayoutEffect(() => {
    if (inSettings && pageBody.current) pageBody.current.scrollTop = 0;
  }, [inSettings, nav.tab, nav.modelSettingsView, nav.quote]);
  const selectedSettings = settingsTab(nav.tab);
  const versionLabel = version ? `章间桌面版 ${version}` : '章间桌面版';
  const workspaceVisible = nav.page === 'cowriting' || workspaceToolPages.has(nav.page);
  const activeDock = workspaceNav ? dockId(workspaceNav) : null;
  const openWorkList = async () => {
    try { setWorks(await call('listWorks')); setSwitcher(true); }
    catch (error) { notify((error as Error).message, true); }
  };
  const openSettings = (tab: Parameters<typeof settingsTab>[0] = 'models') => navigate({ page: 'settings', tab });
  const openAppearance = () => openSettings('appearance');
  const openHelp = () => openSettings('help');
  const toggleSidebar = () => setNavHidden(hidden => !hidden);
  const windowNavigation = <nav className="window-navigation" aria-label="窗口导航">
    <button className="icon-button" aria-label={navHidden ? '展开侧栏' : '收起侧栏'} title={navHidden ? '展开侧栏' : '收起侧栏'}
      aria-expanded={!navHidden} onClick={toggleSidebar}><Icon name="panel" size={17}/></button>
    <button className="icon-button" aria-label="后退" title="后退 · Ctrl+[" disabled={navigating || switchingWork || !travelLog.current.past.length}
      onClick={() => travel('past')}><Icon name="back" size={17}/></button>
    <button className="icon-button" aria-label="前进" title="前进 · Ctrl+]" disabled={navigating || switchingWork || !travelLog.current.future.length}
      onClick={() => travel('future')}><Icon name="arrow" size={17}/></button>
  </nav>;
  function closeDock(item: Navigation) {
    const origin = workRef.current?.id, request = navigationSequence.current;
    void (async () => {
      if (activeDock === dockId(item) && !await confirmDocumentLeave()) return;
      await window.storyDesk.flushNow();
      if (origin !== workRef.current?.id || request !== navigationSequence.current) return;
      const remaining = dockTabs.filter(row => dockId(row) !== dockId(item));
      setDockTabs(remaining);
      if (activeDock === dockId(item)) navigate(remaining.at(-1) || { page: 'cowriting' });
    })().catch(e => notify(e.message, true));
  }
  return <div data-storydesk-page={nav.page} data-storydesk-settings={inSettings ? selectedSettings : undefined}
    className={`app-shell studio-shell studio-${studioTheme} tabbed-studio zhangjian-shell ${navHidden ? 'studio-nav-hidden' : ''} ${workspaceVisible ? 'workspace-mode' : 'management-mode'} workspace-page-${nav.page}`}
    style={{ '--studio-caption-height': `${captionHeight || 0}px`,
      ...Object.fromEntries(Object.entries(palette).map(([role, color]) => [`--studio-${role}`, color])) } as React.CSSProperties}>
    {!!captionHeight && <div className="window-caption">{windowNavigation}
      <DesktopMenu groups={[
        { label: '文件', commands: [
          { label: '打开作品', icon: 'folder', run: openWorkList, disabled: switchingWork },
          { label: '创建空作品', icon: 'plus', run: () => setNewWork(true), disabled: switchingWork },
        ] },
        { label: '编辑', commands: [
          { label: '搜索作品资料', icon: 'search', run: () => setSearch(true), disabled: !work, shortcut: 'Ctrl K' },
          { label: '设置', icon: 'settings', run: () => openSettings(), disabled: !work, shortcut: 'Ctrl ,' },
        ] },
        { label: '视图', commands: [
          { label: navHidden ? '展开侧栏' : '收起侧栏', icon: 'panel', run: toggleSidebar },
          { label: '外观', icon: 'panel', run: openAppearance, disabled: !work },
        ] },
        { label: '帮助', commands: [{ label: '帮助与反馈', icon: 'info', run: openHelp, disabled: !work }] },
      ]}/>
    </div>}
    {!navHidden && <button className="sidebar-scrim" aria-label="关闭导航" onClick={() => setNavHidden(true)}/>}
    <aside className="sidebar">
      <nav className="studio-rail" aria-label="作品导航">
        <img className="app-mark" src={appMark} width="28" height="28" alt="章间"/>
        <div className="rail-links">{navigation.map(item => <button key={item.nav.page} className={(item.nav.page === 'extensions' ? inExtensions : nav.page === item.nav.page) ? 'rail-active' : ''}
          title={item.label} aria-label={item.label} aria-current={(item.nav.page === 'extensions' ? inExtensions : nav.page === item.nav.page) ? 'page' : undefined}
          onClick={() => navigate(item.nav)} disabled={!work || navigating || switchingWork}><Icon name={item.icon}/></button>)}</div>
        <div className="rail-bottom">
          <DesktopMenu placement="above" groups={[{ label: '本机作者菜单', icon: 'users', commands: [
            { label: '作品设置', icon: 'settings', run: () => openSettings(), disabled: !work || navigating },
            { label: '个性化', icon: 'users', run: () => openSettings('personalization'), disabled: !work || navigating },
            { label: '帮助与反馈', icon: 'info', run: openHelp, disabled: !work || navigating },
          ] }]}/>
        </div>
      </nav>
      <div className="studio-conversations" hidden={inSettings}>
        <div className="studio-work-heading"><button className="work-switch" aria-label={work ? '当前作品 ' + work.name : '选择作品'} title={work?.name || '选择作品'} disabled={switchingWork} onClick={openWorkList}>
          <strong>{work?.name || '选择作品'}</strong><Icon name="chevron" size={14}/></button>
          <button className="sidebar-close icon-button" aria-label="收起导航" onClick={() => setNavHidden(true)}><Icon name="close" size={14}/></button></div>
        <div className="studio-conversation-host" ref={setSidebarHost}/>
        <small className="studio-version">{versionLabel}</small>
      </div>
      {inSettings && <nav className="settings-directory" aria-label="设置目录">
        <h2>设置</h2>
        {settingsGroups.map(group => <section className="settings-directory-group" key={group} aria-label={group}>
          <h3>{group}</h3>
          {settingsItems.filter(item => item.group === group).map(item =>
            <button key={item.id} aria-current={selectedSettings === item.id ? 'page' : undefined}
              disabled={navigating || switchingWork} onClick={() => navigate({ page: 'settings', tab: item.id })}>
              <Icon name={item.icon} size={17}/>{item.label}
            </button>)}
        </section>)}
        <small className="studio-version">{versionLabel}</small>
      </nav>}
    </aside>
    <main className="main-shell" inert={switchingWork} aria-busy={switchingWork}>
      {!captionHeight && <div className="window-inline-navigation">{windowNavigation}</div>}
      {!inSettings && <header className="topbar">
      <nav className="breadcrumb" aria-label="页面导航">
        {work ? <button className="breadcrumb-work" title={`返回 ${work.name} 的创作空间`} disabled={navigating || nav.page === 'cowriting'}
          onClick={home}>{work.name}</button> : <span>作品库</span>}
        <Icon name="chevron" size={11}/><strong aria-current="page">{pageLabels[nav.page]}</strong>
      </nav>
      <div className="topbar-right"><button className="search-trigger" onClick={() => setSearch(true)} disabled={!work}><Icon name="search" size={16}/><span>搜索作品资料</span><kbd>Ctrl K</kbd></button>
        {work && workspaceVisible && <select aria-label="查看范围" className="horizon-select" value={cutoff ?? ''} onChange={e => setCutoff(e.target.value ? Number(e.target.value) : null)}><option value="">最新正式状态</option>{[...new Set(work.documents.filter(d => d.kind === 'chapter').map(d => d.chapter).filter((n): n is number => n !== null))].sort((a,b)=>a-b).map(n => <option key={n} value={n}>截至第{n}章</option>)}</select>}
        <span className={`save-indicator ${busy || navigating ? 'working' : ''}`}><span/>{navigating ? '正在保存编辑' : busy ? '正在处理' : '本地保存'}</span></div></header>}
      <div ref={pageBody} className={`page-body page-${nav.page} ${workspaceVisible ? 'workspace-body' : 'management-body'}`}>
        {loading ? <div className="startup"><span className="brand-mark">叙</span><h2>正在打开创作空间</h2><p>连接本地资料…</p></div> : !context ? <Empty title="开始你的创作" detail="接入已有作品，或创建空作品；之后直接进入创作空间。" action={<div className="actions"><button className="primary" onClick={() => selectWork('chooseWork')}><Icon name="folder"/>接入本地作品</button><button onClick={() => setNewWork(true)}>创建空作品</button><button onClick={() => selectWork('newDemoWork')}>试玩示例</button></div>}/> : <>
          <div className="persistent-workspace" hidden={!workspaceVisible}>
            <React.Suspense fallback={<Empty title="正在打开创作空间…"/>}>
              <Cowriting key={work!.id} ctx={context} initialDocumentId={writingRequest?.documentId} initialChapterNumber={writingRequest?.chapterNumber}
                navigationRequestId={writingRequest?.id} preparedPrompt={writingRequest?.prompt} sidebarHost={inExtensions ? null : sidebarHost}
                returnToConversation={!workspaceVisible ? () => navigate({ page: 'cowriting' }) : undefined}
                workspaceDocumentId={workspaceVisible && (workspaceNav?.page === 'reader' || workspaceNav?.page === 'attachment') ? workspaceNav.documentId : undefined}
                tool={workspaceNav ? { key: dockId(workspaceNav), label: dockLabel(work!, workspaceNav) } : undefined}
                dockTabs={dockTabs.map(item => ({ id: dockId(item), label: dockLabel(work!, item),
                  onSelect: () => navigate(item), onClose: () => closeDock(item),
                  content: <WorkspaceTools ctx={context} nav={item} active={workspaceVisible && activeDock === dockId(item)}/> }))}
                onCloseTool={() => navigate({ page: 'cowriting' })}
                onBackTool={canGoBack ? () => { const previous = toolHistory.current.at(-1); if (previous) navigate(previous, true); } : undefined}/>
            </React.Suspense>
          </div>
          {!workspaceVisible && <div className="management-page"><React.Suspense fallback={<Empty title="正在打开资料…"/>}>
            {nav.page === 'overview' ? <Overview ctx={context}/> : inExtensions ?
              <WritingExtensions key={work!.id} ctx={context} nav={nav} sidebarHost={sidebarHost}/> :
              <Settings key={work!.id} ctx={context} tab={selectedSettings} theme={studioTheme} onTheme={changeTheme}
                modelView={nav.modelSettingsView} memoryQuery={nav.quote}/>}
          </React.Suspense></div>}
        </>}
      </div>
    </main>
    {toast && <div className={`toast ${toast.error ? 'toast-error' : ''}`} role="status"><Icon name={toast.error ? 'info' : 'check'}/><span>{toast.text}</span><button className="icon-button" aria-label="关闭提示" onClick={() => setToast(null)}><Icon name="close" size={14}/></button></div>}
    {switcher && <Modal title="作品库" subtitle="每部作品使用独立的资料与归档记录" onClose={() => setSwitcher(false)}><div className="work-list">{works.map(w => <button className="work-entry" key={w.id} disabled={switchingWork} onClick={() => selectWork('openWork', { id: w.id })}><span className="work-cover">{w.name.slice(0,1)}</span><span><strong>{w.name}</strong><small>{w.root}</small></span>{work?.id === w.id && <Badge status="confirmed">当前</Badge>}</button>)}</div><div className="modal-footer"><button onClick={() => selectWork('chooseWork')}><Icon name="folder"/>接入目录</button><button className="primary" onClick={() => { setSwitcher(false); setNewWork(true); }}><Icon name="plus"/>创建空作品</button></div></Modal>}
    {search && <Modal title="搜索作品资料" subtitle="支持中文短词、人名、别名和正文片段" onClose={() => setSearch(false)} wide><div className="large-search"><Icon name="search"/><input autoFocus placeholder="搜索人物、章节、功法或一句正文…" value={query} onChange={e => setQuery(e.target.value)}/></div><div className="search-results">{results.map(r => <button className="search-result" key={r.id} onClick={() => { navigate(r.kind==='memory'?{page:'settings',tab:'personalization',quote:query}:r.kind==='event'?{page:'updates'}:{ page: 'reader', documentId: r.id, quote: query }); setSearch(false); }}><div><Badge>{kindLabels[r.kind] || r.kind}</Badge><strong>{r.title}</strong></div><p>{r.excerpt}</p><small>{r.path}</small></button>)}{query && !results.length && <Empty title="没有找到匹配内容" detail="可以尝试完整姓名，或更短的一段文字。"/>}</div></Modal>}
    {newWork && <Modal title="创建空作品" subtitle="可以先用暂名。创建后，直接在对话里说你的第一点想法。" onClose={() => setNewWork(false)}><label>作品名称<input autoFocus value={newWorkName} onChange={e => setNewWorkName(e.target.value)}/></label><div className="modal-footer"><button onClick={() => setNewWork(false)}>取消</button><button className="primary" disabled={!newWorkName.trim()} onClick={() => selectWork('newWork', { name: newWorkName })}>选择位置并创建</button></div></Modal>}
  </div>;
}
