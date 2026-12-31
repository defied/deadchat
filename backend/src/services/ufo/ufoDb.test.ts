// UFO files end to end: real Postgres + pgvector, real files (PDFs, a scanned page, a duplicate,
// a video), a fake model gateway and a fake tracker. Runs the whole pipeline, then the tab API and
// the MCP endpoint. Skipped unless UFO_TEST_DATABASE_URL points at a disposable database.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import http from 'http';
import { execFileSync } from 'child_process';
import type { AddressInfo } from 'net';
import sharp from 'sharp';

const PG = process.env.UFO_TEST_DATABASE_URL;
const skip = !PG && 'set UFO_TEST_DATABASE_URL to a disposable Postgres database with pgvector';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'deadchat-ufo-'));
const dataDir = path.join(tmp, 'data');
process.env.DB_PATH = path.join(tmp, 'test.db');
process.env.MEDIA_DIR = path.join(tmp, 'media');
process.env.UFO_DATA_DIR = dataDir;
process.env.UFO_CACHE_DIR = path.join(tmp, 'cache');
process.env.UFO_GATEWAY_TOKEN = 'dc_live_test';
process.env.UFO_EMBED_PAGES = 'true';
process.env.UFO_TEXT_LAYER_MIN_CHARS = '50'; // the test PDFs have short pages
if (PG) process.env.UFO_DATABASE_URL = PG;

const WASHINGTON_A =
  'MEMORANDUM FOR THE RECORD. At 2340 EDT on 19 July 1952 radar operators at Washington National Airport observed seven ' +
  'unidentified targets. Two pilots reported bright orange lights moving at high speed which then hovered over the Capitol. ' +
  'The objects were visible for approximately 15 minutes. No sound was heard.';
const WASHINGTON_B =
  'Andrews AFB tower log, 19 July 1952. At 2345 EDT tower operators at Andrews Air Force Base saw a bright orange light ' +
  'hovering to the south, which then moved away at high speed. Radar at Washington National confirmed several targets.';
const HOLLOMAN =
  'Holloman AFB, New Mexico. On 4 March 1957 at 2115 MST an observer saw a green fireball descending slowly in the west ' +
  'for about 4 seconds. Conclusion: meteor.';

// ---------- fake gateway (OpenAI-compatible) and tracker ----------

function bagVector(text: string): number[] {
  const v = new Array(64).fill(0);
  for (const w of text.toLowerCase().match(/[a-z]{4,}/g) ?? []) {
    let h = 0;
    for (const ch of w) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    v[h % 64] += 1;
  }
  const n = Math.hypot(...v) || 1;
  return v.map((x) => x / n);
}

function incidentFor(raw: string): unknown[] {
  const window = raw.replace(/\s+/g, ' '); // text layers wrap lines anywhere
  const out: unknown[] = [];
  const page = (needle: string) => Number((window.split(needle)[0].match(/\[\[page (\d+)\]\](?![\s\S]*\[\[page)/) ?? [])[1] ?? 1);
  if (window.includes('Washington National Airport observed')) {
    out.push({
      title: 'Radar and visual sightings over Washington',
      summary: 'Seven radar targets and orange lights over the Capitol.',
      date_time: '1952-07-19T23:40', timezone: 'America/New_York', date_as_written: '2340 EDT on 19 July 1952',
      location: 'Washington National Airport', lat: 38.85, lon: -77.04, object_count: 7, color: 'orange',
      movement: 'high speed, then hovered', duration_seconds: 900, sound: 'none', shape: 'saucer',
      evidence: {
        date_time: { quote: 'At 2340 EDT on 19 July 1952', page: page('At 2340') },
        location: { quote: 'radar operators at Washington National Airport', page: page('radar operators') },
        object_count: { quote: 'observed seven unidentified targets', page: page('observed seven') },
        color: { quote: 'bright orange lights', page: page('bright orange lights') },
        movement: { quote: 'moving at high speed which then hovered over the Capitol', page: page('moving at high') },
        duration_seconds: { quote: 'visible for approximately 15 minutes', page: page('visible for') },
        sound: { quote: 'No sound was heard', page: page('No sound') },
        shape: { quote: 'a classic saucer with a dome on top', page: 1 },
      },
    });
  }
  if (window.includes('Andrews Air Force Base')) {
    out.push({
      title: 'Andrews AFB tower sighting',
      summary: 'Tower saw an orange light hovering, then leaving at high speed.',
      date_time: '1952-07-19T23:45', timezone: 'America/New_York', location: 'Andrews Air Force Base', lat: 38.81, lon: -76.87,
      color: 'orange', movement: 'hovering, then moved away at high speed',
      evidence: {
        date_time: { quote: 'At 2345 EDT', page: 1 },
        location: { quote: 'tower operators at Andrews Air Force Base', page: 1 },
        color: { quote: 'a bright orange light', page: 1 },
        movement: { quote: 'hovering to the south, which then moved away at high speed', page: 1 },
      },
    });
  }
  if (window.includes('Holloman')) {
    out.push({
      title: 'Green fireball at Holloman', date_time: '1957-03-04T21:15', timezone: 'America/Denver', location: 'Holloman AFB, New Mexico',
      lat: 32.85, lon: -106.1, color: 'green', duration_seconds: 4, official_explanation: 'meteor',
      evidence: {
        date_time: { quote: 'On 4 March 1957 at 2115 MST', page: 1 },
        location: { quote: 'Holloman AFB, New Mexico', page: 1 },
        color: { quote: 'saw a green fireball', page: 1 },
        duration_seconds: { quote: 'for about 4 seconds', page: 1 },
        official_explanation: { quote: 'Conclusion: meteor', page: 1 },
      },
    });
  }
  return out;
}

const calls: string[] = [];
const efforts: unknown[] = [];
const contexts: unknown[] = [];
const extracts: string[] = []; // transcripts sent to the extraction model
let failAt = 0; // reply with nonsense to this one
const installed = new Set(['qwen3.8:27b']);
let gateway: http.Server;
let tracker: http.Server;

function body(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve) => {
    let s = '';
    req.on('data', (c) => (s += c));
    req.on('end', () => resolve(JSON.parse(s || '{}')));
  });
}

