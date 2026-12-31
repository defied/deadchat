// The script page: one textarea per screenplay element, formatted like a
// printed script, with Final Draft keys (Enter, Tab / Shift-Tab, Cmd/Ctrl+0-8)
// and SmartType-style completion. Storyboard shots sit in a rail beside the
// element they're pinned to.
//
// Whole lines can be picked (drag across them, Shift-click, Shift+Up/Down past
// a line's edge, or Cmd/Ctrl+A twice) and copied, cut or deleted; a paste,
// here or in another screenplay, keeps each line's element type.

import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ClipboardEvent, type KeyboardEvent, type MouseEvent } from 'react';
import { CaseSensitive, Clapperboard, MessageSquarePlus } from 'lucide-react';
import type { Character, Detail, ElementType, ScreenplayDoc, ScriptElement, Shot } from '../../api/screenplays';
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
import { ShotPanel } from './ShotPanel';
import { useReadOnly } from './access';
import { moveCaret } from './merge';
import { fromClip, pasteElements, removeRange, toClip } from './clipboard';
import { useCollab } from './collab';
import { CASES, changeCase, nextCase, type TextCase } from './textCase';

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
}

export interface EditorApi {
  setType: (t: ElementType) => void;
  /** Make a shot from the highlighted script text; false when nothing is highlighted. */
  addShot: () => boolean;
  /** Change the case of the highlighted text or picked lines. Says why when nothing could change. */
  changeCase: (kind: TextCase) => CaseResult;
  focusElement: (id: string) => void;
}

/** 'capitals': only headings, cues, transitions and shots were highlighted, and those are always capitals. */
export type CaseResult = 'done' | 'nothing' | 'capitals';

