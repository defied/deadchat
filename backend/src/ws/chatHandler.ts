import WebSocket from 'ws';
import { interactiveBegin, interactiveEnd } from '../services/gpuPriority';
import db from '../db/connection';
import { chatStream, OllamaMessage } from '../services/ollama';
import { runAgentLoop, AgentEvent } from '../services/agentLoop';
import { logUsage } from '../services/usage';
import { recordRequest } from '../services/liveStats';
import { getChatOptions } from '../services/modelSettings';
import { getModelCapabilities } from '../services/chatModels';
import { resolveChatBackend, runWithBackendUrl } from '../services/ollamaBackends';
import { routeOpenAiModel } from '../services/openaiBackends';
import { ensureLoaded, lmStudioModelInfo } from '../services/lmstudio';
import { openAiChatStream } from '../services/openaiChat';
import { waitUntilResumed, whenRunning } from '../services/gpuPauseState';
import type { ChatStreamChunk } from '../services/ollama';
import {
  normalizeAttachments,
  parseStoredAttachments,
  buildModelInput,
} from '../services/attachments';
import { hasTab } from '../services/tabs';
import { agentTools, checkCitations, parseAgents, runAgentTool, systemPrompt, type ChatAgent } from '../services/ufo/agentChat';
import type { WsUser } from './auth';
import type { Session } from '../types/models';
import type { AnthropicMessage } from '../types/anthropic';

export interface IncomingChat {
  type: 'chat';
  sessionId: number;
  content: string;
  attachments?: unknown[];
}

// Every outgoing event carries the sessionId so the client can ignore events
// for a chat the user has navigated away from.
type Outgoing =
  | {
      type: 'start';
      sessionId: number;
      userMessageId: number;
      model: string;
      title: string;
      /** Backend answering this reply. */
      backend: string;
      /** Set when the chat's backend was down and `backend` stood in for it. */
      switchedFrom?: string;
    }
  /** The machine was paused mid-reply: drop what was shown, the reply starts over on resume. */
  | { type: 'restart'; sessionId: number }
  | { type: 'thinking'; sessionId: number; content: string }
  | { type: 'token'; sessionId: number; content: string }
  /** The next agent of several starts its part of the reply. */
  | { type: 'agent'; sessionId: number; name: string }
  | { type: 'tool_call'; sessionId: number; step: number; toolName: string; toolCallId: string; toolInput: unknown }
  | { type: 'tool_result'; sessionId: number; step: number; toolCallId: string; result: unknown }
  | { type: 'done'; sessionId: number; messageId: number | null; cancelled?: boolean }
  | { type: 'error'; sessionId?: number; message: string };

function send(ws: WebSocket, data: Outgoing): void {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(data));
  }
}

/** In-flight generations, keyed by session id. */
const active = new Map<number, { userId: number; controller: AbortController }>();

export function cancelGeneration(user: WsUser, sessionId: number): boolean {
  const entry = active.get(sessionId);
  if (!entry || entry.userId !== user.id) return false;
  entry.controller.abort();
  return true;
}

export function isGenerating(sessionId: number): boolean {
  return active.has(sessionId);
}

interface HistoryRow {
  role: 'user' | 'assistant' | 'system';
  content: string;
  attachments: string | null;
}

