// Node's fetch gives up when a server takes more than 5 minutes to start replying, whatever
// AbortSignal the caller passes, and reports it as a bare "fetch failed". A large model writing a
// long answer, or the tracker working through a long video, takes longer than that. Raise the
// ceiling for the whole process; callers still set their own limit with AbortSignal.timeout.
// Import this first in every entrypoint.

import { Agent, setGlobalDispatcher } from 'undici';

const CEILING_MS = parseInt(process.env.FETCH_TIMEOUT_CEILING_MS || String(65 * 60_000));

setGlobalDispatcher(new Agent({ headersTimeout: CEILING_MS, bodyTimeout: CEILING_MS }));

/** "fetch failed" plus the reason Node hides in `cause` (ECONNREFUSED, UND_ERR_HEADERS_TIMEOUT, …). */
export function fetchError(e: unknown): string {
  const err = e as Error & { cause?: { code?: string; message?: string } };
  const why = err?.cause?.code || err?.cause?.message;
  return why ? `${err.message} (${why})` : String(err?.message ?? e);
}

/** Our own time limit ran out: the service is there, the job is just too slow. */
export const isTimeout = (e: unknown): boolean => {
  const err = e as Error & { cause?: { code?: string } };
  return err?.name === 'TimeoutError' || err?.cause?.code === 'UND_ERR_HEADERS_TIMEOUT' || err?.cause?.code === 'UND_ERR_BODY_TIMEOUT';
};
