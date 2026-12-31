// The chat beside the UFO files: pick the agents and the model, ask, and follow the citations.

import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, History, Plus, Share2, Trash2, Users, X } from 'lucide-react';
import * as chatApi from '../../api/chat';
import type { ChatAgentRef, ChatSession } from '../../api/chat';
import * as agentsApi from '../../api/agents';
import type { EdgeKind } from '../../api/ufo';
import { useChatSession } from '../../hooks/useChatSession';
import { useGpuEndpoints } from '../../hooks/useGpuPause';
import { Composer } from '../chat/Composer';
import { CitationContext } from '../chat/Markdown';
import { MessageView, StreamingMessage } from '../chat/Message';
import { BackendSelect, ModelSelect, ModelStatusChip } from '../chat/ModelControls';
import { Alert, Loading, errorMessage } from '../ui';
import { KINDS, useUfoNav, type GraphView } from './nav';

const KEY = ['ufo-chats'];
const MAX = 3;
const same = (a: { source: string; id: number }, b: { source: string; id: number }) => a.source === b.source && a.id === b.id;

const load = <T,>(key: string, fallback: T): T => {
  try {
    return (JSON.parse(localStorage.getItem(key) ?? 'null') as T) ?? fallback;
  } catch {
    return fallback;
  }
};
const save = (key: string, v: unknown) => {
  try {
    localStorage.setItem(key, JSON.stringify(v));
  } catch {
    /* private window */
  }
};

/** What's open beside the chat, offered as context for the next question. */
export interface Beside {
  cite: string;
  label: string;
}

const STARTERS = [
  'Which videos have a report about the same event, and how sure is each match?',
  'What happened over Washington in July 1952? Compare the accounts.',
  'Find sightings that look alike but come from different decades, and show them on the graph.',
];

function viewOf(input: unknown): GraphView | null {
  const i = input as { focus?: unknown; depth?: unknown; kinds?: unknown } | null;
  if (!Array.isArray(i?.focus) || !i.focus.length) return null;
  const kinds = Array.isArray(i.kinds) ? KINDS.filter((k) => (i.kinds as EdgeKind[]).includes(k)) : [];
  return { focus: i.focus.map(String), depth: Number(i.depth) === 2 ? 2 : 1, kinds: kinds.length ? kinds : undefined };
}