export async function handleChatMessage(ws: WebSocket, user: WsUser, data: IncomingChat): Promise<void> {
  const sessionId = Number(data.sessionId);
  const content = typeof data.content === 'string' ? data.content : '';
  const attachments = normalizeAttachments(data.attachments);

  const session = db.prepare(
    'SELECT * FROM sessions WHERE id = ? AND user_id = ?'
  ).get(sessionId, user.id) as Session | undefined;

  if (!session) {
    send(ws, { type: 'error', sessionId, message: 'Chat not found' });
    return;
  }
  if (!hasTab(user.id, session.scope === 'ufo' ? 'ufo' : 'chat')) {
    send(ws, { type: 'error', sessionId, message: 'You do not have access to this chat' });
    return;
  }
  if (!content.trim() && attachments.length === 0) {
    send(ws, { type: 'error', sessionId, message: 'Message is empty' });
    return;
  }
  if (active.has(sessionId)) {
    send(ws, { type: 'error', sessionId, message: 'A reply is already being generated for this chat' });
    return;
  }

  const controller = new AbortController();
  active.set(sessionId, { userId: user.id, controller });
  interactiveBegin(); // batch model work (UFO pipeline) waits while someone is chatting

  try {
    // Save the user turn and bump the session's activity time.
    const userMsg = db.prepare(
      'INSERT INTO messages (session_id, role, content, attachments) VALUES (?, ?, ?, ?)'
    ).run(sessionId, 'user', content, attachments.length ? JSON.stringify(attachments) : null);
    const title = maybeSetTitle(session, content, attachments.map((a) => a.filename));
    db.prepare("UPDATE sessions SET updated_at = datetime('now') WHERE id = ?").run(sessionId);

    // A model served by an OpenAI-compatible backend (LM Studio) runs there, loaded with the
    // same context window it would get on Ollama. Tools/agent mode need Ollama's API, so such a
    // chat replies without tools.
    const lm = session.model ? routeOpenAiModel(session.model) : null;
    if (lm && session.scope === 'ufo') {
      send(ws, { type: 'error', sessionId, message: `${session.model} runs on LM Studio, which can't use the UFO files tools here. Pick another model.` });
      return;
    }
    if (lm) {
      send(ws, {
        type: 'start',
        sessionId,
        userMessageId: Number(userMsg.lastInsertRowid),
        model: lm.model,
        title,
        backend: lm.id,
      });
      const history = db.prepare(
        'SELECT role, content, attachments FROM messages WHERE session_id = ? ORDER BY id ASC'
      ).all(sessionId) as HistoryRow[];
      const vision = !!lmStudioModelInfo(lm.id, lm.model)?.capabilities?.vision;
      await runStreaming(ws, user, session, lm.model, history, vision, controller.signal, lm.baseUrl,
        async function* (msgs, opts) {
          const state = await ensureLoaded(lm.id, lm.baseUrl, lm.model);
          if (state === 'failed') console.warn(`[chat] session ${sessionId}: ${lm.id} could not load ${lm.model} at full context`);
          yield* openAiChatStream(lm.baseUrl, lm.model, msgs, opts);
        });
      return;
    }

    // Pick the backend (falling back to another one if the chat's is down) and
    // the model to run there. Everything below talks to that backend.
    const target = resolveChatBackend(session.backend, session.model);
    const model = target.model;
    if (target.switched) {
      console.warn(`[chat] session ${sessionId}: ${target.requestedId} unavailable, using ${target.id} (${model})`);
    }
    send(ws, {
      type: 'start',
      sessionId,
      userMessageId: Number(userMsg.lastInsertRowid),
      model,
      title,
      backend: target.id,
      ...(target.switched ? { switchedFrom: target.requestedId } : {}),
    });

    const history = db.prepare(
      'SELECT role, content, attachments FROM messages WHERE session_id = ? ORDER BY id ASC'
    ).all(sessionId) as HistoryRow[];

    // Paused machine: the message is saved and answered once it's resumed.
    await waitUntilResumed(target.url, controller.signal);
    await runWithBackendUrl(target.url, async () => {
      const capabilities = await getModelCapabilities(model);
      const vision = capabilities.includes('vision');

      if (session.scope === 'ufo') {
        if (capabilities.length && !capabilities.includes('tools')) throw new Error(`${model} can't use tools, so it can't read the UFO files. Pick a model that can.`);
        await runUfo(ws, user, session, model, history, controller.signal);
      } else if (session.agent_agentic) {
        await runAgentic(ws, user, session, model, history, controller.signal);
      } else {
        await runStreaming(ws, user, session, model, history, vision, controller.signal, target.url);
      }
    });
  } catch (err: any) {
    if (controller.signal.aborted) {
      // Stopped while waiting for a paused machine.
      send(ws, { type: 'done', sessionId, messageId: null, cancelled: true });
      return;
    }
    console.error(`[chat] session ${sessionId} failed:`, err?.message);
    send(ws, { type: 'error', sessionId, message: err?.message || 'Generation failed' });
  } finally {
    active.delete(sessionId);
    interactiveEnd();
  }
}