async function startFakes(): Promise<void> {
  gateway = http.createServer(async (req, res) => {
    const b = await body(req);
    assert.equal(req.headers.authorization, 'Bearer dc_live_test');
    const reply = (o: unknown) => {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify(o));
    };
    calls.push(`backend:${req.headers['x-deadchat-backend'] ?? 'none'}`);
    if (req.url === '/api/show') {
      if (installed.has(b.model as string)) return reply({ capabilities: ['completion'] });
      res.statusCode = 404;
      return reply({ error: `Model "${b.model}" is not installed on gpu-box`, code: 'model_missing' });
    }
    if (req.url === '/v1/models') return reply({ data: [{ id: 'lmstudio-ocr', owned_by: 'lmstudio' }, { id: 'mac-only', owned_by: 'library' }] });
    if (req.url === '/api/pull') {
      calls.push(`pull:${b.model}`);
      installed.add(b.model as string);
      return reply({ status: 'success' });
    }
    if (req.url === '/v1/embeddings') {
      calls.push(`embed:${req.headers['x-deadchat-priority'] ?? 'interactive'}`);
      return reply({ data: (b.input as string[]).map((t, index) => ({ index, embedding: bagVector(t) })) });
    }
    const native = req.url === '/api/chat'; // Ollama models; anything else must go to /v1
    if (native && !/^qwen/.test(String(b.model))) {
      res.statusCode = 404;
      return reply({ error: `Model "${b.model}" is not installed on gpu-box`, code: 'model_missing' });
    }
    if (native) contexts.push((b.options as { num_ctx?: number }).num_ctx);
    efforts.push(native ? (b.think === false ? 'none' : undefined) : b.reasoning_effort);
    const msgs = b.messages as Array<{ role: string; content: unknown }>;
    const user = msgs[msgs.length - 1].content;
    const text = typeof user === 'string' ? user : (user as Array<{ type: string; text?: string }>).find((p) => p.type === 'text')?.text ?? '';
    const hasImage = typeof user !== 'string' || Array.isArray((msgs[msgs.length - 1] as { images?: unknown }).images);
    let out = '';
    if (hasImage && text.startsWith('Transcribe')) {
      calls.push(`ocr:${b.model}`);
      out = WASHINGTON_B;
    } else if (hasImage) {
      calls.push(`vision:${b.model}`);
      out = 'Infrared footage. One bright point moves left to right across the frame at steady speed.';
    } else if (msgs[0].role === 'system' && String(msgs[0].content).includes('declassified government records')) {
      calls.push(`extract:${b.model}`);
      extracts.push(text);
      out = extracts.length === failAt ? 'Sorry, I cannot do that.' : '```json\n' + JSON.stringify({ incidents: incidentFor(text) }) + '\n```';
    }
    reply(native ? { message: { content: out } } : { choices: [{ message: { content: out } }] });
  });
  tracker = http.createServer(async (req, res) => {
    const b = await body(req);
    calls.push(`track:${b.path}`);
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({
      width: 320, height: 240, fps: 10, stabilized: true,
      tracks: [{ id: 1, points: Array.from({ length: 30 }, (_, i) => ({ t: i / 10, x: 20 + i * 9, y: 120 })) }],
    }));
  });
  for (const s of [gateway, tracker]) await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  process.env.UFO_GATEWAY_URL = `http://127.0.0.1:${(gateway.address() as AddressInfo).port}`;
  process.env.UFO_TRACKER_URL = `http://127.0.0.1:${(tracker.address() as AddressInfo).port}`;
}

// ---------- test files ----------

