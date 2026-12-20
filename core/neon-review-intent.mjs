const antigravity = String.raw`\bAnti[\s-]*Gravity\b`;
const neon = String.raw`(?:Gemini\s*(?:4\s*)?)?\bNeon\b`;
const target = String.raw`(?:这个\s*|那个\s*)?(?:${antigravity}(?:\s*(?:的|里(?:的)?|中的))?[\s，,]*(?:${neon}|\bCLI\b|\bACP\b)?|${neon})`;
const targetName = new RegExp(String.raw`${antigravity}|${neon}`, 'iu');
const action = '复审|审读|复核|核对|审稿|审一下|评审|看看|检查|讨论|探讨|请教|对读|听听|搭(?:建)?|设计|构思|规划|整理|梳理|分析|给出|提出|比较|写|改写|润色|修复|补充|扩写|评估';
const delegate = '跟|和|与|让|请|找|叫|问|交给|发给|给|用|通过|调用|调度';
const toNeon = new RegExp(String.raw`(?:${delegate})\s*(?:一下\s*)?${target}[\s，,、：:「」“”]*(?:来|先|帮(?:我们|我|忙)?|替(?:我们|我)|仔细|一起|再|重新|\s){0,8}(?:${action})`, 'iu');
const withNeon = new RegExp(String.raw`(?:${action})[^。！？\r\n]{0,50}(?:${delegate})\s*(?:一下\s*)?${target}`, 'iu');
const namedAsk = new RegExp(String.raw`^${target}\s*[，,：:]\s*(?:请|帮我)?\s*(?:${action})`, 'iu');
const forward = new RegExp(String.raw`(?:发(?:送|一下)?给|转发给|交给|提交给|送审给)\s*${target}|(?:给|向)\s*${target}\s*(?:再|直接|也)?\s*(?:发|发送|转发)(?:一下|一[条段份]|消息|信息|过去|这|上面|刚才)`, 'iu');
const defer = /(?:先别|别|不要|不必|不用|无需|取消|暂不|先不|不能|无法|不想|不打算|比如|例如|假如|上次|之前已经)[^，。！？\r\n]{0,42}$/u;
const about = /^(?:请问\s*|我想知道\s*|我想问\s*)?(?:怎么|如何|为什么|为何|什么是|能否解释|是否支持|有没有办法|已经发|发了)/u;

function neonRequestIndex(message) {
  if (typeof message !== 'string') return false;
  const question = message.split(/\r?\n\s*\r?\n/u, 1)[0];
  for (const part of question.matchAll(/[^。！？!?；;\r\n]+/gu)) {
    const sentence = part[0].trimStart();
    if (about.test(sentence) || /(?:发过吗|能不能发|发了吗|发过了|发完了|发不了怎么办)\s*$/u.test(sentence)) continue;
    for (const pattern of [forward, toNeon, withNeon, namedAsk]) {
      const request = sentence.match(pattern);
      if (request && !defer.test(sentence.slice(0, request.index + request[0].search(targetName))) &&
        !/^\s*(?:过|完了|了(?:$|[吗没么]|以后)|会怎样|是什么意思|能行吗)/u.test(sentence.slice(request.index + request[0].length))) {
        return part.index + part[0].length - sentence.length + request.index;
      }
    }
  }
  return false;
}

export function neonReviewRequested(message) {
  return neonRequestIndex(message) !== false;
}

export function neonNamedForPreparation(message) {
  if (neonReviewRequested(message)) return true;
  const question = message.split(/\r?\n\s*\r?\n/u, 1)[0];
  if (/\bQoder\b|\bCoder\b/iu.test(question)) return false;
  return question.split(/[。！？!?；;\r\n]/u).some(sentence => {
    const target = sentence.match(targetName);
    return target && !about.test(sentence.trimStart()) && !defer.test(sentence.slice(0, target.index)) &&
      !/(?:先别|不要|暂不|不必|无需|取消|不用|先不)[^。！？\n]{0,55}$/u.test(sentence.slice(0, target.index));
  });
}

export function directNeonReviewRequested(message) {
  const index = neonRequestIndex(message);
  if (index === false) return false;
  return !/(?:先|现在|请|帮我)[^？?]{0,450}(?:整理|整合|汇总|归纳|改写|起草|保存|写好|写完|梳理|归拢|收拢)|(?:整理|整合|汇总|归纳|梳理|保存|汇编|改好|写)(?:完|好|之后|以后)/u.test(message.slice(0, index));
}
