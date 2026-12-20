import pkg from '../package.json' with { type: 'json' };

const sections = {
  workspace: { title: '创作空间', entry: '左侧图标栏 → 创作空间', areas: [
    ['窗口上方', '返回与前进、侧栏开关、页面导航、搜索作品资料和查看范围'],
    ['左侧', '作品切换、新对话、近期对话以及本机作者菜单'],
    ['中间', '写作对话、会话分支、向下回到最新消息、附件和原文引用'],
    ['输入栏', '本轮文件权限、模型及思考档位、发送和停止'],
    ['右侧工作区', '当前文稿、章纲、资料、本次依据与创作任务。加号打开工具目录，已打开的资料可通过标签切换；可收起或专注一侧'],
  ] },
  library: { title: '资料库与地图', entry: '左侧资料库或地图，也可从右侧工作区工具目录进入', areas: [
    ['正文与草稿', '选择文件阅读、编辑和引用原文'],
    ['档案', '人物档案、世界观设定、地点、地图、势力与道具'],
    ['作品总览', '按作品查看进度与资料概况'],
  ] },
  writing: { title: '构思与剧情', entry: '创作空间的创作范围与任务、右侧工具目录 → 剧情总览', areas: [
    ['创作范围', '梳理全书、分卷规划、阶段规划、构思新章、草稿章节和正式正文'],
    ['任务', '管理任务目标、待议和对话；明确的对话定案可保存作者原话和待核对资料'],
    ['剧情总览', '卷纲、章纲、事件与伏笔'],
  ] },
  review: { title: '核对与资料查证', entry: '右侧工作区工具目录', areas: [
    ['稿件核对', '单章机检、语义复核、用词和文笔、逐条审阅修改'],
    ['全书核对', '按章序查时间线、设定冲突和伏笔，回看原文证据'],
    ['场景与核对', '检查场景要求与作者裁定'],
    ['查资料', '搜索公开资料、核查来源并整理候选'],
    ['更新与核对', '查看待裁定、外部变化、历史和恢复操作'],
  ] },
  extensions: { title: '写作扩展', entry: '左侧图标栏 → 写作扩展', areas: [
    ['左侧目录', '写作规则、写作技能、核对工具与 MCP'],
    ['中央列表', '按分类浏览和搜索扩展，显示可用状态'],
    ['扩展详情', '用途、正文或说明、来源与可执行的试用或管理入口'],
    ['自定义扩展', '可从目录导入适用的本地项目，也可回到创作对话起草'],
  ] },
  settings: { title: '作品设置', entry: '左下角本机作者菜单 → 作品设置；个性化可直接进入记忆', areas: [
    ['左侧目录 · 应用', '外观与个性化。主题在外观里，记忆在个性化里'],
    ['左侧目录 · 创作', '模型、工具与连接、当前作品'],
    ['左侧目录 · 维护', '作品数据、帮助'],
    ['右侧详情 · 模型', '先列服务商。添加或编辑时再配置地址、密钥和可用模型。对话里的模型与档位由输入栏选择'],
    ['右侧详情 · 当前作品', '作品关联资料、风格与专项规则'],
  ] },
};

const routes = new Set([
  'cowriting', 'overview', 'reader', 'characters', 'settings-docs', 'plot', 'entities', 'library', 'obligations',
  'manuscript', 'book-review', 'research', 'updates', 'settings', 'attachment', 'extensions', 'extension-draft',
]);
const settings = new Set(['appearance', 'personalization', 'models', 'tools', 'work', 'data', 'help']);
const regions = [
  ['window', '.window-caption, .window-inline-navigation', '窗口导航'],
  ['rail', '.studio-rail', '左侧功能栏'],
  ['conversations', '.studio-conversations', '作品和对话'],
  ['settings-nav', '.settings-directory', '设置分类'],
  ['topbar', '.topbar', '页面导航与搜索'],
  ['chat', '.cowriting-chat', '写作对话'],
  ['composer', '.cowriting-composer', '输入栏 · 权限 / 模型 / 发送'],
  ['workarea', '.writing-workarea', '右侧工作区'],
  ['worktabs', '.dock-tab-bar', '文稿与资料标签'],
  ['task', '.content-tasks', '创作任务'],
  ['settings-body', '.settings-page', '设置详情'],
  ['extensions-body', '.extension-center', '写作扩展'],
  ['extensions-nav', '.extension-directory', '扩展分类'],
];
const regionLabels = new Map(regions.map(([id, , label]) => [id, label]));
const colorPattern = /^rgba?\([\d.,%\s]+\)$/u;
const color = (value, fallback) => typeof value === 'string' && colorPattern.test(value) && value.length < 40 ? value : fallback;

