import type { Work } from './domain';

export function primaryModelLabel(work: Work) {
  const m = work.writingModel;
  if (!m.enabled) return '主模型未启用';
  const channel = m.provider === 'codex' ? 'Codex App Server' : m.key !== 'analysis' ? '本机模型'
    : m.baseUrl === 'https://api.openai.com/v1' ? 'OpenAI API'
    : m.baseUrl?.startsWith('https://opencode.ai/') ? 'OpenCode Go' : m.baseUrl?.startsWith('https://')?'自定义 HTTPS API':'本机兼容服务';
  return `主模型 · ${channel} · ${m.title || m.model}`;
}
