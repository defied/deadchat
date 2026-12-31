// The correlation graph: cases, documents, videos and places, and what connects them. It asks for
// the data again every 20 seconds, so new links appear as the pipeline finds them.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { forceCollide, forceLink, forceManyBody, forceSimulation, forceX, forceY, type Simulation, type SimulationLinkDatum, type SimulationNodeDatum } from 'd3-force';
import { Crosshair, Expand, Maximize2, MessageSquare, Search, X } from 'lucide-react';
import * as api from '../../api/ufo';
import type { EdgeKind, GraphEdge, GraphNode, NodeType } from '../../api/ufo';
import { Alert, EmptyState, Loading, errorMessage } from '../ui';
import { Connections } from './Connections';
import { GROUP, KIND, KINDS, useUfoNav, type Group } from './nav';

// Three hues that stay apart for colour-blind readers; everything else is told apart by shape.
const NODE: Record<NodeType, { label: string; color: string; shape: 'circle' | 'square' | 'triangle' | 'diamond' | 'ring' | 'hexagon' }> = {
  case: { label: 'Case', color: '#3987e5', shape: 'circle' },
  document: { label: 'Document', color: '#199e70', shape: 'square' },
  video: { label: 'Video', color: '#d95926', shape: 'triangle' },
  photo: { label: 'Photo', color: '#a1a1aa', shape: 'diamond' },
  audio: { label: 'Audio', color: '#71717a', shape: 'diamond' },
  place: { label: 'Place', color: '#c4c4cc', shape: 'ring' },
  object: { label: 'Object type', color: '#8b8b95', shape: 'hexagon' },
};
const DEFAULT_KINDS = KINDS.filter((k) => k !== 'object');
const RANK: EdgeKind[] = ['official', 'related', 'same_incident', 'reported_in', 'possible_report', 'similar_case', 'similar_motion', 'similar_file', 'similar_video', 'place', 'object'];
const NEW_MS = 12_000;

interface SimNode extends SimulationNodeDatum, GraphNode {
  r: number;
  born: number;
}
interface SimLink extends SimulationLinkDatum<SimNode> {
  edge: GraphEdge;
}

function tracePath(c: CanvasRenderingContext2D | Path2D, shape: string, x: number, y: number, r: number) {
  if (shape === 'circle' || shape === 'ring') c.arc(x, y, r, 0, Math.PI * 2);
  else if (shape === 'square') c.rect(x - r * 0.88, y - r * 0.88, r * 1.76, r * 1.76);
  else {
    const n = shape === 'triangle' ? 3 : shape === 'diamond' ? 4 : 6;
    const start = shape === 'triangle' ? 0 : -Math.PI / 2; // the triangle points right, like a play button
    const k = shape === 'triangle' ? 1.25 : 1.12;
    for (let i = 0; i < n; i++) {
      const t = start + (i * 2 * Math.PI) / n;
      if (i) c.lineTo(x + r * k * Math.cos(t), y + r * k * Math.sin(t));
      else c.moveTo(x + r * k * Math.cos(t), y + r * k * Math.sin(t));
    }
    c.closePath();
  }
}

/** "Unresolved UAP Report, Greece, October 2023" → the part that tells it from the others. */
const brief = (s: string) => s.replace(/^Unresolved UAP Report, /, '');
const short = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

