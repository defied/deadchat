// UFO files: browse and cross-reference cases pulled out of the released government records.
// Every field shows the quote and page it came from; fields whose quote wasn't found in the
// transcript are marked unverified.

import { useMemo, useState } from 'react';
import { Navigate, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bar, BarChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { AlertTriangle, CheckCircle2, FileText, Film, Link2, Pause, Play, RefreshCw, Search, Telescope } from 'lucide-react';
import * as api from '../api/ufo';
import { Alert, EmptyState, Loading, Modal, PageHeader, RouteTabs, errorMessage } from '../components/ui';
import { useBlob } from '../components/cases/blobs';

const STAGE_LABEL: Record<string, string> = {
  scan: 'Scan folder',
  register: 'Hash & dedupe',
  split: 'Split pages',
  ocr: 'OCR',
  triage: 'Score pages',
  extract: 'Extract cases',
  compare: 'Thinking check',
  embed_pages: 'Index pages',
  embed_case: 'Index cases',
  link: 'Link cases',
  known: 'Sky check',
  media: 'Describe media',
  track: 'Track objects',
};

const FIELD_LABEL: Record<string, string> = {
  date_time: 'When',
  location: 'Where',
  duration_seconds: 'Duration',
  object_count: 'Objects',
  shape: 'Shape',
  color: 'Color',
  size: 'Size',
  speed: 'Speed',
  movement: 'Movement',
  sound: 'Sound',
  direction: 'Direction',
  witnesses_count: 'Witnesses',
  witness_types: 'Who saw it',
  sensors: 'Sensors',
  weather: 'Weather',
  official_explanation: 'Official explanation',
  agency: 'Agency',
};

function when(c: { occurred_at: string | null; occurred_precision: string | null }): string {
  if (!c.occurred_at) return 'date unknown';
  const d = new Date(c.occurred_at);
  const p = c.occurred_precision;
  if (p === 'year') return String(d.getUTCFullYear());
  if (p === 'month') return d.toLocaleDateString(undefined, { year: 'numeric', month: 'long', timeZone: 'UTC' });
  if (p === 'day') return d.toLocaleDateString(undefined, { dateStyle: 'medium', timeZone: 'UTC' });
  return `${d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' })} UTC`;
}

function bytes(n: string | number): string {
  const v = Number(n);
  if (v >= 1e12) return `${(v / 1e12).toFixed(2)} TB`;
  if (v >= 1e9) return `${(v / 1e9).toFixed(1)} GB`;
  return `${(v / 1e6).toFixed(0)} MB`;
}

const duration = (s: number) => (s < 90 ? `${Math.round(s)} s` : `${(s / 60).toFixed(1)} min`);
const minutesAgo = (iso: string) => {
  const m = Math.floor((Date.now() - new Date(iso).getTime()) / 60_000);
  return m < 1 ? 'just now' : `${m} min ago`;
};

// ---------- pipeline status ----------

function PipelineBar() {
  const qc = useQueryClient();
  const s = useQuery({ queryKey: ['ufo-status'], queryFn: api.getStatus, refetchInterval: 10_000 });
  const act = useMutation({ mutationFn: api.pipeline, onSuccess: () => qc.invalidateQueries({ queryKey: ['ufo-status'] }) });
  const [showFailures, setShowFailures] = useState(false);
  if (s.isLoading) return <Loading label="Checking the pipeline…" />;
  if (s.error) return <Alert>{errorMessage(s.error)}</Alert>;
  const st = s.data!;
  const t = st.totals;
  const failed = st.stages.reduce((n, x) => n + x.failed, 0);
  const busy = st.stages.some((x) => x.queued + x.running > 0);
  return (
    <div className="card ufo-pipeline">
      <div className="ufo-pipeline-head">
        <div className="ufo-totals">
          <span><strong>{t.documents.toLocaleString()}</strong> documents</span>
          <span><strong>{t.pages.toLocaleString()}</strong> pages ({t.pages_ocr.toLocaleString()} OCR’d)</span>
          <span><strong>{t.cases.toLocaleString()}</strong> cases</span>
          <span><strong>{t.links.toLocaleString()}</strong> links</span>
          <span><strong>{t.videos.toLocaleString()}</strong> videos</span>
          <span className="field-hint">{bytes(t.bytes)} · {t.duplicates.toLocaleString()} duplicates skipped</span>
        </div>
        <div className="ufo-actions">
          {st.paused ? (
            <button className="btn btn-primary" onClick={() => act.mutate('resume')} disabled={act.isPending}><Play size={15} /> Resume</button>
          ) : (
            <button className="btn" onClick={() => act.mutate('pause')} disabled={act.isPending}><Pause size={15} /> Pause</button>
          )}
          <button className="btn" onClick={() => act.mutate('scan')} disabled={act.isPending} title={`Look for new files in ${st.dataDir}`}><RefreshCw size={15} /> Scan for new files</button>
          {failed > 0 && <button className="btn" onClick={() => act.mutate('retry')} disabled={act.isPending}>Retry {failed} failed</button>}
        </div>
      </div>
      {t.sources === 0 && (
        <Alert kind="info">
          No files yet. Put the downloads in <code>{st.dataDir}</code> on the server (unzipped), then press <em>Scan for new files</em>.
        </Alert>
      )}
      {st.archivesToExtract > 0 && (
        <Alert kind="warn">{st.archivesToExtract} archive{st.archivesToExtract === 1 ? '' : 's'} (.zip/.7z/.tar) in the data folder are skipped. Unzip them there and scan again.</Alert>
      )}
      <div className="ufo-stages">
        {st.stages.map((x) => {
          const total = x.queued + x.running + x.done + x.failed;
          const pct = total ? Math.round((x.done / total) * 100) : 0;
          return (
            <div key={x.stage} className="ufo-stage" title={`${x.done} done, ${x.running} running, ${x.queued} queued, ${x.failed} failed`}>
              <span className="ufo-stage-name">{STAGE_LABEL[x.stage] ?? x.stage}</span>
              <div className="ufo-stage-bar"><div style={{ width: `${pct}%` }} /></div>
              <span className="field-hint">
                {total ? `${x.done.toLocaleString()} / ${total.toLocaleString()}` : '–'}
                {x.running > 0 && ' · running'}
                {x.failed > 0 && <span className="ufo-bad"> · {x.failed} failed</span>}
              </span>
            </div>
          );
        })}
      </div>
      {st.extracting && (
        <div className="field-hint">
          Reading <strong>{st.extracting.path.split('/').pop()}</strong>: part {st.extracting.part} of {st.extracting.parts} ({st.extracting.pages.toLocaleString()} pages), this part started {minutesAgo(st.extracting.partStarted)}.
        </div>
      )}
      {st.skipped.pages > 0 && (
        <div className="field-hint">
          {st.skipped.pages.toLocaleString()} pages in {st.skipped.documents.toLocaleString()} documents were not read for cases because they don’t look like sightings. They’re still searchable.{' '}
          {st.skipped.readAll ? 'They’re queued to be read last.' : (
            <button className="link-btn" onClick={() => act.mutate('read-skipped')} disabled={act.isPending}>Read skipped pages too</button>
          )}
        </div>
      )}
      {st.thinkingCheck && (
        <div className="field-hint">
          Thinking check on {st.thinkingCheck.passages} passages: off found {st.thinkingCheck.off.incidents} incidents with {st.thinkingCheck.off.verified} verified quotes in {duration(st.thinkingCheck.off.seconds)}; on found {st.thinkingCheck.on.incidents} with {st.thinkingCheck.on.verified} in {duration(st.thinkingCheck.on.seconds)}. Extraction runs with thinking {st.thinking ? 'on' : 'off'}.
        </div>
      )}
      {st.modelCheck && !st.modelCheck.ok && (
        <Alert>
          Model work is waiting: not every model is ready on {st.modelCheck.backend}.{' '}
          {st.modelCheck.results.filter((r) => !r.ok).map((r) => `${r.model}: ${r.note}`).join(' · ')}. It checks again every few minutes.
        </Alert>
      )}
      {st.trackerDown && (
        <Alert kind="warn">
          Video tracking is waiting: the tracker at {st.models.tracker} isn’t answering ({st.trackerDown.error.replace(/^tracker \S+ /, '')}). It runs in the cluster as the ufo-vision deployment; check that its pod is up. Tracking resumes by itself within 15 minutes.
        </Alert>
      )}
      <div className="field-hint ufo-models">
        {st.paused ? 'Paused. ' : busy ? 'Working. Model calls wait while anyone is chatting or rendering. ' : 'Idle. '}
        Runs on <strong>{st.backend || 'any backend'}</strong>
        {st.modelCheck?.ok && ' (models ready)'}. Models: OCR {st.models.ocr} · extraction {st.models.extract} · search {st.models.embed} · vision {st.models.vision} · tracker {st.models.tracker ?? 'off'}
        {st.failures.length > 0 && (
          <button className="link-btn" onClick={() => setShowFailures((v) => !v)}>{showFailures ? 'Hide' : 'Show'} recent failures</button>
        )}
      </div>
      {showFailures && (
        <ul className="ufo-failures">
          {st.failures.map((f, i) => (
            <li key={i}><strong>{STAGE_LABEL[f.stage] ?? f.stage} #{f.ref_id}</strong>: {f.error}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

// ---------- page viewer ----------

function PageViewer({ sourceId, page, quote, onClose }: { sourceId: number; page: number; quote?: string; onClose: () => void }) {
  const [n, setN] = useState(page);
  const p = useQuery({ queryKey: ['ufo-page', sourceId, n], queryFn: () => api.getPage(sourceId, n) });
  const img = useBlob(api.pageImageUrl(sourceId, n));
  const text = p.data?.text ?? '';
  const highlighted = useMemo(() => highlight(text, quote), [text, quote]);
  return (
    <Modal title={p.data ? `${p.data.source_path} · page ${n}${p.data.pages ? ` of ${p.data.pages}` : ''}` : 'Page'} onClose={onClose} width={960}>
      <div className="ufo-page-nav">
        <button className="btn" disabled={n <= 1} onClick={() => setN(n - 1)}>‹ Previous</button>
        <button className="btn" disabled={!!p.data?.pages && n >= p.data.pages} onClick={() => setN(n + 1)}>Next ›</button>
        <a className="btn" href="#" onClick={(e) => { e.preventDefault(); void openFile(sourceId); }}>Open original file</a>
        {p.data && <span className="field-hint">Text from {p.data.text_from === 'ocr' ? `OCR (${p.data.ocr_model})` : p.data.text_from === 'text-layer' ? 'the PDF’s own text layer' : p.data.text_from}</span>}
      </div>
      <div className="ufo-page">
        <div className="ufo-page-img">{img.url ? <img src={img.url} alt={`Page ${n}`} /> : img.failed ? <span className="field-hint">No page image</span> : <Loading />}</div>
        <pre className="ufo-page-text">{p.isLoading ? 'Loading…' : highlighted}</pre>
      </div>
    </Modal>
  );
}

async function openFile(sourceId: number): Promise<void> {
  const { blobUrl } = await import('../components/cases/blobs');
  window.open(await blobUrl(api.fileUrl(sourceId)), '_blank', 'noopener');
}

/** Mark the quote in the page text (whitespace-insensitive). */
function highlight(text: string, quote?: string): React.ReactNode {
  if (!quote) return text;
  const words = quote.trim().split(/\s+/).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  if (!words.length) return text;
  const m = new RegExp(words.join('\\s+'), 'i').exec(text);
  if (!m) return text;
  return (
    <>
      {text.slice(0, m.index)}
      <mark>{m[0]}</mark>
      {text.slice(m.index + m[0].length)}
    </>
  );
}

// ---------- case detail ----------

function SkyCheck({ r }: { r: api.SkyResult }) {
  if (r.skipped) return <p className="field-hint">{r.note}</p>;
  return (
    <div>
      <p>{r.note}</p>
      <p className="field-hint">Sky: {r.sky} (Sun {r.sunAltitude}°).</p>
      {r.visible && r.visible.length > 0 && (
        <table className="ufo-table">
          <thead><tr><th>Object</th><th>Altitude</th><th>Azimuth</th><th>Magnitude</th></tr></thead>
          <tbody>
            {r.visible.map((o) => (
              <tr key={o.body} className={r.matches?.some((m) => m.body === o.body) ? 'ufo-match' : ''}>
                <td>{o.body}</td><td>{o.altitude}°</td><td>{o.azimuth}°</td><td>{o.magnitude}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

function CaseDetail({ id, onOpenCase }: { id: number; onOpenCase: (id: number) => void }) {
  const c = useQuery({ queryKey: ['ufo-case', id], queryFn: () => api.getCase(id) });
  const [similar, setSimilar] = useState(false);
  const sim = useQuery({ queryKey: ['ufo-similar', id], queryFn: () => api.similarCases(id), enabled: similar });
  const [viewer, setViewer] = useState<{ page: number; quote?: string } | null>(null);
  if (c.isLoading) return <Loading />;
  if (c.error) return <Alert>{errorMessage(c.error)}</Alert>;
  const d = c.data!;
  const values: Record<string, string | number | null> = {
    date_time: d.occurred_text ?? (d.occurred_at ? when(d) : null),
    location: d.location_text,
    duration_seconds: d.duration_s !== null ? `${d.duration_s} s` : null,
    object_count: d.object_count,
    shape: d.shape,
    color: d.color,
    size: d.size_text,
    speed: d.speed_text,
    movement: d.movement,
    sound: d.sound,
    direction: d.direction_text,
    witnesses_count: d.witnesses_count,
    witness_types: d.witness_types,
    sensors: d.sensors,
    weather: d.weather,
    official_explanation: d.official_explanation,
    agency: d.agency,
  };
  const sky = d.knownChecks.find((k) => k.kind === 'astronomy');
  return (
    <div className="ufo-detail">
      <h2>{d.title}</h2>
      <p className="field-hint">
        {when(d)} · {d.location_text ?? 'place unknown'}
        {d.lat !== null && ` (≈${d.lat.toFixed(2)}, ${d.lon?.toFixed(2)}, estimated from the place name)`}
      </p>
      {d.summary && <p>{d.summary}</p>}
      <p className="field-hint">
        <FileText size={13} /> {d.source_path}, pages {d.page_from ?? '?'}–{d.page_to ?? '?'}
        {d.collection && ` · ${d.collection}`} · extracted by {d.extract_model}
        {' · '}<button className="link-btn" onClick={() => setViewer({ page: d.page_from ?? 1 })}>Read the pages</button>
      </p>

      <table className="ufo-table ufo-fields">
        <tbody>
          {Object.entries(values)
            .filter(([, v]) => v !== null && v !== undefined && v !== '')
            .map(([k, v]) => {
              const ev = d.evidence[k];
              return (
                <tr key={k}>
                  <th>{FIELD_LABEL[k] ?? k}</th>
                  <td>
                    <div>{String(v)}</div>
                    {ev?.quote && (
                      <button className="ufo-quote" onClick={() => setViewer({ page: ev.page ?? d.page_from ?? 1, quote: ev.quote })} title="Show this on the page">
                        {ev.verified ? <CheckCircle2 size={12} className="ufo-ok" /> : <AlertTriangle size={12} className="ufo-bad" />}
                        “{ev.quote}” {ev.page !== null && <span className="field-hint">p. {ev.page}</span>}
                        {!ev.verified && <span className="ufo-bad"> · not found in the transcript</span>}
                      </button>
                    )}
                    {!ev?.quote && d.unverified_fields.includes(k) && <span className="ufo-bad">no quote given</span>}
                  </td>
                </tr>
              );
            })}
        </tbody>
      </table>

      <h3><Telescope size={15} /> Sky at that time and place</h3>
      {sky ? <SkyCheck r={sky.result} /> : <p className="field-hint">Not checked yet.</p>}

      <h3><Link2 size={15} /> Linked cases</h3>
      {d.links.length === 0 && <p className="field-hint">None found in other documents.</p>}
      <ul className="ufo-links">
        {d.links.map((l) => (
          <li key={`${l.kind}-${l.id}`}>
            <span className={`badge ${l.kind === 'same_incident' ? 'badge-accent' : ''}`}>{l.kind === 'same_incident' ? 'Same incident' : 'Similar'}</span>{' '}
            <button className="link-btn" onClick={() => onOpenCase(l.id)}>{l.title}</button>
            <span className="field-hint"> · {l.source_path} · {l.reason}{l.created_by !== 'pipeline' && ` · by ${l.created_by}`}</span>
          </li>
        ))}
      </ul>
      {!similar ? (
        <button className="btn" onClick={() => setSimilar(true)}>Find similar descriptions</button>
      ) : sim.isLoading ? (
        <Loading />
      ) : (
        <ul className="ufo-links">
          {(sim.data ?? []).map((s) => (
            <li key={s.id}>
              <span className="badge">{Math.round((s.score ?? 0) * 100)}%</span>{' '}
              <button className="link-btn" onClick={() => onOpenCase(s.id)}>{s.title}</button>
              <span className="field-hint"> · {when(s)} · {s.location_text ?? '?'}</span>
            </li>
          ))}
        </ul>
      )}
      {viewer && <PageViewer sourceId={d.source_id} page={viewer.page} quote={viewer.quote} onClose={() => setViewer(null)} />}
    </div>
  );
}

// ---------- tabs ----------

function CasesTab() {
  const [draft, setDraft] = useState<api.CaseFilters>({ explained: '' });
  const [filters, setFilters] = useState<api.CaseFilters>({ explained: '' });
  const [page, setPage] = useState(0);
  const [openId, setOpenId] = useState<number | null>(null);
  const q = useQuery({ queryKey: ['ufo-cases', filters, page], queryFn: () => api.searchCases({ ...filters, limit: 50, offset: page * 50 }) });
  const apply = () => {
    setPage(0);
    setFilters(draft);
  };
  return (
    <div className="ufo-split">
      <div className="ufo-list">
        <div className="ufo-filters">
          <div className="ufo-search">
            <Search size={15} />
            <input value={draft.q ?? ''} placeholder={draft.semantic ? 'Describe the sighting…' : 'Keywords'} onChange={(e) => setDraft({ ...draft, q: e.target.value })} onKeyDown={(e) => e.key === 'Enter' && apply()} />
          </div>
          <label className="ufo-check"><input type="checkbox" checked={!!draft.semantic} onChange={(e) => setDraft({ ...draft, semantic: e.target.checked })} /> By meaning</label>
          <input type="date" value={draft.from ?? ''} onChange={(e) => setDraft({ ...draft, from: e.target.value })} title="From" />
          <input type="date" value={draft.to ?? ''} onChange={(e) => setDraft({ ...draft, to: e.target.value })} title="To" />
          <input value={draft.shape ?? ''} placeholder="Shape" onChange={(e) => setDraft({ ...draft, shape: e.target.value })} onKeyDown={(e) => e.key === 'Enter' && apply()} />
          <select value={draft.explained ?? ''} onChange={(e) => setDraft({ ...draft, explained: e.target.value as api.CaseFilters['explained'] })}>
            <option value="">Explained or not</option>
            <option value="explained">Record gives an explanation</option>
            <option value="unexplained">Unexplained in the record</option>
          </select>
          <button className="btn btn-primary" onClick={apply}>Search</button>
        </div>
        {q.isLoading && <Loading />}
        {q.error && <Alert>{errorMessage(q.error)}</Alert>}
        {q.data && q.data.cases.length === 0 && <EmptyState title="No cases match">Cases appear here as documents are processed.</EmptyState>}
        {q.data && q.data.cases.length > 0 && (
          <>
            <p className="field-hint">{q.data.total.toLocaleString()} case{q.data.total === 1 ? '' : 's'}</p>
            <ul className="ufo-cases">
              {q.data.cases.map((c) => (
                <li key={c.id}>
                  <button className={`ufo-case ${openId === c.id ? 'active' : ''}`} onClick={() => setOpenId(c.id)}>
                    <strong>{c.title}</strong>
                    <span className="field-hint">{when(c)} · {c.location_text ?? 'place unknown'}{c.shape ? ` · ${c.shape}` : ''}</span>
                    {c.official_explanation && <span className="field-hint">Record says: {c.official_explanation}</span>}
                    {c.score !== null && c.score !== undefined && <span className="badge">{Math.round(c.score * 100)}% match</span>}
                  </button>
                </li>
              ))}
            </ul>
            <div className="ufo-pager">
              <button className="btn" disabled={page === 0} onClick={() => setPage(page - 1)}>‹ Previous</button>
              <span className="field-hint">Page {page + 1} of {Math.max(1, Math.ceil(q.data.total / 50))}</span>
              <button className="btn" disabled={(page + 1) * 50 >= q.data.total} onClick={() => setPage(page + 1)}>Next ›</button>
            </div>
          </>
        )}
      </div>
      <div className="ufo-pane">{openId ? <CaseDetail id={openId} onOpenCase={setOpenId} /> : <EmptyState title="Pick a case">Every field links to the quote and page it came from.</EmptyState>}</div>
    </div>
  );
}

function DocumentsTab() {
  const [text, setText] = useState('');
  const [semantic, setSemantic] = useState(false);
  const [query, setQuery] = useState<{ q: string; semantic: boolean } | null>(null);
  const [viewer, setViewer] = useState<{ sourceId: number; page: number } | null>(null);
  const r = useQuery({ queryKey: ['ufo-pages', query], queryFn: () => api.searchPages(query!.q, query!.semantic), enabled: !!query });
  return (
    <div>
      <div className="ufo-filters">
        <div className="ufo-search">
          <Search size={15} />
          <input value={text} placeholder="Search every page’s text" onChange={(e) => setText(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && text.trim() && setQuery({ q: text.trim(), semantic })} />
        </div>
        <label className="ufo-check"><input type="checkbox" checked={semantic} onChange={(e) => setSemantic(e.target.checked)} /> By meaning</label>
        <button className="btn btn-primary" disabled={!text.trim()} onClick={() => setQuery({ q: text.trim(), semantic })}>Search</button>
      </div>
      {r.isLoading && <Loading />}
      {r.error && <Alert>{errorMessage(r.error)}</Alert>}
      {r.data && r.data.length === 0 && <EmptyState title="No pages match" />}
      <ul className="ufo-hits">
        {(r.data ?? []).map((h) => (
          <li key={`${h.source_id}-${h.page_no}`}>
            <button className="link-btn" onClick={() => setViewer({ sourceId: h.source_id, page: h.page_no })}>{h.source_path} · page {h.page_no}</button>
            <p className="ufo-snippet">{h.snippet.split(/«|»/).map((part, i) => (i % 2 ? <mark key={i}>{part}</mark> : part))}</p>
          </li>
        ))}
      </ul>
      {viewer && <PageViewer sourceId={viewer.sourceId} page={viewer.page} onClose={() => setViewer(null)} />}
    </div>
  );
}

function MediaTab() {
  const m = useQuery({ queryKey: ['ufo-media'], queryFn: api.listMedia });
  const [open, setOpen] = useState<api.MediaItem | null>(null);
  const motion = useQuery({ queryKey: ['ufo-motion', open?.id], queryFn: () => api.similarMotion(open!.id), enabled: !!open?.features?.length });
  const video = useBlob(open && open.kind === 'video' ? api.fileUrl(open.source_id) : null);
  if (m.isLoading) return <Loading />;
  if (m.error) return <Alert>{errorMessage(m.error)}</Alert>;
  if (!m.data?.length) return <EmptyState title="No videos or photos yet">They’re described and tracked after the documents are scanned.</EmptyState>;
  return (
    <div className="ufo-split">
      <ul className="ufo-cases ufo-list">
        {m.data.map((x) => (
          <li key={x.id}>
            <button className={`ufo-case ${open?.id === x.id ? 'active' : ''}`} onClick={() => setOpen(x)}>
              <strong><Film size={13} /> {x.source_path}</strong>
              <span className="field-hint">{x.kind}{x.duration_s ? ` · ${x.duration_s.toFixed(1)} s` : ''}{x.width ? ` · ${x.width}×${x.height}` : ''}</span>
              {x.features?.[0] && <span className="field-hint">Motion: {x.features[0].summary}</span>}
            </button>
          </li>
        ))}
      </ul>
      <div className="ufo-pane">
        {!open ? (
          <EmptyState title="Pick a video or photo" />
        ) : (
          <div className="ufo-detail">
            <h2>{open.source_path}</h2>
            {open.kind === 'video' && (video.url ? <video className="ufo-video" src={video.url} controls /> : <Loading label="Loading video…" />)}
            {open.description && <p>{open.description}</p>}
            <p className="field-hint">The description is an AI draft from a few frames; check it against the footage.</p>
            {open.features && open.features.length > 0 && (
              <>
                <h3>Tracked objects</h3>
                <ul>{open.features.map((f) => <li key={f.id}>#{f.id}: {f.summary}</li>)}</ul>
                <h3>Videos with similar motion</h3>
                {motion.isLoading && <Loading />}
                {motion.data?.error && <p className="field-hint">{motion.data.error}</p>}
                <ul className="ufo-links">
                  {(motion.data?.matches ?? []).map((x) => (
                    <li key={x.media_id}>
                      <span className="badge">{Math.round(x.similarity * 100)}%</span> {x.source_path}
                      <span className="field-hint"> · {x.motion}</span>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function TimelineTab() {
  const t = useQuery({ queryKey: ['ufo-timeline'], queryFn: api.timeline });
  if (t.isLoading) return <Loading />;
  if (t.error) return <Alert>{errorMessage(t.error)}</Alert>;
  if (!t.data?.length) return <EmptyState title="No dated cases yet" />;
  return (
    <div className="card">
      <h3>Cases per year</h3>
      <div style={{ height: 320 }}>
        <ResponsiveContainer>
          <BarChart data={t.data}>
            <XAxis dataKey="year" stroke="var(--color-text-dim)" fontSize={12} />
            <YAxis stroke="var(--color-text-dim)" fontSize={12} allowDecimals={false} />
            <Tooltip contentStyle={{ background: 'var(--color-surface)', border: '1px solid var(--color-border)' }} formatter={(v: number) => [v, 'cases']} />
            <Bar dataKey="n" fill="var(--color-accent)" radius={[3, 3, 0, 0]} />
          </BarChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}

export function UfoPage() {
  const tab = useParams().tab ?? 'cases';
  if (!['cases', 'documents', 'media', 'timeline'].includes(tab)) return <Navigate to="/ufo/cases" replace />;
  return (
    <div className="page ufo-page-root">
      <PageHeader
        title="UFO files"
        icon={<Telescope size={20} />}
        subtitle="Released government UAP/UFO records (war.gov/ufo, National Archives), transcribed and split into cases. Each field shows the quote and page it came from; links between cases and sky checks are leads to verify, not conclusions."
      />
      <PipelineBar />
      <RouteTabs
        tabs={[
          { to: '/ufo/cases', label: 'Cases' },
          { to: '/ufo/documents', label: 'Documents' },
          { to: '/ufo/media', label: 'Videos & photos' },
          { to: '/ufo/timeline', label: 'Timeline' },
        ]}
      />
      {tab === 'cases' && <CasesTab />}
      {tab === 'documents' && <DocumentsTab />}
      {tab === 'media' && <MediaTab />}
      {tab === 'timeline' && <TimelineTab />}
    </div>
  );
}
