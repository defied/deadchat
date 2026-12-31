// Arithmetic the cinema model gets wrong. Common lens questions (anamorphic
// and sensor-size equivalents, angle of view) are worked out here and never
// reach the model; for anything else, the sums it writes are checked.

interface Format {
  name: string;
  /** Width of the image area in mm. Cameras differ a little, so answers say which width was used. */
  width: number;
  re: RegExp;
}

const FORMATS: Format[] = [
  { name: 'Super 35', width: 24.89, re: /\b(?:super[\s-]?35(?:\s?mm)?|s35(?:\s?mm)?)\b/gi },
  { name: 'Super 16', width: 12.52, re: /\b(?:super[\s-]?16(?:\s?mm)?|s16(?:\s?mm)?)\b/gi },
  { name: 'Micro Four Thirds', width: 17.3, re: /\b(?:micro[\s-]?four[\s-]?thirds|micro 4\/3|mft|m43)\b/gi },
  { name: 'APS-C', width: 23.5, re: /\baps-?c\b/gi },
  { name: 'full frame', width: 36, re: /\bfull[\s-]?frame\b/gi },
];
const FULL_FRAME = FORMATS[4];

interface Parsed {
  /** Focal lengths, each with where it stands in the text. */
  focals: Array<{ mm: number; at: number; spherical: boolean }>;
  squeeze: number | null;
  formats: Array<{ f: Format; at: number }>;
  equivalent: boolean;
  angle: boolean;
}

function parse(text: string): Parsed {
  const formats: Parsed['formats'] = [];
  let rest = text;
  for (const f of FORMATS) {
    // Blanked out, so the 35 in "Super 35mm" isn't read as a lens.
    rest = rest.replace(f.re, (m, at: number) => {
      formats.push({ f, at });
      return ' '.repeat(m.length);
    });
  }
  const focals = [...rest.matchAll(/(\d+(?:\.\d+)?)\s?-?mm\b(?!\s+(?:film|format|sensor|stock|negative|print))(\s+spherical)?/gi)]
    .map((m) => ({ mm: Number(m[1]), at: m.index!, spherical: !!m[2] }))
    .filter((x) => x.mm >= 4 && x.mm <= 2000);
  const squeezes = /anamorphic|squeeze/i.test(text) ? [...rest.matchAll(/\b(1\.\d+|2(?:\.0)?)\s?[x×](?![a-z0-9])/gi)].map((m) => Number(m[1])) : [];
  return {
    focals,
    squeeze: new Set(squeezes).size === 1 ? squeezes[0] : null,
    formats,
    equivalent: /\bequivalen|\bequals?\b|\bmatch(?:es)?\b|\bsame as\b|\bconvert|\bcrop factor\b|\blooks? like\b|\btranslates?\b/i.test(text),
    angle: /\b(?:angle|field) of view\b|\bfov\b/i.test(text),
  };
}

const n = (x: number) => String(Math.round(x * 10) / 10);

