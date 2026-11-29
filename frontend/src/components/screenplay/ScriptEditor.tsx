// The script page: one textarea per screenplay element, formatted like a
// printed script, with Final Draft keys (Enter, Tab / Shift-Tab, Cmd/Ctrl+0-8)
// and SmartType-style completion. Storyboard shots sit in a rail beside the
// element they're pinned to.

import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { Clapperboard, MessageSquarePlus } from 'lucide-react';
import type { Character, Detail, ElementType, ScreenplayDoc, ScriptElement, Shot } from '../../api/screenplays';
import { summarizeShot } from '../../api/screenplays';
import {
  ELEMENTS,
  ENTER_NEXT,
  EXTENSIONS,
  LABEL,
  SCENE_PREFIXES,
  TAB_NEXT,
  TAB_PREV,
  TIMES_OF_DAY,
  TRANSITIONS,
  UPPER,
  cueName,
  newId,
  pageStarts,
  sceneNumbers,
  shotBlocks,
  sortShots,
  syncPlaceholders,
  titleCase,
} from './format';
import { ShotRail } from './ShotRail';
import { useReadOnly } from './access';
import { moveCaret } from './merge';
import { useCollab } from './collab';

interface Props {
  screenplayId: number;
  doc: ScreenplayDoc;
  detail?: Detail;
  update: (fn: (d: ScreenplayDoc) => ScreenplayDoc, group?: string, opts?: { history?: boolean }) => void;
  undo: () => void;
  redo: () => void;
  onCurrentType: (t: ElementType | null) => void;
  /** Imperative hooks for the toolbar. */
  apiRef: React.MutableRefObject<EditorApi | null>;
  onOpenPlan: (sceneId: string, shotId: string) => void;
  /** Save, then apply this shot's changes and render it now. */
  onRefreshShot: (shotId: string) => Promise<void>;
}

export interface EditorApi {
  setType: (t: ElementType) => void;
  /** Make a shot from the highlighted script text; false when nothing is highlighted. */
  addShot: () => boolean;
  focusElement: (id: string) => void;
}

// ── one element ──────────────────────────────────────────────────────────────

const Row = memo(function Row({
  el,
  index,
  page,
  newPage,
  sceneNo,
  hasShot,
  lit,
  onHover,
  onText,
  onKey,
  onFocus,
  onSelectText,
  register,
}: {
  el: ScriptElement;
  index: number;
  page: number;
  newPage: boolean;
  sceneNo?: number;
  hasShot: boolean;
  /** Part of the shot being hovered (here or in the rail). */
  lit: boolean;
  onHover: (elementId: string | null) => void;
  onText: (index: number, text: string, caret: number) => void;
  onKey: (e: KeyboardEvent<HTMLTextAreaElement>, index: number) => void;
  onFocus: (index: number) => void;
  onSelectText: (index: number, node: HTMLTextAreaElement) => void;
  register: (id: string, node: HTMLTextAreaElement | null) => void;
}) {
  const ref = useRef<HTMLTextAreaElement | null>(null);
  const readOnly = useReadOnly();
  // When someone else's edit changes this line while you're in it, keep your caret where it was.
  const shown = useRef(el.text);
  const typed = useRef(el.text);
  const sel = useRef<[number, number]>([0, 0]);
  const remember = (t: HTMLTextAreaElement) => (sel.current = [t.selectionStart, t.selectionEnd]);
  useLayoutEffect(() => {
    const t = ref.current;
    if (!t) return;
    t.style.height = '0px';
    t.style.height = `${t.scrollHeight}px`;
    if (el.text !== shown.current && el.text !== typed.current && document.activeElement === t) {
      const [a, b] = sel.current;
      t.setSelectionRange(moveCaret(shown.current, el.text, a), moveCaret(shown.current, el.text, b));
      remember(t);
    }
    shown.current = el.text;
    typed.current = el.text;
  }, [el.text, el.type]);
  const canShot = el.type === 'scene' || el.type === 'action' || el.type === 'shot' || el.type === 'general' || el.type === 'centered';
  return (
    <>
      {newPage && (
        <div className="sp-pagebreak" aria-hidden>
          <span>{page}.</span>
        </div>
      )}
      <div className={`sp-row sp-r-${el.type}${lit ? ' lit' : ''}`} data-id={el.id} onMouseEnter={() => onHover(el.id)} onMouseLeave={() => onHover(null)}>
        {sceneNo != null && <span className="sp-sceneno">{sceneNo}</span>}
        <textarea
          ref={(n) => {
            ref.current = n;
            register(el.id, n);
          }}
          className={`sp-el sp-el-${el.type}`}
          value={el.text}
          rows={1}
          readOnly={readOnly}
          spellCheck={!readOnly}
          aria-label={LABEL[el.type]}
          data-comment-key={`el:${el.id}`}
          data-comment-own="1"
          placeholder={index === 0 && !el.text ? 'INT. LOCATION - DAY' : undefined}
          onChange={(e) => {
            typed.current = e.target.value;
            remember(e.target);
            onText(index, e.target.value, e.target.selectionStart);
          }}
          onKeyDown={(e) => onKey(e, index)}
          onFocus={() => onFocus(index)}
          onSelect={(e) => {
            remember(e.currentTarget);
            if (canShot && !readOnly) onSelectText(index, e.currentTarget);
          }}
          onBlur={(e) => onSelectText(index, e.currentTarget)}
        />
        {hasShot && <Clapperboard size={11} className="sp-row-shotmark" aria-hidden />}
      </div>
    </>
  );
});

