import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Icon, Markdown, Modal } from './components';
import type { AppContext, Navigation } from './domain';
import styles from '../core/writing-styles.json';
import guides from '../core/creative-guides.json';
import craftCases from '../core/craft-cases.json';
import './writing-extensions.css';

type Category = 'rules' | 'skills' | 'tools';
type Kind = 'rule' | 'skill' | 'mcp';
type LocalEntry = { id: string; title: string; kind: Kind; path: string; enabled?: boolean; hash: string };
type RuleSource = { path: string; label: string; use: string; group: string; phase?: string; chapters?: number[] };
type Catalogue = { sources: RuleSource[]; commonProseRules: string; tangWording: boolean; preDelivery: boolean; industrial: { path: string; text: string } };
type Entry = { id: string; category: Category; title: string; intro: string; source: string; enabled?: boolean;
  icon: string; body?: string; launch?: Navigation; toggle?: 'industrial' | 'local'; local?: LocalEntry; rule?: RuleSource; documentId?: string };

const categories: { id: Category; label: string; icon: string; description: string }[] = [
  { id: 'rules', label: '写作规则', icon: 'book', description: '写作和审稿时采用的文笔、风格与本书专项要求。' },
  { id: 'skills', label: '写作技能', icon: 'edit', description: '在对话中按需调用的创作步骤和任务模板。' },
  { id: 'tools', label: '核对工具与 MCP', icon: 'check', description: '打开核对界面，或查看对话可以调用的服务。' },
];
const kindLabels = { rule: '写作规则', skill: '写作技能', mcp: 'MCP 接口草案' };
const kindCategory: Record<Kind, Category> = { rule: 'rules', skill: 'skills', mcp: 'tools' };
const usageLabels: Record<string, string> = {
  core: '常规加载', chapter: '按章加载', lookup: '词条命中时查阅', examples: '按需查阅示例', reference: '参考资料',
};
const builtinTools: Entry[] = [
  { id: 'line-review', category: 'tools', title: '稿件核对', source: '章间内置', enabled: true, icon: 'check',
    intro: '检查单章用词、对白、动作和文笔，并保留逐条结果。',
    body: '机检定位有明确判据的疑点，例如同音指代、引号和部分动作修饰。AI 复审结合通用文笔规范、本书风格及适用于此章的规则。可逐条核对结果，写回前需要作者确认。',
    launch: { page: 'manuscript' } },
  { id: 'book-review', category: 'tools', title: '全书核对', source: '章间内置', enabled: true, icon: 'book',
    intro: '按章查前后矛盾、时间线与伏笔。',
    body: '按所选章序读取现行正文、已登记事件和伏笔，报告会保留引用证据。作者可打开原文核对疑点。',
    launch: { page: 'book-review' } },
  { id: 'scene-check', category: 'tools', title: '场景义务', source: '章间内置', enabled: true, icon: 'shield',
    intro: '逐场核对作者已确认的剧情与人物要求。',
    body: '依据作者为场景登记的要求逐条检查。启用的必查项才参与章节确认。',
    launch: { page: 'obligations' } },
  { id: 'exa', category: 'tools', title: 'Exa 联网查证', source: '已接入的 MCP', enabled: true, icon: 'search',
    intro: '用公开关键词查找网页来源与可引用摘录。',
    body: '查证请求向 Exa MCP 发送搜索词，返回网页链接、标题和摘录。「查资料」可以保存证据到本书资料候选。',
    launch: { page: 'research' } },
];
const polishPrompt = '请用定点润色的步骤核对我接下来给的文字。逐条标出原句、建议和理由，保留人物声口及有用的心理和叙述。我的要求：';
const createPrompt = '请帮我创建写作扩展，根据下面的要求先拟草案，说明何时使用、具体做法和怎样验收。我的要求：';
const conversation = (composerPrompt: string): Navigation => ({ page: 'cowriting', composerPrompt });
const route = (category: Category, id?: string): Navigation => ({ page: 'extensions', tab: category, documentId: id });

