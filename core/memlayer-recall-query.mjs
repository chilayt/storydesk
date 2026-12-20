// SPDX-License-Identifier: Apache-2.0
// Canonical Memlayer adapter code. StoryDesk and 货有戏 vendor this module.

const TASK_HEADING = /^\s*(?:任务(?:说明)?|问题|要求|指令|task|request|question|instructions)\s*[:：]\s*/iu;
const MATERIAL_HEADING = /^\s*(?:原文|正文|原稿|文稿|稿件|稿件正文|摘录|节选|以下资料|日志|工程日志|终端输出|控制台输出|表格|数据|附件|参考资料|拍摄资料|(?:虚构|示例|候选|待核对|待修订|待修改|待审)稿(?:件)?|source text|excerpt|draft|logs?|table|attachments?|reference material)(?:[（(][^\r\n）)]{0,36}[）)])?\s*[:：]/iu;
const MATERIAL_INTRO = /^(?:以下|下面|附上|附的是).{0,28}(?:资料|日志|原文|内容|样本|表格)[。:：]?$/u;
const IGNORE_MATERIAL = /(?:本题忽略|忽略下列|不必参考|与.{0,18}无关|ignore|unrelated)/iu;
const REQUEST = /^(?:请|麻烦|帮我|能否|可否|给|把|将|核对|复核|审阅|审校|排查|检查|分析|整理|汇总|解释|比较|对比|生成|写一|修改|修订|改写|翻译|提炼|总结|计算|排序|看看|看一下|说说|怎么|如何|为什么|what\b|why\b|how\b|please\b|could you\b|can you\b|review\b|check\b|diagnose\b|write\b|summari[sz]e\b|compare\b|sort\b)/iu;
const AFTER_MATERIAL = /^(?:请|麻烦|帮我|能否|可否|怎么|如何|为什么|what\b|why\b|how\b|please\b|could you\b|can you\b)/iu;
const QUOTED = /^(?:[>＞“「『"]|\|)/u;
const LIMIT = 500;
const SHORT_MESSAGE = 240;

function heading(line) {
  return line.replace(/^\s{0,3}(?:#{1,6}\s+|[-*]\s+)/u, '').trim()
    .replace(/^【([^】]{1,24})】\s*/u, '$1：');
}

function looksLikeRequest(text, afterMaterial = false) {
  if (!text || text.length > LIMIT || QUOTED.test(text)) return false;
  const value = heading(text);
  const directQuestion = /(?:怎么|如何|为什么|能不能|要不要|哪[个些种]|\b(?:how|why|what|should)\b)[^\r\n]*[？?]$/iu;
  return (afterMaterial ? AFTER_MATERIAL : REQUEST).test(value) || directQuestion.test(value);
}

/** @param {string} message @returns {string} */
export function focusRecallQuery(message) {
  const text = message.trim();
  if (!text || /^([“「『"]).*[”」』"]$/su.test(text)) return '';

  const blocks = [];
  let lines = [];
  let kind = 'plain';
  let ignored = false;
  let fence = '';
  let section = 0;
  function flush() {
    const text = lines.join('\n').trim();
    if (text) blocks.push({ kind, text, ignored, section });
    lines = [];
  }

  const marked = text.replace(/([。！？；!?])[ \t]*(?=(?:原文|正文|原稿|稿件|日志|表格|附件|参考资料|示例稿|虚构稿)[ \t]*[:：])/gu, '$1\n');
  for (const line of marked.split(/\r?\n/u)) {
    const marker = /^\s{0,3}(`{3,}|~{3,})/u.exec(line)?.[1];
    if (fence) {
      if (marker?.[0] === fence[0] && marker.length >= fence.length && line.trim() === marker) {
        fence = '';
        kind = ignored ? 'material' : 'plain';
      }
      continue;
    }
    if (marker) {
      flush();
      blocks.push({ kind: 'fenced', text: '', ignored: false });
      fence = marker;
      continue;
    }

    const label = heading(line);
    const task = ignored ? null : TASK_HEADING.exec(label);
    const material = MATERIAL_HEADING.exec(label);
    if (task || material || MATERIAL_INTRO.test(label) || /^[>＞]/u.test(label)) {
      flush();
      section++;
      kind = task ? 'task' : 'material';
      ignored = !task && (ignored || IGNORE_MATERIAL.test(label));
      if (task && label.slice(task[0].length)) lines.push(label.slice(task[0].length));
      if (!task) {
        blocks.push({ kind, text: '', ignored });
        if (material && label.slice(material[0].length).trim()) lines.push(label.slice(material[0].length).trim());
      }
    } else if (!label) {
      flush();
    } else {
      lines.push(line);
    }
  }
  flush();

  if (!blocks.some(block => block.kind !== 'plain') && text.length <= SHORT_MESSAGE) return text;
  const tasks = [];
  const first = blocks[0];
  if (first?.kind === 'plain') {
    const [top] = first.text.split('\n', 1);
    const question = /[？?]\s*$/u.test(first.text);
    if (first.text.length <= SHORT_MESSAGE && (looksLikeRequest(first.text) || question)) tasks.push(first.text);
    else if (looksLikeRequest(top.slice(0, LIMIT))) tasks.push(top);
  }
  for (const block of blocks) {
    if (block.kind === 'task' && block.text) tasks.push(block.text);
  }
  const tail = blocks.at(-1);
  if (tail && tail !== first && !tail.ignored && tail.kind !== 'task') {
    const ownSectionHasMaterial = blocks.slice(0, -1).some(block =>
      block.section === tail.section && block.kind === 'material' && block.text);
    if ((tail.kind === 'plain' || ownSectionHasMaterial) && tail.text.length <= SHORT_MESSAGE
        && looksLikeRequest(tail.text, blocks.at(-2)?.kind !== 'fenced')) tasks.push(tail.text);
  }

  // Slice after selecting the task so a long attachment cannot consume the query budget.
  return Array.from(new Set(tasks)).join('\n').slice(0, LIMIT).trimEnd();
}
