// Screenplays: the script document (written only by the user), plus the
// example frames, music cues, character photos and reference images DeadChat
// keeps in step with it.

import { holdWhilePaused } from '../middleware/holdWhilePaused';
import { Router, Request, Response, NextFunction } from 'express';
import { authenticate } from '../middleware/auth';
import { ELEMENT_TYPES, TAG_CATEGORIES, emptyDoc, type Character, type Pitch, type Production, type Reel, type ReelItem, type SceneTag, type Screenplay, type ScreenplayDoc, type ScreenplayMedia, type ShotSwap } from '../services/screenplay/types';
import fs from 'fs';
import os from 'os';
import multer from 'multer';
import { saveMedia, saveMediaFile } from '../services/mediaStore';
import { createHunt, getHunt, keepCandidate, listHunts } from '../services/screenplay/sounds/gatherer';
import { addComment, deleteComment, editComment, getComment, listComments, resolveComment } from '../services/screenplay/comments';
import { notifyScreenplay } from '../ws/screenplayRooms';
import { markApplied, reviewState, setAccepted, startReview } from '../services/screenplay/review';
import { answerSuggestions, breakdownState, startBreakdown } from '../services/screenplay/breakdown';
import { accessTo, atLeast, listShares, ownerName, removeShare, setShare, shareableMembers, shareCounts, sharedWith, type Access } from '../services/screenplay/shares';
import { AGENT_IDS, enterAgentPrompts, listAgents } from '../services/screenplay/agents';
import { askAssistant, clearMessages, listMessages } from '../services/screenplay/assistant/assistant';
import { getShelfSettings, shelfFor, updateShelfSettings } from '../services/screenplay/assistant/shelf';
import { addFeedback, dueQuestion, feedbackMarkdown, listFeedback, putOff, updateFeedback } from '../services/screenplay/assistant/feedback';
import { adminOnly } from '../middleware/adminOnly';
import { cleanSetup } from '../services/screenplay/cinema';
import { addExample, generateFrame, retrim } from '../services/screenplay/examples/examples';
import { activeFinds, createFind, findMore, getFind, keepFound, latestFind, ownQueries, propTarget } from '../services/screenplay/finds/finder';
import { queueLines, voiceTarget } from '../services/screenplay/voices';
import { getLatestCharacterAsset, listCharacters as listStudioCharacters } from '../services/characters';
import { getAsset } from '../services/assetPipeline';
import * as store from '../services/screenplay/store';
import {
  REF_VIEWS,
  addReference,
  musicStale,
  refreshShots,
  queueCharacterRefs,
  castCharacter,
  queuePropDrawing,
  refineAppearance,
  scheduleReconcile,
  syncJobs,
  type RefView,
} from '../services/screenplay/render';
import { planMusic } from '../services/screenplay/prompts';

const router = Router();
router.use(authenticate);

async function wrap(res: Response, fn: () => Promise<unknown> | unknown): Promise<void> {
  try {
    const out = await fn();
    if (!res.headersSent) res.json(out);
  } catch (e) {
    if (e instanceof store.VersionConflict) {
      res.status(409).json({ error: e.message, current: e.current });
      return;
    }
    if (!res.headersSent) res.status((e as { status?: number }).status ?? 400).json({ error: (e as Error).message });
  }
}

// Owner, admin, or a member it's shared with. Reading needs view access;
// anything that changes the screenplay (any other method) needs edit access.
function owned(req: Request, res: Response, next: NextFunction): void {
  const sp = store.getScreenplay(Number(req.params.id));
  const access = sp ? accessTo(sp.id, sp.userId, req.user!) : null;
  if (!sp || !access) {
    res.status(404).json({ error: 'Screenplay not found' });
    return;
  }
  if (req.method !== 'GET' && !res.locals.viewEnough && !atLeast(access, 'editor')) {
    res.status(403).json({ error: 'This screenplay is shared with you to view only' });
    return;
  }
  res.locals.sp = sp;
  res.locals.access = access;
  // This screenplay's own film-agent instructions apply for the rest of the request.
  enterAgentPrompts(sp.doc.agentPrompts);
  next();
}

const sp = (res: Response): Screenplay => res.locals.sp as Screenplay;

// ── validation ───────────────────────────────────────────────────────────────

const str = (v: unknown, max: number): string | undefined => (typeof v === 'string' ? v.slice(0, max) : undefined);
const num = (v: unknown, min: number, max: number): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : undefined;
const id = (v: unknown): string => (typeof v === 'string' && /^[\w-]{1,40}$/.test(v) ? v : '');

function oneOf<T extends string>(v: unknown, opts: readonly T[]): T | undefined {
  return opts.includes(v as T) ? (v as T) : undefined;
}

