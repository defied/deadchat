/**
 * Streaming chat against an OpenAI-compatible backend (LM Studio), yielding the same chunks as
 * ollama.chatStream so the chat UI works the same for both.
 *
 * Ollama options are mapped where an OpenAI field exists (temperature, top_p, top_k, seed, stop,
 * num_predict → max_tokens). Options with no equivalent (repeat_penalty, ...) are dropped.
 * num_ctx is not a request field here: lmstudio.ensureLoaded loads the model with that window.
 */
import type { ChatStreamChunk, OllamaMessage } from './ollama';

function toOpenAiMessages(messages: OllamaMessage[]) {
  return messages.map((m) => {
    if (!m.images?.length) return { role: m.role, content: m.content };
    return {
      role: m.role,
      content: [
        { type: 'text', text: m.content },
        ...m.images.map((b64) => ({ type: 'image_url', image_url: { url: `data:image/png;base64,${b64}` } })),
      ],
    };
  });
}

export function mapOptions(options: Record<string, unknown> = {}): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (typeof options.temperature === 'number') out.temperature = options.temperature;
  if (typeof options.top_p === 'number') out.top_p = options.top_p;
  if (typeof options.top_k === 'number') out.top_k = options.top_k;
  if (typeof options.seed === 'number') out.seed = options.seed;
  if (typeof options.num_predict === 'number' && options.num_predict > 0) out.max_tokens = options.num_predict;
  if (Array.isArray(options.stop)) out.stop = options.stop;
  return out;
}

export async function* openAiChatStream(
  baseUrl: string,
  model: string,
  messages: OllamaMessage[],
  opts: { options?: Record<string, unknown>; signal?: AbortSignal } = {},
): AsyncGenerator<ChatStreamChunk> {
  const started = process.hrtime.bigint();
  const response = await fetch(`${baseUrl}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model,
      messages: toOpenAiMessages(messages),
      stream: true,
      stream_options: { include_usage: true },
      ...mapOptions(opts.options),
    }),
    signal: opts.signal,
  });
  if (!response.ok || !response.body) {
    throw new Error(`HTTP ${response.status}: ${(await response.text()).slice(0, 300)}`);
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  let firstAt: bigint | null = null;
  let usage: { prompt_tokens?: number; completion_tokens?: number } | undefined;
  let finish: string | undefined;
  let reportedModel = model;
  let inThink = false;  // models that put <think>…</think> into content instead of reasoning_content

  const split = (text: string): { content: string; thinking: string } => {
    let content = '';
    let thinking = '';
    let rest = text;
    while (rest) {
      if (inThink) {
        const end = rest.indexOf('</think>');
        if (end < 0) { thinking += rest; rest = ''; } else { thinking += rest.slice(0, end); rest = rest.slice(end + 8); inThink = false; }
      } else {
        const start = rest.indexOf('<think>');
        if (start < 0) { content += rest; rest = ''; } else { content += rest.slice(0, start); rest = rest.slice(start + 7); inThink = true; }
      }
    }
    return { content, thinking };
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let nl: number;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line.startsWith('data:')) continue;
      const data = line.slice(5).trim();
      if (data === '[DONE]') continue;
      let ev: any;
      try { ev = JSON.parse(data); } catch { continue; }
      if (ev.model) reportedModel = ev.model;
      if (ev.usage) usage = ev.usage;
      const choice = ev.choices?.[0];
      if (!choice) continue;
      if (choice.finish_reason) finish = choice.finish_reason;
      const delta = choice.delta || {};
      const reasoning = typeof delta.reasoning_content === 'string' ? delta.reasoning_content
        : typeof delta.reasoning === 'string' ? delta.reasoning : '';
      const parts = split(typeof delta.content === 'string' ? delta.content : '');
      const thinking = reasoning + parts.thinking;
      if (parts.content || thinking) {
        if (!firstAt) firstAt = process.hrtime.bigint();
        yield { content: parts.content, thinking, done: false, model: reportedModel };
      }
    }
  }

  const end = process.hrtime.bigint();
  yield {
    content: '',
    thinking: '',
    done: true,
    doneReason: finish === 'length' ? 'length' : 'stop',
    model: reportedModel,
    promptTokens: usage?.prompt_tokens,
    evalTokens: usage?.completion_tokens,
    totalDurationNs: Number(end - started),
    promptEvalDurationNs: firstAt ? Number(firstAt - started) : undefined,
    evalDurationNs: firstAt ? Number(end - firstAt) : undefined,
  };
}
