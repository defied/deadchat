// One screenplay: Script (with the shot panel), Characters, Props,
// References, Breakdown, Schedule, Sound, Pitch and Film agents tabs, sharing one autosaved document.

import { useCallback, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
  AlertTriangle,
  AudioLines,
  Check,
  ChevronLeft,
  Clapperboard,
  Download,
  Eraser,
  FileUp,
  Image as ImageIcon,
  Keyboard,
  LogOut,
  Share2,
  Loader2,
  Package,
  Bot,
  CalendarDays,
  ListChecks,
  Lock,
  LockOpen,
  Presentation,
  Redo2,
  Settings,
  Trash2,
  Undo2,
  Users,
} from 'lucide-react';
import * as api from '../api/screenplays';
import { getCatalog } from '../api/generate';
import type { ElementType, ScreenplayDoc } from '../api/screenplays';
import { Alert, Field, Loading, Modal, RouteTabs, errorMessage } from '../components/ui';
import { CaseMenu, ScriptEditor, type EditorApi } from '../components/screenplay/ScriptEditor';
import { CharactersTab } from '../components/screenplay/CharactersTab';
import { PropsTab } from '../components/screenplay/PropsTab';
import { FilmAgentsTab } from '../components/screenplay/FilmAgentsTab';
import { ReferencesTab } from '../components/screenplay/ReferencesTab';
import { BreakdownTab } from '../components/screenplay/BreakdownTab';
import { ScheduleTab } from '../components/screenplay/ScheduleTab';
import { planImport } from '../components/screenplay/importMatch';
import { PitchTab } from '../components/screenplay/PitchTab';
import { SoundTab } from '../components/screenplay/SoundTab';
import { ScreenplayActionsContext } from '../components/screenplay/actions';
import { useScreenplay } from '../components/screenplay/useScreenplay';
import { ScreenplayShareDialog } from '../components/screenplay/ShareDialog';
import { ReadOnlyContext } from '../components/screenplay/access';
import { CollabProvider, CommentsButton, PresenceAvatars } from '../components/screenplay/collab';
import { AssistantButton } from '../components/screenplay/Assistant';
import { ReviewButton, ReviewProvider } from '../components/screenplay/ScriptReview';
import { useAuth } from '../hooks/useAuth';
import { ELEMENTS, download, lockScenes, pageStarts, scenesLocked, parseFdx, parseFountain, printHtml, toFdx, toFountain } from '../components/screenplay/format';

const mod = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl';

