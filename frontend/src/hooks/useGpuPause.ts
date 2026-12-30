import { useEffect } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import * as api from '../api/gpuPause';
import wsManager from '../api/ws';

const KEY = ['gpu-pause'];

/** Machines and whether each is paused. The server announces changes over the WebSocket. */
export function useGpuEndpoints() {
  return useQuery({ queryKey: KEY, queryFn: api.getEndpoints, refetchInterval: 30_000 });
}

/** Refresh every page's view of the pause when the server announces a change. Mounted once, in the app shell. */
export function useGpuPauseEvents(): void {
  const qc = useQueryClient();
  useEffect(
    () =>
      wsManager.onMessage((d) => {
        // 'connected' too: a change may have happened while the socket was down.
        if (d.type !== 'gpu_pause' && d.type !== 'connected') return;
        void qc.invalidateQueries({ queryKey: KEY });
        void qc.invalidateQueries({ queryKey: ['chat-backends'] });
      }),
    [qc],
  );
}

export function useSetPaused() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, paused }: { id: string; paused: boolean }) => api.setPaused(id, paused),
    onSuccess: (endpoints, { id }) => {
      qc.setQueryData(KEY, endpoints);
      void qc.invalidateQueries({ queryKey: ['gpu-pause-details', id] });
    },
  });
}
