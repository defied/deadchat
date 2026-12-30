import { useQuery } from '@tanstack/react-query';
import { Loader2, Pause, Play } from 'lucide-react';
import { getEndpointDetails, type GpuEndpoint } from '../../api/gpuPause';
import { useGpuEndpoints, useSetPaused } from '../../hooks/useGpuPause';
import { Alert, errorMessage } from '../ui';

const gb = (bytes: number) => (bytes / 1024 ** 3).toFixed(1);

function EndpointCard({ e }: { e: GpuEndpoint }) {
  const set = useSetPaused();
  const { data: d } = useQuery({
    queryKey: ['gpu-pause-details', e.id],
    queryFn: () => getEndpointDetails(e.id),
    refetchInterval: 5000,
  });
  const pausing = set.isPending && set.variables.paused;
  const models = d?.models ?? [];

  return (
    <div className={`gpu-card${e.paused ? ' paused' : ''}`}>
      <button
        className="gpu-pause-btn"
        disabled={set.isPending}
        aria-pressed={e.paused}
        onClick={() => set.mutate({ id: e.id, paused: !e.paused })}
      >
        {set.isPending ? <Loader2 size={24} className="spin" /> : e.paused ? <Play size={24} /> : <Pause size={24} />}
        {set.isPending ? (pausing ? 'Pausing…' : 'Resuming…') : `${e.paused ? 'Resume' : 'Pause'} ${e.label}`}
      </button>
      <div className="gpu-card-info">
        <div>
          <strong>{e.paused ? 'Paused' : 'Running'}</strong>
          {e.paused && e.since && ` since ${new Date(e.since).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}`}
          {e.paused && e.by && ` by ${e.by}`}
        </div>
        <div>{e.services?.join(', ')}</div>
        <div>
          {!d ? 'Checking what’s loaded…' : models.length ? `Loaded: ${models.map((m) => `${m.name} (${m.service})`).join(', ')}` : 'No models reported loaded'}
        </div>
        {d?.vram && (
          <div title="Everything using the GPU, including other programs">
            GPU memory in use: {gb(d.vram.used)} of {gb(d.vram.total)} GB
          </div>
        )}
        {e.paused && d?.finishing.map((f) => <div key={f}>Still finishing: {f}</div>)}
        {e.paused && models.length > 0 && (
          <button className="btn btn-sm" disabled={set.isPending} onClick={() => set.mutate({ id: e.id, paused: true })}>
            Unload again
          </button>
        )}
        {set.isError && <Alert onClose={() => set.reset()}>{errorMessage(set.error)}</Alert>}
      </div>
    </div>
  );
}

/** The master pause: one big button per machine, at the top of every Admin tab. */
export function GpuPausePanel() {
  const { data, error } = useGpuEndpoints();
  if (error && !data) return <Alert>{errorMessage(error, 'Could not load the pause buttons')}</Alert>;
  if (!data) return null;
  return (
    <section className="gpu-pause" aria-label="Pause AI work">
      <div className="gpu-cards">
        {data.map((e) => (
          <EndpointCard key={e.id} e={e} />
        ))}
      </div>
      <div className="section-hint">
        Pausing stops DeadChat's work on that machine and unloads its models, so the GPU is free for you. Replies and
        renders that were cut off start over when you resume.
      </div>
    </section>
  );
}