/** The "Aa" button and its four cases. Neither takes focus from the script, so the highlight stays. */
export function CaseMenu({ className, disabled, onPick }: { className: string; disabled?: boolean; onPick: (kind: TextCase) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="sp-menu-wrap" onMouseDown={(e) => e.preventDefault()} onMouseLeave={() => setOpen(false)}>
      <button className={className} disabled={disabled} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)} title="Change the case of the highlighted text (Shift+F3)">
        <CaseSensitive size={16} /> Case
      </button>
      {open && (
        <div className="sp-menu sp-case-menu" role="menu">
          {CASES.map((c) => (
            <button
              key={c.kind}
              role="menuitem"
              onClick={() => {
                setOpen(false);
                onPick(c.kind);
              }}
            >
              {c.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** Lines a shot can be made from. */
const CAN_SHOT = new Set<ElementType>(['scene', 'action', 'shot', 'general', 'centered']);

// ── one element ──────────────────────────────────────────────────────────────

const Row = memo(function Row({
  el,
  index,
  page,
  newPage,
  sceneNo,
  hasShot,
  lit,
  picked,
  onHover,
  onOpenShot,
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
  sceneNo?: string;
  hasShot: boolean;
  /** Part of the shot being hovered or open. */
  lit: boolean;
  /** Inside the block of whole lines picked for copy, cut or delete. */
  picked: boolean;
  onHover: (elementId: string | null) => void;
  onOpenShot: (elementId: string) => void;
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
  return (
    <>
      {newPage && (
        <div className="sp-pagebreak" aria-hidden>
          <span>{page}.</span>
        </div>
      )}
      <div className={`sp-row sp-r-${el.type}${lit ? ' lit' : ''}${picked ? ' picked' : ''}`} data-id={el.id} data-index={index} onMouseEnter={() => onHover(el.id)} onMouseLeave={() => onHover(null)}>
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
            if (!readOnly) onSelectText(index, e.currentTarget);
          }}
          onBlur={(e) => onSelectText(index, e.currentTarget)}
        />
        {hasShot && (
          <button className="sp-row-shotmark" onClick={() => onOpenShot(el.id)} title="Open this line’s shot" aria-label="Open this line’s shot">
            <Clapperboard size={11} />
          </button>
        )}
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

export function ScriptEditor({ doc, detail, update, undo, redo, onCurrentType, apiRef }: Props) {
  const nodes = useRef(new Map<string, HTMLTextAreaElement>());
  const pendingFocus = useRef<{ id: string; pos: number | 'end'; /** Highlight up to here. */ to?: number } | null>(null);
  const [current, setCurrent] = useState<number>(0);
  const [suggest, setSuggest] = useState<{ index: number; items: Suggestion[]; active: number } | null>(null);
  const pageRef = useRef<HTMLDivElement | null>(null);
  const els = doc.elements;
  const elsRef = useRef(els);
  elsRef.current = els;
  const charsRef = useRef(doc.characters);
  charsRef.current = doc.characters;
  const readOnly = useReadOnly();

  // Whole lines picked for copy, cut or delete, by id (ids survive edits
  // from collaborators; indexes don't).
  const [block, setBlock] = useState<{ anchor: string; focus: string } | null>(null);
  const blockRef = useRef(block);
  blockRef.current = block;
  const blockRange = useCallback((): [number, number] | null => {
    const b = blockRef.current;
    if (!b) return null;
    const a = elsRef.current.findIndex((e) => e.id === b.anchor);
    const f = elsRef.current.findIndex((e) => e.id === b.focus);
    return a < 0 || f < 0 ? null : [Math.min(a, f), Math.max(a, f)];
  }, []);
  const picked = useMemo(() => {
    if (!block) return null;
    const a = els.findIndex((e) => e.id === block.anchor);
    const f = els.findIndex((e) => e.id === block.focus);
    return a < 0 || f < 0 ? null : [Math.min(a, f), Math.max(a, f)];
  }, [block, els]);

  const pages = useMemo(() => pageStarts(els), [els]);
  const scenes = useMemo(() => sceneNumbers(els), [els]);
  const anchored = useMemo(() => new Set(doc.shots.map((s) => s.anchorId)), [doc.shots]);
  const blocks = useMemo(() => shotBlocks(doc), [doc]);
  // The shot under the pointer lights up its script block; so does the open shot.
  const [hoverShot, setHoverShot] = useState<string | null>(null);
  const [openShot, setOpenShot] = useState<string | null>(null);
  const onHoverRow = useCallback((elementId: string | null) => setHoverShot(elementId ? blocks.get(elementId) ?? null : null), [blocks]);
  const onOpenShot = useCallback((elementId: string) => setOpenShot(blocks.get(elementId) ?? doc.shots.find((x) => x.anchorId === elementId)?.id ?? null), [blocks, doc.shots]);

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
  }, [els, doc.characters, editingCue, detail?.media.other, update]);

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
      n.setSelectionRange(pos, f.to ?? pos);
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
    const nos = sceneNumbers(elsRef.current);
    let scene: string | undefined;
    for (let i = 0; i <= cur.index; i++) scene = nos.get(elsRef.current[i].id) ?? scene;
    const label = `${scene ? `Scene ${scene} · ` : ''}${LABEL[el.type]}`;
    collab.startComment({ field: `el:${el.id}`, label, quote: el.text.slice(cur.start, cur.end), start: cur.start, end: cur.end });
    setSel(null);
  };

  const addShotFromSelection = useCallback((): boolean => {
    const cur = sel;
    const el = cur ? elsRef.current[cur.index] : null;
    if (!cur || !el || !CAN_SHOT.has(el.type)) return false;
    const excerpt = el.text.slice(cur.start, cur.end).trim();
    if (!excerpt) return false;
    const id = newId('sh');
    update((d) => ({ ...d, shots: sortShots([...d.shots, { id, anchorId: el.id, excerpt } as Shot], d.elements) }));
    setSel(null);
    // The shot panel opens, asking for an example.
    setOpenShot(id);
    return true;
  }, [sel, update]);

  /** Change the case of the picked lines, or of what's highlighted in the line you're in. No `kind`: the next one round. */
  const applyCase = useCallback(
    (kind?: TextCase): CaseResult => {
      const all = elsRef.current;
      const b = blockRange();
      const node = nodes.current.get(all[current]?.id ?? '');
      let [start, end] = [0, Infinity];
      let lines: ScriptElement[];
      if (b) lines = all.slice(b[0], b[1] + 1);
      else {
        if (!node || node.selectionEnd <= node.selectionStart) return 'nothing';
        [start, end] = [node.selectionStart, node.selectionEnd];
        lines = [all[current]];
      }
      lines = lines.filter((e) => e.text.slice(start, end).trim());
      if (!lines.length) return 'nothing';
      lines = lines.filter((e) => !UPPER.has(e.type));
      if (!lines.length) return 'capitals';
      const to = kind ?? nextCase(lines.map((e) => e.text.slice(start, end)).join('\n'), lines[0].text.slice(0, start));
      const changed = new Map<string, string>();
      for (const e of lines) {
        const before = e.text.slice(0, start);
        const mid = changeCase(e.text.slice(start, end), to, before);
        const text = before + mid + e.text.slice(end);
        if (text !== e.text) changed.set(e.id, text);
        // Keep the highlight, so another case is one more click.
        if (!b && text !== e.text) {
          pendingFocus.current = { id: e.id, pos: start, to: start + mid.length };
          setSel((cur) => cur && { ...cur, start, end: start + mid.length });
        }
      }
      setSuggest(null);
      if (changed.size) update((d) => ({ ...d, elements: d.elements.map((e) => (changed.has(e.id) ? { ...e, text: changed.get(e.id)! } : e)) }));
      return 'done';
    },
    [blockRange, current, update],
  );

  apiRef.current = {
    changeCase: applyCase,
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

  /** Pick whole lines from `anchor` to `focus`, keeping the keyboard on `focus`. */
  const pickLines = useCallback((anchor: string, focus: string) => {
    setBlock({ anchor, focus });
    setSel(null);
    setSuggest(null);
    const n = nodes.current.get(focus);
    if (n) {
      if (document.activeElement !== n) n.focus();
      n.setSelectionRange(n.selectionEnd, n.selectionEnd);
    }
  }, []);

  const deleteBlock = useCallback(() => {
    const b = blockRange();
    if (!b) return;
    let focusId = '';
    update((d) => {
      const r = removeRange(d, b[0], b[1]);
      focusId = r.focusId;
      return r.doc;
    });
    setBlock(null);
    if (focusId) pendingFocus.current = { id: focusId, pos: 'end' };
  }, [blockRange, update]);

  const onKey = useCallback(
    (e: KeyboardEvent<HTMLTextAreaElement>, index: number) => {
      const t = e.currentTarget;
      const el = elsRef.current[index];
      const mod = e.metaKey || e.ctrlKey;
      const s = suggest && suggest.index === index ? suggest : null;
      const key = e.key.toLowerCase();
      const vertical = e.key === 'ArrowUp' || e.key === 'ArrowDown';

      // Picking whole lines: Shift+Up/Down past the edge of a line, Cmd/Ctrl+A twice.
      const b = blockRange();
      if (e.shiftKey && !mod && !e.altKey && vertical) {
        const up = e.key === 'ArrowUp';
        const els = elsRef.current;
        if (b) {
          e.preventDefault();
          const f = els.findIndex((x) => x.id === blockRef.current!.focus);
          const next = els[f + (up ? -1 : 1)];
          if (next) pickLines(blockRef.current!.anchor, next.id);
          return;
        }
        const atEdge = up ? t.selectionStart === 0 : t.selectionEnd === t.value.length;
        const next = els[index + (up ? -1 : 1)];
        if (atEdge && next) {
          e.preventDefault();
          pickLines(el.id, next.id);
          return;
        }
      }
      if (mod && !e.altKey && key === 'a' && (b || (t.selectionStart === 0 && t.selectionEnd === t.value.length))) {
        e.preventDefault();
        const els = elsRef.current;
        pickLines(els[0].id, els[els.length - 1].id);
        return;
      }
      if (e.key === 'F3' && e.shiftKey && !mod && !e.altKey) {
        e.preventDefault();
        if (!readOnly) applyCase();
        return;
      }
      if (b) {
        if (e.key === 'Escape') {
          e.preventDefault();
          setBlock(null);
          return;
        }
        if (e.key === 'Backspace' || e.key === 'Delete') {
          e.preventDefault();
          if (!readOnly) deleteBlock();
          return;
        }
        // Copy, cut and paste arrive as clipboard events; modifier keys alone change nothing.
        if (mod && (key === 'c' || key === 'x' || key === 'v')) return;
        if (['Shift', 'Control', 'Meta', 'Alt'].includes(e.key)) return;
        setBlock(null);
      }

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
        // Enter before a scene heading makes room above it: the heading keeps its number, shots and schedule.
        if (el.type === 'scene' && !before.trim() && after.trim()) {
          update((d) => ({ ...d, elements: [...d.elements.slice(0, index), { id: newId(), type: 'action', text: '' }, ...d.elements.slice(index)] }));
          pendingFocus.current = { id: el.id, pos: 0 };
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
    [applyCase, blockRange, deleteBlock, pickLines, readOnly, redo, setType, suggest, undo, update],
  );

  /** The line a DOM event came from. */
  const rowOf = (target: EventTarget | null): { index: number; id: string } | null => {
    const row = target instanceof Element ? (target.closest('.sp-row') as HTMLElement | null) : null;
    const id = row?.dataset.id;
    const index = id ? elsRef.current.findIndex((e) => e.id === id) : -1;
    return id && index >= 0 ? { index, id } : null;
  };

  // A copy of picked lines, or of one whole line, carries the element types
  // so a paste in this or another screenplay lays them out the same.
  const onCopy = (e: ClipboardEvent<HTMLDivElement>, cut: boolean) => {
    const b = blockRange();
    let lines: ScriptElement[] | null = null;
    let whole: { index: number; id: string } | null = null;
    if (b) lines = elsRef.current.slice(b[0], b[1] + 1);
    else if (e.target instanceof HTMLTextAreaElement) {
      const t = e.target;
      whole = rowOf(t);
      if (whole && t.value && t.selectionStart === 0 && t.selectionEnd === t.value.length) lines = [elsRef.current[whole.index]];
    }
    if (!lines) return;
    e.preventDefault();
    const clip = toClip(lines);
    e.clipboardData.setData('text/plain', clip.plain);
    e.clipboardData.setData('text/html', clip.html);
    if (!cut || readOnly) return;
    if (b) deleteBlock();
    else if (whole) {
      const id = whole.id;
      update((d) => ({ ...d, elements: d.elements.map((x) => (x.id === id ? { ...x, text: '' } : x)) }));
      pendingFocus.current = { id, pos: 0 };
    }
  };

  const onPaste = (e: ClipboardEvent<HTMLDivElement>) => {
    if (readOnly) return;
    const at = rowOf(e.target);
    if (!at || !(e.target instanceof HTMLTextAreaElement)) return;
    const plain = e.clipboardData.getData('text/plain');
    let clip = fromClip(e.clipboardData.getData('text/html'), plain);
    const b = blockRange();
    if (!clip && !b) return; // ordinary text: let the line take it
    e.preventDefault();
    setSuggest(null);
    setSel(null);
    const t = e.target;
    let focus = null as { id: string; pos: number } | null;
    update((d) => {
      if (b) {
        // Pasting over picked lines replaces them.
        const first = d.elements[b[0]];
        const items = clip ?? (plain ? [{ id: newId(), type: first.type, text: UPPER.has(first.type) ? plain.toUpperCase() : plain }] : []);
        const all = b[0] === 0 && b[1] === d.elements.length - 1;
        const r = removeRange(d, b[0], b[1]);
        if (!items.length) {
          focus = { id: r.focusId, pos: 0 };
          return r.doc;
        }
        const elements = all ? items : [...r.doc.elements.slice(0, b[0]), ...items, ...r.doc.elements.slice(b[0])];
        const last = items[items.length - 1];
        focus = { id: last.id, pos: last.text.length };
        return { ...r.doc, elements };
      }
      const index = d.elements.findIndex((x) => x.id === at.id);
      if (index < 0 || !clip) return d;
      const r = pasteElements(d.elements, index, t.selectionStart, t.selectionEnd, clip);
      focus = r.focus;
      return { ...d, elements: r.elements };
    });
    setBlock(null);
    if (focus) pendingFocus.current = focus;
  };

  // Dragging from one line onto another picks whole lines; so does Shift-click.
  const dragFrom = useRef<string | null>(null);
  useEffect(() => {
    const up = () => (dragFrom.current = null);
    window.addEventListener('mouseup', up);
    return () => window.removeEventListener('mouseup', up);
  }, []);
  const onPageMouseDown = (e: MouseEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const at = rowOf(e.target);
    if (!at) return;
    // Shift-click extends from the picked lines, or from the line you're in.
    const from = blockRef.current?.anchor ?? rowOf(document.activeElement)?.id;
    if (e.shiftKey && from && from !== at.id) {
      e.preventDefault();
      pickLines(from, at.id);
      return;
    }
    setBlock(null);
    dragFrom.current = at.id;
  };
  const onPageMouseOver = (e: MouseEvent<HTMLDivElement>) => {
    if (!dragFrom.current || !(e.buttons & 1)) return;
    const at = rowOf(e.target);
    if (!at) return;
    if (at.id === dragFrom.current) {
      if (blockRef.current) setBlock(null);
      return;
    }
    if (blockRef.current?.focus === at.id) return;
    window.getSelection()?.removeAllRanges();
    pickLines(dragFrom.current, at.id);
  };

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
      <div
        className={`sp-page${picked ? ' picking' : ''}`}
        ref={pageRef}
        onCopy={(e) => onCopy(e, false)}
        onCut={(e) => onCopy(e, true)}
        onPaste={onPaste}
        onMouseDown={onPageMouseDown}
        onMouseOver={onPageMouseOver}
      >
        {els.map((el, i) => (
          <Row
            key={el.id}
            el={el}
            index={i}
            page={pages[i]}
            newPage={i > 0 && pages[i] !== pages[i - 1]}
            sceneNo={scenes.get(el.id)}
            hasShot={anchored.has(el.id)}
            lit={(!!hoverShot && blocks.get(el.id) === hoverShot) || (!!openShot && blocks.get(el.id) === openShot)}
            picked={!!picked && i >= picked[0] && i <= picked[1]}
            onHover={onHoverRow}
            onOpenShot={onOpenShot}
            onText={onText}
            onKey={onKey}
            onFocus={onFocus}
            onSelectText={onSelectText}
            register={register}
          />
        ))}
        {sel && els[sel.index] && (CAN_SHOT.has(els[sel.index].type) || !UPPER.has(els[sel.index].type)) && (
          // The wrapper does the positioning: a button's own transform is
          // replaced while it's pressed (button:active scales it), which made
          // it jump away from the cursor before the click finished.
          <div className="sp-shot-from-sel-at" style={{ top: sel.top }}>
            {!UPPER.has(els[sel.index].type) && <CaseMenu className="sp-shot-from-sel sp-comment-from-sel" onPick={applyCase} />}
            {collab?.canComment && CAN_SHOT.has(els[sel.index].type) && (
              <button className="sp-shot-from-sel sp-comment-from-sel" onMouseDown={(e) => e.preventDefault()} onClick={commentOnSelection} title="Comment on the highlighted text">
                <MessageSquarePlus size={13} /> Comment
              </button>
            )}
            {CAN_SHOT.has(els[sel.index].type) && (
              <button
                className="sp-shot-from-sel"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => addShotFromSelection()}
                title="Make a shot of the highlighted text from an example image or video"
              >
                <Clapperboard size={13} /> Generate shot
              </button>
            )}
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
      {(() => {
        const i = openShot ? doc.shots.findIndex((x) => x.id === openShot) : -1;
        if (i < 0) {
          return (
            <div className="sp-shotpanel-empty">
              <Clapperboard size={28} aria-hidden />
              <b>{doc.shots.length ? 'Open a shot' : 'No shots yet'}</b>
              <p>
                Highlight a line in the script and choose <b>Generate shot</b>.{doc.shots.length ? ' The clapperboard beside a line opens its shot.' : ''}
              </p>
            </div>
          );
        }
        const shot = doc.shots[i];
        return (
          <ShotPanel
            key={shot.id}
            doc={doc}
            detail={detail}
            shot={shot}
            number={i + 1}
            update={update}
            onClose={() => setOpenShot(null)}
            onFocusAnchor={() => focusEl(shot.anchorId, 'end')}
          />
        );
      })()}
    </div>
  );
}