export function AgentPanel({ beside, ask, onClose }: { beside: Beside | null; ask?: ChatAgentRef | null; onClose: () => void }) {
  const nav = useUfoNav();
  const qc = useQueryClient();
  const [sessionId, setSessionId] = useState<number | null>(() => load<number | null>('dc.ufoChat', null));
  useEffect(() => save('dc.ufoChat', sessionId), [sessionId]);
  const [view, setView] = useState<'chat' | 'agents' | 'history'>('chat');
  const [error, setError] = useState<string | null>(null);
  const [useBeside, setUseBeside] = useState(true);
  useEffect(() => setUseBeside(true), [beside?.cite]);

  const sessionsQ = useQuery({ queryKey: KEY, queryFn: chatApi.getUfoSessions });
  const session = sessionsQ.data?.find((s) => s.id === sessionId) ?? null;
  const patch = (id: number, p: Partial<ChatSession>) => qc.setQueryData<ChatSession[]>(KEY, (old) => old?.map((s) => (s.id === id ? { ...s, ...p } : s)));

  // ── Agents ──
  const agentsQ = useQuery({
    queryKey: ['ufo-agents'],
    queryFn: async () => {
      const [mine, library] = await Promise.all([agentsApi.getMine(), agentsApi.getLibrary()]);
      return [
        ...library.map((a) => ({ source: 'library' as const, id: a.id, name: a.name, description: a.description, ufo: a.scope === 'ufo' })),
        ...mine.map((a) => ({ source: 'user' as const, id: a.id, name: a.name, description: a.description, ufo: a.scope === 'ufo' })),
      ];
    },
    staleTime: 30_000,
  });
  const [showAll, setShowAll] = useState(false);
  const [draftAgents, setDraftAgents] = useState<ChatAgentRef[]>(() => load('dc.ufoAgents', []));
  const agents = useMemo(() => {
    if (session) return session.agents ?? [];
    return agentsQ.data ? draftAgents.filter((d) => agentsQ.data.some((a) => same(a, d))) : draftAgents;
  }, [session, draftAgents, agentsQ.data]);

  // ── Models: only ones that can use tools can read the records. ──
  const backendsQ = useQuery({ queryKey: ['chat-backends'], queryFn: chatApi.getChatBackends, refetchInterval: 15_000 });
  const backends = backendsQ.data?.backends ?? [];
  const up = backends.filter((b) => b.available);
  const [draftModel, setDraftModel] = useState<{ backend: string | null; model: string | null }>(() => load('dc.ufoModel', { backend: null, model: null }));
  const wantBackend = (session ? session.backend : draftModel.backend) ?? backendsQ.data?.primary ?? null;
  const backend = up.some((b) => b.id === wantBackend) ? wantBackend : (up[0]?.id ?? wantBackend);
  const modelsQ = useQuery({ queryKey: ['chat-models', backend], queryFn: () => chatApi.getChatModels(backend), enabled: backendsQ.isFetched, staleTime: 60_000 });
  const all = modelsQ.data?.models ?? [];
  const usable = all.filter((m) => m.capabilities.includes('tools'));
  const defaultModel = modelsQ.data?.defaultModel ?? '';
  const defaultOk = usable.some((m) => m.name === defaultModel);
  const picked = session ? session.model : draftModel.model;
  // The default can't use tools: fall back to one that can, and say which in the picker.
  const model = picked ?? (defaultOk ? null : (usable[0]?.name ?? null));
  const modelName = model ?? defaultModel;

  const chat = useChatSession(sessionId, {
    onTitle: (id, title) => patch(id, { title }),
    onActivity: () => {
      void qc.invalidateQueries({ queryKey: KEY });
      void qc.invalidateQueries({ queryKey: ['ufo-graph'] });
    },
  });
  useEffect(() => {
    if (chat.loadError === 'not-found') setSessionId(null);
  }, [chat.loadError]);
  const pausedOn = useGpuEndpoints().data?.find((e) => e.paused && backend && e.backends.includes(backend))?.label;

  const first = useRef<{ id: number; content: string } | null>(null);
  useEffect(() => {
    const p = first.current;
    if (p && p.id === sessionId && chat.readyFor === sessionId) {
      first.current = null;
      chat.send(p.content, [], p.id);
    }
  }, [sessionId, chat.readyFor, chat.send]);

  // "Start chat" on the Agents page lands here with that agent picked.
  useEffect(() => {
    if (!ask) return;
    setSessionId(null);
    setDraftAgents([ask]);
  }, [ask]);

  // An agent putting something on the graph moves the graph while its answer streams.
  const aside = useRef<HTMLElement>(null);
  const shown = useRef(new Set<string>());
  useEffect(() => {
    for (const t of chat.stream.toolCalls) {
      if (t.name !== 'show_graph' || t.result === undefined || shown.current.has(t.id)) continue;
      shown.current.add(t.id);
      const v = !(t.result as { error?: string })?.error && viewOf(t.input);
      // When the chat covers the page, leave it to the button under the answer.
      if (v && (aside.current?.parentElement?.clientWidth ?? 0) > 900) nav.showGraph(v);
    }
  }, [chat.stream.toolCalls, nav]);

  const scroll = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  useEffect(() => {
    if (scroll.current && stick.current) scroll.current.scrollTop = scroll.current.scrollHeight;
  }, [chat.messages, chat.stream, view]);

  const attempt = async (fn: () => Promise<unknown>, what: string) => {
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(errorMessage(e, what));
    }
  };
  const send = (text: string) => {
    const content = beside && useBeside ? `${text}\n\n(Open beside this chat: ${beside.cite} ${beside.label})` : text;
    stick.current = true;
    if (session) {
      // A chat whose model can't use tools would fail; move it to the one shown in the picker.
      const go = session.model !== model ? chatApi.updateSession(session.id, { model }).then((s) => patch(s.id, s)) : Promise.resolve();
      return void attempt(async () => {
        await go;
        chat.send(content);
      }, 'Could not send');
    }
    void attempt(async () => {
      const s = await chatApi.createSession({ scope: 'ufo', agents: agents.map(({ source, id }) => ({ source, id })), model, backend });
      qc.setQueryData<ChatSession[]>(KEY, (old) => [s, ...(old ?? [])]);
      first.current = { id: s.id, content };
      setSessionId(s.id);
    }, 'Could not start a chat');
  };
  const setAgents = (next: ChatAgentRef[]) => {
    setDraftAgents(next);
    save('dc.ufoAgents', next);
    if (session) void attempt(async () => patch(session.id, await chatApi.updateSession(session.id, { agents: next.map(({ source, id }) => ({ source, id })) })), 'Could not change the agents');
  };
  const setModel = (m: string | null, b: string | null = wantBackend) => {
    const next = { backend: b, model: m };
    setDraftModel(next);
    save('dc.ufoModel', next);
    if (session) void attempt(async () => patch(session.id, await chatApi.updateSession(session.id, next)), 'Could not switch model');
  };
  const remove = (s: ChatSession) => {
    if (!window.confirm(`Delete “${s.title}”? This can't be undone.`)) return;
    void attempt(async () => {
      await chatApi.deleteSession(s.id);
      qc.setQueryData<ChatSession[]>(KEY, (old) => old?.filter((x) => x.id !== s.id));
      if (s.id === sessionId) setSessionId(null);
    }, 'Delete failed');
  };

  const list = (agentsQ.data ?? []).filter((a) => a.ufo || showAll || agents.some((x) => same(x, a)));
  const noModel = modelsQ.isSuccess && modelsQ.data.reachable && usable.length === 0;
  const empty = !chat.loading && chat.messages.length === 0 && !chat.stream.active && !first.current;

  return (
    <CitationContext.Provider value={(kind, id, page) => (kind === 'case' ? nav.openCase(id) : nav.openFile(id, page))}>
      <aside ref={aside} className="ufo-chat" aria-label="Ask the agents">
        <header className="ufo-chat-head">
          <strong>{session?.title && session.title !== 'New Chat' ? session.title : 'Ask the agents'}</strong>
          <button className="icon-btn" title="New chat" onClick={() => { setSessionId(null); setView('chat'); }}><Plus size={16} /></button>
          <button className={`icon-btn ${view === 'history' ? 'active' : ''}`} title="Earlier chats" onClick={() => setView(view === 'history' ? 'chat' : 'history')}><History size={16} /></button>
          <button className="icon-btn" title="Close" onClick={onClose}><X size={16} /></button>
        </header>
        <div className="ufo-chat-setup">
          <button className={`btn btn-sm ufo-chat-agents ${view === 'agents' ? 'active' : ''}`} aria-expanded={view === 'agents'} onClick={() => setView(view === 'agents' ? 'chat' : 'agents')}>
            <Users size={13} /> <span>{agents.length ? agents.map((a) => a.name).join(', ') : 'Pick agents'}</span>
          </button>
          {up.length > 1 && backend && <BackendSelect backends={backends} value={backend} disabled={chat.busy} onChange={(b) => setModel(null, b)} />}
          {usable.length > 0 && (defaultOk ? (
            <ModelSelect models={usable} value={model} defaultModel={defaultModel} disabled={chat.busy} onChange={(m) => setModel(m)} />
          ) : (
            <select className="model-select" aria-label="Model" value={model ?? ''} disabled={chat.busy} onChange={(e) => setModel(e.target.value)}>
              {usable.map((m) => <option key={m.name} value={m.name}>{m.name}</option>)}
              {model && !usable.some((m) => m.name === model) && <option value={model}>{model} (can’t use tools)</option>}
            </select>
          ))}
          {modelName && usable.length > 0 && <ModelStatusChip model={modelName} backend={backend} />}
        </div>
        {error && <Alert onClose={() => setError(null)}>{error}</Alert>}
        {noModel && <Alert kind="warn">No model on {backend} can use tools, which reading the records needs. Install one that can (Admin → Models).</Alert>}
        {pausedOn && <Alert kind="warn">{pausedOn} is paused. Questions are answered when it’s resumed.</Alert>}

        {view === 'agents' ? (
          <div className="ufo-chat-body">
            <p className="field-hint">Pick up to {MAX}. With more than one, they answer in the order you pick them, and each sees what the ones before it said. With none, the model answers by itself.</p>
            <ul className="ufo-agent-list">
              {list.map((a) => {
                const at = agents.findIndex((x) => same(x, a));
                return (
                  <li key={`${a.source}-${a.id}`}>
                    <button className={at >= 0 ? 'on' : ''} aria-pressed={at >= 0} disabled={chat.busy || (at < 0 && agents.length >= MAX)}
                      onClick={() => setAgents(at >= 0 ? agents.filter((_, i) => i !== at) : [...agents, { source: a.source, id: a.id, name: a.name }])}>
                      <span className="ufo-agent-tick">{at >= 0 && (agents.length > 1 ? at + 1 : <Check size={12} />)}</span>
                      <span><strong>{a.name}</strong>{a.source === 'user' && <span className="badge">yours</span>}<br /><span className="field-hint">{a.description}</span></span>
                    </button>
                  </li>
                );
              })}
            </ul>
            <label className="ufo-check"><input type="checkbox" checked={showAll} onChange={(e) => setShowAll(e.target.checked)} /> Show my other agents too</label>
            <button className="btn btn-primary" onClick={() => setView('chat')}>Done</button>
          </div>
        ) : view === 'history' ? (
          <div className="ufo-chat-body">
            {sessionsQ.data?.length === 0 && <p className="field-hint">No chats yet.</p>}
            <ul className="ufo-chat-history">
              {(sessionsQ.data ?? []).map((s) => (
                <li key={s.id} className={s.id === sessionId ? 'on' : ''}>
                  <button onClick={() => { setSessionId(s.id); setView('chat'); }}>{s.title}<br /><span className="field-hint">{(s.agents ?? []).map((a) => a.name).join(', ') || 'No agent'}</span></button>
                  <button className="icon-btn danger" aria-label={`Delete ${s.title}`} onClick={() => remove(s)}><Trash2 size={13} /></button>
                </li>
              ))}
            </ul>
          </div>
        ) : (
          <>
            <div className="ufo-chat-body" ref={scroll} onScroll={(e) => { const el = e.currentTarget; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80; }}>
              {chat.loading && <Loading />}
              {chat.loadError && chat.loadError !== 'not-found' && <Alert>{chat.loadError}</Alert>}
              {empty && (
                <div className="ufo-starters">
                  <p className="field-hint">Ask about the cases, documents and videos. Answers cite the records; click a citation to open it here.</p>
                  {STARTERS.map((s) => <button key={s} className="ufo-case" disabled={noModel} onClick={() => send(s)}>{s}</button>)}
                </div>
              )}
              {chat.messages.map((m) => {
                const v = m.tools?.filter((t) => t.name === 'show_graph' && !t.summary.startsWith('error')).map((t) => viewOf(t.input)).filter(Boolean).pop();
                return <MessageView key={m.id} message={m} extra={v && <button className="btn btn-sm" style={{ alignSelf: 'flex-start' }} onClick={() => nav.showGraph(v)}><Share2 size={13} /> Show on the graph</button>} />;
              })}
              {chat.stream.active && <StreamingMessage stream={chat.stream} pausedOn={pausedOn} />}
              {!chat.stream.active && chat.busy && <div className="composer-hint">A reply is still being written…</div>}
            </div>
            {beside && (
              <label className="ufo-check ufo-beside" title="Tell the agents what you have open">
                <input type="checkbox" checked={useBeside} onChange={(e) => setUseBeside(e.target.checked)} /> <span>About {beside.label}</span>
              </label>
            )}
            <Composer key={sessionId ?? 'new'} attach={false} onSend={send} onStop={chat.stop} busy={chat.busy} placeholder={agents.length === 1 ? `Ask ${agents[0].name}…` : 'Ask about the UFO files…'} />
          </>
        )}
      </aside>
    </CitationContext.Provider>
  );
}
