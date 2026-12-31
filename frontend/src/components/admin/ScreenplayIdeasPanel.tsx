// Improvement ideas the screenplay assistant has collected. Copy them as
// Markdown to go through them with Claude, or let Claude read them over the
// API: GET /v1/screenplay-feedback with an admin's API token.

import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Copy } from 'lucide-react';
import * as api from '../../api/screenplays';
import type { IdeaStatus, ScreenplayIdea } from '../../api/screenplays';
import { ShelfSettingsForm } from './ShelfSettingsForm';
import { Alert, EmptyState, Loading, errorMessage } from '../ui';

const LABEL: Record<IdeaStatus, string> = { new: 'New', planned: 'Planned', done: 'Done', declined: 'Declined' };
const STATUSES = Object.keys(LABEL) as IdeaStatus[];

export function ScreenplayIdeasPanel() {
  const qc = useQueryClient();
  const [status, setStatus] = useState<IdeaStatus | ''>('new');
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const q = useQuery({ queryKey: ['screenplay-ideas', status], queryFn: () => api.listScreenplayIdeas(status || undefined) });

  const change = async (f: ScreenplayIdea, patch: { status?: IdeaStatus; note?: string }) => {
    setError(null);
    try {
      await api.updateScreenplayIdea(f.id, patch);
      await qc.invalidateQueries({ queryKey: ['screenplay-ideas'] });
    } catch (e) {
      setError(errorMessage(e));
    }
  };

  const list = q.data?.feedback ?? [];
  return (
    <div className="sp-ideas">
      <div className="sp-ideas-bar">
        <select value={status} onChange={(e) => setStatus(e.target.value as IdeaStatus | '')} aria-label="Show">
          {STATUSES.map((s) => <option key={s} value={s}>{LABEL[s]}</option>)}
          <option value="">All</option>
        </select>
        <button
          className="btn btn-sm"
          disabled={!list.length}
          title="Copy the ideas shown, to go through with Claude"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(q.data!.markdown);
              setCopied(true);
              setTimeout(() => setCopied(false), 2000);
            } catch (e) {
              setError(errorMessage(e, 'Couldn’t copy'));
            }
          }}
        >
          {copied ? <Check size={14} /> : <Copy size={14} />} {copied ? 'Copied' : 'Copy for Claude'}
        </button>
      </div>
      {(error || q.error) && <Alert>{error ?? errorMessage(q.error)}</Alert>}
      {q.isLoading ? <Loading /> : !list.length && !q.error ? (
        <EmptyState title={status === 'new' ? 'No new ideas' : 'Nothing here'}>The assistant in each screenplay asks for one every couple of weeks.</EmptyState>
      ) : (
        list.map((f) => (
          <section key={f.id} className="sp-agent">
            <div className="sp-ideas-meta">
              <span className="field-hint">
                {[f.username ?? 'Former member', f.screenplayTitle, f.tab && `${f.tab} tab`, new Date(`${f.createdAt.replace(' ', 'T')}Z`).toLocaleDateString()].filter(Boolean).join(' · ')}
              </span>
              <span className="sp-grow" />
              <select value={f.status} onChange={(e) => void change(f, { status: e.target.value as IdeaStatus })} aria-label="Status">
                {STATUSES.map((s) => <option key={s} value={s}>{LABEL[s]}</option>)}
              </select>
            </div>
            {f.question && <p className="field-hint">Asked: {f.question}</p>}
            <p className="sp-ideas-body">{f.body}</p>
            <input defaultValue={f.note} placeholder="Note" aria-label="Note" maxLength={2000} onBlur={(e) => e.target.value.trim() !== f.note && void change(f, { note: e.target.value })} />
          </section>
        ))
      )}
      <ShelfSettingsForm />
    </div>
  );
}
