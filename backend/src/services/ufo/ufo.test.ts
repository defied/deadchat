// UFO files pipeline: the pure parts (no database, no models).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { windows, parseJsonReply, incidentsOf, quoteFound, toCase, dedupe, parseWhen, zonedToUtc, caseText } from './extract';
import { checkSky, separation } from './known';
import { features, similarity, describe } from './trajectory';
import { collectionOf, kindOf } from './files';
import { handle, TOOLS } from './mcp';

const PAGES = [
  { page_no: 1, text: 'HEADQUARTERS AIR DEFENSE COMMAND\nSUBJECT: Unidentified Aerial Objects\n' },
  {
    page_no: 2,
    text:
      'At 2340 EDT on 19 July 1952 radar operators at Washington National Airport observed seven unidentified targets. ' +
      'Two pilots reported bright orange lights moving at high speed which then hovered over the Capitol. ' +
      'The objects were visible for approximately 15 minutes. No sound was heard.',
  },
];

test('windows: whole pages with markers, split under the size limit', () => {
  const w = windows(PAGES, 10_000);
  assert.equal(w.length, 1);
  assert.match(w[0].text, /\[\[page 1\]\][\s\S]*\[\[page 2\]\]/);
  const small = windows(PAGES, 300);
  assert.equal(small.length, 2);
  assert.deepEqual(small.map((x) => [x.from, x.to]), [[1, 1], [2, 2]]);
});

test('parseJsonReply: fences, chatter, thinking and truncation', () => {
  assert.deepEqual(parseJsonReply('```json\n{"incidents":[]}\n```'), { incidents: [] });
  assert.deepEqual(parseJsonReply('<think>hmm {not json}</think>Sure! {"a":"x}y","b":[1,2]} thanks'), { a: 'x}y', b: [1, 2] });
  assert.deepEqual(parseJsonReply('{"incidents":[{"title":"A","shape":"disc"'), { incidents: [{ title: 'A', shape: 'disc' }] });
  assert.deepEqual(incidentsOf([{ title: 'x' }, 3]), [{ title: 'x' }]);
  assert.throws(() => parseJsonReply('no json here'));
});

test('quoteFound: exact, normalized, OCR-noisy, and invented quotes', () => {
  const page = PAGES[1].text;
  assert.ok(quoteFound('bright orange lights moving at high speed', page));
  assert.ok(quoteFound('"Bright  orange lights, moving at HIGH speed"', page));
  assert.ok(quoteFound('Two pilots reported bright orange lights moving at hlgh speed which then hovered', page)); // OCR typo
  assert.ok(!quoteFound('a silver metallic disc landed in a field', page));
  assert.ok(!quoteFound('orange', 'no match here'));
});

test('parseWhen and zonedToUtc: precision and time zones (DST included)', () => {
  const w = parseWhen('1952-07-19T23:40', 'America/New_York');
  assert.equal(w.precision, 'minute');
  assert.equal(w.at!.toISOString(), '1952-07-20T03:40:00.000Z'); // EDT = UTC-4
  assert.equal(parseWhen('1952-01-19T23:40', 'America/New_York').at!.toISOString(), '1952-01-20T04:40:00.000Z'); // EST
  assert.equal(parseWhen('1952-07', null).precision, 'month');
  assert.equal(parseWhen('July 1952', null).at, null);
  assert.equal(parseWhen('3000-01-01', null).at, null);
  assert.equal(zonedToUtc({ y: 2020, mo: 1, d: 1, h: 0, mi: 0 }, 'UTC').toISOString(), '2020-01-01T00:00:00.000Z');
  assert.equal(zonedToUtc({ y: 2020, mo: 1, d: 1, h: 0, mi: 0 }, 'Not/AZone').toISOString(), '2020-01-01T00:00:00.000Z');
});

test('toCase: verified evidence, wrong page corrected, invented quote flagged', () => {
  const d = toCase(
    {
      title: 'Washington National radar-visual sightings',
      summary: 'Radar targets and orange lights over Washington.',
      page_from: 1,
      page_to: 2,
      date_time: '1952-07-19T23:40',
      timezone: 'America/New_York',
      location: 'Washington National Airport',
      lat: 38.85,
      lon: -77.04,
      object_count: 7,
      color: 'orange',
      movement: 'moved at high speed then hovered',
      duration_seconds: 900,
      sound: 'none',
      shape: 'disc',
      evidence: {
        date_time: { quote: 'At 2340 EDT on 19 July 1952', page: 2 },
        location: { quote: 'radar operators at Washington National Airport', page: 1 }, // wrong page
        object_count: { quote: 'observed seven unidentified targets', page: 2 },
        color: { quote: 'bright orange lights', page: 2 },
        movement: { quote: 'moving at high speed which then hovered over the Capitol', page: 2 },
        duration_seconds: { quote: 'visible for approximately 15 minutes', page: 2 },
        sound: { quote: 'No sound was heard', page: 2 },
        shape: { quote: 'a classic flying saucer shape with a dome', page: 2 }, // not in the text
      },
    },
    PAGES,
  );
  assert.ok(d);
  assert.equal(d.occurred_at!.toISOString(), '1952-07-20T03:40:00.000Z');
  assert.equal(d.evidence.location.page, 2);
  assert.equal(d.evidence.location.verified, true);
  assert.equal(d.evidence.color.verified, true);
  assert.deepEqual(d.unverified_fields, ['shape']);
  assert.match(caseText(d), /Color: orange/);
});

