// Experiential Prep Studio mind map (lazy chunk).
//
// A tactile, editable argument canvas on top of the Barnes-Hut solver:
// drag nodes, double-click the paper to add a claim, click a port then a node
// to link them, edit inline, pin, undo/redo, and export SVG or 2x PNG.
// Deceptive simplicity: the surface is one paper sheet and a floating toolbar;
// underneath run the quadtree physics, the min-cut telemetry and the 50-model
// lab projection.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Clock3, Download, Image as ImageIcon, Link2, Pin, PinOff, Plus, Redo2, Trash2, Undo2, Wand2,
} from 'lucide-react';
import {
  kineticEnergy, layoutBarnesHut, stepBarnesHut,
  type PrepEdge, type PrepNode, type PrepNodeKind,
} from '../../lib/prep/barnesHutMindMap';
import { analyzePrepGraph, toMathLabFramework } from '../../lib/prep/prepTelemetry';
import { projectMathLab } from '../../lib/debateMath/models50/labProjection';
import { Badge, Button, Progress, Separator } from '../ui';

const VIEW_WIDTH = 1000;
const VIEW_HEIGHT = 620;
const SVG_NS = 'http://www.w3.org/2000/svg';
const MAX_HISTORY = 30;

type PrepGraph = { nodes: PrepNode[]; edges: PrepEdge[] };
type Props = { motion: string; side: 'proposition' | 'opposition' };

const NODE_STYLE: Record<PrepNodeKind, { fill: string; stroke: string; radius: number; caption: string }> = {
  motion: { fill: '#2f2a24', stroke: '#2f2a24', radius: 30, caption: 'Motion' },
  contention: { fill: '#fdf3e3', stroke: '#b4762a', radius: 26, caption: 'Contention' },
  warrant: { fill: '#eef4ee', stroke: '#4f7a52', radius: 23, caption: 'Warrant' },
  evidence: { fill: '#eef2f7', stroke: '#4d6f94', radius: 19, caption: 'Evidence' },
  rebuttal: { fill: '#fbeceb', stroke: '#a1483f', radius: 21, caption: 'Rebuttal' },
  poi: { fill: '#f6eef6', stroke: '#7a4f7a', radius: 19, caption: 'POI' },
  weighing: { fill: '#f3efe5', stroke: '#8a6d2f', radius: 23, caption: 'Weighing' },
};

const EDGE_STYLE: Record<string, { stroke: string; dash?: string }> = {
  supports: { stroke: '#8d8577' },
  rebuts: { stroke: '#a1483f', dash: '6 5' },
  weighs: { stroke: '#8a6d2f', dash: '2 4' },
};

const usePrefersReducedMotion = (): boolean => {
  const [reduced, setReduced] = useState(() => typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true);
  useEffect(() => {
    const query = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    if (!query) return;
    const listener = (event: MediaQueryListEvent) => setReduced(event.matches);
    query.addEventListener('change', listener);
    return () => query.removeEventListener('change', listener);
  }, []);
  return reduced;
};

const nextId = (prefix: string, existing: Array<{ id: string }>): string => {
  let maximum = 0;
  for (const entry of existing) {
    const digits = Number(String(entry.id).replace(/^\D+/, ''));
    if (Number.isFinite(digits)) maximum = Math.max(maximum, digits);
  }
  return `${prefix}${maximum + 1}`;
};

