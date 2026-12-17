// The shot panel: opens beside the script for the shot being made. The writer
// gives it an example (dropped or uploaded image or video, or a web link);
// ShotVL reads every shot value from it. Untouched, the shot is the example.
// Change a value, or swap in the film's own cast and props, and a new frame is
// drawn with the example as its reference.

import { useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import { AlertTriangle, ChevronDown, Clapperboard, Video, Film, Image as ImageIcon, Link2, Loader2, RotateCcw, Sparkles, Trash2, Upload, X } from 'lucide-react';
import * as api from '../../api/screenplays';
import type { Detail, ScreenplayDoc, Shot, ShotSwap } from '../../api/screenplays';
import { SETUP_FIELDS, typeFromSetup, type SetupField, type ShotSetup } from './cinema';
import { useScreenplayActions } from './actions';
import { useReadOnly } from './access';
import { SpImage, useBlobUrl } from './media';
import { msg } from './finds';

const FIELDS = Object.keys(SETUP_FIELDS) as SetupField[];
const ACCEPT = 'image/png,image/jpeg,image/webp,image/gif,video/mp4,video/webm,video/quicktime';

/** Values that differ from ShotVL's read. */
export function changedFields(read: ShotSetup | undefined, setup: ShotSetup | undefined): SetupField[] {
  return FIELDS.filter((f) => !!setup?.[f] && setup[f] !== read?.[f]);
}

/** The swaps that are on and name someone or something ShotVL saw. */
export function activeSwaps(swap: ShotSwap | undefined, detected: api.Detected | undefined, doc: Pick<ScreenplayDoc, 'characters' | 'props'>): Array<{ from: string; id: string }> {
  if (!swap?.on) return [];
  const people = Object.entries(swap.people ?? {}).filter(([from, id]) => detected?.people.includes(from) && doc.characters.some((c) => c.id === id));
  const objects = Object.entries(swap.objects ?? {}).filter(([from, id]) => detected?.objects.includes(from) && (doc.props ?? []).some((p) => p.id === id));
  return [...people, ...objects].map(([from, id]) => ({ from, id })).sort((a, b) => a.from.localeCompare(b.from));
}

/** Does the frame show these values and swaps? */
export function frameMatches(gen: api.GeneratedMeta | null, exampleId: number | undefined, setup: ShotSetup | undefined, swaps: Array<{ from: string; id: string }>): boolean {
  if (!gen || gen.example !== exampleId) return false;
  const norm = (s: ShotSetup | undefined) => FIELDS.map((f) => s?.[f] ?? '').join('|');
  const have = gen.swaps.map((s) => ({ from: s.from, id: s.id })).sort((a, b) => a.from.localeCompare(b.from));
  return norm(gen.setup) === norm(setup) && JSON.stringify(have) === JSON.stringify(swaps);
}

export function ShotPanel({
  doc,
  detail,
  shot,
  number,
  update,
  onClose,
  onFocusAnchor,
}: {
  doc: ScreenplayDoc;
  detail?: Detail;
  shot: Shot;
  number: number;
  update: (fn: (d: ScreenplayDoc) => ScreenplayDoc, group?: string, opts?: { history?: boolean }) => void;
  onClose: () => void;
  onFocusAnchor: () => void;
}) {
  const { screenplayId, flush, setDetail } = useScreenplayActions();
  const readOnly = useReadOnly();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const patch = (p: Partial<Shot>, group?: string, opts?: { history?: boolean }) =>
    update((d) => ({ ...d, shots: d.shots.map((s) => (s.id === shot.id ? { ...s, ...p } : s)) }), group, opts);

  const example = shot.example ? detail?.media.other.find((m) => m.id === shot.example) : undefined;
  const meta = api.exampleMeta(example);
  const read = meta?.analysis;
  const frame = detail?.media.latest[`frame:${shot.id}`];
  const shown = frame?.status === 'ready' ? frame : detail?.media.lastReady[`frame:${shot.id}`];
  const gen = api.generatedMeta(frame);
  // The frame animated with the camera move, when the shot has one.
  const clipRow = detail?.media.latest[`clip:${shot.id}`];
  const clip = clipRow && api.clipMeta(clipRow)?.frame === shown?.id ? clipRow : undefined;
  const clipReady = clip?.status === 'ready' && clip.media_id ? clip : undefined;
  const cm = api.clipMeta(clip);
  const lastCheck = cm?.checks?.[cm.checks.length - 1];
  const rejected = lastCheck
    ? `ShotVL rejected try ${lastCheck.attempt}: ${lastCheck.wrong.map((w) => `${SETUP_FIELDS[w.field].label.toLowerCase()} looked like ${w.got?.toLowerCase() ?? 'nothing clear'}, not ${w.want.toLowerCase()}`).join('; ')}`
    : null;
  const clipStatus =
    cm?.stage === 'checking' ? `ShotVL is checking the ${clip?.label?.toLowerCase()} move…` : `Animating the ${clip?.label?.toLowerCase()} move${(cm?.attempt ?? 1) > 1 ? ` (try ${cm!.attempt} of 3)` : ''}…`;
  const setup = shot.setup ?? read;
  const changed = changedFields(read, setup);
  const swaps = useMemo(() => activeSwaps(shot.swap, meta?.detected, doc), [shot.swap, meta?.detected, doc]);
  const current = frameMatches(gen, shot.example, setup, swaps);
  const untouched = changed.every((f) => f === 'movement') && !swaps.length;
  const pick = shot.pick;
  // Settings stay open until an image is picked; after that they fold under the arrow.
  const [open, setOpen] = useState(!pick);
  useEffect(() => setOpen(!shot.pick), [shot.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const choose = (k: 'example' | 'generated') => {
    patch({ pick: k }, `shot:${shot.id}:pick`);
    setOpen(false);
  };

  // ShotVL's read arrives: it becomes the shot's values (the writer changes them from there).
  useEffect(() => {
    if (read && !shot.setup && example?.status === 'ready') patch({ setup: read }, `shot:${shot.id}:setup`, { history: false });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [read, shot.setup, example?.status]);

  const run = async (label: string, fn: () => Promise<Detail>) => {
    setBusy(label);
    setError(null);
    try {
      await flush();
      setDetail(await fn());
    } catch (e) {
      setError(msg(e));
    } finally {
      setBusy(null);
    }
  };

  const generate = () => run('generate', () => api.generateShot(screenplayId, shot.id));
  // A tweak the writer asks to draw: the shot uses the drawn frame.
  const regenerate = () => {
    if (pick && pick !== 'generated') patch({ pick: 'generated' }, `shot:${shot.id}:pick`);
    void generate();
  };

  const genBadge =
    frame?.status === 'pending' ? (
      <span className="sp-badge amber">Drawing…</span>
    ) : clip?.status === 'pending' ? (
      <span className="sp-badge amber">{cm?.stage === 'checking' ? 'Checking the move…' : `Animating: ${clip.label}${(cm?.attempt ?? 1) > 1 ? ` (try ${cm!.attempt})` : ''}…`}</span>
    ) : clipReady && current ? (
      <span className="sp-badge green" title="ShotVL checked the clip against the shot's values">{clipReady.label} move · checked</span>
    ) : !current ? (
      <span className="sp-badge amber">Out of date</span>
    ) : gen && !gen.changes.filter((c) => c.field !== 'movement').length && !gen.swaps.length ? (
      <span className="sp-badge green">Same as example</span>
    ) : (
      <span className="sp-badge amber">{gen?.swaps.length ? 'Cast and props swapped' : 'Regenerated'}</span>
    );
  const genFrame = (big?: boolean) => (
    <span className={`sp-frame ${frame?.status === 'pending' || clip?.status === 'pending' ? 'busy' : ''}`}>
      {big && clipReady?.media_id ? (
        <ClipVideo mediaId={clipReady.media_id} poster={shown?.media_id} />
      ) : shown?.media_id ? (
        <SpImage mediaId={shown.media_id} alt={`Shot ${number}`} />
      ) : (
        <span className="sp-frame-empty">{frame?.status === 'failed' ? '' : 'No frame yet'}</span>
      )}
      {frame?.status === 'pending' ? (
        <span className="sp-frame-status">
          <Sparkles size={12} /> Drawing from the example…
        </span>
      ) : clip?.status === 'pending' ? (
        <span className="sp-frame-status">
          <Video size={12} /> {clipStatus}
        </span>
      ) : !big && clipReady ? (
        <span className="sp-frame-status">
          <Video size={12} /> {clipReady.label}
        </span>
      ) : null}
    </span>
  );
  const clipFailed = clip?.status === 'failed' ? clip : undefined;
  // A camera move the current frame hasn't been animated with yet (e.g. made before moves were animated).
  const wantsMotion = !!setup?.movement && setup.movement !== 'Static' && !(meta?.kind === 'video' && !changed.length && !swaps.length);
  const missingClip = current && frame?.status === 'ready' && wantsMotion && !clip;

  // Back to ShotVL's values with nothing swapped: the shot is the example again (a copy, no drawing).
  const autoKey = useRef('');
  useEffect(() => {
    if (readOnly || !read || example?.status !== 'ready' || !untouched || current || busy || frame?.status === 'pending') return;
    const key = `${shot.example}:${FIELDS.map((f) => setup?.[f] ?? '').join('|')}`;
    if (autoKey.current === key) return;
    autoKey.current = key;
    void generate();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [untouched, current, read, example?.status, frame?.status]);

  const addFile = (f: File) =>
    run('upload', async () => {
      const out = await api.uploadExample(screenplayId, shot.id, f);
      patch({ example: out.added, setup: undefined, pick: undefined, swap: shot.swap ? { ...shot.swap, people: {}, objects: {} } : undefined }, `shot:${shot.id}:example`);
      return out;
    });
  const addLink = (url: string) =>
    run('link', async () => {
      const out = await api.linkExample(screenplayId, shot.id, url);
      patch({ example: out.added, setup: undefined, pick: undefined, swap: shot.swap ? { ...shot.swap, people: {}, objects: {} } : undefined }, `shot:${shot.id}:example`);
      return out;
    });

  const failed = example?.status === 'failed';
  const reading = example && example.status === 'pending';

  return (
    <section className="sp-shotpanel" aria-label={`Shot ${number}`}>
      <header className="sp-shotpanel-head">
        <Clapperboard size={15} className="sp-accent" aria-hidden />
        <button className="sp-shotpanel-no" onClick={onFocusAnchor} title="Go to this part of the script">
          Shot {number}
        </button>
        {setup && <span className="sp-shotpanel-type">{typeFromSetup(setup)}</span>}
        <span className="sp-grow" />
        {!readOnly && (
          <button
            className="icon-btn"
            title="Remove this shot"
            onClick={() => {
              if (!window.confirm(`Remove shot ${number}? Undo brings it back.`)) return;
              update((d) => ({ ...d, shots: d.shots.filter((s) => s.id !== shot.id) }));
              onClose();
            }}
          >
            <Trash2 size={14} />
          </button>
        )}
        <button className="icon-btn" title="Close" onClick={onClose}>
          <X size={15} />
        </button>
      </header>

      {shot.excerpt && (
        <div className="sp-shotpanel-quote">
          <span className="sp-adj-head">From the script</span>
          <blockquote>{shot.excerpt}</blockquote>
        </div>
      )}

      {(!example || failed) && (
        <ExampleDrop disabled={readOnly || !!busy} busy={busy} error={failed ? example?.error ?? 'That example couldn’t be used' : null} onFile={addFile} onLink={addLink} />
      )}

      {reading && (
        <div className="sp-shotpanel-reading">
          <Loader2 size={16} className="spin" />
          <div>
            <b>{meta?.stage === 'downloading' ? 'Downloading the example…' : 'ShotVL is reading the example…'}</b>
            <div className="field-hint">
              {meta?.stage === 'downloading' ? meta.source : 'Shot size, framing, angle, lens, light, composition' + (meta?.kind === 'video' ? ' and camera movement' : '') + '.'}
            </div>
          </div>
        </div>
      )}

      {example?.status === 'ready' && read && (
        <>
          {pick ? (
            <>
              <div className="sp-shotpanel-sec">
                <div className="sp-pick-toggle" role="radiogroup" aria-label="Image used for this shot">
                  {(['example', 'generated'] as const).map((k) => (
                    <button
                      key={k}
                      role="radio"
                      aria-checked={pick === k}
                      className={pick === k ? 'on' : ''}
                      disabled={readOnly || (k === 'generated' && !shown?.media_id)}
                      onClick={() => choose(k)}
                    >
                      {k === 'example' ? 'Example' : 'Generated'}
                    </button>
                  ))}
                </div>
                <span className="sp-grow" />
                {pick === 'generated' ? genBadge : <span className="sp-badge accent">{meta?.kind === 'video' ? 'Example video' : 'Example image'}</span>}
              </div>
              <div className="sp-picked">
                {pick === 'example' ? (
                  <ExampleView row={example} meta={meta!} shotId={shot.id} readOnly={readOnly} onTrim={(range) => run('trim', () => api.trimExample(screenplayId, shot.id, example.id, range))} />
                ) : (
                  genFrame(true)
                )}
              </div>
              {pick === 'generated' && frame?.status === 'failed' && (
                <div className="sp-shot-warn">
                  <AlertTriangle size={12} /> {frame.error}
                </div>
              )}
              {pick === 'generated' && clip?.status === 'pending' && rejected && <span className="field-hint">{rejected}. Rendering again.</span>}
              {pick === 'generated' && clipFailed && (
                <div className="sp-shot-warn">
                  <AlertTriangle size={12} /> The {clipFailed.label?.toLowerCase()} move couldn’t be animated: {clipFailed.error}
                </div>
              )}
              <button className={`sp-settings-toggle ${open ? 'open' : ''}`} aria-expanded={open} onClick={() => setOpen((o) => !o)}>
                <ChevronDown size={14} className="sp-settings-chev" aria-hidden />
                Shot settings
                <span className="sp-grow" />
                {changed.length ? <span className="sp-badge amber">{changed.length} edited</span> : <span className="field-hint">ShotVL’s read</span>}
              </button>
            </>
          ) : (
            <div className="sp-pickhint">
              <b>Pick the image for this shot.</b> The settings fold away once you choose; open them again any time to tweak.
            </div>
          )}

          {(!pick || open) && (
            <div className={pick ? 'sp-settings' : 'sp-settings-flat'}>
              <div className="sp-shotpanel-sec">
                <span className="sp-adj-head">ShotVL analysis</span>
                {changed.length ? <span className="sp-badge amber">{changed.length} edited</span> : <span className="sp-badge accent">{Object.keys(read).length} read</span>}
                <span className="sp-grow" />
                {changed.length > 0 && !readOnly && (
                  <button className="btn btn-sm btn-ghost" onClick={() => patch({ setup: read }, `shot:${shot.id}:setup`)}>
                    <RotateCcw size={12} /> Reset all to ShotVL
                  </button>
                )}
              </div>
              <div className="sp-dims">
                {FIELDS.map((f) => {
                  const edited = changed.includes(f);
                  const none = f === 'movement' && meta?.kind !== 'video' && !read.movement;
                  return (
                    <label key={f} className={`sp-dim ${edited ? 'edited' : ''}`}>
                      <span className="sp-dim-head">
                        {SETUP_FIELDS[f].label}
                        <span className="sp-grow" />
                        {edited ? (
                          <>
                            <span className="sp-dim-flag">Edited</span>
                            {!readOnly && (
                              <button
                                type="button"
                                className="sp-dim-reset"
                                title={`Back to ShotVL’s read: ${read[f] ?? 'not set'}`}
                                aria-label={`Reset ${SETUP_FIELDS[f].label} to ShotVL’s read`}
                                onClick={(e) => {
                                  e.preventDefault();
                                  const next = { ...setup };
                                  if (read[f]) next[f] = read[f];
                                  else delete next[f];
                                  patch({ setup: next }, `shot:${shot.id}:setup`);
                                }}
                              >
                                <RotateCcw size={11} />
                              </button>
                            )}
                          </>
                        ) : read[f] ? (
                          <span className="sp-dim-src">ShotVL</span>
                        ) : null}
                      </span>
                      <select
                        value={setup?.[f] ?? ''}
                        disabled={readOnly}
                        onChange={(e) => {
                          const next = { ...setup };
                          if (e.target.value) next[f] = e.target.value;
                          else delete next[f];
                          patch({ setup: next }, `shot:${shot.id}:setup`);
                        }}
                      >
                        <option value="">{none ? 'Still image: none' : '—'}</option>
                        {SETUP_FIELDS[f].options.map((o) => (
                          <option key={o} value={o}>
                            {o}
                          </option>
                        ))}
                      </select>
                      {edited && <span className="sp-dim-was">ShotVL read: {read[f] ?? 'nothing'}</span>}
                    </label>
                  );
                })}
              </div>
              {setup?.movement && setup.movement !== 'Static' && (meta?.kind !== 'video' || changed.length > 0 || swaps.length > 0) && (
                <p className="field-hint">The generated shot is animated along a {setup.movement.toLowerCase()} camera path (Wan 2.2) once its frame is ready, and ShotVL checks the move.</p>
              )}


              {!pick && (
                <div className="sp-pair" role="radiogroup" aria-label="Image used for this shot">
                  <button className="sp-pick" role="radio" aria-checked={false} disabled={readOnly} onClick={() => choose('example')}>
                    <span className="sp-shotpanel-sec">
                      <span className="sp-adj-head">{untouched ? 'Example' : 'Example (reference)'}</span>
                      <span className="sp-grow" />
                      <span className="field-hint sp-ex-label" title={meta?.source ?? example.label ?? ''}>
                        {meta?.kind === 'video' ? <Film size={12} /> : <ImageIcon size={12} />} {example.label ?? (meta?.kind === 'video' ? 'Video' : 'Image')}
                      </span>
                    </span>
                    <span className="sp-frame">{meta?.key ? <SpImage mediaId={meta.key} alt="Example" /> : null}</span>
                    <span className="sp-pick-cta">Use the example</span>
                  </button>
                  <button className="sp-pick" role="radio" aria-checked={false} disabled={readOnly || !shown?.media_id} onClick={() => choose('generated')}>
                    <span className="sp-shotpanel-sec">
                      <span className="sp-adj-head">Generated shot</span>
                      <span className="sp-grow" />
                      {genBadge}
                    </span>
                    {genFrame()}
                    <span className="sp-pick-cta">{shown?.media_id ? 'Use the generated shot' : 'Waiting for the frame…'}</span>
                  </button>
                </div>
              )}
              {!pick && frame?.status === 'failed' && (
                <div className="sp-shot-warn">
                  <AlertTriangle size={12} /> {frame.error}
                </div>
              )}
              {!pick && clip?.status === 'pending' && rejected && <span className="field-hint">{rejected}. Rendering again.</span>}
              {!pick && clipFailed && (
                <div className="sp-shot-warn">
                  <AlertTriangle size={12} /> The {clipFailed.label?.toLowerCase()} move couldn’t be animated: {clipFailed.error}
                </div>
              )}
              <span className="field-hint">
                {untouched
                  ? 'Nothing changed from ShotVL’s read, so the generated shot is the example as it is.'
                  : `Generated: same place, light and look as the example; ${[changed.filter((f) => f !== 'movement').length ? 'only the changed values move' : '', swaps.length ? 'your cast and props swapped in' : ''].filter(Boolean).join(', ')}.`}
              </span>

              {changed.length > 0 && (
                <div className="sp-changes">
                  Changed from the example:
                  {changed.map((f) => (
                    <span key={f} className="sp-chip-static">
                      {SETUP_FIELDS[f].label}: {read[f] ?? '—'} → {setup?.[f]}
                    </span>
                  ))}
                </div>
              )}

              <CastSwap doc={doc} shot={shot} detected={meta?.detected} readOnly={readOnly} onChange={(swap) => patch({ swap }, `shot:${shot.id}:swap`)} />

              {error && (
                <div className="sp-shot-warn">
                  <AlertTriangle size={12} /> {error}
                </div>
              )}
              {!readOnly && (
                <div className="sp-shotpanel-actions">
                  <button
                    className="btn btn-sm"
                    onClick={() => {
                      if (!window.confirm('Use a different example? ShotVL reads it again and the shot starts from it.')) return;
                      patch({ example: undefined, setup: undefined, pick: undefined }, `shot:${shot.id}:example`);
                      setOpen(true);
                    }}
                  >
                    Change example
                  </button>
                  <button className="btn btn-sm btn-primary" onClick={regenerate} disabled={!!busy || frame?.status === 'pending' || ((current || untouched) && !clipFailed && !missingClip)} title={current ? 'The frame already shows these values' : 'Draw the frame again from the example with these values'}>
                    {busy === 'generate' ? <Loader2 size={13} className="spin" /> : <Sparkles size={13} />} {missingClip || clipFailed ? `Animate ${setup?.movement?.toLowerCase() ?? ''}`.trim() : 'Regenerate'}
                  </button>
                </div>
              )}
            </div>
          )}
        </>
      )}
      {error && !(example?.status === 'ready' && read) && (
        <div className="sp-shot-warn">
          <AlertTriangle size={12} /> {error}
        </div>
      )}
    </section>
  );
}

function ExampleDrop({
  disabled,
  busy,
  error,
  onFile,
  onLink,
}: {
  disabled: boolean;
  busy: string | null;
  error: string | null;
  onFile: (f: File) => void;
  onLink: (url: string) => void;
}) {
  const [over, setOver] = useState(false);
  const [url, setUrl] = useState('');
  const input = useRef<HTMLInputElement | null>(null);
  const drop = (e: DragEvent) => {
    e.preventDefault();
    setOver(false);
    if (disabled) return;
    const f = e.dataTransfer.files?.[0];
    if (f) return onFile(f);
    // A picture or video dragged from another browser tab arrives as its address.
    const link = e.dataTransfer.getData('text/uri-list').split('\n').find((l) => /^https?:/i.test(l.trim())) ?? e.dataTransfer.getData('text/plain');
    if (/^https?:\/\//i.test(link.trim())) onLink(link.trim());
  };
  return (
    <div className="sp-ex-add">
      <div
        className={`sp-ex-drop ${over ? 'over' : ''}`}
        onDragOver={(e) => {
          e.preventDefault();
          if (!disabled) setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={drop}
      >
        <span className="sp-ex-icons" aria-hidden>
          <ImageIcon size={26} />
          <Film size={26} />
        </span>
        <b>Add an example of this shot</b>
        <span className="field-hint">Drop an image or video here. ShotVL reads how it was shot, and your shot starts from it.</span>
        <button className="btn btn-sm" onClick={() => input.current?.click()} disabled={disabled}>
          {busy === 'upload' ? <Loader2 size={13} className="spin" /> : <Upload size={13} />} Upload a file
        </button>
        <span className="field-hint">JPG, PNG, WebP, GIF, MP4, WebM or MOV, up to 200 MB</span>
        <input ref={input} type="file" accept={ACCEPT} hidden onChange={(e) => e.target.files?.[0] && onFile(e.target.files[0])} />
      </div>
      <div className="sp-ex-or">or link one from the web</div>
      <form
        className="sp-ex-link"
        onSubmit={(e) => {
          e.preventDefault();
          if (url.trim()) onLink(url.trim());
        }}
      >
        <label className="sp-ex-url">
          <Link2 size={14} aria-hidden />
          <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://… (an image, a video, or a YouTube or Vimeo page)" aria-label="Image or video link" disabled={disabled} />
        </label>
        <button className="btn btn-sm btn-primary" type="submit" disabled={disabled || !url.trim()}>
          {busy === 'link' ? <Loader2 size={13} className="spin" /> : null} Use link
        </button>
      </form>
      <span className="field-hint">From a video, ShotVL looks at frames across the clip, so camera movement is read too. You can pick the part to use once it loads.</span>
      {error && (
        <div className="sp-shot-warn">
          <AlertTriangle size={12} /> {error}
        </div>
      )}
    </div>
  );
}

function ExampleView({
  row,
  meta,
  shotId,
  readOnly,
  onTrim,
}: {
  row: api.ScreenplayMedia;
  meta: api.ExampleMeta;
  shotId: string;
  readOnly: boolean;
  onTrim: (range: { in: number; out: number }) => void;
}) {
  const video = useBlobUrl(meta.kind === 'video' ? row.media_id : null);
  const [range, setRange] = useState<{ in: number; out: number }>({ in: meta.in ?? 0, out: meta.out ?? meta.duration ?? 0 });
  useEffect(() => setRange({ in: meta.in ?? 0, out: meta.out ?? meta.duration ?? 0 }), [meta.in, meta.out, meta.duration, shotId]);
  if (meta.kind !== 'video') return <div className="sp-frame">{meta.key ? <SpImage mediaId={meta.key} alt="Example" /> : null}</div>;
  const dur = meta.duration ?? 0;
  const changed = Math.abs(range.in - (meta.in ?? 0)) > 0.05 || Math.abs(range.out - (meta.out ?? dur)) > 0.05;
  return (
    <div className="sp-ex-video">
      <div className="sp-frame">{video.url ? <video src={video.url} controls muted playsInline /> : meta.key ? <SpImage mediaId={meta.key} alt="Example" /> : null}</div>
      {!readOnly && dur > 0 && (
        <div className="sp-ex-trim">
          <label>
            From
            <input type="number" min={0} max={dur} step={0.1} value={range.in} onChange={(e) => setRange((r) => ({ ...r, in: Math.min(Number(e.target.value), r.out - 0.1) }))} />
          </label>
          <label>
            to
            <input type="number" min={0} max={dur} step={0.1} value={range.out} onChange={(e) => setRange((r) => ({ ...r, out: Math.max(Number(e.target.value), r.in + 0.1) }))} />
          </label>
          <span className="field-hint">of {dur.toFixed(1)}s</span>
          <button className="btn btn-sm btn-ghost" disabled={!changed} onClick={() => onTrim(range)}>
            Read this part
          </button>
        </div>
      )}
    </div>
  );
}

function CastSwap({
  doc,
  shot,
  detected,
  readOnly,
  onChange,
}: {
  doc: ScreenplayDoc;
  shot: Shot;
  detected?: api.Detected;
  readOnly: boolean;
  onChange: (swap: ShotSwap) => void;
}) {
  const on = !!shot.swap?.on;
  const people = detected?.people ?? [];
  const objects = detected?.objects ?? [];
  const set = (kind: 'people' | 'objects', from: string, id: string) => {
    const map = { ...(shot.swap?.[kind] ?? {}) };
    if (id) map[from] = id;
    else delete map[from];
    onChange({ ...shot.swap, on: true, [kind]: map });
  };
  return (
    <div className="sp-swap">
      <label className="toggle">
        <input type="checkbox" checked={on} disabled={readOnly} onChange={(e) => onChange({ ...shot.swap, on: e.target.checked })} />
        <span>
          <b style={{ color: 'var(--color-text)' }}>Use my cast and props</b>
          <div className="field-hint" style={{ marginTop: 2 }}>
            {on
              ? people.length + objects.length
                ? `ShotVL found ${people.length} ${people.length === 1 ? 'person' : 'people'} and ${objects.length} ${objects.length === 1 ? 'object' : 'objects'}. Pick who and what replaces them.`
                : 'Nobody and nothing to swap was found in this example.'
              : 'Replace the people and objects in the frame with this film’s Characters and Props.'}
          </div>
        </span>
      </label>
      {on && people.length + objects.length > 0 && (
        <div className="sp-swap-rows">
          {people.map((p) => (
            <SwapRow key={`p:${p}`} kind="Character" from={p} value={shot.swap?.people?.[p] ?? ''} options={doc.characters.map((c) => ({ id: c.id, name: c.name }))} readOnly={readOnly} onPick={(id) => set('people', p, id)} />
          ))}
          {objects.map((o) => (
            <SwapRow key={`o:${o}`} kind="Prop" from={o} value={shot.swap?.objects?.[o] ?? ''} options={(doc.props ?? []).map((p) => ({ id: p.id, name: p.name }))} readOnly={readOnly} onPick={(id) => set('objects', o, id)} />
          ))}
        </div>
      )}
    </div>
  );
}

function SwapRow({ kind, from, value, options, readOnly, onPick }: { kind: string; from: string; value: string; options: Array<{ id: string; name: string }>; readOnly: boolean; onPick: (id: string) => void }) {
  return (
    <label className="sp-swap-row">
      <span className="sp-swap-kind">{kind}</span>
      <span className="sp-swap-from">{from}</span>
      <span aria-hidden>→</span>
      <select value={value} disabled={readOnly} onChange={(e) => onPick(e.target.value)} aria-label={`Replace ${from} with`}>
        <option value="">Keep as in the example</option>
        {options.map((o) => (
          <option key={o.id} value={o.id}>
            {o.name || 'Unnamed'}
          </option>
        ))}
      </select>
    </label>
  );
}

/** A shot's camera move: loops quietly, the frame as its poster. */
function ClipVideo({ mediaId, poster }: { mediaId: number; poster?: number | null }) {
  const video = useBlobUrl(mediaId);
  const still = useBlobUrl(poster ?? null);
  if (!video.url) return poster ? <SpImage mediaId={poster} alt="Shot frame" /> : null;
  return <video src={video.url} poster={still.url ?? undefined} autoPlay loop muted playsInline controls />;
}