/** Keep only well-formed fields, with sane sizes. */
function cleanPitch(p: any): Pitch | undefined { // eslint-disable-line @typescript-eslint/no-explicit-any
  if (!p || typeof p !== 'object') return undefined;
  const v = p.vision && typeof p.vision === 'object' ? p.vision : {};
  const r = p.reel && typeof p.reel === 'object' ? p.reel : {};
  const rowId = (x: unknown): number | undefined => (typeof x === "number" && Number.isSafeInteger(x) && x > 0 ? x : undefined);
  const items: ReelItem[] = (Array.isArray(r.items) ? r.items : [])
    .slice(0, 300)
    .map((it: any): ReelItem | null => { // eslint-disable-line @typescript-eslint/no-explicit-any
      const src = it?.source ?? {};
      const source: ReelItem['source'] | null =
        src.kind === 'upload' && rowId(src.mediaRowId) ? { kind: 'upload', mediaRowId: rowId(src.mediaRowId)! } : src.kind === 'frame' && id(src.shotId) ? { kind: 'frame', shotId: id(src.shotId) } : null;
      if (!id(it?.id) || !source) return null;
      const inS = num(it?.in, 0, 36000);
      const outS = num(it?.out, 0, 36000);
      return {
        id: id(it.id),
        source,
        ...(inS !== undefined ? { in: inS } : {}),
        ...(outS !== undefined && (inS === undefined || outS > inS) ? { out: outS } : {}),
        ...(num(it?.hold, 0.5, 60) !== undefined ? { hold: num(it.hold, 0.5, 60) } : {}),
        ...(str(it?.caption, 300) ? { caption: str(it.caption, 300) } : {}),
      };
    })
    .filter((x: ReelItem | null): x is ReelItem => !!x);
  const st = r.soundtrack;
  const soundtrack: Reel['soundtrack'] =
    st?.kind === 'upload' && rowId(st.mediaRowId) ? { kind: 'upload', mediaRowId: rowId(st.mediaRowId)! } : st?.kind === 'cue' && id(st.shotId) ? { kind: 'cue', shotId: id(st.shotId) } : undefined;
  return {
    logline: str(p.logline, 600),
    vision: {
      statement: str(v.statement, 20000),
      tone: str(v.tone, 4000),
      look: str(v.look, 4000),
      sound: str(v.sound, 4000),
      themes: str(v.themes, 4000),
      audience: str(v.audience, 4000),
      whyNow: str(v.whyNow, 4000),
      comps: (Array.isArray(v.comps) ? v.comps : []).map((c: unknown) => str(c, 200)).filter((c: string | undefined): c is string => !!c?.trim()).slice(0, 20),
      moodboard: (Array.isArray(v.moodboard) ? v.moodboard : []).map(rowId).filter((x: number | undefined): x is number => !!x).slice(0, 60),
    },
    treatment: str(p.treatment, 200000),
    reel: {
      items,
      ...(soundtrack ? { soundtrack } : {}),
      ...(r.openCard === false ? { openCard: false } : {}),
      ...(str(r.endCard, 300) ? { endCard: str(r.endCard, 300) } : {}),
    },
  };
}


function cleanSwap(raw: unknown): ShotSwap | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const w = raw as Record<string, unknown>;
  const map = (v: unknown) =>
    Object.fromEntries(
      Object.entries(v && typeof v === 'object' ? (v as Record<string, unknown>) : {})
        .slice(0, 20)
        .map(([k, x]) => [k.trim().slice(0, 80), id(x)])
        .filter(([k, x]) => k && x),
    );
  const people = map(w.people);
  const objects = map(w.objects);
  if (w.on !== true && !Object.keys(people).length && !Object.keys(objects).length) return undefined;
  return { ...(w.on === true ? { on: true } : {}), ...(Object.keys(people).length ? { people } : {}), ...(Object.keys(objects).length ? { objects } : {}) };
}

const date = (v: unknown): string | undefined => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v)) ? v : undefined);

/** Rows with a usable, unique id. */
function rows<T extends { id: string }>(v: unknown, max: number, make: (x: Record<string, unknown>) => T | null): T[] {
  const seen = new Set<string>();
  return (Array.isArray(v) ? v : [])
    .slice(0, max)
    .map((x) => (x && typeof x === 'object' ? make(x as Record<string, unknown>) : null))
    .filter((x): x is T => !!x && !!x.id && !seen.has(x.id) && !!seen.add(x.id));
}

function cleanProduction(raw: unknown): Production | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const p = raw as Record<string, unknown>;
  const int = (v: unknown, min: number, max: number) => {
    const n = num(v, min, max);
    return n === undefined ? undefined : Math.round(n);
  };
  const out: Production = {
    scenes: rows(p.scenes, 5000, (s) => ({ id: id(s.id), synopsis: str(s.synopsis, 600), eighths: int(s.eighths, 1, 800), minutes: int(s.minutes, 1, 6000) })),
    tags: rows(p.tags, 20000, (t): SceneTag | null => {
      const cat = oneOf(t.cat, TAG_CATEGORIES);
      const name = str(t.name, 120)?.trim();
      return id(t.scene) && cat && name ? { id: id(t.id), scene: id(t.scene), cat, name, ...(t.off === true ? { off: true } : {}) } : null;
    }),
    days: rows(p.days, 400, (d) => ({ id: id(d.id), date: date(d.date), note: str(d.note, 600) })),
    strips: rows(p.strips, 5000, (s) => (id(s.day) ? { id: id(s.id), day: id(s.day) } : null)),
    // Dates can be blank while someone is filling them in.
    away: rows(p.away, 500, (a) => (str(a.who, 120)?.trim() ? { id: id(a.id), who: str(a.who, 120)!, from: date(a.from) ?? '', to: date(a.to) ?? '' } : null)),
    start: date(p.start),
    daysOff: Array.isArray(p.daysOff) ? [...new Set(p.daysOff)].filter((x): x is number => Number.isInteger(x) && (x as number) >= 0 && (x as number) <= 6) : undefined,
    maxEighths: int(p.maxEighths, 1, 400),
    maxHours: num(p.maxHours, 1, 24),
  };
  return Object.values(out).some((v) => (Array.isArray(v) ? v.length : v !== undefined)) || out.daysOff ? out : undefined;
}