async function runStreaming(
  ws: WebSocket,
  user: WsUser,
  session: Session,
  model: string,
  history: HistoryRow[],
  vision: boolean,
  signal: AbortSignal,
  url: string,
  stream: (
    messages: OllamaMessage[],
    opts: { options?: Record<string, unknown>; signal?: AbortSignal },
  ) => AsyncGenerator<ChatStreamChunk> = (messages, opts) => chatStream(messages, model, opts),
): Promise<void> {
  const sessionId = session.id;
  const ollamaMessages: OllamaMessage[] = [];
  if (session.system_prompt) {
    ollamaMessages.push({ role: 'system', content: session.system_prompt });
  }
  for (const msg of history) {
    const atts = parseStoredAttachments(msg.attachments);
    if (msg.role === 'user' && atts.length > 0) {
      const input = buildModelInput(msg.content, atts, vision);
      ollamaMessages.push({ role: 'user', content: input.content, ...(input.images.length ? { images: input.images } : {}) });
    } else {
      ollamaMessages.push({ role: msg.role, content: msg.content });
    }
  }

  let startTime = Date.now();
  let firstTokenAt: number | undefined;
  let fullResponse = '';
  let thinking = '';
  let promptTokens = 0;
  let evalTokens = 0;
  let reportedModel = model;
  let totals: { total?: number; load?: number; promptEval?: number; evalDur?: number } = {};
  let cancelled = false;

  const reply = async (attempt: AbortSignal): Promise<void> => {
    startTime = Date.now();
    for await (const chunk of stream(ollamaMessages, { options: getChatOptions(model), signal: attempt })) {
      if (!firstTokenAt && (chunk.content || chunk.thinking)) firstTokenAt = Date.now();
      if (chunk.thinking) {
        thinking += chunk.thinking;
        send(ws, { type: 'thinking', sessionId, content: chunk.thinking });
      }
      if (chunk.content) {
        fullResponse += chunk.content;
        send(ws, { type: 'token', sessionId, content: chunk.content });
      }
      if (chunk.done) {
        promptTokens = chunk.promptTokens || 0;
        evalTokens = chunk.evalTokens || 0;
        if (chunk.model) reportedModel = chunk.model;
        totals = {
          total: chunk.totalDurationNs,
          load: chunk.loadDurationNs,
          promptEval: chunk.promptEvalDurationNs,
          evalDur: chunk.evalDurationNs,
        };
      }
    }
  };

  try {
    await whenRunning(url, reply, {
      signal,
      onInterrupted: () => {
        fullResponse = '';
        thinking = '';
        firstTokenAt = undefined;
        send(ws, { type: 'restart', sessionId });
      },
    });
  } catch (err: any) {
    if (signal.aborted) {
      cancelled = true;
    } else {
      recordRequest({
        userId: user.id,
        username: user.username,
        model: reportedModel,
        endpoint: 'chat',
        startedAt: startTime,
        firstTokenAt,
        finishedAt: Date.now(),
        promptTokens,
        evalTokens,
        error: err.message,
      });
      throw new Error(`Model error: ${err.message}`);
    }
  }

  const finishedAt = Date.now();

  // Persist whatever we have — including a partial reply when the user hit Stop.
  let messageId: number | null = null;
  if (fullResponse || thinking) {
    const result = db.prepare(
      'INSERT INTO messages (session_id, role, content, thinking) VALUES (?, ?, ?, ?)'
    ).run(sessionId, 'assistant', fullResponse, thinking || null);
    messageId = Number(result.lastInsertRowid);
    db.prepare("UPDATE sessions SET updated_at = datetime('now') WHERE id = ?").run(sessionId);
  }

  logUsage(user.id, sessionId, 'chat', reportedModel, promptTokens, evalTokens, finishedAt - startTime);
  recordRequest({
    userId: user.id,
    username: user.username,
    model: reportedModel,
    endpoint: 'chat',
    startedAt: startTime,
    firstTokenAt,
    finishedAt,
    promptTokens,
    evalTokens,
    totalDurationNs: totals.total,
    loadDurationNs: totals.load,
    promptEvalDurationNs: totals.promptEval,
    evalDurationNs: totals.evalDur,
  });

  send(ws, { type: 'done', sessionId, messageId, ...(cancelled ? { cancelled: true } : {}) });
}

