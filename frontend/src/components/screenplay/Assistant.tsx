// The assistant chat. Ask it anything about making films: it answers from its
// own knowledge (marked as such), then adds quotes and links from
// professionals, and from the web when it had to search.
// Now and then it asks what would make the screenplay section better; answers
// go to Admin › Screenplay ideas.

import { useEffect, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Clapperboard, ExternalLink, Lightbulb, Loader2, Send, ShoppingBag, Trash2, X } from 'lucide-react';
import * as api from '../../api/screenplays';
import type { AssistantMessage, AssistantPoint, AssistantState } from '../../api/screenplays';
import { errorMessage } from '../ui';
import { useCollab } from './collab';
import { ShopShelf, shelfHidden, setShelfHidden } from './ShopShelf';

const EXAMPLES = ['How do I light a night interior?', 'How can I make each character sound different?', 'When should the camera move?'];

const answering = (s?: AssistantState) => !!s?.messages.some((m) => m.status === 'queued' || m.status === 'running');

export function AssistantButton({ screenplayId, tab }: { screenplayId: number; tab: string }) {
  const collab = useCollab();
  const [open, setOpen] = useState(false);
  const key = ['sp-assistant', screenplayId, tab];
  const q = useQuery({
    queryKey: key,
    queryFn: () => api.getAssistant(screenplayId, tab),
    placeholderData: (prev) => prev,
    refetchInterval: (query) => (answering(query.state.data) ? 1500 : false),
  });
  // The comments panel uses the same side of the page: one at a time.
  const commentsOpen = !!collab?.panelOpen;
  useEffect(() => {
    if (commentsOpen) setOpen(false);
  }, [commentsOpen]);
  const show = () => {
    collab?.setPanelOpen(false);
    setOpen(true);
  };
  const ask = q.data?.ask ?? null;
  return (
    <>
      <button className={`btn btn-sm${open ? ' on' : ''}`} onClick={() => (open ? setOpen(false) : show())} title="Ask for filmmaking advice">
        <Clapperboard size={14} /> Assistant {ask && !open && <span className="sp-as-dot" aria-label="has a question for you" />}
      </button>
      {open && <Panel screenplayId={screenplayId} tab={tab} state={q.data} loadError={q.error} queryKey={key} onClose={() => setOpen(false)} />}
      {ask && !open && !commentsOpen && <Nudge screenplayId={screenplayId} tab={tab} ask={ask} queryKey={key} onAnswer={show} />}
    </>
  );
}

/** The question, in a small card at the corner, until it's answered or put off. */
function Nudge({ screenplayId, tab, ask, queryKey, onAnswer }: { screenplayId: number; tab: string; ask: string; queryKey: unknown[]; onAnswer: () => void }) {
  const qc = useQueryClient();
  const [hidden, setHidden] = useState(false);
  if (hidden) return null;
  return (
    <div className="sp-as-nudge" role="status">
      <p>{ask}</p>
      <div className="sp-thread-actions">
        <button
          className="btn btn-sm"
          onClick={() => {
            setHidden(true);
            api.assistantNotNow(screenplayId, tab).then((s) => qc.setQueryData(queryKey, s), () => undefined);
          }}
        >
          Not now
        </button>
        <button className="btn btn-sm btn-primary" onClick={onAnswer}>Answer</button>
      </div>
    </div>
  );
}

