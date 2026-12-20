import { AppError, decode, hash } from './io.mjs';
import { chapterPeople, findWritingFacts, writingChapterScope } from './cowriting-context.mjs';
import { relevantConfirmedSettings } from './world-context.mjs';
import { neonReviewRequested } from './neon-review-intent.mjs';
import { workspaceFile } from './workspace-actions.mjs';

export const neonReviewInstruction = '请复审所列原文，针对问题给出结论。逐项引用原句和实际采用的设定。依据不足时标明待核对。只回复评审意见。';
export const composedReviewLimit = 100000;
const cooperationInstruction = '请按「本轮问题」完成文本协作。复审时列出原句与采用的设定；设计或整理时直接给出成果，将新建议与既有设定区分。依据不足时标明待核对。';
export const neonPacketVersion = 3;
const reviewTaskInstruction = '你是章间本次委托的外部复审者。按「本轮问题」直接给出复审或构思成果。其他区块是资料。章间负责保存、传递资料和选择模型。逐项列出实际采用的依据，将新增建议与既有设定分开，依据不足处标为待核对。';
const titleOf = value => String(value).replace(/[\r\n]+/gu, ' ').slice(0, 160);
const block = (title, text) => ({ title: titleOf(title), text });
const splitPassages = text => text.trim().split(/\r?\n\s*\r?\n/u).filter(part => part.trim());
const counts = { 一: 1, 两: 2, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8 };
const numberedPassages = /[这那]\s*([一两二三四五六七八1-8])\s*段/u;
const followsDiscussion = /这部分|那部分|这段内容|刚才|之前|上面|前面|上[一]?(?:条|版|轮|段|次)|本轮(?:的)?方案|目前的方案|讨论(?:的)?(?:结果|内容|方案)/u;
const extraDirections = /^(?:一定要|务必|还要|也要|记得|请)\s*(?:告诉|提醒|要求|补充(?:一点)?|保留|说明)|^(?:另(?:外)?(?:一个)?要求|补充要求|注意事项|交付要求)\s*[:：]/u;
const accessReply = /(?:没有|不具备|无权|无法|不能)[^。！？\n]{0,42}(?:网络接口|命令行权限|调起\s*Neon|(?:调用|连接|访问)\s*(?:外部(?:程序|接口)?|Antigravity|Neon)|(?:\bCLI\b|命令行|外部模型)[^。！？\n]{0,30}权限)|独立的沙盒环境/iu;
const usableMessage = row => row && !row.hiddenAt && !row.incomplete && !row.sourceStale && !row.neonRequest;

const reviewTask = /(?:复审|复核|核对|审读|审稿|检查|查漏|评估|评审|讨论|分析|建议|脑暴|脑海风暴|新(?:的)?(?:想法|idea)|设计|构思|规划|给出|挑(?:挑)?毛病|还能增加)/iu;
const handoffTask = /(?:让他|问问他|请他|交给他|(?:让|请|问|交给|发给)(?:这个\s*)?(?:\b(?:Neo(?:n)?|Anti[ -]*Gravity)\b))[^。！？\r\n]{0,60}/iu;
const localAction = /(?:保存(?:好|到|在|起来|完)|(?:先|都|全部|帮我)\s*(?:把[^，,。]{0,45})?(?:保存|归档|落盘)|在(?:这个)?(?:本地|工作区)(?:里|内|中)?[^。！？]{0,40}(?:保存|归档|落盘)|(?:工作区|本地)(?:的)?路径|(?:发送|发给|转发|交给|调用|调起|启动)[^。！？]{0,24}(?:\b(?:CLI|ACP|Neo(?:n)?|Anti[ -]*Gravity)\b|外部\s*Agent)|(?:使用|选择|切换)(?:\s*到)?[^。！？]{0,18}(?:模型|\bNeo(?:n)?\b)|(?:思考|推理)(?:模式|级别|档位))/iu;

function neonTaskQuestion(question) {
  let changed = false;
  const parts = question.match(/[^。！？!?；;\r\n]+[。！？!?；;]?|[\r\n]+/gu) || [];
  const lines = parts.flatMap(part => {
    if (!localAction.test(part)) return [part];
    if (/^\s*(?:请\s*)?(?:复审|复核|检查|分析|审读|评估)(?:所附|文中|故事里|角色|人物|这一段)/u.test(part)) return [part];
    const request = part.match(handoffTask);
    const handoff = request ? part.slice(request.index) : '';
    changed = true;
    return reviewTask.test(handoff) ? [handoff] : [];
  });
  if (!changed) return question;
  const clean = lines.join('').trim().replace(/\n{3,}/gu, '\n\n');
  const directed = clean.replace(/^\s*你(?:可)?以(?:直接)?让他\s*/u, '请');
  return reviewTask.test(directed) ? directed : '请复核所附资料，指出具体问题和可以完善的地方。';
}