export function cleanDoc(raw: unknown): ScreenplayDoc {
  const d = (raw ?? {}) as Partial<ScreenplayDoc>;
  const base = emptyDoc();
  const elements = (Array.isArray(d.elements) ? d.elements : [])
    .slice(0, 20000)
    .map((e) => ({ id: id(e?.id), type: oneOf(e?.type, ELEMENT_TYPES) ?? 'action', text: str(e?.text, 20000) ?? '', ...(e?.type === 'scene' && typeof e.no === 'string' && /^[A-Z\d]{1,12}$/.test(e.no) ? { no: e.no } : {}) }))
    .filter((e) => e.id);
  const shots = (Array.isArray(d.shots) ? d.shots : []).slice(0, 5000).map((s) => {
    const swap = cleanSwap(s?.swap);
    return {
      id: id(s?.id),
      anchorId: id(s?.anchorId),
      excerpt: str(s?.excerpt, 4000),
      ...(Number.isSafeInteger(s?.example) && (s?.example ?? 0) > 0 ? { example: s.example } : {}),
      setup: cleanSetup(s?.setup),
      ...(swap ? { swap } : {}),
      ...(s?.pick === 'example' || s?.pick === 'generated' ? { pick: s.pick } : {}),
      seconds: num(s?.seconds, 0, 3600),
      music: str(s?.music, 600),
    };
  }).filter((s) => s.id && s.anchorId);
  const characters: Character[] = (Array.isArray(d.characters) ? d.characters : []).slice(0, 500).map((c) => ({
    id: id(c?.id),
    name: str(c?.name, 120) ?? '',
    kind: oneOf(c?.kind, ['human', 'animal', 'creature', 'robot', 'alien', 'spirit', 'other'] as const),
    species: str(c?.species, 120),
    age: str(c?.age, 40),
    gender: str(c?.gender, 60),
    role: str(c?.role, 120),
    appearance: str(c?.appearance, 3000),
    wardrobe: str(c?.wardrobe, 1500),
    personality: str(c?.personality, 3000),
    backstory: str(c?.backstory, 8000),
    voice: str(c?.voice, 1000),
    notes: str(c?.notes, 4000),
    primaryRefId: num(c?.primaryRefId, 1, Number.MAX_SAFE_INTEGER),
    ...(c?.placeholder === true ? { placeholder: true } : {}),
    ...(c?.voiceRef?.kind === 'upload' && Number.isSafeInteger(c.voiceRef.mediaRowId) && c.voiceRef.mediaRowId > 0
      ? { voiceRef: { kind: 'upload' as const, mediaRowId: c.voiceRef.mediaRowId } }
      : c?.voiceRef?.kind === 'studio' && Number.isSafeInteger(c.voiceRef.characterId) && c.voiceRef.characterId > 0
        ? { voiceRef: { kind: 'studio' as const, characterId: c.voiceRef.characterId } }
        : {}),
  })).filter((c) => c.id);
  const s = d.settings ?? {};
  const t = d.titlePage ?? {};
  const pitch = cleanPitch(d.pitch);
  const production = cleanProduction(d.production);
  const props = (Array.isArray(d.props) ? d.props : []).slice(0, 500).map((p) => ({
    id: id(p?.id),
    name: str(p?.name, 120) ?? '',
    aliases: str(p?.aliases, 300),
    description: str(p?.description, 1500),
    primaryRefId: num(p?.primaryRefId, 1, Number.MAX_SAFE_INTEGER),
  })).filter((p) => p.id);
  const agentPrompts = Object.fromEntries(
    Object.entries(d.agentPrompts && typeof d.agentPrompts === 'object' ? (d.agentPrompts as Record<string, unknown>) : {})
      .filter(([k, v]) => AGENT_IDS().includes(k) && typeof v === 'string' && v.trim())
      .map(([k, v]) => [k, (v as string).slice(0, 8000)]),
  );
  return {
    ...(pitch ? { pitch } : {}),
    ...(production ? { production } : {}),
    elements: elements.length ? elements : base.elements,
    shots,
    characters,
    ...(props.length ? { props } : {}),
    ...(Object.keys(agentPrompts).length ? { agentPrompts } : {}),
    settings: {
      imageModel: str(s.imageModel, 80),
      ratio: oneOf(s.ratio, ['16:9', '21:9', '4:3', '1:1', '9:16'] as const) ?? base.settings.ratio,
      style: str(s.style, 600),
      paused: s.paused === true ? true : undefined,
    },
    titlePage: {
      title: str(t.title, 200),
      credit: str(t.credit, 100),
      author: str(t.author, 300),
      source: str(t.source, 300),
      contact: str(t.contact, 600),
      draftDate: str(t.draftDate, 60),
    },
  };
}

// ── views ────────────────────────────────────────────────────────────────────

function mediaView(rows: ScreenplayMedia[]) {
  // Frames, clips and music: the newest row (maybe still rendering) and the newest finished one.
  const latest: Record<string, ScreenplayMedia> = {};
  const lastReady: Record<string, ScreenplayMedia> = {};
  const other: ScreenplayMedia[] = [];
  for (const r of rows) {
    if (r.role === 'frame' || r.role === 'music' || r.role === 'clip') {
      const k = `${r.role}:${r.target}`;
      if (r.status !== 'superseded') latest[k] = r;
      if (r.status === 'ready') lastReady[k] = r;
    } else if (r.status !== 'superseded') other.push(r);
  }
  return { latest, lastReady, other };
}