export function WritingExtensions({ ctx, nav, sidebarHost }: { ctx: AppContext; nav: Navigation; sidebarHost: HTMLElement | null }) {
  const category = categories.find(item => item.id === nav.tab) || categories[0];
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState('all');
  const [catalogue, setCatalogue] = useState<Catalogue>();
  const [local, setLocal] = useState<LocalEntry[]>([]);
  const [text, setText] = useState<{ key: string; value?: string; error?: string }>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [revision, reload] = useState(0);
  const [adding, setAdding] = useState<Kind | null>(nav.page === 'extension-draft' ? 'skill' : null);
  const [approval,setApproval]=useState<string|null>(null);
  const styleId = ctx.work.settings.writingStyle as keyof typeof styles;
  const style = Object.hasOwn(styles, styleId) ? styles[styleId] : styles.general;
  const industrial = ctx.work.settings.writingRulePack === 'modern_industrial';
  const modernIndustrialRulePath = catalogue?.industrial.path;

  useEffect(() => {
    let live = true;
    Promise.all([ctx.call('writingRuleCatalogue', { includePolicy: true }), ctx.call('listWritingExtensionDrafts')])
      .then(([rules, entries]) => { if (live) { setCatalogue(rules); setLocal(entries); } })
      .catch((failure: Error) => { if (live) setError(failure.message); });
    return () => { live = false; };
  }, [ctx.call, revision]);

  const entries: Entry[] = [
    { id: 'work-style', category: 'rules', title: '本书风格', intro: style.instruction, source: '当前作品', icon: 'edit', enabled: true },
    { id: 'prose', category: 'rules', title: '通用文笔规范', intro: '关于指代、动作、对白、修饰和心理描写的共同要求。',
      source: '章间内置', enabled: true, icon: 'book', body: catalogue?.commonProseRules
        .replace(/^通用文笔规范，适用于所有作品。/u, '').replaceAll('。', '。\n\n') },
    { id: 'industrial', category: 'rules', title: '现代工业写作规则', intro: '专项核对工序、岗位权限、交接时间和设备状态。',
      source: '章间内置 · 作品可选', enabled: industrial, icon: 'settings', toggle: 'industrial', body: catalogue?.industrial.text,
      rule: industrial ? catalogue?.sources.find(item => item.path === modernIndustrialRulePath) : undefined },
    { id: 'wording-decisions', category: 'rules', title: '作者用词裁定', intro: '查看本书已经确认的用词、放行范围和历史记录。',
      source: '当前作品', icon: 'check', body: '词条按作者确认的章序和语境生效。新疑点仍可以逐条核对。',
      launch: { page: 'updates', tab: 'wording' } },
    ...(catalogue?.tangWording ? [{ id: 'tang', category: 'rules' as const, title: '唐代用词核对', intro: '按本书年代、称谓口径与作者裁定处理疑词。',
      source: '当前作品专项', enabled: true, icon: 'book', body: '核对结果中的时代用词疑点属于提醒。已有裁定按其适用范围生效。',
      launch: { page: 'updates', tab: 'wording' } as Navigation }] : []),
    ...(catalogue?.sources || []).filter(row => row.path !== modernIndustrialRulePath).map(rule => ({
      id: 'rule:' + rule.path, category: 'rules' as const, title: rule.label, source: '本书登记资料', icon: 'file', rule,
      intro: usageLabels[rule.use] || '按本书配置读取', enabled: rule.use !== 'reference' || rule.phase === 'review',
    })),
    ...ctx.work.documents.filter(doc => doc.kind === 'rule' && !doc.error && doc.path !== modernIndustrialRulePath &&
      !catalogue?.sources.some(rule => rule.path === doc.path)).map(doc => ({
      id: 'doc:' + doc.id, category: 'rules' as const, title: doc.title, source: '作品文件', icon: 'file', documentId: doc.id,
      intro: '可查看原文；实际加载依据可在创作对话查看。',
    })),
    { id: 'polish', category: 'skills', title: '定点润色', source: '章间对话模板', enabled: true, icon: 'edit',
      intro: '逐处给出原句、润色建议和理由。',
      body: '先圈定稿件或选段，检查影响阅读的指代、复述和修饰。给出可对照的建议，保留有效的心理、叙述和人物声口。',
      launch: conversation(polishPrompt) },
    ...builtinTools,
    ...guides.map(item=>({id:item.id,title:item.title,category:'skills' as const,enabled:true,source:'章间 · '+item.mode,
      intro:item.body,body:item.body,icon:'edit',launch:conversation('请帮我做'+item.title+'。'+item.body+'\n本次材料和要求：')})),
    ...local.map(item => ({
      id: item.id, category: kindCategory[item.kind], title: item.title, local: item, icon: item.kind === 'rule' ? 'book' : 'file',
      source: item.kind === 'mcp' ? '本作品 · 接口草案' : '本作品 · 自定义',
      enabled: !!item.enabled, toggle: item.kind === 'mcp' ? undefined : 'local' as const,
      intro: item.kind === 'rule' ? '启用后随本书写作和 AI 核对加载。' : item.kind === 'skill' ?
        '启用后可在对话中调用。' : '接口设计文档，等待接入可运行的服务。',
      launch: item.kind === 'skill' && item.enabled ? conversation('使用技能「' + item.title + '」。我的要求：') : undefined,
    })),
  ];
  const selected = entries.find(item => item.category === category.id && item.id === nav.documentId);
  const fileKey = selected?.local?.id || selected?.rule?.path || selected?.documentId;
  const detailText = (fileKey && text?.key === fileKey ? text.value : undefined) ?? selected?.body;
  const detailBody = detailText?.replace(/^#\s+([^\r\n]+)\r?\n/u,
    (line, heading: string) => heading.trim() === selected?.title ? '' : line);
  useEffect(() => {
    if (!fileKey || !selected) return;
    let live = true;
    setText({ key: fileKey });
    const call = selected.local ? ctx.call('readWritingExtensionDraft', { id: fileKey }).then(row => row.text)
      : selected.rule ? ctx.call('previewWritingRule', { path: fileKey })
        : ctx.call('readDocument', { documentId: fileKey }).then(row => row.text);
    void call.then(value => { if (live) setText({ key: fileKey, value }); })
      .catch((failure: Error) => { if (live) setText({ key: fileKey, error: failure.message }); });
    return () => { live = false; };
  }, [ctx.call, fileKey, revision]);

  async function change(method: string, args: object = {}) {
    setBusy(true); setError('');
    try {
      const result = await ctx.call(method, args);
      await ctx.refresh();
      reload(value => value + 1);
      return result;
    } catch (failure) { setError((failure as Error).message); return null; }
    finally { setBusy(false); }
  }
  async function importExtension(kind: Kind) {
    setBusy(true); setError('');
    try {
      const file = await ctx.call('pickWritingExtension');
      if (!file) return;
      const heading = file.text.match(/^#\s+([^\r\n]+)/mu)?.[1]?.trim();
      const frontMatterTitle = file.text.match(/^---\r?\n[\s\S]*?^name:\s*([^\r\n]+)/mu)?.[1]?.trim();
      const item = await ctx.call('saveWritingExtensionDraft', { title: (heading || frontMatterTitle || file.title).slice(0, 90), kind, text: file.text });
      reload(value => value + 1);
      setAdding(null);
      ctx.navigate(route(kindCategory[kind], item.id));
    } catch (failure) { setError((failure as Error).message); }
    finally { setBusy(false); }
  }

  const visible = entries.filter(item => item.category === category.id &&
    (status === 'all' || (status === 'enabled' ? item.enabled === true : item.enabled === false)) &&
    (item.title + ' ' + item.intro + ' ' + item.source).toLowerCase().includes(query.trim().toLowerCase()));
  const sidebar = <nav className="extension-directory" aria-label="扩展目录">
    <h2>写作扩展</h2>
    {categories.map(item => <button key={item.id} aria-current={item.id === category.id ? 'page' : undefined}
      onClick={() => { setQuery(''); setStatus('all'); ctx.navigate(route(item.id)); }}><Icon name={item.icon} size={17}/>{item.label}</button>)}
    {!!local.length && <><h3>本书扩展</h3>{local.map(item => <button key={item.id}
      aria-current={nav.documentId === item.id ? 'location' : undefined} title={item.title}
      onClick={() => ctx.navigate(route(kindCategory[item.kind], item.id))}>
      <Icon name={item.kind === 'rule' ? 'book' : 'file'} size={15}/><span>{item.title}</span>
    </button>)}</>}
  </nav>;

  return <section className="extension-center" aria-label="写作扩展">
    {sidebarHost && createPortal(sidebar, sidebarHost)}
    <nav className="extension-compact-nav" aria-label="扩展分类">{categories.map(item =>
      <button key={item.id} aria-pressed={item.id === category.id} onClick={() => { setQuery(''); setStatus('all'); ctx.navigate(route(item.id)); }}>{item.label}</button>)}</nav>
    {selected ? <article className="extension-detail">
      <button type="button" className="extension-back text-button" onClick={() => ctx.navigate(route(category.id))}>
        <Icon name="back" size={16}/>{category.label}</button>
      <header className="extension-header">
        <div className="extension-identity"><span className="extension-icon"><Icon name={selected.icon} size={21}/></span>
          <div><h1>{selected.title}</h1><p>{selected.source}{selected.enabled !== undefined && ' · ' + (selected.enabled ? '已启用' : '未启用')}</p></div>
        </div>
        <div className="extension-actions">
          {selected.launch && <button type="button" className="primary" onClick={() => ctx.navigate(selected.launch!)}>立即使用<Icon name="arrow" size={15}/></button>}
          {selected.local&&detailText&&<button type="button" onClick={()=>{
            const url=URL.createObjectURL(new Blob([detailText],{type:'text/markdown;charset=utf-8'}));
            const link=document.createElement('a');
            link.href=url;link.download=selected.title.replace(/[<>:"/\\|?*]/gu,'_')+'.md';
            link.click();setTimeout(()=>URL.revokeObjectURL(url),30000);
          }}>导出 Markdown</button>}
          {selected.local && <button type="button" onClick={() => ctx.navigate(conversation('请修订写作扩展「' + selected.title +
            '」（' + kindLabels[selected.local!.kind] + '）。保存新版草案后由我决定何时启用。我的要求：'))}>在对话中修订</button>}
          {selected.toggle && <button type="button" className={selected.enabled ? undefined : 'primary'} disabled={busy||!!selected.local&&!selected.enabled&&!detailText}
            onClick={() => selected.local&&!selected.enabled ? setApproval(selected.local.hash) : void (selected.toggle === 'industrial' ?
              change(industrial ? 'disableModernIndustrialRules' : 'installModernIndustrialRules') :
              change('setWritingExtensionEnabled', { id: selected.local?.id, enabled: !selected.enabled }))}>
            {selected.enabled ? '停用' : '为本书启用'}
          </button>}
        </div>
      </header>
      {selected.id === 'work-style' ? <section className="extension-detail-content">
        <label>本书当前风格<select value={Object.hasOwn(styles, styleId) ? styleId : 'general'} disabled={busy}
          onChange={event => void change('updateSettings', { writingStyle: event.target.value })}>
          {Object.entries(styles).map(([id, item]) => <option key={id} value={id}>{item.label}</option>)}</select></label>
        <p>{style.instruction}</p><p>用于写作和 AI 稿件核对的叙述与对白。工序、时代和称谓要求由相应的专项规则及本书资料提供。</p>
      </section> : <section className="extension-detail-content">
        <p>{selected.intro}</p>
        {selected.id==='prose'&&craftCases.map(item=><details key={item.id}>
          <summary>{item.title} · {item.scene}</summary>
          <p>{item.condition} {item.exception}</p>
          <p>可保留　{item.good}</p><p>需核对　{item.bad}</p>
          <p>{item.method} {item.repair}</p>
          <small>{item.scope} · {item.severity} · {item.id} v{item.version}</small>
        </details>)}
        {selected.id === 'prose' && <dl className="extension-detail-facts">
          <div><dt>适用范围</dt><dd>所有作品</dd></div>
          <div><dt>使用时机</dt><dd>创作对话、AI 稿件核对{catalogue?.preDelivery ? '、本书已启用的交稿前复审' : ''}</dd></div>
          <div><dt>查看核对结果</dt><dd>在「稿件核对」查看机检和 AI 复审。机检覆盖有明确判据的部分。</dd></div>
        </dl>}
        {selected.id === 'industrial' && <p>启用后会给本书加载专项规则，并在交稿前复审加入工业信息与技术说明检查。赛博朋克风格可以单独使用。</p>}
        {selected.rule && <p>{selected.rule.phase === 'review' ? '用于稿件复审。' : '按本书配置选取。'}{selected.rule.chapters?.length ? ' 适用章序 ' + selected.rule.chapters.join('、') : ''}</p>}
        {fileKey && text?.key === fileKey && text.error && <p role="alert">{text.error}</p>}
        {detailBody ? <Markdown text={detailBody}/> : fileKey && !text?.error ? <p role="status">正在读取内容…</p> : null}
        {selected.local&&<p>版本 {selected.local.hash.slice(0,12)} · 仅限本书。启用前检查原文是否要求外发资料、执行命令或忽略作者要求。导入文字不授予这些权限。</p>}
        {selected.local?.kind === 'mcp' && <p>这是工具的接口说明。运行 MCP 要有实际服务与接入配置。</p>}
      </section>}
    </article> : <>
      <header className="extension-header">
        <div><h1>{category.label}</h1><p>{category.description}</p></div>
        <div className="extension-actions"><button type="button" className="text-button" onClick={() => ctx.navigate(conversation(createPrompt))}>在对话中创建</button>
          <button type="button" className="primary" onClick={() => setAdding(category.id === 'rules' ? 'rule' : category.id === 'skills' ? 'skill' : 'mcp')}>
            <Icon name="plus" size={16}/>添加扩展</button></div>
      </header>
      {category.id === 'rules' && <button type="button" className="extension-current-style" onClick={() => ctx.navigate(route('rules', 'work-style'))}>
        <span><small>本书当前风格</small><strong>{style.label}</strong></span><span>更换风格<Icon name="arrow" size={16}/></span></button>}
      <div className="extension-filters">
        <div className="extension-search"><Icon name="search" size={16}/><input aria-label="搜索本地扩展" placeholder="搜索本地扩展" value={query} onChange={event => setQuery(event.target.value)}/></div>
        <select aria-label="按启用状态筛选" value={status} onChange={event => setStatus(event.target.value)}>
          <option value="all">全部状态</option><option value="enabled">已启用</option><option value="disabled">未启用</option>
        </select>
      </div>
      <ul className="extension-list">{visible.filter(item => item.id !== 'work-style').map(item => <li key={item.id}>
        <button type="button" onClick={() => ctx.navigate(route(category.id, item.id))}>
          <span className="extension-icon"><Icon name={item.icon} size={18}/></span>
          <span><strong>{item.title}</strong><small>{item.intro}</small></span>
          {item.enabled !== undefined && <span className={item.enabled ? 'extension-status active' : 'extension-status'}>{item.enabled ? '已启用' : '未启用'}</span>}
          <Icon name="chevron" size={15}/>
        </button>
      </li>)}</ul>
      {!visible.some(item => item.id !== 'work-style') && <p className="extension-empty">没有符合条件的扩展。</p>}
    </>}
    {error && !adding && <p className="notice danger" role="alert">{error}</p>}
    {approval&&selected?.local&&selected.local.hash===approval&&<Modal title="核对本书扩展权限" onClose={()=>setApproval(null)}>
      <p>{selected.title} · {approval.slice(0,12)}</p>
      <p>{selected.local.kind==='skill'?'明确调用时把技能文字发送给创作模型。':'写前和稿后会把规则文字发送给创作模型。'}不会运行脚本、自动安装服务或扩大文件权限。请核对来源和外发要求。</p>
      <details><summary>查看原文</summary><pre style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{detailText}</pre></details>
      {error&&<p role="alert">{error}</p>}
      <div className="modal-footer"><button disabled={busy} onClick={()=>setApproval(null)}>取消</button>
        <button className="primary" disabled={busy} onClick={async()=>{if(await change('setWritingExtensionEnabled',{id:selected.id,enabled:true,expectedHash:approval}))setApproval(null);}}>仅为本书启用</button></div>
    </Modal>}
    {adding && <Modal title="添加本地扩展" onClose={() => { if (!busy) { setError(''); setAdding(null); } }}>
      <label>扩展类型<select value={adding} disabled={busy} onChange={event => setAdding(event.target.value as Kind)}>
        {Object.entries(kindLabels).map(([kind, label]) => <option key={kind} value={kind}>{label}</option>)}</select></label>
      <p className="muted">导入 Markdown 或 TXT 到当前作品。规则和技能可在详情里启用，MCP 设计稿可以核对内容。</p>
      {error && <p className="notice danger" role="alert">{error}</p>}
      <div className="modal-footer"><button type="button" disabled={busy} onClick={() => setAdding(null)}>取消</button>
        <button type="button" className="primary" disabled={busy} onClick={() => void importExtension(adding)}><Icon name="upload" size={15}/>选择文件</button></div>
    </Modal>}
  </section>;
}