function Canvas({ nodes, edges, focus, selected, onSelect, onExpand, fit }: {
  nodes: GraphNode[];
  edges: GraphEdge[];
  focus: string[];
  selected: string | null;
  onSelect: (id: string | null) => void;
  onExpand: (id: string) => void;
  fit: number;
}) {
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const sim = useRef<Simulation<SimNode, SimLink> | null>(null);
  const data = useRef<{ nodes: SimNode[]; links: SimLink[]; near: Map<string, Set<string>> }>({ nodes: [], links: [], near: new Map() });
  const view = useRef({ x: 0, y: 0, k: 1, auto: true });
  const size = useRef({ w: 800, h: 560 });
  const hover = useRef<string | null>(null);
  const props = useRef({ focus, selected });
  props.current = { focus, selected };
  const [tip, setTip] = useState<{ x: number; y: number; node: GraphNode; links: number } | null>(null);
  const frame = useRef(0);

  const draw = useCallback(() => {
    frame.current = 0;
    const el = canvas.current;
    const c = el?.getContext('2d');
    if (!el || !c) return;
    const { w, h } = size.current;
    const { nodes: ns, links, near } = data.current;
    const v = view.current;
    if (v.auto && ns.length) {
      // Fit to the bulk of the graph while it settles; stop once the person moves the view.
      const xs = ns.map((n) => n.x ?? 0);
      const ys = ns.map((n) => n.y ?? 0);
      const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
      v.k = Math.min(1.6, Math.max(0.15, Math.min((w - 160) / Math.max(x1 - x0, 1), (h - 90) / Math.max(y1 - y0, 1))));
      v.x = w / 2 - ((x0 + x1) / 2) * v.k;
      v.y = h / 2 - ((y0 + y1) / 2) * v.k;
    }
    const dpr = window.devicePixelRatio || 1;
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.clearRect(0, 0, w, h);
    c.translate(v.x, v.y);
    c.scale(v.k, v.k);
    const active = hover.current ?? props.current.selected;
    const lit = active ? near.get(active) : null;
    const shown = (id: string) => !active || id === active || !!lit?.has(id);
    for (const l of links) {
      const a = l.source as SimNode;
      const b = l.target as SimNode;
      const g = GROUP[KIND[l.edge.kind].group];
      c.globalAlpha = !active ? 0.75 : a.id === active || b.id === active ? 1 : 0.1;
      c.strokeStyle = g.color;
      c.lineWidth = g.width / Math.sqrt(v.k);
      c.setLineDash(g.dash.map((d) => d / v.k));
      c.lineCap = KIND[l.edge.kind].group === 'lead' ? 'round' : 'butt';
      c.beginPath();
      c.moveTo(a.x!, a.y!);
      c.lineTo(b.x!, b.y!);
      c.stroke();
    }
    c.setLineDash([]);
    const now = Date.now();
    let fresh = false;
    for (const n of ns) {
      const s = NODE[n.type];
      c.globalAlpha = shown(n.id) ? 1 : 0.18;
      c.beginPath();
      tracePath(c, s.shape, n.x!, n.y!, n.r);
      if (s.shape === 'ring') {
        c.fillStyle = '#141416';
        c.fill();
        c.strokeStyle = s.color;
        c.lineWidth = 2.5;
        c.stroke();
      } else {
        c.strokeStyle = '#141416';
        c.lineWidth = 3;
        c.stroke();
        c.fillStyle = s.color;
        c.fill();
      }
      if (n.id === props.current.selected || props.current.focus.includes(n.id)) {
        c.beginPath();
        c.arc(n.x!, n.y!, n.r + 5, 0, Math.PI * 2);
        c.strokeStyle = '#e4e4e7';
        c.lineWidth = n.id === props.current.selected ? 2.5 : 1.2;
        c.stroke();
      }
      const age = now - n.born;
      if (age < NEW_MS) {
        fresh = true;
        c.globalAlpha = 1 - age / NEW_MS;
        c.beginPath();
        c.arc(n.x!, n.y!, n.r + 9 + (age % 1500) / 150, 0, Math.PI * 2);
        c.strokeStyle = '#fbbf24';
        c.lineWidth = 1.5;
        c.stroke();
      }
    }
    // Labels: most connected first, skipping any that would cover another.
    const order = [...ns].sort((a, b) => rank(b) - rank(a));
    function rank(n: SimNode) {
      return (n.id === active ? 1e6 : 0) + (lit?.has(n.id) ? 1e5 : 0) + (props.current.focus.includes(n.id) ? 1e4 : 0) + n.r;
    }
    const taken: Array<[number, number, number, number]> = [];
    const px = 11.5;
    // Zoomed out, name only the best connected; the rest get names on hover or as you zoom in.
    const room = Math.round(22 * Math.max(1, v.k * v.k * 1.5));
    c.font = `${px / v.k}px Inter, system-ui, sans-serif`;
    c.textAlign = 'center';
    c.textBaseline = 'top';
    for (const n of order) {
      if (!shown(n.id) || (taken.length >= room && !lit)) continue;
      const text = short(brief(n.label), n.id === active ? 60 : 30);
      const tw = c.measureText(text).width * v.k;
      const sx = n.x! * v.k + v.x;
      const sy = (n.y! + n.r + 4) * v.k + v.y;
      const b: [number, number, number, number] = [sx - tw / 2 - 3, sy - 1, sx + tw / 2 + 3, sy + px + 3];
      if (taken.some((t) => b[0] < t[2] && b[2] > t[0] && b[1] < t[3] && b[3] > t[1])) continue;
      taken.push(b);
      c.globalAlpha = 1;
      c.strokeStyle = '#141416';
      c.lineWidth = 3.5 / v.k;
      c.lineJoin = 'round';
      c.strokeText(text, n.x!, n.y! + n.r + 4);
      c.fillStyle = '#d4d4d8';
      c.fillText(text, n.x!, n.y! + n.r + 4);
    }
    if (fresh) request();
  }, []);
  const request = useCallback(() => {
    if (!frame.current) frame.current = requestAnimationFrame(draw);
  }, [draw]);

  // New data keeps the positions of what was already there.
  useEffect(() => {
    const old = new Map(data.current.nodes.map((n) => [n.id, n]));
    const degree = new Map<string, number>();
    const near = new Map<string, Set<string>>();
    const best = new Map<string, GraphEdge>();
    for (const e of edges) {
      const k = e.a < e.b ? `${e.a}|${e.b}` : `${e.b}|${e.a}`;
      const had = best.get(k);
      if (!had || RANK.indexOf(e.kind) < RANK.indexOf(had.kind)) best.set(k, e);
    }
    for (const e of best.values())
      for (const [a, b] of [[e.a, e.b], [e.b, e.a]]) {
        degree.set(a, (degree.get(a) ?? 0) + 1);
        near.set(a, (near.get(a) ?? new Set()).add(b));
      }
    const refresh = old.size > 0 && nodes.some((n) => old.has(n.id));
    const fresh = Date.now();
    let changed = old.size !== nodes.length;
    const ns = nodes.map((n): SimNode => {
      const o = old.get(n.id);
      if (!o) changed = true;
      const anchor = o ? null : [...(near.get(n.id) ?? [])].map((i) => old.get(i)).find(Boolean);
      return {
        ...n, r: 5.5 + Math.min(9, Math.sqrt(degree.get(n.id) ?? 0) * 1.9), born: o ? o.born : refresh ? fresh : 0,
        x: o?.x ?? (anchor ? anchor.x! + (Math.random() - 0.5) * 30 : undefined), y: o?.y ?? (anchor ? anchor.y! + (Math.random() - 0.5) * 30 : undefined),
        vx: o?.vx, vy: o?.vy,
      };
    });
    const by = new Map(ns.map((n) => [n.id, n]));
    const links = [...best.values()].filter((e) => by.has(e.a) && by.has(e.b)).map((e): SimLink => ({ source: by.get(e.a)!, target: by.get(e.b)!, edge: e }));
    if (links.length !== data.current.links.length) changed = true;
    data.current = { nodes: ns, links, near };
    sim.current?.stop();
    const LENGTH: Record<Group, number> = { stated: 55, incident: 45, similar: 95, lead: 90, shared: 65 };
    sim.current = forceSimulation(ns)
      .force('link', forceLink<SimNode, SimLink>(links).distance((l) => LENGTH[KIND[l.edge.kind].group]).strength((l) => (KIND[l.edge.kind].group === 'similar' ? 0.15 : 0.5)))
      .force('charge', forceManyBody().strength(-170).distanceMax(420))
      .force('collide', forceCollide<SimNode>((n) => n.r + 9))
      .force('x', forceX(0).strength(0.06))
      .force('y', forceY(0).strength(0.09))
      .alpha(!changed ? 0 : refresh ? 0.35 : 1)
      .on('tick', request);
    if (!changed) sim.current.stop();
    if (!refresh) {
      view.current.auto = true;
      sim.current.tick(120); // start mostly settled
    }
    request();
    return () => void sim.current?.stop();
  }, [nodes, edges, request]);

  useEffect(() => {
    view.current.auto = true;
    request();
  }, [fit, request]);
  useEffect(request, [selected, focus, request]);

  useEffect(() => {
    const el = box.current!;
    const cv = canvas.current!;
    const ro = new ResizeObserver(() => {
      const dpr = window.devicePixelRatio || 1;
      size.current = { w: el.clientWidth, h: el.clientHeight };
      cv.width = el.clientWidth * dpr;
      cv.height = el.clientHeight * dpr;
      draw();
    });
    ro.observe(el);
    // Not a React handler: those are passive, and this must stop the page scrolling.
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      const v = view.current;
      const b = cv.getBoundingClientRect();
      const k = Math.min(5, Math.max(0.1, v.k * Math.exp(-e.deltaY * 0.0015)));
      const [mx, my] = [e.clientX - b.left, e.clientY - b.top];
      v.x = mx - ((mx - v.x) / v.k) * k;
      v.y = my - ((my - v.y) / v.k) * k;
      v.k = k;
      v.auto = false;
      request();
    };
    cv.addEventListener('wheel', wheel, { passive: false });
    return () => {
      ro.disconnect();
      cv.removeEventListener('wheel', wheel);
      cancelAnimationFrame(frame.current);
      frame.current = 0;
    };
  }, [draw, request]);

  const at = (e: { clientX: number; clientY: number }) => {
    const b = canvas.current!.getBoundingClientRect();
    const v = view.current;
    const [px, py] = [e.clientX - b.left, e.clientY - b.top];
    const [x, y] = [(px - v.x) / v.k, (py - v.y) / v.k];
    let found: SimNode | null = null;
    let d = Infinity;
    for (const n of data.current.nodes) {
      const q = Math.hypot(n.x! - x, n.y! - y);
      if (q < n.r + 7 / v.k && q < d) [found, d] = [n, q];
    }
    return { node: found, x, y, px, py };
  };
  const drag = useRef<{ node: SimNode | null; x: number; y: number; moved: boolean } | null>(null);

  return (
    <div className="ufo-graph-box" ref={box}>
      <canvas
        ref={canvas}
        role="img"
        aria-label={`Graph of ${nodes.length} items and ${edges.length} links. The List view has the same links as a table.`}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          drag.current = { node: at(e).node, x: e.clientX, y: e.clientY, moved: false };
        }}
        onPointerMove={(e) => {
          const d = drag.current;
          const p = at(e);
          if (d) {
            if (!d.moved && Math.hypot(e.clientX - d.x, e.clientY - d.y) < 4) return;
            view.current.auto = false;
            setTip(null);
            if (d.node) {
              if (!d.moved) sim.current?.alphaTarget(0.2).restart();
              d.node.fx = p.x;
              d.node.fy = p.y;
            } else {
              view.current.x += e.clientX - d.x;
              view.current.y += e.clientY - d.y;
              d.x = e.clientX;
              d.y = e.clientY;
            }
            d.moved = true;
            request();
            return;
          }
          const id = p.node?.id ?? null;
          e.currentTarget.style.cursor = id ? 'pointer' : 'grab';
          setTip(p.node ? { x: p.px, y: p.py, node: p.node, links: data.current.near.get(p.node.id)?.size ?? 0 } : null);
          if (hover.current !== id) {
            hover.current = id;
            request();
          }
        }}
        onPointerUp={() => {
          const d = drag.current;
          drag.current = null;
          if (!d) return;
          if (d.node) {
            d.node.fx = d.node.fy = null;
            sim.current?.alphaTarget(0);
          }
          if (!d.moved) onSelect(d.node?.id ?? null);
        }}
        onPointerCancel={() => (drag.current = null)}
        onPointerLeave={() => {
          setTip(null);
          hover.current = null;
          request();
        }}
        onDoubleClick={(e) => {
          const n = at(e).node;
          if (n) onExpand(n.id);
        }}
      />
      {tip && (
        <div className="ufo-graph-tip" style={{ left: Math.min(tip.x + 14, size.current.w - 270), top: tip.y + 14 }}>
          <strong>{tip.node.label}</strong>
          <span>{NODE[tip.node.type].label}{tip.node.sub && ` · ${tip.node.sub}`}</span>
          <span>{tip.links} connection{tip.links === 1 ? '' : 's'} here</span>
        </div>
      )}
    </div>
  );
}

