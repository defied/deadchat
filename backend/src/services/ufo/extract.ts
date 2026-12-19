// Pulling incidents out of a document's transcript. Pure functions (no I/O) so they can be
// tested: the prompt, parsing the model's JSON, checking every quoted piece of evidence against
// the transcript, and turning what's left into a case row.
//
// The rule that keeps this honest: a field the model filled in only counts if it quotes the text
// it came from and that quote is actually on the page it names. Fields that fail the check are
// kept but listed in unverified_fields, and the UI shows them as such.

export interface PageText {
  page_no: number;
  text: string;
}

/** Fields that need a supporting quote. Title, summary and the lat/lon estimate don't. */
export const EVIDENCE_FIELDS = [
  'date_time', 'location', 'duration_seconds', 'object_count', 'shape', 'color', 'size', 'speed', 'movement', 'sound',
  'direction', 'witnesses_count', 'witness_types', 'sensors', 'weather', 'official_explanation', 'agency',
] as const;
export type EvidenceField = (typeof EVIDENCE_FIELDS)[number];

export interface Evidence {
  quote: string;
  page: number | null;
  verified: boolean;
}

export interface RawIncident {
  title?: unknown;
  summary?: unknown;
  page_from?: unknown;
  page_to?: unknown;
  date_time?: unknown;
  timezone?: unknown;
  date_as_written?: unknown;
  location?: unknown;
  lat?: unknown;
  lon?: unknown;
  duration_seconds?: unknown;
  object_count?: unknown;
  shape?: unknown;
  color?: unknown;
  size?: unknown;
  speed?: unknown;
  movement?: unknown;
  sound?: unknown;
  direction?: unknown;
  azimuth_deg?: unknown;
  elevation_deg?: unknown;
  witnesses_count?: unknown;
  witness_types?: unknown;
  sensors?: unknown;
  weather?: unknown;
  official_explanation?: unknown;
  agency?: unknown;
  evidence?: unknown;
}

export const EXTRACT_SYSTEM = `You read declassified government records about unidentified aerial phenomena (UAP/UFO) and record each reported incident in a fixed structure, exactly as the records state it.

Rules:
- One entry per distinct sighting event. A cover memo, index, or routing slip with no sighting is not an incident: return an empty list.
- Copy facts; never add, infer or explain. If the record doesn't say something, use null.
- For every field you fill except title, summary, page_from, page_to, timezone, lat and lon, add an evidence entry with a SHORT exact quote (5-25 words, copied character for character from the transcript, OCR errors included) and the page number shown in the [[page N]] marker above it.
- date_time: ISO 8601 local time as precise as stated ("1952-07-19T23:40", "1952-07-19", "1952-07"). timezone: the IANA zone for the location (e.g. "America/New_York"), or "UTC" if the record gives Zulu/GMT/UTC time.
- lat/lon: approximate coordinates of the named place from your general knowledge, or null if no place is named.
- duration_seconds, object_count, witnesses_count: numbers. azimuth_deg/elevation_deg: numbers only when the record gives a bearing or angle.
- official_explanation: the conclusion the record states (e.g. "balloon", "Venus", "insufficient data"), not your own.

Reply with JSON only, no prose:
{"incidents":[{"title":"short neutral title","summary":"2-3 sentence factual summary","page_from":1,"page_to":2,"date_time":null,"timezone":null,"date_as_written":null,"location":null,"lat":null,"lon":null,"duration_seconds":null,"object_count":null,"shape":null,"color":null,"size":null,"speed":null,"movement":null,"sound":null,"direction":null,"azimuth_deg":null,"elevation_deg":null,"witnesses_count":null,"witness_types":null,"sensors":null,"weather":null,"official_explanation":null,"agency":null,"evidence":{"shape":{"quote":"...","page":1}}}]}`;

