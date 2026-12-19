// Creates the deadchat-ufo-secret once, with random values, so the UFO database needs no manual
// setup. Run by an ArgoCD PreSync Job (deploy/k8s/deadchat.yaml) with a service account that may
// read and create secrets in the namespace. An existing secret is never changed: the Postgres
// data on disk was initialised with its password.
//
// Keys:
//   POSTGRES_PASSWORD   the ufo role's password (read by the Postgres StatefulSet)
//   UFO_DATABASE_URL    postgres://ufo:…@ufo-postgres:5432/ufo
//   UFO_GATEWAY_TOKEN   internal token the UFO worker uses to call the deadchat gateway

import crypto from 'crypto';
import fs from 'fs';

const SA = process.env.SA_DIR || '/var/run/secrets/kubernetes.io/serviceaccount';
const NAME = process.env.UFO_SECRET_NAME || 'deadchat-ufo-secret';

async function main(): Promise<void> {
  const ns = fs.readFileSync(`${SA}/namespace`, 'utf8').trim();
  const token = fs.readFileSync(`${SA}/token`, 'utf8').trim();
  const api = `https://${process.env.KUBERNETES_SERVICE_HOST}:${process.env.KUBERNETES_SERVICE_PORT}`;
  const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };

  const got = await fetch(`${api}/api/v1/namespaces/${ns}/secrets/${NAME}`, { headers });
  if (got.ok) {
    console.log(`[ufo-secret] ${ns}/${NAME} exists: leaving it as it is`);
    return;
  }
  if (got.status !== 404) throw new Error(`reading the secret: HTTP ${got.status} ${await got.text()}`);

  const pw = crypto.randomBytes(24).toString('hex');
  const body = {
    apiVersion: 'v1',
    kind: 'Secret',
    metadata: {
      name: NAME,
      namespace: ns,
      // Not in git, so ArgoCD must never prune it.
      annotations: { 'argocd.argoproj.io/sync-options': 'Prune=false' },
      labels: { 'app.kubernetes.io/part-of': 'deadchat' },
    },
    type: 'Opaque',
    stringData: {
      POSTGRES_PASSWORD: pw,
      UFO_DATABASE_URL: `postgres://ufo:${pw}@ufo-postgres:5432/ufo`,
      UFO_GATEWAY_TOKEN: `dc_internal_${crypto.randomBytes(32).toString('hex')}`,
    },
  };
  const made = await fetch(`${api}/api/v1/namespaces/${ns}/secrets`, { method: 'POST', headers, body: JSON.stringify(body) });
  if (made.status === 409) {
    console.log(`[ufo-secret] ${ns}/${NAME} was created meanwhile: leaving it`);
    return;
  }
  if (!made.ok) throw new Error(`creating the secret: HTTP ${made.status} ${await made.text()}`);
  console.log(`[ufo-secret] created ${ns}/${NAME}`);
}

main().catch((e) => {
  console.error('[ufo-secret]', e instanceof Error ? e.message : e);
  process.exit(1);
});
