import { useMemo, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Badge, Button, Card, Row, Screen, Stepper, styles as ui } from '../components/ui';
import { createBlindRound, lockRound, unmaskRound, verifyBlindBallot, type BlindRound } from '../core';
import { BLIND_SECRET, DEMO_SPEAKERS, DEMO_TEAMS } from '../lib/demo';
import { RUBRIC_CRITERIA, ballotTotal, ballotValid, createBallot, moveRanking, setRubricScore, setSpeakerPoint, type BallotDraft } from '../lib/ballot';
import { enqueue } from '../lib/storage';
import { theme } from '../theme';

type Locked = { round: BlindRound; revealed: ReturnType<typeof unmaskRound> | null };

export function BallotScreen({ roomCode }: { roomCode: string }) {
  const round = useMemo(() => createBlindRound({
    roundId: `${roomCode || 'DEMO'}-R1`,
    secret: BLIND_SECRET,
    teams: DEMO_TEAMS,
    participants: DEMO_SPEAKERS,
  }), [roomCode]);
  const [ballot, setBallot] = useState<BallotDraft>(() => createBallot(`${roomCode || 'DEMO'}-R1`, 'Mobile judge', round.cards.map(card => card.alias)));
  const [locked, setLocked] = useState<Locked | null>(null);
  const [queued, setQueued] = useState<string | null>(null);
  const validity = ballotValid(ballot);

  const submit = async (): Promise<void> => {
    if (!validity.ok || locked) return;
    const next = lockRound(round, [{
      judge: ballot.judge,
      rankings: ballot.rankings,
      speakerPoints: ballot.speakerPoints,
      rubric: ballot.rubric,
    }]);
    setLocked({ round: next, revealed: null });
    await enqueue({
      id: `${next.roundId}-${next.ballots[0].commitment.slice(0, 12)}`,
      kind: 'ballot',
      payload: next.ballots[0],
      createdAt: new Date().toISOString(),
    });
    setQueued(next.ballots[0].commitment.slice(0, 16));
  };

  return <Screen title="Live ballot" subtitle="Double-blind by default: you rank aliases, not names. The mapping stays sealed until the ballot locks.">
    <Card title="Blind round" badge={<Badge label={locked ? 'LOCKED' : 'OPEN'} tone={locked ? 'success' : 'warning'} />}>
      <Text style={ui.rowLabel}>Round {round.roundId} · seal {round.commitment.slice(0, 16)}…</Text>
      <View style={styles.aliasGrid}>
        {round.cards.map(card => <View key={card.ref} style={styles.aliasCard}>
          <Text style={styles.alias}>{card.alias}</Text>
          <Text style={ui.rowLabel}>{card.teamAlias ?? 'Independent'} · {card.role || 'Speaker'}</Text>
        </View>)}
      </View>
      <Text style={ui.rowLabel}>Names, schools and win-loss records are not part of this card - only the salted alias and role.</Text>
    </Card>

    <Card title="Ranking" badge={<Badge label={`${ballot.rankings.length} speakers`} tone="brand" />}>
      {ballot.rankings.map((alias, index) => <View key={alias} style={styles.rankRow}>
        <Badge label={`#${index + 1}`} tone={index === 0 ? 'success' : 'muted'} />
        <Text style={styles.rankAlias}>{alias}</Text>
        <View style={styles.rankButtons}>
          <Button label="↑" kind="quiet" onPress={() => setBallot(current => moveRanking(current, alias, -1))} />
          <Button label="↓" kind="quiet" onPress={() => setBallot(current => moveRanking(current, alias, 1))} />
        </View>
      </View>)}
    </Card>

    <Card title="Speaker points">
      {ballot.rankings.map(alias => <View key={alias} style={ui.row}>
        <Text style={ui.rowValue}>{alias}</Text>
        <Stepper label={`${alias} speaker points`} value={ballot.speakerPoints[alias] ?? 75} min={0} max={100} step={0.5} onChange={value => setBallot(current => setSpeakerPoint(current, alias, value))} />
      </View>)}
    </Card>

    <Card title="Rubric" badge={<Badge label={`${ballotTotal(ballot)} / 90`} tone="navy" />}>
      {RUBRIC_CRITERIA.map(criterion => <View key={criterion.id} style={styles.rubricRow}>
        <View style={{ flexShrink: 1 }}>
          <Text style={styles.rubricLabel}>{criterion.label}</Text>
          <Text style={ui.rowLabel}>{criterion.hint}</Text>
        </View>
        <Stepper label={criterion.label} value={ballot.rubric[criterion.id] ?? 0} min={0} max={criterion.max} onChange={value => setBallot(current => setRubricScore(current, criterion.id, value))} />
      </View>)}
    </Card>

    {!validity.ok && <Card tone="danger"><Text style={ui.rowLabel}>{validity.errors.join(' ')}</Text></Card>}

    <Card title="Submission" badge={<Badge label={queued ? 'QUEUED OFFLINE' : 'DRAFT'} tone={queued ? 'success' : 'muted'} />}>
      <Button label={locked ? 'Ballot locked' : 'Lock & submit ballot'} onPress={() => { void submit(); }} disabled={!validity.ok || Boolean(locked)} />
      {locked && <View style={{ gap: 8 }}>
        <Row label="Commitment" value={locked.round.ballots[0].commitment.slice(0, 24) + '…'} />
        <Row label="Verified" value={verifyBlindBallot(locked.round, locked.round.ballots[0]) ? 'yes' : 'no'} tone={verifyBlindBallot(locked.round, locked.round.ballots[0]) ? 'success' : 'danger'} />
        {locked.revealed
          ? locked.revealed.participants.map(row => <Row key={row.ref} label={row.alias} value={`${row.name} · ${row.school ?? 'independent'}`} />)
          : <Button label="Reveal names (post-lock)" kind="secondary" onPress={() => setLocked(current => current ? { ...current, revealed: unmaskRound(current.round, BLIND_SECRET) } : current)} />}
      </View>}
      <Text style={ui.rowLabel}>The ballot is committed and queued in the outbox; it drains when the room reconnects. Unmasking is refused until the round is locked.</Text>
    </Card>
  </Screen>;
}

const styles = StyleSheet.create({
  aliasGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  aliasCard: { borderWidth: 1, borderColor: theme.colors.line, borderRadius: theme.radius.md, padding: 10, minWidth: '45%', flexGrow: 1, backgroundColor: theme.colors.canvas },
  alias: { fontSize: 17, fontWeight: '800', color: theme.colors.ink, letterSpacing: 0.5 },
  rankRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  rankAlias: { flex: 1, fontWeight: '700', color: theme.colors.ink },
  rankButtons: { flexDirection: 'row', gap: 4 },
  rubricRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
  rubricLabel: { fontWeight: '700', color: theme.colors.ink },
});