function detail(s: Screenplay) {
  syncJobs(s.id);
  return {
    screenplay: s,
    /** Per shot: its music cue's description, and whether the cue waits for refresh. */
    music: Object.fromEntries(s.doc.shots.map((shot) => [shot.id, { prompt: planMusic(shot).prompt, stale: musicStale(s.id, shot) }])),
    media: mediaView(store.listMedia(s.id)),
  };
}

// ── routes ───────────────────────────────────────────────────────────────────

router.get('/', (req, res) =>
  wrap(res, () => {
    const counts = shareCounts();
    const own = store.listScreenplays(req.user!.id).map((p) => ({ ...p, role: 'owner' as Access, sharedBy: null as string | null, sharedWith: counts.get(p.id) ?? 0 }));
    const shared = sharedWith(req.user!.id)
      .map((x) => {
        const p = store.getScreenplay(x.screenplayId);
        if (!p) return null;
        const summary = store.listScreenplays(p.userId).find((y) => y.id === p.id);
        return summary ? { ...summary, role: x.role as Access, sharedBy: x.owner, sharedWith: counts.get(p.id) ?? 0 } : null;
      })
      .filter((x): x is NonNullable<typeof x> => !!x);
    return { screenplays: [...own, ...shared].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)) };
  }),
);

// Members a screenplay can be shared with (before /:id).
router.get('/members', (req, res) => wrap(res, () => ({ members: shareableMembers(req.user!.id, String(req.query.q ?? '').slice(0, 50)) })));

// The film agents and their default instructions (the Film agents tab).
router.get('/agents', (_req, res) => wrap(res, () => ({ agents: listAgents() })));

// Improvement ideas from the assistant chat, for admins to review.
router.get('/feedback', adminOnly, (req, res) =>
  wrap(res, () => {
    const list = listFeedback(str(req.query.status, 20) || undefined);
    return { feedback: list, markdown: feedbackMarkdown(list) };
  }),
);
router.patch('/feedback/:fid', adminOnly, (req, res) => wrap(res, () => ({ feedback: updateFeedback(Number(req.params.fid), req.body ?? {}) })));

// The affiliate ids behind the assistant's shop sidebar.
router.get('/shelf-settings', adminOnly, (_req, res) => wrap(res, () => ({ settings: getShelfSettings() })));
router.put('/shelf-settings', adminOnly, (req, res) => wrap(res, () => ({ settings: updateShelfSettings(req.body ?? {}) })));

router.post('/', (req, res) =>
  wrap(res, () => {
    const title = (str(req.body?.title, 200) ?? '').trim() || 'Untitled screenplay';
    const doc = req.body?.doc ? cleanDoc(req.body.doc) : emptyDoc();
    if (!doc.titlePage?.title) doc.titlePage = { ...doc.titlePage, title };
    return { screenplay: store.createScreenplay(req.user!.id, title, doc) };
  }),
);

router.get('/:id', owned, (_req, res) =>
  wrap(res, () => {
    scheduleReconcile(sp(res).id, 250);
    return withSharing(res, detail(sp(res)));
  }),
);

/** Your access, and who else the screenplay is shared with. */
function withSharing<T extends object>(res: Response, d: T) {
  const s = sp(res);
  return { ...d, access: res.locals.access as Access, owner: ownerName(s.userId), shares: listShares(s.id) };
}

const ownerOnly = (res: Response) => {
  if (res.locals.access !== 'owner') throw Object.assign(new Error('Only the owner can do that'), { status: 403 });
};

router.put('/:id/shares/:userId', owned, (req, res) =>
  wrap(res, () => {
    ownerOnly(res);
    const s = sp(res);
    setShare(s.id, s.userId, Number(req.params.userId), req.body?.role === 'editor' ? 'editor' : 'viewer', req.user!.id);
    return withSharing(res, detail(s));
  }),
);

// The owner removes someone, or a member leaves a screenplay shared with them (viewers too).
router.delete('/:id/shares/:userId', (_req, res, next) => {
  res.locals.viewEnough = true; // leaving needs only view access
  next();
}, owned, (req, res) =>
  wrap(res, () => {
    const s = sp(res);
    const target = Number(req.params.userId);
    if (target !== req.user!.id) ownerOnly(res);
    removeShare(s.id, target);
    return target === req.user!.id && res.locals.access !== 'owner' ? { left: true } : withSharing(res, detail(s));
  }),
);

router.put('/:id', owned, (req, res) =>
  wrap(res, () => {
    const version = Number(req.body?.version);
    if (!Number.isInteger(version)) throw new Error('version is required');
    const saved = store.saveScreenplay(sp(res).id, version, {
      title: str(req.body?.title, 200)?.trim() || undefined,
      doc: req.body?.doc ? cleanDoc(req.body.doc) : undefined,
    });
    scheduleReconcile(saved.id, 300);
    notifyScreenplay(saved.id, { type: 'sp:changed', version: saved.version, by: req.user!.id });
    return { version: saved.version, updatedAt: saved.updatedAt };
  }),
);

