// Schedule tab: a stripboard of shoot days beside the scenes not placed yet,
// each cast member's work days, and dates people can't work. Strips are read
// from the script, so rewriting a scene changes its length, cast and warnings
// here straight away.

import { useMemo, useState, type DragEvent, type ReactNode } from 'react';
import { AlertTriangle, ChevronDown, ChevronUp, Clapperboard, Plus, Printer, Trash2, Undo2, Wand2 } from 'lucide-react';
import type { Detail, Production, ScreenplayDoc, Shot } from '../../api/screenplays';
import { exampleMeta } from '../../api/screenplays';
import { Alert, EmptyState } from '../ui';
import { useReadOnly } from './access';
import { LooseInput, stripClass } from './BreakdownTab';
import { newId } from './format';
import { SpImage } from './media';
import { DEFAULTS, addDay, autoSchedule, castList, dateText, hoursText, limits, moveStrip, pagesText, readPages, removeDay, sceneRows, schedule, setSceneInfo, shiftDay, workDays, type DayRow, type SceneRow } from './production';
import { openPrint, scheduleHtml, workDaysHtml } from './productionPrint';

interface Props {
  title: string;
  doc: ScreenplayDoc;
  detail?: Detail;
  update: (fn: (d: ScreenplayDoc) => ScreenplayDoc, group?: string) => void;
  undo: () => void;
  canUndo: boolean;
}

const WEEK = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

const readMinutes = (s: string) => (Number(s) >= 1 && Number(s) <= 6000 ? Math.round(Number(s)) : null);

/** The picture of a scene's first shot that has one. */
function thumbOf(shots: Shot[], detail?: Detail): number | null {
  for (const s of shots) {
    const example = detail?.media.other.find((m) => m.id === s.example);
    const still = example?.media_id && exampleMeta(example)?.kind !== 'video' ? example.media_id : null;
    const frame = detail?.media.lastReady[`frame:${s.id}`]?.media_id ?? null;
    const pick = s.pick === 'example' ? still ?? frame : frame ?? still;
    if (pick) return pick;
  }
  return null;
}