async function makeFiles(): Promise<void> {
  const py = (code: string) => execFileSync('python3', ['-c', code], { stdio: 'pipe' });
  fs.mkdirSync(path.join(dataDir, 'war.gov', 'release-01'), { recursive: true });
  fs.mkdirSync(path.join(dataDir, 'nara', 'rg-341'), { recursive: true });
  fs.mkdirSync(path.join(dataDir, 'videos'), { recursive: true });
  const pdf = (file: string, pages: string[]) =>
    py(`
from reportlab.lib.pagesizes import letter
from reportlab.pdfgen import canvas
import textwrap, json
c = canvas.Canvas(${JSON.stringify(file)}, pagesize=letter)
for p in json.loads(${JSON.stringify(JSON.stringify(pages))}):
    y = 740
    for line in textwrap.wrap(p, 90):
        c.drawString(40, y, line); y -= 14
    c.showPage()
c.save()`);
  const memo = path.join(dataDir, 'war.gov', 'release-01', 'washington-1952.pdf');
  pdf(memo, ['HEADQUARTERS AIR DEFENSE COMMAND. SUBJECT: Unidentified Aerial Objects. Routing and distribution list for the attached report, see next page for details. '.repeat(2), WASHINGTON_A]);
  fs.copyFileSync(memo, path.join(dataDir, 'nara', 'rg-341', 'copy-of-washington-1952.pdf'));
  pdf(path.join(dataDir, 'nara', 'rg-341', 'holloman-1957.pdf'), [HOLLOMAN + ' '.repeat(10) + 'Reported to ATIC by the base intelligence officer the following morning.']);
  // A scanned page: an image with no text layer, so it needs OCR.
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="900" height="400"><rect width="900" height="400" fill="white"/>` +
    ['ANDREWS AFB TOWER LOG', '19 JULY 1952', 'BRIGHT ORANGE LIGHT HOVERING TO THE SOUTH']
      .map((t, i) => `<text x="30" y="${60 + i * 40}" font-size="24" font-family="sans-serif">${t}</text>`).join('') + '</svg>';
  await sharp(Buffer.from(svg)).png().toFile(path.join(dataDir, 'nara', 'rg-341', 'andrews-tower-log.png'));
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=black:s=320x240:d=3:r=10', '-vf', "drawbox=x='20+t*90':y=110:w=8:h=8:c=white:t=fill", '-pix_fmt', 'yuv420p', '-y', path.join(dataDir, 'videos', 'flir-01.mp4')]);
  fs.writeFileSync(path.join(dataDir, 'nara', 'bulk.zip'), 'not really a zip');
}

// ---------- the run ----------

/* eslint-disable @typescript-eslint/no-require-imports */
let base = '';
let server: http.Server;
let adminAuth = '';
let apiToken = '';

before(async () => {
  if (skip) return;
  const { Client } = require('pg') as typeof import('pg');
  const c = new Client({ connectionString: PG });
  await c.connect();
  await c.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await c.end();
  await makeFiles();
  await startFakes();
  const { runMigrations } = require('../../db/migrate') as typeof import('../../db/migrate');
  runMigrations();
  const app = (require('../../app') as typeof import('../../app')).default;
  server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const db = (require('../../db/connection') as typeof import('../../db/connection')).default;
  const { signAccessToken } = require('../auth') as typeof import('../auth');
  const { createToken } = require('../apiTokens') as typeof import('../apiTokens');
  const id = Number(db.prepare("INSERT INTO users (username, email, password_hash, role) VALUES ('mulder', 'm@t', 'x', 'admin')").run().lastInsertRowid);
  adminAuth = `Bearer ${signAccessToken({ id, username: 'mulder', role: 'admin' })}`;
  apiToken = createToken(id, 'mcp').token;
});

after(async () => {
  if (skip) return;
  server?.close();
  gateway?.close();
  tracker?.close();
  const { closePool } = require('./db') as typeof import('./db');
  await closePool();
});

async function drain(): Promise<{ ran: number; failed: Array<{ stage: string; error: string }> }> {
  const { claim, done, failed, STAGES } = require('./tasks') as typeof import('./tasks');
  const { runStage } = require('./pipeline') as typeof import('./pipeline');
  const { q } = require('./db') as typeof import('./db');
  let ran = 0;
  for (;;) {
    const t = await claim(STAGES);
    if (!t) break;
    ran++;
    try {
      await runStage(t.stage, t.ref_id);
      await done(t.id);
    } catch (e) {
      await failed({ ...t, attempts: 3 }, (e as Error).message);
    }
  }
  return { ran, failed: await q('SELECT stage, error FROM tasks WHERE status = \'failed\'') };
}

test('pipeline: scan → register → split/OCR → extract → embed → link → sky → media/track', { skip }, async () => {
  const { migrate, q, one } = require('./db') as typeof import('./db');
  const { startScan } = require('./store') as typeof import('./store');
  await migrate();
  await startScan();
  const r = await drain();
  assert.deepEqual(r.failed, []);

  const sources = await q<{ path: string; kind: string; status: string; duplicate_of: number | null }>('SELECT path, kind, status, duplicate_of FROM sources ORDER BY path');
  assert.deepEqual(sources.map((s) => s.path), [
    'nara/rg-341/andrews-tower-log.png', 'nara/rg-341/copy-of-washington-1952.pdf', 'nara/rg-341/holloman-1957.pdf',
    'videos/flir-01.mp4', 'war.gov/release-01/washington-1952.pdf',
  ]);
  const dup = sources.find((s) => s.path.includes('copy-of'))!;
  const orig = sources.find((s) => s.path.startsWith('war.gov'))!;
  // Whichever of the two identical files registered first is kept; the other is a duplicate.
  assert.equal([dup, orig].filter((s) => s.duplicate_of !== null).length, 1);

  // PDF text layers were used, the scanned PNG was OCR'd.
  const pages = await q<{ path: string; text_from: string }>('SELECT s.path, p.text_from FROM pages p JOIN sources s ON s.id = p.source_id ORDER BY 1, p.page_no');
  assert.ok(pages.filter((p) => p.path.endsWith('.pdf')).every((p) => p.text_from === 'text-layer'));
  assert.equal(pages.find((p) => p.path.endsWith('.png'))!.text_from, 'ocr');
  assert.equal(calls.filter((c) => c.startsWith('ocr:')).length, 1);

  const cases = await q<{ id: number; title: string; occurred_at: Date; unverified_fields: string[]; embedding: string | null }>('SELECT id::int, title, occurred_at, unverified_fields, embedding FROM cases ORDER BY title');
  assert.deepEqual(cases.map((c) => c.title), ['Andrews AFB tower sighting', 'Green fireball at Holloman', 'Radar and visual sightings over Washington']);
  const wash = cases.find((c) => c.title.startsWith('Radar'))!;
  assert.equal(new Date(wash.occurred_at).toISOString(), '1952-07-20T03:40:00.000Z');
  assert.deepEqual(wash.unverified_fields, ['shape'], 'the invented "saucer" quote is flagged');
  assert.ok(cases.every((c) => c.embedding));

  // The two Washington reports from different agencies are linked as one incident.
  const links = await q<{ kind: string; reason: string }>('SELECT kind, reason FROM case_links');
  assert.equal(links.length, 1);
  assert.equal(links[0].kind, 'same_incident');
  assert.match(links[0].reason, /same day, \d+ km apart/);

  const sky = await one<{ result: { sky: string; visible: unknown[] } }>('SELECT result FROM known_checks WHERE case_id = $1', [wash.id]);
  assert.equal(sky!.result.sky, 'night');

  const media = await one<{ description: string; features: Array<{ summary: string }>; duration_s: number }>('SELECT description, features, duration_s FROM media');
  assert.match(media!.description, /Infrared/);
  assert.ok(Math.abs(media!.duration_s - 3) < 0.2);
  assert.match(media!.features[0].summary, /straight path, steady speed/);

  // Every model call from the pipeline was marked as batch work.
  assert.ok(calls.filter((c) => c.startsWith('embed:')).every((c) => c === 'embed:batch'));

  // Every call was pinned to the GPU box.
  assert.ok(calls.filter((c) => c.startsWith('backend:')).every((c) => c === 'backend:gpu-box'));

  // Re-running is safe: a second scan finds nothing new.
  await startScan();
  const again = await drain();
  assert.equal(again.ran, 1);
});

test('extraction: thinking is off, paperwork is skipped, finished parts survive a restart, links before videos', { skip }, async () => {
  const { q, one, setSetting } = require('./db') as typeof import('./db');
  const { extract, compareThinking } = require('./pipeline') as typeof import('./pipeline');
  const { claim, enqueue } = require('./tasks') as typeof import('./tasks');
  const store = require('./store') as typeof import('./store');
  assert.ok(efforts.length && efforts.every((e: unknown) => e === "none"), 'every pipeline chat call turned thinking off');

  assert.ok(contexts.length && contexts.every((c) => c === 32768), 'every Ollama call set a context window');
  const { chat } = require('./gateway') as typeof import('./gateway');
  const n = contexts.length;
  await chat({ model: 'lmstudio-ocr', user: 'hello' });
  assert.equal(contexts.length, n, 'an LM Studio model goes through /v1');

  // A long document: one sighting page in the middle of paperwork.
  const paper = 'Memorandum. Subject: distribution list. Copies to the following offices. Please acknowledge receipt and return the attached routing slip. ';
  const src = await one<{ id: number }>("INSERT INTO sources (path, bytes, kind, pages, status) VALUES ('nara/long.pdf', 1, 'pdf', 30, 'ready') RETURNING id::int");
  for (let i = 1; i <= 30; i++) await q('INSERT INTO pages (source_id, page_no, text, text_from) VALUES ($1, $2, $3, $4)', [src!.id, i, i === 15 ? HOLLOMAN : paper.repeat(8), 'text-layer']);
  let sent = extracts.length;
  assert.equal(await extract(src!.id), 1);
  assert.equal(extracts.length, sent + 1);
  assert.deepEqual(extracts.at(-1)!.match(/\[\[page \d+\]\]/g), ['[[page 14]]', '[[page 15]]', '[[page 16]]']);
  assert.equal((await store.status()).skipped.pages >= 27, true);

  // Everything, on request: several parts. The second fails once; the first isn't asked again.
  assert.ok((await store.readSkipped()) >= 0);
  sent = extracts.length;
  failAt = sent + 2;
  await assert.rejects(extract(src!.id), /could not read the model's JSON/);
  assert.equal(extracts.length, sent + 2);
  failAt = 0;
  assert.equal(await extract(src!.id), 1);
  const full = extracts.slice(sent);
  assert.equal(new Set(full).size, full.length - 1, 'only the failed part was sent twice');
  assert.equal((await one<{ n: number }>('SELECT count(*)::int AS n FROM extract_parts'))!.n, 0);

  // The thinking check reads both ways and changes no cases.
  const before = await one<{ n: number }>('SELECT count(*)::int AS n FROM cases');
  await compareThinking();
  const check = (await store.status()).thinkingCheck!;
  assert.ok(check.passages >= 3 && check.off.incidents === check.on.incidents && check.off.verified > 0);
  assert.ok((efforts as unknown[]).some((e) => e === undefined));
  assert.deepEqual(await one('SELECT count(*)::int AS n FROM cases'), before);

  await q('DELETE FROM tasks');
  await enqueue('track', 1);
  await enqueue('link', 1);
  assert.equal((await claim(['link', 'track']))!.stage, 'link');
  await enqueue('extract', 1);
  await enqueue('triage');
  assert.equal((await claim(['extract', 'compare', 'triage']))!.stage, 'triage');
  await q('DELETE FROM tasks');
  await q('DELETE FROM sources WHERE id = $1', [src!.id]);
  await setSetting('extract_all', false);
});

test('models: installed, served by LM Studio, or pulled onto the GPU box; failures are retryable', { skip }, async () => {
  const { ensureModel, GatewayError } = require('./gateway') as typeof import('./gateway');
  assert.deepEqual(await ensureModel('qwen3.8:27b'), { model: 'qwen3.8:27b', ok: true, where: 'gpu-box', note: 'installed' });
  assert.equal((await ensureModel('lmstudio-ocr')).where, 'lmstudio');
  const pulled = await ensureModel('mac-only'); // on the Mac only: install it on the GPU box instead
  assert.equal(pulled.note, 'installed now (pulled)');
  assert.ok(calls.includes('pull:mac-only'));
  // What the worker treats as "wait and retry" rather than a failed task.
  assert.ok(new GatewayError('x', 404, 'model_missing').retryable);
  assert.ok(new GatewayError('x', 503, 'backend_offline').retryable);
  assert.ok(!new GatewayError('x', 400, null).retryable);
});

test('tracker down: the track stage waits (retryable), it does not fail', { skip }, async () => {
  const { ufoConfig } = require('./config') as typeof import('./config');
  const { track } = require('./pipeline') as typeof import('./pipeline');
  const { GatewayError } = require('./gateway') as typeof import('./gateway');
  const { one } = require('./db') as typeof import('./db');
  const v = await one<{ id: number }>("SELECT id::int FROM sources WHERE kind = 'video'");
  const saved = ufoConfig.trackerUrl;
  ufoConfig.trackerUrl = 'http://127.0.0.1:9'; // nothing listens there
  try {
    await assert.rejects(track(v!.id), (e: unknown) => e instanceof GatewayError && e.retryable && e.code === 'tracker_unreachable');
  } finally {
    ufoConfig.trackerUrl = saved;
  }
});

test('a job that runs out of time counts as a failed attempt; a refused connection waits', { skip }, async () => {
  const { ufoConfig } = require('./config') as typeof import('./config');
  const { chat, GatewayError } = require('./gateway') as typeof import('./gateway');
  const silent = http.createServer(() => undefined).listen(0);
  const saved = ufoConfig.gatewayUrl;
  try {
    ufoConfig.gatewayUrl = `http://127.0.0.1:${(silent.address() as AddressInfo).port}`;
    await assert.rejects(chat({ model: 'm', user: 'x', timeoutMs: 200 }), (e: unknown) => !(e instanceof GatewayError) && /timed out/.test((e as Error).message));
    ufoConfig.gatewayUrl = 'http://127.0.0.1:9';
    await assert.rejects(chat({ model: 'm', user: 'x' }), (e: unknown) => e instanceof GatewayError && e.retryable);
  } finally {
    ufoConfig.gatewayUrl = saved;
    silent.closeAllConnections();
    silent.close();
  }
});