test('toCase: nothing checkable is dropped; dedupe keeps the better-supported copy', () => {
  assert.equal(toCase({ title: 'x', shape: 'disc', evidence: { shape: { quote: 'invented', page: 1 } } }, PAGES), null);
  const a = toCase({ title: 'A', date_time: '1952-07-19', location: 'Washington', color: 'orange', evidence: { color: { quote: 'bright orange lights', page: 2 } } }, PAGES)!;
  const b = toCase({ title: 'B', date_time: '1952-07-19', location: 'Washington', evidence: {} }, PAGES)!;
  const kept = dedupe([b, a]);
  assert.equal(kept.length, 1);
  assert.equal(kept[0].title, 'A');
});

test('sky check: bright objects before dawn and the reported-direction match', () => {
  // An hour before sunrise over Washington, 20 Aug 1952: Jupiter high in the south, Sirius rising.
  const r = checkSky(new Date('1952-08-20T09:30:00Z'), 38.9, -77.0);
  assert.equal(r.sky === 'night' || r.sky === 'twilight', true);
  assert.equal(r.visible[0].body, 'Jupiter');
  assert.ok(r.visible.some((o) => o.body === 'Sirius'));
  const top = r.visible[0];
  const m = checkSky(new Date('1952-08-20T09:30:00Z'), 38.9, -77.0, { azimuth: top.azimuth + 3, elevation: top.altitude - 2 });
  assert.equal(m.matches[0].body, 'Jupiter');
  assert.ok(m.matches[0].separation! < 5);
  assert.match(m.note, /Jupiter was \d+° from the reported direction/);
  // Midday: only the Sun's sky, nothing faint listed.
  const noon = checkSky(new Date('2020-06-21T17:00:00Z'), 38.9, -77.0);
  assert.equal(noon.sky, 'day');
  assert.ok(noon.visible.every((o) => o.magnitude <= -4));
  assert.ok(Math.abs(separation(10, 350, 10, 10) - 19.7) < 0.5);
});

test('trajectories: straight steady vs hovering paths', () => {
  const straight = { id: 1, points: Array.from({ length: 30 }, (_, i) => ({ t: i / 10, x: 100 + i * 10, y: 200 })) };
  const straight2 = { id: 2, points: Array.from({ length: 50 }, (_, i) => ({ t: i / 25, x: 50 + i * 8, y: 300 - i * 0.5 })) };
  const hover = { id: 3, points: Array.from({ length: 40 }, (_, i) => ({ t: i / 10, x: 400 + (i % 2), y: 300 + (i % 3) * 0.3 })) };
  const fs1 = features(straight, 1000)!;
  const fs2 = features(straight2, 1000)!;
  const fh = features(hover, 1000)!;
  assert.ok(fs1.straightness > 0.99);
  assert.ok(fs1.speedRatio < 1.1);
  assert.ok(fh.hoverFraction > 0.5);
  assert.ok(similarity(fs1, fs2) > similarity(fs1, fh));
  assert.match(describe(fs1), /straight path, steady speed/);
  assert.equal(features({ id: 9, points: [{ t: 0, x: 0, y: 0 }] }, 1000), null);
});

test('files: kinds and collections from paths', () => {
  assert.equal(kindOf('a/b/Report.PDF'), 'pdf');
  assert.equal(kindOf('x.mp4'), 'video');
  assert.equal(kindOf('x.tif'), 'image');
  assert.equal(kindOf('x.docx'), 'other');
  assert.equal(collectionOf('war.gov/release-09/doc.pdf'), 'war.gov release-09');
  assert.equal(collectionOf('doc.pdf'), null);
});