function solve(p: Parsed): string | null {
  if (p.focals.length !== 1 || (!p.equivalent && !p.angle)) return null;
  const { mm, at, spherical } = p.focals[0];
  const kinds = new Set(p.formats.map((x) => x.f));
  // The format the lens is on: the first one named after it, else the last before it.
  const from = (p.formats.filter((x) => x.at > at).sort((a, b) => a.at - b.at)[0] ?? [...p.formats].sort((a, b) => b.at - a.at)[0])?.f;

  if (p.angle && !p.equivalent) {
    if (!from || kinds.size !== 1 || spherical) return null;
    const width = from.width * (p.squeeze ?? 1);
    const deg = (2 * Math.atan(width / (2 * mm)) * 180) / Math.PI;
    return `**About ${n(deg)}° across.** That’s a ${n(mm)}mm lens${p.squeeze ? ` with a ${p.squeeze}x squeeze` : ''} on ${from.name}, ${from.width}mm wide: 2 × arctan(${n(width)} ÷ (2 × ${n(mm)})). A camera with a different sensor width will differ a little.`;
  }

  if (kinds.size > 2) return null;
  const to = kinds.size === 2 ? [...kinds].find((f) => f !== from)! : FULL_FRAME;
  const crop = from && from !== to ? to.width / from.width : 1;
  const widths = `${from?.name} is ${from?.width}mm wide and ${to.name} is ${to.width}mm`;
  if (p.squeeze) {
    if (spherical) {
      if (from) return null;
      return `**About ${n(mm * p.squeeze)}mm.** To see as wide as a ${n(mm)}mm spherical lens on the same sensor, a ${p.squeeze}x anamorphic needs ${n(mm)} × ${p.squeeze} = ${n(mm * p.squeeze)}mm. It will show less from top to bottom than the ${n(mm)}mm does.`;
    }
    const wide = mm / p.squeeze;
    return (
      `**About ${n(wide)}mm.** A ${n(mm)}mm anamorphic with a ${p.squeeze}x squeeze sees as wide as a ${n(wide)}mm spherical lens on the same sensor: ${n(mm)} ÷ ${p.squeeze} = ${n(wide)}. From top to bottom it still frames like a ${n(mm)}mm.` +
      (crop !== 1 ? `\n\nOn ${from!.name}, that width matches about ${n(wide * crop)}mm on ${to.name} (${widths}).` : '')
    );
  }
  if (crop === 1) return null;
  return `**About ${n(mm * crop)}mm.** A ${n(mm)}mm lens on ${from!.name} sees as wide as a ${n(mm * crop)}mm on ${to.name}: ${n(mm)} × ${to.width} ÷ ${from!.width} = ${n(mm * crop)}. ${widths[0].toUpperCase()}${widths.slice(1)}; exact widths vary a little by camera.`;
}

/** A follow-up that changes a number, or says the last answer should have been worked out. */
const FOLLOW_UP = /\b(?:math|maths|arithmetic|calculat\w*|wrong|incorrect)\b|^\W*(?:and|or|what about|how about|what if)\b.*\d/i;

/** The worked-out answer, or null when it isn't a lens sum this can do for certain. `last` is the question before it. */
export function lensMath(question: string, last?: string): string | null {
  const now = parse(question);
  const own = solve(now);
  if (own || !last || question.split(/\s+/).length > 12 || !FOLLOW_UP.test(question)) return own;
  const was = parse(last);
  // Places in the two texts can't be compared, so a lens and format from different messages only combine when one format is named.
  const formats = now.formats.length ? now.formats : was.formats;
  if (now.focals.length && new Set(formats.map((x) => x.f)).size > 1) return null;
  return solve({
    focals: now.focals.length ? now.focals : was.focals,
    squeeze: now.squeeze ?? parse(`anamorphic ${question}`).squeeze ?? was.squeeze,
    formats,
    equivalent: now.equivalent || (was.equivalent && !now.angle),
    angle: now.angle || was.angle,
  });
}

const NUM = '(\\d+(?:,\\d{3})*(?:\\.\\d+)?)';
const UNIT = '(?:\\s?(?:mm|fps|x|k|gb|mb|minutes?|hours?|days?|pages?|feet|ft|stops?|frames?|seconds?|s))?';
const SUM = new RegExp(`(?<![\\d.+*/×÷−–-]\\s?)[$£€]?${NUM}${UNIT}\\s*([+*/×÷−–x-])\\s*[$£€]?${NUM}${UNIT}\\s*(=|≈)\\s*[$£€]?${NUM}`, 'gi');

/** Sums the text gets wrong, like "35 / 1.6 = 24". Rounded results are fine. */
export function wrongSums(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(SUM)) {
    const [a, b, said] = [m[1], m[3], m[5]].map((x) => Number(x.replace(/,/g, '')));
    const op = m[2].toLowerCase();
    const real = op === '+' ? a + b : '*×x'.includes(op) ? a * b : '/÷'.includes(op) ? a / b : a - b;
    if (!Number.isFinite(real) || Math.abs(real - said) <= Math.max(0.5, Math.abs(real) * 0.01)) continue;
    out.push(`${m[1]} ${m[2]} ${m[3]} = ${Math.round(real * 100) / 100}, not ${m[5]}`);
  }
  return out;
}