test('tab API: status, search, case detail with evidence, page text and image, timeline', { skip }, async () => {
  const get = async (p: string) => {
    const r = await fetch(`${base}${p}`, { headers: { Authorization: adminAuth } });
    assert.equal(r.status, 200, `${p}: ${r.status}`);
    return r;
  };
  const status = (await (await get('/api/ufo/status')).json()) as { totals: { cases: number; duplicates: number }; archivesToExtract: number };
  assert.equal(status.totals.cases, 3);
  assert.equal(status.totals.duplicates, 1);
  assert.equal(status.archivesToExtract, 1);

  const found = (await (await get('/api/ufo/cases?q=orange')).json()) as { total: number; cases: Array<{ id: number; title: string }> };
  assert.equal(found.total, 2);
  const semantic = (await (await get('/api/ufo/cases?q=green%20fireball%20meteor&semantic=1&limit=1')).json()) as { cases: Array<{ title: string }> };
  assert.equal(semantic.cases[0].title, 'Green fireball at Holloman');
  assert.ok(calls.includes('embed:interactive'), 'searches skip the batch queue');
  const dated = (await (await get('/api/ufo/cases?from=1957-01-01')).json()) as { total: number };
  assert.equal(dated.total, 1);
  const near = (await (await get('/api/ufo/cases?lat=38.9&lon=-77&km=50')).json()) as { cases: unknown[] };
  assert.equal(near.cases.length, 2);

  const wash = found.cases.find((c) => c.title.startsWith('Radar'))!;
  const detail = (await (await get(`/api/ufo/cases/${wash.id}`)).json()) as {
    evidence: Record<string, { quote: string; page: number; verified: boolean }>;
    links: Array<{ kind: string; title: string }>;
    knownChecks: Array<{ kind: string }>;
    source_id: number;
  };
  assert.equal(detail.evidence.color.verified, true);
  assert.equal(detail.evidence.color.page, 2);
  assert.equal(detail.links[0].title, 'Andrews AFB tower sighting');
  assert.equal(detail.knownChecks[0].kind, 'astronomy');

  const page = (await (await get(`/api/ufo/sources/${detail.source_id}/pages/2`)).json()) as { text: string; text_from: string };
  assert.match(page.text, /bright orange\s+lights/);
  const img = await get(`/api/ufo/sources/${detail.source_id}/pages/2/image`);
  assert.equal(img.headers.get('content-type'), 'image/png');

  const hits = (await (await get('/api/ufo/search/pages?q=fireball')).json()) as Array<{ snippet: string }>;
  assert.match(hits[0].snippet, /«fireball»/);
  const tl = (await (await get('/api/ufo/timeline')).json()) as Array<{ year: number; n: number }>;
  assert.deepEqual(tl, [{ year: 1952, n: 2 }, { year: 1957, n: 1 }]);

  // Users without the tab are turned away.
  const db = (require('../../db/connection') as typeof import('../../db/connection')).default;
  const { signAccessToken } = require('../auth') as typeof import('../auth');
  const uid = Number(db.prepare("INSERT INTO users (username, email, password_hash, role, tabs) VALUES ('scully', 's@t', 'x', 'user', '[\"chat\"]')").run().lastInsertRowid);
  const r = await fetch(`${base}/api/ufo/status`, { headers: { Authorization: `Bearer ${signAccessToken({ id: uid, username: 'scully', role: 'user' })}` } });
  assert.equal(r.status, 403);
});