// Comments on highlighted text. Everyone it's shared with reads them; editors
// and the owner write, reply and resolve; authors edit theirs; authors or the
// owner delete.
const commentsChanged = (id: number) => notifyScreenplay(id, { type: 'sp:comments' });

router.get('/:id/comments', owned, (_req, res) => wrap(res, () => ({ comments: listComments(sp(res).id) })));

router.post('/:id/comments', owned, (req, res) =>
  wrap(res, () => {
    const c = addComment(sp(res).id, req.user!.id, req.body ?? {});
    commentsChanged(sp(res).id);
    return { comment: c, comments: listComments(sp(res).id) };
  }),
);

router.patch('/:id/comments/:cid', owned, (req, res) =>
  wrap(res, () => {
    const s = sp(res);
    const c = getComment(s.id, Number(req.params.cid));
    if (!c) throw Object.assign(new Error('That comment is gone'), { status: 404 });
    if (typeof req.body?.body === 'string') {
      if (c.userId !== req.user!.id) throw Object.assign(new Error('Only its author can edit a comment'), { status: 403 });
      editComment(s.id, c.id, req.body.body);
    }
    if (typeof req.body?.resolved === 'boolean') resolveComment(s.id, c.id, req.user!.id, req.body.resolved);
    commentsChanged(s.id);
    return { comments: listComments(s.id) };
  }),
);

router.delete('/:id/comments/:cid', owned, (req, res) =>
  wrap(res, () => {
    const s = sp(res);
    const c = getComment(s.id, Number(req.params.cid));
    if (!c) throw Object.assign(new Error('That comment is gone'), { status: 404 });
    if (c.userId !== req.user!.id && res.locals.access !== 'owner') throw Object.assign(new Error('Only its author or the owner can delete a comment'), { status: 403 });
    deleteComment(s.id, c.id);
    commentsChanged(s.id);
    return { comments: listComments(s.id) };
  }),
);

// Script review: an LLM's notes on errors and inconsistencies in the script.
// Everyone it's shared with reads them; editors and the owner run a review
// and accept notes (accepted notes are never raised again).
router.get('/:id/review', owned, (_req, res) => wrap(res, () => reviewState(sp(res).id)));

router.post('/:id/review', owned, (req, res) =>
  wrap(res, () => {
    startReview(sp(res), req.user!.id);
    return reviewState(sp(res).id);
  }),
);

// The page applied the note's proposed change to the script (and saved it).
router.post('/:id/review/notes/:nid/applied', owned, (req, res) =>
  wrap(res, () => {
    markApplied(sp(res).id, Number(req.params.nid));
    return reviewState(sp(res).id);
  }),
);

router.patch('/:id/review/notes/:nid', owned, (req, res) =>
  wrap(res, () => {
    if (typeof req.body?.accepted !== 'boolean') throw new Error('accepted is required');
    setAccepted(sp(res).id, Number(req.params.nid), req.user!.id, req.body.accepted);
    return reviewState(sp(res).id);
  }),
);

// The assistant chat: filmmaking advice with its sources, and improvement
// ideas. Each member has their own; view access is enough, since nothing
// here changes the screenplay.
const viewers = (_req: Request, res: Response, next: NextFunction): void => {
  res.locals.viewEnough = true;
  next();
};
const assistantState = (req: Request, res: Response) => ({
  messages: listMessages(sp(res).id, req.user!.id),
  ask: dueQuestion(req.user!.id, str(req.query.tab, 40) ?? ''),
  shelf: shelfFor(sp(res).id, req.user!.id),
});

router.get('/:id/assistant', owned, (req, res) => wrap(res, () => assistantState(req, res)));

router.post('/:id/assistant', viewers, owned, (req, res) =>
  wrap(res, () => {
    askAssistant(sp(res).id, req.user!.id, req.body?.text);
    return assistantState(req, res);
  }),
);

router.delete('/:id/assistant', viewers, owned, (req, res) =>
  wrap(res, () => {
    clearMessages(sp(res).id, req.user!.id);
    return assistantState(req, res);
  }),
);

router.post('/:id/assistant/feedback', viewers, owned, (req, res) =>
  wrap(res, () => {
    addFeedback(req.user!.id, sp(res).id, req.body ?? {});
    return assistantState(req, res);
  }),
);

router.post('/:id/assistant/not-now', viewers, owned, (req, res) =>
  wrap(res, () => {
    putOff(req.user!.id);
    return assistantState(req, res);
  }),
);

// Script breakdown: what each scene needs on the day. The model suggests;
// editors and the owner accept (the page adds the tag) or dismiss.
router.get('/:id/breakdown', owned, (_req, res) => wrap(res, () => breakdownState(sp(res))));

router.post('/:id/breakdown', owned, (req, res) =>
  wrap(res, () => {
    startBreakdown(sp(res), req.body?.all === true);
    return breakdownState(sp(res));
  }),
);

router.patch('/:id/breakdown/suggestions', owned, (req, res) =>
  wrap(res, () => {
    const ids = (Array.isArray(req.body?.ids) ? req.body.ids : []).filter((x: unknown): x is number => Number.isSafeInteger(x)).slice(0, 20000);
    if (!ids.length || typeof req.body?.accepted !== 'boolean') throw new Error('ids and accepted are required');
    answerSuggestions(sp(res).id, ids, req.body.accepted);
    return breakdownState(sp(res));
  }),
);

router.delete('/:id', owned, (_req, res) =>
  wrap(res, () => {
    ownerOnly(res);
    store.deleteScreenplay(sp(res).id);
    return { ok: true };
  }),
);