async function runAgentic(
  ws: WebSocket,
  user: WsUser,
  session: Session,
  model: string,
  history: HistoryRow[],
  signal: AbortSignal,
): Promise<void> {
  const sessionId = session.id;
  // Anthropic-format history; attachments are inlined as text (the agent
  // loop's translator does not forward images).
  const anthropicHistory: AnthropicMessage[] = history
    .filter((m) => m.role !== 'system')
    .map((m) => {
      const atts = parseStoredAttachments(m.attachments);
      const text = m.role === 'user' && atts.length ? buildModelInput(m.content, atts, false).content : m.content;
      return { role: m.role as 'user' | 'assistant', content: text || '(empty)' };
    });

  const startTime = Date.now();
  let fullResponse = '';
  let cancelled = false;

  try {
    const result = await runAgentLoop({
      model,
      systemPrompt: session.system_prompt || '',
      userGoal: anthropicHistory[anthropicHistory.length - 1]?.content as string,
      history: anthropicHistory,
      ctx: { userId: user.id, role: user.role },
      signal,
      onEvent(evt: AgentEvent) {
        if (evt.type === 'tool_call') {
          send(ws, {
            type: 'tool_call',
            sessionId,
            step: evt.step,
            toolName: evt.toolName!,
            toolCallId: evt.toolCallId!,
            toolInput: evt.toolInput,
          });
        } else if (evt.type === 'tool_result') {
          send(ws, { type: 'tool_result', sessionId, step: evt.step, toolCallId: evt.toolCallId!, result: evt.result });
        } else if (evt.type === 'agent_step' && evt.text) {
          const chunk = fullResponse ? `\n\n${evt.text}` : evt.text;
          fullResponse += chunk;
          send(ws, { type: 'token', sessionId, content: chunk });
        }
      },
    });
    cancelled = result.stopReason === 'cancelled';
    if (!fullResponse && result.finalText) {
      fullResponse = result.finalText;
      send(ws, { type: 'token', sessionId, content: result.finalText });
    }
  } catch (err: any) {
    if (!signal.aborted) throw new Error(`Agent error: ${err.message}`);
    cancelled = true;
  }

  let messageId: number | null = null;
  if (fullResponse || !cancelled) {
    const msgResult = db.prepare(
      'INSERT INTO messages (session_id, role, content) VALUES (?, ?, ?)'
    ).run(sessionId, 'assistant', fullResponse || '(no response)');
    messageId = Number(msgResult.lastInsertRowid);
    db.prepare("UPDATE sessions SET updated_at = datetime('now') WHERE id = ?").run(sessionId);
  }

  logUsage(user.id, sessionId, 'chat', model, 0, 0, Date.now() - startTime);
  send(ws, { type: 'done', sessionId, messageId, ...(cancelled ? { cancelled: true } : {}) });
}

/** What to keep of a tool result: enough to see what it returned, not the whole thing. */
function resultSummary(result: unknown): string {
  const r = result as { error?: string; result?: unknown };
  if (r?.error) return `error: ${r.error}`;
  const v = r?.result;
  if (Array.isArray(v)) return `${v.length} result${v.length === 1 ? '' : 's'}`;
  const o = (v ?? {}) as Record<string, unknown>;
  if (typeof o.total === 'number') return `${o.total} found`;
  if (Array.isArray(o.connections)) return `${o.connections.length} connections`;
  return 'done';
}