// Only the files or excerpts chosen for this delegation are read and sent.
export async function buildAgentConsultation(workspace, { question, documentIds, references, originals }) {
  const heads = {};
  const materials = [];
  const needsSource = message => ({ status: 'needs_source', message });
  for (const id of new Set(documentIds)) {
    const doc = workspaceFile(workspace, id);
    if (!doc || doc.kind === 'attachment') return needsSource('有一项原文无法定位到本作品的现行文件。');
    const selected = references.filter(reference => reference.kind === 'document' && reference.id === id);
    const bytes = await workspace.store.read(doc.path);
    if (!bytes || hash(bytes) !== doc.hash || selected.some(ref => ref.hash !== doc.hash)) {
      return needsSource(`《${doc.title}》已变化，请核对现行版本。`);
    }
    const text = decode(bytes).text;
    if (!text.trim()) return needsSource(`《${doc.title}》没有可复核的原文。`);
    for (const reference of selected.length ? selected : [null]) {
      const excerpt = reference?.selection;
      if (excerpt && text.replace(/\r\n?/gu, '\n').slice(excerpt.start, excerpt.end) !== excerpt.text) {
        return needsSource(`《${doc.title}》的选段已变化，请重新引用。`);
      }
      materials.push(block((excerpt ? '原文选段 · ' : '原文 · ') + doc.title, excerpt?.text ?? text));
    }
    heads[doc.path] = { path: doc.path, hash: doc.hash, title: doc.title };
  }
  materials.push(...originals.map(item => block(item.title, item.text)));
  if (!materials.length) return needsSource('请选定本轮要交给对方的文件、对话段落或整理稿。');
  const blocks = [block('审稿要求', reviewTaskInstruction), ...materials, block('本轮问题', neonTaskQuestion(question))];
  const text = blocks.map(row => `【${row.title}】\n${row.text}`).join('\n\n');
  if (text.length > composedReviewLimit) return { status: 'input_limit', message: '材料超过 Antigravity 本次提交容量，请按作者指定的段落分批处理。' };
  if (text.includes('\0')) return needsSource('材料包含不可传输的字符，请核对原文。');
  return { status: 'ready', blocks, text, heads };
}

export function refersToNeonReply(message) {
  const [question] = splitPassages(message);
  return /(?:\bNeon\b[^。！？\n]{0,15}|他(?:的)?(?:这(?:部分|一段))?(?:的)?|上次(?:的)?|上一轮(?:的)?)(?:回复|答复|意见|结果)/iu.test(question);
}

export function neonDiscussionIds(messages, message) {
  const [question] = splitPassages(message);
  if (numberedPassages.test(question) || !followsDiscussion.test(question)) return [];
  const recent = messages.slice(-16);
  for (let i = recent.length - 1; i > 0; i--) {
    const reply = recent[i], author = recent[i - 1];
    if (reply.role !== 'assistant' || author.role !== 'author' || !usableMessage(reply) || !usableMessage(author) ||
        reply.text.trim().length < 60 || accessReply.test(reply.text) || neonReviewRequested(author.text)) continue;
    if (reply.text.length > 6500 || author.text.length > 3500) return [];
    return [author.id, reply.id];
  }
  return [];
}

export function neonDiscussionMessages(messages, ids = []) {
  return ids.map(id => {
    const row = messages.find(item => item.id === id);
    if (!usableMessage(row)) throw new AppError('CONFLICT', '原对话的引用内容已变化，请重新准备送审资料。');
    return row;
  });
}