function Panel({ screenplayId, tab, state, loadError, queryKey, onClose }: { screenplayId: number; tab: string; state?: AssistantState; loadError: unknown; queryKey: unknown[]; onClose: () => void }) {
  const qc = useQueryClient();
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  /** Writing an idea they offered, rather than one it asked for. */
  const [idea, setIdea] = useState(false);
  const [thanks, setThanks] = useState(false);
  const [savedIdeas, setSavedIdeas] = useState<number[]>([]);
  const [shop, setShop] = useState(() => !shelfHidden());
  const list = useRef<HTMLDivElement | null>(null);
  const messages = state?.messages ?? [];
  const busy = answering(state);
  const last = messages[messages.length - 1];

  useEffect(() => {
    list.current?.scrollTo({ top: list.current.scrollHeight });
  }, [messages.length, last?.status, last?.progress, last?.body, state?.ask, idea]);

  const run = async (fn: () => Promise<AssistantState>): Promise<boolean> => {
    setSending(true);
    setError(null);
    try {
      qc.setQueryData(queryKey, await fn());
      return true;
    } catch (e) {
      setError(errorMessage(e));
      return false;
    } finally {
      setSending(false);
    }
  };
  const send = async (t: string) => {
    if (!t.trim() || busy || sending) return;
    setThanks(false);
    if (await run(() => api.askAssistant(screenplayId, tab, t))) setText('');
  };
  const sendIdea = async (body: string, question?: string) => {
    const ok = await run(() => api.sendScreenplayIdea(screenplayId, { body, question, tab }));
    if (ok) {
      setIdea(false);
      setThanks(true);
    }
    return ok;
  };

  const showShop = (on: boolean) => {
    setShelfHidden(!on);
    setShop(on);
  };

  return (
    <>
    {shop && state?.shelf && <ShopShelf shelf={state.shelf} onClose={() => showShop(false)} />}
    <aside className="sp-comments sp-as" aria-label="Assistant">
      <div className="sp-comments-head">
        <Clapperboard size={15} /> <strong>Assistant</strong>
        <span className="sp-grow" />
        {state?.shelf && (
          <button className={`icon-btn${shop ? ' on' : ''}`} title={shop ? 'Hide books and courses' : 'Books and courses to buy'} aria-pressed={shop} onClick={() => showShop(!shop)}>
            <ShoppingBag size={15} />
          </button>
        )}
        <button className="icon-btn" title="Suggest an improvement to the screenplay section" onClick={() => { setIdea(true); setThanks(false); }}>
          <Lightbulb size={15} />
        </button>
        {messages.length > 0 && !busy && (
          <button className="icon-btn" title="Clear this chat" onClick={() => window.confirm('Clear this chat?') && void run(() => api.clearAssistant(screenplayId, tab))}>
            <Trash2 size={14} />
          </button>
        )}
        <button className="icon-btn" onClick={onClose} aria-label="Close">
          <X size={16} />
        </button>
      </div>
      <div className="sp-comments-list" ref={list}>
        {!messages.length && (
          <div className="sp-as-intro">
            <p>Ask about any part of making a film. The assistant answers from what it knows, then looks for professionals who back it up, with links to check.</p>
            {EXAMPLES.map((x) => (
              <button key={x} className="sp-as-example" onClick={() => void send(x)} disabled={sending}>{x}</button>
            ))}
          </div>
        )}
        {messages.map((m, i) => (
          <Message
            key={m.id}
            m={m}
            ideaSaved={savedIdeas.includes(m.id)}
            onSaveIdea={async () => {
              const body = messages[i - 1]?.body;
              if (body && (await sendIdea(body))) setSavedIdeas((s) => [...s, m.id]);
            }}
          />
        ))}
        {thanks && <p className="sp-as-thanks">Thanks, that’s saved for the DeadChat team.</p>}
        {idea ? (
          <IdeaBox question="What would you like to see improved in the screenplay section?" busy={sending} onSend={(b) => sendIdea(b)} onCancel={() => setIdea(false)} />
        ) : (
          state?.ask && (
            <IdeaBox question={state.ask} busy={sending} onSend={(b) => sendIdea(b, state.ask ?? undefined)} onCancel={() => void run(() => api.assistantNotNow(screenplayId, tab))} />
          )
        )}
      </div>
      {(error || !!loadError) && <div className="sp-comments-error">{error ?? errorMessage(loadError)}</div>}
      <form
        className="sp-as-form"
        onSubmit={(e) => {
          e.preventDefault();
          void send(text);
        }}
      >
        <textarea
          rows={2}
          value={text}
          maxLength={2000}
          placeholder="Ask about filmmaking…"
          aria-label="Ask about filmmaking"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void send(text);
            }
          }}
        />
        <button className="btn btn-primary" disabled={!text.trim() || busy || sending} aria-label="Send">
          <Send size={14} />
        </button>
      </form>
    </aside>
    </>
  );
}

