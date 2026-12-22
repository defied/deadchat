// Entrypoint for the UFO pipeline worker (deploy/k8s/ufo.yaml runs it as its own Deployment,
// with the data folder mounted). It talks to Postgres and to the deadchat gateway over HTTP, and
// never opens deadchat's SQLite database.

import './httpTimeouts';
import './config'; // loads .env
import { ufoEnabled } from './services/ufo/config';
import { startUfoWorker } from './services/ufo/worker';

if (!ufoEnabled()) {
  // Idle rather than crash-loop until the deadchat-ufo-secret exists (README "UFO files").
  console.warn('[ufo] UFO_DATABASE_URL is not set: idle. Create deadchat-ufo-secret and restart this pod.');
  setInterval(() => undefined, 1 << 30);
} else {
  const start = (): void => {
    startUfoWorker().catch((e) => {
      // Postgres may still be starting: try again shortly.
      console.error('[ufo] worker failed to start, retrying in 15 s:', (e as Error).message);
      setTimeout(start, 15_000);
    });
  };
  start();
}

for (const sig of ['SIGTERM', 'SIGINT'] as const) {
  process.on(sig, () => {
    console.log(`[ufo] ${sig}: exiting; running tasks go back in the queue on next start`);
    process.exit(0);
  });
}
