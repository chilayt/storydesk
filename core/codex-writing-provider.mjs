import { validateToolArguments } from '@earendil-works/pi-ai';
import { AssistantMessageEventStream } from '@earendil-works/pi-ai/utils/event-stream';
import { AppError } from './io.mjs';

function messageText(message) {
  return typeof message.content === 'string' ? message.content
    : message.content?.filter(item => item.type === 'text').map(item => item.text).join('\n') || '';
}

export function codexWritingProvider({ profile, codex, signal, beforeSend, onPhase, getTools, onTool, onDispatch }) {
  const model = {
    id: profile.model, name: profile.title, provider: 'storydesk-codex', api: 'openai-responses',
    baseUrl: '', input: ['text', 'image'], reasoning: true, contextWindow: 0, maxTokens: 0,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  };
  let requests = 0, failure;
  return {
    model,
    get error() { return failure; },
    get requests() { return requests; },
    streamFn: (_model, context) => {
      const stream = new AssistantMessageEventStream();
      const zero = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
      const message = { role: 'assistant', api: model.api, provider: model.provider, model: model.id,
        timestamp: Date.now(), content: [], usage: zero };
      const instructions = context.messages.filter(row => row.role === 'system').map(messageText).join('\n');
      const rows = context.messages.filter(row => row.role !== 'system');
      const text = rows.map(row => row === rows.at(-1) ? messageText(row) : `${row.role}: ${messageText(row)}`).join('\n\n');
      const images = rows.filter(row => row.role === 'user' && Array.isArray(row.content))
        .flatMap(row => row.content.filter(item => item.type === 'image'));
      const tools = getTools();
      let phase;
      const setPhase = value => {
        if (value === phase) return;
        phase = value;
        onPhase(value);
      };
      stream.push({ type: 'start', partial: message });
      void (async () => {
        await beforeSend();
        signal.throwIfAborted();
        requests++;
        setPhase('waiting');
        const result = await codex.turn({ modelId: profile.model, text, instructions, images, tools, signal, effort: profile.reasoningEffort, onDispatch,
          executeTool: async ({ tool, callId, arguments: supplied }) => {
            const selected = tools.find(row => row.name === tool);
            if (!selected) throw new AppError('VALIDATION', '工具不在本轮章间的能力清单内。');
            const args = validateToolArguments(selected, { arguments: supplied });
            onTool(tool, args);
            signal.throwIfAborted();
            return selected.execute(callId, args, signal);
          },
          onDelta: value => {
            const previous = message.content[0]?.text || '';
            message.content = [{ type: 'text', text: value }];
            setPhase('visible');
            stream.push({ type: 'text_delta', contentIndex: 0, delta: value.startsWith(previous) ? value.slice(previous.length) : value, partial: message });
          },
          onPhase: setPhase,
          onUsage: usage => {
            if (!usage) return;
            message.usage = { ...zero, input: usage.inputTokens || 0, output: usage.outputTokens || 0,
              cacheRead: usage.cachedInputTokens || 0, cacheWrite: usage.cacheWriteInputTokens || 0, totalTokens: usage.totalTokens || 0 };
          },
        });
        message.content = result.text ? [{ type: 'text', text: result.text }] : [];
        message.stopReason = 'stop';
        stream.push({ type: 'done', reason: 'stop', message });
      })().catch(error => {
        if (!signal.aborted) failure = error;
        message.stopReason = signal.aborted ? 'aborted' : 'error';
        message.errorMessage = error.message;
        stream.push({ type: 'error', reason: message.stopReason, error: message });
      }).finally(() => stream.end(message));
      return stream;
    },
  };
}