test('MCP: initialize, tools/list, unknown method, notifications, bad arguments', async () => {
  const init = await handle({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } }, 'tester');
  assert.equal((init!.result as { protocolVersion: string }).protocolVersion, '2025-06-18');
  const unknownVersion = await handle({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '1999-01-01' } }, 'tester');
  assert.equal((unknownVersion!.result as { protocolVersion: string }).protocolVersion, '2025-11-25');
  const list = await handle({ jsonrpc: '2.0', id: 2, method: 'tools/list' }, 'tester');
  const tools = (list!.result as { tools: Array<{ name: string; inputSchema: object; run?: unknown }> }).tools;
  assert.equal(tools.length, TOOLS.length);
  assert.ok(tools.every((t) => t.inputSchema && t.run === undefined));
  assert.ok(tools.some((t) => t.name === 'check_sky'));
  assert.equal(await handle({ jsonrpc: '2.0', method: 'notifications/initialized' }, 'tester'), null);
  const missing = await handle({ jsonrpc: '2.0', id: 3, method: 'resources/list' }, 'tester');
  assert.equal((missing!.error as { code: number }).code, -32601);
  const bad = await handle({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'check_sky', arguments: { at: 'x', lat: 'north', lon: 0 } } }, 'tester');
  assert.equal((bad!.error as { code: number }).code, -32602);
  const sky = await handle({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'check_sky', arguments: { at: '1952-07-20T03:40:00Z', lat: 38.85, lon: -77.04 } } }, 'tester');
  const r = sky!.result as { isError: boolean; content: Array<{ text: string }> };
  assert.equal(r.isError, false);
  assert.match(r.content[0].text, /"sky"/);
});

test('relevance: sightings and their neighbours are read, paperwork is skipped, wording overrides a low score', () => {
  const { pagesToRead, readsLikeSighting } = require('./relevance') as typeof import('./relevance');
  const page = (page_no: number, text: string, relevance: number | null) => ({ page_no, text, relevance });
  const filler = 'Routing slip and distribution list for the attached correspondence.';
  const pages = [
    page(1, filler, -0.3), page(2, filler, -0.3), page(3, filler, 0.1), page(4, filler, -0.3), page(5, filler, -0.3), page(6, filler, -0.3),
    page(7, 'The witness reported that he saw a very bright light over the hangar.', -0.3), page(8, filler, -0.3), page(9, filler, -0.3), page(10, '[no text]', null),
  ];
  assert.deepEqual([...pagesToRead(pages, -0.02)].sort((a, b) => a - b), [2, 3, 4, 6, 7, 8]);
  assert.ok(pagesToRead([page(1, filler, null)], -0.02).has(1), 'a page without a score is read');
  assert.ok(readsLikeSighting('an unidentified object was observed by radar'));
  assert.ok(!readsLikeSighting('The committee will review the budget for office equipment.'));
});

test('catalog: files on disk are matched to the government index, whatever the name looks like', () => {
  const { matchFile, record, yearOf } = require('./catalog') as typeof import('./catalog');
  assert.equal(matchFile('release4/DOD_111830151.mp4'), 'DOW-UAP-PR116');
  assert.equal(matchFile('AARO061226/DOD_111764959-1920x1080-9000k.mp4'), matchFile('DOD_111764959.mp4'));
  assert.ok(matchFile('DOD_111764959.mp4'));
  assert.equal(matchFile('video_2605_DOD_111719709_DOD_111719709.mp4'), matchFile('DOD_111719709.mp4'));
  assert.equal(matchFile('Documents/DOW-UAP-D091_Range-Fouler-Debrief_Atlantic-Ocean_2020.pdf'), 'DOW-UAP-D091');
  assert.equal(matchFile('Release_1/DOW-UAP-D16-Mission-Report-Syria-July-2022.pdf'), 'DOW-UAP-D016');
  assert.equal(matchFile('x/DoW-UAP-D079_Narrative-1_Western-US-Event.pdf'), 'DOW-UAP-D079');
  assert.notEqual(matchFile('FBI-UAP-D014_Correspondence-Relating-to-UFO-Sightings_1967_1974.pdf'), matchFile('FBI-UAP-D014_Digital-Rendering_Incident-1-1_Western-US-Event_2023.jpg'));
  assert.equal(matchFile('nara/rg-341/box-12.pdf'), null);
  assert.deepEqual(record('DOW-UAP-PR116')!.pairs, ['DOW-UAP-D091']);
  assert.equal(yearOf(record('DOW-UAP-PR116')!), 2020);
});

test('agents: long results are cut to fit, and say so', () => {
  const { fit } = require('./agentChat') as typeof import('./agentChat');
  const small = { a: [1, 2] };
  assert.equal(fit(small), small);
  const big = JSON.stringify(fit(Array.from({ length: 200 }, (_, i) => ({ i, text: 'x'.repeat(900) }))));
  assert.ok(big.length <= 9000 && /more not shown/.test(big) && /\[cut\]/.test(big));
});
