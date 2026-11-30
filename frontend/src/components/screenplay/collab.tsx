// Working on a screenplay together: who else has it open and where (avatars,
// and an outline on the text box they're in), and comments on highlighted
// text in any text box.
//
// A text box takes part by carrying `data-comment-key` (a stable name such as
// "el:<elementId>" or "char:<id>:backstory") and `data-comment-label` (where
// it is, for people). Highlighting text in one shows a Comment button.

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, CornerDownRight, MessageSquare, MessageSquarePlus, RotateCcw, Trash2, X } from 'lucide-react';
import * as api from '../../api/screenplays';
import type { ScreenplayComment } from '../../api/screenplays';
import wsManager from '../../api/ws';
import { useAuth } from '../../hooks/useAuth';
import { errorMessage } from '../ui';
import { Highlighter, locate } from './highlights';

export interface Person {
  clientId: string;
  userId: number;
  username: string;
  tab: string;
  field: string | null;
}

/** A new comment waiting to be written: what was highlighted and where. */
export interface Draft {
  tab: string;
  field: string;
  label: string;
  quote: string;
  start: number;
  end: number;
}

interface CollabValue {
  /** Everyone else with this screenplay open. */
  people: Person[];
  comments: ScreenplayComment[];
  canComment: boolean;
  panelOpen: boolean;
  setPanelOpen: (open: boolean) => void;
  /** Open the comments panel with a new comment on this highlight. */
  startComment: (d: Omit<Draft, 'tab'>) => void;
}

const CollabContext = createContext<CollabValue | null>(null);
export const useCollab = () => useContext(CollabContext);

const COLORS = ['#f97316', '#22c55e', '#3b82f6', '#e879f9', '#eab308', '#14b8a6', '#f43f5e', '#a78bfa'];
export const colorFor = (userId: number) => COLORS[Math.abs(userId) % COLORS.length];

const TAB_LABEL: Record<string, string> = {
  script: 'Script', characters: 'Characters', props: 'Props', plan: 'Set plan', references: 'References', sound: 'Sound', pitch: 'Pitch', agents: 'Film agents',
};