const Swatch = ({ type }: { type: NodeType }) => {
  const s = NODE[type];
  const pts = (n: number, start: number) => Array.from({ length: n }, (_, i) => `${7 + 6 * Math.cos(start + (i * 2 * Math.PI) / n)},${7 + 6 * Math.sin(start + (i * 2 * Math.PI) / n)}`).join(' ');
  return (
    <svg width={14} height={14} aria-hidden>
      {s.shape === 'circle' && <circle cx={7} cy={7} r={5} fill={s.color} />}
      {s.shape === 'ring' && <circle cx={7} cy={7} r={4.5} fill="none" stroke={s.color} strokeWidth={2} />}
      {s.shape === 'square' && <rect x={2.5} y={2.5} width={9} height={9} fill={s.color} />}
      {s.shape === 'triangle' && <polygon points={pts(3, 0)} fill={s.color} />}
      {s.shape === 'diamond' && <polygon points={pts(4, 0)} fill={s.color} />}
      {s.shape === 'hexagon' && <polygon points={pts(6, 0)} fill={s.color} />}
    </svg>
  );
};
const LineSwatch = ({ group }: { group: Group }) => {
  const g = GROUP[group];
  return <svg width={26} height={10} aria-hidden><line x1={1} y1={5} x2={25} y2={5} stroke={g.color} strokeWidth={g.width} strokeDasharray={g.dash.join(' ')} strokeLinecap={group === 'lead' ? 'round' : 'butt'} /></svg>;
};

