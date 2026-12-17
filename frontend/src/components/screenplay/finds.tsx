// Shared bits for photo search results (the prop finder) and API errors.

import { useState } from 'react';
import { Check } from 'lucide-react';
import type { ImageCandidate } from '../../api/screenplays';

export function Tile({ c, selected, isFrame, onSelect }: { c: ImageCandidate; selected: boolean; isFrame: boolean; onSelect: () => void }) {
  const [broken, setBroken] = useState(false);
  if (broken) return null;
  return (
    <button
      className={`sp-find-tile ${selected ? 'on' : ''}`}
      onClick={onSelect}
      title={c.check ? `Shows: ${c.check.sees}${c.check.missing ? `\nMissing: ${c.check.missing}` : ''}` : `${c.title}${c.creator ? ` · ${c.creator}` : ''}`}
      aria-pressed={selected}
    >
      <img src={c.thumbUrl} alt={c.title} loading="lazy" referrerPolicy="no-referrer" onError={() => setBroken(true)} />
      <span className="sp-find-tile-meta">
        {c.check ? <b className={`sp-find-score s${Math.min(10, Math.max(0, c.check.score))}`}>{c.check.score}/10</b> : null} {c.sourceName} · {c.license.name}
      </span>
      {selected && (
        <span className="sp-find-tick">
          <Check size={13} />
        </span>
      )}
      {isFrame && <span className="sp-find-badge">Frame</span>}
    </button>
  );
}

export function msg(e: unknown): string {
  return (e as { response?: { data?: { error?: string } } })?.response?.data?.error ?? (e as Error).message;
}
