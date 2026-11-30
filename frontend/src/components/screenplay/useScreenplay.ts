// The open screenplay: local document state (the source of truth while
// editing), undo/redo, debounced autosave, merging with what others save
// at the same time, and the server's view of renders, polled while anything
// is in flight.

import { useCallback, useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import axios from 'axios';
import * as api from '../../api/screenplays';
import type { Detail, Screenplay, ScreenplayDoc } from '../../api/screenplays';
import wsManager from '../../api/ws';
import { merge, mergeText } from './merge';

export type SaveState = 'saved' | 'unsaved' | 'saving' | 'error';

const SAVE_DELAY = 900;
const HISTORY = 300;

/** One undo step: the document just before and just after it. */
interface Step {
  before: ScreenplayDoc;
  after: ScreenplayDoc;
}

export function useScreenplay(id: number) {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ['screenplay', id],
    queryFn: () => api.getScreenplay(id),
    refetchInterval: (query) => {
      const d = query.state.data as Detail | undefined;
      if (!d) return false;
      const busy =
        Object.values(d.media.latest).some((m) => m.status === 'pending') ||
        d.media.other.some((m) => m.status === 'pending' || (m.role === 'reference' && !m.caption && !m.error));
      return busy ? 3000 : 8000;
    },
  });

  const [doc, setDoc] = useState<ScreenplayDoc | null>(null);
  const [title, setTitleState] = useState('');
  const [saveState, setSaveState] = useState<SaveState>('saved');
  const [saveError, setSaveError] = useState<string | null>(null);
  const docRef = useRef<ScreenplayDoc | null>(null);
  const titleRef = useRef('');
  /** The server's copy this tab last synced with (what unsaved changes are relative to). */
  const base = useRef<{ doc: ScreenplayDoc; title: string } | null>(null);
  const version = useRef(0);
  const dirty = useRef(false);
  const saving = useRef(false);
  const timer = useRef<number | null>(null);
  const past = useRef<Step[]>([]);
  const future = useRef<Step[]>([]);
  const lastGroup = useRef<{ key: string; at: number } | null>(null);
  const [, bump] = useState(0);

  const show = (d: ScreenplayDoc, t: string) => {
    docRef.current = d;
    titleRef.current = t;
    setDoc(d);
    setTitleState(t);
  };

  /**
   * Take a newer server copy. With nothing unsaved it simply replaces ours; otherwise
   * everyone's changes are merged, keeping ours where we both changed the same thing.
   */
  const adopt = useCallback((s: Screenplay) => {
    if (!docRef.current || !base.current) {
      base.current = { doc: s.doc, title: s.title };
      version.current = s.version;
      show(s.doc, s.title);
      return;
    }
    if (s.version <= version.current) return;
    if (dirty.current) {
      show(merge(base.current.doc, docRef.current, s.doc), mergeText(base.current.title, titleRef.current, s.title));
    } else {
      show(s.doc, s.title);
    }
    base.current = { doc: s.doc, title: s.title };
    version.current = s.version;
  }, []);

  // A save in flight adopts its own result; anything newer is merged in afterwards.
  useEffect(() => {
    const s = q.data?.screenplay;
    if (s && !saving.current) adopt(s);
  }, [q.data, adopt]);

  const save = useCallback(async () => {
    if (saving.current || !dirty.current || !docRef.current) return;
    saving.current = true;
    setSaveState('saving');
    try {
      for (let attempt = 0; ; attempt++) {
        const sentDoc = docRef.current!;
        const sentTitle = titleRef.current;
        dirty.current = false;
        try {
          const r = await api.saveScreenplay(id, version.current, { title: sentTitle, doc: sentDoc });
          version.current = r.version;
          base.current = { doc: sentDoc, title: sentTitle };
          break;
        } catch (e) {
          dirty.current = true;
          // Someone else saved first: merge their changes into ours and try again.
          const current = axios.isAxiosError(e) && e.response?.status === 409 ? (e.response.data as { current?: Screenplay }).current : undefined;
          if (!current || attempt >= 5) throw e;
          adopt(current);
        }
      }
      setSaveError(null);
      setSaveState(dirty.current ? 'unsaved' : 'saved');
      // Renders are re-planned on the server after a save.
      window.setTimeout(() => qc.invalidateQueries({ queryKey: ['screenplay', id] }), 1200);
    } catch (e) {
      dirty.current = true;
      setSaveState('error');
      setSaveError(axios.isAxiosError(e) ? (e.response?.data as { error?: string })?.error ?? e.message : String(e));
    } finally {
      saving.current = false;
    }
    // Pick up anything that arrived while saving.
    const latest = qc.getQueryData<Detail>(['screenplay', id])?.screenplay;
    if (latest) adopt(latest);
    if (dirty.current) schedule();
  }, [id, qc, adopt]); // eslint-disable-line react-hooks/exhaustive-deps

  const schedule = useCallback(() => {
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => void save(), SAVE_DELAY);
  }, [save]);

  // Someone else saved: fetch it now rather than at the next poll.
  const { refetch } = q;
  useEffect(
    () =>
      wsManager.onMessage((m) => {
        if (m.type === 'sp:changed' && m.id === id && Number(m.version) > version.current) void refetch();
      }),
    [id, refetch],
  );

  /**
   * Change the document. Edits with the same `group` key within a second share
   * one undo step (typing in one element).
   */
  const readOnly = q.data?.access === 'viewer';
  const readOnlyRef = useRef(readOnly);
  readOnlyRef.current = readOnly;

  const update = useCallback(
    (fn: (d: ScreenplayDoc) => ScreenplayDoc, group?: string, opts?: { history?: boolean }) => {
      const cur = docRef.current;
      if (!cur || readOnlyRef.current) return;
      const next = fn(cur);
      if (next === cur) return;
      const now = Date.now();
      // Bookkeeping changes (placeholder profiles) aren't undo steps of their own.
      if (opts?.history !== false) {
        const last = past.current[past.current.length - 1];
        if (!group || !last || !lastGroup.current || lastGroup.current.key !== group || now - lastGroup.current.at > 1000) {
          past.current.push({ before: cur, after: next });
          if (past.current.length > HISTORY) past.current.shift();
        } else {
          last.after = next;
        }
        lastGroup.current = group ? { key: group, at: now } : null;
        future.current = [];
      }
      docRef.current = next;
      setDoc(next);
      dirty.current = true;
      setSaveState('unsaved');
      schedule();
    },
    [schedule],
  );

  const restore = (d: ScreenplayDoc) => {
    docRef.current = d;
    setDoc(d);
    dirty.current = true;
    lastGroup.current = null;
    setSaveState('unsaved');
    schedule();
    bump((n) => n + 1);
  };
  // Undo takes back only your own step, leaving what others changed since.
  const undo = useCallback(() => {
    const step = past.current.pop();
    if (!step || !docRef.current || readOnlyRef.current) return;
    future.current.push(step);
    restore(merge(step.after, step.before, docRef.current));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const redo = useCallback(() => {
    const step = future.current.pop();
    if (!step || !docRef.current || readOnlyRef.current) return;
    past.current.push(step);
    restore(merge(step.before, step.after, docRef.current));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const setTitle = useCallback(
    (t: string) => {
      if (readOnlyRef.current) return;
      titleRef.current = t;
      setTitleState(t);
      dirty.current = true;
      setSaveState('unsaved');
      schedule();
    },
    [schedule],
  );

  // Save before leaving the page.
  useEffect(() => {
    const flush = () => {
      if (dirty.current) void save();
    };
    window.addEventListener('pagehide', flush);
    return () => {
      window.removeEventListener('pagehide', flush);
      if (timer.current) window.clearTimeout(timer.current);
      flush();
    };
  }, [save]);

  /** Save now and wait until the server has everything (before server-side actions). */
  const flush = useCallback(async () => {
    for (let i = 0; i < 50; i++) {
      if (!dirty.current && !saving.current) return;
      if (!saving.current) await save();
      else await new Promise((r) => window.setTimeout(r, 100));
    }
    throw new Error('Still saving; try again in a moment');
  }, [save]);

  // Most actions return the detail without sharing info; keep what we had.
  const setDetail = useCallback(
    (d: Detail) =>
      qc.setQueryData<Detail>(['screenplay', id], (prev) => ({
        ...d,
        access: d.access ?? prev?.access,
        owner: d.owner ?? prev?.owner,
        shares: d.shares ?? prev?.shares,
      })),
    [id, qc],
  );

  return {
    query: q,
    detail: q.data,
    setDetail,
    /** Shared with you to view only: nothing can be changed. */
    readOnly,
    doc,
    title,
    setTitle,
    update,
    undo,
    redo,
    canUndo: past.current.length > 0,
    canRedo: future.current.length > 0,
    saveState,
    saveError,
    saveNow: save,
    flush,
  };
}

export type ScreenplayState = ReturnType<typeof useScreenplay>;