function NodePanel({ id, inFocus, onFocus, onExpand, onPick, onAsk }: { id: string; inFocus: boolean; onFocus: () => void; onExpand: () => void; onPick: (id: string) => void; onAsk: () => void }) {
  const nav = useUfoNav();
  const n = useQuery({ queryKey: ['ufo-node', id], queryFn: () => api.getNode(id) });
  if (n.isLoading) return <Loading />;
  if (n.error) return <Alert>{errorMessage(n.error)}</Alert>;
  const { node, connections } = n.data!;
  const opens = node.type !== 'place' && node.type !== 'object';
  return (
    <div className="ufo-detail">
      <h2>{node.label}</h2>
      <p className="field-hint"><Swatch type={node.type} /> {NODE[node.type].label}{node.sub && ` · ${node.sub}`}</p>
      <div className="ufo-actions">
        {opens && <button className="btn btn-sm btn-primary" onClick={() => nav.openNode(id)}>Open {NODE[node.type].label.toLowerCase()}</button>}
        <button className="btn btn-sm" onClick={onFocus}><Crosshair size={13} /> Only this</button>
        {!inFocus && <button className="btn btn-sm" onClick={onExpand}><Expand size={13} /> Add its links</button>}
        <button className="btn btn-sm" onClick={onAsk}><MessageSquare size={13} /> Ask about it</button>
      </div>
      <h3>{connections.length} connection{connections.length === 1 ? '' : 's'}</h3>
      {connections.length ? <Connections items={connections} onPick={onPick} /> : <p className="field-hint">Nothing connects to it yet.</p>}
    </div>
  );
}