/** Render out-of-date shots now, without waiting for the description to settle. */
// Render everything out of date now, including shots waiting for a refresh.
router.post('/:id/render-now', owned, (_req, res) =>
  wrap(res, () => {
    refreshShots(sp(res).id, 'all');
    return detail(store.getScreenplay(sp(res).id)!);
  }),
);

function characterOf(s: Screenplay, cid: string): Character {
  const c = s.doc.characters.find((x) => x.id === cid);
  if (!c) throw new Error('Save the character first');
  return c;
}

router.post('/:id/characters/:cid/refs', owned, (req, res) =>
  wrap(res, () => {
    const c = characterOf(sp(res), String(req.params.cid));
    if (!c.appearance?.trim() && !c.species && !c.kind) throw new Error('Describe how the character looks first');
    const views = (Array.isArray(req.body?.views) ? req.body.views : ['portrait', 'full'])
      .filter((v: unknown): v is RefView => REF_VIEWS.includes(v as RefView))
      .slice(0, 8);
    if (!views.length) throw new Error('Pick at least one view');
    queueCharacterRefs(sp(res), c, views);
    return detail(sp(res));
  }),
);

router.post('/:id/characters/:cid/casting', owned, holdWhilePaused, (req, res) =>
  wrap(res, async () => {
    const c = characterOf(sp(res), String(req.params.cid));
    if (!c.name.trim()) throw new Error('Name the character first');
    await castCharacter(sp(res), c, 4);
    return detail(sp(res));
  }),
);

router.post('/:id/characters/:cid/refine', owned, holdWhilePaused, (req, res) =>
  wrap(res, async () => {
    const c = characterOf(sp(res), String(req.params.cid));
    const notes = (str(req.body?.notes, 3000) ?? '').trim();
    if (!notes && !c.appearance?.trim()) throw new Error('Write some notes about how the character looks');
    return { appearance: await refineAppearance(c, notes || 'Tighten this into a clear visual description.') };
  }),
);

router.post('/:id/references', owned, (req, res) =>
  wrap(res, () => {
    const data = str(req.body?.data, 30 * 1024 * 1024) ?? '';
    const mime = str(req.body?.mime, 60) ?? '';
    if (!data) throw new Error('No image');
    const target = req.body?.target ? id(req.body.target) : '';
    addReference(sp(res), target, { bytes: Buffer.from(data, 'base64'), mime, filename: str(req.body?.filename, 200) });
    return detail(sp(res));
  }),
);

// Rip reel: clips, stills and soundtrack files, kept with the screenplay.
const reelUpload = multer({ dest: os.tmpdir(), limits: { fileSize: 500 * 1024 * 1024, files: 1 } });
router.post('/:id/reel', owned, reelUpload.single('file'), (req, res) =>
  wrap(res, () => {
    const f = req.file;
    if (!f) throw new Error('No file');
    const kind = f.mimetype.startsWith('video/') ? 'video' : f.mimetype.startsWith('image/') ? 'image' : f.mimetype.startsWith('audio/') ? 'audio' : null;
    if (!kind || !/^(video\/(mp4|webm|quicktime)|image\/(png|jpe?g|webp|gif)|audio\/(mpeg|mp4|x-m4a|wav|x-wav|webm|ogg|aac))$/.test(f.mimetype)) {
      fs.rmSync(f.path, { force: true });
      throw new Error('Upload an MP4, WebM or MOV clip, an image, or an MP3, M4A, WAV or OGG soundtrack');
    }
    const media = saveMediaFile({ userId: sp(res).userId, type: kind, tmpPath: f.path, mime: f.mimetype, originalFilename: f.originalname, prompt: 'Screenplay rip reel' });
    const row = store.addMedia(sp(res).id, 'reel', kind, { status: 'ready', media_id: media.id, label: f.originalname.slice(0, 200) });
    return { ...detail(sp(res)), added: row.id };
  }),
);

// ── voices: spoken dialogue for the animatic ─────────────────────────────────

// Your Studio characters that have a voice ready (before /:id).
router.get('/voices/studio', (req, res) =>
  wrap(res, () => ({
    characters: listStudioCharacters(req.user!.id, 200)
      .map((c) => {
        const link = getLatestCharacterAsset(c.id, 'voice');
        const asset = link ? getAsset(link.asset_id) : null;
        const mediaId = asset?.final_media_id ?? asset?.draft_media_id ?? null;
        return mediaId ? { id: c.id, name: c.name, sampleMediaId: mediaId } : null;
      })
      .filter(Boolean),
  })),
);

// A voice sample (6–30 seconds of one person speaking) for a screenplay character.
const voiceUpload = multer({ dest: os.tmpdir(), limits: { fileSize: 25 * 1024 * 1024, files: 1 } });
router.post('/:id/characters/:cid/voice', owned, voiceUpload.single('file'), (req, res) =>
  wrap(res, () => {
    const f = req.file;
    if (!f) throw new Error('No recording');
    if (!/^audio\//.test(f.mimetype)) {
      fs.rmSync(f.path, { force: true });
      throw new Error('Upload or record audio (WAV, MP3, M4A, WebM or OGG)');
    }
    const s = sp(res);
    const cid = id(req.params.cid);
    const media = saveMediaFile({ userId: s.userId, type: 'audio', tmpPath: f.path, mime: f.mimetype, originalFilename: f.originalname || 'voice.webm', prompt: 'Screenplay voice sample' });
    const row = store.addMedia(s.id, 'sound', voiceTarget(cid), { status: 'ready', media_id: media.id, label: f.originalname || 'Voice sample' });
    store.updateMedia(row.id, { meta: JSON.stringify({ voiceSample: true, characterId: cid }) });
    return { ...detail(s), added: row.id };
  }),
);

