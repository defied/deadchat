import type { Connection } from '../../api/ufo';
import { KIND, useUfoNav } from './nav';

const pct = (c: Connection) => (c.score !== null && KIND[c.kind].group === 'similar' ? ` ${Math.round(c.score * 100)}%` : '');

/** What something connects to, with the reason and who or what made the link. */
export function Connections({ items, onPick }: { items: Connection[]; onPick?: (id: string) => void }) {
  const nav = useUfoNav();
  return (
    <ul className="ufo-links">
      {items.map((c) => (
        <li key={`${c.kind}-${c.node.id}`}>
          <span className={`badge ${KIND[c.kind].group === 'stated' || c.kind === 'same_incident' ? 'badge-accent' : c.kind === 'possible_report' ? 'badge-warn' : ''}`} title={KIND[c.kind].hint}>
            {KIND[c.kind].label}{pct(c)}
          </span>{' '}
          <button className="link-btn" onClick={() => (onPick ?? nav.openNode)(c.node.id)}>{c.node.label}</button>
          <span className="field-hint">
            {c.node.sub && ` · ${c.node.sub}`}{c.reason && ` · ${c.reason}`}{c.by !== 'pipeline' && c.by !== 'official index' && ` · by ${c.by.replace(/^(user|agent):/, '')}`}
          </span>
        </li>
      ))}
    </ul>
  );
}