export function GraphTab({ onAsk }: { onAsk: () => void }) {
  const [params, setParams] = useSearchParams();
  const focus = useMemo(() => params.get('focus')?.split('|').filter(Boolean) ?? [], [params]);
  const depth = Number(params.get('depth')) === 2 ? 2 : 1;
  const kinds = useMemo(() => {
    const k = params.get('kinds')?.split(',');
    return k ? KINDS.filter((x) => k.includes(x)) : DEFAULT_KINDS;
  }, [params]);
  const selected = params.get('node');
  const set = (patch: Record<string, string | null>, replace = false) =>
    setParams((p) => {
      const out = new URLSearchParams(p);
      for (const [k, v] of Object.entries(patch)) if (v) out.set(k, v); else out.delete(k);
      return out;
    }, { replace });

  const [min, setMin] = useState(0);
  const [minLive, setMinLive] = useState(0);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [text, setText] = useState('');
  const [asList, setAsList] = useState(false);
  const [fit, setFit] = useState(0);
  const year = (y: string, end: string) => (/^\d{4}$/.test(y) ? `${y}-${end}` : undefined);
  const query = { focus, depth, kinds, min, from: year(from, '01-01'), to: year(to, '12-31') };
  const g = useQuery({ queryKey: ['ufo-graph', query], queryFn: () => api.getGraph(query), refetchInterval: 20_000, placeholderData: keepPreviousData });
  const hits = useQuery({ queryKey: ['ufo-graph-search', text.trim()], queryFn: () => api.searchGraph(text.trim()), enabled: text.trim().length > 1 });
  useEffect(() => {
    const t = setTimeout(() => setMin(minLive), 250);
    return () => clearTimeout(t);
  }, [minLive]);

  const nodes = g.data?.nodes ?? EMPTY_N;
  const edges = g.data?.edges ?? EMPTY_E;
  const counts = useMemo(() => {
    const m = new Map<EdgeKind, number>();
    for (const e of edges) m.set(e.kind, (m.get(e.kind) ?? 0) + 1);
    return m;
  }, [edges]);
  const label = (id: string) => nodes.find((n) => n.id === id)?.label ?? id;
  const select = (id: string | null) => set({ node: id }, true);
  const expand = (id: string) => set({ focus: [...new Set([...(focus.length ? focus : []), id])].join('|'), node: id });
  const toggle = (k: EdgeKind) => {
    const next = kinds.includes(k) ? kinds.filter((x) => x !== k) : [...kinds, k];
    if (next.length) set({ kinds: next.join(',') }, true);
  };

  return (
    <div>
      <div className="ufo-filters">
        <div className="ufo-search ufo-graph-search">
          <Search size={15} />
          <input value={text} placeholder="Find a case, file, place or shape to start from" onChange={(e) => setText(e.target.value)} onKeyDown={(e) => e.key === 'Escape' && setText('')} />
          {text.trim().length > 1 && hits.data && (
            <ul className="ufo-graph-hits">
              {hits.data.length === 0 && <li className="field-hint">Nothing matches</li>}
              {hits.data.map((n) => (
                <li key={n.id}><button onClick={() => { setText(''); set({ focus: n.id, node: n.id }); }}><Swatch type={n.type} /> {n.label} <span className="field-hint">{n.sub}</span></button></li>
              ))}
            </ul>
          )}
        </div>
        <input className="ufo-year" value={from} placeholder="From year" inputMode="numeric" maxLength={4} onChange={(e) => setFrom(e.target.value)} aria-label="From year" />
        <input className="ufo-year" value={to} placeholder="To year" inputMode="numeric" maxLength={4} onChange={(e) => setTo(e.target.value)} aria-label="To year" />
        <label className="ufo-check" title="Hide weaker look-alike links">
          Similarity {minLive ? `≥ ${Math.round(minLive * 100)}%` : 'any'}
          <input type="range" min={0.74} max={0.98} step={0.02} value={minLive || 0.74} onChange={(e) => setMinLive(Number(e.target.value) > 0.74 ? Number(e.target.value) : 0)} />
        </label>
        {focus.length > 0 && (
          <label className="ufo-check"><input type="checkbox" checked={depth === 2} onChange={(e) => set({ depth: e.target.checked ? '2' : null }, true)} /> Two steps out</label>
        )}
        <button className="btn btn-sm" onClick={() => setFit(fit + 1)} title="Fit the graph to the window"><Maximize2 size={13} /> Fit</button>
        <button className="btn btn-sm" onClick={() => setAsList(!asList)}>{asList ? 'Graph' : 'List'}</button>
      </div>
      <div className="ufo-kinds" role="group" aria-label="Kinds of link">
        {KINDS.map((k) => (
          <button key={k} className={`ufo-kind ${kinds.includes(k) ? 'on' : ''}`} aria-pressed={kinds.includes(k)} title={KIND[k].hint} onClick={() => toggle(k)}>
            <LineSwatch group={KIND[k].group} /> {KIND[k].label}{counts.has(k) && <span className="field-hint">{counts.get(k)}</span>}
          </button>
        ))}
      </div>
      <div className="ufo-focus">
        {focus.length ? (
          <>
            <span className="field-hint">Around</span>
            {focus.map((f) => (
              <span key={f} className="badge badge-accent">{short(label(f), 40)} <button className="icon-btn" aria-label={`Remove ${label(f)}`} onClick={() => set({ focus: focus.filter((x) => x !== f).join('|') || null })}><X size={11} /></button></span>
            ))}
            <button className="link-btn" onClick={() => set({ focus: null, node: null, depth: null })}>Show the strongest links overall</button>
          </>
        ) : (
          <span className="field-hint">The strongest links found so far. Click something for its reasons, double-click to follow its links.</span>
        )}
        {!!g.data?.more && <span className="field-hint">{g.data.more} more not drawn; narrow the kinds or years.</span>}
      </div>
      {g.error && <Alert>{errorMessage(g.error)}</Alert>}
      <div className={`ufo-graph ${selected ? 'with-panel' : ''}`}>
        {g.isLoading ? <Loading label="Working out the links…" /> : nodes.length === 0 ? (
          <div className="ufo-graph-box"><EmptyState title="No links to show">They appear as the pipeline reads documents and tracks videos. Try more kinds of link or a wider range of years.</EmptyState></div>
        ) : asList ? (
          <div className="ufo-graph-list">
            <table className="ufo-table">
              <thead><tr><th>From</th><th>Link</th><th>To</th><th>Why</th></tr></thead>
              <tbody>
                {[...edges].sort((a, b) => RANK.indexOf(a.kind) - RANK.indexOf(b.kind) || (b.score ?? 1) - (a.score ?? 1)).map((e) => (
                  <tr key={`${e.a}|${e.b}|${e.kind}`}>
                    <td><button className="link-btn" onClick={() => select(e.a)}>{label(e.a)}</button></td>
                    <td>{KIND[e.kind].label}{KIND[e.kind].group === 'similar' && e.score !== null && ` ${Math.round(e.score * 100)}%`}</td>
                    <td><button className="link-btn" onClick={() => select(e.b)}>{label(e.b)}</button></td>
                    <td className="field-hint">{e.reason}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Canvas nodes={nodes} edges={edges} focus={focus} selected={selected} onSelect={select} onExpand={expand} fit={fit} />
        )}
        {selected && (
          <div className="ufo-graph-panel">
            <button className="icon-btn ufo-graph-close" aria-label="Close" onClick={() => select(null)}><X size={15} /></button>
            <NodePanel id={selected} inFocus={focus.includes(selected)} onFocus={() => set({ focus: selected })} onExpand={() => expand(selected)} onPick={(id) => (nodes.some((n) => n.id === id) ? select(id) : expand(id))} onAsk={onAsk} />
          </div>
        )}
      </div>
      <div className="ufo-legend">
        {(Object.keys(NODE) as NodeType[]).map((t) => <span key={t}><Swatch type={t} /> {NODE[t].label}</span>)}
        {(Object.keys(GROUP) as Group[]).map((k) => <span key={k}><LineSwatch group={k} /> {GROUP[k].label}</span>)}
      </div>
    </div>
  );
}
const EMPTY_N: GraphNode[] = [];
const EMPTY_E: GraphEdge[] = [];