// Speak the dialogue of some shots (or all) in each character's voice.
router.post('/:id/lines', owned, (req, res) =>
  wrap(res, () => {
    const s = sp(res);
    const shotIds = Array.isArray(req.body?.shotIds) ? req.body.shotIds.map((x: unknown) => id(x)).filter(Boolean) : undefined;
    const result = queueLines(s, req.user!.id, shotIds, oneOf(req.body?.language, ['en', 'es', 'fr', 'de', 'it', 'pt', 'pl', 'tr', 'ru', 'nl', 'cs', 'ar', 'zh-cn', 'ja', 'hu', 'ko', 'hi'] as const) ?? 'en');
    return { ...detail(store.getScreenplay(s.id)!), lines: result };
  }),
);

// ── shot finder: photos from free libraries ──────────────────────────────────

function findOf(s: Screenplay, fid: unknown) {
  const f = getFind(Number(fid));
  if (!f || f.screenplay_id !== s.id) throw new Error('Search not found');
  return f;
}

// Searches still running or finished recently, for the background tasks tray.
router.get('/:id/finds/active', owned, (_req, res) => wrap(res, () => ({ finds: activeFinds(sp(res).id) })));

// ── shots: an example image or video, read by ShotVL ─────────────────────────

const exampleUpload = multer({ dest: os.tmpdir(), limits: { fileSize: 200 * 1024 * 1024, files: 1 } });

function shotIdOf(s: Screenplay, raw: unknown): string {
  const shotId = id(raw);
  if (!s.doc.shots.some((x) => x.id === shotId)) throw new Error('That shot no longer exists. Save and try again.');
  return shotId;
}

// An example from a file (multipart "file") or a web link ({ url }).
router.post('/:id/shots/:shotId/example', owned, exampleUpload.single('file'), (req, res) =>
  wrap(res, () => {
    const s = sp(res);
    const f = req.file;
    let shotId: string;
    try {
      shotId = shotIdOf(s, req.params.shotId);
    } catch (e) {
      if (f) fs.rmSync(f.path, { force: true });
      throw e;
    }
    const url = (str(req.body?.url, 2000) ?? '').trim();
    if (!f && !url) throw new Error('Drop an image or video, or paste a link to one');
    const row = f ? addExample(s, shotId, { file: { tmpPath: f.path, mime: f.mimetype, filename: f.originalname || 'example' } }) : addExample(s, shotId, { url });
    return { ...detail(s), added: row.id };
  }),
);

// Use another part of a video example.
router.post('/:id/shots/:shotId/example/:rid/trim', owned, (req, res) =>
  wrap(res, async () => {
    const s = sp(res);
    const row = await retrim(s, shotIdOf(s, req.params.shotId), Number(req.params.rid), { in: num(req.body?.in, 0, 36000), out: num(req.body?.out, 0, 36000) });
    return { ...detail(s), added: row.id };
  }),
);

// The shot's frame from its example and current values (the example itself when nothing changed).
router.post('/:id/shots/:shotId/generate', owned, (req, res) =>
  wrap(res, () => {
    const s = sp(res);
    const row = generateFrame(s, shotIdOf(s, req.params.shotId));
    return { ...detail(store.getScreenplay(s.id)!), added: row.id };
  }),
);

// Props: reference photos from uploads, the finder, or drawn with AI.
function propOf(s: Screenplay, pid: unknown) {
  const p = (s.doc.props ?? []).find((x) => x.id === String(pid));
  if (!p) throw new Error('Save the prop first');
  return p;
}

router.post('/:id/props/:pid/finds', owned, (req, res) =>
  wrap(res, () => {
    const s = sp(res);
    const p = propOf(s, req.params.pid);
    if (!p.name.trim()) throw new Error('Name the prop first');
    return { find: createFind(s, propTarget(p.id), ownQueries(req.body?.queries)) };
  }),
);

router.get('/:id/props/:pid/finds/latest', owned, (req, res) => wrap(res, () => ({ find: latestFind(sp(res).id, propTarget(id(req.params.pid))) })));

router.post('/:id/props/:pid/images', owned, (req, res) =>
  wrap(res, () => {
    const s = sp(res);
    const p = propOf(s, req.params.pid);
    const data = str(req.body?.data, 30 * 1024 * 1024) ?? '';
    const mime = str(req.body?.mime, 60) ?? '';
    if (!data) throw new Error('No image');
    if (!/^image\/(png|jpe?g|webp|gif)$/.test(mime)) throw new Error('Upload a PNG, JPEG, WebP or GIF image');
    const bytes = Buffer.from(data, 'base64');
    if (bytes.length > 20 * 1024 * 1024) throw new Error('Images must be under 20 MB');
    const filename = str(req.body?.filename, 200);
    const media = saveMedia({ userId: s.userId, type: 'image', bytes, mime, originalFilename: filename, prompt: 'Screenplay prop' });
    store.addMedia(s.id, 'prop', p.id, { status: 'ready', media_id: media.id, label: filename ?? 'Uploaded' });
    return detail(store.getScreenplay(s.id)!);
  }),
);

