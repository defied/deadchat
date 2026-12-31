// Comment highlights on the exact characters that were commented on.
//
// Text boxes can't colour part of their text, so each box with open comments
// gets a see-through copy of itself laid over it: same font, padding,
// wrapping and scroll, with the text invisible and the commented stretches
// marked. Clicks pass through to the box underneath.

export interface Range {
  /** Thread id. */
  id: number;
  start: number;
  end: number;
}

export interface Anchor {
  id: number;
  field: string;
  quote: string;
  start: number | null;
}

/**
 * Where `quote` is now: the occurrence nearest where it was, or failing that
 * the same words in another case. -1 if it's gone.
 */
export function locate(text: string, quote: string, start: number | null): number {
  if (!quote) return -1;
  const exact = nearest(text, quote, start);
  if (exact >= 0) return exact;
  const [t, q] = [text.toLowerCase(), quote.toLowerCase()];
  // A few letters change length in lowercase, which would shift every position.
  return t.length === text.length && q.length === quote.length ? nearest(t, q, start) : -1;
}

function nearest(text: string, quote: string, start: number | null): number {
  let best = -1;
  for (let i = text.indexOf(quote); i >= 0; i = text.indexOf(quote, i + 1)) {
    if (best < 0 || Math.abs(i - (start ?? 0)) < Math.abs(best - (start ?? 0))) best = i;
  }
  return best;
}

export function rangesIn(text: string, anchors: Anchor[]): Range[] {
  const out: Range[] = [];
  for (const a of anchors) {
    const at = locate(text, a.quote, a.start);
    if (at >= 0) out.push({ id: a.id, start: at, end: at + a.quote.length });
  }
  return out.sort((x, y) => x.start - y.start);
}

type TextBox = HTMLInputElement | HTMLTextAreaElement;

const COPY = [
  'fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'fontVariant', 'letterSpacing', 'wordSpacing', 'lineHeight', 'textTransform', 'textIndent',
  'textAlign', 'tabSize', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'borderTopWidth', 'borderRightWidth', 'borderBottomWidth',
  'borderLeftWidth', 'borderTopStyle', 'borderRightStyle', 'borderBottomStyle', 'borderLeftStyle', 'boxSizing', 'direction', 'wordBreak', 'overflowWrap',
] as const;

interface Layer {
  box: TextBox;
  el: HTMLDivElement;
  inner: HTMLDivElement;
  key: string;
}

/**
 * Keeps highlight layers in step with the text boxes on screen. `anchors`
 * comes from the open comment threads (plus the comment being written).
 */
export class Highlighter {
  private layers = new Map<string, Layer>();
  private anchors = new Map<string, Anchor[]>();
  private active: number | null = null;
  private raf = 0;

  /**
   * `layerClass` is added to each layer (to style one kind of highlight apart
   * from another); `markLost` flags boxes whose anchored text was rewritten.
   */
  private opts: { layerClass?: string; markLost?: boolean };
  constructor(opts: { layerClass?: string; markLost?: boolean } = {}) {
    this.opts = opts;
  }

  private get markLost() {
    return this.opts.markLost ?? true;
  }

  setAnchors(list: Anchor[], active: number | null) {
    this.anchors.clear();
    for (const a of list) this.anchors.set(a.field, [...(this.anchors.get(a.field) ?? []), a]);
    this.active = active;
    this.schedule();
  }

  /** Thread ids highlighted at character `pos` in this box. */
  threadsAt(box: TextBox, pos: number): number[] {
    const anchors = this.anchors.get(box.dataset.commentKey ?? '') ?? [];
    return rangesIn(box.value, anchors).filter((r) => pos >= r.start && pos <= r.end).map((r) => r.id);
  }

  schedule = () => {
    if (this.raf) return;
    this.raf = requestAnimationFrame(() => {
      this.raf = 0;
      this.sync();
    });
  };