export function ScheduleTab({ title, doc, detail, update, undo, canUndo }: Props) {
  const readOnly = useReadOnly();
  const p = doc.production;
  const rows = useMemo(() => sceneRows(doc), [doc]);
  const plan = useMemo(() => schedule(rows, p), [rows, p]);
  const [view, setView] = useState<'board' | 'cast'>('board');
  const [error, setError] = useState<string | null>(null);
  const [drag, setDrag] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);

  if (!rows.length) return <EmptyState title="No scenes to schedule yet">Add a scene heading (INT. or EXT.) in the Script tab and it shows up here.</EmptyState>;

  const setP = (patch: Partial<Production>, group?: string) => update((d) => ({ ...d, production: { ...d.production, ...patch } }), group);
  const max = limits(p);
  const total = rows.reduce((n, r) => n + r.eighths, 0);
  const off = p?.daysOff ?? DEFAULTS.daysOff;
  const untimed = rows.filter((r) => r.minutes == null).length;
  const flags = plan.days.reduce((n, d) => n + d.flags.length, 0);

  const auto = () => {
    if (plan.days.length && !window.confirm('Rebuild the whole schedule? Your days, their notes and the order of scenes are replaced. You can undo this.')) return;
    setP(autoSchedule(rows, max));
  };
  const print = (html: string) => {
    if (!openPrint(html)) setError('Allow pop-ups for DeadChat to print or save a PDF.');
  };

  // Drop on a strip to go before it, or on a day (or the unplaced list) to go last.
  const dropZone = (key: string, day: string | null, before: string | null) =>
    readOnly
      ? {}
      : {
          onDragOver: (e: DragEvent) => {
            if (!drag) return;
            e.preventDefault();
            e.stopPropagation();
            if (over !== key) setOver(key);
          },
          onDrop: (e: DragEvent) => {
            if (!drag) return;
            e.preventDefault();
            e.stopPropagation();
            const id = drag;
            setDrag(null);
            setOver(null);
            update((d) => moveStrip(d, id, day, before));
          },
        };

  const strip = (r: SceneRow, day: DayRow | null) => {
    const thumb = thumbOf(r.shots, detail);
    return (
      <div
        key={r.id}
        className={`sp-strip ${stripClass(r)}${drag === r.id ? ' dragging' : ''}${over === `s:${r.id}` ? ' over' : ''}`}
        draggable={!readOnly}
        onDragStart={(e) => {
          e.dataTransfer.effectAllowed = 'move';
          e.dataTransfer.setData('text/plain', r.heading);
          setDrag(r.id);
        }}
        onDragEnd={() => {
          setDrag(null);
          setOver(null);
        }}
        {...(day ? dropZone(`s:${r.id}`, day.id, r.id) : {})}
      >
        <b>{r.no}</b>
        {thumb && <span className="sp-strip-thumb"><SpImage mediaId={thumb} /></span>}
        <span className="sp-strip-main">
          {r.heading}
          <small>{[r.synopsis, r.cast.join(', ')].filter(Boolean).join(' · ')}</small>
        </span>
        <span className="sp-strip-len" title="Pages">{pagesText(r.eighths)}</span>
        {/* Selecting text in the box mustn't pick up the strip. */}
        <label
          className={`sp-strip-min${r.minutes == null && !readOnly ? ' missing' : ''}`}
          draggable
          onDragStart={(e) => {
            e.preventDefault();
            e.stopPropagation();
          }}
        >
          <LooseInput
            value={r.minutes == null ? '' : String(r.minutes)}
            read={readMinutes}
            label={`Minutes to shoot scene ${r.no}${r.minutes == null ? ' (needs a value)' : ''}`}
            readOnly={readOnly}
            onSet={(n) => update((d) => setSceneInfo(d, r.id, { minutes: n }))}
          />
          min
        </label>
        {!readOnly && (
          <select value={day?.id ?? ''} aria-label={`Shoot day for scene ${r.no}`} title="Move to another day" onChange={(e) => update((d) => moveStrip(d, r.id, e.target.value || null))}>
            <option value="">Not placed</option>
            {plan.days.map((d) => <option key={d.id} value={d.id}>Day {d.n}</option>)}
          </select>
        )}
      </div>
    );
  };

  return (
    <div className="sp-sched">
      <div className="sp-toolbar">
        <div className="sp-seg" role="group" aria-label="View">
          <button className={view === 'board' ? 'on' : ''} aria-pressed={view === 'board'} onClick={() => setView('board')}>Shoot days</button>
          <button className={view === 'cast' ? 'on' : ''} aria-pressed={view === 'cast'} onClick={() => setView('cast')}>Cast days</button>
        </div>
        {!readOnly && (
          <>
            <button className="btn btn-sm" onClick={auto} title="Groups scenes by location, day work before night work, and fills days up to your limits">
              <Wand2 size={14} /> {plan.days.length ? 'Rebuild schedule' : 'Build schedule'}
            </button>
            <button className="btn btn-sm" onClick={() => update(addDay)}><Plus size={14} /> Day</button>
          </>
        )}
        {!readOnly && (
          <button className="icon-btn" onClick={undo} disabled={!canUndo} title="Undo" aria-label="Undo"><Undo2 size={15} /></button>
        )}
        <span className="sp-mini-status">
          {pagesText(total)} pages · {rows.length} scene{rows.length === 1 ? '' : 's'} · {plan.days.length} day{plan.days.length === 1 ? '' : 's'}
          {untimed > 0 && ` · ${untimed} without minutes`}
          {flags > 0 && <span className="sp-sched-warn"><AlertTriangle size={12} /> {flags} to check</span>}
        </span>
        <span className="sp-grow" />
        <button className="btn btn-sm" disabled={!plan.days.length} onClick={() => print(scheduleHtml(title, plan))}><Printer size={14} /> Schedule</button>
        <button className="btn btn-sm" disabled={!plan.days.length} onClick={() => print(workDaysHtml(title, plan.days))}><Printer size={14} /> Cast days</button>
      </div>
      {error && <Alert onClose={() => setError(null)}>{error}</Alert>}

      <div className="sp-sched-rules">
        <label>First day <input type="date" value={p?.start ?? ''} readOnly={readOnly} onChange={(e) => !readOnly && setP({ start: e.target.value || undefined })} /></label>
        <label>Pages a day <LooseInput value={pagesText(max.maxEighths)} read={readPages} label="Most pages in a day" readOnly={readOnly} onSet={(n) => setP({ maxEighths: n })} /></label>
        <label>Hours a day <LooseInput value={String(max.maxMinutes / 60)} read={(s) => (Number(s) >= 1 && Number(s) <= 24 ? Number(s) : null)} label="Most hours of shooting in a day" readOnly={readOnly} onSet={(n) => setP({ maxHours: n })} /></label>
        <span className="sp-sched-week" role="group" aria-label="Days off">
          Days off
          {WEEK.map((w, i) => (
            <button key={w} disabled={readOnly} aria-pressed={off.includes(i)} className={off.includes(i) ? 'on' : ''} onClick={() => setP({ daysOff: off.includes(i) ? off.filter((x) => x !== i) : [...off, i].sort() })}>{w}</button>
          ))}
        </span>
      </div>

      {view === 'cast' ? (
        <CastDays rows={rows} days={plan.days} away={p?.away ?? []} readOnly={readOnly} setAway={(away, group) => setP({ away }, group)} />
      ) : (
        <div className="sp-sched-board">
          <section className={`sp-sched-pool${over === 'pool' ? ' over' : ''}`} {...dropZone('pool', null, null)}>
            <h3 className="sp-h3">Not placed · {plan.unscheduled.length}</h3>
            {plan.unscheduled.length ? plan.unscheduled.map((r) => strip(r, null)) : <p className="field-hint">Every scene has a day. New scenes you write show up here.</p>}
          </section>
          <div className="sp-sched-days">
            {!plan.days.length && (
              <EmptyState title="No shoot days yet">
                {readOnly ? 'Nobody has scheduled this screenplay yet.' : 'Build a first schedule from the script, or add days and drag scenes onto them.'}
              </EmptyState>
            )}
            {plan.days.map((d, i) => (
              <section key={d.id} className={`sp-day${over === `d:${d.id}` ? ' over' : ''}`} {...dropZone(`d:${d.id}`, d.id, null)}>
                <header>
                  <strong>Day {d.n}</strong>
                  {d.date && <span>{dateText(d.date)}</span>}
                  <span className="sp-day-sum">{pagesText(d.eighths)} pages{d.minutes > 0 && ` · ${hoursText(d.minutes)}`}{d.untimed > 0 && ` · ${d.untimed} without minutes`}</span>
                  <input
                    className="sp-day-note"
                    value={d.note}
                    readOnly={readOnly}
                    placeholder={readOnly ? '' : 'Note for the day'}
                    aria-label={`Note for day ${d.n}`}
                    onChange={(e) => setP({ days: (p?.days ?? []).map((x) => (x.id === d.id ? { ...x, note: e.target.value } : x)) }, `daynote:${d.id}`)}
                  />
                  {!readOnly && (
                    <>
                      <input
                        type="date"
                        value={(p?.days ?? []).find((x) => x.id === d.id)?.date ?? ''}
                        title="Pin this day to a date. Later days follow on from it."
                        aria-label={`Date for day ${d.n}`}
                        onChange={(e) => setP({ days: (p?.days ?? []).map((x) => (x.id === d.id ? { ...x, date: e.target.value || undefined } : x)) })}
                      />
                      <button className="icon-btn" disabled={i === 0} aria-label={`Move day ${d.n} earlier`} title="Move earlier" onClick={() => update((x) => shiftDay(x, d.id, -1))}><ChevronUp size={14} /></button>
                      <button className="icon-btn" disabled={i === plan.days.length - 1} aria-label={`Move day ${d.n} later`} title="Move later" onClick={() => update((x) => shiftDay(x, d.id, 1))}><ChevronDown size={14} /></button>
                      <button className="icon-btn" aria-label={`Remove day ${d.n}`} title="Remove this day. Its scenes go back to Not placed." onClick={() => update((x) => removeDay(x, d.id))}><Trash2 size={14} /></button>
                    </>
                  )}
                </header>
                {d.flags.map((f) => <p key={f.text} className="sp-sched-warn"><AlertTriangle size={12} /> {f.text}</p>)}
                {d.scenes.map((r) => strip(r, d))}
                {!d.scenes.length && <p className="sp-day-empty"><Clapperboard size={13} /> {readOnly ? 'No scenes' : 'Drag scenes here'}</p>}
              </section>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

const CODE_TITLE = { SW: 'Starts work', W: 'Works', WF: 'Finishes work', SWF: 'Starts and finishes', H: 'On hold', '': '' };

function CastDays({ rows, days, away, readOnly, setAway }: { rows: SceneRow[]; days: DayRow[]; away: NonNullable<Production['away']>; readOnly: boolean; setAway: (a: NonNullable<Production['away']>, group?: string) => void }) {
  const work = workDays(days);
  const cast = castList(rows);
  const patch = (id: string, x: Partial<(typeof away)[number]>) => setAway(away.map((a) => (a.id === id ? { ...a, ...x } : a)));
  const isAway = (name: string, d: DayRow) => !!d.date && away.some((a) => a.who.toUpperCase() === name && a.from && a.to && d.date! >= a.from && d.date! <= a.to);
  let table: ReactNode = <EmptyState title="Nothing scheduled yet">Put scenes on days and each cast member’s work days show up here.</EmptyState>;
  if (work.length) {
    table = (
      <div className="sp-dood">
        <table>
          <thead>
            <tr>
              <th scope="col">Cast</th>
              {days.map((d) => <th key={d.id} scope="col">{d.n}{d.date && <small>{dateText(d.date, { day: 'numeric', month: 'short' })}</small>}</th>)}
              <th scope="col">Work</th>
              <th scope="col">Hold</th>
            </tr>
          </thead>
          <tbody>
            {work.map((w) => (
              <tr key={w.name}>
                <th scope="row">{w.name}</th>
                {w.codes.map((c, i) => {
                  const clash = !!c && c !== 'H' && isAway(w.name, days[i]);
                  return <td key={days[i].id} className={`${c ? (c === 'H' ? 'hold' : 'work') : ''}${clash ? ' clash' : ''}`} title={clash ? 'Not available on this date' : CODE_TITLE[c]}>{c}</td>;
                })}
                <td>{w.work}</td>
                <td>{w.hold}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="field-hint">SW starts work · W works · WF finishes · SWF starts and finishes the same day · H on hold between work days</p>
      </div>
    );
  }
  return (
    <div className="sp-cast-days">
      {table}
      <section className="sp-away">
        <h3 className="sp-h3">Not available</h3>
        {away.map((a) => (
          <div key={a.id} className="sp-away-row">
            <select value={a.who} disabled={readOnly} aria-label="Who" onChange={(e) => patch(a.id, { who: e.target.value })}>
              {[...new Set([a.who, ...cast])].map((c) => <option key={c}>{c}</option>)}
            </select>
            <input type="date" value={a.from} readOnly={readOnly} aria-label="From" onChange={(e) => !readOnly && patch(a.id, { from: e.target.value, ...(!a.to || a.to < e.target.value ? { to: e.target.value } : {}) })} />
            to
            <input type="date" value={a.to} min={a.from || undefined} readOnly={readOnly} aria-label="To" onChange={(e) => !readOnly && patch(a.id, { to: e.target.value })} />
            {!readOnly && <button className="icon-btn" aria-label={`Remove dates for ${a.who}`} onClick={() => setAway(away.filter((x) => x.id !== a.id))}><Trash2 size={14} /></button>}
          </div>
        ))}
        {!readOnly && cast.length > 0 && <button className="btn btn-sm" onClick={() => setAway([...away, { id: newId('w'), who: cast[0], from: '', to: '' }])}><Plus size={14} /> Dates someone can’t work</button>}
        {!days.some((d) => d.date) && <p className="field-hint">Set the first day above to check these against the schedule.</p>}
      </section>
    </div>
  );
}