// ── completion ───────────────────────────────────────────────────────────────

interface Suggestion {
  label: string;
  /** The element's whole text once accepted. */
  text: string;
  /** Caret position after accepting. */
  caret: number;
}

const whole = (items: string[]): Suggestion[] => items.map((t) => ({ label: t, text: t, caret: t.length }));

/** Names to offer: the Characters tab first, then anyone else who speaks. */
function knownNames(doc: ScriptElement[], index: number, characters: Character[]): string[] {
  const out = new Map<string, string>();
  for (const c of characters) if (c.name.trim()) out.set(c.name.trim().toUpperCase(), c.name.trim());
  for (const e of doc) {
    if (e === doc[index] || e.type !== 'character') continue;
    const n = cueName(e.text);
    if (n && !out.has(n.toUpperCase())) out.set(n.toUpperCase(), titleCase(n));
  }
  return [...out.values()];
}

/**
 * Complete a character name being typed mid-line (action, dialogue,
 * parenthetical): the longest stretch before the caret that starts a known
 * name, at a word boundary, at least two letters, not already complete.
 */
function nameCompletions(text: string, caret: number, names: string[]): Suggestion[] {
  const before = text.slice(0, caret);
  const after = text.slice(caret);
  if (/^\p{L}/u.test(after)) return [];
  const out: Suggestion[] = [];
  for (const name of names) {
    for (let k = Math.min(name.length - 1, before.length); k >= 2; k--) {
      const typed = before.slice(before.length - k);
      const boundary = before.length === k || !/[\p{L}\p{N}'’]/u.test(before[before.length - k - 1]);
      if (!boundary || typed.toUpperCase() !== name.slice(0, k).toUpperCase()) continue;
      // Keep the writer's capitals: "JA" -> "JANE", "Ja" -> "Jane".
      const full = typed === typed.toUpperCase() && /\p{Lu}/u.test(typed) && k > 1 ? name.toUpperCase() : name;
      const head = before.slice(0, before.length - k);
      out.push({ label: full, text: head + full + after, caret: head.length + full.length });
      break;
    }
  }
  return out.slice(0, 6);
}

function suggestions(doc: ScriptElement[], index: number, characters: Character[], caret: number): Suggestion[] {
  const el = doc[index];
  const text = el.text.toUpperCase();
  if (el.type === 'action' || el.type === 'dialogue' || el.type === 'parenthetical') {
    return nameCompletions(el.text, caret, knownNames(doc, index, characters));
  }
  if (!text.trim() && el.type !== 'transition' && el.type !== 'character') return [];
  let pool: string[] = [];
  if (el.type === 'scene') {
    const dash = text.lastIndexOf(' - ');
    if (dash >= 0) {
      const head = el.text.slice(0, dash + 3);
      pool = TIMES_OF_DAY.map((t) => `${head.toUpperCase()}${t}`);
    } else {
      const used = doc.filter((e, i) => i !== index && e.type === 'scene' && e.text.trim()).map((e) => e.text.toUpperCase().split(' - ')[0]);
      pool = [...SCENE_PREFIXES, ...new Set(used)];
    }
  } else if (el.type === 'character') {
    if (/\($|\(\w*$/.test(text) || /\s\($/.test(text)) {
      const base = text.replace(/\s*\(\w*$/, '');
      pool = EXTENSIONS.map((x) => `${base} ${x}`);
    } else pool = knownNames(doc, index, characters).map((n) => n.toUpperCase());
  } else if (el.type === 'transition') {
    pool = TRANSITIONS;
  } else return [];
  return whole(pool.filter((p) => p.startsWith(text) && p !== text).slice(0, 7));
}

// ── editor ───────────────────────────────────────────────────────────────────

export function ScriptEditor({ screenplayId, doc, detail, update, undo, redo, onCurrentType, apiRef, onOpenPlan, onRefreshShot }: Props) {
  const nodes = useRef(new Map<string, HTMLTextAreaElement>());
  const pendingFocus = useRef<{ id: string; pos: number | 'end' } | null>(null);
  const [current, setCurrent] = useState<number>(0);
  const [suggest, setSuggest] = useState<{ index: number; items: Suggestion[]; active: number } | null>(null);
  const pageRef = useRef<HTMLDivElement | null>(null);
  const els = doc.elements;
  const elsRef = useRef(els);
  elsRef.current = els;
  const charsRef = useRef(doc.characters);
  charsRef.current = doc.characters;

  const pages = useMemo(() => pageStarts(els), [els]);
  const scenes = useMemo(() => sceneNumbers(els), [els]);
  const anchored = useMemo(() => new Set(doc.shots.map((s) => s.anchorId)), [doc.shots]);
  const blocks = useMemo(() => shotBlocks(doc), [doc]);
  // The shot under the pointer, from either side: its script block and card light up together.
  const [hoverShot, setHoverShot] = useState<string | null>(null);
  const onHoverRow = useCallback((elementId: string | null) => setHoverShot(elementId ? blocks.get(elementId) ?? null : null), [blocks]);

  // Names that speak in the script get a placeholder profile in the Characters
  // tab once the cue is finished (or after a pause in typing it).
  const editingCue = els[current]?.type === 'character' ? els[current].id : null;
  useEffect(() => {
    const photos = (id: string) => (detail?.media.other ?? []).some((m) => m.role === 'character' && m.target === id);
    const t = window.setTimeout(() => {
      update(
        (d) => {
          const chars = syncPlaceholders(d, editingCue, photos);
          return chars ? { ...d, characters: chars } : d;
        },
        undefined,
        { history: false },
      );
    }, editingCue ? 2500 : 600);
    return () => window.clearTimeout(t);
  }, [els, doc.characters, doc.plans, editingCue, detail?.media.other, update]);

  const register = useCallback((id: string, n: HTMLTextAreaElement | null) => {
    if (n) nodes.current.set(id, n);
    else nodes.current.delete(id);
  }, []);

  useLayoutEffect(() => {
    const f = pendingFocus.current;
    if (!f) return;
    const n = nodes.current.get(f.id);
    if (n) {
      n.focus();
      const pos = f.pos === 'end' ? n.value.length : Math.min(f.pos, n.value.length);
      n.setSelectionRange(pos, pos);
      pendingFocus.current = null;
    }
  });

  const focusEl = (id: string, pos: number | 'end') => {
    pendingFocus.current = { id, pos };
    const n = nodes.current.get(id);
    if (n) {
      n.focus();
      const p = pos === 'end' ? n.value.length : Math.min(pos, n.value.length);
      n.setSelectionRange(p, p);
      pendingFocus.current = null;
    }
  };

  useEffect(() => onCurrentType(els[current]?.type ?? null), [current, els, onCurrentType]);

  // Line wrapping changes with the page width: re-fit every element.
  useEffect(() => {
    const page = pageRef.current;
    if (!page) return;
    let width = page.clientWidth;
    const ro = new ResizeObserver(() => {
      if (page.clientWidth === width) return;
      width = page.clientWidth;
      nodes.current.forEach((t) => {
        t.style.height = '0px';
        t.style.height = `${t.scrollHeight}px`;
      });
    });
    ro.observe(page);
    return () => ro.disconnect();
  }, []);

  const setType = useCallback(
    (index: number, type: ElementType) => {
      const el = elsRef.current[index];
      if (!el || el.type === type) return;
      let text = UPPER.has(type) ? el.text.toUpperCase() : el.text;
      let caret: number | 'end' = 'end';
      if (type === 'parenthetical' && !text.trim()) {
        text = '()';
        caret = 1;
      } else if (el.type === 'parenthetical' && /^\(.*\)$/.test(text)) text = text.slice(1, -1);
      update((d) => ({ ...d, elements: d.elements.map((e, i) => (i === index ? { ...e, type, text } : e)) }));
      setSuggest(null);
      pendingFocus.current = { id: el.id, pos: caret };
    },
    [update],
  );

  // Shots are made from highlighted script text: the highlight is the shot.
  const [sel, setSel] = useState<{ index: number; start: number; end: number; top: number } | null>(null);
  const onSelectText = useCallback((index: number, node: HTMLTextAreaElement) => {
    const page = pageRef.current;
    const { selectionStart: start, selectionEnd: end } = node;
    if (document.activeElement !== node || end <= start || !node.value.slice(start, end).trim() || !page) {
      setSel((cur) => (cur?.index === index ? null : cur));
      return;
    }
    setSel({ index, start, end, top: node.getBoundingClientRect().top - page.getBoundingClientRect().top });
  }, []);

  const collab = useCollab();
  const commentOnSelection = () => {
    const cur = sel;
    const el = cur ? elsRef.current[cur.index] : null;
    if (!cur || !el || !collab) return;
    let scene = 0;
    for (let i = 0; i <= cur.index; i++) if (elsRef.current[i].type === 'scene') scene++;
    const label = `${scene ? `Scene ${scene} · ` : ''}${LABEL[el.type]}`;
    collab.startComment({ field: `el:${el.id}`, label, quote: el.text.slice(cur.start, cur.end), start: cur.start, end: cur.end });
    setSel(null);
  };

  const addShotFromSelection = useCallback((): boolean => {
    const cur = sel;
    const el = cur ? elsRef.current[cur.index] : null;
    if (!cur || !el) return false;
    const excerpt = el.text.slice(cur.start, cur.end).trim();
    if (!excerpt) return false;
    const id = newId('sh');
    let heading = '';
    for (let i = cur.index; i >= 0; i--) if (elsRef.current[i].type === 'scene') { heading = elsRef.current[i].text; break; }
    update((d) => ({ ...d, shots: sortShots([...d.shots, { id, anchorId: el.id, excerpt } as Shot], d.elements) }));
    setSel(null);
    // Show the new shot: bring its card into view (it may be off to the side or below) and flash it.
    window.setTimeout(() => {
      const card = document.querySelector<HTMLElement>(`[data-shot-id="${id}"]`);
      if (!card) return;
      card.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'nearest' });
      card.classList.add('sp-shot-new');
      window.setTimeout(() => card.classList.remove('sp-shot-new'), 1800);
    }, 120);
    // Then set it up with the shot mentor.
    window.setTimeout(() => window.dispatchEvent(new CustomEvent('sp-setup-shot', { detail: id })), 400);
    // The agent writes what's in the shot; the writer can edit it.
    void summarizeShot(screenplayId, heading, excerpt)
      .then((summary) => update((d) => ({ ...d, shots: d.shots.map((s) => (s.id === id && !s.summary ? { ...s, summary } : s)) }), `shot:${id}:summary`))
      .catch(() => update((d) => ({ ...d, shots: d.shots.map((s) => (s.id === id && !s.summary ? { ...s, summary: excerpt } : s)) }), `shot:${id}:summary`));
    return true;
  }, [sel, update, screenplayId]);

  apiRef.current = {
    setType: (t) => setType(current, t),
    addShot: addShotFromSelection,
    focusElement: (id) => focusEl(id, 'end'),
  };

  const onText = useCallback(
    (index: number, raw: string, caret: number) => {
      const el = elsRef.current[index];
      const text = UPPER.has(el.type) ? raw.toUpperCase() : raw;
      update((d) => ({ ...d, elements: d.elements.map((e, i) => (i === index ? { ...e, text } : e)) }), `text:${el.id}`);
      if (text !== raw) pendingFocus.current = { id: el.id, pos: caret };
      const items = suggestions(elsRef.current.map((e, i) => (i === index ? { ...e, text } : e)), index, charsRef.current, caret);
      setSuggest(items.length ? { index, items, active: 0 } : null);
    },
    [update],
  );

  /** Remove element `index`, moving any shot pinned to it onto `toId`. */
  const removeAndReanchor = (d: ScreenplayDoc, index: number, toId: string | null, mergedText?: { id: string; text: string }) => {
    const gone = d.elements[index];
    let shots = d.shots;
    if (shots.some((s) => s.anchorId === gone.id)) {
      shots = toId && !shots.some((s) => s.anchorId === toId)
        ? shots.map((s) => (s.anchorId === gone.id ? { ...s, anchorId: toId } : s))
        : shots.filter((s) => s.anchorId !== gone.id);
    }
    const elements = d.elements
      .filter((_, i) => i !== index)
      .map((e) => (mergedText && e.id === mergedText.id ? { ...e, text: mergedText.text } : e));
    return { ...d, shots, elements: elements.length ? elements : [{ id: newId(), type: 'action' as ElementType, text: '' }] };
  };

  const onKey = useCallback(
    (e: KeyboardEvent<HTMLTextAreaElement>, index: number) => {
      const t = e.currentTarget;
      const el = elsRef.current[index];
      const mod = e.metaKey || e.ctrlKey;
      const s = suggest && suggest.index === index ? suggest : null;

      if (mod && !e.altKey && /^[0-8]$/.test(e.key)) {
        const def = ELEMENTS.find((x) => x.key === e.key);
        if (def) {
          e.preventDefault();
          setType(index, def.type);
        }
        return;
      }
      if (mod && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
        return;
      }
      if (mod && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        redo();
        return;
      }
      if (s && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
        e.preventDefault();
        const n = s.items.length;
        setSuggest({ ...s, active: (s.active + (e.key === 'ArrowDown' ? 1 : n - 1)) % n });
        return;
      }
      if (s && (e.key === 'Enter' || (e.key === 'ArrowRight' && t.selectionStart === t.value.length) || (e.key === 'Tab' && !e.shiftKey && el.type !== 'character' && el.type !== 'scene' && el.type !== 'transition'))) {
        e.preventDefault();
        const pick = s.items[s.active];
        update((d) => ({ ...d, elements: d.elements.map((x, i) => (i === index ? { ...x, text: pick.text } : x)) }), `text:${el.id}`);
        setSuggest(null);
        pendingFocus.current = { id: el.id, pos: pick.caret };
        return;
      }
      if (e.key === 'Escape' && s) {
        setSuggest(null);
        return;
      }
      if (e.key === 'Tab') {
        e.preventDefault();
        setType(index, e.shiftKey ? TAB_PREV[el.type] : TAB_NEXT[el.type]);
        return;
      }
      if (e.key === 'Enter' && !e.shiftKey && !mod) {
        e.preventDefault();
        setSuggest(null);
        const caret = t.selectionStart;
        let before = el.text.slice(0, caret);
        let after = el.text.slice(t.selectionEnd);
        // Enter inside "(whispering|)" finishes the parenthetical.
        if (el.type === 'parenthetical' && after.trim() === ')') {
          before += ')';
          after = '';
        }
        // An empty cue, parenthetical or dialogue line drops back to Action.
        if (!el.text.trim() && el.type !== 'action' && el.type !== 'scene') {
          setType(index, 'action');
          return;
        }
        const atEnd = !after.trim();
        const type: ElementType =
          el.type === 'parenthetical' && /\)\s*$/.test(before) ? 'dialogue' : atEnd ? ENTER_NEXT[el.type] : el.type;
        const fresh: ScriptElement = { id: newId(), type, text: atEnd ? (type === 'parenthetical' ? '()' : '') : after };
        update((d) => {
          const elements = [...d.elements];
          elements[index] = { ...el, text: atEnd ? before.trimEnd() : before };
          elements.splice(index + 1, 0, fresh);
          return { ...d, elements };
        });
        pendingFocus.current = { id: fresh.id, pos: type === 'parenthetical' && atEnd ? 1 : 0 };
        return;
      }
      if (e.key === 'Backspace' && t.selectionStart === 0 && t.selectionEnd === 0 && index > 0) {
        e.preventDefault();
        const prev = elsRef.current[index - 1];
        const caret = prev.text.length;
        update((d) => removeAndReanchor(d, index, prev.id, el.text ? { id: prev.id, text: prev.text + el.text } : undefined));
        pendingFocus.current = { id: prev.id, pos: caret };
        return;
      }
      if (e.key === 'Delete' && t.selectionStart === t.value.length && t.selectionEnd === t.value.length && index < elsRef.current.length - 1) {
        e.preventDefault();
        const next = elsRef.current[index + 1];
        update((d) => removeAndReanchor(d, index + 1, el.id, { id: el.id, text: el.text + next.text }));
        pendingFocus.current = { id: el.id, pos: el.text.length };
        return;
      }
      if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && !e.shiftKey && !mod) {
        // Let the textarea move within its own lines; hop elements when the caret can't move.
        const before = t.selectionStart;
        const up = e.key === 'ArrowUp';
        window.setTimeout(() => {
          if (t.selectionStart !== before) return;
          const target = elsRef.current[index + (up ? -1 : 1)];
          if (target) focusEl(target.id, up ? 'end' : 0);
        }, 0);
      }
    },
    [redo, setType, suggest, undo, update],
  );

  const onFocus = useCallback((i: number) => {
    setCurrent(i);
    setSuggest(null);
  }, []);

  // Position of the completion list under the focused element.
  const suggestNode = suggest ? nodes.current.get(els[suggest.index]?.id ?? '') : undefined;
  const page = pageRef.current;
  const suggestPos =
    suggestNode && page
      ? {
          top: suggestNode.getBoundingClientRect().bottom - page.getBoundingClientRect().top + 2,
          left: suggestNode.getBoundingClientRect().left - page.getBoundingClientRect().left,
        }
      : null;

  return (
    <div className="sp-editor">
      <div className="sp-page" ref={pageRef}>
        {els.map((el, i) => (
          <Row
            key={el.id}
            el={el}
            index={i}
            page={pages[i]}
            newPage={i > 0 && pages[i] !== pages[i - 1]}
            sceneNo={scenes.get(el.id)}
            hasShot={anchored.has(el.id)}
            lit={!!hoverShot && blocks.get(el.id) === hoverShot}
            onHover={onHoverRow}
            onText={onText}
            onKey={onKey}
            onFocus={onFocus}
            onSelectText={onSelectText}
            register={register}
          />
        ))}
        {sel && (
          // The wrapper does the positioning: a button's own transform is
          // replaced while it's pressed (button:active scales it), which made
          // it jump away from the cursor before the click finished.
          <div className="sp-shot-from-sel-at" style={{ top: sel.top }}>
            {collab?.canComment && (
              <button className="sp-shot-from-sel sp-comment-from-sel" onMouseDown={(e) => e.preventDefault()} onClick={commentOnSelection} title="Comment on the highlighted text">
                <MessageSquarePlus size={13} /> Comment
              </button>
            )}
            <button
              className="sp-shot-from-sel"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => addShotFromSelection()}
              title="Make a storyboard shot of the highlighted text"
            >
              <Clapperboard size={13} /> Shot from highlight
            </button>
          </div>
        )}
        {suggest && suggestPos && (
          <ul className="sp-suggest" style={suggestPos} role="listbox">
            {suggest.items.map((s, i) => (
              <li
                key={s.label}
                role="option"
                aria-selected={i === suggest.active}
                className={i === suggest.active ? 'on' : ''}
                onMouseDown={(e) => {
                  e.preventDefault();
                  const el = els[suggest.index];
                  update((d) => ({ ...d, elements: d.elements.map((x) => (x.id === el.id ? { ...x, text: s.text } : x)) }));
                  setSuggest(null);
                  pendingFocus.current = { id: el.id, pos: s.caret };
                }}
              >
                {s.label}
              </li>
            ))}
          </ul>
        )}
      </div>
      <ShotRail
        screenplayId={screenplayId}
        doc={doc}
        detail={detail}
        update={update}
        nodes={nodes}
        pageRef={pageRef}
        onOpenPlan={onOpenPlan}
        onFocusAnchor={(id) => focusEl(id, 'end')}
        onRefresh={onRefreshShot}
        hoverShot={hoverShot}
        onHoverShot={setHoverShot}
      />
    </div>
  );
}