  sync() {
    const seen = new Set<string>();
    for (const [field, anchors] of this.anchors) {
      const box = document.querySelector<TextBox>(`[data-comment-key="${CSS.escape(field)}"]`);
      if (!box || !box.offsetParent) continue;
      const ranges = rangesIn(box.value, anchors);
      // A comment whose text was since rewritten can't be highlighted: its box gets an edge instead.
      if (this.markLost) {
        if (ranges.length < anchors.filter((x) => x.id > 0).length) box.dataset.commentLost = '1';
        else delete box.dataset.commentLost;
      }
      if (!ranges.length) continue;
      seen.add(field);
      this.draw(field, box, ranges);
    }
    if (this.markLost) {
      for (const box of document.querySelectorAll<TextBox>('[data-comment-lost]')) {
        if (!this.anchors.has(box.dataset.commentKey ?? '')) delete box.dataset.commentLost;
      }
    }
    for (const [field, l] of this.layers) {
      if (!seen.has(field)) {
        l.el.remove();
        this.layers.delete(field);
      }
    }
  }

  private draw(field: string, box: TextBox, ranges: Range[]) {
    let l = this.layers.get(field);
    const parent = box.offsetParent as HTMLElement;
    if (!l || l.box !== box || l.el.parentElement !== parent) {
      l?.el.remove();
      const el = document.createElement('div');
      el.className = `sp-hl-layer${this.opts.layerClass ? ` ${this.opts.layerClass}` : ''}`;
      el.setAttribute('aria-hidden', 'true');
      const inner = document.createElement('div');
      el.appendChild(inner);
      parent.appendChild(el);
      l = { box, el, inner, key: '' };
      this.layers.set(field, l);
    }
    const cs = getComputedStyle(box);
    const st = l.el.style;
    for (const p of COPY) st[p] = cs[p];
    st.borderColor = 'transparent';
    st.left = `${box.offsetLeft}px`;
    st.top = `${box.offsetTop}px`;
    st.width = `${box.offsetWidth}px`;
    st.height = `${box.offsetHeight}px`;
    const single = box instanceof HTMLInputElement;
    st.whiteSpace = single ? 'pre' : 'pre-wrap';
    if (!single) st.overflowWrap = cs.overflowWrap === 'normal' ? 'break-word' : cs.overflowWrap;
    // A scrollbar narrows the text; match it.
    const bars = box.offsetWidth - box.clientWidth - parseFloat(cs.borderLeftWidth) - parseFloat(cs.borderRightWidth);
    if (bars > 0) st.paddingRight = `${parseFloat(cs.paddingRight) + bars}px`;
    // Inputs centre their one line vertically.
    if (single) {
      const content = box.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
      st.lineHeight = `${content}px`;
    }
    l.inner.style.transform = `translate(${-box.scrollLeft}px, ${-box.scrollTop}px)`;

    const text = box.value;
    const key = `${text}\u0000${ranges.map((r) => `${r.id}:${r.start}:${r.end}`).join(',')}\u0000${this.active}`;
    if (key === l.key) return;
    l.key = key;
    l.inner.replaceChildren();
    // Overlapping comments: split into pieces, each marked by every thread covering it.
    const cuts = [...new Set([0, text.length, ...ranges.flatMap((r) => [r.start, r.end])])].sort((a, b) => a - b);
    for (let i = 0; i < cuts.length - 1; i++) {
      const [a, b] = [cuts[i], cuts[i + 1]];
      const piece = text.slice(a, b);
      const over = ranges.filter((r) => r.start <= a && r.end >= b);
      if (!over.length) {
        l.inner.appendChild(document.createTextNode(piece));
        continue;
      }
      const m = document.createElement('mark');
      m.textContent = piece;
      m.dataset.ids = over.map((r) => r.id).join(',');
      m.className = `sp-hl${over.length > 1 ? ' many' : ''}${over.some((r) => r.id === this.active) ? ' active' : ''}${over.some((r) => r.id < 0) ? ' draft' : ''}`;
      l.inner.appendChild(m);
    }
    // A trailing newline still takes a line in the box.
    if (text.endsWith('\n')) l.inner.appendChild(document.createTextNode('​'));
  }

  destroy() {
    if (this.raf) cancelAnimationFrame(this.raf);
    for (const l of this.layers.values()) l.el.remove();
    this.layers.clear();
    if (this.markLost) for (const box of document.querySelectorAll<HTMLElement>('[data-comment-lost]')) delete box.dataset.commentLost;
  }
}