/** A chat in the UFO files tab: one or more agents answer in turn, with the UFO tools. */
async function runUfo(ws: WebSocket, user: WsUser, session: Session, model: string, history: HistoryRow[], signal: AbortSignal): Promise<void> {
  const sessionId = session.id;
  const agents: Array<ChatAgent | null> = parseAgents(session.agents);
  if (!agents.length) agents.push(null);
  // Old turns are dropped before the window fills: tool results need the room.
  const turns: AnthropicMessage[] = [];
  let chars = 0;
  for (const m of [...history].reverse()) {
    if (m.role === 'system') continue;
    const atts = parseStoredAttachments(m.attachments);
    const text = (m.role === 'user' && atts.length ? buildModelInput(m.content, atts, false).content : m.content) || '(empty)';
    if (turns.length && (chars += text.length) > 24_000) break;
    turns.unshift({ role: m.role as 'user' | 'assistant', content: text });
  }
  while (turns.length && turns[0].role !== 'user') turns.shift();

  const started = Date.now();
  const tools: Array<{ agent: string | null; name: string; input: unknown; summary: string }> = [];
  const parts: string[] = [];
  let cancelled = false;
  try {
    for (const [i, agent] of agents.entries()) {
      const heading = agents.length > 1 ? `### ${agent!.name}\n\n` : '';
      if (heading) {
        send(ws, { type: 'agent', sessionId, name: agent!.name });
        send(ws, { type: 'token', sessionId, content: `${i ? '\n\n' : ''}${heading}` });
      }
      const before: AnthropicMessage[] = parts.length
        ? [{ role: 'assistant', content: parts.join('\n\n') }, { role: 'user', content: `${agent!.name}, your turn on the same message.` }]
        : [];
      const calls = new Map<string, number>();
      let text = '';
      const result = await runAgentLoop({
        model,
        systemPrompt: systemPrompt(agent, agents.slice(0, i).map((a) => a!.name)),
        userGoal: '',
        history: [...turns, ...before],
        maxSteps: 12,
        ctx: { userId: user.id, role: user.role },
        tools: agentTools(),
        dispatch: (name, input, ctx) => runAgentTool(name, input, ctx, `${user.username}${agent ? ` (${agent.name})` : ''}`),
        signal,
        onEvent(evt: AgentEvent) {
          if (evt.type === 'tool_call') {
            calls.set(evt.toolCallId!, tools.push({ agent: agent?.name ?? null, name: evt.toolName!, input: evt.toolInput, summary: '' }) - 1);
            send(ws, { type: 'tool_call', sessionId, step: evt.step, toolName: evt.toolName!, toolCallId: evt.toolCallId!, toolInput: evt.toolInput });
          } else if (evt.type === 'tool_result') {
            const at = calls.get(evt.toolCallId!);
            if (at !== undefined) tools[at].summary = resultSummary(evt.result);
            send(ws, { type: 'tool_result', sessionId, step: evt.step, toolCallId: evt.toolCallId!, result: evt.result });
          } else if (evt.text) {
            const chunk = text ? `\n\n${evt.text}` : evt.text;
            text += chunk;
            send(ws, { type: 'token', sessionId, content: chunk });
          }
        },
      });
      // Notes made between tool calls ("let me look…") are shown live; the kept reply is the answer.
      const answer = result.finalText.trim() || text.trim();
      if (answer) parts.push(heading + answer);
      if (result.stopReason === 'cancelled') cancelled = true;
      if (cancelled) break;
    }
  } catch (err: any) {
    if (!signal.aborted) throw new Error(`Agent error: ${err.message}`);
    cancelled = true;
  }

  let messageId: number | null = null;
  if (parts.length || !cancelled) {
    const reply = await checkCitations(parts.join('\n\n') || '(no response)');
    messageId = Number(db.prepare('INSERT INTO messages (session_id, role, content, tools) VALUES (?, ?, ?, ?)')
      .run(sessionId, 'assistant', reply, tools.length ? JSON.stringify(tools) : null).lastInsertRowid);
    db.prepare("UPDATE sessions SET updated_at = datetime('now') WHERE id = ?").run(sessionId);
  }
  logUsage(user.id, sessionId, 'chat', model, 0, 0, Date.now() - started);
  send(ws, { type: 'done', sessionId, messageId, ...(cancelled ? { cancelled: true } : {}) });
}

/** Title a fresh chat from its first message. Returns the (possibly new) title. */
function maybeSetTitle(session: Session, userContent: string, filenames: string[]): string {
  if (session.title !== 'New Chat') return session.title;
  const count = db.prepare('SELECT COUNT(*) as count FROM messages WHERE session_id = ?').get(session.id) as { count: number };
  if (count.count > 1) return session.title;

  // Without the note the UFO files tab adds about what's open.
  const source = userContent.replace(/\n\n\(Open beside this chat: .*\)$/s, '').trim().replace(/\s+/g, ' ') || (filenames.length ? `Attachment: ${filenames[0]}` : '');
  if (!source) return session.title;
  const title = source.length > 60 ? `${source.slice(0, 57).trimEnd()}…` : source;
  db.prepare('UPDATE sessions SET title = ? WHERE id = ?').run(title, session.id);
  return title;
}
