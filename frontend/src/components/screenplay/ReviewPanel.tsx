// Script review: a side pane with an LLM's notes on errors and
// inconsistencies in the script (continuity, timeline, characters, props,
// logic, typos). Each note is pinned to the exact words it's about: click it
// to go to that line with the words highlighted, or click highlighted words
// in the script to find their note. Accept clears a note and tells the
// reviewer the writer isn't worried about it, so it isn't raised again.

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, ChevronDown, ChevronRight, Loader2, RotateCcw, ScanSearch, X } from 'lucide-react';
import * as api from '../../api/screenplays';
import type { ReviewNote, ReviewState, ScreenplayDoc } from '../../api/screenplays';
import wsManager from '../../api/ws';
import { errorMessage } from '../ui';
import { reveal, useCollab } from './collab';
import { LABEL } from './format';
import { Highlighter, locate } from './highlights';

interface ReviewValue {
  open: boolean;
  setOpen: (open: boolean) => void;
  openCount: number;
}

const ReviewContext = createContext<ReviewValue | null>(null);

const KIND_LABEL: Record<ReviewNote['kind'], string> = {
  continuity: 'Continuity',
  timeline: 'Timeline',
  character: 'Character',
  prop: 'Prop',
  logic: 'Logic',
  typo: 'Typo',
  format: 'Format',
  other: 'Note',
};

const SEVERITY_RANK = { high: 0, medium: 1, low: 2 } as const;

type TextBox = HTMLInputElement | HTMLTextAreaElement;
const scriptBox = (el: Element | null): TextBox | null =>
  el instanceof HTMLTextAreaElement && el.dataset.commentKey?.startsWith('el:') ? el : null;

/** Where each script element is, for people: "Scene 3 · Action", and its scene heading. */
function placesOf(doc: ScreenplayDoc) {
  const out = new Map<string, { index: number; label: string; scene: number; heading: string }>();
  let scene = 0;
  let heading = '';
  doc.elements.forEach((el, index) => {
    if (el.type === 'scene') {
      scene++;
      heading = el.text.trim();
    }
    out.set(el.id, { index, scene, heading, label: `${scene ? `Scene ${scene} · ` : ''}${LABEL[el.type] ?? el.type}` });
  });
  return out;
}

export function ReviewProvider({
  screenplayId,
  doc,
  tab,
  canEdit,
  onOpenTab,
  children,
}: {
  screenplayId: number;
  doc: ScreenplayDoc;
  tab: string;
  canEdit: boolean;
  onOpenTab: (tab: string) => void;
  children: ReactNode;
}) {
  const qc = useQueryClient();
  const collab = useCollab();
  const [open, setOpenState] = useState(false);
  const [active, setActive] = useState<number | null>(null);
  const hl = useRef<Highlighter | null>(null);
  const key = useMemo(() => ['sp-review', screenplayId], [screenplayId]);
  const q = useQuery({
    queryKey: key,
    queryFn: () => api.getReview(screenplayId),
    // Quick while a review runs; the server also says when it changes.
    refetchInterval: (query) => {
      const s = query.state.data?.review?.status;
      return s === 'queued' || s === 'running' ? 3000 : 60_000;
    },
  });

  useEffect(
    () =>
      wsManager.onMessage((m) => {
        if (m.id === screenplayId && m.type === 'sp:review') void qc.invalidateQueries({ queryKey: key });
      }),
    [screenplayId, qc, key],
  );

  // One side pane at a time: opening comments closes the review, and the other way round.
  const setOpen = useCallback(
    (v: boolean) => {
      setOpenState(v);
      if (v) collab?.setPanelOpen(false);
      else setActive(null);
    },
    [collab],
  );
  useEffect(() => {
    if (collab?.panelOpen) setOpenState(false);
  }, [collab?.panelOpen]);

  const notes = useMemo(() => q.data?.notes ?? [], [q.data]);
  const openNotes = useMemo(() => notes.filter((n) => n.status === 'open'), [notes]);

  // Highlight what each open note is about, while the pane is open.
  useEffect(() => {
    const h = new Highlighter({ layerClass: 'review', markLost: false });
    hl.current = h;
    // Clicking highlighted words in the script brings up their note.
    const onClick = (e: MouseEvent) => {
      const t = scriptBox(e.target as Element);
      if (!t || t.selectionStart !== t.selectionEnd) return;
      const ids = h.threadsAt(t, t.selectionStart ?? 0);
      if (ids.length) setActive(ids[0]);
    };
    document.addEventListener('input', h.schedule, true);
    document.addEventListener('scroll', h.schedule, true);
    document.addEventListener('click', onClick);
    window.addEventListener('resize', h.schedule);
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
    const anchors = open && tab === 'script' ? openNotes.map((n) => ({ id: n.id, field: `el:${n.elementId}`, quote: n.quote, start: n.start })) : [];
    hl.current?.setAnchors(anchors, active);
  }, [open, openNotes, active, tab]);

  const value = useMemo<ReviewValue>(() => ({ open, setOpen, openCount: openNotes.length }), [open, setOpen, openNotes.length]);

  return (
    <ReviewContext.Provider value={value}>
      {children}
      {open && (
        <ReviewPanel
          screenplayId={screenplayId}
          doc={doc}
          tab={tab}
          canEdit={canEdit}
          state={q.data ?? null}
          loading={q.isLoading}
          active={active}
          setActive={setActive}
          onState={(s) => qc.setQueryData(key, s)}
          onOpenTab={onOpenTab}
          onClose={() => setOpen(false)}
        />
      )}
    </ReviewContext.Provider>
  );
}

