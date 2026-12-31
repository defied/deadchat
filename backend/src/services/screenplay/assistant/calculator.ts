// A general calculator for the assistant. The model decides what to work out;
// this only does the arithmetic. It reads numbers, + - * / % ^, brackets and a
// few functions, and never runs code.

const DEG = Math.PI / 180;
const FUNCTIONS: Record<string, (x: number) => number> = {
  sqrt: Math.sqrt, abs: Math.abs, round: Math.round, floor: Math.floor, ceil: Math.ceil, log2: Math.log2, log10: Math.log10, ln: Math.log,
  // In degrees, as lens and light angles are.
  sin: (x) => Math.sin(x * DEG), cos: (x) => Math.cos(x * DEG), tan: (x) => Math.tan(x * DEG),
  asin: (x) => Math.asin(x) / DEG, acos: (x) => Math.acos(x) / DEG, atan: (x) => Math.atan(x) / DEG,
};

function evaluate(text: string): number {
  const tokens = text.match(/\d+(?:\.\d+)?|\.\d+|[a-z]+\d*|\S/g) ?? [];
  let i = 0;
  const take = (t: string) => tokens[i] === t && !!++i;
  const need = (t: string) => {
    if (!take(t)) throw new Error(`expected ${t}`);
  };
  const sum = (): number => {
    let v = product();
    for (;;) {
      if (take('+')) v += product();
      else if (take('-')) v -= product();
      else return v;
    }
  };
  const product = (): number => {
    let v = signed();
    for (;;) {
      if (take('*')) v *= signed();
      else if (take('/')) v /= signed();
      else if (take('%')) v %= signed();
      else return v;
    }
  };
  const signed = (): number => (take('-') ? -signed() : take('+') ? signed() : power());
  const power = (): number => {
    const v = atom();
    return take('^') ? v ** signed() : v;
  };
  const atom = (): number => {
    const t = tokens[i++] ?? '';
    if (/^[\d.]/.test(t)) return Number(t);
    if (t === '(') {
      const v = sum();
      need(')');
      return v;
    }
    if (t === 'pi') return Math.PI;
    if (!Object.hasOwn(FUNCTIONS, t)) throw new Error(`unknown ${t}`);
    need('(');
    const v = FUNCTIONS[t](sum());
    need(')');
    return v;
  };
  const v = sum();
  if (i < tokens.length) throw new Error('left over');
  return v;
}

/** The result to 4 significant decimals, or null when it can't be worked out. */
export function calculate(expression: string): number | null {
  const text = expression
    .toLowerCase()
    .replace(/\s*=.*$/s, '')
    .replace(/(\d),(?=\d{3}\b)/g, '$1')
    .replace(/\*\*/g, '^')
    .replace(/[×·]|(?<=\d\s*)x(?=\s*[\d(])/g, '*')
    .replace(/÷/g, '/')
    .replace(/[−–]/g, '-')
    // Units don't change the sum.
    .replace(/(\d)\s*(?:mm|cm|m|ft|fps|°|degrees|minutes?|hours?|days?|pages?|\$)(?![a-z0-9])/g, '$1');
  if (!text.trim() || text.length > 200) return null;
  try {
    const v = evaluate(text);
    return Number.isFinite(v) ? Math.round(v * 10_000) / 10_000 : null;
  } catch {
    return null;
  }
}

const NUM = '(\\d+(?:,\\d{3})*(?:\\.\\d+)?)';
const UNIT = '(?:\\s?(?:mm|fps|x|k|gb|mb|minutes?|hours?|days?|pages?|feet|ft|stops?|frames?|seconds?|s))?';
const SUM = new RegExp(`(?<![\\d.+*/×÷−–-]\\s?)[$£€]?${NUM}${UNIT}\\s*([+*/×÷−–x-])\\s*[$£€]?${NUM}${UNIT}\\s*[=≈]\\s*[$£€]?${NUM}`, 'gi');

/** Two-number sums the text gets wrong, like "35 / 1.6 = 24". Rounded results are fine. */
export function wrongSums(text: string): string[] {
  const out: string[] = [];
  for (const [, a, op, b, said] of text.matchAll(SUM)) {
    const real = calculate(`${a} ${op.toLowerCase() === 'x' ? '*' : op} ${b}`);
    if (real === null || Math.abs(real - Number(said.replace(/,/g, ''))) <= Math.max(0.5, Math.abs(real) * 0.01)) continue;
    out.push(`${a} ${op} ${b} = ${Math.round(real * 100) / 100}, not ${said}`);
  }
  return out;
}