/** Split a document into windows of whole pages, each marked [[page N]], under maxChars each. */
export function windows(pages: PageText[], maxChars: number): Array<{ from: number; to: number; text: string }> {
  const out: Array<{ from: number; to: number; text: string }> = [];
  let cur: { from: number; to: number; parts: string[]; len: number } | null = null;
  for (const p of [...pages].sort((a, b) => a.page_no - b.page_no)) {
    const body = (p.text ?? '').trim();
    if (!body) continue;
    const block = `[[page ${p.page_no}]]\n${body.slice(0, maxChars)}`;
    if (cur && cur.len + block.length > maxChars) {
      out.push({ from: cur.from, to: cur.to, text: cur.parts.join('\n\n') });
      cur = null;
    }
    if (!cur) cur = { from: p.page_no, to: p.page_no, parts: [], len: 0 };
    cur.parts.push(block);
    cur.len += block.length + 2;
    cur.to = p.page_no;
  }
  if (cur) out.push({ from: cur.from, to: cur.to, text: cur.parts.join('\n\n') });
  return out;
}

/** The first JSON value in a model reply, tolerating code fences, chatter and a truncated end. */
export function parseJsonReply(reply: string): unknown {
  const s = reply.replace(/<think>[\s\S]*?<\/think>/g, '').replace(/```(?:json)?/gi, '');
  const start = s.search(/[{[]/);
  if (start < 0) throw new Error('no JSON in model reply');
  const stack: string[] = [];
  let inStr = false;
  let esc = false;
  for (let i = start; i < s.length; i++) {
    const ch = s[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') inStr = true;
    else if (ch === '{') stack.push('}');
    else if (ch === '[') stack.push(']');
    else if (ch === '}' || ch === ']') {
      stack.pop();
      if (!stack.length) return JSON.parse(s.slice(start, i + 1));
    }
  }
  // Truncated: close what's open (dropping a dangling partial value).
  let tail = s.slice(start);
  if (inStr) tail += '"';
  tail = tail.replace(/,\s*("[^"]*"\s*:?\s*)?$/, '');
  return JSON.parse(tail + stack.reverse().join(''));
}

export function incidentsOf(parsed: unknown): RawIncident[] {
  if (Array.isArray(parsed)) return parsed.filter((x): x is RawIncident => typeof x === 'object' && x !== null);
  const list = (parsed as { incidents?: unknown })?.incidents;
  return Array.isArray(list) ? list.filter((x): x is RawIncident => typeof x === 'object' && x !== null) : [];
}

/** Lowercase letters and digits only, single-spaced. OCR and quoting differences mostly vanish. */
export function norm(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/**
 * Is `quote` on the page? Exact (normalized) substring, or for OCR noise: at least 80% of the
 * quote's word pairs appear on the page, and the quote is long enough for that to mean something.
 */
export function quoteFound(quote: string, pageText: string): boolean {
  const qn = norm(quote);
  if (!qn) return false;
  const pn = norm(pageText);
  if (pn.includes(qn)) return true;
  const qw = qn.split(' ');
  if (qw.length < 4) return false;
  const pw = pn.split(' ');
  const pairs = new Set<string>();
  for (let i = 0; i + 1 < pw.length; i++) pairs.add(`${pw[i]} ${pw[i + 1]}`);
  let hit = 0;
  for (let i = 0; i + 1 < qw.length; i++) if (pairs.has(`${qw[i]} ${qw[i + 1]}`)) hit++;
  return hit / (qw.length - 1) >= 0.8;
}

const str = (v: unknown, max = 500): string | null => {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  return s && !/^(null|none|n\/a|unknown|not stated)$/i.test(s) ? s.slice(0, max) : null;
};
const num = (v: unknown): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const n = typeof v === 'number' ? v : Number(String(v).replace(/[^0-9.+-eE]/g, ''));
  return Number.isFinite(n) ? n : null;
};
const int = (v: unknown): number | null => {
  const n = num(v);
  return n === null ? null : Math.round(n);
};

/** UTC instant for a local wall-clock time in an IANA zone (or UTC). */
export function zonedToUtc(local: { y: number; mo: number; d: number; h: number; mi: number }, zone: string | null): Date {
  const asUtc = Date.UTC(local.y, local.mo - 1, local.d, local.h, local.mi);
  if (!zone || /^(utc|gmt|z|zulu)$/i.test(zone)) return new Date(asUtc);
  let fmt: Intl.DateTimeFormat;
  try {
    fmt = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' });
  } catch {
    return new Date(asUtc); // unknown zone: treat as UTC, precision says how far to trust it
  }
  // Offset of the zone at that moment; one correction pass handles DST edges.
  const offsetAt = (t: number) => {
    const p = Object.fromEntries(fmt.formatToParts(new Date(t)).map((x) => [x.type, x.value]));
    return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute) - t;
  };
  let t = asUtc - offsetAt(asUtc);
  t = asUtc - offsetAt(t);
  return new Date(t);
}

export interface ParsedWhen {
  at: Date | null;
  precision: 'minute' | 'hour' | 'day' | 'month' | 'year' | null;
}

export function parseWhen(v: unknown, zone: unknown): ParsedWhen {
  const s = str(v, 40);
  if (!s) return { at: null, precision: null };
  const m = s.match(/^(\d{4})(?:-(\d{1,2})(?:-(\d{1,2})(?:[T ](\d{1,2})(?::(\d{2}))?)?)?)?/);
  if (!m) return { at: null, precision: null };
  const y = +m[1];
  if (y < 1800 || y > 2100) return { at: null, precision: null };
  const mo = m[2] ? +m[2] : 1;
  const d = m[3] ? +m[3] : 1;
  const h = m[4] ? +m[4] : 12; // unknown time of day: noon, so the date survives any zone shift
  const mi = m[5] ? +m[5] : 0;
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 24 || mi > 59) return { at: null, precision: null };
  const precision = m[5] ? 'minute' : m[4] ? 'hour' : m[3] ? 'day' : m[2] ? 'month' : 'year';
  const at = precision === 'minute' || precision === 'hour' ? zonedToUtc({ y, mo, d, h, mi }, str(zone, 60)) : new Date(Date.UTC(y, mo - 1, d, h, mi));
  return { at, precision };
}

/** A case row ready to insert (minus source_id), with every evidence quote checked. */
export interface CaseDraft {
  title: string;
  summary: string | null;
  page_from: number | null;
  page_to: number | null;
  occurred_at: Date | null;
  occurred_precision: string | null;
  occurred_text: string | null;
  location_text: string | null;
  lat: number | null;
  lon: number | null;
  duration_s: number | null;
  object_count: number | null;
  shape: string | null;
  color: string | null;
  size_text: string | null;
  speed_text: string | null;
  movement: string | null;
  sound: string | null;
  direction_text: string | null;
  azimuth_deg: number | null;
  elevation_deg: number | null;
  witnesses_count: number | null;
  witness_types: string | null;
  sensors: string | null;
  weather: string | null;
  official_explanation: string | null;
  agency: string | null;
  evidence: Record<string, Evidence>;
  unverified_fields: string[];
}

export function toCase(raw: RawIncident, pages: PageText[]): CaseDraft | null {
  const byPage = new Map(pages.map((p) => [p.page_no, p.text ?? '']));
  const all = pages.map((p) => p.text ?? '').join('\n');
  const when = parseWhen(raw.date_time, raw.timezone);
  const lat = num(raw.lat);
  const lon = num(raw.lon);
  const draft: CaseDraft = {
    title: str(raw.title, 200) ?? 'Untitled incident',
    summary: str(raw.summary, 2000),
    page_from: int(raw.page_from),
    page_to: int(raw.page_to),
    occurred_at: when.at,
    occurred_precision: when.precision,
    occurred_text: str(raw.date_as_written, 200) ?? str(raw.date_time, 60),
    location_text: str(raw.location, 300),
    lat: lat !== null && Math.abs(lat) <= 90 ? lat : null,
    lon: lon !== null && Math.abs(lon) <= 180 ? lon : null,
    duration_s: num(raw.duration_seconds),
    object_count: int(raw.object_count),
    shape: str(raw.shape, 200),
    color: str(raw.color, 200),
    size_text: str(raw.size, 300),
    speed_text: str(raw.speed, 300),
    movement: str(raw.movement, 1000),
    sound: str(raw.sound, 300),
    direction_text: str(raw.direction, 300),
    azimuth_deg: num(raw.azimuth_deg),
    elevation_deg: num(raw.elevation_deg),
    witnesses_count: int(raw.witnesses_count),
    witness_types: str(raw.witness_types, 300),
    sensors: str(raw.sensors, 300),
    weather: str(raw.weather, 300),
    official_explanation: str(raw.official_explanation, 500),
    agency: str(raw.agency, 200),
    evidence: {},
    unverified_fields: [],
  };
  if (draft.azimuth_deg !== null && (draft.azimuth_deg < 0 || draft.azimuth_deg > 360)) draft.azimuth_deg = null;
  if (draft.elevation_deg !== null && (draft.elevation_deg < -90 || draft.elevation_deg > 90)) draft.elevation_deg = null;

  const filled: Record<EvidenceField, unknown> = {
    date_time: draft.occurred_text,
    location: draft.location_text,
    duration_seconds: draft.duration_s,
    object_count: draft.object_count,
    shape: draft.shape,
    color: draft.color,
    size: draft.size_text,
    speed: draft.speed_text,
    movement: draft.movement,
    sound: draft.sound,
    direction: draft.direction_text,
    witnesses_count: draft.witnesses_count,
    witness_types: draft.witness_types,
    sensors: draft.sensors,
    weather: draft.weather,
    official_explanation: draft.official_explanation,
    agency: draft.agency,
  };
  const ev = (typeof raw.evidence === 'object' && raw.evidence !== null ? raw.evidence : {}) as Record<string, unknown>;
  for (const f of EVIDENCE_FIELDS) {
    if (filled[f] === null || filled[f] === undefined) continue;
    const e = ev[f] as { quote?: unknown; page?: unknown } | string | undefined;
    const quote = str(typeof e === 'string' ? e : e?.quote, 600);
    const page = typeof e === 'object' && e ? int(e.page) : null;
    const verified = !!quote && quoteFound(quote, page !== null && byPage.has(page) ? byPage.get(page)! : all);
    // A right quote on the wrong page still counts, with the page corrected.
    let finalPage = page;
    if (quote && !verified) {
      for (const [n, t] of byPage) {
        if (quoteFound(quote, t)) {
          finalPage = n;
          break;
        }
      }
    }
    const ok = verified || (!!quote && finalPage !== page);
    draft.evidence[f] = { quote: quote ?? '', page: finalPage, verified: ok };
    if (!ok) draft.unverified_fields.push(f);
  }
  // No page range given: take it from the pages the evidence is on.
  const evPages = Object.values(draft.evidence).map((e) => e.page).filter((n): n is number => n !== null);
  if (draft.page_from === null && evPages.length) draft.page_from = Math.min(...evPages);
  if (draft.page_to === null && evPages.length) draft.page_to = Math.max(...evPages);
  // Nothing at all checked out and no date or place: most likely not a real incident.
  const anyVerified = Object.values(draft.evidence).some((e) => e.verified);
  if (!anyVerified && !draft.occurred_at && !draft.location_text) return null;
  return draft;
}

/** The same incident found in two overlapping windows: keep the one with more verified fields. */
export function dedupe(drafts: CaseDraft[]): CaseDraft[] {
  const key = (d: CaseDraft) =>
    `${d.occurred_at ? d.occurred_at.toISOString().slice(0, 10) : ''}|${norm(d.location_text ?? '').slice(0, 40)}|${norm(d.shape ?? '').slice(0, 20)}`;
  const best = new Map<string, CaseDraft>();
  const score = (d: CaseDraft) => Object.values(d.evidence).filter((e) => e.verified).length;
  for (const d of drafts) {
    const k = key(d);
    if (k === '||') {
      best.set(`${best.size}:${d.title}`, d);
      continue;
    }
    const prev = best.get(k);
    if (!prev || score(d) > score(prev)) best.set(k, d);
  }
  return [...best.values()];
}

/** The text that represents a case for embeddings and similarity. */
export function caseText(c: Partial<CaseDraft> & { title: string }): string {
  return [
    c.title,
    c.summary,
    c.shape && `Shape: ${c.shape}`,
    c.color && `Color: ${c.color}`,
    c.size_text && `Size: ${c.size_text}`,
    c.object_count && `Objects: ${c.object_count}`,
    c.movement && `Movement: ${c.movement}`,
    c.speed_text && `Speed: ${c.speed_text}`,
    c.sound && `Sound: ${c.sound}`,
    c.duration_s && `Duration: ${c.duration_s} s`,
    c.sensors && `Sensors: ${c.sensors}`,
    c.weather && `Weather: ${c.weather}`,
  ]
    .filter(Boolean)
    .join('\n');
}