/** Header button that opens the review pane, with the number of open notes. */
export function ReviewButton() {
  const r = useContext(ReviewContext);
  if (!r) return null;
  return (
    <button className={`btn btn-sm${r.open ? ' on' : ''}`} onClick={() => r.setOpen(!r.open)} title="Script review: errors and inconsistencies">
      <ScanSearch size={14} /> Review{r.openCount ? ` · ${r.openCount}` : ''}
    </button>
  );
}

function ago(at: string): string {
  const t = new Date(/Z|[+-]\d\d:?\d\d$/.test(at) ? at : `${at.replace(' ', 'T')}Z`).getTime();
  const s = (Date.now() - t) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return new Date(t).toLocaleDateString();
}

function ReviewPanel({
  screenplayId,
  doc,
  tab,
  canEdit,
  state,
  loading,
  active,
  setActive,
  onState,
  onOpenTab,
  onClose,
}: {
  screenplayId: number;
  doc: ScreenplayDoc;
  tab: string;
  canEdit: boolean;
  state: ReviewState | null;
  loading: boolean;
  active: number | null;
  setActive: (id: number | null) => void;
  onState: (s: ReviewState) => void;
  onOpenTab: (tab: string) => void;
  onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showAccepted, setShowAccepted] = useState(false);
  const [missing, setMissing] = useState<number | null>(null);
  const places = useMemo(() => placesOf(doc), [doc]);
  const byId = useMemo(() => new Map(doc.elements.map((e) => [e.id, e])), [doc]);
  const review = state?.review ?? null;
  const running = review?.status === 'queued' || review?.status === 'running';

  const order = (n: ReviewNote) => places.get(n.elementId)?.index ?? Number.MAX_SAFE_INTEGER;
  const sorted = (list: ReviewNote[]) => [...list].sort((a, b) => order(a) - order(b) || SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] || a.id - b.id);
  const openNotes = sorted((state?.notes ?? []).filter((n) => n.status === 'open'));
  const accepted = sorted((state?.notes ?? []).filter((n) => n.status === 'accepted'));

  // Show the note whose highlight was clicked in the script.
  useEffect(() => {
    if (active == null) return;
    window.setTimeout(() => document.querySelector(`[data-review-id="${active}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }), 50);
  }, [active]);

  const run = async (fn: () => Promise<ReviewState>) => {
    setBusy(true);
    setError(null);
    try {
      onState(await fn());
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  /** Go to the script line and highlight the words (the whole line for `whole`). */
  const go = (noteId: number | null, elementId: string, quote: string, start: number | null) => {
    setMissing(null);
    if (noteId != null) setActive(noteId);
    const away = tab !== 'script';
    if (away) onOpenTab('script');
    let tries = 0;
    const look = () => {
      if (reveal(`el:${elementId}`, quote, start)) return;
      if (++tries < 30) window.setTimeout(look, 100);
      else if (noteId != null) setMissing(noteId);
    };
    window.setTimeout(look, away ? 150 : 0);
  };

  const groups = useMemo(() => {
    const out: Array<{ key: string; title: string; notes: ReviewNote[] }> = [];
    for (const n of openNotes) {
      const p = places.get(n.elementId);
      const k = p ? String(p.scene) : 'gone';
      const title = !p ? 'Lines since removed' : p.scene ? `Scene ${p.scene}${p.heading ? ` · ${p.heading}` : ''}` : 'Before the first scene';
      const g = out[out.length - 1];
      if (g?.key === k) g.notes.push(n);
      else out.push({ key: k, title, notes: [n] });
    }
    return out;
  }, [openNotes, places]);

  const card = (n: ReviewNote) => {
    const el = byId.get(n.elementId);
    const p = places.get(n.elementId);
    const changed = !el || locate(el.text, n.quote, n.start) < 0;
    return (
      <div
        key={n.id}
        className={`sp-thread sp-review-note sev-${n.severity}${active === n.id ? ' active' : ''}${n.status === 'accepted' ? ' resolved' : ''}`}
        data-review-id={n.id}
      >
        <div className="sp-review-meta">
          <span className={`sp-review-kind k-${n.kind}`}>{KIND_LABEL[n.kind]}</span>
          <span className="sp-review-sev" title={`${n.severity[0].toUpperCase()}${n.severity.slice(1)} priority`}>{n.severity}</span>
          <span className="sp-grow" />
          {el && (
            <button className="sp-thread-where" onClick={() => go(n.id, n.elementId, n.quote, n.start)} title="Show it in the script">
              {p?.label}
            </button>
          )}
        </div>
        {n.quote && (
          <blockquote onClick={() => el && go(n.id, n.elementId, n.quote, n.start)} title={el ? 'Show it in the script' : undefined}>
            {n.quote}
          </blockquote>
        )}
        {changed && <div className="field-hint">{el ? 'This text has changed since the review. If you fixed it, accept the note.' : 'This line has been removed.'}</div>}
        {missing === n.id && <div className="field-hint">That line isn’t on screen.</div>}
        <p className="sp-comment-body sp-review-problem">{n.problem}</p>
        {n.suggestion && <p className="sp-review-fix">Try: {n.suggestion}</p>}
        {n.related.some((r) => byId.has(r)) && (
          <div className="sp-review-related">
            See also:{' '}
            {n.related
              .filter((r) => byId.has(r))
              .map((r) => (
                <button key={r} className="link-btn" onClick={() => go(null, r, byId.get(r)!.text, 0)}>
                  {places.get(r)?.label}
                </button>
              ))}
          </div>
        )}
        {n.status === 'accepted' ? (
          <div className="sp-thread-reply">
            <span className="field-hint sp-resolved-by">
              <Check size={11} /> Accepted{n.acceptedBy ? ` by ${n.acceptedBy}` : ''}
              {n.acceptedAt ? ` · ${ago(n.acceptedAt)}` : ''}
            </span>
            <span className="sp-grow" />
            {canEdit && (
              <button className="btn btn-sm" disabled={busy} onClick={() => void run(() => api.acceptReviewNote(screenplayId, n.id, false))} title="Put this note back">
                <RotateCcw size={12} /> Undo
              </button>
            )}
          </div>
        ) : (
          canEdit && (
            <div className="sp-thread-actions">
              <button
                className="btn btn-sm"
                disabled={busy}
                onClick={() => {
                  if (active === n.id) setActive(null);
                  void run(() => api.acceptReviewNote(screenplayId, n.id, true));
                }}
                title="Clear this note. The reviewer will know you’re not worried about it and won’t raise it again."
              >
                <Check size={12} /> Accept
              </button>
            </div>
          )
        )}
      </div>
    );
  };

  return (
    <aside className="sp-comments sp-review" aria-label="Script review">
      <div className="sp-comments-head">
        <ScanSearch size={15} />
        <strong>Script review</strong>
        <span className="sp-grow" />
        <button className="icon-btn" onClick={onClose} title="Close">
          <X size={16} />
        </button>
      </div>

      <div className="sp-review-bar">
        {canEdit && (
          <button className="btn btn-sm btn-primary" disabled={busy || running} onClick={() => void run(() => api.startReview(screenplayId))}>
            {running ? <Loader2 size={13} className="spin" /> : <ScanSearch size={13} />} {review ? 'Review again' : 'Review script'}
          </button>
        )}
        <span className="field-hint sp-review-status">
          {running
            ? review?.progress || 'Reviewing…'
            : review?.status === 'done' && review.finishedAt
              ? `Reviewed ${ago(review.finishedAt)}`
              : review?.status === 'failed'
                ? 'The last review failed'
                : null}
        </span>
      </div>
      {review?.status === 'failed' && review.error && <div className="sp-comments-error">{review.error}</div>}
      {error && <div className="sp-comments-error">{error}</div>}

      <div className="sp-comments-list">
        {loading && <Loader2 size={16} className="spin" />}
        {!loading && !review && !openNotes.length && (
          <p className="field-hint">
            The reviewer reads the whole script for continuity slips, timeline and character mix-ups, props that change, plot holes and typos. Click a note to go to
            the line. Accept a note to clear it; the reviewer won’t raise it again.
          </p>
        )}
        {!loading && review?.status === 'done' && !openNotes.length && <p className="field-hint">No open notes.</p>}
        {groups.map((g) => (
          <div key={g.key} className="sp-review-group">
            <div className="sp-review-scene">{g.title}</div>
            {g.notes.map(card)}
          </div>
        ))}
        {accepted.length > 0 && (
          <>
            <button className="btn btn-sm sp-comments-resolved" onClick={() => setShowAccepted(!showAccepted)}>
              {showAccepted ? <ChevronDown size={12} /> : <ChevronRight size={12} />} {accepted.length} accepted
            </button>
            {showAccepted && accepted.map(card)}
          </>
        )}
      </div>
    </aside>
  );
}
