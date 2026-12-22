// Breakdown tab: what each scene needs on the shoot day. Set, time of day,
// length, cast and known props are read from the script as it is now; the
// writer tags the rest by highlighting words, or accepts what the breakdown
// agent suggests.

import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, ListChecks, Loader2, Plus, Printer, Sparkles, Undo2, X } from 'lucide-react';
import * as api from '../../api/screenplays';
import type { BreakdownState, ScreenplayDoc, TagCategory } from '../../api/screenplays';
import wsManager from '../../api/ws';
import { Alert, EmptyState, errorMessage } from '../ui';
import { useReadOnly } from './access';
import { propNames } from './format';
import { CATEGORIES, CATEGORY_LABEL, addTags, hoursText, pagesText, readPages, removeItem, renameTag, sceneRows, setSceneInfo, type SceneRow } from './production';
import { breakdownHtml, openPrint } from './productionPrint';

interface Props {
  screenplayId: number;
  title: string;
  doc: ScreenplayDoc;
  update: (fn: (d: ScreenplayDoc) => ScreenplayDoc, group?: string) => void;
  undo: () => void;
  canUndo: boolean;
  flush: () => Promise<void>;
  onSchedule: () => void;
}

const busyRun = (s: BreakdownState | undefined) => s?.run?.status === 'queued' || s?.run?.status === 'running';

function useBreakdown(id: number) {
  const qc = useQueryClient();
  const key = useMemo(() => ['sp-breakdown', id], [id]);
  const q = useQuery({ queryKey: key, queryFn: () => api.getBreakdown(id), refetchInterval: (x) => (busyRun(x.state.data as BreakdownState | undefined) ? 3000 : false) });
  useEffect(
    () =>
      wsManager.onMessage((m) => {
        if (m.id === id && m.type === 'sp:breakdown') void qc.invalidateQueries({ queryKey: key });
      }),
    [id, key, qc],
  );
  return { state: q.data, loadError: q.error, set: (s: BreakdownState) => qc.setQueryData(key, s) };
}

/** A number typed freely and read when you leave the box; emptied goes back to the estimate. */
export function LooseInput({ value, read, onSet, label, readOnly, placeholder }: { value: string; read: (s: string) => number | null; onSet: (n: number | undefined) => void; label: string; readOnly?: boolean; placeholder?: string }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  const done = () => {
    if (text.trim() === value) return;
    if (!text.trim()) onSet(undefined);
    else {
      const n = read(text);
      if (n != null) onSet(n);
    }
    setText(value);
  };
  return <input value={text} aria-label={label} title={label} readOnly={readOnly} placeholder={placeholder} onChange={(e) => setText(e.target.value)} onBlur={done} onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()} />;
}

/** The scene's text with what's tagged marked in it. */
function ScriptText({ row, words, onSelect }: { row: SceneRow; words: string[]; onSelect: (text: string) => void }) {
  const re = useMemo(() => {
    const list = [...new Set(words.map((w) => w.trim()).filter((w) => w.length > 1))].sort((a, b) => b.length - a.length);
    return list.length ? new RegExp(`(?<![\\p{L}\\p{N}])(${list.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})(?![\\p{L}\\p{N}])`, 'giu') : null;
  }, [words]);
  const box = useRef<HTMLDivElement | null>(null);
  const read = () => {
    const s = window.getSelection();
    const t = s && box.current?.contains(s.anchorNode) && box.current.contains(s.focusNode) ? s.toString().replace(/\s+/g, ' ').trim() : '';
    onSelect(t.slice(0, 120));
  };
  return (
    <div className="sp-bd-script" ref={box} onMouseUp={read} onKeyUp={read} onTouchEnd={() => window.setTimeout(read, 0)} tabIndex={0} aria-label="Scene text">
      <p className="scene">{row.heading}</p>
      {row.lines.filter((l) => l.text.trim()).map((l) => (
        <p key={l.id} className={l.type}>
          {re ? l.text.split(re).map((part, i) => (i % 2 ? <mark key={i}>{part}</mark> : part)) : l.text}
        </p>
      ))}
    </div>
  );
}