test('MCP endpoint: initialize, list tools, search and read a case, link cases; auth and origin checks', { skip }, async () => {
  const rpc = async (msg: unknown, headers: Record<string, string> = {}) =>
    fetch(`${base}/mcp`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiToken}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...headers },
      body: JSON.stringify(msg),
    });
  const init = (await (await rpc({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } })).json()) as { result: { serverInfo: { name: string } } };
  assert.equal(init.result.serverInfo.name, 'deadchat-ufo-files');
  assert.equal((await rpc({ jsonrpc: '2.0', method: 'notifications/initialized' })).status, 202);

  const call = async (name: string, args: unknown) => {
    const r = (await (await rpc({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name, arguments: args } })).json()) as { result: { content: Array<{ text: string }>; isError: boolean } };
    assert.equal(r.result.isError, false, r.result.content[0].text);
    return JSON.parse(r.result.content[0].text);
  };
  const res = await call('search_cases', { query: 'Holloman' });
  assert.equal(res.cases[0].title, 'Green fireball at Holloman');
  const c = await call('get_case', { id: res.cases[0].id });
  assert.equal(c.official_explanation, 'meteor');
  const page = await call('get_page', { source_id: c.source_id, page: 1 });
  assert.match(page.text, /green fireball/);
  const docs = await call('search_documents', { query: 'tower log' });
  assert.ok(docs.length >= 1);
  const all = await call('search_cases', {});
  const others = all.cases.filter((x: { id: number }) => x.id !== c.id);
  assert.deepEqual(await call('link_cases', { case_a: c.id, case_b: others[0].id, kind: 'similar', reason: 'test' }), { ok: true });
  const linked = await call('get_case', { id: c.id });
  assert.equal(linked.links[0].created_by, 'mcp:mulder');
  const media = await call('list_media', {});
  const cmp = await call('compare_trajectories', { media_id: media[0].id });
  assert.equal(cmp.matches.length, 0);

  const batch = (await (await rpc([{ jsonrpc: '2.0', id: 7, method: 'ping' }, { jsonrpc: '2.0', method: 'notifications/x' }])).json()) as unknown[];
  assert.equal(batch.length, 1);
  assert.equal((await rpc({ jsonrpc: '2.0', id: 1, method: 'ping' }, { Origin: 'https://evil.example' })).status, 403);
  assert.equal((await fetch(`${base}/mcp`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status, 401);
  assert.equal((await fetch(`${base}/mcp`, { headers: { Authorization: `Bearer ${apiToken}` } })).status, 405);
});
/* eslint-enable @typescript-eslint/no-require-imports */

