// Links between whole files: the pairings the government's index states, and files that read alike.

import { q, one, tx } from './db';
import { enqueue, enqueueMany } from './tasks';
import { CATALOG, matchFile, record } from './catalog';

const SIMILAR_FILE_MIN = parseFloat(process.env.UFO_SIMILAR_FILE_MIN || '0.85');
const PER_FILE = 6;

/** Work out which index record each file is, then link files the index pairs. */
export async function matchCatalog(): Promise<{ matched: number; links: number }> {
  const files = await q<{ id: number; path: string; catalog_id: string | null }>('SELECT id::int, path, catalog_id FROM sources WHERE duplicate_of IS NULL');
  const byRecord = new Map<string, number[]>();
  const changed: Array<[number, string | null]> = [];
  for (const f of files) {
    const id = matchFile(f.path);
    if (id !== f.catalog_id) changed.push([f.id, id]);
    if (id) byRecord.set(id, [...(byRecord.get(id) ?? []), f.id]);
  }
  const links = new Map<string, { a: number; b: number; reason: string }>();
  for (const [id, mine] of byRecord)
    for (const other of record(id)?.pairs ?? [])
      for (const x of mine)
        for (const y of byRecord.get(other) ?? []) {
          if (x === y) continue;
          const [a, b, ra, rb] = x < y ? [x, y, id, other] : [y, x, other, id];
          links.set(`${a}-${b}`, { a, b, reason: `the official index pairs ${ra} with ${rb}` });
        }
  const list = [...links.values()];
  await tx(async (c) => {
    if (changed.length)
      await c.query('UPDATE sources s SET catalog_id = u.cid FROM unnest($1::bigint[], $2::text[]) AS u(id, cid) WHERE s.id = u.id', [changed.map((x) => x[0]), changed.map((x) => x[1])]);
    await c.query(`DELETE FROM source_links WHERE kind = 'official'`);
    if (list.length)
      await c.query(`INSERT INTO source_links (source_a, source_b, kind, reason, created_by) SELECT a, b, 'official', r, 'official index' FROM unnest($1::bigint[], $2::bigint[], $3::text[]) AS u(a, b, r)`,
        [list.map((l) => l.a), list.map((l) => l.b), list.map((l) => l.reason)]);
  });
  console.log(`[ufo] matched ${[...byRecord.values()].flat().length} files to ${Object.keys(CATALOG).length} index records, ${list.length} official pairings`);
  return { matched: [...byRecord.values()].flat().length, links: list.length };
}

/** A file's vector is the average of its pages'. */
const VECTORS = `INSERT INTO source_vectors (source_id, embedding) SELECT source_id, avg(embedding) FROM pages
  WHERE embedding IS NOT NULL AND vector_dims(embedding) = $1 AND ($2::bigint IS NULL OR source_id = $2) GROUP BY source_id
  ON CONFLICT (source_id) DO UPDATE SET embedding = EXCLUDED.embedding`;

/** Link a file to the files that read most like it. 0 = average every file, then queue them all. */
export async function similarFiles(sourceId: number): Promise<void> {
  const dim = await one<{ d: number }>(`SELECT vector_dims(embedding) AS d FROM pages WHERE embedding IS NOT NULL AND ($1::bigint IS NULL OR source_id = $1) LIMIT 1`, [sourceId || null]);
  if (!dim) return;
  await q(VECTORS, [dim.d, sourceId || null]);
  if (!sourceId) {
    await enqueueMany('similar', (await q<{ id: number }>('SELECT source_id::int AS id FROM source_vectors')).map((r) => r.id));
    return;
  }
  const near = await q<{ id: number; s: number }>(
    `SELECT v.source_id::int AS id, 1 - (v.embedding <=> me.embedding) AS s FROM source_vectors v, source_vectors me
     WHERE me.source_id = $1 AND v.source_id <> $1 AND vector_dims(v.embedding) = vector_dims(me.embedding)
     ORDER BY v.embedding <=> me.embedding LIMIT ${PER_FILE}`, [sourceId]);
  for (const n of near.filter((x) => x.s >= SIMILAR_FILE_MIN)) {
    const [a, b] = sourceId < n.id ? [sourceId, n.id] : [n.id, sourceId];
    await q(`INSERT INTO source_links (source_a, source_b, kind, score, reason, created_by) VALUES ($1, $2, 'similar_file', $3, $4, 'pipeline')
       ON CONFLICT (source_a, source_b, kind) DO UPDATE SET score = EXCLUDED.score, reason = EXCLUDED.reason`,
      [a, b, n.s, `the files' text is ${Math.round(n.s * 100)}% alike in meaning`]);
  }
}

/** A person or an agent says two files belong together (e.g. a video and its report). */
export async function linkFiles(x: number, y: number, reason: string, by: string): Promise<void> {
  if (x === y) throw new Error('a file cannot be linked to itself');
  const found = await q('SELECT id FROM sources WHERE id = ANY($1) AND duplicate_of IS NULL', [[x, y]]);
  if (found.length !== 2) throw new Error('no such file');
  const [a, b] = x < y ? [x, y] : [y, x];
  await q(`INSERT INTO source_links (source_a, source_b, kind, reason, created_by) VALUES ($1, $2, 'related', $3, $4)
     ON CONFLICT (source_a, source_b, kind) DO UPDATE SET reason = EXCLUDED.reason, created_by = EXCLUDED.created_by`, [a, b, reason.slice(0, 1000), by]);
}

/** New files: match them to the index again. */
export const queueCatalog = (): Promise<void> => enqueue('catalog', 0, 0, true);