function measureRendererLayout(regions) {
  const root = document.querySelector('[data-storydesk-page]');
  if (!root) return null;
  const width = window.innerWidth, height = window.innerHeight;
  const shell = getComputedStyle(root);
  const visible = regions.flatMap(([id, selector]) => {
    const node = document.querySelector(selector);
    if (!node || node.closest('[hidden]') || node.checkVisibility?.({ checkVisibilityCSS: true }) === false) return [];
    const box = node.getBoundingClientRect();
    const left = Math.max(0, box.left), top = Math.max(0, box.top);
    const w = Math.round(Math.min(width, box.right) - left), h = Math.round(Math.min(height, box.bottom) - top);
    if (w < 2 || h < 2) return [];
    return [{ id, x: Math.round(left), y: Math.round(top), width: w, height: h, fill: getComputedStyle(node).backgroundColor }];
  });
  return { page: root.dataset.storydeskPage, settingsTab: root.dataset.storydeskSettings, width, height,
    ground: shell.backgroundColor, ink: shell.color, regions: visible };
}

// Only fixed selectors and layout metadata are evaluated. No DOM text, values, links or pixels are read.
export const measureStoryDeskLayoutScript = () => `(${measureRendererLayout.toString()})(${JSON.stringify(regions)})`;

export function sanitizeStoryDeskLayout(value) {
  if (!routes.has(value?.page) || ![value.width, value.height].every(n => Number.isInteger(n) && n >= 100 && n <= 16000) ||
      !Array.isArray(value.regions)) return null;
  const { page, width, height } = value;
  const visible = value.regions.slice(0, regions.length).flatMap(row => {
    if (!regionLabels.has(row?.id) || ![row.x, row.y, row.width, row.height].every(n => Number.isInteger(n) && n >= 0) ||
      !row.width || !row.height || row.x + row.width > width + 1 || row.y + row.height > height + 1) return [];
    const { id, x, y } = row;
    return [{ id, label: regionLabels.get(id), x, y, width: row.width, height: row.height, fill: color(row.fill, 'transparent') }];
  });
  return { page, viewport: { width, height },
    ...(page === 'settings' && settings.has(value.settingsTab) ? { settingsTab: value.settingsTab } : {}),
    ground: color(value.ground, '#232328'), ink: color(value.ink, '#ece7e1'), regions: visible };
}

export const interfaceViews = ['overview', 'current', ...Object.keys(sections)];

function layoutSvg(layout, view) {
  if (view === 'current' && layout?.regions.length) {
    const { width, height } = layout.viewport;
    const font = Math.max(13, Math.round(width / 95));
    const panels = layout.regions.map(row => `<g><rect x="${row.x + 1}" y="${row.y + 1}" width="${Math.max(1, row.width - 2)}" height="${Math.max(1, row.height - 2)}" rx="5" fill="${row.fill}" stroke="${layout.ink}" stroke-opacity=".32"/>` +
      (row.width > font * row.label.length + 16 && row.height > font + 9
        ? `<text x="${row.x + 8}" y="${row.y + font + 6}">${row.label}</text>` : '') + '</g>').join('');
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height + 40}"><rect width="100%" height="100%" fill="${layout.ground}"/><g fill="${layout.ink}" font-family="sans-serif" font-size="${font}">${panels}<text x="12" y="${height + 26}">章间 · 当前窗口布局 · 常量控件标签</text></g></svg>`;
  }
  const entries = sections[view] ? [sections[view]] : Object.values(sections);
  const cards = entries.map((section, i) => {
    const x = entries.length === 1 ? 36 : 36 + (i % 2) * 586;
    const y = 80 + Math.floor(i / 2) * 170;
    const labels = section.areas.map(([label]) => label).join(' · ');
    return `<g><rect x="${x}" y="${y}" width="${entries.length === 1 ? 1128 : 548}" height="136" rx="12" fill="#354039"/><text x="${x + 18}" y="${y + 34}" font-size="25">${section.title}</text><text x="${x + 18}" y="${y + 69}" font-size="17">${section.entry}</text><text x="${x + 18}" y="${y + 106}" font-size="15">${labels}</text></g>`;
  }).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 ${entries.length === 1 ? 260 : 610}"><rect width="100%" height="100%" fill="#232923"/><g fill="#eeeae2" font-family="sans-serif"><text x="36" y="45" font-size="30">章间 · 页面入口示意</text>${cards}</g></svg>`;
}

export async function readStoryDeskInterface(workspace, { view = 'overview', includeImage = false } = {}, { canShowImage, signal } = {}) {
  if (!interfaceViews.includes(view)) return { data: { status: 'unknown_view', availableViews: interfaceViews } };
  const live = view === 'overview' || view === 'current';
  const current = live && workspace.readInterfaceLayout ? sanitizeStoryDeskLayout(await workspace.readInterfaceLayout().catch(() => null)) : null;
  signal?.throwIfAborted();
  const data = { version: pkg.version, view, availableViews: interfaceViews,
    ...(live ? { current, currentStatus: current ? 'measured' : 'unavailable' } : {}),
    ...(view !== 'current' ? { catalogue: view === 'overview' ? sections : { [view]: sections[view] } } : {}),
  };
  let image;
  if (includeImage) {
    if (canShowImage && workspace.renderMaterialSvg && (view !== 'current' || current?.regions.length)) {
      image = await workspace.renderMaterialSvg(Buffer.from(layoutSvg(current, view))).catch(() => null);
    }
    data.image = image ? view === 'current' ? '按当前章间窗口位置、大小和主题生成的布局图' : '根据产品目录生成的功能入口示意图' : '未生成图像，使用结构化信息';
  }
  signal?.throwIfAborted();
  return { data, image };
}