export const seedPrepGraph = (motion: string, side: 'proposition' | 'opposition'): PrepGraph => {
  const stance = side === 'proposition' ? 'proposition' : 'opposition';
  const nodes: PrepNode[] = [
    { id: 'motion', kind: 'motion', label: motion || 'This House would...', x: 500, y: 300, vx: 0, vy: 0, pinned: true },
    { id: 'c1', kind: 'contention', label: `${stance === 'proposition' ? 'Gov' : 'Opp'} contention: mechanism`, x: 330, y: 190, vx: 0, vy: 0 },
    { id: 'w1', kind: 'warrant', label: 'Warrant: why the mechanism happens', x: 190, y: 110, vx: 0, vy: 0 },
    { id: 'e1', kind: 'evidence', label: 'Evidence: add a citation', x: 120, y: 230, vx: 0, vy: 0 },
    { id: 'r1', kind: 'rebuttal', label: 'Pre-empt their best response', x: 300, y: 330, vx: 0, vy: 0 },
    { id: 'c2', kind: 'contention', label: 'Contention: impact', x: 680, y: 190, vx: 0, vy: 0 },
    { id: 'w2', kind: 'warrant', label: 'Warrant: mechanism to impact', x: 810, y: 110, vx: 0, vy: 0 },
    { id: 'poi1', kind: 'poi', label: 'POI: what about the counterfactual?', x: 570, y: 430, vx: 0, vy: 0 },
    { id: 'weigh1', kind: 'weighing', label: 'Weigh: magnitude x probability', x: 430, y: 500, vx: 0, vy: 0 },
  ];
  const edges: PrepEdge[] = [
    { id: 'edge1', from: 'motion', to: 'c1', kind: 'supports' },
    { id: 'edge2', from: 'c1', to: 'w1', kind: 'supports' },
    { id: 'edge3', from: 'w1', to: 'e1', kind: 'supports' },
    { id: 'edge4', from: 'r1', to: 'c1', kind: 'rebuts' },
    { id: 'edge5', from: 'motion', to: 'c2', kind: 'supports' },
    { id: 'edge6', from: 'c2', to: 'w2', kind: 'supports' },
    { id: 'edge7', from: 'poi1', to: 'c2', kind: 'rebuts' },
    { id: 'edge8', from: 'weigh1', to: 'c2', kind: 'weighs' },
  ];
  return { nodes, edges };
};

const wrapLabel = (label: string, max = 20, maxLines = 3): string[] => {
  const words = String(label ?? '').split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let current = '';
  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (candidate.length > max && current) {
      lines.push(current);
      current = word;
      if (lines.length === maxLines) break;
    } else current = candidate;
  }
  if (current && lines.length < maxLines) lines.push(current);
  if (lines.length === maxLines) {
    const joined = lines.join(' ');
    if (joined.length < words.join(' ').length) lines[maxLines - 1] = `${lines[maxLines - 1].slice(0, max - 1)}…`;
  }
  return lines;
};

