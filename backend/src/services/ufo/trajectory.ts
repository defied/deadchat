// Comparing tracked flight paths. The tracker (deploy/gpu-box/ufo-vision) returns, per object, a
// list of points in frame coordinates after camera-motion compensation. Paths from different
// cameras can't be compared point by point, so each is reduced to scale-free features: how fast,
// how steady, how much it turns, whether it hovers or accelerates suddenly.

export interface TrackPoint {
  t: number; // seconds
  x: number; // pixels, stabilized
  y: number;
}

export interface Track {
  id: number;
  points: TrackPoint[];
}

export interface Features {
  /** Seconds the object was tracked. */
  duration: number;
  /** Median speed in frame-widths per second (scale-free). */
  speed: number;
  /** Speed variability: 90th/10th percentile ratio. 1 = constant speed. */
  speedRatio: number;
  /** Peak acceleration in frame-widths/s². */
  peakAccel: number;
  /** Total heading change per second, degrees. */
  turnRate: number;
  /** Straightness: start-to-end distance over path length (1 = straight line). */
  straightness: number;
  /** Fraction of time nearly stationary. */
  hoverFraction: number;
  /** Heading of travel, degrees (0 = right, 90 = up). */
  heading: number;
}

const pct = (sorted: number[], p: number) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.max(0, Math.round(p * (sorted.length - 1))))] : 0);

export function features(track: Track, frameWidth: number): Features | null {
  const pts = [...track.points].sort((a, b) => a.t - b.t);
  if (pts.length < 3 || frameWidth <= 0) return null;
  const w = frameWidth;
  const speeds: number[] = [];
  const headings: number[] = [];
  let length = 0;
  for (let i = 1; i < pts.length; i++) {
    const dt = pts[i].t - pts[i - 1].t;
    if (dt <= 0) continue;
    const dx = (pts[i].x - pts[i - 1].x) / w;
    const dy = (pts[i].y - pts[i - 1].y) / w;
    const d = Math.hypot(dx, dy);
    length += d;
    speeds.push(d / dt);
    headings.push((Math.atan2(-dy, dx) * 180) / Math.PI);
  }
  if (speeds.length < 2) return null;
  const duration = pts[pts.length - 1].t - pts[0].t;
  const sorted = [...speeds].sort((a, b) => a - b);
  const median = pct(sorted, 0.5);
  let peakAccel = 0;
  for (let i = 1; i < speeds.length; i++) {
    const dt = pts[i + 1].t - pts[i].t || 1e-3;
    peakAccel = Math.max(peakAccel, Math.abs(speeds[i] - speeds[i - 1]) / dt);
  }
  let turn = 0;
  for (let i = 1; i < headings.length; i++) {
    if (speeds[i] < median * 0.2 || speeds[i - 1] < median * 0.2) continue; // heading is noise when nearly still
    turn += Math.abs(((headings[i] - headings[i - 1] + 540) % 360) - 180);
  }
  const net = Math.hypot((pts[pts.length - 1].x - pts[0].x) / w, (pts[pts.length - 1].y - pts[0].y) / w);
  // Under 2% of the frame width per second counts as hovering (tracker jitter is ~1 px per frame).
  const still = speeds.filter((s) => s < 0.02).length / speeds.length;
  return {
    duration,
    speed: median,
    speedRatio: pct(sorted, 0.1) > 0 ? pct(sorted, 0.9) / pct(sorted, 0.1) : 99,
    peakAccel,
    turnRate: duration > 0 ? turn / duration : 0,
    straightness: length > 0 ? net / length : 1,
    hoverFraction: still,
    heading: (Math.atan2(-(pts[pts.length - 1].y - pts[0].y), pts[pts.length - 1].x - pts[0].x) * 180) / Math.PI,
  };
}

/** Features as a vector for distance: log scales where values span orders of magnitude. */
function vector(f: Features): number[] {
  return [
    Math.log10(f.speed + 1e-4),
    Math.log10(Math.min(f.speedRatio, 100)),
    Math.log10(f.peakAccel + 1e-3),
    Math.log10(f.turnRate + 1),
    f.straightness * 2,
    f.hoverFraction * 2,
  ];
}

/** Similarity in [0, 1] between two tracked paths (1 = same kind of motion). */
export function similarity(a: Features, b: Features): number {
  const va = vector(a);
  const vb = vector(b);
  const d = Math.sqrt(va.reduce((s, x, i) => s + (x - vb[i]) ** 2, 0));
  return 1 / (1 + d);
}

/** Plain-language description of a path, for the UI and for model prompts. */
export function describe(f: Features): string {
  const bits: string[] = [];
  bits.push(f.hoverFraction > 0.5 ? 'mostly hovering' : f.straightness > 0.9 ? 'straight path' : f.straightness > 0.6 ? 'gently curving path' : 'erratic path');
  bits.push(f.speedRatio < 2 ? 'steady speed' : f.speedRatio < 6 ? 'varying speed' : 'stop-and-go speed');
  if (f.turnRate > 90) bits.push(`sharp turns (${f.turnRate.toFixed(0)}°/s)`);
  bits.push(`${(f.speed * 100).toFixed(1)}% of frame width per second`);
  bits.push(`tracked ${f.duration.toFixed(1)} s`);
  return bits.join(', ');
}