export function ScreenplayPage() {
  const id = Number(useParams().id);
  const tab = useParams().tab ?? 'script';
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const s = useScreenplay(id);
  const editor = useRef<EditorApi | null>(null);
  const [curType, setCurType] = useState<ElementType | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [menu, setMenu] = useState(false);
  const [sharing, setSharing] = useState(false);
  const { user } = useAuth();
  const [error, setError] = useState<string | null>(null);
  const importRef = useRef<HTMLInputElement | null>(null);
  const actions = useMemo(() => ({ screenplayId: id, flush: s.flush, setDetail: s.setDetail }), [id, s.flush, s.setDetail]);

  const doc = s.doc;
  // Before the detail loads, act as the owner (the common case); the server enforces either way.
  const isOwner = (s.detail?.access ?? 'owner') === 'owner';
  const shareCount = s.detail?.shares?.length ?? 0;
  const onCurrentType = useCallback((t: ElementType | null) => setCurType(t), []);

  const rendering = useMemo(() => {
    const d = s.detail;
    if (!d) return 0;
    return Object.values(d.media.latest).filter((m) => m.status === 'pending').length;
  }, [s.detail]);

  const pages = useMemo(() => {
    if (!doc) return 1;
    const p = pageStarts(doc.elements);
    return p[p.length - 1] ?? 1;
  }, [doc]);
  const runtime = useMemo(() => (doc ? doc.shots.reduce((a, x) => a + (x.seconds ?? 0), 0) : 0), [doc]);

  if (s.query.isLoading || !doc) return s.query.error ? <div className="page"><Alert>{errorMessage(s.query.error)}</Alert></div> : <Loading />;

  const locked = scenesLocked(doc.elements);
  const newNumbers = locked ? doc.elements.filter((e) => e.type === 'scene' && e.text.trim() && !e.no).length : 0;

  const exportAs = (kind: 'fountain' | 'fdx' | 'pdf') => {
    setMenu(false);
    const name = (s.title || 'screenplay').replace(/[^\w\- ]+/g, '').trim() || 'screenplay';
    if (kind === 'fountain') download(`${name}.fountain`, toFountain(doc, s.title), 'text/plain');
    else if (kind === 'fdx') download(`${name}.fdx`, toFdx(doc, s.title), 'application/xml');
    else {
      const w = window.open('', '_blank');
      if (!w) {
        setError('Allow pop-ups for DeadChat to print or save a PDF.');
        return;
      }
      w.document.write(printHtml(doc, s.title));
      w.document.close();
    }
  };

  const importInto = async (f: File) => {
    setMenu(false);
    try {
      const text = await f.text();
      const parsed = /\.fdx$/i.test(f.name) ? parseFdx(text) : parseFountain(text);
      const p = planImport(doc.elements, doc.shots, parsed.elements);
      const n = (k: number, what: string) => (k ? `${k} ${what}` : '');
      const scenes = [n(p.same, 'unchanged'), n(p.changed, 'changed'), n(p.added, 'new'), n(p.removed, 'removed')].filter(Boolean).join(', ');
      const lost = p.lostShots ? ` ${p.lostShots} shot${p.lostShots === 1 ? '' : 's'} in removed scenes will go too.` : '';
      if (!window.confirm(`Replace this script with ${f.name}? Scenes: ${scenes || 'none'}. Shots, breakdown and schedule stay with the scenes they belong to.${lost} You can undo this.`)) return;
      s.update((d) => {
        const now = planImport(d.elements, d.shots, parsed.elements);
        const title = Object.fromEntries(Object.entries(parsed.titlePage).filter(([, v]) => v));
        return { ...d, elements: now.elements, shots: now.shots, titlePage: { ...d.titlePage, ...title } };
      });
    } catch (e) {
      setError(errorMessage(e));
    }
  };

  const saveLabel =
    s.saveState === 'saving' ? 'Saving…' : s.saveState === 'unsaved' ? 'Unsaved' : s.saveState === 'error' ? 'Not saved' : 'Saved';

  return (
    <ScreenplayActionsContext.Provider value={actions}>
    <ReadOnlyContext.Provider value={s.readOnly}>
    <CollabProvider screenplayId={id} tab={tab} canComment={!s.readOnly} onOpenTab={(t) => t !== tab && navigate(`/screenplays/${id}/${t}`)}>
    <ReviewProvider screenplayId={id} doc={doc} tab={tab} canEdit={!s.readOnly} update={s.update}>
    <div className="page sp-page-shell">
      <div className="sp-header">
        <Link to="/screenplays" className="icon-btn" title="All screenplays">
          <ChevronLeft size={18} />
        </Link>
        <input className="sp-title" data-comment-key="title" data-comment-label="Title" value={s.title} onChange={(e) => s.setTitle(e.target.value)} readOnly={s.readOnly} aria-label="Title" />
        <span className={`sp-save ${s.saveState}`}>
          {s.saveState === 'saving' ? <Loader2 size={12} className="spin" /> : s.saveState === 'saved' ? <Check size={12} /> : s.saveState === 'unsaved' ? null : <AlertTriangle size={12} />} {saveLabel}
        </span>
        <span className="sp-grow" />
        <span className="field-hint sp-stats">
          {pages} page{pages === 1 ? '' : 's'} · {doc.shots.length} shot{doc.shots.length === 1 ? '' : 's'}
          {runtime > 0 && ` · ${Math.floor(runtime / 60)}:${String(Math.round(runtime % 60)).padStart(2, '0')} boarded`}
        </span>
        <div className="sp-menu-wrap">
          <button className="btn btn-sm" onClick={() => setMenu(!menu)}>
            <Download size={14} /> File
          </button>
          {menu && (
            <div className="sp-menu" onMouseLeave={() => setMenu(false)}>
              <button onClick={() => exportAs('pdf')}>Print / save as PDF</button>
              <button onClick={() => exportAs('fdx')}>Export Final Draft (.fdx)</button>
              <button onClick={() => exportAs('fountain')}>Export Fountain (.fountain)</button>
              {!s.readOnly && (
                <>
                  <hr />
                  <button onClick={() => importRef.current?.click()}>
                    <FileUp size={13} /> Import over this script…
                  </button>
                </>
              )}
              {!isOwner && (
                <>
                  <hr />
                  <button
                    className="danger"
                    onClick={async () => {
                      if (!user || !window.confirm(`Leave “${s.title}”? It won’t be in your list any more until ${s.detail?.owner || 'the owner'} shares it again.`)) return;
                      try {
                        await api.unshareScreenplay(id, Number(user.id));
                        navigate('/screenplays');
                      } catch (e) {
                        setError(errorMessage(e));
                      }
                    }}
                  >
                    <LogOut size={13} /> Leave screenplay
                    </button>
                </>
              )}
            </div>
          )}
        </div>
        <PresenceAvatars />
        <ReviewButton onScript={() => tab !== 'script' && navigate(`/screenplays/${id}/script`)} />
        <CommentsButton />
        <AssistantButton screenplayId={id} tab={tab} />
        {isOwner ? (
          <button className="btn btn-sm" onClick={() => setSharing(true)} title="Share with other members">
            <Share2 size={14} /> {shareCount ? `Shared · ${shareCount}` : 'Share'}
          </button>
        ) : (
          s.detail?.access && (
            <span className="sp-shared-chip" title={`Shared with you by ${s.detail.owner}`}>
              <Share2 size={12} /> {s.detail.owner} · {s.readOnly ? 'Can view' : 'Can edit'}
            </span>
          )
        )}
        <button className="btn btn-sm" onClick={() => setSettingsOpen(true)} title="Look, image model, title page" disabled={s.readOnly}>
          <Settings size={14} />
        </button>
        <input ref={importRef} type="file" accept=".fountain,.spmd,.txt,.fdx" hidden onChange={(e) => e.target.files?.[0] && importInto(e.target.files[0])} />
      </div>

      {s.readOnly && (
        <div className="sp-readonly-note">
          {s.detail?.owner} shared this screenplay with you to view. You can read it and play everything; ask them for edit access to change it.
        </div>
      )}
      {s.saveState === 'error' && s.saveError && <Alert>Couldn’t save: {s.saveError}. Retrying as you type.</Alert>}
      {error && <Alert>{error}</Alert>}

      <RouteTabs
        tabs={[
          { to: `/screenplays/${id}/script`, label: 'Script', icon: <Clapperboard size={14} /> },
          { to: `/screenplays/${id}/characters`, label: 'Characters', icon: <Users size={14} /> },
          { to: `/screenplays/${id}/props`, label: 'Props', icon: <Package size={14} /> },
          { to: `/screenplays/${id}/references`, label: 'References', icon: <ImageIcon size={14} /> },
          { to: `/screenplays/${id}/breakdown`, label: 'Breakdown', icon: <ListChecks size={14} /> },
          { to: `/screenplays/${id}/schedule`, label: 'Schedule', icon: <CalendarDays size={14} /> },
          { to: `/screenplays/${id}/sound`, label: 'Sound', icon: <AudioLines size={14} /> },
          { to: `/screenplays/${id}/pitch`, label: 'Pitch', icon: <Presentation size={14} /> },
          { to: `/screenplays/${id}/agents`, label: 'Film agents', icon: <Bot size={14} /> },
        ]}
      />

      {tab === 'script' && (
        <>
          <div className="sp-toolbar">
            <select
              value={curType ?? ''}
              onChange={(e) => editor.current?.setType(e.target.value as ElementType)}
              aria-label="Element"
              onMouseDown={(e) => e.preventDefault() /* keep focus in the script */}
            >
              {ELEMENTS.map((x) => (
                <option key={x.type} value={x.type}>
                  {x.label} ({mod}+{x.key})
                </option>
              ))}
            </select>
            <button
              className="btn btn-sm"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                if (!editor.current?.addShot()) setError('Highlight the part of the script the shot shows, then click Generate shot (or the button that appears by the highlight).');
                else setError(null);
              }}
              title="Make a shot of the highlighted script text from an example image or video"
            >
              <Clapperboard size={14} /> Generate shot
            </button>
            <CaseMenu
              className="btn btn-sm"
              disabled={s.readOnly}
              onPick={(kind) => {
                const r = editor.current?.changeCase(kind);
                setError(
                  r === 'nothing'
                    ? 'Highlight the words to change first, or drag across several lines.'
                    : r === 'capitals'
                      ? 'Scene headings, character names, transitions and shots are always in capitals.'
                      : null,
                );
              }}
            />
            <button
              className="btn btn-sm"
              disabled={!doc.shots.length}
              title="Remove all shots. Undo brings them back."
              onClick={() => {
                const n = doc.shots.length;
                if (!window.confirm(`Clear ${n} shot${n === 1 ? '' : 's'}? Undo brings them back.`)) return;
                s.update((d) => ({ ...d, shots: [] }));
              }}
            >
              <Eraser size={14} /> Clear shots
            </button>
            <button className="icon-btn" onMouseDown={(e) => e.preventDefault()} onClick={s.undo} disabled={!s.canUndo} title={`Undo (${mod}+Z)`}>
              <Undo2 size={15} />
            </button>
            <button className="icon-btn" onMouseDown={(e) => e.preventDefault()} onClick={s.redo} disabled={!s.canRedo} title={`Redo (${mod}+Shift+Z)`}>
              <Redo2 size={15} />
            </button>
            <button
              className="btn btn-sm"
              disabled={s.readOnly || !doc.elements.some((e) => e.type === 'scene' && e.text.trim())}
              aria-pressed={locked}
              title={locked ? 'Scene numbers are locked. New scenes are numbered around them (12A). Click to go back to counting from 1.' : 'Keep each scene’s number from now on, even when scenes are added or cut'}
              onClick={() => {
                if (locked && !window.confirm('Unlock scene numbers? Scenes are counted from 1 again, so numbers on anything already printed may not match.')) return;
                s.update((d) => ({ ...d, elements: lockScenes(d.elements, !locked) }));
              }}
            >
              {locked ? <Lock size={14} /> : <LockOpen size={14} />} {locked ? 'Numbers locked' : 'Lock scene numbers'}
            </button>
            {newNumbers > 0 && !s.readOnly && (
              <button className="btn btn-sm" title="Scenes added since the lock get their number for good" onClick={() => s.update((d) => ({ ...d, elements: lockScenes(d.elements, true) }))}>
                Lock {newNumbers} new
              </button>
            )}
            <button className="icon-btn" onClick={() => setHelpOpen(true)} title="Keyboard">
              <Keyboard size={15} />
            </button>
            <span className="sp-grow" />
            {rendering > 0 && (
              <span className="sp-mini-status">
                <Loader2 size={12} className="spin" /> {rendering} rendering
              </span>
            )}
          </div>
          <ScriptEditor
            screenplayId={id}
            doc={doc}
            detail={s.detail}
            update={s.update}
            undo={s.undo}
            redo={s.redo}
            onCurrentType={onCurrentType}
            apiRef={editor}
          />
        </>
      )}
      {tab === 'agents' && <FilmAgentsTab doc={doc} update={s.update} />}
      {tab === 'props' && <PropsTab screenplayId={id} doc={doc} detail={s.detail} update={s.update} flush={s.flush} setDetail={s.setDetail} />}
      {tab === 'characters' && <CharactersTab screenplayId={id} doc={doc} detail={s.detail} update={s.update} flush={s.flush} setDetail={s.setDetail} />}
      {tab === 'breakdown' && <BreakdownTab screenplayId={id} title={s.title} doc={doc} update={s.update} undo={s.undo} canUndo={s.canUndo} flush={s.flush} onSchedule={() => navigate(`/screenplays/${id}/schedule`)} />}
      {tab === 'schedule' && <ScheduleTab title={s.title} doc={doc} detail={s.detail} update={s.update} undo={s.undo} canUndo={s.canUndo} />}
      {tab === 'sound' && <SoundTab key={params.get('scope') ?? ''} screenplayId={id} doc={doc} detail={s.detail} flush={s.flush} setDetail={s.setDetail} initialScope={params.get('scope')} />}
      {tab === 'pitch' && (
        <PitchTab
          screenplayId={id}
          title={s.title}
          doc={doc}
          detail={s.detail}
          update={s.update}
          flush={s.flush}
          setDetail={s.setDetail}
          section={(['reel', 'vision', 'treatment'] as const).find((x) => x === params.get('section')) ?? 'reel'}
          onSection={(section) => setParams({ section }, { replace: true })}
        />
      )}
      {tab === 'references' && <ReferencesTab screenplayId={id} doc={doc} detail={s.detail} flush={s.flush} setDetail={s.setDetail} />}

      {settingsOpen && (
        <SettingsModal
          doc={doc}
          title={s.title}
          update={s.update}
          onDelete={
            isOwner
              ? async () => {
                  await api.deleteScreenplay(id);
                  navigate('/screenplays');
                }
              : undefined
          }
          onClose={() => setSettingsOpen(false)}
        />
      )}
      {helpOpen && <HelpModal onClose={() => setHelpOpen(false)} />}
      {sharing && s.detail && <ScreenplayShareDialog id={id} title={s.title} detail={s.detail} onChange={s.setDetail} onClose={() => setSharing(false)} />}
    </div>
    </ReviewProvider>
    </CollabProvider>
    </ReadOnlyContext.Provider>
    </ScreenplayActionsContext.Provider>
  );
}