test('graph: official pairings, same incident, places, possible reports, search and filters', { skip }, async () => {
  const { q, one, vec } = require('./db') as typeof import('./db');
  const { matchCatalog, similarFiles, linkFiles } = require('./correlate') as typeof import('./correlate');
  const { graph, connections, searchNodes, fileInfo, caseMedia, clearGraphCache } = require('./graph') as typeof import('./graph');
  const add = async (p: string, kind: string) => (await one<{ id: number }>("INSERT INTO sources (path, bytes, kind, status) VALUES ($1, 1, $2, 'ready') RETURNING id::int", [p, kind]))!.id;
  const video = await add('release4/DOD_111830151.mp4', 'video');
  const debrief = await add('release4/DOW-UAP-D091_Range-Fouler-Debrief_Atlantic-Ocean_2020.pdf', 'pdf');
  const lone = await add('release8/DOD_112157906.mp4', 'video'); // Middle East, 2020: the index names no report
  const other = await add('nara/desert.pdf', 'pdf');
  const mk = async (src: number, title: string, at: string, place: string, lat: number, lon: number, shape: string) =>
    (await one<{ id: number }>('INSERT INTO cases (source_id, title, occurred_at, occurred_precision, location_text, lat, lon, shape, page_from) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,1) RETURNING id::int', [src, title, at, 'day', place, lat, lon, shape]))!.id;
  const balloon = await mk(debrief, 'Deformed balloon over the Atlantic', '2020-03-04', 'Atlantic Ocean', 35, -70, 'balloon-shaped');
  const desert = await mk(other, 'Light over the desert', '2020-06-01', 'Middle East', 30.1, 45.1, 'orb');

  const r = await matchCatalog();
  assert.ok(r.links >= 1);
  await matchCatalog(); // again: no duplicates
  const info = (await fileInfo(video))!;
  assert.equal(info.title, 'Unresolved UAP Report, Atlantic Ocean, 2020');
  assert.equal(info.index!.id, 'DOW-UAP-PR116');
  const report = info.connections.find((c) => c.kind === 'official')!;
  assert.equal(report.node.id, `file:${debrief}`);
  assert.match(report.reason, /official index pairs DOW-UAP-/);
  assert.deepEqual((await caseMedia(balloon)).map((m) => m.node.id), [`file:${video}`]);

  clearGraphCache();
  const possible = (await connections(`file:${lone}`))!.connections;
  assert.deepEqual(possible.map((c) => [c.node.id, c.kind]), [[`case:${desert}`, 'possible_report']]);
  assert.match(possible[0].reason, /possible/);

  // Two steps from the video: its report, then the case in the report.
  const g1 = await graph({ focus: [`file:${video}`], depth: 1 });
  assert.ok(g1.nodes.some((n) => n.id === `file:${debrief}`) && !g1.nodes.some((n) => n.id === `case:${balloon}`));
  const g2 = await graph({ focus: [`file:${video}`], depth: 2 });
  assert.ok(g2.nodes.some((n) => n.id === `case:${balloon}`));
  assert.equal(g2.nodes.find((n) => n.id === `file:${video}`)!.type, 'video');

  // The overview holds the pairing and the same-incident link from the pipeline.
  const all = await graph();
  const kinds = new Set(all.edges.map((e) => e.kind));
  assert.ok(kinds.has('official') && kinds.has('same_incident') && kinds.has('reported_in'), [...kinds].join());
  assert.ok(all.edges.every((e) => all.nodes.some((n) => n.id === e.a) && all.nodes.some((n) => n.id === e.b)));
  assert.ok(!(await graph({ kinds: ['same_incident'] })).edges.some((e) => e.kind !== 'same_incident'));
  assert.ok((await graph({ from: '1950-01-01', to: '1953-01-01' })).nodes.filter((n) => n.type === 'case').every((n) => n.year === 1952));

  // Places and object types lead to their cases.
  const spot = (await connections(`case:${desert}`))!.connections;
  const place = spot.find((c) => c.kind === 'place')!.node.id;
  assert.ok((await connections(place))!.connections.some((c) => c.node.id === `case:${desert}`));
  assert.ok((await graph({ focus: ['object:sphere'], kinds: ['object'] })).nodes.some((n) => n.id === `case:${desert}`));

  assert.equal((await searchNodes('PR116'))[0].id, `file:${video}`);
  assert.ok((await searchNodes('deformed balloon')).some((n) => n.id === `case:${balloon}`));
  assert.deepEqual(await searchNodes("%'; DROP TABLE"), []);
  assert.equal(await connections("case:1; DROP"), null);

  // Files that read alike.
  const v = (n: number) => vec(Array.from({ length: 64 }, (_, i) => (i === n ? 1 : i === 0 ? 0.6 : 0.01)));
  for (const [s2, n] of [[debrief, 1], [other, 1]] as const) await q("INSERT INTO pages (source_id, page_no, text, text_from, embedding) VALUES ($1, 1, 'x', 'ocr', $2::vector)", [s2, v(n)]);
  await similarFiles(0);
  await similarFiles(debrief);
  assert.ok((await connections(`file:${debrief}`))!.connections.some((c) => c.kind === 'similar_file' && c.node.id === `file:${other}`));

  await linkFiles(lone, other, 'same date and unit', 'user:tester');
  clearGraphCache();
  const linked = (await connections(`file:${lone}`))!.connections;
  assert.ok(linked.some((c) => c.kind === 'related' && c.by === 'user:tester') && !linked.some((c) => c.kind === 'possible_report'), 'a linked report replaces the guess');
  await assert.rejects(linkFiles(lone, 999999, 'x', 'y'), /no such file/);
});

