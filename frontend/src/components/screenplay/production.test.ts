import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ElementType, ScreenplayDoc } from '../../api/screenplays';
import { addTags, autoSchedule, moveStrip, pagesText, readHeading, readPages, removeDay, removeItem, renameTag, schedule, sceneRows, setSceneInfo, workDays } from './production.ts';
import { merge } from './merge.ts';

const E = (id: string, type: ElementType, text: string) => ({ id, type, text });
const doc = (): ScreenplayDoc => ({
  elements: [
    E('a', 'scene', "INT. JANE'S HOUSE - KITCHEN - NIGHT"),
    E('a1', 'action', 'Jane grips the blade. A man shouts outside.'),
    E('a2', 'character', 'BOB (V.O.)'),
    E('a3', 'dialogue', 'Are you there?'),
    E('b', 'scene', "EXT. JANE'S HOUSE - GARDEN - CONTINUOUS"),
    E('b1', 'character', 'JANE'),
    E('b2', 'dialogue', 'Hello?'),
    E('c', 'scene', 'EXT. BEACH - DAY'),
    E('c1', 'action', 'BOB builds a sandcastle.'),
  ],
  shots: [],
  characters: [{ id: 'c1', name: 'Jane' }, { id: 'c2', name: 'Bob' }, { id: 'c3', name: 'Man' }],
  props: [{ id: 'p', name: 'Kitchen knife', aliases: 'the blade' }],
  settings: {},
});
const items = (d: ScreenplayDoc, id: string) => sceneRows(d).find((r) => r.id === id)!.items.map((x) => `${x.cat}:${x.name}`);

test('headings: set, location and time of day', () => {
  assert.deepEqual(readHeading("INT. JANE'S HOUSE - KITCHEN - NIGHT"), { place: 'INT', set: "JANE'S HOUSE - KITCHEN", location: "JANE'S HOUSE", time: 'NIGHT', part: 'night' });
  assert.deepEqual(readHeading('INT./EXT. CAR - LATER', 'night'), { place: 'INT/EXT', set: 'CAR', location: 'CAR', time: 'LATER', part: 'night' });
  assert.equal(readHeading('EXT. FIELD - DAWN').part, 'twilight');
  assert.deepEqual(readHeading('I/E. VAN'), { place: 'INT/EXT', set: 'VAN', location: 'VAN', time: '', part: 'day' });
});

test('page lengths in eighths', () => {
  assert.deepEqual([1, 8, 11, 16].map(pagesText), ['1/8', '1', '1 3/8', '2']);
  assert.deepEqual(['1 3/8', '3/8', '2', ' 13/8', 'x', '', '0'].map(readPages), [11, 3, 16, 11, null, null, null]);
});

test('scenes: cast on set, props by alias, and CONTINUOUS keeps the time of day', () => {
  const rows = sceneRows(doc());
  assert.deepEqual(rows.map((r) => [r.no, r.part, r.location]), [['1', 'night', "JANE'S HOUSE"], ['2', 'night', "JANE'S HOUSE"], ['3', 'day', 'BEACH']]);
  // Bob is only a voice in scene 1, and "a man" isn't the character MAN.
  assert.deepEqual(items(doc(), 'a'), ['cast:JANE', 'props:Kitchen knife']);
  assert.deepEqual(items(doc(), 'c'), ['cast:BOB']);
});

test('tags: add, take out, put back, rename and merge', () => {
  let d = addTags(doc(), [{ scene: 'a', cat: 'sound', name: 'Shouting' }, { scene: 'a', cat: 'sound', name: 'shouting' }, { scene: 'a', cat: 'cast', name: 'man' }]);
  assert.deepEqual(items(d, 'a'), ['cast:JANE', 'props:Kitchen knife', 'sound:Shouting', 'cast:MAN']);
  d = removeItem(d, 'a', { cat: 'cast', name: 'JANE' });
  d = removeItem(d, 'a', { cat: 'cast', name: 'MAN' });
  assert.deepEqual(items(d, 'a'), ['props:Kitchen knife', 'sound:Shouting']);
  assert.deepEqual(items(addTags(d, [{ scene: 'a', cat: 'cast', name: 'Jane' }]), 'a').filter((x) => x.startsWith('cast')), ['cast:JANE']);
  d = addTags(d, [{ scene: 'a', cat: 'sound', name: 'Yelling' }, { scene: 'c', cat: 'sound', name: 'Yelling' }]);
  d = renameTag(d, 'sound', 'yelling', 'Shouting');
  assert.deepEqual([items(d, 'a'), items(d, 'c')], [['props:Kitchen knife', 'sound:Shouting'], ['cast:BOB', 'sound:Shouting']]);
});

