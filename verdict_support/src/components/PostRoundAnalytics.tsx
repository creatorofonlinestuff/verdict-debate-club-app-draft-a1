import { useMemo } from 'react';
import { clashBreakdown, judgeDivergence, speakerPacing, type AnalyticsCard, type PanelBallot, type SpeechSample } from '../lib/analytics/postRound';
import '../styles/post-round-analytics.css';

export type PostRoundAnalyticsProps = {
  cards?: AnalyticsCard[];
  speeches?: SpeechSample[];
  panelBallots?: PanelBallot[];
};

const percent = (value: number): string => `${Math.round(value * 100)}%`;

/**
 * Lazy-loaded post-round panel. It only ever receives already-released
 * ballots; judgeDivergence independently refuses to render a partial panel.
 */
export function PostRoundAnalytics({ cards = [], speeches = [], panelBallots = [] }: PostRoundAnalyticsProps) {
  const clash = useMemo(() => clashBreakdown(cards), [cards]);
  const pacing = useMemo(() => speakerPacing(speeches), [speeches]);
  const divergence = useMemo(() => judgeDivergence(panelBallots), [panelBallots]);
  return <section className="post-round-analytics" aria-label="Post-round analytics">
    <header>
      <span className="eyebrow">POST-ROUND ANALYTICS</span>
      <h3>Clash, pacing &amp; panel</h3>
    </header>
    <div className="post-round-analytics-grid">
      <article>
        <h4>Clash resolution</h4>
        {clash.length ? <table>
          <thead><tr><th>Speech</th><th>Side</th><th>Dropped</th><th>Extended</th><th>Contested</th><th>Depth</th></tr></thead>
          <tbody>{clash.map(row => <tr key={`${row.segmentIndex}-${row.side}`}>
            <td>{row.segmentIndex + 1}</td>
            <td>{row.side}</td>
            <td>{row.dropped} <small>({row.weightedDrops.toFixed(1)})</small></td>
            <td>{row.extended} <small>({row.weightedExtensions.toFixed(1)})</small></td>
            <td>{row.contested}</td>
            <td>{row.maxDepth}</td>
          </tr>)}</tbody>
        </table> : <p className="post-round-analytics-empty">No flow cards were recorded.</p>}
      </article>
      <article>
        <h4>Speaker pacing</h4>
        {pacing.length ? <ul className="post-round-analytics-pacing">
          {pacing.map(row => <li key={row.segmentIndex}>
            <b>{row.speaker || `Speech ${row.segmentIndex + 1}`}</b>
            <span>{row.wpm} WPM</span>
            <span>fillers {percent(row.fillerDensity)}</span>
            <span>time {percent(row.utilization)}</span>
            <span>response {percent(row.responsiveness)}</span>
          </li>)}
        </ul> : <p className="post-round-analytics-empty">No transcripts were captured.</p>}
      </article>
      <article>
        <h4>Judge divergence</h4>
        {divergence ? <>
          <p className="post-round-analytics-summary">Mean rank spread {divergence.meanRankSpread.toFixed(2)} · mean point spread {divergence.meanPointSpread.toFixed(2)}</p>
          <ul className="post-round-analytics-pacing">
            {divergence.rows.map(row => <li key={row.team}><b>{row.team}</b><span>rank ±{row.rankSpread}</span><span>points ±{row.pointSpread}</span></li>)}
          </ul>
          <small>Judges: {divergence.judges.join(', ')}</small>
        </> : <p className="post-round-analytics-empty">Hidden until the chair releases every panel ballot.</p>}
      </article>
    </div>
  </section>;
}

export default PostRoundAnalytics;