function IdeaBox({ question, busy, onSend, onCancel }: { question: string; busy: boolean; onSend: (body: string) => Promise<boolean>; onCancel: () => void }) {
  const [body, setBody] = useState('');
  return (
    <div className="sp-thread sp-as-idea">
      <span><Lightbulb size={13} /> {question}</span>
      <textarea rows={3} value={body} maxLength={4000} onChange={(e) => setBody(e.target.value)} aria-label={question} />
      <small className="field-hint">Your answer and name go to DeadChat’s admins.</small>
      <div className="sp-thread-actions">
        <button className="btn btn-sm" onClick={onCancel} disabled={busy}>Not now</button>
        <button className="btn btn-sm btn-primary" disabled={busy || !body.trim()} onClick={() => void onSend(body)}>Send</button>
      </div>
    </div>
  );
}

const day = (at: string) => new Date(`${at.replace(' ', 'T')}Z`).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
/** Links come from pages DeadChat opened; still, only ever link to the web. */
const webLink = (url: string) => (/^https?:\/\//i.test(url) ? url : undefined);

function Message({ m, ideaSaved, onSaveIdea }: { m: AssistantMessage; ideaSaved: boolean; onSaveIdea: () => void }) {
  if (m.role === 'user') return <div className="sp-as-user">{m.body}</div>;
  if (m.status === 'failed') return <div className="sp-comments-error">{m.body}</div>;
  const waiting = m.status !== 'done';
  const own = !!m.body && (m.kind === 'advice' || m.kind === 'math' || m.kind === 'other');
  const quoted = m.points.filter((p) => p.quote);
  const links = m.points.filter((p) => !p.quote);
  return (
    <div className="sp-as-reply">
      {own ? (
        <div className="sp-as-own">
          {m.kind === 'math' ? (
            <small title="Worked out by DeadChat with a formula, not by the model.">Calculated</small>
          ) : (
            <small title="Written by the cinema model from its own knowledge. Check anything important.">The assistant’s own answer</small>
          )}
          <ReactMarkdown allowedElements={['p', 'strong', 'em', 'ul', 'ol', 'li', 'br']} unwrapDisallowed>{m.body}</ReactMarkdown>
        </div>
      ) : (
        m.body && <p>{m.body}</p>
      )}
      {waiting && <div className="sp-as-wait"><Loader2 size={13} className="spin" /> {m.progress || 'Thinking…'}</div>}
      {m.kind === 'idea' && !ideaSaved && <button className="btn btn-sm" onClick={onSaveIdea}><Lightbulb size={13} /> Save as an idea</button>}
      {quoted.map((p, i) => (
        <div key={i} className="sp-as-point">
          <small>{p.source.web ? 'From the web' : 'From the industry'}</small>
          <p>{p.advice}</p>
          <blockquote>“{p.quote}”</blockquote>
          <SourceLink p={p} />
        </div>
      ))}
      {links.length > 0 && (
        <div className="sp-as-point">
          <small>No quote found that answers this. Professionals on the subject:</small>
          {links.map((p) => <SourceLink key={p.source.url} p={p} />)}
        </div>
      )}
      {!waiting && m.kind === 'advice' && !m.points.length && <small className="field-hint">No source found for this one, so check it before you rely on it.</small>}
    </div>
  );
}

function SourceLink({ p }: { p: AssistantPoint }) {
  return (
    <div className="sp-as-source">
      <a href={webLink(p.source.url)} target="_blank" rel="noopener noreferrer">
        {p.source.title} <ExternalLink size={11} />
      </a>
      <small>{[p.source.who, p.source.publisher, p.source.readAt && `read ${day(p.source.readAt)}`].filter(Boolean).join(' · ')}</small>
    </div>
  );
}