export default function PrepStudioCanvas({ motion, side }: Props) {
  const [graph, setGraph] = useState<PrepGraph>(() => seedPrepGraph(motion, side));
  const graphRef = useRef(graph);
  const [past, setPast] = useState<PrepGraph[]>([]);
  const [future, setFuture] = useState<PrepGraph[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>('motion');
  const [connectingFrom, setConnectingFrom] = useState<string | null>(null);
  const [running, setRunning] = useState(true);
  const [dragging, setDragging] = useState<string | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const reducedMotion = usePrefersReducedMotion();

  const record = useCallback(() => {
    setPast(list => [...list.slice(-(MAX_HISTORY - 1)), graphRef.current]);
  }, []);

  const commit = useCallback((next: PrepGraph) => {
    record();
    setFuture([]);
    graphRef.current = next;
    setGraph(next);
  }, [record]);

  const update = useCallback((mutator: (current: PrepGraph) => PrepGraph) => {
    const next = mutator(graphRef.current);
    graphRef.current = next;
    setGraph(next);
  }, []);

  // Physics: one rAF step at a time, annealed so it settles, or a single
  // synchronous pass when the user prefers reduced motion.
  useEffect(() => {
    if (!running) return;
    if (reducedMotion) {
      const settled = layoutBarnesHut(graphRef.current.nodes, graphRef.current.edges, { reducedMotion: true });
      graphRef.current = { ...graphRef.current, nodes: settled.nodes };
      setGraph(graphRef.current);
      setRunning(false);
      return;
    }
    let frame = 0;
    let ticks = 0;
    const tick = () => {
      ticks += 1;
      const cooling = Math.max(0, 1 - ticks / 480);
      const nextNodes = stepBarnesHut(graphRef.current.nodes, graphRef.current.edges, { forceScale: cooling });
      graphRef.current = { ...graphRef.current, nodes: nextNodes };
      setGraph(graphRef.current);
      if (kineticEnergy(nextNodes) < 1e-3 || ticks >= 600) { setRunning(false); return; }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [running, reducedMotion]);

  const telemetry = useMemo(() => analyzePrepGraph(graph), [graph]);
  const lab = useMemo(() => projectMathLab({ framework: toMathLabFramework(graph) }), [graph]);
  const selected = graph.nodes.find(node => node.id === selectedId) ?? null;

  const toCanvasPoint = (event: { clientX: number; clientY: number }): { x: number; y: number } => {
    const rect = svgRef.current?.getBoundingClientRect();
    if (!rect) return { x: 0, y: 0 };
    return { x: ((event.clientX - rect.left) / rect.width) * VIEW_WIDTH, y: ((event.clientY - rect.top) / rect.height) * VIEW_HEIGHT };
  };

  const addNode = (kind: PrepNodeKind, point?: { x: number; y: number }, parentId?: string | null) => {
    const current = graphRef.current;
    const id = nextId('n', current.nodes);
    const parent = parentId ? current.nodes.find(node => node.id === parentId) : null;
    const position = point ?? { x: (parent?.x ?? VIEW_WIDTH / 2) + 60, y: (parent?.y ?? VIEW_HEIGHT / 2) + 60 };
    const node: PrepNode = {
      id,
      kind,
      label: kind === 'warrant' ? 'New warrant' : kind === 'rebuttal' ? 'New rebuttal' : kind === 'evidence' ? 'New evidence' : 'New claim',
      x: Math.max(40, Math.min(VIEW_WIDTH - 40, position.x)),
      y: Math.max(40, Math.min(VIEW_HEIGHT - 40, position.y)),
      vx: 0,
      vy: 0,
    };
    const edges = parentId ? [...current.edges, { id: nextId('edge', current.edges), from: parentId, to: id, kind: 'supports' as const }] : current.edges;
    commit({ nodes: [...current.nodes, node], edges });
    setSelectedId(id);
  };

  const deleteNode = (id: string) => {
    const current = graphRef.current;
    commit({
      nodes: current.nodes.filter(node => node.id !== id),
      edges: current.edges.filter(edge => edge.from !== id && edge.to !== id),
    });
    setSelectedId(null);
  };

  const togglePin = (id: string) => {
    update(current => ({ ...current, nodes: current.nodes.map(node => (node.id === id ? { ...node, pinned: !node.pinned, vx: 0, vy: 0 } : node)) }));
  };

  const setLabel = (id: string, label: string) => {
    update(current => ({ ...current, nodes: current.nodes.map(node => (node.id === id ? { ...node, label } : node)) }));
  };

  const connect = (from: string, to: string) => {
    if (from === to) return;
    const current = graphRef.current;
    if (current.edges.some(edge => edge.from === from && edge.to === to)) return;
    commit({ nodes: current.nodes, edges: [...current.edges, { id: nextId('edge', current.edges), from, to, kind: 'supports' }] });
  };

  const undo = () => {
    const previous = past[past.length - 1];
    if (!previous) return;
    setPast(past.slice(0, -1));
    setFuture([graphRef.current, ...future]);
    graphRef.current = previous;
    setGraph(previous);
  };

  const redo = () => {
    const next = future[0];
    if (!next) return;
    setFuture(future.slice(1));
    setPast([...past, graphRef.current]);
    graphRef.current = next;
    setGraph(next);
  };

  const generateCaseMap = () => {
    const current = graphRef.current;
    const root = current.nodes.find(node => node.kind === 'motion') ?? current.nodes[0];
    const base = root ?? { id: 'motion', x: VIEW_WIDTH / 2, y: VIEW_HEIGHT / 2 };
    const stance = side === 'proposition' ? 'Gov' : 'Opp';
    const generated: PrepNode[] = [
      { id: 'gen-c1', kind: 'contention', label: `${stance}: structural mechanism`, x: base.x - 160, y: base.y - 120, vx: 0, vy: 0 },
      { id: 'gen-w1', kind: 'warrant', label: 'Because the incentive changes, actors respond', x: base.x - 300, y: base.y - 200, vx: 0, vy: 0 },
      { id: 'gen-e1', kind: 'evidence', label: 'Empirical anchor: add citation', x: base.x - 380, y: base.y - 100, vx: 0, vy: 0 },
      { id: 'gen-c2', kind: 'contention', label: `${stance}: impact on rights`, x: base.x + 180, y: base.y - 120, vx: 0, vy: 0 },
      { id: 'gen-w2', kind: 'warrant', label: 'The harm falls on the least powerful', x: base.x + 320, y: base.y - 200, vx: 0, vy: 0 },
      { id: 'gen-r1', kind: 'rebuttal', label: 'Even if, the impact is reversible', x: base.x + 80, y: base.y + 140, vx: 0, vy: 0 },
      { id: 'gen-p1', kind: 'poi', label: 'POI: what about the counterfactual?', x: base.x - 60, y: base.y + 210, vx: 0, vy: 0 },
      { id: 'gen-w3', kind: 'weighing', label: 'Weigh: magnitude x probability', x: base.x - 220, y: base.y + 150, vx: 0, vy: 0 },
    ];
    const known = new Set(current.nodes.map(node => node.id));
    const fresh = generated.filter(node => !known.has(node.id));
    const edges: PrepEdge[] = [...current.edges];
    const link = (from: string, to: string, kind: PrepEdge['kind']) => {
      if (!edges.some(edge => edge.from === from && edge.to === to)) edges.push({ id: nextId('edge', edges), from, to, kind });
    };
    if (root) {
      link(root.id, 'gen-c1', 'supports');
      link(root.id, 'gen-c2', 'supports');
    }
    link('gen-c1', 'gen-w1', 'supports');
    link('gen-w1', 'gen-e1', 'supports');
    link('gen-c2', 'gen-w2', 'supports');
    link('gen-r1', 'gen-c1', 'rebuts');
    link('gen-p1', 'gen-c2', 'rebuts');
    link('gen-w3', 'gen-c2', 'weighs');
    const nodes = [...current.nodes, ...fresh];
    const settled = layoutBarnesHut(nodes, edges, { reducedMotion: true });
    setRunning(false);
    commit({ nodes: settled.nodes, edges });
  };

  const buildExportSvg = (): string => {
    const svg = svgRef.current;
    if (!svg) return '';
    const clone = svg.cloneNode(true) as SVGSVGElement;
    clone.setAttribute('xmlns', SVG_NS);
    clone.setAttribute('width', String(VIEW_WIDTH));
    clone.setAttribute('height', String(VIEW_HEIGHT));
    clone.setAttribute('viewBox', `0 0 ${VIEW_WIDTH} ${VIEW_HEIGHT}`);
    clone.querySelectorAll('.prep-export-hide').forEach(element => element.remove());
    const background = document.createElementNS(SVG_NS, 'rect');
    background.setAttribute('x', '0');
    background.setAttribute('y', '0');
    background.setAttribute('width', String(VIEW_WIDTH));
    background.setAttribute('height', String(VIEW_HEIGHT));
    background.setAttribute('fill', '#fbf8f2');
    clone.insertBefore(background, clone.firstChild);
    const footer = document.createElementNS(SVG_NS, 'text');
    footer.setAttribute('x', '16');
    footer.setAttribute('y', String(VIEW_HEIGHT - 12));
    footer.setAttribute('font-family', 'ui-monospace, monospace');
    footer.setAttribute('font-size', '10');
    footer.setAttribute('fill', '#6b6459');
    footer.textContent = `Verdict Prep Studio · ${graph.nodes.length} nodes · ${graph.edges.length} links · cohesion ${telemetry.structural.cohesion.toFixed(2)} · ${telemetry.summary}`;
    clone.appendChild(footer);
    return new XMLSerializer().serializeToString(clone);
  };

  const download = (blob: Blob, filename: string) => {
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = filename;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const exportSvg = () => {
    const markup = buildExportSvg();
    if (markup) download(new Blob([markup], { type: 'image/svg+xml' }), 'verdict-prep-map.svg');
  };

  const exportPng = async () => {
    const markup = buildExportSvg();
    if (!markup) return;
    const url = URL.createObjectURL(new Blob([markup], { type: 'image/svg+xml' }));
    try {
      const image = new Image();
      await new Promise<void>((resolve, reject) => {
        image.onload = () => resolve();
        image.onerror = () => reject(new Error('SVG rasterisation failed'));
        image.src = url;
      });
      const canvas = document.createElement('canvas');
      canvas.width = VIEW_WIDTH * 2;
      canvas.height = VIEW_HEIGHT * 2;
      const context = canvas.getContext('2d');
      if (!context) return;
      context.scale(2, 2);
      context.fillStyle = '#fbf8f2';
      context.fillRect(0, 0, VIEW_WIDTH, VIEW_HEIGHT);
      context.drawImage(image, 0, 0, VIEW_WIDTH, VIEW_HEIGHT);
      const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'));
      if (blob) download(blob, 'verdict-prep-map.png');
    } finally {
      URL.revokeObjectURL(url);
    }
  };

  const onNodePointerDown = (event: React.PointerEvent<SVGGElement>, id: string) => {
    event.stopPropagation();
    if (connectingFrom) {
      connect(connectingFrom, id);
      setConnectingFrom(null);
      setSelectedId(id);
      return;
    }
    record();
    setSelectedId(id);
    setDragging(id);
    event.currentTarget.setPointerCapture?.(event.pointerId);
    update(current => ({ ...current, nodes: current.nodes.map(node => (node.id === id ? { ...node, pinned: true } : node)) }));
  };

  const onPointerMove = (event: React.PointerEvent<SVGSVGElement>) => {
    if (!dragging) return;
    const point = toCanvasPoint(event);
    update(current => ({
      ...current,
      nodes: current.nodes.map(node => (node.id === dragging ? { ...node, x: Math.max(20, Math.min(VIEW_WIDTH - 20, point.x)), y: Math.max(20, Math.min(VIEW_HEIGHT - 20, point.y)), vx: 0, vy: 0 } : node)),
    }));
  };

  const onPointerUp = () => {
    if (!dragging) return;
    const id = dragging;
    setDragging(null);
    update(current => ({ ...current, nodes: current.nodes.map(node => (node.id === id ? { ...node, pinned: node.id === 'motion' } : node)) }));
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.target instanceof HTMLInputElement || event.target instanceof HTMLSelectElement) return;
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') {
      event.preventDefault();
      if (event.shiftKey) redo(); else undo();
      return;
    }
    if (!selectedId) return;
    const directions: Record<string, [number, number]> = { ArrowRight: [1, 0], ArrowLeft: [-1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
    const direction = directions[event.key];
    if (direction) {
      event.preventDefault();
      const from = graph.nodes.find(node => node.id === selectedId);
      if (!from) return;
      const neighbours = [...new Set(graph.edges.filter(edge => edge.from === selectedId || edge.to === selectedId).map(edge => (edge.from === selectedId ? edge.to : edge.from)))];
      let best: string | null = null;
      let bestScore = 0;
      for (const neighbourId of neighbours) {
        const neighbour = graph.nodes.find(node => node.id === neighbourId);
        if (!neighbour) continue;
        const vx = neighbour.x - from.x;
        const vy = neighbour.y - from.y;
        const length = Math.hypot(vx, vy) || 1;
        const score = (vx * direction[0] + vy * direction[1]) / length;
        if (score > bestScore) { bestScore = score; best = neighbourId; }
      }
      if (best) setSelectedId(best);
      return;
    }
    if (event.key === 'Enter') { event.preventDefault(); addNode('warrant', undefined, selectedId); }
    else if (event.key === ' ') { event.preventDefault(); togglePin(selectedId); }
    else if (event.key === 'Delete' || event.key === 'Backspace') { event.preventDefault(); deleteNode(selectedId); }
    else if (event.key === 'Tab') {
      event.preventDefault();
      const index = graph.nodes.findIndex(node => node.id === selectedId);
      const next = graph.nodes[(index + (event.shiftKey ? -1 : 1) + graph.nodes.length) % graph.nodes.length];
      if (next) setSelectedId(next.id);
    } else if (event.key === 'Escape') setConnectingFrom(null);
  };

  const focusedNode = selected;
  const nodeById = useMemo(() => new Map(graph.nodes.map(node => [node.id, node])), [graph.nodes]);

  return <div className="prep-canvas-shell">
    <div className="prep-canvas-toolbar" role="toolbar" aria-label="Mind map actions">
      <Button size="sm" variant="ghost" onClick={() => addNode('contention')}><Plus size={13} /> Claim</Button>
      <Button size="sm" variant="ghost" onClick={generateCaseMap}><Wand2 size={13} /> Generate case map</Button>
      <Button size="sm" variant="ghost" onClick={() => setRunning(true)} disabled={running}><Clock3 size={13} /> {running ? 'Settling…' : 'Settle layout'}</Button>
      <Button size="sm" variant="ghost" onClick={undo} disabled={!past.length} aria-label="Undo"><Undo2 size={13} /></Button>
      <Button size="sm" variant="ghost" onClick={redo} disabled={!future.length} aria-label="Redo"><Redo2 size={13} /></Button>
      <Button size="sm" variant="ghost" onClick={exportSvg}><Download size={13} /> SVG</Button>
      <Button size="sm" variant="ghost" onClick={() => { void exportPng(); }}><ImageIcon size={13} /> PNG</Button>
    </div>

    <div className="prep-canvas-grid">
      <div className="prep-canvas-stage" tabIndex={0} onKeyDown={onKeyDown} role="application" aria-label="Prep mind map canvas. Arrow keys move between linked nodes, Enter adds a child, Space pins, Delete removes, Tab cycles.">
        <svg
          ref={svgRef}
          viewBox={`0 0 ${VIEW_WIDTH} ${VIEW_HEIGHT}`}
          className="prep-canvas-svg"
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerLeave={onPointerUp}
          onDoubleClick={event => {
            const target = event.target as Element;
            if (event.target !== event.currentTarget && !target.classList?.contains('prep-canvas-paper')) return;
            addNode('contention', toCanvasPoint(event));
          }}
        >
          <rect x={0} y={0} width={VIEW_WIDTH} height={VIEW_HEIGHT} fill="#fbf8f2" className="prep-canvas-paper" />
          <g aria-hidden="true">
            {graph.edges.map(edge => {
              const from = nodeById.get(edge.from);
              const to = nodeById.get(edge.to);
              if (!from || !to) return null;
              const style = EDGE_STYLE[edge.kind ?? 'supports'] ?? EDGE_STYLE.supports;
              const midX = (from.x + to.x) / 2;
              const midY = (from.y + to.y) / 2 - 18;
              return <path
                key={edge.id}
                d={`M ${from.x} ${from.y} Q ${midX} ${midY} ${to.x} ${to.y}`}
                fill="none"
                stroke={style.stroke}
                strokeWidth={1.4}
                strokeDasharray={style.dash}
                markerEnd="url(#prep-arrow)"
              />;
            })}
          </g>
          <defs>
            <marker id="prep-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
              <path d="M 0 0 L 10 5 L 0 10 z" fill="#8d8577" />
            </marker>
          </defs>
          {graph.nodes.map(node => {
            const style = NODE_STYLE[node.kind];
            const lines = wrapLabel(node.label);
            const selected = node.id === selectedId;
            const isSource = node.id === connectingFrom;
            return <g
              key={node.id}
              transform={`translate(${node.x}, ${node.y})`}
              className="prep-canvas-node"
              onPointerDown={event => onNodePointerDown(event, node.id)}
              onDoubleClick={event => { event.stopPropagation(); setSelectedId(node.id); }}
              aria-label={`${style.caption}: ${node.label}`}
            >
              <title>{`${style.caption}: ${node.label}`}</title>
              {(selected || isSource) && <circle r={style.radius + 6} fill="none" stroke={isSource ? '#b4762a' : '#2f2a24'} strokeWidth={1.2} strokeDasharray={isSource ? '4 3' : undefined} className="prep-export-hide" />}
              <circle r={style.radius} fill={style.fill} stroke={style.stroke} strokeWidth={1.4} />
              <text textAnchor="middle" y={-((lines.length - 1) * 6) + 3} fontSize={9.5} fill="#2f2a24" fontFamily="var(--vs-font-mono, monospace)" pointerEvents="none">
                {lines.map((line, index) => <tspan key={index} x={0} dy={index === 0 ? 0 : 11}>{line}</tspan>)}
              </text>
              {node.pinned && <circle cx={style.radius - 4} cy={-style.radius + 4} r={3.4} fill="#2f2a24" className="prep-export-hide" />}
              <circle
                cx={style.radius + 2}
                cy={0}
                r={6}
                fill="#fffdf8"
                stroke="#2f2a24"
                strokeWidth={1}
                className="prep-export-hide prep-canvas-port"
                role="button"
                aria-label={`Start a link from ${style.caption}`}
                onPointerDown={event => { event.stopPropagation(); setConnectingFrom(node.id); }}
              />
            </g>;
          })}
        </svg>
        <p className="prep-canvas-hint" aria-live="polite">
          {connectingFrom ? `Linking from ${nodeById.get(connectingFrom)?.label ?? connectingFrom} - click a target node. Escape cancels.` : 'Drag to move · double-click paper to add · click a port then a node to link · arrow keys traverse.'}
        </p>
      </div>

      <aside className="prep-canvas-inspector" aria-label="Node inspector">
        {focusedNode ? <>
          <label className="field">Claim text
            <input value={focusedNode.label} maxLength={280} onFocus={record} onChange={event => setLabel(focusedNode.id, event.target.value)} />
          </label>
          <label className="field">Type
            <select value={focusedNode.kind} onChange={event => update(current => ({ ...current, nodes: current.nodes.map(node => (node.id === focusedNode.id ? { ...node, kind: event.target.value as PrepNodeKind } : node)) }))}>
              {(Object.keys(NODE_STYLE) as PrepNodeKind[]).map(kind => <option key={kind} value={kind}>{NODE_STYLE[kind].caption}</option>)}
            </select>
          </label>
          <div className="prep-canvas-actions">
            <Button size="sm" variant="ghost" onClick={() => addNode('warrant', undefined, focusedNode.id)}><Plus size={12} /> Add child</Button>
            <Button size="sm" variant="ghost" onClick={() => togglePin(focusedNode.id)}>{focusedNode.pinned ? <PinOff size={12} /> : <Pin size={12} />} {focusedNode.pinned ? 'Unpin' : 'Pin'}</Button>
            <Button size="sm" variant="ghost" onClick={() => setConnectingFrom(focusedNode.id)}><Link2 size={12} /> Link</Button>
            <Button size="sm" variant="ghost" onClick={() => deleteNode(focusedNode.id)}><Trash2 size={12} /> Delete</Button>
          </div>
        </> : <p className="prep-canvas-hint">Select a node to edit it.</p>}
        <Separator />
        <div className="prep-canvas-metrics">
          <article><span>Cohesion</span><b>{telemetry.structural.cohesion.toFixed(2)}</b></article>
          <article><span>Claim : warrant</span><b>{telemetry.claimToWarrantRatio.toFixed(2)}</b></article>
          <article><span>Clash symmetry</span><b>{telemetry.clashCoverageSymmetry.toFixed(2)}</b></article>
          <article><span>Speech time</span><b>{Math.round(telemetry.timeAllocation.total)}s</b></article>
        </div>
        <p className="prep-canvas-hint">{telemetry.summary}</p>
        {telemetry.timeShares.map(share => <div key={share.nodeId} className="prep-canvas-share">
          <span>{share.label || share.nodeId}</span>
          <Progress value={share.seconds} max={420} label={`${share.label || share.nodeId} speech seconds`} />
          <b>{Math.round(share.seconds)}s</b>
        </div>)}
        {telemetry.warnings.length > 0 && <ul className="prep-canvas-warnings">
          {telemetry.warnings.slice(0, 4).map(warning => <li key={warning}><Badge tone="warning">Heads up</Badge> {warning}</li>)}
        </ul>}
        {lab.insights.length > 0 && <div className="prep-canvas-lab">
          <b><Link2 size={11} /> 50-model lab</b>
          <ul>{lab.insights.slice(0, 3).map(insight => <li key={insight}>{insight}</li>)}</ul>
          <p className="prep-canvas-hint">Break bubble and full diagnostics live in the Arena 50-model lab.</p>
        </div>}
      </aside>
    </div>
  </div>;
}