test('minutes are only what someone entered, never a guess', () => {
  const d = doc();
  d.shots = [{ id: 's1', anchorId: 'c1' }, { id: 's2', anchorId: 'c1', setup: { movement: 'Arc' } }];
  assert.equal(sceneRows(d)[2].minutes, null);
  const own = setSceneInfo(d, 'c', { minutes: 90 });
  assert.equal(sceneRows(own)[2].minutes, 90);
  assert.equal(sceneRows(setSceneInfo(own, 'c', { minutes: undefined }))[2].minutes, null);
  // A day adds up what's entered and counts what isn't.
  const day = moveStrip(moveStrip({ ...own, production: { ...own.production, days: [{ id: 'd1' }], maxHours: 1 } }, 'a', 'd1'), 'c', 'd1');
  const [one] = schedule(sceneRows(day), day.production).days;
  assert.deepEqual([one.minutes, one.untimed, one.flags.map((f) => f.text)], [90, 1, ['1h 30m, over your 1h a day']]);
});

test('schedule: dates skip days off, and long days, absences and short nights are flagged', () => {
  let d: ScreenplayDoc = { ...doc(), production: { days: [{ id: 'd1' }, { id: 'd2' }], start: '2027-01-08', away: [{ id: 'w', who: 'Bob', from: '2027-01-11', to: '2027-01-12' }] } };
  d = moveStrip(moveStrip(moveStrip(d, 'a', 'd1'), 'c', 'd2'), 'b', 'd1', 'a');
  const s = schedule(sceneRows(d), d.production);
  assert.deepEqual(s.days.map((x) => [x.date, x.scenes.map((r) => r.id)]), [['2027-01-08', ['b', 'a']], ['2027-01-11', ['c']]]);
  assert.deepEqual(s.days[1].flags.map((f) => f.kind), ['away'], 'a weekend between them is rest enough');
  const tight = schedule(sceneRows(d), { ...d.production, daysOff: [], maxEighths: 1 });
  assert.deepEqual(tight.days.map((x) => x.flags.map((f) => f.kind)), [['long'], ['turnaround']]);
  assert.deepEqual(schedule(sceneRows(d), { ...d.production, start: undefined }).days.map((x) => x.date), [null, null]);
  assert.deepEqual(schedule(sceneRows(removeDay(d, 'd1')), removeDay(d, 'd1').production).unscheduled.map((r) => r.id), ['a', 'b']);
  // Cutting a scene from the script takes it off its day.
  const cut = { ...d, elements: d.elements.filter((e) => !e.id.startsWith('c')) };
  assert.deepEqual(schedule(sceneRows(cut), cut.production).days[1].scenes, []);
});

test('auto schedule: every scene once, locations together, nights last, days within limits', () => {
  const places = ['BAR', 'FARM', 'SHIP'];
  const elements = Array.from({ length: 30 }, (_, i) => [
    E(`s${i}`, 'scene', `INT. ${places[i % 3]} - ${i % 5 === 0 ? 'NIGHT' : 'DAY'}`),
    E(`t${i}`, 'action', 'Something happens here. '.repeat(20)),
  ]).flat();
  const rows = sceneRows({ ...doc(), elements });
  const max = { maxEighths: 12, maxMinutes: 600 };
  const p = autoSchedule(rows, max);
  assert.deepEqual(p.strips!.map((s) => s.id).sort(), rows.map((r) => r.id).sort());
  const s = schedule(rows, { ...p, maxEighths: 12 });
  for (const d of s.days) assert.ok(d.scenes.length && d.eighths <= 12);
  const nights = s.days.map((d) => d.scenes.every((r) => r.part === 'night'));
  assert.deepEqual(nights, [...nights].sort(), 'night days come after day work');
  const order = s.days.filter((_, i) => !nights[i]).flatMap((d) => d.scenes.map((r) => r.location));
  assert.equal(order.filter((x, i) => x !== order[i - 1]).length, 3, 'each location is visited once');
});

test('work days: start, work, hold and finish', () => {
  const day = (...casts: string[][]) => casts.map((cast, i) => ({ id: `${i}`, n: i + 1, date: null, note: '', eighths: 0, minutes: 0, flags: [], scenes: [{ cast }] })) as unknown as Parameters<typeof workDays>[0];
  assert.deepEqual(workDays(day(['A', 'B'], ['A'], ['C'], ['A'])), [
    { name: 'A', codes: ['SW', 'W', 'H', 'WF'], work: 3, hold: 1 },
    { name: 'B', codes: ['SWF', '', '', ''], work: 1, hold: 0 },
    { name: 'C', codes: ['', '', 'SWF', ''], work: 1, hold: 0 },
  ]);
});

test('two people starting the same breakdown keep both sides', () => {
  const base = doc();
  const mine = setSceneInfo(addTags(base, [{ scene: 'a', cat: 'props', name: 'Lamp' }]), 'a', { synopsis: 'Jane arms herself.' });
  const theirs = setSceneInfo(addTags(base, [{ scene: 'c', cat: 'extras', name: 'Bathers' }]), 'a', { minutes: 45 });
  const m = merge(base, mine, theirs);
  assert.deepEqual(m.production?.scenes, [{ id: 'a', minutes: 45, synopsis: 'Jane arms herself.' }]);
  assert.deepEqual(m.production?.tags?.map((t) => t.name).sort(), ['Bathers', 'Lamp']);
});