test('agent chat: agents answer in turn with the UFO tools; invented citations are marked; access is checked', { skip }, async () => {
  const { one } = require('./db') as typeof import('./db');
  const caseId = (await one<{ id: number }>("SELECT id::int FROM cases WHERE title LIKE 'Deformed balloon%'"))!.id;
  const asked: Array<{ tools?: Array<{ function: { name: string } }>; messages: Array<{ role: string; content: string }> }> = [];
  const ollama = http.createServer(async (req, res) => {
    const b = await body(req);
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/api/tags') return res.end(JSON.stringify({ models: [{ name: 'tooly:1b', size: 1, digest: 'd1' }, { name: 'plain:1b', size: 1, digest: 'd2' }] }));
    if (req.url === '/api/show') return res.end(JSON.stringify({ capabilities: b.model === 'tooly:1b' ? ['completion', 'tools'] : ['completion'] }));
    asked.push(b as never);
    const msgs = b.messages as Array<{ role: string; content: string }>;
    const did = msgs[msgs.length - 1].role === 'tool';
    const message = did
      ? { role: 'assistant', content: `The object looked like a balloon [case ${caseId}], see also [case 987654].` }
      : { role: 'assistant', content: '', tool_calls: [{ function: { name: 'get_case', arguments: { id: caseId } } }] };
    res.end(JSON.stringify({ model: b.model, message, done: true, done_reason: 'stop' }));
  });
  await new Promise<void>((r) => ollama.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${(ollama.address() as AddressInfo).port}`;
  const db = (require('../../db/connection') as typeof import('../../db/connection')).default;
  const { startBackendMonitor } = require('../ollamaBackends') as typeof import('../ollamaBackends');
  let backendUrl: string | null = url;
  startBackendMonitor(() => backendUrl); // the admin's URL override
  const { handleChatMessage } = require('../../ws/chatHandler') as typeof import('../../ws/chatHandler');
  try {
    const mk = (name: string, tabs: string | null) => Number(db.prepare("INSERT INTO users (username, email, password_hash, role, tabs) VALUES (?, ?, 'x', 'user', ?)").run(name, `${name}@x`, tabs).lastInsertRowid);
    const yes = mk('ufo-user', '["ufo"]');
    const no = mk('chat-user', '["chat"]');
    const agents = db.prepare("SELECT id, name, system_prompt FROM agent_library WHERE scope = 'ufo' ORDER BY id").all() as Array<{ id: number; name: string; system_prompt: string }>;
    assert.equal(agents.length, 6);
    const session = (user: number, model: string) => Number(db.prepare("INSERT INTO sessions (user_id, title, model, scope, agents) VALUES (?, 'New Chat', ?, 'ufo', ?)")
      .run(user, model, JSON.stringify(agents.slice(0, 2).map((a) => ({ source: 'library', ...a })))).lastInsertRowid);
    const run = async (user: number, name: string, sid: number) => {
      const events: Array<Record<string, unknown>> = [];
      await handleChatMessage({ readyState: 1, send: (s2: string) => events.push(JSON.parse(s2)) } as never, { id: user, username: name, role: 'user' }, { type: 'chat', sessionId: sid, content: 'What was it?' });
      return events;
    };
    const sid = session(yes, 'tooly:1b');
    const ev = await run(yes, 'ufo-user', sid);
    assert.deepEqual(ev.filter((e) => e.type === 'agent').map((e) => e.name), agents.slice(0, 2).map((a) => a.name), JSON.stringify(ev.find((e) => e.type === 'error')));
    const call = ev.find((e) => e.type === 'tool_result') as { result: { result: { title: string } } };
    assert.equal(call.result.result.title, 'Deformed balloon over the Atlantic');
    const m = db.prepare("SELECT content, tools FROM messages WHERE session_id = ? AND role = 'assistant'").get(sid) as { content: string; tools: string };
    assert.ok(m.content.includes(`[case ${caseId}]`) && m.content.includes('cited case 987654, which isn’t in the archive') && !m.content.includes('[case 987654]'));
    assert.equal((JSON.parse(m.tools) as unknown[]).length, 2);
    const names = asked[0].tools!.map((t) => t.function.name);
    assert.ok(names.includes('show_graph') && names.includes('get_page') && !names.includes('pipeline_control') && !names.includes('generate_image'));
    assert.match(asked[0].messages[0].content, new RegExp(`Your role: ${agents[0].name}`));
    assert.match(asked[2].messages[0].content, new RegExp(`${agents[0].name} already answered`));

    assert.match(String((await run(yes, 'ufo-user', session(yes, 'plain:1b'))).find((e) => e.type === 'error')?.message), /can't use tools/);
    assert.match(String((await run(no, 'chat-user', session(no, 'tooly:1b'))).find((e) => e.type === 'error')?.message), /access/);
  } finally {
    backendUrl = null;
    ollama.close();
  }
});
