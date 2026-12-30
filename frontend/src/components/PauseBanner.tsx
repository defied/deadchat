import { PauseCircle, Play } from 'lucide-react';
import { useAuth } from '../hooks/useAuth';
import { useGpuEndpoints, useSetPaused } from '../hooks/useGpuPause';
import { errorMessage } from './ui';

/** Shown on every page while a machine is paused, so waiting work doesn't look stuck. */
export function PauseBanner() {
  const { user } = useAuth();
  const { data } = useGpuEndpoints();
  const set = useSetPaused();
  const paused = (data ?? []).filter((e) => e.paused);
  if (!paused.length) return null;
  return (
    <div className="pause-banner" role="status">
      <PauseCircle size={15} />
      <span>
        <strong>{paused.map((e) => e.label).join(' and ')} paused.</strong> AI work there is on hold and carries on when it's
        resumed. Everything else works.
        {set.isError && ` Couldn't resume: ${errorMessage(set.error)}`}
      </span>
      {user?.role === 'admin' &&
        paused.map((e) => (
          <button key={e.id} className="btn btn-sm" disabled={set.isPending} onClick={() => set.mutate({ id: e.id, paused: false })}>
            <Play size={12} /> Resume {e.label}
          </button>
        ))}
    </div>
  );
}
