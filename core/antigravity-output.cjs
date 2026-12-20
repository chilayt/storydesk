const executorError = /(?:^|\n)[\s\uFEFF]*⚠\uFE0F?[ \t]*agent executor error:/iu;

function antigravityOutput(output) {
  const at = output.search(executorError);
  if (at < 0) return { text: output };
  const diagnostic = output.slice(at);
  const status = diagnostic.match(/\berror\s+(4\d{2}|5\d{2})\b/iu)?.[1];
  const quota = /(?:\b429\b|RESOURCE_EXHAUSTED|exceeded.{0,20}quota)/iu.test(diagnostic);
  const freeTier = /FreeTier|free[ _-]tier/iu.test(diagnostic);
  const error = quota
    ? freeTier ? 'Antigravity 返回 429（Gemini API 免费额度限制）。本次复审未完成。'
      : 'Antigravity 返回 429（额度或请求频率限制）。本次复审未完成。'
    : `Antigravity 执行失败${status ? '（' + status + '）' : ''}。本次未获得完整复审。`;
  return { text: output.slice(0, at).trimEnd(), error };
}

function normalizeNeonReceipt(receipt) {
  if (typeof receipt?.text !== 'string') return receipt;
  const { text, error } = antigravityOutput(receipt.text);
  if (!error) return receipt;
  return { ...receipt, status: receipt.status === 'cancelled' ? 'cancelled' : 'failed', text, error };
}

module.exports = { antigravityOutput, normalizeNeonReceipt };
