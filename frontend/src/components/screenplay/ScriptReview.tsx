// Script review, inline: an LLM's notes on errors and inconsistencies in the
// script (continuity, timeline, characters, props, logic, typos) are marked on
// the exact words they're about. Hover the marked words (or click them) and a
// box shows the note. From there the writer either:
//   - Accepts it: the mark clears and the reviewer is told the writer isn't
//     worried about it, so it's never raised again; or
//   - Approves the reviewer's change: a window shows the line side by side,
//     as it is and as it will be, and a second approval applies it.

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Check, ChevronDown, Eye, EyeOff, Loader2, RotateCcw, ScanSearch, Wand2 } from 'lucide-react';
import * as api from '../../api/screenplays';
import type { ReviewNote, ReviewState, ScreenplayDoc } from '../../api/screenplays';
import wsManager from '../../api/ws';
import { Modal, errorMessage } from '../ui';
import { reveal } from './collab';
import { LABEL, sceneNumbers } from './format';
import { Highlighter, locate } from './highlights';
import { applyReplacement, diffWords } from './textDiff';

type Update = (fn: (d: ScreenplayDoc) => ScreenplayDoc, group?: string) => void;

interface ReviewValue {
  state: ReviewState | null;
  canEdit: boolean;
  visible: boolean;
  setVisible: (v: boolean) => void;
  run: (fn: () => Promise<ReviewState>) => Promise<boolean>;
  goTo: (n: ReviewNote) => void;
  screenplayId: number;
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

type TextBox = HTMLInputElement | HTMLTextAreaElement;
const scriptBox = (el: Element | null): TextBox | null =>
  el instanceof HTMLTextAreaElement && el.dataset.commentKey?.startsWith('el:') ? el : null;

/** "Scene 3 · Action", for people. */
function placeOf(doc: ScreenplayDoc, elementId: string): string {
  const nos = sceneNumbers(doc.elements);
  let scene: string | undefined;
  for (const el of doc.elements) {
    scene = nos.get(el.id) ?? scene;
    if (el.id === elementId) return `${scene ? `Scene ${scene} · ` : ''}${LABEL[el.type] ?? el.type}`;
  }
  return 'A line since removed';
}

/** Where a note's edit goes: its own words, or another line's. */
function fixOf(n: ReviewNote) {
  return n.fixElementId ? { elementId: n.fixElementId, quote: n.fixQuote ?? '', start: n.fixStart } : { elementId: n.elementId, quote: n.quote, start: n.start };
}

/** The reviewer's text, with [[elementId]] line references shown as links to the line ("Scene 6 · Scene Heading"). */
function Rich({ text, doc, onLine }: { text: string; doc: ScreenplayDoc; onLine: (elementId: string) => void }) {
  const parts = text.split(/\[\[([\w-]{1,40})\]\]/);
  return (
    <>
      {parts.map((p, i) =>
        i % 2 === 0 ? (
          p
        ) : (
          <button key={i} className="link-btn sp-review-line" onClick={() => onLine(p)}>
            {placeOf(doc, p)}
          </button>
        ),
      )}
    </>
  );
}

/** The review mark under a point on screen: the note ids and the rectangle hit. */
function markAt(x: number, y: number): { ids: number[]; rect: DOMRect } | null {
  for (const m of document.querySelectorAll<HTMLElement>('.sp-hl-layer.review mark')) {
    for (const r of m.getClientRects()) {
      if (x >= r.left && x <= r.right && y >= r.top - 1 && y <= r.bottom + 1) {
        return { ids: (m.dataset.ids ?? '').split(',').map(Number).filter((n) => n > 0), rect: r };
      }
    }
  }
  return null;
}

interface Hover {
  id: number;
  rect: { left: number; top: number; bottom: number };
  /** Opened by a click: stays until closed or another mark is hovered. */
  pinned: boolean;
}

export function ReviewProvider({
  screenplayId,
  doc,
  tab,
  canEdit,
  update,
  children,
}: {
  screenplayId: number;
  doc: ScreenplayDoc;
  tab: string;
  canEdit: boolean;
  update: Update;
  children: ReactNode;
}) {
  const qc = useQueryClient();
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
  const [visible, setVisible] = useState(true);
  const [hover, setHover] = useState<Hover | null>(null);
  const [approving, setApproving] = useState<ReviewNote | null>(null);
  const hl = useRef<Highlighter | null>(null);
  const hideTimer = useRef<number | null>(null);
  const overBox = useRef(false);

  useEffect(
    () =>
      wsManager.onMessage((m) => {
        if (m.id === screenplayId && m.type === 'sp:review') void qc.invalidateQueries({ queryKey: key });
      }),
    [screenplayId, qc, key],
  );

  const notes = useMemo(() => q.data?.notes ?? [], [q.data]);
  const openNotes = useMemo(() => notes.filter((n) => n.status === 'open'), [notes]);
  const shown = visible && tab === 'script';

  // Mark what each open note is about.
  useEffect(() => {
    const h = new Highlighter({ layerClass: 'review', markLost: false });
    hl.current = h;
    document.addEventListener('input', h.schedule, true);
    document.addEventListener('scroll', h.schedule, true);
    window.addEventListener('resize', h.schedule);
    const tick = window.setInterval(h.schedule, 400);
    return () => {
      document.removeEventListener('input', h.schedule, true);
      document.removeEventListener('scroll', h.schedule, true);
      window.removeEventListener('resize', h.schedule);
      window.clearInterval(tick);
      h.destroy();
      hl.current = null;
    };
  }, []);
  useEffect(() => {
    const anchors = shown ? openNotes.map((n) => ({ id: n.id, field: `el:${n.elementId}`, quote: n.quote, start: n.start })) : [];
    hl.current?.setAnchors(anchors, hover?.id ?? null);
  }, [shown, openNotes, hover?.id]);

  // Hovering marked words shows their note; clicking them pins it (touch, keyboard users).
  useEffect(() => {
    if (!shown) {
      setHover(null);
      return;
    }
    const cancelHide = () => {
      if (hideTimer.current) window.clearTimeout(hideTimer.current);
      hideTimer.current = null;
    };
    const hideSoon = () => {
      if (hideTimer.current) return;
      hideTimer.current = window.setTimeout(() => {
        hideTimer.current = null;
        if (!overBox.current) setHover((h) => (h?.pinned ? h : null));
      }, 250);
    };
    let raf = 0;
    const onMove = (e: MouseEvent) => {
      if (raf) return;
      const { clientX: x, clientY: y, target } = e;
      raf = requestAnimationFrame(() => {
        raf = 0;
        if (overBox.current) return cancelHide();
        const hit = scriptBox(target as Element) ? markAt(x, y) : null;
        if (hit?.ids.length) {
          cancelHide();
          const r = hit.rect;
          setHover((h) => (h && h.id === hit.ids[0] ? h : { id: hit.ids[0], rect: { left: r.left, top: r.top, bottom: r.bottom }, pinned: false }));
        } else hideSoon();
      });
    };
    const onClick = (e: MouseEvent) => {
      const t = scriptBox(e.target as Element);
      if (!t) return;
      const hit = markAt(e.clientX, e.clientY);
      if (hit?.ids.length) {
        cancelHide();
        setHover({ id: hit.ids[0], rect: { left: hit.rect.left, top: hit.rect.top, bottom: hit.rect.bottom }, pinned: true });
      }
    };
    // The box is placed by the page; scrolling moves the words out from under it.
    const onScroll = (e: Event) => {
      // Scrolling a long note inside its box keeps it open.
      if (e.target instanceof Element && e.target.closest('.sp-review-box')) return;
      setHover((h) => (h && !overBox.current ? null : h));
    };
    document.addEventListener('mousemove', onMove);
    document.addEventListener('click', onClick);
    window.addEventListener('scroll', onScroll, true);
    return () => {
      if (raf) cancelAnimationFrame(raf);
      cancelHide();
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('click', onClick);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [shown]);

  const run = useCallback(
    async (fn: () => Promise<ReviewState>) => {
      try {
        qc.setQueryData(key, await fn());
        return true;
      } catch (e) {
        window.alert(errorMessage(e));
        return false;
      }
    },
    [qc, key],
  );

  const goTo = useCallback((n: ReviewNote) => {
    setVisible(true);
    reveal(`el:${n.elementId}`, n.quote, n.start);
  }, []);

  const value = useMemo<ReviewValue>(
    () => ({ state: q.data ?? null, canEdit, visible, setVisible, run, goTo, screenplayId }),
    [q.data, canEdit, visible, run, goTo, screenplayId],
  );

  const note = hover ? openNotes.find((n) => n.id === hover.id) : undefined;

  return (
    <ReviewContext.Provider value={value}>
      {children}
      {hover && note && (
        <NoteBox
          note={note}
          doc={doc}
          at={hover.rect}
          canEdit={canEdit}
          onEnter={() => {
            overBox.current = true;
            if (hideTimer.current) window.clearTimeout(hideTimer.current);
            hideTimer.current = null;
          }}
          onLeave={() => {
            overBox.current = false;
            setHover((h) => (h?.pinned ? h : null));
          }}
          onClose={() => {
            overBox.current = false;
            setHover(null);
          }}
          onAccept={async () => {
            overBox.current = false;
            setHover(null);
            await run(() => api.acceptReviewNote(screenplayId, note.id, true));
          }}
          onApprove={() => {
            overBox.current = false;
            setHover(null);
            setApproving(note);
          }}
          onRelated={(elementId) => {
            const el = doc.elements.find((e) => e.id === elementId);
            if (el) reveal(`el:${el.id}`, el.text, 0);
          }}
        />
      )}
      {approving && (
        <DiffWindow
          note={approving}
          doc={doc}
          onClose={() => setApproving(null)}
          onApply={async (after) => {
            const target = fixOf(approving).elementId;
            update((d) => ({ ...d, elements: d.elements.map((e) => (e.id === target ? { ...e, text: after } : e)) }), `review:${approving.id}`);
            await run(() => api.markReviewNoteApplied(screenplayId, approving.id));
            setApproving(null);
          }}
        />
      )}
    </ReviewContext.Provider>
  );
}

/** The box by the marked words: the note, and Accept / Approve change. */
function NoteBox({
  note,
  doc,
  at,
  canEdit,
  onEnter,
  onLeave,
  onClose,
  onAccept,
  onApprove,
  onRelated,
}: {
  note: ReviewNote;
  doc: ScreenplayDoc;
  at: Hover['rect'];
  canEdit: boolean;
  onEnter: () => void;
  onLeave: () => void;
  onClose: () => void;
  onAccept: () => void;
  onApprove: () => void;
  onRelated: (elementId: string) => void;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<{ left: number; top: number }>({ left: at.left, top: at.bottom + 6 });
  // Below the words, or above them when there's no room; kept on screen.
  useEffect(() => {
    const box = ref.current?.getBoundingClientRect();
    if (!box) return;
    const below = at.bottom + 6;
    const top = below + box.height > window.innerHeight - 8 ? Math.max(8, at.top - box.height - 6) : below;
    const left = Math.min(Math.max(8, at.left), window.innerWidth - box.width - 8);
    setPos({ left, top });
  }, [at, note.id]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  const related = note.related.filter((r) => doc.elements.some((e) => e.id === r));
  return (
    <div
      ref={ref}
      className={`sp-review-box sev-${note.severity}`}
      style={{ left: pos.left, top: pos.top }}
      role="dialog"
      aria-label="Script review note"
      onMouseEnter={onEnter}
      onMouseLeave={onLeave}
    >
      <div className="sp-review-meta">
        <span className={`sp-review-kind k-${note.kind}`}>{KIND_LABEL[note.kind]}</span>
        <span className="sp-review-sev">{note.severity} priority</span>
      </div>
      <p className="sp-review-problem">
        <Rich text={note.problem} doc={doc} onLine={onRelated} />
      </p>
      {note.suggestion && (
        <p className="sp-review-fix">
          Suggested: <Rich text={note.suggestion} doc={doc} onLine={onRelated} />
        </p>
      )}
      {note.replacement != null && (
        <p className="sp-review-fix">
          Change{note.fixElementId && note.fixElementId !== note.elementId ? ` in ${placeOf(doc, note.fixElementId)}` : ''}: <del>{fixOf(note).quote}</del> →{' '}
          <ins>{note.replacement || '(remove it)'}</ins>
        </p>
      )}
      {related.length > 0 && (
        <div className="sp-review-related">
          See also:{' '}
          {related.map((r) => (
            <button key={r} className="link-btn" onClick={() => onRelated(r)}>
              {placeOf(doc, r)}
            </button>
          ))}
        </div>
      )}
      {canEdit && (
        <div className="sp-review-actions">
          <button className="btn btn-sm" onClick={onAccept} title="Keep it as it is. The reviewer will know you’re not worried about this and won’t raise it again.">
            <Check size={12} /> Accept
          </button>
          {note.replacement != null && (
            <button className="btn btn-sm btn-primary" onClick={onApprove} title="See the change side by side before it’s made">
              <Wand2 size={12} /> Approve change
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/** Side by side: the line as it is, and as it will be. A second approval applies it. */
function DiffWindow({ note, doc, onClose, onApply }: { note: ReviewNote; doc: ScreenplayDoc; onClose: () => void; onApply: (after: string) => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const fix = fixOf(note);
  const el = doc.elements.find((e) => e.id === fix.elementId);
  const before = el?.text ?? '';
  const after = el ? applyReplacement(before, fix.quote, fix.start, note.replacement ?? '', locate) : null;
  const parts = after != null ? diffWords(before, after) : [];
  return (
    <Modal
      title="Approve the change"
      onClose={onClose}
      width={860}
      busy={busy}
      footer={
        <>
          <button className="btn" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button
            className="btn btn-primary"
            disabled={busy || after == null}
            onClick={async () => {
              setBusy(true);
              try {
                await onApply(after!);
              } finally {
                setBusy(false);
              }
            }}
          >
            {busy ? <Loader2 size={14} className="spin" /> : <Check size={14} />} Apply change
          </button>
        </>
      }
    >
      <p className="field-hint">
        Changing {placeOf(doc, fix.elementId)} · {note.problem.replace(/\[\[([\w-]{1,40})\]\]/g, (_m, id: string) => placeOf(doc, id))}
      </p>
      {after == null ? (
        <p className="sp-shot-warn">This line has changed since the review, so the change can’t be applied. Run the review again to get a fresh suggestion.</p>
      ) : (
        <div className="sp-diff">
          <div className="sp-diff-side">
            <div className="sp-diff-head">Now</div>
            <div className="sp-diff-text">
              {parts.map((p, i) => (p.op === 'add' ? null : p.op === 'del' ? <del key={i}>{p.text}</del> : <span key={i}>{p.text}</span>))}
            </div>
          </div>
          <div className="sp-diff-side">
            <div className="sp-diff-head">After the change</div>
            <div className="sp-diff-text">
              {parts.map((p, i) => (p.op === 'del' ? null : p.op === 'add' ? <ins key={i}>{p.text}</ins> : <span key={i}>{p.text}</span>))}
            </div>
          </div>
        </div>
      )}
      <p className="field-hint">You can undo it afterwards ({/Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl'}+Z).</p>
    </Modal>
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

/** Header button: run the review, see how it's going, jump to the next note, show or hide the marks. */
export function ReviewButton({ onScript }: { onScript: () => void }) {
  const r = useContext(ReviewContext);
  const [menu, setMenu] = useState(false);
  if (!r) return null;
  const review = r.state?.review ?? null;
  const notes = r.state?.notes ?? [];
  const open = notes.filter((n) => n.status === 'open');
  const accepted = notes.filter((n) => n.status === 'accepted');
  const running = review?.status === 'queued' || review?.status === 'running';
  const failed = review?.status === 'failed';
  return (
    <div className="sp-menu-wrap">
      <button
        className={`btn btn-sm${menu ? ' on' : ''}`}
        onClick={() => setMenu(!menu)}
        title={running ? review?.progress || 'Reviewing…' : failed ? `The last review failed: ${review?.error ?? ''}` : 'Script review: errors and inconsistencies'}
      >
        {running ? <Loader2 size={14} className="spin" /> : failed ? <AlertTriangle size={14} /> : <ScanSearch size={14} />} Review
        {open.length ? ` · ${open.length}` : ''} <ChevronDown size={12} />
      </button>
      {menu && (
        <div className="sp-menu sp-review-menu" onMouseLeave={() => setMenu(false)}>
          <div className="field-hint sp-review-status">
            {running
              ? review?.progress || 'Reviewing…'
              : failed
                ? `The last review failed: ${review?.error ?? 'unknown error'}`
                : review?.finishedAt
                  ? `Reviewed ${ago(review.finishedAt)} · ${open.length} open note${open.length === 1 ? '' : 's'}`
                  : 'Reads the whole script for continuity slips, timeline and character mix-ups, props that change, plot holes and typos. Hover a marked line to see its note.'}
          </div>
          {r.canEdit && (
            <button
              disabled={running}
              onClick={() => {
                setMenu(false);
                onScript();
                void r.run(() => api.startReview(r.screenplayId));
              }}
            >
              <ScanSearch size={13} /> {review ? 'Review the script again' : 'Review the script'}
            </button>
          )}
          {open.length > 0 && (
            <button
              onClick={() => {
                setMenu(false);
                onScript();
                window.setTimeout(() => r.goTo(open[0]), 150);
              }}
            >
              <ChevronDown size={13} /> Go to the first note
            </button>
          )}
          {open.length > 0 && (
            <button onClick={() => r.setVisible(!r.visible)}>
              {r.visible ? <EyeOff size={13} /> : <Eye size={13} />} {r.visible ? 'Hide the marks' : 'Show the marks'}
            </button>
          )}
          {r.canEdit && accepted.length > 0 && (
            <>
              <hr />
              <button
                title="Mark them again, and let the reviewer raise them again"
                onClick={async () => {
                  setMenu(false);
                  for (const n of accepted) if (!(await r.run(() => api.acceptReviewNote(r.screenplayId, n.id, false)))) break;
                }}
              >
                <RotateCcw size={13} /> Put back {accepted.length} accepted note{accepted.length === 1 ? '' : 's'}
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}