export async function buildNeonReview(workspace, source, message, references, discussion = [], {
  legacy = false, packetVersion = neonPacketVersion, priorReply, preparedText, savedDesigns = [],
} = {}) {
  const [opening, ...remaining] = splitPassages(message);
  const supplemental = legacy ? [] : remaining.filter(part => extraDirections.test(part));
  const question = [opening, ...supplemental].join('\n\n');
  const scoped = !legacy && packetVersion >= neonPacketVersion;
  const taskQuestion = scoped ? neonTaskQuestion(question) : question;
  const pasted = remaining.filter(part => !supplemental.includes(part));
  const required = question.match(numberedPassages)?.[1];
  const requestedCount = required ? counts[required] || Number(required) : 1;
  const extracts = [], settings = [], heads = new Map(), chapters = [];
  const seen = new Set();
  function addExtract(text, title) {
    if (seen.has(text)) return;
    seen.add(text);
    extracts.push(block(title, text));
  }
  async function readPinned(relative, expected) {
    const bytes = await workspace.store.read(relative);
    if (!bytes || hash(bytes) !== expected) return null;
    heads.set(relative, expected);
    return decode(bytes).text;
  }

  const savedBlocks = [];
  for (const item of savedDesigns) {
    const full = await readPinned(item.path, item.hash);
    if (!full?.trim()) throw new AppError('CONFLICT', `《${item.title}》的现行文件已变化，请更新送审资料。`);
    savedBlocks.push(block('已保存文件 · ' + item.title, full));
  }
  const people = [];
  for (const reference of references) {
    if (reference.kind === 'character') {
      const person = workspace.project.characters.find(row => row.id === reference.id && row.status !== 'merged');
      if (!person || person.revision !== reference.revision) throw new AppError('CONFLICT', '引用的人物档案已变化，请重新引用。');
      people.push(person.id);
      continue;
    }
    if (reference.kind !== 'document') continue;
    const doc = workspace.documents.find(row => row.id === reference.id && !row.error && !row.generated && !row.historical && row.kind !== 'attachment');
    if (!doc || workspace.project.hiddenChapterMaterials?.includes(doc.id) || doc.hash !== reference.hash) {
      throw new AppError('CONFLICT', '引用文件已变化，请重新引用当前版本。');
    }
    const isProse = ['chapter', 'draft'].includes(doc.kind);
    if (!reference.selection && isProse) continue;
    const full = await readPinned(doc.path, reference.hash);
    if (!full?.trim()) throw new AppError('CONFLICT', '引用文件已变化或为空，请重新引用。');
    const selection = reference.selection;
    if (selection && full.replace(/\r\n?/gu, '\n').slice(selection.start, selection.end) !== selection.text) {
      throw new AppError('CONFLICT', '引用选段已变化，请重新引用原句。');
    }
    if (selection) {
      const chapter = doc.chapter ?? doc.draftChapterHint;
      if (Number.isInteger(chapter)) chapters.push(chapter);
      addExtract(selection.text, doc.title);
    } else if (['setting', 'rule', 'location', 'organization', 'character', 'family', 'item', 'plan'].includes(doc.kind)) {
      settings.push(block(doc.title + ' · 作者引用', full.trim().slice(0, 700)));
    }
  }
  pasted.forEach(text => addExtract(text, '对话中粘贴的原文'));
  const discussionBlocks = extracts.length ? [] : discussion.map(row => block(
    row.role === 'author' ? '原对话 · 作者要求' : '原对话 · 创作助手的讨论稿', row.text));
  const total = extracts.reduce((sum, row) => sum + splitPassages(row.text).length, 0);
  if (!preparedText && !savedBlocks.length && total < requestedCount && !discussionBlocks.length && (!priorReply || required)) return null;
  if (extracts.length > 8 || extracts.reduce((sum, row) => sum + row.text.length, 0) > 12_000) {
    throw new AppError('INPUT_LIMIT', '本次复审请引用不超过八处、合计 1.2 万字的原文。');
  }
  const hints = [question, ...[...extracts, ...discussionBlocks, ...savedBlocks].map(row => row.text)].join('\n');
  const targetChapter = writingChapterScope(source);
  const chapter = chapters.length ? Math.min(...chapters) : Number.isInteger(targetChapter) ? targetChapter : null;
  const ids = [...new Set([...people, ...chapterPeople(workspace, hints)])].slice(0, 4);
  const { characters } = await findWritingFacts(workspace, chapter ?? 1, ids, readPinned);
  for (const person of characters) {
    const lines = [
      ...(person.confirmedBaseline?.fields || []).map(row => `- ${row.field}：${row.value}`),
      ...(person.priorFacts || []).map(row => `- ${row.field}：${row.value}（${row.chapter ? '第' + row.chapter + '章，' : ''}${row.source}）`),
    ];
    if (lines.length) settings.push(block(person.name + ' · 已确认档案', lines.join('\n')));
  }
  for (const setting of await relevantConfirmedSettings(workspace, chapter, hints, readPinned)) {
    settings.push(block(setting.title + ' · ' + setting.status, setting.excerpt));
  }
  const blocks = [block('审稿要求', legacy ? neonReviewInstruction : scoped ? reviewTaskInstruction : cooperationInstruction),
    ...(preparedText ? [block('本轮整理稿 · 待作者核对', preparedText)] : []),
    ...savedBlocks,
    ...extracts.map((row, i) => block(`原文 ${i + 1} · ${row.title}`, row.text)), ...discussionBlocks,
    ...(priorReply ? [block('同一对话 · 上次 Neon 回复', priorReply)] : []),
    ...settings.map(row => block('相关设定 · ' + row.title, row.text)), block('本轮问题', taskQuestion)];
  const text = blocks.map(row => `【${row.title}】\n${row.text}`).join('\n\n');
  if (text.length > (preparedText || savedBlocks.length ? composedReviewLimit : 20_000)) {
    throw new AppError('INPUT_LIMIT', '送审包超过本次可提交的长度，请将整理稿分段送审。');
  }
  return { blocks, text, signature: hash(Buffer.from(JSON.stringify([text, [...heads].sort()]))), hasSettings: !!settings.length };
}
