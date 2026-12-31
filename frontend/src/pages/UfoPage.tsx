// UFO files: browse and cross-reference cases pulled out of the released government records.
// Every field shows the quote and page it came from; fields whose quote wasn't found in the
// transcript are marked unverified.

import { useEffect, useMemo, useRef, useState } from 'react';
import { Navigate, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { createPortal } from 'react-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bar, BarChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { AlertTriangle, CheckCircle2, ExternalLink, FileText, Film, Link2, MessageSquare, Pause, Play, RefreshCw, Search, Share2, Telescope } from 'lucide-react';
import * as api from '../api/ufo';
import { Alert, EmptyState, Loading, Modal, PageHeader, RouteTabs, errorMessage } from '../components/ui';
import { useBlob } from '../components/cases/blobs';
import type { ChatAgentRef } from '../api/chat';
import { AgentPanel, type Beside } from '../components/ufo/AgentPanel';
import { Connections } from '../components/ufo/Connections';
import { GraphTab } from '../components/ufo/GraphTab';
import { UfoNavContext, useUfoNav, type UfoNav } from '../components/ufo/nav';

const STAGE_LABEL: Record<string, string> = {
  scan: 'Scan folder',
  register: 'Hash & dedupe',
  catalog: 'Match official index',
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
  similar: 'Compare files',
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
  // Outside the tab's containers, which would otherwise clip it.
  return createPortal(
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
    </Modal>,
    document.body,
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
  const nav = useUfoNav();
  const media = useQuery({ queryKey: ['ufo-case-media', id], queryFn: () => api.caseMedia(id) });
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
        {' · '}<button className="link-btn" onClick={() => nav.showGraph({ focus: [`case:${id}`] })}><Share2 size={12} /> Show on the graph</button>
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

      <h3><Film size={15} /> Videos and photos</h3>
      {media.data?.length ? <Connections items={media.data} /> : <p className="field-hint">{media.isLoading ? 'Looking…' : 'None linked to this case or its document.'}</p>}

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

/** Bring the opened item into view when it opened below the fold, e.g. from a citation in the chat. */
function useReveal(id: number | null) {
  const ref = useRef<HTMLDivElement>(null);
  // The pipeline box above pushes everything down once it has loaded.
  const settled = !useQuery({ queryKey: ['ufo-status'], queryFn: api.getStatus }).isLoading;
  useEffect(() => {
    if (id && settled && ref.current && ref.current.getBoundingClientRect().top > window.innerHeight * 0.4) ref.current.scrollIntoView({ block: 'start' });
  }, [id, settled]);
  return ref;
}

function CasesTab() {
  const [draft, setDraft] = useState<api.CaseFilters>({ explained: '' });
  const [filters, setFilters] = useState<api.CaseFilters>({ explained: '' });
  const [page, setPage] = useState(0);
  const [params] = useSearchParams();
  const nav = useUfoNav();
  const openId = Number(params.get('case')) || null;
  const setOpenId = nav.openCase;
  const pane = useReveal(openId);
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
      <div className="ufo-pane" ref={pane}>{openId ? <CaseDetail id={openId} onOpenCase={setOpenId} /> : <EmptyState title="Pick a case">Every field links to the quote and page it came from.</EmptyState>}</div>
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

const isReport = (c: api.Connection) => c.kind === 'possible_report' || (c.node.type === 'document' && ['official', 'related'].includes(c.kind));

function MediaDetail({ id, item }: { id: number; item: api.MediaItem | undefined }) {
  const nav = useUfoNav();
  const f = useQuery({ queryKey: ['ufo-file', id], queryFn: () => api.getFileInfo(id) });
  const kind = f.data?.kind;
  const file = useBlob(kind === 'video' || kind === 'image' ? api.fileUrl(id) : null);
  if (f.isLoading) return <Loading />;
  if (f.error) return <Alert>{errorMessage(f.error)}</Alert>;
  const d = f.data!;
  const reports = d.connections.filter(isReport);
  const others = d.connections.filter((c) => !isReport(c));
  return (
    <div className="ufo-detail">
      <h2>{d.title}</h2>
      <p className="field-hint">
        {d.path}
        {d.index && ` · ${[d.index.id, d.index.date, d.index.location, d.index.agency].filter(Boolean).join(' · ')}`}
        {d.index?.url && <> · <a href={d.index.url} target="_blank" rel="noopener noreferrer">Official page <ExternalLink size={11} /></a></>}
        {' · '}<button className="link-btn" onClick={() => nav.showGraph({ focus: [`file:${id}`], depth: 2 })}><Share2 size={12} /> Show on the graph</button>
      </p>
      {file.failed && <Alert>The file couldn’t be loaded.</Alert>}
      {kind === 'video' && !file.failed && (file.url ? <video className="ufo-video" src={file.url} controls /> : <Loading label="Loading video…" />)}
      {kind === 'image' && file.url && <img className="ufo-video" src={file.url} alt={d.title} style={{ objectFit: 'contain' }} />}

      <h3><FileText size={15} /> Reports about it</h3>
      {reports.length > 0 ? <Connections items={reports} /> : <p className="field-hint">{d.index ? 'The official index names no report for it, and no case matches its year and place.' : 'It isn’t in the official index, and nobody has linked a report.'}</p>}

      {d.index?.description && <><h3>Official description</h3><p>{d.index.description}</p></>}
      {item?.description && (
        <>
          <h3>AI description</h3>
          <p>{item.description}</p>
          <p className="field-hint">A draft from a few frames; check it against the footage.</p>
        </>
      )}
      {!!item?.features?.length && <><h3>Tracked objects</h3><ul>{item.features.map((x) => <li key={x.id}>#{x.id}: {x.summary}</li>)}</ul></>}
      {others.length > 0 && <><h3><Link2 size={15} /> Also connected</h3><Connections items={others} /></>}
    </div>
  );
}

function MediaTab() {
  const m = useQuery({ queryKey: ['ufo-media'], queryFn: api.listMedia });
  const nav = useUfoNav();
  const [params] = useSearchParams();
  const openId = Number(params.get('file')) || null;
  const pane = useReveal(m.data ? openId : null);
  const [text, setText] = useState('');
  const [withReport, setWithReport] = useState(false);
  if (m.isLoading) return <Loading />;
  if (m.error) return <Alert>{errorMessage(m.error)}</Alert>;
  if (!m.data?.length && !openId) return <EmptyState title="No videos or photos yet">They’re described and tracked after the documents are scanned.</EmptyState>;
  const items = (m.data ?? []).filter((x) => (!withReport || x.reports > 0) && `${x.title ?? ''} ${x.source_path}`.toLowerCase().includes(text.trim().toLowerCase()));
  return (
    <div className="ufo-split">
      <div className="ufo-list">
        <div className="ufo-filters">
          <div className="ufo-search"><Search size={15} /><input value={text} placeholder="Title or file name" onChange={(e) => setText(e.target.value)} /></div>
          <label className="ufo-check"><input type="checkbox" checked={withReport} onChange={(e) => setWithReport(e.target.checked)} /> With a report</label>
        </div>
        <ul className="ufo-cases">
          {items.map((x) => (
            <li key={x.id}>
              <button className={`ufo-case ${openId === x.source_id ? 'active' : ''}`} onClick={() => nav.openFile(x.source_id)}>
                <strong><Film size={13} /> {x.title ?? x.source_path.split('/').pop()}</strong>
                <span className="field-hint">{x.source_path.split('/').pop()}{x.duration_s ? ` · ${x.duration_s.toFixed(1)} s` : ''}{x.width ? ` · ${x.width}×${x.height}` : ''}</span>
                {x.features?.[0] && <span className="field-hint">Motion: {x.features[0].summary}</span>}
                {x.reports > 0 && <span className="badge badge-accent">{x.reports} report{x.reports === 1 ? '' : 's'}</span>}
              </button>
            </li>
          ))}
        </ul>
        {items.length === 0 && <EmptyState title="Nothing matches" />}
      </div>
      <div className="ufo-pane" ref={pane}>
        {openId ? <MediaDetail key={openId} id={openId} item={m.data?.find((x) => x.source_id === openId)} /> : <EmptyState title="Pick a video or photo">Its reports and look-alikes show here.</EmptyState>}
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

/** What the chat can be told is open. */
function useBeside(tab: string): Beside | null {
  const [params] = useSearchParams();
  const node = tab === 'cases' ? params.get('case') && `case:${params.get('case')}` : tab === 'media' ? params.get('file') && `file:${params.get('file')}` : tab === 'graph' ? params.get('node') : null;
  const n = useQuery({ queryKey: ['ufo-node', node], queryFn: () => api.getNode(node!), enabled: !!node });
  if (!node || !n.data) return null;
  const [type, id] = node.split(':');
  return { cite: type === 'case' || type === 'file' ? `[${type} ${id}]` : `${type} (graph id ${node}):`, label: n.data.node.label };
}

const PANEL_KEY = 'dc.ufoChatOpen';

export function UfoPage() {
  const tab = useParams().tab ?? 'cases';
  const navigate = useNavigate();
  const qc = useQueryClient();
  const location = useLocation();
  const ask = (location.state as { ask?: ChatAgentRef } | null)?.ask ?? null;
  const [chatOpen, setChatOpen] = useState(() => !!ask || localStorage.getItem(PANEL_KEY) === '1');
  useEffect(() => localStorage.setItem(PANEL_KEY, chatOpen ? '1' : '0'), [chatOpen]);
  const [viewer, setViewer] = useState<{ sourceId: number; page: number } | null>(null);
  const [notice, setNotice] = useState('');
  const beside = useBeside(tab);

  const shell = useRef<HTMLDivElement>(null);
  const nav = useMemo((): UfoNav => {
    // On a small screen the chat covers the page, so step aside to show what was opened.
    const go = (to: string) => {
      if (shell.current && shell.current.clientWidth <= 900) setChatOpen(false);
      navigate(to);
    };
    const openCase = (id: number) => go(`/ufo/cases?case=${id}`);
    const openFile = (id: number, page?: number) => {
      setNotice('');
      if (page) return setViewer({ sourceId: id, page });
      qc.fetchQuery({ queryKey: ['ufo-file', id], queryFn: () => api.getFileInfo(id), staleTime: 60_000 })
        .then((f) => (f.kind === 'pdf' || f.kind === 'text' ? setViewer({ sourceId: id, page: 1 }) : go(`/ufo/media?file=${id}`)))
        .catch((e) => setNotice(errorMessage(e, 'Could not open that file')));
    };
    const showGraph: UfoNav['showGraph'] = (v) => {
      const p = new URLSearchParams({ focus: v.focus.join('|') });
      if (v.depth === 2) p.set('depth', '2');
      if (v.kinds) p.set('kinds', v.kinds.join(','));
      go(`/ufo/graph?${p}`);
    };
    const openNode = (id: string) => {
      const [type, n] = id.split(':');
      if (type === 'case') openCase(Number(n));
      else if (type === 'file') openFile(Number(n));
      else showGraph({ focus: [id] });
    };
    return { openCase, openFile, showGraph, openNode };
  }, [navigate, qc]);

  if (!['cases', 'documents', 'media', 'graph', 'timeline'].includes(tab)) return <Navigate to="/ufo/cases" replace />;
  return (
    <UfoNavContext.Provider value={nav}>
      <div className="ufo-shell" ref={shell}>
        <div className="page ufo-page-root">
          <PageHeader
            title="UFO files"
            icon={<Telescope size={20} />}
            subtitle="Released government UAP/UFO records (war.gov/ufo, National Archives), transcribed and split into cases. Each field shows the quote and page it came from; links between cases and sky checks are leads to verify, not conclusions."
            actions={!chatOpen && <button className="btn btn-primary" onClick={() => setChatOpen(true)}><MessageSquare size={15} /> Ask the agents</button>}
          />
          {tab !== 'graph' && <PipelineBar />}
          <RouteTabs
            tabs={[
              { to: '/ufo/cases', label: 'Cases' },
              { to: '/ufo/documents', label: 'Documents' },
              { to: '/ufo/media', label: 'Videos & photos' },
              { to: '/ufo/graph', label: 'Graph' },
              { to: '/ufo/timeline', label: 'Timeline' },
            ]}
          />
          {notice && <Alert onClose={() => setNotice('')}>{notice}</Alert>}
          {tab === 'cases' && <CasesTab />}
          {tab === 'documents' && <DocumentsTab />}
          {tab === 'media' && <MediaTab />}
          {tab === 'graph' && <GraphTab onAsk={() => setChatOpen(true)} />}
          {tab === 'timeline' && <TimelineTab />}
        </div>
        {chatOpen && <AgentPanel beside={beside} ask={ask} onClose={() => setChatOpen(false)} />}
        {viewer && <PageViewer key={`${viewer.sourceId}-${viewer.page}`} sourceId={viewer.sourceId} page={viewer.page} onClose={() => setViewer(null)} />}
      </div>
    </UfoNavContext.Provider>
  );
}