const esc = (s: string) => (typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(s) : s.replace(/["\\]/g, '\\$&'));

type TextBox = HTMLInputElement | HTMLTextAreaElement;
const textBox = (el: Element | null): TextBox | null =>
  el && (el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement) && el.dataset.commentKey ? el : null;

/** Highlighted text in a commentable box, as a draft. */
function draftFrom(t: TextBox): Omit<Draft, 'tab'> | null {
  const start = t.selectionStart ?? 0;
  const end = t.selectionEnd ?? 0;
  const quote = t.value.slice(start, end);
  if (end <= start || !quote.trim()) return null;
  return { field: t.dataset.commentKey!, label: t.dataset.commentLabel ?? '', quote, start, end };
}

export function CollabProvider({
  screenplayId,
  tab,
  canComment,
  onOpenTab,
  children,
}: {
  screenplayId: number;
  tab: string;
  canComment: boolean;
  onOpenTab: (tab: string) => void;
  children: ReactNode;
}) {
  const qc = useQueryClient();
  const clientId = useMemo(() => Math.random().toString(36).slice(2, 12), []);
  const [people, setPeople] = useState<Person[]>([]);
  const [panelOpen, setPanelOpen] = useState(false);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [float, setFloat] = useState<{ x: number; y: number; draft: Omit<Draft, 'tab'> } | null>(null);
  const [active, setActive] = useState<number | null>(null);
  const hl = useRef<Highlighter | null>(null);
  const tabRef = useRef(tab);
  tabRef.current = tab;
  const comments = useQuery({ queryKey: ['sp-comments', screenplayId], queryFn: () => api.listComments(screenplayId), refetchInterval: 30_000 });

  // Join the screenplay's room (again after a reconnect), say where we are, leave on the way out.
  useEffect(() => {
    const join = () => wsManager.send({ type: 'sp:join', id: screenplayId, clientId, tab: tabRef.current });
    join();
    const offStatus = wsManager.onStatus((s) => s === 'open' && join());
    const offMsg = wsManager.onMessage((m) => {
      if (m.id !== screenplayId) return;
      if (m.type === 'sp:presence') setPeople((m.people as Person[]).filter((p) => p.clientId !== clientId));
      if (m.type === 'sp:comments') void qc.invalidateQueries({ queryKey: ['sp-comments', screenplayId] });
    });
    return () => {
      offStatus();
      offMsg();
      wsManager.send({ type: 'sp:leave', id: screenplayId, clientId });
    };
  }, [screenplayId, clientId, qc]);

  useEffect(() => {
    wsManager.send({ type: 'sp:where', id: screenplayId, clientId, tab, field: null });
  }, [screenplayId, clientId, tab]);

  // Which text box you're in, and the Comment button for highlighted text.
  useEffect(() => {
    let leaveTimer: number | null = null;
    let field: string | null = null;
    const where = (f: string | null) => {
      if (f === field) return;
      field = f;
      wsManager.send({ type: 'sp:where', id: screenplayId, clientId, tab: tabRef.current, field: f });
    };
    const onFocusIn = (e: FocusEvent) => {
      const t = textBox(e.target as Element);
      if (leaveTimer) window.clearTimeout(leaveTimer);
      if (t) where(t.dataset.commentKey!);
    };
    const onFocusOut = () => {
      if (leaveTimer) window.clearTimeout(leaveTimer);
      leaveTimer = window.setTimeout(() => {
        where(null);
        setFloat(null);
      }, 250);
    };
    const check = (e: MouseEvent | KeyboardEvent) => {
      const t = textBox(document.activeElement);
      // The script has its own Comment button beside "Shot from highlight".
      const d = canComment && t && !t.dataset.commentOwn ? draftFrom(t) : null;
      if (!d || !t) return setFloat(null);
      const r = t.getBoundingClientRect();
      const x = e instanceof MouseEvent ? e.clientX : r.right - 40;
      const y = e instanceof MouseEvent ? e.clientY : r.top;
      setFloat({ x: Math.min(Math.max(x, r.left), r.right), y: Math.max(y, r.top), draft: d });
    };
    const hide = () => setFloat(null);
    document.addEventListener('focusin', onFocusIn);
    document.addEventListener('focusout', onFocusOut);
    document.addEventListener('mouseup', check);
    document.addEventListener('keyup', check);
    window.addEventListener('scroll', hide, true);
    return () => {
      if (leaveTimer) window.clearTimeout(leaveTimer);
      document.removeEventListener('focusin', onFocusIn);
      document.removeEventListener('focusout', onFocusOut);
      document.removeEventListener('mouseup', check);
      document.removeEventListener('keyup', check);
      window.removeEventListener('scroll', hide, true);
    };
  }, [screenplayId, clientId, canComment]);

  // Highlight what each open comment (and the one being written) covers.
  const threads = useMemo(() => (comments.data ?? []).filter((c) => !c.parentId && !c.resolvedAt), [comments.data]);
  useEffect(() => {
    const h = new Highlighter();
    hl.current = h;
    const onClick = (e: MouseEvent) => {
      const t = textBox(e.target as Element);
      if (!t || t.selectionStart !== t.selectionEnd) return;
      const ids = h.threadsAt(t, t.selectionStart ?? 0).filter((id) => id > 0);
      if (!ids.length) return;
      setActive(ids[0]);
      setPanelOpen(true);
    };
    document.addEventListener('input', h.schedule, true);
    document.addEventListener('scroll', h.schedule, true);
    document.addEventListener('click', onClick);
    window.addEventListener('resize', h.schedule);
    // Layout also moves when other things re-render (cards open, text wraps).
    const tick = window.setInterval(h.schedule, 400);
    return () => {
      document.removeEventListener('input', h.schedule, true);
      document.removeEventListener('scroll', h.schedule, true);
      document.removeEventListener('click', onClick);
      window.removeEventListener('resize', h.schedule);
      window.clearInterval(tick);
      h.destroy();
      hl.current = null;
    };
  }, []);
  useEffect(() => {
    const anchors = threads.map((c) => ({ id: c.id, field: c.field, quote: c.quote, start: c.start }));
    if (draft) anchors.push({ id: -1, field: draft.field, quote: draft.quote, start: draft.start });
    hl.current?.setAnchors(anchors, active);
  }, [threads, draft, active, tab]);

  const startComment = useCallback(
    (d: Omit<Draft, 'tab'>) => {
      if (!canComment) return;
      setDraft({ ...d, tab: tabRef.current });
      setFloat(null);
      setPanelOpen(true);
    },
    [canComment],
  );

  // Marks: text boxes with open comments, and where everyone else is.
  const list = useMemo(() => comments.data ?? [], [comments.data]);
  const css = useMemo(() => {
    const rules: string[] = [];
    for (const p of people) {
      if (!p.field || p.tab !== tab) continue;
      const c = colorFor(p.userId);
      rules.push(`[data-comment-key="${esc(p.field)}"]{outline:2px solid ${c}!important;outline-offset:1px}`);
      if (p.field.startsWith('el:')) {
        rules.push(`.sp-row[data-id="${esc(p.field.slice(3))}"]::after{content:"${p.username.replace(/["\\]/g, '')}";background:${c}}`);
      }
    }
    return rules.join('\n');
  }, [list, people, tab]);

  const value = useMemo<CollabValue>(
    () => ({ people, comments: list, canComment, panelOpen, setPanelOpen, startComment }),
    [people, list, canComment, panelOpen, startComment],
  );

  return (
    <CollabContext.Provider value={value}>
      <style>{css}</style>
      {children}
      {float && (
        <div className="sp-float-comment-at" style={{ left: float.x, top: float.y }}>
          <button className="sp-shot-from-sel" onMouseDown={(e) => e.preventDefault()} onClick={() => startComment(float.draft)} title="Comment on the highlighted text">
            <MessageSquarePlus size={13} /> Comment
          </button>
        </div>
      )}
      {panelOpen && (
        <CommentsPanel
          screenplayId={screenplayId}
          tab={tab}
          comments={list}
          canComment={canComment}
          draft={draft}
          clearDraft={() => setDraft(null)}
          active={active}
          setActive={setActive}
          onOpenTab={onOpenTab}
          onClose={() => {
            setPanelOpen(false);
            setDraft(null);
            setActive(null);
          }}
        />
      )}
    </CollabContext.Provider>
  );
}

/** Avatars of everyone else in the screenplay, with where they are. */
export function PresenceAvatars() {
  const c = useCollab();
  if (!c || !c.people.length) return null;
  // One avatar per person, even with several tabs open.
  const byUser = new Map<number, Person[]>();
  for (const p of c.people) byUser.set(p.userId, [...(byUser.get(p.userId) ?? []), p]);
  return (
    <div className="sp-presence" aria-label="Also here">
      {[...byUser.values()].map((ps) => (
        <span
          key={ps[0].userId}
          className="avatar sp-presence-avatar"
          style={{ background: colorFor(ps[0].userId) }}
          title={`${ps[0].username} — ${[...new Set(ps.map((p) => TAB_LABEL[p.tab] ?? p.tab))].join(', ')}`}
        >
          {ps[0].username[0]?.toUpperCase()}
        </span>
      ))}
    </div>
  );
}

/** Header button that opens the comments panel. */
export function CommentsButton() {
  const c = useCollab();
  if (!c) return null;
  const open = c.comments.filter((x) => !x.parentId && !x.resolvedAt).length;
  return (
    <button className={`btn btn-sm${c.panelOpen ? ' on' : ''}`} onClick={() => c.setPanelOpen(!c.panelOpen)} title="Comments">
      <MessageSquare size={14} /> {open ? open : ''}
    </button>
  );
}

/** Find a text box by its key and select the quote in it (nearest to where it was). */
function reveal(field: string, quote: string, start: number | null): boolean {
  const t = document.querySelector<TextBox>(`[data-comment-key="${esc(field)}"]`);
  if (!t) return false;
  t.scrollIntoView({ behavior: 'smooth', block: 'center' });
  t.focus({ preventScroll: true });
  const at = locate(t.value, quote, start);
  if (at >= 0) t.setSelectionRange(at, at + quote.length);
  return true;
}

function ago(at: string): string {
  const s = (Date.now() - new Date(`${at.replace(' ', 'T')}Z`).getTime()) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return new Date(`${at.replace(' ', 'T')}Z`).toLocaleDateString();
}

function CommentsPanel({
  screenplayId,
  tab,
  comments,
  canComment,
  draft,
  clearDraft,
  active,
  setActive,
  onOpenTab,
  onClose,
}: {
  screenplayId: number;
  tab: string;
  comments: ScreenplayComment[];
  canComment: boolean;
  draft: Draft | null;
  clearDraft: () => void;
  active: number | null;
  setActive: (id: number | null) => void;
  onOpenTab: (tab: string) => void;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  // Show the thread whose highlight was clicked.
  useEffect(() => {
    if (active == null) return;
    const hit = comments.find((c) => c.id === active);
    if (hit && hit.tab !== tab) setScope('all');
    window.setTimeout(() => document.querySelector(`[data-thread-id="${active}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }), 50);
  }, [active]); // eslint-disable-line react-hooks/exhaustive-deps
  const { user } = useAuth();
  const me = Number(user?.id);
  const [scope, setScope] = useState<'tab' | 'all'>('tab');
  const [showResolved, setShowResolved] = useState(false);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [missing, setMissing] = useState<number | null>(null);
  const owner = (qc.getQueryData<api.Detail>(['screenplay', screenplayId])?.access ?? 'owner') === 'owner';

  const run = async (fn: () => Promise<ScreenplayComment[]>) => {
    setBusy(true);
    setError(null);
    try {
      qc.setQueryData(['sp-comments', screenplayId], await fn());
      return true;
    } catch (e) {
      setError(errorMessage(e));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const threads = comments.filter((c) => !c.parentId && (scope === 'all' || c.tab === tab) && (showResolved || !c.resolvedAt));
  const replies = (id: number) => comments.filter((c) => c.parentId === id);
  const resolvedCount = comments.filter((c) => !c.parentId && c.resolvedAt && (scope === 'all' || c.tab === tab)).length;

  const open = (c: ScreenplayComment) => {
    setMissing(null);
    if (c.tab !== tab) onOpenTab(c.tab);
    let tries = 0;
    const look = () => {
      if (reveal(c.field, c.quote, c.start)) return;
      if (++tries < 30) window.setTimeout(look, 100);
      else setMissing(c.id);
    };
    window.setTimeout(look, c.tab !== tab ? 150 : 0);
  };

  return (
    <aside className="sp-comments" aria-label="Comments">
      <div className="sp-comments-head">
        <strong>Comments</strong>
        <span className="sp-grow" />
        <div className="sp-seg">
          <button className={scope === 'tab' ? 'on' : ''} onClick={() => setScope('tab')}>{TAB_LABEL[tab] ?? 'This tab'}</button>
          <button className={scope === 'all' ? 'on' : ''} onClick={() => setScope('all')}>All</button>
        </div>
        <button className="icon-btn" onClick={onClose} title="Close">
          <X size={16} />
        </button>
      </div>

      {draft && (
        <div className="sp-thread sp-thread-new">
          <div className="sp-thread-where">{draft.label || TAB_LABEL[draft.tab]}</div>
          <blockquote>{draft.quote}</blockquote>
          <textarea autoFocus rows={3} value={text} placeholder="Add a comment…" onChange={(e) => setText(e.target.value)} disabled={busy}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) (e.currentTarget.nextElementSibling?.querySelector('.btn-primary') as HTMLButtonElement | null)?.click();
            }}
          />
          <div className="sp-thread-actions">
            <button className="btn btn-sm" onClick={() => { clearDraft(); setText(''); }} disabled={busy}>Cancel</button>
            <button
              className="btn btn-sm btn-primary"
              disabled={busy || !text.trim()}
              onClick={async () => {
                if (await run(() => api.addComment(screenplayId, { ...draft, body: text }))) {
                  clearDraft();
                  setText('');
                }
              }}
            >
              Comment
            </button>
          </div>
        </div>
      )}
      {error && <div className="sp-comments-error">{error}</div>}

      <div className="sp-comments-list">
        {!threads.length && !draft && (
          <p className="field-hint">
            {canComment ? 'Highlight text in any box to comment on it.' : 'No comments yet.'}
          </p>
        )}
        {threads.map((c) => (
          <Thread
            key={c.id}
            c={c}
            replies={replies(c.id)}
            me={me}
            owner={owner}
            canComment={canComment}
            busy={busy}
            missing={missing === c.id}
            showTab={scope === 'all'}
            active={active === c.id}
            onOpen={() => {
              setActive(c.id);
              open(c);
            }}
            run={run}
            screenplayId={screenplayId}
          />
        ))}
        {resolvedCount > 0 && (
          <button className="btn btn-sm sp-comments-resolved" onClick={() => setShowResolved(!showResolved)}>
            {showResolved ? 'Hide' : 'Show'} {resolvedCount} resolved
          </button>
        )}
      </div>
    </aside>
  );
}

function Thread({
  c,
  replies,
  me,
  owner,
  canComment,
  busy,
  missing,
  showTab,
  active,
  onOpen,
  run,
  screenplayId,
}: {
  c: ScreenplayComment;
  replies: ScreenplayComment[];
  me: number;
  owner: boolean;
  canComment: boolean;
  busy: boolean;
  missing: boolean;
  showTab: boolean;
  active: boolean;
  onOpen: () => void;
  run: (fn: () => Promise<ScreenplayComment[]>) => Promise<boolean>;
  screenplayId: number;
}) {
  const [reply, setReply] = useState('');
  const [editing, setEditing] = useState<number | null>(null);
  const [editText, setEditText] = useState('');

  const one = (x: ScreenplayComment, top: boolean) => (
    <div className="sp-comment" key={x.id}>
      <div className="sp-comment-meta">
        <span className="avatar sp-comment-avatar" style={{ background: x.userId ? colorFor(x.userId) : undefined }}>{x.username[0]?.toUpperCase()}</span>
        <strong>{x.username}</strong>
        <span className="field-hint">{ago(x.createdAt)}{x.editedAt ? ' · edited' : ''}</span>
        <span className="sp-grow" />
        {canComment && x.userId === me && editing !== x.id && (
          <button className="link-btn" onClick={() => { setEditing(x.id); setEditText(x.body); }}>Edit</button>
        )}
        {canComment && (x.userId === me || owner) && (
          <button className="icon-btn" title={top ? 'Delete this thread' : 'Delete'} disabled={busy}
            onClick={() => (!top || window.confirm('Delete this comment and its replies?')) && void run(() => api.deleteComment(screenplayId, x.id))}>
            <Trash2 size={12} />
          </button>
        )}
      </div>
      {editing === x.id ? (
        <>
          <textarea rows={2} value={editText} onChange={(e) => setEditText(e.target.value)} autoFocus />
          <div className="sp-thread-actions">
            <button className="btn btn-sm" onClick={() => setEditing(null)}>Cancel</button>
            <button className="btn btn-sm btn-primary" disabled={busy || !editText.trim()}
              onClick={async () => (await run(() => api.updateComment(screenplayId, x.id, { body: editText }))) && setEditing(null)}>Save</button>
          </div>
        </>
      ) : (
        <p className="sp-comment-body">{x.body}</p>
      )}
    </div>
  );

  return (
    <div className={`sp-thread${c.resolvedAt ? ' resolved' : ''}${active ? ' active' : ''}`} data-thread-id={c.id}>
      <button className="sp-thread-where" onClick={onOpen} title="Show it">
        {showTab && <span className="sp-thread-tab">{TAB_LABEL[c.tab] ?? c.tab}</span>}
        {c.label || 'Text'}
      </button>
      {c.quote && (
        <blockquote onClick={onOpen} title="Show it">
          {c.quote}
        </blockquote>
      )}
      {missing && <div className="field-hint">That text box isn’t on screen; it may have been removed, or open the card it’s on.</div>}
      {one(c, true)}
      {replies.map((r) => (
        <div className="sp-reply" key={r.id}>
          <CornerDownRight size={12} className="sp-reply-mark" />
          {one(r, false)}
        </div>
      ))}
      {c.resolvedAt && <div className="field-hint sp-resolved-by"><Check size={11} /> Resolved by {c.resolvedBy ?? 'someone'}</div>}
      {canComment && (
        <div className="sp-thread-reply">
          {!c.resolvedAt && (
            <input value={reply} placeholder="Reply…" disabled={busy} onChange={(e) => setReply(e.target.value)}
              onKeyDown={async (e) => {
                if (e.key === 'Enter' && reply.trim() && (await run(() => api.addComment(screenplayId, { parentId: c.id, body: reply })))) setReply('');
              }}
            />
          )}
          <button
            className="btn btn-sm"
            disabled={busy}
            title={c.resolvedAt ? 'Reopen' : 'Resolve'}
            onClick={() => void run(() => api.updateComment(screenplayId, c.id, { resolved: !c.resolvedAt }))}
          >
            {c.resolvedAt ? <><RotateCcw size={12} /> Reopen</> : <><Check size={12} /> Resolve</>}
          </button>
        </div>
      )}
    </div>
  );
}