function SettingsModal({
  doc,
  title,
  update,
  onDelete,
  onClose,
}: {
  doc: ScreenplayDoc;
  title: string;
  update: (fn: (d: ScreenplayDoc) => ScreenplayDoc, group?: string) => void;
  /** Only the owner (or an admin) gets this. */
  onDelete?: () => Promise<void>;
  onClose: () => void;
}) {
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const cat = useQuery({ queryKey: ['media-catalog'], queryFn: getCatalog, staleTime: 60_000 });
  const images = (cat.data?.models ?? []).filter((m) => m.kind === 'image');
  const set = (p: Partial<ScreenplayDoc['settings']>, field: string) => update((d) => ({ ...d, settings: { ...d.settings, ...p } }), `settings:${field}`);
  const tp = doc.titlePage ?? {};
  const setTp = (p: Partial<NonNullable<ScreenplayDoc['titlePage']>>, field: string) => update((d) => ({ ...d, titlePage: { ...d.titlePage, ...p } }), `tp:${field}`);
  return (
    <Modal title="Screenplay settings" onClose={onClose} width={640} footer={<button className="btn btn-primary" onClick={onClose}>Done</button>}>
      <h3 className="sp-h3">Storyboard</h3>
      <div className="sp-grid2">
        <Field label="Image model" hint="Local models are free and private; hosted ones use comfy.org credits.">
          <select value={doc.settings.imageModel ?? ''} onChange={(e) => set({ imageModel: e.target.value || undefined }, 'model')}>
            <option value="">Default ({cat.data?.defaults.image ?? '…'})</option>
            {images.map((m) => (
              <option key={m.id} value={m.id} disabled={!m.available}>
                {m.label} · {m.backend === 'local' ? 'local' : m.backend === 'cloudflare' ? 'Cloudflare' : 'hosted'}{m.available ? '' : ' (unavailable)'}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Frame">
          <select value={doc.settings.ratio ?? '21:9'} onChange={(e) => set({ ratio: e.target.value as ScreenplayDoc['settings']['ratio'] }, 'ratio')}>
            <option value="21:9">2.39 : 1 scope (21:9)</option>
            <option value="16:9">16:9 HD / TV</option>
            <option value="4:3">4:3 Academy</option>
            <option value="1:1">1:1</option>
            <option value="9:16">9:16 vertical</option>
          </select>
        </Field>
      </div>
      <Field label="Visual style" hint="Added to every frame. E.g. “35mm film, muted teal and orange grade, anamorphic” or “graphite storyboard sketch”.">
        <input value={doc.settings.style ?? ''} onChange={(e) => set({ style: e.target.value }, 'style')} placeholder="Photorealistic, natural film lighting, film grain" />
      </Field>
      <p className="field-hint">Music cues use ACE-Step on your GPU box.</p>
      <h3 className="sp-h3">Title page</h3>
      <div className="sp-grid2">
        <Field label="Title"><input value={tp.title ?? title} onChange={(e) => setTp({ title: e.target.value }, 'title')} /></Field>
        <Field label="Credit"><input value={tp.credit ?? ''} onChange={(e) => setTp({ credit: e.target.value }, 'credit')} placeholder="Written by" /></Field>
        <Field label="Author(s)"><input value={tp.author ?? ''} onChange={(e) => setTp({ author: e.target.value }, 'author')} /></Field>
        <Field label="Source"><input value={tp.source ?? ''} onChange={(e) => setTp({ source: e.target.value }, 'source')} placeholder="Based on…" /></Field>
        <Field label="Draft date"><input value={tp.draftDate ?? ''} onChange={(e) => setTp({ draftDate: e.target.value }, 'draft')} /></Field>
        <Field label="Contact"><textarea rows={2} value={tp.contact ?? ''} onChange={(e) => setTp({ contact: e.target.value }, 'contact')} /></Field>
      </div>
      {onDelete && (
        <div className="sp-danger-zone">
          <div>
            <strong>Delete this screenplay</strong>
            <p className="field-hint">Removes the script, shots, characters, props, pitch, comments and everything generated for it, for everyone it’s shared with. This can’t be undone.</p>
          </div>
          <button
            className="btn btn-danger"
            disabled={deleting}
            onClick={async () => {
              if (!window.confirm(`Delete “${title}” and everything in it? This can’t be undone.`)) return;
              setDeleting(true);
              setDeleteError(null);
              try {
                await onDelete();
              } catch (e) {
                setDeleteError(errorMessage(e));
                setDeleting(false);
              }
            }}
          >
            <Trash2 size={14} /> {deleting ? 'Deleting…' : 'Delete screenplay'}
          </button>
          {deleteError && <Alert>{deleteError}</Alert>}
        </div>
      )}
    </Modal>
  );
}

function HelpModal({ onClose }: { onClose: () => void }) {
  const rows: Array<[string, string]> = [
    ['Enter', 'New element (Scene → Action, Character → Dialogue, Dialogue → Action, Transition → Scene)'],
    ['Enter on an empty line', 'Back to Action'],
    ['Tab', 'Action → Character → Transition → Scene; Dialogue ↔ Parenthetical'],
    ['Shift+Tab', 'The other way'],
    [`${mod}+1 … ${mod}+8, ${mod}+0`, ELEMENTS.map((e) => `${e.key} ${e.label}`).join(', ')],
    ['Shift+Enter', 'Line break inside an element'],
    ['↑ / ↓ / → / Enter in a suggestion list', 'Choose and accept (scene headings, character names, transitions)'],
    [`${mod}+Z / ${mod}+Shift+Z`, 'Undo / redo'],
    ['Shift+F3', 'Change the case of the highlighted text: CAPITALS → lowercase → Sentence case'],
    ['Backspace at the start', 'Join with the line above'],
  ];
  return (
    <Modal title="Keyboard" onClose={onClose} width={640}>
      <table className="data-table">
        <tbody>
          {rows.map(([k, v]) => (
            <tr key={k}>
              <td><kbd>{k}</kbd></td>
              <td>{v}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Modal>
  );
}