export function BreakdownTab({ screenplayId, title, doc, update, undo, canUndo, flush, onSchedule }: Props) {
  const readOnly = useReadOnly();
  const rows = useMemo(() => sceneRows(doc), [doc]);
  const { state, loadError, set } = useBreakdown(screenplayId);
  const [view, setView] = useState<'scenes' | 'items'>('scenes');
  const [openId, setOpenId] = useState<string | null>(null);
  const [picked, setPicked] = useState('');
  const [addCat, setAddCat] = useState<TagCategory>('props');
  const [addName, setAddName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const row = rows.find((r) => r.id === openId) ?? rows[0];
  useEffect(() => setPicked(''), [row?.id]);

  const suggestions = useMemo(() => {
    const m = new Map<string, BreakdownState['suggestions']>();
    for (const s of state?.suggestions ?? []) m.set(s.sceneId, [...(m.get(s.sceneId) ?? []), s]);
    return m;
  }, [state]);
  const summaries = useMemo(() => new Map((state?.scenes ?? []).filter((s) => s.summary).map((s) => [s.sceneId, s.summary])), [state]);
  const read = new Map((state?.scenes ?? []).map((s) => [s.sceneId, s.stale]));
  const toRead = rows.filter((r) => read.get(r.id) !== false).length;
  const busy = busyRun(state);

  if (!rows.length) return <EmptyState title="No scenes yet">Add a scene heading (INT. or EXT.) in the Script tab and it shows up here.</EmptyState>;

  const start = async (all: boolean) => {
    setError(null);
    try {
      await flush();
      set(await api.startBreakdown(screenplayId, all));
    } catch (e) {
      setError(errorMessage(e));
    }
  };
  const answer = async (list: BreakdownState['suggestions'], accepted: boolean) => {
    if (!list.length) return;
    setError(null);
    if (accepted) update((d) => addTags(d, list.map((s) => ({ scene: s.sceneId, cat: s.cat, name: s.name }))));
    try {
      set(await api.answerSuggestions(screenplayId, list.map((s) => s.id), accepted));
    } catch (e) {
      setError(errorMessage(e));
    }
  };
  const all = state?.suggestions ?? [];
  const acceptAll = () => {
    if (!window.confirm(`Add all ${all.length} suggestions to their scenes? You can undo this or take any of them out again.`)) return;
    void answer(all, true);
  };
  const tag = (cat: TagCategory, name: string) => {
    if (!row || !name.trim()) return;
    update((d) => addTags(d, [{ scene: row.id, cat, name }]));
    setPicked('');
    window.getSelection()?.removeAllRanges();
  };
  const mine = row ? suggestions.get(row.id) ?? [] : [];
  const summary = row ? summaries.get(row.id) : undefined;
  const words = row
    ? [
        ...row.items.map((i) => i.name),
        ...row.items.filter((i) => i.cat === 'cast').map((i) => i.name.split(/\s+/)[0]),
        ...(doc.props ?? []).filter((p) => row.items.some((i) => i.cat === 'props' && i.name === p.name.trim())).flatMap(propNames),
        ...mine.map((s) => s.quote),
      ]
    : [];

  return (
    <div className="sp-bd">
      <div className="sp-toolbar">
        <div className="sp-seg" role="group" aria-label="View">
          <button className={view === 'scenes' ? 'on' : ''} aria-pressed={view === 'scenes'} onClick={() => setView('scenes')}>By scene</button>
          <button className={view === 'items' ? 'on' : ''} aria-pressed={view === 'items'} onClick={() => setView('items')}>Everything needed</button>
        </div>
        {!readOnly && (
          <button className="btn btn-sm" disabled={busy} onClick={() => void start(toRead === 0)} title="Your local model reads the script and suggests what each scene needs. Scenes that haven’t changed are skipped.">
            {busy ? <Loader2 size={14} className="spin" /> : <Sparkles size={14} />} {toRead === 0 ? 'Read every scene again' : toRead === rows.length ? 'Suggest what’s needed' : `Read ${toRead} new or changed scene${toRead === 1 ? '' : 's'}`}
          </button>
        )}
        {!readOnly && all.length > 0 && (
          <button className="btn btn-sm" onClick={acceptAll}>
            <Check size={14} /> Accept all {all.length}
          </button>
        )}
        {!readOnly && (
          <button className="icon-btn" onClick={undo} disabled={!canUndo} title="Undo" aria-label="Undo"><Undo2 size={15} /></button>
        )}
        {state?.run && state.run.status !== 'failed' && <span className="sp-mini-status" role="status">{state.run.progress}</span>}
        <span className="sp-grow" />
        <button className="btn btn-sm" onClick={() => !openPrint(breakdownHtml(title, rows)) && setError('Allow pop-ups for DeadChat to print or save a PDF.')}>
          <Printer size={14} /> Print
        </button>
        <button className="btn btn-sm" onClick={onSchedule}>
          <ListChecks size={14} /> Schedule
        </button>
      </div>
      {error && <Alert onClose={() => setError(null)}>{error}</Alert>}
      {loadError && <Alert>{errorMessage(loadError)}</Alert>}
      {state?.run?.status === 'failed' && <Alert>The breakdown stopped: {state.run.error}. Scenes it had finished are kept.</Alert>}

      {view === 'items' ? (
        <ItemsView
          rows={rows}
          readOnly={readOnly}
          onRename={(cat, from, to) => update((d) => renameTag(d, cat, from, to))}
          onScene={(id) => {
            setOpenId(id);
            setView('scenes');
          }}
        />
      ) : (
        row && (
          <div className="sp-bd-body">
            <nav className="sp-bd-list" aria-label="Scenes">
              {rows.map((r) => (
                <button key={r.id} className={`sp-strip ${stripClass(r)}${r.id === row.id ? ' on' : ''}`} aria-current={r.id === row.id} onClick={() => setOpenId(r.id)}>
                  <b>{r.no}</b>
                  <span className="sp-strip-main">{r.heading}</span>
                  {suggestions.has(r.id) && <span className="sp-strip-new" title="Suggestions waiting">{suggestions.get(r.id)!.length}</span>}
                  <span className="sp-strip-len">{pagesText(r.eighths)}</span>
                </button>
              ))}
            </nav>
            <ScriptText row={row} words={words} onSelect={setPicked} />
            <div className="sp-bd-side">
              {!readOnly && (
                <div className="sp-bd-tagbar">
                  {picked ? (
                    <>
                      <span>Tag “{picked}” as</span>
                      <div className="sp-bd-cats">
                        {CATEGORIES.filter((c) => c !== 'notes').map((c) => (
                          <button key={c} className="btn btn-sm" onMouseDown={(e) => e.preventDefault()} onClick={() => tag(c, picked)}>{CATEGORY_LABEL[c]}</button>
                        ))}
                      </div>
                    </>
                  ) : (
                    <span className="field-hint">Highlight words in the scene to tag them.</span>
                  )}
                </div>
              )}
              <div className="sp-bd-facts">
                <label>
                  <span>Pages</span>
                  <LooseInput value={pagesText(row.eighths)} read={readPages} label="Length in pages and eighths. Clear it to measure from the script." readOnly={readOnly} onSet={(n) => update((d) => setSceneInfo(d, row.id, { eighths: n }))} />
                </label>
                <label>
                  <span>Minutes to shoot</span>
                  <LooseInput value={String(row.minutes)} read={(s) => (Number(s) >= 1 && Number(s) <= 6000 ? Math.round(Number(s)) : null)} label="Minutes to shoot. Clear it to use the estimate." readOnly={readOnly} onSet={(n) => update((d) => setSceneInfo(d, row.id, { minutes: n }))} />
                </label>
                <span className="field-hint">
                  {row.timed === 'you' ? `${hoursText(row.minutes)}, set by you` : row.timed === 'shots' ? `Estimated from its ${row.shots.length} shot${row.shots.length === 1 ? '' : 's'}` : 'Estimated from its length'}
                </span>
              </div>
              <textarea
                className="sp-bd-synopsis"
                rows={2}
                value={row.synopsis}
                readOnly={readOnly}
                aria-label="One-line summary"
                placeholder="One-line summary for the schedule"
                onChange={(e) => update((d) => setSceneInfo(d, row.id, { synopsis: e.target.value }), `synopsis:${row.id}`)}
              />
              {!readOnly && summary && !row.synopsis && (
                <div className="sp-bd-suggest">
                  <span className="sp-grow">{summary}</span>
                  <button className="btn btn-sm" onClick={() => update((d) => setSceneInfo(d, row.id, { synopsis: summary }))}>Use</button>
                </div>
              )}
              {mine.length > 0 && (
                <section>
                  <h3 className="sp-h3">Suggested</h3>
                  {mine.map((s) => (
                    <div key={s.id} className="sp-bd-suggest">
                      <span className="sp-grow">
                        <b>{s.name}</b> <small>{CATEGORY_LABEL[s.cat]} · “{s.quote}”</small>
                      </span>
                      {!readOnly && (
                        <>
                          <button className="icon-btn" title={`Accept ${s.name}`} aria-label={`Accept ${s.name}`} onClick={() => void answer([s], true)}><Check size={14} /></button>
                          <button className="icon-btn" title={`Dismiss ${s.name}. It won’t be suggested for this scene again.`} aria-label={`Dismiss ${s.name}`} onClick={() => void answer([s], false)}><X size={14} /></button>
                        </>
                      )}
                    </div>
                  ))}
                  {!readOnly && mine.length > 1 && <button className="btn btn-sm" onClick={() => void answer(mine, true)}>Accept these {mine.length}</button>}
                </section>
              )}
              {CATEGORIES.map((c) => {
                const items = row.items.filter((i) => i.cat === c);
                return items.length ? (
                  <section key={c}>
                    <h3 className="sp-h3">{CATEGORY_LABEL[c]}</h3>
                    <div className="sp-bd-chips">
                      {items.map((i) => (
                        <span key={i.name} className="sp-bd-chip" title={i.tagId ? 'Tagged' : 'Found in the script'}>
                          {i.name}
                          {!readOnly && <button aria-label={`Take ${i.name} out of this scene`} title="Take out of this scene" onClick={() => update((d) => removeItem(d, row.id, i))}><X size={11} /></button>}
                        </span>
                      ))}
                    </div>
                  </section>
                ) : null;
              })}
              {!readOnly && (
                <form
                  className="sp-bd-add"
                  onSubmit={(e) => {
                    e.preventDefault();
                    tag(addCat, addName);
                    setAddName('');
                  }}
                >
                  <select value={addCat} onChange={(e) => setAddCat(e.target.value as TagCategory)} aria-label="Category">
                    {CATEGORIES.map((c) => <option key={c} value={c}>{CATEGORY_LABEL[c]}</option>)}
                  </select>
                  <input value={addName} onChange={(e) => setAddName(e.target.value)} placeholder="Add something that isn’t in the text" aria-label="Name" />
                  <button className="btn btn-sm" disabled={!addName.trim()} aria-label="Add"><Plus size={14} /></button>
                </form>
              )}
            </div>
          </div>
        )
      )}
    </div>
  );
}

/** Usual stripboard colours: white and yellow by day, blue and green by night, pink at dawn and dusk. */
export function stripClass(r: Pick<SceneRow, 'place' | 'part'>): string {
  return r.part === 'twilight' ? 'twilight' : `${r.place === 'INT' ? 'int' : 'ext'}-${r.part}`;
}

function ItemsView({ rows, readOnly, onRename, onScene }: { rows: SceneRow[]; readOnly: boolean; onRename: (cat: TagCategory, from: string, to: string) => void; onScene: (id: string) => void }) {
  const groups = CATEGORIES.map((cat) => {
    const m = new Map<string, { name: string; scenes: SceneRow[]; tagged: boolean }>();
    for (const r of rows)
      for (const i of r.items) {
        if (i.cat !== cat) continue;
        const k = i.name.toUpperCase();
        const cur = m.get(k) ?? { name: i.name, scenes: [], tagged: true };
        cur.scenes.push(r);
        // Only what's tagged everywhere can be renamed here; the rest is named by the script.
        if (!i.tagId) cur.tagged = false;
        m.set(k, cur);
      }
    return { cat, items: [...m.values()].sort((a, b) => b.scenes.length - a.scenes.length || a.name.localeCompare(b.name)) };
  }).filter((g) => g.items.length);
  if (!groups.length) return <EmptyState title="Nothing tagged yet">Cast appears once characters speak. Tag the rest scene by scene, or let the model suggest it.</EmptyState>;
  return (
    <div className="sp-bd-items">
      {!readOnly && <p className="field-hint">Rename an item to change it in every scene. Give it another item’s name to merge the two.</p>}
      {groups.map((g) => (
        <section key={g.cat}>
          <h3 className="sp-h3">{CATEGORY_LABEL[g.cat]} · {g.items.length}</h3>
          {g.items.map((i) => (
            <div key={i.name} className="sp-bd-item">
              {i.tagged && !readOnly ? (
                <input
                  defaultValue={i.name}
                  aria-label={`Name of ${i.name}`}
                  onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
                  onBlur={(e) => {
                    const to = e.target.value.trim();
                    if (to && to !== i.name) onRename(g.cat, i.name, to);
                    else e.target.value = i.name;
                  }}
                />
              ) : (
                <span>{i.name}</span>
              )}
              <span className="sp-bd-nos">
                {i.scenes.map((s) => <button key={s.id} className="link-btn" title={s.heading} onClick={() => onScene(s.id)}>{s.no}</button>)}
              </span>
            </div>
          ))}
        </section>
      ))}
    </div>
  );
}
