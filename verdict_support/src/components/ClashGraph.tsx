import { useState } from 'react';
import { buildClashGraph, detectFallacies, type FlowCard } from '../lib/flow';

const NODE_WIDTH = 190;
const NODE_HEIGHT = 56;
const COLUMN_GAP = 230;
const ROW_GAP = 74;

const shorten = (value: string, max: number) => value.length > max ? `${value.slice(0, max - 1)}…` : value;

/**
 * Interactive clash graph: proposition and opposition points as nodes, with
 * edges from each rebuttal to the point it answers (dropped answers dashed).
 * Fallacy counts come from the shared heuristic review.
 */
export function ClashGraph({ cards }: { cards: FlowCard[] }) {
  const [selectedId, setSelectedId] = useState('');
  if (!cards.length) return null;
  const { nodes, edges } = buildClashGraph(cards);
  const position = (id: string) => {
    const node = nodes.find(entry => entry.id === id);
    return node ? { x: 24 + node.column * COLUMN_GAP, y: 24 + node.row * ROW_GAP } : { x: 0, y: 0 };
  };
  const width = Math.max(...nodes.map(node => node.column)) * COLUMN_GAP + NODE_WIDTH + 48;
  const height = Math.max(...nodes.map(node => node.row)) * ROW_GAP + NODE_HEIGHT + 48;
  const selected = nodes.find(node => node.id === selectedId) ?? null;

  return <section className="clash-graph" aria-labelledby="clashGraphHeading">
    <div className="surface-heading"><div><p className="eyebrow">ARGUMENT CLASH GRAPH</p><h2 id="clashGraphHeading">Where the clash actually happened</h2><p>Each node is a flow card. Lines trace rebuttals back to the point they answer; dashed lines mark dropped answers. Select a node for detail.</p></div></div>
    <div className="clash-graph-scroll">
      <svg viewBox={`0 0 ${width} ${height}`} width={width} height={height} role="img" aria-label={`Clash graph with ${nodes.length} points and ${edges.length} links`}>
        {edges.map(edge => {
          const from = position(edge.from);
          const to = position(edge.to);
          const x1 = from.x + NODE_WIDTH;
          const y1 = from.y + NODE_HEIGHT / 2;
          const x2 = to.x;
          const y2 = to.y + NODE_HEIGHT / 2;
          return <path key={`${edge.from}-${edge.to}`} className={`clash-edge ${edge.kind}`} d={`M ${x1} ${y1} C ${x1 + 40} ${y1}, ${x2 - 40} ${y2}, ${x2} ${y2}`} />;
        })}
        {nodes.map(node => {
          const { x, y } = position(node.id);
          const active = node.id === selectedId;
          return <g key={node.id} className={`clash-node ${node.card.side} ${node.card.status} ${active ? 'selected' : ''}`} transform={`translate(${x} ${y})`} role="button" tabIndex={0} aria-label={`${node.card.kind}: ${node.card.claim}`}
            onClick={() => setSelectedId(active ? '' : node.id)}
            onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); setSelectedId(active ? '' : node.id); } }}>
            <rect width={NODE_WIDTH} height={NODE_HEIGHT} rx="9" />
            <text className="clash-node-kind" x="10" y="16">{node.card.kind} · {node.card.side.slice(0, 4)}</text>
            <text className="clash-node-claim" x="10" y="33">{shorten(node.card.claim, 27)}</text>
            <text className="clash-node-claim" x="10" y="46">{shorten(node.card.warrant || node.card.impact || '', 27)}</text>
            {node.fallacyCount > 0 && <g className="clash-node-flag" transform={`translate(${NODE_WIDTH - 22} 9)`}><circle r="9" /><text textAnchor="middle" y="3.5">{node.fallacyCount}</text></g>}
            {node.card.status === 'dropped' && <circle className="clash-node-dropped" cx={NODE_WIDTH - 10} cy={NODE_HEIGHT - 10} r="5" />}
          </g>;
        })}
      </svg>
    </div>
    <div className="clash-graph-legend">
      <span className="proposition">Proposition</span>
      <span className="opposition">Opposition</span>
      <span className="edge">Answers</span>
      <span className="edge dropped">Dropped</span>
    </div>
    {selected && <article className="clash-graph-detail">
      <b>{selected.card.claim}</b>
      {selected.card.warrant && <p><em>Warrant</em> {selected.card.warrant}</p>}
      {selected.card.impact && <p><em>Impact</em> {selected.card.impact}</p>}
      {detectFallacies(`${selected.card.claim} ${selected.card.warrant} ${selected.card.impact}`).map(flag => <p key={flag.id} className="clash-flag"><b>{flag.label}</b> {flag.hint} <small>{flag.evidence}</small></p>)}
    </article>}
  </section>;
}