router.post('/:id/props/:pid/draw', owned, (req, res) =>
  wrap(res, () => {
    const s = sp(res);
    const p = propOf(s, req.params.pid);
    if (!p.name.trim()) throw new Error('Name the prop first');
    queuePropDrawing(s, p);
    return detail(s);
  }),
);

router.get('/:id/finds/:fid', owned, (req, res) => wrap(res, () => ({ find: findOf(sp(res), req.params.fid) })));

router.post('/:id/finds/:fid/more', owned, (req, res) => wrap(res, () => ({ find: findMore(findOf(sp(res), req.params.fid)) })));

// Keep a photo the finder proposed, as an image of the shot it was found for.
router.post('/:id/finds/:fid/keep', owned, (req, res) =>
  wrap(res, async () => {
    const s = sp(res);
    const f = findOf(s, req.params.fid);
    const rowId = await keepFound(s, f, String(req.body?.key ?? ''), (bytes, mime, filename) =>
      saveMedia({ userId: s.userId, type: 'image', bytes, mime, originalFilename: filename, prompt: 'Screenplay shot photo' }).id,
    );
    return { ...detail(store.getScreenplay(s.id)!), added: rowId };
  }),
);

// ── sounds: gathered from free libraries ─────────────────────────────────────

router.post('/:id/sounds/hunts', owned, (req, res) =>
  wrap(res, () => {
    const s = sp(res);
    const scope = req.body?.scope === 'script' ? 'script' : req.body?.scope ? id(req.body.scope) : '';
    const request = (str(req.body?.request, 2000) ?? '').trim();
    if (!request && !scope) throw new Error('Describe the sounds you want, or pick a shot or scene');
    if (scope && scope !== 'script' && !s.doc.shots.some((x) => x.id === scope) && !s.doc.elements.some((e) => e.id === scope && e.type === 'scene')) {
      throw new Error('That shot or scene no longer exists');
    }
    return { hunt: createHunt(s, scope, request, { allowNonCommercial: req.body?.allowNonCommercial === true }) };
  }),
);

router.get('/:id/sounds/hunts', owned, (_req, res) => wrap(res, () => ({ hunts: listHunts(sp(res).id) })));

router.get('/:id/sounds/hunts/:hid', owned, (req, res) =>
  wrap(res, () => {
    const h = getHunt(Number(req.params.hid));
    if (!h || h.screenplay_id !== sp(res).id) throw new Error('Not found');
    return { hunt: h };
  }),
);

// Keep a sound the gatherer found (by its key in that search), for a shot or the library.
router.post('/:id/sounds', owned, (req, res) =>
  wrap(res, async () => {
    const s = sp(res);
    const h = getHunt(Number(req.body?.huntId));
    if (!h || h.screenplay_id !== s.id) throw new Error('Search not found');
    const target = req.body?.target ? id(req.body.target) : '';
    if (target && !s.doc.shots.some((x) => x.id === target)) throw new Error('That shot no longer exists');
    const rowId = await keepCandidate(s, h, String(req.body?.key ?? ''), target, (bytes, mime, filename) =>
      saveMedia({ userId: s.userId, type: 'audio', bytes, mime, originalFilename: filename, prompt: 'Screenplay sound' }).id,
    );
    return { ...detail(store.getScreenplay(s.id)!), added: rowId };
  }),
);

router.patch('/:id/media/:mid', owned, (req, res) =>
  wrap(res, () => {
    const row = store.getMedia(Number(req.params.mid));
    if (!row || row.screenplay_id !== sp(res).id) throw new Error('Not found');
    if (row.role === 'reference') {
      store.updateMedia(row.id, {
        ...(req.body?.target !== undefined ? { target: req.body.target ? id(req.body.target) : '' } : {}),
        ...(req.body?.caption !== undefined ? { caption: (str(req.body.caption, 800) ?? '').trim() || null, error: null } : {}),
      });
      scheduleReconcile(sp(res).id, 0);
    } else if (row.role === 'reel' && req.body?.label !== undefined) {
      store.updateMedia(row.id, { label: (str(req.body.label, 200) ?? '').trim() || null });
    } else if (row.role === 'sound') {
      const target = req.body?.target !== undefined ? (req.body.target ? id(req.body.target) : '') : undefined;
      if (target && !sp(res).doc.shots.some((x) => x.id === target)) throw new Error('That shot no longer exists');
      const meta = (() => { try { return JSON.parse(row.meta ?? '{}'); } catch { return {}; } })();
      const volume = num(req.body?.volume, 0, 1);
      store.updateMedia(row.id, {
        ...(target !== undefined ? { target } : {}),
        ...(volume !== undefined ? { meta: JSON.stringify({ ...meta, volume }) } : {}),
      });
    }
    return detail(sp(res));
  }),
);

router.delete('/:id/media/:mid', owned, (req, res) =>
  wrap(res, () => {
    const row = store.getMedia(Number(req.params.mid));
    if (!row || row.screenplay_id !== sp(res).id) throw new Error('Not found');
    if (!['reference', 'character', 'reel', 'sound', 'prop'].includes(row.role)) throw new Error('Only reference, character, prop, reel and sound files can be removed');
    store.deleteMedia(row.id);
    if (row.role === 'reference') scheduleReconcile(sp(res).id, 0);
    return detail(sp(res));
  }),
);

export default router;
